// Finding 80 on the screen: a promotion with more than 12 months left is saved only once confirmed, in
// a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/promo_long_check.js <base> <chrome> <user> <password> <json>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS);
const PORT = 9500 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_plong_"));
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
const settle = async () => { await sleep(80); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(200); };
const fill = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); b.click(); return 1; })()`);
const asking = () => ev(`!!(document.getElementById("dlgAsk") && document.getElementById("dlgAsk").open)`);
const promos = () => ev(`fetch("/api/tracker?envs=" + S.env, { headers: { "X-HomeLedger": "1", "X-HomeLedger-Env": String(S.env) } }).then(r => r.json())
  .then(d => d.sections.flatMap(s => s.promos.map(p => ({ name: p.name, key: p.key }))))`);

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
    await ev(`location.hash = "#/tools/promos"; 1`); await sleep(800); await settle();
    // Add one ending in 13 months: asked, naming the date and the months.
    await ev(`document.querySelector("#promoAdd").click(); 1`); await sleep(800);
    await fill("#dlgBody [name=name]", "Chair"); await fill("#dlgBody [name=balance]", "450");
    await fill("#dlgBody [name=end_date]", W.end);
    // (the card already has a section, the Desk's: that's where it's offered)
    await fill("#dlgBody [name=where]", await ev(`[...document.querySelectorAll("#dlgBody [name=where] option")].find(o => o.value.startsWith("s:")).value`));
    await clickBtn("Add promotion"); await sleep(800);
    res.asked = await ev(`(document.querySelector("#longPromoText") || {}).textContent || ""`).then(t => t.replace(/\s+/g, " ").trim());
    res.endShown = await ev(`niceDate(${JSON.stringify(W.end)})`);
    // Cancel: nothing saved, the form still there.
    await ev(`document.querySelector('#dlgAsk [data-pick="no"]').click(); 1`); await sleep(600); await settle();
    res.afterCancel = { formOpen: await ev(`document.getElementById("dlg").open`), promos: (await promos()).length };
    // Again, and confirmed: saved.
    await clickBtn("Add promotion"); await sleep(800);
    await ev(`document.querySelector('#dlgAsk [data-pick="yes"]').click(); 1`); await sleep(1200); await settle();
    res.afterConfirm = { formOpen: await ev(`document.getElementById("dlg").open`), promos: (await promos()).length,
      err: await ev(`(() => { const e = document.querySelector("#dlgErr"); return e && !e.hidden ? e.textContent : ""; })()`),
      asking: await asking() };
    // Its balance alone, saved in place: asked again (13 months); the short one's: not.
    await sleep(800); await settle();
    const long = (await promos()).find(p => p.name === "Chair").key;
    await fill(`[data-pbal="${long}"]`, "440"); await ev(`document.querySelector('[data-psave="${long}"]').click(); 1`); await sleep(800);
    res.inlineLongAsked = await asking();
    await ev(`(() => { const b = document.querySelector('#dlgAsk [data-pick="no"]'); if (b) b.click(); return 1; })()`); await sleep(600);
    await fill(`[data-pbal="${W.short}"]`, "290"); await ev(`document.querySelector('[data-psave="${W.short}"]').click(); 1`); await sleep(1200);
    res.inlineShortAsked = await asking();
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
