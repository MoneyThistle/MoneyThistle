// The one way the browser checks wait (tests/*_check.js): for a state, never for a fixed time. A busy
// machine then only makes a check slower, and a state that never comes says so in its own words.
//   poll(fn, what)      from node: calls fn every 200 ms until it answers something true (30 s at most;
//                       longer, up to 120 s, while the page is still working on it: see until)
//   pageWaits(send, ev) for a page: until(expression, what), rest() and the few built on them
//   failed(e)           what a check prints when it ends in an error
//   pageWaits.heard(socket, message), pageWaits.lost()   the requests the browser lost (see LOST)
// A wait that gives up, and any other error a check ends in, also says what the page showed at that moment: the
// error notices showing, the last error toasts (gone from the page after 4.5 s) and the start of its text.
// Not a check itself: nothing here asserts on the app.
const fs = require("fs"), os = require("os");
const { spawnSync } = require("child_process");
const LIMIT = 30000, EVERY = 200, LOOK = 5000, LONGEST = 120000;   // (the whole wait, between two looks, one look, the wait for a page still at work)
const pause = ms => new Promise(r => setTimeout(r, ms));   // (between two looks, in here only)

// What a page shows. said: its error notices, each text once: a .notice.err, and any role="alert" (a dialog's own
// error, #dlgErr, is one); one that's hidden or empty isn't showing. toasts: the last error toasts, newest last
// (see WATCH). text: the start of what's to be read on it.
const SEEN = `(() => { const flat = s => String(s || "").replace(/\\s+/g, " ").trim(); return {
  said: [...new Set([...document.querySelectorAll('.notice.err, [role="alert"]')]
    .filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => flat(e.innerText)).filter(Boolean))],
  toasts: window.__watch ? __watch.toasts : [], text: flat(document.body && document.body.innerText).slice(0, 300) }; })()`;
let first = async () => ({});   // (the check's own page, for a wait from node: the first pageWaits was made for)
// Asked once, when a wait has given up; a page that can't answer, or not in time, adds nothing.
async function showing(seen) {
  let timer;
  const late = new Promise(r => { timer = setTimeout(r, LOOK); });
  try {
    const { said, toasts, text } = await Promise.race([seen(), late]) || {};
    const list = (name, a) => Array.isArray(a) && a.length ? ` (${name}: ${a.join(" / ").slice(0, 600)})` : "";
    return list("the page says", said) + list("error toasts before that", toasts) + (text ? ` (the page shows: "${text}")` : "");
  } catch (e) { return ""; }
  finally { clearTimeout(timer); }
}
// A check's error, in full: a wait that gave up already says what the page showed; any other is told it here.
// The requests lost on the way come last.
async function failed(e) {
  const said = String(e && e.stack || e) + (e && e.told ? "" : await showing(first));
  return said + (LOST.length ? ` (lost requests: ${LOST.map(lostLine).join(" / ")})` : "");
}

// The requests whose connection failed, as the browser itself says it (net::ERR_...), for the whole run of a check.
// Kept here, not in the page: a reload would lose it, and the page never learns the reason. Every check hands on
// what its sockets hear. Not counted: net::ERR_ABORTED, a request the page itself dropped (by moving on, say).
const LOST = [], ASKED = new WeakMap();   // (ASKED: each socket's requests under way, by the browser's id for them)
const lostLine = x => `${x.method} ${x.url} ${x.error}${x.open ? ` [${x.open}]` : ""}`;
function heard(socket, { method, params }) {
  if (!ASKED.has(socket)) ASKED.set(socket, new Map());
  const asked = ASKED.get(socket);
  if (method === "Network.requestWillBeSent") asked.set(params.requestId, { url: params.request.url, method: params.request.method });
  else if (method === "Network.loadingFinished") asked.delete(params.requestId);
  else if (method === "Network.loadingFailed" && asked.has(params.requestId)) {
    const one = { ...asked.get(params.requestId), error: params.errorText || "(no reason given)" };
    asked.delete(params.requestId);
    if (one.error === "net::ERR_ABORTED") return;
    const open = LOST.length < 3 ? pageWaits.connections() : "";   // (the first few say enough, and each takes a moment)
    if (open) one.open = open;
    LOST.push(one);
    try { fs.writeSync(2, `lost request: ${lostLine(one)}\n`); } catch (e) { }   // (there even if the check never ends)
  }
}
// What Windows had open at that moment (2027-01-02: it loses requests with net::ERR_NO_BUFFER_SPACE, no room for
// another connection): how many connections in each state, how many of the ports it hands out are taken, and the
// memory left. Numbers only, no addresses. Elsewhere, or if Windows can't say: "".
function connections() {
  if (process.platform !== "win32") return "";
  const ask = (...a) => String(spawnSync(a[0], a.slice(1), { timeout: 10000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).stdout || "");
  try { return counted(ask("netstat", "-anoq"), ask("netsh", "int", "ipv4", "show", "dynamicport", "tcp"), os.freemem()); } catch (e) { return ""; }
}
function counted(netstat, range, free) {
  const states = {}, ports = new Set(); let udp = 0;
  const [from, many] = [...range.matchAll(/: *(\d+)/g)].map(m => +m[1]);
  for (const line of netstat.split("\n")) {
    const [proto, local, , state, pid] = line.trim().split(/\s+/);
    if (proto === "UDP") udp++;
    if (proto !== "TCP" || !pid) continue;
    states[state] = (states[state] || 0) + 1;
    const port = +local.split(":").pop();
    if (!local.startsWith("[") && port >= from && port < from + many) ports.add(port);
  }
  if (!Object.keys(states).length) return "";
  return Object.entries(states).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")
    + `; UDP ${udp}${many ? `; ports taken ${ports.size} of ${many}` : ""}; free memory ${Math.round(free / 1048576)} MB`;
}

// what: the state awaited, in words (or a function giving them, asked for only when it never came).
// A look with no answer after LOOK is given up on and the next one tried, so one that hangs can't use up
// the whole wait. Its answer or failure, should one still come, goes nowhere (the race is over).
// working: whether the page is known to be still at work (asked when the time is up): then the state may
// still come, and the wait goes on, a look's time more at once.
// seen: how to ask the page what it shows.
async function poll(fn, what, every = EVERY, working = () => false, seen = () => first()) {
  const began = Date.now(), LATE = {};
  let end = began + LIMIT;
  let last, silent = 0;   // (silent: looks in a row without an answer, up to now)
  while (true) {
    const left = end - Date.now();
    let timer;
    const late = new Promise(r => { timer = setTimeout(() => r(LATE), Math.max(0, Math.min(LOOK, left))); });
    try {
      const v = await Promise.race([fn(), late]);
      // (a look the end of the wait cut short had less than its time: alone, it doesn't make a stall)
      if (v === LATE) { if (silent || left >= LOOK) silent++; }
      else if (v) return v;
      else { last = undefined; silent = 0; }
    } catch (e) { last = String(e && e.message || e); silent = 0; }   // (not there yet, or between two pages: look again)
    finally { clearTimeout(timer); }
    if (Date.now() >= end && !silent && end - began < LONGEST && working()) end += LOOK;
    if (Date.now() >= end) {
      const waited = `Waited ${Math.round((end - began) / 1000)} s`;
      const state = typeof what === "function" ? what() : what;
      const shows = await showing(seen);
      throw Object.assign(new Error((silent
        ? `${waited} and the page stopped answering (looks in a row without an answer at the end: ${silent}, each given up to ${LOOK / 1000} s). Awaited: ${state}`
        : `${waited} and this never came: ${state}${last ? ` (last look: ${last.slice(0, 300)})` : ""}`) + shows), { told: true });
    }
    await pause(every);
  }
}

// Runs in the page before its own scripts: keeps count of what the page still has to do. That is each
// request until its answer is read, each short timer (a debounce, a "next, open this") until it has
// run, a dialog's closing until it's announced, and an address change until the app has heard of it.
const WATCH = `(() => {
  const jobs = new Map(); let n = 0;
  const w = window.__watch = { last: performance.now(), hash: location.hash, failed: "", toasts: [] };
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
  // (an error toast is gone after 4.5 s, long before a wait gives up: the last five are remembered)
  new MutationObserver(list => {
    for (const m of list) if (m.target.id === "toast" && m.target.classList.contains("err")) w.toasts = [...w.toasts, m.target.textContent.trim()].slice(-5);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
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
  const seen = async () => ev(SEEN);
  if (!pages++) first = seen;
  // A state that isn't there yet: what the page is still doing about it is asked too. While it's at work the
  // state may still come, however slow the machine; once it isn't, 30 s is the end of it, and the message says
  // what failed in the page meanwhile, if anything did.
  // (expr: what to look for in the page, or a function looking for it)
  const until = (expr, what) => {
    const look = typeof expr === "function" ? expr : () => ev(expr);
    let page = {};
    return poll(async () => {
      let v;
      try { v = await look(); return v; }
      finally { if (!v) page = await ev(`window.__watch ? { work: __watch.work(), failed: __watch.failed } : {}`).catch(() => ({})) || {}; }
    }, () => `${typeof what === "function" ? what() : what}${page.work ? ` (the page is still at: ${page.work})` : ""}${page.failed ? ` (failed in the page: ${page.failed})` : ""}`,
    EVERY, () => page.work, seen);
  };
  // Everything the last action set off has finished. It's also what a check that something did NOT
  // happen waits for: the page has nothing left that could still make it happen.
  const rest = () => {
    let why = "", looks = 0;
    return poll(async () => {
      const look = ++looks, now = await ev(REST);
      if (look === looks) why = now;   // (not the late answer of a look given up on, over a newer one's)
      return !now;
    }, () => `the page at rest (still: ${why})`, 50, () => /^(a request|a timer|the page is loading)/.test(why), seen);
  };
  const and = async (expr, what) => { await until(expr, what); await rest(); };
  // Right after the page is opened or signed in to: it may show only the app's notice that the server can't be
  // reached (one request lost on a busy machine is enough). As a person would, reload: three times at most, within
  // the one wait. A page is asked to reload once; the page that comes after it is a new one.
  const reached = async (expr, what) => {
    let reloads = 0;
    await until(async () => {
      const now = await ev(`(${expr}) ? "there" : !document.querySelector("#signForm") && !window.__reloading
        && [...document.querySelectorAll("#view .notice.err")].some(e => e.textContent.includes("Can't reach MoneyThistle")) ? "unreached" : ""`);
      if (now === "unreached" && reloads < 3) { reloads++; await ev("window.__reloading = true; 1"); await send("Page.reload"); }
      return now === "there";
    }, () => what + (reloads ? ` (reloaded ${reloads} time${reloads === 1 ? "" : "s"}: the page couldn't reach the server)` : ""));
    await rest();
  };
  return {
    until, rest,
    watch: async () => { await send("Network.enable"); await send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH }); },   // (before the page is opened)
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
    // (a language is switched once the words are there: its file arrives as a script, which rest() knows nothing of)
    says: (sel, words) => and(`(e => !!e && e.textContent.replace(/\\s+/g, " ").trim() === ${JSON.stringify(words)})(document.querySelector(${JSON.stringify(sel)}))`, `"${words}" on the page (${sel})`),
    opened: () => reached(`!!document.querySelector("#signForm, #signOut")`, "the app's page, signed in or not"),
    signInForm: () => reached(`!!document.querySelector("#signForm")`, "the sign-in form"),
    signedIn: () => reached(`!document.querySelector("#signForm") && !!document.querySelector("#signOut")`, "signed in (the bar with Sign out)"),
  };
}

// (on a name every check already has)
pageWaits.heard = heard;
pageWaits.connections = connections;
pageWaits.counted = counted;
pageWaits.lost = () => LOST.map(x => ({ ...x }));

// Chrome's own first tab, once it's listening.
const browserPage = port => poll(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page"), "Chrome's first tab");
// Chrome closed, and its profile folder with it (it lets go of the files once it has gone).
async function closeBrowser(chrome, prof) {
  chrome.kill();
  try { await poll(() => chrome.exitCode !== null || chrome.signalCode !== null, "Chrome closed"); } catch (e) { }
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { }
}
module.exports = { poll, failed, pageWaits, browserPage, closeBrowser };
