// The "Average of the last N" card: a full date and a full amount on one line (Mike's ruling, 2026-12-11),
// in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/avg_card_check.js <base> <chrome> <user> <password> <bill id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, BID, ACCT] = process.argv.slice(2);
const PORT = 9890 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_avg_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
// Open the scheduled item's editor, then its "Average of the last N" card; measure it.
const card = async () => {
  await ev(`(async () => { const d = await GET("/api/bills"); editBill(d.bills.find(b => b.id === ${+BID})); return 1; })()`);
  await sleep(1200);
  await ev(`document.querySelector("#avgOpen").click(); 1`); await sleep(600);
  const m = await ev(`(() => {
    const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
    const a = document.getElementById("avgCard"), b = a.getBoundingClientRect();
    const cells = [...a.querySelectorAll("tr")].map(tr => { const [d, n] = tr.cells;
      return { date: d.textContent.trim(), amount: n.textContent.trim(), oneLine: lines(d) === 1 && lines(n) === 1 && Math.abs(d.getBoundingClientRect().top - n.getBoundingClientRect().top) < 2 }; });
    return { rows: cells.length, cells, width: b.width, inScreen: b.left >= 0 && b.right <= document.documentElement.clientWidth, vw: document.documentElement.clientWidth };
  })()`);
  await ev(`document.getElementById("avgCard").close(); document.getElementById("dlg").close(); 1`); await sleep(400);
  return m;
};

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
    await sleep(3000);
    await ev(`location.hash = "#/bills"; 1`); await sleep(2000);
    res.desktop = await card();
    // The register's dates (Mike, 2026-12-11): each on one line, beside long payees and wide amounts.
    const reg = async () => {
      await ev(`location.hash = "#/accounts/${+ACCT}"; 1`); await sleep(2500);
      return ev(`(() => {
        const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; };
        const cells = [...document.querySelectorAll("#reg td.rdate")].filter(td => td.getClientRects().length);
        return { count: cells.length, dates: cells.map(td => td.textContent.trim()), oneLine: cells.every(td => lines(td) === 1),
          payeeWraps: [...document.querySelectorAll("#reg tr[data-id] td:nth-child(5)")].some(td => lines(td) > 1) };
      })()`);
    };
    res.register = await reg();
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(800);
    res.registerPhone = await reg();
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
