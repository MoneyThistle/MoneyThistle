// Duet Package 5's screens in a real (headless) Chrome against a test server: Skip inside the record
// dialog (finding 61), the account name's placeholder (finding 75), the budget's "Not in the budget"
// line (finding 81) and the CSV review's "Check the columns" (the addendum to finding 69). Run by
// tests/test_app.py:
//   node --experimental-websocket tests/pkg5_screens_check.js <base> <chrome> <user> <password> <account id> <month>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, ACCT, MONTH] = process.argv.slice(2);
const PORT = 9200 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_pkg5_"));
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
const buttons = () => ev(`[...document.querySelectorAll("#dlgFoot button")].map(b => b.textContent.trim())`);
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); b.click(); return 1; })()`);
const pick = (key, v) => ev(`(() => { const s = document.querySelector('[data-map="${key}"]'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const mapping = () => ev(`Object.fromEntries([...document.querySelectorAll("[data-map]")].map(s => [s.dataset.map, s.value]))`);
const reviewPayees = () => ev(`[...document.querySelectorAll(".imp-review tr td:nth-child(2)")].map(t => t.textContent.trim().split("\\n")[0].trim())`);
const dlgTitle = () => ev(`document.getElementById("dlg").open ? document.querySelector("#dlgTitle").textContent : ""`);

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

    // ----- Skip in the record dialog: none on the rows; Enter's dialog has it beside Record and Cancel.
    await go("#/bills"); await shown(".duerow [data-enter]", "what's due");
    res.rowSkips = await ev(`[...document.querySelectorAll(".duerow button")].filter(b => /skip/i.test(b.textContent)).length`);
    await ev(`(() => { const b = [...document.querySelectorAll(".duerow [data-enter]")].find(x => x.closest("tr").textContent.includes("Power")); b.click(); return 1; })()`);
    await dialogOpen(); await shown("#dlgFoot button", "the dialog's buttons");
    res.recordButtons = await buttons();
    await clickBtn("Skip this occurrence"); await dialogShut();
    await settled(`document.querySelector("#toast").textContent.includes("Skipped")`, "the message that it was skipped");
    res.afterSkip = await ev(`({ open: document.getElementById("dlg").open, toast: (document.querySelector("#toast") || {}).textContent || "" })`);
    // (the payee opens the editor, as before)
    await ev(`(() => { const c = [...document.querySelectorAll(".duerow [data-open]")][0]; c.click(); return 1; })()`);
    await dialogOpen();
    res.editorTitle = await dlgTitle();
    await ev(`document.getElementById("dlg").close(); 1`); await dialogShut();
    // Quick add's Due today: the same row, Enter opens the same dialog.
    await go("#/quick"); await shown(".quick", "Quick add");
    res.quickRows = await ev(`document.querySelectorAll(".quick .duerow").length`);

    // ----- The new account's name: a greyed example, gone once typing starts.
    await go("#/accounts");
    await ev(`editAccount(null, "Checking"); 1`); await dialogOpen(); await shown("#dlgBody [name=name]", "the name box");
    res.placeholder = await ev(`(() => { const i = document.querySelector("#dlgBody [name=name]"); return { text: i.placeholder, shown: i.matches(":placeholder-shown") }; })()`);
    await ev(`(() => { const i = document.querySelector("#dlgBody [name=name]"); i.focus(); document.execCommand("insertText", false, "C"); return 1; })()`);
    res.placeholderTyping = await ev(`document.querySelector("#dlgBody [name=name]").matches(":placeholder-shown")`);
    await ev(`document.getElementById("dlg").close(); 1`); await dialogShut();

    // ----- The budget: "Not in the budget", its breakdown, and the account's register for the month.
    await ev(`budgetMonth = ${JSON.stringify(MONTH)}; 1`); await go("#/budget"); await shown("#notInBudget", "Not in the budget");
    res.nib = await ev(`(() => { const d = document.querySelector("#notInBudget"); if (!d) return null; d.open = true;
      return { line: d.querySelector("summary b").textContent.trim(), cats: [...d.querySelectorAll(".nibcat td:first-child")].map(t => t.textContent.trim()),
        accounts: [...d.querySelectorAll(".nibacct a")].map(a => a.textContent.trim()) }; })()`);
    await ev(`document.querySelector("#notInBudget .nibacct a").click(); 1`); await settled(`/^#\\/accounts\\/\\d/.test(location.hash) && !!document.querySelector("#reg")`, "the account's register");
    res.register = await ev(`({ hash: location.hash, filter: JSON.stringify(regFilterOf(+location.hash.split("/")[2]).date || null) })`);

    // ----- The CSV review: Check the columns, filled in as matched; cancel leaves it as it was.
    await go("#/accounts/" + +ACCT); await shown("#entry #e_payee", "the register");
    const text = "Date,Description,Amount,Notes\n2026-12-01,Bakery,-12.50,bread\n2026-12-02,Grocer,-30.00,food\n";
    await ev(`(async () => { const acc = S.accounts.find(a => a.id === ${+ACCT});
      const pv = await api("POST", "/api/import", { account_id: acc.id, text: ${JSON.stringify(text)}, filename: "b.csv", preview: true });
      importReview(acc, "b.csv", ${JSON.stringify(text)}, pv); return 1; })()`);
    await dialogOpen("Review import"); await shown(".imp-review tr", "the review's rows");
    res.reviewBefore = await reviewPayees();
    await ev(`document.querySelector("[data-imp]").value = "skip"; 1`);
    res.hasColumnsButton = await ev(`!!document.querySelector("#impCols")`);
    await ev(`document.querySelector("#impCols").click(); 1`); await dialogOpen("Choose the columns"); await shown("[data-map]", "the columns to match");
    res.mapTitle = await dlgTitle();
    res.autoMapping = await mapping();
    await clickBtn("Cancel"); await dialogOpen("Review import"); await shown(".imp-review tr", "the review's rows");
    res.afterCancel = { title: await dlgTitle(), payees: await reviewPayees(), kept: await ev(`document.querySelector("[data-imp]").value`) };
    // Changed: Notes as the payee; one column for two fields is flagged and waits.
    await ev(`document.querySelector("#impCols").click(); 1`); await dialogOpen("Choose the columns"); await shown("[data-map]", "the columns to match");
    await pick("payee", "2");
    res.twice = { flagged: await ev(`!document.querySelector("#mapTwice").hidden`) };
    await clickBtn("Continue"); await rest();   // (nothing should happen: whatever it set off has finished)
    res.twice.stillOpen = await dlgTitle();
    await pick("payee", "3"); await pick("memo", "");
    await clickBtn("Continue"); await dialogOpen("Review import"); await shown(".imp-review tr", "the review's rows");
    res.reviewAfter = { title: await dlgTitle(), payees: await reviewPayees(),
      note: await ev(`(document.querySelector(".imp-cols .muted") || {}).textContent || ""`) };
    await clickBtn("Cancel"); await dialogShut();
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
