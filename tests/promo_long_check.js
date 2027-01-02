// Finding 80 on the screen: a promotion with more than 12 months left is saved only once confirmed, in
// a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/promo_long_check.js <base> <chrome> <user> <password> <json>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS);
const PORT = 9500 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_plong_"));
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, signInForm, signedIn } = pageWaits(send, ev);
const fill = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)};
  e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); b.click(); return 1; })()`);
const ASKING = `!!(document.getElementById("dlgAsk") && document.getElementById("dlgAsk").open)`;
const asking = () => ev(ASKING);
const answered = () => settled(`!${ASKING}`, "the question gone");
const promos = () => ev(`fetch("/api/tracker?envs=" + S.env, { headers: { "X-HomeLedger": "1", "X-HomeLedger-Env": String(S.env) } }).then(r => r.json())
  .then(d => d.sections.flatMap(s => s.promos.map(p => ({ name: p.name, key: p.key }))))`);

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
    await go("#/tools/promos"); await shown("#promoAdd", "the tracker");
    // Add one ending in 13 months: asked, naming the date and the months.
    await ev(`document.querySelector("#promoAdd").click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list");
    await fill("#dlgBody [name=name]", "Chair"); await fill("#dlgBody [name=balance]", "450");
    await fill("#dlgBody [name=end_date]", W.end);
    // (the card already has a section, the Desk's: that's where it's offered)
    await fill("#dlgBody [name=where]", await ev(`[...document.querySelectorAll("#dlgBody [name=where] option")].find(o => o.value.startsWith("s:")).value`));
    await clickBtn("Add promotion"); await settled(ASKING, "the question about a long promotion");
    res.asked = await ev(`(document.querySelector("#longPromoText") || {}).textContent || ""`).then(t => t.replace(/\s+/g, " ").trim());
    res.endShown = await ev(`niceDate(${JSON.stringify(W.end)})`);
    // Cancel: nothing saved, the form still there.
    await ev(`document.querySelector('#dlgAsk [data-pick="no"]').click(); 1`); await answered();
    res.afterCancel = { formOpen: await ev(`document.getElementById("dlg").open`), promos: (await promos()).length };
    // Again, and confirmed: saved.
    await clickBtn("Add promotion"); await settled(ASKING, "the question about a long promotion");
    await ev(`document.querySelector('#dlgAsk [data-pick="yes"]').click(); 1`); await answered(); await dialogShut();
    res.afterConfirm = { formOpen: await ev(`document.getElementById("dlg").open`), promos: (await promos()).length,
      err: await ev(`(() => { const e = document.querySelector("#dlgErr"); return e && !e.hidden ? e.textContent : ""; })()`),
      asking: await asking() };
    // Its balance alone, saved in place: never asked (audit card 29), however long it has left.
    const long = (await promos()).find(p => p.name === "Chair").key;
    await shown(`[data-pbal="${long}"]`, "the long promotion's balance");
    await fill(`[data-pbal="${long}"]`, "440"); await ev(`document.querySelector('[data-psave="${long}"]').click(); 1`); await rest();   // (no question should come: the save has finished)
    res.inlineLongAsked = await asking();
    await fill(`[data-pbal="${W.short}"]`, "290"); await ev(`document.querySelector('[data-psave="${W.short}"]').click(); 1`); await rest();   // (no question should come: the save has finished)
    res.inlineShortAsked = await asking();
    // The section's own save: not asked either.
    await fill(`[data-pbal="${long}"]`, "430"); await ev(`document.querySelector("[data-psavesec]").click(); 1`); await rest();
    res.sectionAsked = await asking();
    // The form: a new name with the same end date isn't asked; another far end date is.
    const edit = async () => { await ev(`document.querySelector('[data-pedit="${long}"]').click(); 1`); await dialogOpen(); await shown("#dlgBody [name=where] option", "the Account list"); };
    await edit(); await fill("#dlgBody [name=name]", "Armchair"); await clickBtn("Save"); await dialogShut();
    res.renameAsked = await asking(); res.afterRename = (await promos()).map(p => p.name);
    await edit(); await fill("#dlgBody [name=end_date]", W.later); await clickBtn("Save"); await settled(ASKING, "the question about a long promotion");
    res.dateAsked = await asking();
    await ev(`document.querySelector('#dlgAsk [data-pick="yes"]').click(); 1`); await answered(); await dialogShut();
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
