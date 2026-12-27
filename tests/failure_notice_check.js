// A wait that gives up quotes the error notices showing on the page (tests/page_wait.js), in a real
// (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/failure_notice_check.js <base> <chrome> <user> <password>
// Prints one JSON object: what each failed wait said; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS] = process.argv.slice(2);
const PORT = 8600 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_said_"));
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
const { watch, until, rest, shown, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
const signIn = pass => ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(pass)}; f.querySelector("button.primary").click(); return 1; })()`);
// What a wait that never ends well says. Its 30 s are passed at ten times the speed.
async function gaveUp(wait) {
  const now = Date.now, from = now();
  Date.now = () => from + (now() - from) * 10;
  try { await wait(); return ""; } catch (e) { return e.message; } finally { Date.now = now; }
}
const never = () => gaveUp(() => shown("#never", "something else"));

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    res.quiet = await never();
    await signIn("not-the-password"); await rest();
    res.wrong = await ev(`document.querySelector("#signErr").textContent.trim()`);
    res.signIn = await never();
    await signIn(PASS); await signedIn();
    await go("#/settings/people"); await shown("#newEnv", "People & access");
    await ev(`document.querySelector("#newEnv").click(); 1`); await dialogOpen("New environment");
    await ev(`dialogError(new Error("The name is taken")); 1`); await rest();
    res.dialog = await never();
    res.fromNode = await gaveUp(() => poll(() => false, "a new file"));
    // (a page that never rests)
    await ev(`window.__spin = setInterval(() => { document.body.dataset.spin = Math.random(); }, 20); 1`);
    await until(`!!document.body.dataset.spin`, "the page changing");
    res.rest = await gaveUp(rest);
    await ev(`clearInterval(window.__spin); 1`); await rest();
    await ev(`(() => { const n = document.createElement("div"); n.className = "notice err"; n.id = "extra"; n.textContent = "No such account"; document.querySelector("#view").prepend(n); return 1; })()`); await rest();
    res.two = await never();
    await ev(`document.querySelector("#extra").remove(); document.getElementById("dlg").close(); 1`); await dialogShut();
    res.after = await never();
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
