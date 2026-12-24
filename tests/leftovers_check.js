// The leftovers package in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/leftovers_check.js <base> <chrome> <user> <password> <part> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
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
    await { drafts, filters: drafts, create }[PART](res, PART);
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
