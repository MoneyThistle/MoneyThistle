// The splits round on the screen (Mike's rulings, 2026-12-09), in a real (headless) Chrome against a
// test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/splits_screen_check.js <base> <chrome> <user> <password> <account> <group> <bill group> <category> <date>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, ACCT, GID, BGID, HOUSE, NEWDATE, LGID] = process.argv.slice(2);
const PORT = 9950 + Math.floor(Math.random() * 40);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_splits_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
const amounts = () => ev(`GET("/api/transactions?account=${ACCT}").then(l => l.filter(t => t.group_id == ${GID}).map(t => t.amount).sort((a, b) => a - b))`);
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);
const setVal = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
// Open the split payment ("Open payment" from the entry line) and type a new amount, then Save.
async function openWith(amount, date) {
  await ev(`location.hash = "#/home"`); await sleep(500);
  await ev(`location.hash = "#/accounts/${ACCT}"`); await sleep(1800);
  await ev(`(() => { const r = document.querySelector('tr[data-group="${GID}"]'); r.cells[2].click(); return 1; })()`); await sleep(600);
  await ev(`document.querySelector("#e_opensplit").click(); 1`); await sleep(900);
  if (amount != null) await setVal("#dlgBody [name=amount]", amount);
  if (date != null) await setVal("#dlgBody [name=date]", date);
  await clickBtn("Save"); await sleep(1000);
}
const editor = () => ev(`(() => { const b = document.querySelector("#editSplit"); if (!b) return null;
  return { why: (document.querySelector("#rebalWhy") || {}).textContent.replace(/\\s+/g, " ").trim(), name: b.querySelector(".rs-dname").textContent.trim(),
    left: b.querySelector(".rs-left").textContent.trim(), lines: b.querySelectorAll(".rs-line").length,
    catOnTop: !!b.querySelector(".rs-default select, .rs-default input") }; })()`);

(async () => {
  const res = {};
  try {
    let list;
    for (let i = 0; i < 80; i++) { try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); break; } catch (e) { await sleep(200); } }
    ws = new WebSocket(list.find(t => t.type === "page").webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: BASE + "/" }); await sleep(2500);
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await sleep(2500);
    await ev(`location.hash = "#/accounts/${ACCT}"`); await sleep(2000);
    // Item 1: the row's summary is the pill alone; ▸ still shows the parts; an entered bill keeps its list.
    res.row = await ev(`(() => { const r = document.querySelector('tr[data-group="${GID}"]');
      r.querySelector('[data-tog="${GID}"]').click();
      return { summary: r.cells[5].textContent.trim(), pill: !!r.cells[5].querySelector("[data-splittag]"),
        partsShown: [...document.querySelectorAll('tr[data-part="${GID}"]')].filter(x => !x.hidden).length }; })()`);
    res.billRow = await ev(`document.querySelector('tr[data-group="${BGID}"]').cells[5].textContent.trim()`);
    // The entry line: no Parts field for a category split (a register one, an entered bill's); a loan
    // payment keeps its field.
    const entryLabels = async gid => {
      await ev(`document.querySelector('tr[data-group="' + ${JSON.stringify(String(gid))} + '"]').cells[2].click(); 1`); await sleep(600);
      return ev(`[...document.querySelectorAll("#entry label")].map(l => l.textContent.trim())`);
    };
    res.entrySplit = await entryLabels(GID);
    res.entryBill = await entryLabels(BGID);
    if (LGID) res.entryLoan = await entryLabels(LGID);
    // Item 2, up: 100 -> 120 opens the editor; Save is refused while 20.00 is left; Cancel leaves it all.
    await openWith("120");
    res.up = await editor();
    await clickBtn("Save"); await sleep(700);
    res.up.refused = await ev(`(document.querySelector("#dlgErr") || {}).textContent || ""`);
    res.afterRefused = await amounts();
    await clickBtn("Cancel"); await sleep(600);
    res.afterCancel = await amounts();
    // Down: 100 -> 90 shows 10.00 over; balanced by lowering a part, it saves both together.
    await openWith("90");
    res.down = await editor();
    await setVal("#editSplit .rs-line:nth-child(1) [data-rs-amt]", "60");
    await clickBtn("Save"); await sleep(1500);
    res.afterDown = await amounts();
    // Up again, placed by adding a part.
    await openWith("110");
    await ev(`document.querySelector("#editSplit [data-rs-add]").click(); 1`); await sleep(200);
    await ev(`(() => { const l = [...document.querySelectorAll("#editSplit .rs-line")].pop(); const s = l.querySelector("select");
      s.value = ${JSON.stringify(HOUSE)}; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await setVal("#editSplit .rs-line:last-child [data-rs-amt]", "20");
    await clickBtn("Save"); await sleep(1500);
    res.afterUp = await amounts();
    // The amount unchanged: no editor; the date saves as before.
    await openWith(null, NEWDATE);
    const ed = await editor();
    res.sameAmount = { editor: !!ed, date: await ev(`GET("/api/transactions?account=${ACCT}").then(l => l.find(t => t.group_id == ${GID}).date)`),
      sum: (await amounts()).reduce((s, a) => s + a, 0) };
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
