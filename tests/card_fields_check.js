// A details-only card's page: the security code and PIN masked, a copy button on every row for someone who can edit
// the card and none for someone who can only look; the home address in the profile, and "Same as home address" in
// the card's form, in a real (headless) Chrome against a test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/card_fields_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8700 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_fields_"));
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
const signIn = async (user, pass) => {
  await signInForm();
  await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(user)}; f.querySelector("[name=password]").value = ${J(pass)}; f.querySelector("button.primary").click(); return 1; })()`);
  await signedIn();
};
// The card's page: each row's label, its text as it shows, and its button.
const page = async aid => {
  await go("#/accounts/" + aid); await shown("#detCard", "the card's page");
  return ev(`(() => { const c = document.querySelector("#detCard"); return { text: c.innerText,
    fits: document.documentElement.scrollWidth <= innerWidth && c.scrollWidth <= c.clientWidth,
    rows: [...c.querySelectorAll(".dettable tr")].map(r => { const b = r.querySelectorAll("[data-copy]"), t = r.querySelector("td").innerText.trim();
      return { label: r.querySelector("th").innerText.trim(), text: t, buttons: b.length, copy: b[0] ? b[0].dataset.copy : null, title: b[0] ? b[0].title : null, aria: b[0] ? b[0].getAttribute("aria-label") : null }; }),
    edit: !!document.querySelector("#editAcct") }; })()`);
};
// A copy button clicked: what reached the clipboard, and every title it had until it settled back.
const copy = async title => {
  const sel = `#detCard [data-copy][aria-label="${title}"]`;
  await ev(`(() => { const b = document.querySelector(${J(sel)}); window._titles = [];
    new MutationObserver(() => { if (_titles[_titles.length - 1] !== b.title) _titles.push(b.title); }).observe(b, { attributes: true, attributeFilter: ["title"] }); b.click(); return 1; })()`);
  await settled(`!!document.querySelector(${J(sel)}).dataset.copied`, "the value copied");
  const clip = await ev(`navigator.clipboard.readText()`);
  await settled(`_titles.length > 1 && !document.querySelector(${J(sel)}).classList.contains("copied")`, "the copy icon settled back");
  return { clip, titles: await ev("_titles"), aria: await ev(`document.querySelector(${J(sel)}).getAttribute("aria-label")`) };
};
const form = () => ev(`(() => { const t = document.querySelector("#dlgBody [name=d_billing_address]"), n = document.querySelector("#billingNote");
  return { value: t.value, off: t.disabled, note: n.offsetParent ? n.innerText.trim() : "", code: document.querySelector("#dlgBody [name=d_security_code]").value,
    network: document.querySelector("#dlgBody [name=d_card_network]").value, fits: document.querySelector("#dlgBody").scrollWidth <= document.querySelector("#dlgBody").clientWidth }; })()`);
const openForm = async title => { await click("#editAcct"); await dialogOpen(title); await ev(`(() => { document.querySelector("#dlgBody .acct-more").open = true; return 1; })()`); await rest(); };
const press = async label => { await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`); await dialogShut(); };

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signIn(USER, PASS);
    try { await send("Browser.grantPermissions", { origin: BASE, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }); } catch (e) { }
    try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch (e) { }
    await ev(`barPick("e:${W.env}").then(() => 1)`); await rest();
    // No home address yet: the flagged card has no billing address in force, and its form says so.
    res.before = await page(W.card);
    await openForm("Account details"); res.formBefore = await form(); await press("Cancel");
    // Recorded in the profile.
    await go("#/settings/people"); await shown("#meForm", "the profile form");
    await ev(`(() => { const f = document.querySelector("#meForm"), t = f.querySelector("[name=home_address]"); t.value = ${J(W.home)}; t.dispatchEvent(new Event("input", { bubbles: true })); f.requestSubmit(); return 1; })()`);
    await settled(`S.me.user.home_address === ${J(W.home)} && document.querySelector("#meForm [name=home_address]").value === ${J(W.home)}`, "the profile saved and drawn again");
    res.card = await page(W.card); await shot("card");
    res.copies = { code: await copy("Copy security code"), pin: await copy("Copy PIN"), number: await copy("Copy account number") };
    res.bare = await page(W.bare);
    // Its form: the card's own text, out of use; saved as it is.
    await page(W.card); await openForm("Account details"); res.form = await form(); await shot("form");
    const tick = `#dlgBody [name=d_billing_same_as_home]`;
    await click(tick); res.unticked = await form(); await click(tick); res.ticked = await form();
    await press("Save"); await shown("#detCard", "the card, saved"); res.saved = await page(W.card);
    // The Accounts page has none of it.
    await go("#/accounts"); await shown("#detCards", "the section"); await click("#detCards > summary");
    res.overview = await ev(`({ heads: [...document.querySelectorAll("#detCards th")].map(x => x.innerText.trim()), html: document.querySelector("#view").innerHTML })`);
    // On a phone, and in each language.
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 1, mobile: true }); await resized(360);
    res.phone = await page(W.card); await shot("phone");
    await openForm("Account details"); res.phoneForm = await form(); await press("Cancel");
    res.languages = {};
    for (const lang of ["fr", "es", "pt"]) {
      await ev(`api("PUT", "/api/settings", { lang: ${J(lang)} }).then(loadBasics).then(() => 1)`); await rest(); await go("#/accounts");
      res.languages[lang] = await page(W.card);
    }
    // Someone who can only look.
    await send("Emulation.setDeviceMetricsOverride", { width: 1300, height: 1000, deviceScaleFactor: 1, mobile: false }); await resized(1300);
    await send("Network.clearBrowserCookies"); await ev(`localStorage.clear(); sessionStorage.clear(); 1`);
    await send("Page.navigate", { url: BASE + "/?again" }); await signIn(W.viewer, W.viewerPass);
    res.viewer = await page(W.card); await shot("viewer");
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
