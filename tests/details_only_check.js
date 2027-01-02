// Credit cards kept as details only: the Accounts page's section, the card's form and page, changing how a card is
// kept, bills that pay one or are charged to one, and putting reminders off, in a real (headless) Chrome
// against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/details_only_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8900 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_details_"));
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
const click = async sel => { await ev(`(() => { document.querySelector(${J(sel)}).click(); return 1; })()`); await rest(); };
const clickBtn = async label => { await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`); await rest(); };
const set = async (name, value) => { await ev(`(() => { const e = document.querySelector('#dlgBody [name="${name}"]'); e.value = ${J(String(value))}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await rest(); };
const mode = async m => { await click(`#dlgBody [name=d_card_mode][value=${m}]`); };
const shot = async name => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
const text = sel => ev(`(document.querySelector(${J(sel)}) || { innerText: "" }).innerText.replace(/\\s+/g, " ").trim()`);
// Which of the form's fields show.
const asked = () => ev(`["opening_balance", "opening_date", "d_statement_day", "d_auto_pay", "d_credit_limit", "d_due_day", "d_expiry_month", "d_expiry_year", "d_name_on_card"]
  .filter(n => { const e = document.querySelector('#dlgBody [name="' + n + '"]'); return e && e.offsetParent; })`);
const openFold = () => ev(`(() => { document.querySelector("#dlgBody .acct-more").open = true; return 1; })()`);
// The page never moves sideways, and what's in a dialog stays in it.
const fits = () => ev(`(() => { const d = document.querySelector("#dlg"), b = document.querySelector("#dlgBody");
  return document.documentElement.scrollWidth <= innerWidth && (!d.open || b.scrollWidth <= b.clientWidth); })()`);
const menu = async kind => { await go("#/accounts"); await shown("#newAcct", "the Accounts page"); await click("#newAcct"); await click(`.newmenu [data-newkind="${kind}"]`); await dialogOpen("New account"); };
const opt = (sel, label) => ev(`[...document.querySelectorAll(${J(sel)} + " option")].find(o => o.textContent.trim() === ${J(label)}).value`);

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
    // The rider: New line of credit, and no Details only for one.
    await menu("Line of Credit"); await openFold();
    res.loc = { type: await ev(`document.querySelector("#dlgBody [name=type]").value`), offered: await ev(`!!document.querySelector("#dlgBody .d-detailsmode").offsetParent`) };
    await clickBtn("Cancel"); await dialogShut();
    for (const size of ["desktop", "phone"]) {
      const r = res[size] = {}, phone = size === "phone", name = "New " + size;
      if (phone) { await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true }); await resized(360); }
      // Made in the form.
      await menu("Credit Card"); await openFold();
      r.tracked = await asked();
      await mode("details"); r.asked = await asked(); r.formFits = await fits(); await shot(size + "-form");
      await set("name", name); await set("d_institution", "State Bank"); await set("d_credit_limit", "5000"); await set("d_due_day", "31");
      await set("d_expiry_month", "6"); await set("d_expiry_year", "2039"); await set("d_name_on_card", "A Person");
      await clickBtn("Add account"); await dialogShut(); await shown("#detCard", "the card's page");
      r.page = await text("#detCard"); r.pageFits = await fits(); r.register = await ev(`!!document.querySelector("#reg")`); await shot(size + "-page");
      // Set up a payment: filled in.
      await click("#setPay"); await dialogOpen("Schedule a bill or deposit");
      r.pay = await ev(`(() => { const v = n => document.querySelector('#dlgBody [name="' + n + '"]'); return { kind: v("kind").value, payee: v("payee").value, day: v("next_date").value,
        card: v("card_account_id").selectedOptions[0].textContent.trim(), jump: !document.querySelector("#cardJump").hidden }; })()`);
      r.payFits = await fits(); await shot(size + "-pay");
      await set("amount", "40"); await clickBtn("Save"); await dialogShut();
      // A bill charged to it only reminds.
      await ev(`editBill(null, "bill"); 1`); await dialogOpen("Schedule a bill or deposit");
      await set("payee", "Charged " + size); await set("amount", "85"); await set("account_id", await opt("#chargeTo", name));
      r.charged = { group: await ev(`document.querySelector("#chargeTo").label`), note: await ev(`!document.querySelector("#noAcctNote").hidden`), hint: await text("#budgetHint") };
      await shot(size + "-charge");
      await set("kind", "deposit");
      r.deposit = await ev(`({ off: document.querySelector("#chargeTo").disabled, chosen: document.querySelector("#dlgBody [name=account_id]").selectedOptions[0].textContent.trim() })`);
      await set("kind", "bill"); await set("account_id", await opt("#chargeTo", name));
      await clickBtn("Save"); await dialogShut();
      // The Accounts page: a folded section under the accounts, no balance, and never among them.
      await go("#/accounts"); await shown("#detCards", "the section");
      r.section = { open: await ev(`document.querySelector("#detCards").open`), heads: await ev(`[...document.querySelectorAll("#detCards th")].map(x => x.textContent.trim())`),
        listed: await ev(`[...document.querySelectorAll(".acctlist .acctrow:not(.detrow), tr[data-id]")].some(x => x.textContent.includes(${J(name)}))`) };
      await click("#detCards > summary"); r.section.text = await text("#detCards"); r.section.fits = await fits(); await shot(size + "-section");
      // Found by its name.
      await ev(`(() => { const e = document.querySelector("#acctFind"); e.value = ${J(name.toUpperCase())}; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
      r.found = await text("#acctHits"); await shot(size + "-find");
      await click("#acctHits a"); await shown("#detCard", "the card found"); r.jumped = (await text("h1")).replace(/ \?$/, "");   // (its Help button aside)
      await go("#/home"); await shown("#homeCustom", "Home");
      r.home = await text("#view"); r.homeFits = await fits(); await shot(size + "-home");
      // A tracked card's expiry on Home and in Bills & Deposits; put off, it's gone from both.
      const row = `[data-ref^="expiry-soon:${W.old[size]}:"]`;
      r.notice = await text(row);
      await go("#/bills"); await shown(row, "the reminder in Bills & Deposits");
      r.bills = await text("#view"); r.billsFits = await fits(); await shot(size + "-bills");
      r.control = await ev(`(() => { const b = document.querySelector(${J(row + " .snooze")}).getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.width < 160; })()`);
      r.lengths = await ev(`[...document.querySelectorAll(${J(row + " .snooze option")})].map(o => o.textContent.trim())`);
      await ev(`(() => { const e = document.querySelector(${J(row + " .snooze")}); e.value = "2w"; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
      await settled(`!document.querySelector(${J(row)})`, "the reminder put off");
      await go("#/home"); await shown("#homeCustom", "Home"); r.gone = !(await ev(`!!document.querySelector(${J(row)})`));
      // Changing how a tracked card is kept, and back.
      const old = W.old[size];
      await go("#/accounts/" + old); await shown("#editAcct", "the card's register");
      await click("#editAcct"); await dialogOpen("Account details"); await openFold(); await mode("details"); r.toDetails = await asked();
      await clickBtn("Save"); await dialogShut(); await shown("#detCard", "the card, details only");
      r.converted = await text("#detCard");
      await click("#editAcct"); await dialogOpen("Account details"); await openFold(); await mode("statement"); r.back = await asked();
      await clickBtn("Save"); await dialogShut(); await shown("#reg", "its register again");
      r.again = await ev(`!!document.querySelector("#stmtBtn")`);
    }
    // What the past-expiry reminder offers: update, close (its box ticked) and delete.
    const past = `[data-ref^="expiry-past:${W.past}:"]`;
    await go("#/home"); await shown(past, "the past expiry"); res.past = await text(past);
    await click(past + ' [data-expiry="update"]'); await dialogOpen("Account details");
    res.update = await ev(`document.activeElement && document.activeElement.name`); await clickBtn("Cancel"); await dialogShut();
    await click(past + ' [data-expiry="close"]'); await dialogOpen("Account details");
    res.close = { ticked: await ev(`document.querySelector("#dlgBody [name=closed]").checked`), drops: await text("#closeDrops") }; await clickBtn("Cancel"); await dialogShut();
    await click(past + ' [data-expiry="delete"]'); await dialogOpen("Please confirm"); res.del = await text("#dlgBody"); await clickBtn("Cancel"); await dialogShut();
    // In each language, on the phone: nothing new left in English, and it fits.
    res.languages = {};
    for (const lang of ["fr", "es", "pt"]) {
      await go("#/accounts"); await ev(`api("PUT", "/api/settings", { lang: ${J(lang)} }).then(loadBasics).then(() => 1)`); await rest();
      const p = res.languages[lang] = { fits: true, text: "" };
      const take = async (sel, shotName) => { p.text += " " + await text(sel); p.fits = p.fits && await fits(); await shot(lang + "-" + shotName); };
      await go("#/home"); await shown(past, "the past expiry"); await take(past, "home");
      await go("#/accounts/" + W.past); await shown("#detCard", "the card's page"); await take("#detCard", "page");
      await click("#editAcct"); await dialogOpen(await ev(`tr("Account details")`)); await openFold(); await take("#dlgBody .d-card", "form");
      await clickBtn(await ev(`tr("Cancel")`)); await dialogShut();
      await click("#setPay"); await dialogOpen(await ev(`tr("Schedule a bill or deposit")`)); await take("#dlgBody .cardpaysf", "bill");
      p.text += " " + await ev(`document.querySelector("#chargeTo").label`);
      await clickBtn(await ev(`tr("Cancel")`)); await dialogShut();
      await go("#/accounts"); await shown("#detCards", "the section"); await click("#detCards > summary"); await take("#detCards", "section");
    }
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
