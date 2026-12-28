// What a check says when it fails, and its reload of a page that couldn't reach the server (tests/page_wait.js), in a real
// (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/failure_notice_check.js <base> <chrome> <user> <password>
// Prints one JSON object: what each failed wait said, and how often the page was reloaded; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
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
const { watch, until, rest, shown, says, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
// The server out of the page's reach, for requests to an address holding this text; none: within reach again.
const unreachable = (...urls) => send("Network.setBlockedURLs", { urls });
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
    await send("Page.enable"); await send("Runtime.enable"); await watch(); await send("Network.enable");
    // The page opens on "Can't reach": reloaded, the sign-in form comes. Never within reach: three reloads, then it says so.
    const lost = `document.querySelector("#view .notice.err") && document.querySelector("#view .notice.err").textContent.includes("Can't reach MoneyThistle")`;
    await unreachable("*/api/meta*"); await send("Page.navigate", { url: BASE + "/" }); await until(lost, "the notice");
    res.unreached = await gaveUp(signInForm);
    await until(lost, "the notice"); await unreachable();
    await ev(`window.__same = 1; 1`); await signInForm(); res.reloaded = await ev(`!window.__same`);
    // Within reach: never reloaded.
    await ev(`window.__same = 1; 1`); await signInForm(); res.kept = await ev(`!!window.__same`);
    res.quiet = await never();
    await signIn("not-the-password"); await rest();
    res.wrong = await ev(`document.querySelector("#signErr").textContent.trim()`);
    res.signIn = await never();
    // The same just after signing in, the form gone.
    await unreachable("*/api/me"); await signIn(PASS); await until(lost, "the notice"); await unreachable();
    await signedIn(); res.signedIn = await ev(`!!document.querySelector("#signOut") && !(${lost})`);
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
    // Toasts: an error one is remembered once it's gone, the last five of them; one that says it worked isn't.
    const toasts = async (...a) => { for (const [msg, err] of a) { await ev(`toast(${J(msg)}, ${!!err}); 1`); await rest(); } await ev(`document.getElementById("toast").className = ""; 1`); await rest(); };
    await toasts(["Saved"]); res.worked = await never();
    await toasts(["That didn't work", true]); res.toast = await never();
    await toasts(...[1, 2, 3, 4, 5].map(n => ["Refused " + n, true])); res.toasts = await never();
    // An error that isn't a wait's: told what the page showed too. A wait's own: not told it twice.
    res.other = await failed(new Error("Something broke"));
    await says('#tabs a[data-tab="home"]', "Home"); res.words = await gaveUp(() => says('#tabs a[data-tab="home"]', "Accueil"));
    let gave; await gaveUp(() => shown("#never", "something else").catch(e => { gave = e; })); res.once = await failed(gave);
  } catch (e) { res.error = await failed(e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
