// Closing and deleting an account with bills and promotions connected to it, in a real (headless) Chrome
// against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/close_delete_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8900 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_close_"));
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
const tick = async on => { await ev(`(() => { const c = document.querySelector("#dlgBody [name=closed]"); if (c.checked !== ${on}) c.click(); return 1; })()`); await rest(); };
const notice = () => ev(`(() => { const n = document.querySelector("#closeDrops"); return n && n.offsetParent ? n.textContent.trim() : ""; })()`);
const buttons = () => ev(`[...document.querySelectorAll("#dlgFoot button")].map(b => b.textContent.trim())`);
const asked = () => ev(`(document.querySelector("#delConnected") || { textContent: "" }).textContent.trim()`);
const shot = async name => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")); };

async function details(aid, title = "Account details") {
  await go("#/accounts/" + aid); await shown("#editAcct", "the account's page");
  await ev(`document.querySelector("#editAcct").click(); 1`); await dialogOpen(title);
}
// Delete pressed: what the question says, then `answer`.
async function del(aid, answer, button = "Delete account", title) {
  await details(aid, title); await clickBtn(button); await dialogOpen("Please confirm");
  const out = { asked: await asked(), buttons: await buttons() };
  await shot("delete-" + aid);
  await clickBtn(answer); await dialogShut();
  if (answer !== "Cancel") await settled(`!S.accounts.some(a => a.id === ${aid})`, "the account gone from the list");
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
    // Closing: said once the box is ticked, gone when it's unticked, saved with it said.
    await details(W.visa);
    res.close = { before: await notice() };
    await tick(true); res.close.ticked = await notice(); await shot("close");
    await tick(false); res.close.unticked = await notice();
    await tick(true); await clickBtn("Save"); await dialogShut();
    await settled(`S.accounts.some(a => a.id === ${W.visa} && a.closed)`, "the card closed");
    await details(W.visa); await tick(false); await tick(true); res.close.again = await notice(); await clickBtn("Cancel"); await dialogShut();
    await details(W.plain); await tick(true); res.quiet = await notice(); await clickBtn("Save"); await dialogShut();
    await settled(`S.accounts.some(a => a.id === ${W.plain} && a.closed)`, "the plain account closed");
    // Deleting: asked only when something is connected; called off, nothing goes.
    res.off = await del(W.keep, "Cancel");
    res.still = await ev(`S.accounts.some(a => a.id === ${W.keep})`);
    res.keep = await del(W.keep, "Delete and keep");
    res.drop = await del(W.drop, "Delete and drop");
    res.none = await del(W.plain, "Yes");
    // A phone, in each language: the question and the notice fit, and neither is left in English.
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true }); await resized(360);
    const fits = () => ev(`(() => { const d = document.querySelector("#dlg"), r = d.getBoundingClientRect(), b = document.querySelector("#dlgBody");
      return r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll("#dlgFoot button")].every(x => { const y = x.getBoundingClientRect(); return y.left >= r.left && y.right <= r.right; }); })()`);
    res.phone = {};
    for (const lang of ["en", "fr", "es", "pt"]) {
      await ev(`setLang(${J(lang)}).then(() => 1)`); await rest();
      const words = `tr("Account details")`;
      await go("#/accounts/" + W.last); await shown("#editAcct", "the account's page");
      await ev(`document.querySelector("#editAcct").click(); 1`); await dialogOpen(await ev(words)); await tick(true);
      const p = res.phone[lang] = { notice: await notice(), noticeFits: await fits() };
      await clickBtn(await ev(`tr("Delete account")`)); await dialogOpen(await ev(`tr("Please confirm")`));
      Object.assign(p, { asked: await asked(), buttons: await buttons(), body: await ev(`document.querySelector("#dlgBody").innerText`), fits: await fits() });
      await shot("phone-" + lang);
      await clickBtn(await ev(`tr("Cancel")`)); await dialogShut();
    }
    await ev(`setLang("en").then(() => 1)`); await rest();
    res.loan = await del(W.loan, "Delete and keep", "Delete loan", W.loanTitle);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
