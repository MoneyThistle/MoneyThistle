// The Extra Payment Explorer and Refinance Break-Even on the Tools tab (Tools round 2, 2026-12-25), in a real
// (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/loan_explorer_check.js <base> <chrome> <user> <password> <ids>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS);   // (car, eighteen, empty, house: { env, id })
const PORT = 8700 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_explore_"));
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
const { watch, rest, front, shown, says, go, resized, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
const set = async (sel, v) => { await ev(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`); await rest(); };
const setAll = async o => { await ev(`(() => { for (const [k, v] of Object.entries(${J(o)})) { const e = document.querySelector(k); e.value = v;
  e.dispatchEvent(new Event("input", { bubbles: true })); } return 1; })()`); await rest(); };
const click = async sel => { await ev(`document.querySelector(${J(sel)}).click(); 1`); await rest(); };
const text = sel => ev(`(e => e ? e.textContent.replace(/\\s+/g, " ").trim() : null)(document.querySelector(${J(sel)}))`);
const rows = root => ev(`Object.fromEntries([...document.querySelectorAll(${J(root)} + " > table tr")].slice(1).map(tr => [tr.cells[0].textContent.trim(), [tr.cells[1].textContent.trim(), tr.cells[2] ? tr.cells[2].textContent.trim() : ""]]))`);
// The refinance's figures side by side: each row's texts, and its marks (b: best, w: worst, -: none) as read by a
// person and by a screen reader; the headings.
const matrix = () => ev(`(() => { const t = document.querySelector("#rfMatrix"); if (!t) return null;
  const rows = [...t.rows].slice(1), mark = c => c.classList.contains("best") ? "b" : c.classList.contains("worst") ? "w" : "-";
  return { heads: [...t.rows[0].cells].slice(1).map(c => c.textContent.trim()), order: rows.map(r => r.cells[0].textContent.trim()),
    rows: Object.fromEntries(rows.map(r => [r.cells[0].textContent.trim(), [...r.cells].slice(1).map(c => c.querySelector(".v").textContent.trim())])),
    marks: Object.fromEntries(rows.map(r => [r.cells[0].textContent.trim(), [...r.cells].slice(1).map(mark).join("")])),
    said: [...t.querySelectorAll(".rf-mark")].every(s => s.textContent.trim() && s.getAttribute("aria-label") && s.getAttribute("role") === "img"
      && s.textContent.trim() === (s.parentElement.classList.contains("best") ? "✓" : "✗")),
    unmarked: [...t.querySelectorAll("td.num:not(.best):not(.worst) .rf-mark")].length }; })()`);
// (what this browser tab remembers of the tools, dropped: the next one opens as in a new tab)
const forget = () => ev(`Object.keys(sessionStorage).filter(k => k.startsWith("mt-tool-")).forEach(k => sessionStorage.removeItem(k)); 1`);
const state = () => ev(`({ hash: location.hash, button: (document.querySelector("#loanGo") || {}).textContent || null,
  loan: (s => s ? s.selectedOptions[0].textContent : null)(document.querySelector("#loanPick")),
  offered: [...document.querySelectorAll("#loanPick option")].map(o => o.textContent), dialog: document.getElementById("dlg").open })`);
const landed = async () => { await shown("#loanWhatIf, #reg", "a loan's page"); return ev(`({ hash: location.hash, title: document.querySelector("#view h1").firstChild.textContent.trim() })`); };
const pick = async name => { const v = await ev(`[...document.querySelectorAll("#loanPick option")].find(o => o.textContent === ${J(name)}).value`); await set("#loanPick", v); };
const bar = async key => { await ev(`barPick(${J(key)}).then(() => 1)`); await rest(); };
// Text on the page (labels and tips too) that the app's own audit says has no translation.
const missing = () => ev(`(() => { const n = s => String(s || "").replace(/\\s+/g, " ").trim(), on = new Set();
  for (const e of document.querySelectorAll("#view, #view *")) { for (const c of e.childNodes) if (c.nodeType === 3) on.add(n(c.data));
    for (const a of ["title", "aria-label", "placeholder"]) on.add(n(e.getAttribute(a))); }
  return [...I18N_MISSES].filter(m => on.has(m)); })()`);
const fits = () => ev(`(() => { const c = document.querySelector(".tools-grid > .card"), r = c.getBoundingClientRect();
  return { page: document.documentElement.scrollWidth <= window.innerWidth, card: c.scrollWidth <= c.clientWidth + 1,
    out: [...c.querySelectorAll("*")].filter(e => !e.closest(".scrollx") && e.getBoundingClientRect().right > r.right + 1).map(e => e.tagName + "#" + e.id),
    // (a table wider than the card stays a table and scrolls in its own box: each figure and heading comes
    // fully into view there, while the page itself can't be moved sideways)
    matrix: (t => { if (!t) return null; const box = t.closest(".scrollx"), b = () => box.getBoundingClientRect(), hidden = [];
      for (const e of t.querySelectorAll("th.num, .v")) { box.scrollLeft = 0; box.scrollLeft = e.getBoundingClientRect().right - b().right + 8;
        const x = e.getBoundingClientRect(); if (x.left < b().left - 1 || x.right > b().right + 1) hidden.push(e.textContent.trim()); }
      box.scrollLeft = 0; window.scrollTo(200, window.scrollY); const moved = window.scrollX; window.scrollTo(0, window.scrollY);
      return { table: getComputedStyle(t).display === "table" && getComputedStyle(t.rows[1]).display === "table-row", inside: b().right <= r.right + 1 && b().left >= r.left - 1,
        scrolls: box.scrollWidth > box.clientWidth + 1, hidden, moved }; })(c.querySelector("#rfMatrix")),
    cells: [...c.querySelectorAll("#rfMatrix td, #rfMatrix th")].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()) }; })()`);

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(m.currentTarget, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    // 1. From the loan: What if… opens the Explorer with that loan, and Return to Loan goes back to it.
    await bar(`e:${W.car.env}`);
    await go(`#/accounts/${W.car.id}`); await shown("#loanWhatIf", "the loan's What if");
    res.whatIfName = await text("#loanWhatIf");
    await click("#loanWhatIf"); await shown("#exOut table", "the Explorer's answer");
    res.door = await state();
    res.asItStands = { rows: await rows("#exOut"), now: await text(".loan-now"), sched: await ev(`document.querySelector("#ltSched").open`) };
    // Example F, typed; an opened schedule stays open as figures change.
    await click("#ltSched > summary");
    await set("#exEvery", "150"); await set("#exEveryDate", "2027-03-15"); await set("#exEveryPpy", "12");
    res.f = { rows: await rows("#exOut"), verdict: await text("#exOut .notice"), open: await ev(`document.querySelector("#ltSched").open`),
      sched: await ev(`[...document.querySelectorAll("#ltSched tr")].slice(0, 4).map(r => [...r.cells].map(c => c.textContent.trim()))`) };
    // How often: the converted payment is filled in.
    await set("#exEvery", ""); await set("#exPpy", "26");
    res.biweekly = { pay: await ev(`document.querySelector("#exPay").value`), rows: await rows("#exOut") };
    // Another loan picked: Return still goes to the one that opened it.
    await pick("Truck"); await shown("#exOut table", "the Explorer's answer");
    res.doorPicked = { ...await state(), now: await text(".loan-now") };
    await click("#loanGo"); res.returned = await landed();
    // 2. From Tools, with everything in view: Go to Loan follows the loan picked, wherever it lives.
    await forget(); await bar("all"); await click('#tabs a[data-tab="tools"]'); await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer");
    res.direct = await state();
    await pick("House"); await shown("#exOut table", "the Explorer's answer");
    res.directPicked = await state();
    await click("#loanGo"); res.went = await landed();
    // (a loan in an environment I may only look at, and one shared to look at)
    await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer");
    await pick("Viewed Loan"); await shown("#exOut table", "the Explorer's answer"); res.viewed = await rows("#exOut");
    await pick("Shared Loan"); await shown("#exOut table", "the Explorer's answer"); res.shared = await rows("#exOut");
    await click("#loanGo"); await shown("#reg", "the shared register"); res.sharedWent = await ev(`({ hash: location.hash, title: document.querySelector("#view h1").firstChild.textContent.trim() })`);
    // (only an account shared with me in view: that loan alone; then a loan's own What if… from outside the view)
    await bar(`s:${W.share}`); await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer");
    res.shareOnly = await state(); await click("#loanGo"); await shown("#reg", "the shared register"); res.shareOnlyWent = await ev("location.hash");
    await bar(`e:${W.empty}`); await go(`#/tools/extra/e:${W.car.env}:${W.car.id}`); await shown("#exOut table", "the Explorer's answer");
    res.outside = await state(); await click("#loanGo"); res.outsideReturned = await landed();
    await forget();
    // 3. Refinance Break-Even: examples G, H and I, and a payment that isn't lower.
    await bar(`e:${W.car.env}`); await go("#/tools/refi"); await shown("#rfOut .notice", "the refinance tool");
    res.refiStart = { ...await state(), out: await text("#rfOut") };
    await pick("Truck"); await shown("#rfOut .notice", "the refinance tool");
    res.refiTerm = await ev(`document.querySelector("#rfTerm").value`);
    const refi = async (apr, costs) => { await set("#rfApr", apr); await set("#rfCosts", costs); return { matrix: await matrix(), verdict: await text("#rfVerdict") }; };
    res.G = await refi("4.5", "900"); res.H = await refi("5.9", "900"); res.I = await refi("4.5", "300"); res.worse = await refi("9", "300");
    await click("#loanGo"); res.refiWent = await landed();
    // 3b. The closing costs on the principal instead: a column whenever there are some, with nothing to ask, and one with them rolled in.
    await go("#/tools/refi"); await shown("#rfOut .notice", "the refinance tool"); await pick("Civic"); await shown("#rfOut .notice", "the refinance tool");
    const alt = async () => ({ ...await ev(`(() => { return { buttons: document.querySelectorAll("#rfForm button, #rfOut button").length,
        label: document.querySelector("label[for=rfCosts]").textContent, tables: document.querySelectorAll("#refiTool table").length,
        wide: (t => t ? t.offsetWidth >= document.querySelector("#rfOut").clientWidth - 1 : null)(document.querySelector("#rfMatrix")) }; })()`),
      diff: await text("#rfAltDiff"), note: await text("#rfNote"), life: await text("#rfLife"), verdict: await text("#rfVerdict"), matrix: await matrix(), page: await text("#rfOut") });
    res.alt = { blank: await alt() };
    await set("#rfCosts", "0"); res.alt.zero = await alt();
    await set("#rfCosts", "250"); res.alt.noRate = await alt();
    await set("#rfApr", "5"); res.alt.five = await alt();
    await set("#rfTerm", "60"); res.alt.sixty = await alt(); await set("#rfTerm", "32");
    await set("#rfApr", "4"); res.alt.four = await alt();
    await setAll({ "#rfApr": "3", "#rfTerm": "60", "#rfCosts": "350" }); res.alt.three = await alt(); await set("#rfCosts", "250");
    await set("#rfApr", "6.5"); await set("#rfTerm", "84"); res.alt.longer = await alt();
    await set("#rfCosts", "0"); res.alt.zeroAgain = await alt();
    await set("#rfCosts", "250"); await set("#rfCosts", ""); res.alt.cleared = await alt();
    // (example W: a mortgage over a longer term)
    await pick("Long House"); await shown("#rfOut .notice", "the refinance tool"); await setAll({ "#rfApr": "6", "#rfTerm": "360", "#rfCosts": "3000" }); res.alt.W = await alt();
    // 3c. What was typed stays for the life of this browser tab: each tool left for Accounts and come back to
    // from the menu shows the entries and their results; a loan's own What if… still opens on that loan.
    await forget();
    const away = async () => { await click('#tabs a[data-tab="accounts"]'); res.keep.left = await ev("location.hash"); };
    const typed = root => ev(`Object.fromEntries([...document.querySelectorAll(${J(root)} + " [name]")].filter(e => e.type !== "radio" || e.checked).map(e => [e.name, e.value]))`);
    const extra = async () => ({ ...await state(), typed: await typed("#exForm"), rows: await rows("#exOut") });
    const refiNow = async () => ({ ...await state(), typed: await typed("#rfForm"), ...await alt() });
    const loanNow = async () => ({ typed: await typed("#loanTool"), out: await text("#ltOut table"), price: await ev(`document.querySelector("#ltPrice").offsetWidth > 0`) });
    res.keep = {};
    await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer"); res.keep.extraNew = await extra();
    await pick("Truck"); await shown("#exOut table", "the Explorer's answer");
    await set("#exEvery", "150"); await set("#exEveryDate", "2027-03-15"); await set("#exEveryPpy", "4"); await set("#exPpy", "26");
    res.keep.extraBefore = await extra(); await away();
    await click('#tabs a[data-tab="tools"]'); await shown("#exOut table", "the Explorer's answer"); res.keep.extraAfter = await extra();
    await go("#/tools/refi"); await shown("#rfOut .notice", "the refinance tool"); await pick("Civic"); await shown("#rfOut .notice", "the refinance tool");
    await setAll({ "#rfApr": "5", "#rfTerm": "60", "#rfCosts": "250" });
    res.keep.refiBefore = await refiNow(); await away();
    await click('#tabs a[data-tab="tools"]'); await shown("#rfMatrix", "the refinance's figures"); res.keep.refiAfter = await refiNow();
    // (an entry from before 2026-12-26 also says whether the principal's column was open: restored all the same)
    res.keep.refiOld = [];
    for (const open of [true, false]) {
      await away(); await ev(`(() => { const k = Object.keys(sessionStorage).find(k => /^mt-tool-.*-refi$/.test(k)); sessionStorage.setItem(k, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(k)), open: ${open} })); return 1; })()`);
      await click('#tabs a[data-tab="tools"]'); await shown("#rfMatrix", "the refinance's figures"); res.keep.refiOld.push(await refiNow());
    }
    await go("#/tools/loan"); await shown("#ltApr", "the Loan Calculator");
    await click('#loanTool [name=lt_mode][value=amount]'); await setAll({ "#ltPayIn": "386.66", "#ltApr": "6", "#ltYears": "4" }); await set("#ltPpy", "26");
    res.keep.loanBefore = await loanNow(); await away();
    await click("#loanCalc"); await shown("#ltOut table", "the calculator's answer"); res.keep.loanAfter = await loanNow();
    // (a loan's What if…: that loan, as it stands; the entries for the one before don't follow)
    await go(`#/accounts/${W.car.id}`); await shown("#loanWhatIf", "the loan's What if"); await click("#loanWhatIf"); await shown("#exOut table", "the Explorer's answer");
    res.keep.door = await extra();
    // (nothing of it in the server's settings, nor beyond the tab; a new tab starts from the defaults)
    res.keep.stored = await ev(`({ tab: Object.keys(sessionStorage).filter(k => k.startsWith("mt-tool-")).map(k => k.replace(/\\d+/, "N")).sort(), device: Object.keys(localStorage).filter(k => /tool/.test(k)) })`);
    const mainWs = ws, port = `http://127.0.0.1:${PORT}`;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const page = (await (await fetch(port + "/json/list")).json()).find(t => t.id === targetId);
    const listen = async w => { await new Promise(r => w.onopen = r); w.onmessage = mainWs.onmessage; };
    ws = new WebSocket(page.webSocketDebuggerUrl); await listen(ws);
    await send("Page.enable"); await send("Runtime.enable"); await watch(); await send("Page.bringToFront");
    await send("Page.navigate", { url: BASE + "/#/tools/refi" }); await signedIn(); await shown("#rfOut .notice", "the refinance tool"); res.keep.freshRefi = await refiNow();
    await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer"); res.keep.freshExtra = await extra();
    await go("#/tools/loan"); await shown("#ltApr", "the Loan Calculator"); res.keep.freshLoan = await loanNow();
    ws.close(); ws = mainWs; await send("Target.closeTarget", { targetId }); await front();
    await forget();
    // 4. Nothing loaded: no button, in either tool.
    await bar(`e:${W.empty}`); await go("#/tools/extra"); await shown("#extraTool .notice", "the empty Explorer");
    res.none = { extra: { ...await state(), text: await text("#extraTool .notice") } };
    await go("#/tools/refi"); await shown("#refiTool .notice", "the empty refinance tool");
    res.none.refi = { ...await state(), text: await text("#refiTool .notice") };
    // 5. The Accounts list's calculator link opens the Tools one.
    await bar(`e:${W.car.env}`); await go("#/accounts"); res.linkName = await text("#loanCalc");
    await click("#loanCalc"); await shown("#ltApr", "the Loan Calculator"); res.link = await ev(`({ hash: location.hash, dialog: document.getElementById("dlg").open })`);
    // 6. A phone, and the other languages: inside the card, nothing left in English.
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true }); await resized(360);
    res.phone = {}; res.missing = {};
    await ev(`localStorage.setItem("hl-i18n-audit", "1"); 1`);
    for (const lang of ["en", "fr", "es", "pt"]) {
      await ev(`api("PUT", "/api/settings", { lang: ${J(lang)} }).then(() => loadBasics()).then(() => render()).then(() => 1)`); await rest();
      await forget(); await go("#/home"); await go("#/tools/extra"); await shown("#exOut table", "the Explorer's answer"); await says("#loanGo", W.go[lang]);
      await set("#exEvery", "150"); await set("#exOnce", "1"); await set("#exOnceDate", "2050-01-01"); await click("#ltSched > summary");
      res.phone[lang] = { extra: await fits(), button: await text("#loanGo") }; res.missing[lang] = lang === "en" ? [] : await missing();
      if (W.shots) fs.writeFileSync(path.join(W.shots, `extra_${lang}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).data, "base64"));
      await go("#/tools/refi"); await shown("#rfOut .notice", "the refinance tool"); await pick("Truck"); await shown("#rfOut .notice", "the refinance tool");
      await set("#rfApr", "5.9"); await set("#rfCosts", "900"); await set("#rfApr", "9"); await set("#rfApr", "4.5");
      if (lang !== "en") res.missing[lang].push(...await missing());
      // (every way it can come out)
      for (const [apr, term, costs] of [["", "54", "900"], ["4.5", "54", "5"], ["4.5", "54", "600"], ["7", "30", "900"], ["5.9", "120", "900"], ["3", "40", "900"], ["9", "54", "900"], ["4.5", "54", "0"], ["9", "54", "0"], ["5.9", "120", "900"]]) {
        await setAll({ "#rfTerm": term, "#rfCosts": costs, "#rfApr": apr });
        if (lang !== "en") res.missing[lang].push(...await missing()); }
      // (the widest figures: a mortgage, all four columns)
      await pick("Long House"); await shown("#rfOut .notice", "the refinance tool"); await setAll({ "#rfApr": "6", "#rfTerm": "360", "#rfCosts": "3000" }); await shown("#rfAltDiff", "the closing costs' answer");
      res.phone[lang].refi = await fits(); res.phone[lang].columns = (await matrix()).heads.length; if (lang !== "en") res.missing[lang].push(...await missing());
      if (W.shots) fs.writeFileSync(path.join(W.shots, `refi_${lang}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).data, "base64"));
      await go(`#/tools/extra/e:${W.car.env}:${W.car.id}`); await shown("#exOut table", "the Explorer's answer"); res.phone[lang].back = await text("#loanGo");
    }
    if (W.shots) {
      await ev(`api("PUT", "/api/settings", { lang: "en" }).then(() => loadBasics()).then(() => render()).then(() => 1)`);
      await go("#/tools/refi"); await shown("#rfMatrix", "the refinance's figures");
      for (const width of [1400, 800]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false }); await resized(width);
        fs.writeFileSync(path.join(W.shots, `wide_${width}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      }
    }
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
