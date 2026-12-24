// The one way the browser checks wait (tests/*_check.js): for a state, never for a fixed time. A busy
// machine then only makes a check slower, and a state that never comes says so in its own words.
//   poll(fn, what)      from node: calls fn every 200 ms until it answers something true (30 s at most)
//   pageWaits(send, ev) for a page: until(expression, what), rest() and the few built on them
// Not a check itself: nothing here asserts on the app.
const fs = require("fs");
const LIMIT = 30000, EVERY = 200, LOOK = 5000;   // (the whole wait, between two looks, one look)
const pause = ms => new Promise(r => setTimeout(r, ms));   // (between two looks, in here only)

// what: the state awaited, in words (or a function giving them, asked for only when it never came).
// A look with no answer after LOOK is given up on and the next one tried, so one that hangs can't use up
// the whole wait. Its answer or failure, should one still come, goes nowhere (the race is over).
async function poll(fn, what, every = EVERY) {
  const end = Date.now() + LIMIT, LATE = {};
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
    if (Date.now() >= end) {
      const state = typeof what === "function" ? what() : what;
      throw new Error(silent
        ? `Waited ${LIMIT / 1000} s and the page stopped answering (looks in a row without an answer at the end: ${silent}, each given up to ${LOOK / 1000} s). Awaited: ${state}`
        : `Waited ${LIMIT / 1000} s and this never came: ${state}${seen ? ` (last look: ${seen.slice(0, 300)})` : ""}`);
    }
    await pause(every);
  }
}

// Runs in the page before its own scripts: keeps count of what the page still has to do. That is each
// request until its answer is read, each short timer (a debounce, a "next, open this") until it has
// run, a dialog's closing until it's announced, and an address change until the app has heard of it.
const WATCH = `(() => {
  const jobs = new Map(); let n = 0;
  const w = window.__watch = { last: performance.now(), hash: location.hash };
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

function pageWaits(send, ev) {
  const until = (expr, what) => poll(() => ev(expr), what);
  // Everything the last action set off has finished. It's also what a check that something did NOT
  // happen waits for: the page has nothing left that could still make it happen.
  const rest = () => {
    let why = "", looks = 0;
    return poll(async () => {
      const look = ++looks, now = await ev(REST);
      if (look === looks) why = now;   // (not the late answer of a look given up on, over a newer one's)
      return !now;
    }, () => `the page at rest (still: ${why})`, 50);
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
