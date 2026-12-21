// Balance checkpoints in a real (headless) Chrome against a test server: the register row (purple bars
// in every theme from the theme's own variable, no future overlay, always cleared with no status to
// click, no amount, the memo in the Memo column), the entry line (offered only on checking, savings and
// cash; no amount, payee, number, category or status), editing its memo, the delete confirmation's
// figure, its right-click menu and reordering within its day. Run by tests/test_app.py:
//   node --experimental-websocket tests/checkpoint_check.js <base> <chrome> <user> <password> <checking id> <card id> [screenshot.png]
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, ACCT, CARD, SHOT] = process.argv.slice(2);
const PORT = 9200 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_cp_"));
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
const settle = async () => { await sleep(80); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(250); };
// Every checkpoint row as shown.
const ROWS = `[...document.querySelectorAll("#reg tr.checkpoint")].map(r => ({ id: r.dataset.id, cls: r.className,
  status: r.children[1].textContent.trim(), statusClick: !!r.children[1].dataset.st, payee: r.children[4].textContent.trim(),
  category: r.children[5].textContent.trim(), memo: r.children[6].textContent.trim(), amount: r.children[7].textContent.trim(),
  balance: r.children[8].textContent.trim(), selBox: !!r.querySelector(".selbox") }))`;
// The bars on a checkpoint row against the theme's --checkpoint colour, resolved by the browser.
const BARS = `(() => { const r = document.querySelector("#reg tr.checkpoint"); if (!r) return null;
  const probe = document.createElement("span"); probe.style.color = "var(--checkpoint)"; document.body.appendChild(probe);
  const want = getComputedStyle(probe).color; probe.remove();
  const first = getComputedStyle(r.firstElementChild).boxShadow, last = getComputedStyle(r.lastElementChild).boxShadow;
  const bg = [...r.children].map(td => getComputedStyle(td).backgroundImage);
  return { want, variable: getComputedStyle(document.documentElement).getPropertyValue("--checkpoint").trim(), first, last,
    left: first.includes(want) && /inset/.test(first), right: last.includes(want) && /inset/.test(last), overlay: bg.some(b => b && b !== "none") }; })()`;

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
    await sleep(3000); await settle();
    await ev(`location.hash = "#/accounts/${ACCT}"; 1`); await sleep(600); await settle();
    res.rows = await ev(ROWS);
    res.toolbar = await ev(`document.querySelector(".toolbar.small").textContent.replace(/\\s+/g, " ").trim()`);
    // The bars in every theme.
    res.themes = {};
    for (const t of ["light", "dark", "contrast", "cb-light", "cb-dark"]) {
      await ev(`document.documentElement.dataset.theme = ${JSON.stringify(t)}; 1`); await sleep(100);
      res.themes[t] = await ev(BARS);
    }
    await ev(`document.documentElement.dataset.theme = "light"; 1`);
    if (SHOT) { const s = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(SHOT, Buffer.from(s.data, "base64")); }
    // The entry line offers it here; picking it shows only date, balance and memo.
    res.offered = await ev(`!!document.querySelector("#e_cp")`);
    await ev(`document.querySelector("#e_cp").click(); 1`); await sleep(200);
    res.newForm = await ev(`({ bal: !!document.querySelector("#cp_bal"), date: !!document.querySelector("#cp_date"), memo: !!document.querySelector("#cp_memo"),
      max: document.querySelector("#cp_date").max, others: ["#e_amt", "#e_payee", "#e_num", "#e_cat", "#e_st", "#cp_st"].filter(s => document.querySelector(s)) })`);
    await ev(`(() => { document.querySelector("#cp_bal").value = "250.00"; document.querySelector("#cp_memo").value = "Checked online"; document.querySelector("#cp_save").click(); return 1; })()`);
    await sleep(500); await settle();
    res.afterAdd = await ev(ROWS);
    // Viewing one: no status control; editing changes its memo.
    const fresh = res.afterAdd.find(r => r.memo === "Checked online");
    await ev(`document.querySelector('#reg tr[data-id="${fresh.id}"] td:nth-child(5)').click(); 1`); await sleep(300); await settle();
    res.viewing = await ev(`({ bal: document.querySelector("#cp_bal").value, disabled: document.querySelector("#cp_bal").disabled,
      status: !!document.querySelector("#e_st, #cp_st, #entry select"), edit: !!document.querySelector("#cp_edit") })`);
    await ev(`document.querySelector("#cp_edit").click(); 1`); await sleep(150);
    await ev(`(() => { document.querySelector("#cp_memo").value = "Edited memo"; document.querySelector("#cp_save").click(); return 1; })()`);
    await sleep(500); await settle();
    res.afterEdit = await ev(ROWS);
    // Delete: the confirmation names the balance without it (asked of the server before deleting); Cancel keeps it.
    await ev(`document.querySelector('#reg tr[data-id="${fresh.id}"] td:nth-child(5)').click(); 1`); await sleep(300); await settle();
    await ev(`document.querySelector("#cp_edit").click(); 1`); await sleep(150);
    res.without = await ev(`fetch("/api/transactions/${fresh.id}/without", { headers: { "X-HomeLedger": "1", "X-HomeLedger-Env": "1" } }).then(r => r.json())`);
    await ev(`document.querySelector("#cp_del").click(); 1`); await sleep(500); await settle();
    res.confirm = await ev(`document.getElementById("dlg").open ? document.querySelector("#dlgBody").textContent.trim() : ""`);
    await ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === "Cancel"); b.click(); return 1; })()`);
    await sleep(300); await settle();
    res.afterCancel = (await ev(ROWS)).length;
    // Its right-click menu: Edit and Delete only.
    await ev(`(() => { const r = document.querySelector('#reg tr[data-id="${fresh.id}"]'); const b = r.getBoundingClientRect();
      r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: b.left + 40, clientY: b.top + 5 })); return 1; })()`);
    await sleep(200);
    res.menu = await ev(`[...document.querySelectorAll(".regmenu button")].map(b => b.textContent.trim())`);
    await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); 1`); await sleep(100);
    // Reordering: unlocked, a checkpoint sharing its day has the arrows; moving it keeps its date.
    await ev(`document.querySelector("#regLock").click(); 1`); await sleep(300); await settle();
    res.arrows = await ev(`[...document.querySelectorAll("#reg tr.checkpoint")].map(r => ({ id: r.dataset.id, arrows: r.querySelectorAll("[data-move]").length, date: r.querySelector("[data-regmove]") ? r.querySelector("[data-regmove]").dataset.date : null }))`);
    const movable = res.arrows.find(a => a.arrows);
    if (movable) {
      const before = await ev(`[...document.querySelectorAll("#reg tr[data-id]")].map(r => r.dataset.id)`);
      await ev(`document.querySelector('[data-move="${movable.id}:earlier"]').click(); 1`); await sleep(500); await settle();
      const after = await ev(`[...document.querySelectorAll("#reg tr[data-id]")].map(r => r.dataset.id)`);
      res.moved = { before, after, id: movable.id };
    }
    await ev(`document.querySelector("#regLock").click(); 1`); await sleep(200); await settle();
    // Not offered on a credit card's register.
    await ev(`location.hash = "#/accounts/${CARD}"; 1`); await sleep(600); await settle();
    res.cardOffered = await ev(`!!document.querySelector("#e_cp")`);
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
