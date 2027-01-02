// Bills that only remind (no paying account): deleting the account that paid them, how they look, marking one
// paid and pointing one at an account, on a wide screen and a phone, in a real (headless) Chrome
// against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/reminder_bill_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8900 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_remind_"));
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
const clickBtn = async label => { await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`); await rest(); };
const buttons = () => ev(`[...document.querySelectorAll("#dlgFoot button")].map(b => b.textContent.trim())`);
const shot = async name => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
const setTo = (name, value) => ev(`(() => { const e = document.querySelector('#dlgBody [name=${name}]'); e.value = ${J(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const size = async (width, height, mobile) => { await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }); await resized(width); };
const dialogFits = () => ev(`(() => { const r = document.querySelector("#dlg").getBoundingClientRect(), b = document.querySelector("#dlgBody");
  return r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll("#dlgFoot button")].every(x => { const y = x.getBoundingClientRect(); return y.left >= r.left && y.right <= r.right; }); })()`);

// Delete pressed on an account: what the question says, then `answer`.
async function del(aid, answer) {
  await go("#/accounts/" + aid); await shown("#editAcct", "the account's page");
  await ev(`document.querySelector("#editAcct").click(); 1`); await dialogOpen("Account details");
  await clickBtn("Delete account"); await dialogOpen("Please confirm"); await shot("delete-" + aid);
  const out = { also: await ev(`[...document.querySelectorAll("#dlgBody .delalso")].map(p => p.textContent.trim())`), buttons: await buttons(),
    asked: await ev(`(document.querySelector("#delConnected") || { textContent: "" }).textContent.trim()`) };
  await clickBtn(answer); await dialogShut();
  if (answer !== "Cancel") await settled(`!S.accounts.some(a => a.id === ${aid})`, "the account gone from the list");
  return out;
}
// A page with reminders on it: what it says, and whether the page and its due rows fit without scrolling sideways.
async function look(hash, sel, name) {
  await go(hash); await shown(sel, name); await shot(name);
  return ev(`(() => { const b = document.querySelector(${J(sel)}); return { text: b.innerText,
    fits: document.documentElement.scrollWidth <= innerWidth && [...b.querySelectorAll(".duelist")].every(x => x.scrollWidth <= x.clientWidth + 1) }; })()`);
}
const row = `[...document.querySelectorAll("#billBody .duerow")].find(r => r.textContent.includes("Electric") && r.querySelector("[data-enter]"))`;
// Electric's Mark paid, from its due row.
async function mark(amount) {
  await go("#/bills"); await settled(`!!${row}`, "Electric's due row");
  const out = { button: await ev(`${row}.querySelector("[data-enter]").textContent.trim()`) };
  await ev(`${row}.querySelector("[data-enter]").click(); 1`); await dialogOpen("Mark paid"); await shot("mark-" + amount);
  Object.assign(out, { title: await ev(`document.querySelector("#dlgTitle").textContent.trim()`), buttons: await buttons(), dialogFits: await dialogFits(),
    fields: await ev(`[...document.querySelectorAll("#dlgBody [name]")].map(x => x.name)`), amount: await ev(`document.querySelector("#dlgBody [name=amount]").value`) });
  await setTo("amount", amount); await clickBtn("Mark paid"); await dialogShut();
  return out;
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
    await size(1300, 1000, false);
    const one = await del(W.both, "Cancel");
    res.one = one.also; res.oneAsked = one.asked;
    res.neither = (await del(W.visa, "Cancel")).also;
    const gone = await del(W.old, "Yes");
    res.delete = gone.also; res.deleteButtons = gone.buttons;
    const pages = async name => ({ home: await look("#/", '[data-card="due"]', name + "-home"), all: await look("#/bills/all", "#billBody table", name + "-all"),
      bills: await look("#/bills", "#billBody .duerow", name + "-bills").then(() => look("#/bills", "#billBody", name + "-bills")) });
    res.desktop = { ...await pages("desktop"), ...await mark("100") };
    // A new bill with no account; a deposit isn't offered that. Then an account chosen for it.
    await ev(`editBill(null, "bill"); 1`); await dialogOpen("Schedule a bill or deposit");
    await setTo("payee", "Trash pickup"); await setTo("amount", "12"); await setTo("account_id", "");
    res.form = { note: await ev(`!document.querySelector("#noAcctNote").hidden`), hint: await ev(`document.querySelector("#budgetHint").textContent.trim()`),
      autoEnter: await ev(`document.querySelector("#dlgBody [name=auto_enter]").closest("label").style.display !== "none"`) };
    await shot("form");
    await setTo("kind", "deposit"); await rest();
    res.form.deposit = await ev(`({ offered: !document.querySelector("#noAcct").disabled, chosen: !!document.querySelector("#dlgBody [name=account_id]").value })`);
    await setTo("kind", "bill"); await setTo("account_id", ""); await clickBtn("Save"); await dialogShut();
    await go("#/bills/all"); await settled(`[...document.querySelectorAll("#allTable tr")].some(r => r.textContent.includes("Trash pickup"))`, "the new reminder");
    await ev(`[...document.querySelectorAll("#allTable tr")].find(r => r.textContent.includes("Trash pickup")).click(); 1`); await dialogOpen("Change scheduled item");
    res.form.opened = await ev(`document.querySelector("#dlgBody [name=account_id]").value`);
    await setTo("account_id", String(W.new)); await clickBtn("Save"); await dialogShut();
    await size(360, 740, true);
    res.phone = { ...await pages("phone"), ...await mark("120") };
    res.languages = {};
    for (const lang of ["fr", "es", "pt"]) {
      await ev(`setLang(${J(lang)}).then(() => 1)`); await rest();
      const v = await look("#/bills", "#billBody", "phone-" + lang);
      await ev(`document.querySelector("#billBody .duerow .pill.plain").closest("tr").querySelector("[data-enter]").click(); 1`);
      await settled(`document.getElementById("dlg").open`, "the dialog open"); await shot("phone-mark-" + lang);
      res.languages[lang] = { fits: v.fits && await dialogFits(), text: v.text + (await ev(`document.querySelector("#dlg").innerText`)) };
      await clickBtn(await ev(`tr("Cancel")`)); await dialogShut();
    }
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
