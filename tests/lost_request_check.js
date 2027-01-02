// One lost request (the request-resilience package, 2027-01-02): a read is asked once more, a save never, and a
// settings reload that fails keeps the settings the page has; in a real (headless) Chrome against a test server.
// Run by tests/test_app.py:
//   node --experimental-websocket tests/lost_request_check.js <base> <chrome> <user> <password> <part: requests | settings>
// Prints one JSON object of observations; the Python test asserts on them. It drops requests on purpose, here, on the
// browser's side: the page sees a refused connection, and the server never hears of it.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, PART] = process.argv.slice(2);
const PORT = 9700 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_lost_"));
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
const { watch, rest, shown, says, go, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
// What's being dropped: requests of this method to this path, the first `left` of them (asked counts them all).
// unreadable: answered instead, with something that isn't JSON.
let drop = null;
const dropping = (method, at, left, unreadable = false) => (drop = { method, at, left, unreadable, asked: 0 });
function paused({ requestId, request }) {
  const mine = drop && request.method === drop.method && new URL(request.url).pathname === drop.at;
  if (mine) drop.asked++;
  const answer = !mine || drop.left-- <= 0 ? send("Fetch.continueRequest", { requestId })
    : drop.unreadable ? send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from("not JSON").toString("base64") })
    : send("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
  answer.catch(() => { });   // (the page has moved on)
}

async function requests(res) {
  // A read: Home's Looking ahead card, its first request lost.
  await go("#/accounts"); let d = dropping("GET", "/api/forecast", 1);
  await go("#/home"); await shown('[data-card="forecast"]', "Looking ahead"); res.read = { asked: d.asked };
  // A save: only its first request is lost, so one sent again would arrive and leave an account.
  d = dropping("POST", "/api/accounts", 1);
  const said = await ev(`api("POST", "/api/accounts", { name: "Sent twice", type: "Checking", opening_balance: "1" }).then(() => "saved", e => e.message)`);
  await rest(); res.save = { said, asked: d.asked };
}
async function settings(res) {
  const now = async d => ({ asked: d && d.asked, home: await ev(`document.querySelector('#tabs a[data-tab="home"]').textContent.trim()`), lang: await ev("S.ui.lang"), accent: await ev("S.ui.accent") });
  await says('#tabs a[data-tab="home"]', "Accueil"); res.before = await now();
  for (const [how, unreadable] of [["lost", false], ["unreadable", true]]) {
    const d = dropping("GET", "/api/settings", Infinity, unreadable);   // (every time: asking again doesn't help)
    await ev("loadBasics().then(() => render()).then(() => 1)"); await rest();
    res[how] = await now(d);
  }
}

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.method === "Fetch.requestPaused") paused(d.params); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/*" }] });
    await { requests, settings }[PART](res);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
