// Sign out and Shut down in the header: in the bar on wide screens, in the Menu on narrow ones,
// checked in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/menu_actions_check.js <base url> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS] = process.argv.slice(2);
const PORT = 9800 + Math.floor(Math.random() * 150);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_menu_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
const { watch, shown, resized, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
// What a person can see: displayed, with a size, and not inside something hidden.
const seen = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false;
  const r = e.getBoundingClientRect(); return !!(r.width && r.height && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden"); })()`;
const state = () => ev(`({ menuMode: document.querySelector("header.top").classList.contains("menu"),
  menuBtn: ${seen("#menuBtn")}, barSignOut: ${seen("#envbar #signOut")}, barShutDown: ${seen("#envbar #shutDown")},
  menuSignOut: ${seen("#menuSignOut")}, menuShutDown: ${seen("#menuShutDown")},
  picker: !!document.querySelector("#envbar .who"), docWidth: document.documentElement.scrollWidth, innerWidth })`);
const signIn = async () => {
  await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
  await signedIn();
};

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    // Desktop: the bar has them; the menu's copies don't show.
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await signIn();
    res.desktop = await state();
    // A phone (390px): the bar doesn't show them; the Menu does, after the tabs.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await resized(390); await ev(`layoutHeader(); 1`); await shown("header.top.menu", "the header with its Menu button");
    res.phoneClosed = await state();
    await ev(`document.querySelector("#menuBtn").click(); 1`); await shown("header.top.open", "the menu, open");
    res.phoneOpen = await state();
    res.order = await ev(`(() => { const nav = document.querySelector("nav.tabs"); const kids = [...nav.children];
      const last = kids.filter(k => k.tagName === "A").pop(), box = document.querySelector("#menuActions");
      return { afterTabs: kids.indexOf(box) > kids.indexOf(last), divider: getComputedStyle(box).borderTopStyle,
        labels: [...box.querySelectorAll("button")].map(b => b.textContent.trim()) }; })()`);
    // Shut down from the Menu: its own confirmation, unchanged (declined here), and the menu closes.
    await ev(`document.querySelector("#menuShutDown").click(); 1`); await dialogOpen();
    res.shutAsk = await ev(`(() => { const d = document.getElementById("dlg"); return d && d.open ? document.querySelector("#dlgBody").textContent.trim() : null; })()`);
    res.menuClosedAfterShut = !(await ev(`document.querySelector("header.top").classList.contains("open")`));
    await ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => /cancel|no|keep/i.test(x.textContent)); if (b) b.click(); else document.getElementById("dlg").close(); return 1; })()`);
    await dialogShut();
    res.stillUp = await ev(`fetch("/api/meta").then(r => r.ok).catch(() => false)`);
    // Sign out from the Menu: the sign-in screen.
    await ev(`document.querySelector("#menuBtn").click(); 1`); await shown("header.top.open", "the menu, open");
    await ev(`document.querySelector("#menuSignOut").click(); 1`); await signInForm();
    res.signedOut = await ev(`(async () => ({ signIn: !!document.querySelector("#signForm"), me: await fetch("/api/me").then(r => r.status),
      menuActions: !!document.querySelector("#menuActions") }))()`);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
