// Balance checkpoints in a real (headless) Chrome against a test server: the register row (purple bars
// in every theme from the theme's own variable, no future overlay, always cleared with no status to
// click, no amount, the memo in the Memo column), the entry line (offered only on checking, savings and
// cash; no amount, payee, number, category or status), editing its memo, the delete confirmation's
// figure, its right-click menu and reordering within its day. Run by tests/test_app.py:
//   node --experimental-websocket tests/checkpoint_check.js <base> <chrome> <user> <password> <checking id> <card id> [screenshot.png]
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, ACCT, CARD, SHOT] = process.argv.slice(2);
const PORT = 9200 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_cp_"));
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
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
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(USER)}; f.querySelector("[name=password]").value = ${JSON.stringify(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await go("#/accounts/" + ACCT); await shown("#reg tr.checkpoint", "the register's checkpoints");
    res.rows = await ev(ROWS);
    res.toolbar = await ev(`document.querySelector(".toolbar.small").textContent.replace(/\\s+/g, " ").trim()`);
    // The bars in every theme.
    res.themes = {};
    for (const t of ["light", "dark", "contrast", "cb-light", "cb-dark"]) {
      await ev(`document.documentElement.dataset.theme = ${JSON.stringify(t)}; 1`); await rest();
      res.themes[t] = await ev(BARS);
    }
    await ev(`document.documentElement.dataset.theme = "light"; 1`);
    if (SHOT) { const s = await send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(SHOT, Buffer.from(s.data, "base64")); }
    // The entry line offers it here; picking it shows only date, balance and memo.
    res.offered = await ev(`!!document.querySelector("#e_cp")`);
    await ev(`document.querySelector("#e_cp").click(); 1`); await shown("#cp_bal", "the checkpoint form");
    res.newForm = await ev(`({ bal: !!document.querySelector("#cp_bal"), date: !!document.querySelector("#cp_date"), memo: !!document.querySelector("#cp_memo"),
      max: document.querySelector("#cp_date").max, others: ["#e_amt", "#e_payee", "#e_num", "#e_cat", "#e_st", "#cp_st"].filter(s => document.querySelector(s)) })`);
    await ev(`(() => { document.querySelector("#cp_bal").value = "250.00"; document.querySelector("#cp_memo").value = "Checked online"; document.querySelector("#cp_save").click(); return 1; })()`);
    await settled(`${ROWS}.some(r => r.memo === "Checked online")`, "the new checkpoint in the register");
    res.afterAdd = await ev(ROWS);
    // Viewing one: no status control; editing changes its memo.
    const fresh = res.afterAdd.find(r => r.memo === "Checked online");
    await ev(`document.querySelector('#reg tr[data-id="${fresh.id}"] td:nth-child(5)').click(); 1`); await shown("#cp_edit", "the checkpoint, looked at");
    res.viewing = await ev(`({ bal: document.querySelector("#cp_bal").value, disabled: document.querySelector("#cp_bal").disabled,
      status: !!document.querySelector("#e_st, #cp_st, #entry select"), edit: !!document.querySelector("#cp_edit") })`);
    await ev(`document.querySelector("#cp_edit").click(); 1`); await shown("#cp_del", "the checkpoint, being edited");
    await ev(`(() => { document.querySelector("#cp_memo").value = "Edited memo"; document.querySelector("#cp_save").click(); return 1; })()`);
    await settled(`${ROWS}.some(r => r.memo === "Edited memo")`, "the new memo in the register");
    res.afterEdit = await ev(ROWS);
    // Delete: the confirmation names the balance without it (asked of the server before deleting); Cancel keeps it.
    await ev(`document.querySelector('#reg tr[data-id="${fresh.id}"] td:nth-child(5)').click(); 1`); await shown("#cp_edit", "the checkpoint, looked at");
    await ev(`document.querySelector("#cp_edit").click(); 1`); await shown("#cp_del", "the checkpoint, being edited");
    res.without = await ev(`fetch("/api/transactions/${fresh.id}/without", { headers: { "X-HomeLedger": "1", "X-HomeLedger-Env": "1" } }).then(r => r.json())`);
    await ev(`document.querySelector("#cp_del").click(); 1`); await dialogOpen();
    res.confirm = await ev(`document.getElementById("dlg").open ? document.querySelector("#dlgBody").textContent.trim() : ""`);
    await ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === "Cancel"); b.click(); return 1; })()`);
    await dialogShut();
    res.afterCancel = (await ev(ROWS)).length;
    // Its right-click menu: Edit and Delete only.
    await ev(`(() => { const r = document.querySelector('#reg tr[data-id="${fresh.id}"]'); const b = r.getBoundingClientRect();
      r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: b.left + 40, clientY: b.top + 5 })); return 1; })()`);
    await shown(".regmenu button", "the row's menu");
    res.menu = await ev(`[...document.querySelectorAll(".regmenu button")].map(b => b.textContent.trim())`);
    await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); 1`); await settled(`!document.querySelector(".regmenu")`, "the row's menu gone");
    // Reordering: unlocked, a checkpoint sharing its day has the arrows; moving it keeps its date.
    await ev(`document.querySelector("#regLock").click(); 1`); await shown("#reg [data-move]", "the arrows");
    res.arrows = await ev(`[...document.querySelectorAll("#reg tr.checkpoint")].map(r => ({ id: r.dataset.id, arrows: r.querySelectorAll("[data-move]").length, date: r.querySelector("[data-regmove]") ? r.querySelector("[data-regmove]").dataset.date : null }))`);
    const movable = res.arrows.find(a => a.arrows);
    if (movable) {
      const before = await ev(`[...document.querySelectorAll("#reg tr[data-id]")].map(r => r.dataset.id)`);
      await ev(`document.querySelector('[data-move="${movable.id}:earlier"]').click(); 1`);
      await settled(`JSON.stringify([...document.querySelectorAll("#reg tr[data-id]")].map(r => r.dataset.id)) !== ${JSON.stringify(JSON.stringify(before))}`, "the register in its new order");
      const after = await ev(`[...document.querySelectorAll("#reg tr[data-id]")].map(r => r.dataset.id)`);
      res.moved = { before, after, id: movable.id };
    }
    await ev(`document.querySelector("#regLock").click(); 1`); await settled(`!document.querySelector("#reg [data-move]")`, "the arrows gone");
    // Not offered on a credit card's register.
    await go("#/accounts/" + CARD); await shown("#entry #e_payee", "the card's register");
    res.cardOffered = await ev(`!!document.querySelector("#e_cp")`);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
