// Enter in a dialog confirms it, never closes it alone (finding 59), in a real (headless) Chrome against
// a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/dialog_enter_check.js <base> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS] = process.argv.slice(2);
const PORT = 9800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_enter_"));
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
// (a real Enter, as the keyboard sends it: it's what makes the browser submit a form)
const enter = async () => {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
};
const typeInto = async (sel, text) => {
  await ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.select && i.select(); return 1; })()`);
  await send("Input.insertText", { text });
};
const open = () => ev(`document.getElementById("dlg").open`);
const err = () => ev(`(() => { const e = document.querySelector("#dlgErr"); return e && !e.hidden ? e.textContent.trim() : ""; })()`);
const envNames = () => ev(`fetch("/api/me").then(r => r.json()).then(m => m.envs.map(e => e.name))`);

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await go("#/settings/people"); await shown("#newEnv", "People & access");
    // 1. New environment: type the name, press Enter: created.
    await ev(`document.querySelector("#newEnv").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=name]", "the name box");
    await typeInto("#dlgBody [name=name]", "Cabin");
    await enter(); await dialogShut();
    await poll(async () => (await envNames()).includes("Cabin"), "Cabin among the environments"); await rest();
    res.create = { open: await open(), envs: await envNames() };
    // 2. Rename environment: Enter saves the new name.
    await go("#/settings/people"); await shown("[data-rename]", "People & access");
    const cabin = await ev(`fetch("/api/me").then(r => r.json()).then(m => m.envs.find(e => e.name === "Cabin").id)`);
    await shown(`[data-rename="${cabin}"]`, "Cabin's Rename");
    await ev(`document.querySelector('[data-rename="${cabin}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=name]", "the name box");
    await typeInto("#dlgBody [name=name]", "Lake House");
    await enter(); await dialogShut();
    await poll(async () => (await envNames()).includes("Lake House"), "Lake House among the environments"); await rest();
    res.rename = { open: await open(), envs: await envNames() };
    // 3. An invalid value: the error shows and the dialog stays open, as a click on Create would.
    await go("#/settings/people"); await shown("#newEnv", "People & access");
    await ev(`document.querySelector("#newEnv").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=name]", "the name box");
    await ev(`document.querySelector("#dlgBody [name=name]").focus(); 1`);
    await enter(); await poll(err, "the error in the dialog"); await rest();
    res.invalid = { open: await open(), error: await err(), envs: await envNames() };
    await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(b => b.textContent.trim() === "Cancel").click(); return 1; })()`); await dialogShut();
    // 4. No primary button: Enter does nothing, the dialog stays open.
    await ev(`window._dlgDone = "pending"; dialog("Just looking", '<label>Note</label><input name="note">', [{ label: "Close", value: "closed" }]).then(v => { window._dlgDone = v; }); 1`);
    await dialogOpen("Just looking");
    await typeInto("#dlgBody [name=note]", "hello");
    await enter(); await rest();   // (nothing should happen: whatever Enter set off has finished)
    res.noPrimary = { open: await open(), result: await ev("window._dlgDone") };
    await ev(`document.querySelector("#dlgFoot button").click(); 1`); await dialogShut();
    // 5. A form with several fields: Enter neither runs the action nor closes it (as before).
    await ev(`window._ran = 0; window._dlgDone = "pending"; dialog("Two fields", '<label>A</label><input name="a"><label>B</label><input name="b">',
      [{ label: "Cancel", value: false }, { label: "Save", cls: "primary", action: async () => { window._ran++; return true; } }]).then(v => { window._dlgDone = v; }); 1`);
    await dialogOpen("Two fields");
    await typeInto("#dlgBody [name=a]", "x");
    await enter(); await rest();   // (nor here)
    res.multi = { open: await open(), ran: await ev("window._ran"), result: await ev("window._dlgDone") };
    await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(b => b.textContent.trim() === "Save").click(); return 1; })()`); await dialogShut();
    res.multi.afterClick = { open: await open(), ran: await ev("window._ran") };
    // 6. Escape and the ✕ still close it (the unsaved-changes guard asks first when something was typed).
    await ev(`dialog("Escape test", '<label>Name</label><input name="n">', [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async () => true }]); 1`);
    await dialogOpen("Escape test");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await dialogShut();
    res.escape = { open: await open() };
    await ev(`dialog("Guard test", '<label>Name</label><input name="n">', [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async () => true }]); 1`);
    await dialogOpen("Guard test");
    await typeInto("#dlgBody [name=n]", "typed");
    await ev(`document.querySelector("#dlgClose").click(); 1`);
    await settled(`!!(document.getElementById("dlgAsk") && document.getElementById("dlgAsk").open)`, "the question about unsaved changes");
    res.guard = { asked: await ev(`!!(document.getElementById("dlgAsk") && document.getElementById("dlgAsk").open)`) };
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
