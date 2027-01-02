// The tracker's Account list across environments (Mike's design, 2026-12-09), in a real (headless)
// Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/promo_env_check.js <base> <chrome> <user> <password> <away value> <move value> <promo id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, AWAY, MOVE, PID] = process.argv.slice(2);
const PORT = 9700 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_penv_"));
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
const { watch, rest, shown, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);
const toastText = () => ev(`[...document.querySelectorAll(".toast, #toast")].map(t => t.textContent.trim()).filter(Boolean).join(" | ")`);
const said = async text => { await poll(async () => (await toastText()).includes(text), `the message "${text}"`); await rest(); };
const options = () => ev(`[...document.querySelectorAll("#dlgBody [name=where] option")].map(o => [o.value, o.textContent.trim()])`);

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await ev(`barPick("all").then(() => 1)`); await rest();   // (the cards offered follow the view)
    res.env = await ev(`S.env`);
    await go("#/tools"); await shown("#promoAdd", "the tracker");
    // Add: with everything in view the list spans the editable environments; a card elsewhere files the promotion there.
    await ev(`document.querySelector("#promoAdd").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    res.addOptions = await options();
    await ev(`(() => { const b = document.querySelector("#dlgBody"); b.querySelector("[name=name]").value = "Sofa";
      b.querySelector("[name=balance]").value = "600"; b.querySelector("[name=end_date]").value = new Date(Date.now() + 200 * 864e5).toISOString().slice(0, 10);
      const s = b.querySelector("[name=where]"); s.value = ${JSON.stringify(AWAY)}; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await clickBtn("Add promotion"); await dialogShut(); await said("Promotion added");
    res.addToast = await toastText();
    res.addedHere = await ev(`GET("/api/promos").then(d => d.sections.flatMap(s => s.promos).map(p => p.name))`);
    res.envAfterAdd = await ev(`S.env`);
    // Edit: choosing a card in another environment moves the promotion there.
    await ev(`document.querySelector('[data-pedit="1:${PID}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    res.editOptions = await options();
    await ev(`(() => { const s = document.querySelector("#dlgBody [name=where]"); s.value = ${JSON.stringify(MOVE)}; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await clickBtn("Save"); await dialogShut(); await said("Promotion moved");
    res.moveToast = await toastText();
    res.leftHere = await ev(`GET("/api/promos").then(d => d.sections.flatMap(s => s.promos).map(p => p.name))`);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
