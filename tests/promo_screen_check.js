// The Promotional Balances Tracker's inline balance editing, checked in a real (headless) Chrome
// against a test server (Package F part 1 refinement). Run by tests/test_app.py:
//   node --experimental-websocket tests/promo_screen_check.js <base url> <chrome> <user> <password>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { poll, failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS] = process.argv.slice(2);
const PORT = 9400 + Math.floor(Math.random() * 400);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_promo_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1400", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
const { watch, until, rest, shown, settled, go, resized, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
async function key(k, code, vk) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
}
const enter = () => key("Enter", "Enter", 13), escape = () => key("Escape", "Escape", 27), tab = () => key("Tab", "Tab", 9);
// Type into a balance box as a person would (each character through the browser's own input path).
const typeInto = async (pid, text) => {
  await ev(`(() => { const i = document.querySelector('[data-pbal="1:${pid}"]'); i.focus(); i.select(); document.execCommand("delete"); return 1; })()`);
  for (const ch of text) await ev(`document.execCommand("insertText", false, ${JSON.stringify(ch)}); 1`);
};
const box = pid => ev(`(() => { const i = document.querySelector('[data-pbal="1:${pid}"]'); return i ? i.value : null; })()`);
const lit = sel => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b ? b.classList.contains("dirty") : null; })()`);
const rowLit = pid => lit(`[data-psave="1:${pid}"]`), secLit = sid => lit(`[data-psavesec="1:${sid}"]`);
const api = path => ev(`GET(${JSON.stringify(path)})`);
const promo = async pid => (await api("/api/promos")).sections.flatMap(s => s.promos).find(p => p.id === pid) || null;
const cell = (pid, n) => ev(`(() => { const r = document.querySelector('tr[data-promo="1:${pid}"]'); return r ? r.cells[${n}].textContent.trim() : null; })()`);
const grand = () => ev(`document.querySelector(".promo-grand b").textContent.trim()`);
const secTotals = sid => ev(`(() => { const t = document.querySelector('[data-psec="1:${sid}"] .promo-totals'); return t ? [...t.cells].map(c => c.textContent.trim()) : null; })()`);
const dialogText = () => ev(`(() => { const d = document.getElementById("dlg"); return d && d.open ? document.querySelector("#dlgBody").textContent.trim() : null; })()`);
// A balance saved (or put back): its box no longer waits to be saved.
const savedRow = pid => settled(`(b => b && !b.classList.contains("dirty"))(document.querySelector('[data-psave="1:${pid}"]'))`, `promotion ${pid}'s balance saved`);
const dated = (pid, day) => poll(async () => ((await promo(pid)) || {}).balance_date === day, `promotion ${pid} dated ${day}`);
const gone = pid => settled(`!document.querySelector('tr[data-promo="1:${pid}"]')`, `promotion ${pid} gone from the page`);
const clickDialog = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1400, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await go("#/tools"); await shown("tr.promo-row", "the tracker's promotions");
    const page = await api("/api/promos");
    const secs = page.sections.map(s => ({ id: s.id, name: s.name, promos: s.promos.map(p => p.id) }));
    res.sections = page.sections.map(s => [s.name, s.promos.map(p => p.name)]);
    const visa = secs.find(s => s.name === "Visa"), store = secs.find(s => s.name === "Store card");
    const [a1, a2, a3] = visa.promos, [b1, b2] = store.promos;
    const today = page.today;
    // The page: no Delete section, no Add account, no Paid off; each section's Add promotion; "Save" names.
    res.controls = await ev(`({ delsec: [...document.querySelectorAll("#promoTool button")].some(b => /Delete section/.test(b.textContent)),
      addacct: [...document.querySelectorAll("#promoTool button")].some(b => /Add account/.test(b.textContent)) || !!document.querySelector("#promoAddSec"),
      paid: /paid off/i.test(document.querySelector("#promoTool").textContent),
      addsec: document.querySelectorAll("[data-paddsec]").length,
      names: [...document.querySelectorAll("[data-psave], [data-psavesec]")].map(b => [b.title, b.getAttribute("aria-label")]),
      totalsLabel: [...document.querySelectorAll(".promo-totals")].map(t => t.cells[0].textContent.trim()) })`);
    // Styles: nothing bold in a promotion row; the Totals row bold and one step larger; the statement
    // block's explanation normal and its amounts bold and larger; banding like the register.
    res.style = await ev(`(() => { const cs = e => getComputedStyle(e);
      const row = document.querySelector('tr[data-promo="1:${a1}"]'), tot = document.querySelector('[data-psec="1:${visa.id}"] .promo-totals');
      const rowCells = [...row.cells].map(c => [cs(c).fontWeight, cs(c).fontSize]);
      const inRow = [...row.querySelectorAll("*")].filter(e => e.textContent.trim() && !e.closest("button")).map(e => cs(e).fontWeight);
      const totCells = [...tot.cells].slice(0, 5).map(c => [cs(c).fontWeight, cs(c).fontSize]);
      const st = document.querySelector('[data-psec="1:${visa.id}"] .promo-stmt');
      const bg = sel => [...document.querySelectorAll(sel)].map(r => cs(r.cells[0]).backgroundColor);
      const band = getComputedStyle(document.documentElement).getPropertyValue("--band").trim();
      return { rowCells, inRow, totCells, stmtExpl: st ? [cs(st.querySelector(".small")).fontWeight, cs(st.querySelector(".small")).fontSize] : null,
        stmtAmts: st ? [...st.querySelectorAll("b")].map(b => [cs(b).fontWeight, cs(b).fontSize]) : null,
        storeStmt: !!document.querySelector('[data-psec="1:${store.id}"] .promo-stmt'), stmtAfterTotals: st ? !!(st.previousElementSibling && st.previousElementSibling.classList.contains("promo-scroll")
          && st.previousElementSibling.querySelector("table.promo-table tr.promo-totals")) : null,
        stmtText: st ? st.textContent.replace(/\\s+/g, " ") : null,
        visaBands: bg('[data-psec="1:${visa.id}"] tr.promo-row'), storeBands: bg('[data-psec="1:${store.id}"] tr.promo-row'),
        totalsBg: cs(tot.cells[0]).backgroundColor, stmtBg: st ? cs(st).backgroundColor : null, band,
        regBand: (() => { const t = document.createElement("table"); t.id = "reg"; t.innerHTML = '<tr class="band"><td>x</td></tr>'; document.body.appendChild(t); const v = cs(t.querySelector("td")).backgroundColor; t.remove(); return v; })() }; })()`);
    // Item 2 (2026-12-09): Edit and the trash icon beside it share a vertical center.
    res.actions = await ev(`[...document.querySelectorAll("tr.promo-row")].map(r => {
      const a = r.querySelector("[data-pedit]").getBoundingClientRect(), b = r.querySelector("[data-pdel]").getBoundingClientRect();
      return Math.round(Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) * 100) / 100; })`);
    // 1. Typing: a sign doesn't register; the row's icon and its section's Totals icon light, the other section's don't.
    const pay0 = await cell(a1, 4), grand0 = await grand(), tot0 = await secTotals(visa.id);
    await typeInto(a1, "-450.5");
    res.typed = { value: await box(a1), rowLit: await rowLit(a1), secLit: await secLit(visa.id), otherSec: await secLit(store.id), a2Lit: await rowLit(a2) };
    // 2. Tabbing or clicking away keeps it, still lit; every figure still from the saved balance.
    await tab(); await ev(`document.querySelector(".promo-grand").click(); 1`); await rest();   // (nothing should change)
    res.away = { value: await box(a1), rowLit: await rowLit(a1), paySame: (await cell(a1, 4)) === pay0, grandSame: (await grand()) === grand0,
      totSame: JSON.stringify(await secTotals(visa.id)) === JSON.stringify(tot0) };
    // 3. Two rows pending at once; Escape reverts one, the other stays.
    await typeInto(b1, "999");
    res.two = { a1: await rowLit(a1), b1: await rowLit(b1), storeSec: await secLit(store.id) };
    const b1saved = (await promo(b1)).balance;
    await escape(); await savedRow(b1);
    res.escape = { value: await box(b1), lit: await rowLit(b1), storeSec: await secLit(store.id), a1Still: await box(a1), a1Lit: await rowLit(a1),
      savedSame: (await promo(b1)).balance === b1saved };
    // 4. Enter saves a1 through the update path: balance, date today, payment and totals refresh.
    await ev(`document.querySelector('[data-pbal="1:${a1}"]').focus(); 1`); await enter(); await savedRow(a1);
    const p = await promo(a1);
    res.enter = { balance: p.balance, date: p.balance_date, today, value: await box(a1), lit: await rowLit(a1), secLit: await secLit(visa.id),
      payChanged: (await cell(a1, 4)) !== pay0, grandChanged: (await grand()) !== grand0, totChanged: JSON.stringify(await secTotals(visa.id)) !== JSON.stringify(tot0),
      focusNext: await ev(`document.activeElement && document.activeElement.dataset.pbal`) };
    // 5. Saving an unchanged balance still saves (a2's date was set back by the test): by Enter, and by the icon.
    const a2before = await promo(a2), pay2 = await cell(a2, 4), grand1 = await grand();
    await ev(`document.querySelector('[data-pbal="1:${a2}"]').focus(); 1`); await enter(); await dated(a2, today); await rest();
    const a2after = await promo(a2);
    res.confirmEnter = { before: a2before.balance_date, after: a2after.balance_date, same: a2before.balance === a2after.balance,
      paySame: (await cell(a2, 4)) === pay2, grandSame: (await grand()) === grand1 };
    const a3before = await promo(a3);
    res.iconNoLight = await rowLit(a3);
    await ev(`document.querySelector('[data-psave="1:${a3}"]').click(); 1`); await dated(a3, today); await rest();
    res.confirmIcon = { before: a3before.balance_date, after: (await promo(a3)).balance_date, same: (await promo(a3)).balance === a3before.balance };
    // 6. Paste: signs stripped. Then Escape.
    await ev(`(() => { const i = document.querySelector('[data-pbal="1:${a3}"]'); i.focus(); i.select(); const dt = new DataTransfer(); dt.setData("text/plain", "-$1,234.56");
      i.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
    res.paste = await box(a3);
    await escape(); await savedRow(a3);
    // 7. Empty: Enter and the icon put the saved value back; nothing saved.
    const b2before = await promo(b2);
    await typeInto(b2, ""); await enter(); await savedRow(b2);
    res.emptyEnter = { value: await box(b2), lit: await rowLit(b2), date: (await promo(b2)).balance_date, before: b2before.balance_date };
    await typeInto(b2, ""); await ev(`document.querySelector('[data-psave="1:${b2}"]').click(); 1`); await savedRow(b2);
    res.emptyIcon = { value: await box(b2), lit: await rowLit(b2), date: (await promo(b2)).balance_date };
    // 8. The Totals row saves its own section's changed rows only (an empty one goes back), never another section's.
    await typeInto(a3, "777");                       // (pending in the Visa section)
    await typeInto(b1, "321"); await typeInto(b2, "");
    res.batchBefore = { storeSec: await secLit(store.id), visaSec: await secLit(visa.id) };
    const b2b = await promo(b2);
    await ev(`document.querySelector('[data-psavesec="1:${store.id}"]').click(); 1`); await savedRow(b1); await savedRow(b2);
    const nb1 = await promo(b1), nb2 = await promo(b2);
    res.batch = { b1: nb1.balance, b1date: nb1.balance_date, b2: nb2.balance, b2date: nb2.balance_date, b2before: b2b.balance_date,
      b2value: await box(b2), storeSec: await secLit(store.id), b1Lit: await rowLit(b1), a3value: await box(a3), a3Lit: await rowLit(a3),
      visaSec: await secLit(visa.id), a3saved: (await promo(a3)).balance };
    // ...and afterwards per-row Escape still works.
    await ev(`document.querySelector('[data-pbal="1:${a3}"]').focus(); 1`); await escape(); await savedRow(a3);
    res.afterBatchEscape = { value: await box(a3), lit: await rowLit(a3) };
    // 9. Zero: asks first, naming the promotion. Declining keeps it (and its date); confirming removes it.
    const a2now = await promo(a2);
    await typeInto(a2, "0"); await enter(); await dialogOpen();
    res.zeroAsk = await dialogText();
    await clickDialog("Cancel"); await dialogShut(); await savedRow(a2);
    const a2kept = await promo(a2);
    res.zeroDecline = { exists: !!a2kept, balance: a2kept && a2kept.balance, same: a2kept && a2kept.balance === a2now.balance,
      date: a2kept && a2kept.balance_date, dateBefore: a2now.balance_date, value: await box(a2), lit: await rowLit(a2) };
    await typeInto(a2, "0"); await ev(`document.querySelector('[data-psave="1:${a2}"]').click(); 1`); await dialogOpen();
    res.zeroAsk2 = await dialogText();
    await clickDialog("Yes"); await dialogShut(); await gone(a2);
    res.zeroConfirm = { exists: !!(await promo(a2)), row: await ev(`!!document.querySelector('tr[data-promo="1:${a2}"]')`), visaSection: !!(await api("/api/promos")).sections.find(s => s.name === "Visa") };
    // 10. A Totals batch with a zero row: the others save, only the zero asks; declining keeps what saved.
    await typeInto(a1, "300"); await typeInto(a3, "0");
    await ev(`document.querySelector('[data-psavesec="1:${visa.id}"]').click(); 1`); await dialogOpen();
    res.batchZeroAsk = await dialogText();
    await clickDialog("Cancel"); await dialogShut(); await savedRow(a3);
    res.batchZero = { a1: (await promo(a1)).balance, a3: (await promo(a3)) && (await promo(a3)).balance, a3value: await box(a3), a3Lit: await rowLit(a3) };
    // 11. A section's Add promotion: its account filled in, and the new one lands there.
    await ev(`document.querySelector('[data-paddsec="1:${store.id}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    res.addPreset = await ev(`document.querySelector("#dlgBody [name=where]").value`);
    await ev(`(() => { const b = document.querySelector("#dlgBody"); b.querySelector("[name=name]").value = "Lamp"; b.querySelector("[name=balance]").value = "90";
      b.querySelector("[name=end_date]").value = new Date(Date.now() + 200 * 864e5).toISOString().slice(0, 10); return 1; })()`);
    await clickDialog("Add promotion"); await dialogShut();
    res.added = (await api("/api/promos")).sections.find(s => s.id === store.id).promos.map(p => p.name);
    // 12. The Edit dialog's zero: asks after the form; declining keeps it; confirming removes it (and its section when last).
    const lamp = (await api("/api/promos")).sections.find(s => s.id === store.id).promos.find(p => p.name === "Lamp");
    const editZero = async answer => {
      await ev(`document.querySelector('[data-pedit="1:${lamp.id}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=balance]", "the promotion's form");
      await ev(`(() => { document.querySelector("#dlgBody [name=balance]").value = "0"; return 1; })()`);
      await clickDialog("Save");   // (the form gives way to the question, whose buttons are its own)
      await settled(`document.getElementById("dlg").open && !document.querySelector("#dlgBody [name=balance]")`, "the question about a zero balance");
      const ask = await dialogText();
      res["editClick" + answer] = await clickDialog(answer); await dialogShut();
      res["editToast" + answer] = await ev(`[...document.querySelectorAll(".toast, #toast")].map(t => t.textContent).join(" | ")`);
      return ask;
    };
    res.editZeroAsk = await editZero("Cancel");
    res.editZeroDecline = await promo(lamp.id);
    res.editZeroAsk2 = await editZero("Yes");
    res.editZeroConfirm = await promo(lamp.id);
    // 13. The end-date order, after editing an end date.
    res.orderAfter = (await api("/api/promos")).sections.map(s => [s.name, s.promos.map(p => p.name)]);
    // 14. Copy buttons: beside each total; a click puts the plain number on the clipboard.
    try { await send("Browser.grantPermissions", { origin: BASE, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }); } catch (e) { }
    try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch (e) { }
    await go("#/home"); await go("#/tools"); await shown("tr.promo-row", "the tracker's promotions");
    const page2 = await api("/api/promos");
    const plain = c => (c / 100).toFixed(2);
    const copyAt = async (sel, label) => {
      const before = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b ? { value: b.dataset.copy, title: b.title, aria: b.getAttribute("aria-label"),
        beside: b.previousElementSibling ? b.previousElementSibling.textContent
          : ((b.closest("td") || {}).previousElementSibling || {}).textContent || "" } : null; })()`);
      if (!before) return { label, missing: true };
      await ev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
      await until(`!!document.querySelector(${JSON.stringify(sel)}).dataset.copied`, `the ${label} copied`);
      const after = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return { via: b.dataset.copied, copied: b.classList.contains("copied"), title: b.title }; })()`);
      let clip = null;
      try { clip = await ev(`navigator.clipboard.readText()`); } catch (e) { clip = "(unreadable)"; }
      await until(`!document.querySelector(${JSON.stringify(sel)}).classList.contains("copied")`, `the ${label}'s copy icon settled back`);
      const settled = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); return { copied: b.classList.contains("copied"), title: b.title }; })()`);
      return { label, ...before, ...after, clip, settled };
    };
    const visa2 = page2.sections.find(s => s.name === "Visa");
    res.copy = {
      expect: { balance: plain(visa2.promo_balance), payment: plain(visa2.promo_total), grand: plain(page2.grand_total),
                suggested: visa2.suggested_payment != null ? plain(visa2.suggested_payment) : null },
      balance: await copyAt(`[data-psec="1:${visa2.id}"] .promo-totals [data-copywhat="balance"]`, "balance"),
      payment: await copyAt(`[data-psec="1:${visa2.id}"] .promo-totals [data-copywhat="payment"]`, "payment"),
      grand: await copyAt(`.promo-grand [data-copywhat="grand"]`, "grand"),
      suggested: await copyAt(`[data-psec="1:${visa2.id}"] .promo-suggest [data-copywhat="suggested"]`, "suggested"),
      // (the payment total stays aligned under the row payments)
      aligned: await ev(`(() => { const s = document.querySelector('[data-psec="1:${visa2.id}"]');
        const r = s.querySelector("tr.promo-row").cells[4].getBoundingClientRect(), t = s.querySelector(".promo-totals").cells[4].getBoundingClientRect();
        return Math.abs(r.right - t.right) < 1; })()`),
      // (none beside a section's total balance, nor beside the grand total: Mike, 2026-12-09)
      balanceCell: await ev(`!!document.querySelector('[data-psec="1:${visa2.id}"] .promo-totals td:nth-child(2) [data-copy]')`),
      grandStrip: await ev(`!!document.querySelector(".promo-grand [data-copy]")`),
      count: await ev(`document.querySelectorAll("#promoTool [data-copy]").length`),
      toast: await ev(`[...document.querySelectorAll(".toast, #toast")].map(t => t.textContent.trim()).filter(Boolean).join(" | ")`),
      dialog: await dialogText(),
    };
    // A refused clipboard fails quietly: the older copy path, or nothing, never an error on the page.
    await ev(`(() => { const orig = navigator.clipboard.writeText; const t = window._refused = { err: null, b: document.querySelector('.promo-totals [data-copywhat="payment"]') };
      const onErr = e => { t.err = String(e.message || e); }; window.addEventListener("error", onErr); window.addEventListener("unhandledrejection", onErr);
      navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
      t.done = () => { navigator.clipboard.writeText = orig; window.removeEventListener("error", onErr); window.removeEventListener("unhandledrejection", onErr);
        return { via: t.b.dataset.copied, err: t.err }; };
      delete t.b.dataset.copied; t.b.click(); return 1; })()`);
    await settled(`!!_refused.b.dataset.copied`, "the refused copy finished");
    res.copyRefused = await ev(`_refused.done()`);
    // 15. A phone in portrait (390px): the page never scrolls sideways; each table scrolls inside its card.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await resized(390);
    await go("#/home"); await go("#/tools"); await shown("tr.promo-row", "the tracker's promotions");
    res.phone = await ev(`(() => {
      const card = document.querySelector("#promoTool").getBoundingClientRect();
      const out = { innerWidth, docWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth, card: [card.left, card.right], sections: [] };
      for (const sec of document.querySelectorAll(".promo-sec")) {
        const wrap = sec.querySelector(".promo-scroll"), w = wrap.getBoundingClientRect();
        // Every element of a promotion row (and the Totals row) is inside the table's scroll area,
        // and that area itself stays inside the card.
        const rows = [...sec.querySelectorAll("tr.promo-row, tr.promo-totals")];
        const outside = rows.flatMap(r => [r, ...r.querySelectorAll("*")]).filter(e => !e.closest(".promo-scroll")).length;
        const crossing = rows.flatMap(r => [r, ...r.querySelectorAll("*")]).filter(e => e.getBoundingClientRect().right > card.right + 0.5)
          .filter(e => { const r = e.getBoundingClientRect(); return !(e.closest(".promo-scroll") && getComputedStyle(wrap).overflowX !== "visible" && w.right <= card.right + 0.5); }).length;
        const head = sec.querySelector(".promo-sechead").getBoundingClientRect(), stmt = sec.querySelector(".promo-stmt");
        // Reach the far columns by scrolling the table area.
        wrap.scrollLeft = wrap.scrollWidth;
        const w2 = wrap.getBoundingClientRect();
        const lastRow = sec.querySelector("tr.promo-row");
        const pay = lastRow.cells[4].getBoundingClientRect(), act = lastRow.cells[5] ? lastRow.cells[5].getBoundingClientRect() : null;
        out.sections.push({ name: sec.querySelector("h3").textContent.trim(), overflowX: getComputedStyle(wrap).overflowX,
          wrap: [w.left, w.right], scrollable: wrap.scrollWidth > wrap.clientWidth, outside, crossing,
          headInside: head.right <= card.right + 0.5, stmtInside: stmt ? stmt.getBoundingClientRect().right <= card.right + 0.5 : null,
          payReachable: pay.left >= w2.left - 1 && pay.right <= w2.right + 1,
          actReachable: act ? act.left >= w2.left - 1 && act.right <= w2.right + 1 : null });
        wrap.scrollLeft = 0;
      }
      return out; })()`);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
