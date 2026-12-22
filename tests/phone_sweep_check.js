// The phone-width sweep (Finding 61, 1c): every main page at 390 and 360 pixels wide, and Home on a
// wide screen with its due card in a column, in a real (headless) Chrome against a test server
// filled with the sample world plus stress data (a very long payee, a seven-figure amount, an
// account shared in with its bills). Run by tests/test_app.py:
//   node --experimental-websocket tests/phone_sweep_check.js <base> <chrome> <user> <password> <account id> <share id>
// Prints one JSON object of observations; the Python test asserts on them.
// The combined package (2026-12-21) adds, at each width: Home's Looking ahead card in Balances and in
// Chart view, the "Where the money went" donut, every due row's buttons, and the record dialog opened
// from Home, Bills & Deposits and Quick add (its Pay this bill / View account links and where Skip
// sits); at the end, on a wide screen, the dialog is used: Pay this bill, then Record; View account,
// then Skip.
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
// Home's Looking ahead card in Balances view: the table, or each account stacked with its three
// figures labelled; nothing scrolls sideways in the card, each figure is whole and inside the card.
const LA = `(() => { const c = document.querySelector('.card[data-card="forecast"]'); if (!c) return null;
  const box = c.querySelector(".fcbal"); if (!box) return { view: "chart" };
  const cr = c.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  const rows = [...box.querySelectorAll("tr:not(.fcb-head)")];
  const whole = v => { const b = v.getBoundingClientRect(); return b.width > 0 && b.left >= cr.left - 1 && b.right <= cr.right + 1 && b.right <= vw + 1 && v.scrollWidth <= v.clientWidth + 1; };
  return { stacked: box.classList.contains("stacked"), scrollx: !!c.querySelector(".scrollx"),
    cardFits: c.scrollWidth <= c.clientWidth + 1 && box.scrollWidth <= box.clientWidth + 1,
    head: getComputedStyle(box.querySelector(".fcb-head")).display !== "none", columns: box.querySelectorAll(".fcb-head th").length,
    rowDisplay: rows.length ? getComputedStyle(rows[0]).display : "", rows: rows.length,
    figures: rows.every(r => r.querySelectorAll(".fcb-v").length === 3 && [...r.querySelectorAll(".fcb-v")].every(whole)),
    names: rows.every(r => whole(r.querySelector(".fcb-name")) || r.querySelector(".fcb-name").getBoundingClientRect().right <= cr.right + 1),
    labels: rows.map(r => [...r.querySelectorAll(".fcb-l")].filter(l => getComputedStyle(l).display !== "none").map(l => l.textContent)),
    millions: rows.some(r => /\\d,\\d{3},\\d{3}/.test(r.textContent)), cardWidth: Math.round(c.clientWidth),
    text: rows.map(r => r.textContent.replace(/\\s+/g, " ").trim()) }; })()`;
// Does Looking ahead's chart fill its card? Drawn at its box's own width (not stretched), as wide as
// the card less its padding, the plot spanning it, each line's number just past the lines' ends.
const FILL = sel => `(() => { const svg = document.querySelector(${JSON.stringify(sel)}); if (!svg) return null;
  const box = svg.parentElement, card = box.closest(".card"), vb = svg.viewBox.baseVal, grid = svg.querySelector("line.grid");
  const x1 = +grid.getAttribute("x1"), x2 = +grid.getAttribute("x2"), sw = svg.getBoundingClientRect().width;
  const inner = el => { const s = getComputedStyle(el); return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
  return { svgWidth: Math.round(sw), boxWidth: Math.round(inner(box)), cardInner: Math.round(inner(card)), vbWidth: Math.round(vb.width),
    plotPx: Math.round((x2 - x1) * sw / vb.width), axis: Math.round(x1), right: Math.round(vb.width - x2),
    endsAtLines: [...svg.querySelectorAll("text.endnum")].every(t => Math.abs(+t.getAttribute("x") - (x2 + 5)) < 0.5),
    ends: svg.querySelectorAll("text.endnum").length, view: document.documentElement.clientWidth }; })()`;
const HOMECHART = '.card[data-card="forecast"] svg.fcchart', REPCHART = "#fcChart svg.fcchart";
// Its Chart view: the numbers at the lines' ends, the legend under it, how wide the plot is.
const CH = `(() => { const c = document.querySelector('.card[data-card="forecast"]'); const svg = c && c.querySelector("svg.fcchart"); if (!svg) return null;
  const vb = svg.viewBox.baseVal, grid = svg.querySelector("line.grid"), x1 = +grid.getAttribute("x1"), x2 = +grid.getAttribute("x2");
  const legend = [...c.querySelectorAll(".fc-legend > *")].map(s => { const n = s.querySelector(".lnum"); const name = [...s.childNodes].filter(x => x.nodeType === 3).map(x => x.textContent).join("").trim();
    const r = s.getBoundingClientRect();
    return { n: n ? n.textContent : "", name, key: !!s.querySelector("svg.fc-key"), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) }; });
  return { nums: [...svg.querySelectorAll("text.endlabel")].map(t => t.textContent), legend, plot: +((x2 - x1) / vb.width).toFixed(3),
    right: Math.round(vb.width - x2), svgWidth: Math.round(svg.getBoundingClientRect().width), cardWidth: Math.round(c.clientWidth),
    label: svg.getAttribute("aria-label"), pageOk: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    cardFits: c.scrollWidth <= c.clientWidth + 1, fill: ${FILL(HOMECHART)} }; })()`;
// Reports → Looking ahead draws the same chart: numbered lines, its list of accounts the legend.
const REP = `(() => { const svg = document.querySelector("#fcChart svg.fcchart"); if (!svg) return null;
  const vb = svg.viewBox.baseVal, grid = svg.querySelector("line.grid");
  return { nums: [...svg.querySelectorAll("text.endlabel")].map(t => t.textContent), label: svg.getAttribute("aria-label"),
    right: Math.round(vb.width - +grid.getAttribute("x2")),
    list: [...document.querySelectorAll(".fc-accts tr")].filter(r => r.querySelector(".fc-k")).map(r => ({ n: r.querySelector(".fc-k .lnum").textContent,
      name: r.querySelector("label").textContent.replace(r.querySelector(".fc-k .lnum").textContent, "").trim(), ticked: !!(r.querySelector("input") || {}).checked,
      top: Math.round(r.querySelector(".fc-k").getBoundingClientRect().top) })),
    ok: document.documentElement.scrollWidth <= document.documentElement.clientWidth, fill: ${FILL(REPCHART)} }; })()`;
async function reportsChart() {
  await ev(`location.hash = "#/reports/forecast"; 1`); await sleep(500); await settle();
  const r = await ev(REP);
  await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
  return r;
}
// A phone turned to landscape and back, the chart open: it is drawn again at each width it is given.
async function turn(sel) {
  const out = {};
  for (const [k, width, height] of [["portrait", 390, 844], ["landscape", 844, 390], ["portraitAgain", 390, 844]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    await sleep(700);
    out[k] = await ev(FILL(sel));
  }
  return out;
}
// "Where the money went": side by side, or the legend under a centered donut.
const DN = `(() => { const c = document.querySelector('.card[data-card="spending"]'); if (!c) return null;
  const svg = c.querySelector("svg.donut"), lg = c.querySelector(".legend"), cw = c.querySelector(".chartwrap").getBoundingClientRect();
  const d = svg.getBoundingClientRect(), l = lg.getBoundingClientRect();
  return { stacked: l.top >= d.bottom - 1, offset: Math.round((d.left + d.width / 2) - (cw.left + cw.width / 2)),
    sideBySide: l.left >= d.right - 1, donutLeft: Math.round(d.left - cw.left) }; })()`;
// Every due row's buttons and links (Enter alone).
const ROWS = `[...document.querySelectorAll(".duerow")].map(r => ({ who: r.querySelector(".duewhat").firstChild.textContent.trim().slice(0, 30),
  acts: [...r.querySelectorAll("button, a")].map(b => b.textContent.trim()) }))`;
// The record dialog as it is open now.
const DLG = `(() => { const d = document.getElementById("dlg"); if (!d.open) return { open: false };
  const f = document.getElementById("dlgFoot"), items = [...f.children], r = el => el.getBoundingClientRect();
  const skip = items.find(e => e.dataset.dlgbtn === "skip"), rest = items.filter(e => e !== skip);
  const link = k => items.filter(e => e.dataset.dlgbtn === k).map(a => ({ tag: a.tagName, target: a.target, href: a.getAttribute("href"), text: a.textContent }));
  return { open: true, title: document.getElementById("dlgTitle").textContent, labels: items.map(e => e.textContent.trim()), pay: link("pay"), view: link("view"),
    skipFirst: !!skip && items[0] === skip, skipLeft: skip ? Math.round(r(skip).left - r(f).left) : null,
    apart: skip ? rest.every(e => r(e).top >= r(skip).bottom - 1 || r(e).left - r(skip).right >= 16) : null,
    restRight: rest.length ? Math.round(r(f).right - Math.max(...rest.map(e => r(e).right))) : null,
    inside: items.every(e => r(e).left >= r(d).left - 1 && r(e).right <= r(d).right + 1),
    fits: d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 }; })()`;
const enterRow = who => `(() => { const row = [...document.querySelectorAll(".duerow")].find(r => r.querySelector(".duewhat").textContent.includes(${JSON.stringify(who)}));
  const b = row && row.querySelector("[data-enter]"); if (!b) return false; b.click(); return true; })()`;
// A real click (a link opening a new tab needs one: a click from a script is a popup and is blocked).
async function realClick(selector) {
  const p = await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!p) return false;
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
  return true;
}
const clickFoot = text => `(() => { const b = [...document.getElementById("dlgFoot").children].find(e => e.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`;

// The due lists on the page: each fits its own width (nothing scrolls inside it), with every amount
// whole and every Enter on screen.
const DUE = `(() => [...document.querySelectorAll(".duelist")].map(d => ({
  fits: d.scrollWidth <= d.clientWidth + 1,
  amounts: [...d.querySelectorAll(".duerow > td.num:nth-child(3)")].every(td => td.getBoundingClientRect().right <= document.documentElement.clientWidth + 1),
  enters: [...d.querySelectorAll(".duerow [data-enter]")].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth + 1; }),
  rows: d.querySelectorAll(".duerow").length })))()`;

// Pictures for a person to look at (SWEEP_SHOTS=<folder>): the element scrolled into view.
async function shot(name, selector) {
  const dir = process.env.SWEEP_SHOTS; if (!dir) return;
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (e) e.scrollIntoView({ block: "center" }); return 1; })()`); await sleep(200);
  const r = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(dir, name + ".png"), Buffer.from(r.data, "base64"));
}
// Home's Looking ahead in both views (Balances, then Chart, then back) and the donut.
async function homeCards(into, tag) {
  if (tag) { await shot(tag + "-balances", '.card[data-card="forecast"]'); await shot(tag + "-donut", '.card[data-card="spending"]'); }
  into.looking = await ev(LA);
  into.donut = await ev(DN);
  await ev(`document.querySelector("[data-fview=chart]").click(); 1`); await sleep(400); await settle();
  into.chart = await ev(CH);
  if (tag) await shot(tag + "-chart", '.card[data-card="forecast"]');
  await ev(`document.querySelector("[data-fview=table]").click(); 1`); await sleep(400); await settle();
  into.back = await ev(LA);
}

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
        if (["Home", "Bills: Coming up", "Quick Add"].includes(name)) {
          page[name].rows = await ev(ROWS);
          // The record dialog from this surface: an item paid online, a transfer with an account to
          // view, and one with neither (opened, looked at, cancelled).
          page[name].dialogs = {};
          for (const who of ["Lakeside Electric", "Brookside", "Northern Regional"]) {
            if (!await ev(enterRow(who))) { page[name].dialogs[who] = null; continue; }
            await sleep(300); await settle();
            page[name].dialogs[who] = await ev(DLG);
            if (name === "Home" && who === "Lakeside Electric") await shot(width + "-dialog", "#dlgFoot");
            await ev(clickFoot("Cancel")); await sleep(200);
          }
        }
        if (name === "Home") await homeCards(page[name], String(width));
      }
      (res.phoneReports = res.phoneReports || {})[width] = await reportsChart();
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
    await homeCards(res.desktop, "desktop");
    res.desktop.rows = await ev(ROWS);
    // The same wide window with Looking ahead given a skinny column (330px): it stacks, by the width
    // the card is given and not the window's.
    await ev(`document.querySelector('.card[data-card="forecast"]').style.width = "330px"; 1`); await sleep(400);
    res.desktop.squeezed = await ev(LA);
    res.desktop.squeezedPage = await ev(MEASURE);
    await shot("desktop-squeezed", '.card[data-card="forecast"]');
    await ev(`document.querySelector('.card[data-card="forecast"]').style.width = ""; 1`); await sleep(400);
    res.desktop.unsqueezed = await ev(LA);
    // Reports → Looking ahead draws the same chart: numbered lines, its list of accounts the legend.
    await ev(`location.hash = "#/reports/forecast"; 1`); await sleep(500); await settle();
    res.reports = await ev(REP);
    await shot("desktop-reports", "#fcCard");
    await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
    // The same card in a skinny column (a narrower window): it narrows as it would on a phone.
    await send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    res.skinny = await ev(MEASURE);
    res.skinny.due = await ev(DUE);
    res.skinny.narrowForm = await ev(`getComputedStyle(document.querySelector('.card[data-card="due"] .duerow > td')).paddingLeft`);
    await homeCards(res.skinny);
    res.skinny.reportsChart = await reportsChart();
    // A very wide screen: room for Looking ahead's whole table, even with figures in the millions.
    await send("Emulation.setDeviceMetricsOverride", { width: 2200, height: 1000, deviceScaleFactor: 1, mobile: false });
    await ev(`location.hash = "#/bills"; 1`); await sleep(300); await settle();
    await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
    res.wide = await ev(MEASURE);
    await homeCards(res.wide);
    res.wide.reportsChart = await reportsChart();
    if (process.env.SWEEP_SHOTS) {
      await ev(`document.querySelector("[data-fview=chart]").click(); 1`); await sleep(400); await settle();
      await shot("wide-chart", '.card[data-card="forecast"]');
      await ev(`document.querySelector("[data-fview=table]").click(); 1`); await sleep(400); await settle();
    }
    // Turning a phone with the chart open, on Home and in Reports.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
    await ev(`document.querySelector("[data-fview=chart]").click(); 1`); await sleep(400); await settle();
    res.turnHome = await turn(HOMECHART);
    await shot("landscape-home-chart", '.card[data-card="forecast"]');
    await ev(`document.querySelector("[data-fview=table]").click(); 1`); await sleep(400); await settle();
    await ev(`location.hash = "#/reports/forecast"; 1`); await sleep(500); await settle();
    res.turnReports = await turn(REPCHART);
    // Using the dialog (a wide screen): Pay this bill opens its page in a new tab and the dialog stays
    // open with what was typed; Record then records. View account the same, then Skip.
    await send("Emulation.setDeviceMetricsOverride", { width: 1300, height: 1000, deviceScaleFactor: 1, mobile: false });
    await ev(`location.hash = "#/home"; 1`); await sleep(500); await settle();
    const use = res.use = {};
    const tabs = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === "page").length;
    use.tabsBefore = await tabs();
    await ev(enterRow("Lakeside Electric")); await sleep(300); await settle();
    await ev(`(() => { const a = document.querySelector("#dlgBody [name=amount]"); a.value = "61.25"; a.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#dlgBody [name=number]").value = "conf-77"; return 1; })()`);
    use.hash = await ev("location.hash");
    use.payClicked = await realClick('#dlgFoot [data-dlgbtn="pay"]');
    await sleep(1500);
    use.tabsAfterPay = await tabs();
    use.afterPay = await ev(`({ open: document.getElementById("dlg").open, amount: (document.querySelector("#dlgBody [name=amount]") || {}).value,
      number: (document.querySelector("#dlgBody [name=number]") || {}).value, hash: location.hash, title: document.getElementById("dlgTitle").textContent })`);
    await ev(clickFoot("Record")); await sleep(500); await settle();
    use.afterRecord = await ev(`({ open: document.getElementById("dlg").open, toast: document.getElementById("toast").textContent })`);
    await ev(`location.hash = "#/bills"; 1`); await sleep(500); await settle();
    await ev(enterRow("Brookside")); await sleep(300); await settle();
    use.viewClicked = await realClick('#dlgFoot [data-dlgbtn="view"]');
    await sleep(1500);
    use.tabsAfterView = await tabs();
    use.afterView = await ev(`({ open: document.getElementById("dlg").open, hash: location.hash })`);
    await ev(clickFoot("Skip this occurrence")); await sleep(500); await settle();
    use.afterSkip = await ev(`({ open: document.getElementById("dlg").open, toast: document.getElementById("toast").textContent })`);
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
