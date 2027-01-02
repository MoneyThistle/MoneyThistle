// A purchase entered with its loan, then an asset sold toward another, in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/sell_asset_check.js <base> <chrome> <user> <password> <world> [folder for pictures]
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD, PICS] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_sell_"));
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
const set = async (sel, v, n = 0) => { await ev(`(() => { const e = document.querySelectorAll(${J(sel)})[${n}]; e.value = ${J(String(v))}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await rest(); };
const D = "#dlgBody ";
const text = sel => ev(`(document.querySelector(${J(sel)}) || {}).innerText || ""`);
const picture = async name => { if (PICS) { const r = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(PICS, name + ".png"), Buffer.from(r.data, "base64")); } };
// Nothing in the dialog runs past its edge, on a phone too.
const fits = () => ev(`(() => { const b = document.querySelector("#dlgBody"), w = b.getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 &&
  document.documentElement.scrollWidth <= innerWidth + 1 && [...b.querySelectorAll("*")].every(e => !e.offsetWidth || e.getBoundingClientRect().right <= w.right + 1); })()`);
const phone = async on => { await send("Emulation.setDeviceMetricsOverride", { width: on ? 390 : 1300, height: on ? 844 : 1000, deviceScaleFactor: 1, mobile: false }); await resized(on ? 390 : 1300); };

async function purchase(res) {
  await go("#/accounts"); await ev(`editLoan(null, "Buggy Loan"); 1`); await dialogOpen("New loan");
  res.off = await ev(`document.querySelector(".purchase").hidden`);
  await set(D + "[name=asset_link]", "new"); await set(D + "[name=asset_name]", "Buggy");
  await set(D + "[name=pur_mode]", "itemized"); await set(D + "[name=pur_price]", "25000");
  await set(D + "[data-fee-name]", "Documentation"); await set(D + "[data-fee-cat]", W.cat); await set(D + "[data-fee-amt]", "950");
  await set(D + "[name=pur_roll]", W.small); await set(D + "[name=apr]", "6"); await set(D + "[name=num_payments]", "60");
  await settled(`/26,450/.test(document.querySelector(".pur-sum").innerText)`, "what the loan opens owing");
  res.opening = await text(".pur-sum"); res.typed = await ev(`document.querySelector("[name=original_amount]").closest("div").hidden`);
  res.fits = await fits(); await picture("purchase");
  await phone(true); res.phone = await fits(); await picture("purchase_phone"); await phone(false);
  await clickBtn("Add loan"); await dialogShut();
  await settled(`!!document.querySelector("table.opening")`, "the new loan's page");
}

// The car is sold: part to its loan, part to checking, the rest of the loan rolled into the next car's.
async function sale(res) {
  const leg = async (n, to, amt) => { await set(D + "[data-leg-to]", to, n); await set(D + "[data-leg-amt]", amt, n); };
  const left = () => text("#saleLeft");
  await go("#/accounts/" + W.rogue); await click("#saleBtn"); await dialogOpen("Sell Rogue");
  res.linked = await ev(`document.querySelector("[data-leg-to]").value`);
  await set(D + "[name=sale_price]", "10000"); res.none = await left(); res.was = await text("#saleWas");
  await leg(0, W.old, "5000"); await leg(1, W.chk, "6000"); res.over = await left(); res.owed = await text(".leg-note");
  await clickBtn("Record the sale"); res.refused = await text("#dlgErr");
  await set(D + "[data-leg-amt]", "0", 1);
  await ev(`document.querySelectorAll("[data-leg-rest]")[1].click(); 1`); await rest(); res.placed = await left();
  res.cleared = await ev(`document.querySelector("#dlgErr").hidden`);
  res.plain = await ev(`document.querySelector("#saleBuy").hidden`); await picture("sale");
  await click(D + "[name=buying]");
  await set(D + "[name=asset_name]", "Next Car"); await set(D + "[name=pur_mode]", "simple"); await set(D + "[name=pur_price]", "30000");
  await set(D + "[name=pur_roll]", W.old); await set(D + "[name=name]", "Next Loan"); await set(D + "[name=apr]", "6");
  await settled(`/31,200/.test(document.querySelector(".pur-sum").innerText)`, "what the new loan opens owing");
  res.opening = await text(".pur-sum"); res.fits = await fits();
  await ev(`document.querySelector("#saleBuy").scrollIntoView(); 1`); await picture("sale_buying");
  await phone(true); res.phone = await fits(); await picture("sale_buying_phone");
  await ev(`document.querySelector("#saleLegs").scrollIntoView(); 1`); await picture("sale_phone"); await phone(false);
  await clickBtn("Record the sale"); await dialogShut();
  await settled(`/Open the sale/.test((document.querySelector("#saleBtn") || {}).textContent)`, "the sold car's page");
  res.register = await text("#main") || await text("main"); await picture("sold_register");
  // From a leg's own entry, in checking.
  await go("#/accounts/" + W.chk); await ev(`[...document.querySelectorAll("tr")].find(r => /Transfer from Rogue/.test(r.innerText)).click(); 1`); await rest();
  await settled(`!!document.querySelector("#e_sale")`, "the entry's way to the sale");
  res.entry = await ev(`!document.querySelector("#e_edit") && !document.querySelector("#e_split")`);
  await click("#e_sale"); await dialogOpen("Sale of Rogue");
  res.view = await text("#dlgBody"); res.viewFits = await fits(); await picture("sale_view");
  await phone(true); res.viewPhone = await fits(); await picture("sale_view_phone"); await phone(false);
  await clickBtn("Change the sale"); await dialogOpen("Change the sale of Rogue");
  await settled(`/31,200/.test(document.querySelector(".pur-sum").innerText)`, "the sale's own figures, back in the form");
  res.again = await ev(`[...document.querySelectorAll("[data-leg-to]")].map((s, i) => [s.value, document.querySelectorAll("[data-leg-amt]")[i].value])`);
  await leg(0, W.old, "4000"); await leg(1, W.chk, "6000");
  await settled(`/32,200/.test(document.querySelector(".pur-sum").innerText)`, "the loan worked out again");
  await clickBtn("Save changes"); await dialogShut();
  await ev(`saleView(1); 1`); await dialogOpen("Sale of Rogue");
  res.changed = await ev(`[...document.querySelectorAll("#dlgBody table.opening")].pop().querySelector("tr:last-child td:last-child").innerText`);
  await picture("sale_changed");
  await ev(`window._yes = confirmBox; confirmBox = async t => { window._asked = t; return true; }; 1`);
  await clickBtn("Delete the sale"); await dialogShut(); res.asked = await ev(`window._asked`);
  await ev(`confirmBox = window._yes; 1`);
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
    await purchase(res.purchase = {});
    if (W.rogue) await sale(res.sale = {});
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
