// The tracker, wording and site package on the screen, in a real (headless) Chrome against a test server:
// the register form's accessible names (card 36), the Budget's month buttons and Schedule's first date in
// three timezones (cards 34 and 32), and Start fresh on sample data (card 33). Run by tests/test_app.py:
//   node --experimental-websocket tests/tracker_wording_check.js <base> <chrome> <user> <password> <checking id> <investment id> <value entry id> <sample env id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, CHK, INV, VALUE, SAMPLE] = process.argv.slice(2);
const PORT = 8900 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_words_"));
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
const { watch, rest, shown, says, settled, go, leave, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const click = sel => ev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);

// Each visible control of the entry line: its name as a screen reader gets it (Chrome's own accessibility
// tree; a long list's typing box stands for the list), the label a person sees over it, its keypad.
async function names() {
  const out = {};
  const ids = await ev(`[...document.querySelectorAll("#entry .row input[id], #entry .row select[id]")]
    .filter(e => (e._pick || e).offsetWidth).map(e => e.id)`);
  for (const i of ids) {
    const o = await send("Runtime.evaluate", { expression: `(e => e._pick || e)(document.getElementById(${JSON.stringify(i)}))` });
    const { nodes } = await send("Accessibility.getPartialAXTree", { objectId: o.result.objectId, fetchRelatives: false });
    out[i] = { name: ((nodes[0] || {}).name || {}).value || "",
      ...await ev(`(e => { let cell = e; while (cell.parentElement && !cell.parentElement.classList.contains("row")) cell = cell.parentElement;
        return { label: cell.querySelector("label").innerText.trim(), mode: e.getAttribute("inputmode") || "" }; })(document.getElementById(${JSON.stringify(i)}))`) };
  }
  return out;
}
const DATES = ["2026-01-31", "2026-01-29", "2028-01-31", "2028-01-29", "2026-03-31", "2026-10-31", "2026-12-31", "2026-05-15"];
const START = () => ev(`({ text: document.querySelector("#dlgBody").textContent.replace(/\\s+/g, " ").trim(), asks: !!document.querySelector("#dlgBody [name=confirm]") })`);
const foot = label => ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click(); return 1; })()`);

(async () => {
  const res = { names: {}, zones: {}, fresh: {} };
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await send("Accessibility.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    // 1. The register form, every field open: a withdrawal, a deposit, a transfer to another currency, a checkpoint.
    await go("#/accounts/" + CHK); await shown("#entry #e_payee", "the entry line");
    if (await ev(`document.querySelector("#entry").classList.contains("compact")`)) await click("#e_more");
    await shown("#entry:not(.compact)", "every field of the entry line");
    res.names.payment = await names();
    res.editLink = await ev(`!!document.querySelector("#entry .lblrow a.catedit") && !document.querySelector("#entry label a")`);
    await click('#entry [data-k="deposit"]'); await shown('#entry [data-k="deposit"].on', "Deposit chosen");
    res.names.deposit = await names();
    await click('#entry [data-k="transfer"]'); await shown('#entry [data-k="transfer"].on', "Transfer chosen");
    await ev(`(() => { const c = document.querySelector("#e_to"); c.value = S.accounts.find(a => a.name === "Euros").id; c.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await settled(`document.querySelector("#e_recvbox").offsetWidth > 0`, "the amount received");
    res.names.transfer = await names();
    await click("#e_cp"); await shown("#cp_bal", "the balance checkpoint form");
    res.names.checkpoint = await names();
    await leave("#/accounts/" + INV); await shown(`#reg tr[data-id="${VALUE}"]`, "the value entry");
    await ev(`document.querySelector('#reg tr[data-id="${VALUE}"]').cells[4].click(); 1`); await shown("#e_edit", "the value entry, looked at");
    await click("#e_edit"); await shown("#e_cancel", "the value entry, being edited");
    res.names.value = await names();
    // 2. Another language: the names follow the labels.
    // (words the entry line draws anew: the top tabs, there from the start, turn back to English only when the page is loaded again)
    const lang = async (l, category) => { await ev(`api("PUT", "/api/settings", { lang: "${l}" }).then(loadBasics).then(() => 1)`); await go("#/home"); await go("#/accounts/" + CHK); await says('#entry label[for="e_cat"]', category); };
    await lang("fr", "Catégorie"); await go("#/accounts/" + CHK); await shown("#entry #e_payee", "the entry line");
    res.names.french = await names();
    await lang("en", "Category");
    // 3. The Budget's month buttons in both styles, and Schedule's first date, east and west of UTC.
    for (const zone of ["Europe/Paris", "Pacific/Auckland", "America/Chicago"]) {
      await send("Emulation.setTimezoneOverride", { timezoneId: zone });
      const z = res.zones[zone] = { zone: await ev(`Intl.DateTimeFormat().resolvedOptions().timeZone`), dates: {} };
      for (const style of ["categories", "schedule"]) {
        await go("#/budget"); await shown(`[data-bstyle="${style}"]`, "the budget styles");
        await click(`[data-bstyle="${style}"]`); await rest();
        await ev(`budgetMonth = "2026-12"; renderBudget().then(() => 1)`); await rest();
        const month = async () => ev(`document.querySelector(".toolbar b").textContent.trim() === monthName(budgetMonth) ? budgetMonth : "the page shows " + document.querySelector(".toolbar b").textContent`);
        z[style] = [await month()];
        for (const b of ["#next", "#next", "#prev", "#prev", "#prev"]) { await click(b); await rest(); z[style].push(await month()); }
        await go("#/home");
      }
      for (const date of DATES) {
        await ev(`scheduleFromEntry(S.accounts.find(a => a.id == ${CHK}), { xlink_id: 1, date: ${JSON.stringify(date)}, amount: -5000, payee: "Across" }); 1`);
        await dialogOpen(); await shown("#dlgBody [name=next_date]", "the next date");
        z.dates[date] = await ev(`document.querySelector("#dlgBody [name=next_date]").value`);
        await foot("Cancel"); await dialogShut();
      }
    }
    await send("Emulation.setTimezoneOverride", { timezoneId: "" });
    // 4. Start fresh in the sample environment: as loaded, then with an entry added behind the page's back.
    await ev(`barPick("e:${SAMPLE}").then(() => 1)`); await go("#/home"); await shown("#sampleFresh", "the sample data bar");
    await click("#sampleFresh"); await dialogOpen("Start fresh");
    res.fresh.untouched = await START(); await foot("Cancel"); await dialogShut();
    await ev(`api("POST", "/api/transactions", { account_id: S.accounts[0].id, date: todayISO(), payee: "Mine", payment: "5" }).then(() => 1)`);
    await click("#sampleFresh"); await dialogOpen("Start fresh"); await shown("#dlgBody [name=confirm]", "the name to type");
    res.fresh.changed = await START();
    await ev(`document.querySelector("#dlgBody [name=confirm]").value = "nope"; 1`); await foot("Start fresh");
    await settled(`!document.querySelector("#dlgErr").hidden`, "the refusal");
    res.fresh.wrong = await ev(`document.querySelector("#dlgErr").textContent`);
    await ev(`document.querySelector("#dlgBody [name=confirm]").value = curEnv().name; 1`); await foot("Start fresh"); await dialogShut();
    await settled(`!curEnv().sample_data`, "the environment started over");
    res.fresh.left = await ev(`GET("/api/accounts").then(a => a.length)`);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
