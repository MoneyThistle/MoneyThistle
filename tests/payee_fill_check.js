// A payee's fill-in in the register's entry line keeps what was already entered (the date most of all), and
// so do the Withdrawal and Deposit buttons, in a real (headless) Chrome against a test server. Run by
// tests/test_app.py:
//   node --experimental-websocket tests/payee_fill_check.js <base> <chrome> <user> <password> <account id> <entry id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, ACCT, ENTRY] = process.argv.slice(2);
const PORT = 9800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_payee_"));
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
const { watch, rest, shown, settled, go, leave, signInForm, signedIn } = pageWaits(send, ev);
const key = async (k, code) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }); };
const form = () => ev(`({ date: document.querySelector("#e_date").value, num: document.querySelector("#e_num").value, payee: document.querySelector("#e_payee").value,
  memo: document.querySelector("#e_memo").value, amt: document.querySelector("#e_amt").value, cat: document.querySelector("#e_cat").value,
  kind: (document.querySelector("#entry [data-k].on") || { dataset: {} }).dataset.k })`);
// Typed as a person does, into the box; a date is picked (its box takes no plain text).
const type = async (sel, text) => {
  await ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.select(); return 1; })()`);
  if (text) await send("Input.insertText", { text }); else await key("Delete", 46);
};
const pickDate = v => ev(`(() => { const d = document.querySelector("#e_date"); d.value = ${JSON.stringify(v)}; for (const t of ["input", "change"]) d.dispatchEvent(new Event(t, { bubbles: true })); return 1; })()`);
// A new entry with everything but the payee and the category; the payee typed last, then on to the category.
const fresh = async () => { await leave("#/home"); await go("#/accounts/" + ACCT); await shown("#entry #e_payee", "the entry line"); };
const start = async (date, amount) => {
  await fresh(); await pickDate(date); await type("#e_num", "1042"); await type("#e_memo", "Backfilled"); if (amount) await type("#e_amt", amount);
};
const payee = async name => { await type("#e_payee", name); await key("Tab", 9); };
const PAST = "2026-09-11";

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
    await go("#/accounts/" + ACCT); await shown("#entry #e_payee", "the entry line");
    // (Simple folds the number and memo away: unfolded, as a person using them has them)
    if (await ev(`document.querySelector("#entry").classList.contains("compact")`)) await ev(`document.querySelector("#e_more").click(); 1`);
    await shown("#entry:not(.compact)", "every field of the entry line");
    res.start = await form();
    // 1. The payee's last category and amount fill in; the date, number and memo stay (typed in another case).
    await start(PAST); await payee("paypal - chewy");
    await settled(`document.querySelector("#e_amt").value !== ""`, "the payee's last amount filled in");
    res.filled = await form();
    // ...and it is entered on that date.
    await ev(`document.querySelector("#e_save").click(); 1`);
    await settled(`document.querySelector("#e_payee").value === "" && [...document.querySelectorAll("#reg tr[data-id]")].some(r => r.textContent.includes("Backfilled"))`, "the entry in the register");
    // 2. A payee last paid in: the kind switches to Deposit; the rest stays.
    await start(PAST); await payee("Employer");
    await settled(`document.querySelector("#e_amt").value !== ""`, "the payer's last amount filled in");
    res.deposit = await form();
    // 3. An amount already typed: it stays, and only the category fills.
    await start(PAST, "7.25"); await payee("Paypal - Chewy");
    await settled(`document.querySelector("#e_cat").value !== ""`, "the payee's last category filled in");
    res.typedAmount = await form();
    // 4. The kind buttons keep all five fields, there and back.
    await start(PAST, "7.25"); await type("#e_payee", "Somebody new");
    await ev(`document.querySelector('#entry [data-k="deposit"]').click(); 1`); await shown('#entry [data-k="deposit"].on', "Deposit chosen");
    res.toDeposit = await form();
    await ev(`document.querySelector('#entry [data-k="payment"]').click(); 1`); await shown('#entry [data-k="payment"].on', "Withdrawal chosen");
    res.toPayment = await form();
    // 5. An entry being edited: another payee fills in nothing.
    await fresh();
    await ev(`document.querySelector('#reg tr[data-id="${ENTRY}"]').cells[4].click(); 1`); await shown("#e_edit", "the entry, looked at");
    await ev(`document.querySelector("#e_edit").click(); 1`); await shown("#e_cancel", "the entry, being edited");
    res.editBefore = await form();
    await payee("Paypal - Chewy"); await rest();   // (nothing should happen)
    res.editAfter = await form();
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
