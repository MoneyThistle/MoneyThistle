// The Loan Calculator on the Tools tab (Mike's rulings, 2026-12-11), in a real (headless) Chrome against a
// test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/loan_tool_check.js <base> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS || "{}");
const PORT = 9300 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_loan_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const { watch, rest, shown, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const fill = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`); await rest(); };   // (the pause before it works it out included)
const lines = root => ev(`Object.fromEntries([...document.querySelectorAll(${JSON.stringify(root)} + " table tr")].filter(tr => tr.cells.length === 2)
  .map(tr => [tr.cells[0].textContent.trim(), tr.cells[1].textContent.trim()]))`);
const cents = `(t => Math.round(parseFloat(t.replace(/[^0-9.-]/g, "")) * 100))`;

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await go("#/tools/loan"); await shown("#ltApr", "the Loan Calculator");
    res.tools = await ev(`[...document.querySelectorAll("nav.settabs .tabcell a")].map(h => h.textContent.trim())`);
    res.cards = await ev(`[...document.querySelectorAll(".tools-grid > .card > .head h2")].map(h => h.textContent.trim())`);
    // A price: the payment, the interest, the total and the payoff date.
    await fill("#ltApr", "6"); await fill("#ltYears", "5"); await fill("#ltPriceIn", "20000"); await shown("#ltOut table tr", "the calculator's answer");
    res.price = { lines: await lines("#ltOut"), schedOpen: await ev(`document.querySelector("#ltSched").open`) };
    // The schedule, opened.
    await ev(`document.querySelector("#ltSched > summary").click(); 1`); await shown("#ltSched[open] tr", "the schedule, opened");
    res.schedule = await ev(`(() => { const rows = [...document.querySelectorAll("#ltSched tr")].slice(1), c = ${cents};
      return { open: document.querySelector("#ltSched").open, rows: rows.length, principal: rows.reduce((s, r) => s + c(r.cells[2].textContent), 0),
        lastBalance: c(rows[rows.length - 1].cells[4].textContent), lastDate: rows[rows.length - 1].cells[0].textContent.trim() }; })()`);
    // "Set up this loan…": the new loan form with the worked-out terms.
    await ev(`document.querySelector("#ltSetup").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=original_amount]", "the new loan form");
    res.setup = { opened: await ev(`document.getElementById("dlg").open`),
      amount: await ev(`(document.querySelector("#dlgBody [name=original_amount]") || {}).value || ""`),
      payments: await ev(`(document.querySelector("#dlgBody [name=num_payments]") || {}).value || ""`) };
    await ev(`document.getElementById("dlg").close(); 1`); await dialogShut();
    // The other direction: the payment you can afford.
    await ev(`(() => { const r = document.querySelector('#loanTool [name=lt_mode][value=amount]'); r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await fill("#ltPayIn", "386.66"); await shown("#ltOut table tr", "the calculator's answer");
    res.afford = { lines: await lines("#ltOut"), priceShown: await ev(`getComputedStyle(document.querySelector("#ltPrice")).display !== "none"`) };
    // The Accounts sidebar calculator, as before.
    await go("#/accounts");
    await ev(`loanCalculator(); 1`); await dialogOpen(); await shown("#lcOut", "the sidebar's calculator");
    for (const [n, v] of [["apr", "6"], ["years", "5"], ["price", "20000"]])
      await ev(`(() => { const e = document.querySelector("#dlgBody [name=${n}]"); e.value = "${v}"; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
    await shown("#lcOut table tr", "the calculator's answer");
    res.sidebar = await lines("#lcOut");
    // Duet Package 3 in the sidebar: a first payment date moves the payoff; a covered price is explained.
    const setD = async (n, v) => { await ev(`(() => { const e = document.querySelector("#dlgBody [name=${n}]"); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await rest(); };
    // A long 0% loan: the final payment told apart; a payment that never pays the loan off; past the cap.
    const cards = async (set, out) => {
      const r = {};
      for (const [k, apr, years, price, ppy] of [["breakdown", "0", "20", "2000", "52"], ["never", "24", "32", "500", "12"], ["cap", "6", "30", "2000", "52"]]) {
        await set("apr", apr); await set("years", years); await set("price", price); await set("payments_per_year", ppy);
        r[k] = k === "breakdown" ? await lines(out) : await ev(`document.querySelector("${out}").textContent.trim()`);
      }
      await set("apr", "6"); await set("years", "5"); await set("price", "20000"); await set("payments_per_year", "12");
      return r;
    };
    res.sidebarCards = await cards(setD, "#lcOut");
    await setD("first_payment", W.first);
    res.sidebarFirst = await lines("#lcOut");
    await setD("down", "20000");
    res.sidebarCovered = await ev(`document.querySelector("#lcOut").textContent.trim()`);
    await ev(`document.getElementById("dlg").close(); 1`); await dialogShut();
    // ... and the same on the Tools page.
    await go("#/tools/loan"); await shown("#ltApr", "the Loan Calculator");
    await fill("#ltApr", "6"); await fill("#ltYears", "5"); await fill("#ltPriceIn", "20000"); await shown("#ltOut table tr", "the calculator's answer");
    res.toolBlank = await lines("#ltOut");
    const setT = async (n, v) => { await ev(`(() => { const e = document.querySelector("#loanTool [name=${n}]"); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await rest(); };
    res.toolCards = await cards(setT, "#ltOut");
    await setT("apr", "24"); await setT("years", "32"); await setT("price", "500");
    res.toolNever = await ev(`({ setup: document.querySelector("#ltSetup").disabled, sched: !!document.querySelector("#ltSched") })`);
    // The breakdown on a phone: inside its card, the page never wider than the screen.
    await setT("apr", "0"); await setT("years", "20"); await setT("price", "2000"); await setT("payments_per_year", "52");
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true }); await rest();
    res.phone = await ev(`(() => { const t = document.querySelector("#ltOut table").getBoundingClientRect(), c = document.querySelector("#loanTool").getBoundingClientRect();
      return { inside: t.right <= c.right + 0.5, page: document.documentElement.scrollWidth <= window.innerWidth }; })()`);
    if (W.shot) fs.writeFileSync(W.shot, Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).data, "base64"));
    await send("Emulation.clearDeviceMetricsOverride"); await rest();
    await setT("apr", "6"); await setT("years", "5"); await setT("price", "20000"); await setT("payments_per_year", "12");
    await ev(`(() => { const e = document.querySelector('#loanTool [name=first_payment]'); e.value = ${JSON.stringify(W.first)}; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await rest();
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
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
