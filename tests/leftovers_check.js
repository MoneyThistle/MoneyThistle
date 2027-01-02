// The leftovers package in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/leftovers_check.js <base> <chrome> <user> <password> <part> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, PART, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_left_"));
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
const clickBtn = async label => { await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`); await rest(); };
const set = async (sel, v) => { await ev(`(() => { const s = document.querySelector(${J(sel)}); s.value = ${J(String(v))};
  for (const k of ["input", "change"]) s.dispatchEvent(new Event(k, { bubbles: true })); return 1; })()`); await rest(); };
// Real keys, so what the browser itself does with them counts.
const press = async (key, code) => {
  for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}) });
  await rest();
};
const asking = () => ev(`!!document.querySelector("#dlgAsk[open]")`);
const answer = async k => { await ev(`document.querySelector('#dlgAsk [data-pick="${k}"]').click(); 1`); await rest(); };

// An unfinished entry and what else is on the page: another row, the search, the filters.
async function drafts(res, part) {
  const typed = () => ev(`["e_payee", "e_amt"].map(i => (document.getElementById(i) || {}).value).join("|")`);
  const rows = () => ev(`document.querySelectorAll("#reg tr[data-key]").length`);
  const open = async hash => { await go("#/home"); await go(hash); await shown("#e_payee", "the entry line"); };
  const type = async () => { await set("#e_payee", "Half"); await set("#e_amt", "12.34"); };
  const picked = () => ev(`(document.querySelector("#reg tr.sel") || { dataset: {} }).dataset.id || (document.querySelector("#reg tr.sel") || { dataset: {} }).dataset.group || ""`);
  // act: what the person does. Asked; kept, all is as it was; asked again; left, it happens and the entry is gone.
  const both = async (act, state) => {
    await type();
    const out = { before: await state() };
    await act(); out.asked = await asking(); await answer("keep");
    out.kept = [await typed(), await state()];
    await act(); out.again = await asking(); await answer("discard");
    out.left = [await typed(), await state()];
    // Nothing typed: no question.
    return out;
  };
  const register = "#/accounts/" + W.chk;
  if (part === "filters") return filtering();
  // The register of an account someone shared (it arrives in Household).
  await ev(`barPick("all").then(() => goEnv(${W.home})).then(() => 1)`);
  await open("#/accounts/s" + W.share);
  res.shared = await both(() => click(`#reg tr[data-id="${W.sharedTx}"] td:nth-child(5)`), picked);
  await ev(`goEnv(1).then(() => 1)`);
  await open(register);
  res.row = await both(() => click(`#reg tr[data-id="${W.tx}"] td:nth-child(5)`), picked);
  await open(register);
  res.group = await both(() => click(`#reg tr[data-group="${W.group}"] td:nth-child(5)`), picked);
  await open(register);
  await click(`#reg tr[data-id="${W.tx}"] td:nth-child(5)`); res.clean = [await asking(), await picked()];
  // The search, with a real Enter.
  await open(register);
  res.search = await both(async () => { await set("#search", "Shop"); await ev(`document.querySelector("#search").focus(); 1`); await press("Enter", 13); }, rows);
  // Clearing it: the button, then Escape in the box.
  await shown("#regClear:not([hidden])", "the clear button");
  res.clear = await both(() => click("#regClear"), rows);
  await set("#search", "Shop"); await ev(`document.querySelector("#search").focus(); 1`); await press("Enter", 13);
  res.escape = await both(async () => { await ev(`document.querySelector("#search").focus(); 1`); await press("Escape", 27); }, rows);
  async function filtering() {
    await open(register);
    // Column filters: a tick (the box goes back when the entry is kept), an amount with Enter, a date.
    const panel = async key => { if (!await ev(`!!FPANEL && FPANEL.key === ${J(key)}`)) await click(`#reg [data-colf="${key}"]`); await shown(".fpanel .fp-title", "the filter panel"); };
    const filters = () => ev(`[document.querySelectorAll("#reg tr[data-key]").length, JSON.stringify(regFilterOf(${W.chk})), document.querySelectorAll(".fpanel input:checked").length]`);
    const unfilter = async () => { await ev(`closeFilterPanel(); REG_FILTERS[${W.chk}] = {}; 1`); await open(register); };
    res.tick = await both(async () => { await panel("payee"); await click('.fpanel [data-val="Shop"]'); }, filters);
    await unfilter();
    res.status = await both(async () => { await panel("status"); await click('.fpanel [data-st-f="C"]'); }, filters);
    await unfilter();
    res.amount = await both(async () => {
      await panel("amount"); await ev(`document.querySelector('.fpanel [data-am="equals"]').focus(); 1`);
      await send("Input.insertText", { text: "20" }); await press("Enter", 13);
    }, filters);
    await unfilter();
    res.date = await both(async () => { await panel("date"); await click('.fpanel [data-preset="last7"]'); }, filters);
    await unfilter();
    // "Filter to this Payee" from a row's menu.
    res.menu = await both(() => ev(`(() => { const r = document.querySelector('#reg tr[data-id="${W.tx}"]');
      r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
      [...document.querySelectorAll("button, [role=menuitem]")].find(b => b.textContent.trim() === "Filter to this Payee").click(); return 1; })()`).then(rest), filters);
  }
}

// A new account or loan in another environment, cancelled: the page works where it did.
async function create(res) {
  const state = () => ev(`({ env: S.env, nav: S.navEnv || null, share: S.shareCtx ? S.shareCtx.share_id : null, last: localStorage.getItem("hl-env"),
    accounts: S.accounts.map(a => a.name).sort(), hash: location.hash, title: (document.querySelector("#view h1") || {}).textContent, open: document.getElementById("dlg").open })`);
  const pick = async env => { await dialogOpen(); await set("#newEnvPick", env); await clickBtn("Continue"); await shown("#newWhere", "the form for something new"); };
  const start = async (kind, env) => { await click("#newAcct"); await click(`.newmenu [data-newkind="${kind}"]`); await pick(env); };
  const esc = () => press("Escape", 27);
  await ev(`barPick("all").then(() => 1)`); await go("#/accounts/" + W.chk);
  const was = res.was = await state();
  const kinds = res.kinds = await ev(`NEW_KINDS.map(k => k[0])`);
  const plain = kinds.find(k => k === "Checking") || kinds[0];
  await start(plain, W.home); res.during = (await state()).env;
  await clickBtn("Cancel"); res.cancel = await state();
  await start(plain, W.home); await esc(); res.escape = await state();
  await start(plain, W.home); await click("#dlgClose"); res.close = await state();
  await start("loan", W.home); await clickBtn("Cancel"); res.loan = await state();
  await start("loan", W.home); await esc(); res.loanEscape = await state();
  // The account form handing over to the loan's own: still the other environment, until that's cancelled.
  await start(plain, W.home); await set("#dlgBody [name=type]", "Loan"); await dialogOpen("New loan");
  res.handed = [(await state()).env, (await state()).open];
  await clickBtn("Cancel"); res.handedCancel = await state();
  // A new asset with a new loan: neither is saved until the loan is.
  if (kinds.includes("Asset")) {
    await start("Asset", W.home); await set("#dlgBody [name=name]", "Car"); await set("#dlgBody [name=loan_link]", "newloan");
    await clickBtn("Add account"); await dialogOpen("New loan"); res.asset = (await state()).env;
    await clickBtn("Cancel"); res.assetCancel = await state();
  }
  // The Loan Calculator's "Set up this loan": what's typed in it stays.
  await go("#/tools/loan"); await shown("#ltSetup", "the loan calculator"); const tools = await state();
  await set("#ltPriceIn", "10000"); await set("#ltApr", "6"); await settled(`!document.querySelector("#ltSetup").disabled`, "the loan worked out");
  await click("#ltSetup"); await pick(W.home); res.toolDuring = (await state()).env;
  await clickBtn("Cancel"); res.tool = [tools, await state(), await ev(`document.querySelector("#ltPriceIn").value`)];
  // From a shared account's register, with an entry typed: cancelling the question itself keeps it all.
  await ev(`goEnv(${W.home}).then(() => 1)`); await go("#/accounts/s" + W.share); await shown("#e_payee", "the shared register's entry line"); const shared = await state();
  await set("#e_payee", "Half"); await set("#e_amt", "9");
  await click("#newAcct"); await click(`.newmenu [data-newkind="${plain}"]`); await dialogOpen(); await clickBtn("Cancel"); await shown("#e_payee", "the entry line");
  res.shared = [shared, await state(), await ev(`document.querySelector("#e_payee").value + "|" + document.querySelector("#e_amt").value`)];
  await click("#newAcct"); await click(`.newmenu [data-newkind="${plain}"]`); await dialogOpen(); await set("#newEnvPick", W.biz); await clickBtn("Continue");
  if (await asking()) await answer("discard");
  await shown("#newWhere", "the form for something new"); res.sharedDuring = (await state()).env;
  await clickBtn("Cancel"); await shown("#e_payee", "the entry line"); res.sharedCancel = await state();
  // Saved: the switch is for good.
  await ev(`goEnv(1).then(() => 1)`); await go("#/accounts/" + W.chk); await start(plain, W.home); await set("#dlgBody [name=name]", "Vacation"); await clickBtn("Add account"); await dialogShut();
  res.saved = await state();
}

// What the screens work out from a typed amount, and the Copy split payment dialog.
async function cents(res) {
  const readout = sel => ev(`document.querySelector(${J(sel)}).textContent.trim()`);
  await ev(`barPick("e:1").then(() => 1)`);
  res.cents = await ev(`${J(W.typed)}.map(x => { const c = amountCents(x); return Number.isNaN(c) ? null : c; })`);
  // A deposit with a part in another account: its Total.
  await go("#/bills"); await ev(`NEW_PICK.newBill("deposit"); 1`); await dialogOpen();
  res.total = {};
  for (const [amount, part] of [["0.145", "0.125"], ["1.0050", ""]]) {
    await set("#dlgBody [name=amount]", amount);
    if (part) { await click("#addSplit"); await set("#billSplits .sp-amt", part); } else await click("#billSplits [data-delsplit]");
    if (!part) { await click("#addSplit"); await set("#billSplits .sp-amt", "0.145"); }
    res.total[amount] = await readout("#splitTotal");
  }
  await clickBtn("Cancel"); await dialogShut();
  // The split editor: 0.15 in two parts typed with half cents counts down to zero, and saves.
  const register = "#/accounts/" + W.chk;
  await go(register); await shown(`#reg tr[data-group="${W.smallGroup}"] [data-splittag]`, "the small split");
  await click(`#reg tr[data-group="${W.smallGroup}"] [data-splittag]`); await dialogOpen("Edit split");
  await set("#editSplit .rs-line:nth-child(1) [data-rs-amt]", "0.145"); await set("#editSplit .rs-line:nth-child(2) [data-rs-amt]", "0.05"); res.left = await readout("#editSplit .rs-left");
  await set("#editSplit .rs-line:nth-child(2) [data-rs-amt]", "0.125"); res.leftZero = await readout("#editSplit .rs-left");
  await clickBtn("Save"); await dialogShut();
  // The rebalance: its new amount and its counting line.
  await shown(`#reg tr[data-group="${W.smallGroup}"] [data-splittag]`, "the small split"); await click(`#reg tr[data-group="${W.smallGroup}"] td:nth-child(5)`);
  await click("#e_opensplit"); await dialogOpen("Split payment"); await set("#dlgBody [name=amount]", "0.345"); await clickBtn("Save"); await dialogOpen("Edit split");
  res.rebalance = [await readout("#rebalWhy b"), await readout("#editSplit .rs-left")];
  await set("#editSplit .rs-line:nth-child(1) [data-rs-amt]", "0.215"); res.rebalance.push(await readout("#editSplit .rs-left"));
  await clickBtn("Save"); await dialogShut();
  // Balancing: the Difference, for a statement balance typed with half a cent, either sign.
  await click("#recon"); await dialogOpen("Balance"); await ev(`document.querySelectorAll("#dlgBody [data-r]").forEach(c => { c.checked = false; }); 1`);
  res.start = await readout("#rstart span"); res.diff = [];
  for (const v of ["0.145", "-0.145", "1.0050"]) { await set("#dlgBody [name=statement_balance]", v); res.diff.push(await readout("#rdiff")); }
  await clickBtn("Cancel"); await dialogShut();
  // Quick add says what it saved.
  await go("#/quick"); await shown("#qAmount", "Quick add"); await set("#qAmount", "1.0050"); await set("#qPayee", "Quick"); await click("#qSave");
  await settled(`document.querySelector("#qLast").textContent.includes("Quick")`, "saved just now"); res.quick = await readout("#qLast");
  // Copying a payment with a part that's a transfer.
  await go(register); await shown(`#reg tr[data-group="${W.mixed}"]`, "the mixed payment");
  await ev(`GET("/api/transactions?account=${W.chk}").then(l => copyGroupDialog(S.accounts.find(a => a.id === ${W.chk}), l.find(t => t.group_id === ${W.mixed}), () => render())); 1`);
  await dialogOpen("Copy split payment");
  res.copy = await ev(`[...document.querySelectorAll("#dlgBody .copyline")].map(l => { const s = l.querySelector("select");
    return { groups: s && [...s.querySelectorAll("optgroup")].map(g => g.label), values: s && [...s.options].map(o => o.value).filter(v => v && !/^\\d+$/.test(v)), picked: s && s.selectedOptions[0].textContent.trim(),
      note: s ? null : l.querySelector("span.small").innerText.trim() }; })`);
  await set("#dlgBody [name=cat_0]", W.other); await clickBtn("Save"); await dialogShut();
}

// The checkpoint box's keyboard, the read-only views' labels, and the entry card's width.
async function forms(res) {
  const register = "#/accounts/" + W.chk;
  await ev(`barPick("e:1").then(() => 1)`); await go(register); await shown("#e_payee", "the entry line");
  const pairs = () => ev(`(() => { const el = document.querySelector("#entry"), labels = [...el.querySelectorAll("label")];
    return { labels: labels.map(l => l.textContent.trim()), paired: labels.every(l => l.htmlFor && l.control && el.contains(l.control) && document.querySelectorAll("#" + l.htmlFor).length === 1),
      inputs: [...el.querySelectorAll(".row input, .row select")].every(i => i.id && i.labels.length === 1) }; })()`);
  const view = async gid => { await click(`#reg tr[data-group="${gid}"] td:nth-child(5)`); return pairs(); };
  res.split = await view(W.group); res.mixed = await view(W.mixed); res.stub = await view(W.stub);
  await open();
  await click("#e_cp"); await shown("#cp_bal", "the checkpoint form");
  res.checkpoint = await ev(`(() => { const b = document.querySelector("#cp_bal"); return { mode: b.getAttribute("inputmode"), im: b.inputMode, signed: b.matches("[data-signed]"), amount: isAmountField(b) }; })()`);
  await ev(`document.querySelector("#cp_bal").focus(); 1`); await send("Input.insertText", { text: "-12.50" }); res.checkpoint.typed = await ev(`document.querySelector("#cp_bal").value`);
  await ev(`document.querySelector("#cp_bal").value = ""; 1`);
  // The entry card, at a window's width and with its column held to a width of its own: how far it sticks out.
  async function open() { await go("#/home"); await go(register); await shown("#e_payee", "the entry line"); }
  const size = async w => { await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false }); await resized(w); };
  const over = () => ev(`(() => { const e = document.querySelector("#entry"), c = e.closest(".card"), k = e.querySelector(".kind"); return [k.scrollWidth - k.clientWidth, e.scrollWidth - e.clientWidth, c.scrollWidth - c.clientWidth]; })()`);
  res.width = {};
  for (const [w, col] of W.widths) {
    await size(w); await open();
    await ev(`(() => { const g = document.querySelector("#view .grid.side"); g.style.gridTemplateColumns = ${col} ? "minmax(0, 1fr) ${col}px" : ""; return 1; })()`); await rest();
    const at = res.width[w + (col ? "/" + col : "")] = {};
    for (const open of [false, true]) {
      await ev(`(() => { if (foldOpen("entry") !== ${open}) document.querySelector("#e_more").click(); return 1; })()`); await rest();
      const say = async k => { at[k + (open ? " open" : "")] = await over(); };
      for (const k of ["payment", "transfer"]) { await click(`#entry [data-k="${k}"]`); await say(k); }
      await click('#entry [data-k="payment"]');
      await click(`#reg tr[data-id="${W.tx}"] td:nth-child(5)`); await say("viewing");
      await click("#e_edit"); await say("editing"); await click("#e_cancel");
      await click(`#reg tr[data-group="${W.group}"] td:nth-child(5)`); await say("split"); await click("#e_new");
    }
  }
}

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
    await { drafts, filters: drafts, create, cents, forms }[PART](res, PART);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
