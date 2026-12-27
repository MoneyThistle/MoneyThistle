// The one way the browser checks wait (tests/*_check.js): for a state, never for a fixed time. A busy
// machine then only makes a check slower, and a state that never comes says so in its own words.
//   poll(fn, what)      from node: calls fn every 200 ms until it answers something true (30 s at most;
//                       longer, up to 120 s, while the page is still working on it: see until)
//   pageWaits(send, ev) for a page: until(expression, what), rest() and the few built on them
// A wait that gives up also quotes the error notices showing on the page at that moment.
// Not a check itself: nothing here asserts on the app.
const fs = require("fs");
const LIMIT = 30000, EVERY = 200, LOOK = 5000, LONGEST = 120000;   // (the whole wait, between two looks, one look, the wait for a page still at work)
const pause = ms => new Promise(r => setTimeout(r, ms));   // (between two looks, in here only)

// The error notices showing on a page, each text once: a .notice.err, and any role="alert" (a dialog's own
// error, #dlgErr, is one). One that's hidden or empty isn't showing.
const NOTICES = `[...new Set([...document.querySelectorAll('.notice.err, [role="alert"]')]
  .filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => e.innerText.replace(/\\s+/g, " ").trim()).filter(Boolean))]`;
let first = async () => [];   // (the check's own page, for a wait from node: the first pageWaits was made for)
// Asked once, when a wait has given up; a page that can't answer, or not in time, adds nothing.
async function saying(notices) {
  let timer;
  const late = new Promise(r => { timer = setTimeout(r, LOOK); });
  try {
    const said = await Promise.race([notices(), late]);
    return Array.isArray(said) && said.length ? ` (the page says: ${said.join(" / ").slice(0, 600)})` : "";
  } catch (e) { return ""; }
  finally { clearTimeout(timer); }
}

// what: the state awaited, in words (or a function giving them, asked for only when it never came).
// A look with no answer after LOOK is given up on and the next one tried, so one that hangs can't use up
// the whole wait. Its answer or failure, should one still come, goes nowhere (the race is over).
// working: whether the page is known to be still at work (asked when the time is up): then the state may
// still come, and the wait goes on, a look's time more at once.
// notices: how to ask the page for the error notices showing on it.
async function poll(fn, what, every = EVERY, working = () => false, notices = first) {
  const began = Date.now(), LATE = {};
  let end = began + LIMIT;
  let seen, silent = 0;   // (silent: looks in a row without an answer, up to now)
  while (true) {
    const left = end - Date.now();
    let timer;
    const late = new Promise(r => { timer = setTimeout(() => r(LATE), Math.max(0, Math.min(LOOK, left))); });
    try {
      const v = await Promise.race([fn(), late]);
      // (a look the end of the wait cut short had less than its time: alone, it doesn't make a stall)
      if (v === LATE) { if (silent || left >= LOOK) silent++; }
      else if (v) return v;
      else { seen = undefined; silent = 0; }
    } catch (e) { seen = String(e && e.message || e); silent = 0; }   // (not there yet, or between two pages: look again)
    finally { clearTimeout(timer); }
    if (Date.now() >= end && !silent && end - began < LONGEST && working()) end += LOOK;
    if (Date.now() >= end) {
      const waited = `Waited ${Math.round((end - began) / 1000)} s`;
      const state = typeof what === "function" ? what() : what;
      const said = await saying(notices);
      throw new Error((silent
        ? `${waited} and the page stopped answering (looks in a row without an answer at the end: ${silent}, each given up to ${LOOK / 1000} s). Awaited: ${state}`
        : `${waited} and this never came: ${state}${seen ? ` (last look: ${seen.slice(0, 300)})` : ""}`) + said);
    }
    await pause(every);
  }
}

// Runs in the page before its own scripts: keeps count of what the page still has to do. That is each
// request until its answer is read, each short timer (a debounce, a "next, open this") until it has
// run, a dialog's closing until it's announced, and an address change until the app has heard of it.
const WATCH = `(() => {
  const jobs = new Map(); let n = 0;
  const w = window.__watch = { last: performance.now(), hash: location.hash, failed: "" };
  const touch = () => { w.last = performance.now(); };
  const begin = name => { const id = ++n; jobs.set(id, name); touch(); return () => { if (jobs.delete(id)) touch(); }; };
  const f = window.fetch.bind(window);
  window.fetch = (...a) => {
    const name = "a request to " + (a[0] && a[0].url || a[0]);
    return f(...a).then(r => {
      for (const k of ["json", "text", "blob", "arrayBuffer"]) { const read = r[k].bind(r); r[k] = () => read().finally(begin(name)); }
      return r;
    }).finally(begin(name));
  };
  const set = window.setTimeout.bind(window), clear = window.clearTimeout.bind(window), due = new Map();
  window.setTimeout = (fn, ms, ...a) => {
    if (typeof fn !== "function" || +ms > 600) return set(fn, ms, ...a);
    const end = begin("a timer of " + (+ms || 0) + " ms");
    const id = set(() => { due.delete(id); try { fn(...a); } finally { end(); } }, ms);
    due.set(id, end);
    return id;
  };
  window.clearTimeout = id => { if (due.has(id)) { due.get(id)(); due.delete(id); } clear(id); };
  const shut = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.close = function (...a) {
    if (this.open) this.addEventListener("close", begin("a dialog closing"), { once: true });
    return shut.apply(this, a);
  };
  window.addEventListener("hashchange", () => { w.hash = location.hash; touch(); });
  for (const k of ["replaceState", "pushState"]) { const go = history[k].bind(history); history[k] = (...a) => { go(...a); w.hash = location.hash; }; }
  // (something the page began and nobody waited for, that failed: a dialog that will now never open)
  window.addEventListener("unhandledrejection", e => { w.failed = String(e.reason && e.reason.message || e.reason); });
  w.work = () => document.readyState !== "complete" ? "the page is loading" : [...jobs.values()].join(", ");
  new MutationObserver(touch).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  w.busy = () => {
    if (document.readyState !== "complete") return "the page is loading";
    if (w.hash !== location.hash) return "the address changed to " + location.hash;
    if (jobs.size) return [...jobs.values()].join(", ");
    if (!document.hidden && document.getAnimations().some(a => a.playState === "running" && a.effect && a.effect.getComputedTiming().endTime !== Infinity)) return "something is still moving";
    return performance.now() - w.last < 150 ? "the page keeps changing" : "";
  };
})();`;
// At rest: nothing left to do, now and still so once two frames have been drawn (sizes measured, charts
// redrawn at their new width). A tab behind another draws none: a check that opens a second tab brings
// the one it goes on with to the front(). Answers what's in the way, or "".
const REST = `(async () => {
  if (!window.__watch) return "the page hasn't loaded";
  const b = __watch.busy();
  if (b || document.hidden) return b;
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return __watch.busy();
})()`;

let pages = 0;
function pageWaits(send, ev) {
  const notices = async () => ev(NOTICES);
  if (!pages++) first = notices;
  // A state that isn't there yet: what the page is still doing about it is asked too. While it's at work the
  // state may still come, however slow the machine; once it isn't, 30 s is the end of it, and the message says
  // what failed in the page meanwhile, if anything did.
  const until = (expr, what) => {
    let page = {};
    return poll(async () => {
      let v;
      try { v = await ev(expr); return v; }
      finally { if (!v) page = await ev(`window.__watch ? { work: __watch.work(), failed: __watch.failed } : {}`).catch(() => ({})) || {}; }
    }, () => `${typeof what === "function" ? what() : what}${page.work ? ` (the page is still at: ${page.work})` : ""}${page.failed ? ` (failed in the page: ${page.failed})` : ""}`,
    EVERY, () => page.work, notices);
  };
  // Everything the last action set off has finished. It's also what a check that something did NOT
  // happen waits for: the page has nothing left that could still make it happen.
  const rest = () => {
    let why = "", looks = 0;
    return poll(async () => {
      const look = ++looks, now = await ev(REST);
      if (look === looks) why = now;   // (not the late answer of a look given up on, over a newer one's)
      return !now;
    }, () => `the page at rest (still: ${why})`, 50, () => /^(a request|a timer|the page is loading)/.test(why), notices);
  };
  const and = async (expr, what) => { await until(expr, what); await rest(); };
  return {
    until, rest,
    watch: () => send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH }),   // (before the page is opened)
    shown: (sel, what) => and(`!!document.querySelector(${JSON.stringify(sel)})`, `${what || "something"} on the page (${sel})`),
    settled: and,
    // (back to this tab: Chrome doesn't draw one behind another, and rest() waits for it to be drawn)
    front: async () => { await send("Page.bringToFront"); await rest(); },
    go: async hash => { await ev(`location.hash = ${JSON.stringify(hash)}; 1`); await rest(); },
    // (the same, leaving an unfinished entry: the app asks first, and it's told to go ahead)
    leave: async hash => {
      await ev(`location.hash = ${JSON.stringify(hash)}; 1`); await rest();
      if (await ev(`!!document.querySelector("#dlgAsk[open]")`)) { await ev(`document.querySelector('#dlgAsk [data-pick="discard"]').click(); 1`); await rest(); }
    },
    resized: width => and(`matchMedia("(width: ${width}px)").matches`, `the page ${width} pixels wide`),
    dialogOpen: title => and(`document.getElementById("dlg").open && document.querySelector("#dlgTitle").textContent.trim().startsWith(${JSON.stringify(title || "")})`,
      `the dialog${title ? ` "${title}"` : ""} open`),
    dialogShut: () => and(`!document.getElementById("dlg").open`, "the dialog closed"),
    signInForm: () => and(`!!document.querySelector("#signForm")`, "the sign-in form"),
    signedIn: () => and(`!document.querySelector("#signForm") && !!document.querySelector("#signOut")`, "signed in (the bar with Sign out)"),
  };
}

// Chrome's own first tab, once it's listening.
const browserPage = port => poll(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page"), "Chrome's first tab");
// Chrome closed, and its profile folder with it (it lets go of the files once it has gone).
async function closeBrowser(chrome, prof) {
  chrome.kill();
  try { await poll(() => chrome.exitCode !== null || chrome.signalCode !== null, "Chrome closed"); } catch (e) { }
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { }
}
module.exports = { poll, pageWaits, browserPage, closeBrowser };
