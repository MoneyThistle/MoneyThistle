// A physical asset holds no money: the pickers and its own register in a real (headless) Chrome against a
// test server. Run by tests/test_app.py:
//   node --experimental-websocket tests/physical_asset_check.js <base> <chrome> <user> <password> <world>
// Prints one JSON object of observations; the Python test asserts on them.
const { spawn } = require("child_process");
const fs = require("fs"), path = require("path"), os = require("os");
const { failed, pageWaits, browserPage, closeBrowser } = require("./page_wait.js");
const [BASE, CHROME, USER, PASS, WORLD] = process.argv.slice(2);
const W = JSON.parse(WORLD);
const PORT = 8800 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), "mt_phys_"));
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
const click = async sel => { await ev(`document.querySelector(${J(sel)}).click(); 1`); await rest(); };
const clickBtn = async label => { await ev(`(() => { [...document.querySelectorAll("#dlgFoot button")].find(x => x.textContent.trim() === ${J(label)}).click(); return 1; })()`); await rest(); };
const set = async (sel, v) => { await ev(`(() => { const s = document.querySelector(${J(sel)}); s.value = ${J(String(v))};
  for (const k of ["input", "change"]) s.dispatchEvent(new Event(k, { bubbles: true })); return 1; })()`); await rest(); };

// Every picker for a money entry, and a physical asset's own register.
async function look(res) {
  const names = sel => ev(`[...document.querySelectorAll(${J(sel)} + " option")].map(o => o.textContent.trim())`);
  const kinds = () => ev(`document.querySelectorAll("#entry [data-k]").length`);
  const p = res.pickers = {};
  await ev(`barPick("all").then(() => goEnv(1)).then(() => 1)`);
  await go("#/accounts/" + W.chk); await shown("#e_payee", "the entry line");
  res.category = await names("#e_cat");
  await click('#entry [data-k="transfer"]');
  await settled(`document.querySelectorAll("#e_to option").length > 3`, "the transfer's accounts");
  p["entry from"] = await names("#e_from"); p["entry to"] = await names("#e_to");
  await click('#entry [data-k="payment"]');
  await ev(`moveEntryDialog(S.accounts.find(a => a.id === ${W.chk}), { id: 0, payee: "X" }, [{ amount: -100 }], () => {}); 1`);
  await dialogOpen("Move to another account"); p.move = await names("#dlgBody [name=dest]"); await clickBtn("Cancel"); await dialogShut();
  await click("#e_stub"); await dialogOpen("Paycheck"); p["paycheck into"] = await names("#dlgBody [name=account_id]"); await clickBtn("Cancel"); await dialogShut();
  await go("#/bills"); await ev(`editBill(null, "bill"); 1`); await dialogOpen("Schedule a bill");
  p["bill account"] = await names("#dlgBody [name=account_id]");
  await set("#dlgBody [name=kind]", "transfer"); await set("#dlgBody [name=account_id]", W.chk);
  p["bill from"] = await names("#dlgBody [name=account_id]"); p["bill to"] = await names("#dlgBody [name=to_account_id]");
  await clickBtn("Cancel"); await dialogShut();
  for (const [k, a, b] of [["out", "quick out"], ["in", "quick in"], ["move", "quick from", "quick to"]]) {
    await go("#/home"); await ev(`quick.kind = ${J(k)}; 1`); await go("#/quick"); await shown("#qAcct", "Quick add");
    p[a] = await names("#qAcct"); if (b) p[b] = await names("#qTo");
  }
  // The vehicle's own register.
  await go("#/accounts/" + W.car); await shown("#e_value", "the value line");
  res.form = await ev(`(() => { const e = document.querySelector("#entry"), t = s => [...e.querySelectorAll(s)];
    return { labels: t("label").map(x => x.textContent.trim()), inputs: t("input, select, textarea").map(x => x.id), buttons: t("button").map(x => x.textContent.trim()), kinds: t("[data-k]").length }; })()`);
  await click("#valBtn"); await dialogOpen("Update value"); res.dialog = await ev(`[...document.querySelectorAll("#dlgBody label")].map(x => x.textContent.trim())`);
  await clickBtn("Cancel"); await dialogShut();
  await set("#e_date", W.day); await set("#e_value", "17500");
  await click(`#reg tr[data-id="${W.val}"] td:nth-child(5)`);
  res.leave = await ev(`!!document.querySelector("#dlgAsk[open]")`);
  await ev(`document.querySelector('#dlgAsk [data-pick="keep"]').click(); 1`); await rest();
  // (what's typed is carried across a change of view that still covers the account)
  await ev(`barPick("e:1").then(() => 1)`); await shown("#e_value", "the value line in the other view");
  res.carried = await ev(`[document.querySelector("#e_date").value, document.querySelector("#e_value").value]`);
  await click("#e_save"); await settled(`document.querySelectorAll("#reg tr[data-id]").length === 2`, "the new value in the register");
  // A value entry already there.
  await click(`#reg tr[data-id="${W.val}"] td:nth-child(5)`); await shown("#e_edit", "the value entry");
  res.existing = { kinds: await kinds(), value: await ev(`document.querySelector("#e_amt").value`) };
  await click("#e_edit"); res.existing.edit = await ev(`!document.querySelector("#e_amt").disabled`);
  await click("#e_save"); await shown("#e_value", "the value line again"); res.existing.saved = true;
  // A financial asset keeps the usual entry line.
  const bond = await ev(`S.accounts.find(a => a.name === "Bond").id`);
  await go("#/accounts/" + bond); await shown("#e_payee", "the bond's entry line");
  res.financial = { kinds: await kinds(), stub: await ev(`!!document.querySelector("#e_stub")`) };
}

// Where money goes in without an entry: Balance account, moving in from a file, and connections.
async function places(res) {
  const names = sel => ev(`[...document.querySelectorAll(${J(sel)} + " option")].map(o => o.textContent.trim())`);
  const b = res.balance = {};
  await ev(`barPick("all").then(() => goEnv(1)).then(() => 1)`); await rest();   // (what Ana shares is in view too)
  for (const [k, where] of [["car", W.car], ["checking", W.chk], ["shared car", "s" + W.sharedCar], ["shared checking", "s" + W.sharedChk]]) {
    await go("#/accounts/" + where);
    await settled(`[...document.querySelectorAll("#view .toolbar h1")].some(h => h.firstChild.textContent.trim() === ${J(W.names[k])})`, "the page of " + k);
    await shown("#reg", "its register");
    b[k] = await ev(`[...document.querySelectorAll("#view .toolbar button")].some(x => x.textContent.trim() === "Balance account")`);
  }
  await click("#recon"); await dialogOpen("Balance"); b.opens = true; await clickBtn("Cancel"); await dialogShut();
  await go("#/accounts/" + W.chk); await shown("#recon", "the button on a money account");
  await ev(`migrateDialog(); 1`); await dialogOpen("Move in");
  await ev(`(() => { const t = new DataTransfer(); t.items.add(new File([${J(W.file)}], "old.csv")); const f = document.querySelector("#migFile");
    f.files = t.files; f.dispatchEvent(new Event("change")); return 1; })()`);
  await shown("[data-migto]", "what's in the file");
  res.into = await ev(`[...document.querySelectorAll("[data-migto]")].map(s => ({ chosen: s.value, names: [...s.options].map(o => o.textContent.trim()) }))`);
  await clickBtn("Cancel"); await dialogShut();
  await go("#/settings/people"); await shown("#newLink", "the connections");
  await click("#newLink"); await dialogOpen("Connect an account");
  const c = res.connect = {};
  await set("#dlgBody [name=env_id]", 1); await set("#dlgBody [name=other_env_id]", W.biz);
  c.from = await names("#dlgBody [name=account_id]"); c.to = await names("#dlgBody [name=other_account_id]");
  await clickBtn("Cancel"); await dialogShut();
  await click(`[data-approve="${W.link}"]`); await dialogOpen("Approve connection");
  c.approve = await names("#dlgBody [name=account_id]");
  await clickBtn("Cancel"); await dialogShut();
}

(async () => {
  const res = {};
  try {
    ws = new WebSocket((await browserPage(PORT)).webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);
    ws.onmessage = m => { const d = JSON.parse(m.data); pageWaits.heard(ws, d); if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    await send("Page.enable"); await send("Runtime.enable"); await watch();
    await send("Page.navigate", { url: BASE + "/" }); await signInForm();
    await ev(`(() => { const f = document.querySelector("#signForm"); f.querySelector("[name=username]").value = ${J(USER)}; f.querySelector("[name=password]").value = ${J(PASS)}; f.querySelector("button.primary").click(); return 1; })()`);
    await signedIn();
    await look(res);
    await places(res);
  } catch (e) { res.error = await failed(e); }
  res.lost_requests = pageWaits.lost();
  console.log(JSON.stringify(res));
  try { ws.close(); } catch (e) { }
  await closeBrowser(chrome, prof);
  process.exit(0);
})();
