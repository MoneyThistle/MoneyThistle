// The CSV mapping screen (finding 69), in a real (headless) Chrome against a test server. Run by
// tests/test_app.py:  node --experimental-websocket tests/import_map_check.js <base> <chrome> <user> <password> <account id>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, ACCT] = process.argv.slice(2);
const PORT = 9200 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_imap_"));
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
const settle = async () => { await sleep(80); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(200); };
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); b.click(); return 1; })()`);
const pick = (key, v) => ev(`(() => { const s = document.querySelector('[data-map="${key}"]'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);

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
    await ev(`location.hash = "#/accounts/${+ACCT}"; 1`); await sleep(1500); await settle();
    // A file whose headings say nothing: the mapping screen, every field listed.
    const text = "Day;What;How much\n15/12/2026;Bakery;-12,50\n";
    await ev(`(async () => { const acc = S.accounts.find(a => a.id === ${+ACCT});
      const pv = await api("POST", "/api/import", { account_id: acc.id, text: ${JSON.stringify(text)}, filename: "a.csv", preview: true });
      importMapping(acc, "a.csv", ${JSON.stringify(text)}, pv); return 1; })()`);
    await sleep(600);
    res.fields = await ev(`[...document.querySelectorAll(".imp-map label")].map(l => l.textContent.trim())`);
    // One column for two fields: flagged, and Continue does nothing.
    await pick("date", "0"); await pick("amount", "0"); await pick("payee", "1");
    res.twiceFlagged = await ev(`!document.querySelector("#mapTwice").hidden && document.querySelectorAll(".imp-map select.bad").length === 2`);
    await clickBtn("Continue"); await sleep(800);
    res.blocked = await ev(`!!document.querySelector("#mapTwice") && document.getElementById("dlg").open`);
    // Sorted out, remembered, reviewed, imported.
    await pick("amount", "2");
    await ev(`document.querySelector("#mapRemember").checked = true; 1`);
    await clickBtn("Continue"); await sleep(1200); await settle();
    res.review = await ev(`[...document.querySelectorAll(".imp-review tr td:nth-child(2)")].map(t => t.textContent.trim().split("\\n")[0].trim())`);
    await clickBtn("Import these"); await sleep(1500); await settle();
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
