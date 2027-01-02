// Tools sub-tabs and the default-tab star on every strip (Mike's rulings, 2026-12-11), in a real
// (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/tab_strip_check.js <base> <chrome> <user> <password> <user2> <password2>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, USER2, PASS2, JS] = process.argv.slice(2);
const W2 = JSON.parse(JS || "{}");
const PORT = 9400 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_tabs_"));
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
const { watch, rest, settled, front, go, resized, signInForm, signedIn } = pageWaits(send, ev);
const click = async sel => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no " + ${JSON.stringify(sel)}); e.click(); return 1; })()`); await rest(); };
const open = async () => { await ev(`(() => { const m = document.querySelector(".envmenu .menu"); if (!m || m.hidden) document.querySelector("#envSel").click(); return 1; })()`); await settled(`(m => m && !m.hidden)(document.querySelector(".envmenu .menu"))`, "the environment menu open"); };
const shut = async () => { await ev(`(() => { const m = document.querySelector(".envmenu .menu"); if (m && !m.hidden) document.querySelector("#envSel").click(); return 1; })()`); await settled(`(m => !m || m.hidden)(document.querySelector(".envmenu .menu"))`, "the environment menu closed"); };
const topTab = async t => { await click(`#tabs a[data-tab="${t}"]`); await settled(`location.hash.startsWith("#/${t}")`, `the ${t} tab`); };
const signIn = async (u, p) => {
  await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(u)}; f.querySelector("[name=password]").value = ${JSON.stringify(p)}; f.querySelector("button.primary").click(); return 1; })()`);
  await signedIn();
};
const fresh = async (u, p) => { await ev("signOutNow().then(() => 1)"); await signInForm(); await signIn(u, p); };   // (a new session)
const tools = () => ev(`({ tracker: !!document.querySelector("#promoTool"), loan: !!document.querySelector("#loanTool"),
  on: (document.querySelector("nav.settabs .tabcell.on a") || {}).textContent || "" })`);
const stars = area => ev(`Object.fromEntries([...document.querySelectorAll('nav.settabs [data-tabstar^="${area}|"]')].map(b => [b.dataset.tabstar.split("|")[1], b.getAttribute("aria-pressed") === "true"]))`);

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await signIn(USER, PASS);
    // 1. Tools: one tool at a time.
    await topTab("tools");
    res.first = await tools();
    res.strip = await ev(`[...document.querySelectorAll("nav.settabs .tabcell a")].map(a => a.textContent.trim())`);
    await click('nav.settabs a[href="#/tools/loan"]');
    res.switched = await tools();
    // 2. Star the Loan Calculator from the tracker's tab: the selection doesn't change.
    await click('nav.settabs a[href="#/tools/promos"]');
    await click('nav.settabs [data-tabstar="tools|loan"]');
    res.starred = { tools: await tools(), stars: await stars("tools"),
      label: await ev(`document.querySelector('nav.settabs [data-tabstar="tools|loan"]').getAttribute("aria-label")`) };
    // 3. A fresh session opens Tools on it.
    await fresh(USER, PASS); await topTab("tools");
    res.freshStar = await tools();
    // 4. Within the session: the tracker, then Accounts, then Tools again: the tracker (the last used).
    await click('nav.settabs a[href="#/tools/promos"]');
    await topTab("accounts"); await topTab("tools");
    res.inSession = await tools();
    // 5. Starring another moves the default; starring it again clears it.
    await click('nav.settabs [data-tabstar="tools|promos"]');
    res.moved = await stars("tools");
    await click('nav.settabs [data-tabstar="tools|promos"]');
    res.cleared = await stars("tools");
    await fresh(USER, PASS); await topTab("tools");
    res.freshNone = await tools();
    // 6. Reports and Settings: stars of their own, independent defaults.
    await topTab("reports");
    res.reportsStars = Object.keys(await stars("reports")).length;
    await click('nav.settabs [data-tabstar="reports|income"]');
    await topTab("settings");
    await click('nav.settabs [data-tabstar="settings|categories"]');
    await fresh(USER, PASS);
    await topTab("reports"); res.freshReports = await ev("location.hash");
    await topTab("settings"); res.freshSettings = await ev("location.hash");
    await topTab("tools"); res.freshTools = await tools();
    // 7. A phone: the strip is a drop-down, with stars.
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await resized(390); await go("#/tools/promos");
    res.phone = await ev(`({ strip: getComputedStyle(document.querySelector("nav.settabs")).display, drop: getComputedStyle(document.querySelector(".tabdrop")).display })`);
    await click(".tabdrop .tabdrop-btn");
    res.phone.entries = await ev(`[...document.querySelectorAll(".tabdrop .mrow")].map(r => ({ name: r.querySelector(".mpick").textContent.trim(), star: !!r.querySelector(".tabstar") }))`);
    await click('.tabdrop [data-tabhref="#/tools/loan"]');
    res.phone.picked = await tools();
    await click(".tabdrop .tabdrop-btn");
    await click('.tabdrop [data-tabstar="tools|loan"]');
    res.phone.afterStar = { tools: await tools(), pressed: await ev(`document.querySelector('.tabdrop [data-tabstar="tools|loan"]').getAttribute("aria-pressed")`),
      open: await ev(`!document.querySelector(".tabdrop .menu").hidden`) };
    await click(".tabdrop .tabdrop-btn"); await click(".tabdrop .tabdrop-btn");
    await click('.tabdrop [data-tabhref="#/tools/promos"]');
    await fresh(USER, PASS); await topTab("tools");
    res.phone.fresh = await tools();
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false }); await resized(1400);
    // 9. The defaults follow the browser tab (Mike's ruling, 2026-12-11), the sign-in unchanged.
    const newTab = async hash => {
      const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
      const w = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => w.onopen = r);
      let n = 0; const waiting = new Map();
      w.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(w, d); if (d.id && waiting.has(d.id)) { const p = waiting.get(d.id); waiting.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
      const s2 = (method, params = {}) => new Promise((res, rej) => { const i = ++n; waiting.set(i, { res, rej }); w.send(JSON.stringify({ id: i, method, params })); });
      const e2 = async expr => { const r = await s2("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
      const p2 = pageWaits(s2, e2);
      await s2("Page.enable"); await s2("Runtime.enable"); await p2.watch();
      await s2("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
      await s2("Page.navigate", { url: BASE + "/" + hash });
      await p2.opened();
      const top = async tab => { await p2.front(); await e2(`document.querySelector('#tabs a[data-tab="${tab}"]').click(); 1`); await p2.settled(`location.hash.startsWith("#/${tab}")`, `the ${tab} tab`); };
      return { e2, p2, top, w };
    };
    const tabTools = e => e(`({ tracker: !!document.querySelector("#promoTool"), loan: !!document.querySelector("#loanTool") })`);
    await go("#/tools/promos");                       // (this tab: the tracker, last used)
    const t2 = await newTab("#/home");
    res.tabs = { signedIn: !(await t2.e2(`!!document.querySelector("#signForm")`)) };   // (the sign-in carries over, as ever)
    await t2.top("tools");
    res.tabs.secondTools = await tabTools(t2.e2);    // (a new tab: the star, the Loan Calculator)
    await front(); await topTab("accounts"); await topTab("tools");
    res.tabs.firstTools = await tools();               // (this tab: still the tracker)
    await t2.top("reports"); res.tabs.secondReports = await t2.e2("location.hash");
    await t2.top("settings"); res.tabs.secondSettings = await t2.e2("location.hash");
    await t2.top("reports");
    await t2.e2(`document.querySelector('nav.settabs [data-tabstar="reports|income"]').click(); 1`);
    await t2.p2.settled(`document.querySelector('nav.settabs [data-tabstar="reports|income"]').getAttribute("aria-pressed") === "false"`, "the star cleared");
    const t3 = await newTab("#/home");
    await t3.top("reports"); res.tabs.thirdReports = await t3.e2("location.hash");
    // The bar: with an environment starred a new tab starts on it; tabs don't move each other; with nothing
    // starred a new tab starts on the remembered selection.
    const barSel = e => e(`document.querySelector("#envSel").textContent.replace(" ▾", "").trim()`);
    await front(); await go("#/home"); await open(); await click(`[data-barpick="e:1"]`);
    await open(); await click(`.envmenu [data-barstar="e:${W2.home}"]`); await shut();
    const t4 = await newTab("#/home");
    res.bar = { newTabStar: await barSel(t4.e2) };
    await t4.e2(`document.querySelector("#envSel").click(); 1`); await t4.p2.shown('[data-barpick="all"]', "the environment menu");
    await t4.e2(`document.querySelector('[data-barpick="all"]').click(); 1`); await t4.p2.settled(`document.querySelector("#envSel").textContent.trim().startsWith("All")`, "All in view");
    res.bar.secondNow = await barSel(t4.e2);
    await front(); await go("#/accounts"); await go("#/home");
    res.bar.firstStill = await barSel(ev);
    await open(); await click(`.envmenu [data-barstar="e:${W2.home}"]`); await shut();   // (unstarred)
    const t5 = await newTab("#/home");
    res.bar.newTabRemembered = await barSel(t5.e2);
    for (const t of [t2, t3, t4, t5]) try { t.w.close(); } catch (e) { }
    // 8. Another person: their own defaults (none yet).
    await front(); await ev("signOutNow().then(() => 1)"); await signInForm(); await signIn(USER2, PASS2);
    await topTab("tools");
    res.other = { tools: await tools(), stars: await stars("tools") };
    await topTab("reports"); res.other.reports = await ev("location.hash");
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
