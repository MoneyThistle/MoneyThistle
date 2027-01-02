// Transfers between environments in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/cross_env_check.js <base> <chrome> <user> <password> <part> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, resized, signInForm, signedIn } = pageWaits(send, ev);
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

async function form(res) {
  const reg = async (acct, view_) => { if (view_) await view(view_); await go("#/home"); await go("#/accounts/" + acct); await shown("#entry #e_date", "the entry line"); };
  const kind = async k => { await click(`#entry [data-k="${k}"]`); await shown(`#entry [data-k="${k}"].on`, "the kind chosen"); };
  const unfold = async on => { if (await ev(`document.querySelector("#entry").classList.contains("compact")`) === on) await click("#e_more"); };
  const labels = () => ev(`[...document.querySelectorAll("#entry .row label")].filter(l => l.offsetWidth).map(l => l.textContent.trim())`);
  const ends = async () => [await picked("#e_from"), await picked("#e_to")];
  await reg(W.p_chk, "all"); await unfold(true);
  res.pill = await ev(`[...document.querySelectorAll("#entry .seg button")].map(b => [b.textContent.trim(), b.getAttribute("aria-pressed")])`);
  res.group = await ev(`document.querySelector("#entry .seg").getAttribute("aria-label")`);
  const extra = () => ev(`[...document.querySelectorAll("#e_cat option")].filter(o => /^(x|l|sh|e):/.test(o.value)).length`);
  res.categoriesOnly = [await extra()]; await kind("deposit"); res.categoriesOnly.push(await extra()); await kind("payment");
  // Typed as a withdrawal, then a transfer: what both have stays.
  await set("#e_date", await ev(`(() => { const d = new Date(todayISO() + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 4); return d.toISOString().slice(0, 10); })()`));
  await set("#e_amt", "18.25"); await set("#e_memo", "Kept"); await set("#e_st", "C");
  await kind("transfer");
  res.fields = await labels();
  res.kept = await ev(`({ date: document.querySelector("#e_date").value, amt: document.querySelector("#e_amt").value, memo: document.querySelector("#e_memo").value, st: document.querySelector("#e_st").value })`);
  const by = name => ev(`[...document.querySelectorAll("#e_to option")].find(o => o.textContent.trim() === ${J(name)}).value`);
  res.start = await ends();
  await set("#e_to", W.p_sav); res.pickTo = await ends();
  await set("#e_from", await by("Joint Checking")); res.pickFrom = await ends();
  await set("#e_from", W.p_chk); res.pickBoth = await ends();
  await set("#e_to", await by("Shop Checking")); res.pickToAgain = await ends();
  const box = () => ev(`(() => { const b = document.querySelector("#e_recvbox"); return b.offsetWidth ? document.querySelector("#e_recvlbl").textContent : false; })()`);
  res.arrives = [await box()];
  await set("#e_to", await by("Euro Savings")); res.arrives.push(await box());
  const rect = `(s => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })`;
  // (the bottom row's container holds all three buttons)
  const oneRow = `["#e_cp", "#e_stub", ".entry-attach .filepick"].every(s => document.querySelectorAll("#entry .entry-foot").length === 1 && document.querySelector("#entry .entry-foot " + s))`;
  res.layout = await ev(`({ oneRow: ${oneRow}, enter: ${rect}("#e_save"), attach: ${rect}("#entry .entry-attach .filepick:last-child"), cp: ${rect}("#e_cp"), stub: ${rect}("#e_stub"), other: [...document.querySelectorAll(".entry-other button")].map(b => b.textContent.trim()) })`);
  await set("#e_amt", "20"); await set("#e_recv", "18"); await set("#e_memo", "Euros"); await set("#e_st", "");
  await click("#e_save"); await settled(`[...document.querySelectorAll("#reg tr[data-id]")].some(r => r.textContent.includes("Euros"))`, "the transfer in the register");
  await kind("transfer"); await unfold(false);
  res.compactFields = await labels();
  await click("#e_cp"); await shown("#cp_bal", "the checkpoint form");
  res.checkpoint = await ev(`({ pills: [...document.querySelectorAll("#entry .seg button")].map(b => b.textContent.trim()), pressed: document.querySelectorAll('#entry .seg [aria-pressed="true"]').length })`);
  await click('#entry [data-k="transfer"]'); await shown("#e_from", "the Transfer form");
  res.checkpoint.back = await ev(`document.querySelector('#entry .seg [aria-pressed="true"]').textContent.trim()`);
  // Phones: Add a receipt still ends under Enter, and nothing sticks out.
  res.phone = {};
  for (const w of [390, 360]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: false }); await resized(w);
    res.phone[w] = await ev(`({ oneRow: ${oneRow}, enter: ${rect}("#e_save"), attach: ${rect}("#entry .entry-attach .filepick:last-child"), cp: ${rect}("#e_cp"), stub: ${rect}("#e_stub"), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth || document.querySelector("#entry").scrollWidth > document.querySelector("#entry").clientWidth + 1 })`);
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 1300, height: 1000, deviceScaleFactor: 1, mobile: false }); await resized(1300);
  // An entry whose other account isn't in view: looked at, whole; then with everything in view, changed.
  const row = async tid => { await ev(`document.querySelector('#reg tr[data-id="${tid}"]').cells[4].click(); 1`); await shown("#e_hist", "the entry, looked at"); };
  const seen = async () => ({ pressed: await ev(`document.querySelector('#entry .seg [aria-pressed="true"]').textContent.trim()`), from: await picked("#e_from"), to: await picked("#e_to"),
    note: await ev(`document.querySelector("#e_state").textContent.trim()`), open: await ev(`[...document.querySelectorAll("#entry .row input, #entry .row select")].filter(x => !x.disabled).length`),
    edit: await ev(`!!document.querySelector("#e_edit")`), del: await ev(`!!document.querySelector("#e_del")`), receipts: await ev(`!!document.querySelector("#e_att")`) });
  await reg(W.p_chk, "e:1"); await unfold(true); await kind("transfer"); res.one = (await names("#e_from")).sort();
  await row(W.x); res.blocked = await seen();
  await reg(W.p_chk, "all"); await row(W.x); res.free = await seen();
  for (const [tid, amt] of [[W.x, "41"], [W.s, "13"]]) {
    await row(tid); await click("#e_edit"); await shown("#e_cancel", "the entry, being edited"); await set("#e_amt", amt);
    await click("#e_save"); await settled(`!document.querySelector("#e_cancel") && !!document.querySelector("#e_save")`, "the change saved");
  }
  // Quick add.
  const quick = async v => { await view(v); await go("#/home"); await go("#/quick"); await click('[data-qk="move"]'); await shown("#qTo", "Quick add's transfer"); };
  await quick("e:1"); res.quickOne = (await names("#qAcct")).sort();
  await quick("all"); res.quickAll = await ev(`[...document.querySelectorAll("#qAcct optgroup")].map(g => g.label)`);
  await set("#qAcct", `e:${W.home}:${W.h_chk}`); await shown("#qTo", "its To list");
  await set("#qTo", `e:${W.biz}:${W.b_chk}`); await set("#qAmount", "9"); await click("#qSave");
  await settled(`document.querySelector("#qLast").textContent.includes("Shop Checking")`, "saved just now");
}

// An entry in progress, the environment bar and leaving the page.
async function progress(res) {
  const line = () => shown("#entry #e_date", "the entry line");
  const reg = async () => { await go("#/home"); await ev(`goEnv(1).then(() => 1)`); await go("#/accounts/" + W.p_chk); await line(); };
  const vals = () => ev(`(() => { const g = i => { const x = document.querySelector("#" + i); return x ? x.value : null; };
    return { kind: document.querySelector('#entry .seg [aria-pressed="true"]').dataset.k, date: g("e_date"), payee: g("e_payee"), memo: g("e_memo"), amt: g("e_amt"),
      editing: !!document.querySelector("#e_cancel"), note: (document.querySelector("#e_cleared") || {}).textContent }; })()`);
  const asking = () => ev(`(() => { const a = document.querySelector("#dlgAsk"); return a && a.open ? [...a.querySelectorAll(".dhead span, .dbody, button")].map(x => x.textContent.trim()) : null; })()`);
  const answer = async k => { await ev(`document.querySelector('#dlgAsk [data-pick="${k}"]').click(); 1`); await rest(); };
  // (not waited for: it may stop to ask)
  const start = async expr => { await ev(`${expr}; 1`); await rest(); };
  const sel = () => ev(`S.bar.state.sel`), hash = () => ev(`location.hash`);
  const by = name => ev(`[...document.querySelectorAll("#e_to option")].find(o => o.textContent.trim() === ${J(name)}).value`);
  const kind = async k => { await click(`#entry [data-k="${k}"]`); await shown(`#entry [data-k="${k}"].on`, "the kind chosen"); };
  const ends = async () => [await picked("#e_from"), await picked("#e_to")];
  const unload = () => ev(`(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`);
  await view("all"); await reg();
  if (await ev(`document.querySelector("#entry").classList.contains("compact")`)) await click("#e_more");
  const D = await ev(`(() => { const d = new Date(todayISO() + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 4); return d.toISOString().slice(0, 10); })()`);
  // A withdrawal, half typed, with a receipt picked: a view that still has the account keeps all of it.
  await set("#e_date", D); await set("#e_payee", "Half"); await set("#e_memo", "Note"); await set("#e_amt", "12.34");
  await ev(`(() => { const i = document.querySelector("#entry .entry-attach input[type=file]"), d = new DataTransfer(); d.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])], "r.png", { type: "image/png" })); i.files = d.files; i.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await settled(`document.querySelector("#e_pending").textContent.includes("r.png")`, "the receipt picked");
  await start(`barPick("e:1")`); await line();
  res.kept = { ask: await asking(), sel: await sel(), ...await vals(), receipt: await ev(`document.querySelector("#e_pending").textContent.includes("r.png")`) };
  // A transfer to an account the new view doesn't have: that pick goes, and the form says so.
  await start(`barPick("all")`); await line(); await kind("transfer"); await set("#e_to", await by("Shop Checking"));
  await start(`barPick("e:1")`); await line(); await settled(`!!document.querySelector("#e_cleared").textContent`, "the line about the pick");
  res.cleared = { ask: await asking(), ends: await ends(), ...await vals() };
  // One it does have stays.
  await set("#e_to", W.p_sav); res.noteGone = await ev(`document.querySelector("#e_cleared").textContent`);
  await start(`barPick("all")`); await line();
  res.stays = { ends: await ends(), ...await vals() };
  // A selection without the account: asked; staying changes nothing, leaving clears it.
  await start(`barPick("e:${W.home}")`);
  res.asked = await asking(); await answer("keep");
  res.keep = { sel: await sel(), ends: await ends(), ...await vals() };
  await start(`barPick("e:${W.home}")`); await answer("discard");
  res.left = { sel: await sel(), open: await ev(`!!entryOpen() || !!HELD`) };
  await view("all"); await reg(); res.after = await vals();
  // Another page, a link into another environment, and closing the tab.
  res.unload = [await unload()]; await set("#e_amt", "5"); res.unload.push(await unload());
  await start(`location.hash = "#/bills"`); res.page = [await asking(), await hash()]; await answer("keep");
  res.page.push(await hash(), (await vals()).amt);
  await ev(`(() => { const a = document.createElement("a"); a.id = "tEnv"; a.href = "#/accounts/${W.b_chk}"; a.dataset.goenv = ${W.biz}; a.dataset.goacct = ${W.b_chk}; view().append(a); return 1; })()`);
  await start(`document.querySelector("#tEnv").click()`); res.link = [!!await asking(), await ev(`S.env`)]; await answer("keep"); res.link.push(await ev(`S.env`));
  await start(`location.hash = "#/bills"`); await answer("discard"); await settled(`location.hash === "#/bills"`, "the other page");
  await reg(); res.cleanAmt = (await vals()).amt;
  // Nothing typed: the bar and the tabs as always (a kind alone isn't an entry to lose).
  await kind("deposit"); await start(`barPick("e:1")`); await line(); res.kindOnly = [await asking(), (await vals()).kind];
  await start(`location.hash = "#/bills"`); res.kindOnly.push(await asking(), await hash());
  // A view with Personal and Business, by its ticks: an edit of a transfer between them.
  await start(`barCreate("Two")`); await start(`barMember("e:${W.biz}", true)`); await start(`barClose()`);
  const two = await sel();
  const edit = async (tid, amt) => { await ev(`document.querySelector('#reg tr[data-id="${tid}"]').cells[4].click(); 1`); await shown("#e_edit", "the entry"); await click("#e_edit"); await shown("#e_cancel", "the edit"); if (amt) await set("#e_amt", amt); };
  await view("all"); await reg(); await edit(W.x, "55");
  await start(`barPick("${two}")`); await shown("#e_cancel", "the edit, carried"); res.both = { ask: await asking(), ends: await ends(), ...await vals() };
  await start(`barMember("e:${W.biz}", false)`); res.oneGone = !!await asking(); await answer("keep");
  res.member = [await ev(`barRes().envs.length`), (await vals()).amt];
  await start(`barPick("e:1")`); await answer("discard"); await line(); res.editLeft = { sel: await sel(), ...await vals() };
  // An edit inside the environment needs only this account.
  await view("all"); await reg(); await edit(W.s, "66"); await start(`barPick("e:1")`); await shown("#e_cancel", "the edit, carried");
  res.edit = { ask: await asking(), ...await vals() };
  await click("#e_save"); await settled(`!document.querySelector("#e_cancel") && !!document.querySelector("#e_save")`, "the change saved");
  res.saved = await unload();
  // An edit moved to an account the new view doesn't have: the new pick goes, not the entry's own account.
  await view("all"); await reg(); await edit(W.s); await set("#e_to", await by("Shop Checking"));
  await start(`barPick("e:1")`); await settled(`!!document.querySelector("#e_cleared").textContent`, "the line about the pick");
  res.moved = { ends: await ends(), ...await vals() };
  await click("#e_cancel"); res.back = await ends(); await click("#e_new"); await line();
  // The balance checkpoint form too.
  await click("#e_cp"); await shown("#cp_bal", "the checkpoint form"); await set("#cp_bal", "812.50");
  await start(`barPick("all")`); await shown("#cp_bal", "the checkpoint form, carried"); res.checkpoint = await ev(`document.querySelector("#cp_bal").value`);
}

const PARTS = { bills, form, progress };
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
    await PARTS[PART](res);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
