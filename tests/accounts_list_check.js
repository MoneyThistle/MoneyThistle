// The Accounts list: its Details only group, the folding of its groups (kept per person, through a new sign-in) and
// the expiry flags in both listings of details-only cards, in a real (headless) Chrome against a test server.
// Run by tests/test_app.py:
//   node --experimental-websocket tests/accounts_list_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8600 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_list_"));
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
const { watch, rest, shown, settled, go, dialogOpen, dialogShut, resized, signInForm, signedIn } = pageWaits(send, ev);
const J = JSON.stringify;
const click = async sel => { await ev(`(() => { document.querySelector(${J(sel)}).click(); return 1; })()`); await rest(); };
const shot = async name => { if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, name + ".png"), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
const set = (name, value) => ev(`(() => { const e = document.querySelector('#dlgBody [name="${name}"]'); e.value = ${J(String(value))}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const signIn = async () => {
  await signInForm();
  await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
  await signedIn();
  await ev(`barPick("all").then(() => 1)`); await rest();
};
// Which groups are open, by their key.
const open = () => ev(`Object.fromEntries([...document.querySelectorAll(".acctlist .acctgroup")].map(g => [g.dataset.acctfold, g.open]))`);
// What the server keeps for this person.
const kept = () => ev(`fetch("/api/settings", { headers: { "X-HomeLedger": "1" } }).then(r => r.json()).then(s => s.acct_folds || {})`);
const heading = key => `.acctlist [data-acctfold="${key}"] > summary`;
// Each heading clicked until its group is as wanted.
const foldAll = async want => {
  for (const [key, is] of Object.entries(await open())) if (is !== want) await click(heading(key));
};
const FLAT = `const flat = e => e ? e.textContent.replace(/\\s+/g, " ").trim() : ""; const flags = e => [...e.querySelectorAll("[data-flag]")].map(x => x.dataset.flag + ":" + flat(x));`;
// The Details only group: where it is, its heading's flags and its rows.
const group = () => ev(`(() => { ${FLAT} const g = document.querySelector("#acctDetails"), list = document.querySelector(".acctlist"); if (!g) return null;
  return { last: list.lastElementChild === g, open: g.open, head: flat(g.querySelector("summary")), flags: flags(g.querySelector("summary")), tables: list.querySelectorAll("table").length,
    rows: [...g.querySelectorAll("a")].map(a => ({ name: flat(a.querySelector(".aname")), text: flat(a), flags: flags(a), on: a.classList.contains("on"), nums: a.querySelectorAll(".num").length, env: a.dataset.goenv || "" })) }; })()`);
// The Accounts page's section.
const section = () => ev(`(() => { ${FLAT} const d = document.querySelector("#detCards"); return { flags: flags(d.querySelector("summary")), count: flat(d.querySelector("summary .pill")),
  heads: [...d.querySelectorAll("th")].map(flat), rows: [...d.querySelectorAll("tr")].slice(1).map(r => ({ name: flat(r.querySelector("a")), flags: flags(r), where: flags(r.children[2]).length, edit: !!r.querySelector("[data-detedit]") })) }; })()`);
// Nothing sticks out of the list's card, and the page doesn't move sideways.
const fits = () => ev(`(() => { const c = document.querySelector(".acctlist"), b = c.getBoundingClientRect();
  return document.documentElement.scrollWidth <= innerWidth && c.scrollWidth <= c.clientWidth + 1 &&
    [...c.querySelectorAll("#acctDetails *")].every(x => { const r = x.getBoundingClientRect(); return !r.width || (r.left >= b.left - 1 && r.right <= b.right + 1); }); })()`);
const card = async name => { await ev(`(() => { [...document.querySelectorAll("#acctDetails a")].find(a => a.querySelector(".aname").textContent === ${J(name)}).click(); return 1; })()`); await rest(); };

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signIn();
    await go("#/home"); await shown("#homeCustom", "Home"); res.homeFolds = await ev(`document.querySelectorAll('.card[data-card="accounts"] details').length`);
    // From a register, straight to a card's page.
    await go("#/accounts/" + W.chk); await shown("#reg", "the register");
    res.register = { open: await open(), group: await group(), kept: await kept() }; await shot("register");
    await click(heading("1:details-only")); await card("Later card"); await shown("#detCard", "the card's page");
    res.card = { title: await ev(`document.querySelector("h1").firstChild.textContent`), group: await group(), kept: await kept() };
    // The Accounts page: the table as it was, flags in both.
    await go("#/accounts"); await shown("#detCards", "the section");
    res.page = { group: await group(), section: await section(), fits: await fits() }; await click("#detCards > summary"); await shot("accounts");
    // Every group folded; the one being viewed is drawn open, and what's kept stays.
    await foldAll(false); res.folded = { open: await open(), kept: await kept() };
    const viewed = async (hash, sel) => { await go(hash); await shown(sel, "the page at " + hash); return { open: await open(), kept: await kept() }; };
    res.viewed = { banking: await viewed("#/accounts/" + W.chk, "#reg"), shared: await viewed("#/accounts/s" + W.share, "#reg"), card: await viewed("#/accounts/" + W.later, "#detCard") };
    res.sharedGroup = (await go("#/accounts/s" + W.share), await group());
    // A new session: signed in again with nothing left of the last one.
    await go("#/accounts"); await send("Network.clearBrowserCookies"); await ev(`localStorage.clear(); sessionStorage.clear(); 1`);
    await send("Page.navigate", { url: BASE + "/?again" }); await signIn();
    await go("#/accounts"); await shown("#acctDetails", "the group"); res.again = await open();
    await foldAll(true); await go("#/home"); await go("#/accounts"); await shown("#acctDetails", "the group"); res.unfolded = await open();
    // A card in another environment, from a register redrawn after a change.
    await go("#/accounts/" + W.chk); await shown("#reg", "the register"); await ev(`renderAccounts(${W.chk}).then(() => 1)`); await rest();
    await card("Club card"); await shown("#detCard", "the other environment's card");
    res.other = { title: await ev(`document.querySelector("h1").firstChild.textContent`), env: await ev("S.env"), on: (await group()).rows.filter(r => r.on).map(r => r.name) };
    // A new expiry clears the flags.
    await ev(`goEnv(1).then(() => 1)`); await go("#/accounts"); await shown("#detCards", "the section");
    await click(`#detCards [data-detedit="${W.past}"][data-detenv=""]`); await dialogOpen("Account details");
    await set("d_expiry_month", 6); await set("d_expiry_year", W.year);
    await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === "Save").click(); return 1; })()`); await dialogShut();
    await shown("#detCard", "the card, saved"); await go("#/accounts"); await shown("#detCards", "the section again");
    await settled(`!document.querySelector('[data-flag="past"]')`, "no card flagged as expired");
    res.updated = { group: await group(), section: await section() };
    // On a phone, the group open; and in each language.
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true }); await resized(360);
    res.phone = await fits(); await ev(`document.querySelector("#acctDetails").scrollIntoView(); 1`); await shot("phone");
    res.languages = {};
    for (const lang of ["fr", "es", "pt"]) {
      await ev(`api("PUT", "/api/settings", { lang: ${J(lang)} }).then(loadBasics).then(() => render()).then(() => 1)`); await rest();
      await settled(`!document.querySelector("#acctDetails summary").textContent.includes("Details only")`, "the page in " + lang);
      const g = await group(); res.languages[lang] = { head: g.head, fits: await fits() };
    }
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
