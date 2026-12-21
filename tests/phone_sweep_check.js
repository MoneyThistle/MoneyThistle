// The phone-width sweep (Finding 61, 1c): every main page at 390 and 360 pixels wide, and Home on a
// wide screen with its due card in a column, in a real (headless) Chrome against a test server
// filled with the sample world plus stress data (a very long payee, a seven-figure amount, an
// account shared in with its bills). Run by tests/test_app.py:
//   node --experimental-websocket tests/phone_sweep_check.js <base> <chrome> <user> <password> <account id> <share id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, ACCT, SHARE] = process.argv.slice(2);
const PORT = 9200 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_sweep_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1300,1000", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const settle = async () => { await sleep(80); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(300); };

// The pages swept: every main surface, each tool, the shared account's page.
const PAGES = [["Home", "#/home"], ["Accounts", "#/accounts"], ["Register", `#/accounts/${ACCT}`], ["Bills: Coming up", "#/bills"],
  ["Bills: All scheduled items", "#/bills/all"], ["Budgets", "#/budget"], ["Tools: Promotional Balances Tracker", "#/tools/promos"],
  ["Tools: Loan Calculator", "#/tools/loan"], ["Reports", "#/reports"], ["Files", "#/files"], ["Settings", "#/settings"],
  ["Quick Add", "#/quick"], ["Shared account", `#/accounts/s${SHARE}`]];

// Does the page scroll sideways? And if so, what sticks out (the deepest elements past the edge).
const MEASURE = `(() => {
  const w = document.documentElement.clientWidth, sw = document.documentElement.scrollWidth;
  const out = [];
  if (sw > w) for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > w + 1 && ![...el.children].some(c => c.getBoundingClientRect().right > w + 1)) {
      out.push(el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : "") +
        (el.closest("[data-card]") ? " in " + el.closest("[data-card]").dataset.card : "") + " " + Math.round(r.right));
      if (out.length >= 6) break;
    }
  }
  return { w, sw, ok: sw <= w, culprits: out };
})()`;
// The due lists on the page: each fits its own width (nothing scrolls inside it), with every amount
// whole and every Enter on screen.
const DUE = `(() => [...document.querySelectorAll(".duelist")].map(d => ({
  fits: d.scrollWidth <= d.clientWidth + 1,
  amounts: [...d.querySelectorAll(".duerow > td.num:nth-child(3)")].every(td => td.getBoundingClientRect().right <= document.documentElement.clientWidth + 1),
  enters: [...d.querySelectorAll(".duerow [data-enter]")].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth + 1; }),
  rows: d.querySelectorAll(".duerow").length })))()`;

(async () => {
  const res = { sweep: {} };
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
    await sleep(3000); await settle();
    for (const width of [390, 360]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: true });
      const page = res.sweep[width] = {};
      for (const [name, hash] of PAGES) {
        await ev(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(500); await settle();
        page[name] = await ev(MEASURE);
        if (name === "Register")   // (a balance checkpoint row among the entries: no wider than the other rows)
          page[name].checkpoint = await ev(`[...document.querySelectorAll("#reg tr.checkpoint")].map(r => ({ fits: r.getBoundingClientRect().width <= Math.max(...[...document.querySelectorAll("#reg tr.click:not(.checkpoint)")].map(o => o.getBoundingClientRect().width)) + 1,
            bars: getComputedStyle(r.firstElementChild).boxShadow.includes("inset"), label: r.textContent.includes("Balance checkpoint") }))`);
        const due = await ev(DUE);
        if (due.length) page[name].due = due;
      }
    }
    // A wide screen: Home in columns, the due card in one of them.
    await send("Emulation.setDeviceMetricsOverride", { width: 1300, height: 1000, deviceScaleFactor: 1, mobile: false });
    await ev(`location.hash = "#/bills"; 1`); await sleep(300); await settle();
    await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
    res.desktop = await ev(MEASURE);
    res.desktop.columns = await ev(`getComputedStyle(document.querySelector(".grid.home")).gridTemplateColumns.split(" ").length`);
    res.desktop.card = await ev(`(() => { const c = document.querySelector('.card[data-card="due"]'); const col = c.parentElement;
      return { cardWidth: Math.round(c.getBoundingClientRect().width), colWidth: Math.round(col.getBoundingClientRect().width),
        inColumn: c.getBoundingClientRect().right <= col.getBoundingClientRect().right + 1 && c.scrollWidth <= c.clientWidth + 1 }; })()`);
    res.desktop.due = await ev(DUE);
    // The same card in a skinny column (a narrower window): it narrows as it would on a phone.
    await send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    res.skinny = await ev(MEASURE);
    res.skinny.due = await ev(DUE);
    res.skinny.narrowForm = await ev(`getComputedStyle(document.querySelector('.card[data-card="due"] .duerow > td')).paddingLeft`);
    // No Skip button on any row: the record dialog has it.
    await ev(`location.hash = "#/bills"; 1`); await sleep(500); await settle();
    res.skipOnRows = await ev(`[...document.querySelectorAll(".duerow button, .duerow .btn")].filter(b => /skip/i.test(b.textContent)).length`);
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
