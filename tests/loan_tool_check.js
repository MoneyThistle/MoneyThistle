// The Loan Calculator on the Tools tab (Mike's rulings, 2026-12-11), in a real (headless) Chrome against a
// test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/loan_tool_check.js <base> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS || "{}");
const PORT = 9300 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_loan_"));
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
const settle = async () => { await sleep(60); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(150); };
const fill = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`); await sleep(500); await settle(); };
const lines = root => ev(`Object.fromEntries([...document.querySelectorAll(${JSON.stringify(root)} + " table tr")].filter(tr => tr.cells.length === 2)
  .map(tr => [tr.cells[0].textContent.trim(), tr.cells[1].textContent.trim()]))`);
const cents = `(t => Math.round(parseFloat(t.replace(/[^0-9.-]/g, "")) * 100))`;

(async () => {
  const res = {};
  try {
    let list;
    for (let i = 0; i < 80; i++) { try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); break; } catch (e) { await sleep(200); } }
    ws = new WebSocket(list.find(t => t.type === "page").webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__pending = 0; (() => { const f = window.fetch.bind(window);
      window.fetch = (...a) => { window.__pending++; return f(...a).finally(() => { window.__pending--; }); }; })();` });
    await send("Page.navigate", { url: BASE + "/" }); await sleep(2500);
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await sleep(3000);
    await ev(`location.hash = "#/tools/loan"; 1`); await sleep(1500); await settle();
    res.tools = await ev(`[...document.querySelectorAll("nav.settabs .tabcell a")].map(h => h.textContent.trim())`);
    res.cards = await ev(`[...document.querySelectorAll(".tools-grid > .card > .head h2")].map(h => h.textContent.trim())`);
    // A price: the payment, the interest, the total and the payoff date.
    await fill("#ltApr", "6"); await fill("#ltYears", "5"); await fill("#ltPriceIn", "20000");
    res.price = { lines: await lines("#ltOut"), schedOpen: await ev(`document.querySelector("#ltSched").open`) };
    // The schedule, opened.
    await ev(`document.querySelector("#ltSched > summary").click(); 1`); await sleep(300);
    res.schedule = await ev(`(() => { const rows = [...document.querySelectorAll("#ltSched tr")].slice(1), c = ${cents};
      return { open: document.querySelector("#ltSched").open, rows: rows.length, principal: rows.reduce((s, r) => s + c(r.cells[2].textContent), 0),
        lastBalance: c(rows[rows.length - 1].cells[4].textContent), lastDate: rows[rows.length - 1].cells[0].textContent.trim() }; })()`);
    // "Set up this loan…": the new loan form with the worked-out terms.
    await ev(`document.querySelector("#ltSetup").click(); 1`); await sleep(1500); await settle();
    res.setup = { opened: await ev(`document.getElementById("dlg").open`),
      amount: await ev(`(document.querySelector("#dlgBody [name=original_amount]") || {}).value || ""`) };
    await ev(`document.getElementById("dlg").close(); 1`); await sleep(400);
    // The other direction: the payment you can afford.
    await ev(`(() => { const r = document.querySelector('#loanTool [name=lt_mode][value=amount]'); r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await fill("#ltPayIn", "386.66");
    res.afford = { lines: await lines("#ltOut"), priceShown: await ev(`getComputedStyle(document.querySelector("#ltPrice")).display !== "none"`) };
    // The Accounts sidebar calculator, as before.
    await ev(`location.hash = "#/accounts"; 1`); await sleep(1500); await settle();
    await ev(`loanCalculator(); 1`); await sleep(500);
    for (const [n, v] of [["apr", "6"], ["years", "5"], ["price", "20000"]])
      await ev(`(() => { const e = document.querySelector("#dlgBody [name=${n}]"); e.value = "${v}"; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
    await sleep(600); await settle();
    res.sidebar = await lines("#lcOut");
    // Duet Package 3 in the sidebar: a first payment date moves the payoff; a covered price is explained.
    const setD = async (n, v) => { await ev(`(() => { const e = document.querySelector("#dlgBody [name=${n}]"); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await sleep(500); await settle(); };
    await setD("first_payment", W.first);
    res.sidebarFirst = await lines("#lcOut");
    await setD("down", "20000");
    res.sidebarCovered = await ev(`document.querySelector("#lcOut").textContent.trim()`);
    await ev(`document.getElementById("dlg").close(); 1`); await sleep(300);
    // ... and the same on the Tools page.
    await ev(`location.hash = "#/tools/loan"; 1`); await sleep(1200); await settle();
    await fill("#ltApr", "6"); await fill("#ltYears", "5"); await fill("#ltPriceIn", "20000");
    res.toolBlank = await lines("#ltOut");
    await ev(`(() => { const e = document.querySelector('#loanTool [name=first_payment]'); e.value = ${JSON.stringify(W.first)}; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await sleep(600); await settle();
    res.toolFirst = await lines("#ltOut");
    await fill("#ltDown", "20000");
    res.toolCovered = { text: await ev(`document.querySelector("#ltOut").textContent.trim()`),
      sched: await ev(`!!document.querySelector("#ltSched")`) };
    await fill("#ltApr", "");
    await fill("#ltDown", "0");
    res.toolBlankRate = await ev(`document.querySelector("#ltOut").textContent.trim()`);
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
