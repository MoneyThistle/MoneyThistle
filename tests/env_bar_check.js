// The environment bar as a visibility selector (Mike's rulings, 2026-12-10), in a real (headless)
// Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/env_bar_check.js <base> <chrome> <user> <password> <json>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const [BASE, CHROME, USER, PASS, JS] = process.argv.slice(2);
const W = JSON.parse(JS);
const PORT = 9700 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_bar_"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`,
  "--window-size=1400,1100", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 120) + " :: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
const key = async k => { const code = { Enter: 13, Escape: 27 }[k];
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code }); };
const clickBtn = label => ev(`(() => { const b = [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 0; b.click(); return 1; })()`);
// (after a click, wait for the page's requests to finish: a slower machine takes longer than any fixed pause)
const settle = async () => { await sleep(60); for (let i = 0; i < 200; i++) { if (await ev("window.__pending || 0") === 0) break; await sleep(50); } await sleep(150); };
const click = async sel => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no " + ${JSON.stringify(sel)}); e.click(); return 1; })()`); await settle(); return 1; };
const go = async h => { await ev(`location.hash = ${JSON.stringify(h)}; 1`); await sleep(600); await settle(); };
const text = () => ev(`document.querySelector("#view").innerText`);
const open = async () => { await ev(`(() => { const m = document.querySelector(".envmenu .menu"); if (!m || m.hidden) document.querySelector("#envSel").click(); return 1; })()`); await sleep(300); };
const shut = async () => { await ev(`(() => { const m = document.querySelector(".envmenu .menu"); if (m && !m.hidden) document.querySelector("#envSel").click(); return 1; })()`); await sleep(200); };
const T = `(e => e.textContent.replace(/\\s+/g, " ").trim())`;
const menu = () => ev(`(() => { const m = document.querySelector(".envmenu .menu"), t = ${T};
  const rowName = r => t(r.querySelector(".mpick, input.mname") || r);
  return { button: t(document.querySelector("#envSel")).replace(/ ▾$/, ""),
    heads: [...m.querySelectorAll(".mhead")].map(t), rows: [...m.querySelectorAll(".mpick")].map(t),
    views: [...m.querySelectorAll(".mrow.view")].map(rowName),
    envLine: (() => { const out = []; let past = !m.querySelector(".msep"); for (const c of m.children) { if (c.matches(".msep")) { past = true; continue; }
      if (c.matches(".mhead") && past) break; if (past && c.matches(".mrow")) out.push(rowName(c)); } return out; })(),
    starred: [...m.querySelectorAll('.mstar[aria-pressed="true"]')].map(s => rowName(s.closest(".mrow"))),
    underlined: [...m.querySelectorAll(".mrow.cur")].filter(r => getComputedStyle(r.querySelector(".mpick")).textDecorationLine.includes("underline")).map(rowName),
    ticks: m.querySelectorAll(".mtick").length, checked: m.querySelectorAll(".mtick:checked").length }; })()`);
const viewId = name => ev(`(() => { const r = [...document.querySelectorAll(".envmenu .mrow.view[data-barrow]")].find(r => ${T}(r.querySelector(".mpick, input")) === ${JSON.stringify(name)}); return r ? r.dataset.barrow : null; })()`);
const ctxOn = async vid => { await ev(`document.querySelector('.envmenu [data-barrow="${vid}"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); 1`); await sleep(300);
  return ev(`[...document.querySelectorAll(".envmenu .mctx button")].map(${T})`); };
const typeIn = async (sel, v) => { await ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.value = ${JSON.stringify(v)}; return 1; })()`); await key("Enter"); await sleep(400); await settle(); };
const tick = async k => { await click(`.envmenu [data-barmember="${k}"]`); await sleep(2200); await open(); };

(async () => {
  const res = {};
  try {
    let list;
    for (let i = 0; i < 80; i++) { try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); break; } catch (e) { await sleep(200); } }
    ws = new WebSocket(list.find(t => t.type === "page").webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1100, deviceScaleFactor: 1, mobile: false });
    // (count the page's requests in flight, from before its own scripts run)
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__pending = 0; (() => { const f = window.fetch.bind(window);
      window.fetch = (...a) => { window.__pending++; return f(...a).finally(() => { window.__pending--; }); }; })();` });
    await send("Page.navigate", { url: BASE + "/" }); await sleep(2500);
    const signIn = async (u, p) => { await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${JSON.stringify(u)}; f.querySelector("[name=password]").value = ${JSON.stringify(p)}; f.querySelector("button.primary").click(); return 1; })()`);
      await sleep(3000); };
    await signIn(USER, PASS);
    await go("#/home");
    // 1. The upgrade: Personal (where this browser was), starred; everything as before.
    await open();
    const t1 = await text();
    res.upgrade = Object.assign(await menu(), { scopeQS: await ev("scopeQS()"), hasBiz: t1.includes("Biz Account"), hasMine: t1.includes("Personal Checking") });
    await shut();
    let pickers = 0;
    for (const h of ["#/home", "#/accounts", "#/bills", "#/budget", "#/reports"]) { await go(h); pickers += await ev(`document.querySelectorAll(".envpick, [data-scopeenv]").length`); }
    res.upgrade.pickers = pickers;
    // 2. All.
    await go("#/home"); await open(); await click('[data-barpick="all"]'); await sleep(2500);
    await open();
    const t2 = await text();
    res.all = Object.assign(await menu(), { hasBiz: t2.includes("Biz Account"), hasMine: t2.includes("Personal Checking"), home: t2 });
    res.all.hasShared = res.all.rows.includes("Ana Visa shared by Ana");
    // 3. A new view, seeded from All; ticked off and on; never empty.
    await click("[data-barnew]"); await sleep(300);
    await typeIn("#barNewName", "Family"); await open();
    const n = await menu();
    res.newView = { button: n.button, ticks: n.ticks, checked: n.checked };
    await tick(`e:${W.biz}`);
    res.newView.hasBiz = (await text()).includes("Biz Account");
    await tick("e:1"); await tick(`e:${W.home}`); await tick(`s:${W.sid2}`);
    await click(`.envmenu [data-barmember="s:${W.sid}"]`); await sleep(1200);
    res.newView.emptyAsked = await ev(`document.querySelector("#dlgTitle").textContent.trim() === "A view can't be empty"`);
    await clickBtn("Keep it"); await sleep(600); await open();
    await tick("e:1"); await tick(`e:${W.home}`);
    // Its own menu (right-click): Rename and Delete; nothing to reorder with one view.
    let fam = await viewId("Family");
    res.newView.ctx = await ctxOn(fam);
    await click('.envmenu [data-barctx="rename"]'); await sleep(300);
    await typeIn("#barRename", "Our family"); await open();
    res.newView.renamed = (await menu()).views.find(v => v.startsWith("Our")) || null;
    fam = await viewId("Our family");
    // A second view; renaming it to the first one's name (any case) is refused.
    await click("[data-barnew]"); await sleep(300);
    await typeIn("#barNewName", "Zed"); await open();
    const zed = await viewId("Zed");
    await ctxOn(zed); await click('.envmenu [data-barctx="rename"]'); await sleep(300);
    await ev(`(() => { const i = document.querySelector("#barRename"); i.focus(); i.value = "our FAMILY"; return 1; })()`); await key("Enter"); await sleep(800);
    res.newView.dup = await ev(`(document.querySelector(".envmenu .merr") || {}).textContent || ""`);
    await key("Escape"); await sleep(300); await open();
    // A long press (touch) opens the same menu; two views can move.
    await ev(`document.querySelector('.envmenu [data-barrow="${zed}"] .mpick').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })); 1`);
    await sleep(900);
    res.longPress = await ev(`[...document.querySelectorAll(".envmenu .mctx button")].map(${T})`);
    // (lifting the finger: that click is the long press's own, and opens nothing)
    await ev(`document.querySelector('.envmenu [data-barrow="${zed}"] .mpick').click(); 1`); await sleep(300);
    res.longPressKept = await ev(`document.querySelectorAll(".envmenu .mctx button").length`);
    // 4. Reorder mode: grips and arrows where a move exists; Done saves.
    await click('.envmenu [data-barctx="reorder"]'); await sleep(300);
    const arrows = i => ev(`[...document.querySelectorAll(".envmenu .mrow.movable")][${i}].querySelectorAll("[data-barmove]").length ? [...[...document.querySelectorAll(".envmenu .mrow.movable")][${i}].querySelectorAll("[data-barmove]")].map(b => b.getAttribute("aria-label")) : []`);
    res.reorder = { firstArrows: await arrows(0), lastArrows: await arrows(1), grips: await ev(`document.querySelectorAll(".envmenu .mgrip").length`) };
    await click(`.envmenu [data-barmove="v:${fam}|1"]`); await sleep(200);
    await click(".envmenu [data-bardone]"); await sleep(1200); await open();
    res.reorder.after = (await menu()).views;
    // 5. Stars: a view first in its line; one favorite at a time; an environment's star moves it first too.
    await click(`.envmenu [data-barstar="v:${fam}"]`); await sleep(1000); await open();
    const s1 = await menu();
    await click(`.envmenu [data-barstar="e:${W.biz}"]`); await sleep(1000); await open();
    const s2 = await menu();
    res.stars = { viewsAfterStar: s1.views, starred: s1.starred, afterEnvStar: s2.starred, envLine: s2.envLine };
    // 6. Going somewhere never changes the selection; a ticked-off page goes back to the accounts list.
    await click(`[data-barpick="v:${fam}"]`); await sleep(2500);
    await go("#/accounts");
    await click(`a[data-goacct="${W.hchk}"]`); await sleep(2500);
    res.navigate = { button: (await menu()).button, hash: await ev("location.hash") };
    await open(); await click(`.envmenu [data-barmember="e:${W.home}"]`); await sleep(2500);
    res.navigate.unticked = await ev("location.hash");
    await open(); await tick(`e:${W.home}`); await shut();
    // 7. Something new with several in view: asked, nothing chosen; with one, not asked.
    await go("#/accounts");
    const newAcct = async () => { await click("#newAcct"); await sleep(200); await click('.newmenu [data-newkind="Checking"]'); await sleep(1500); };
    const pickInfo = () => ev(`(() => { const s = document.querySelector("#newEnvPick"); return s ? { asked: true, value: s.value, options: [...s.options].filter(o => o.value).map(o => o.textContent.trim()) } : { asked: false }; })()`);
    await newAcct();
    res.create = await pickInfo();
    await ev(`(() => { const s = document.querySelector("#newEnvPick"); s.value = "${W.home}"; return 1; })()`);
    await clickBtn("Continue"); await sleep(2000);
    res.create.where = await ev(`!!document.querySelector("#dlgBody #newWhere")`);
    await clickBtn("Cancel"); await sleep(800);
    await open(); await click('[data-barpick="e:1"]'); await sleep(2500);
    await go("#/accounts"); await newAcct();
    res.create.askedAlone = (await pickInfo()).asked;
    await clickBtn("Cancel"); await sleep(800);
    // 8. Only a shared account in view.
    await open(); await click(`[data-barpick="s:${W.sid}"]`); await sleep(2500);
    await go("#/home");
    res.sharedOnly = { button: (await menu()).button, home: await text() };
    await go("#/accounts"); await newAcct();
    res.sharedOnly.createOptions = (await pickInfo()).options;
    await clickBtn("Cancel"); await sleep(800);
    // 9. Files searches what's in view.
    await open(); await click(`[data-barpick="v:${fam}"]`); await sleep(2500);
    await go("#/files");
    res.files = await ev(`[...document.querySelectorAll("[data-fenv]")].map(c => c.closest("label").querySelector("[translate=no]").textContent.trim())`);
    // 10. The old browser-kept "Show together" choice changes nothing.
    await ev(`localStorage.setItem("hl-scope-envs", JSON.stringify([1, ${W.biz}])); localStorage.setItem("hl-report-scope", "all"); 1`);
    await open(); await click('[data-barpick="e:1"]'); await sleep(2500);
    await go("#/home");
    res.oldChoice = (await text()).includes("Biz Account");
    // 11. Environments order within their group: right-click one; Business (starred) leads and stays.
    await open();
    await ev(`document.querySelector('.envmenu [data-barentry="e:${W.home}"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); 1`);
    await sleep(400);
    res.envOrder = { entered: await ev(`document.querySelectorAll(".envmenu [data-barentry] .mgrip").length`),
      arrows: await ev(`Object.fromEntries([...document.querySelectorAll(".envmenu [data-barentry^='e:']")].map(r => [${T}(r.querySelector(".mpick")),
        [...r.querySelectorAll("[data-barmove]")].map(b => b.getAttribute("aria-label"))]))`) };
    await click(`.envmenu [data-barmove="e:${W.home}|-1"]`); await sleep(200);
    await click(".envmenu [data-bardone]"); await sleep(1200); await open();
    res.envOrder.after = (await menu()).envLine;
    await shut();
    await open(); await click(`[data-barpick="v:${fam}"]`); await sleep(2500);
    await go("#/accounts"); await newAcct();
    res.envOrder.chooser = (await pickInfo()).options;
    await clickBtn("Cancel"); await sleep(800);
    // 12. Shared accounts order within their section (a long press works the same); a starred one leads.
    const shareLine = () => ev(`(() => { const m = document.querySelector(".envmenu .menu"); const out = []; let on = false;
      for (const c of m.children) { if (c.matches(".mhead")) { on = c.textContent.trim() === "Shared with me"; continue; } if (on && c.matches(".mrow")) out.push(${T}(c.querySelector(".mpick"))); }
      return out; })()`);
    await open();
    await ev(`document.querySelector('.envmenu [data-barentry="s:${W.sid}"] .mpick').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })); 1`);
    await sleep(900);
    await ev(`document.querySelector('.envmenu [data-barentry="s:${W.sid}"] .mpick').click(); 1`); await sleep(200);   // (the long press's own release)
    await click(`.envmenu [data-barmove="s:${W.sid2}|-1"]`); await sleep(200);
    await click(".envmenu [data-bardone]"); await sleep(1200); await open();
    res.shareOrder = { after: await shareLine() };
    await click(`.envmenu [data-barstar="s:${W.sid}"]`); await sleep(1000); await open();
    res.shareOrder.starred = await shareLine();
    await shut();
    // 13. The menu's width and where it hangs, at a desktop width and two phone widths.
    const measure = async (vw, h, mobile) => {
      await send("Emulation.setDeviceMetricsOverride", { width: vw, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
      await sleep(800); await go("#/home"); await open(); await sleep(300);
      const m = await ev(`(() => { const m = document.querySelector(".envmenu .menu"), r = m.getBoundingClientRect(), b = document.querySelector("#envSel").getBoundingClientRect();
        m.style.minWidth = "0px"; const natural = m.getBoundingClientRect().width; m.style.minWidth = "";   // (what the rows alone need)
        return { vw: document.documentElement.clientWidth, left: r.left, right: r.right, width: r.width, btnLeft: b.left, overflow: m.scrollWidth > m.clientWidth + 1,
          natural, shortRows: natural < 259 }; })()`);
      await shut();
      return m;
    };
    res.widths = [await measure(1400, 1100, false), await measure(390, 844, true), await measure(360, 780, true)];
    await open(); await click("[data-barnew]"); await sleep(300);
    await typeIn("#barNewName", "The whole household and business budget");
    await shut();
    res.longWidth = await measure(360, 780, true);
    await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1100, deviceScaleFactor: 1, mobile: false });
    // 12. Someone with one environment and nothing shared: no Views.
    await ev("signOutNow().then(() => 1)"); await sleep(1500);
    await signIn(W.solo[0], W.solo[1]); await go("#/home");
    const hasMenu = await ev(`!!document.querySelector("#envSel")`);
    if (hasMenu) await open();
    res.solo = { views: hasMenu ? (await menu()).heads.includes("Views") : false };
  } catch (e) { res.error = String(e && e.stack || e); }
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { }
  process.exit(0);
})();
