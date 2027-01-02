// The tracker gathered across environments (Mike's ruling, 2026-12-09), in a real (headless) Chrome
// against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/tracker_merge_check.js <base> <chrome> <user> <password> <json>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS);
const PORT = 9600 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_merge_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1200", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const key = async k => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 27 }); };
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);
const toastText = () => ev(`[...document.querySelectorAll(".toast, #toast")].map(t => t.textContent.trim()).filter(Boolean).join(" | ")`);
const heads = () => ev(`[...document.querySelectorAll(".promo-sechead h3")].map(h => h.textContent.replace(/\\s+/g, " ").trim())`);
const rows = () => ev(`[...document.querySelectorAll("tr.promo-row td:first-child")].map(t => t.textContent.trim())`);
const fill = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const toTools = async env => { await ev(`goEnv(${env}).then(() => { location.hash = "#/home"; return 1; })`); await rest();
  await go("#/tools"); await shown("#promoAdd", "the tracker"); };
const said = async text => { await poll(async () => (await toastText()).includes(text), `the message "${text}"`); await rest(); };

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1200, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await toTools(1);
    const sofaKey = `${W.home}:${W.sofa}`;
    res.personal = { heads: await heads(), grand: await ev(`[...document.querySelectorAll(".promo-grandfig")].map(b => b.textContent.trim())`),
      sofaPayment: await ev(`document.querySelector('tr[data-promo="${sofaKey}"]').cells[4].textContent.trim()`) };
    // In place, on Household's promotion, from Personal.
    await ev(`(() => { const i = document.querySelector('[data-pbal="${sofaKey}"]'); i.focus(); i.select(); document.execCommand("delete"); return 1; })()`);
    for (const ch of "250") await ev(`document.execCommand("insertText", false, ${JSON.stringify(ch)}); 1`);
    await key("Enter");
    await settled(`document.querySelector('tr[data-promo="${sofaKey}"]').cells[4].textContent.trim() !== ${JSON.stringify(res.personal.sofaPayment)}`, "the payment worked out again");
    res.afterEdit = { payment: await ev(`document.querySelector('tr[data-promo="${sofaKey}"]').cells[4].textContent.trim()`) };
    // Add to Household's card (its section) from Personal.
    const rewardsSec = await ev(`document.querySelector('.promo-sec[data-penv="${W.home}"]').dataset.psec`);
    await ev(`document.querySelector("#promoAdd").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    await fill("#dlgBody [name=name]", "Chair"); await fill("#dlgBody [name=balance]", "90"); await fill("#dlgBody [name=end_date]", W.end);
    await fill("#dlgBody [name=where]", "s:" + rewardsSec);
    await clickBtn("Add promotion"); await dialogShut(); await said("Promotion added to Rewards Card");
    res.added = { toast: await toastText(), rows: await rows() };
    // A typed name: which environment it lives in is asked; Household chosen while standing in Personal.
    await ev(`document.querySelector("#promoAdd").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    await fill("#dlgBody [name=where]", "new");
    res.typed = { envOptions: await ev(`[...document.querySelectorAll("#dlgBody [name=env] option")].map(o => o.textContent.trim())`),
      envShown: await ev(`!document.querySelector("#promoEnv").hidden`) };
    await fill("#dlgBody [name=name]", "Lamp"); await fill("#dlgBody [name=balance]", "80"); await fill("#dlgBody [name=end_date]", W.end);
    await fill("#dlgBody [name=section_name]", "Store card"); await fill("#dlgBody [name=env]", String(W.home));
    await clickBtn("Add promotion"); await dialogShut(); await said("Promotion added to Store card");
    res.typed.toast = await toastText();
    // Edited to Personal: it moves home.
    const lampKey = await ev(`[...document.querySelectorAll("tr.promo-row")].find(r => r.cells[0].textContent.trim() === "Lamp").dataset.promo`);
    await ev(`document.querySelector('[data-pedit="${lampKey}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=env]", "the environment it's in");
    await fill("#dlgBody [name=env]", "1");
    await clickBtn("Save"); await dialogShut(); await said("Promotion moved");
    res.moved = { toast: await toastText() };
    // In the view-only environment: its own tracker, read only.
    // (chosen in the environment bar: what's in view decides, 2026-12-10)
    await ev(`barPick("e:${W.anas}").then(() => { location.hash = "#/home"; return 1; })`); await rest();
    await go("#/tools"); await shown(".promo-sec", "the tracker");
    res.viewOnly = { heads: await heads(), inputs: await ev(`document.querySelector(".promo-sec").querySelectorAll("input, [data-pedit]").length`) };
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
