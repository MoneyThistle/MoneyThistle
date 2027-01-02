// Six decided small items (Mike's rulings, 2026-12-29 and 12-30), on a wide screen and a phone, in a real (headless)
// Chrome against a test server: a statement in the person's favor and Skip where a card's payment is recorded, the
// types a saved account can still have, a card's Pay from, a reminder that pays a card, and a stale Settings form.
// Run by tests/test_app.py:
//   node --experimental-websocket tests/decided_small_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8500 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_small_"));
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

const value = name => ev(`document.querySelector('#dlgBody [name=${name}]').value`);
const options = name => ev(`[...document.querySelectorAll('#dlgBody [name=${name}] option')].map(o => o.value)`);
const names = name => ev(`[...document.querySelectorAll('#dlgBody [name=${name}] option')].map(o => o.textContent.trim()).filter(Boolean)`);
const tick = (name, on) => ev(`(() => { const b = document.querySelector('#dlgBody [name=${name}]'); if (b.checked !== ${on}) b.click(); return 1; })()`);
const said = () => ev(`document.querySelector("#toast").textContent.trim()`);
const failedToast = () => ev(`document.querySelector("#toast").classList.contains("err")`);
const inView = async key => { await ev(`barPick(${J(key)}).then(() => 1)`); await rest(); };

// The dialog that records this card's payment, from its due row.
async function record(card) {
  await go("#/home"); await go("#/bills");
  const row = `[...document.querySelectorAll("#billBody .duerow")].find(r => r.textContent.includes(${J(card)}) && r.querySelector("[data-enter]"))`;
  await settled(`!!${row}`, card + "'s due row");
  await ev(`${row}.querySelector("[data-enter]").click(); 1`); await dialogOpen();
  return { opened: await value("amount") };
}
const sent = path => ev(`(window.__sent.filter(x => x.url.includes(${J(path)})).pop() || {})`);

async function screens(size) {
  const out = {};
  // In my favor: the amount goes to 0 by itself, back to the balance, and to 0 again; then Record.
  out.record = await record(size + " record");
  await setTo("statement_balance", "750"); await tick("statement_in_favor", true); out.record.checked = await value("amount");
  await tick("statement_in_favor", false); out.record.unchecked = await value("amount");
  await tick("statement_in_favor", true); out.record.again = await value("amount");
  await settled(`window.__sent.some(x => x.url.includes("statement/preview") && x.url.includes("in_favor"))`, "the preview asked as a credit");
  out.record.preview = (await sent("statement/preview")).url; out.record.fits = await dialogFits(); await shot(size + "-record");
  await clickBtn("Record"); await dialogShut(); out.record.toast = await said();
  // The same with Skip.
  out.skip = await record(size + " skip");
  await setTo("statement_balance", "750"); await tick("statement_in_favor", true); out.skip.fits = await dialogFits();
  await clickBtn("Skip this occurrence"); await dialogShut(); out.skip.toast = await said();
  // Skip with nothing typed.
  out.bare = await record(size + " bare"); out.bare.fits = await dialogFits();
  await clickBtn("Skip this occurrence"); await dialogShut(); out.bare.toast = await said(); out.bare.body = (await sent("/skip")).body;
  // A saved account's types and kinds; a new one's.
  const form = async (id, type) => {
    await ev(`editAccount(${id ? `S.accounts.find(a => a.id === ${id})` : "null"}, ${J(type)}); 1`); await dialogOpen();
    const v = { types: await options("type"), kinds: await options("d_asset_kind"), kind: await value("d_asset_kind"), fits: await dialogFits() };
    await shot(`${size}-form-${id || "new"}`); await clickBtn("Cancel"); await dialogShut(); return v;
  };
  out.types = { checking: await form(W.p_chk), house: await form(W.house), blank: await form(W.blank), fresh: await form(null, "Asset") };
  out.types.fits = Object.values(out.types).every(v => v.fits);
  // A card's Pay from, with everything in view and with one environment.
  const from = async sel => {
    await inView(sel);
    await ev(`editAccount(S.accounts.find(a => a.id === ${W["desktop bare"]})); 1`); await dialogOpen();
    const v = await names("d_pay_from_account_id"); await shot(`${size}-payfrom-${sel.replace(":", "")}`); await clickBtn("Cancel"); await dialogShut(); return v;
  };
  out.payFrom = { all: await from("all"), one: await from("e:1") };
  await ev(`editLoan(null); 1`); await dialogOpen();
  out.payFrom.loan = (await ev(`[...document.querySelectorAll("#dlgBody [name=pay_from_account_id] option")].filter(o => o.value).map(o => o.textContent.trim())`)).filter(n => n.startsWith("My ")).sort();
  await clickBtn("Cancel"); await dialogShut();
  await go("#/accounts/" + W.p_chk); await shown("#reg tr[data-id]", "the register");
  await ev(`GET("/api/transactions?account=${W.p_chk}").then(() => { const t = { id: ${W.tx}, account_id: ${W.p_chk}, amount: -500, payee: "Cafe" }; moveEntryDialog(S.accounts.find(a => a.id === ${W.p_chk}), t, [t], () => {}); return 1; })`); await dialogOpen();
  out.payFrom.move = (await ev(`[...document.querySelectorAll("#dlgBody select option")].map(o => o.textContent.trim())`)).filter(n => ["My Savings", "Store Card", "Joint Checking", "Shop Checking"].includes(n));
  await clickBtn("Cancel"); await dialogShut();
  // What the bill form and Mark paid say: into a card, and into another account.
  out.notes = {};
  for (const [k, id] of [["pays", W.pays], ["saves", W.saves]]) {
    await ev(`GET("/api/bills?days=31").then(d => { window.__b = d.bills.find(b => b.id === ${id}); editBill(__b); return 1; })`); await dialogOpen();
    out.notes[k] = await ev(`(n => n.hidden ? "" : n.textContent.trim())(document.querySelector("#noAcctNote"))`);
    await clickBtn("Cancel"); await dialogShut();
    await ev(`markPaid(__b.id, __b); 1`); await dialogOpen("Mark paid"); await shot(`${size}-mark-${k}`);
    out.notes[k === "pays" ? "markPays" : "markSaves"] = await ev(`document.querySelector("#dlgBody").innerText.replace(/\\s+/g, " ")`);
    await clickBtn("Cancel"); await dialogShut();
  }
  // Settings: a change of this tab's own doesn't make the form stale; another tab's does, for Save and for Back to defaults.
  const theme = async t => { await ev(`document.querySelector('#theme input[value="${t}"]').click(); 1`); await rest(); };
  const press = async sel => { await ev(`document.querySelector(${J(sel)}).click(); 1`); await rest(); };
  const elsewhere = () => ev(`fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json", "X-HomeLedger": "1" }, body: ${J(J({ theme: "dark" }))} }).then(r => r.status)`);
  await go("#/settings/look"); await shown("#saveUi", "the Settings form");
  await ev(`api("PUT", "/api/settings", { due_days: 9 }).then(() => 1)`);
  await theme("light"); await press("#saveUi"); out.settings = { own: await failedToast() };
  await go("#/home"); await go("#/settings/look"); await shown("#saveUi", "the Settings form");
  await elsewhere(); await theme("light"); await press("#saveUi");
  Object.assign(out.settings, { stale: await failedToast(), staleText: await said() }); await shot(size + "-stale");
  await press("#resetUi"); out.settings.staleReset = await failedToast();
  out.settings.kept = await ev(`GET("/api/settings").then(s => s.theme)`);
  await send("Page.navigate", { url: BASE + "/?again=" + size }); await signedIn();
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
    // (what the page sends: its address and body)
    const spy = `window.__sent = []; { const f = window.fetch; window.fetch = (u, o) => { window.__sent.push({ url: String(u), body: o && o.body }); return f(u, o); }; } 1`;
    await size(1300, 1000, false); await ev(spy);
    res.desktop = await screens("desktop");
    await size(360, 740, true); await ev(spy);
    res.phone = await screens("phone");
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
