// An older load that ends after a newer one, in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/stale_load_check.js <base> <chrome> <user> <password> <part> <world>
// One answer is held back until the newer page has been drawn, then let go: whatever the computer's speed,
// the older load always ends last. Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, PART, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 9100 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_stale_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1300,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const { watch, rest, go, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
// Holds back the next answer from an address holding this text; let go by hand.
const HOLD = `(() => { const f = window.fetch; window.held = null; window.fetch = (...a) => { const h = window.held, p = f(...a);
  if (!h || h.taken || (a[1] && a[1].method || "GET") !== "GET" || !String(a[0]).includes(h.url)) return p;
  h.taken = true; return p.then(r => new Promise(k => { h.free = () => k(r); })); }; return 1; })()`;
const hold = url => ev(`window.held = { url: ${J(url)} }; 1`);
const caught = () => shownJs(`window.held && !!window.held.free`, "the older load's answer, held back");
const shownJs = async (expr, what) => { for (let i = 0; i < 300; i++) { if (await ev(`!!(${expr})`)) return; await frame(); } throw new Error("Never came: " + what); };
const frame = () => ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`);
const free = async () => { await ev(`window.held.free(); window.held = null; 1`); await rest(); };
const say = () => ev(`({ hash: location.hash, sel: S.bar.state.sel, button: document.querySelector("#envSel").textContent.replace(/[^A-Za-z]/g, ""),
  title: document.querySelector("#view h1").firstChild.textContent.trim(), biz: document.querySelector("#view").innerText.includes("Shop Checking"),
  accounts: S.accounts.map(a => a.name).sort().join() })`);
const drawn = title => shownJs(`(document.querySelector("#view h1") || { textContent: "" }).textContent.includes(${J(title)})`, title + " on the page");

async function all(res) {
  await ev(HOLD); await ev(`barPick("all").then(() => 1)`); await go("#/home"); res.start = await say();
  // Home is loading for All; the view is changed to Personal, which is drawn first.
  await hold("/api/summary"); await ev(`render(); 1`); await caught();
  await ev(`barPick("e:1").then(() => 1)`); res.viewNew = await say(); await free(); res.viewLate = await say();
  // Home is loading; Bills & Deposits is opened.
  await hold("/api/summary"); await ev(`render(); 1`); await caught();
  await ev(`location.hash = "#/bills"; 1`); await drawn("Bills"); await free(); res.pageLate = await say();
  // One register is loading; another is opened.
  await go("#/accounts/" + W.p_chk);
  await hold("/api/transactions?account=" + W.p_chk); await ev(`render(); 1`); await caught();
  await ev(`location.hash = "#/accounts/${W.p_sav}"; 1`); await drawn("My Savings"); await free(); res.registerLate = await say();
  // What pages start from is loading, asked while Household was in view; Personal is chosen, then the older
  // answers arrive: the bar's own, then the accounts.
  for (const [k, url] of [["barLate", "/api/envbar"], ["accountsLate", "/api/accounts"]]) {
    await go("#/home"); await ev(`barPick("e:${W.home}").then(() => 1)`);
    await hold(url); await ev(`loadBasics(); 1`); await caught();
    await ev(`barPick("e:1").then(() => 1)`); await free(); res[k] = await say();
  }
  // Nothing newer: a slow page is still drawn when it's ready.
  await ev(`barPick("all").then(() => 1)`); await hold("/api/summary"); await ev(`document.querySelector("#view").innerHTML = "<h1>Waiting</h1>"; render(); 1`); await caught();
  res.waiting = (await say()).title; await free(); res.slow = await say();
}

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await all(res);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
