// Transfers between environments in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/cross_env_check.js <base> <chrome> <user> <password> <part> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, PART, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 9000 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_cross_"));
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
const J = JSON.stringify;
const click = async sel => { await ev(`document.querySelector(${J(sel)}).click(); 1`); await rest(); };
const clickBtn = label => ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`);
const buttons = () => ev(`[...document.querySelectorAll("#dlgFoot button")].map(b => b.textContent.trim())`);
// Choose or type something, as a person's change would be heard.
const set = async (sel, v) => { await ev(`(() => { const s = document.querySelector(${J(sel)}); s.value = ${J(String(v))};
  for (const k of ["input", "change"]) s.dispatchEvent(new Event(k, { bubbles: true })); return 1; })()`); await rest(); };
const view = async key => { await ev(`barPick(${J(key)}).then(() => 1)`); await rest(); };
const names = sel => ev(`[...document.querySelectorAll(${J(sel)} + " option")].filter(o => o.value).map(o => o.textContent.trim())`);
const picked = sel => ev(`(() => { const s = document.querySelector(${J(sel)}); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent.trim() : null; })()`);
const F = "#dlgBody [name=account_id]", T = "#dlgBody [name=to_account_id]";

async function bills(res) {
  await view("all"); await go("#/bills/all");
  const editor = () => ev(`(() => { const n = document.querySelector("#crossNote"); return { note: n ? n.textContent : "",
    open: [...document.querySelectorAll("#dlgBody input, #dlgBody select")].filter(x => !x.disabled).length }; })()`);
  const openRow = async text => { await ev(`(() => { [...document.querySelectorAll("[data-row]")].find(r => r.textContent.includes(${J(text)})).click(); return 1; })()`); await dialogOpen(); };
  // Both of its accounts in view: it opens to change.
  await openRow("Shared cost");
  res.open = { ...await editor(), buttons: await buttons() };
  await clickBtn("Cancel"); await dialogShut();
  // Household alone: the whole transfer, read-only, and why.
  await view("e:" + W.home); await go("#/bills/all"); await openRow("Shared cost");
  res.locked = { ...await editor(), buttons: await buttons(), picks: [await picked(F), await picked(T)] };
  await clickBtn("Close"); await dialogShut();
  // One environment in view: its accounts.
  await view("e:1"); await go("#/bills");
  await ev(`NEW_PICK.newBill("transfer"); 1`); await dialogOpen();
  res.one = await names(F);
  await clickBtn("Cancel"); await dialogShut();
  // All: every environment's, no question asked; a currency difference asks what arrives.
  await view("all"); await go("#/bills");
  await click("#newBill"); await click('.newmenu [data-newkind="transfer"]'); await dialogOpen();
  res.asked = await ev(`!!document.querySelector("#newEnvPick")`);
  res.all = await ev(`[...document.querySelectorAll(${J(F)} + " optgroup")].map(g => g.label + ": " + [...g.children].map(o => o.textContent.trim()).sort().join(", "))`);
  const usually = () => ev(`(() => { const x = document.querySelector("#dlgBody .xcur"); return x.style.display === "none" ? false : document.querySelector("#xcurLabel").textContent; })()`);
  await set(F, W.p_chk); await set(T, `e:${W.biz}:${W.b_chk}`);
  const same = await usually();
  await set(T, await ev(`[...document.querySelectorAll(${J(T)} + " option")].find(o => o.textContent.trim() === "Euro Account").value`));
  res.arrives = [same, await usually()];
  // Saved from Household to Business while working in Personal.
  await set(F, `e:${W.home}:${W.h_chk}`); await set(T, `e:${W.biz}:${W.b_chk}`);
  await set("#dlgBody [name=payee]", "New move"); await set("#dlgBody [name=amount]", "25");
  await clickBtn("Save"); await dialogShut();
  const count = env => ev(`api("GET", "/api/bills?days=31", undefined, { env_id: ${env} }).then(d => d.bills.length)`);
  // A bill for Business, then paid from Household: it moves.
  await click("#newBill"); await click('.newmenu [data-newkind="bill"]'); await dialogOpen();
  await set("#dlgBody [name=payee]", "Phone"); await set("#dlgBody [name=amount]", "30"); await set(F, `e:${W.biz}:${W.b_chk}`);
  await clickBtn("Save"); await dialogShut();
  await go("#/bills/all"); await openRow("Phone");
  await set(F, await ev(`[...document.querySelectorAll(${J(F)} + " option")].find(o => o.textContent.trim() === "Joint Checking").value`));
  await clickBtn("Save"); await dialogShut();
  res.moved = await ev(`Promise.all([1, ${W.home}, ${W.biz}].map(e => api("GET", "/api/bills?days=31", undefined, { env_id: e }).then(d => d.bills.some(b => b.payee === "Phone") ? e : 0))).then(x => x.reduce((a, b) => a + b))`);
  await ev(`api("GET", "/api/bills?days=31", undefined, { env_id: ${W.home} }).then(d => api("DELETE", "/api/bills/" + d.bills.find(b => b.payee === "Shared cost").id, undefined, { env_id: ${W.home} })).then(() => 1)`);
  res.cards = { Personal: await count(1), Household: await count(W.home), Business: await count(W.biz) };
}

const PARTS = { bills };
(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await PARTS[PART](res);
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
