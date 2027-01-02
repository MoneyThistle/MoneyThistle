// A phone keeps its place on the page when only the window's height changes (the browser's toolbar coming
// back on an upward scroll), in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/phone_scroll_check.js <base url> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS] = process.argv.slice(2);
const PORT = 9100 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_scroll_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const { watch, rest, shown, settled, go, resized, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
const size = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
const tall = async height => { await size(390, height); await settled(`innerHeight === ${height}`, `the page ${height} pixels high`); };
const at = () => ev(`Math.round(scrollY)`);
const menu = () => ev(`document.querySelector("header.top").classList.contains("menu")`);

// Scrolled down to y (or near the end of a page too short for it: fonts differ between systems): where the page is after a small upward scroll, resizes that change nothing, the
// height shrinking (the toolbar back) and growing again.
async function place(hash, sel, y) {
  await go(hash); await shown(sel, "the page");
  const out = { room: await ev(`document.documentElement.scrollHeight - innerHeight`) };
  y = Math.min(y, out.room - 5); out.y = y;
  await ev(`scrollTo(0, ${y + 5}); 1`); await rest();
  await ev(`scrollBy(0, -5); 1`); await rest(); out.start = await at();
  for (let i = 0; i < 3; i++) { await ev(`dispatchEvent(new Event("resize")); 1`); await rest(); }
  out.resizes = await at();
  await tall(788); out.shrunk = await at();
  await tall(844); out.grown = await at();
  return out;
}

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await size(390, 844);
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    res.home = await place("#/home", ".card[data-card]", 600);
    res.bills = await place("#/bills", ".bill-groups .card", 353);
    // A new width still lays the header out again, both ways.
    res.menu = { phone: await menu() };
    await size(1400, 844); await resized(1400); res.menu.wide = await menu();
    await size(390, 844); await resized(390); res.menu.phoneAgain = await menu();
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
