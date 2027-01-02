// A loan's payment that only reminds: deleting the account that paid it, its Mark paid from the due row and the
// loan's page, on a wide screen and a phone, in a real (headless) Chrome against a test server. Run by
// tests/test_app.py:
//   node --experimental-websocket tests/loan_reminder_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 9800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_loanrem_"));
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

const row = `[...document.querySelectorAll("#billBody .duerow")].find(r => r.textContent.includes("Auto Bank") && r.querySelector("[data-enter]"))`;
const fields = () => ev(`[...document.querySelectorAll("#dlgBody [name]")].map(x => x.name)`);
// Its Mark paid, from its due row: `principal` typed; rest: the interest and escrow offered, in cents.
async function mark(principal, name) {
  await go("#/bills"); await settled(`!!${row}`, "the loan's due row"); await shot(name + "-bills");
  const out = { button: await ev(`${row}.querySelector("[data-enter]").textContent.trim()`) };
  await ev(`${row}.querySelector("[data-enter]").click(); 1`); await dialogOpen("Mark paid"); await shot(name + "-mark");
  Object.assign(out, { title: await ev(`document.querySelector("#dlgTitle").textContent.trim()`), buttons: await buttons(), fits: await dialogFits(), fields: await fields(),
    rest: await ev(`["interest", "escrow"].reduce((s, n) => s + amountCents(document.querySelector('#dlgBody [name=' + n + ']').value), 0)`) });
  await setTo("principal", principal); await clickBtn("Mark paid"); await dialogShut();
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
    await go("#/accounts/" + W.old); await shown("#editAcct", "the account's page");
    await ev(`document.querySelector("#editAcct").click(); 1`); await dialogOpen("Account details");
    await clickBtn("Delete account"); await dialogOpen("Please confirm"); await shot("delete");
    res.delete = await ev(`[...document.querySelectorAll("#dlgBody .delalso")].map(p => p.textContent.trim())`);
    await clickBtn("Yes"); await dialogShut(); await settled(`!S.accounts.some(a => a.id === ${W.old})`, "the account gone from the list");
    res.desktop = await mark("50", "desktop");
    await go("#/accounts/" + W.loan); await shown("#loanPay", "the loan's page"); await shot("loan");
    res.register = await ev(`document.querySelector("#reg").innerText`);
    await ev(`document.querySelector("#loanPay").click(); 1`); await dialogOpen("Mark paid");
    res.loanPage = { title: await ev(`document.querySelector("#dlgTitle").textContent.trim()`), fields: await fields() };
    await clickBtn("Cancel"); await dialogShut();
    await size(360, 740, true);
    res.phone = await mark("60", "phone");
    res.languages = {};
    for (const lang of ["fr", "es", "pt"]) {
      await ev(`setLang(${J(lang)}).then(() => 1)`); await rest();
      await go("#/bills"); await settled(`!!${row}`, "the loan's due row");
      const pill = await ev(`document.querySelector("#billBody .pill.plain").title`);
      await ev(`${row}.querySelector("[data-enter]").click(); 1`); await settled(`document.getElementById("dlg").open`, "the dialog open"); await shot("phone-" + lang);
      res.languages[lang] = { fits: await dialogFits(), text: pill + (await ev(`document.querySelector("#dlg").innerText`)) };
      await clickBtn(await ev(`tr("Cancel")`)); await dialogShut();
    }
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
