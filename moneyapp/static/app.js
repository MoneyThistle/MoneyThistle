"use strict";
// MoneyThistle browser screens. Plain JavaScript, no outside libraries.

const S = { meta: null, cats: [], accounts: [], payees: [] };
const NEEDED_API = 7;  // matches API_VERSION in server.py
const STALE_MSG = "MoneyThistle was updated, but an older copy of its server is still running. " +
  "Restart MoneyThistle (or the Docker container) and reload this page.";
const NOT_ANSWERING = "MoneyThistle isn't answering. Restart it on the computer it runs on (close it and start it again; " +
  "with Docker: docker restart moneythistle), then reload this page.";
// Chart colors come from the theme (style.css --c1..--c12), so every theme reaches them.
const PALETTE = Array.from({ length: 12 }, (_, i) => `var(--c${i + 1})`);

// ---------- helpers ----------
class NeedSignIn extends Error { }
async function api(method, url, body, share) {
  const opt = { method, headers: { "X-HomeLedger": "1" } };
  // Money data belongs to the environment chosen at the top of the page, or, while an
  // account shared into it is open, to that account's own environment (via the share).
  const sc = share || S.shareCtx;
  if (sc) {
    opt.headers["X-HomeLedger-Env"] = String(sc.env_id);
    if (sc.share_id) opt.headers["X-HomeLedger-Share"] = String(sc.share_id);   // { env_id } alone: another of my environments
  } else if (S.env) opt.headers["X-HomeLedger-Env"] = String(S.env);
  // (which accounts shared with me directly are in view: the environment bar's choice)
  const shh = typeof barSharesHeader === "function" ? barSharesHeader() : null;
  if (shh !== null) {
    opt.headers["X-HomeLedger-Shares"] = shh;
    // (with the environment worked in and those in view: an account shared directly that's in view
    // counts even when the environment it was accepted into isn't; finding 58)
    if (S.env) opt.headers["X-HomeLedger-Anchor"] = String(S.env);
    opt.headers["X-HomeLedger-View"] = barEnvs().join(",") || "-";
  }
  if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers["Content-Type"] = "application/json"; }
  // A server that stops answering says so, instead of leaving the page on "Loading…".
  // (Only for reading: sending a big photo on a slow connection may take longer.)
  const attempt = async () => {
    let timer = null;
    if (method === "GET" && window.AbortController) {
      const ac = new AbortController(); opt.signal = ac.signal;
      timer = setTimeout(() => ac.abort(), 30000);
    }
    try { return await fetch(url, opt); } finally { clearTimeout(timer); }
  };
  const gaveUp = e => !!e && e.name === "AbortError";
  let r;
  try {
    // One lost connection doesn't fail a read: it's asked once more, at once. Never a change (the first
    // one may have arrived), and never after the 30 seconds.
    r = await attempt().catch(e => { if (method !== "GET" || gaveUp(e)) throw e; return attempt(); });
  } catch (e) {
    if (gaveUp(e)) throw new Error(NOT_ANSWERING);
    throw new Error("Can't reach MoneyThistle. Is it running, and is this device on the same network?");
  }
  let data = null;
  try { data = await r.json(); } catch (e) { data = null; }
  if (r.ok && data && typeof data === "object" && url !== "/api/meta") keepFromAnswer(data);   // never translated
  // An action that can be undone goes on this tab's Undo (see undoRecord); a deleted account takes
  // its steps with it.
  if (r.ok && method !== "GET") {
    const op = r.headers.get("X-MoneyThistle-Op"), made = r.headers.get("X-MoneyThistle-Settings");
    if (made && S.me) OWN_SETTINGS.add(`${S.me.user.id}:${made}`);
    try {
      if (op) undoRecord(op, method, url, body);
      if (method === "DELETE" && /^\/api\/accounts\/\d+/.test(url)) setTimeout(undoPurge, 0);
    } catch (e) { }
  }
  if (r.status === 401 && url !== "/api/login") throw new NeedSignIn((data && data.error) || "Please sign in");
  if (!r.ok) {
    const err = new Error((data && data.error) || ("HTTP " + r.status));
    if (data && data.field) err.field = data.field;   // the form field it's about
    throw err;
  }
  return data;
}
// The settings versions this tab's own saves made (per person). The Settings form presents the version it
// was loaded with, moved on past those: folding a section here doesn't make the form next to it stale.
// The first version another tab or window made stops it there, and the server refuses the save.
const OWN_SETTINGS = new Set();
function settingsVersion(loaded) {
  let v = +loaded || 0;
  while (OWN_SETTINGS.has(`${S.me.user.id}:${v + 1}`)) v++;
  return v;
}
function envRole() { const e = (S.me && S.me.envs || []).find(e => e.id === S.env); return e ? e.role : null; }
function canEdit() { return ["owner", "editor"].includes(envRole()); }
const GET = (u) => api("GET", u);
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
// Money: amounts are hundredths of their account's currency. `code` is a currency code
// (USD, BRL...) or anything with a .currency (an account, an entry); the main currency
// of this environment when left out. The main currency shows its short symbol ($), others
// the one that can't be mistaken for it (R$, CA$, €).
function homeCur() { return (S.money && S.money.home) || "USD"; }
const fmtCache = {};
function moneyFormat(code) {
  const key = LOCALE + "|" + code;
  if (!fmtCache[key]) {
    try {
      fmtCache[key] = new Intl.NumberFormat(LOCALE, { style: "currency", currency: code,
        currencyDisplay: code === homeCur() ? "narrowSymbol" : "symbol" });
    } catch (e) { fmtCache[key] = new Intl.NumberFormat(LOCALE, { style: "currency", currency: code }); }
  }
  return fmtCache[key];
}
function fmt(c, plain, code) {
  if (code && typeof code === "object") code = code.currency;
  code = code || homeCur();
  const n = (c || 0) / 100;
  let t = moneyFormat(code).format(n);
  // Someone's own symbol for the main currency (Settings, older choice) still applies.
  if (code === homeCur() && S.ui && S.ui.currency) t = (n < 0 ? "-" : "") + S.ui.currency + moneyFormat(code).formatToParts(Math.abs(n))
    .filter(p => p.type !== "currency" && p.type !== "literal").map(p => p.value).join("");
  if (plain) return t;
  return `<span class="${n < 0 ? "neg" : ""}">${t}</span>`;
}
// Money moving between accounts in two currencies: ask what arrived. The rate used last time
// for this pair (or the rough rate) fills it in as a guess. Resolves to the amount typed, or
// null when cancelled.
function lastRate(from, to) {
  try { const r = JSON.parse(localStorage.getItem("hl-rate-" + from + "-" + to) || "null"); return r > 0 ? r : null; } catch (e) { return null; }
}
function keepRate(from, to, sent, got) {
  const s = Math.abs(sent), g = Math.abs(parseAmount(got) * 100);
  if (s > 0 && g > 0) try { localStorage.setItem("hl-rate-" + from + "-" + to, String(g / s)); } catch (e) { }
}
function guessReceived(fromCur, toCur, cents) {
  let r = lastRate(fromCur, toCur);
  if (!r && S.money) {
    const rate = c => c === homeCur() ? 1 : parseFloat((S.money.rates || {})[c] || "0");
    if (rate(fromCur) && rate(toCur)) r = rate(fromCur) / rate(toCur);
  }
  return r ? dollars(Math.round(Math.abs(cents) * r)) : "";
}
function askReceived(from, to, cents) {
  return new Promise(resolve => {
    let answered = false;
    const p = dialog(tr("Two currencies"), `<p>${esc(from.name)} (${from.currency}) → ${esc(to.name)} (${to.currency})</p>
      <div class="form"><div><label>${esc(tr("Sent"))}</label><input class="num" disabled value="${esc(fmt(cents, true, from))}"></div>
      <div><label class="req">${esc(tr("Amount received"))} (${to.currency})</label><input name="received" class="num" placeholder="0.00" value="${guessReceived(from.currency, to.currency, cents)}"></div></div>
      <p class="small muted">${esc(tr("Check the amount that actually arrived: it's used as it is, with no exchange rate looked up."))}</p>`,
      [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async root => {
        const v = q("[name=received]", root).value;
        if (!(parseAmount(v) > 0)) { const e = new Error(tr("Enter the amount received")); e.field = "received"; throw e; }
        keepRate(from.currency, to.currency, cents, v);
        answered = true; resolve(v);
      } }]);
    Promise.resolve(p).then(() => { if (!answered) resolve(null); });
  });
}
// Lists show now, registers show everything (Mike's ruling): an account in a list shows its
// balance as of today (entries dated later, a bill entered ahead, don't count yet); its register
// keeps every entry, any date.
const nowBal = a => (a.balance_today != null ? a.balance_today : a.balance) || 0;
// Accounts' total in the main currency, the way net worth counts it (Store.totals): other
// currencies at their rough rate (then marked ≈), left out without one.
function homeTotal(list, get) {
  let sum = 0, approx = false;
  for (const a of list) {
    const c = a.currency || homeCur(), v = get(a) || 0;
    if (c === homeCur()) { sum += v; continue; }
    const r = parseFloat(((S.money && S.money.rates) || {})[c] || "0");
    if (r) { sum += Math.round(v * r); approx = true; }
  }
  return `${approx ? "≈ " : ""}${fmt(sum)}`;
}
// A list of accounts' total, one amount per currency ("$1,200.00 · R$ 3.400,00").
function sumByCur(list) {
  const by = {};
  for (const a of list) { const c = a.currency || homeCur(); by[c] = (by[c] || 0) + nowBal(a); }
  const codes = Object.keys(by).sort((x, y) => (x !== homeCur()) - (y !== homeCur()) || x.localeCompare(y));
  if (!codes.length) return fmt(0);
  return codes.map(c => fmt(by[c], false, c)).join(" · ");
}
// Net worth: in the main currency; with other currencies, each one's own total too, and the
// combined figure marked approximate (rough rates) or saying which have no rate yet. Like the
// account list above it, it's as of today (Home says so once, under its title).
function netWorthHtml(d) {
  const m = d.money;
  const plain = `<div class="networth"><span>Net worth</span><span class="num">${fmt(d.net_worth)}</span></div>
      <div class="small muted" style="margin-top:4px;display:flex;justify-content:space-between"><span>Assets ${fmt(d.assets, true)}</span><span>Debts ${fmt(-d.debts, true)}</span></div>`;
  if (!m || m.currencies.length < 2) return plain;
  const rows = m.currencies.map(c => `<div class="acctrow small"><span>${esc(curName(c.currency))}</span><span class="num">${fmt(c.net_worth, false, c.currency)}</span></div>`).join("");
  const note = m.left_out.length
    ? `<a href="#/settings/look" class="small">${esc(tr("Not counted (no rough rate yet):"))} ${m.left_out.map(esc).join(", ")}</a>`
    : `<span class="small muted">${esc(tr("Approximate: other currencies at your rough rates"))}</span>`;
  return `<div class="networth"><span><span>Net worth</span>${m.approximate ? " ≈" : ""}</span><span class="num">${fmt(d.net_worth)}</span></div>
      <div style="margin-top:4px">${note}</div>
      <div class="small muted" style="margin-top:4px;display:flex;justify-content:space-between"><span>Assets ${fmt(d.assets, true)}</span><span>Debts ${fmt(-d.debts, true)}</span></div>
      <details class="cur-split" open style="margin-top:6px"><summary class="small">${esc(tr("By currency"))}</summary>${rows}</details>`;
}
// A currency's name in the person's language ("Brazilian real"), and its code.
function curName(code) {
  try { return new Intl.DisplayNames([LOCALE], { type: "currency" }).of(code); } catch (e) { return code; }
}
function curOptions(selected) {
  const codes = (S.money && S.money.codes) || ["USD"];
  return codes.map(c => `<option value="${c}" ${c === selected ? "selected" : ""}>${esc(curName(c))} (${c})</option>`).join("");
}
// The other side of a transfer, when it's in another currency: "R$ 1.080,00 arrived".
function otherSide(t) {
  if (!t.transfer_currency || !t.currency || t.transfer_currency === t.currency || t.transfer_amount == null) return "";
  return ` <span class="pill" title="${esc(tr("The other account is in another currency"))}">${fmt(Math.abs(t.transfer_amount), true, t.transfer_currency)} ${t.amount < 0 ? tr("arrived") : tr("left")}</span>`;
}
function dollars(c) { return ((c || 0) / 100).toFixed(2); }
// Dates are not times (rule 127): what counts as today follows the install's clock (its offset
// from UTC, from the server), the same for everyone whatever zone they view times in.
function todayISO() {
  const d = new Date();
  const off = S && S.me && typeof S.me.install_offset === "number" ? S.me.install_offset : -d.getTimezoneOffset();
  return new Date(d.getTime() + off * 60000).toISOString().slice(0, 10);
}
// Times (rule 127): stored in UTC, shown in this person's timezone with the zone named.
function tzOk(z) { try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch (e) { return false; } }
function browserTZ() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } }
function userTZ() {
  const want = (S && S.ui && S.ui.timezone) || (S && S.me && S.me.timezone_default) || "";
  return want && tzOk(want) ? want : browserTZ();
}
function utcDate(stamp) {
  if (!stamp) return null;
  const s = String(stamp).replace(" ", "T");
  const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(s) ? s : s + "Z");
  return isNaN(d) ? null : d;
}
function niceTime(stamp, opts) {
  const d = utcDate(stamp);
  if (!d) return "";
  const o = Object.assign({ year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, opts || {},
    { timeZone: userTZ(), timeZoneName: "short" });
  try { return d.toLocaleString(typeof LOCALE === "string" ? LOCALE : undefined, o); }
  catch (e) { return d.toISOString().replace("T", " ").slice(0, 16) + " UTC"; }
}
// The timezones a person can pick (the browser's list), with a first "default" option.
function tzOptions(cur, firstLabel) {
  let zones = [];
  try { zones = Intl.supportedValuesOf("timeZone"); } catch (e) { zones = []; }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  if (cur && !zones.includes(cur)) zones = [cur, ...zones];
  return `<option value="" ${cur ? "" : "selected"}>${esc(firstLabel)}</option>` +
    zones.map(z => `<option value="${esc(z)}" ${z === cur ? "selected" : ""}>${esc(z.replace(/_/g, " "))}</option>`).join("");
}
// The day a stored time fell on, in this person's timezone (YYYY-MM-DD).
function userDay(stamp) {
  const d = utcDate(stamp);
  if (!d) return "";
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: userTZ(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d); }
  catch (e) { return d.toISOString().slice(0, 10); }
}
// ---------- end of the time helpers
function niceDate(iso) {
  if (!iso) return "";
  const style = (S.ui && S.ui.date_style) || "system";
  if (style === "iso") return iso;
  const d = new Date(iso + "T00:00:00");
  const [y, m, day] = iso.split("-");
  if (style === "eu") return `${day}.${m}.${y}`;
  if (style === "uk") return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  if (style === "us") return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return d.toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" });
}

// ---------- theme ----------
const ACCENTS = [["Blue", "#1c4b8a"], ["Teal", "#1f8a8a"], ["Green", "#2e7d4f"], ["Purple", "#6b4fa3"],
  ["Rose", "#b03a6b"], ["Red", "#b23a2e"], ["Orange", "#c46a1a"], ["Slate", "#475569"]];
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function mix(a, b, t) { const x = hexToRgb(a), y = hexToRgb(b); return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join(""); }
// The themes in Settings → Look ("auto" follows the device between light and dark).
const THEMES = ["light", "dark", "contrast", "cb-light", "cb-dark"];
function luminance(hex) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrastRatio(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
function readable(color, backs, toward, target) {
  for (let t = 0; t <= 1; t += 0.05) {
    const c = mix(color, toward, t);
    if (backs.every(b => contrastRatio(c, b) >= (target || 4.6))) return c;
  }
  return toward;
}
function applyTheme(ui) {
  ui = ui || {};
  const mode = ui.theme === "auto" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : (THEMES.includes(ui.theme) ? ui.theme : "light");
  const accent = /^#[0-9a-f]{6}$/i.test(ui.accent || "") ? ui.accent : "#1c4b8a";
  const root = document.documentElement;
  root.dataset.theme = mode;
  const dark = mode === "dark" || mode === "cb-dark";
  const vars = {
    "--accent": dark ? mix(accent, "#ffffff", 0.15) : accent,
    "--navy": mix(accent, "#000000", dark ? 0.45 : 0.35),
    "--heading": dark ? mix(accent, "#ffffff", 0.55) : mix(accent, "#000000", 0.35),
    "--sel": dark ? mix(accent, "#18222f", 0.7) : mix(accent, "#ffffff", 0.87),
    "--focus": mix(accent, dark ? "#18222f" : "#ffffff", 0.5),
  };
  // Text in the accent color (links, pills, marks): mixed toward white (dark) or black (light)
  // until it reads at 4.5:1 or more on the card, the page and a selected row.
  vars["--link"] = readable(vars["--accent"], [dark ? "#18222f" : "#ffffff", dark ? "#0f1621" : "#eef2f7", vars["--sel"]], dark ? "#ffffff" : "#000000");
  if (mode === "contrast") Object.assign(vars, { "--accent": mix(accent, "#000000", 0.35), "--link": readable(mix(accent, "#000000", 0.4), ["#ffffff", "#e8eef7"], "#000000", 7),
    "--navy": "#000000", "--heading": "#000000", "--sel": "#e8eef7", "--focus": "#000000" });
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = vars["--navy"];
  try { localStorage.setItem("hl-ui", JSON.stringify({ theme: ui.theme, accent })); } catch (e) { }
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (S.ui && S.ui.theme === "auto") applyTheme(S.ui); });
function monthName(ym) { const d = new Date(ym + "-01T00:00:00"); return d.toLocaleDateString(LOCALE, { month: "long", year: "numeric" }); }
function shortMonth(ym) { const d = new Date(ym + "-01T00:00:00"); return d.toLocaleDateString(LOCALE, { month: "short" }); }
function toast(msg, err) {
  const t = document.getElementById("toast");
  // While a dialog is open, the message goes inside it: anything else sits behind it.
  const d = document.getElementById("dlg");
  const home = d && d.open ? d : document.body;
  if (t.parentElement !== home) home.appendChild(t);
  t.textContent = msg; t.className = "show" + (err ? " err" : "");
  clearTimeout(t._h); t._h = setTimeout(() => t.className = "", err ? 4500 : 2200);
}
// ---------- Simple or Everything (each person's choice) and "More options" folds ----------
// Simple folds extras away (and hides a few features most people never need); Everything
// shows it all. Each fold remembers, for each person, whether they opened or closed it.
function simpleMode() { return !S.ui || S.ui.detail !== "full"; }
function foldOpen(key) {
  const f = (S.ui && S.ui.folds) || {};
  return Object.prototype.hasOwnProperty.call(f, key) ? !!f[key] : !simpleMode();
}
function moreFold(key, inner, filled, label) {
  return `<details class="more-fold" data-fold="${key}" ${foldOpen(key) ? "open" : ""}>
    <summary>${esc(label || "More options")}${filled ? ' <span class="fold-hint" title="Something in here is filled in">● filled in</span>' : ""}</summary>
    <div class="more-body">${inner}</div></details>`;
}
let foldPending = {}, foldTimer = null;
function rememberFold(key, open) {
  if (!S.ui || foldOpen(key) === open) return;
  S.ui.folds = Object.assign({}, S.ui.folds, { [key]: open });
  foldPending[key] = open;
  clearTimeout(foldTimer);
  foldTimer = setTimeout(() => { const f = foldPending; foldPending = {}; api("PUT", "/api/settings", { folds: f }).catch(() => {}); }, 500);
}
// ---------- direction is chosen, never signed (Package I, findings 47/49) ----------
// Every amount box takes a value only: digits and the decimal mark (a point, or the comma that
// is one in French, Spanish and Portuguese). A typed sign or other symbol doesn't register;
// pasted text is stripped to the same, so a figure copied from a statement or a bank page still
// works. The direction comes from the kind (Withdrawal or Deposit, bill or deposit, a transfer's
// way) or an explicit choice (the statement's "in my favor"), never from a sign. Two figures
// stated as the bank shows them, not entries, keep their sign (data-signed): an account's
// opening balance and a statement's ending balance when balancing.
const AMOUNT_SEL = "input.num:not([data-signed]):not([type=checkbox]):not([type=date]), input[inputmode=decimal]:not([data-signed])";
const amountClean = s => String(s == null ? "" : s).replace(/[^\d.,]/g, "");
const isAmountField = el => !!(el && el.matches && el.matches(AMOUNT_SEL) && !el.readOnly && !el.disabled);
document.addEventListener("beforeinput", e => {
  if (!isAmountField(e.target) || e.data == null) return;
  if (/^insert(Text|CompositionText|ReplacementText)$/.test(e.inputType) && /[^\d.,]/.test(e.data)) e.preventDefault();
}, true);
document.addEventListener("paste", e => {
  const el = e.target;
  if (!isAmountField(el)) return;
  const text = amountClean((e.clipboardData || window.clipboardData || { getData: () => "" }).getData("text"));
  e.preventDefault();
  try { el.setRangeText(text, el.selectionStart, el.selectionEnd, "end"); } catch (_) { el.value = amountClean(el.value + text); }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, true);
// (anything that still gets in, dropped or filled in: cleaned before anything else reads it)
document.addEventListener("input", e => {
  const el = e.target;
  if (!isAmountField(el)) return;
  const c = amountClean(el.value);
  if (c === el.value) return;
  let at = null;
  try { at = el.selectionStart; } catch (_) { /* (number boxes have no caret) */ }
  el.value = c;
  if (at != null) try { const p = Math.max(0, at - 1); el.setSelectionRange(p, p); } catch (_) { /* fine */ }
}, true);
// (toggle doesn't bubble: caught on its way down.)
document.addEventListener("toggle", e => {
  const d = e.target;
  // (data-auto: opened by the page itself, e.g. a paystub with several lines; not a choice)
  if (d && d.matches && d.matches("details.more-fold[data-fold]") && !d.dataset.auto) rememberFold(d.dataset.fold, d.open);
}, true);

// Where a page draws: the main area, or (inside Settings) the space under its sub-tabs.
function view() { return (S.viewTarget && S.viewTarget.isConnected && S.viewTarget) || document.getElementById("view"); }
function q(sel, root) { return (root || document).querySelector(sel); }
function qa(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

// ---------- the newest load wins ----------
// Answers can come back out of order: a page asked for earlier may be ready after the one asked for
// since (another view in the bar, another page). It must never be drawn over the newer one. Each page
// takes a turn before it asks for anything and looks again after every wait: not its turn any more, it
// stops there. `page` counts what render() was asked for, `draw` each page's own drawing.
const LOADS = { page: 0, draw: 0, basics: 0, bar: 0, now: null };
// tab, id: where this page belongs. (A save that ends once the person has gone elsewhere draws nothing.)
function drawing(tab, id) {
  const page = LOADS.page, draw = ++LOADS.draw;
  const here = () => {
    const [t, i] = (location.hash || "#/home").slice(2).split("/");
    if (!tab) return true;
    if (tab === "home") return !["accounts", "bills", "budget", "reports", "files", "tools", "settings", "quick", "history", "help", "reset"].includes(t);
    return t === tab && (id === undefined || String(tab === "settings" ? S.settingsSub : i || "") === String(id));
  };
  return () => page === LOADS.page && draw === LOADS.draw && here();
}
// The person's settings (S.ui), and whose they are. Every place that takes them from the server goes through
// setUi; a save passes myId() ahead of its request, so it's read before the answer is waited for.
let UI_OWNER = null;
const myId = () => S.me && S.me.user.id;
const isSettings = ui => !!ui && typeof ui === "object" && !Array.isArray(ui);
function setUi(owner, ui) { S.ui = ui; if (isSettings(ui)) UI_OWNER = owner; }
// The settings a page load got, for the person it found signed in. When they didn't arrive, or can't be read,
// the ones here stay, if they're this person's; otherwise the page starts from the defaults.
function loadedUi(owner, ui) {
  if (isSettings(ui)) return setUi(owner, ui);
  if (isSettings(S.ui) && S.me && UI_OWNER === myId()) return;
  setUi(owner, { theme: "light", accent: "#1c4b8a", currency: "", date_style: "system", due_days: 14 });
}
// What every page starts from (who, what's in view, the accounts...): the same, the newest load counts,
// and an older one still under way waits for it instead of putting back what it was told earlier.
async function loadBasics() {
  const n = ++LOADS.basics, latest = () => n === LOADS.basics;
  const p = LOADS.now = loadBasicsNow(latest);
  await p;
  if (!latest()) await LOADS.now;
}
async function loadBasicsNow(latest) {
  const meta = await GET("/api/meta");
  if (!latest()) return;
  S.meta = meta;
  if (q("#aboutVer") && S.meta.version) q("#aboutVer").textContent = " " + S.meta.version;
  S.stale = !S.meta.api_version || S.meta.api_version < NEEDED_API;
  // The screens were updated since this page opened: it's still running the old ones.
  if (!S.pageUi) S.pageUi = S.meta.ui_build;
  S.pageOld = !!(S.meta.ui_build && S.pageUi && S.meta.ui_build !== S.pageUi);
  if (S.meta.needs_setup) throw new NeedSignIn("setup");
  if (S.meta.signed_in === false) throw new NeedSignIn("Please sign in");
  const me = await GET("/api/me");
  if (!latest()) return;
  S.me = me;
  // What's in view (the environment bar), then the environment worked in: one of those in view (the
  // one used last here, if it is), or one opened from a link to something in another (going
  // somewhere never changes what's in view). With only shared accounts in view: where they arrive.
  const ids = S.me.envs.map(e => e.id);
  const saved = +localStorage.getItem("hl-env");
  // The defaults follow the browser tab (Mike's ruling, 2026-12-11): this tab keeps its own selection;
  // a new tab starts on the favorite, else on the person's remembered selection.
  const own = barTabSel();
  const asked = LOADS.bar, bar = await GET("/api/envbar" + (own ? "?sel=" + encodeURIComponent(own) : "")).catch(() => null);
  if (!latest()) return;
  if (asked === LOADS.bar) barSet(bar);   // (changed in the bar meanwhile: that answer is the newer one)
  if (S.bar && !S.bar.state.init)   // (the upgrade: the environment in use here, selected and starred)
    barSet(await api("PUT", "/api/envbar", { op: "init", env: ids.includes(S.env) ? S.env : (ids.includes(saved) ? saved : ids[0]) }).catch(() => S.bar));
  if (!latest()) return;
  if (S.bar && !own) {   // (a new tab)
    const start = S.bar.state.fav || S.bar.remembered, asked = LOADS.bar;
    if (start && start !== S.bar.resolved.sel) {
      const r = await GET("/api/envbar?sel=" + encodeURIComponent(start)).catch(() => S.bar);
      if (!latest()) return;
      if (asked === LOADS.bar) barSet(r);
    }
  }
  tabsApply((S.bar && S.bar.tabs) || S.tabs);   // (each strip's starred default)
  let vis = barEnvs().filter(id => ids.includes(id));
  if (S.bar && !vis.length) vis = barShareList().filter(s => barRes().shares.includes(s.share_id)).map(s => s.env_b).filter(id => ids.includes(id));
  const keep = id => ids.includes(id) && (!vis.length || vis.includes(id) || id === S.navEnv);
  S.env = keep(S.env) ? S.env : (vis.includes(saved) ? saved : (vis[0] || (ids.includes(saved) ? saved : ids[0]) || null));
  const ui = GET("/api/settings").catch(() => null);   // (null: none arrived; see loadedUi)
  if (S.env) {
    const got = await Promise.all([GET("/api/categories"), GET(S.shareCtx && S.shareCtx.forBills ? "/api/accounts?scope=bills" : "/api/accounts"), GET("/api/payees"), ui,
      GET("/api/money").catch(() => ({ home: "USD", rates: {}, codes: ["USD"] }))]);
    if (!latest()) return;
    let u;
    [S.cats, S.accounts, S.payees, u, S.money] = got;
    loadedUi(me.user.id, u);
    S.accounts = apartCards(S.accounts);
  } else {
    const u = await ui;
    if (!latest()) return;
    S.cats = []; S.accounts = []; S.detailCards = []; S.payees = []; loadedUi(me.user.id, u); S.money = { home: "USD", rates: {}, codes: ["USD"] };
  }
  // Names people gave things stay as they are in every language.
  keepAsTyped([...(S.me.envs || []).map(e => e.name), ...barShareList().flatMap(s => [s.name, s.shared_by]), ...barViews().map(v => v.name),
    S.me.user.display_name, S.me.user.username,
    ...S.accounts.concat(S.detailCards).map(a => a.name), ...S.cats.flatMap(c => [c.name, c.full_name]), ...S.payees.map(p => p.name)]);
  i18nCategories(S.cats, [...(S.me.envs || []).map(e => e.name), S.me.user.display_name, S.me.user.username,
    ...S.accounts.concat(S.detailCards).map(a => a.name), ...S.payees.map(p => p.name)]);
  await setLang(S.ui.lang);
  if (!latest()) return;
  applyTheme(S.ui);
  drawTopBar();
  sampleBar();
  showAddresses();
}

// Cards kept as details only (Mike's rulings, 2026-12-28) stand apart from the accounts: no list, total
// or picker has them (S.accounts), only the few places that ask for them (S.detailCards).
function apartCards(list) {
  S.detailCards = list.filter(a => a.details_only);
  return list.filter(a => !a.details_only);
}
const accountHere = id => S.accounts.concat(S.detailCards || []).find(a => a.id == id);

// ---------- Start fresh ----------
// While an environment holds the made-up sample data, a bar on every page says so and offers to
// start fresh. Settings > Your data can start any environment fresh (its name typed to confirm).
function curEnv() { return ((S.me && S.me.envs) || []).find(e => e.id === S.env) || {}; }
function sampleBar() {
  const old = document.getElementById("sampleBar");
  if (old) old.remove();
  const env = curEnv();
  if (!env.sample_data) return;
  const bar = document.createElement("div");
  bar.id = "sampleBar"; bar.className = "samplebar noprint";
  bar.innerHTML = `<span>You're exploring sample data: made-up accounts and entries.</span>
    ${envRole() === "owner" ? `<button type="button" class="primary small" id="sampleFresh">Start fresh with my own money</button>`
      : `<span class="small">An owner of this environment can start it fresh.</span>`}`;
  document.getElementById("view").before(bar);
  if (q("#sampleFresh")) q("#sampleFresh").onclick = () => startFresh();
}
async function startFresh() {
  S.me = await GET("/api/me");   // (as it is now: something may have been added since the page loaded)
  const env = curEnv();
  let done;
  if (env.sample_data && !env.sample_changed) {   // (sample data someone added to is reset like any environment)
    done = await dialog("Start fresh", `<p>The sample data goes, and this environment is ready for your own accounts, as on the
      first day. Your sign-in and settings stay.</p>`,
      [{ label: "Cancel", value: false }, { label: "Start fresh", cls: "primary", action: async () => { await api("POST", `/api/envs/${env.id}/start-fresh`, {}); return true; } }]);
  } else {
    done = await dialog("Start fresh", `<p>This clears this environment back to a new start: every account, entry, scheduled
      item, budget amount, receipt and change to its categories. People, sign-ins, backup settings and your other environments
      stay as they are.</p>
      <p class="small muted"><span>A copy of what's there now is kept in MoneyThistle's data folder.</span>
        ${S.me.user.is_admin ? "<span>To be safe, make a backup first (Settings, Backups).</span>" : ""}</p>
      <div class="form"><div class="wide"><label class="req">Type the environment's name to confirm</label>
        <input name="confirm" autocomplete="off" spellcheck="false" placeholder="${esc(env.name)}"></div></div>`,
      [{ label: "Cancel", value: false }, { label: "Start fresh", cls: "danger", action: async root => {
        await api("POST", `/api/envs/${env.id}/start-fresh`, { confirm: q("[name=confirm]", root).value }); return true; } }]);
  }
  if (!done) return;
  toast("Started fresh");
  await loadBasics();
  location.hash = "#/home";
  render();
}

// ---------- the coffee cup: donations, never asked for ----------
// A small cup in the top bar and one quiet line at the bottom of the page (a different one
// each day), both a plain link to the maker's Buy Me a Coffee page: nothing is loaded from
// there unless someone clicks. Each person can hide them (Settings › Look); an administrator
// can hide them for everyone.
const COFFEE_URL = "https://buymeacoffee.com/itsmnlop";
const COFFEE_LINES = [
  "MoneyThistle is free and open source. If it helps, you can buy me a coffee.",
  "One less subscription to track in here. MoneyThistle is free, and a coffee is entirely optional.",
  "Built in my spare time and given away. If it earns its keep, a coffee is welcome.",
  "If MoneyThistle saves you a spreadsheet headache, consider buying me a coffee.",
  "MoneyThistle costs nothing to use. Coffee donations just help pay for the time that goes into it.",
  "For the record, I drink tea. Buy Me a Coffee is just what the service is called, and it still helps.",
  "No ads, no subscription, nothing about you sold. If that's worth a coffee, here's the jar.",
  "Your money stays on your computer. A coffee is the only thing that leaves, and only if you want.",
  "Balanced the books this month? A coffee is a fine way to celebrate. Entirely optional.",
  "Made by one person who also forgets to record receipts. Coffee welcome, never expected.",
];
const CUP_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c-.6.8-.6 1.7 0 2.5M12 3.5c-.6.8-.6 1.7 0 2.5"/></svg>`;
// The shortest new password here (card 18): an administrator's choice, else 12.
function pwMin() {
  return (S.me && S.me.password_rules && S.me.password_rules.min_length) || (S.meta && S.meta.password_min) || 12;
}
function showCoffee() { return !!(S.me && !S.me.coffee_off && !(S.ui && S.ui.coffee === false)); }
function coffeeLine() {
  const d = new Date(), day = Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);   // (a new one each local day)
  return COFFEE_LINES[day % COFFEE_LINES.length];
}
function drawCoffeeNote() {
  const el = q("#coffeeNote");
  if (!el) return;
  el.hidden = !showCoffee();
  el.innerHTML = el.hidden ? "" : `<a href="${COFFEE_URL}" target="_blank" rel="noopener noreferrer" title="Buy me a coffee (optional)">${CUP_ICON}<span>${esc(coffeeLine())}</span></a>`;
}

// Top bar: which environment, who is signed in.
function drawTopBar() {
  const bar = q("#envbar");
  drawCoffeeNote();
  drawMenuActions();
  if (!bar || !S.me) return;
  const role = envRole();
  // The environment picker: hidden in Simple while there's only one environment. The coffee
  // cup before it is the first thing to go when the bar gets narrow.
  bar.innerHTML = `${showCoffee() ? `<a class="coffee" href="${COFFEE_URL}" target="_blank" rel="noopener noreferrer" title="Buy me a coffee (optional)" aria-label="Buy me a coffee (optional)">${CUP_ICON}</a>` : ""}${barTotal() > 1 || (S.me.envs.length && !simpleMode()) ? envMenu() : ""}
    ${role === "viewer" ? '<span class="pill">view only</span>' : ""}
    <span id="undoSlot"></span>
    <span class="who">${esc(S.me.user.display_name || S.me.user.username)}</span>
    ${S.me.approvals_waiting ? `<a href="#/settings/people" class="pill amber" title="Connection requests waiting for you">${S.me.approvals_waiting} to approve</a>` : ""}
    <button class="small" id="signOut">Sign out</button>
    ${canShutDown() ? `<button class="small" id="shutDown" title="Shut down MoneyThistle on this computer (it saves and backs up first)" aria-label="Shut down MoneyThistle">⏻ Shut down</button>` : ""}`;
  if (q("#shutDown")) q("#shutDown").onclick = shutDownApp;

  layoutHeader();
  barPlace();
  setTimeout(refreshUndo, 0);
  q("#signOut").onclick = signOutNow;
}
const canShutDown = () => !!(S.me && S.me.user.is_admin && S.meta && S.meta.can_shutdown);
async function signOutNow() {
  if (!await entryLeave()) return;
  undoClearAll(); await api("POST", "/api/logout"); S.me = null; S.env = null; S.bar = null; drawCoffeeNote(); drawMenuActions();
  // (this tab's memory of where it was goes with the sign-in: the navigation memory, each strip's last
  // tab, the bar's selection and what was typed in Tools; the next sign-in here starts from the defaults,
  // like a new tab)
  try { Object.keys(sessionStorage).filter(k => /^mt-(nav|tabs|bar|tool)-/.test(k)).forEach(k => sessionStorage.removeItem(k)); } catch (e) { }
  location.hash = "#/home"; renderSignIn(false);
}
// Narrow screens (the Menu button showing: header.top has "menu", the one condition both use): Sign out
// and Shut down move from the bar into the menu, after the tabs and set apart from them (actions, not
// places), running the very same flows. Wider, the bar has them and the menu doesn't (style.css).
function drawMenuActions() {
  const nav = q("nav.tabs");
  if (!nav) return;
  let box = q("#menuActions", nav);
  if (!S.me) { if (box) box.remove(); return; }
  if (!box) { box = document.createElement("div"); box.id = "menuActions"; box.className = "menu-actions"; nav.appendChild(box); }
  box.innerHTML = `<button type="button" id="menuSignOut">Sign out</button>${canShutDown()
    ? `<button type="button" id="menuShutDown" title="Shut down MoneyThistle on this computer (it saves and backs up first)" aria-label="Shut down MoneyThistle">⏻ Shut down</button>` : ""}`;
  const close = () => { q("header.top").classList.remove("open"); q("#menuBtn").setAttribute("aria-expanded", "false"); };
  q("#menuSignOut", box).onclick = () => { close(); signOutNow(); };
  if (q("#menuShutDown", box)) q("#menuShutDown", box).onclick = () => { close(); shutDownApp(); };
}

// ---------- the environment dropdown names whose environment it is (Package G) ----------
// An environment the person doesn't own shows its owner alongside its name ("Personal (Mike's)");
// one they own, alone or with others, shows its plain name. Their own come first, then the shared
// ones. Ownership decides, not the role: a viewer or editor gets the label, a co-owner doesn't.
function envOwnerNames(e, uid) {
  return (e.members || []).filter(m => m.role === "owner" && m.id !== uid).map(m => m.display_name || m.username);
}
function envLabel(e, uid, lang) {
  if (e.role === "owner") return e.name;
  const who = envOwnerNames(e, uid);
  if (!who.length) return e.name;
  const names = who.length > 1 ? who.slice(0, -1).join(", ") + " & " + who[who.length - 1] : who[0];
  const fmtOwner = { fr: n => `de ${n}`, es: n => `de ${n}`, pt: n => `de ${n}` }[lang] || (n => `${n}'s`);
  return `${e.name} (${fmtOwner(names)})`;
}
// Within each group, the person's own order (Mike's ruling, 2026-12-10; kept with the environment bar's
// state); one not in it (new, or newly shared) goes after the ordered ones, in creation order.
function envOrder(envs, order) {
  const ord = order || (typeof S !== "undefined" && S.bar && S.bar.state && S.bar.state.eorder) || [];
  const rank = e => { const i = ord.indexOf(e.id); return i < 0 ? Infinity : i; };
  return [...envs].sort((a, b) => ((a.role === "owner" ? 0 : 1) - (b.role === "owner" ? 0 : 1))
    || (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));   // (stable: id order within)
}
// ---------- end of the environment dropdown rules ----------
// ---------- the environment bar: what's in view (Mike's rulings, 2026-12-10; Space idea 16) ----------
// The bar selects what's visible, exactly one thing at a time: one environment (all its accounts),
// one account shared directly with you, or a view: several of them together, or All (everything you
// have, now and later). Pages show what's visible; changes still happen in each item's own
// environment (S.env, the one worked in: one of those in view whenever there is one). Choosing an
// entry selects it alone; a view selected (not All) shows ticks beside the entries, which change
// that view as they're ticked. Views also get a menu of their own: right-click or a long press.
const BAR = { open: false, newing: false, renaming: null, reorder: null, ctx: null, err: "" };
function barRes() { return (S.bar && S.bar.resolved) || null; }
function barEnvs() { const r = barRes(); return r ? r.envs : (S.env ? [S.env] : []); }
function barShareOnly() { const r = barRes(); return !!(r && !r.envs.length && r.shares.length); }
function barSharesHeader() { const r = barRes(); return r ? (r.shares.join(",") || "-") : null; }
// (in the person's own order; one shared since goes after the ordered ones until moved)
function barShareList() {
  const list = (S.bar && S.bar.shares) || [], ord = (S.bar && S.bar.state.sorder) || [];
  const rank = s => { const i = ord.indexOf(s.share_id); return i < 0 ? Infinity : i; };
  return [...list].sort((a, b) => rank(a) === rank(b) ? 0 : rank(a) - rank(b));
}
function barTotal() { return ((S.me && S.me.envs) || []).length + barShareList().length; }
function barViews() { return (S.bar && S.bar.state.views) || []; }
function barViewSel() { const s = S.bar && S.bar.state.sel; return s && s.startsWith("v:") ? barViews().find(v => "v:" + v.id === s) || null : null; }
function barLang() { return typeof LANG === "string" ? LANG : "en"; }
// (the name the bar's button shows for the selection)
function barName(key) {
  if (key === "all") return tr("All");
  const id = key.slice(2);
  if (key[0] === "v") return (barViews().find(v => v.id === id) || {}).name || "";
  if (key[0] === "e") { const e = S.me.envs.find(x => x.id === +id); return e ? envLabel(e, S.me.user.id, barLang()) : ""; }
  return (barShareList().find(x => x.share_id === +id) || {}).name || "";
}
// Views that can move: every one but the starred one (it stays first).
function barMovable() { const fav = S.bar.state.fav; return barViews().filter(v => fav !== "v:" + v.id); }
// Reorder mode (Mike's ruling, 2026-12-10: anything orders within its logical group): views, the
// person's own environments, environments shared with them, and accounts shared with them each move
// only among themselves; the starred one stays first in its line and doesn't move.
function barEnvGroups() {
  const envs = envOrder(S.me.envs);
  return [envs.filter(e => e.role === "owner"), envs.filter(e => e.role !== "owner")];
}
function barGroups() {
  const fav = S.bar.state.fav, [own, other] = barEnvGroups(), not = k => k !== fav;
  return { v: barMovable().map(v => "v:" + v.id), eo: own.map(e => "e:" + e.id).filter(not), es: other.map(e => "e:" + e.id).filter(not),
    s: barShareList().map(s => "s:" + s.share_id).filter(not) };
}
function barCanReorder() { return Object.values(barGroups()).some(g => g.length > 1); }
function barStartReorder() {
  if (!barCanReorder()) return;
  BAR.ctx = null; BAR.renaming = null; BAR.newing = false; BAR.err = "";
  BAR.reorder = barGroups();
  barRedraw(".envmenu [data-barmove]");
}
function barGroupOf(key) { return Object.keys(BAR.reorder || {}).find(g => BAR.reorder[g].includes(key)) || null; }
// (a row's grip and ▲ ▼ in reorder mode, each arrow only where that move can happen)
function barMoveBits(key) {
  const g = barGroupOf(key);
  if (!g || BAR.reorder[g].length < 2) return { grip: "", arrows: "", attrs: "", cls: "" };
  const list = BAR.reorder[g], i = list.indexOf(key);
  return { grip: `<span class="mgrip" aria-hidden="true">⋮⋮</span>`, cls: " movable", attrs: ` draggable="true" data-bardrag="${key}"`,
    arrows: `<span class="marrows">${i > 0 ? `<button type="button" class="tiny" data-barmove="${key}|-1" aria-label="Move up" title="Move up">▲</button>` : ""}${i < list.length - 1 ? `<button type="button" class="tiny" data-barmove="${key}|1" aria-label="Move down" title="Move down">▼</button>` : ""}</span>` };
}
function envMenu() {
  if (!S.bar) return "";
  const sel = S.bar.state.sel;
  return `<span class="envmenu"><button type="button" id="envSel" aria-haspopup="true" aria-expanded="${BAR.open}" title="What's in view" translate="no">${esc(barName(sel))} ▾</button>
    <div class="menu barmenu" role="menu" aria-label="What's in view"${BAR.open ? "" : " hidden"}>${barMenuInner()}</div></span>`;
}
function barMenuInner() {
  const st = S.bar.state, sel = st.sel, fav = st.fav, uid = S.me.user.id;
  const vsel = barViewSel(), members = new Set(vsel ? vsel.members : []);
  const star = key => `<button type="button" class="mstar" data-barstar="${key}" aria-pressed="${fav === key}"
    title="${fav === key ? "Your favorite: a new browser tab opens here (click to unstar)" : "Make it your favorite: a new browser tab opens here"}"
    aria-label="${fav === key ? "Favorite" : "Make it your favorite"}">${fav === key ? "★" : "☆"}</button>`;
  // (the starred one first in its own line; in reorder mode the line follows the order being made)
  const line = (list, keyOf, g) => {
    const f = list.find(x => keyOf(x) === fav), rest = list.filter(x => x !== f);
    const ordered = BAR.reorder && g ? BAR.reorder[g].map(k => rest.find(x => keyOf(x) === k)).filter(Boolean) : rest;
    return (f ? [f] : []).concat(ordered);
  };
  const order = BAR.reorder;
  const tick = (key, label) => vsel && !order ? `<input type="checkbox" class="mtick" data-barmember="${key}" ${members.has(key) ? "checked" : ""} aria-label="${esc(label)}" title="In ${esc(vsel.name)}">` : "";
  const cur = key => sel === key ? " cur" : "";
  let html = "";
  if (barTotal() > 1) {
    const favView = barViews().find(v => fav === "v:" + v.id);
    const rest = line(barViews(), v => "v:" + v.id, "v").filter(v => v !== favView);
    const viewRow = v => {
      const key = "v:" + v.id, mv = barMoveBits(key);
      const name = BAR.renaming === v.id
        ? `<input class="mname" id="barRename" value="${esc(v.name)}" maxlength="40" aria-label="New name for the view" data-barren="${v.id}">`
        : `<button type="button" class="mpick vname" role="menuitemradio" aria-checked="${sel === key}" data-barpick="${key}" data-barview="${v.id}" translate="no">${esc(v.name)}</button>`;
      const ctx = BAR.ctx === v.id ? `<div class="mctx" role="menu"><button type="button" role="menuitem" data-barctx="rename">Rename</button>
        <button type="button" role="menuitem" data-barctx="delete">Delete</button>${barCanReorder() ? `<button type="button" role="menuitem" data-barctx="reorder">Reorder</button>` : ""}</div>` : "";
      return `<div class="mrow view${cur(key)}${mv.cls}" data-barrow="${v.id}"${mv.attrs}>${mv.grip}${name}${mv.arrows}${order ? "" : star(key)}${ctx}</div>
        ${BAR.renaming === v.id && BAR.err ? `<div class="merr" role="alert">${esc(BAR.err)}</div>` : ""}`;
    };
    html += `<div class="mhead">Views</div>`;
    if (favView) html += viewRow(favView);
    html += `<div class="mrow view${cur("all")}"><button type="button" class="mpick vname" role="menuitemradio" aria-checked="${sel === "all"}" data-barpick="all">All</button></div>`;
    html += rest.map(viewRow).join("");
    if (!order) html += BAR.newing
      ? `<div class="mrow"><input class="mname" id="barNewName" maxlength="40" placeholder="Name the view, then press Enter" aria-label="Name of the new view"></div>
         ${BAR.err ? `<div class="merr" role="alert">${esc(BAR.err)}</div>` : ""}`
      : `<div class="mrow"><button type="button" class="mpick mnew" data-barnew>+ New view</button></div>`;
    html += `<hr class="msep">`;
  }
  // Environments: their own first, then shared with them (finding 38), each group in the person's order.
  const [own, other] = barEnvGroups();
  const envs = line(own, e => "e:" + e.id, "eo").concat(line(other, e => "e:" + e.id, "es"));
  html += envs.map(e => { const key = "e:" + e.id, label = envLabel(e, uid, barLang()), mv = barMoveBits(key);
    return `<div class="mrow${cur(key)}${mv.cls}" data-barentry="${key}"${mv.attrs}>${mv.grip}${tick(key, label)}<button type="button" class="mpick" role="menuitemradio" aria-checked="${sel === key}" data-barpick="${key}" translate="no">${esc(label)}</button>${mv.arrows}${barTotal() > 1 && !order ? star(key) : ""}</div>`; }).join("");
  const shares = line(barShareList(), s => "s:" + s.share_id, "s");
  if (shares.length) {
    html += `<div class="mhead">Shared with me</div>` + shares.map(s => { const key = "s:" + s.share_id, mv = barMoveBits(key);
      return `<div class="mrow${cur(key)}${mv.cls}" data-barentry="${key}"${mv.attrs}>${mv.grip}${tick(key, s.name)}<button type="button" class="mpick" role="menuitemradio" aria-checked="${sel === key}" data-barpick="${key}"><span translate="no">${esc(s.name)}</span> <span class="small muted">shared by ${esc(s.shared_by)}</span></button>${mv.arrows}${order ? "" : star(key)}</div>`; }).join("");
  }
  if (order) html += `<div class="mfoot"><button type="button" class="small primary" data-bardone>Done</button></div>`;
  return html;
}
// The menu hangs from the bar's button, left edges lined up, as wide as its rows need (up to its cap);
// when that would run past the screen's right edge it moves left until it fits, a small margin kept
// (Mike's ruling, 2026-12-10).
function barPlace() {
  const m = q(".envmenu .barmenu");
  if (!m || m.hidden) return;
  m.style.left = "0px";
  const r = m.getBoundingClientRect(), edge = document.documentElement.clientWidth - 8;
  if (r.right > edge) m.style.left = Math.round(edge - r.right) + "px";
}
window.addEventListener("resize", () => barPlace());
// Redraw the open menu where it is (its button's name too), keeping it open.
function barRedraw(focusSel) {
  const box = q(".envmenu");
  if (!box) return;
  box.outerHTML = envMenu();
  barPlace();
  const f = focusSel && q(focusSel);
  if (f) f.focus();
}
function barClose() {
  BAR.open = false; BAR.newing = false; BAR.renaming = null; BAR.reorder = null; BAR.ctx = null; BAR.err = "";
  const m = q(".envmenu .menu"); if (m) m.hidden = true;
  const b = q("#envSel"); if (b) b.setAttribute("aria-expanded", "false");
}
async function barPut(op, data) {
  LOADS.bar++;   // (a load under way, asked before this or during it, doesn't know about it)
  try { barSet(await api("PUT", "/api/envbar", Object.assign({ op, sel: barTabSel() }, data || {}))); }
  finally { LOADS.bar++; }
  return S.bar;
}
// This browser tab's own selection (its session storage): what it shows, whatever another tab chooses.
const barTabKey = () => S.me ? `mt-bar-${S.me.user.id}` : null;
function barTabSel() { try { return sessionStorage.getItem(barTabKey()) || null; } catch (e) { return null; } }
function barSet(r) {
  S.bar = r || null;
  if (!r) return;
  r.remembered = r.state.sel;          // (the person's remembered selection: where a new tab starts with no favorite)
  r.state.sel = r.resolved.sel;        // (what this tab shows)
  try { sessionStorage.setItem(barTabKey(), r.resolved.sel); } catch (e) { }
}
// After what's in view changed: the environment worked in follows, and the page shows the new set.
async function barReload() {
  const held = HELD;
  S.navEnv = null;
  if (S.shareCtx) S.shareCtx = null;
  await loadBasics();
  await render();
  if (HELD === held) HELD = null;   // (an entry carried across is back in its form by now)
}
async function barPick(key) {
  barClose();
  if (key === S.bar.state.sel) return;
  if (entryOpen()) {
    let next;
    try { next = await GET("/api/envbar?sel=" + encodeURIComponent(key)); } catch (e) { toast(e.message, true); return; }
    if (!await entryStays(next.resolved)) return;
  }
  try { await barPut("select", { key }); } catch (e) { toast(e.message, true); }
  await barReload();
}
async function barMember(key, on, box) {
  const v = barViewSel();
  if (!v) return;
  if (entryOpen()) {
    const next = (barRes().members || []).filter(m => m !== key).concat(on ? [key] : []);
    const ids = k => next.filter(m => m.startsWith(k)).map(m => +m.slice(2));
    // (the last one unticked: nothing changes, unless the view is deleted, which shows everything)
    if (!await entryStays(next.length ? { envs: ids("e:"), shares: ids("s:") } : null)) { if (box) box.checked = !on; return; }
  }
  try { await barPut("members", { view: v.id, key, on }); }
  catch (e) {
    if (box) box.checked = !on;
    if (/can't be empty/.test(e.message)) {
      const del = await dialog("A view can't be empty", `<p><b translate="no">${esc(v.name)}</b></p>
        <p>Every view keeps at least one environment or shared account. To stop using this view, delete it.</p>`,
        [{ label: "Keep it", value: false }, { label: "Delete the view", cls: "danger", value: true }]);
      if (del) { await barPut("delete", { view: v.id }).catch(err => toast(err.message, true)); barClose(); await barReload(); }
      HELD = null;
      return;
    }
    HELD = null;
    toast(e.message, true); return;
  }
  // Item 4: the page being looked at left the view: back to the accounts list.
  const parts = (location.hash || "#/home").slice(2).split("/");
  const showing = parts[0] === "accounts" && parts[1]
    ? (String(parts[1]).startsWith("s") ? (S.shareCtx ? "s:" + S.shareCtx.share_id : "") : "e:" + S.env) : "";
  if (!on && showing && key === showing && !(barRes().members || []).includes(key)) {
    S.navEnv = null; S.shareCtx = null; await loadBasics(); location.hash = "#/accounts";
  } else await barReload();
  barRedraw(`[data-barmember="${key}"]`);
}
async function barStar(key) {
  try { await barPut("star", { key }); } catch (e) { toast(e.message, true); return; }
  barRedraw(`[data-barstar="${key}"]`);
}
async function barCreate(name) {
  try { await barPut("create", { name }); }
  catch (e) { BAR.err = e.message; barRedraw("#barNewName"); const i = q("#barNewName"); if (i) i.value = name; return; }
  BAR.newing = false; BAR.err = "";
  await entryStays(null);   // (a new view starts with what's in view now)
  await barReload();
  barRedraw();
}
async function barRename(id, name) {
  try { await barPut("rename", { view: id, name }); }
  catch (e) { BAR.err = e.message; barRedraw("#barRename"); const i = q("#barRename"); if (i) i.value = name; return; }
  BAR.renaming = null; BAR.err = "";
  drawTopBar(); barRedraw(`[data-barview="${id}"]`);
}
async function barDelete(id) {
  const v = barViews().find(x => x.id === id);
  if (!v) return;
  const wasSel = S.bar.state.sel === "v:" + id;
  barClose();
  if (!await dialog("Delete this view?", `<p><b translate="no">${esc(v.name)}</b></p><p>The environments and accounts in it stay as they are.</p>`,
    [{ label: "Cancel", value: false }, { label: "Delete", cls: "danger", value: true }])) return;
  try { await barPut("delete", { view: id }); } catch (e) { toast(e.message, true); return; }
  toast("View deleted");
  if (wasSel) { await entryStays(null); await barReload(); } else drawTopBar();   // (back to All, which has everything)
}
function barMove(key, by) {
  const g = barGroupOf(key);
  if (!g) return;
  const o = BAR.reorder[g], i = o.indexOf(key), j = i + by;
  if (i < 0 || j < 0 || j >= o.length) return;
  [o[i], o[j]] = [o[j], o[i]];
  barRedraw(`[data-barmove="${key}|${by}"]`);
  if (!q(`[data-barmove="${key}|${by}"]`)) { const b = q(`[data-barmove="${key}|${-by}"]`); if (b) b.focus(); }
}
// Done: every group's order is kept, each starred one stored at the front of its own line.
async function barDone() {
  const fav = S.bar.state.fav, o = BAR.reorder, [own, other] = barEnvGroups();
  const lead = (keys, all) => (fav && all.includes(fav) ? [fav] : []).concat(keys);
  const ids = keys => keys.map(k => k.slice(2));
  const order = ids(lead(o.v, barViews().map(v => "v:" + v.id)));
  const envs = ids(lead(o.eo, own.map(e => "e:" + e.id)).concat(lead(o.es, other.map(e => "e:" + e.id)))).map(Number);
  const shares = ids(lead(o.s, barShareList().map(s => "s:" + s.share_id))).map(Number);
  BAR.reorder = null;
  try { await barPut("reorder", { order, envs, shares }); } catch (e) { toast(e.message, true); }
  drawTopBar();
  barRedraw();
}
function barCtxAt(id) { BAR.ctx = id; BAR.renaming = null; BAR.newing = false; BAR.err = ""; barRedraw(`[data-barrow="${id}"] [data-barctx]`); }
document.addEventListener("click", async e => {
  if (!e.target.closest) return;
  const menu = q(".envmenu .menu");
  if (!menu) return;
  if (e.target.closest("#envSel")) {
    if (BAR.open) barClose();
    else { BAR.open = true; barRedraw(); const on = q(".envmenu .mrow.cur .mpick") || q(".envmenu .mpick"); if (on) on.focus(); }
    return;
  }
  if (!e.target.closest(".envmenu .menu")) { if (BAR.open) barClose(); return; }
  if (BAR.longPressed) { BAR.longPressed = false; e.preventDefault(); return; }   // (the press that opened a view's own menu)
  const t = e.target;
  const ctx = t.closest("[data-barctx]");
  if (ctx) {
    const id = BAR.ctx, what = ctx.dataset.barctx;
    BAR.ctx = null;
    if (what === "rename") { BAR.renaming = id; BAR.err = ""; barRedraw("#barRename"); const i = q("#barRename"); if (i) i.select(); }
    else if (what === "delete") barDelete(id);
    else if (what === "reorder") barStartReorder();
    return;
  }
  if (BAR.ctx) { BAR.ctx = null; barRedraw(); return; }
  if (t.closest("[data-bardone]")) { await barDone(); return; }
  const mv = t.closest("[data-barmove]");
  if (mv) { const [key, by] = mv.dataset.barmove.split("|"); barMove(key, +by); return; }
  if (BAR.reorder) return;   // (reordering: Done first)
  const st = t.closest("[data-barstar]");
  if (st) { await barStar(st.dataset.barstar); return; }
  if (t.closest("[data-barnew]")) { BAR.newing = true; BAR.err = ""; barRedraw("#barNewName"); return; }
  const pick = t.closest("[data-barpick]");
  if (pick) { await barPick(pick.dataset.barpick); return; }
});
document.addEventListener("change", e => {
  const box = e.target.closest && e.target.closest(".envmenu [data-barmember]");
  if (box) barMember(box.dataset.barmember, box.checked, box);
});
// A view's own menu: right-click, or a long press on a touch screen. On an environment or a shared
// account the same gesture goes straight to reorder mode (they have no other menu here: renaming and
// deleting an environment live in its settings).
const barHold = row => row.dataset.barrow ? barCtxAt(row.dataset.barrow) : barStartReorder();
document.addEventListener("contextmenu", e => {
  const row = e.target.closest && e.target.closest(".envmenu [data-barrow], .envmenu [data-barentry]");
  if (!row || BAR.reorder) return;
  e.preventDefault();
  barHold(row);
});
document.addEventListener("pointerdown", e => {
  const row = e.target.closest && e.target.closest(".envmenu [data-barrow], .envmenu [data-barentry]");
  clearTimeout(BAR.pressTimer);
  BAR.longPressed = false;
  if (!row || e.pointerType === "mouse" || BAR.reorder || e.target.closest(".mtick, .mstar")) return;
  BAR.pressTimer = setTimeout(() => { BAR.longPressed = true; barHold(row); }, 550);
});
["pointerup", "pointercancel", "pointermove"].forEach(ev => document.addEventListener(ev, e => {
  if (ev === "pointermove" && !(Math.abs(e.movementX) + Math.abs(e.movementY) > 6)) return;
  clearTimeout(BAR.pressTimer);
}));
// Reorder mode: drag a row up or down among the ones of its own group (or its ▲ ▼).
document.addEventListener("dragstart", e => {
  const r = e.target.closest && e.target.closest(".envmenu [data-bardrag]");
  if (r) { BAR.dragging = r.dataset.bardrag; e.dataTransfer.setData("text/x-barrow", r.dataset.bardrag); e.dataTransfer.effectAllowed = "move"; }
});
document.addEventListener("dragover", e => {
  const r = e.target.closest && e.target.closest(".envmenu [data-bardrag]");
  if (r && BAR.reorder && barGroupOf(r.dataset.bardrag) === barGroupOf(BAR.dragging)) e.preventDefault();
});
document.addEventListener("drop", e => {
  const r = e.target.closest && e.target.closest(".envmenu [data-bardrag]");
  const key = (e.dataTransfer && e.dataTransfer.getData("text/x-barrow")) || BAR.dragging;
  BAR.dragging = null;
  if (!r || !key || !BAR.reorder || r.dataset.bardrag === key) return;
  const g = barGroupOf(key);
  if (!g || barGroupOf(r.dataset.bardrag) !== g) return;   // (never across a group's edge)
  e.preventDefault();
  const o = BAR.reorder[g].filter(x => x !== key), at = o.indexOf(r.dataset.bardrag), box = r.getBoundingClientRect();
  o.splice(at + (e.clientY > box.top + box.height / 2 ? 1 : 0), 0, key);
  BAR.reorder[g] = o; barRedraw();
});
// (one highlight only: the row under the pointer takes the keyboard's place)
document.addEventListener("mouseover", e => {
  const it = e.target.closest && e.target.closest(".envmenu .mpick, .newmenu [data-newkind]");
  if (it && document.activeElement !== it && !(document.activeElement && document.activeElement.matches("input.mname"))) it.focus();
});
document.addEventListener("keydown", async e => {
  const menu = q(".envmenu .menu");
  if (!menu || menu.hidden) return;
  const a = document.activeElement;
  if (a && a.id === "barNewName") {
    if (e.key === "Enter") { e.preventDefault(); await barCreate(a.value); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); BAR.newing = false; BAR.err = ""; barRedraw("[data-barnew]"); }
    return;
  }
  if (a && a.id === "barRename") {
    if (e.key === "Enter") { e.preventDefault(); await barRename(a.dataset.barren, a.value); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); const id = BAR.renaming; BAR.renaming = null; BAR.err = ""; barRedraw(`[data-barview="${id}"]`); }
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault(); e.stopPropagation();
    if (BAR.ctx) { const id = BAR.ctx; BAR.ctx = null; barRedraw(`[data-barview="${id}"]`); return; }
    barClose(); q("#envSel").focus();
  } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    const row = a && a.closest && a.closest("[data-barrow], [data-barentry]");
    if (row && !BAR.reorder) { e.preventDefault(); barHold(row); }
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const items = qa(".mctx button", menu).length ? qa(".mctx button", menu) : qa(".mpick", menu), i = items.indexOf(a);
    const j = i < 0 ? 0 : (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
    if (items[j]) items[j].focus();
  }
}, true);
// Item 3: where something new goes. One environment in view: there, without asking. Several (or
// only shared accounts in view): asked each time, nothing chosen in advance (shared accounts are
// never where something new goes). The form then says where it's going.
async function pickCreateEnv(what) {
  const can = (S.me.envs || []).filter(e => ["owner", "editor"].includes(e.role));
  const vis = barShareOnly() ? can : can.filter(e => scopeEnvs().includes(e.id));
  if (vis.length <= 1) {
    if (vis.length === 1 && vis[0].id !== S.env) { if (!await entryLeave()) return false; await goEnv(vis[0].id); }
    return true;
  }
  const uid = S.me.user.id;
  const pick = await dialog(what, `<div class="form"><div class="wide"><label class="req" for="newEnvPick">Which environment it goes in</label>
      <select id="newEnvPick" name="env"><option value="" selected disabled>Choose one</option>${envOrder(vis).map(e =>
        `<option value="${e.id}" translate="no">${esc(envLabel(e, uid, barLang()))}</option>`).join("")}</select></div></div>`,
    [{ label: "Cancel", value: false }, { label: "Continue", cls: "primary", action: root => {
      const v = +q("#newEnvPick", root).value;
      if (!v) throw Object.assign(new Error("Choose the environment it goes in"), { field: "env" });
      return v; } }]);
  if (!pick) return false;
  await new Promise(r => setTimeout(r, 60));   // (this dialog's closing mustn't answer the next one)
  if (pick !== S.env && !await entryLeave()) return false;
  await goEnv(pick);
  S.newWhere = (vis.find(e => e.id === pick) || {}).name || "";
  return true;
}
// A new account or loan: the environment picked for it is only worked in for good once it's saved.
// Cancelled anywhere on the way (the ✕, Escape and going elsewhere too), the page works where it did.
// was: workingIn() from before anything changed. open: opens the form.
let CREATING = null;
const workingIn = () => ({ env: S.env, navEnv: S.navEnv, shareCtx: S.shareCtx, last: localStorage.getItem("hl-env") });
async function createIn(was, what, open) {
  const c = CREATING = { saved: false, next: null };
  try {
    if (!await pickCreateEnv(what)) return;
    let form = open();
    markNewWhere();
    while (form) { await form; form = c.next; c.next = null; }
  } finally {
    if (CREATING === c) CREATING = null;
    if (!c.saved && (S.env !== was.env || S.shareCtx !== was.shareCtx)) {
      S.newWhere = "";
      Object.assign(S, { env: was.env, navEnv: was.navEnv, shareCtx: null });
      if (was.last === null) localStorage.removeItem("hl-env"); else localStorage.setItem("hl-env", was.last);
      await loadBasics();
      S.shareCtx = was.shareCtx;
      // (the Loan Calculator is the same in every environment: what's typed in it stays)
      if (!(location.hash || "").startsWith("#/tools") && await entryStays(null)) render();
    }
  }
}
// One form of a new account handing over to the next (a loan's own form, the loan of a new asset).
function nextForm(open) {
  const form = new Promise(r => setTimeout(r, 60)).then(open);   // (this dialog's closing mustn't answer the next one)
  if (CREATING) CREATING.next = form;
}
// (the form for something new, once open, says which environment it goes in)
function markNewWhere() {
  const name = S.newWhere; S.newWhere = "";
  if (!name) return;
  let n = 0;
  const t = setInterval(() => {
    const b = q("#dlgBody"), d = document.getElementById("dlg");
    if (d && d.open && b && !q("#newWhere", b)) {
      b.insertAdjacentHTML("afterbegin", `<p class="small muted" id="newWhere">Goes in <b translate="no">${esc(name)}</b></p>`);
      clearInterval(t);
    } else if (++n > 40) clearInterval(t);
  }, 50);
}

const TAGLINE = "A Slightly Better Money App";

// ---------- starting over from a backup ----------
// A whole backup file goes up as it is (it can be large); its password in a header.
async function uploadRestore(url, file, password) {
  const h = { "X-HomeLedger": "1", "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) };
  if (password) h["X-Backup-Password"] = btoa(unescape(encodeURIComponent(password)));
  const r = await fetch(url, { method: "POST", headers: h, body: file });
  let d = null;
  try { d = await r.json(); } catch (e) { d = null; }
  if (!r.ok) throw new Error((d && d.error) || ("HTTP " + r.status));
  return d;
}
function restoredNotice(r) {
  toast(`Restored. Sign in as before${r.people && r.people.length ? ` (${r.people.join(", ")})` : ""}.`);
  S.meta = null; S.me = null;
  setTimeout(() => { location.hash = "#/home"; location.reload(); }, 1500);
}
function wireStartFromBackup() {
  const err = m => { const e = q("#rsErr"); e.style.display = m ? "" : "none"; e.textContent = m || ""; };
  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = label; };
  q("#rsFileForm").onsubmit = async ev => {
    ev.preventDefault(); err("");
    const file = q("#rsFile").files[0];
    if (!file) { err("Choose the backup file first."); return; }
    const btn = q("#rsFileForm button");
    busy(btn, true, "Restoring…");
    try { restoredNotice(await uploadRestore("/api/setup/restore-upload", file, q("#rsFilePw").value)); }
    catch (e) { err(e.message); busy(btn, false, "Restore this file"); }
  };
  const dav = () => ({ url: q("#rsUrl").value.trim(), user: q("#rsUser").value.trim(), password: q("#rsPass").value });
  q("#rsDavForm").onsubmit = async ev => {
    ev.preventDefault(); err("");
    const btn = q("#rsDavForm button");
    busy(btn, true, "Looking…");
    try {
      const r = await api("POST", "/api/setup/webdav-list", dav());
      const list = r.backups || [];
      q("#rsDavList").innerHTML = list.length ? `<div class="small" style="margin:8px 0 4px">Pick one (newest first):</div>
        <div style="max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:6px">${list.map((b, i) => `<label class="check" style="display:flex;padding:4px 8px;margin:0">
          <input type="radio" name="rsPick" value="${esc(b.name)}" ${i ? "" : "checked"}> ${esc(niceTime(b.when))}
          <span class="small muted" style="margin-left:6px">${b.kind === "auto" ? "after changes" : esc(b.kind)}${b.name.endsWith(".enc") ? " · 🔒" : ""}</span></label>`).join("")}</div>
        <div class="form" style="grid-template-columns:1fr;margin-top:8px">
          <div><label>Backup password <span class="muted">(for 🔒 encrypted ones)</span></label><input type="password" id="rsDavPw" autocomplete="off"></div>
          <div><button id="rsDavGo" class="primary" type="button">Restore the chosen backup</button></div></div>
        <div class="small muted">From then on, MoneyThistle keeps backing up to this same folder.</div>`
        : `<p class="small muted">No MoneyThistle backups in that folder.</p>`;
      if (q("#rsDavGo")) q("#rsDavGo").onclick = async () => {
        err("");
        const name = (qa("[name=rsPick]").find(x => x.checked) || {}).value;
        busy(q("#rsDavGo"), true, "Restoring…");
        try { restoredNotice(await api("POST", "/api/setup/restore-webdav", { ...dav(), name, backup_password: q("#rsDavPw").value })); }
        catch (e) { err(e.message); busy(q("#rsDavGo"), false, "Restore the chosen backup"); }
      };
    } catch (e) { err(e.message); }
    busy(btn, false, "Show its backups");
  };
}
function renderSignIn(setup) {
  LOADS.page++;   // (nothing asked for before is drawn over it)
  q("#envbar").innerHTML = ""; q("#where").innerHTML = "";
  qa("#tabs a").forEach(a => a.classList.remove("on"));
  view().innerHTML = `<div class="card" style="max-width:420px;margin:50px auto">
    <div class="signin-brand"><img src="/brand/wordmark-450.png" srcset="/brand/wordmark-450.png 1x, /brand/wordmark-900.png 2x"
      alt="MoneyThistle: ${esc(TAGLINE)}" width="360"></div>
    <h2>${setup ? "Set up MoneyThistle" : "Sign in"}</h2>
    ${setup ? `<p class="small muted">Create the first sign-in. It becomes the administrator and owner of your existing money file.
      Others get their own sign-in under People &amp; access.</p>` : ""}
    <form id="signForm" class="form" style="grid-template-columns:1fr">
      ${setup ? `<div><label>Your name</label><input name="display_name" autocomplete="name"></div>` : ""}
      <div><label>User name</label><input name="username" autocomplete="username" required></div>
      <div><label>Password${setup ? ` (${pwMin()} or more characters)` : ""}</label><input type="password" name="password" autocomplete="${setup ? "new-password" : "current-password"}" required></div>
      ${setup ? `<div><label>Password again</label><input type="password" name="password2" autocomplete="new-password" required></div>` : ""}
      ${setup ? "" : `<div><label class="check" style="margin:0"><input type="checkbox" name="remember"> Keep me signed in on this device</label>
        <div class="small muted">For 30 days, also after the computer restarts. Leave it off on shared devices: you're then signed out when the browser closes, or after an hour without use.</div></div>`}
      ${setup && S.meta && S.meta.desktop_icon_offer ? `<div><label class="check" style="margin:0"><input type="checkbox" name="desktop_icon" checked> Put a MoneyThistle icon on the desktop</label>
        <div class="small muted">It's in the ${navigator.platform.startsWith("Win") ? "Start menu" : "applications menu"} either way. You can change this later in Settings.</div></div>` : ""}
      <div><button class="primary" type="submit">${setup ? "Create and sign in" : "Sign in"}</button></div>
      <div class="notice err" id="signErr" style="display:none;margin:0"></div>
    </form>
    ${setup ? "" : `<p class="small" style="margin:12px 0 0"><a href="#" id="forgotLink">Forgot your password?</a></p><div id="forgotBox"></div>`}</div>
    ${setup ? `<div class="card" style="max-width:420px;margin:-30px auto 50px">
      <details id="startFromBackup"><summary><b>Moving here from another computer or server?</b> Start from a backup instead</summary>
      <p class="small muted">Everything comes back as it was in the backup: accounts, entries, receipts, every environment and
        every sign-in (sign in with your usual user name and password afterwards). Encrypted backups need their backup password.</p>
      <div class="small"><b>A backup file</b> (money-….zip or .zip.enc, copied from Nextcloud or your backup folder)</div>
      <form id="rsFileForm" class="form" style="grid-template-columns:1fr;margin-top:4px">
        <div><input type="file" id="rsFile" accept=".zip,.enc,.db,.gz"></div>
        <div><label>Backup password <span class="muted">(if it's encrypted)</span></label><input type="password" id="rsFilePw" autocomplete="off"></div>
        <div><button type="submit">Restore this file</button></div></form>
      <div class="small" style="margin-top:14px"><b>Or straight from Nextcloud / WebDAV</b> (the backup folder MoneyThistle used)</div>
      <form id="rsDavForm" class="form" style="grid-template-columns:1fr;margin-top:4px">
        <div><label>Folder address</label><input id="rsUrl" placeholder="https://cloud.example.com/remote.php/dav/files/USER/Backups/MoneyThistle"></div>
        <div><label>User name</label><input id="rsUser" autocomplete="off"></div>
        <div><label>Password or app password</label><input type="password" id="rsPass" autocomplete="off"></div>
        <div><button type="submit">Show its backups</button></div></form>
      <div id="rsDavList"></div>
      <div class="notice err" id="rsErr" style="display:none;margin:8px 0 0"></div>
      </details></div>` : ""}`;
  const f = q("#signForm");
  f.querySelector("input").focus();
  if (setup) wireStartFromBackup();
  // Forgot the password: a link by email when mail is set up; otherwise who can help.
  if (q("#forgotLink")) q("#forgotLink").onclick = async e => {
    e.preventDefault();
    const meta = await GET("/api/meta").catch(() => ({}));
    const box = q("#forgotBox");
    const other = `An administrator can set a new password for you under People. Locked out as the only administrator?
      On the computer or server MoneyThistle runs on, run <code>python main.py --reset-password YOUR-USER-NAME</code>
      (with Docker: <code>docker exec -it moneythistle python main.py --reset-password YOUR-USER-NAME</code>).`;
    if (!meta.password_reset) { box.innerHTML = `<p class="small muted">Email isn't set up here, so MoneyThistle can't send a link. ${other}</p>`; return; }
    box.innerHTML = `<form id="forgotForm" class="form" style="grid-template-columns:1fr;margin-top:8px">
        <div><label>Your user name</label><input name="username" autocomplete="username" value="${esc(q("#signForm [name=username]").value)}" required></div>
        <div><button type="submit">Email me a link</button></div></form>
      <p class="small muted" id="forgotMsg">The link goes to the email address in your sign-in (People → Your sign-in). ${other}</p>`;
    q("#forgotForm [name=username]").focus();
    q("#forgotForm").onsubmit = async ev => {
      ev.preventDefault();
      try { const r = await api("POST", "/api/password/forgot", formData(ev.target)); q("#forgotMsg").innerHTML = `<b>${esc(r.message)}</b>`; ev.target.remove(); }
      catch (err) { q("#forgotMsg").textContent = err.message; }
    };
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const d = formData(f);
    try {
      if (setup && d.password !== d.password2) throw new Error("The two passwords don't match");
      await api("POST", setup ? "/api/setup" : "/api/login", d);
      S.meta = null; await render();
    } catch (err) { q("#signErr").style.display = ""; q("#signErr").textContent = err.message; }
  };
}

// The page a "set a new password" email links to (#/reset/<token>): no sign-in needed.
async function renderReset(token) {
  q("#envbar").innerHTML = "";
  qa("#tabs a").forEach(a => a.classList.remove("on"));
  const card = inner => { view().innerHTML = `<div class="card" style="max-width:420px;margin:50px auto">
    <div class="signin-brand"><img src="/brand/wordmark-450.png" alt="MoneyThistle: ${esc(TAGLINE)}" width="360"></div>${inner}</div>`; };
  let who;
  try { who = await GET("/api/password/reset?token=" + encodeURIComponent(token || "")); }
  catch (e) { card(`<h2>Set a new password</h2><div class="notice err">${esc(e.message)}</div><p><a href="#/home">Go to sign in</a></p>`); return; }
  card(`<h2>Set a new password</h2><p class="small muted">For the sign-in <b>${esc(who.username)}</b>. Every device using it will be signed out.</p>
    <form id="resetForm" class="form" style="grid-template-columns:1fr">
      <div><label>New password (${pwMin()} or more characters)</label><input type="password" name="password" autocomplete="new-password" required></div>
      <div><label>New password again</label><input type="password" name="password2" autocomplete="new-password" required></div>
      <div><button class="primary" type="submit">Set password</button></div>
      <div class="notice err" id="resetErr" style="display:none;margin:0"></div></form>`);
  q("#resetForm [name=password]").focus();
  q("#resetForm").onsubmit = async e => {
    e.preventDefault();
    const d = formData(e.target);
    try {
      if (d.password !== d.password2) throw new Error("The two passwords don't match");
      await api("POST", "/api/password/reset", { token, password: d.password });
      card(`<h2>Password changed</h2><p>Sign in as <b>${esc(who.username)}</b> with your new password.</p>
        <p><a class="btn primary" href="#/home">Sign in</a></p>`);
    } catch (err) { q("#resetErr").style.display = ""; q("#resetErr").textContent = err.message; }
  };
}

// Footer on every page: where this app can be opened (this browser and other devices).
function showAddresses() {
  const here = location.origin + "/";
  const list = [here].concat((S.meta && S.meta.addresses) || []);
  const seen = new Set(), urls = [];
  for (const u of list) { const k = u.replace(/\/?$/, "/"); if (!seen.has(k)) { seen.add(k); urls.push(k); } }
  // localhost / 127.0.0.1 only work on the computer MoneyThistle runs on; a phone needs
  // the computer's network (LAN) or Tailscale address.
  const local = u => /^https?:\/\/(localhost|127\.|\[::1\])/i.test(u);
  // What each address is: Tailscale (100.64.0.0/10), the home network (private
  // ranges), or this computer only.
  // The server lists the address it reaches the network through first; further private
  // addresses are usually virtual adapters (WSL, Hyper-V, VPNs) phones can't reach.
  let homeSeen = false;
  const custom = new Set((S.meta && S.meta.custom_addresses) || []);
  const kinds = new Map(urls.map(u => {
    let k = "network";
    const m = u.match(/^https?:\/\/(\d+)\.(\d+)\./);
    if (custom.has(u)) k = "your address";
    else if (local(u)) k = "this computer";
    else if (m && +m[1] === 100 && +m[2] >= 64 && +m[2] <= 127) k = "Tailscale";
    else if (m && (+m[1] === 10 || +m[1] === 192 && +m[2] === 168 || +m[1] === 172 && +m[2] >= 16 && +m[2] <= 31)) {
      k = homeSeen ? "other adapter" : "home network"; homeSeen = true;
    }
    return [u, k];
  }));
  const kind = u => kinds.get(u);
  // Virtual adapters (Docker, WSL, Hyper-V) aren't shown: phones can't reach them.
  // localhost only when there's nothing else: once a network, Tailscale or your own
  // address exists, those are the ones worth bookmarking.
  const hasNetwork = urls.some(u => !local(u) && kind(u) !== "other adapter");
  const shownUrls = urls.filter(u => kind(u) !== "other adapter" && !(hasNetwork && local(u)));
  urls.length = 0; urls.push(...shownUrls);
  const order = { "your address": 0, "home network": 1, "Tailscale": 2, "network": 3, "this computer": 4 };
  urls.sort((x, y) => order[kind(x)] - order[kind(y)]);
  q("#where").innerHTML = `<span><b>Address of this app:</b></span>` +
    urls.map(u => `<a href="${esc(u)}" title="${local(u) ? "Works only on this computer" : "Works from other devices on your network"}">${esc(u)}</a><span class="small muted">(${kind(u)})</span>`).join("") +
    `<span>· ${hasNetwork
      ? "bookmark the network address on your phone or other computers (home network or Tailscale only)"
      : "this address works only on this computer; for your phone, turn on \"Other devices\" in Settings, or run MoneyThistle on your server"}</span>` +
    `<span class="pubwarn" title="MoneyThistle has no protection against attacks from the internet">⚠ Never open it to the public internet: use it on your home network or through Tailscale.</span>`;
}

function catOptions(selected, opts) {
  opts = opts || {};
  const groups = { income: [], expense: [], none: [] };
  for (const c of S.cats) groups[c.kind] && groups[c.kind].push(c);
  let h = `<option value="">${opts.blank || "Uncategorized"}</option>`;
  const names = { income: "Income", expense: "Expense", none: "Other" };
  for (const k of ["expense", "income", "none"]) {
    if (opts.topOnly) { if (!groups[k].some(c => !c.parent_id)) continue; }
    h += `<optgroup label="${names[k]}">`;
    for (const c of groups[k]) {
      if (opts.topOnly && c.parent_id) continue;
      h += `<option value="${c.id}" ${c.id == selected ? "selected" : ""}>${c.parent_id ? "&nbsp;&nbsp;&nbsp;" : ""}${esc(c.parent_id && !opts.full ? catName(c) : catFull(c))}</option>`;
    }
    h += `</optgroup>`;
  }
  return h;
}
// A category's full name ("Bills : Electricity") in the person's language.
function catFull(c) {
  const p = c && c.parent_id && S.cats.find(x => x.id === c.parent_id);
  return p ? catName(p) + " : " + catName(c) : catName(c);
}
// The accounts a loan, a paystub, a recorded item or a moved entry can use: those of the environment it's
// in, whatever else is in view (Mike's ruling, 2026-12-30: none of these spans two environments), that
// hold money and are open. `keep`: the ids it uses already, offered whatever they are.
function accountsHere(...keep) {
  return S.accounts.concat(S.detailCards || []).filter(a => !a.no_money && !a.closed || keep.some(k => k && k == a.id));
}
function acctOptions(selected, exclude) {
  return accountsHere(selected).filter(a => a.id != exclude)
    .map(a => `<option value="${a.id}" ${a.id == selected ? "selected" : ""}>${esc(a.name)}</option>`).join("");
}
// ---------- the accounts a picker offers ----------
// The environment bar's selection decides (MECHANICS.md): the accounts in the environments in view that
// the person may change, the environment worked in first. An account's value in a picker is its id, or
// "e:<environment>:<id>" for one in another environment. Working in a shared account: its own only.
// A physical asset (a house, a car) holds no money, so it's never one of them (`no_money`, from the server).
// seeing: for a tool that only reads, those in view the person may only look at are offered too.
async function pickScope(seeing) {
  const money = list => list.filter(a => !a.no_money);
  if (S.shareCtx) return [{ env: S.shareCtx.env_id, list: money(S.accounts), cards: [] }];
  const role = id => ((S.me.envs || []).find(e => e.id === id) || {}).role;
  return Promise.all(scopeEnvs().filter(id => seeing || ["owner", "editor"].includes(role(id))).map(async id => {
    const e = S.me.envs.find(x => x.id === id);
    const all = id === S.env ? S.accounts.concat(S.detailCards) : await api("GET", "/api/accounts", undefined, { env_id: id }).catch(() => []);
    // (cards: those kept as details only, for the bill form, which alone offers them)
    return { env: id, name: e.name, owner: e.role === "owner", list: money(all), cards: all.filter(a => a.details_only) };
  }));
}
const pickVal = (env, id) => !id ? "" : (+env === S.env || S.shareCtx ? String(id) : `e:${env}:${id}`);
// What a picker's value stands for: { env, id, a (the account, when it's offered) }, or null.
function pickOf(scope, val) {
  const m = /^(?:e:(\d+):)?(\d+)$/.exec(String(val || ""));
  if (!m) return null;
  const env = m[1] ? +m[1] : (S.shareCtx ? S.shareCtx.env_id : S.env), id = +m[2], g = scope.find(x => x.env === env);
  return { env, id, g, a: g && g.list.find(a => a.id === id) };
}
// The options, under each environment's name when several are offered. ok(account, group): leave some out.
function pickOptions(scope, selected, ok) {
  const groups = scope.map(g => ({ g, list: g.list.filter(a => (!a.closed || pickVal(g.env, a.id) === selected) && (!ok || ok(a, g))) })).filter(x => x.list.length);
  const opts = ({ g, list }) => list.map(a => { const v = pickVal(g.env, a.id);
    return `<option value="${v}" ${v === selected ? "selected" : ""} translate="no">${esc(a.name)}</option>`; }).join("");
  return scope.length > 1 ? groups.map(x => `<optgroup label="${esc(x.g.name)}" translate="no">${opts(x)}</optgroup>`).join("") : groups.map(opts).join("");
}
// Which accounts money can move to from this one: any in its environment; in another, when the person
// owns both environments or the two accounts are connected. (Asked once per account, then remembered.)
async function pickPairs(scope, val, seen) {
  const from = pickOf(scope, val);
  if (!from) return () => true;
  if (!seen[val]) {
    const ask = !S.shareCtx && scope.some(g => g.env !== from.env && !(g.owner && from.g && from.g.owner));
    seen[val] = ask ? await api("GET", "/api/links/usable?account=" + from.id, undefined, { env_id: from.env }).catch(() => []) : [];
  }
  return (a, g) => g.env === from.env ? a.id !== from.id
    : !!(g.owner && from.g && from.g.owner) || seen[val].some(l => l.env_id === g.env && l.account_id === a.id);
}
// Why a transfer with another environment can only be looked at from here (the server says which).
const SALE_NOTE = "Part of an asset's sale: open the sale to change it";
const CROSS_NOTE = {
  access: "This transfer can't be changed or deleted here: its other account isn't yours to change",
  view: "This transfer's other account isn't in the current view. Switch the view to All to change or delete it",
};
function groupAccounts(list) {
  // (the third: the group's fixed name for its fold, see acctFold)
  const g = [["Banking", ["Checking", "Savings", "Cash"], "banking"], ["Credit cards & loans", ["Credit Card", "Line of Credit", "Loan", "Liability"], "cards-loans"],
    ["Investments & property", ["Investment", "Retirement", "Asset", "Other"], "investments"]];
  return g.map(([name, types, slug]) => [name, list.filter(a => types.includes(a.type)), slug]).filter(x => x[1].length);
}

// ---------- dialog ----------
// A problem saving a dialog: the message shows in the dialog itself (a pop-up message
// would sit behind it), and the field it's about is outlined, opened and focused.
function dialogError(e) {
  const box = q("#dlgErr");
  if (!box) { toast(e.message || String(e), true); return; }
  qa("#dlgBody .invalid").forEach(x => x.classList.remove("invalid"));
  qa("#dlgBody .field-err").forEach(x => x.remove());
  box.textContent = e.message || String(e);
  box.hidden = false;
  const name = e.field;
  const el = name && (q(`#dlgBody [name="${name}"]`) || q(`#dlgBody [name="d_${name}"]`));
  if (el) {
    for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === "DETAILS") p.open = true;
    const shown = el._pick || el;   // a long list shows as its typing box
    shown.classList.add("invalid");
    // The message under the field too, where the eye is.
    const note = document.createElement("div");
    note.className = "field-err"; note.textContent = box.textContent;
    (el._pick ? el.parentElement : el).after(note);
    shown.scrollIntoView({ block: "center", behavior: "smooth" });
    setTimeout(() => shown.focus(), 50);
    const clear = () => { shown.classList.remove("invalid"); box.hidden = true; note.remove(); };
    shown.addEventListener("input", clear, { once: true });
    el.addEventListener("change", clear, { once: true });
  } else box.scrollIntoView({ block: "nearest" });
}
function dialog(title, body, buttons) {
  return new Promise(resolve => {
    const d = document.getElementById("dlg");
    q("#dlgTitle").textContent = title;
    q("#dlgBody").innerHTML = body;
    let err = q("#dlgErr");
    if (!err) {
      err = document.createElement("div");
      err.id = "dlgErr"; err.className = "dlg-err"; err.setAttribute("role", "alert");
      q("#dlgFoot").before(err);
    }
    err.hidden = true; err.textContent = "";
    const foot = q("#dlgFoot"); foot.innerHTML = "";
    // (a button marked `left` sits on its own at the far left of the row; one with `href` is a link
    // that opens its page in a new tab and leaves the dialog open and unchanged)
    for (const b of [...buttons.filter(b => b.left), ...buttons.filter(b => !b.left)]) {
      if (b.href) {
        const a = document.createElement("a");
        a.className = "btn" + (b.left ? " dleft" : ""); a.href = b.href; a.target = "_blank"; a.rel = "noopener noreferrer";
        a.textContent = b.label; if (b.key) a.dataset.dlgbtn = b.key;
        foot.appendChild(a);
        continue;
      }
      const el = document.createElement("button");
      if (b.left) el.classList.add("dleft");
      if (b.key) el.dataset.dlgbtn = b.key;
      el.type = "button"; el.textContent = b.label; if (b.cls) el.classList.add(...b.cls.split(/\s+/).filter(Boolean));
      el.onclick = async () => {
        if (b.action) {
          err.hidden = true;
          try { const r = await b.action(q("#dlgBody")); if (r === false) return; resolve(r === undefined ? b.value : r); }
          catch (e) { dialogError(e); return; }
        } else resolve(b.value);
        d.close();
      };
      foot.appendChild(el);
    }
    d.onclose = () => resolve(null);
    // Enter in a dialog's only text box submits its form, and a "dialog" form closes on submit: that
    // closed it with nothing saved (finding 59). Enter never closes a dialog by itself: it does what the
    // highlighted (primary) button does, as a click would, errors included; with no such button,
    // nothing. (Multi-field forms never submit on Enter, so their Enter is unchanged; a field that
    // handles its own Enter stops it before it gets here.)
    q("#dlgForm").onsubmit = e => {
      e.preventDefault();
      const p = q("#dlgFoot button.primary");
      if (p && !p.disabled) p.click();
    };
    // Closing without the buttons (the ✕, Escape, or a click outside the card): straight
    // away when nothing was changed; otherwise it asks whether to save first.
    let changed = false;
    const bodyEl = q("#dlgBody");
    const mark = e => { if (e.isTrusted) changed = true; };
    bodyEl.oninput = mark;
    bodyEl.onchange = mark;
    // (buttons inside it add, remove or move lines, or fill something in)
    bodyEl.onclick = e => { if (e.isTrusted && e.target.closest("button") && !e.target.closest(".lockbtn")) changed = true; };
    // go: a page the click outside the card was aimed at (a tab in the menu): once the dialog
    // is closed, saved or not, the page the person asked for opens.
    const leave = async go => {
      const save = q("#dlgFoot button.primary");
      const then = () => { if (go && !d.open && location.hash !== go) location.hash = go; };
      if (!changed || !save) { resolve(null); d.close(); then(); return; }
      const pick = await askSaveChanges();
      if (pick === "save") {
        save.click();
        // Saved: the dialog closes; a problem shows in it and it stays open.
        const t0 = Date.now();
        while (d.open && q("#dlgErr").hidden && Date.now() - t0 < 20000) await new Promise(r => setTimeout(r, 100));
        if (!go || d.open) return;
        // (saving may open what was made, like a new account's page: the tab asked for wins)
        await new Promise(r => setTimeout(r, 300));
        then();
        for (const until = Date.now() + 1500; Date.now() < until;) {
          await new Promise(r => setTimeout(r, 100));
          if (location.hash !== go) { location.hash = go; break; }
        }
      } else if (pick === "discard") { resolve(null); d.close(); then(); }
    };
    // (the page changing under it asks the same, once: see the hashchange handler)
    d._dirty = () => changed && !!q("#dlgFoot button.primary");
    q("#dlgClose").onclick = () => leave();
    d.oncancel = e => { e.preventDefault(); leave(); };   // Escape
    d.onmousedown = e => { d._downOutside = e.target === d; };
    d.onclick = e => {   // the dimmed area around the card (a tab under it opens afterwards)
      if (e.target !== d || !d._downOutside) return;
      // (the page under a modal dialog can't be hit-tested: find the link by where it sits)
      const under = qa("header a[href^='#/'], #tabs a[href^='#/']").find(a => {
        const r = a.getBoundingClientRect();
        return r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      });
      leave(under ? under.getAttribute("href") : null);
    };
    d.showModal();
    const first = q("input,select,textarea", bodyEl); if (first) first.focus();
  });
}
// The amounts an average comes from, with their dates (newest first), in a small card over
// whatever is open: ✕, Escape or a click beside it closes it; a long list scrolls inside.
function averageCard(title, history) {
  let a = document.getElementById("avgCard");
  if (!a) {
    a = document.createElement("dialog");
    a.id = "avgCard"; a.className = "ask avgcard";
    document.body.appendChild(a);
  }
  const rows = (history || []).slice().sort((x, y) => (y.date || "").localeCompare(x.date || ""));
  a.innerHTML = `<div class="dhead"><span translate="no">${esc(title)}</span><button type="button" class="dclose dlg-x" aria-label="${esc(tr("Close"))}">✕</button></div>
    <div class="dbody"><table>${rows.map(h => `<tr><td>${niceDate(h.date)}</td><td class="num">${fmt(h.amount, true)}</td></tr>`).join("")}</table></div>`;
  q(".dlg-x", a).onclick = () => a.close();
  a.oncancel = e => { e.preventDefault(); a.close(); };
  a.onmousedown = e => { a._downOutside = e.target === a; };
  a.onclick = e => { if (e.target === a && a._downOutside) a.close(); };
  a.showModal();
}
// "Save your changes?" over a dialog that's being closed: save, don't save, or keep editing.
// (leaveOnly: nothing to save from here, so it's leave it or keep editing)
function askSaveChanges(text, leaveOnly) {
  return new Promise(resolve => {
    let a = document.getElementById("dlgAsk");
    if (!a) {
      a = document.createElement("dialog");
      a.id = "dlgAsk"; a.className = "ask";
      document.body.appendChild(a);
    }
    a.innerHTML = `<div class="dhead"><span>${esc(tr(leaveOnly ? "Leave without saving?" : "Save your changes?"))}</span></div>
      <div class="dbody">${esc(tr(text || "You changed something here. Save it before closing?"))}</div>
      <div class="dfoot"><button type="button" data-pick="keep">${esc(tr("Keep editing"))}</button>
        ${leaveOnly ? `<button type="button" class="primary" data-pick="discard">${esc(tr("Leave without saving"))}</button>`
          : `<button type="button" data-pick="discard">${esc(tr("Don't save"))}</button>
        <button type="button" class="primary" data-pick="save">${esc(tr("Save"))}</button>`}</div>`;
    let done = false;
    const finish = v => { if (done) return; done = true; a.close(); resolve(v); };
    qa("[data-pick]", a).forEach(b => b.onclick = () => finish(b.dataset.pick));
    a.oncancel = e => { e.preventDefault(); finish("keep"); };
    a.onclose = () => finish("keep");
    a.showModal();
    q(leaveOnly ? "[data-pick=keep]" : "button.primary", a).focus();
  });
}
function formData(root) {
  const o = {};
  for (const el of qa("[name]", root)) {
    if (el.type === "radio") { if (el.checked) o[el.name] = el.value; continue; }  // only the chosen option
    o[el.name] = el.type === "checkbox" ? el.checked : el.value;
  }
  return o;
}
function confirmBox(text, more) {   // (more: what else to say, as HTML)
  return dialog("Please confirm", `<p>${esc(text)}</p>${more || ""}`, [{ label: "Cancel", value: false }, { label: "Yes", cls: "primary", value: true }]);
}

// ---------- charts ----------
function donut(items, size) {
  size = size || 170;
  const total = items.reduce((s, i) => s + Math.max(0, i.value), 0);
  if (!total) return `<div class="empty">Nothing to show yet</div>`;
  const r = size / 2, ir = r * 0.58;
  let a = -Math.PI / 2, paths = "", nums = "", outside = 0;
  items.forEach((it, i) => {
    const frac = Math.max(0, it.value) / total;
    if (frac <= 0) return;
    const a2 = a + frac * Math.PI * 2 - (frac >= 1 ? 0.0001 : 0);
    const large = a2 - a > Math.PI ? 1 : 0;
    const p = (ang, rad) => [r + rad * Math.cos(ang), r + rad * Math.sin(ang)];
    const [x1, y1] = p(a, r), [x2, y2] = p(a2, r), [x3, y3] = p(a2, ir), [x4, y4] = p(a, ir);
    paths += `<path d="M${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} L${x3},${y3} A${ir},${ir} 0 ${large} 0 ${x4},${y4} Z" style="fill:${it.color || PALETTE[i % PALETTE.length]}" data-id="${it.id || ""}"><title>${i + 1}. ${esc(it.label)}: ${fmt(it.value, true)}</title></path>`;
    // Each slice carries its number (the legend's): inside where it fits; outside, at the end of
    // a short leader line, where it doesn't (alternating distance so neighbours don't collide).
    const mid = (a + a2) / 2;
    if (frac >= 0.045) {
      const [tx, ty] = p(mid, (r + ir) / 2);
      nums += `<text x="${tx}" y="${ty + 3.5}" text-anchor="middle" font-size="10" font-weight="700" class="slice-num" aria-hidden="true">${i + 1}</text>`;
    } else {
      const out = (outside++ % 2) ? 21 : 12;
      const [lx1, ly1] = p(mid, r - 1), [lx2, ly2] = p(mid, r + out - 3), [tx, ty] = p(mid, r + out + 5);
      nums += `<line x1="${lx1}" y1="${ly1}" x2="${lx2}" y2="${ly2}" class="leader"/><text x="${tx}" y="${ty + 3.5}" text-anchor="middle" font-size="10" font-weight="700" class="slice-out" aria-hidden="true">${i + 1}</text>`;
    }
    a = a2;
  });
  const m = 30;   // (room around the ring for numbers outside it)
  return `<svg width="${size + 2 * m}" height="${size + 2 * m}" viewBox="${-m} ${-m} ${size + 2 * m} ${size + 2 * m}" class="donut chart">${paths}${nums}
    <text x="${r}" y="${r - 4}" text-anchor="middle" font-size="11">Total</text>
    <text class="total" x="${r}" y="${r + 14}" text-anchor="middle" font-size="14" font-weight="600">${fmt(total, true)}</text></svg>`;
}
function legend(items, max) {
  const shown = items.slice(0, max || items.length);
  return `<ul class="legend">${shown.map((it, i) => `<li data-id="${it.id || ""}"><span class="lnum" aria-hidden="true">${i + 1}</span><span class="sw" style="background:${it.color || PALETTE[i % PALETTE.length]}"></span>${esc(it.label)}<span class="num">${fmt(it.value)}</span></li>`).join("")}</ul>`;
}
function topItems(rows, n) {
  const items = rows.map(r => ({ id: r.id, label: r.name, value: r.total }));
  if (items.length <= n) return items;
  const rest = items.slice(n - 1).reduce((s, i) => s + i.value, 0);
  return items.slice(0, n - 1).concat([{ label: "Everything else", value: rest, color: "var(--c-rest)" }]);
}
function barChart(rows, w, h) {
  w = w || 760; h = h || 240;
  const pad = { l: 64, r: 10, t: 12, b: 28 };
  const max = Math.max(1, ...rows.map(r => Math.max(r.income, r.spending)));
  const cw = (w - pad.l - pad.r) / rows.length, bw = Math.min(22, cw / 2.6);
  const y = v => pad.t + (h - pad.t - pad.b) * (1 - v / max);
  let g = "";
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4, yy = y(v);
    g += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${yy}" y2="${yy}" class="grid"/><text x="${pad.l - 6}" y="${yy + 4}" font-size="10" text-anchor="end">${fmt(Math.round(v / 100) * 100, true).replace(/\.00$/, "")}</text>`;
  }
  rows.forEach((r, i) => {
    const x = pad.l + i * cw + cw / 2;
    g += `<rect x="${x - bw - 1}" y="${y(r.income)}" width="${bw}" height="${y(0) - y(r.income)}" style="fill:var(--c-income)"><title>${monthName(r.month)} income ${fmt(r.income, true)}</title></rect>`;
    g += `<rect x="${x + 1}" y="${y(r.spending)}" width="${bw}" height="${y(0) - y(r.spending)}" style="fill:var(--c-spend)" class="hatch-spend"><title>${monthName(r.month)} spending ${fmt(r.spending, true)}</title></rect>`;
    g += `<text x="${x}" y="${h - 9}" font-size="11" text-anchor="middle">${shortMonth(r.month)}</text>`;
  });
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" class="chart">${g}</svg>`;
}
function lineChart(rows, key, w, h) {
  w = w || 760; h = h || 240;
  const pad = { l: 74, r: 14, t: 12, b: 28 };
  const vals = rows.map(r => r[key]);
  let min = Math.min(0, ...vals), max = Math.max(1, ...vals);
  if (max === min) max = min + 1;
  const x = i => pad.l + (w - pad.l - pad.r) * (rows.length === 1 ? 0.5 : i / (rows.length - 1));
  const y = v => pad.t + (h - pad.t - pad.b) * (1 - (v - min) / (max - min));
  let g = "";
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    g += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${yy}" y2="${yy}" class="grid"/><text x="${pad.l - 6}" y="${yy + 4}" font-size="10" text-anchor="end">${fmt(Math.round(v / 100) * 100, true).replace(/\.00$/, "")}</text>`;
  }
  const pts = rows.map((r, i) => `${x(i)},${y(r[key])}`).join(" ");
  g += `<polyline points="${pad.l},${y(min)} ${pts} ${x(rows.length - 1)},${y(min)}" class="accent-area" stroke="none"/>`;
  g += `<polyline points="${pts}" fill="none" class="accent-line" stroke-width="2.5"/>`;
  rows.forEach((r, i) => {
    g += `<circle cx="${x(i)}" cy="${y(r[key])}" r="3.5" class="accent-fill"><title>${monthName(r.month)}: ${fmt(r[key], true)}</title></circle>`;
    g += `<text x="${x(i)}" y="${h - 9}" font-size="11" text-anchor="middle">${shortMonth(r.month)}</text>`;
  });
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px" class="chart">${g}</svg>`;
}
function budgetBar(actual, budget, dayFrac) {
  const pct = budget > 0 ? Math.min(100, actual / budget * 100) : (actual > 0 ? 100 : 0);
  const cls = budget > 0 && actual > budget ? "over" : (budget > 0 && dayFrac != null && actual / budget > dayFrac + 0.1 ? "warn" : "");
  const mark = dayFrac != null && dayFrac > 0 && dayFrac < 1 ? `<span class="today" style="left:${dayFrac * 100}%"></span>` : "";
  return `<div class="bar"><div class="${cls}" style="width:${pct}%"></div>${mark}</div>${cls === "warn" ? `<div class="pace small">${esc(tr("ahead of pace"))}</div>` : ""}`;
}

// ---------- header backup status ----------
async function refreshBackupState(st) {
  try {
    st = st || (await GET("/api/summary")).backup;
  } catch (e) { return; }
  const el = q("#backupState");
  if (!st) { el.innerHTML = ""; return; }
  // The dot carries a sign as well as a color: ✓ backed up, ↻ backed up with changes waiting,
  // ! never backed up, ✕ the last backup failed (it reads the same without color).
  let dot = "", text, sign = "✓";
  if (st.last && !st.last.ok) { dot = "bad"; sign = "✕"; text = "Last backup failed"; }
  else if (st.last_ok) { text = "Backed up " + niceTime(st.last_ok.at, { year: undefined }); }
  else { dot = "warn"; sign = "!"; text = "Not backed up yet"; }
  if (st.pending_changes && dot === "") { dot = "warn"; sign = "↻"; }
  const tip = text + (st.pending_changes ? " · changes waiting for next backup" : "");
  el.innerHTML = `<a href="#/${S.me && S.me.user.is_admin ? "settings/backups" : "home"}" style="color:inherit" title="${esc(tip)}" aria-label="${esc(tr(text) + (st.pending_changes ? " · " + tr("changes waiting for next backup") : ""))}"><span class="dot ${dot}" aria-hidden="true">${sign}</span><span class="bk">${esc(text)}${st.pending_changes ? "<br><span class='small'>changes waiting for next backup</span>" : ""}</span></a>`;
  layoutHeader();
}

// ---------- forecast ----------
// A steady color per account in the forecast: by its place among all accounts listed,
// so ticking boxes on and off doesn't repaint the others.
// Colors from the theme (--f1..--f12); each line also has its own dash pattern, so lines are
// told apart without color (and the confusable color pairs never share a pattern).
const FC_COLORS = Array.from({ length: 12 }, (_, i) => `var(--f${i + 1})`);
// Solid, long dash, dot, dash-dot, medium dash, dash-dot-dot, short dash, long dash-dot: with
// one per account in order, no two of up to eight charted accounts share a pattern.
const FC_DASHES = ["", "14 5", "2 4", "10 4 2 4", "7 4", "10 3 2 3 2 3", "3 3", "18 4 4 4"];
const fcIndex = (f, id) => Math.max(0, f.accounts.findIndex(a => String(a.id) === String(id)));
function fcColor(f, id) { return FC_COLORS[fcIndex(f, id) % FC_COLORS.length]; }
// The pattern goes by the line's place among the accounts charted (f._charted, set when the
// chart is drawn), so charted lines never share one whichever accounts are left out; accounts
// not charted follow them (for the keys in the list).
function fcCharted(f, ids, total) {
  f._charted = f.accounts.map(a => String(a.id)).filter(id => ids.map(String).includes(id));
  f._total = total !== false && f._charted.length > 1;
}
// Each charted line's number (Mike, 2026-12-21, as the "Where the money went" donut numbers its
// slices): the accounts in their order, then Total. The number labels the line at its end and the
// legend maps it to the account's name, so the names no longer take a strip of the chart.
function fcNum(f, id) {
  if (!f || !f._charted) return "";
  if (id === "total") return f._total ? f._charted.length + 1 : "";
  const i = f._charted.indexOf(String(id));
  return i < 0 ? "" : i + 1;
}
function fcDash(f, id) {
  const ch = f._charted || [];
  let i = ch.indexOf(String(id));
  if (i < 0) i = ch.length + f.accounts.map(a => String(a.id)).filter(x => !ch.includes(x)).indexOf(String(id));
  return FC_DASHES[Math.max(0, i) % FC_DASHES.length];
}
// The key in a legend: the line's number on the chart, then a short stretch of the line itself
// (color and dash). An account not charted has no number.
function fcLineKey(f, id) {
  return `<span class="fc-k" data-fkey="${esc(String(id))}"><span class="lnum" aria-hidden="true">${fcNum(f, id)}</span><svg class="fc-key" width="26" height="10" aria-hidden="true"><line x1="1" x2="25" y1="5" y2="5" style="stroke:${id === "total" ? "var(--text)" : fcColor(f, id)};stroke-width:2.4;stroke-dasharray:${id === "total" ? "6 4" : fcDash(f, id) || "none"};${id === "total" ? "stroke-opacity:.6" : ""}"/></svg></span>`;
}

// Looking ahead: one line per chosen account (its own color) and, optionally, their
// total as a dashed line, each numbered at its end (the legend under it names them). An account that
// dips below zero gets a red marker at its lowest point; hovering any line shows its number and name.
// The same code draws it on Home and in Reports.
function forecastChart(f, ids, opts) {
  opts = opts || {};
  fcCharted(f, ids, opts.total);
  const w = opts.w || 760, h = opts.h || 260;
  const labels = opts.labels !== false;
  const accs = f.accounts.filter(a => ids.includes(String(a.id)));
  const n = f.days + 1;
  const total = Array.from({ length: n }, (_, i) => accs.reduce((s, a) => s + a.series[i], 0));
  const showTotal = f._total;
  const all = accs.flatMap(a => a.series).concat(showTotal ? total : []);
  let min = Math.min(0, ...all), max = Math.max(1, ...all);
  if (max === min) max = min + 1;
  const span = max - min; max += span * 0.04; min -= min < 0 ? span * 0.04 : 0;
  // The amounts up the left side take the room they need; the numbers at the lines' ends a narrow
  // strip at the right; the plot has the rest of the card's width.
  const ticks = Array.from({ length: 5 }, (_, i) => min + (max - min) * i / 4);
  const tickText = v => fmt(Math.round(v / 100) * 100, true).replace(/\.00$/, "");
  const axis = Math.min(96, Math.max(40, 12 + Math.ceil(Math.max(...ticks.map(v => tickText(v).length)) * 5.9)));
  const pad = { l: axis, r: labels ? 24 : 14, t: 12, b: 28 };
  const x = i => pad.l + (w - pad.l - pad.r) * i / (n - 1);
  const y = v => pad.t + (h - pad.t - pad.b) * (1 - (v - min) / (max - min));
  let g = "";
  for (const v of ticks) {
    const yy = y(v);
    g += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${yy}" y2="${yy}" class="grid"/><text x="${pad.l - 6}" y="${yy + 4}" font-size="10" text-anchor="end">${tickText(v)}</text>`;
  }
  g += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y(0)}" y2="${y(0)}" style="stroke:${min < 0 ? "var(--red)" : "var(--muted)"};stroke-dasharray:4 3;stroke-opacity:.8"/>`;
  const start = new Date(f.start + "T00:00:00");
  const step = n > 120 ? 30 : (n > 45 ? 14 : 7);
  for (let i = 0; i < n; i += step) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    g += `<text x="${x(i)}" y="${h - 9}" font-size="11" text-anchor="middle">${d.toLocaleDateString(LOCALE, { month: "short", day: "numeric" })}</text>`;
  }
  // Steps: a balance changes on the day something is paid or received.
  const stepPath = s => { let p = `M${x(0)},${y(s[0])}`; for (let i = 1; i < n; i++) p += ` H${x(i)} V${y(s[i])}`; return p; };
  if (showTotal) {
    g += `<path d="${stepPath(total)}" fill="none" style="stroke:var(--text);stroke-opacity:.55" stroke-width="2" stroke-dasharray="6 4"><title>${fcNum(f, "total")}. ${esc(tr("Total of the selected accounts"))}</title></path>`;
  }
  for (const a of accs) {
    const c = fcColor(f, a.id);
    g += `<path d="${stepPath(a.series)}" fill="none" style="stroke:${c};stroke-dasharray:${fcDash(f, a.id) || "none"}" stroke-width="2.4" stroke-linejoin="round"><title>${fcNum(f, a.id)}. ${esc(a.name)}</title></path>`;
    const lo = a.series.indexOf(Math.min(...a.series));
    if (a.series[lo] < 0) {
      g += `<circle cx="${x(lo)}" cy="${y(a.series[lo])}" r="5" style="fill:var(--red);stroke:var(--card);stroke-width:1.5"><title>${esc(a.name)} goes below zero: lowest ${fmt(a.series[lo], true)}</title></circle>`;
    }
  }
  // Each line's number at its end (moved apart where they'd overlap).
  if (labels) {
    const ends = accs.map(a => ({ y: y(a.series[n - 1]), t: String(fcNum(f, a.id)), c: fcColor(f, a.id) }));
    if (showTotal) ends.push({ y: y(total[n - 1]), t: String(fcNum(f, "total")), c: "var(--text)" });
    ends.sort((p1, p2) => p1.y - p2.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    // (pushed below the plot: move the whole stack up, keeping the spacing)
    const over = ends.length ? ends[ends.length - 1].y - (h - pad.b - 2) : 0;
    if (over > 0) for (const e of ends) e.y = Math.max(pad.t + 8, e.y - over);
    for (const e of ends) g += `<text x="${w - pad.r + 5}" y="${e.y + 4}" font-size="11" class="endlabel endnum" aria-hidden="true" style="fill:${e.c}">${esc(e.t)}</text>`;
  }
  // A scheduled item picked in the list: a line on its day, a dot where it moves each
  // ticked account it touches, and its name and amount beside the line.
  if (opts.mark) {
    const m = opts.mark, day = Math.max(0, Math.min(n - 1, m.day)), xx = x(day);
    g += `<line x1="${xx}" x2="${xx}" y1="${pad.t}" y2="${h - pad.b}" style="stroke:var(--text);stroke-opacity:.75;stroke-width:1.5;stroke-dasharray:5 3"/>`;
    for (const a of accs) {
      if (!m.accounts.includes(String(a.id))) continue;
      g += `<circle cx="${xx}" cy="${y(a.series[day])}" r="5.5" style="fill:${fcColor(f, a.id)};stroke:var(--card);stroke-width:2"><title>${esc(a.name)} after this: ${fmt(a.series[day], true)}</title></circle>`;
    }
    const right = xx < pad.l + (w - pad.l - pad.r) * 0.62;
    g += `<text x="${right ? xx + 7 : xx - 7}" y="${pad.t + 12}" font-size="12" text-anchor="${right ? "start" : "end"}" style="fill:var(--text);paint-order:stroke;stroke:var(--card);stroke-width:4px;stroke-linejoin:round">${esc(m.label)}</text>`;
    if (m.note) g += `<text x="${right ? xx + 7 : xx - 7}" y="${pad.t + 27}" font-size="11" text-anchor="${right ? "start" : "end"}" style="paint-order:stroke;stroke:var(--card);stroke-width:4px">${esc(m.note)}</text>`;
  }
  // (what a screen reader hears: the chart and its numbered lines by name)
  const said = accs.map(a => `${fcNum(f, a.id)} ${a.name}`).concat(showTotal ? [`${fcNum(f, "total")} ${tr("Total")}`] : []);
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" class="chart fcchart" role="img" aria-label="${esc(tr("Looking ahead") + ": " + said.join(", "))}">${g}</svg>`;
}
const SPENDING_TYPES = ["Checking", "Savings", "Cash", "Credit Card", "Line of Credit"];

// Which accounts the forecast chart shows: the ones ticked under Reports → Looking
// ahead (remembered per environment), or by default the money accounts you spend from.
// Which accounts Looking ahead shows (and whether it shows their total) is kept with your
// sign-in, per environment (or for all your environments together), so every browser and phone
// shows the same. A choice an older version kept in this browser is carried over once.
function fcKey() { return reportScopeAll() ? "all" : String(S.env); }
function fcSaved() {
  const v = S.ui && S.ui.forecast && S.ui.forecast[fcKey()];
  if (Array.isArray(v)) return v;
  try {
    const old = JSON.parse(localStorage.getItem("hl-forecast-" + fcKey()) || "null");
    if (Array.isArray(old)) { fcSave(old); return old; }
  } catch (e) { }
  return null;
}
function fcSave(list) {
  const key = fcKey();
  if (S.ui) S.ui.forecast = Object.assign({}, S.ui.forecast, { [key]: list });
  try { localStorage.removeItem("hl-forecast-" + key); } catch (e) { }
  api("PUT", "/api/settings", { forecast: { [key]: list } }).catch(() => { });
}
function fcTotal() {
  if (S.ui && typeof S.ui.forecast_total === "boolean") return S.ui.forecast_total;
  return localStorage.getItem("hl-forecast-total") !== "0";
}
function fcSaveTotal(on) {
  if (S.ui) S.ui.forecast_total = on;
  api("PUT", "/api/settings", { forecast_total: on }).catch(() => { });
}
function forecastChoice(f) {
  const shown = f.accounts.filter(a => a.has_activity || SPENDING_TYPES.includes(a.type));
  const allIds = shown.filter(a => SPENDING_TYPES.includes(a.type) && !a.liability).map(a => String(a.id));
  const valid = new Set(shown.map(a => String(a.id)));
  const saved = fcSaved();
  let chosen = (Array.isArray(saved) ? saved.map(String) : allIds).filter(id => valid.has(id));
  if (Array.isArray(saved) && saved.length && !chosen.length) chosen = allIds.slice();
  return { shown, allIds, chosen };
}

// ---------- HOME ----------
// Each person picks which cards their Home page shows, in which column and order.
const HOME_CARDS = { accounts: "Account list", due: "Bills & deposits due soon", recent: "Recent transactions",
  spending: "Where the money went this month", budget: "Budget", forecast: "Looking ahead" };
const HOME_DEFAULT = {
  cards: [{ id: "accounts", show: true, col: 1 }, { id: "due", show: true, col: 2 }, { id: "recent", show: true, col: 2 },
    { id: "spending", show: true, col: 3 }, { id: "budget", show: true, col: 3 }, { id: "forecast", show: true, col: 3 }],
  forecast_view: "table", forecast_days: 30, recent_count: 8, hide_zero: false, show_networth: true };
function homeLayout() {
  const h = (S.ui && S.ui.home) || {};
  const out = Object.assign(JSON.parse(JSON.stringify(HOME_DEFAULT)), h);
  out.cards = (h.cards || HOME_DEFAULT.cards).filter(c => HOME_CARDS[c.id]).map(c => Object.assign({}, c));
  for (const d of HOME_DEFAULT.cards) if (!out.cards.some(c => c.id === d.id)) out.cards.push(Object.assign({}, d));
  return out;
}
async function saveHome(home, extra) {
  setUi(myId(), await api("PUT", "/api/settings", Object.assign({ home }, extra || {})));
}

function homeForecast(f, H) {
  const rows = f.accounts.filter(a => SPENDING_TYPES.includes(a.type) && a.has_activity);
  if (!rows.length) return "";
  const chart = H.forecast_view === "chart";
  const toggle = `<span class="seg" role="group" aria-label="Show as">
      <button class="small ${chart ? "" : "on"}" data-fview="table" aria-pressed="${!chart}">Balances</button><button class="small ${chart ? "on" : ""}" data-fview="chart" aria-pressed="${chart}">Chart</button></span>`;
  let inner;
  if (chart) {
    const { chosen, allIds } = forecastChoice(f);
    const ids = chosen.length ? chosen : allIds;
    fcCharted(f, ids, fcTotal());
    const accs = f.accounts.filter(a => ids.includes(String(a.id)));
    inner = accs.length ? `<div id="homeFcChart" data-ids="${esc(JSON.stringify(ids))}"></div>
      <div class="small fc-legend" style="margin-top:4px">${accs.map(a => `<div class="fc-legi">${fcLineKey(f, a.id)}${esc(a.name)}${a.low < 0 ? ' <span class="pill red">below 0</span>' : ""}</div>`).join("")}${f._total ? `<div class="fc-legi">${fcLineKey(f, "total")}Total</div>` : ""}</div>
      <p class="small muted" style="margin-bottom:0">Same accounts as Reports → Looking ahead; tick others there.</p>`
      : `<div class="empty">No accounts chosen for the chart</div>`;
  } else {
    // (the four columns where the card has room; where it doesn't, each account stacks: see
    // fitBalances. Each figure carries its column's label for that form.)
    const fig = (label, v) => `<td class="num"><span class="fcb-l">${label}</span><span class="fcb-v">${v}</span></td>`;
    inner = `<div class="fcbal" id="homeFcBal"><table><tr class="fcb-head"><th>Account</th><th class="num">Now</th><th class="num">Lowest</th><th class="num">In ${f.days} days</th></tr>
    ${rows.map(a => `<tr><td class="fcb-name">${esc(a.name)}</td>${fig("Now", fmt(a.now))}
      ${fig("Lowest", `${fmt(a.low)}<div class="small muted">${niceDate(a.low_date)}</div>`)}${fig(`In ${f.days} days`, fmt(a.end))}</tr>`).join("")}</table></div>
    <p class="small muted" style="margin-bottom:0">From your scheduled bills, deposits and transfers; bills whose amount varies count at their average.</p>`;
  }
  return `<div class="card" data-card="forecast"><div class="head"><h2>Looking ahead: next ${f.days} days</h2><span style="display:flex;gap:10px;align-items:center">${toggle}<a href="#/reports" class="small" id="fcLink">Forecast</a></span></div>${inner}</div>`;
}

// Looking ahead's Balances on Home: the four-column table where the card gives it room; where it
// doesn't (a phone, or a skinny column on a wide screen), each account stacks: its name on a line of
// its own, then Now, Lowest (with its date) and In N days as labelled figures, each in full. It keys
// off the width the card is GIVEN, never the window's (as the due row does, Finding 61): stacked
// under 400px, or wherever the table would be wider than the card. Nothing scrolls sideways.
function fitBalances(box) {
  const fit = () => {
    box.classList.remove("stacked");
    const t = box.querySelector("table");
    if (box.clientWidth < 400 || (t && t.getBoundingClientRect().width > box.clientWidth + 1)) box.classList.add("stacked");
  };
  onWidth("balances", box, fit);
}

// Something laid out by the width its box is given (Looking ahead's Balances, its chart): done now and
// again whenever that width changes (a phone turned, a window resized, the layout changed). One
// observer per slot at a time: the next box in the same slot replaces the last one's, and an observer
// lets go of a box that has left the page.
const widthObservers = {};
function onWidth(slot, box, fn) {
  if (widthObservers[slot]) { widthObservers[slot].disconnect(); delete widthObservers[slot]; }
  if (!box) return;
  fn();
  if (!window.ResizeObserver) return;
  let w = box.clientWidth;
  const obs = new ResizeObserver(() => {
    if (!box.isConnected) { obs.disconnect(); if (widthObservers[slot] === obs) delete widthObservers[slot]; return; }
    if (box.clientWidth !== w) { w = box.clientWidth; fn(); }
  });
  obs.observe(box);
  widthObservers[slot] = obs;
}

// Looking ahead's chart (Home and Reports) drawn at the width its box is given, never stretched, and
// drawn again when that width changes. (A box that isn't laid out yet reports 0: the old 760 stands in.)
function fillForecastChart(box, draw) {
  onWidth("chart", box, () => { box.innerHTML = draw(Math.max(280, box.clientWidth || 760)); });
}

async function renderHome() {
  const on = drawing("home");
  const H = homeLayout();
  const showing = id => H.cards.some(c => c.id === id && c.show);
  const dueDays = (S.ui && S.ui.due_days) || 14;
  const sc = scopeQS();
  const [d, fc, upd] = await Promise.all([GET(`/api/summary?days=${dueDays}&recent=${H.recent_count || 8}${sc}`),
    showing("forecast") ? GET("/api/forecast?days=30" + sc)   /* (Home is a 30-day glance; Reports looks further) */.catch(() => null) : Promise.resolve(null),
    S.me.user.is_admin ? GET("/api/updates").catch(() => null) : Promise.resolve(null)]);
  if (!on()) return;
  refreshBackupState(d.backup);
  if (!d.accounts.length && !(d.shared_accounts || []).length) {
    view().innerHTML = `<h1>Welcome</h1><div class="card" style="max-width:640px">
      <h2>Let's set up your money file</h2>
      <p>Start by adding the accounts you want to keep track of: a checking account, savings, credit cards, loans or cash.
      Then type in transactions, or bring them in from a CSV or QIF file your bank lets you download.</p>
      <div class="toolbar"><button class="primary" id="firstAcct">Add an account</button><button id="sample">Try it with sample data</button></div>
      <p class="small muted">Backups go to a folder by default. Add your Nextcloud (or any WebDAV) under Backups.</p></div>`;
    q("#firstAcct").onclick = () => editAccount(null);
    q("#sample").onclick = async () => { await api("POST", "/api/sample"); await loadBasics(); render(); };
    return;
  }
  const b = d.budget;
  // The due card's items, tagged as Bills & Deposits tags them so Enter and the payee act the same way:
  // one kept in another environment is recorded there; a shared account's through its share.
  const elsewhere = u => u.env_id && u.env_id !== S.env ? { id: u.env_id, name: u.env_name } : null;
  const dueOwn = d.upcoming.filter(u => u.first).slice(0, 7).map(u => ({ ...u, _env: elsewhere(u) }));
  const dueShared = (d.shared_upcoming || []).filter(u => u.first).slice(0, 5).map(u => {
    const a = (d.shared_accounts || []).find(x => x.share_id === u.share_id) || {};
    return { ...u, _env: elsewhere(u), share_editable: u.can_edit,
      _sh: { share_id: u.share_id, env_id: u.share_env_id, can_edit: a.can_edit !== undefined ? a.can_edit : u.can_edit, shared_by: a.shared_by || "" } };
  });
  const cardHtml = {
    accounts: () => {
      // All environments together: each environment under its own heading (no tag on every row).
      const envIds = [...new Set(d.accounts.map(a => a.env_id).filter(Boolean))];
      const byEnv = envIds.length > 1 ? envIds.map(e => [d.accounts.find(a => a.env_id === e).env_name, d.accounts.filter(a => a.env_id === e)])
        : [["", d.accounts]];
      const block = accs => groupAccounts(accs)
        .map(([name, list]) => [name, list, H.hide_zero ? list.filter(a => nowBal(a) !== 0) : list])
        .filter(([, , vis]) => vis.length)
        .map(([name, list, vis]) => `<div class="acctgroup"><div class="gname">${esc(name)}</div>
        ${vis.map(a => `<a class="acctrow" href="#/accounts/${a.id}"${a.env_id && a.env_id !== S.env ? ` data-goenv="${a.env_id}" data-goacct="${a.id}"` : ""}><span>${esc(a.name)}</span><span class="num">${fmt(nowBal(a), false, a)}</span></a>`).join("")}
        <div class="acctrow small muted"><span>Total</span><span class="num">${sumByCur(list)}</span></div></div>`).join("");
      return `<div class="card" data-card="accounts">
      <div class="head"><h2>Account list</h2><a href="#/accounts" class="small">Manage</a></div>
      ${byEnv.map(([en, accs]) => (en ? `<h3 class="envhead" translate="no">${esc(en)}</h3>` : "") + block(accs)).join("")}
      ${sharedGroup(H.hide_zero ? (d.shared_accounts || []).filter(a => nowBal(a) !== 0) : (d.shared_accounts || []))}
      ${H.show_networth ? netWorthHtml(d) : ""}
    </div>`;
    },
    due: () => `<div class="card" data-card="due">
        <div class="head"><h2>Bills &amp; deposits due in ${dueDays} days</h2><a href="#/bills" class="small">See all</a></div>
        ${dueOwn.length ? dueList(dueOwn.map((u, i) => dueRow(u, "o:" + i, { account: true })).join(""))
          : `<div class="empty">Nothing due in the next ${dueDays} days</div>`}
        ${dueShared.length ? `<div class="gname small muted" style="margin:10px 0 2px;text-transform:uppercase;letter-spacing:.6px">Shared accounts</div>
          ${dueList(dueShared.map((u, i) => dueRow(u, "s:" + i, { account: true })).join(""))}` : ""}
      </div>`,
    recent: () => `<div class="card" data-card="recent">
        <div class="head"><h2>Recent transactions</h2></div>
        ${d.recent.length ? `<table>${d.recent.map(t => `<tr class="click" data-acct="${t.account_id}" data-acctenv="${t.env_id || ""}"><td class="small muted">${niceDate(t.date)}</td>
          <td>${esc(t.payee)}${envTag(t)}<div class="small muted">${esc(t.category_label || t.account_name)}</div></td><td class="num">${fmt(t.amount, false, t)}</td></tr>`).join("")}</table>`
          : `<div class="empty">No transactions yet</div>`}
      </div>`,
    spending: () => {
      const spendItems = topItems(d.spending, 7);
      return `<div class="card" data-card="spending">
        <div class="head"><h2>Where the money went this month</h2><a href="#/reports" class="small">Reports</a></div>
        <div class="chartwrap">${donut(spendItems, 160)}<div style="flex:1">${legend(spendItems)}</div></div>
      </div>`;
    },
    budget: () => {
      const dayFrac = b.days_in_month ? b.day_of_month / b.days_in_month : null;
      const overspent = b.rows.filter(r => r.kind === "expense" && r.budget > 0 && r.actual > r.budget);
      return `<div class="card" data-card="budget">
        <div class="head"><h2>Budget for ${esc(monthName(b.month))}</h2><a href="#/budget" class="small">Budget</a></div>
        <div style="display:flex;justify-content:space-between" class="small"><span>${b.mode === "schedule" ? "Paid out" : "Spent"} ${fmt(b.expense_actual, true)}</span><span class="muted">of ${fmt(b.expense_budget, true)}${b.mode === "schedule" ? " scheduled" : ""}</span></div>
        ${budgetBar(b.expense_actual, b.expense_budget, dayFrac)}
        <div style="display:flex;justify-content:space-between;margin-top:10px" class="small"><span>Income ${fmt(b.income_actual, true)}</span><span class="muted">of ${fmt(b.income_budget, true)} expected</span></div>
        ${budgetBar(b.income_actual, b.income_budget, null)}
        ${overspent.length ? `<p class="small" style="margin-bottom:0"><span class="pill red">${b.mode === "schedule" ? "More than expected" : "Over budget"}</span> ${overspent.map(r => esc(r.name)).join(", ")}</p>`
          : `<p class="small muted" style="margin-bottom:0">${b.mode === "schedule" ? "Everything paid so far is within what was expected." : "Every budget category is on track."}</p>`}
      </div>`;
    },
    forecast: () => fc ? homeForecast(fc, H) : "",
  };
  // Columns in order; a column with nothing in it is left out, and a column holding
  // only the account list stays narrow.
  const cols = [1, 2, 3].map(n => H.cards.filter(c => c.show && c.col === n))
    .map(list => ({ list, html: list.map(c => cardHtml[c.id]()).join("") }))
    .filter(c => c.html.trim());
  const template = cols.map(c => c.list.length === 1 && c.list[0].id === "accounts" && cols.length > 1 ? "300px" : "minmax(0,1fr)").join(" ");
  view().innerHTML = `
  <div class="pagehead"><h1>${new Date().toLocaleDateString(LOCALE, { weekday: "long", month: "long", day: "numeric" })}</h1>
    <a class="btn small primary" href="#/quick" title="Enter a purchase, deposit or transfer">+ Quick add</a>
    <button class="small" id="homeCustom" title="Choose which cards show here and where">Customize</button></div>
  <p class="small muted scopenote" title="Balances and net worth count entries dated today or earlier; each register shows every entry">As of today, ${niceDate(d.today || todayISO())}</p>
  ${updateNote(upd)}
  ${statementsDueNote(d.statements_due)}
  ${cols.length ? `<div class="grid home" style="--home-cols:${template}">${cols.map(c => `<div class="grid" style="align-content:start">${c.html}</div>`).join("")}</div>`
    : `<div class="card empty">Every card is hidden. <a href="#" id="homeCustom2">Customize</a> to show some again.</div>`}`;
  wireDueRows(view(), ref => (ref[0] === "s" ? dueShared : dueOwn)[+ref.slice(2)]);
  qa("[data-goenv]").forEach(a => a.onclick = async e => { e.preventDefault(); await goEnv(+a.dataset.goenv); location.hash = "#/accounts/" + a.dataset.goacct; });
  if (q("#fcLink")) q("#fcLink").onclick = () => { reportState.kind = "forecast"; };
  qa("tr[data-acct]").forEach(r => r.onclick = async () => { await goEnv(+r.dataset.acctenv); location.hash = "#/accounts/" + r.dataset.acct; });
  q("#homeCustom").onclick = () => customizeHome();
  wireStatementsDue();
  if (q("#homeUpd")) q("#homeUpd").onclick = () => updateNow(upd);
  if (q("#homeCustom2")) q("#homeCustom2").onclick = e => { e.preventDefault(); customizeHome(); };
  qa("[data-fview]").forEach(btn => btn.onclick = async () => {
    if (H.forecast_view === btn.dataset.fview) return;
    try { await saveHome(Object.assign({}, H, { forecast_view: btn.dataset.fview })); renderHome(); }
    catch (e) { toast(e.message, true); }
  });
  fitBalances(q("#homeFcBal"));
  const fcBox = q("#homeFcChart");
  if (fcBox && fc) {
    const ids = JSON.parse(fcBox.dataset.ids);
    fillForecastChart(fcBox, w => forecastChart(fc, ids, { w, h: 210, total: fcTotal() }));
  } else onWidth("chart", null);
  // Came here from Settings → Customize Home.
  if (S.openCustomize) { S.openCustomize = false; customizeHome(); }
}

// The Customize window: show or hide each card, pick its column, move it up or down,
// and a few choices inside cards. Saved for the person signed in.
async function customizeHome() {
  let H = homeLayout();
  const colName = ["", "Left", "Middle", "Right"];
  const listHtml = () => `<table class="hc-list"><tr><th>Show</th><th>Card</th><th>Column</th><th class="num">Order</th></tr>
    ${H.cards.map((c, i) => `<tr><td><input type="checkbox" data-hshow="${i}" id="hs-${c.id}" ${c.show ? "checked" : ""}></td>
      <td><label for="hs-${c.id}">${esc(HOME_CARDS[c.id])}</label></td>
      <td><select data-hcol="${i}" aria-label="Column for ${esc(HOME_CARDS[c.id])}">${[1, 2, 3].map(n => `<option value="${n}" ${c.col === n ? "selected" : ""}>${colName[n]}</option>`).join("")}</select></td>
      <td class="num" style="white-space:nowrap"><button type="button" class="small" data-hup="${i}" ${i ? "" : "disabled"} title="Move up" aria-label="Move ${esc(HOME_CARDS[c.id])} up">↑</button>
        <button type="button" class="small" data-hdown="${i}" ${i < H.cards.length - 1 ? "" : "disabled"} title="Move down" aria-label="Move ${esc(HOME_CARDS[c.id])} down">↓</button></td></tr>`).join("")}</table>`;
  const body = `<p class="small muted" style="margin-top:0">Your choices only change your own Home page. Cards in the same column show top to bottom in this order; on a narrow screen the columns stack.</p>
    <div id="hcList">${listHtml()}</div>
    <div class="form" style="margin-top:14px">
      <div><label>Looking ahead shows</label><select id="hcFview"><option value="table" ${H.forecast_view === "table" ? "selected" : ""}>Balances</option><option value="chart" ${H.forecast_view === "chart" ? "selected" : ""}>Chart</option></select></div>
      <div><label>Bills due within</label><input id="hcDue" class="num" style="width:80px" value="${(S.ui && S.ui.due_days) || 14}"> <span class="small muted">days</span></div>
      <div><label>Recent transactions</label><select id="hcRecent">${[5, 8, 10, 15, 20].map(n => `<option ${H.recent_count === n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="wide"><label class="check"><input type="checkbox" id="hcZero" ${H.hide_zero ? "checked" : ""}> Hide accounts with a zero balance in the account list</label></div>
      <div class="wide"><label class="check"><input type="checkbox" id="hcNet" ${H.show_networth ? "checked" : ""}> Show net worth under the account list</label></div>
    </div>`;
  // Keep what was ticked before redrawing the list after a move.
  const readList = () => {
    qa("[data-hshow]").forEach(c => { H.cards[+c.dataset.hshow].show = c.checked; });
    qa("[data-hcol]").forEach(s => { H.cards[+s.dataset.hcol].col = +s.value; });
  };
  const wire = () => {
    const move = (i, j) => { readList(); const t = H.cards[i]; H.cards[i] = H.cards[j]; H.cards[j] = t; q("#hcList").innerHTML = listHtml(); wire(); };
    qa("[data-hup]").forEach(btn => btn.onclick = () => { const i = +btn.dataset.hup; move(i, i - 1); q(`[data-hup="${Math.max(0, i - 1)}"]`).focus(); });
    qa("[data-hdown]").forEach(btn => btn.onclick = () => { const i = +btn.dataset.hdown; move(i, i + 1); q(`[data-hdown="${Math.min(H.cards.length - 1, i + 1)}"]`).focus(); });
  };
  const p = dialog("Customize Home", body, [
    { label: "Standard layout", action: async () => {
      setUi(myId(), await api("PUT", "/api/settings", { home: null }));
      toast("Home page back to the standard layout"); renderHome(); return true;
    } },
    { label: "Cancel" },
    { label: "Save", cls: "primary", action: async () => {
      readList();
      const home = Object.assign({}, H, {
        forecast_view: q("#hcFview").value, recent_count: +q("#hcRecent").value,
        hide_zero: q("#hcZero").checked, show_networth: q("#hcNet").checked });
      await saveHome(home, { due_days: q("#hcDue").value });
      toast("Home page saved"); renderHome(); return true;
    } },
  ]);
  wire();
  return p;
}

// ---------- ACCOUNTS ----------
// What's connected to an account, in words: "2 scheduled bills and 1 promotion" ("" for nothing).
function connectedWords(n) {
  return [n.bills && tr(n.bills === 1 ? "1 scheduled bill" : `${n.bills} scheduled bills`),
    n.promos && tr(n.promos === 1 ? "1 promotion" : `${n.promos} promotions`)].filter(Boolean).join(` ${tr("and")} `);
}
// Before an account is deleted: what happens to the bills it pays and the deposits into it, then "keep"
// or "drop" what's connected to it (asked only when something is), or nothing when it's called off.
async function askDeleteAccount(a, text) {
  const n = await GET(`/api/accounts/${a.id}/connected`), what = connectedWords(n);
  const also = [
    n.reminders && (n.reminders === 1 ? "1 scheduled bill is paid from this account. It will become a reminder, so you can point it at another account later."
      : `${n.reminders} scheduled bills are paid from this account. They will become reminders, so you can point them at another account later.`),
    n.deposits && (n.deposits === 1 ? "1 scheduled deposit goes into this account and will be deleted with it."
      : `${n.deposits} scheduled deposits go into this account and will be deleted with it.`),
  ].filter(Boolean).map(x => `<p class="delalso">${esc(tr(x))}</p>`).join("");
  if (!what) return (await confirmBox(text, also)) ? "keep" : null;
  return dialog("Please confirm", `<p>${esc(text)}</p>${also}
    <p id="delConnected"><b>${esc(tr(`Connected to it: ${what}. Keep or drop?`))}</b></p>
    <ul class="small muted">${n.bills ? `<li>${esc(tr("A bill you keep stays scheduled as a plain bill. One you drop stops, and what you paid stays on record."))}</li>` : ""}
    ${n.promos ? `<li>${esc(tr("A promotion you keep stays in the tracker under this account's name. One you drop is removed."))}</li>` : ""}</ul>`,
  [{ label: "Cancel", value: null }, { label: "Delete and drop", cls: "danger", value: "drop" }, { label: "Delete and keep", cls: "primary", value: "keep" }]);
}
// Asks, then deletes. False: called off.
async function deleteAccount(a) {
  const how = await askDeleteAccount(a, `Delete "${a.name}" and all of its transactions? Close it instead to keep its history.`);
  if (!how) return false;
  // (the question took the window over: what follows is said in toasts and questions of its own)
  try { await api("DELETE", `/api/accounts/${a.id}?drop=${how === "drop" ? 1 : 0}`); }
  catch (e) {
    if (e.field !== "connected") { toast(e.message, true); return true; }
    if (!(await confirmBox(e.message + " Delete it anyway?"))) return true;
    try { await api("DELETE", `/api/accounts/${a.id}?end=1&drop=${how === "drop" ? 1 : 0}`); } catch (e2) { toast(e2.message, true); return true; }
  }
  await loadBasics(); location.hash = "#/accounts"; render(); toast("Account deleted"); return true;
}
// opts (Package G): { pendingAsset } an asset to make together with this line of credit;
// { close } opened to close it: the box is ticked, and what that drops is said; { focus } a field to go to;
// { linkAsset } an asset to attach it to (made from the asset's settings); { asset } a new asset's
// details filled in (its kind).
async function editAccount(acc, newType, opts) {
  if (acc && acc.has_loan) return editLoan(acc);
  opts = opts || {};
  const a = acc || Object.assign({ name: "", type: newType || "Checking", opening_balance: 0, opening_date: todayISO() },
    opts.linkAsset ? { details: { asset_id: opts.linkAsset } } : {}, opts.asset || {});
  const isLiab = t => (S.meta.liability_types || []).includes(t);
  // A card can be paid from an account in another environment in view (see pickScope), when the person owns
  // both or the two accounts are connected. The one that pays it now shows whatever is in view.
  const scope = S.shareCtx ? [] : await pickScope(), d0 = a.details || {}, paysNow = pickVal(d0.pay_from_env_id || S.env, d0.pay_from_account_id);
  const here = scope.find(g => g.env === S.env) || { env: S.env, list: accountsHere(), owner: envRole() === "owner" };
  const pairs = acc && canEdit() ? await pickPairs(scope, pickVal(S.env, a.id), {}) : (x, g) => g.env === S.env || g.owner && here.owner;
  const paysFrom = { now: paysNow, name: "", scope: (scope.includes(here) ? scope : [here, ...scope]).map(g => ({ ...g,
    list: g.list.filter(x => !(g.env === S.env && x.id === a.id) && (pickVal(g.env, x.id) === paysNow || !x.liability && pairs(x, g))) })).filter(g => g.list.length) };
  if (paysNow && !(pickOf(paysFrom.scope, paysNow) || {}).a) {
    const from = d0.pay_from_env_id && d0.pay_from_env_id !== S.env ? await GET(`/api/envs/${d0.pay_from_env_id}/accounts`).catch(() => []) : S.accounts.concat(S.detailCards);
    paysFrom.name = (from.find(x => x.id === d0.pay_from_account_id) || {}).name || tr("An account in another environment");
  }
  // Closing drops what's connected to the account: said as soon as "Account is closed" is ticked.
  const drops = acc && !a.closed ? connectedWords(await GET(`/api/accounts/${a.id}/connected`)) : "";
  // Once saved, an account never becomes a physical asset, nor stops being one (Mike's rulings, 2026-12-29 and
  // 12-30; the server refuses it too): only the types and kinds on its own side are offered.
  const wasKind = d0.asset_kind || "", physical = PHYSICAL_KINDS.includes(wasKind) && a.type === "Asset";
  const types = S.meta.account_types.filter(t => !acc || !physical || t === "Asset");
  const kinds = ASSET_KINDS.filter(([k]) => !acc || PHYSICAL_KINDS.includes(k) === physical);
  if (acc && a.type === "Asset" && !wasKind) kinds.unshift(["", "(not chosen)"]);
  const kindNow = acc ? wasKind : wasKind || "property";
  const body = `<div class="form">
    <div class="wide"><label class="req">Account name</label><input name="name" value="${esc(a.name)}" required${acc ? "" : ` placeholder="${esc(tr("State Bank Checking - 1234"))}"`}></div>
    <div><label>Type</label><select name="type">${types.map(t => `<option ${t === a.type ? "selected" : ""}>${t}</option>`).join("")}</select></div>
    <div class="d-assetkind"><label>What kind of asset?</label><select name="d_asset_kind">${kinds.map(([k, l]) =>
      `<option value="${k}" ${kindNow === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${acc ? `<div class="small muted" id="kindFixed" style="margin-top:3px">${physical ? "It stays a physical asset. If it was set up wrong, delete it and add it again."
        : "To track a home, a car or another physical thing, add it as a new account."}</div>` : ""}</div>
    <div class="d-tracked"><label id="obLabel">Opening balance</label><input name="opening_balance" class="num" data-signed value="${dollars(isLiab(a.type) ? -a.opening_balance : a.opening_balance)}"></div>
    <div class="d-tracked"><label>As of</label><input type="date" name="opening_date" value="${esc(a.opening_date)}"></div>
    <div><label>Currency</label><select name="currency" title="The money this account is kept in">${curOptions(a.currency || homeCur())}</select></div>
    <div class="wide"><label>Notes</label><input name="notes" value="${esc(a.notes || "")}"></div>
    <input type="hidden" name="favorite" value="${a.favorite ? "1" : ""}">
    ${acc ? `<div><label class="check"><input type="checkbox" name="closed" ${a.closed ? "checked" : ""}> Account is closed</label></div>
    ${drops ? `<div class="notice wide" id="closeDrops" style="grid-column:1/-1" hidden>${esc(tr(`Closing this account will also drop ${drops} connected to it.`))}</div>` : ""}` : ""}
    ${assetLinkHtml((a.details || {}).asset_id, opts.pendingAsset)}
    ${acc && acc.sale_id ? "" : assetLoansHtml(acc || {})}
  </div><p class="small muted"><span class="d-tracked">For credit cards and loans, enter what you owe as a positive number.</span> <span class="req-note"><b>*</b> must be filled in.</span></p>
  ${accountDetailsForm(a, paysFrom)}`;
  const btns = [{ label: "Cancel" }];
  const ownedElsewhere = (S.me.envs || []).filter(e => e.role === "owner" && e.id !== S.env);
  // Moving accounts between environments: an Everything feature.
  if (acc && envRole() === "owner" && ownedElsewhere.length && !simpleMode()) btns.unshift({
    label: "Move to another environment…", action: async () => { setTimeout(() => moveAccountsDialog(acc.id), 0); return true; } });
  if (acc) btns.unshift({
    label: "Delete account", cls: "danger", action: () => deleteAccount(a)
  });
  btns.push({
    label: acc ? "Save" : "Add account", cls: "primary", action: async (root) => {
      const f = formData(root);
      // Detail fields are named d_<field>: gathered into one "details" object.
      f.details = {};
      for (const k of Object.keys(f)) if (k.startsWith("d_")) { f.details[k.slice(2)] = f[k]; delete f[k]; }
      // (a card paid from an account in another environment says which: see pickVal)
      const pf = pickOf(paysFrom.scope, f.details.pay_from_account_id);
      if (pf && pf.env !== S.env) Object.assign(f.details, { pay_from_env_id: pf.env, pay_from_account_id: pf.id });
      let ob = parseAmount(f.opening_balance) || 0;
      if (isLiab(f.type)) ob = -Math.abs(ob);
      f.opening_balance = ob.toFixed(2);
      if (f.type === "Credit Card" && f.details.card_mode === "details") {
        // Details only: what isn't asked isn't sent, so what was there before stays as it was.
        for (const k of ["opening_balance", "opening_date"]) delete f[k];
        for (const k of ["purpose_category_id", "statement_day", "auto_pay", "pay_from_account_id", "pay_from_env_id", "pay_mode", "pay_amount"]) delete f.details[k];
      }
      // Linked assets: a line of credit's asset (existing, none, or made with it); a new asset's loan.
      const loanLink = f.loan_link;
      for (const k of ASSET_LINK_FIELDS.concat(["loan_link"])) delete f[k];
      if (LINKABLE_TYPES.includes(f.type)) {
        const l = assetLinkRead(root, opts.pendingAsset);
        if (l.new_asset) f.new_asset = l.new_asset; else if ("asset_id" in l) f.details.asset_id = l.asset_id;
      } else delete f.details.asset_id;
      if (f.type === "Asset" && !acc && (loanLink === "newloan" || loanLink === "newloc")) {
        // The loan or line of credit is made right after, in its own form; both are saved together then.
        if (!String(f.name || "").trim()) { const e = new Error(tr("Give the asset a name")); e.field = "name"; throw e; }
        const pending = { name: f.name.trim(), type: "Asset", opening_balance: f.opening_balance, opening_date: f.opening_date,
          currency: f.currency, notes: f.notes, details: f.details };
        nextForm(() => loanLink === "newloan" ? editLoan(null, "", { _pendingAsset: pending })
          : editAccount(null, "Line of Credit", { pendingAsset: pending }));
        return true;
      }
      if (f.type === "Asset" && !acc && loanLink && /^\d+$/.test(loanLink)) f.link_to = [+loanLink];
      if (opts.linkAsset && f.type === "Asset") f.link_to = [opts.linkAsset];
      const r = acc ? await api("PUT", "/api/accounts/" + a.id, f) : await api("POST", "/api/accounts", f);
      if (CREATING) CREATING.saved = true;
      await loadBasics(); location.hash = "#/accounts/" + r.id; render(); toast("Account saved");
    }
  });
  const p = dialog(acc ? "Account details" : "New account", body, btns);
  const sel = q("#dlgBody select[name=type]");
  const upd = () => {
    q("#obLabel").textContent = tr(isLiab(sel.value) ? "Amount owed" : sel.value === "Asset" ? "Current value" : "Opening balance");
    showDetailParts(sel.value);
    if (sel.value === "Loan" && (!acc || !acc.tx_count)) {
      // Loans get their own form: terms, payment split, schedule.
      const name = q("#dlgBody [name=name]").value;
      document.getElementById("dlg").close();
      nextForm(() => editLoan(acc, name));
    }
  };
  sel.onchange = upd; upd();
  wireDetailsForm();
  const cd = q("#closeDrops");
  if (cd) q("#dlgBody [name=closed]").addEventListener("change", e => { cd.hidden = !e.target.checked; });
  if (opts.close) q("#dlgBody [name=closed]").click();
  if (opts.focus) { q("#dlgBody .acct-more").open = true; q(`#dlgBody [name=${opts.focus}]`).focus(); }
  // A card that has only ever been details only starts being tracked today, like a new card.
  if (a.details_only && !a.tx_count && !a.opening_balance) qa("#dlgBody [name=d_card_mode]").forEach(r => r.addEventListener("change", () => {
    if (r.value !== "details") q("#dlgBody [name=opening_date]").value = todayISO();
  }));
  // Linked assets: the kind drives the asset's fields; a line of credit's asset; an asset's loans.
  const root = q("#dlgBody");
  const kindSel = q("[name=d_asset_kind]", root);
  if (kindSel) kindSel.addEventListener("change", () => showDetailParts(sel.value));
  wireAssetLink(root, q("[name=name]", root));
  if (acc && acc.type === "Asset" && !acc.sale_id) {
    const after = async msg => { await loadBasics(); toast(msg); document.getElementById("dlg").close();
      const fresh = S.accounts.find(x => x.id === acc.id); render(); if (fresh) setTimeout(() => editAccount(fresh), 0); };
    qa("[data-detach]", root).forEach(b => b.onclick = async () => {
      try { await api("POST", `/api/accounts/${b.dataset.detach}/asset-link`, { asset_id: null }); await after(tr("Detached")); }
      catch (e) { toast(e.message, true); }
    });
    if (q("#attachBtn", root)) q("#attachBtn", root).onclick = async () => {
      const v = q("#attachSel", root).value;
      if (!v) return;
      try { await api("POST", `/api/accounts/${v}/asset-link`, { asset_id: acc.id }); await after(tr("Attached")); }
      catch (e) { toast(e.message, true); }
    };
    q("#newLoanFor", root).onclick = () => { document.getElementById("dlg").close(); setTimeout(() => editLoan(null, "", { asset_id: acc.id }), 0); };
    q("#newLocFor", root).onclick = () => { document.getElementById("dlg").close(); setTimeout(() => editAccount(null, "Line of Credit", { linkAsset: acc.id }), 0); };
  }
  return p;
}

// Move accounts to another environment this person owns (e.g. Personal → Household),
// with everything that belongs to them. What will happen is shown before anything moves.
async function moveAccountsDialog(firstId) {
  const targets = (S.me.envs || []).filter(e => e.role === "owner" && e.id !== S.env);
  const here = (S.me.envs.find(e => e.id === S.env) || {}).name || "this environment";
  const accs = S.accounts.concat(S.detailCards).filter(a => !a._shared);
  const body = `<p>Move accounts from <b>${esc(here)}</b> to another environment you own, with all their transactions, scheduled items,
      categories and payees. Its members then see and own them; they leave ${esc(here)}.</p>
    <div class="form"><div class="wide"><label>Move to</label><select name="to">${targets.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></div></div>
    <div style="margin-top:10px"><b class="small">Accounts to move</b>
      <div class="movelist">${accs.map(a => `<label class="check"><input type="checkbox" data-macc="${a.id}" ${a.id === firstId ? "checked" : ""}> ${esc(a.name)} <span class="small muted">${esc(a.type)}</span></label>`).join("")}</div></div>
    <div id="movePlan" class="small" style="margin-top:10px"></div>`;
  let checked = null;
  const pick = root => ({ to: +q("[name=to]", root).value, accounts: qa("[data-macc]", root).filter(c => c.checked).map(c => +c.dataset.macc) });
  return dialog("Move to another environment", body, [{ label: "Cancel" }, { label: "Check what moves", cls: "primary", action: async root => {
    const want = pick(root);
    const key = JSON.stringify(want);
    if (checked !== key) {
      const pl = await api("POST", "/api/accounts/move/plan", want);
      checked = key;
      q("#movePlan", root).innerHTML = `<div class="notice" style="margin:0">
          <div>Moving to <b>${esc(pl.to_env_name)}</b>: ${pl.accounts.map(a => `<b>${esc(a.name)}</b> (${a.transactions} entries)`).join(", ")}${pl.bills ? `, with ${pl.bills} scheduled item${pl.bills === 1 ? "" : "s"}` : ""}.</div>
          ${pl.transfers_to_staying.length ? `<div style="margin-top:6px">Transfers to accounts staying in ${esc(here)} become transfers between environments (a connection is made for them):
            ${pl.transfers_to_staying.map(t => `${esc(t.moving)} ↔ ${esc(t.staying)} (${t.count})`).join(", ")}. If ${esc(pl.to_env_name)} should have those too, tick them above.</div>` : ""}
          ${pl.shares_ending ? `<div style="margin-top:6px">${pl.shares_ending} share${pl.shares_ending === 1 ? "" : "s"} into ${esc(pl.to_env_name)} end: the account lives there now.</div>` : ""}
          ${(pl.escrow_left_behind || []).length ? `<div style="margin-top:6px"><span class="pill amber">${esc(tr("Escrow"))}</span> ${pl.escrow_left_behind.map(e =>
            `${esc(tr(`The loan ${e.loan} keeps its escrow in ${e.escrow}.`))}`).join(" ")} ${esc(tr("Tick that account above to move them together, or drop the escrow link: the loan then has no escrow account until you choose one."))}
            <label class="check" style="margin-top:4px"><input type="checkbox" id="dropEscrow"> ${esc(tr("Drop the escrow link"))}</label></div>` : ""}
          <div style="margin-top:6px">A backup is made first. Choose <b>Move now</b> to go ahead.</div></div>`;
      q("#dlgFoot button.primary").textContent = "Move now";
      qa("[data-macc], [name=to]", root).forEach(x => x.onchange = () => { checked = null; q("#movePlan", root).innerHTML = ""; q("#dlgFoot button.primary").textContent = "Check what moves"; });
      return false;
    }
    const drop = q("#dropEscrow", root);
    if (drop && !drop.checked) { toast(tr("A loan and its escrow account would end up in different environments. Move them together, or choose to drop the escrow link"), true); return false; }
    const btn = q("#dlgFoot button.primary"); btn.disabled = true; btn.textContent = "Moving…";
    try {
      const r = await api("POST", "/api/accounts/move", Object.assign({ drop_escrow: !!(drop && drop.checked) }, want));
      await loadBasics();
      toast(`Moved ${r.moved.join(", ")} to ${r.to}` + ((r.escrow_links_dropped || []).length
        ? ". " + tr(`Escrow link dropped for ${r.escrow_links_dropped.map(e => e.loan).join(", ")}`) : ""));
      location.hash = "#/accounts"; render();
    } finally { btn.disabled = false; }
  } }]);
}

// Optional account details, as Moneydance keeps them: bank, numbers, website, rate;
// for credit cards the limit, statement and due days, a card payment kept on the
// schedule, and whether purchases on the card are tracked.
const CARD_TYPES = ["Credit Card", "Line of Credit"];
const CARD_NETWORKS = ["Visa", "Mastercard", "American Express", "Discover", "Other"];
const BANK_TYPES = ["Checking", "Savings", "Money Market", "CD"];
// Accounts whose value moves with what they hold: "Update value" (investments are reminded monthly).
const VALUE_TYPES = ["Investment", "Retirement", "Asset"];
const VALUE_REMIND_TYPES = ["Investment", "Retirement"];
// Balance checkpoints (the balance the bank shows, at its place in the register): these accounts only.
const CHECKPOINT_TYPES = ["Checking", "Savings", "Cash"];
function accountDetailsForm(a, paysFrom) {
  const d = a.details || {};
  const has = Object.keys(d).some(k => d[k] !== "" && d[k] !== false && d[k] != null);
  const mode = d.pay_mode || "varies";
  // Not chosen yet: the first checking account here.
  const payFrom = paysFrom.now || String((accountsHere().find(x => x.type === "Checking") || {}).id || "");
  const sources = (paysFrom.name ? `<option value="${payFrom}" selected translate="no">${esc(paysFrom.name)}</option>` : "") + pickOptions(paysFrom.scope, payFrom);
  // Folded in Simple (remembered per person); a hint says when something in it is filled in.
  return `<details class="acct-more more-fold" data-fold="account" ${foldOpen("account") ? "open" : ""}><summary>More details <span class="small muted">(optional)</span>${has ? ' <span class="fold-hint" title="Something in here is filled in">● filled in</span>' : ""}</summary>
    <div class="form" style="margin-top:8px">
      <div class="wide d-fin"><label>Bank or company</label><input name="d_institution" value="${esc(d.institution || "")}"></div>
      <div class="wide"><label id="lblWebsite">Website to sign in or pay</label><input name="d_website" type="url" inputmode="url" placeholder="https://www.example.com" value="${esc(d.website || "")}"></div>
      <div class="d-fin"><label>Account number</label><input name="d_account_number" autocomplete="off" value="${esc(d.account_number || "")}"></div>
      <div class="d-bank"><label>Routing number</label><input name="d_routing_number" inputmode="numeric" maxlength="9" autocomplete="off" value="${esc(d.routing_number || "")}"></div>
      <div class="d-fin"><label>Phone</label><input name="d_phone" type="tel" value="${esc(d.phone || "")}"></div>
      <div class="d-fin"><label>Interest rate (%)</label><input name="d_interest_rate" class="num" value="${d.interest_rate != null ? esc(d.interest_rate) : ""}"></div>
      <div class="d-renew"><label>Expiry or renewal date</label><input type="date" name="d_renewal_date" value="${esc(d.renewal_date || "")}"></div>
      <div class="wide" style="grid-column:1/-1"><label id="lblContact">Contact or address</label><input name="d_contact" value="${esc(d.contact || "")}"></div>
    </div>
    <div class="d-value">
      <label class="check" style="margin-top:10px"><input type="checkbox" name="d_value_reminder" ${(d.value_reminder != null ? d.value_reminder : VALUE_REMIND_TYPES.includes(a.type || "")) ? "checked" : ""}>
        Remind me each month to update its value</label>
      <div class="small muted" style="margin-left:24px">Its value changes with what it holds, and MoneyThistle doesn't look values up: type it in from
        the statement or website with <b>Update value</b> in the account.</div>
    </div>
    <div class="d-hsa">
      <label class="check" style="margin-top:10px"><input type="checkbox" name="d_hsa" ${d.hsa ? "checked" : ""}> This is a Health Savings Account (HSA)</label>
      <div class="d-hsa-more" style="margin:4px 0 0 24px">
        <div class="small" style="margin-bottom:2px">Who puts money in?</div>
        <label class="check"><input type="radio" name="d_hsa_source" value="personal" ${(d.hsa_source || "personal") === "personal" ? "checked" : ""}> I do, from my own account, after tax (I deduct it on my return)</label>
        <label class="check"><input type="radio" name="d_hsa_source" value="employer" ${d.hsa_source === "employer" ? "checked" : ""}> My employer, or through payroll before tax (it's on my W-2)</label>
        <p class="small muted" style="margin:2px 0 0">The tax report (Reports → Taxes) lists money in and out of every HSA and adds them all up against the year's IRS limit.</p>
        <p class="small muted" style="margin:2px 0 0">Its type: <b>Savings</b> for an HSA kept as cash (spent with its card), <b>Investment</b> for one that's
          invested (then update its value now and then). One with both can be two accounts, each marked as an HSA.</p>
      </div>
    </div>
    <div class="d-card">
      <h3 style="margin:14px 0 4px">Credit card</h3>
      <div class="form">
        <div class="wide d-tracked" style="grid-column:1/-1"><label>What is this card used for?</label>
          <select name="d_purpose_category_id">${catOptions(d.purpose_category_id, { full: true, blank: "Everything (general purpose)" })}</select>
          <div class="small muted" style="margin-top:2px">Pick a category if the card is only for one kind of spending (HSA-eligible care, giving, a business...): its purchases and statements go there unless you choose another, and a tax-related category puts them in the tax report. A statement split by category leaves the rest here.</div></div>
        <div><label>Credit limit</label><input name="d_credit_limit" class="num" value="${d.credit_limit ? dollars(d.credit_limit) : ""}"></div>
        <div class="d-tracked"><label>Statement closes on day</label><input name="d_statement_day" class="num" inputmode="numeric" placeholder="1-31" value="${esc(d.statement_day || "")}"></div>
        <div><label id="lblDueDay">Payment due on day</label><input name="d_due_day" class="num" inputmode="numeric" placeholder="1-31" value="${esc(d.due_day || "")}"></div>
        <div><label>Expires (month / year)</label><span class="expiry"><input name="d_expiry_month" class="num" inputmode="numeric" maxlength="2" placeholder="MM" aria-label="Expiry month" value="${d.expiry_month ? String(d.expiry_month).padStart(2, "0") : ""}"> /
          <input name="d_expiry_year" class="num" inputmode="numeric" maxlength="4" placeholder="YYYY" aria-label="Expiry year" value="${esc(d.expiry_year || "")}"></span></div>
        <div><label>Name on card</label><input name="d_name_on_card" maxlength="100" autocomplete="off" value="${esc(d.name_on_card || "")}"></div>
        <div><label>Security code</label><input name="d_security_code" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(d.security_code || "")}"></div>
        <div><label>PIN</label><input name="d_card_pin" inputmode="numeric" maxlength="8" autocomplete="off" value="${esc(d.card_pin || "")}"></div>
        <div><label>Card network</label><select name="d_card_network"><option value="">(not recorded)</option>${CARD_NETWORKS.map(n =>
          `<option${n === "Other" ? "" : ' translate="no"'}${n === d.card_network ? " selected" : ""}>${n}</option>`).join("")}</select></div>
        <div class="wide" style="grid-column:1/-1"><label>Billing address</label><textarea name="d_billing_address" rows="3" maxlength="300" autocomplete="off">${esc(d.billing_address || "")}</textarea>
          <label class="check"><input type="checkbox" name="d_billing_same_as_home" ${d.billing_same_as_home ? "checked" : ""}> Same as home address</label>
          <div class="small muted" id="billingNote" hidden>${curEnv().owner_has_home_address ? "The address comes from the profile of this environment's owner."
            : "This environment's owner hasn't recorded a home address in their profile."}</div></div>
      </div>
      <p class="small muted" style="margin:4px 0 0">For the last day of the month, enter <b>31</b>: shorter months use their last day (Feb 28 or 29, Apr 30...). The same goes for 29 and 30 in February.</p>
      <div class="d-tracked"><label class="check" style="margin-top:10px"><input type="checkbox" name="d_auto_pay" ${d.auto_pay ? "checked" : ""}> Keep the card payment on my Bills &amp; Deposits schedule, every month on the due day</label>
      <div class="d-autopay" style="margin:6px 0 0 24px">
        <div class="form">
          <div><label class="req">Pay from</label><select name="d_pay_from_account_id">${sources || `<option value="">(add a checking or savings account first)</option>`}</select>
            ${paysFrom.scope.length > 1 ? `<div class="small muted" style="margin-top:2px">An account in another environment works too: the payment is kept there, and shows here as well.</div>` : ""}</div>
          <div><label id="lblPayAmt">Amount</label><input name="d_pay_amount" class="num" placeholder="0.00" value="${d.pay_amount ? dollars(d.pay_amount) : ""}"></div>
        </div>
        <label class="check"><input type="radio" name="d_pay_mode" value="varies" ${mode === "varies" ? "checked" : ""}> It varies: expect the average of what I've paid (the amount above until then)</label>
        <label class="check"><input type="radio" name="d_pay_mode" value="fixed" ${mode === "fixed" ? "checked" : ""}> The same amount each month (the amount above)</label>
        <label class="check"><input type="radio" name="d_pay_mode" value="full" ${mode === "full" ? "checked" : ""}> The full balance the card owes (best with purchases tracked)</label>
      </div></div>
      <div style="margin-top:10px"><b class="small">How do you keep this card?</b></div>
      <label class="check"><input type="radio" name="d_card_mode" value="statement" ${cardMode(d) === "statement" ? "checked" : ""}> I enter the statement balance each month</label>
      <p class="small muted" style="margin:0 0 4px 24px">One entry a month brings the card to what the statement says it owes; paying the card brings it back down. With the closing day filled in, Home reminds you once the statement has closed.</p>
      <label class="check"><input type="radio" name="d_card_mode" value="purchases" ${cardMode(d) === "purchases" ? "checked" : ""}> I enter each purchase</label>
      <p class="small muted" style="margin:0 0 0 24px">The scheduled-items Budget then shows this month's charges as pending (paid later, through the card payment) without counting them twice.</p>
      <div class="d-detailsmode"><label class="check"><input type="radio" name="d_card_mode" value="details" ${cardMode(d) === "details" ? "checked" : ""}> Details only</label>
      <p class="small muted" style="margin:0 0 0 24px">The card is on file with no register and no balance, and no total counts it. You can still schedule a bill that pays it.${a.id && !a.details_only
        ? " <span>What's already in its register stays, out of sight, and comes back if you track it again.</span>" : ""}</p></div>
    </div>
    <p class="small muted">Kept only in your MoneyThistle file and its backups. Account numbers show only their last four digits elsewhere.</p>
  </details>`;
}
function cardMode(d) { return (d && d.card_mode) || (d && d.track_purchases ? "purchases" : "statement"); }

// Enter a card's statement balance: one entry on the closing date that makes the card
// owe what the statement says (the month's purchases in one line).
// ---------- splitting by category: the remainder model (Mike's design, Package E) ----------
// The default line (the item's category, or the card's) starts with the whole amount and isn't
// typed into; parts for other categories are carved out of it, live. A default left at 0 isn't
// entered; one below 0 can't be saved. So the lines always total the amount.
function carveLeft(total, parts) { return total - parts.reduce((s, p) => s + (p > 0 ? p : 0), 0); }
function splitEditorHtml(id, defaultName, lines, open) {
  const line = l => `<div class="rs-line"><select data-rs-cat aria-label="${esc(tr("Category"))}">${catOptions(l.category_id || "", { full: true, blank: "(choose a category)" })}</select>
      <input data-rs-amt class="num" inputmode="decimal" placeholder="0.00" value="${esc(l.amount || "")}" aria-label="${esc(tr("Amount"))}">
      <button type="button" class="small" data-rs-del title="${esc(tr("Remove this part"))}" aria-label="${esc(tr("Remove this part"))}">×</button></div>`;
  return `<details class="rsplit" id="${id}"${open ? " open" : ""}><summary>Split by category</summary>
    <div class="rs-default"><span class="rs-dname">${esc(defaultName)}</span> <span class="small muted">(the rest)</span><b class="rs-left"></b></div>
    <div class="rs-lines">${(lines || []).map(line).join("")}</div>
    <button type="button" class="small" data-rs-add>+ Add a category</button>
    <div class="small rs-msg"></div>
    <template data-rs-tpl>${line({})}</template></details>`;
}
// getTotal(): the amount being split, in cents (null: not known yet). read() gives the parts with an
// amount ([{category_id, amount}]), refusing a part with no category or parts above the amount.
function wireSplitEditor(id, getTotal, cur) {
  const box = q("#" + id);
  if (!box) return null;
  const cents = v => amountCents(v) || 0;
  const parts = () => qa(".rs-line", box).map(l => ({ category_id: q("[data-rs-cat]", l).value, amount: q("[data-rs-amt]", l).value }));
  const refresh = () => {
    const total = getTotal();
    const left = total == null ? null : carveLeft(total, parts().map(p => cents(p.amount)));
    const el = q(".rs-left", box);
    el.textContent = left == null ? "" : fmt(left, true, cur);
    el.classList.toggle("neg", left != null && left < 0);
    q(".rs-msg", box).textContent = left != null && left < 0 ? tr("The parts add up to more than the amount: take some off before saving") : "";
  };
  box.addEventListener("input", refresh);
  box.addEventListener("change", refresh);
  box.addEventListener("click", e => {
    if (e.target.closest("[data-rs-add]")) { q(".rs-lines", box).insertAdjacentHTML("beforeend", q("[data-rs-tpl]", box).innerHTML); refresh(); }
    const del = e.target.closest("[data-rs-del]");
    if (del) { del.closest(".rs-line").remove(); refresh(); }
  });
  refresh();
  return {
    box, refresh,
    setLines(lines) {
      q(".rs-lines", box).innerHTML = "";
      for (const l of lines || []) {
        q(".rs-lines", box).insertAdjacentHTML("beforeend", q("[data-rs-tpl]", box).innerHTML);
        const row = qa(".rs-line", box).pop();
        q("[data-rs-cat]", row).value = l.category_id || "";
        q("[data-rs-amt]", row).value = l.amount || "";
      }
      if ((lines || []).length) box.open = true;
      refresh();
    },
    read() {
      const ps = parts().filter(p => cents(p.amount) > 0);
      const fail = m => { const e = new Error(tr(m)); e.field = "split"; throw e; };
      if (ps.some(p => !p.category_id)) fail("Choose a category for each part");
      const total = getTotal();
      if (total != null && carveLeft(total, ps.map(p => cents(p.amount))) < 0) fail("The parts add up to more than the amount: take some off before saving");
      return ps.map(p => ({ category_id: +p.category_id, amount: p.amount }));
    }
  };
}
const catLabel = id => { const c = (S.cats || []).find(x => x.id == id); return c ? catFull(c) : tr("(no category)"); };

async function statementDialog(acc, done) {
  const d = acc.details || {};
  const t = todayISO();
  let close = t;
  if (d.statement_day) {
    const [y, m] = t.split("-").map(Number), last = new Date(y, m, 0).getDate();
    const day = Math.min(d.statement_day, last);
    if (+t.slice(8) >= day) close = `${t.slice(0, 7)}-${String(day).padStart(2, "0")}`;
    else { const pm = new Date(y, m - 2, 1); const pl = new Date(pm.getFullYear(), pm.getMonth() + 1, 0).getDate();
      close = `${pm.getFullYear()}-${String(pm.getMonth() + 1).padStart(2, "0")}-${String(Math.min(d.statement_day, pl)).padStart(2, "0")}`; }
  }
  const last = d.last_statement;
  const p = dialog("Statement balance: " + acc.name, `<div class="form">
      <div><label>Statement closing date</label><input type="date" name="date" value="${close}"></div>
      <div><label>New balance on the statement</label><input name="balance" class="num" inputmode="decimal" placeholder="0.00" required>
        <label class="check small" style="margin-top:4px" title="The statement shows a credit (a refund or return bigger than what you owe)"><input type="checkbox" name="in_favor"> In my favor (a credit)</label></div>
      <div class="wide" style="grid-column:1/-1"><label>Count the purchases as <span class="muted">(optional, for the category budget)</span></label>
        <select name="category_id">${catOptions(d.purpose_category_id || null, { full: true })}</select></div></div>
    ${splitEditorHtml("stmtSplit", catLabel(d.purpose_category_id), [], false)}
    <p class="small muted" id="stmtNote"><span>Type the balance as it's printed, without a sign: it's what the card owes, unless you tick</span> <b>In my favor</b> <span>for a credit.</span>
      <span>MoneyThistle adds one entry on that date so the card stands at exactly this balance then; payments after it bring it down.</span>
      ${last ? `<span>Last statement: ${niceDate(last.date)}, ${fmt(Math.abs(last.balance), true)}.</span>${last.balance < 0 ? ` <span>(in my favor)</span>` : ""}` : ""} <span>Entering a statement again for the same date replaces it.</span></p>`,
    [{ label: "Cancel" }, { label: "Save statement", cls: "primary", action: async root => {
      const f = formData(root);
      f.in_favor = !!q("[name=in_favor]", root).checked;
      if (offered && ed) f.split = ed.read();
      await api("POST", `/api/accounts/${acc.id}/statement`, f);
      toast("Statement saved"); await loadBasics(); if (done) done(); else render();
    } }]);
  // The statement entry can be split by category (the rest in the category chosen above, the card's
  // own by default), when it's new charges; a statement entered again for its date comes back with
  // its split, for review.
  let total = null, offered = false, reviewed = "", timer = null;
  const root = q("#dlgBody"), box = q("#stmtSplit", root);
  const ed = wireSplitEditor("stmtSplit", () => total, acc);
  const catSel = q("[name=category_id]", root);
  catSel.addEventListener("change", () => { q(".rs-dname", box).textContent = catLabel(catSel.value); });
  const look = async () => {
    const date = q("[name=date]", root).value, bal = q("[name=balance]", root).value;
    if (!date) return;
    const fav = q("[name=in_favor]", root).checked ? "&in_favor=1" : "";
    const r = await GET(`/api/accounts/${acc.id}/statement/preview?date=${date}&balance=${encodeURIComponent(bal || "")}${fav}`).catch(() => null);
    if (!r) return;
    offered = !!r.split_offered; total = offered ? -r.entry : null;
    box.hidden = cardMode(d) !== "statement" || (r.entry != null && !offered);   // (payments outweighing charges: not split)
    if (r.previous && reviewed !== r.date) {
      reviewed = r.date;
      if ((r.previous.split || []).length) ed.setLines(r.previous.split);
      if (r.previous.category_id !== undefined) { catSel.value = r.previous.category_id || ""; q(".rs-dname", box).textContent = catLabel(catSel.value); }
    }
    ed.refresh();
  };
  root.addEventListener("input", e => { if (e.target.name === "balance" || e.target.name === "date") { clearTimeout(timer); timer = setTimeout(look, 300); } });
  root.addEventListener("change", e => { if (e.target.name === "date" || e.target.name === "in_favor") look(); });
  look();
  return p;
}

// Cards whose statement has closed but whose balance isn't entered yet.
// Each can be put off for a while (the server keeps that, for this person only).
const SNOOZES = [["1w", "1 week"], ["2w", "2 weeks"], ["1m", "1 month"]];
function expiryNote(s) {
  const may = ["owner", "editor"].includes((S.me.envs.find(e => e.id === (s.env_id || S.env)) || {}).role);
  const name = `<b translate="no">${esc(s.name)}</b>${envTag(s)}`, bt = (what, label, cls = "") =>
    `<button class="small ${cls}" data-expiry="${what}" data-expacct="${s.account_id}" data-expenv="${s.env_id || ""}">${label}</button>`;
  return `<span>💳 ${name}: ${s.stage === "past" ? `${esc(tr("the card details on file are out of date. It expired in"))} ${esc(monthName(s.expiry))}.`
    : `${esc(tr("this card expires this month"))} (${esc(monthName(s.expiry))}).`}</span>
    ${may ? bt("update", "Update details", "primary") + bt("close", "Close account") + bt("delete", "Delete account") : ""}`;
}
function statementsDueNote(list) {
  if (!list || !list.length) return "";
  return `<div class="notice" style="margin-bottom:12px">${list.map(s => `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:2px 0" data-ref="${esc(s.ref || "")}">
      ${s.kind === "expiry" ? expiryNote(s) : s.kind === "value" ? `<span>📈 <b translate="no">${esc(s.name)}</b>${envTag(s)}: ${esc(tr(s.updated ? "value last updated" : "value not updated since"))} ${niceDate(s.last_date)}.</span>
      <button class="small primary" data-valacct="${s.account_id}" data-valenv="${s.env_id || ""}">Update value</button>` : `
      <span>🧾 The <b>${esc(s.name)}</b>${envTag(s)} statement closed ${niceDate(s.closing_date)}: enter its balance.</span>
      <button class="small primary" data-stmt="${s.account_id}" data-stmtenv="${s.env_id || ""}">Enter statement</button>`}
      ${webUrl(s.website) ? `<a class="btn small" href="${esc(webUrl(s.website))}" target="_blank" rel="noopener noreferrer">See it online ↗</a>` : ""}
      ${s.ref ? `<select class="snooze" data-snooze="${esc(s.ref)}" data-snenv="${s.env_id || S.env}" aria-label="Snooze this reminder" title="Snooze this reminder"><option value="">Snooze</option>${
        SNOOZES.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>` : ""}</div>`).join("")}</div>`;
}
function wireStatementsDue() {
  qa("[data-snooze]").forEach(x => x.onchange = async () => {
    if (!x.value) return;
    try {
      const r = await api("POST", "/api/reminders/snooze", { ref: x.dataset.snooze, for: x.value }, { env_id: +x.dataset.snenv });
      toast(`${tr("Snoozed until")} ${niceDate(r.until)}`);
    } catch (e) { toast(e.message, true); }
    render();
  });
  qa("[data-expiry]").forEach(b => b.onclick = async () => {
    await goEnv(+b.dataset.expenv);
    const acc = accountHere(b.dataset.expacct);
    if (!acc) return;
    if (b.dataset.expiry === "delete") return deleteAccount(acc);
    editAccount(acc, null, b.dataset.expiry === "close" ? { close: true } : { focus: "d_expiry_month" });
  });
  qa("[data-valacct]").forEach(b => b.onclick = async () => {
    await goEnv(+b.dataset.valenv);
    const acc = S.accounts.find(a => a.id == b.dataset.valacct);
    if (acc) valueDialog(acc);
  });
  qa("[data-stmt]").forEach(b => b.onclick = async () => {
    await goEnv(+b.dataset.stmtenv);   // a card in another of my environments: go there first
    const acc = S.accounts.find(a => a.id == b.dataset.stmt);
    if (acc) statementDialog(acc);
  });
}
// An investment's value on a date, from its statement or website: recorded as it is, one value
// entry (a snapshot) for that date, left out of budgets and spending reports (Package I).
function valueDialog(acc) {
  // (the date of the value in effect now: the latest one recorded for today or earlier)
  const last = acc.value_date;
  return dialog("Update value: " + acc.name, `<p class="small muted" style="margin-top:0">From the statement or the website. MoneyThistle records
    the value itself for that date (recording a date again replaces it), left out of budgets and spending reports. The account is worth its latest value.</p>
    <div class="form"><div><label>Date</label><input type="date" name="date" value="${todayISO()}" max="${todayISO()}"></div>
    <div><label class="req">Value on that date</label><input name="value" class="num" inputmode="decimal" placeholder="0.00"></div></div>
    <p class="small muted">${esc(tr("Balance now"))}: <b>${fmt(nowBal(acc), true, acc)}</b>${last ? ` · ${esc(tr("last updated"))} ${niceDate(last)}` : ""}</p>`,
    [{ label: "Cancel" }, { label: "Update value", cls: "primary", action: async root => {
      await saveValue(acc, formData(root));
      await loadBasics(); render();
    } }]);
}
// Records a value ({ date, value }), from the dialog or a physical asset's entry line.
async function saveValue(acc, f) {
  if (!(parseAmount(f.value) >= 0)) { const e = new Error("Enter the value on that date"); e.field = "value"; throw e; }
  const r = await api("POST", `/api/accounts/${acc.id}/value`, f);
  toast(r.change ? `${tr("Value updated")}: ${fmt(r.change, true, acc)}` : tr("Value updated: no change"));
}
// ---------- linked assets (Package G) ----------
// An Asset has its own form: "Current value", and a kind (property, vehicle, another physical thing,
// financial or intangible) that decides what else it asks. A loan or line of credit may be attached
// to one asset (several may share one: a mortgage and a HELOC, a refinance); the asset's equity is
// shown beside it. The link only informs: it changes no totals and nothing else about either account.
const PHYSICAL_KINDS = ["property", "vehicle", "physical"];
const ASSET_KINDS = [["property", "Property (a home, land)"], ["vehicle", "Vehicle"], ["physical", "Other physical thing"],
  ["financial", "Financial or intangible"]];
const LINKABLE_TYPES = ["Loan", "Line of Credit"];
// The kind a new asset probably is, from what it's for ("Home mortgage" → property, "Car loan" → vehicle).
function guessAssetKind(text) {
  const s = String(text || "");
  if (/mortgage|home|house|heloc|equity|condo|land|property/i.test(s)) return "property";
  if (/car|auto|vehicle|truck|van|boat|motor|rv\b/i.test(s)) return "vehicle";
  return "physical";
}
// "Is there an asset attached?" on a loan's or line of credit's form: none, one of the assets here,
// or a new one made with it (its name, kind and current value; saved together with the loan).
function assetLinkHtml(current, pending) {
  const assets = S.accounts.filter(a => a.type === "Asset" && (!a.closed || a.id == current));
  if (pending) return `<div class="wide linkbox" style="grid-column:1/-1"><label>Asset attached</label>
    <div class="small">Saving this also adds the asset <b translate="no">${esc(pending.name)}</b>, linked to it.</div></div>`;
  return `<div class="wide linkbox" style="grid-column:1/-1"><label>Is there an asset attached?</label>
    <select name="asset_link"><option value="">None (nothing secures it)</option>
      ${assets.length ? `<optgroup label="${esc(tr("My assets"))}">${assets.map(a => `<option value="${a.id}" ${a.id == current ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</optgroup>` : ""}
      <option value="new">Create a new asset now…</option></select>
    <div class="newasset form" hidden style="margin-top:6px">
      <div class="wide"><label class="req">Asset name</label><input name="asset_name" placeholder="House"></div>
      <div><label>What kind of asset?</label><select name="asset_kind_new">${ASSET_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
      <div><label>Current value</label><input name="asset_value" class="num" placeholder="0.00"></div>
      <div><label>As of</label><input type="date" name="asset_date" value="${todayISO()}"></div></div>
    <div class="small muted" style="margin-top:2px">The asset's value less what's owed on it is its equity, shown beside it. It changes no totals.</div></div>`;
}
function wireAssetLink(root, nameInput) {
  const sel = q("[name=asset_link]", root), box = q(".newasset", root);
  if (!sel) return;
  const u = () => {
    box.hidden = sel.value !== "new";
    if (sel.value === "new" && !box.dataset.picked) {
      box.dataset.picked = 1;
      q("[name=asset_kind_new]", box).value = guessAssetKind(nameInput && nameInput.value);
    }
  };
  sel.addEventListener("change", u); u();
}
// What the form says about the asset: { asset_id } (an existing one, or "" for none), or { new_asset }.
function assetLinkRead(root, pending) {
  if (pending) return { new_asset: pending };
  const sel = q("[name=asset_link]", root);
  if (!sel) return {};
  if (sel.value !== "new") return { asset_id: sel.value };
  const v = n => q(`[name=${n}]`, root).value;
  if (!v("asset_name").trim()) { const e = new Error(tr("Give the asset a name")); e.field = "asset_name"; throw e; }
  return { new_asset: { name: v("asset_name").trim(), type: "Asset", opening_balance: (parseAmount(v("asset_value")) || 0).toFixed(2),
    opening_date: v("asset_date") || todayISO(), details: { asset_kind: v("asset_kind_new") } } };
}
const ASSET_LINK_FIELDS = ["asset_link", "asset_name", "asset_kind_new", "asset_value", "asset_date"];
// ---------- what a purchase cost, and the loan it opens (Mike's design, 2026-12-24) ----------
// One total, or a price (what the asset is worth) and named fees (on the loan only, each in a category);
// a down payment from an account; and one loan's or line of credit's balance rolled into the new loan.
// The server works out what the loan opens owing (/api/loans/preview) and it's shown line by line.
// o: { cur (figures to start with), optional (a first choice that turns it off), exclude }
function purchaseHtml(o) {
  const p = o.cur || {}, roll = p.roll || {};
  const debts = S.accounts.filter(a => LINKABLE_TYPES.includes(a.type) && (!a.closed && a.balance < 0 || a.id === roll.account_id));
  const opt = (v, l) => `<option value="${v}" ${p.mode === v ? "selected" : ""}>${l}</option>`;
  const fee = f => `<div class="pur-fee"><input data-fee-name placeholder="${esc(tr("Documentation"))}" aria-label="${esc(tr("Fee"))}" value="${esc(f.name || "")}">
      <select data-fee-cat aria-label="${esc(tr("Category"))}">${catOptions(f.category_id || "", { full: true, blank: "(choose a category)" })}</select>
      <input data-fee-amt class="num" inputmode="decimal" placeholder="0.00" aria-label="${esc(tr("Amount"))}" value="${f.amount ? dollars(f.amount) : ""}">
      <button type="button" class="small" data-fee-del title="${esc(tr("Remove this fee"))}" aria-label="${esc(tr("Remove this fee"))}">×</button></div>`;
  return `<div class="wide linkbox purchase" style="grid-column:1/-1"><label>What it cost</label>
    <select name="pur_mode">${o.optional ? `<option value="">I'll type the loan amount myself</option>` : ""}${opt("simple", "One total price")}${opt("itemized", "The price, and each fee")}</select>
    <div class="pur-box form" style="margin-top:6px">
      <div><label data-pur-lbl class="req">Total price</label><input name="pur_price" class="num" inputmode="decimal" placeholder="0.00" value="${p.price ? dollars(p.price) : ""}"></div>
      <div class="wide pur-fees" style="grid-column:1/-1"><label>Fees</label><div class="pur-feelist">${(p.fees || []).map(fee).join("")}</div>
        <button type="button" class="small" data-fee-add>+ Add a fee</button>
        <div class="small muted">Fees go on the loan and count as spending in their category. The asset is worth its price.</div><template data-fee-tpl>${fee({})}</template></div>
      <div><label>Down payment</label><input name="pur_down" class="num" inputmode="decimal" placeholder="0.00" value="${p.down ? dollars(p.down) : ""}"></div>
      <div class="wide"><label>Down payment from</label><select name="pur_from"><option value="">(choose the account)</option>${S.accounts.filter(a => !a.liability && !a.no_money && !a.closed || a.id === p.down_account_id)
        .map(a => `<option value="${a.id}" translate="no" ${a.id === p.down_account_id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
      <div class="wide pur-loanonly"><label>Roll in what's still owed on</label><select name="pur_roll"><option value="">Nothing</option>${debts.map(a =>
        `<option value="${a.id}" translate="no" ${a.id === roll.account_id ? "selected" : ""}>${esc(a.name)} · ${fmt(Math.abs(a.balance || roll.amount || 0), true, a)}</option>`).join("")}</select></div>
      <div class="pur-sum" style="grid-column:1/-1"></div></div></div>`;
}
const PURCHASE_FIELDS = ["pur_mode", "pur_price", "pur_down", "pur_from", "pur_roll"];
function wirePurchase(root, changed) {
  const box = q(".purchase", root), mode = q("[name=pur_mode]", box);
  const u = () => {
    q(".pur-box", box).hidden = !mode.value;
    q(".pur-fees", box).hidden = mode.value !== "itemized";
    q("[data-pur-lbl]", box).textContent = tr(mode.value === "itemized" ? "Price" : "Total price");
    if (mode.value === "itemized" && !q(".pur-fee", box)) addFee();
  };
  const addFee = () => q(".pur-feelist", box).insertAdjacentHTML("beforeend", q("[data-fee-tpl]", box).innerHTML);
  mode.addEventListener("change", u); u();
  box.addEventListener("click", e => {
    if (e.target.closest("[data-fee-add]")) addFee();
    const del = e.target.closest("[data-fee-del]");
    if (del) del.closest(".pur-fee").remove();
    if (del || e.target.closest("[data-fee-add]")) changed();
  });
  box.addEventListener("input", changed); box.addEventListener("change", changed);
}
// What it says ({ mode, price, fees, down, down_account_id, roll_from }); null when it's off.
function purchaseRead(root) {
  const box = q(".purchase", root), v = n => q(`[name=${n}]`, box).value;
  if (!box || box.hidden || !v("pur_mode")) return null;
  return { mode: v("pur_mode"), price: v("pur_price"), down: v("pur_down"), down_account_id: v("pur_from"), roll_from: v("pur_roll"),
    fees: v("pur_mode") === "itemized" ? qa(".pur-fee", box).map(r => ({ name: q("[data-fee-name]", r).value,
      category_id: q("[data-fee-cat]", r).value, amount: q("[data-fee-amt]", r).value })) : [] };
}
// The new loan's opening, line by line (`f`: the figures, from the server or as kept with the loan).
function openingLines(f, cur, noLoan) {
  const row = (label, cents, sign, typed) => `<tr><td${typed ? ' translate="no"' : ""}>${esc(typed ? label : tr(label))}</td><td class="num">${sign}${fmt(cents, true, cur)}</td></tr>`;
  return `<table class="opening">${row(f.mode === "itemized" ? "Price" : "Total price", f.price, "")}
    ${f.fees.map(x => row(x.name, x.amount, "+", true)).join("")}${f.toward ? row("From the sale", f.toward, "−") : ""}${f.down ? row("Down payment", f.down, "−") : ""}
    ${f.roll ? `<tr><td>${esc(tr("Rolled in from"))} <span translate="no">${esc(f.roll.name)}</span></td><td class="num">+${fmt(f.roll.amount, true, cur)}</td></tr>` : ""}
    <tr><td><b>${esc(tr(noLoan ? "Still to pay" : "The new loan opens owing"))}</b></td><td class="num"><b>${fmt(f.owed, true, cur)}</b></td></tr></table>`;
}
// An asset's own settings: the loans and lines of credit on it (each can be detached), attach another
// one here, or make a new loan or line of credit for it. New asset: "Is there a loan associated?"
function assetLoansHtml(a) {
  const linkable = S.accounts.filter(x => LINKABLE_TYPES.includes(x.type) && !x.closed);
  if (!a.id) return `<div class="wide linkbox d-assetloan" style="grid-column:1/-1"><label>Is there a loan associated with this asset?</label>
    <select name="loan_link"><option value="">No</option>
      ${linkable.length ? `<optgroup label="${esc(tr("Yes, one I have"))}">${linkable.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</optgroup>` : ""}
      <option value="newloan">Yes: create the loan now (after this)</option>
      <option value="newloc">Yes: create the line of credit now (after this)</option></select></div>`;
  const on = a.linked || [];
  const free = linkable.filter(x => !on.some(l => l.id === x.id));
  return `<div class="wide linkbox d-assetloan" style="grid-column:1/-1"><label>Loans on this asset</label>
    ${on.length ? on.map(l => `<div class="linkrow"><span translate="no">${esc(l.name)}</span> <span class="small muted">${esc(tr(l.type))} · ${fmt(l.balance_today, true, l)}</span>
      <button type="button" class="small" data-detach="${l.id}">Detach</button></div>`).join("") : `<div class="small muted">None</div>`}
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
      ${free.length ? `<select id="attachSel" aria-label="${esc(tr("Attach a loan or line of credit"))}"><option value="">Attach a loan or line of credit…</option>${free.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select>
        <button type="button" class="small" id="attachBtn">Attach</button>` : ""}
      <button type="button" class="small" id="newLoanFor">Create a loan for it</button>
      <button type="button" class="small" id="newLocFor">Create a line of credit for it</button></div>
    <div class="small muted" style="margin-top:2px">Detaching only removes the link: both accounts stay as they are.</div></div>`;
}
// Beside an asset in the account lists: what's owed on it, by loan, and its equity (worked out, never stored).
function equityLine(a) {
  if (a.type !== "Asset" || !(a.linked || []).length) return "";
  return `<div class="equityline small">${a.linked.map(l => `<span><span translate="no">${esc(l.name)}</span> ${fmt(l.balance_today, false, l)}</span>`).join("")}
    ${a.equity != null ? `<b>${esc(tr("Equity"))} ${fmt(a.equity, false, a)}</b>` : `<span class="muted">${esc(tr("(another currency: no equity figure)"))}</span>`}</div>`;
}
function showDetailParts(type) {
  const card = q("#dlgBody .d-card"), bank = q("#dlgBody .d-bank"), hsa = q("#dlgBody .d-hsa");
  // An asset: its kind decides the rest. A physical one hides the bank, number, rate and phone (kept
  // in the form, so a save never wipes them), calls the website its reference page, and a property's
  // contact its address; a financial or intangible one keeps them and adds an expiry or renewal date.
  const kindSel = q("#dlgBody [name=d_asset_kind]");
  const kind = kindSel ? kindSel.value : "";
  const physical = type === "Asset" && PHYSICAL_KINDS.includes(kind);
  qa("#dlgBody .d-fin").forEach(x => { x.style.display = physical ? "none" : ""; });
  qa("#dlgBody .d-assetkind, #dlgBody .d-assetloan").forEach(x => { x.style.display = type === "Asset" ? "" : "none"; });
  const renew = q("#dlgBody .d-renew"); if (renew) renew.style.display = type === "Asset" && kind === "financial" ? "" : "none";
  const lw = q("#lblWebsite"); if (lw) lw.textContent = tr(type === "Asset" && physical ? "Reference page" : "Website to sign in or pay");
  const lc = q("#lblContact"); if (lc) lc.textContent = tr(type === "Asset" && kind === "property" ? "Address" : "Contact or address");
  const lb = q("#dlgBody .linkbox:not(.d-assetloan)"); if (lb) lb.style.display = LINKABLE_TYPES.includes(type) ? "" : "none";
  if (card) card.style.display = CARD_TYPES.includes(type) ? "" : "none";
  // Kept as details only (a credit card alone can be): no balance, statement or payment is asked for.
  const only = q("#dlgBody [name=d_card_mode][value=details]");
  if (only) {
    q("#dlgBody .d-detailsmode").style.display = type === "Credit Card" ? "" : "none";
    if (only.checked && type === "Line of Credit") q("#dlgBody [name=d_card_mode][value=statement]").checked = true;
    qa("#dlgBody .d-tracked").forEach(x => { x.style.display = type === "Credit Card" && only.checked ? "none" : ""; });
  }
  if (bank) bank.style.display = BANK_TYPES.includes(type) ? "" : "none";
  if (hsa) hsa.style.display = (S.meta.liability_types || []).includes(type) ? "none" : "";
  const val = q("#dlgBody .d-value");
  if (val) {
    val.style.display = VALUE_TYPES.includes(type) ? "" : "none";
    // (a type chosen just now: its usual reminder setting)
    const cb = q("[name=d_value_reminder]", val);
    if (cb && !cb.dataset.touched) cb.checked = VALUE_REMIND_TYPES.includes(type);
    if (cb && !cb.dataset.wired) { cb.dataset.wired = 1; cb.addEventListener("change", () => { cb.dataset.touched = 1; }); }
  }
}
function wireDetailsForm() {
  const hsa = q("#dlgBody [name=d_hsa]"), hsaMore = q("#dlgBody .d-hsa-more");
  if (hsa) { const u = () => { hsaMore.style.display = hsa.checked ? "" : "none"; }; hsa.addEventListener("change", u); u(); }
  qa("#dlgBody [name=d_card_mode]").forEach(r => r.addEventListener("change", () => showDetailParts(q("#dlgBody select[name=type]").value)));
  // Same as home address: the card's own text stays in its box, out of use, and is saved as it is.
  const same = q("#dlgBody [name=d_billing_same_as_home]");
  if (same) { const u = () => { q("#dlgBody [name=d_billing_address]").disabled = same.checked; q("#billingNote").hidden = !same.checked; }; same.addEventListener("change", u); u(); }
  const ap = q("#dlgBody [name=d_auto_pay]"), box = q("#dlgBody .d-autopay");
  if (!ap) return;
  // Scheduling the payment needs the due day (and, for "the same amount", the amount):
  // those get the "must be filled in" mark while it's ticked.
  const upd = () => {
    box.style.display = ap.checked ? "" : "none";
    const fixed = (q("#dlgBody [name=d_pay_mode]:checked") || {}).value === "fixed";
    q("#lblDueDay").classList.toggle("req", ap.checked);
    q("#lblPayAmt").classList.toggle("req", ap.checked && fixed);
  };
  ap.addEventListener("change", upd);
  qa("#dlgBody [name=d_pay_mode]").forEach(r => r.addEventListener("change", upd));
  upd();
}
// One line of an account's details above its register: bank, number, website, rate,
// and for cards the credit left and the due day.
function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function accountDetailsLine(acc) {
  const d = acc.details || {};
  const bits = [];
  if (d.hsa) bits.push(`<span class="pill green" title="Health Savings Account: in the tax report">HSA${d.hsa_source === "employer" ? " · employer" : ""}</span>`);
  // Linked assets: an asset's loans and equity; a loan's or line of credit's asset.
  if (acc.type === "Asset" && d.asset_kind) bits.push(`<span class="pill">${esc(tr((ASSET_KINDS.find(k => k[0] === d.asset_kind) || [, ""])[1]))}</span>`);
  if (acc.type === "Asset" && (acc.linked || []).length) bits.push(`${acc.linked.map(l => `<a href="#/accounts/${l.id}" translate="no">${esc(l.name)}</a> ${fmt(l.balance_today, false, l)}`).join(" · ")}${
    acc.equity != null ? ` · <b>${esc(tr("Equity"))} ${fmt(acc.equity, false, acc)}</b>` : ""}`);
  if (acc.asset_id) { const as = S.accounts.find(x => x.id === acc.asset_id); if (as) bits.push(`${esc(tr("On"))} <a href="#/accounts/${as.id}" translate="no">${esc(as.name)}</a>`); }
  if (d.renewal_date) bits.push(`${esc(tr("renews"))} ${niceDate(d.renewal_date)}`);
  const purpose = d.purpose_category_id && (S.cats || []).find(c => c.id == d.purpose_category_id);
  if (purpose) bits.push(`<span class="pill" title="This card is used only for this kind of spending">only ${esc(purpose.full_name)}</span>`);
  if (d.institution) bits.push(esc(d.institution));
  if (d.account_number) bits.push(`<span title="Account number (last four digits)">${esc(lastFour(d.account_number))}</span>`);
  if (d.interest_rate != null) bits.push(`${esc(d.interest_rate)}% interest`);
  if (d.expiry_year) bits.push(`${esc(tr("expires"))} ${cardExpiry(d)}`);
  // (available as of today: a payment or charge dated ahead counts once its date comes)
  if (d.credit_limit) bits.push(`limit ${fmt(d.credit_limit, true)} · <b>${fmt(Math.max(0, d.credit_limit + nowBal(acc)), true)}</b> available`);
  // 31 is the last day of every month (shorter months use theirs).
  const onDay = n => n >= 31 ? "the last day of the month" : `the ${ordinal(n)}`;
  if (d.statement_day) bits.push(`statement closes on ${onDay(d.statement_day)}`);
  if (d.due_day) bits.push(`payment due on ${onDay(d.due_day)}`);
  if (d.phone) bits.push(`<a href="tel:${esc(d.phone.replace(/[^\d+]/g, ""))}">${esc(d.phone)}</a>`);
  if (webUrl(d.website)) bits.push(`<a href="${esc(webUrl(d.website))}" target="_blank" rel="noopener noreferrer">${CARD_TYPES.includes(acc.type) ? "Pay or sign in online"
    : acc.type === "Asset" && d.asset_kind !== "financial" ? "Reference page" : "Sign in online"} ↗</a>`);
  return bits.length ? `<div class="toolbar small muted" style="margin-top:-6px;flex-wrap:wrap">${bits.join(" · ")}</div>` : "";
}
const cardExpiry = d => d.expiry_year ? `${String(d.expiry_month).padStart(2, "0")}/${d.expiry_year}` : "";
// "••••1234": enough to recognise an account number without showing it all.
function lastFour(n) { const s = String(n || "").replace(/\s/g, ""); return s ? "••••" + s.slice(-4) : ""; }

// ---------- LOANS ----------
const PPY = [[12, "Monthly (12 a year)"], [26, "Every other week (26)"], [24, "Twice a month (24)"], [52, "Weekly (52)"],
  [4, "Every three months (4)"], [6, "Every other month (6)"], [2, "Twice a year (2)"], [1, "Yearly (1)"]];

// A loan's terms: its rate, payments, escrow and where it's paid from (the loan's form, and a sale's).
function loanTermsHtml(L, others, name) {
  const catId = full => (S.cats.find(c => c.full_name === full) || {}).id;
  const intCat = L.interest_category_id || (/mortgage|home|house/i.test(name) ? catId("Loan : Mortgage Interest") : catId("Loan : Loan Interest"));
  const escrowVal = L.escrow_account_id ? "a:" + L.escrow_account_id : (L.escrow_category_id ? "c:" + L.escrow_category_id : "");
  return `<div><label>Interest rate (APR %)</label><input name="apr" class="num" value="${esc(L.apr)}" placeholder="6.25"></div>
    <div><label>Payments per year</label><select name="payments_per_year">${PPY.map(([v, l]) => `<option value="${v}" ${v == L.payments_per_year ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div><label>Number of payments <span id="yrs" class="muted"></span></label><input name="num_payments" class="num" value="${L.num_payments}"></div>
    <div><label>First payment date</label><input type="date" name="first_payment" value="${esc(L.first_payment)}"></div>
    <div class="wide"><label>Interest category</label><select name="interest_category_id">${catOptions(intCat, { full: true })}</select></div>
    <div><label>Escrow per payment</label><input name="escrow" class="num" value="${dollars(L.escrow)}"></div>
    <div class="wide"><label>Escrow goes to</label><select name="escrow_to">
      <option value="">Nothing to track (the lender holds it)</option>
      <optgroup label="One of my accounts">${others.map(a => `<option value="a:${a.id}" ${escrowVal === "a:" + a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</optgroup>
      <optgroup label="A category">${S.cats.filter(c => c.kind === "expense").map(c => `<option value="c:${c.id}" ${escrowVal === "c:" + c.id ? "selected" : ""}>${esc(catFull(c))}</option>`).join("")}</optgroup>
    </select></div>
    <div class="wide" style="grid-column:1/-1"><label>Payment (principal + interest)</label>
      <label class="check"><input type="radio" name="payment_mode" value="calc" ${L.payment_mode !== "fixed" ? "checked" : ""}> Calculate it: <b id="calcPay" style="margin-left:4px">–</b></label>
      <label class="check"><input type="radio" name="payment_mode" value="fixed" ${L.payment_mode === "fixed" ? "checked" : ""}> Use this amount: <input name="payment" class="num" value="${L.payment ? dollars(L.payment) : ""}" style="margin-left:4px"></label></div>
    <div class="wide"><label>Pay from</label><select name="pay_from_account_id"><option value="">(I'll record payments myself)</option>
      ${others.map(a => `<option value="${a.id}" ${a.id == L.pay_from_account_id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>`;
}
function loanTermsRead(f, root) {
  f.payment_mode = (qa("[name=payment_mode]", root).find(r => r.checked) || {}).value || "calc";
  f.escrow_account_id = f.escrow_to.startsWith("a:") ? f.escrow_to.slice(2) : null;
  f.escrow_category_id = f.escrow_to.startsWith("c:") ? f.escrow_to.slice(2) : null;
}
const newLoanTerms = () => ({ original_amount: 0, apr: "", payments_per_year: 12, num_payments: 360, first_payment: todayISO(),
  payment_mode: "calc", payment: 0, escrow: 0, escrow_category_id: null, escrow_account_id: null,
  interest_category_id: null, pay_from_account_id: (S.accounts.find(a => a.type === "Checking") || {}).id, payee: "" });
async function editLoan(acc, presetName, preset) {
  await loadBasics();
  const info = acc && acc.has_loan ? await GET("/api/loans/" + acc.id) : null;
  // (preset: terms from the loan calculator)
  const L = info || Object.assign(newLoanTerms(), preset || {});
  const name = acc ? acc.name : (presetName || "");
  const pendingAsset = preset && preset._pendingAsset;
  // An existing account getting loan terms (brought in from another program): its register stays.
  const converting = !!(acc && !info);
  const others = accountsHere(L.escrow_account_id, L.pay_from_account_id).filter(a => !acc || a.id !== acc.id);
  const body = `<div class="form">
    <div class="wide"><label>Loan name</label><input name="name" value="${esc(name)}" placeholder="Home mortgage"></div>
    <div class="wide"><label>Lender (payee on payments)</label><input name="payee" value="${esc(L.payee)}" placeholder="Name of the bank"></div>
    <div><label>Loan amount (principal)</label><input name="original_amount" class="num" value="${L.original_amount ? dollars(L.original_amount) : ""}" placeholder="0.00"></div>
    ${loanTermsHtml(L, others, name)}
    <div><label>Balance owed now</label><input name="balance_now" class="num" placeholder="(calculated)"></div>
    <div><label>Start date</label><input type="date" name="start_date" value="${esc(acc && acc.opening_date ? acc.opening_date : "")}"
      title="The day the loan starts counting in balances, net worth and equity"></div>
    ${autoFields(info && info.bill ? info.bill : {})}
    ${assetLinkHtml((preset && preset.asset_id) || (acc && acc.asset_id), preset && preset._pendingAsset)}
    ${acc ? "" : purchaseHtml({ optional: true, cur: pendingAsset && { price: amountCents(pendingAsset.opening_balance) } })}
  </div>
  <div class="notice" id="loanPrev" style="margin:12px 0 0">Fill in the amount, rate and number of payments.</div>
  ${converting ? `<p class="small muted" style="margin-bottom:0">Worked out from this account's register (${(preset && preset.found_payments) || 0} payments):
  check each one against a statement. A payment found there may include escrow; if so, put the escrow part in "Escrow per payment"
  and lower the payment. The register and its balance stay as they are; leave "Balance owed now" empty to keep it.</p>`
  : `<p class="small muted" style="margin-bottom:0">A loan that started a while ago: enter its original terms and first payment date; the balance owed now
  is worked out from the schedule. If your statement says something different, type that amount in "Balance owed now".
  ${info ? "Leave it empty to keep the current balance." : ""}</p>`}
  <p class="small muted" style="margin-bottom:0">The loan counts in your balances, net worth and equity from its <b>Start date</b>: today for a balance you type, or the day before the first payment for a new loan. Change it to the day you took the loan out, or a closing date still to come.</p>`;
  const btns = [{ label: "Cancel" }];
  if (info) btns.unshift({ label: "Delete loan", cls: "danger", action: async () => {
    const how = await askDeleteAccount(acc, `Delete "${acc.name}" and its history? Payments already recorded in other accounts stay there.`);
    if (!how) return false;
    await api("DELETE", `/api/accounts/${acc.id}?drop=${how === "drop" ? 1 : 0}`); await loadBasics(); location.hash = "#/accounts"; render(); } });
  const collect = root => {
    const f = formData(root);
    loanTermsRead(f, root);
    f.type = "Loan";
    if (!f.balance_now) delete f.balance_now;
    for (const k of ASSET_LINK_FIELDS.concat(PURCHASE_FIELDS)) delete f[k];
    // Bought with this loan: what it opens owing is worked out from the purchase, on the asset's date.
    const p = acc ? null : purchaseRead(root);
    if (p) {
      f.purchase = p;
      f.start_date = pendingAsset ? pendingAsset.opening_date : q("[name=asset_date]", root).value;
      if (pendingAsset && pendingAsset.currency) f.currency = pendingAsset.currency;
      delete f.original_amount; delete f.balance_now;
    }
    return f;
  };
  btns.push({ label: acc ? "Save" : "Add loan", cls: "primary", action: async root => {
    const f = collect(root);
    // Its asset: none, an existing one, or a new one saved together with the loan.
    Object.assign(f, assetLinkRead(root, pendingAsset));
    const r = acc ? await api("PUT", "/api/loans/" + acc.id, f) : await api("POST", "/api/loans", f);
    if (CREATING) CREATING.saved = true;
    // Automatic payment: kept on the loan's scheduled payment.
    const saved = await GET("/api/loans/" + r.id);
    if (saved.bill) await api("PUT", `/api/bills/${saved.bill.id}/auto`, { auto: f.auto, auto_enter: f.auto_enter });
    await loadBasics(); location.hash = "#/accounts/" + r.id; render(); toast("Loan saved");
  } });
  const p = dialog(converting ? "Set up loan details" : (acc ? "Loan details" : "New loan"), body, btns);
  const root = q("#dlgBody");
  wireAutoFields();
  wireAssetLink(root, q("[name=name]", root));
  // Start date: filled in until the person sets it, never hidden: today for a balance owed typed in,
  // else (a new loan) the day before the first payment, or (a loan already here) the date it has.
  const startEl = q("[name=start_date]", root), startOrig = startEl.value;
  let startSet = false;
  startEl.addEventListener("input", () => { startSet = true; });
  startEl.addEventListener("change", () => { startSet = !!startEl.value; });
  // What it cost is asked with a new asset; while it's in use, the amounts it works out aren't typed.
  const purBox = q(".purchase", root), linkSel = q("[name=asset_link]", root);
  const purState = () => {
    if (!purBox) return;
    purBox.hidden = !(pendingAsset || linkSel.value === "new");
    const on = !!purchaseRead(root);
    for (const n of ["original_amount", "balance_now", "start_date", "asset_value"]) {
      const x = q(`[name=${n}]`, root);
      if (x) x.closest("div").hidden = on;
    }
  };
  let timer;
  const refresh = () => {
    clearTimeout(timer);
    purState();
    timer = setTimeout(async () => {
      const f = collect(root);
      const n = +f.num_payments, ppy = +f.payments_per_year;
      q("#yrs").textContent = n && ppy ? `(${(n / ppy).toFixed(n % ppy ? 1 : 0)} years)` : "";
      if (f.purchase && !f.purchase.price || !f.purchase && !f.original_amount || !f.num_payments) return;
      try {
        const pv = await api("POST", "/api/loans/preview", acc ? { ...f, account_id: acc.id } : f);
        if (pv.opening) {
          q(".pur-sum", root).innerHTML = openingLines(pv.opening);
          if (pv.payment == null) { q("#loanPrev").className = "notice"; q("#loanPrev").textContent = tr("Fill in the amount, rate and number of payments."); return; }
        }
        if (!startSet) startEl.value = f.balance_now ? todayISO() : (startOrig || pv.start_default);
        q("#calcPay").textContent = fmt(pv.payment, true);
        const escrow = pv.escrow || 0;
        q("#loanPrev").className = "notice ok";
        q("#loanPrev").innerHTML = `Each payment: <b>${fmt(pv.payment + escrow, true)}</b>
          (${fmt(pv.payment, true)} principal &amp; interest${escrow ? ` + ${fmt(escrow, true)} escrow` : ""}).
          ${converting && !f.balance_now ? `Owed now, from this account's register: <b>${fmt(Math.abs(acc.balance), true)}</b>.`
            : (pv.payments_made ? `${pv.payments_made} of ${pv.num_payments} payments already made; owed now about <b>${fmt(pv.balance_now, true)}</b>.` : `Owed: <b>${fmt(pv.balance_now, true)}</b>.`)}
          Next payment ${niceDate(pv.next_payment_date)}.`;
      } catch (e) { q("#loanPrev").className = "notice err"; q("#loanPrev").textContent = e.message; }
    }, 250);
  };
  if (purBox) wirePurchase(root, refresh);
  qa("input,select", root).forEach(el => { el.addEventListener("input", refresh); el.addEventListener("change", refresh); });
  refresh();
  return p;
}

// Record a loan payment: principal, interest and escrow, editable, with the total.
async function payLoan(loanId, occ) {
  const L = await GET("/api/loans/" + loanId);
  const n = L.next;
  const from = occ ? occ.account_id : L.pay_from_account_id;
  // No account here pays it (see Store.reminder_only): marked paid, the loan and its escrow account follow.
  const outside = !!(occ && occ.reminder);
  const body = `${outside ? "<p>This lowers what you owe on the loan, adds any escrow to its account and moves the schedule to the next date. Nothing is taken from any account.</p>" : ""}<div class="form">
    ${outside ? "" : `<div class="wide"><label>Pay from</label><select name="account_id">${acctOptions(from, loanId)}</select></div>`}
    <div><label>Date</label><input type="date" name="date" value="${occ ? (occ.date || occ.next_date) : n.date}"></div>
    ${outside ? "" : '<div><label>Check / confirmation #</label><input name="number"></div>'}
  </div>
  <table style="margin-top:12px;max-width:420px">
    <tr><td>Principal <span class="small muted">(lowers what you owe)</span></td><td class="num"><input name="principal" class="num lp" value="${dollars(n.principal)}"></td></tr>
    <tr><td>Interest <span class="small muted">${esc(L.interest_category_name || "")}</span></td><td class="num"><input name="interest" class="num lp" value="${dollars(n.interest)}"></td></tr>
    <tr><td>Escrow <span class="small muted">${esc(L.escrow_account_name || L.escrow_category_name || (L.escrow ? "held by the lender" : ""))}</span></td><td class="num"><input name="escrow" class="num lp" value="${dollars(n.escrow)}"></td></tr>
    <tr><td><b>Total payment</b></td><td class="num"><b id="lpTotal"></b></td></tr>
  </table>
  <div class="form" style="margin-top:10px"><div class="wide" style="grid-column:1/-1"><label>Memo</label><input name="memo"></div></div>
  <p class="small muted">Owed before this payment: ${fmt(L.owed, true)}. Interest is the balance × ${esc(L.apr)}% ÷ ${L.payments_per_year}; change any amount to match your statement.</p>
  ${heldFilesHtml("lp")}`;
  const p = dialog((outside ? "Mark paid: " : "Loan payment: ") + L.account.name, body, [...bankButton(occ), { label: "Cancel" }, ...skipButton(occ), { label: outside ? "Mark paid" : "Record payment", cls: "primary", action: async root => {
    const f = formData(root);
    const r = occ && occ.id ? await api("POST", `/api/bills/${occ.id}/enter`, f) : await api("POST", `/api/loans/${loanId}/pay`, f);
    const n = await held.send(r && (r.id || (r.ids && r.ids[0])));
    toast((outside ? "Marked paid" : "Payment recorded") + filesNote(n)); await loadBasics(); render();
  } }]);
  const root = q("#dlgBody");
  const held = holdFiles("lp", root);
  dateHint(q("[name=date]", root));
  const total = () => {
    const sum = qa(".lp", root).reduce((s, i) => s + (amountCents(i.value) || 0), 0);
    q("#lpTotal").textContent = fmt(sum, true, top);
  };
  qa(".lp", root).forEach(i => i.oninput = total); total();
  return p;
}

// ---------- selling a physical asset (Mike's design, 2026-12-24) ----------
// One record: the price, where each part of it goes, and what's bought with it. The view shows it whole;
// the form is the same for a new sale and one being changed (everything is worked out again on saving).
async function saleView(sid) {
  const s = await GET("/api/sales/" + sid), r = s.replacement;
  const row = (label, cents, name) => `<tr><td>${esc(tr(label))}${name ? ` <span translate="no">${esc(name)}</span>` : ""}</td><td class="num">${fmt(cents, true, s)}</td></tr>`;
  const link = (id, name) => id ? `<a href="#/accounts/${id}" translate="no">${esc(name)}</a>` : `<span translate="no">${esc(name)}</span>`;
  const body = `<table class="opening sale-view"><tr><td>${esc(tr("Date"))}</td><td class="num">${niceDate(s.date)}</td></tr>
      ${row("Value before the sale", s.before)}${row("Restated by", s.change)}<tr><td><b>${esc(tr("Sale price"))}</b></td><td class="num"><b>${fmt(s.price, true, s)}</b></td></tr></table>
    <h3>${esc(tr("Where the money went"))}</h3>
    <table class="opening sale-legs">${s.legs.map(l => l.new ? row("Toward", l.amount, r.asset_name) : `<tr><td>${link(l.account_id, l.name)}</td><td class="num">${fmt(l.amount, true, s)}</td></tr>`).join("")}</table>
    ${r ? `<h3>${esc(tr("Bought"))} ${link(r.asset_id, r.asset_name)}</h3>${r.loan_name ? `<div class="small">${esc(tr("With the loan"))} ${link(r.loan_id, r.loan_name)}</div>` : ""}
      ${openingLines(r.purchase, s, !r.loan_name)}` : ""}`;
  const acc = S.accounts.find(a => a.id === s.asset_id);
  const p = dialog(`${tr("Sale of")} ${s.asset_name}`, body, [...(canEdit() && acc ? [{ label: "Delete the sale", cls: "danger", action: async () => {
      if (!(await confirmBox(tr(r ? "Delete this sale? Everything it did is taken back: its entries and the accounts it made are removed, a balance rolled in goes back to its loan, and the asset is open again at the value it had."
        : "Delete this sale? Everything it did is taken back: its entries are removed, and the asset is open again at the value it had.")))) return false;
      await api("DELETE", "/api/sales/" + sid);
      await loadBasics(); render(); toast("Sale deleted");
    } }] : []), { label: "Close" },
    ...(canEdit() && acc ? [{ label: "Change the sale", cls: "primary", action: async () => { setTimeout(() => saleDialog(acc, s), 0); } }] : [])]);
  qa("#dlgBody a").forEach(a => a.addEventListener("click", () => document.getElementById("dlg").close()));
  return p;
}
async function saleDialog(acc, sale) {
  await loadBasics();
  let info = await GET(`/api/accounts/${acc.id}/sale${sale ? "?date=" + sale.date : ""}`);
  const r = sale && sale.replacement, frozen = !!(r && r.gone), L = r && r.loan;
  const legIds = new Set(sale ? sale.legs.map(l => l.account_id) : []);
  const owed = id => (info.loans.find(l => l.id == id) || {}).owed;
  const money = S.accounts.filter(a => (!a.liability && !a.no_money && !a.closed && a.currency === info.currency || legIds.has(a.id)) && !LINKABLE_TYPES.includes(a.type));
  const opt = (v, label, sel) => `<option value="${v}" translate="no" ${String(sel) === String(v) ? "selected" : ""}>${esc(label)}</option>`;
  const line = l => l.gone
    ? `<div class="leg-line" data-gone="${esc(l.name)}"><span translate="no">${esc(l.name)}</span><input data-leg-amt class="num" inputmode="decimal" value="${dollars(l.amount)}" aria-label="${esc(tr("Amount"))}"></div>`
    : `<div class="leg-line"><select data-leg-to aria-label="${esc(tr("Where it goes"))}"><option value="">(choose the account)</option>
      <optgroup label="${esc(tr("Deposit it in"))}">${money.map(a => opt(a.id, a.name, l.to)).join("")}</optgroup>
      ${info.loans.length ? `<optgroup label="${esc(tr("Pay down"))}">${info.loans.map(a => opt(a.id, a.name, l.to)).join("")}</optgroup>` : ""}
      <option value="new" ${l.to === "new" ? "selected" : ""}>Toward what I'm buying</option></select>
      <input data-leg-amt class="num" inputmode="decimal" placeholder="0.00" value="${l.amount ? dollars(l.amount) : ""}" aria-label="${esc(tr("Amount"))}">
      <button type="button" class="small" data-leg-rest title="${esc(tr("Put what's left here"))}">The rest</button>
      <button type="button" class="small" data-leg-del title="${esc(tr("Remove this line"))}" aria-label="${esc(tr("Remove this line"))}">×</button>
      <div class="small muted leg-note"></div></div>`;
  const start = sale ? sale.legs.map(l => ({ ...l, to: l.new ? "new" : l.account_id }))
    : [...info.loans.filter(l => l.linked && l.owed).map(l => ({ to: l.id })), { to: (money.find(a => a.type === "Checking") || money[0] || {}).id }];
  const terms = Object.assign(newLoanTerms(), { num_payments: 60 }, L || {});
  const payers = accountsHere(terms.escrow_account_id, terms.pay_from_account_id);
  const body = `<div class="form">
      <div><label>Sale date</label><input type="date" name="sale_date" max="${todayISO()}" value="${esc(sale ? sale.date : info.date)}"></div>
      <div><label class="req">Sale price</label><input name="sale_price" class="num" inputmode="decimal" placeholder="0.00" value="${sale ? dollars(sale.price) : ""}"></div>
      <div class="small muted" id="saleWas" style="align-self:end"></div></div>
    <h3>${esc(tr("Where the money goes"))}</h3>
    <div id="saleLegs">${start.map(line).join("")}</div>
    <button type="button" class="small" id="legAdd">+ Add a line</button>
    <div id="saleLeft" class="notice" role="status" style="margin:10px 0"></div>
    ${frozen ? `<div class="small muted">${esc(tr("An account of this purchase was deleted or moved, so the purchase stays as it is."))}</div>` : `
    <label class="check"><input type="checkbox" name="buying" ${r ? "checked" : ""}> I'm buying something with it</label>
    <div id="saleBuy" class="form">
      <div class="wide"><label class="req">What are you buying?</label><input name="asset_name" value="${esc(r ? r.asset_name : "")}"></div>
      <div><label>What kind of asset?</label><select name="asset_kind">${ASSET_KINDS.map(([k, l]) => `<option value="${k}" ${k === (r ? r.kind : (acc.details || {}).asset_kind) ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      ${purchaseHtml({ cur: r && r.purchase })}
      <div class="wide"><label>How is the rest paid?</label><select name="with_loan"><option value="1">With a new loan</option><option value="" ${r && !r.loan_id ? "selected" : ""}>No loan: the down payment covers it</option></select></div>
      <div id="saleLoan" class="form" style="grid-column:1/-1">
        <div class="wide"><label class="req">Loan name</label><input name="name" value="${esc(r ? r.loan_name : "")}"></div>
        <div class="wide"><label>Lender (payee on payments)</label><input name="payee" value="${esc(terms.payee)}" placeholder="Name of the bank"></div>
        ${loanTermsHtml(terms, payers, r ? r.loan_name : "")}</div></div>`}`;
  const cents = v => amountCents(v) || 0;
  const legs = root => qa(".leg-line", root).map(x => ({ el: x, gone: x.dataset.gone, to: x.dataset.gone ? null : q("[data-leg-to]", x).value, amount: q("[data-leg-amt]", x).value }));
  const collect = root => {
    const f = formData(root), pur = frozen ? null : purchaseRead(root);
    const out = { date: f.sale_date, price: f.sale_price, legs: legs(root).map(l => l.gone ? { gone: true, name: l.gone, amount: l.amount } : { to: l.to, amount: l.amount }) };
    if (!frozen && f.buying) {
      let loan = null;
      if (f.with_loan) {
        loan = { ...f, type: "Loan" };
        loanTermsRead(loan, root);
        for (const k of [...PURCHASE_FIELDS, "sale_date", "sale_price", "asset_name", "asset_kind", "with_loan", "buying"]) delete loan[k];
      } else pur.roll_from = "";
      out.replacement = { asset_name: f.asset_name, kind: f.asset_kind, purchase: pur, loan };
    }
    return out;
  };
  const p = dialog(sale ? `${tr("Change the sale of")} ${acc.name}` : `${tr("Sell")} ${acc.name}`, body, [{ label: "Cancel" }, { label: sale ? "Save changes" : "Record the sale", cls: "primary", action: async root => {
    const b = collect(root);
    if (left(root)) { const e = new Error(leftText(left(root))); e.field = "sale_legs"; throw e; }
    if (sale) await api("PUT", "/api/sales/" + sale.id, b); else await api("POST", `/api/accounts/${acc.id}/sale`, b);
    await loadBasics(); render(); toast(sale ? "Sale changed" : "Sale recorded");
  } }]);
  const root = q("#dlgBody"), box = q("#saleLegs", root);
  // What's still to place, live: the lines must come to the price exactly.
  const left = () => cents(q("[name=sale_price]", root).value) - legs(root).reduce((n, l) => n + cents(l.amount), 0);
  const leftText = n => `${tr(n > 0 ? "Still to place" : "Over the sale price by")}: ${fmt(Math.abs(n), true, info)}`;
  let timer, seq = 0;
  const refresh = () => {
    const price = cents(q("[name=sale_price]", root).value), n = left();
    q("#saleWas", root).textContent = `${tr("Value before the sale")}: ${fmt(info.value, true, info)}${price ? ` · ${tr("Restated by")} ${fmt(price - info.value, true, info)}` : ""}`;
    q("#saleLeft", root).className = "notice " + (n ? n < 0 ? "err" : "" : price ? "ok" : "");
    if (!n && q("#dlgErr")) q("#dlgErr").hidden = true;   // (what it refused may be fixed: no old answer beside the new one)
    q("#saleLeft", root).textContent = !price ? tr("Enter the sale price") : n ? leftText(n) : tr("All of it is placed");
    for (const l of legs(root)) if (!l.gone) {
      const o = owed(l.to);
      q(".leg-note", l.el).textContent = o == null ? "" : `${tr("Owed on that date")}: ${fmt(o, true, info)}`;
      q("[data-leg-amt]", l.el).classList.toggle("invalid", o != null && cents(l.amount) > o);
    }
    if (frozen) return;
    const on = q("[name=buying]", root).checked, loan = !!q("[name=with_loan]", root).value;
    q("#saleBuy", root).hidden = !on; q("#saleLoan", root).hidden = !loan; q(".pur-loanonly", root).hidden = !loan;
    clearTimeout(timer);
    if (!on) return;
    timer = setTimeout(async () => {
      const b = collect(root), x = b.replacement, mine = ++seq;
      if (!x.purchase.price) return;
      const at = to => legs(root).filter(l => String(l.to) === String(to)).reduce((n, l) => n + cents(l.amount), 0);
      Object.assign(x.purchase, { toward: dollars(at("new")), paid: x.purchase.roll_from ? dollars(at(x.purchase.roll_from)) : "", sale_id: sale ? sale.id : "" });
      try {
        const pv = await api("POST", "/api/loans/preview", { ...(x.loan || {}), purchase: x.purchase, start_date: b.date, currency: info.currency });
        if (mine !== seq || !box.isConnected) return;
        q(".pur-sum", root).innerHTML = openingLines(pv.opening, info, !loan);
        q("#calcPay", root).textContent = pv.payment != null ? fmt(pv.payment, true, info) : "–";
      } catch (e) { if (mine === seq && box.isConnected) q(".pur-sum", root).innerHTML = `<div class="small neg">${esc(tr(e.message))}</div>`; }
    }, 250);
  };
  if (!frozen) wirePurchase(root, refresh);
  root.addEventListener("input", refresh); root.addEventListener("change", refresh);
  q("[name=sale_date]", root).addEventListener("change", async e => {
    if (!e.target.value) return;
    try { info = await GET(`/api/accounts/${acc.id}/sale?date=${e.target.value}`); if (box.isConnected) refresh(); } catch (err) { dialogError(err); }
  });
  q("#legAdd", root).onclick = () => { box.insertAdjacentHTML("beforeend", line({})); refresh(); };
  box.addEventListener("click", e => {
    const row = e.target.closest(".leg-line");
    if (e.target.closest("[data-leg-del]")) row.remove();
    else if (e.target.closest("[data-leg-rest]")) {
      const a = q("[data-leg-amt]", row), o = owed(q("[data-leg-to]", row).value), n = Math.max(0, left() + cents(a.value));
      a.value = dollars(o == null ? n : Math.min(n, o));
    } else return;
    refresh();
  });
  refresh();
  return p;
}

function loanCard(L) {
  const n = L.next;
  return `<div class="card" style="margin-bottom:12px"><div class="head"><h2>Loan</h2>
      <span><button class="small primary" id="loanPay">Make a payment</button> <button class="small" id="loanSched">Payment schedule</button> <button class="small" id="loanWhatIf" title="Try an extra payment or paying more often, and see when it would be paid off. Nothing is changed.">What if…</button></span></div>
    <div class="grid" style="grid-template-columns:repeat(4,1fr);gap:10px">
      <div><div class="small muted">Still owed</div><div class="big neg">${fmt(L.owed, true)}</div><div class="small muted">of ${fmt(L.original_amount, true)} borrowed</div></div>
      <div><div class="small muted">Next payment ${n.date ? niceDate(n.date) : ""}</div><div class="big">${fmt(n.total, true)}</div>
        <div class="small muted">${fmt(n.principal, true)} principal · ${fmt(n.interest, true)} interest${n.escrow ? ` · ${fmt(n.escrow, true)} escrow` : ""}</div></div>
      <div><div class="small muted">Rate and term</div><div class="big">${esc(L.apr)}%</div><div class="small muted">${L.num_payments} payments, ${L.payments_per_year} a year</div></div>
      <div><div class="small muted">Paid off</div><div class="big">${L.payoff_date ? niceDate(L.payoff_date) : (L.never_ends ? "never" : "–")}</div>
        <div class="small muted">${L.payments_left} payments left · ${fmt(L.total_interest_left, true)} interest to go</div></div>
    </div>
    ${L.never_ends ? `<div class="notice err" style="margin:10px 0 0">The payment doesn't cover the interest, so this loan would never be paid off. Check the payment amount.</div>` : ""}
    <div class="small muted" style="margin-top:8px">Interest paid so far (recorded here): ${fmt(L.interest_paid, true)} over ${L.payments_recorded} payments.
      ${L.pay_from_name ? `Payments come from ${esc(L.pay_from_name)} and show up under Bills &amp; Deposits.` : "No paying account set: record payments with <b>Make a payment</b>."}</div>
    ${L.purchase ? `<details class="small" style="margin-top:6px"><summary>What it opened with</summary>${openingLines(L.purchase, L.account)}</details>` : ""}
    <div id="schedWrap" style="display:none;margin-top:10px;max-height:340px;overflow:auto"><table>
      <tr><th>#</th><th>Date</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Payment</th><th class="num">Owed after</th></tr>
      ${L.schedule.map(r => `<tr><td class="small muted">${r.n}</td><td class="small">${niceDate(r.date)}</td><td class="num">${fmt(r.principal, true)}</td><td class="num">${fmt(r.interest, true)}</td><td class="num">${fmt(r.payment, true)}</td><td class="num">${fmt(r.balance, true)}</td></tr>`).join("")}
    </table></div></div>`;
}

// ---------- what the loan tools (Tools) show: the answers' lines and the payment schedule (nothing saved) ----------
const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
function ppyLabel(v) { return (PPY.find(p => p[0] == v) || [v, v + " a year"])[1]; }

const LOAN_NEVER_HTML = `<div class="notice err">This payment doesn't cover the interest, so the loan would never be paid off.</div>`;

// cur: the loan's currency (it may live in another environment than the one worked in).
function whatIfResult(r, cur) {
  const a = r.now, b = r.then;
  const end = s => s.never_ends ? "never" : (s.payoff_date ? niceDate(s.payoff_date) : "–");
  let verdict = "";
  if (b.never_ends) verdict = LOAN_NEVER_HTML;
  else if (a.never_ends) verdict = `<div class="notice ok">With these payments it would be paid off ${niceDate(b.payoff_date)}.</div>`;
  else if (a.payoff_date && b.payoff_date) {
    const m = monthsBetween(b.payoff_date, a.payoff_date), less = a.interest - b.interest;
    const when = m > 0 ? `<b>${m} month(s) sooner</b>${m >= 12 ? ` <span class="muted">(about ${(m / 12).toLocaleString(typeof LOCALE === "string" ? LOCALE : undefined, { maximumFractionDigits: 1 })} years)</span>` : ""}`
      : (m < 0 ? `<b>${-m} month(s) later</b>` : `<b>Paid off the same month</b>`);
    const money = less > 0 ? `<b>${fmt(less, true, cur)} less interest</b>` : (less < 0 ? `<b>${fmt(-less, true, cur)} more interest</b>` : "");
    verdict = `<div class="notice${m > 0 || less > 0 ? " ok" : ""}">${when}${money ? " · " + money : ""}</div>`;
  }
  const row = (label, x, y) => `<tr><td>${label}</td><td class="num">${x}</td><td class="num"><b>${y}</b></td></tr>`;
  return `${verdict}<table style="margin-top:10px;max-width:560px">
      <tr><th></th><th class="num">As now</th><th class="num">What if</th></tr>
      ${row("How often", esc(ppyLabel(a.payments_per_year)), esc(ppyLabel(b.payments_per_year)))}
      ${row("Each payment (principal + interest)", fmt(a.payment, true, cur), fmt(b.payment, true, cur))}
      ${row("Paid off", end(a), end(b))}
      ${row("Payments left", a.payments_left, b.payments_left)}
      ${row("Interest still to pay", fmt(a.interest, true, cur), fmt(b.interest, true, cur))}
      ${row("Total still to pay", fmt(a.total, true, cur), fmt(b.total, true, cur))}
    </table>
    ${b.extra_once_applied ? "" : `<p class="small muted">The one-time extra payment comes after the loan would already be paid off.</p>`}
    ${loanSchedHtml(r.schedule, cur)}`;
}
// A worked-out payment schedule, closed until opened; a repeating or one-time extra gets a column of its own.
function loanSchedHtml(rows, cur) {
  if (!rows || !rows.length) return "";
  const extras = rows.some(s => s.extra), m = v => fmt(v, true, cur);
  return `<details class="lt-sched" id="ltSched"><summary>Payment schedule (${rows.length})</summary>
    <div class="scrollx"><table><tr><th>Date</th><th class="num">Payment</th><th class="num">Principal</th>${extras ? `<th class="num">Extra</th>` : ""}<th class="num">Interest</th><th class="num">Balance</th></tr>
    ${rows.map(s => `<tr><td class="small" style="white-space:nowrap">${niceDate(s.date)}</td><td class="num">${m(s.payment)}</td><td class="num">${m(s.principal)}</td>${extras ? `<td class="num">${s.extra ? m(s.extra) : ""}</td>` : ""}
      <td class="num">${m(s.interest)}</td><td class="num">${m(s.balance)}</td></tr>`).join("")}</table></div></details>`;
}

// What the Loan Calculator asks (Tools). The rate goes as typed: blank is the server's to refuse, never 0%
// (finding 67). An optional first payment date anchors the schedule; blank is today (finding 70). A down
// payment meeting the price is explained, not calculated (finding 77).
const LOAN_FIRST_FIELD = `<div><label>First payment date</label><input type="date" name="first_payment">
  <div class="small muted">Blank: today</div></div>`;
const loanCalcQuery = (f, m) => new URLSearchParams({ mode: m, price: f.price || "", payment: f.payment || "", down: f.down || "",
  apr: f.apr || "", years: f.years, payments_per_year: f.payments_per_year, first_payment: f.first_payment || "" }).toString();
const LOAN_COVERED_HTML = () => `<div class="notice">${esc(tr("The down payment covers the whole price, so there's no loan to calculate."))}</div>`;
// The answer's lines. The count, the total and the payoff date are the schedule's own; when
// the last payment differs (it takes what rounding left over) it's told apart from the others (audit card 19).
function loanCalcSummary(r, m) {
  const line = (label, v, strong) => `<tr><td>${label}</td><td class="num"${label === "Breakdown" ? ` style="white-space:normal"` : ""}>${strong ? `<b>${v}</b>` : v}</td></tr>`;
  const n = r.num_payments - 1, last = fmt(r.final_payment, true);
  return `<table class="lt-sum" style="max-width:460px">
    ${line("Each payment", fmt(r.payment, true), m === "payment")}
    ${line("Number of payments", r.num_payments)}
    ${n > 0 && r.final_payment !== r.payment ? line("Breakdown", `${n} payment${n === 1 ? "" : "s"} of ${fmt(r.payment, true)} and 1 payment of ${last}`) : ""}
    ${line("Loan amount", fmt(r.amount, true), m === "amount")}
    ${r.down ? line("Down payment or trade-in", fmt(r.down, true)) : ""}
    ${line("Price", fmt(r.price, true), m === "amount")}
    ${line("Interest over the loan", fmt(r.interest, true))}
    ${line("Total of the payments", fmt(r.total, true))}
    ${r.payoff_date ? line("Payoff date", niceDate(r.payoff_date)) : ""}
  </table>`;
}
// ---------- the tools that start from a loan you have (Tools round 2) ----------
// The loans they offer: every one in view the person may look at, view-only ones too, since these tools
// change nothing. One shared as an account counts when its bills are shared with it (its terms are only
// shown then). door: the loan that opened the tool, offered even when it isn't in view.
async function loanScope(door) {
  const alone = barShareOnly(), groups = alone ? [] : await pickScope(true);
  for (const a of await sharedInView()) {
    if (!a.include_bills || (alone && !a.direct)) continue;
    let g = groups.find(x => x.env === a.env_id);
    if (!g) groups.push(g = { env: a.env_id, name: a.env_name, list: [] });
    if (!g.list.some(x => x.id === a.id)) g.list.push(a);
  }
  const at = pickOf(groups, door), env = at && (S.me.envs || []).find(e => e.id === at.env);
  if (env && !at.a) {
    const a = (await api("GET", "/api/accounts", undefined, { env_id: env.id }).catch(() => [])).find(x => x.id === at.id);
    if (a) at.g ? at.g.list.push(a) : groups.push({ env: env.id, name: env.name, list: [a] });
  }
  return groups.map(g => ({ ...g, list: g.list.filter(a => a.has_loan && (!a.closed || (at && at.env === g.env && at.id === a.id))) }))
    .filter(g => g.list.length);
}
// A loan's page, wherever it lives.
async function openLoan(at) {
  await goEnv(at.a.share_id ? at.a.into : at.env);
  location.hash = "#/accounts/" + (at.a.share_id ? "s" + at.a.share_id : at.id);
}
// What was typed in a tool, for the life of the browser tab (Mike's ruling, 2026-12-25): one entry per tool
// in its session storage, beside the navigation memory, and gone with it at sign-out. { loan (e:<environment>:
// <loan>), fields (only what differs from the form as it opens, so a default is never kept stale) }.
const toolKey = tool => S.me ? `mt-tool-${S.me.user.id}-${tool}` : null;
function toolLoad(tool) { try { return JSON.parse(sessionStorage.getItem(toolKey(tool)) || "{}") || {}; } catch (e) { return {}; } }
function toolSave(tool, v) { const k = toolKey(tool); if (k) try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
// Puts back what was typed (was: what toolLoad gave) and keeps it from now on, with more()'s own choices.
// Call it before the form is worked out.
function toolKeep(tool, form, was, more) {
  const els = qa("input[name],select[name]", form), typed = was.fields || {};
  const usual = e => e.tagName === "SELECT" ? ([...e.options].find(o => o.defaultSelected) || e.options[0]).value : e.defaultValue;
  for (const e of els) {
    if (!(e.name in typed)) continue;
    if (e.type === "radio") e.checked = e.value === typed[e.name];
    else if (e.tagName !== "SELECT" || [...e.options].some(o => o.value === typed[e.name])) e.value = typed[e.name];
  }
  const save = () => toolSave(tool, { ...(more ? more() : {}), fields: Object.fromEntries(els
    .filter(e => e.type === "radio" ? e.checked && !e.defaultChecked : e.value !== usual(e)).map(e => [e.name, e.value])) });
  els.forEach(e => { e.addEventListener("input", save); e.addEventListener("change", save); });
}
// Such a tool's card: the loan picker, the way to the loan's page, and the tool itself drawn for the loan
// chosen: o.draw(box, base, ask, account, was), where base is the loan as it stands, ask(what, fields) asks
// the server about it and was is what this tab remembers for that loan. It opens on the loan a What if…
// names, else the one last used in this tab (while it's offered), else the first. Opened by a loan's What if…, the button returns to that loan whichever is loaded
// since; opened from the Tools tab, it goes to the loan loaded.
async function renderOwnLoanTool(box, tool, door) {
  const o = OWN_LOAN_TOOLS[tool], on = drawing("tools"), head = go => `<div class="head"><h2>${o.title}</h2>${go ? `<button type="button" class="small" id="loanGo">${go}</button>` : ""}</div>
    <p class="small muted" style="margin-top:0">${o.intro}</p>`;
  const scope = await loanScope(door);
  if (!on()) return;
  const opened = pickOf(scope, door), from = opened && opened.a ? opened : null;
  if (!scope.length) {
    box.innerHTML = head("") + `<div class="notice">There's no loan in view. Add one on the Accounts page, or choose another environment at the top of the page.</div>`;
    return;
  }
  const last = pickOf(scope, toolLoad(tool).loan), start = from || (last && last.a ? last : null);
  const first = start ? pickVal(start.env, start.id) : pickVal(scope[0].env, scope[0].list[0].id);
  box.innerHTML = head(from ? "Return to Loan" : "Go to Loan") + `<div class="loan-pick"><label for="loanPick">Which loan</label>
      <select id="loanPick">${pickOptions(scope, first)}</select></div><div id="loanBody"></div>`;
  const chosen = () => pickOf(scope, q("#loanPick", box).value);
  let turn = 0;
  // (named: the loan was picked or came from its What if…, so it's the one to remember; another loan's
  // entries don't carry over to it)
  const load = async named => {
    const mine = ++turn, at = chosen(), body = q("#loanBody", box), loan = `e:${at.env}:${at.id}`;
    if (named && toolLoad(tool).loan !== loan) toolSave(tool, { loan });
    const mem = toolLoad(tool), was = mem.loan === loan ? mem : { loan };
    const ask = (what, fields) => api("GET", `/api/loans/${at.id}/${what}?` + new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== "")),
      undefined, { env_id: at.env, share_id: at.a.share_id });
    let base = null, err = null;
    try { base = await ask("what-if", {}); } catch (e) { err = e; }
    if (!on() || mine !== turn) return;
    if (err) { body.innerHTML = `<div class="notice err">${esc(err.message)}</div>`; return; }
    if (!base.owed) { body.innerHTML = `<div class="notice">Nothing is owed on this loan.</div>`; return; }
    body.innerHTML = `<p class="small loan-now"><span>Still owed</span> <b>${fmt(base.owed, true, at.a)}</b> · <span>Interest rate</span> <b>${esc(base.apr)}%</b> · <span>Next payment</span> <b>${niceDate(base.start)}</b></p>
      <div id="loanToolBody"></div>`;
    o.draw(q("#loanToolBody", body), base, ask, at.a, was);
  };
  q("#loanGo", box).onclick = () => openLoan(from || chosen());
  q("#loanPick", box).onchange = () => load(true);
  await load(!!from);
}
// Figures worked out as the person types: work(fields, current) gives the answer's HTML. Only the newest
// is shown (current() says whether it still is), and an opened schedule stays open as figures change.
function liveFigures(form, out, work) {
  let timer, turn = 0;
  const refresh = () => {
    clearTimeout(timer);
    const mine = ++turn, current = () => mine === turn && out.isConnected;
    timer = setTimeout(async () => {
      let html;
      try { html = await work(formData(form), current); } catch (e) { html = `<div class="notice err">${esc(e.message)}</div>`; }
      if (!current()) return;
      const open = !!q(".lt-sched[open]", out);
      out.innerHTML = html;
      if (open && q(".lt-sched", out)) q(".lt-sched", out).open = true;
    }, 250);
  };
  qa("input,select", form).forEach(el => { el.addEventListener("input", refresh); el.addEventListener("change", refresh); });
  refresh();
}
const OWN_LOAN_TOOLS = {
  // The loan as it is against the same loan with an extra payment once, extra with every payment, an extra
  // that repeats, or paying more often. All the extras filled in apply together.
  extra: { title: "Extra Payment Explorer",
    intro: "Try other payments and see when this loan would be paid off and how much interest it would cost. Nothing here changes the loan or your schedule.",
    draw(box, base, ask, acc, was) {
      const ppy = base.now.payments_per_year, choices = [ppy, ...[12, 24, 26].filter(v => v !== ppy)];
      box.innerHTML = `<div id="exForm">
        <div class="form">
          <div><label for="exOnce">Extra toward principal, once</label><input id="exOnce" name="extra_once" class="num" placeholder="0.00" inputmode="decimal"></div>
          <div><label for="exOnceDate">With the payment on</label><input type="date" id="exOnceDate" name="extra_once_date" value="${esc(base.start)}"></div>
        </div><div class="form">
          <div><label for="exEach">Extra toward principal with every payment</label><input id="exEach" name="extra_each" class="num" placeholder="0.00" inputmode="decimal"></div>
        </div><div class="form">
          <div><label for="exEvery">Extra toward principal, repeating</label><input id="exEvery" name="extra_every" class="num" placeholder="0.00" inputmode="decimal"></div>
          <div><label for="exEveryDate">Starting on</label><input type="date" id="exEveryDate" name="extra_every_date" value="${esc(base.start)}"></div>
          <div><label for="exEveryPpy">Repeats</label><select id="exEveryPpy" name="extra_every_ppy">
            <option value="12">Monthly</option><option value="4">Quarterly</option><option value="2">Every 6 months</option><option value="1">Yearly</option></select></div>
        </div><div class="form">
          <div><label for="exPpy">How often you pay</label><select id="exPpy" name="payments_per_year">${choices.map(v => `<option value="${v}">${esc(ppyLabel(v))}</option>`).join("")}</select></div>
          <div><label for="exPay">Each payment (principal + interest)</label><input id="exPay" name="payment" class="num" value="${dollars(base.now.payment)}" inputmode="decimal"></div>
        </div></div>
        <div id="exOut" style="margin-top:12px"></div>
        <p class="small muted" style="margin-bottom:0">Principal and interest only; escrow isn't included. Interest is worked out as for this loan:
        what's owed × ${esc(base.apr)}% ÷ payments a year. Lenders differ: some don't take extra or more frequent payments, charge for them,
        or hold a half payment until the other half arrives. Ask yours before you change how you pay.</p>`;
      const pay = q("#exPay", box);
      // A new "how often" starts from its usual payment (the server's suggestion), which can then be changed.
      q("#exPpy", box).addEventListener("change", () => { pay.value = ""; });
      toolKeep("extra", q("#exForm", box), was, () => ({ loan: was.loan }));
      liveFigures(q("#exForm", box), q("#exOut", box), async (f, current) => {
        const r = await ask("what-if", f);
        // (left empty, the server suggests the payment for this "how often": see loans.converted_payment)
        if (current() && !pay.value.trim()) pay.value = dollars(r.then.payment);
        return whatIfResult(r, acc);
      });
    } },
  // What's owed, at a new rate over a new term, and when the lower payment has made up for the closing costs.
  refi: { title: "Refinance Break-Even",
    intro: "See what a new rate would do to this loan's payment and interest, and when the lower payment makes up for the closing costs. Nothing here changes the loan.",
    draw(box, base, ask, acc, was) {
      box.innerHTML = `<div class="form" id="rfForm">
          <div><label for="rfApr">New interest rate (APR %)</label><input id="rfApr" name="apr" class="num" placeholder="6.5" inputmode="decimal"></div>
          <div><label for="rfTerm">Number of payments</label><input id="rfTerm" name="num_payments" class="num" value="${base.now.payments_left || ""}" inputmode="numeric"></div>
          <div><label for="rfCosts">Closing costs</label><input id="rfCosts" name="costs" class="num" placeholder="0.00" inputmode="decimal"></div>
        </div>
        <div id="rfOut" style="margin-top:12px"></div>
        <p class="small muted" style="margin-bottom:0">Principal and interest only; escrow isn't included. The new loan is worked out on what's owed now, paid as often as this one,
        from the same next payment date. The break-even point counts what the lower payment saves, not the interest; there's none when the refinance costs you more in total.</p>`;
      toolKeep("refi", q("#rfForm", box), was, () => ({ loan: was.loan }));
      liveFigures(q("#rfForm", box), q("#rfOut", box), async (f, current) => {
        // (the closing costs put on the principal instead: the Explorer's own one-time extra, with the next payment)
        const [p, r] = await Promise.allSettled([f.costs.trim() ? ask("what-if", { extra_once: f.costs }) : null,
          f.apr.trim() ? ask("refinance", f) : null]);
        if (!current()) return "";
        if (r.reason) throw r.reason;
        return refinanceResult(r.value, p.value && p.value.extra_once > 0 && !p.value.now.never_ends ? p.value : null, acc);
      });
    } },
};
// The loan as it stands, refinanced (r, once a rate is in) with the closing costs paid in cash and with them
// rolled into the new loan, and with them put on its principal instead (w: the what-if's answer), side by
// side; without closing costs, only the first two. A table too wide for the card scrolls inside it. Each row marks its best and its worst for
// the person: the lowest figure, the earliest date, the most saved. The loan as it stands competes too (it
// saves nothing, shown as a dash). A tie shares the mark; a row where all are the same has none.
function refinanceMatrix(r, w, cur) {
  const a = (r || w).now, m = v => fmt(v, true, cur), end = a.never_ends;
  const cols = [{ head: "Your loan as it stands", s: a, total: a.total, saved: 0 }];
  if (r) cols.push({ head: `Refinance at ${esc(r.then.apr)}%`, s: r.then, total: r.then.total + r.costs, saved: r.net });
  if (r && r.rolled) cols.push({ head: `Refinance at ${esc(r.then.apr)}%, costs rolled in`, s: r.rolled, total: r.rolled.total, saved: r.rolled.saved });
  if (w) cols.push({ head: `${m(w.extra_once)} to principal instead`, s: w.then, total: w.then.total, saved: w.now.interest - w.then.interest });
  const MARK = { best: ["✓", "Best in this row"], worst: ["✗", "Worst in this row"] };
  // rank: the lower the better; none (null) for a figure that can't be worked out.
  const row = (label, rank, text) => {
    const v = cols.map(rank), known = v.filter(x => x != null), lo = Math.min(...known), hi = Math.max(...known);
    return `<tr><td role="rowheader">${label}</td>${cols.map((c, i) => {
      const is = v[i] == null || lo === hi ? "" : v[i] === lo ? "best" : v[i] === hi ? "worst" : "";
      return `<td class="num ${is}">${is ? `<span class="rf-mark" role="img" title="${MARK[is][1]}" aria-label="${MARK[is][1]}">${MARK[is][0]}</span> ` : ""}<span class="v">${text(c)}</span></td>`;
    }).join("")}</tr>`;
  };
  const never = c => c.s.never_ends, sum = (label, of) => row(label, c => never(c) ? null : of(c), c => never(c) ? "–" : m(of(c)));
  return `<div class="scrollx"><table class="rf-matrix" id="rfMatrix">
      <tr><th></th>${cols.map(c => `<th scope="col" class="num">${c.head}</th>`).join("")}</tr>
      ${row(a.payments_per_year === 12 ? "Monthly payment" : "Each payment", c => c.s.payment, c => m(c.s.payment))}
      ${row("Payments left", c => never(c) ? Infinity : c.s.payments_left, c => never(c) ? "never" : c.s.payments_left)}
      ${row("Payoff date", c => never(c) ? Infinity : Date.parse(c.s.payoff_date), c => never(c) ? "never" : niceDate(c.s.payoff_date))}
      ${sum("Final payment", c => c.s.final_payment)}
      ${sum("Interest still to pay", c => c.s.interest)}
      ${sum("Total still to pay", c => c.total)}
      ${row("Saved vs your loan as it stands", c => end ? null : -c.saved, (c) => end || c === cols[0] ? "–" : m(c.saved))}
    </table></div>
    <p class="small muted" id="rfNote"><span>✓ marks the best in each row, ✗ the worst.</span>
      ${r && r.costs ? `<span>The refinance's total includes the ${m(r.costs)} in closing costs.</span>
      <span>The rolled-in column borrows the closing costs as part of the new loan, so its payments repay them with interest.</span>` : ""}
      ${w ? `<span>The principal column's total includes the ${m(w.schedule.reduce((t, s) => t + s.extra, 0))} it repays.</span>
      <span>Nothing is subtracted from what the principal payment saves: you owe that money anyway, so it isn't a fee.</span>` : ""}</p>`;
}
// The answer: the verdict, what a new term changes over both loans' lives, the figures side by side, and,
// with closing costs, whether the principal or the refinance paid in cash comes out ahead, and from which two
// figures: a refinance that nets a loss costs that much, so there the gap is their sum.
function refinanceResult(r, w, cur) {
  if (!r && !w) return `<div class="notice">Fill in the new interest rate.</div>`;
  if (r && r.then.never_ends) return LOAN_NEVER_HTML;
  const m = v => fmt(v, true, cur), mine = w ? w.now.interest - w.then.interest : 0, by = r && w ? mine - r.net : null;
  return `${r ? refinanceVerdict(r, m) : ""}
    ${r && r.net == null ? "" : `<p class="small muted">Every savings total here is measured against one baseline: keeping your current loan as it is and making no extra payment. The change in your payment isn't counted in it.</p>`}
    ${refinanceMatrix(r, w, cur)}
    ${w ? `<p id="rfAltDiff"><b>${by == null ? "Fill in the new interest rate to compare this with refinancing."
      : by > 0 ? (r.net < 0 ? `Your principal comes out ahead by ${m(by)}: it saves you ${m(mine)}, while the refinance costs you ${m(-r.net)}.`
        : `Your principal comes out ahead by ${m(by)}: it saves you ${m(mine)}, while the refinance saves you ${m(r.net)}.`)
      : by < 0 ? `The refinance comes out ahead by ${m(-by)}: it saves you ${m(r.net)}, while the principal payment saves you ${m(mine)}.`
      : "Both come out the same."}</b></p>` : ""}`;
}
function refinanceVerdict(r, m) {
  const b = r.then, monthly = r.now.payments_per_year === 12;
  const verdict = r.even ? (monthly ? `This refinance breaks even at month ${r.even.n}, with the ${niceDate(r.even.date)} payment.`
      : `This refinance breaks even at payment ${r.even.n}, on ${niceDate(r.even.date)}.`)
    : r.saving <= 0 ? "This refinance doesn't break even: the new payment isn't lower than the one you make now."
    : r.needed > b.payments_left ? `This refinance doesn't break even: it would take ${r.needed} payments to make up for the closing costs, and the new loan has only ${b.payments_left}.`
    : `This refinance doesn't break even: it costs you ${m(-r.net)} more than your current loan in total.`;
  // (a term that isn't what this loan has left: the payment's difference, and beside it what that costs in the long run)
  const pays = r.saving > 0 ? (monthly ? `Your payment would be ${m(r.saving)} lower each month.` : `Each payment would be ${m(r.saving)} lower.`)
    : r.saving < 0 ? (monthly ? `Your payment would be ${m(-r.saving)} higher each month.` : `Each payment would be ${m(-r.saving)} higher.`)
    : "Your payment would stay the same.";
  return `<div class="notice" id="rfVerdict">${verdict}</div>${r.life ? `<p id="rfLife"><span>${pays}</span> <b>${r.life > 0
    ? `Over its whole life, the new loan costs you ${m(r.life)} more than your current loan, before closing costs.`
    : `Over its whole life, the new loan saves you ${m(-r.life)} compared with your current loan, before closing costs.`}</b></p>` : ""}`;
}

// Registers list newest first by default; each person can choose oldest first, like a
// paper ledger.
function registerOrder(rows) {
  regOldestFirst = !!(S.ui && S.ui.register_order === "oldest");
  return regOldestFirst ? rows.slice().reverse() : rows;
}
// Where a register opens. Oldest first, entries are added at the bottom, so it opens at its
// end, where the newest are; newest first, at its top. Drawn again for the same register
// (after saving an entry), it stays where it was. Call before the register is drawn.
let regPlaceKey = null;
function regPlace(key) {
  key += "|" + (regOldestFirst ? "old" : "new");
  const r = q(".register");
  const was = r && regPlaceKey === key ? { top: r.scrollTop, win: window.scrollY } : null;
  regPlaceKey = key;
  requestAnimationFrame(() => {
    const reg = q(".register");
    if (!reg) return;
    if (was) { reg.scrollTop = was.top; window.scrollTo(0, was.win); return; }
    if (!regOldestFirst) return;
    if (reg.scrollHeight > reg.clientHeight + 2) reg.scrollTop = reg.scrollHeight;   // the register scrolls by itself
    else {   // (small screens: the page scrolls) the last entry in view
      const rows = qa("#reg tr").filter(tr => !tr.hidden);   // (folded parts of a split are hidden)
      const last = rows[rows.length - 1];
      if (last && last.getBoundingClientRect().bottom > window.innerHeight) last.scrollIntoView({ block: "end" });
    }
  });
}
function regOrderButton() {
  const oldest = S.ui && S.ui.register_order === "oldest";
  return `<button id="regOrder" title="Change the order of the register">${oldest ? "Oldest first ▼" : "Newest first ▲"}</button>`;
}
// One listener for the register's order button and ▲▼ arrows (capture phase, so a
// click on an arrow doesn't also open the entry).
document.addEventListener("click", async e => {
  const mv = e.target.closest && e.target.closest("[data-move]");
  const ord = e.target.closest && e.target.closest("#regOrder");
  if (!mv && !ord) return;
  e.stopPropagation(); e.preventDefault();
  try {
    if (mv) {
      const [id, dir] = mv.dataset.move.split(":");
      await api("POST", `/api/transactions/${id}/move`, { direction: dir });
      await render();
      const again = q(`[data-move="${mv.dataset.move}"]`); if (again) again.focus();   // (keep going with the keyboard)
      return;
    } else {
      setUi(myId(), await api("PUT", "/api/settings", { register_order: S.ui.register_order === "oldest" ? "newest" : "oldest" }));
    }
    render();
  } catch (err) { toast(err.message, true); }
}, true);

// Reordering anywhere (Accounts list, a register's day, paystub lines) is locked until its
// 🔒 is opened: then a handle to drag (wider screens) or ▲ ▼ (small and touch screens).
function lockButton(id, open) {
  return `<button type="button" class="tiny lockbtn" id="${id}" aria-pressed="${open}" title="${open ? "Lock the order" : "Change the order"}" aria-label="${open ? "Lock the order" : "Change the order"}">${open ? "🔓" : "🔒"}</button>`;
}
// A handle can be grabbed only while unlocked: grabbing it lets its row be dragged.
document.addEventListener("mousedown", e => {
  const g = e.target.closest && e.target.closest(".unlocked .grip");
  const r = g && g.closest("[data-acct], tr, [data-line]");
  if (r) r.draggable = true;
}, true);
document.addEventListener("dragend", e => {
  if (e.target && e.target.matches && e.target.matches("tr, [data-line]")) e.target.draggable = false;
  qa(".dragging, .dropat").forEach(x => x.classList.remove("dragging", "dropat"));
}, true);

// Order within a day: entries that share their date with another can be moved up or down
// as shown (oldest-first: up = earlier; newest-first: up = later), once the register's lock
// is open (it locks again when you leave Accounts).
let regDayCount = {}, regOldestFirst = false, regUnlocked = false;
window.addEventListener("hashchange", () => { if (!location.hash.startsWith("#/accounts")) regUnlocked = false; });
function moveBtns(t) {
  if ((regDayCount[t.date] || 0) < 2) return "";
  const up = regOldestFirst ? "earlier" : "later", down = regOldestFirst ? "later" : "earlier";
  return `<span class="movebtns"><span class="grip" data-regmove="${t.id}" data-date="${t.date}" title="Drag to move it within the day" aria-hidden="true">⋮⋮</span><span class="mvarrows"><button type="button" class="tiny" data-move="${t.id}:${up}" title="Move up (${up} that day)" aria-label="Move up">▲</button><button type="button" class="tiny" data-move="${t.id}:${down}" title="Move down (${down} that day)" aria-label="Move down">▼</button></span></span>`;
}
document.addEventListener("click", e => {
  if (!e.target.closest) return;
  // While the Accounts list is unlocked its rows don't open (only handles and arrows work).
  const row = e.target.closest(".acctlist.unlocked a.acctrow");
  if (row && !e.target.closest(".mvarrows, .grip")) { e.preventDefault(); e.stopPropagation(); return; }
  if (!e.target.closest("#regLock")) return;
  e.preventDefault(); e.stopPropagation();
  regUnlocked = !regUnlocked; render();
}, true);
// Escape ends reordering (the Accounts list or the register), like locking it again; in a
// paystub it locks the lines first (a second Escape closes the paystub).
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const stub = q("#dlg[open] #stubLines.unlocked");
  if (stub) { e.preventDefault(); e.stopPropagation(); q("#stubLock").click(); return; }
  if (document.getElementById("dlg").open || q("dialog[open]")) return;
  if (regUnlocked || acctUnlocked) { e.preventDefault(); regUnlocked = acctUnlocked = false; render(); }
}, true);
// Dragging an entry onto another of the same day: one step at a time, as the arrows do.
document.addEventListener("dragstart", e => {
  const r = e.target.closest && e.target.closest(".register.unlocked tr");
  const g = r && q("[data-regmove]", r);
  if (!g) return;
  e.dataTransfer.setData("text/x-reg", g.dataset.regmove); e.dataTransfer.effectAllowed = "move";
  r.classList.add("dragging");
});
const regDayRows = date => qa(`#reg [data-regmove][data-date="${date}"]`).map(g => g.dataset.regmove);
document.addEventListener("dragover", e => {
  const r = e.target.closest && e.target.closest(".register.unlocked tr");
  const g = r && q("[data-regmove]", r), from = q(".register .dragging [data-regmove]");
  if (!g || !from || g.dataset.date !== from.dataset.date) return;
  e.preventDefault(); qa(".register .dropat").forEach(x => x !== r && x.classList.remove("dropat")); r.classList.add("dropat");
});
document.addEventListener("drop", async e => {
  const r = e.target.closest && e.target.closest(".register.unlocked tr");
  const g = r && q("[data-regmove]", r), id = e.dataTransfer.getData("text/x-reg");
  if (!g || !id || g.dataset.regmove === id) return;
  e.preventDefault();
  const day = regDayRows(g.dataset.date), i = day.indexOf(id), j = day.indexOf(g.dataset.regmove);
  if (i < 0 || j < 0) return;
  const dir = j > i ? (regOldestFirst ? "later" : "earlier") : (regOldestFirst ? "earlier" : "later");
  try { for (let n = 0; n < Math.abs(j - i); n++) await api("POST", `/api/transactions/${id}/move`, { direction: dir }); }
  catch (err) { toast(err.message, true); }
  render();
});

// Split payments (paystubs, loan payments, splits) opened with ▸ in the register this session.
const REG_OPEN = new Set();
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-tog]");
  if (!b) return;
  e.stopPropagation(); e.preventDefault();   // (not a click on the row: that opens the payment)
  const gid = b.dataset.tog, open = !REG_OPEN.has(gid);
  if (open) REG_OPEN.add(gid); else REG_OPEN.delete(gid);
  qa(`tr[data-part="${gid}"]`).forEach(r => { r.hidden = !open; });
  b.setAttribute("aria-expanded", String(open));
  b.textContent = `${open ? "▾" : "▸"} ${qa(`tr[data-part="${gid}"]`).length} ${tr("parts")}`;
}, true);

// Register rows: lines of one split payment (same group) are shown together, as one line
// whose parts fold out.
// One-click clearing (Mike's rule): wherever a search box filters a list, a symbol button (a funnel
// with a small x) sits to the left of the search box. It shows only while something filters the
// list (its being there is the "filtered" signal) and clears everything filtering it at once (the
// search and every filter); Esc in the search box does the same.
const CLEAR_FILTER_ICON = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M2 3h14l-5.5 6.5v5.5l-3 1.5v-7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M13.6 12.6l4.8 4.8m0-4.8l-4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
function clearFiltersButton(id, active, small) {
  const t = esc(tr("Clear the search and every filter"));
  return `<button type="button" class="clearf${small ? " small" : ""}" id="${id}" title="${t}" aria-label="${t}"${active ? "" : " hidden"}>${CLEAR_FILTER_ICON}</button>`;
}
function wireClearFilters(input, btn, isActive, clearAll) {
  if (btn) btn.onclick = e => { e.preventDefault(); clearAll(); };
  if (input) input.addEventListener("keydown", e => {
    if (e.key === "Escape" && isActive()) { e.preventDefault(); e.stopPropagation(); clearAll(); }
  });
}

// ---------- the register's column filters (Mike's design, 1.0.19 panels) ----------
// Each column's funnel opens a small panel under it, made for the column: Payee, Category and Memo
// a checklist of their values with a finder, Status a checklist of its three values, Date one
// choice (any date, a quick pick, a month, or a From/To range), Amount Equals or a From/To range
// with In/Out. Ticked values of one column: any of them (OR); columns combine with each other and
// the search (AND). The server does the matching (Store's filter_register). Kept per account while
// the app is open.
const REG_FILTERS = {};
const regFilterOf = id => REG_FILTERS[id] || (REG_FILTERS[id] = {});
const FILTER_ICON = `<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M1.5 2h13l-5 6v5l-3 1.5V8z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
const DATE_PRESETS = [["last7", "Last 7 Days"], ["last30", "Last 30 Days"], ["this_month", "This Month"], ["last_month", "Last Month"]];
const MONTH_NAMES = () => Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(LOCALE, { month: "long" }));
const STATUS_CHOICES = [["C", "Cleared"], ["R", "Reconciled"], ["U", "Uncleared"]];
const TEXT_COLS = ["payee", "category", "memo"];
const filled = v => String(v == null ? "" : v).trim() !== "";
const ticked = v => Array.isArray(v) ? v.filter(x => String(x) !== "") : [];
function regColActive(f, key) {
  const d = f.date || {}, a = f.amount || {};
  if (key === "date") return ["from", "to", "month", "year", "preset"].some(k => filled(d[k]));
  if (key === "amount") return ["from", "to", "equals"].some(k => filled(a[k])) || !!a.in !== !!a.out;
  return ticked(f[key]).length > 0;
}
function regFiltersActive(f) {
  return ["payee", "category", "memo", "status", "date", "amount"].some(k => regColActive(f || {}, k));
}
// The panels' rules, kept apart from the screen so they can be checked on their own.
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
// What the text panel lists: the ticked values first, always (even when the finder hides them: a
// choice you can't see is one you can't undo), then what the finder shows: the account's last 90
// days while nothing is typed, every value of the whole register containing the typed text (any
// case) once something is. Typing only narrows the list; it never changes what's ticked.
function textPanelList(values, checked, find) {
  const want = String(find || "").trim().toLowerCase();
  const found = want ? (values.all || []).filter(v => v.toLowerCase().includes(want)) : (values.recent || []);
  return { pinned: [...checked].sort(byName), shown: found.filter(v => !checked.includes(v)), found };
}
// Enter: tick everything the finder shows (what was ticked stays ticked).
function textPanelEnter(values, checked, find) {
  return [...new Set([...checked, ...textPanelList(values, checked, find).found])];
}
// One tick box: on adds the value, off takes it away.
function textPanelToggle(checked, value, on) {
  const rest = checked.filter(v => v !== value);
  return on ? [...rest, value] : rest;
}
// The date panel keeps one choice, whichever row was touched last: "any" (none), a quick pick, a
// month (its year: this year until one is typed), or a From/To range (one day: From and To the
// same day). Null: nothing to change yet (a year typed before a month).
function datePanelChoice(row, v) {
  if (row === "any") return {};
  if (row === "preset") return { preset: v.preset };
  if (row === "month") {
    if (!filled(v.month)) return filled(v.year) ? null : {};
    const year = filled(v.year) ? String(v.year).trim() : String(new Date().getFullYear());
    return /^\d{4}$/.test(year) ? { month: String(v.month), year } : null;
  }
  return { from: v.from || "", to: v.to || "" };
}
// The amount panel likewise: Equals or a From/To range, whichever was touched last; In/Out ride
// along with either.
function amountPanelChoice(cur, row, v) {
  cur = cur || {};
  const dir = row === "dir" ? { in: !!v.in, out: !!v.out } : { in: !!cur.in, out: !!cur.out };
  const value = row === "equals" ? (filled(v.equals) ? { equals: String(v.equals).trim() } : {})
    : row === "range" ? { from: String(v.from || "").trim(), to: String(v.to || "").trim() }
    : filled(cur.equals) ? { equals: cur.equals } : (filled(cur.from) || filled(cur.to)) ? { from: cur.from || "", to: cur.to || "" } : {};
  return { ...value, ...dir };
}
// What a date filter picked, in words: "Last 30 Days", "March 2026", "Dec 3, 2026", "Nov 1 to Nov 30".
function dateFilterLabel(d) {
  if (!d) return "";
  if (d.preset) return tr((DATE_PRESETS.find(p => p[0] === d.preset) || [, ""])[1]);
  if (filled(d.month) && filled(d.year)) return `${MONTH_NAMES()[+d.month - 1]} ${d.year}`;
  if (filled(d.from) && filled(d.to)) return d.from === d.to ? niceDate(d.from) : `${niceDate(d.from)} ${tr("to")} ${niceDate(d.to)}`;
  if (filled(d.from)) return `${tr("From")} ${niceDate(d.from)}`;
  if (filled(d.to)) return `${tr("To")} ${niceDate(d.to)}`;
  return "";
}
function amountFilterLabel(a) {
  if (!a) return "";
  const dir = !!a.in !== !!a.out ? (a.in ? tr("In") : tr("Out")) : "";
  const amt = filled(a.equals) ? `= ${a.equals}` : (filled(a.from) && filled(a.to) ? `${a.from} ${tr("to")} ${a.to}`
    : filled(a.from) ? `≥ ${a.from}` : filled(a.to) ? `≤ ${a.to}` : "");
  return [amt, dir].filter(Boolean).join(" · ");
}
// Ticked values in words: "Costco, Truist", "Costco, Truist +2"; Status by its letters (C, R).
function listFilterLabel(key, v) {
  const vals = ticked(v);
  if (key === "status") return vals.join(", ");
  return vals.length <= 2 ? vals.join(", ") : `${vals.slice(0, 2).join(", ")} +${vals.length - 2}`;
}
function colFilterLabel(f, key) {
  return key === "date" ? dateFilterLabel(f.date) : key === "amount" ? amountFilterLabel(f.amount) : listFilterLabel(key, f[key]);
}
const REG_COLS = { status: "Status", date: "Date", payee: "Payee", category: "Category", memo: "Memo", amount: "Amount" };
function colFilterButton(f, key) {
  const label = tr(REG_COLS[key]);
  return `<button type="button" class="colf${regColActive(f, key) ? " on" : ""}" data-colf="${key}" title="${esc(tr("Filter by"))} ${esc(label)}" aria-label="${esc(tr("Filter by"))} ${esc(label)}" aria-haspopup="dialog">${FILTER_ICON}</button>`;
}
// The register's header row: each filterable column with its funnel; active ones marked and their
// filter named in words.
function registerHead(f, lockCell) {
  const th = (key, label, cls = "", extra = "") => `<th class="${cls}${key && regColActive(f, key) ? " factive" : ""}"${extra}>${label}${key ? colFilterButton(f, key) : ""}${
    key && regColActive(f, key) ? `<div class="fdesc"${TEXT_COLS.includes(key) ? ' translate="no"' : ""}>${esc(colFilterLabel(f, key))}</div>` : ""}</th>`;
  return `<tr><th class="gripcol">${lockCell}</th>${th("status", "C", "status", ' title="Cleared / Reconciled"')}${th("date", "Date")}<th>Num</th>${th("payee", "Payee")}${
    th("category", "Category")}${th("memo", "Memo")}${th("amount", "Amount", "num")}<th class="num">Balance</th></tr>`;
}

// ---------- the filter panel: small, under the column's funnel ----------
// Changes apply at once (the register redraws underneath; the panel stays open). Click outside it
// or press Esc to close it.
let FPANEL = null;
function closeFilterPanel() {
  if (FPANEL) { FPANEL.el.remove(); FPANEL = null; }
}
document.addEventListener("mousedown", e => {
  if (FPANEL && !FPANEL.el.contains(e.target) && !(e.target.closest && e.target.closest("[data-colf], #regFiltersBtn"))) closeFilterPanel();
}, true);
document.addEventListener("keydown", e => {
  if (FPANEL && e.key === "Escape" && FPANEL.el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); closeFilterPanel(); }
}, true);
window.addEventListener("hashchange", closeFilterPanel);
window.addEventListener("resize", () => placeFilterPanel());
function placeFilterPanel() {
  if (!FPANEL) return;
  const a = FPANEL.anchor();
  if (!a || !a.isConnected) { closeFilterPanel(); return; }
  const r = a.getBoundingClientRect(), el = FPANEL.el;
  const vw = document.documentElement.clientWidth;
  el.style.top = `${r.bottom + 4 + window.scrollY}px`;
  el.style.left = `${Math.max(8, Math.min(r.left, vw - el.offsetWidth - 8)) + window.scrollX}px`;
}
// key: the column; ctx: { f (the account's filters), account, anchor() (what it hangs under), apply() }.
async function openFilterPanel(key, ctx) {
  if (FPANEL && FPANEL.key === key) { closeFilterPanel(); return; }
  closeFilterPanel();
  const el = document.createElement("div");
  el.className = "fpanel";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", `${tr("Filter by")} ${tr(REG_COLS[key])}`);
  document.body.appendChild(el);
  const P = FPANEL = { el, key, find: "", values: null, ...ctx };
  if (TEXT_COLS.includes(key)) {
    P.values = await GET(`/api/transactions/values?account=${ctx.account}`).then(v => v[key]).catch(() => ({ recent: [], all: [] }));
    if (FPANEL !== P) return;
  }
  drawFilterPanel();
  placeFilterPanel();
  const first = q(TEXT_COLS.includes(key) ? ".ffind" : "input, select, button", el);
  if (first) first.focus();
}
// Apply a change: the register redraws, the panel stays where it was (and shows the new choice).
// Applied from the keyboard (Enter, the person saying "done"), the panel closes instead.
// The redraw takes an entry in progress with it, so that's asked first: kept, no filter changes and
// the panel shows them as they are.
async function applyFilterPanel(change, redraw, close) {
  const P = FPANEL;
  if (!P || P.asking) return;   // (asking takes the focus out of a box, which says it changed)
  P.asking = true;
  const go = await entryLeave();
  P.asking = false;
  if (!go) { if (FPANEL === P) { if (TEXT_COLS.includes(P.key)) drawTextList(); else drawFilterPanel(); } return; }
  change();
  if (FPANEL === P && TEXT_COLS.includes(P.key)) drawTextList();
  if (close && FPANEL === P) closeFilterPanel();
  try { await P.apply(); } catch (e) { toast(e.message, true); }
  if (FPANEL !== P) return;
  if (redraw) drawFilterPanel();
  placeFilterPanel();
  if (TEXT_COLS.includes(P.key)) { const fi = q(".ffind", P.el); if (fi && document.activeElement !== fi) fi.focus(); }
}
function drawFilterPanel() {
  const P = FPANEL, f = P.f, key = P.key, el = P.el;
  const on = c => c ? " on" : "";
  const title = `<div class="fp-title">${esc(tr("Filter by"))} ${esc(tr(REG_COLS[key]))}</div>`;
  if (TEXT_COLS.includes(key)) {
    el.innerHTML = `${title}<input type="search" class="ffind" placeholder="Find…" aria-label="${esc(tr("Find"))}" autocomplete="off" value="${esc(P.find)}">
      <div class="fp-list"></div><div class="small muted fp-hint"></div>`;
    const fi = q(".ffind", el);
    fi.addEventListener("input", () => { P.find = fi.value; drawTextList(); });
    fi.addEventListener("keydown", e => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      // Enter: tick everything shown, apply, and close (nothing new to tick: just close).
      const next = textPanelEnter(P.values, ticked(f[key]), P.find);
      if (next.length === ticked(f[key]).length) { closeFilterPanel(); return; }
      applyFilterPanel(() => { f[key] = next; }, false, true);
    });
    el.addEventListener("change", e => {
      const b = e.target.closest("[data-val]");
      if (!b) return;
      const next = textPanelToggle(ticked(f[key]), b.dataset.val, b.checked);
      applyFilterPanel(() => { if (next.length) f[key] = next; else delete f[key]; }, false);
    });
    drawTextList();
    return;
  }
  if (key === "status") {
    const cur = ticked(f.status);
    el.innerHTML = `${title}<div class="fp-list">${STATUS_CHOICES.map(([v, l]) =>
      `<label class="check fp-item"><input type="checkbox" data-st-f="${v}" ${cur.includes(v) ? "checked" : ""}> ${l}</label>`).join("")}</div>`;
    qa("[data-st-f]", el).forEach(b => b.onchange = () => {
      const next = textPanelToggle(ticked(f.status), b.dataset.stF, b.checked);
      applyFilterPanel(() => { if (next.length) f.status = next; else delete f.status; }, false);
    });
    return;
  }
  if (key === "date") {
    const d = f.date || {};
    const mode = d.preset ? "preset" : filled(d.month) ? "month" : (filled(d.from) || filled(d.to)) ? "range" : "any";
    el.innerHTML = `${title}<div class="fp-rows">
      <button type="button" class="fp-row${on(mode === "any")}" data-drow="any">Any date</button>
      ${DATE_PRESETS.map(([v, l]) => `<button type="button" class="fp-row${on(d.preset === v)}" data-drow="preset" data-preset="${v}">${l}</button>`).join("")}
      <div class="fp-row fp-line${on(mode === "month")}"><select data-dm="month" aria-label="Month"><option value="">Month</option>${MONTH_NAMES().map((m, i) =>
        `<option value="${i + 1}" ${mode === "month" && +d.month === i + 1 ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
        <input data-dm="year" class="num fp-year" inputmode="numeric" maxlength="4" placeholder="Year" aria-label="Year" value="${mode === "month" ? esc(d.year || "") : ""}"></div>
      <div class="fp-row fp-line${on(mode === "range")}"><label>From <input type="date" data-dr="from" value="${mode === "range" ? esc(d.from || "") : ""}"></label>
        <label>To <input type="date" data-dr="to" value="${mode === "range" ? esc(d.to || "") : ""}"></label></div></div>
      <div class="small muted fp-hint">One day: the same day in From and To.</div>`;
    const set = (choice, close) => {
      if (choice === null || !FPANEL || FPANEL.el !== el) return;
      applyFilterPanel(() => { if (Object.keys(choice).length) f.date = choice; else delete f.date; }, true, close);
    };
    // (a row chosen with the keyboard, Enter or Space, counts as Enter: the panel closes)
    qa("[data-drow]", el).forEach(b => b.onclick = e => set(datePanelChoice(b.dataset.drow, { preset: b.dataset.preset }), e.detail === 0));
    const month = () => datePanelChoice("month", { month: q("[data-dm=month]", el).value, year: q("[data-dm=year]", el).value });
    const range = () => datePanelChoice("range", { from: q("[data-dr=from]", el).value, to: q("[data-dr=to]", el).value });
    qa("[data-dm]", el).forEach(x => x.onchange = () => set(month()));
    qa("[data-dr]", el).forEach(x => x.onchange = () => set(range()));
    qa("[data-dm], [data-dr]", el).forEach(x => x.onkeydown = e => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      set(x.dataset.dm ? month() : range(), true);
    });
    return;
  }
  // Amount
  const a = f.amount || {};
  const mode = filled(a.equals) ? "equals" : (filled(a.from) || filled(a.to)) ? "range" : "";
  const val = k => esc(mode && filled(a[k]) ? a[k] : "");
  el.innerHTML = `${title}<div class="fp-rows">
    <div class="fp-row fp-line${on(mode === "equals")}"><label>Equals <input data-am="equals" class="num" inputmode="decimal" placeholder="0.00" value="${val("equals")}"></label></div>
    <div class="fp-row fp-line${on(mode === "range")}"><label>From <input data-am="from" class="num" inputmode="decimal" placeholder="0.00" value="${mode === "range" ? val("from") : ""}"></label>
      <label>To <input data-am="to" class="num" inputmode="decimal" placeholder="0.00" value="${mode === "range" ? val("to") : ""}"></label></div>
    <div class="fp-row fp-line"><label class="check"><input type="checkbox" data-am="in" ${a.in ? "checked" : ""}> In (money in)</label>
      <label class="check"><input type="checkbox" data-am="out" ${a.out ? "checked" : ""}> Out (money out)</label></div></div>
    <div class="small muted fp-hint">Amounts match either direction: 50 finds a $50 payment and a $50 deposit.</div>`;
  const isAmount = s => !filled(s) || /^\s*\$?\s*[\d,]*(\.\d*)?\s*$/.test(s) && /\d/.test(s);
  const set = (row, v, close) => {
    const bad = Object.values(v).find(x => typeof x === "string" && !isAmount(x));
    if (bad !== undefined) { toast(tr("Type an amount like 12.50"), true); return; }
    const next = amountPanelChoice(f.amount, row, v);
    applyFilterPanel(() => { if (regColActive({ amount: next }, "amount")) f.amount = next; else delete f.amount; }, true, close);
  };
  const value = n => q(`[data-am=${n}]`, el).value;
  const commit = (x, close) => {
    const row = x.dataset.am === "equals" ? "equals" : (x.dataset.am === "from" || x.dataset.am === "to") ? "range" : "dir";
    set(row, row === "equals" ? { equals: value("equals") } : row === "range" ? { from: value("from"), to: value("to") }
      : { in: q("[data-am=in]", el).checked, out: q("[data-am=out]", el).checked }, close);
  };
  qa("[data-am]", el).forEach(x => {
    x.onchange = () => { if (FPANEL && FPANEL.el === el) commit(x); };
    // Enter: apply and close.
    if (x.type !== "checkbox") x.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); commit(x, true); } };
  });
}
// The text panel's list: ticked values on top, then what the finder shows (at most 300 at a time).
function drawTextList() {
  const P = FPANEL;
  if (!P) return;
  const l = textPanelList(P.values || {}, ticked(P.f[P.key]), P.find);
  const shown = l.shown.slice(0, 300);
  const item = (v, on) => `<label class="check fp-item"><input type="checkbox" data-val="${esc(v)}" ${on ? "checked" : ""}> <span translate="no">${esc(v)}</span></label>`;
  q(".fp-list", P.el).innerHTML = l.pinned.map(v => item(v, true)).join("") + (l.pinned.length && shown.length ? '<div class="fp-sep"></div>' : "")
    + shown.map(v => item(v, false)).join("")
    + (!l.pinned.length && !shown.length ? `<div class="small muted">${P.find.trim() ? tr("Nothing matches") : tr("Nothing in the last 90 days. Type to search all of this account.")}</div>` : "");
  q(".fp-hint", P.el).textContent = P.find.trim()
    ? (l.shown.length > 300 ? tr("Showing the first 300. Type more to narrow it.") : tr("Enter ticks everything shown and closes."))
    : tr("The last 90 days. Type to search all of this account.");
}
// On a phone some columns are hidden: their filters are reached from the Filters button beside
// the search instead (the panel then hangs under that button).
function colFilterPicker(f) {
  return dialog(tr("Filter by"), `<div style="display:flex;flex-direction:column;gap:6px">${Object.entries(REG_COLS).map(([k, l]) =>
    `<button type="button" data-pickcol="${k}" class="${regColActive(f, k) ? "primary" : ""}" style="text-align:left">${l}${
      regColActive(f, k) ? ` · <span${TEXT_COLS.includes(k) ? ' translate="no"' : ""}>${esc(colFilterLabel(f, k))}</span>` : ""}</button>`).join("")}</div>`, [{ label: "Close" }]);
}

// The entry lock (Mike's rule): a cleared or reconciled entry only moves between C and R.
// Stepping it down to Uncleared (which unlocks it) is one entry at a time, after a confirmation.
const UNCLEAR_Q = {
  R: "This item has already been reconciled. Are you sure you want to mark it as Uncleared?",
  C: "This item has already been cleared. Are you sure you want to mark it as Uncleared?",
};
// The register's status click: blank → C → R → blank (that last step confirmed). Null: not now.
async function statusStep(cur) {
  const next = { "": "C", "C": "R", "R": "" }[cur || ""];
  if (next === "" && UNCLEAR_Q[cur] && !(await confirmBox(UNCLEAR_Q[cur]))) return null;
  return next;
}
async function setEntryStatus(id, cur, next) {
  return api("POST", `/api/transactions/${id}/status`, { status: next, ...(next === "" && UNCLEAR_Q[cur] ? { confirm: true } : {}) });
}
// ---------- register styling (Mike's three layers, Package C) ----------
// Every row, always (no setting): banding by ENTRY (a split payment's or paystub's lines share one
// shade; it runs straight through the future rows too), a translucent overlay on entries dated
// after today, and a bar on both edges naming the direction in the account being viewed: money in
// or money out, in the hues Bills & Deposits uses for them. A transfer is colored by what it does
// here (paying a card is "out" in Checking, "in" on the card). The one override: a future-dated
// row's bars are yellow. The Amount column is one signed column: + money in, - money out, the
// sign bold in the direction hue, the digits plain.
// The register's entries in order: one line each, a split payment's (or paystub's) lines together.
function regEntries(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i];
    if (!t.group_id) { out.push({ one: t }); continue; }
    const parts = [t];
    while (i + 1 < rows.length && rows[i + 1].group_id === t.group_id) parts.push(rows[++i]);
    out.push({ group: parts });
  }
  return out;
}
// Banding: each line's shade (0 or 1), counting entries rather than lines.
function regLineBands(rows) {
  return regEntries(rows).flatMap((e, i) => (e.one ? [e.one] : e.group).map(() => i % 2));
}
// The direction of an amount in the account being viewed (its sign there).
const regDirection = cents => cents < 0 ? "out" : "in";
// The bar: the direction, or "future" for an entry dated after today (whatever its direction).
const regAccent = (cents, date, today) => date > today ? "future" : regDirection(cents);
// The signed amount: the sign carries the direction hue (bold); the digits carry none.
function signedAmount(cents, cur) {
  if (!cents) return fmt(0, true, cur);
  return `<span class="sgn ${regDirection(cents)}">${cents < 0 ? "-" : "+"}</span>${fmt(Math.abs(cents), true, cur)}`;
}
// ---------- end of register styling ----------
// ---------- register actions (rules) ----------
// Selection mode, the right-click menus, per-tab Undo and the navigation memory (Mike's design,
// Package D), kept apart from the screen so they can be checked on their own.
// One register entry (a line, or a split payment's lines together) as a selection key.
const selKey = t => t.group_id ? "g" + t.group_id : "t" + t.id;
// Shift-click (or a second long press on touch): everything from the anchor to that entry, in the
// order on screen.
function selRange(keys, anchor, target) {
  const a = keys.indexOf(anchor), b = keys.indexOf(target);
  if (a < 0 || b < 0) return [target];
  return keys.slice(Math.min(a, b), Math.max(a, b) + 1);
}
// The right-click menu for an entry. e: { status, payee, category, group, transfer (any line moves
// money between accounts), xlink (with another environment), other (the other account, same
// environment), sched (entered from a scheduled item) }; sel: { on, picked, count } (selection
// mode, this row selected, how many are). Returns null (nothing: an unselected row in selection
// mode), the mass menu (a selected row while 2 or more are), or the single-entry menu. Each item is
// [id, off]: off means shown but unavailable (a cleared or reconciled entry is locked).
// Never in the mass menu: Delete (nothing is deleted in bulk), Mark Uncleared (stepping down is one
// entry at a time), Filter to this Payee or Category (meaningless across several).
function regMenu(e, sel) {
  if (sel && sel.on && !sel.picked) return null;
  if (e.checkpoint) return sel && sel.on ? null : [["edit"], ["delete"]];   // (a balance checkpoint)
  if (sel && sel.on && sel.picked && sel.count >= 2)
    return [["editSelected"], ["markC"], ["markR"], ["selectAll"], ["clearSelection"]];
  const locked = e.status === "C" || e.status === "R";
  const items = [["edit"]];
  for (const [s, id] of [["C", "markC"], ["R", "markR"], ["", "markU"]]) if ((e.status || "") !== s) items.push([id]);
  if (e.payee) items.push(["filterPayee"]);
  if (e.category && !e.group) items.push(["filterCategory"]);
  items.push(["select"]);
  if (!e.xlink) items.push(["duplicate"]);   // (a split payment or paystub: its own form, filled in from this one)
  if (!e.sched) items.push(["recurring"]);
  if (!e.transfer) items.push(["move", locked]);
  items.push(["delete", locked]);
  if (e.other && !e.group) items.push(["goOther"]);
  if (e.sched) items.push(["openBill"]);
  return items;
}
// Undo: each tab keeps its own last five actions (newest last); a sixth pushes the oldest out.
const UNDO_DEPTH = 5;
function undoPush(stack, step) { return [...(stack || []), step].slice(-UNDO_DEPTH); }
// What an action is called in Undo ("Undo deletion of register entry?").
function undoLabel(method, url, body) {
  const u = String(url).split("?")[0];
  body = body || {};
  const n = (body.ids || []).length;
  if (u === "/api/transactions/bulk") {
    const ch = body.changes || {};
    return Object.keys(ch).length === 1 && ch.status ? `Mark ${ch.status === "R" ? "Reconciled" : "Cleared"} on ${n} entries`
      : `edit of ${n} entries`;
  }
  if (/^\/api\/transactions\/\d+\/status$/.test(u)) return `Mark ${{ C: "Cleared", R: "Reconciled" }[body.status] || "Uncleared"}`;
  if (/^\/api\/transactions\/\d+\/account$/.test(u)) return "move to another account";
  if (/^\/api\/transactions\/\d+\/duplicate$/.test(u)) return "duplicate of register entry";
  if (/^\/api\/transactions\/group\/\d+$/.test(u)) return method === "DELETE" ? "deletion of split payment" : "change of split payment";
  if (/^\/api\/transactions\/\d+$/.test(u)) return method === "DELETE" ? "deletion of register entry" : "edit of register entry";
  if (u === "/api/transactions") return "new register entry";
  if (u === "/api/bills") return "new scheduled item";
  if (/^\/api\/bills\/\d+$/.test(u)) return method === "DELETE" ? "deletion of scheduled item" : "change of scheduled item";
  if (/^\/api\/bills\/\d+\/enter/.test(u) || /^\/api\/scheduled/.test(u)) return "entering a scheduled item";
  if (/^\/api\/bills\/\d+\/skip/.test(u)) return "skipping a scheduled item";
  if (/^\/api\/paystubs/.test(u)) return "paystub";
  return "last change";
}
// The navigation memory (within one browser session, per person and environment): the last
// account, report or other subtab viewed on each tab, never anything typed. A tab tapped with no
// destination named goes back there; one that no longer exists (or can't be seen) is forgotten.
// (Reports and Settings remember theirs with the tab strips' rules since 2026-12-11: see tabStrip)
const NAV_TABS = ["accounts", "bills"];
function navRemember(mem, tab, sub) {
  if (!NAV_TABS.includes(tab)) return mem || {};
  const m = { ...(mem || {}) };
  if (sub) m[tab] = String(sub); else delete m[tab];   // (its first page, viewed last: that's where it goes)
  return m;
}
function navTarget(mem, tab, valid) {
  const s = (mem || {})[tab];
  return s && (!valid || valid(tab, s)) ? `#/${tab}/${s}` : null;
}
// ---------- end of register actions (rules) ----------
function registerRows(rows) {
  // How many register lines (a split payment counts once) share each date.
  regDayCount = {};
  const seenGroup = new Set();
  for (const t of rows) {
    if (t.group_id) { if (seenGroup.has(t.group_id)) continue; seenGroup.add(t.group_id); }
    regDayCount[t.date] = (regDayCount[t.date] || 0) + 1;
  }
  const out = regEntries(rows);
  const today = todayISO();
  // A row's layers: its band, the future overlay, and its bar.
  const look = (i, cents, date) => `${i % 2 ? " band" : ""}${date > today ? " future" : ""} acc-${regAccent(cents, date, today)}`;
  return out.map((r, i) => {
    if (r.one && r.one.checkpoint) {
      // A balance checkpoint: the balance the bank showed at this place; purple bars, no amount, always
      // cleared (no status to click), never selected for a mass edit. It can move within its day.
      const t = r.one;
      return `<tr class="click checkpoint${i % 2 ? " band" : ""} acc-checkpoint" data-id="${t.id}" data-key="${selKey(t)}" data-cp="1"><td class="gripcol">${regSel ? "" : regUnlocked ? moveBtns(t) : ""}</td><td class="status C cpst" title="${esc(tr("A balance checkpoint is always cleared"))}">C</td>
        <td class="small rdate">${niceDate(t.date)}</td><td class="small"></td><td><b>${esc(tr("Balance checkpoint"))}</b></td>
        <td class="small"></td><td class="small muted">${esc(t.memo)}</td>
        <td class="num amt"></td>
        <td class="num">${t.running_balance == null ? "" : fmt(t.running_balance, false, t)}</td></tr>`;
    }
    if (r.one) {
      const t = r.one;
      return `<tr class="click${look(i, t.amount, t.date)}${selPicked(t)}"${t.date > today ? ' title="Dated after today"' : ""} data-id="${t.id}" data-key="${selKey(t)}"><td class="gripcol">${regSel ? selBox(t) : regUnlocked ? moveBtns(t) : ""}</td><td class="status ${t.status}" data-st="${t.id}" title="Click: blank → cleared → reconciled">${t.status || "·"}</td>
        <td class="small rdate">${niceDate(t.date)}</td><td class="small">${esc(t.number)}</td><td>${esc(t.payee)}${t.attachments ? ` <span class="clip" title="${t.attachments} receipt${t.attachments === 1 ? "" : "s"} or file${t.attachments === 1 ? "" : "s"} attached">${CLIP_ICON}${t.attachments > 1 ? t.attachments : ""}</span>` : ""}${t.auto || payPills(t) ? `<div class="tagrow">${t.auto ? '<span class="pill auto" title="Recorded automatically from an automatic scheduled item">⟳ auto</span>' : ""}${payPills(t)}</div>` : ""}</td>
        <td class="small">${esc(t.category_label)}${otherSide(t)}</td><td class="small muted">${esc(t.memo)}</td>
        <td class="num amt">${signedAmount(t.amount, t)}</td>
        <td class="num">${t.running_balance == null ? "" : fmt(t.running_balance, false, t)}</td></tr>`;
    }
    const g = r.group, top = g[0], sum = g.reduce((s, t) => s + t.amount, 0);
    // The line's balance is the one after the whole entry: its last part in date order (the
    // last shown when the register is oldest first, the first when newest first).
    const last = regOldestFirst ? g[g.length - 1] : g[0];
    const label = p => p.memo.split(" · ")[0] || p.category_label || "Part";
    // A paystub: gross pay and how many taxes and deductions came out of it.
    const stub = g.some(p => p.paystub);
    const summary = stub
      ? `<button type="button" class="pill green pillbtn" data-stubtag="${top.group_id}" title="Open the paystub">Paystub</button> gross ${fmt(g.filter(p => p.amount > 0).reduce((s, p) => s + p.amount, 0), true, top)} · ${g.filter(p => p.amount < 0).length} taxes &amp; deductions${payPills(g.find(p => p.pay_flag) || {})}`
      // ("Split" opens the split editor, as "Paystub" opens the paystub; a loan payment's stays a label).
      // A register entry split by category shows the pill alone (Mike, 2026-12-09): its parts are in the
      // ▸ rows and the editor. A loan payment, an entered bill or deposit and a card statement keep
      // their list of parts.
      : `${g.some(p => p.transfer_id || p.xlink_id) ? '<span class="pill">Split</span>'
        : `<button type="button" class="pill pillbtn" data-splittag="${top.id}" title="Open the split">Split</button>`}${
        plainRegisterSplit(g) ? "" : " " + g.slice().reverse().map(p => esc(label(p))).join(" · ")}`;
    // One line; its parts fold out with ▸ (and stay open while the register is used).
    const open = REG_OPEN.has(String(top.group_id));
    return `<tr class="click${look(i, sum, top.date)}${selPicked(top)}"${top.date > today ? ' title="Dated after today"' : ""} data-group="${top.group_id}" data-key="${selKey(top)}"${stub ? ' data-paystub="1"' : ""}><td class="gripcol">${regSel ? selBox(top) : regUnlocked ? moveBtns(top) : ""}</td><td class="status ${top.status}" data-gst="${top.group_id}" title="Click: blank → cleared → reconciled">${top.status || "·"}</td>
        <td class="small rdate">${niceDate(top.date)}</td><td class="small">${esc(top.number)}</td><td>${esc(top.payee)}
          <button type="button" class="tiny grp-tog" data-tog="${top.group_id}" aria-expanded="${open}" title="Show or hide its parts">${open ? "▾" : "▸"} ${g.length} parts</button>${top.auto ? '<div class="tagrow"><span class="pill auto" title="Recorded automatically from an automatic scheduled item">⟳ auto</span></div>' : ""}</td>
        <td class="small">${summary}</td><td class="small muted"></td>
        <td class="num amt">${signedAmount(sum, top)}</td>
        <td class="num">${last.running_balance == null ? "" : fmt(last.running_balance, false, last)}</td></tr>` +
      // (its parts: the entry's shade and bars; each part's own amount signed as it is)
      g.slice().reverse().map(p => `<tr class="small muted grp-part${look(i, sum, top.date)}" data-part="${top.group_id}"${open ? "" : " hidden"}><td class="gripcol"></td><td></td><td></td><td></td><td style="padding-left:22px">↳ ${esc(label(p))}</td>
        <td class="small">${esc(p.category_label || "(lender holds it)")}</td><td></td>
        <td class="num amt">${signedAmount(p.amount, p)}</td><td></td></tr>`).join("");
  }).join("");
}

// A paycheck in the register: "take-home only" entries, and a flag when less is filled in
// than is usual for that employer (until it's filled in, or marked complete as is).
function payPills(t) {
  let h = "";
  if (t.paycheck != null && !t.paystub) h += ` <span class="pill" title="A paycheck recorded with its take-home pay${t.paycheck === 2 ? " (marked complete as is)" : ""}">Paycheck</span>`;
  if (t.pay_flag) h += ` <span class="pill amber" title="Less is filled in than usual for this employer">⚑ ${esc(t.pay_flag)}</span>`;
  return h;
}

// A register entry split by category (not a loan payment or transfer, not entered from a scheduled
// item, not a card statement, not a paystub): the kind whose amount can change with its split.
function plainRegisterSplit(g) {
  const top = g[0];
  return !g.some(p => p.paystub || p.transfer_id || p.xlink_id || p.sched_bill_id) &&
    !(String(top.payee || "").endsWith(" statement") && String(top.memo || "").startsWith("Statement balance"));
}
async function groupDialog(rows, gid, done, acc) {
  const g = rows.filter(t => t.group_id == gid);
  const total = g.reduce((s, t) => s + t.amount, 0);
  // Its amount can change here too (Mike, 2026-12-09), for a register entry split by category the person
  // may edit: a new amount opens the split editor to make the parts add up to it before anything saves.
  let info = null;
  if (acc && canEdit() && !acc._shared && !S.shareCtx && plainRegisterSplit(g)) {
    info = await GET(`/api/transactions/${g[0].id}/split`).catch(() => null);
    if (!(info && info.offered && info.mode === "split" && !info.remainder && !info.statement && !info.scheduled)) info = null;
  }
  const r = await dialog("Split payment: " + (g[0].payee || ""), `<p class="small muted">${niceDate(g[0].date)} · one payment made of ${g.length} parts</p>
    <table>${g.slice().reverse().map(p => `<tr><td>${esc(p.memo.split(" · ")[0])}</td><td class="small">${esc(p.category_label || "(lender holds it)")}</td><td class="num">${fmt(p.amount, false, p)}</td></tr>`).join("")}
    <tr><td><b>Total</b></td><td></td><td class="num"><b>${fmt(total)}</b></td></tr></table>
    <div class="form" style="margin-top:10px"><div><label>Date paid</label><input type="date" name="date" value="${esc(g[0].date)}"></div>
      ${info ? `<div><label>Amount</label><input name="amount" class="num" inputmode="decimal" value="${dollars(Math.abs(total))}"></div>` : ""}</div>
    <p class="small muted">${g.some(p => p.transfer_id || p.xlink_id)
      ? "Changing the date moves every part of the payment. To change the amounts, delete this payment and record it again."
      : "Changing the date moves every part of the payment. To change its parts, choose Edit split (or click Split in the register)."}</p>`,
    [{ label: "Delete payment", cls: "danger", action: async () => {
      if (!(await confirmBox("Delete this whole payment (all parts, including the loan side)?"))) return false;
      await api("DELETE", "/api/transactions/group/" + gid); toast("Payment deleted"); done(); } },
     ...(acc && canEdit() && !acc._shared && !S.shareCtx ? [{ label: "Schedule…", action: () => {
      // One scheduled item for the whole payment (the server counts its total).
      setTimeout(() => scheduleFromEntry(acc, g[0]), 0);
     } }] : []),
     { label: "Close" },
     { label: info ? "Save" : "Save date", cls: "primary", action: async root => {
      const d = q("[name=date]", root).value;
      if (info) {
        const cents = amountCents(q("[name=amount]", root).value);
        if (!(cents > 0)) { const e = new Error(tr("Enter the amount")); e.field = "amount"; throw e; }
        // A new amount: nothing saves yet; the split editor opens to make the parts add up to it.
        if (cents !== Math.abs(total)) return { rebalance: true, cents, date: d };
      }
      if (d === g[0].date) return true;
      const r = await api("PUT", "/api/transactions/group/" + gid, { date: d });
      toast("Payment moved to " + niceDate(d) + (r.next_date ? `; next scheduled payment now ${niceDate(r.next_date)}` : ""));
      done(); } }]);
  if (r && r.rebalance) {
    await new Promise(res => setTimeout(res, 60));   // (this dialog's own closing finishes first)
    rebalanceSplitEditor(acc, g, info, r.cents, r.date, done);
  }
}
// The split editor after an entry's amount changed (Mike, 2026-12-09): its parts as they were, and at the
// top a counting line, never a category: what's still to place (positive) or over (negative) against the
// new amount. "Let the remainder do the counting and the categories track where money went." It saves
// only at zero, the amount and the split together; Cancel leaves the entry exactly as it was.
function rebalanceSplitEditor(acc, g, info, cents, date, done) {
  const top = g[0], lines = info.lines.map(l => ({ category_id: l.category_id, amount: dollars(l.amount) }));
  const p = dialog(tr("Edit split"), `<p class="small" id="rebalWhy">${esc(tr("The amount changed, so the split must add up to the new amount"))}:
      <b>${fmt(info.sign * cents, true, acc)}</b> (${esc(tr("it was"))} ${fmt(info.sign * info.total, true, acc)}).
      ${esc(tr("Add a part or change the parts until the top line reads zero; it only counts, it never takes a category."))}</p>
    ${splitEditorHtml("editSplit", tr("Still to place"), lines, true)}`,
    [{ label: "Cancel" },
     { label: "Save", cls: "primary", action: async () => {
       const parts = ed.read();
       const left = carveLeft(cents, parts.map(x => amountCents(x.amount) || 0));
       if (left) { const e = new Error(`${tr("The parts must add up to the new amount")}: ${fmt(Math.abs(left), true, acc)} ${tr(left > 0 ? "still to place" : "too much")}`); e.field = "split"; throw e; }
       await api("POST", `/api/transactions/${top.id}/amount`, { amount: (cents / 100).toFixed(2), lines: parts });
       if (date && date !== top.date) await api("PUT", "/api/transactions/group/" + top.group_id, { date });
       toast(tr("Amount and split saved")); setTimeout(done, 0);
     } }]);
  const ed = wireSplitEditor("editSplit", () => cents, acc);
  const box = q("#editSplit");
  const m = q(".rs-default .muted", box); if (m) m.remove();   // (no "(the rest)": the line only counts)
  // The counting line's name follows its sign: what's still to place, or what's over.
  const name = () => {
    const parts = qa(".rs-line [data-rs-amt]", box).map(i => amountCents(i.value) || 0);
    q(".rs-dname", box).textContent = tr(carveLeft(cents, parts) < 0 ? "Over" : "Still to place");
  };
  box.addEventListener("input", name); box.addEventListener("click", () => setTimeout(name, 0)); name();
  return p;
}

// ---------- PAYSTUBS ----------
// A paycheck in full: each earning, each tax and deduction (to a category, or to one of
// your accounts such as a 401(k) or HSA), and the take-home pay that reached this
// account. A new one starts from the latest paystub (same employer, else this account).
function paystubTargets(side, selected, payAcct) {
  const sel = v => v === selected ? "selected" : "";
  if (side === "earn" || side === "add") {
    return `<option value="">${side === "add" ? "Uncategorized" : "(choose)"}</option>` + S.cats.filter(c => c.kind === "income")
      .map(c => `<option value="c:${c.id}" ${sel("c:" + c.id)}>${esc(catFull(c))}</option>`).join("");
  }
  const accs = accountsHere(String(selected || "").replace(/^a:/, "")).filter(a => a.id != payAcct);
  // Part of the take-home pay deposited into another account: only my accounts.
  if (side === "split") return `<option value="">(choose the account)</option>` +
    accs.filter(a => !a.liability || "a:" + a.id === selected).map(a => `<option value="a:${a.id}" ${sel("a:" + a.id)}>${esc(a.name)}</option>`).join("");
  return `<option value="">(choose)</option><optgroup label="Taxes and other deductions">` +
    S.cats.filter(c => c.kind === "expense").map(c => `<option value="c:${c.id}" ${sel("c:" + c.id)}>${esc(catFull(c))}</option>`).join("") +
    `</optgroup><optgroup label="Sent to one of my accounts (401(k), HSA, savings...)">` +
    (accs.length ? accs.map(a => `<option value="a:${a.id}" ${sel("a:" + a.id)}>${esc(a.name)}</option>`).join("")
      // (without the account it goes to, a 401(k) or HSA deduction goes to Savings & Investments)
      : `<option value="" disabled>No other accounts: use Savings & Investments for a 401(k) or HSA</option>`) + `</optgroup>`;
}
function defaultPaystubLines() {
  const cid = full => { const c = S.cats.find(x => x.full_name === full); return c ? "c:" + c.id : ""; };
  return [
    { side: "earn", label: "Gross pay", to: cid("Wages & Salary : Gross Pay"), amount: "" },
    { side: "deduct", label: "Federal income tax", to: cid("Taxes : Federal Income Tax"), amount: "" },
    { side: "deduct", label: "Social Security", to: cid("Taxes : Social Security Tax"), amount: "" },
    { side: "deduct", label: "Medicare", to: cid("Taxes : Medicare Tax"), amount: "" },
    { side: "deduct", label: "State income tax", to: cid("Taxes : State Income Tax"), amount: "" },
  ];
}
// The remainder line ("Other deductions", or "Taxes and deductions" on older paystubs) isn't
// typed: it's worked out from the rest.
const isOtherLine = ln => !!ln.other || ["taxes and deductions", "other deductions"].includes(String(ln.label || "").trim().toLowerCase());
function stubLinesFrom(p) {
  return p.lines.filter(ln => !isOtherLine(ln)).map(ln => ({ side: ln.side, label: ln.label, amount: dollars(ln.amount),
    to: ln.account_id ? "a:" + ln.account_id : (ln.category_id ? "c:" + ln.category_id : "") }));
}
// A paycheck with as much as is known:
//   take-home pay (required): with nothing else it's recorded as take-home only;
//   earnings (gross pay...): then Other deductions = gross + additions - take-home -
//   the deductions itemized below it, worked out as they're typed (never below $0);
//   added after taxes (a reimbursement): folded away until needed.
async function paystubDialog(acc, gid, done, start) {
  start = start || {};
  const existing = gid ? await GET("/api/paystubs/" + gid) : null;
  let from = null;
  // Duplicate (start.copyOf): this paystub's details, dated today, as a new one.
  if (!existing && start.copyOf) from = await GET("/api/paystubs/" + start.copyOf);
  else if (!existing) {
    const qs = new URLSearchParams({ account: acc.id });
    if (start.employer) qs.set("employer", start.employer);
    if (start.bill_id) qs.set("bill", start.bill_id);
    from = (await GET("/api/paystubs/template?" + qs).catch(() => ({}))).template || null;
  }
  const knownNet = Number.isFinite(start.net) && start.net > 0 ? Math.round(start.net) : null;   // in cents
  let lines = existing ? stubLinesFrom(existing) : (from ? stubLinesFrom(from) : defaultPaystubLines());
  if (!lines.some(l => l.side === "earn")) lines.unshift(defaultPaystubLines()[0]);
  // (from a scheduled paycheck into more than one account: what reached each one this time)
  if (start.splits) lines = lines.filter(l => l.side !== "split").concat(start.splits.map(x =>
    ({ side: "split", label: "", to: "a:" + x.account_id, amount: dollars(x.amount) })));
  // Deposited into: what reached the account the pay goes into (its first line), and any
  // other accounts (the paystub's split lines). Take-home pay is their total. (A scheduled
  // paycheck's amount may be that total, or only what reaches its own account.)
  const fromDeposit = from ? (from.deposit != null ? from.deposit : from.net) : null;
  let mainStart = existing ? (existing.deposit != null ? existing.deposit : existing.net) : null;
  if (!existing) {
    if (knownNet != null) mainStart = !start.splits && from && fromDeposit !== from.net && knownNet === from.net ? fromDeposit : knownNet;
    else if (from) mainStart = fromDeposit;
  }
  let touched = false;   // lines typed into: a later employer change doesn't replace them
  const p = existing || {};
  const hasAdds = lines.some(l => l.side === "add");
  const detailsOpen = !!existing || !!from || hasAdds || foldOpen("paystub");
  const body = `<div class="form">
      <div class="wide"><label class="req">Employer (who paid you)</label><input name="employer" list="payeeList" autocomplete="off" value="${esc(p.employer || start.employer || (from && from.employer) || "")}"></div>
      <div><label class="req">Pay date</label><input type="date" name="date" value="${esc(p.date || start.date || todayISO())}"></div>
      <div class="wide"><label>Memo</label><input name="memo" value="${esc(p.memo || (start.copyOf && from && from.memo) || "")}" placeholder="optional, e.g. pay period"></div>
    </div>
    <div class="destbox">
      <div class="destline desthead"><label class="req">Deposited into</label><label class="req num">Amount</label><span></span></div>
      <div class="destline"><select name="account_id" aria-label="Deposited into">${acctOptions(p.account_id || acc.id)}</select>
        <input id="sNet" name="net" class="num" inputmode="decimal" placeholder="0.00" aria-label="Amount" value="${mainStart ? dollars(mainStart) : ""}"><span></span></div>
      <div id="stubSplit"></div>
      <div class="destfoot"><button type="button" class="small" data-addline="split" title="Pay split between accounts by direct deposit: enter what reached each one">+ Add an account</button>
        <span id="stubNetTotal"></span></div>
    </div>
    <div class="small muted" style="margin-top:3px">Enter what reached each account: the take-home pay is their total. Only have that? It's enough: add the paystub later from the register.</div>
    ${existing && existing.flag ? `<div class="notice" style="margin:8px 0 0">⚑ This paycheck: ${esc(existing.flag)} (compared with what's usual for ${esc(existing.employer)}).</div>` : ""}
    ${existing && (existing.flag || existing.complete) ? `<label class="check" style="margin:6px 0 0"><input type="checkbox" id="stubComplete" ${existing.complete ? "checked" : ""}> Complete as is: don't flag it</label>` : ""}
    ${from && !existing ? `<p class="small" style="margin:6px 0 0;color:var(--teal)">Started from your ${esc(niceDate(from.date))} paystub from ${esc(from.employer)}
      (take-home ${fmt(from.net, true)}): change only what's different this time.</p>` : ""}
    <details class="more-fold" id="stubMore" ${detailsOpen ? "open" : ""}><summary>Paystub details: gross pay and deductions <span class="muted">(optional)</span></summary><div class="more-body reorder" id="stubLines">
      <div class="acctlock right" style="margin:0">${lockButton("stubLock", false)}</div>
      <h3 style="margin:0 0 4px">Earnings</h3>
      <div id="stubEarn"></div><button type="button" class="small" data-addline="earn">+ Add an earning</button>
      <span class="small muted" style="margin-left:6px">overtime, bonus, commission...</span>
      <h3 style="margin:14px 0 4px">Taxes and deductions</h3>
      <div id="stubDeduct"></div><button type="button" class="small" data-addline="deduct">+ Add a deduction</button>
      <span class="small muted" style="margin-left:6px">health insurance, 401(k), HSA, union dues...</span>
      <div class="stubline other-line" id="stubOther"></div>
      <div id="stubAddBox" style="margin-top:12px;${hasAdds ? "" : "display:none"}"><h3 style="margin:0 0 4px">Added after taxes</h3><div id="stubAdd"></div></div>
      <button type="button" class="small linkbtn" data-addline="add" title="Money in the take-home pay that isn't pay: an expense reimbursement, a refund">+ Something added after taxes</button>
    </div></details>
    <div class="stubsum" id="stubSum"></div>
    ${existing ? "" : heldFilesHtml("ps")}
    <p class="small muted">Deductions sent to one of your accounts (a 401(k), an HSA) show up there as money in. Lines left at 0 are skipped.
      Whatever isn't itemized is recorded as <b>Other deductions</b>. In the budget a paycheck counts as its take-home pay.</p>`;
  const btns = [{ label: "Cancel" }];
  if (existing) btns.unshift({ label: "Delete paystub", cls: "danger", action: async () => {
    if (!(await confirmBox("Delete this paystub and every entry it made (including money sent to other accounts)?"))) return false;
    await api("DELETE", "/api/paystubs/" + gid); toast("Paystub deleted"); await loadBasics(); done && done(); } });
  btns.push({ label: existing ? "Save paystub" : "Save", cls: "primary", action: async root => {
    read();
    const t = sums();
    const base = { employer: q("[name=employer]", root).value, date: q("[name=date]", root).value,
      account_id: +q("[name=account_id]", root).value, memo: q("[name=memo]", root).value };
    const err = (m) => { const e = new Error(m); e.field = "net"; return e; };
    const noAcct = lines.findIndex(l => l.side === "split" && cents(l.amount) && !l.to);
    if (noAcct >= 0) { const e = new Error("Choose the account that amount went into"); e.field = `line_${noAcct}_to`; throw e; }
    if (!t.gross) {
      // Take-home only: a paycheck deposit; the paystub can follow.
      if (!t.main) throw err("Enter how much reached the account");
      if (existing) throw new Error("A paystub keeps its gross pay. To keep only the take-home pay, delete this paystub and enter the deposit.");
      if (start.replace_tx) {
        const n = await held.send(start.replace_tx);
        if (n) { toast(`${n} file${n === 1 ? "" : "s"} attached`); await loadBasics(); done && done(); }
        return true;
      }
      const splits = [];
      lines.forEach((l, i) => { if (l.side === "split" && cents(l.amount)) splits.push({ line: i, account_id: +l.to.slice(2), amount: l.amount }); });
      const r = await api("POST", "/api/paychecks/net", { ...base, net: (t.main / 100).toFixed(2), bill_id: start.bill_id || null, splits });
      const n = await held.send(r.id);
      toast(`Paycheck recorded${filesNote(n)}: ${fmt(r.net, true)} take-home. Add the paystub details any time from the register.`);
      await loadBasics(); done && done(); return;
    }
    if (t.main < 0) throw err(`The other accounts come to ${fmt(-t.main, true)} more than the take-home pay.`);
    if (t.other < 0) throw err(`The deductions come to ${fmt(-t.other, true)} more than gross pay minus take-home pay. Check the amounts, or add what was added after taxes (a reimbursement).`);
    const send = lines.filter(ln => num(ln.amount)).map(ln => ({ side: ln.side, label: ln.label, amount: ln.amount,
      category_id: ln.to.startsWith("c:") ? +ln.to.slice(2) : null, account_id: ln.to.startsWith("a:") ? +ln.to.slice(2) : null }));
    if (t.other > 0) send.push({ side: "deduct", label: "Other deductions", amount: (t.other / 100).toFixed(2), other: true });
    const f = { ...base, lines: send };
    if (start.bill_id && !existing) f.bill_id = start.bill_id;
    if (start.replace_tx && !existing) f.replace_tx = start.replace_tx;
    const r = existing ? await api("PUT", "/api/paystubs/" + gid, f) : await api("POST", "/api/paystubs", f);
    const done2 = q("#stubComplete", root);
    if (done2 && done2.checked !== !!existing.complete) await api("POST", "/api/paychecks/complete", { kind: "stub", id: r.group_id, complete: done2.checked });
    const n = existing ? 0 : await held.send(r.ids && r.ids[0]);
    toast(`Paystub saved${filesNote(n)}: ${fmt(r.net, true)} take-home of ${fmt(r.gross, true)}${t.other ? ` (${fmt(t.other, true)} in other deductions)` : ""}`);
    await loadBasics(); done && done();
  } });
  // From the split editor (Package H): until it's saved, a category split instead; once saved, the
  // paystub can be taken off again (the entry becomes a plain deposit at the same amount).
  if (start.splitTx && !existing) btns.unshift({ label: "Category split instead", action: () => {
    setTimeout(() => splitEntryEditor(acc, start.splitTx, done, "split"), 0); return true; } });
  if (existing && canEdit()) btns.unshift({ label: "Remove the paystub", cls: "danger", action: async () => {
    if (!(await confirmBox("Take the paystub off? The entry stays, as a plain deposit at the same amount."))) return false;
    await api("POST", `/api/paystubs/${gid}/detach`);
    toast(tr("Paystub removed")); await loadBasics(); done && done(); return true;
  } });
  const pr = dialog(existing ? "Paystub: " + (p.employer || "") : (start.replace_tx ? "Paystub details" : "Paycheck"), body, btns);
  const root = q("#dlgBody");
  if (!q("#payeeList")) root.insertAdjacentHTML("beforeend", `<datalist id="payeeList">${S.payees.map(x => `<option value="${esc(x.name)}">`).join("")}</datalist>`);
  const held = holdFiles("ps", root, start.files);
  const num = v => parseAmount(v) || 0;
  const cents = v => Math.abs(amountCents(v) || 0);
  // Lines are drawn in order (earnings, deductions, additions); field names match what is
  // sent, so a refused line is pointed at.
  function read() {
    qa("[data-line]", root).forEach(r => {
      const ln = lines[+r.dataset.line];
      const lab = q("input.ln-label", r);
      if (lab) ln.label = lab.value;
      ln.to = q("select.ln-to", r).value; ln.amount = q("input.ln-amt", r).value;
    });
  }
  // Gross pay, additions, itemized deductions and take-home: Other deductions is the rest.
  function sums() {
    const sum = side => lines.filter(l => l.side === side).reduce((s, l) => s + cents(l.amount), 0);
    const gross = sum("earn"), add = sum("add"), ded = sum("deduct"), split = sum("split");
    let main = cents(q("#sNet", root).value), net = main + split;
    // nothing typed for the first account: everything is itemized, and it got the rest
    if (!main && gross) { net = gross + add - ded; main = net - split; }
    return { gross, add, ded, net, split, main, other: gross ? gross + add - ded - net : 0 };
  }
  function draw() {
    const order = { earn: 0, deduct: 1, add: 2, split: 3 };
    lines.sort((a, b) => order[a.side] - order[b.side]);
    const firstOf = (ln, i) => !lines.slice(0, i).some(l => l.side === ln.side);
    const lastOf = (ln, i) => !lines.slice(i + 1).some(l => l.side === ln.side);
    const row = (ln, i) => ln.side === "split" ? `<div class="destline" data-line="${i}">
        <select class="ln-to" name="line_${i}_to" aria-label="Deposited into">${paystubTargets("split", ln.to, +q("[name=account_id]", root).value)}</select>
        <input class="ln-amt num" name="line_${i}_amount" inputmode="decimal" placeholder="0.00" value="${esc(ln.amount)}" aria-label="Amount">
        <span class="ln-btns"><button type="button" class="tiny" data-delline="${i}" title="Remove this account" aria-label="Remove this account">✕</button></span></div>`
      : `<div class="stubline" data-line="${i}">
        <input class="ln-label" value="${esc(ln.label)}" placeholder="${ln.side === "earn" ? "Gross pay" : (ln.side === "add" ? "Reimbursement" : (ln.side === "split" ? "Direct deposit" : "What it's for"))}" aria-label="Line name">
        <select class="ln-to" name="line_${i}_to" aria-label="${ln.side === "deduct" ? "Where it goes" : (ln.side === "split" ? "Account it went into" : "Income category")}">${paystubTargets(ln.side, ln.to, +q("[name=account_id]", root).value)}</select>
        <input class="ln-amt num" name="line_${i}_amount" inputmode="decimal" placeholder="0.00" value="${esc(ln.amount)}" aria-label="Amount">
        <span class="ln-btns"><span class="grip" title="Drag to move this line" aria-hidden="true">⋮⋮</span><span class="mvarrows"><button type="button" class="tiny" data-moveline="${i}" data-dir="-1" ${firstOf(ln, i) ? "disabled" : ""} title="Move up (Alt+↑)" aria-label="Move this line up">▲</button><button type="button" class="tiny" data-moveline="${i}" data-dir="1" ${lastOf(ln, i) ? "disabled" : ""} title="Move down (Alt+↓)" aria-label="Move this line down">▼</button></span><button type="button" class="tiny" data-delline="${i}" title="Remove this line" aria-label="Remove this line">✕</button></span></div>`;
    // (lines move within their own part: earnings among earnings, deductions among deductions)
    for (const [side, box] of [["earn", "#stubEarn"], ["deduct", "#stubDeduct"], ["add", "#stubAdd"], ["split", "#stubSplit"]]) {
      q(box, root).innerHTML = lines.map((ln, i) => ln.side === side ? row(ln, i) : "").join("");
    }
    q("#stubAddBox", root).style.display = lines.some(l => l.side === "add") ? "" : "none";
    qa("[data-delline]", root).forEach(b => b.onclick = () => { read(); lines.splice(+b.dataset.delline, 1); touched = true; draw(); });
    // Lines in the paystub's own order, so typing from it goes line by line.
    const move = (i, dir, ...focusSels) => {
      read();
      const side = lines[i].side;
      let j = i + dir;
      while (j >= 0 && j < lines.length && lines[j].side !== side) j += dir;
      if (j < 0 || j >= lines.length) return;
      [lines[i], lines[j]] = [lines[j], lines[i]];
      touched = true; draw();
      const el = focusSels.map(f => q(`[data-line="${j}"] ${f}`, root)).find(Boolean);
      if (el) el.focus();
    };
    qa("[data-moveline]", root).forEach(b => b.onclick = () =>
      move(+b.dataset.moveline, +b.dataset.dir, `[data-moveline][data-dir="${b.dataset.dir}"]:not([disabled])`, ".ln-label"));
    // Dragging a line (by its handle, unlocked) onto another line of the same part.
    qa(".stubline[data-line]", root).forEach(r => {
      r.addEventListener("dragstart", e => {
        if (!r.closest(".unlocked")) { e.preventDefault(); return; }
        e.dataTransfer.setData("text/x-line", r.dataset.line); e.dataTransfer.effectAllowed = "move"; r.classList.add("dragging");
      });
      r.addEventListener("dragover", e => {
        const from = q(".stubline.dragging", root);
        if (!from || lines[+from.dataset.line].side !== lines[+r.dataset.line].side) return;
        e.preventDefault(); qa(".stubline.dropat", root).forEach(x => x !== r && x.classList.remove("dropat")); r.classList.add("dropat");
      });
      r.addEventListener("drop", e => {
        const i = +e.dataTransfer.getData("text/x-line"), j = +r.dataset.line;
        if (Number.isNaN(i) || i === j || lines[i].side !== lines[j].side) return;
        e.preventDefault(); read();
        const [ln] = lines.splice(i, 1); lines.splice(j, 0, ln);
        touched = true; draw();
      });
    });
    qa("[data-line]", root).forEach(r => r.addEventListener("keydown", e => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const cls = e.target.classList.contains("ln-amt") ? ".ln-amt" : (e.target.closest(".pick") ? ".pick-input" : ".ln-label");
      move(+r.dataset.line, e.key === "ArrowUp" ? -1 : 1, cls, ".ln-label");
    }));
    qa("[data-line] input, [data-line] select", root).forEach(x => {
      x.addEventListener("input", () => { touched = true; total(); });
      x.addEventListener("change", () => { touched = true; total(); });
    });
    total();
  }
  function total() {
    read();
    const t = sums();
    const into = (S.accounts.find(a => a.id == q("[name=account_id]", root).value) || {}).name || "";
    const btn = q("#dlgFoot button.primary");
    const oth = q("#stubOther", root);
    // Split between accounts: what's left for the account the pay goes into.
    // Into more than one account: the take-home pay is their total.
    const acctName = to => (S.accounts.find(a => "a:" + a.id === to) || {}).name || "(choose the account)";
    q("#stubNetTotal", root).innerHTML = t.split ? `Take-home pay (total) <b class="${t.main < 0 ? "neg" : ""}">${fmt(t.net, true)}</b>` : "";
    const into2 = t.split ? `<div class="small">→ <b class="${t.main < 0 ? "neg" : ""}">${fmt(t.main, true)}</b> into ${esc(into)}</div>` +
      lines.filter(l => l.side === "split" && cents(l.amount)).map(l => `<div class="small">→ <b>${fmt(cents(l.amount), true)}</b> into ${esc(acctName(l.to))}</div>`).join("") : "";
    if (!t.gross) {
      oth.innerHTML = `<span class="small muted">Other deductions: worked out once there's gross pay.</span>`;
      q("#stubSum", root).innerHTML = `<div class="stubnet">Take-home pay <b>${fmt(t.net, true)}</b>${t.split ? "" : ` <span class="small muted">into ${esc(into)}</span>`}</div>${into2}
        <div class="small muted">No gross pay: it's recorded as take-home pay only, marked as a paycheck so the details can be added later.</div>`;
      if (btn && !existing) btn.textContent = start.replace_tx ? "Close" : "Record take-home pay";
      return;
    }
    if (btn && !existing) btn.textContent = start.replace_tx ? "Save paystub details" : "Save paycheck";
    oth.innerHTML = t.other < 0
      ? `<span class="ln-label"><b>Other deductions</b></span><span class="neg"><b>${fmt(t.other, true)}</b></span>
         <div class="small" style="color:var(--red);flex-basis:100%">The deductions are ${fmt(-t.other, true)} more than gross pay minus take-home pay. Check the amounts, or add what was added after taxes.</div>`
      : `<span class="ln-label"><b>Other deductions</b> <span class="small muted">${t.other === 0 ? "(everything itemized)" : (t.ded ? "(what isn't itemized above)" : "(nothing itemized yet: that's fine)")}</span></span>
         <span class="num"><b>${fmt(t.other, true)}</b></span>`;
    q("#stubSum", root).innerHTML = `<div>Gross pay <b>${fmt(t.gross, true)}</b></div>
      ${t.add ? `<div>+ added after taxes <b>${fmt(t.add, true)}</b></div>` : ""}
      <div>− taxes and deductions <b>${fmt(t.ded + Math.max(0, t.other), true)}</b>${t.other > 0 && t.ded ? ` <span class="small muted">(${fmt(t.ded, true)} itemized)</span>` : ""}</div>
      <div class="stubnet ${t.other < 0 ? "neg" : ""}">= take-home pay <b>${fmt(t.net, true)}</b>${t.split ? "" : ` <span class="small muted">into ${esc(into)}</span>`}</div>${into2}`;
  }
  qa("[data-addline]", root).forEach(b => b.onclick = () => {
    read(); lines.push({ side: b.dataset.addline, label: "", to: "", amount: "" }); touched = true; draw();
    const box = { earn: "#stubEarn", deduct: "#stubDeduct", add: "#stubAdd", split: "#stubSplit" }[b.dataset.addline];
    const rows = qa(`${box} .ln-label`, root);
    if (rows.length) rows[rows.length - 1].focus();
  });
  q("#sNet", root).addEventListener("input", () => total());
  q("[name=account_id]", root).onchange = () => { read(); draw(); };
  // Opening or closing the details is remembered for this person.
  q("#stubMore", root).addEventListener("toggle", e => rememberFold("paystub", e.target.open));
  // The lines' order: locked until its 🔒 is opened (each time the paystub opens).
  const stubLock = () => {
    const box = q("#stubLines", root), open = !box.classList.contains("unlocked");
    box.classList.toggle("unlocked", open);
    const b = q("#stubLock", root);
    b.setAttribute("aria-pressed", String(open)); b.textContent = open ? "🔓" : "🔒";
    b.title = tr(open ? "Lock the order" : "Change the order"); b.setAttribute("aria-label", b.title);
  };
  q("#stubLock", root).onclick = stubLock;
  // A different employer: start from that employer's latest paystub, if any (only while
  // nothing has been typed into the lines yet).
  if (!existing) q("[name=employer]", root).addEventListener("change", async e => {
    if (touched) return;
    const t = (await GET("/api/paystubs/template?" + new URLSearchParams({ employer: e.target.value.trim() })).catch(() => ({}))).template;
    if (t && t.employer.toLowerCase() === e.target.value.trim().toLowerCase()) {
      lines = stubLinesFrom(t);
      if (!q("#sNet", root).value) q("#sNet", root).value = dollars(t.deposit != null ? t.deposit : t.net);
      q("#stubMore", root).open = true;
      draw();
    }
  });
  draw();
  return pr;
}

// A date after today counts in its own month: say so, so a payment already made
// isn't recorded for a later date (and a later month's budget) by mistake.
function dateHint(input) {
  if (!input) return;
  const h = document.createElement("div");
  h.className = "small muted"; h.style.marginTop = "3px";
  input.after(h);
  const upd = () => {
    const v = input.value, t = todayISO();
    if (!v || v <= t) { h.textContent = ""; return; }
    const later = v.slice(0, 7) !== t.slice(0, 7);
    h.textContent = `After today${later ? `, so it counts in ${monthName(v.slice(0, 7))}` : ""}. Already paid? Use the day it was paid.`;
    h.style.color = later ? "var(--out-text)" : "";
  };
  input.addEventListener("input", upd); input.addEventListener("change", upd); upd();
}

// Accounts shared into this environment from another one (they live there).
const SHARED_HEAD = "Shared with this environment";
function sharedGroup(shared) {   // (Home's: it doesn't fold)
  return shared.length ? `<div class="acctgroup"><div class="gname">${SHARED_HEAD}</div>${sharedRows(shared)}</div>` : "";
}
function sharedRows(shared, activeSid) {
  return shared.map(a => `<a class="acctrow ${a.share_id == activeSid ? "on" : ""}" href="#/accounts/s${a.share_id}" title="Shared by ${esc(a.shared_by)} from their ${esc(a.env_name)}${a.can_edit ? "" : " (view only)"}">
      <span>${esc(a.name)} <span class="small muted">· ${esc(a.shared_by || a.env_name)}</span></span><span class="num">${fmt(nowBal(a), false, a)}</span></a>`).join("");
}

// All my environments: the other environments' accounts, to open (which switches there).
async function otherEnvAccounts() {
  if (!reportScopeAll()) return [];
  return Promise.all(S.me.envs.filter(e => e.id !== S.env && scopeEnvs().includes(e.id)).map(e =>
    api("GET", "/api/accounts", undefined, { env_id: e.id }).then(list => ({ e, list: list.filter(a => !a.closed && !a.details_only), cards: list.filter(a => a.details_only) }))
      .catch(() => ({ e, list: [], cards: [] }))));
}
// One "New" button for any kind of account: it opens a short list (the kind can still be
// changed in the account's details, except a loan, which has its own terms).
const NEW_KINDS = [["Checking", "New banking account"], ["Credit Card", "New credit card"], ["Line of Credit", "New line of credit"], ["loan", "New loan"],
  ["Investment", "New investment or retirement account"], ["Asset", "New property or other asset"]];
// A primary "New ▾" button opening a short list of kinds (Accounts, Bills & Deposits): what a
// pick does is in NEW_PICK under the button's id. A click elsewhere, or Escape, closes it.
const NEW_PICK = {};
function newMenu(id, items, cls = "small primary") {
  return `<span class="newmenu"><button type="button" class="${cls}" id="${id}" data-newmenu aria-haspopup="menu" aria-expanded="false">New ▾</button>
    <span class="menu" role="menu" hidden>${items.map(([k, l]) => `<button type="button" role="menuitem" data-newkind="${k}">${l}</button>`).join("")}</span></span>`;
}
function closeNewMenus() {
  qa(".newmenu .menu").forEach(m => { m.hidden = true; });
  qa("[data-newmenu]").forEach(b => b.setAttribute("aria-expanded", "false"));
}
function newAccountMenu() { return newMenu("newAcct", NEW_KINDS); }
NEW_PICK.newAcct = async kind => {
  const was = workingIn();
  if (S.shareCtx) { S.shareCtx = null; await loadBasics(); }   // (new accounts go in this environment)
  await createIn(was, kind === "loan" ? "New loan" : "New account", () => kind === "loan" ? editLoan(null) : editAccount(null, kind));
};
document.addEventListener("click", e => {
  const open = e.target.closest && e.target.closest("[data-newmenu]");
  const item = e.target.closest && e.target.closest(".newmenu [data-newkind]");
  if (!q(".newmenu .menu")) return;
  if (open) {
    e.preventDefault();
    const m = open.nextElementSibling, show = m.hidden;
    closeNewMenus(); m.hidden = !show; open.setAttribute("aria-expanded", String(show));
    if (show) {   // (toward the side with room: on a phone the button can wrap to the left)
      m.style.left = m.style.right = "";
      const r = m.getBoundingClientRect();
      if (r.left < 8) Object.assign(m.style, { left: "0", right: "auto" });
    }
    return;
  }
  closeNewMenus();
  if (!item) return;
  e.preventDefault();
  const pick = NEW_PICK[item.closest(".newmenu").querySelector("[data-newmenu]").id];
  if (pick) pick(item.dataset.newkind);
});
document.addEventListener("keydown", e => {
  const m = [...qa(".newmenu .menu")].find(x => !x.hidden);
  if (e.key === "Escape" && m) { closeNewMenus(); m.previousElementSibling.focus(); }
});
// Each person's own Accounts list, per environment: favorites (★, first in their group) and
// the order inside each group, kept with their sign-in (S.ui.accts), never on the account,
// which other people may share. Until someone changes it, the account's own Favorite counts.
// (env, accounts: another environment's, in the all-environments view)
function acctPrefs(env, accounts) {
  const p = ((S.ui && S.ui.accts) || {})[String(env || S.env)];
  return p ? { fav: new Set(p.fav.map(Number)), order: p.order.map(Number), mine: true }
    : { fav: new Set((accounts || S.accounts).filter(a => a.favorite).map(a => a.id)), order: [], mine: false };
}
function acctSorted(list, env) {
  const p = acctPrefs(env, env ? list : null), pos = id => { const i = p.order.indexOf(id); return i < 0 ? 1e9 : i; };
  return list.slice().sort((a, b) => (!!a.closed - !!b.closed) || (p.fav.has(b.id) - p.fav.has(a.id))
    || (pos(a.id) - pos(b.id)) || a.name.localeCompare(b.name));
}
async function acctPrefsSave(fav, order, env) {
  const k = String(env || S.env);
  const accts = Object.assign({}, (S.ui && S.ui.accts) || {}, { [k]: { fav: [...fav], order } });
  if (S.ui) S.ui.accts = accts;
  try { setUi(myId(), await api("PUT", "/api/settings", { accts: { [k]: accts[k] } })); }
  catch (e) { toast(e.message, true); }
}
// Reordering is locked until the lock is opened (and locks again when you leave Accounts):
// no handles while locked, so nothing moves by accident while scrolling.
let acctUnlocked = false;
window.addEventListener("hashchange", () => { if (!location.hash.startsWith("#/accounts")) acctUnlocked = false; });
// One account moved to another place in its group (and among favorites or the others only).
function acctMove(id, toId, after) {
  const p = acctPrefs(), row = q(`.acctlist [data-acct="${id}"]`); if (!row) return;
  const group = [...row.parentElement.querySelectorAll("[data-acct]")].map(r => +r.dataset.acct);
  const ids = group.filter(x => x !== id);
  let at = ids.indexOf(toId); if (at < 0) return;
  if (p.fav.has(id) !== p.fav.has(toId)) return;   // (favorites stay at the top)
  ids.splice(at + (after ? 1 : 0), 0, id);
  // The whole list's order: this group as now arranged, the others as they are shown.
  const all = [...qa(".acctlist .acctgroup [data-acct]")].map(r => +r.dataset.acct);
  const order = all.filter(x => !group.includes(x));
  const first = all.findIndex(x => group.includes(x));
  order.splice(first < 0 ? order.length : first, 0, ...ids);
  return acctPrefsSave(p.fav, order).then(render);
}
document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest(".acctlist [data-star], .acctlist #acctLock, .acctlist [data-amove]");
  if (!t) return;
  e.preventDefault(); e.stopPropagation();
  if (t.id === "acctLock") { acctUnlocked = !acctUnlocked; render(); return; }
  if (t.dataset.star) {
    const p = acctPrefs(), id = +t.dataset.star;
    if (p.fav.has(id)) p.fav.delete(id); else p.fav.add(id);
    const order = p.order.length ? p.order : [...qa(".acctlist .acctgroup [data-acct]")].map(r => +r.dataset.acct);
    acctPrefsSave(p.fav, order).then(render);
    return;
  }
  const [id, dir] = t.dataset.amove.split(":").map(Number);
  const rows = [...q(`.acctlist [data-acct="${id}"]`).parentElement.querySelectorAll("[data-acct]")].map(r => +r.dataset.acct);
  const i = rows.indexOf(id), j = i + dir;
  if (j >= 0 && j < rows.length) Promise.resolve(acctMove(id, rows[j], dir > 0)).then(() => { const b = q(`[data-amove="${t.dataset.amove}"]`); if (b) b.focus(); });
}, true);
document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest(".acctlist [data-ostar]");
  if (!t) return;
  e.preventDefault(); e.stopPropagation();
  if (q(".acctlist.unlocked")) return;
  const env = +t.dataset.oenv, id = +t.dataset.ostar;
  const rows = [...qa(`.acctlist [data-otherenv="${env}"] [data-goacct]`)].map(r => +r.dataset.goacct);
  const p = acctPrefs(env, rows.map(x => ({ id: x })));
  if (p.fav.has(id)) p.fav.delete(id); else p.fav.add(id);
  acctPrefsSave(p.fav, p.order.length ? p.order : rows, env).then(render);
}, true);
// Dragging (wider screens): drop an account on another in its group to put it there.
document.addEventListener("dragstart", e => {
  const r = e.target.closest && e.target.closest(".acctlist.unlocked [data-acct]");
  if (!r) return;
  e.dataTransfer.setData("text/x-acct", r.dataset.acct); e.dataTransfer.effectAllowed = "move";
  r.classList.add("dragging");
});
document.addEventListener("dragend", e => { qa(".acctlist .dragging, .acctlist .dropat").forEach(x => x.classList.remove("dragging", "dropat")); });
document.addEventListener("dragover", e => {
  const r = e.target.closest && e.target.closest(".acctlist.unlocked [data-acct]");
  if (r) { e.preventDefault(); qa(".acctlist .dropat").forEach(x => x !== r && x.classList.remove("dropat")); r.classList.add("dropat"); }
});
document.addEventListener("drop", e => {
  const r = e.target.closest && e.target.closest(".acctlist.unlocked [data-acct]");
  const id = +e.dataTransfer.getData("text/x-acct");
  if (!r || !id || +r.dataset.acct === id) return;
  e.preventDefault();
  const box = r.getBoundingClientRect();
  acctMove(id, +r.dataset.acct, e.clientY > box.top + box.height / 2);
});
// ---------- the Accounts list's folds ----------
// Every group of the list folds by its heading, remembered per person (S.ui.acct_folds, by "<environment>:<group>").
// They start open, Details only folded. The group holding the account being viewed is drawn open whatever is
// remembered, and that isn't a choice: only a click on a heading is kept (a "toggle" event also comes when a
// group is merely drawn open).
let acctFoldsUnsaved = {}, acctFoldN = 0, acctFoldSave = Promise.resolve();
function acctFoldOpen(key) {
  const f = Object.assign({}, S.ui && S.ui.acct_folds, acctFoldsUnsaved);
  return key in f ? !!f[key] : !key.endsWith(":details-only");
}
// Saved one after another, so the last click wins; until then the page goes by what was clicked.
function rememberAcctFold(key, open) {
  const n = ++acctFoldN;
  acctFoldsUnsaved[key] = open;
  acctFoldSave = acctFoldSave.then(async () => {
    try { setUi(myId(), await api("PUT", "/api/settings", { acct_folds: { [key]: open } })); }
    catch (e) { toast(e.message, true); }
    if (n === acctFoldN) acctFoldsUnsaved = {};
  });
}
document.addEventListener("click", e => {
  const s = e.target.closest && e.target.closest(".acctlist .acctgroup > summary");
  if (s) rememberAcctFold(s.parentElement.dataset.acctfold, !s.parentElement.open);   // (it opens or folds right after this)
});
// One group: viewing, whether it holds the account being viewed; attrs, more on the element itself.
function acctFold(env, slug, viewing, head, rows, attrs = "") {
  const key = `${env}:${slug}`;
  return `<details class="acctgroup" data-acctfold="${key}"${attrs}${viewing || acctFoldOpen(key) ? " open" : ""}><summary class="gname">${head}</summary>${rows}</details>`;
}
function accountsList(id, shared, activeSid, others) {
  const all = reportScopeAll(), mine = new Set(scopeEnvs());
  if (all) shared = shared.filter(a => !mine.has(a.env_id));   // shown where they live instead
  const here = all ? (S.me.envs.find(e => e.id === S.env) || {}).name : "";
  const fav = acctPrefs().fav, un = acctUnlocked;
  return `<div class="card acctlist${un ? " unlocked" : ""}"><div class="head"><h2>Accounts${here ? ` <span class="small muted">· ${esc(here)}</span>` : ""}</h2>${newAccountMenu()}</div>
    ${S.accounts.length > 1 ? `<div class="acctlock">${lockButton("acctLock", un)}</div>` : ""}
    ${groupAccounts(acctSorted(S.accounts)).map(([name, l, slug]) => acctFold(S.env, slug, l.some(a => a.id == id), esc(name), `
    ${l.map(a => `<a class="acctrow ${a.id == id ? "on" : ""} ${a.closed ? "closed" : ""} ${fav.has(a.id) ? "fav" : ""}" href="#/accounts/${a.id}" data-acct="${a.id}" data-fav="${fav.has(a.id) ? 1 : ""}"${un ? ' draggable="true"' : ""}>
      ${un ? `<span class="grip" aria-hidden="true">⋮⋮</span><span class="mvarrows"><button type="button" class="tiny" data-amove="${a.id}:-1" aria-label="Move up">▲</button><button type="button" class="tiny" data-amove="${a.id}:1" aria-label="Move down">▼</button></span>` : ""}
      <button type="button" class="star" data-star="${a.id}" aria-pressed="${fav.has(a.id)}" title="${fav.has(a.id) ? "Favorite (click to unstar)" : "Make it a favorite"}" aria-label="${fav.has(a.id) ? "Favorite" : "Make it a favorite"}">${fav.has(a.id) ? "★" : "☆"}</button>
      <span class="aname">${esc(a.name)}</span><span class="num">${fmt(nowBal(a), false, a)}</span></a>${un ? "" : equityLine(a)}`).join("")}`)).join("")
    || (shared.length ? "" : `<div class="empty">No accounts yet</div>`)}
    ${shared.length ? acctFold(S.env, "shared", shared.some(a => a.share_id == activeSid), SHARED_HEAD, sharedRows(shared, activeSid)) : ""}
    ${(others || []).filter(o => o.list.length).map(({ e, list }) => {
      // Another of your environments: your favorites and order there too.
      const ofav = acctPrefs(e.id, list).fav;
      return acctFold(e.id, "accounts", false, `In ${esc(e.name)}`, `
      ${acctSorted(list, e.id).map(a => `<a class="acctrow ${ofav.has(a.id) ? "fav" : ""}" href="#/accounts/${a.id}" data-goenv="${e.id}" data-goacct="${a.id}" title="Opens it in ${esc(e.name)}">
        <button type="button" class="star" data-ostar="${a.id}" data-oenv="${e.id}" aria-pressed="${ofav.has(a.id)}" title="${ofav.has(a.id) ? "Favorite (click to unstar)" : "Make it a favorite"}" aria-label="${ofav.has(a.id) ? "Favorite" : "Make it a favorite"}">${ofav.has(a.id) ? "★" : "☆"}</button>
        <span class="aname">${esc(a.name)}</span><span class="num">${fmt(nowBal(a), false, a)}</span></a>`).join("")}`, ` data-otherenv="${e.id}"`);
    }).join("")}
    <div class="small" style="margin-top:12px"><a href="#/tools/loan" id="loanCalc" title="Work out a payment, or what a payment can buy, before taking a loan">Loan calculator</a></div>
    ${detailCardsGroup(id, others)}</div>`;
}

// An account shared into this environment: its register, read-only or with entering
// allowed, using the categories of the environment it lives in.
async function renderShared(sid) {
  const on = drawing("accounts", "s" + sid);
  if (S.shareCtx) { S.shareCtx = null; await loadBasics(); }
  const shared = await GET("/api/shares/incoming");
  if (!on()) return;
  const sh = shared.find(a => a.share_id === sid);
  if (!sh) { view().innerHTML = `<div class="notice err">That account isn't shared with this environment any more.</div>`; return; }
  const list = accountsList(null, shared, sid);
  S.shareCtx = { share_id: sid, env_id: sh.env_id };
  const got = await Promise.all([GET("/api/accounts"), GET("/api/categories"), GET("/api/payees")]);
  if (!on()) return;
  [S.accounts, S.cats, S.payees] = got;
  S.accounts = apartCards(S.accounts);
  S.xlinks = [];
  const acc = S.accounts.find(a => a.id === sh.id) || S.accounts[0];
  const rows = registerOrder(await GET("/api/transactions?account=" + acc.id));
  if (!on()) return;
  regPlace("sh" + sid);
  regSel = null;   // (selection mode is for this environment's own registers)
  view().innerHTML = `<div class="grid side">${list}<div>
    <div class="toolbar"><h1 style="margin:0">${esc(acc.name)}</h1><span class="pill">${esc(acc.type)}</span>
      <span class="pill green">shared by ${esc(sh.shared_by)}</span>${sh.can_edit ? "" : '<span class="pill">view only</span>'}<span class="grow"></span>
      ${sh.can_edit && !acc.no_money ? '<button id="recon">Balance account</button>' : ""}</div>
    <div class="toolbar small"><span>Balance <b>${fmt(acc.balance, false, acc)}</b></span><span class="muted">Cleared ${fmt(acc.cleared_balance, true, acc)}</span>${BAL_HELP}
      <span class="muted">This account lives in ${esc(sh.shared_by)}'s ${esc(sh.env_name)}; you see the same register and its categories.</span></div>
    <div class="card flush"><div class="register"><table id="reg" class="noreorder">
      <tr><th class="gripcol">${lockButton("regLock", regUnlocked)}</th><th class="status" title="Cleared / Reconciled">C</th><th>Date</th><th>Num</th><th>Payee</th><th>Category</th><th>Memo</th><th class="num">Amount</th><th class="num">Balance</th></tr>
      ${registerRows(rows)}
    </table>${rows.length ? "" : `<div class="empty">No transactions yet.</div>`}</div>
    <div class="entry" id="entry"></div></div></div></div>`;
  const again = () => renderSharedKeep(sid);
  if (q("#recon")) q("#recon").onclick = () => reconcile(acc);
  if (sh.can_edit) {
    qa("tr[data-id]").forEach(r => r.onclick = async e => {
      if (e.target.dataset.st) return;
      const t = rows.find(x => x.id == r.dataset.id);
      if (t.transfer_id || t.xlink_id) { toast(`Transfers are changed in ${sh.env_name}`, true); return; }
      if (!await entryLeave()) return;
      qa("tr.sel").forEach(x => x.classList.remove("sel")); r.classList.add("sel");
      entryForm(acc, t, again);
    });
    qa("[data-st]").forEach(c => c.onclick = async () => {
      const t = rows.find(x => x.id == c.dataset.st);
      const next = await statusStep(t.status);
      if (next === null) return;
      try { await setEntryStatus(t.id, t.status, next); } catch (e) { toast(e.message, true); }
      again();
    });
    openEntryLine(acc, rows, again);
  } else {
    q("#entry").innerHTML = `<div class="small muted">Shared with this environment to view. Changes are made in ${esc(sh.env_name)}.</div>`;
  }
}
// Only accounts shared with me directly in view (no environment): Home and Accounts list them; the
// pages that add up environments (Bills & Deposits, Budget, Reports, Files) say how to see more.
async function renderSharedOnly(tab) {
  const on = drawing(tab);
  const shared = (await GET("/api/shares/incoming").catch(() => [])).filter(a => a.direct);
  if (!on()) return;
  const titles = { home: "Home", accounts: "Accounts", bills: "Bills & Deposits", budget: "Budget", reports: "Reports", files: "Files" };
  const rows = shared.map(a => `<a class="acctrow" href="#/accounts/s${a.share_id}"><span>${esc(a.name)} <span class="small muted">· shared by ${esc(a.shared_by)}</span>${a.can_edit ? "" : ' <span class="pill">view only</span>'}</span>
      <span class="num">${fmt(nowBal(a), false, a)}</span></a>`).join("");
  view().innerHTML = `<div class="pagehead"><h1>${esc(titles[tab] || "Home")}</h1></div>
    ${["home", "accounts"].includes(tab) ? "" : `<p class="notice">Only an account shared with you is in view. ${esc(tr(titles[tab] || ""))} covers environments: choose one, or a view with one, at the top of the page.</p>`}
    <div class="card acctlist"><div class="head"><h2>Shared with me</h2>${tab === "accounts" ? newAccountMenu() : ""}</div><div class="acctgroup">${rows || `<div class="empty">Nothing shared with you is in view</div>`}</div></div>`;
}
// Run a dialog (edit or record a bill) as the shared account's environment: its
// categories and the shared account; back to this environment afterwards.
async function withShare(sh, fn) {
  S.shareCtx = { share_id: sh.share_id, env_id: sh.env_id, forBills: true };
  try { await loadBasics(); return await fn(); }
  finally { S.shareCtx = null; await loadBasics().catch(() => { }); }
}

async function renderSharedKeep(sid) { S.shareCtx = null; await loadBasics(); await renderShared(sid); }

// The accounts shared with me that are in view; with several environments in view, those shared into
// each of them too, each once. `into`: the environment it was found in.
async function sharedInView() {
  const lists = await Promise.all(scopeEnvs().map(e => api("GET", "/api/shares/incoming", undefined, { env_id: e })
    .then(l => l.map(a => ({ ...a, into: e }))).catch(() => [])));
  const seen = new Set();
  return lists.flat().filter(a => !seen.has(a.share_id) && seen.add(a.share_id));
}

// ---------- cards kept as details only ----------
// On file with no register and no balance: the last group of the Accounts list, a folded section of the Accounts
// page, under the accounts, and a page of its details. (Never a balance here: $0.00 would read as paid off.)
const goAttrs = (a, e) => e ? ` data-goenv="${e.id}" data-goacct="${a.id}"` : "";
// The cards both list: this environment's, closed ones too, and the open ones of the others in view (e).
const detailCardRows = others => S.detailCards.map(a => ({ a })).concat((others || []).flatMap(({ e, cards }) => (cards || []).filter(a => !a.closed).map(a => ({ a, e }))));
const detailCardTags = ({ a, e }) => `${e ? ` <span class="pill plain env-tag" translate="no">${esc(e.name)}</span>` : ""}${a.closed ? ' <span class="pill">closed</span>' : ""}`;
// A card's expiry, in the reminders' two stages (Store.expiries_due): "soon" from the 1st of its expiry month,
// "past" from the 1st of the next. A closed card, or one with no expiry on file, has none.
function expiryStage(a) {
  const d = a.details || {};
  if (a.closed || !d.expiry_month || !d.expiry_year) return "";
  const till = `${d.expiry_year}-${String(d.expiry_month).padStart(2, "0")}`, now = todayISO().slice(0, 7);
  return now > till ? "past" : now === till ? "soon" : "";
}
const expiryFlag = stage => !stage ? "" : ` <span class="pill ${stage === "past" ? "red" : "amber"}" data-flag="${stage}">${esc(tr(stage === "past" ? "Expired" : "Expires this month"))}</span>`;
// A heading's flag: the most urgent one inside.
function expiryFlagOf(rows) {
  const has = rows.map(({ a }) => expiryStage(a));
  return expiryFlag(["past", "soon"].find(x => has.includes(x)));
}
function detailCardsGroup(id, others) {
  const rows = detailCardRows(others);
  if (!rows.length) return "";
  const on = ({ a, e }) => !e && a.id == id;   // (ids are each environment's own)
  return acctFold(S.env, "details-only", rows.some(on), `Details only${expiryFlagOf(rows)}`, rows.map(r =>
    `<a class="acctrow detrow ${on(r) ? "on" : ""} ${r.a.closed ? "closed" : ""}" href="#/accounts/${r.a.id}"${goAttrs(r.a, r.e)}><span class="aname" translate="no">${esc(r.a.name)}</span>${detailCardTags(r)}${expiryFlag(expiryStage(r.a))}</a>`).join(""), ' id="acctDetails"');
}
function detailCardsSection(others) {
  const rows = detailCardRows(others);
  if (!rows.length) return "";
  return `<details class="card detcards" id="detCards"><summary>Details only <span class="pill">${rows.length}</span>${expiryFlagOf(rows)}</summary>
    <div class="scrollx"><table><tr><th>Name</th><th>Institution</th><th>Expires</th><th class="num">Limit</th><th></th></tr>
    ${rows.map(({ a, e }) => { const d = a.details || {}; return `<tr><td><a href="#/accounts/${a.id}"${goAttrs(a, e)} translate="no">${esc(a.name)}</a>${detailCardTags({ a, e })}</td>
      <td translate="no">${esc(d.institution || "")}</td><td>${cardExpiry(d)}${expiryFlag(expiryStage(a))}</td><td class="num">${d.credit_limit ? fmt(d.credit_limit, true, a) : ""}</td>
      <td class="num"><button type="button" class="small" data-detedit="${a.id}" data-detenv="${e ? e.id : ""}">Edit</button></td></tr>`; }).join("")}</table></div></details>`;
}
function wireDetailCards() {
  qa("[data-detedit]").forEach(b => b.onclick = async () => { await goEnv(+b.dataset.detenv); const a = accountHere(b.dataset.detedit); if (a) editAccount(a); });
}
// Find an account by its name (a details-only card too): Enter opens the first one found.
const accountFinder = () => `<div class="acctfind"><input id="acctFind" type="search" placeholder="Find an account by name" aria-label="Find an account by name" autocomplete="off"><div id="acctHits"></div></div>`;
function wireAccountFinder(others) {
  const all = S.accounts.concat(S.detailCards).map(a => ({ a })).concat(others.flatMap(({ e, list, cards }) => list.concat(cards).map(a => ({ a, e }))));
  const box = q("#acctFind"), hits = q("#acctHits");
  box.oninput = () => {
    const t = box.value.trim().toLowerCase(), found = t ? all.filter(x => x.a.name.toLowerCase().includes(t)) : [];
    hits.innerHTML = !t ? "" : found.map(({ a, e }) => `<a class="acctrow" href="#/accounts/${a.id}"${goAttrs(a, e)}><span><span translate="no">${esc(a.name)}</span>${
      a.details_only ? ' <span class="pill">Details only</span>' : ""}${a.closed ? ' <span class="pill">closed</span>' : ""}${e ? ` <span class="small muted" translate="no">· ${esc(e.name)}</span>` : ""}</span></a>`).join("")
      || `<div class="small muted">No account with that name.</div>`;
  };
  box.onkeydown = e => { const first = q("a", hits); if (e.key === "Enter" && first) { e.preventDefault(); first.click(); } };
}
// A details-only card's page: what's on file, and what can be done with it.
function detailCardPage(acc, list) {
  const d = acc.details || {}, web = webUrl(d.website), may = canEdit();
  const day = d.due_day && (d.due_day >= 31 ? tr("the last day of the month") : tr(`the ${ordinal(d.due_day)}`));
  const billing = d.billing_same_as_home ? d.billing_address_in_force : d.billing_address;
  // Each row: its label, what shows (nothing: no row), what its button copies, and the button's name.
  const rows = [["Bank or company", esc(d.institution || ""), d.institution, "Copy bank or company"],
    ["Name on card", esc(d.name_on_card || ""), d.name_on_card, "Copy name on card"],
    ["Account number", esc(lastFour(d.account_number)), d.account_number, "Copy account number"],
    ["Expires", cardExpiry(d), cardExpiry(d), "Copy expiry date"],
    ["Security code", d.security_code ? "***" : "", d.security_code, "Copy security code"],
    ["PIN", d.card_pin ? "***" : "", d.card_pin, "Copy PIN"],
    ["Card network", esc(d.card_network === "Other" ? tr("Other", true) : d.card_network || ""), d.card_network, "Copy card network"],
    ["Billing address", billing ? `<span class="lines">${esc(billing)}</span>` : "", billing, "Copy billing address"],
    ["Credit limit", d.credit_limit ? fmt(d.credit_limit, true, acc) : "", plainAmount(d.credit_limit), "Copy credit limit"],
    ["Payment due", esc(day || ""), d.due_day, "Copy payment due day"],
    ["Interest rate", d.interest_rate != null ? `${esc(d.interest_rate)}%` : "", d.interest_rate, "Copy interest rate"],
    ["Website", web ? `<a href="${esc(web)}" target="_blank" rel="noopener noreferrer">Pay or sign in online ↗</a>` : "", d.website, "Copy website"],
    ["Phone", d.phone ? `<a href="tel:${esc(d.phone.replace(/[^\d+]/g, ""))}">${esc(d.phone)}</a>` : "", d.phone, "Copy phone"],
    ["Contact or address", esc(d.contact || ""), d.contact, "Copy contact or address"], ["Notes", esc(acc.notes || ""), acc.notes, "Copy notes"]];
  const plain = ["Bank or company", "Name on card", "Card network", "Billing address", "Contact or address", "Notes"];
  view().innerHTML = `<div class="grid side">${list}<div>
    <div class="toolbar"><h1 style="margin:0" translate="no">${esc(acc.name)}</h1><span class="pill">${esc(acc.type)}</span><span class="pill">Details only</span>${acc.closed ? '<span class="pill">closed</span>' : ""}</div>
    <div class="card" id="detCard"><div class="head"><h2>Account details</h2></div>
      <table class="dettable">${rows.filter(r => r[1]).map(([k, v, copy, what]) => `<tr><th>${k}</th><td${plain.includes(k) ? ' translate="no"' : ""}>${v}${may ? " " + copyFieldBtn(copy, what) : ""}</td></tr>`).join("")}</table>
      <p class="small muted">This card is on file only: it has no register and no balance here.</p>
      <div class="toolbar">${may ? '<button class="primary" id="editAcct">Edit</button>' : ""}${may && !acc.closed ? '<button id="setPay" title="Schedule the bill that pays this card">Set up a payment</button>' : ""}
        <button id="acctFiles" title="Receipts and papers kept with this account (not one entry): a purchase on a card, a warranty, a contract">${CLIP_ICON} Papers</button></div></div></div></div>`;
  if (q("#editAcct")) q("#editAcct").onclick = () => editAccount(acc);
  if (q("#setPay")) q("#setPay").onclick = () => editBill(null, "bill", { payee: `${acc.name} payment`, card_account_id: acc.id, next_date: nextOnDay(d.due_day) });
  q("#acctFiles").onclick = () => attachDialog({ acc }, () => {});
}
// The next date that falls on a day of the month (31: its last day), today or later.
function nextOnDay(day) {
  const t = todayISO();
  if (!day) return t;
  const [y, m] = t.split("-").map(Number);
  const on = k => { const last = new Date(y, m + k, 0), n = Math.min(day, last.getDate()); return `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, "0")}-${String(n).padStart(2, "0")}`; };
  return on(0) >= t ? on(0) : on(1);
}

async function renderAccounts(id, sub) {
  const on = drawing("accounts", id || undefined);
  await loadBasics();
  if (!on()) return;
  const accs = S.accounts;
  const shared = await sharedInView();
  const others = await otherEnvAccounts();
  if (!on()) return;
  const list = accountsList(id, shared, null, others);
  if (!id) {
    view().innerHTML = `<div class="pagehead"><h1>Accounts</h1></div>${accs.length + S.detailCards.length ? accountFinder() : ""}
<div class="grid side">${list}<div><div class="card flush">
      <table><tr><th>Account</th><th>Type</th><th class="num">Transactions</th><th class="num">Cleared</th><th class="num">Current Balance</th><th class="num">Register Balance ${BAL_HELP}</th></tr>
      ${accs.map(a => `<tr class="click" data-id="${a.id}"><td>${esc(a.name)} ${a.closed ? '<span class="pill">closed</span>' : ""}${equityLine(a)}</td><td>${esc(a.type)}</td>
      <td class="num">${a.tx_count}</td><td class="num">${fmt(a.cleared_balance, false, a)}</td><td class="num">${fmt(nowBal(a), false, a)}</td><td class="num">${fmt(a.balance, false, a)}</td></tr>`).join("")}
      ${accs.length ? (() => {
        // (counted the way net worth is: open accounts, in the main currency; Current Balance's
        // total is Home's net worth for these accounts)
        const open = accs.filter(a => !a.closed);
        return `<tr class="acct-total"><td colspan="2"><b>Total</b></td><td class="num">${open.reduce((s, a) => s + (a.tx_count || 0), 0)}</td>
          <td class="num">${homeTotal(open, a => a.cleared_balance)}</td><td class="num"><b>${homeTotal(open, nowBal)}</b></td><td class="num">${homeTotal(open, a => a.balance)}</td></tr>`;
      })() : ""}</table>
      ${accs.length ? "" : `<div class="empty">Add your first account with <b>New account</b>.</div>`}</div>${detailCardsSection(others)}</div></div>`;
    if (q("#acctFind")) wireAccountFinder(others);
    wireDetailCards();
    qa("tr[data-id]").forEach(r => r.onclick = () => location.hash = "#/accounts/" + r.dataset.id);
    return;
  }
  const acc = accountHere(id);
  if (!acc) { location.hash = "#/accounts"; return; }
  if (acc.details_only) return detailCardPage(acc, list);
  const search = sub && sub.q || "";
  const filt = regFilterOf(id), filtering = regFiltersActive(filt);
  const rows = registerOrder(await GET(`/api/transactions?account=${id}${search ? "&q=" + encodeURIComponent(search) : ""}${
    filtering ? "&filters=" + encodeURIComponent(JSON.stringify(filt)) : ""}`));
  const loan = acc.has_loan ? await GET("/api/loans/" + id) : null;
  // Where money can go besides this environment's own accounts: approved connections,
  // and accounts shared into this environment with entering allowed.
  const xlinks = await GET("/api/links/usable?account=" + id).catch(() => []);
  if (!on()) return;
  S.xlinks = xlinks;
  S.sharedXfer = shared.filter(a => a.can_edit && !a.closed && !a.no_money);
  const sig = "acc" + id + "|" + search + "|" + (filtering ? JSON.stringify(filt) : "");
  regPlace(sig);
  // Selection mode belongs to this register as it is: another account, a filter or a search ends it.
  if (SEL && (SEL.acct !== id || SEL.sig !== sig || regUnlocked || !canEdit() || acc._shared)) SEL = null;
  regSel = SEL;
  const rerender = () => renderAccounts(id, { q: search });
  view().innerHTML = `<div class="grid side">${list}<div>
    <div class="toolbar"><h1 style="margin:0">${esc(acc.name)}</h1><span class="pill">${esc(acc.type)}</span><span class="grow"></span>
      ${clearFiltersButton("regClear", !!search || filtering)}<input id="search" placeholder="Search payee, memo…" value="${esc(search)}" style="width:200px">
      <button type="button" class="small colfilters${filtering ? " primary" : ""}" id="regFiltersBtn" title="Filter by a column">${FILTER_ICON} ${tr("Filters")}</button>
      <button id="editAcct">Account details</button>${CARD_TYPES.includes(acc.type) && cardMode(acc.details) === "statement" && !acc._shared ? '<button id="stmtBtn" title="Enter the balance from this card\'s statement">Enter statement</button>' : ""}${VALUE_TYPES.includes(acc.type) && !acc.sale_id && !acc._shared ? '<button id="valBtn" title="Type in what it\'s worth now, from its statement or website">Update value</button>' : ""}${acc.sale_id && !acc._shared ? '<button id="saleBtn">Open the sale</button>' : acc.no_money && !acc.closed && !acc._shared && canEdit() ? '<button id="saleBtn" title="Record its sale or trade-in: the price, where it goes, and what you buy with it">Sell it…</button>' : ""}${acc.no_money ? "" : '<button id="recon">Balance account</button>'}
      <button id="import">Import file</button><a class="btn" href="/api/export.csv?account=${id}&env=${S.env}">Export CSV</a>${regOrderButton()}
      <button id="acctFiles" title="Receipts and papers kept with this account (not one entry): a purchase on a card, a warranty, a contract">${CLIP_ICON} Papers<span id="acctFilesN"></span></button></div>
    <div class="toolbar small"><span>Balance <b>${fmt(acc.balance, false, acc)}</b></span><span class="muted">Cleared ${fmt(acc.cleared_balance, true, acc)}</span>${BAL_HELP}
      ${acc.reconciled_date ? `<span class="muted">Last balanced ${niceDate(acc.reconciled_date)} at ${fmt(acc.reconciled_balance, true)}</span>` : ""}</div>
    ${accountDetailsLine(acc)}
    ${loan ? loanCard(loan) : (acc.type === "Loan" && canEdit() && !acc._shared ? `<div class="notice" style="margin-bottom:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span style="flex:1;min-width:240px">This loan has no payment details yet (an account brought in from another program starts this way).
      Add its rate and payment to see its payment schedule, payoff date and what-if payments. Its register and balance stay as they are.</span>
      <button class="small primary" id="loanSetup">Set up loan details…</button></div>` : "")}
    <div class="card flush"><div class="register reorder${regUnlocked ? " unlocked" : ""}${SEL ? " selecting" : ""}"><table id="reg">
      ${registerHead(filt, SEL ? `<input type="checkbox" id="selAll" title="${esc(tr("Select all entries in view"))}" aria-label="${esc(tr("Select all entries in view"))}">`
        : lockButton("regLock", regUnlocked))}
      ${registerRows(rows)}
    </table>${rows.length ? "" : `<div class="empty">${search || filtering ? "No transactions match." : "No transactions yet. Type one in below."}</div>`}</div>
    <div class="entry" id="entry"></div></div></div></div>`;
  q("#editAcct").onclick = () => editAccount(acc);
  if (q("#stmtBtn")) q("#stmtBtn").onclick = () => statementDialog(acc);
  if (q("#valBtn")) q("#valBtn").onclick = () => valueDialog(acc);
  if (q("#saleBtn")) q("#saleBtn").onclick = () => acc.sale_id ? saleView(acc.sale_id) : saleDialog(acc);
  if (q("#recon")) q("#recon").onclick = () => reconcile(acc);
  q("#import").onclick = () => importFile(acc);
  const filesCount = () => GET(`/api/accounts/${acc.id}/attachments`).then(l => {
    const n = q("#acctFilesN"); if (n) n.textContent = l.length ? ` (${l.length})` : "";
  }).catch(() => {});
  filesCount();
  q("#acctFiles").onclick = () => attachDialog({ acc }, filesCount);
  // (an entry in progress would go with the redraw: asked first, here and for the filters and the rows)
  q("#search").onkeydown = async e => {
    if (e.key !== "Enter") return;
    e.preventDefault();   // (or this same Enter answers the question)
    const find = e.target.value;
    if (await entryLeave()) renderAccounts(id, { q: find });
  };
  // Clear: the search and every column filter, at once (also Esc in the search box).
  const clearAll = async () => { if (!await entryLeave()) return; closeFilterPanel(); REG_FILTERS[id] = {}; renderAccounts(id, { q: "" }); };
  wireClearFilters(q("#search"), q("#regClear"), () => !!(q("#search").value.trim() || search || regFiltersActive(filt)), clearAll);
  // Each column's funnel opens its filter panel under it; on a phone, the Filters button does.
  const panel = (key, anchor) => openFilterPanel(key, { f: filt, account: id, anchor, apply: () => renderAccounts(id, { q: search }) });
  qa("[data-colf]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    const key = b.dataset.colf;
    panel(key, () => q(`#reg [data-colf="${key}"]`));
  });
  q("#regFiltersBtn").onclick = () => {
    closeFilterPanel();
    colFilterPicker(filt);
    qa("#dlgBody [data-pickcol]").forEach(b => b.onclick = () => {
      document.getElementById("dlg").close();
      setTimeout(() => panel(b.dataset.pickcol, () => q("#regFiltersBtn")), 0);
    });
  };
  qa("tr[data-id]").forEach(r => r.onclick = async e => {
    if (selectionClick(e, r, rows, acc)) return;   // (selection mode: a click picks it)
    if (regUnlocked || e.target.dataset.st || e.target.closest(".grip")) return;
    if (!await entryLeave()) return;
    qa("tr.sel").forEach(x => x.classList.remove("sel")); r.classList.add("sel");
    entryForm(acc, rows.find(t => t.id == r.dataset.id), () => renderAccounts(id, { q: search }));
  });
  qa("[data-st]").forEach(c => c.onclick = async () => {
    if (SEL) return;   // (selection mode: the row's click picks it instead)
    const t = rows.find(x => x.id == c.dataset.st);
    const next = await statusStep(t.status);
    if (next === null) return;
    try { await setEntryStatus(t.id, t.status, next); } catch (e) { toast(e.message, true); }
    renderAccounts(id, { q: search });
  });
  // A split payment: status applies to all its parts (it's one entry); clicking it shows the parts.
  qa("[data-gst]").forEach(c => c.onclick = async (e) => {
    if (SEL) return;
    e.stopPropagation();
    const g = rows.filter(x => x.group_id == c.dataset.gst);
    const next = await statusStep(g[0].status);
    if (next === null) return;
    try { for (const t of g) await setEntryStatus(t.id, t.status, next); } catch (err) { toast(err.message, true); }
    renderAccounts(id, { q: search });
  });
  // A paycheck with its paystub: a click shows it in the line at the bottom like any entry
  // (with Receipts, for a PDF of the pay slip); the paystub itself opens from its "Paystub"
  // tag or the Paystub button there. Afterwards the register comes back with it still picked.
  const backTo = gid => async () => {
    await renderAccounts(id, { q: search });
    const r = q(`tr[data-group="${gid}"]`); if (r) r.click();
  };
  const openStub = gid => paystubDialog(acc, +gid, backTo(gid));
  qa("[data-stubtag]").forEach(t => t.onclick = e => { e.stopPropagation(); openStub(t.dataset.stubtag); });
  qa("[data-splittag]").forEach(t => t.onclick = e => {
    e.stopPropagation();
    if (SEL) return;
    const top = rows.find(x => x.id == t.dataset.splittag);
    if (top) splitEntryEditor(acc, top, () => renderAccounts(id, { q: search }));
  });
  qa("tr[data-group]").forEach(r => r.onclick = async e => {
    if (!e.target.closest("[data-tog]") && selectionClick(e, r, rows, acc)) return;
    if (regUnlocked || e.target.closest("[data-tog],[data-gst],[data-move],[data-stubtag],.grip")) return;
    if (!await entryLeave()) return;
    qa("tr.sel").forEach(x => x.classList.remove("sel")); r.classList.add("sel");
    const g = rows.filter(t => t.group_id == r.dataset.group);
    // A split payment (a loan payment, a split) shows in the entry line like any entry too;
    // its parts and date open with "Open payment".
    if (!r.dataset.paystub) return splitEntryView(acc, g, () => groupDialog(rows, r.dataset.group, backTo(r.dataset.group), acc),
      backTo(r.dataset.group), () => renderAccounts(id, { q: search }));
    paystubEntryView(acc, g, () => openStub(r.dataset.group), backTo(r.dataset.group), () => renderAccounts(id, { q: search }));
  });
  wireGoEnv();   // (a register redrawn after a change doesn't go through render(), which does this for every page)
  // The register's lock shows only when two entries share a day (nothing else can be reordered).
  // (its column, headed by the lock, is there only when two entries share a day)
  if (q("#reg")) q("#reg").classList.toggle("noreorder", !SEL && !Object.values(regDayCount).some(n => n > 1));
  if (q("#loanSetup")) q("#loanSetup").onclick = async () => editLoan(acc, null, await GET(`/api/loans/${acc.id}/suggest`));
  if (loan) {
    q("#loanPay").onclick = () => payLoan(acc.id, loan.bill ? { ...loan.bill, date: loan.bill.next_date } : null);
    q("#loanSched").onclick = () => { const w = q("#schedWrap"); w.style.display = w.style.display === "none" ? "" : "none"; };
    q("#loanWhatIf").onclick = () => { location.hash = `#/tools/extra/e:${S.env}:${acc.id}`; };
  }
  // Long press, selection clicks and the right-click menus (only where entries can be changed).
  if (canEdit() && !acc._shared) wireRegisterActions(acc, rows, sig, rerender, filt);
  // The entry line: in selection mode, the mass-edit form (always blank: never one entry's values).
  if (SEL) massEditForm(acc, rows, rerender);
  else if (canEdit() && !regUnlocked) openEntryLine(acc, rows, () => renderAccounts(id, { q: search }));
}

// ---------- acting on entries (Package D) ----------
// Selection mode: a long press (or long click) on an entry starts it with that entry selected (the
// anchor); checkboxes show in the far-left column; a click or tap then adds or removes an entry,
// Shift-click adds everything from the anchor, a second long press on touch the same; the header's
// checkbox selects every entry in view. The entry line at the bottom becomes the mass-edit form.
// It ends with Clear Selection, Esc, going to another page, or a filter (or search) applied.
let SEL = null;      // { acct, sig, keys: Set, anchor }
let regSel = null;   // the selection drawn in the register being drawn
let regSuppressClick = false;
const selPicked = t => regSel && regSel.keys.has(selKey(t)) ? " picked" : "";
const selBox = t => `<input type="checkbox" class="selbox" tabindex="-1" aria-label="${esc(tr("Select"))}" ${regSel.keys.has(selKey(t)) ? "checked" : ""}>`;
window.addEventListener("hashchange", () => { SEL = null; closeRegMenu(); });
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !SEL || REG_MENU || FPANEL) return;
  const dlg = document.getElementById("dlg");
  if (dlg && dlg.open) return;
  e.preventDefault();
  SEL = null;
  if (location.hash.startsWith("#/accounts/")) render();
});
// The selected entries' ids (one per entry: the server takes a split payment whole).
function selIds(rows) {
  const out = [];
  for (const k of (SEL ? SEL.keys : [])) {
    const t = rows.find(r => selKey(r) === k);
    if (t) out.push(t.id);
  }
  return out;
}
function selNet(rows) {
  let n = 0;
  for (const k of (SEL ? SEL.keys : [])) n += rows.filter(r => selKey(r) === k).reduce((s, r) => s + r.amount, 0);
  return n;
}
// Selection shown without redrawing the register (the checkboxes, the rows, the count).
function paintSelection(rows, acc) {
  if (!SEL) return;
  qa("#reg tr[data-key]").forEach(r => {
    const on = SEL.keys.has(r.dataset.key);
    r.classList.toggle("picked", on);
    const b = q(".selbox", r); if (b) b.checked = on;
  });
  const all = qa("#reg tr[data-key]").map(r => r.dataset.key), n = all.filter(k => SEL.keys.has(k)).length;
  const h = q("#selAll"); if (h) { h.checked = n > 0 && n === all.length; h.indeterminate = n > 0 && n < all.length; }
  if (q("#mCount")) {
    q("#mCount").textContent = `${SEL.keys.size} ${tr(SEL.keys.size === 1 ? "entry selected" : "entries selected")}`;
    q("#mNet").innerHTML = SEL.keys.size ? `${tr("net")} ${signedAmount(selNet(rows), acc)}` : "";
    q("#mApply").disabled = !SEL.keys.size;
  }
}
// The entry line as the mass-edit form: what's filled in replaces that field in every selected
// entry. Amount, Date and Payee stay disabled (one entry at a time), and there is no Delete.
// Status: leave unchanged, Cleared or Reconciled (never Uncleared in bulk).
function massEditForm(acc, rows, rerender) {
  const el = q("#entry");
  if (!el) return;
  el.innerHTML = `<div class="massedit"><div class="mhead"><b id="mCount"></b> <span id="mNet" class="small"></span><span class="grow"></span>
      <button type="button" class="small" id="mClear">Clear Selection</button></div>
    <div class="mgrid">
      <div><label>Date</label><input type="date" disabled title="Changed one entry at a time"></div>
      <div><label>Pay to</label><input disabled placeholder="(each keeps its own)"></div>
      <div><label>Category</label><select id="mCat">${catOptions("", { full: true, blank: "(leave unchanged)" })}</select></div>
      <div><label>Amount</label><input class="num" disabled placeholder="(each keeps its own)"></div>
      <div><label>Num</label><input id="mNum" placeholder="(leave unchanged)"></div>
      <div class="mmemo"><label>Memo</label><input id="mMemo" placeholder="(leave unchanged)"></div>
      <div><label>Status</label><select id="mStatus"><option value="">Leave unchanged</option><option value="C">Cleared</option><option value="R">Reconciled</option></select></div>
    </div>
    <div class="small muted" style="margin-top:6px">What you fill in replaces that field in every selected entry. Amount, date and payee are changed one entry at a time, and entries are deleted one at a time.</div>
    <div class="entry-actions"><button type="button" class="primary" id="mApply">Apply to selected…</button></div></div>`;
  q("#mClear").onclick = () => { SEL = null; rerender(); };
  q("#mApply").onclick = () => {
    const ch = {};
    if (q("#mCat").value) ch.category_id = +q("#mCat").value;
    if (q("#mNum").value.trim()) ch.number = q("#mNum").value.trim();
    if (q("#mMemo").value.trim()) ch.memo = q("#mMemo").value.trim();
    if (q("#mStatus").value) ch.status = q("#mStatus").value;
    if (!Object.keys(ch).length) { toast(tr("Fill in what to change first"), true); return; }
    bulkApply(acc, selIds(rows), ch, rerender);
  };
  paintSelection(rows, acc);
}
// Before a mass change: how many entries change, how many are skipped and why, and the net amount
// of those that change. Applied as one action (one Undo).
async function bulkApply(acc, ids, changes, rerender) {
  if (!ids.length) return;
  let plan;
  try { plan = await api("POST", "/api/transactions/bulk", { ids, changes }); } catch (e) { toast(e.message, true); return; }
  const skipped = Object.entries(plan.skipped || {});
  const body = `<p><b>${plan.changed}</b> ${tr(plan.changed === 1 ? "entry will change" : "entries will change")}${plan.changed ? `, ${tr("net")} ${signedAmount(plan.total, acc)}` : ""}.</p>
    ${skipped.length ? `<p>${tr("Skipped (they can't take this change):")}</p><ul>${skipped.map(([k, n]) =>
      `<li>${n} · ${esc(tr((plan.reasons || {})[k] || k))}</li>`).join("")}</ul>` : ""}`;
  if (!plan.changed) { await dialog("Nothing to change", body, [{ label: "OK", cls: "primary" }]); return; }
  await dialog("Change selected entries", body, [{ label: "Cancel" }, { label: "Apply", cls: "primary", action: async () => {
    await api("POST", "/api/transactions/bulk", { ids, changes, apply: true });
    toast(`${tr("Changed")} ${plan.changed}`);
    setTimeout(rerender, 0);
  } }]);
}
// The register's actions: long press, clicks in selection mode, and the right-click menus.
function wireRegisterActions(acc, rows, sig, rerender, filt) {
  const keys = qa("#reg tr[data-key]:not([data-cp])").map(r => r.dataset.key);
  const lines = k => rows.filter(r => selKey(r) === k);
  const startSel = k => { SEL = { acct: acc.id, sig, keys: new Set([k]), anchor: k }; rerender(); };
  let press = null, lastPointer = "mouse";
  qa("#reg tr[data-key]").forEach(r => {
    r.addEventListener("pointerdown", e => {
      lastPointer = e.pointerType || "mouse";
      if (e.button !== 0 || regUnlocked || r.dataset.cp || e.target.closest("button, a, select, .grip, .grp-tog")) return;
      clearTimeout(press && press.t);
      press = { x: e.clientX, y: e.clientY, t: setTimeout(() => {
        press = null;
        regSuppressClick = true; setTimeout(() => { regSuppressClick = false; }, 700);
        const k = r.dataset.key;
        if (!SEL) startSel(k);
        else { selRange(keys, SEL.anchor, k).forEach(x => SEL.keys.add(x)); paintSelection(rows, acc); }
      }, 550) };
    });
    r.addEventListener("pointermove", e => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) { clearTimeout(press.t); press = null; }
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) r.addEventListener(ev, () => { if (press) { clearTimeout(press.t); press = null; } });
    // The browser's own menu is replaced on register rows only (touch: no menu at all).
    r.addEventListener("contextmenu", e => {
      e.preventDefault();
      if (lastPointer === "touch" || regUnlocked) return;
      const k = r.dataset.key, g = lines(k), t = g[0];
      if (!t) return;
      const items = regMenu({ checkpoint: !!t.checkpoint, status: t.status, payee: t.payee, category: t.category_label, group: !!t.group_id,
        transfer: g.some(x => x.transfer_id || x.xlink_id), xlink: !!t.xlink_id, other: t.transfer_account_id,
        sched: g.some(x => x.sched_bill_id) }, { on: !!SEL, picked: !!(SEL && SEL.keys.has(k)), count: SEL ? SEL.keys.size : 0 });
      if (!items) return;   // (selection mode, an unselected row: nothing happens)
      const head = SEL && SEL.keys.size >= 2 && SEL.keys.has(k)
        ? `${SEL.keys.size} ${tr("entries selected")}, ${tr("net")} ${signedAmount(selNet(rows), acc)}` : "";
      openRegMenu(e.clientX, e.clientY, head, items.map(([id, off]) => ({ id, off, run: () => regMenuAction(id, acc, t, g, r, rows, rerender, filt, startSel, keys) })));
    });
  });
  if (q("#selAll")) q("#selAll").onchange = e => {
    if (!SEL) return;
    if (e.target.checked) keys.forEach(k => SEL.keys.add(k)); else SEL.keys.clear();
    paintSelection(rows, acc);
  };
}
// A click on a row in selection mode: add or remove it (Shift: everything from the anchor).
function selectionClick(e, row, rows, acc) {
  if (regSuppressClick) { regSuppressClick = false; return true; }
  if (!SEL) return false;
  if (row.dataset.cp) return true;   // (a balance checkpoint is never selected)
  const k = row.dataset.key, keys = qa("#reg tr[data-key]:not([data-cp])").map(r => r.dataset.key);
  if (e.shiftKey && SEL.anchor) selRange(keys, SEL.anchor, k).forEach(x => SEL.keys.add(x));
  else if (SEL.keys.has(k)) SEL.keys.delete(k);
  else SEL.keys.add(k);
  if (!SEL.anchor) SEL.anchor = k;
  paintSelection(rows, acc);
  return true;
}
const REG_MENU_LABELS = { edit: "Edit", markC: "Mark Cleared", markR: "Mark Reconciled", markU: "Mark Uncleared",
  filterPayee: "Filter to this Payee", filterCategory: "Filter to this Category", select: "Select", duplicate: "Duplicate",
  recurring: "Make Recurring", move: "Move to Another Account", delete: "Delete", goOther: "Go to the other account",
  openBill: "Open in Bills & Deposits", editSelected: "Edit Selected", selectAll: "Select All Filtered",
  clearSelection: "Clear Selection" };
let REG_MENU = null;
function closeRegMenu() { if (REG_MENU) { REG_MENU.remove(); REG_MENU = null; } }
document.addEventListener("mousedown", e => { if (REG_MENU && !REG_MENU.contains(e.target)) closeRegMenu(); }, true);
document.addEventListener("keydown", e => { if (REG_MENU && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeRegMenu(); } }, true);
window.addEventListener("scroll", closeRegMenu, true);
function openRegMenu(x, y, head, items) {
  closeRegMenu();
  const m = document.createElement("div");
  m.className = "regmenu"; m.setAttribute("role", "menu");
  m.innerHTML = (head ? `<div class="rm-head">${head}</div>` : "") + items.map((it, i) =>
    `<button type="button" role="menuitem" data-i="${i}"${it.off ? ` aria-disabled="true" class="off" title="${esc(tr("Cleared or reconciled: mark it Uncleared first"))}"` : ""}>${esc(tr(REG_MENU_LABELS[it.id]))}</button>`).join("");
  document.body.appendChild(m);
  REG_MENU = m;
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  m.style.left = Math.max(4, Math.min(x, vw - m.offsetWidth - 4)) + "px";
  m.style.top = Math.max(4, Math.min(y, vh - m.offsetHeight - 4)) + "px";
  qa("button[data-i]", m).forEach(b => b.onclick = () => {
    const it = items[+b.dataset.i];
    if (it.off) { toast(tr("Cleared or reconciled: mark it Uncleared first"), true); return; }
    closeRegMenu(); it.run();
  });
  const first = q("button:not(.off)", m); if (first) first.focus();
}
async function regMenuAction(id, acc, t, g, row, rows, rerender, filt, startSel, keys) {
  try {
    if (id === "edit" || id === "editSelected") {
      if (id === "editSelected") { const f = q("#mCat"); if (f) { f.scrollIntoView({ block: "center" }); f.focus(); } return; }
      if (SEL) { SEL = null; await rerender(); }
      const r = q(`#reg tr[data-key="${selKey(t)}"]`); if (r) r.click();
    } else if (id === "markC" || id === "markR" || id === "markU") {
      const to = { markC: "C", markR: "R", markU: "" }[id];
      if (SEL && SEL.keys.size >= 2 && SEL.keys.has(selKey(t))) return bulkApply(acc, selIds(rows), { status: to }, rerender);
      if (to === "" && UNCLEAR_Q[t.status] && !(await confirmBox(UNCLEAR_Q[t.status]))) return;
      for (const x of g) if (x.status !== to) await setEntryStatus(x.id, x.status, to);
      await rerender();
    } else if (id === "filterPayee" || id === "filterCategory") {
      if (!await entryLeave()) return;
      closeFilterPanel();
      if (id === "filterPayee") filt.payee = [t.payee]; else filt.category = [t.category_label];
      SEL = null; await rerender();
    } else if (id === "select") startSel(selKey(t));
    else if (id === "selectAll") { keys.forEach(k => SEL.keys.add(k)); paintSelection(rows, acc); }
    else if (id === "clearSelection") { SEL = null; await rerender(); }
    else if (id === "duplicate" && t.group_id) await copyGroupDialog(acc, t, rerender);
    else if (id === "duplicate") {
      const r = await api("POST", `/api/transactions/${t.id}/duplicate`);
      toast(tr("Copied, dated today")); await rerender();
      const n = q(`#reg tr[data-id="${r.id}"]`); if (n) n.click();
    } else if (id === "recurring") await makeRecurring(acc, t);
    else if ((id === "delete" || id === "move") && t.sale_id) saleView(t.sale_id);
    else if (id === "delete" && CROSS_NOTE[t.x_block]) toast(tr(CROSS_NOTE[t.x_block]), true);
    else if (id === "move") await moveEntryDialog(acc, t, g, rerender);
    else if (id === "delete" && t.checkpoint) await deleteCheckpoint(acc, t, rerender);
    else if (id === "delete") {
      if (!(await confirmBox(t.group_id ? "Delete this whole payment (all its parts)?" : "Delete this transaction?"))) return;
      await api("DELETE", t.group_id ? "/api/transactions/group/" + t.group_id : "/api/transactions/" + t.id);
      toast(tr("Deleted")); await rerender();
    } else if (id === "goOther") location.hash = "#/accounts/" + t.transfer_account_id;
    else if (id === "openBill") { S.openBill = (g.find(x => x.sched_bill_id) || t).sched_bill_id; location.hash = "#/bills"; }
  } catch (e) { toast(e.message, true); }
}
// ---------- the split editor (Mike's design, Package H): one editor, two modes ----------
// Opened from an entry's "Split entry" button or its "Split" label. A category split (the remainder
// model: what isn't placed stays in the remainder line; with no remainder line, the parts must add up
// exactly) or, for a plain deposit, a paycheck (the paystub editor, its take-home pay the entry's
// amount). Until the first save the mode can be switched (starting the other one fresh); after that
// it's fixed. The total never changes here. Locked entries, loan payments and transfers aren't split.
const SPLIT_WHY = { sale: SALE_NOTE, locked: "Cleared or reconciled: mark it Uncleared first",
  loan: "A loan payment's parts are its principal and interest: they aren't split here",
  transfer: "A transfer isn't split by category",
  "tracked card": "A statement of a card tracked purchase by purchase isn't split (its purchases are)",
  "negative statement": "A statement where payments outweigh the charges isn't split" };
async function splitEntryEditor(acc, tx, done, startMode) {
  let info;
  try { info = await GET(`/api/transactions/${tx.id}/split`); } catch (e) { toast(e.message, true); return; }
  if (!info.offered) { toast(tr(SPLIT_WHY[info.why] || "This entry can't be split"), true); return; }
  if (info.mode === "paystub") return paystubDialog(acc, info.group_id, done);
  if (startMode === "paycheck" && info.paycheck_offered)
    return paystubDialog(acc, null, done, { replace_tx: tx.id, employer: tx.payee, date: tx.date, net: info.total, splitTx: tx });
  const chooser = info.paycheck_offered ? `<div class="splitmode"><span class="small">${esc(tr("Split it as"))}</span>
      <label class="check"><input type="radio" name="smode" value="split" checked> Category split</label>
      <label class="check"><input type="radio" name="smode" value="paycheck"> Paycheck (a paystub)</label></div>` : "";
  const lines = info.lines.map(l => ({ category_id: l.category_id, amount: dollars(l.amount) }));
  const p = dialog(info.mode === "split" ? "Edit split" : "Split entry", `${chooser}
    <p class="small muted">${esc(tr("Total"))} <b>${fmt(info.sign * info.total, true, acc)}</b>: ${esc(tr(info.remainder
      ? "the parts always add up to it; what you don't place stays in the first line."
      : "place all of it: the difference must be zero to save."))} ${esc(tr("Changing the total is done by editing the entry."))}</p>
    ${splitEditorHtml("editSplit", info.remainder ? catLabel(info.remainder_category_id) : tr("Still to place"), lines, true)}`,
    [{ label: "Cancel" },
     ...(info.mode === "split" ? [{ label: "Remove the split", cls: "danger", action: async () => {
       if (!(await confirmBox("Make it one plain entry again, at the same total?"))) return false;
       await api("POST", `/api/transactions/${tx.id}/split`, { remove: true });
       toast(tr("Split removed")); setTimeout(done, 0);
     } }] : []),
     { label: "Save", cls: "primary", action: async () => {
       const parts = ed.read();
       if (!info.remainder) {
         const left = carveLeft(info.total, parts.map(x => amountCents(x.amount) || 0));
         if (left) { const e = new Error(`${tr("The parts must add up to the amount")}: ${fmt(Math.abs(left), true, acc)} ${tr(left > 0 ? "still to place" : "too much")}`); e.field = "split"; throw e; }
       }
       await api("POST", `/api/transactions/${tx.id}/split`, { lines: parts });
       toast(tr("Split saved")); setTimeout(done, 0);
     } }]);
  const ed = wireSplitEditor("editSplit", () => info.total, acc);
  if (!info.remainder) { const m = q("#editSplit .rs-default .muted"); if (m) m.remove(); }
  // (switching mode before the first save: the other one starts fresh; nothing was saved)
  qa("#dlgBody [name=smode]").forEach(r => r.onchange = () => {
    if (r.value !== "paycheck" || !r.checked) return;
    document.getElementById("dlg").close();
    setTimeout(() => splitEntryEditor(acc, tx, done, "paycheck"), 0);
  });
  return p;
}
// Duplicate of a split payment or paystub: its own form, filled in from THIS one (all its parts;
// a paystub from this paystub, not the most recent), dated today. Saved, it's a new Uncleared
// entry; the one it's copied from is only read (a cleared or reconciled one too).
async function copyGroupDialog(acc, t, rerender) {
  const p = await GET(`/api/transactions/${t.id}/copy`);
  if (p.kind === "paystub") return paystubDialog(acc, null, rerender, { copyOf: p.group_id });
  // Splits are by category. A part that was a transfer (a loan payment's principal) stays the transfer it
  // was: it says so, with nothing to pick.
  const part = (l, i) => {
    const to = l.transfer_account_id && (S.accounts.find(a => a.id === l.transfer_account_id) || {}).name || "";
    return `<div class="copyline"><input name="memo_${i}" value="${esc(l.memo)}" placeholder="${esc(tr("Part"))}" aria-label="${esc(tr("Part"))}">
      ${l.transfer_account_id ? `<span class="small">${esc(tr((l.amount > 0 ? "Transfer from " : "Transfer to ") + to))}<br><span class="muted">${esc(tr("Stays a transfer, as in the original payment."))}</span></span>`
        : `<select name="cat_${i}" aria-label="${esc(tr("Category"))}">${catOptions(l.category_id, { full: true })}</select>`}
      <span class="small muted">${l.amount < 0 ? tr("out") : tr("in")}</span>
      <input name="amt_${i}" class="num" inputmode="decimal" value="${dollars(Math.abs(l.amount))}" aria-label="${esc(tr("Amount"))}"></div>`;
  };
  return dialog("Copy split payment", `<div class="form">
      <div class="wide"><label>Pay to</label><input name="payee" value="${esc(p.payee)}"></div>
      <div><label>Date</label><input type="date" name="date" value="${esc(p.date)}"></div>
      <div><label>Num</label><input name="number" value=""></div></div>
    <div class="copylines">${p.lines.map(part).join("")}</div>
    <p class="small muted">A new payment with these parts, Uncleared. The one it's copied from doesn't change.</p>`,
    [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async root => {
      const f = formData(root);
      const lines = p.lines.map((l, i) => ({ memo: f["memo_" + i], amount: (l.amount < 0 ? "-" : "") + String(f["amt_" + i] || "").replace(/^-/, ""),
        category_id: +f["cat_" + i] || null, transfer_account_id: l.transfer_account_id }));
      await api("POST", "/api/transactions/split", { account_id: acc.id, date: f.date, payee: f.payee, number: f.number, lines });
      toast(tr("Copied")); setTimeout(rerender, 0);
    } }]);
}
// Make Recurring: the same card Bills & Deposits uses to schedule something, filled in from the
// entry (who, how much, the account, the category, the memo; a transfer's two accounts; a split
// payment's total under its biggest part's category). The entry is the latest occurrence: the next
// date is a period after it, worked out again when How often changes. Nothing about it changes.
async function makeRecurring(acc, t) {
  if (t.xlink_id) return scheduleFromEntry(acc, t);
  const p = await GET(`/api/transactions/${t.id}/recurring?frequency=Monthly`);
  return editBill(null, p.kind, { ...p, estimate: p.amount, amount_mode: "fixed", _anchor_tx: t.id });
}
// Move to Another Account: for an entry put in the wrong account (a split payment or paycheck moves
// whole). Not offered on transfers; refused on a cleared or reconciled entry; same currency only.
async function moveEntryDialog(acc, t, g, rerender) {
  const net = g.reduce((s, x) => s + x.amount, 0);
  const opts = accountsHere().filter(a => a.id !== acc.id && (a.currency || "USD") === (acc.currency || "USD"));
  if (!opts.length) { toast(tr("There's no other open account in this currency"), true); return; }
  const say = dest => `<span translate="no">${esc(t.payee || "")}</span> (${signedAmount(net, acc)}): <b translate="no">${esc(acc.name)}</b> → <b translate="no">${esc(dest.name)}</b>`;
  const p = dialog("Move to another account", `<div class="form"><div class="wide"><label>Move to</label><select name="dest">${opts.map(a =>
      `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select></div></div>
    <p id="moveSay">${say(opts[0])}</p>
    <p class="small muted">The entry keeps everything else (an entry from a scheduled item stays entered). Undo puts it back.</p>`,
    [{ label: "Cancel" }, { label: "Move", cls: "primary", action: async root => {
      const dest = +formData(root).dest;
      await api("POST", `/api/transactions/${t.id}/account`, { account_id: dest });
      toast(tr("Moved")); setTimeout(rerender, 0);
    } }]);
  const sel = q("#dlgBody [name=dest]");
  sel.onchange = () => { q("#moveSay").innerHTML = say(opts.find(a => a.id == sel.value)); };
  return p;
}

// ---------- per-tab Undo (Package D) ----------
// Each tab keeps its own last five actions for this browser session (a bulk change, an edit, a
// deletion, a move, a Make Recurring save...), whichever tab they land on. Leaving a tab keeps its
// stack; switching environments or signing out clears them all. Every undo is confirmed and named.
// A step whose entries were changed since (or got locked) waits, unavailable, with the reason; it
// comes back by itself when that's undone. Steps touching a deleted account are dropped.
const undoKey = () => S.me ? "mt-undo-" + S.me.user.id : null;
function undoLoad() {
  let v = null;
  try { v = JSON.parse(sessionStorage.getItem(undoKey()) || "null"); } catch (e) { v = null; }
  return v && v.env === S.env && v.tabs ? v : { env: S.env, tabs: {} };
}
function undoSave(v) { const k = undoKey(); if (k) try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
const curTab = () => (location.hash || "#/home").slice(2).split("/")[0] || "home";
function undoRecord(op, method, url, body) {
  if (!S.me || S.shareCtx) return;
  const v = undoLoad(), tab = curTab();
  v.tabs[tab] = undoPush(v.tabs[tab], { op, label: undoLabel(method, url, body) });
  undoSave(v);
  setTimeout(refreshUndo, 0);
}
function undoClearAll() {
  try { for (let i = sessionStorage.length - 1; i >= 0; i--) { const k = sessionStorage.key(i); if (/^mt-(undo|nav)-/.test(k)) sessionStorage.removeItem(k); } } catch (e) { }
}
// Account deleted: every tab's steps are checked, and those touching it go.
async function undoPurge() {
  const v = undoLoad(), ops = Object.values(v.tabs).flat().map(s => s.op);
  if (!ops.length) return;
  const st = await api("POST", "/api/history/undo/check", { ops }).catch(() => null);
  if (!st) return;
  const v2 = undoLoad();
  for (const t of Object.keys(v2.tabs)) v2.tabs[t] = v2.tabs[t].filter(s => (st[s.op] || {}).state !== "gone");
  undoSave(v2);
  refreshUndo();
}
let undoTicket = 0;
async function refreshUndo() {
  const slot = q("#undoSlot");
  if (!slot) return;
  if (!S.me || !S.env || S.shareCtx) { slot.innerHTML = ""; return; }
  const v = undoLoad(); undoSave(v);
  const tab = curTab(), stack = v.tabs[tab] || [];
  if (!stack.length) { slot.innerHTML = ""; return; }
  const ticket = ++undoTicket;
  const states = await api("POST", "/api/history/undo/check", { ops: stack.map(s => s.op) }).catch(() => null);
  if (!states || ticket !== undoTicket || curTab() !== tab) return;
  const v2 = undoLoad();
  const live = (v2.tabs[tab] || []).filter(s => (states[s.op] || {}).state !== "gone");
  v2.tabs[tab] = live; undoSave(v2);
  if (!live.length) { slot.innerHTML = ""; return; }
  const top = live[live.length - 1], st = states[top.op] || {};
  const line = s => `${tr(s.label)}${(states[s.op] || {}).state === "suspended" ? ` (${tr("unavailable")}: ${tr(states[s.op].reason)})` : ""}`;
  const list = live.slice().reverse();
  slot.innerHTML = `<button type="button" class="small undo${st.state === "ok" ? "" : " off"}" id="undoBtn" ${st.state === "ok" ? "" : 'aria-disabled="true"'}
    title="${esc(list.map((s, i) => (i ? "· " : "↶ ") + line(s)).join("\n"))}"><span aria-hidden="true">↶</span> <span>Undo</span> <span>${esc(tr(top.label))}</span>${
    st.state === "suspended" ? ` <span class="why">(${esc(tr(st.reason))})</span>` : ""}</button>`;
  const b = q("#undoBtn");
  // A long press lists the whole stack (touch has no hover).
  let t = null, long = false;
  b.onpointerdown = () => { long = false; t = setTimeout(() => { long = true; undoList(list, line); }, 600); };
  b.onpointerup = b.onpointerleave = () => clearTimeout(t);
  b.onclick = async () => {
    if (long) { long = false; return; }
    if (st.state !== "ok") { toast(`${tr("Not available now")}: ${tr(st.reason)}`, true); return; }
    await dialog("Undo", `<p><span>Undo</span> <span>${esc(tr(top.label))}</span>?</p>`, [{ label: "Cancel" }, { label: "Undo", cls: "primary", action: async () => {
      await api("POST", "/api/history/undo", { op: top.op });
      const v3 = undoLoad(); v3.tabs[tab] = (v3.tabs[tab] || []).filter(s => s.op !== top.op); undoSave(v3);
      toast(tr("Undone")); setTimeout(render, 0);
    } }]);
  };
}
function undoList(list, line) {
  dialog("Undo on this page", `<ol class="undolist">${list.map(s => `<li>${esc(line(s))}</li>`).join("")}</ol>
    <p class="small muted">Newest first. Each is undone in turn, newest first.</p>`, [{ label: "Close" }]);
}

// ---------- tab strips: a default-tab star on every strip (Mike's ruling, 2026-12-11) ----------
// Tools, Reports and Settings each have a strip of tabs (a drop-down on narrow screens). A star beside
// each tab sets that area's default, per person, kept with their settings; starring the default again
// clears it. The defaults follow the browser tab (Mike's ruling, 2026-12-11; the sign-in is unchanged):
// a new browser tab opens each area on its star, its first tab without one; within a browser tab the
// area reopens on the last tab used there (kept in that tab's session storage, beside the navigation
// memory), and two open tabs never move each other.
const TAB_KEYS = { tools: () => TOOL_TABS.map(t => t[0]), reports: () => reportKinds(), settings: () => settingsTabs().map(t => t[0]) };
const tabLastKey = () => S.me ? `mt-tabs-${S.me.user.id}` : null;
function tabLastLoad() { try { return JSON.parse(sessionStorage.getItem(tabLastKey()) || "{}") || {}; } catch (e) { return {}; } }
function tabsOf(area) { return Object.assign({}, (S.tabs && S.tabs[area]) || {}, { last: tabLastLoad()[area] || null }); }
function tabsApply(t) { S.tabs = Object.assign({}, t || {}); }
function areaStart(area, keys) { const t = tabsOf(area); return [t.last, t.fav, keys[0]].find(k => k && keys.includes(k)); }
function tabVisit(area, key) {
  const k = tabLastKey();
  if (!k) return;
  try { sessionStorage.setItem(k, JSON.stringify(Object.assign(tabLastLoad(), { [area]: key }))); } catch (e) { }
}
function tabStar(area, key) {
  const fav = tabsOf(area).fav === key;
  return `<button type="button" class="tabstar" data-tabstar="${area}|${key}" aria-pressed="${fav}"
    title="${fav ? "The default tab: a new browser tab opens here (click to clear)" : "Make this the default tab: a new browser tab opens here"}"
    aria-label="${fav ? "Default tab; activate to clear" : "Set as the default tab"}">${fav ? "★" : "☆"}</button>`;
}
// The row of tabs and the same tabs as a drop-down (shown instead where the row would crowd), each tab
// with its star. o: label, href(k), and optional ids and classes.
function tabStrip(area, tabs, cur, o) {
  const label = (tabs.find(([k]) => k === cur) || tabs[0])[1];
  return `<nav class="settabs noprint ${o.cls || ""}"${o.id ? ` id="${o.id}"` : ""} aria-label="${esc(o.label)}">${tabs.map(([k, l]) =>
    `<span class="tabcell${k === cur ? " on" : ""}"><a href="${o.href(k)}" class="${k === cur ? "on" : ""}"${k === cur ? ' aria-current="page"' : ""}>${esc(l)}</a>${tabStar(area, k)}</span>`).join("")}</nav>
    <div class="tabdrop noprint ${o.dropCls || ""}"${o.dropId ? ` id="${o.dropId}"` : ""}><button type="button" class="tabdrop-btn" aria-haspopup="true" aria-expanded="false"
      aria-label="${esc(o.label)}: ${esc(label)}">${esc(label)} ▾</button>
      <div class="menu" role="menu" hidden>${tabs.map(([k, l]) => `<div class="mrow${k === cur ? " cur" : ""}"><button type="button" class="mpick" role="menuitemradio"
        aria-checked="${k === cur}" data-tabhref="${o.href(k)}">${esc(l)}</button>${tabStar(area, k)}</div>`).join("")}</div></div>`;
}
const tabDropClose = () => qa(".tabdrop .menu").forEach(m => { m.hidden = true; const b = m.previousElementSibling; if (b) b.setAttribute("aria-expanded", "false"); });
document.addEventListener("click", async e => {
  if (!e.target.closest) return;
  const star = e.target.closest("[data-tabstar]");
  if (star) {   // (sets or clears the default; what's shown stays as it is)
    e.preventDefault(); e.stopPropagation();
    const [area, tab] = star.dataset.tabstar.split("|");
    try { tabsApply(await api("PUT", "/api/tabs", { area, op: "star", tab })); } catch (err) { toast(err.message, true); return; }
    qa(`[data-tabstar^="${area}|"]`).forEach(b => {
      const k = b.dataset.tabstar.split("|")[1], fav = tabsOf(area).fav === k;
      b.setAttribute("aria-pressed", String(fav)); b.textContent = fav ? "★" : "☆";
      b.title = fav ? tr("The default tab: a new browser tab opens here (click to clear)") : tr("Make this the default tab: a new browser tab opens here");
      b.setAttribute("aria-label", fav ? tr("Default tab; activate to clear") : tr("Set as the default tab"));
    });
    return;
  }
  const btn = e.target.closest(".tabdrop-btn");
  if (btn) {
    const m = btn.nextElementSibling, show = m.hidden;
    tabDropClose(); m.hidden = !show; btn.setAttribute("aria-expanded", String(show));
    if (show) { const on = q(".mrow.cur .mpick", m) || q(".mpick", m); if (on) on.focus(); }
    return;
  }
  const go = e.target.closest("[data-tabhref]");
  if (go) { tabDropClose(); location.hash = go.dataset.tabhref; return; }
  if (!e.target.closest(".tabdrop")) tabDropClose();
});
document.addEventListener("keydown", e => {
  const m = qa(".tabdrop .menu").find(x => !x.hidden);
  if (!m) return;
  if (e.key === "Escape") { e.preventDefault(); tabDropClose(); m.previousElementSibling.focus(); }
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const items = qa(".mpick, .tabstar", m), i = items.indexOf(document.activeElement);
    const j = i < 0 ? 0 : (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
    items[j].focus();
  }
});

// ---------- the navigation memory (Package D) ----------
// Within one browser session (never saved anywhere else): each tab with subtabs remembers the last
// one viewed, per person and environment. Tapping that tab from another one goes back there; a link
// that names a place always goes to it. A remembered account that's gone (or not visible) is
// forgotten, and the tab's first page shows.
const navKey = () => S.me && S.env ? `mt-nav-${S.me.user.id}-${S.env}` : null;
function navLoad() { try { return JSON.parse(sessionStorage.getItem(navKey()) || "{}") || {}; } catch (e) { return {}; } }
function navRecord(tab, sub) {
  const k = navKey();
  if (!k || !NAV_TABS.includes(tab)) return;
  try { sessionStorage.setItem(k, JSON.stringify(navRemember(navLoad(), tab, sub))); } catch (e) { }
}
function navValid(tab, sub) {
  // (an account reopens only while its environment is in view: the environment bar decides)
  if (tab === "accounts") return /^\d+$/.test(sub) && !!accountHere(sub) && barEnvs().includes(S.env) && !barShareOnly();
  if (tab === "settings") return settingsTabs().some(([k]) => k === sub);
  if (tab === "reports") return reportKinds().includes(sub);
  return true;
}
document.addEventListener("click", e => {
  const a = e.target.closest && e.target.closest("#tabs a[data-tab]");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
  const tab = a.dataset.tab;
  if (tab === curTab()) return;   // (its own tab again: its first page)
  if (TAB_KEYS[tab]) {   // (Tools, Reports, Settings: the last tab used this session, else the starred one, else the first)
    e.preventDefault();
    location.hash = `#/${tab}/${areaStart(tab, TAB_KEYS[tab]())}`;
    return;
  }
  const to = navTarget(navLoad(), tab, navValid);
  if (!to) { navRecord(tab, ""); return; }
  e.preventDefault();
  location.hash = to;
}, true);

// Paying a card: one tap fills in what's left on its last entered statement (the
// statement balance less payments made since it closed).
async function statementButton(cardId, box, onPick) {
  if (!box) return;
  box.innerHTML = "";
  const a = S.accounts.find(x => x.id == cardId);
  if (!a || !CARD_TYPES.includes(a.type)) return;
  const r = await GET(`/api/accounts/${cardId}/statement`).catch(() => null);
  const d = r && r.due;
  if (!d) return;
  if (d.left <= 0) { box.innerHTML = `<span class="small muted">The ${esc(niceDate(d.date))} statement is paid.</span>`; return; }
  box.innerHTML = `<button type="button" class="small stmtpick" title="Fill in the amount from the last statement">Pay the ${esc(niceDate(d.date))} statement: ${fmt(d.left, true)}${d.paid_since ? " (what's left)" : ""}</button>`;
  q("button", box).onclick = () => onPick(d.left);
}

// A trash can (delete), so it isn't mistaken for an ✕ that closes without saving.
const TRASH_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" style="vertical-align:-2px" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>`;

const CLIP_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style="vertical-align:-2px" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.1l-8.5 8.5a6 6 0 0 1-8.5-8.5l8.5-8.5a4 4 0 0 1 5.7 5.7l-8.5 8.5a2 2 0 0 1-2.8-2.8l7.8-7.8"/></svg>`;

// ---------- receipts and other attached files ----------
// A phone offers its camera for "Take a photo"; any device can pick a photo or PDF.
const PHONE = window.matchMedia && matchMedia("(pointer: coarse)").matches;
function attachUrl(id, download, env) {
  const sc = env ? null : S.shareCtx;
  return `/api/attachments/${id}?env=${env || (sc ? sc.env_id : S.env)}${sc && sc.share_id ? "&share=" + sc.share_id : ""}${download ? "&download=1" : ""}`;
}
function attachPickers(prefix) {
  return `${PHONE ? `<label class="btn small filepick" title="Use the camera">📷 Take a photo<input type="file" id="${prefix}_cam" accept="image/*" capture="environment" hidden></label>` : ""}
    <label class="btn small filepick" title="A photo or a PDF (up to 20 MB)">${CLIP_ICON} ${PHONE ? "Choose a photo or file" : "Add a receipt or file"}<input type="file" id="${prefix}_file" accept="image/*,application/pdf" multiple hidden></label>`;
}
function wirePickers(prefix, root, onFiles) {
  [prefix + "_cam", prefix + "_file"].forEach(i => {
    const inp = q("#" + i, root);
    if (inp) inp.onchange = async () => {
      const fs = [...inp.files]; inp.value = "";
      const ok = await attachable(fs);
      if (ok.length) onFiles(ok);
    };
  });
}
// What can be attached, checked as soon as a file is picked (the same test the server makes,
// from the file's first bytes, and the same 20 MB limit): anything else is turned away at once,
// with a message, instead of being promised and then lost.
async function fileKind(f) {
  let b;
  try { b = new Uint8Array(await f.slice(0, 12).arrayBuffer()); } catch (e) { return null; }
  const at = (i, bytes) => bytes.every((v, k) => b[i + k] === v);
  const text = (i, s) => at(i, [...s].map(c => c.charCodeAt(0)));
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (text(0, "GIF87a") || text(0, "GIF89a")) return "image/gif";
  if (text(0, "%PDF-")) return "application/pdf";
  if (text(0, "RIFF") && text(8, "WEBP")) return "image/webp";
  if (["ftypheic", "ftypheix", "ftypmif1", "ftyphevc", "ftypmsf1"].some(s => text(4, s))) return "image/heic";
  return null;
}
async function attachable(files) {
  const ok = [], no = [];
  for (const f of files) (f.size <= 20 * 1024 * 1024 && await fileKind(f) ? ok : no).push(f);
  if (no.length) toast(`${no.map(f => f.name || "That file").join(", ")} can't be attached: only photos and PDFs can, up to 20 MB each.`, true);
  return ok;
}
// Receipts, statements or a paystub picked in a dialog that makes an entry (recording a
// bill or deposit, a paycheck): held until the entry exists, then attached to it.
function heldFilesHtml(prefix) {
  return `<div class="entry-attach small" style="margin-top:10px">${attachPickers(prefix)}<span id="${prefix}_held" class="muted"></span></div>`;
}
function holdFiles(prefix, root, start) {
  let files = (start || []).slice();
  const show = () => {
    const el = q(`#${prefix}_held`, root);
    if (!el) return;
    el.innerHTML = files.length ? `${files.length} file${files.length === 1 ? "" : "s"} to attach when recorded (${files.map(f => esc(f.name || "photo")).join(", ")}) · <a href="#" data-unhold>clear</a>` : "";
    const u = q("[data-unhold]", el);
    if (u) u.onclick = e => { e.preventDefault(); files = []; show(); };
  };
  wirePickers(prefix, root, fs => { files = files.concat(fs); show(); });
  show();
  return {
    get count() { return files.length; },
    take() { const l = files; files = []; return l; },   // handed on to the next dialog
    // Attach the held files to the new entry; says how many went. A file that fails doesn't
    // undo the entry: the message says to add it from the register.
    async send(tid) {
      const list = files; files = [];
      if (!tid || !list.length) return 0;
      let sent = 0;
      for (const f of list) {
        try { await uploadAttachment(tid, f); sent++; }
        catch (e) { toast(`Recorded, but ${f.name || "a file"} wasn't attached (${e.message}). Add it from the register.`, true); }
      }
      return sent;
    },
  };
}
const filesNote = n => n ? ` with ${n} file${n === 1 ? "" : "s"}` : "";
// Photos are made smaller before sending (long side 2000 px, like a good scan): a
// phone's 4 MB picture becomes about 400 KB, which keeps backups small.
async function shrinkPhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 500 * 1024 || !window.createImageBitmap) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch (e) { return file; }   // a format this browser can't draw (HEIC...): sent as it is
}
// tid: an entry's id, or { account: id } for papers kept with an account. extra: note, doc_date.
async function uploadAttachment(tid, file, extra) {
  if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is larger than 20 MB`);
  const blob = await shrinkPhoto(file);
  const data = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1] || "");
    fr.onerror = () => rej(new Error("Couldn't read " + file.name));
    fr.readAsDataURL(blob);
  });
  const name = file.name && file.name !== "image.jpg" ? file.name : `receipt-${todayISO()}.jpg`;
  const where = tid && tid.account ? `/api/accounts/${tid.account}` : `/api/transactions/${tid}`;
  return api("POST", `${where}/attachments`, { name, data, ...(extra || {}) });
}
function sizeText(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }
function attThumb(a) {
  return `<a href="${attachUrl(a.id)}" target="_blank" rel="noopener" class="att-thumb" title="Open ${esc(a.name)}">
    ${a.mime.startsWith("image/") && a.mime !== "image/heic" ? `<img src="${attachUrl(a.id)}" alt="${esc(a.name)}" loading="lazy">` : `<span class="att-doc">${a.mime === "application/pdf" ? "PDF" : "Photo"}</span>`}</a>`;
}
// Saving a file's note (or date) as it's typed: when the field is left.
function wireAttEdits(root, list) {
  qa("[data-attnote],[data-attdate]", root).forEach(inp => inp.onchange = async () => {
    const id = inp.dataset.attnote || inp.dataset.attdate;
    const body = inp.dataset.attnote ? { note: inp.value } : { doc_date: inp.value };
    try {
      const r = await api("PUT", `/api/attachments/${id}`, body);
      const a = list.find(x => x.id == id); if (a) Object.assign(a, r);
      inp.classList.add("saved"); setTimeout(() => inp.classList.remove("saved"), 900);
    } catch (e) { toast(e.message, true); }
  });
}
// The files of one entry ({ tx }) or the papers kept with an account ({ acc }).
async function attachDialog(target, done) {
  const { tx, acc } = target;
  const mayChange = canEdit() || !!(S.shareCtx && S.shareCtx.share_id);
  const base = tx ? `/api/transactions/${tx.id}` : `/api/accounts/${acc.id}`;
  let list = await GET(`${base}/attachments`);
  let note = "", when = todayISO();
  const draw = () => {
    const root = q("#dlgBody");
    root.innerHTML = (tx ? `<p class="small muted">${esc(niceDate(tx.date))} · ${esc(tx.payee || "")} · ${fmt(tx.amount, true)}</p>`
      : `<p class="small muted">Receipts and papers for <b>${esc(acc.name)}</b> that don't belong to one entry: an important purchase on the card, a warranty, a contract, a year-end statement.</p>`)
      + (mayChange ? `<div class="att-add">
          <div><label>Note or keywords <span class="muted">(optional, to find it later)</span></label><input id="ad_note" value="${esc(note)}" maxlength="500" placeholder="${tx ? "e.g. warranty 2 years, tax" : "e.g. Costco TV, warranty, serial 12345"}"></div>
          ${acc ? `<div><label>Date</label><input type="date" id="ad_date" value="${esc(when)}"></div>` : ""}
          <div class="att-pick">${attachPickers("ad")}<span class="small muted" id="ad_busy"></span></div></div>` : "")
      + (list.length ? `<div class="att-grid">${list.map(a => `<div class="att">${attThumb(a)}
          <div class="small att-name" title="${esc(a.name)}">${esc(a.name)}</div>
          ${mayChange ? `<input class="att-note" data-attnote="${a.id}" value="${esc(a.note || "")}" maxlength="500" placeholder="Add a note or keywords" aria-label="Note for ${esc(a.name)}">`
            : (a.note ? `<div class="small">${esc(a.note)}</div>` : "")}
          ${acc ? (mayChange ? `<input type="date" class="att-note" data-attdate="${a.id}" value="${esc(a.doc_date || "")}" aria-label="Date of ${esc(a.name)}">`
            : `<div class="small muted">${esc(niceDate(a.doc_date || userDay(a.added)))}</div>`) : ""}
          <div class="small muted">${sizeText(a.size)} · <a href="${attachUrl(a.id, true)}">Download</a>${mayChange ? ` · <a href="#" data-attdel="${a.id}" class="danger-link" title="Remove it">Remove</a>` : ""}</div>
        </div>`).join("")}</div>` : `<div class="empty">Nothing attached yet.${mayChange ? (tx ? " Add a photo of the receipt, or a PDF (an invoice, a statement)." : " Add a photo or a PDF.") : ""}</div>`);
    if (q("#ad_note", root)) q("#ad_note", root).oninput = e => { note = e.target.value; };
    if (q("#ad_date", root)) q("#ad_date", root).onchange = e => { when = e.target.value; };
    wirePickers("ad", root, async files => {
      const busy = q("#ad_busy", root);
      try {
        for (const [i, f] of files.entries()) {
          busy.textContent = `Sending ${files.length > 1 ? `${i + 1} of ${files.length}` : f.name}…`;
          list = (await uploadAttachment(tx ? tx.id : { account: acc.id }, f, { note, ...(acc ? { doc_date: when } : {}) })).attachments;
        }
        note = ""; if (tx) tx.attachments = list.length; draw();
      } catch (e) { busy.textContent = ""; dialogError(e); }
    });
    wireAttEdits(root, list);
    qa("[data-attdel]", root).forEach(b => b.onclick = async e => {
      e.preventDefault();
      const a = list.find(x => x.id == b.dataset.attdel);
      if (!confirm(`Remove ${a.name}?`)) return;
      try { list = (await api("DELETE", `/api/attachments/${a.id}`)).attachments; if (tx) tx.attachments = list.length; draw(); }
      catch (err) { dialogError(err); }
    });
  };
  const p = dialog(tx ? "Receipts and files" : `Papers: ${acc.name}`, "", [{ label: "Close" }]);
  draw();
  await p;
  if (done) done();
}

// ---------- Files: every receipt and paper, searchable ----------
const filesState = { q: "", account: "", from: "", to: "", sort: "date", dir: -1, envs: null };
// ---------- Tools (Package F part 1) ----------
// A home for standalone tools, picked up now and then, apart from the daily Accounts, Bills &
// Deposits, Budget and Reports. Each answers one question with math or data already here. The
// first is the Promotional Balances Tracker; the second the Loan Calculator (Tools round 1, part 2);
// then the Extra Payment Explorer and Refinance Break-Even (Tools round 2).
// Each tool has its own tab (Mike, 2026-12-11), in the order they arrived; only the one chosen is drawn.
const TOOL_TABS = [["promos", "Promotional Balances Tracker"], ["loan", "Loan Calculator"],
  ["extra", "Extra Payment Explorer"], ["refi", "Refinance Break-Even"]];
// door: the loan whose What if… opened the Explorer (#/tools/extra/e:<environment>:<loan>).
async function renderTools(sub, door) {
  const keys = TOOL_TABS.map(([k]) => k);
  if (!keys.includes(sub)) sub = areaStart("tools", keys);
  tabVisit("tools", sub);
  view().innerHTML = `<div class="pagehead"><h1>Tools</h1></div>
    ${tabStrip("tools", TOOL_TABS, sub, { label: "Tools", href: k => "#/tools/" + k })}
    <div class="tools-grid"><div class="card" id="${{ promos: "promo" }[sub] || sub}Tool"></div></div>`;
  if (sub === "loan") renderLoanTool();
  else if (OWN_LOAN_TOOLS[sub]) await renderOwnLoanTool(q(`#${sub}Tool`), sub, door);
  else await renderPromoTool();
}
// The Loan Calculator (Mike's rulings, 2026-12-11): a loan you don't have yet, worked out before you
// apply. The one calculator (the Accounts list's link opens it), on its engine (/api/loans/calculate):
// the payoff date and the payment schedule (from today, as the engine works it). Hypothetical only:
// nothing is loaded from an existing loan and nothing is saved; "Set up this loan…" starts a new loan
// account from the worked-out terms.
function renderLoanTool() {
  const box = q("#loanTool");
  if (!box) return;
  box.innerHTML = `<div class="head"><h2>Loan Calculator</h2>${canEdit() && !S.shareCtx ? `<button class="small" id="ltSetup" disabled>Set up this loan…</button>` : ""}</div>
    <p class="small muted" style="margin-top:0">Work out a loan before you apply: how its length or interest rate changes the payment, or what price a payment you can afford will buy. Nothing is saved.</p>
    <div class="form">
      <div class="wide" style="grid-column:1/-1">
        <label class="check"><input type="radio" name="lt_mode" value="payment" checked> I know the price: what would the payment be?</label>
        <label class="check"><input type="radio" name="lt_mode" value="amount"> I know the payment I can afford: what price can I pay?</label></div>
      <div id="ltPrice"><label for="ltPriceIn">Price or loan amount</label><input id="ltPriceIn" name="price" class="num" placeholder="0.00" inputmode="decimal"></div>
      <div id="ltPay" style="display:none"><label for="ltPayIn">Payment I can afford</label><input id="ltPayIn" name="payment" class="num" placeholder="0.00" inputmode="decimal"></div>
      <div><label for="ltDown">Down payment or trade-in</label><input id="ltDown" name="down" class="num" placeholder="0.00" inputmode="decimal"></div>
      <div><label for="ltApr">Interest rate (APR %)</label><input id="ltApr" name="apr" class="num" placeholder="6.5" inputmode="decimal"></div>
      <div><label for="ltYears">Years</label><input id="ltYears" name="years" class="num" value="5" inputmode="decimal"></div>
      <div><label for="ltPpy">Payments per year</label><select id="ltPpy" name="payments_per_year">${PPY.map(([v, l]) => `<option value="${v}" ${v === 12 ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      ${LOAN_FIRST_FIELD}
    </div>
    <div id="ltOut" style="margin-top:12px"><div class="notice">Fill in the amounts, the rate and the years.</div></div>
    <p class="small muted" style="margin-bottom:0">An estimate: sales tax, fees and insurance aren't included, and lenders round a little differently.</p>`;
  let last = null, timer;
  const mode = () => (qa("[name=lt_mode]", box).find(r => r.checked) || {}).value || "payment";
  const setup = q("#ltSetup", box);
  const refresh = () => {
    q("#ltPrice", box).style.display = mode() === "payment" ? "" : "none";
    q("#ltPay", box).style.display = mode() === "amount" ? "" : "none";
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const f = formData(box), m = mode(), out = q("#ltOut", box);
      const open = !!(q("#ltSched", out) && q("#ltSched", out).open);   // (the schedule stays open as figures change)
      if (!(m === "payment" ? f.price : f.payment) || !f.years) {
        last = null; if (setup) setup.disabled = true;
        out.innerHTML = `<div class="notice">Fill in the amounts, the rate and the years.</div>`;
        return;
      }
      try {
        const r = last = await GET("/api/loans/calculate?" + loanCalcQuery(f, m));
        if (setup) setup.disabled = !r.amount || r.never_ends;
        if (r.covered) { last = null; out.innerHTML = LOAN_COVERED_HTML(); return; }
        if (r.never_ends) { last = null; out.innerHTML = LOAN_NEVER_HTML; return; }
        out.innerHTML = `${loanCalcSummary(r, m)}
        ${loanSchedHtml(r.schedule)}`;
        if (open && q("#ltSched", out)) q("#ltSched", out).open = true;
      } catch (e) { last = null; if (setup) setup.disabled = true; out.innerHTML = `<div class="notice err">${esc(e.message)}</div>`; }
    }, 250);
  };
  // "Set up this loan…": a new loan account from the worked-out terms (with several environments in view,
  // asked where it goes first, as anything new is).
  if (setup) setup.onclick = async () => {
    if (!last || !last.amount) return;
    const r = last;
    await createIn(workingIn(), "New loan", () => editLoan(null, "", { original_amount: r.amount, apr: r.apr,
      payments_per_year: r.payments_per_year, num_payments: r.term, payment_mode: "calc" }));
  };
  toolKeep("loan", box, toolLoad("loan"));
  qa("input,select", box).forEach(el => { el.addEventListener("input", refresh); el.addEventListener("change", refresh); });
  refresh();
}
// The Promotional Balances Tracker (Mike's design): promotional balances on cards, typed and kept
// current by hand, each counted down to its end date with the monthly payment that clears it in
// time, grouped by account. It links to nothing but one read: a card section shows the likely
// non-promo amount from the card's last entered statement. It writes nothing anywhere else.
const PROMO_MIN = "Each payment is the minimum to consider for that promotion. What you pay the card is the promo total plus any non-promo balance due this month.";
// The save control beside each balance and on each section's Totals row: a floppy disk, named "Save".
const SAVE_ICON = `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/></svg>`;
// Copy a figure (Mike's request, 2026-12-08; trimmed 2026-12-09 to the numbers actually paid, per card:
// each section's monthly payment total and a statement's suggested payment): a copy icon puts the amount
// on the clipboard as a plain number (2610.00: two decimals, no currency symbol, no separators), ready
// to paste into a bank or a spreadsheet. The icon shows a check for a moment; nothing else happens,
// and a copy the browser refuses fails quietly.
const COPY_ICON = `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const CHECK_ICON = `<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;
const plainAmount = cents => ((cents || 0) / 100).toFixed(2);
const copyBtn = (cents, what) => `<button type="button" class="iconbtn promo-copy" data-copy="${plainAmount(cents)}" data-copywhat="${what || ""}" title="${esc(tr("Copy amount"))}" aria-label="${esc(tr("Copy amount"))}">${COPY_ICON}</button>`;
// The same for one field of a details-only card: its value as a form wants it. what: the button's name.
const copyFieldBtn = (text, what) => `<button type="button" class="iconbtn field-copy" data-copy="${esc(text)}" title="${esc(tr(what))}" aria-label="${esc(tr(what))}">${COPY_ICON}</button>`;
// The clipboard: the browser's own, else the older copy command; resolves to how it went.
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext !== false) { await navigator.clipboard.writeText(text); return "clipboard"; }
  } catch (e) { /* refused: try the older way */ }
  try {
    const t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok ? "fallback" : "failed";
  } catch (e) { return "failed"; }
}
document.addEventListener("click", async e => {
  const b = e.target.closest && e.target.closest("[data-copy]");
  if (!b) return;
  e.preventDefault();
  const how = await copyText(b.dataset.copy);
  b.dataset.copied = how;   // (how it went, for the screen check)
  if (how === "failed") return;
  b.innerHTML = CHECK_ICON; b.classList.add("copied"); b.title = tr("Copied");
  clearTimeout(b._t);
  b._t = setTimeout(() => { b.innerHTML = COPY_ICON; b.classList.remove("copied"); b.title = b.getAttribute("aria-label"); }, 1200);   // (its own name again)
});
function promoLeft(p) {
  // (urgent: carried by its words, in normal weight like everything else in the row)
  if (p.urgent) return `<span class="promo-urgent">${esc(tr(p.days < 0 ? "Promotion ended: pay the remaining balance now" : "Under a month left: pay the remaining balance now"))}</span>
    <div class="small">${esc(tr("before interest charges kick in"))}</div>`;
  return `${p.months} ${esc(tr(p.months === 1 ? "month" : "months"))}`;
}
// ---------- the inline balance (Package F part 1 refinement) ----------
// Each promotion's balance is typed where it sits. A typed value stays in its box, unsaved, until
// Enter or its save icon saves it (or Escape puts the saved one back): clicking or tabbing away keeps
// it. Every figure keeps running from the SAVED balance until then. The icon is highlighted while the
// box differs from the saved balance; the section's Totals row icon while any of its rows does, and
// it saves that section's changed rows. Saving the same balance still saves (it says it was checked
// today). An empty box is never saved: it goes back. Zero removes the promotion, once confirmed.
const PROMO_PENDING = new Map();   // promotion id -> what's typed in its box, not saved yet
// What a typed value is, against the saved balance (cents): empty or not an amount (put the saved one
// back), zero (asks, then removes), or an amount to save.
function promoTyped(typed) {
  const s = String(typed == null ? "" : typed).trim();
  const v = s === "" ? NaN : parseAmount(s);
  if (!(v >= 0) || !isFinite(v)) return { kind: "revert" };
  const cents = amountCents(s);
  return cents === 0 ? { kind: "zero" } : { kind: "save", cents };
}
const promoDirty = (saved, typed) => { const t = promoTyped(typed); return !(t.kind === "save" && t.cents === saved); };
// A section's save: its changed rows only (an unchanged row isn't pending), each like its own save.
function promoSectionPlan(rows) {
  const plan = { save: [], zero: [], revert: [] };
  for (const r of rows) {
    if (!promoDirty(r.saved, r.typed)) continue;
    const t = promoTyped(r.typed);
    if (t.kind === "save") plan.save.push({ id: r.id, cents: t.cents });
    else plan[t.kind].push(r.id);
  }
  return plan;
}
// ---------- end of the inline balance rules
// The tracker is environment neutral (Mike's ruling, 2026-12-09: "Tools like this should be environment
// neutral") and follows the environment bar (2026-12-10): it shows, merged, the promotions living in what's
// in view (its environments, read only where the person only views; cards shared with them while the
// share is in view); a section from elsewhere is named with where it lives. Each promotion is
// changed in its own environment (/api/tracker/...). Keys are "<environment>:<id>".
const promoWhere = s => s.shared_by ? tr(`shared by ${s.shared_by}`) : envNameOf(s.env_id, s.env_name);
function envNameOf(env, fallback) {
  const e = ((S.me && S.me.envs) || []).find(x => x.id === env);
  return e ? envLabel(e, S.me.user.id, typeof LANG === "string" ? LANG : "en") : (fallback || "");
}
const promoSuffix = s => (s.shared_by || s.env_id !== S.env) ? ` (${promoWhere(s)})` : "";
const tpath = p => `/api/tracker/promos/${p.env_id}/${p.id}`;
async function renderPromoTool(focusKey) {
  const box = q("#promoTool");
  if (!box) return;
  // (only the promotions living in what the environment bar has in view: Mike's ruling, 2026-12-10)
  const turn = box._turn = (box._turn || 0) + 1;
  const d = await GET("/api/tracker?envs=" + (barShareOnly() ? "-" : scopeEnvs().join(",")));
  if (!box.isConnected || turn !== box._turn) return;   // (another page, or a newer drawing, took its place)
  const all = d.sections.flatMap(s => s.promos.map(p => Object.assign(p, { _sec: s })));
  for (const k of [...PROMO_PENDING.keys()]) if (!all.some(p => p.key === k)) PROMO_PENDING.delete(k);
  const canAdd = d.cards.length > 0 || d.envs.length > 0;
  const balCell = (p, cur, edit) => {
    if (!edit) return `${fmt(p.balance, true, cur)}<div class="small muted">${esc(tr("updated"))} ${niceDate(p.balance_date)}</div>`;
    const typed = PROMO_PENDING.has(p.key) ? PROMO_PENDING.get(p.key) : dollars(p.balance);
    return `<span class="promo-inline"><input class="num promo-bal" data-pbal="${p.key}" data-saved="${p.balance}" inputmode="decimal" value="${esc(typed)}"
        aria-label="${esc(tr("Balance"))}: ${esc(p.name)}"><button type="button" class="iconbtn promo-save${promoDirty(p.balance, typed) ? " dirty" : ""}" data-psave="${p.key}"
        title="${esc(tr("Save"))}" aria-label="${esc(tr("Save"))}">${SAVE_ICON}</button></span><div class="small muted">${esc(tr("updated"))} ${niceDate(p.balance_date)}</div>`;
  };
  const sec = s => {
    const cur = s.currency, edit = s.writable;
    const dirty = s.promos.some(p => PROMO_PENDING.has(p.key) && promoDirty(p.balance, PROMO_PENDING.get(p.key)));
    const away = promoSuffix(s) ? `<span class="small muted promo-where">${esc(promoSuffix(s).trim())}</span>` : "";
    return `<div class="promo-sec" data-psec="${s.key}" data-penv="${s.env_id}"><div class="promo-sechead"><h3>${s.account_id ? `<span translate="no">${esc(s.name)}</span> <span class="pill plain">${esc(tr("card"))}</span>`
        : `<span translate="no">${esc(s.name)}</span>`} ${away}</h3>
      ${edit ? `${s.account_id ? "" : `<button class="small" data-prename="${s.key}">Rename</button>`}<button class="small" data-paddsec="${s.key}">Add promotion</button>` : ""}</div>
      <div class="promo-scroll"><table class="promo-table"><tr><th>Promotion</th><th class="num">Balance</th><th>Ends</th><th>Time left</th><th class="num">Monthly payment</th>${edit ? "<th></th>" : ""}</tr>
      ${s.promos.map((p, i) => `<tr class="promo-row${i % 2 ? " band" : ""}" data-promo="${p.key}" data-psec="${s.key}"><td translate="no">${esc(p.name)}</td>
        <td class="num">${balCell(p, cur, edit)}</td>
        <td>${niceDate(p.end_date)}</td><td>${promoLeft(p)}</td><td class="num">${fmt(p.payment, true, cur)}</td>
        ${edit ? `<td class="num promo-acts"><button class="small" data-pedit="${p.key}">Edit</button><button class="small danger trash" data-pdel="${p.key}" title="${esc(tr("Delete this promotion"))}" aria-label="${esc(tr("Delete this promotion"))}">${TRASH_ICON}</button></td>` : ""}</tr>`).join("")}
      <tr class="promo-totals"><td>${esc(tr("Totals"))}</td><td class="num"><span class="promo-inline"><span class="promo-sum">${fmt(s.promo_balance, true, cur)}</span>${edit
          ? `<button type="button" class="iconbtn promo-save${dirty ? " dirty" : ""}" data-psavesec="${s.key}" title="${esc(tr("Save"))}" aria-label="${esc(tr("Save"))}">${SAVE_ICON}</button>` : ""}</span></td>
        <td></td><td></td>${edit
          // (its copy icon in the next cell, so the total stays aligned under the payments)
          ? `<td class="num"><span class="promo-sum">${fmt(s.promo_total, true, cur)}</span></td><td class="promo-copycell">${copyBtn(s.promo_total, "payment")}</td>`
          : `<td class="num"><span class="promo-inline"><span class="promo-sum">${fmt(s.promo_total, true, cur)}</span>${copyBtn(s.promo_total, "payment")}</span></td>`}</tr></table></div>
      ${s.likely_non_promo != null ? `<div class="promo-stmt"><div><span>${esc(tr("Likely non-promo amount"))}</span> <b>${fmt(s.likely_non_promo, true, cur)}</b>
          <div class="small muted">${esc(tr("the statement of"))} ${niceDate(s.statement_date)} (${fmt(s.statement_balance, true, cur)}) ${esc(tr("less these promo balances"))}: ${esc(tr("likely to need paying in full this month to avoid interest"))}</div></div>
        <div class="promo-suggest"><span>${esc(tr("Suggested payment for this card"))}</span> <b>${fmt(s.suggested_payment, true, cur)}</b>${copyBtn(s.suggested_payment, "suggested")}
          <div class="small muted">${esc(tr("the promo total plus the likely non-promo amount"))}</div></div>
        ${s.promos_exceed_statement ? `<div class="small muted promo-note" style="flex-basis:100%">${esc(tr("The promotions add up to more than this statement's balance, so the likely non-promo amount is counted as zero."))}</div>` : ""}</div>`
      // (finding 62: a statement over a month old is shown, but nothing is worked out from it)
      : s.statement_stale ? `<div class="promo-stmt"><div><span>${esc(tr("Latest statement"))}</span> <b>${fmt(s.statement_balance, true, cur)}</b>
          <div class="small muted">${niceDate(s.statement_date)}: ${esc(tr("this statement is over a month old, so no payment is suggested from it. Enter the card's newest statement to see one."))}</div></div></div>` : ""}</div>`;
  };
  // The grand total sums what's shown, in each environment's main currency; it never adds two
  // currencies together: environments kept in different ones get a total each.
  const grand = (d.grand.length ? d.grand : [{ currency: homeCur(), total: 0, approximate: false }])
    .map(g => `<b class="promo-grandfig">${g.approximate ? "≈ " : ""}${fmt(g.total, true, g.currency)}</b>`).join(`<span class="muted"> · </span>`);
  box.innerHTML = `<div class="head"><h2>Promotional Balances Tracker</h2>${canAdd ? `<button class="small primary" id="promoAdd">Add promotion</button>` : ""}</div>
    <p class="small muted" style="margin-top:0">Promotional balances on your cards, each counted down to the day its promotion ends. Type each balance and keep it current, like an asset's value: the monthly payment is worked out from it and the end date, and grows if a month is missed.</p>
    <div class="promo-grand"><span>${esc(tr("Promo payments this month"))}</span> ${grand}
      ${d.left_out.length ? `<div class="small muted">${esc(tr("Left out (no rough rate)"))}: ${d.left_out.join(", ")}</div>` : ""}</div>
    <p class="small">${esc(tr(PROMO_MIN))}</p>
    ${d.sections.length ? d.sections.map(sec).join("") : `<div class="empty">No promotions yet. Add one to see what to pay each month to clear it before its promotion ends.</div>`}`;
  const again = k => renderPromoTool(k);
  const byKey = k => all.find(x => x.key === k), secByKey = k => d.sections.find(x => x.key === k);
  if (focusKey != null) { const f = q(`[data-pbal="${focusKey}"]`, box); if (f) { f.focus(); f.select(); } }
  if (q("#promoAdd")) q("#promoAdd").onclick = () => promoDialog(d, null, again);
  qa("[data-paddsec]", box).forEach(b => b.onclick = () => promoDialog(d, null, again, "s:" + b.dataset.paddsec));
  qa("[data-pedit]", box).forEach(b => b.onclick = () => promoDialog(d, byKey(b.dataset.pedit), again));
  qa("[data-pdel]", box).forEach(b => b.onclick = async () => {
    if (!(await confirmBox(tr("Delete this promotion? Only the tracker changes: no account, entry or schedule is touched.")))) return;
    try { await api("DELETE", tpath(byKey(b.dataset.pdel))); PROMO_PENDING.delete(b.dataset.pdel); toast(tr("Promotion deleted")); again(); } catch (e) { toast(e.message, true); }
  });
  qa("[data-prename]", box).forEach(b => b.onclick = () => {
    const s = secByKey(b.dataset.prename);
    dialog(tr("Rename section"), `<div class="form"><div class="wide"><label class="req">Name</label><input name="name" value="${esc(s.name)}" translate="no"></div></div>`,
      [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async root => {
        await api("PUT", `/api/tracker/sections/${s.env_id}/${s.id}`, { name: formData(root).name }); toast(tr("Saved")); again();
      } }]);
  });
  // The highlights: a row's icon while its box differs from its saved balance; a section's Totals icon
  // while any of its rows does. Nothing else moves until a save.
  const lights = () => {
    for (const s of d.sections) {
      if (!s.writable) continue;
      let any = false;
      for (const p of s.promos) {
        const inp = q(`[data-pbal="${p.key}"]`, box), dirty = promoDirty(p.balance, inp.value);
        q(`[data-psave="${p.key}"]`, box).classList.toggle("dirty", dirty);
        any = any || dirty;
      }
      q(`[data-psavesec="${s.key}"]`, box).classList.toggle("dirty", any);
    }
  };
  const revert = p => { PROMO_PENDING.delete(p.key); q(`[data-pbal="${p.key}"]`, box).value = dollars(p.balance); };
  const removeAsk = p => confirmBox(tr(`The balance of ${p.name} is zero. Saving it removes this promotion from the tracker. Remove it?`));
  const removeZero = async p => {
    if (!(await removeAsk(p))) { revert(p); return false; }
    await api("PUT", tpath(p), { balance: "0", remove: true });
    PROMO_PENDING.delete(p.key); toast(tr(`${p.name} removed`));
    return true;
  };
  const saveRow = async (p, next) => {
    const t = promoTyped(q(`[data-pbal="${p.key}"]`, box).value);
    try {
      if (t.kind === "revert") { revert(p); lights(); return; }
      if (t.kind === "zero") { await removeZero(p); return again(); }
      await api("PUT", tpath(p), { balance: (t.cents / 100).toFixed(2) });
      PROMO_PENDING.delete(p.key);
      again(next);
    } catch (e) { toast(e.message, true); }
  };
  const saveSection = async s => {
    const plan = promoSectionPlan(s.promos.map(p => ({ id: p.key, saved: p.balance, typed: q(`[data-pbal="${p.key}"]`, box).value })));
    try {
      plan.revert.forEach(k => revert(byKey(k)));
      for (const r of plan.save) { await api("PUT", tpath(byKey(r.id)), { balance: (r.cents / 100).toFixed(2) }); PROMO_PENDING.delete(r.id); }
      for (const k of plan.zero) await removeZero(byKey(k));   // (each its own confirmation; declining undoes nothing saved)
      if (plan.save.length) toast(tr(plan.save.length === 1 ? "1 balance saved" : `${plan.save.length} balances saved`));
    } catch (e) { toast(e.message, true); }
    again();
  };
  box.oninput = e => {
    const inp = e.target.closest && e.target.closest("[data-pbal]");
    if (!inp) return;
    const p = byKey(inp.dataset.pbal);
    if (promoDirty(p.balance, inp.value)) PROMO_PENDING.set(p.key, inp.value); else PROMO_PENDING.delete(p.key);
    lights();
  };
  box.onkeydown = e => {
    const inp = e.target.closest && e.target.closest("[data-pbal]");
    if (!inp) return;
    const p = byKey(inp.dataset.pbal);
    if (e.key === "Enter") {
      e.preventDefault();
      const edits = all.filter(x => x._sec.writable), i = edits.indexOf(p), nxt = edits[i + 1];   // (then on to the next balance)
      saveRow(p, nxt ? nxt.key : undefined);
    } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); revert(p); lights(); }
  };
  box.onclick = e => {
    const rb = e.target.closest && e.target.closest("[data-psave]");
    if (rb) { saveRow(byKey(rb.dataset.psave)); return; }
    const sb = e.target.closest && e.target.closest("[data-psavesec]");
    if (sb) saveSection(secByKey(sb.dataset.psavesec));
  };
}
// Where a promotion goes: a section (wherever it lives), a card (filed with the card, at its home: one the
// person can write to, their own or shared with them with edit access), or a new typed name in the
// environment chosen beside it. Values: "s:<env>:<id>", "c:<env>:<id>", "new".
function promoWhereOptions(d, cur) {
  const pointed = new Set(d.sections.filter(s => s.account_id).map(s => `${s.env_id}:${s.account_id}`));
  const secs = d.sections.filter(s => s.writable).map(s => `<option value="s:${s.key}" ${cur === "s:" + s.key ? "selected" : ""} translate="no">${esc(s.name + promoSuffix(s))}</option>`).join("");
  const cards = d.cards.filter(c => !pointed.has(`${c.env_id}:${c.id}`)).map(c => `<option value="c:${c.env_id}:${c.id}" ${cur === `c:${c.env_id}:${c.id}` ? "selected" : ""} translate="no">${esc(c.name + promoSuffix(c))}</option>`).join("");
  return `${secs ? `<optgroup label="${esc(tr("Sections"))}">${secs}</optgroup>` : ""}${cards ? `<optgroup label="${esc(tr("Cards"))}">${cards}</optgroup>` : ""}
    ${d.envs.length ? `<option value="new" ${cur === "new" ? "selected" : ""}>${esc(tr("A new account name…"))}</option>` : ""}`;
}
function promoWhereBody(where) {
  const v = String(where || "");
  if (v === "new") return null;
  const [kind, env, id] = v.split(":");
  if (kind === "c") return { env_id: +env, account_id: +id };
  if (kind === "s") return { env_id: +env, section_id: +id };
  return {};
}
// Finding 80: more than 12 months left (the settled count: days to the end date / 30, rounded down) is
// saved only once confirmed, naming the end date and the months; the server refuses it otherwise. Asked
// when the end date is entered or changed, never for a balance or a name alone (audit card 29).
function promoMonthsLeft(end) {
  const [y, m, d] = String(end || "").split("-").map(Number), [ty, tm, td] = todayISO().split("-").map(Number);
  if (!y) return 0;
  return Math.max(0, Math.floor(Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000) / 30));
}
// (its own small dialog, so it can ask over the promotion's form without closing it)
function askLongPromo(months, end) {
  return new Promise(resolve => {
    let a = document.getElementById("dlgAsk");
    if (!a) { a = document.createElement("dialog"); a.id = "dlgAsk"; a.className = "ask"; document.body.appendChild(a); }
    a.innerHTML = `<div class="dhead"><span>${esc(tr("A long promotion"))}</span></div>
      <div class="dbody" id="longPromoText">This promotion has ${months} months left, ending ${esc(niceDate(end))}. Is that right?</div>
      <div class="dfoot"><button type="button" data-pick="no">${esc(tr("Cancel"))}</button>
        <button type="button" class="primary" data-pick="yes">${esc(tr("Confirm"))}</button></div>`;
    let done = false;
    const finish = v => { if (done) return; done = true; a.close(); resolve(v); };
    qa("[data-pick]", a).forEach(b => b.onclick = () => finish(b.dataset.pick === "yes"));
    a.oncancel = e => { e.preventDefault(); finish(false); };
    a.onclose = () => finish(false);
    a.showModal();
    q("button.primary", a).focus();
  });
}
// The body to save, confirmed when it needs to be; null when the person said no.
async function promoConfirmed(body, end) {
  const months = promoMonthsLeft(end);
  if (months <= 12) return body;
  return (await askLongPromo(months, end)) ? Object.assign(body, { confirmed: true }) : null;
}
// Add (preset: a section's own Add promotion, its section filled in) or edit a promotion. Saving a zero
// balance here asks too, once the form is closed: yes removes it, no leaves it as it was.
async function promoDialog(d, p, done, preset) {
  const own = p ? p._sec : null;
  const cur = p ? "s:" + own.key : (preset || (d.sections.some(s => s.writable) ? "s:" + d.sections.find(s => s.writable).key
    : (d.cards.length ? `c:${d.cards[0].env_id}:${d.cards[0].id}` : "new")));
  // Which environment a typed-name promotion lives in: asked for a new one, and for one already typed in.
  const envChoice = d.envs.length > 1;
  const envNow = p ? p.env_id : (d.envs.some(e => e.id === S.env) ? S.env : (d.envs[0] || {}).id);
  const envSel = `<select name="env" translate="no">${d.envs.map(e => `<option value="${e.id}" ${e.id === envNow ? "selected" : ""}>${esc(envNameOf(e.id, e.name))}</option>`).join("")}</select>`;
  const typedOwn = p && !own.account_id;
  const r = await dialog(p ? tr("Edit promotion") : tr("Add promotion"), `<div class="form">
      <div class="wide"><label class="req">Promotion</label><input name="name" value="${esc(p ? p.name : "")}" placeholder="${esc(tr("the purchase, or the promotion"))}" translate="no"></div>
      <div><label class="req">Current balance</label><input name="balance" class="num" inputmode="decimal" placeholder="0.00" value="${p ? dollars(p.balance) : ""}"></div>
      <div><label class="req">Promotion ends</label><input type="date" name="end_date" value="${p ? p.end_date : ""}"></div>
      <div class="wide"><label class="req">Account</label><select name="where">${promoWhereOptions(d, cur)}</select></div>
      <div class="wide" id="promoNewSec" ${cur === "new" ? "" : "hidden"}><label class="req">Account name</label><input name="section_name" translate="no" placeholder="${esc(tr("the card, as you call it"))}"></div>
      ${envChoice ? `<div class="wide" id="promoEnv" data-own="${typedOwn ? "s:" + own.key : ""}" ${cur === "new" || typedOwn ? "" : "hidden"}><label>${esc(tr("Environment"))}</label>${envSel}
        <div class="small muted">${esc(tr("Where a promotion under a typed name lives: whoever can edit that environment sees it."))}</div></div>` : ""}</div>
    <p class="small muted">${esc(tr("Typed by you and kept current by hand: changing the balance marks it updated today. Nothing here touches your accounts or registers."))}</p>`,
    [{ label: "Cancel" }, { label: p ? "Save" : "Add promotion", cls: "primary", action: async root => {
      const f = formData(root);
      const body = { name: f.name, balance: f.balance, end_date: f.end_date };
      const w = promoWhereBody(f.where);
      const chosenEnv = envChoice ? +f.env : envNow;
      if (w === null && !String(f.section_name || "").trim()) { const e = new Error(tr("Enter the account's name")); e.field = "section_name"; throw e; }
      if (p && p.balance === (amountCents(f.balance) || 0)) delete body.balance;   // (unchanged: its date stays)
      if (p && promoTyped(f.balance).kind === "zero") return { zero: true, body };
      // (a past end date is the server's to refuse, with its message; a far one is asked about here)
      if (f.end_date && f.end_date >= todayISO() && !(p && f.end_date === p.end_date) && !(await promoConfirmed(body, f.end_date))) return false;
      // Where it ends up, and what to call that place in the confirmation.
      const target = w === null ? { env_id: chosenEnv } : w;
      const card = w && w.account_id ? d.cards.find(c => c.env_id === w.env_id && c.id === w.account_id) : null;
      const sect = w && w.section_id ? d.sections.find(s => s.env_id === w.env_id && s.id === w.section_id) : null;
      const placeName = card || sect;
      const elsewhere = (placeName && (placeName.shared_by || placeName.env_id !== S.env)) || (w === null && chosenEnv !== S.env);
      const whereText = () => card ? `${card.name} in ${card.shared_by ? card.env_name : envNameOf(card.env_id, card.env_name)}`
        : sect ? `${sect.name} in ${sect.shared_by ? sect.env_name : envNameOf(sect.env_id, sect.env_name)}`
        : `${f.section_name} in ${envNameOf(chosenEnv, (d.envs.find(e => e.id === chosenEnv) || {}).name)}`;
      if (!p) {
        const b2 = Object.assign(body, { env_id: target.env_id });
        if (w === null) b2.section_name = f.section_name; else if (w.account_id) b2.account_id = w.account_id; else b2.section_id = w.section_id;
        await api("POST", "/api/tracker/promos", b2);
        toast(elsewhere ? tr(`Promotion added to ${whereText()}`) : tr("Promotion added")); done(); return;
      }
      // Editing. Its other changes are saved where it lives; then, when its place is in another
      // environment, it moves there (the copy there made before this one goes).
      const moveTo = w === null ? (chosenEnv !== p.env_id ? { to_env: chosenEnv } : null)
        : (w.env_id !== p.env_id ? Object.assign({ to_env: w.env_id }, w.account_id ? { account_id: w.account_id } : { section_id: w.section_id }) : null);
      const typedMove = typedOwn && f.where === cur && envChoice && chosenEnv !== p.env_id;
      if (!moveTo && !typedMove) {
        if (w === null) body.section_name = f.section_name;
        else if (f.where !== cur) Object.assign(body, w.account_id ? { account_id: w.account_id } : { section_id: w.section_id });
        await api("PUT", tpath(p), body);
        toast(tr("Saved")); done(); return;
      }
      if (w === null) body.section_name = f.section_name;   // (a new typed name: here first, then moved under that name)
      await api("PUT", tpath(p), body);
      await api("POST", `${tpath(p)}/move`, typedMove ? { to_env: chosenEnv } : moveTo);
      PROMO_PENDING.delete(p.key);
      const named = w === null ? f.section_name : own.name;
      toast(tr(`Promotion moved to ${typedMove || w === null ? `${named} in ${envNameOf(chosenEnv, "")}` : whereText()}`)); done();
    } }]);
  if (r && r.zero) {
    // (the form's own closing finishes first: its close event would otherwise answer the question)
    await new Promise(res => setTimeout(res, 60));
    if (await confirmBox(tr(`The balance of ${p.name} is zero. Saving it removes this promotion from the tracker. Remove it?`))) {
      try { await api("PUT", tpath(p), Object.assign({}, r.body, { balance: "0", remove: true })); PROMO_PENDING.delete(p.key); toast(tr(`${p.name} removed`)); }
      catch (e) { toast(e.message, true); }
    } else toast(tr("Nothing saved: the balance stays as it was"));
    done();
  }
}
// (the dialogs' "a new account name" box shows only when that's chosen)
document.addEventListener("change", e => {
  if (e.target && e.target.name === "where" && q("#promoNewSec")) q("#promoNewSec").hidden = e.target.value !== "new";
  // (and the environment of a typed-name promotion: a new name, or the one it already has)
  if (e.target && e.target.name === "where" && q("#promoEnv"))
    q("#promoEnv").hidden = !(e.target.value === "new" || e.target.value === q("#promoEnv").dataset.own);
});
// ---------- end of Tools

async function renderFiles() {
  const on = drawing("files");
  const st = filesState;
  const qs = new URLSearchParams();
  // Which environments' files: any of yours together, ticked in a list (this one until you
  // choose). One always stays ticked; any one alone works, this one or another.
  // (searching covers what the environment bar shows: its environments, and only those)
  const envs = ((S.me && S.me.envs) || []).filter(e => barEnvs().includes(e.id) || e.id === S.env);
  let pick = envs.filter(e => (st.envs || barEnvs()).includes(e.id)).map(e => e.id);
  if (!pick.length) pick = [S.env];
  const one = pick.length === 1, every = envs.length > 1 && pick.length === envs.length;
  if (st.q) qs.set("q", st.q); if (st.account && one) qs.set("account", st.account);
  if (st.from) qs.set("from", st.from); if (st.to) qs.set("to", st.to);
  const parts = await Promise.all(pick.map(e => api("GET", "/api/attachments?" + qs.toString(), undefined, { env_id: e })
    .then(x => ({ e, x })).catch(() => ({ e, x: { files: [], accounts: [] } }))));
  if (!on()) return;
  const nameOf = e => (envs.find(x => x.id === e) || {}).name || "";
  const r = { files: parts.flatMap(({ e, x }) => x.files.map(f => Object.assign(f, { env_id: e, env_name: nameOf(e) }))),
    accounts: one ? parts[0].x.accounts : [] };
  const key = { date: a => a.date || "", account: a => (a.account_name || "").toLowerCase(), name: a => (a.note || a.name).toLowerCase(),
    amount: a => a.amount == null ? -Infinity : Math.abs(a.amount) }[st.sort];
  const rows = r.files.slice().sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : b.id - a.id) * st.dir);
  const mayChange = canEdit();
  const here = f => f.env_id === S.env;   // (notes change in the environment you're in)
  const y = new Date().getFullYear();
  const periods = [["", "", "Any time"], [`${y}-01-01`, `${y}-12-31`, "This year"], [`${y - 1}-01-01`, `${y - 1}-12-31`, "Last year"],
    [isoDaysAgo(30), "", "Last 30 days"], [isoDaysAgo(90), "", "Last 90 days"]];
  const th = (k, l, cls) => `<th class="${cls || ""} sortable" data-sort="${k}" title="Sort">${l}${st.sort === k ? (st.dir < 0 ? " ▾" : " ▴") : ""}</th>`;
  view().innerHTML = `<div class="pagehead"><h1>Files</h1></div>
    <p class="small muted" style="margin-top:-6px">Every receipt and paper kept in ${every ? esc(tr("all your environments")) : esc(pick.map(nameOf).join(" + "))}: with entries, and with accounts (choose <b>Papers</b> on an account's page).</p>
    <div class="toolbar files-filter">
      ${clearFiltersButton("f_clear", !!(st.q || st.account || st.from || st.to))}<input id="f_q" type="search" placeholder="Search notes, keywords, payees, file names…" value="${esc(st.q)}" style="min-width:260px">
      ${envs.length > 1 ? `<details class="envpick filespick" id="f_env"><summary class="btn small" title="Whose files: tick one environment or several">🗂 ${every ? "All my environments"
        : (one ? `${esc(nameOf(pick[0]))}${pick[0] === S.env ? " (here)" : ""}` : esc(pick.map(nameOf).join(" + ")))} ▾</summary>
        <div class="envpick-menu">${envs.map(e => `<label class="check"><input type="checkbox" data-fenv="${e.id}" ${pick.includes(e.id) ? "checked" : ""}
          ${one && pick[0] === e.id ? 'disabled title="One environment always stays ticked"' : ""}> <span translate="no">${esc(e.name)}</span>${e.id === S.env ? ' <span class="small muted">(here)</span>' : ""}</label>`).join("")}
        <div class="small" style="margin-top:6px"><a href="#" id="f_envall">All</a></div></div></details>` : ""}
      <select id="f_acct" ${one ? "" : "hidden"}><option value="">All accounts</option>${r.accounts.map(a => `<option value="${a.id}" ${String(a.id) === String(st.account) ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>
      <select id="f_period" aria-label="Time period">${periods.map(([f, t, l]) => `<option data-f="${f}" data-t="${t}" ${f === st.from && t === st.to ? "selected" : ""}>${l}</option>`).join("")}
        ${periods.some(([f, t]) => f === st.from && t === st.to) ? "" : `<option selected>Between these dates</option>`}</select>
      <label class="small">From <input type="date" id="f_from" value="${esc(st.from)}"></label>
      <label class="small">To <input type="date" id="f_to" value="${esc(st.to)}"></label>
    </div>
    <div class="card flush"><table class="files-table">
      <tr><th></th>${th("date", "Date")}${th("name", "File and note")}${th("account", "Account")}<th>Entry</th>${th("amount", "Amount", "num")}<th></th></tr>
      ${rows.map(a => `<tr>
        <td class="files-thumb">${attThumb(a)}</td>
        <td class="small" style="white-space:nowrap">${esc(niceDate(a.date))}</td>
        <td><div class="small att-name" title="${esc(a.name)}">${esc(a.name)}</div>
          ${mayChange && here(a) ? `<input class="att-note" data-attnote="${a.id}" value="${esc(a.note || "")}" maxlength="500" placeholder="Add a note or keywords" aria-label="Note for ${esc(a.name)}">` : `<div class="small">${esc(a.note || "")}</div>`}</td>
        <td class="small"><a href="#/accounts/${a.account_id}"${here(a) ? "" : ` data-goenv="${a.env_id}" data-goacct="${a.account_id}"`}>${esc(a.account_name)}</a>${!one || !here(a) ? `<div class="muted" translate="no">${esc(a.env_name)}</div>` : ""}</td>
        <td class="small">${a.transaction_id ? `${esc(a.payee || "")}${a.category_name ? `<div class="muted">${esc(a.category_name)}</div>` : ""}` : `<span class="muted">Kept with the account</span>`}</td>
        <td class="num small">${a.amount == null ? "" : fmt(a.amount, true)}</td>
        <td class="small" style="white-space:nowrap"><a href="${attachUrl(a.id, false, here(a) ? null : a.env_id)}" target="_blank" rel="noopener">Open</a> · <a href="${attachUrl(a.id, true, here(a) ? null : a.env_id)}">Download</a></td>
      </tr>`).join("")}
    </table>${rows.length ? "" : `<div class="empty">${st.q || st.account || st.from || st.to ? "Nothing matches." : "No files yet. Attach a receipt to an entry (Receipts), or keep papers with an account (Papers)."}</div>`}</div>
    <p class="small muted">${rows.length} file${rows.length === 1 ? "" : "s"}${rows.length >= 500 ? " (the newest 500: narrow the search to see others)" : ""}. Each word you type must appear in the note, the file name, the entry or the account.</p>`;
  const again = () => renderFiles();
  let t = null;
  q("#f_q").oninput = e => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); again().then(() => { const i = q("#f_q"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); };
  q("#f_acct").onchange = e => { st.account = e.target.value; again(); };
  if (S.filesPickOpen) { S.filesPickOpen = false; if (q("#f_env")) q("#f_env").open = true; }
  const setEnvs = list => { st.envs = list; st.account = ""; S.filesPickOpen = true; again(); };
  qa("[data-fenv]").forEach(c => c.onchange = () => {
    const list = qa("[data-fenv]").filter(x => x.checked).map(x => +x.dataset.fenv);
    if (!list.length) { c.checked = true; return; }   // (one always stays ticked)
    setEnvs(list);
  });
  if (q("#f_envall")) q("#f_envall").onclick = e => { e.preventDefault(); setEnvs(envs.map(x => x.id)); };
  q("#f_period").onchange = e => { const o = e.target.selectedOptions[0]; if (o.dataset.f === undefined) return; st.from = o.dataset.f; st.to = o.dataset.t; again(); };
  q("#f_from").onchange = e => { st.from = e.target.value; again(); };
  q("#f_to").onchange = e => { st.to = e.target.value; again(); };
  wireClearFilters(q("#f_q"), q("#f_clear"), () => !!(q("#f_q").value.trim() || st.q || st.account || st.from || st.to),
    () => { clearTimeout(t); Object.assign(st, { q: "", account: "", from: "", to: "" }); again(); });
  qa("[data-sort]").forEach(h => h.onclick = () => { if (st.sort === h.dataset.sort) st.dir = -st.dir; else { st.sort = h.dataset.sort; st.dir = h.dataset.sort === "date" || h.dataset.sort === "amount" ? -1 : 1; } again(); });
  wireAttEdits(view(), r.files.filter(here));
  qa("[data-goenv]", view()).forEach(a => a.onclick = async e => {   // (an account in another environment: open it there)
    e.preventDefault(); await goEnv(+a.dataset.goenv); location.hash = "#/accounts/" + a.dataset.goacct; render();
  });
}
function isoDaysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function envName() { return ((S.me && S.me.envs || []).find(e => e.id === S.env) || {}).name || "this environment"; }

// A paycheck with its paystub, picked in the register: shown in the entry line like any
// entry (viewing), with its paystub one click away and its receipts (a PDF of the pay slip).
function paystubEntryView(acc, g, openStub, back, close) {
  const el = q("#entry"); if (!el) { openStub(); return; }
  const top = g[0], net = g.reduce((s, t) => s + t.amount, 0);
  const gross = g.filter(p => p.amount > 0).reduce((s, p) => s + p.amount, 0);
  const files = g.reduce((s, t) => s + (t.attachments || 0), 0);
  el.classList.add("viewing");
  el.innerHTML = `<div class="kind"><span class="small muted" style="align-self:center">Viewing a paycheck with its paystub</span></div>
    <div class="row"><div><label for="ps_date">Date</label><input id="ps_date" type="date" value="${esc(top.date)}" disabled></div>
      <div style="grid-column:span 2"><label for="ps_payee">From (payer)</label><input id="ps_payee" value="${esc(top.payee)}" disabled></div>
      <div><label for="ps_gross">Gross pay</label><input id="ps_gross" class="num" value="${dollars(gross)}" disabled></div>
      <div><label for="ps_net">Take-home pay</label><input id="ps_net" class="num" value="${dollars(net)}" disabled></div></div>
    <div class="entry-actions"><button class="primary" id="e_openstub">Paystub</button>
      <button id="e_att" title="Photos of the receipt, PDFs">${CLIP_ICON} Receipts${files ? ` (${files})` : ""}</button>
      <button id="e_hist" title="Who entered and changed it, and when">History</button><button id="e_new">Close</button></div>`;
  q("#e_openstub", el).onclick = openStub;
  // (the paycheck's files are kept with its first line)
  q("#e_att", el).onclick = () => attachDialog({ tx: g.find(t => t.attachments) || top }, back);
  q("#e_hist", el).onclick = () => entryHistoryDialog("transaction", top.id, back);
  q("#e_new", el).onclick = close;
  el.scrollIntoView({ block: "nearest" });
}

// A split payment picked in the register: in the entry line, viewing, like any entry.
function splitEntryView(acc, g, openIt, back, close) {
  const el = q("#entry"); if (!el) { openIt(); return; }
  const top = g[0], total = g.reduce((s, t) => s + t.amount, 0);
  const files = g.reduce((s, t) => s + (t.attachments || 0), 0);
  const label = p => p.memo.split(" · ")[0] || p.category_label || "Part";
  // Its parts are edited in the split editor (Package H), except a loan payment's (computed) or a transfer's.
  const editable = canEdit() && !acc._shared && !S.shareCtx && !g.some(p => p.transfer_id || p.xlink_id);
  const locked = g.some(p => p.status === "C" || p.status === "R");
  el.classList.add("viewing");
  el.innerHTML = `<div class="kind"><span class="small muted" style="align-self:center">Viewing a split payment</span></div>
    <div class="row"><div><label for="sv_date">Date</label><input id="sv_date" type="date" value="${esc(top.date)}" disabled></div>
      <div style="grid-column:span 2"><label for="sv_payee">${total > 0 ? "From (payer)" : "Pay to"}</label><input id="sv_payee" value="${esc(top.payee)}" disabled></div>
      ${g.some(p => p.transfer_id || p.xlink_id)
        // (a loan payment's or a transfer's parts, computed or linked, keep their field; a category split's
        // parts are in the row's ▸ and the split editor: Mike, 2026-12-09)
        ? `<div style="grid-column:span 2"><label for="sv_parts">Parts</label><input id="sv_parts" value="${esc(g.slice().reverse().map(p => `${label(p)} ${fmt(Math.abs(p.amount), true, p)}`).join(" · "))}" disabled></div>` : ""}
      <div><label for="sv_amt">Amount</label><input id="sv_amt" class="num" value="${dollars(Math.abs(total))}" disabled></div></div>
    <div class="entry-actions">${editable ? `<button class="primary" id="e_editsplit" ${locked ? `disabled title="${esc(tr(SPLIT_WHY.locked))}"` : 'title="Change its parts, or make it one plain entry again"'}>Edit split</button>` : ""}
      <button ${editable ? "" : 'class="primary" '}id="e_opensplit" title="Its parts and its date">Open payment</button>
      <button id="e_att" title="Photos of the receipt, PDFs">${CLIP_ICON} Receipts${files ? ` (${files})` : ""}</button>
      <button id="e_hist" title="Who entered and changed it, and when">History</button><button id="e_new">Close</button></div>`;
  q("#e_opensplit", el).onclick = openIt;
  if (q("#e_editsplit", el)) q("#e_editsplit", el).onclick = () => splitEntryEditor(acc, top, close);
  q("#e_att", el).onclick = () => attachDialog({ tx: g.find(t => t.attachments) || top }, back);
  q("#e_hist", el).onclick = () => entryHistoryDialog("transaction", top.id, back);
  q("#e_new", el).onclick = close;
  el.scrollIntoView({ block: "nearest" });
}

// A balance checkpoint in the entry line: its date (today or earlier), the balance the bank shows
// (a minus sign when overdrawn) and an optional memo. Nothing else: no amount, payee, number,
// category or status (it's always cleared). A new one goes last on its day.
function checkpointForm(acc, tx, done, keep) {
  const el = q("#entry");
  let editing = !tx || !!(keep && keep.bal != null);
  const now = () => ({ date: q("#cp_date", el).value, bal: q("#cp_bal", el).value, memo: q("#cp_memo", el).value });
  const track = () => {
    ENTRY = editing ? { el, tx, key: entryKey(acc), form: checkpointForm, clear: () => toEntry(), take: () => ({ ...keep, ...now() }),
      dirty: () => { const n = now(); return tx ? n.date !== tx.date || n.memo !== (tx.memo || "") || n.bal !== dollars(tx.value)
        : !!n.bal || entryTouched(acc, null, entryValues(acc, null), { ...entryValues(acc, null), ...keep, date: n.date, memo: n.memo }); } } : null;
  };
  const toEntry = k => {
    const back = !tx && k ? { ...keep, kind: k, date: q("#cp_date", el).value, memo: q("#cp_memo", el).value } : null;
    if (back && k !== (keep || {}).kind) Object.assign(back, k === "deposit" ? { from: "", to: String(acc.id) } : { from: String(acc.id), to: "" });
    el.classList.remove("checkpointing"); entryForm(acc, null, done, back);
  };
  const draw = () => {
    el.classList.add("checkpointing"); el.classList.remove("compact", "xfer"); el.classList.toggle("viewing", !editing);
    el.innerHTML = `<div class="kind">${!tx ? kindPills("") : `<b class="small" style="align-self:center">Balance checkpoint</b>`}
      <span class="small ${tx && editing ? "" : "muted"}" style="margin-left:8px;align-self:center">${!tx ? "The balance your bank shows. From here on, the balance starts from it."
        : editing ? "<b>Editing</b> this balance checkpoint" : "Viewing a balance checkpoint: choose <b>Edit checkpoint</b> to change it"}</span></div>
      <div class="row">
        <div><label for="cp_date">Date</label><input type="date" id="cp_date" max="${todayISO()}" value="${keep && keep.date || (tx ? tx.date : todayISO())}"></div>
        <div><label for="cp_bal">Balance the bank shows</label><input id="cp_bal" class="num" data-signed value="${keep && keep.bal != null ? esc(keep.bal) : tx ? dollars(tx.value) : ""}" placeholder="0.00" autocomplete="off"></div>
        <div class="cpmemo"><label for="cp_memo">Memo</label><input id="cp_memo" value="${esc(keep && keep.memo != null ? keep.memo : tx ? tx.memo : "")}"></div>
        <div class="esave">${!tx ? `<button class="primary" id="cp_save">Enter</button>` : ""}</div>
      </div>${tx ? `<div class="entry-actions">${!editing
        ? `<button id="cp_hist" title="Who entered and changed it, and when">History</button><button class="primary" id="cp_edit">✎ Edit checkpoint</button><button id="cp_close" title="Close it and start a new transaction">Close</button>`
        : `<button class="primary" id="cp_save">Save changes</button><button id="cp_cancel" title="Leave it as it was (Esc)">Cancel</button><button class="danger trash" id="cp_del" title="Delete this balance checkpoint" aria-label="Delete this balance checkpoint">${TRASH_ICON} Delete</button>`}</div>` : `<div class="entry-other"><button type="button" class="small on" aria-pressed="true">Balance checkpoint</button></div>`}`;
    if (!editing) qa(".row input", el).forEach(x => { x.disabled = true; });
    track();
    qa("[data-k]", el).forEach(b => b.onclick = () => toEntry(b.dataset.k));
    if (q("#cp_edit", el)) q("#cp_edit", el).onclick = () => { editing = true; draw(); q("#cp_bal", el).focus(); };
    if (q("#cp_cancel", el)) q("#cp_cancel", el).onclick = () => { editing = false; keep = null; draw(); };
    if (q("#cp_close", el)) q("#cp_close", el).onclick = () => { qa("tr.sel").forEach(x => x.classList.remove("sel")); toEntry(); };
    if (q("#cp_hist", el)) q("#cp_hist", el).onclick = () => entryHistoryDialog("transaction", tx.id, done);
    if (q("#cp_save", el)) q("#cp_save", el).onclick = async () => {
      const body = { account_id: acc.id, checkpoint: true, date: q("#cp_date", el).value, balance: q("#cp_bal", el).value.trim(),
        memo: q("#cp_memo", el).value };
      try {
        if (tx) await api("PUT", "/api/transactions/" + tx.id, body); else await api("POST", "/api/transactions", body);
        toast(tx ? "Saved" : "Entered"); ENTRY = null; el.classList.remove("checkpointing"); done();
      } catch (e) { toast(e.message, true); }
    };
    if (q("#cp_del", el)) q("#cp_del", el).onclick = () => deleteCheckpoint(acc, tx, () => { el.classList.remove("checkpointing"); done(); });
    el.onkeydown = e => {
      if (e.key === "Enter" && e.target.tagName === "INPUT" && q("#cp_save", el)) { e.preventDefault(); q("#cp_save", el).click(); }
      if (e.key === "Escape" && q("#cp_cancel", el)) { e.preventDefault(); q("#cp_cancel", el).click(); }
    };
  };
  draw();
  if (!tx) q("#cp_bal", el).focus();
}
// Deleting a balance checkpoint: confirmed, with what the account's balance would be without it
// (worked out before anything is deleted).
async function deleteCheckpoint(acc, tx, done) {
  try {
    const w = await GET(`/api/transactions/${tx.id}/without`);
    if (!(await confirmBox(tr(`Delete this balance checkpoint? Without it, the balance of ${acc.name} would be ${fmt(w.balance, true, acc)}.`)))) return;
    await api("DELETE", "/api/transactions/" + tx.id);
    toast(tr("Deleted")); done();
  } catch (e) { toast(e.message, true); }
}

// The entry line under a register. A transaction picked in the register is shown
// first, unchangeable, until "Edit transaction" is chosen: changes are on purpose.
// The entry form's kinds, one pressed at a time (the checkpoint form has the same pill, none pressed).
const ENTRY_KINDS = [["payment", "Withdrawal"], ["deposit", "Deposit"], ["transfer", "Transfer"]];
function kindPills(kind, noTransfer) {
  return `<span class="seg" role="group" aria-label="Kind of entry">${ENTRY_KINDS.map(([k, l]) => `<button type="button" data-k="${k}" class="small ${kind === k ? "on" : ""}" aria-pressed="${kind === k}"${
    k === "transfer" && noTransfer ? ` disabled title="Transfers from a shared account are made in its own environment"` : ""}>${l}</button>`).join("")}</span>`;
}
// What the Transfer form's From and To offer for this register: the environment's accounts, those of the
// other environments in view, the connections to someone else's environment, and accounts shared for
// entering. (A connection into an environment of the person's own is offered by having it in view.)
async function transferScope(acc) {
  if (acc._shared || S.shareCtx) return null;
  const scope = await pickScope(), mine = new Set(S.me.envs.map(e => e.id));
  if (!scope.some(g => g.env === S.env)) scope.unshift({ env: S.env, name: (S.me.envs.find(e => e.id === S.env) || {}).name, list: S.accounts.filter(a => !a.no_money) });
  const ok = await pickPairs(scope, String(acc.id), {});
  const inScope = (e, a) => scope.some(g => g.env === e && g.list.some(x => x.id === a));
  const xl = (S.xlinks || []).filter(l => !mine.has(l.env_id));
  const sx = (S.sharedXfer || []).filter(a => !inScope(a.env_id, a.id) && !xl.some(l => l.env_id === a.env_id && l.account_id === a.id));
  const others = new Map();   // (value: the account it stands for)
  for (const g of scope) for (const a of g.list) if (a.id === acc.id && g.env === S.env || ok(a, g)) others.set(pickVal(g.env, a.id), { ...a, env: g.env, env_name: g.env === S.env ? "" : g.name });
  for (const l of xl) others.set("l:" + l.link_id, { id: l.account_id, env: l.env_id, name: l.account_name, env_name: l.env_name, currency: l.currency });
  for (const a of sx) others.set("sh:" + a.share_id, { id: a.id, env: a.env_id, name: a.name, env_name: a.env_name, currency: a.currency });
  return { others, options: sel => pickOptions(scope, sel, (a, g) => others.has(pickVal(g.env, a.id)))
    + (xl.length ? `<optgroup label="Transfer to another environment">${xl.map(l => `<option value="l:${l.link_id}" ${sel === "l:" + l.link_id ? "selected" : ""} translate="no">${esc(l.account_name)} (${esc(l.env_name)})</option>`).join("")}</optgroup>` : "")
    + (sx.length ? `<optgroup label="Transfer with a shared account">${sx.map(a => `<option value="sh:${a.share_id}" ${sel === "sh:" + a.share_id ? "selected" : ""}>${esc(a.name)} (shared by ${esc(a.shared_by)})</option>`).join("")}</optgroup>` : "") };
}

// What the form shows for an entry (null: a new one): its kind and every field, hidden ones included.
// A transfer's amount is what leaves its From account, `recv` what arrives in its To account.
function entryValues(acc, tx) {
  if (!tx) return { kind: "payment", date: todayISO(), num: "", payee: "", cat: "", memo: "", amt: "", recv: "", st: "", from: String(acc.id), to: "" };
  const val = tx.value != null, own = Math.abs(val ? tx.value : tx.amount), moved = tx.transfer_id || tx.xlink_id;
  const there = tx.xlink_id ? tx.x_amount : tx.transfer_amount, cur = tx.xlink_id ? tx.x_currency : tx.transfer_currency;
  const far = there != null && cur && cur !== (tx.currency || acc.currency) ? Math.abs(there) : own, out = tx.amount < 0;
  const other = !moved ? "" : tx.transfer_id ? String(tx.transfer_account_id) : tx.x_env_id && S.me.envs.some(e => e.id === tx.x_env_id) ? pickVal(tx.x_env_id, tx.x_account_id) : "l:" + tx.xlink_id;
  return { kind: moved ? "transfer" : tx.amount > 0 ? "deposit" : "payment", date: tx.date, num: tx.number || "", payee: tx.payee || "",
    cat: moved ? "" : String(tx.category_id || ""), memo: tx.memo || "", amt: val ? dollars(tx.value) : dollars(out || !moved ? own : far), recv: moved ? dollars(out ? far : own) : "",
    st: tx.status || "", from: !moved || out ? String(acc.id) : other, to: moved ? (out ? other : String(acc.id)) : "" };
}

// ---------- an entry in progress ----------
// The entry line being typed in, new or an edit (null: none): it stays open when the environment bar
// changes and still covers its account; leaving it any other way asks first, then clears it.
let ENTRY = null, HELD = null;
const entryKey = acc => S.shareCtx ? "s" + S.shareCtx.share_id : `e${S.env}:${acc.id}`;
function entryOpen() {
  if (ENTRY && !(ENTRY.el.isConnected && q("#e_save, #cp_save", ENTRY.el))) ENTRY = null;   // (another form took its place)
  return ENTRY && (ENTRY.tx || ENTRY.dirty() || ENTRY.take().kind !== "payment") ? ENTRY : null;
}
const entryDirty = () => { const e = entryOpen(); return !!(e && e.dirty()); };
// Was anything typed or picked since the form showed `was`? (Choosing Deposit or Transfer alone isn't, for
// a new entry.)
function entryTouched(acc, tx, was, v) {
  const moves = x => x.kind === "transfer" ? [x.from, x.to, x.recv] : [x.cat, x.num, x.payee];
  if (["date", "memo", "amt", "st"].some(k => v[k] !== was[k])) return true;
  if (tx) return v.kind !== was.kind || String(moves(v)) !== String(moves(was));
  return !!(v.cat || v.num || v.payee || v.recv) || [v.from, v.to].some(x => x && x !== String(acc.id));
}
// Before leaving: true to go ahead (nothing in progress, or the person said so and it's cleared).
async function entryLeave() {
  if (!entryDirty()) return true;
  const e = ENTRY;
  if (await askSaveChanges("This entry isn't saved. If you leave, what you typed is cleared.", true) !== "discard") return false;
  ENTRY = HELD = null;
  if (e.el.isConnected) { qa("tr.sel").forEach(x => x.classList.remove("sel")); e.clear(); }
  return true;
}
// The bar is about to show other environments and shared accounts (null: at least the same ones): the
// entry is carried across when its account is still there (for a transfer with another environment being
// edited, both of its accounts); otherwise it's left, asking first. False: stay as it is.
async function entryStays(next) {
  const e = entryOpen();
  if (!e) return true;
  const t = e.tx, direct = id => S.bar.shares.some(s => s.share_id === id);
  // (an account shared with the person is in view by itself, or with the environment it was put in)
  const share = id => direct(id) ? next.shares.includes(id) : next.envs.includes(S.env);
  const here = !next || (S.shareCtx ? share(S.shareCtx.share_id) : next.envs.includes(S.env));
  const there = !next || !(t && t.xlink_id) || next.envs.includes(t.x_env_id)
    || (S.sharedXfer || []).some(a => a.env_id === t.x_env_id && a.id === t.x_account_id && share(a.share_id))
    || S.bar.shares.some(s => s.env_id === t.x_env_id && s.account_id === t.x_account_id && share(s.share_id));
  if (!here || !there) return entryLeave();
  HELD = { key: e.key, tx: t, form: e.form, v: e.take(), files: e.files ? e.files() : [] };
  return true;
}
// A register's entry line: the entry carried across a change of view, or a new one.
function openEntryLine(acc, rows, done) {
  const h = HELD; HELD = null;
  if (!h || h.key !== entryKey(acc)) return entryForm(acc, null, done);
  const tx = h.tx && (rows.find(t => t.id === h.tx.id) || h.tx), r = tx && q(`#reg tr[data-id="${tx.id}"]`);
  if (r) r.classList.add("sel");
  return h.form(acc, tx, done, h.v, h.files);
}
// Something that opens another environment changes where the page works before it goes: asked first.
document.addEventListener("click", async e => {
  const a = e.target.closest && e.target.closest("[data-goenv]");
  if (!a || e.target.closest("button") && e.target.closest("button") !== a || !entryDirty()) return;
  e.preventDefault(); e.stopPropagation();
  if (await entryLeave()) a.click();
}, true);

// A physical asset's new-entry line: what it's worth on a date, and nothing else (it holds no money).
// (tx is always null here: an entry already there opens in the usual form.)
function valueForm(acc, tx, done, keep) {
  const el = q("#entry"), start = { date: todayISO(), value: "" }, v = { ...start, ...(keep || {}) };
  el.classList.remove("compact", "xfer", "viewing", "checkpointing");
  el.onkeydown = null;
  if (acc._shared || S.shareCtx) {   // (values are recorded where the account lives)
    ENTRY = null;
    el.innerHTML = `<div class="small muted">Its value is updated in the environment it belongs to.</div>`;
    return;
  }
  if (acc.sale_id) { ENTRY = null; el.innerHTML = `<div class="small muted">${esc(tr("It's sold, so it has no new values."))}</div>`; return; }
  el.innerHTML = `<div class="kind"><span class="small" style="align-self:center"><b>${esc(tr("Value entry"))}</b></span></div>
    <div class="row">
      <div><label for="e_date">Date</label><input type="date" id="e_date" max="${todayISO()}" value="${esc(v.date)}"></div>
      <div><label for="e_value">Value on that date</label><input id="e_value" class="num" inputmode="decimal" value="${esc(v.value)}" placeholder="0.00" autocomplete="off"></div>
      <div class="esave"><button class="primary" id="e_save">Enter</button></div>
    </div>`;
  const take = () => ({ kind: "payment", date: q("#e_date", el).value, value: q("#e_value", el).value });
  ENTRY = { el, tx: null, key: entryKey(acc), form: valueForm, take, clear: () => valueForm(acc, null, done),
    dirty: () => { const n = take(); return n.date !== start.date || n.value !== ""; } };
  q("#e_save", el).onclick = async () => {
    const { date, value } = take();
    try { await saveValue(acc, { date, value }); ENTRY = null; done(); } catch (e) { toast(e.message, true); }
  };
  el.onkeydown = e => { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); q("#e_save", el).click(); } };
}

// keep: what the form starts with (from the checkpoint form, or carried across a change of view, which
// also brings the receipts picked, `files`).
async function entryForm(acc, tx, done, keep, files) {
  if (tx && tx.checkpoint) return checkpointForm(acc, tx, done);
  if (!tx && acc.no_money) return valueForm(acc, null, done, keep);
  const el = q("#entry"), me = String(acc.id);
  let editing = !tx || !!keep;
  const v = Object.assign(entryValues(acc, tx), keep || {});
  // The Transfer form's accounts are looked up behind the form (they may be another environment's).
  let scope = null;
  // (this entry's other account is always named, offered by the view or not)
  const saved = entryValues(acc, tx), farVal = tx && saved.kind === "transfer" ? (saved.from === me ? saved.to : saved.from) : "";
  const farAcc = farVal ? { id: tx.xlink_id ? tx.x_account_id : tx.transfer_account_id, name: tx.xlink_id ? tx.x_account_name : tx.transfer_account_name,
    env_name: tx.xlink_id ? tx.x_env_name : "", currency: tx.xlink_id ? tx.x_currency : tx.transfer_currency } : null;
  let was = keep ? saved : null;   // (what it started with: anything different is unsaved)
  const label = a => a.env_name ? `${a.name} (${a.env_name})` : a.name;
  const accOf = val => val === me ? acc : (scope && scope.others.get(val)) || (val && val === farVal ? farAcc : S.accounts.find(a => String(a.id) === val)) || null;
  const accOptions = sel => {
    const h = scope ? scope.options(sel) : `<option value="${me}" ${sel === me ? "selected" : ""} translate="no">${esc(acc.name)}</option>`;
    const own = sel && !(scope ? scope.others.has(sel) : sel === me) && accOf(sel);
    return `${sel ? "" : `<option value="" selected>(choose the account)</option>`}${own ? `<option value="${esc(sel)}" selected translate="no">${esc(label(own))}</option>` : ""}${h}`;
  };
  const twoCur = () => {
    const f = accOf(v.from), t = accOf(v.to);
    return v.kind === "transfer" && f && t && f.currency && t.currency && f.currency !== t.currency ? [f, t] : null;
  };
  // Receipts picked for a new entry are sent once it's entered.
  let pending = files || [];
  const pendingText = () => pending.length
    ? `${pending.length} file${pending.length === 1 ? "" : "s"} to attach when entered (${pending.map(f => esc(f.name || "photo")).join(", ")}) · <a href="#" id="e_unpend">clear</a>` : "";
  const FIELDS = { date: "e_date", num: "e_num", payee: "e_payee", cat: "e_cat", memo: "e_memo", amt: "e_amt", recv: "e_recv", st: "e_st", from: "e_from", to: "e_to" };
  // What's in the boxes now, into v (a field this kind doesn't show keeps what it had; From and To go
  // there as they're picked, so an account not looked up yet isn't lost).
  const read = () => { for (const k in FIELDS) { const x = k !== "from" && k !== "to" && q("#" + FIELDS[k], el); if (x) v[k] = x.value; } return v; };
  const draw = () => {
    // A value entry (Package I) states what the account was worth that day: its box is the value.
    const isVal = !!(tx && tx.value != null), xfer = v.kind === "transfer";
    // (cleared or reconciled: only its status can change until it's marked Uncleared)
    const locked = !!(tx && (tx.status === "C" || tx.status === "R"));
    // (a transfer with another environment that can't be changed from here: looked at only)
    // (nor is a part of an asset's sale, from here: the sale is opened instead)
    const blocked = tx && (tx.sale_id ? SALE_NOTE : CROSS_NOTE[tx.x_block]) || "";
    const gone = tx && (tx.gone_transfer || tx.sale_id) && !tx.category_id && !tx.transfer_id && !tx.xlink_id ? tx.category_label : null;
    const cp = !tx && CHECKPOINT_TYPES.includes(acc.type) && !acc._shared && !S.shareCtx, stub = !tx && !acc.liability && !acc._shared;
    const statusOpts = `<option value="">—</option>` + [["C", "Cleared"], ["R", "Reconciled"]].map(([k, l]) => `<option value="${k}" ${v.st === k ? "selected" : ""}>${l}</option>`).join("");
    el.innerHTML = `<div class="kind">${isVal ? `<span class="small" style="align-self:center"><b>${esc(tr("Value entry"))}</b></span>` : kindPills(v.kind, acc._shared || S.shareCtx)}
      <span class="small ${tx && editing || blocked ? "" : "muted"}" id="e_state" style="margin-left:8px;align-self:center">${!tx ? "New transaction" : blocked ? esc(tr(blocked))
        : editing && locked ? `<b>Locked</b>: ${tx.status === "R" ? "this entry is reconciled" : "this entry is cleared"}, so only its status can change. Mark it Uncleared to change anything else.`
        : editing ? "<b>Editing</b> this transaction" : "Viewing a transaction: choose <b>Edit transaction</b> to change it"}</span>
      <button type="button" class="small linkbtn" id="e_more" title="${xfer ? "Memo and status" : "Number, memo and status"}"></button>
      <span class="small" id="e_hint" style="margin-left:12px;align-self:center;color:var(--teal)"></span>
      <span id="e_stmt" style="margin-left:10px;align-self:center"></span></div>
      <div class="small" id="e_cleared" role="status"></div>
      <div class="row">
        <div><label for="e_date">Date</label><input type="date" id="e_date" value="${esc(v.date)}"></div>
        ${xfer ? `<div><label for="e_from">From</label><select id="e_from">${accOptions(v.from)}</select></div>
        <div><label for="e_to">To</label><select id="e_to">${accOptions(v.to)}</select></div>`
        : `<div class="xtra"><label for="e_num">Number</label><input id="e_num" value="${esc(v.num)}"></div>
        <div><label for="e_payee">${v.kind === "deposit" ? "From (payer)" : "Pay to"}</label><input id="e_payee" list="payeeList" value="${esc(v.payee)}" autocomplete="off"></div>
        <div><div class="lblrow"><label for="e_cat">Category</label>${canEdit() && !acc._shared ? ` <a href="#/settings/categories" class="small catedit" title="Add or change categories (Settings › Categories)">edit</a>` : ""}</div><select id="e_cat">${catOptions(v.cat, { full: true, blank: gone && esc(gone) })}</select></div>`}
        <div class="xtra"><label for="e_memo">Memo</label><input id="e_memo" value="${esc(v.memo)}"></div>
        <div><label for="e_amt">${isVal ? "Value on that date" : "Amount"}</label><input id="e_amt" class="num" inputmode="decimal" value="${esc(v.amt)}" placeholder="0.00"></div>
        ${xfer ? `<div id="e_recvbox" style="display:none"><label id="e_recvlbl" for="e_recv">Amount that arrives</label><input id="e_recv" class="num" inputmode="decimal" placeholder="0.00" value="${esc(v.recv)}"></div>` : ""}
        <div class="${locked ? "" : "xtra"}"><label for="e_st">Status</label><select id="e_st">${statusOpts}</select></div>
        <div class="esave">${!tx ? `<button class="primary" id="e_save">Enter</button>` : ""}</div>
      </div>${!tx ? `<div id="e_pending" class="small muted">${pendingText()}</div><div class="entry-foot">${cp || stub ? `<div class="entry-other">
        ${cp ? `<button type="button" class="small" id="e_cp" title="The balance your bank shows: from here on the balance starts from it">Balance checkpoint</button>` : ""}
        ${stub ? `<button type="button" class="small" id="e_stub" title="A paycheck in full: gross pay, each tax and deduction, and the take-home pay that reached this account">Paycheck…</button>` : ""}</div>` : ""}<div class="entry-attach">${attachPickers("ea")}</div></div>` : `<div class="entry-actions">${!editing
          ? `${tx.paycheck != null && canEdit() ? `<button id="e_paydet" title="Gross pay, taxes and deductions from the pay slip">Add paystub details</button>${tx.pay_flag
              ? `<button id="e_paydone" title="This paycheck won't get more detail: stop flagging it">Complete as is</button>`
              : (tx.paycheck === 2 ? `<button id="e_paydone" data-undo="1" title="Marked complete as is: flag it again if it's missing what's usual">Flag if incomplete</button>` : "")}` : ""}<button id="e_att" title="Photos of the receipt, PDFs">${CLIP_ICON} Receipts${tx.attachments ? ` (${tx.attachments})` : ""}</button>${canEdit() && !acc._shared && !S.shareCtx
            ? `<button id="e_sched" title="Make a scheduled bill, deposit or transfer from this entry (Bills &amp; Deposits)">Schedule…</button>` : ""}${
            // Split entry (Package H): by category, or (a deposit) a paystub. Never a transfer; locked: shown, unavailable.
            canEdit() && !acc._shared && !S.shareCtx && !tx.transfer_id && !tx.xlink_id && !tx.sale_id
              ? `<button id="e_split" ${locked ? `disabled title="${esc(tr(SPLIT_WHY.locked))}"` : 'title="Split it by category, or (a deposit) give it a paystub"'}>Split entry</button>` : ""}<button id="e_hist" title="Who entered and changed it, and when">History</button>${tx.sale_id && !acc._shared && !S.shareCtx ? `<button class="primary" id="e_sale">Open the sale</button>` : ""}${blocked ? "" : `<button class="primary" id="e_edit" title="Change this transaction">✎ Edit transaction</button>`}<button id="e_new" title="Close it and start a new transaction">Close</button>`
          : `<button class="primary" id="e_save">Save changes</button><button id="e_cancel" title="Leave it as it was (Esc)">Cancel</button>
             ${locked ? "" : `<button class="danger trash" id="e_del" title="Delete this transaction" aria-label="Delete this transaction">${TRASH_ICON} Delete</button>`}`}</div>`}<datalist id="payeeList">${S.payees.map(p => `<option value="${esc(p.name)}">`).join("")}</datalist>`;
    const cat = q("#e_cat", el), payee = q("#e_payee", el), amtEl = q("#e_amt", el), recvEl = q("#e_recv", el);
    el.classList.toggle("xfer", xfer);
    if (!was) was = { ...read() };
    ENTRY = editing ? { el, tx, key: entryKey(acc), form: entryForm, take: () => ({ ...read() }), files: () => pending, clear: () => entryForm(acc, null, done),
      dirty: () => !!pending.length || entryTouched(acc, tx, was, read()) } : null;
    // Number, memo and status: folded away in Simple until asked for (remembered).
    const more = () => {
      const open = foldOpen("entry");
      el.classList.toggle("compact", !open);
      const filled = tx && (!xfer && tx.number || tx.memo || tx.status);
      q("#e_more", el).textContent = open ? "Fewer fields" : `More fields${filled ? " ●" : ""}`;
    };
    q("#e_more", el).onclick = () => { rememberFold("entry", !foldOpen("entry")); more(); };
    more();
    // Viewing: every field is locked until "Edit transaction".
    el.classList.toggle("viewing", !editing);
    if (!editing) qa(".row input, .row select, [data-k]", el).forEach(x => { x.disabled = true; });
    else if (locked) qa(".row input, .row select, [data-k], .catedit", el).forEach(x => { if (x.id !== "e_st") x.disabled = true; });
    if (isVal) cat.disabled = true;   // (a value entry stays one)
    const hint = () => {
      const other = xfer ? accOf(v.from === me ? v.to : v.from) : null, out = v.from === me, two = twoCur();
      q("#e_hint", el).textContent = other && editing ? `A matching ${out ? "deposit" : "withdrawal"} is added to ${label(other)}'s register automatically.` : "";
      // Two currencies: what leaves and what arrives aren't the same figure.
      if (recvEl) q("#e_recvbox", el).style.display = two ? "" : "none";
      if (two) {
        q("#e_recvlbl", el).textContent = `${tr("Amount that arrives")} (${two[1].currency})`;
        if (editing) q("#e_hint", el).textContent = tr(`${label(two[0])} and ${label(two[1])} are in different currencies: enter how much arrived in ${label(two[1])}.`);
        // Empty: a guess from the last rate used between these two (or the rough rate).
        recvEl.onfocus = () => {
          const c = amountCents(amtEl.value) || 0;
          if (!recvEl.value && c) recvEl.value = guessReceived(two[0].currency, two[1].currency, c);
        };
      }
      // A payment to a card (from here, or into this card from another account).
      const to = xfer && !tx && v.from ? accOf(v.to) : null;
      const card = to && (to === acc ? CARD_TYPES.includes(acc.type) : /^\d+$/.test(v.to)) ? to.id : null;
      statementButton(card, q("#e_stmt", el), left => { amtEl.value = dollars(left); amtEl.focus(); });
    };
    hint();
    // One side of a transfer is always this register's account: picking two others sets the other side
    // back to it, and picking it on both sides moves the other account across.
    if (xfer) [["from", "to"], ["to", "from"]].forEach(([side, far]) => {
      q("#e_" + side, el).onchange = e => {
        const was = v[side];
        read(); v[side] = e.target.value;
        if (v[side] !== me && v[far] !== me) v[far] = me;
        else if (v[side] === me && v[far] === me) v[far] = was === me ? "" : was;
        for (const k of ["from", "to"]) q("#e_" + k, el).innerHTML = accOptions(v[k]);
        q("#e_cleared", el).textContent = "";
        hint();
      };
    });
    if (q("#e_sale", el)) q("#e_sale", el).onclick = () => saleView(tx.sale_id);
    if (q("#e_cp", el)) q("#e_cp", el).onclick = () => { read(); checkpointForm(acc, null, done, v); };
    if (q("#e_stub", el)) q("#e_stub", el).onclick = () => { read(); paystubDialog(acc, null, done, { employer: v.payee.trim(), date: v.date }); };
    // Changing the kind draws the form again: what's been entered so far is kept across it (the one way,
    // for the kind buttons and for a payee's fill-in, which used to lose the date, number and memo).
    const redrawAs = (k, amt) => {
      const two = twoCur(), was = v.kind;
      read();
      if (amt != null) v.amt = amt;
      // (this account's own figure stays the amount when the two sides had different ones)
      else if (was === "transfer" && k !== was && two && v.to === me && v.recv) v.amt = v.recv;
      if (k === "transfer" && was !== k && !farVal) Object.assign(v, was === "deposit" ? { from: v.from === me ? "" : v.from, to: me } : { from: me, to: v.to === me ? "" : v.to });
      v.kind = k; draw();
    };
    qa("[data-k]", el).forEach(b => b.onclick = () => { if (b.dataset.k !== v.kind) redrawAs(b.dataset.k); q(`[data-k="${b.dataset.k}"]`, el).focus(); });
    if (payee) payee.onchange = () => {
      // Fill in what was used last time for this payee (like the original's automatic fill-in).
      const p = S.payees.find(x => x.name.toLowerCase() === payee.value.trim().toLowerCase());
      if (!p || tx) return;
      if (!cat.value && p.category_id) cat.value = p.category_id;
      if (!amtEl.value && p.last_amount) redrawAs(p.last_amount > 0 ? "deposit" : "payment", dollars(Math.abs(p.last_amount)));
    };
    if (q("#e_save", el)) q("#e_save", el).onclick = async () => {
      // What was typed goes as typed, under its kind (findings 66 and 76): the server reads it strictly and
      // refuses a sign that contradicts the kind (-45.67 as a withdrawal is fine; as a deposit it isn't).
      read();
      const two = twoCur(), out = xfer ? v.from === me : v.kind === "payment", typed = v.amt.trim(), arrived = two ? v.recv.trim() : typed;
      if (xfer && !(accOf(v.from) && accOf(v.to))) { toast("Choose the account the money comes from and the one it goes to", true); return; }
      if (!typed && !isVal) { toast("Enter an amount", true); return; }
      if (two && !arrived) { toast("Enter the amount that arrives", true); return; }
      const body = { account_id: acc.id, date: v.date, memo: v.memo, status: v.st, [out ? "payment" : "deposit"]: out ? typed : arrived,
        // (a transfer shows no payee or number: the ones an entry already has stay with it)
        number: xfer ? (tx ? tx.number : "") : v.num, payee: xfer ? (tx ? tx.payee : "") : v.payee };
      if (isVal) { delete body.deposit; delete body.payment; body.value = typed; }
      const far = out ? v.to : v.from, other = xfer ? accOf(far) : null;
      if (!xfer) body.category_id = v.cat || null;
      else if (far === farVal && tx.xlink_id) body.xlink_id = tx.xlink_id;
      else if (far.startsWith("l:")) body.xlink_id = +far.slice(2);
      else if (far.startsWith("sh:")) body.share_xfer = +far.slice(3);
      else Object.assign(body, { transfer_account_id: other.id }, other.env && other.env !== S.env ? { transfer_env_id: other.env } : {});
      if (two) body.received = out ? arrived : typed;
      // Marking a cleared or reconciled entry Uncleared: confirmed first (it unlocks it).
      if (locked && body.status === "" && UNCLEAR_Q[tx.status]) {
        if (!(await confirmBox(UNCLEAR_Q[tx.status]))) return;
        body.confirm = true;
      }
      let made = null;
      try {
        if (tx) await api("PUT", "/api/transactions/" + tx.id, body); else made = await api("POST", "/api/transactions", body);
        ENTRY = null;   // (saved: nothing is in progress)
        if (two) keepRate(two[0].currency, two[1].currency, amountCents(typed) || 0, arrived);
        let note = other ? `Entered here and in ${label(other)}` : (tx ? "Saved" : "Entered");
        if (made && made.id && pending.length) {
          const files = pending; pending = [];
          q("#e_pending", el) && (q("#e_pending", el).textContent = "Sending receipts…");
          try { for (const f of files) await uploadAttachment(made.id, f); note += ` with ${files.length} receipt${files.length === 1 ? "" : "s"}`; }
          catch (e) { await done(); toast(`Entered, but a receipt wasn't attached: ${e.message}. Open the entry and choose Receipts to try again.`, true); return; }
        }
        toast(note); done();
      } catch (e) { toast(e.message, true); }
    };
    wirePickers("ea", el, files => { pending = pending.concat(files); q("#e_pending", el).innerHTML = pendingText(); wireUnpend(); });
    const wireUnpend = () => { const u = q("#e_unpend", el); if (u) u.onclick = e => { e.preventDefault(); pending = []; q("#e_pending", el).innerHTML = ""; }; };
    wireUnpend();
    if (q("#e_att", el)) q("#e_att", el).onclick = () => attachDialog({ tx }, done);
    // A paycheck with only its take-home pay: its paystub can be added now.
    if (q("#e_paydet", el)) q("#e_paydet", el).onclick = () => paystubDialog(acc, null, done,
      { replace_tx: tx.id, employer: tx.payee, date: tx.date, net: Math.abs(tx.amount) });
    if (q("#e_paydone", el)) q("#e_paydone", el).onclick = async e => {
      const undo = !!e.target.dataset.undo;
      try { await api("POST", "/api/paychecks/complete", { kind: "tx", id: tx.id, complete: !undo }); toast(undo ? "It's flagged again when something's missing" : "Marked complete as is"); done(); }
      catch (err) { toast(err.message, true); }
    };
    if (q("#e_edit", el)) q("#e_edit", el).onclick = () => { editing = true; draw(); (q("#e_payee", el) || q("#e_from", el)).focus(); };
    if (q("#e_hist", el)) q("#e_hist", el).onclick = () => entryHistoryDialog("transaction", tx.id, done);
    if (q("#e_sched", el)) q("#e_sched", el).onclick = () => scheduleFromEntry(acc, tx);
    if (q("#e_split", el)) q("#e_split", el).onclick = () => splitEntryEditor(acc, tx, done);
    if (q("#e_new", el)) q("#e_new", el).onclick = () => { qa("tr.sel").forEach(x => x.classList.remove("sel")); entryForm(acc, null, done); };
    // Cancel: back to the transaction as saved, locked again.
    if (q("#e_cancel", el)) q("#e_cancel", el).onclick = () => { editing = false; Object.assign(v, entryValues(acc, tx)); draw(); };
    if (q("#e_del", el)) q("#e_del", el).onclick = async () => {
      if (await confirmBox(v.kind === "transfer" && (tx.transfer_id || tx.xlink_id) ? "Delete this transfer? The matching entry in the other account is deleted too." : "Delete this transaction?")) {
        try { await api("DELETE", "/api/transactions/" + tx.id); ENTRY = null; done(); } catch (e) { toast(e.message, true); }
      }
    };
    el.onkeydown = e => {
      if (e.key === "Enter" && e.target.tagName === "INPUT" && q("#e_save", el)) { e.preventDefault(); q("#e_save", el).click(); }
      if (e.key === "Escape" && q("#e_cancel", el)) { e.preventDefault(); q("#e_cancel", el).click(); }
    };
    el._accounts = () => { read(); for (const k of ["from", "to"]) if (q("#e_" + k, el)) q("#e_" + k, el).innerHTML = accOptions(v[k]); hint(); };
  };
  draw();
  const got = await transferScope(acc).catch(() => null);
  if (!got || !el.isConnected) return;
  scope = got;
  // Carried into a view that doesn't offer an account picked before: that pick goes, and the form says so.
  const gone = keep ? ["from", "to"].filter(k => v[k] && v[k] !== me && v[k] !== farVal && !scope.others.has(v[k])) : [];
  gone.forEach(k => { v[k] = ""; });
  if (q("#e_from", el) && el._accounts) {
    el._accounts();
    if (gone.length) q("#e_cleared", el).textContent = tr("The account you picked isn't in this view, so it was cleared.");
  }
}

async function reconcile(acc) {
  // What the statement covers comes from the server (the balance walk): the opening balance plus
  // what's reconciled, or, with a balance checkpoint on or before the statement date, the latest one
  // plus what's reconciled after it (entries at or before it aren't part of this statement).
  let scope = await GET(`/api/accounts/${acc.id}/reconcile?date=${todayISO()}`);
  const items = () => {
    const rows = scope.items.slice().reverse();
    return `<table>
    <tr><th></th><th>Date</th><th>Payee</th><th class="num">Amount</th></tr>
    ${rows.map(t => `<tr><td><input type="checkbox" data-r="${t.id}" data-a="${t.amount}" ${t.status === "C" ? "checked" : ""}></td>
      <td class="small">${niceDate(t.date)}</td><td>${esc(t.payee)}<div class="small muted">${esc(t.category_label)}</div></td><td class="num">${fmt(t.amount, false, t)}</td></tr>`).join("")}
    </table>${rows.length ? "" : `<div class="empty">Everything here is already balanced.</div>`}`;
  };
  const startNote = () => scope.checkpoint ? `<div class="small muted">${esc(tr(`From the balance checkpoint of ${niceDate(scope.checkpoint.date)}`))}</div>` : "";
  const body = `<p class="small muted">Tick each transaction that appears on your statement. When the difference is zero, the account is balanced.</p>
    <div class="form"><div><label>Statement date</label><input type="date" name="statement_date" value="${todayISO()}"></div>
    <div><label>Statement ending balance</label><input name="statement_balance" class="num" data-signed value="${dollars(acc.cleared_balance)}"></div>
    <div><label>Starting balance</label><div style="padding:6px 0" id="rstart">${fmt(scope.start)}${startNote()}</div></div>
    <div><label>Difference</label><div id="rdiff" class="big" style="font-size:18px">–</div></div></div>
    <div style="max-height:340px;overflow:auto;margin-top:10px" id="ritems">${items()}</div>`;
  const p = dialog("Balance " + acc.name, body, [{ label: "Cancel" }, {
    label: "Finish", cls: "primary", action: async root => {
      const f = formData(root);
      const ids = qa("[data-r]", root).filter(c => c.checked).map(c => +c.dataset.r);
      const r = await api("POST", `/api/accounts/${acc.id}/reconcile`, { statement_balance: f.statement_balance, statement_date: f.statement_date, ids });
      toast(`Balanced: ${r.reconciled} transactions reconciled`); render();
    }
  }]);
  const recalc = () => {
    const root = q("#dlgBody");
    const target = amountCents(q("[name=statement_balance]", root).value) || 0;
    const reconciledSum = scope.start; // reconciled transactions are part of the starting balance
    const chosen = qa("[data-r]", root).filter(c => c.checked).reduce((s, c) => s + (+c.dataset.a), 0);
    const diff = target - (reconciledSum + chosen);
    q("#rdiff").innerHTML = fmt(diff); q("#rdiff").style.color = diff === 0 ? "var(--green)" : "";
  };
  const wire = () => qa("#dlgBody input").forEach(i => i.oninput = recalc);
  wire();
  // Another statement date: what it starts from and what's in it, again from the server.
  q("#dlgBody [name=statement_date]").onchange = async e => {
    if (!e.target.value) return;
    try { scope = await GET(`/api/accounts/${acc.id}/reconcile?date=${e.target.value}`); } catch (err) { toast(err.message, true); return; }
    q("#rstart").innerHTML = fmt(scope.start) + startNote(); q("#ritems").innerHTML = items(); wire(); recalc();
  };
  recalc();
  return p;
}

async function importFile(acc) {
  const body = `<p>Bring in transactions from a file you downloaded from your bank's website:</p>
    <ul class="small" style="margin:0 0 8px 18px;padding:0">
      <li><b>OFX, QFX or QBO</b> (often called "Quicken", "Money" or "QuickBooks" download): best, because each entry has the bank's own id, so nothing is ever imported twice.</li>
      <li><b>CSV</b> (a spreadsheet with Date and Amount columns, or Debit/Credit) and <b>QIF</b> also work.</li></ul>
    <p class="small muted">Next you'll see what would happen to each entry before anything is saved: new entries, entries matched to ones you already have (typed, entered from the schedule or recorded automatically: same amount within 4 days), and automatic entries whose estimate would take the bank's amount. You can change any of them.</p>
    <input type="file" id="impfile" accept=".ofx,.qfx,.qbo,.csv,.qif,.txt">`;
  return dialog("Import into " + acc.name, body, [{ label: "Cancel" }, {
    label: "Review", cls: "primary", action: async root => {
      const f = q("#impfile", root).files[0];
      if (!f) { toast("Choose a file", true); return false; }
      const text = await f.text();
      const pv = await api("POST", "/api/import", { account_id: acc.id, text, filename: f.name, preview: true, lang: LANG });
      setTimeout(() => pv.needs_mapping ? importMapping(acc, f.name, text, pv) : importReview(acc, f.name, text, pv), 0);
    }
  }]);
}

// Which column is which (finding 69, Mike's design): when a CSV's headings don't say, every import field
// with the column matched to it, each changeable; one column can't serve two fields (flagged, and the
// import waits). The mapping can be remembered for files with exactly these headings.
// Also opened from the review of any CSV (the addendum to finding 69, Mike's ruling: the columns are
// always viewable), with the columns in effect filled in; there `back` reopens the review as it was
// when the screen is left without Continue.
function importMapping(acc, filename, text, pv, back) {
  const cols = pv.headers.map((h, i) => [i, h || `${tr("Column")} ${i + 1}`]);
  const body = `<p>${esc(tr("Which column holds what? Choose a column for each field: a date, and an amount (or a debit and a credit), at least."))}</p>
    <table class="imp-map">${pv.fields.map(f => `<tr><td><label for="map_${f.key}">${esc(tr(f.label))}</label></td>
      <td><select id="map_${f.key}" data-map="${f.key}"><option value="">${esc(tr("(not in this file)"))}</option>${cols.map(([i, h]) =>
        `<option value="${i}" ${pv.mapping[f.key] === i ? "selected" : ""} translate="no">${esc(h)}</option>`).join("")}</select></td></tr>`).join("")}</table>
    <p class="notice err" id="mapTwice" hidden>${esc(tr("One column can't be used for two fields: choose a different column for one of them"))}</p>
    <div class="imp-map"><label for="mapOrder">${esc(tr("Dates are written"))}</label>
      <select id="mapOrder"><option value="">${esc(tr("As the file's dates show"))}</option>
        <option value="dmy" ${pv.date_order === "dmy" ? "selected" : ""}>${esc(tr("Day first (31/12/2026)"))}</option>
        <option value="mdy" ${pv.date_order === "mdy" ? "selected" : ""}>${esc(tr("Month first (12/31/2026)"))}</option></select></div>
    <label class="check small"><input type="checkbox" id="mapRemember"> ${esc(tr("Remember these columns for files with these same headings"))}</label>`;
  const read = root => Object.fromEntries(qa("[data-map]", root).map(s => [s.dataset.map, s.value === "" ? null : +s.value]));
  const check = root => {
    const m = read(root), used = Object.values(m).filter(v => v !== null);
    const twice = used.filter((v, i) => used.indexOf(v) !== i);
    qa("[data-map]", root).forEach(s => s.classList.toggle("bad", s.value !== "" && twice.includes(+s.value)));
    q("#mapTwice", root).hidden = !twice.length;
    return !twice.length;
  };
  const p = dialog(tr("Choose the columns") + ": " + filename, body, [{ label: "Cancel" }, { label: "Continue", cls: "primary", action: async root => {
    if (!check(root)) return false;   // (one column for two fields: not until it's sorted out)
    const mapping = read(root), remember = q("#mapRemember", root).checked, date_order = q("#mapOrder", root).value || null;
    const next = await api("POST", "/api/import", { account_id: acc.id, text, filename, preview: true, mapping, date_order, lang: LANG });
    if (next.needs_mapping) { toast(tr("Choose the Date column, and the Amount column (or Debit and Credit)"), true); return false; }
    setTimeout(() => importReview(acc, filename, text, next, { mapping, remember, date_order }), 0);
    return "continued";
  } }]);
  const root = q("#dlgBody");
  qa("[data-map]", root).forEach(s => s.addEventListener("change", () => check(root)));
  check(root);
  if (back) p.then(r => { if (r !== "continued") setTimeout(back, 0); });
  return p;
}

// How the file's dates are read (audit card 1): decided once for the whole file, shown with one of its
// dates as read. A CSV's is changed (and remembered) with its columns; a QIF's right here.
function importDatesLine(pv) {
  const d = pv.dates;
  if (!d) return "";
  const why = { file: "the file's own dates show it", headings: "from the language of its headings", setting: "from your Date style setting",
    language: "from the language the app is in", chosen: "as you chose", remembered: "remembered for these headings" }[d.why] || "";
  const how = d.order === "dmy" ? "Dates read day first" : "Dates read month first";
  const said = tr(d.sample && d.sample_read ? `${how}: ${d.sample} is read as ${niceDate(d.sample_read)}` : how);
  const pick = pv.csv ? "" : ` <select id="impOrder" class="small" aria-label="${esc(tr("Dates are written"))}">
      <option value="dmy" ${d.order === "dmy" ? "selected" : ""}>${esc(tr("Day first (31/12/2026)"))}</option>
      <option value="mdy" ${d.order === "mdy" ? "selected" : ""}>${esc(tr("Month first (12/31/2026)"))}</option></select>`;
  return `<p class="small imp-dates"><span translate="no">${esc(said)}</span>${why ? ` <span class="muted">(${esc(tr(why))})</span>` : ""}${pick}</p>`;
}

// Lines of a CSV file that aren't entries (the headings again, a total line, a date or amount that
// can't be read: audit card 6), folded away; opened, each with its line number, why, and its text.
function importSkippedList(rows) {
  if (!rows.length) return "";
  const groups = {};
  rows.forEach(r => (groups[r.reason] = groups[r.reason] || []).push(r));
  const many = rows.length > 6;
  const line = r => `<li><span class="muted">${esc(tr(`Line ${r.line}`))}</span>${many ? "" : ` · ${esc(tr(r.reason))}`}
    <code class="imp-raw" translate="no">${esc(r.text)}</code></li>`;
  return `<details class="imp-skipped small"><summary>${esc(tr(`${rows.length} rows skipped`))}</summary>
    <p class="muted">${esc(tr("These lines of the file aren't entries, so they're left out. Nothing to do."))}</p>
    <div style="max-height:24vh;overflow:auto">${many
      ? Object.entries(groups).map(([why, rs]) => `<div><b>${esc(tr(why))}</b> (${rs.length})<ul>${rs.map(line).join("")}</ul></div>`).join("")
      : `<ul>${rows.map(line).join("")}</ul>`}</div></details>`;
}

// Review an import before anything is saved: each row's planned action, which the
// person can change (a match or correction can become a new entry; anything can be skipped).
function importReview(acc, filename, text, pv, extra, kept) {
  const plan = pv.plan || [];
  const desc = it => it.action === "match" ? `Match to your entry: ${niceDate(it.target.date)} ${esc(it.target.payee)} ${fmt(it.target.amount, true)}`
    : it.action === "correct" ? `Update your automatic entry ${niceDate(it.target.date)} ${esc(it.target.payee)} from ${fmt(it.target.amount, true)} to ${fmt(it.amount, true)}`
    : it.action === "add" ? "Add as a new entry"
    : it.action === "error" ? `<span class="pill red">Not imported</span> ${esc(it.why)}` : `Skip: ${esc(it.why || "already there")}`;
  // (a row that only looks like one already in the register can still be added: it may be
  // another one, like a second coffee the same day)
  const opts = it => it.action === "error" ? null : it.action === "skip" ? (it.why === "already in the register" ? [["skip", "Skip"], ["add", "Add anyway"]] : null)
    : [[it.action, it.action === "add" ? "Add" : (it.action === "match" ? "Match" : "Update")], ...(it.action !== "add" ? [["add", "Add as new"]] : []), ["skip", "Skip"]];
  const count = a => plan.filter(p => p.action === a).length;
  const skipped = pv.skipped_rows || [];
  const body = `${pv.changed ? `<p class="notice err">${esc(tr("Your register changed since you reviewed this file, so nothing was imported yet. This is the review again, as things are now."))}</p>` : ""}
    <p class="small">${count("add")} new · ${count("match")} matched · ${count("correct")} automatic entr${count("correct") === 1 ? "y" : "ies"} to update · ${count("skip")} already there${count("error") ? ` · <b>${count("error")} not imported</b>` : ""}${skipped.length ? ` · ${esc(tr(`${skipped.length} rows of the file skipped`))}` : ""}</p>
    ${pv.csv ? `<p class="small imp-cols"><button type="button" class="small" id="impCols">${esc(tr("Check the columns…"))}</button>
      <span class="muted">${esc(tr(pv.csv.remembered ? "Columns remembered for these headings" : (extra && extra.mapping ? "Columns as you chose them" : "Columns matched from the headings")))}</span></p>` : ""}
    ${importDatesLine(pv)}
    ${importSkippedList(skipped)}
    ${pv.file_account && acc.details && acc.details.account_number && !String(acc.details.account_number).endsWith(pv.file_account)
      ? `<p class="small"><span class="pill red">Check</span> This file is for an account ending ${esc(pv.file_account)}, but this account's number ends ${esc(lastFour(acc.details.account_number).slice(-4))}.</p>` : ""}
    <div style="max-height:52vh;overflow:auto"><table class="imp-review"><tr><th>Date</th><th>From the bank</th><th class="num">Amount</th><th>What happens</th></tr>
    ${plan.map(it => `<tr class="${it.action === "skip" ? "muted" : ""}"><td class="small" style="white-space:nowrap">${niceDate(it.date)}</td>
      <td>${esc(it.payee)}${it.memo ? `<div class="small muted">${esc(it.memo)}</div>` : ""}${it.splits ? `<div class="small"><span class="pill plain">${esc(tr("Split"))}</span> ${it.splits.map(s =>
          `<span translate="no">${esc(s.category || tr("(no category)"))}</span> ${fmt(s.amount, true)}`).join(" · ")}</div>` : ""}${it.twin
          ? `<div class="small"><span class="pill amber" title="${esc(tr("Another line of this file has the same date, amount and payee. Both are added: check it isn't a mistake."))}">${esc(tr("Same as another line in this file"))}</span></div>` : ""}</td><td class="num">${fmt(it.amount, true)}</td>
      <td class="small">${desc(it)}${opts(it) ? `<div><select data-imp="${it.i}" aria-label="What to do with ${esc(it.payee)}">${opts(it).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>` : ""}</td></tr>`).join("")}
    </table></div>`;
  const p = dialog("Review import: " + filename, body, [{ label: "Cancel" }, {
    label: "Import these", cls: "primary", action: async root => {
      const choices = {};
      qa("[data-imp]", root).forEach(s => { choices[s.dataset.imp] = s.value; });
      // (the plan reviewed goes with it: when the register changed meanwhile, nothing is written and
      // the review opens again as things are now; audit card 3)
      const r = await api("POST", "/api/import", Object.assign({ account_id: acc.id, text, filename, choices, lang: LANG,
        reviewed: pv.reviewed }, extra || {}));
      if (r.changed) { setTimeout(() => importReview(acc, filename, text, r, extra), 0); return; }
      const parts = [`${r.added} added`];
      if (r.matched) parts.push(`${r.matched} matched to entries you had`);
      if (r.corrected) parts.push(`${r.corrected} automatic entr${r.corrected === 1 ? "y" : "ies"} updated to the bank's amount`);
      if (r.skipped) parts.push(`${r.skipped} already there`);
      if (r.not_imported) parts.push(`${r.not_imported} not imported`);
      if (r.rows_skipped) parts.push(tr(`${r.rows_skipped} rows of the file skipped`));
      let msg = `<p>${parts.join(" · ")}.</p>`;
      if (r.bank_balance != null) {
        const same = r.bank_balance === r.register_balance;
        msg += `<p>The bank's balance on ${niceDate(r.bank_balance_date)}: <b>${fmt(r.bank_balance, true)}</b>; this register on that day: <b>${fmt(r.register_balance, true)}</b>
          ${same ? '<span class="pill green">they match</span>' : '<span class="pill amber">they differ</span>'}</p>
          ${same ? "" : '<p class="small muted">A difference usually means something isn\'t entered yet, or the opening balance needs a look.</p>'}`;
      }
      if (r.file_account && acc.details && acc.details.account_number && !String(acc.details.account_number).endsWith(r.file_account))
        msg += `<p class="small"><span class="pill red">Check</span> The file is for an account ending ${esc(r.file_account)}, but this account's number ends ${esc(lastFour(acc.details.account_number).slice(-4))}.</p>`;
      setTimeout(() => dialog("Import finished", msg, [{ label: "OK", cls: "primary" }]).then(() => render()), 0);
    }
  }]);
  const root = q("#dlgBody");
  // (back from the columns screen without changing them: each row's choice as it was left)
  if (kept) qa("[data-imp]", root).forEach(s => { if (kept[s.dataset.imp]) s.value = kept[s.dataset.imp]; });
  // (a QIF file's date order, changed here: the file is read again that way and reviewed again)
  if (q("#impOrder", root)) q("#impOrder", root).onchange = async e => {
    const date_order = e.target.value;
    const next = await api("POST", "/api/import", { account_id: acc.id, text, filename, preview: true, date_order, lang: LANG });
    const d = q("#dlg");
    d.addEventListener("close", () => setTimeout(() => importReview(acc, filename, text, next, Object.assign({}, extra, { date_order })), 0), { once: true });
    d.close();
  };
  if (q("#impCols", root)) q("#impCols", root).onclick = () => {
    const now = {};
    qa("[data-imp]", root).forEach(s => { now[s.dataset.imp] = s.value; });
    // The same screen as when the headings can't say, with the columns in effect; Continue previews
    // again under the chosen columns, leaving it reopens this review unchanged.
    const cols = { ...pv.csv, mapping: { ...pv.csv.mapping },
      date_order: (extra && extra.date_order) || (pv.dates && ["chosen", "remembered"].includes(pv.dates.why) ? pv.dates.order : "") };
    const d = q("#dlg");
    d.addEventListener("close", () => setTimeout(() => importMapping(acc, filename, text, cols,
      () => importReview(acc, filename, text, pv, extra, now)), 0), { once: true });
    d.close();
  };
  return p;
}

// ---------- BILLS ----------
// A date n months on, on the month's last day when it has no such day (Jan 31: Feb 28 or 29): the
// server's add_months.
function addMonths(iso, n) {
  const [y, m, d] = iso.split("-").map(Number), to = new Date(y, m - 1 + n, 1);
  const day = Math.min(d, new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate());
  return `${to.getFullYear()}-${String(to.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// ---------- a scheduled item from a register entry ----------
// After moving in from another program the schedule is empty: an entry in the register can
// start one. The server works it out (who, how much, the category and the account from the
// entry; how often and the next date from the same payee's other entries in this account),
// then the person checks it in the usual form.
async function scheduleFromEntry(acc, tx) {
  if (tx.xlink_id) {
    // A transfer with another environment: scheduled between the same two accounts, monthly
    // from a month later (change it before saving).
    const next = addMonths(tx.date, 1);
    return editBill(null, "transfer", { kind: "transfer", payee: tx.payee || "Transfer", account_id: acc.id, x_link_id: tx.xlink_id,
      x_dir: tx.amount < 0 ? "out" : "in", to_account_name: tx.x_account_name || "", amount: Math.abs(tx.amount), received: tx.x_amount != null && tx.x_currency !== acc.currency ? Math.abs(tx.x_amount) : null,
      x_env_id: tx.x_env_id, x_account_id: tx.x_account_id, x_currency: tx.x_currency,
      estimate: Math.abs(tx.amount), frequency: "Monthly", next_date: next, memo: tx.memo || "" });
  }
  const g = await GET(`/api/transactions/${tx.id}/schedule-guess`);
  const a = g.already;
  if (a && !(await confirmBox(`${g.start.payee} is already scheduled (${freqLabel(a)}, next ${niceDate(a.next_date)}). Schedule another one?`))) return;
  return editBill(null, g.start.kind, g.start);
}

async function editBill(bill, kind, start) {
  await loadBasics();
  // Accounts shared into this environment for entering, with their bills: they can be
  // scheduled from here too (the item is kept with the shared account).
  const sharedOpts = S.shareCtx ? [] : (await GET("/api/shares/incoming").catch(() => [])).filter(a => a.can_edit && a.include_bills && !a.closed && !a.no_money);
  const shOptions = sel => sharedOpts.length ? `<optgroup label="Shared with this environment">${sharedOpts.map(a =>
    `<option value="sh:${a.share_id}" ${sel === "sh:" + a.share_id ? "selected" : ""}>${esc(a.name)} (shared by ${esc(a.shared_by)})</option>`).join("")}</optgroup>` : "";
  // (start: a new item already filled in, e.g. from a register entry)
  const b = bill || Object.assign({ kind: kind || "bill", payee: "", amount: 0, estimate: 0, amount_mode: "fixed", average_count: 12,
    frequency: "Monthly", next_date: todayISO(), account_id: (S.accounts[0] || {}).id }, start || {});
  // What the pickers offer, and the item's own accounts (always shown, offered or not). A transfer with
  // another environment is shown from the side the money leaves, whichever of its halves was opened.
  const scope = await pickScope(), pairs = {};
  // A card's monthly payment (kept by the card's details): where it comes from can be changed
  // here too, and the card's details follow. It always goes to the card.
  const card = !!(bill && bill.kind === "transfer" && (bill.card_account_id || bill.x_card));
  const cardName = card ? (bill.card_account_id ? (S.accounts.find(a => a.id === bill.card_account_id) || {}).name : bill.to_account_name) || "" : "";
  const xb = !!b.x_link_id && !card && !!S.shareCtx;   // (through a shared account: its ends stay as they are)
  const cross = !!b.x_link_id && !card && !S.shareCtx, arriving = cross && b.x_dir === "in";
  const locked = bill && CROSS_NOTE[b.x_block] || "";
  const varies = b.amount_mode === "average";
  const here = b.estimate != null ? b.estimate : b.amount;
  const est = arriving && b.received ? b.received : here, arrives = arriving ? (b.received ? here : 0) : b.received;
  const hist = b.history || [];
  const mineV = pickVal(S.shareCtx ? S.shareCtx.env_id : S.env, b.account_id), otherV = cross ? pickVal(b.x_env_id, b.x_account_id) : pickVal(S.shareCtx ? S.shareCtx.env_id : S.env, b.to_account_id);
  let fromV = arriving ? otherV : mineV;
  const toV = arriving ? mineV : otherV;
  const names = { [mineV]: b.account_name || (S.accounts.find(a => a.id === b.account_id) || {}).name, [otherV]: cross ? b.x_account_name || b.to_account_name : b.to_account_name };
  if (!bill && !start && !(pickOf(scope, fromV) || {}).a) {
    const g = scope.find(x => x.list.some(a => !a.closed));
    fromV = g ? pickVal(g.env, g.list.find(a => !a.closed).id) : "";
  }
  // (one of the item's own accounts the view doesn't offer still shows)
  // Cards kept as details only, which nothing else offers: a bill can pay one, or be charged to one (then
  // it only reminds, as with no account).
  const cards = v => scope.map(g => ({ g, list: (g.cards || []).filter(a => !a.closed || pickVal(g.env, a.id) === v) })).filter(x => x.list.length);
  const cardOpts = v => cards(v).flatMap(({ g, list }) => list.map(a => { const k = pickVal(g.env, a.id);
    return `<option value="${k}" ${k === v ? "selected" : ""} translate="no">${esc(a.name)}${g.env === S.env ? "" : ` (${esc(g.name)})`}</option>`; })).join("");
  const isCharge = v => cards(v).some(({ g, list }) => list.some(a => pickVal(g.env, a.id) === v));
  const chargeOpts = v => cards(v).length ? `<optgroup id="chargeTo" label="${esc(tr("Charged to a card kept as details only (reminder only)"))}">${cardOpts(v)}</optgroup>` : "";
  const paysV = b.x_card ? pickVal(...b.x_card.split(":")) : pickVal(S.env, b.card_account_id);
  // (a card it pays already, in an environment out of view or out of reach: still shown, and kept)
  const paysKept = b.kind === "bill" && paysV && !isCharge(paysV) ? `<option value="${paysV}" selected translate="no">${esc(b.to_account_name || "")}</option>` : "";
  const own = v => v && names[v] && !isCharge(v) && !((pickOf(scope, v) || {}).a) ? `<option value="${v}" selected translate="no">${esc(names[v])}</option>` : "";
  const fromOpts = v => own(v) + pickOptions(scope, v);
  const toOpts = async (from, v) => {
    const ok = String(from).startsWith("sh:") ? (a, g) => g.env === S.env : await pickPairs(scope, from, pairs);
    const f = pickOf(scope, from), kept = own(v), opts = pickOptions(scope, v, ok);
    return `${/ selected /.test(kept + opts) ? "" : '<option value="" selected>(choose the account)</option>'}${kept}${opts}${!f || f.env === S.env ? shOptions("") : ""}`;
  };
  const firstTo = await toOpts(fromV, toV);
  // No account: only a reminder. Offered for a bill, and for what is one already.
  const noneOpt = b.reminder || !S.shareCtx ? `<option value="" id="noAcct" ${fromV ? "" : "selected"}>${esc(tr("No account (reminder only)"))}</option>` : "";
  // Categories are each environment's own: the ones offered are those of the account's environment.
  let cats = S.cats, catEnv = (pickOf(scope, fromV) || {}).env || S.env;
  const catsOf = async env => env === S.env || S.shareCtx ? S.cats : api("GET", "/api/categories", undefined, { env_id: env });
  if (!S.shareCtx && catEnv !== S.env) cats = await catsOf(catEnv);
  const withCats = fn => { const k = S.cats; S.cats = cats; try { return fn(); } finally { S.cats = k; } };
  const body = `<div class="form">
    <div><label>Type</label><select name="kind" ${card ? "disabled" : ""}>${BILL_KINDS.map(([k, l]) => `<option value="${k}" ${b.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="wide"><label>Pay to / receive from</label><input name="payee" value="${esc(b.payee)}" list="pl"></div>
    <div class="wide paycheckf" style="grid-column:1/-1"><label class="check"><input type="checkbox" name="paycheck" ${b.paycheck ? "checked" : ""}> This is a paycheck</label>
      <div class="small muted" style="margin-left:24px">The amount is your take-home pay (what reaches the account). When it comes in, record just that, or add the paystub too: gross pay and deductions.</div></div>
    <div class="top"><label id="amtLabel">${varies ? "Starting estimate (optional)" : "Amount"}</label>
      <input name="amount" class="num" value="${est ? dollars(est) : ""}" placeholder="${varies ? "none yet" : "0.00"}">
      <div class="small muted" id="avgNote" style="margin-top:3px">${varies && hist.length ? `Average of the last ${hist.length}: <a href="#" class="avglink" id="avgOpen">${fmt(b.amount, true)}</a>` :(varies ? "Used until the first payment is recorded; after that the average takes over." : "")}</div></div>
    ${card ? `<div class="top"><label>Pay from</label><select name="account_id">${b.reminder ? noneOpt + chargeOpts(fromV) : ""}${fromOpts(fromV)}</select></div>
      <div class="top"><label>To the card</label><div style="padding:6px 0"><b>${esc(cardName)}</b></div></div>
      <div class="wide small muted" style="grid-column:1/-1;margin-bottom:4px">The card's monthly payment: what you change here (where it comes from, the amount, the day) changes the card's details too.</div>`
    : xb ? `<div class="wide" style="grid-column:1/-1"><label>Between</label><div style="padding:6px 0"><b>${esc(S.accounts.find(a => a.id === b.account_id)?.name || "")}</b>
        ${b.x_dir === "out" ? "→" : "←"} <b>${esc(b.to_account_name || "")}</b> <span class="small muted">(the accounts of a transfer with another environment can't be changed; delete it and schedule a new one instead)</span></div></div>`
      : `<div class="top"><label>Account</label><select name="account_id">${noneOpt}${fromOpts(fromV)}${chargeOpts(fromV)}${shOptions("")}</select>
      <div class="small muted" id="noAcctNote" style="margin-top:3px" hidden>It comes due and keeps what you paid. Nothing is added to any account.</div></div>
    ${paysKept || cards(paysV).length ? `<div class="top cardpaysf"><label>Card this pays <span class="muted">(optional)</span></label><select name="card_account_id"><option value="">${esc(tr("(not a card kept as details only)"))}</option>${paysKept}${cardOpts(paysV)}</select>
      <div class="small muted" style="margin-top:3px"><a href="#" id="cardJump" hidden>See the card's details</a></div></div>` : ""}
    <div class="xfer top"><label>To account</label><select name="to_account_id">${firstTo}</select></div>
    <div class="xcur top" style="display:none"><label id="xcurLabel">Usually arrives</label><input name="received" class="num" placeholder="optional" value="${arrives ? dollars(arrives) : ""}">
      <div class="small muted">The two accounts are in different currencies: what usually arrives (you can change it each time).</div></div>
    <div class="splitf wide" style="grid-column:1/-1">
      <div id="billSplits"></div>
      <div class="destfoot"><button type="button" class="small" id="addSplit" title="Paid into more than one account (direct deposit split between accounts)">+ Add an account</button>
        <span id="splitTotal"></span></div></div>`}
    <div class="catf wide"><label>Category</label><select name="category_id">${withCats(() => catOptions(b.category_id, { full: true }))}</select>
      <div class="small muted" id="budgetHint" style="margin-top:3px"></div></div>
    <div><label>How often</label><select name="frequency">${S.meta.frequencies.map(f => `<option ${f === b.frequency ? "selected" : ""}>${f}</option>`).join("")}</select></div>
    <div><label>Next date</label><input type="date" name="next_date" value="${b.next_date}"></div>
    <div class="wide" style="grid-column:1/-1">${moreFold("bill", `
      <div style="margin:4px 0 8px"><label>Is it usually the same amount each time?</label>
        <label class="check"><input type="radio" name="amount_mode" value="fixed" ${varies ? "" : "checked"}> Yes, it's the same each time</label>
        <label class="check"><input type="radio" name="amount_mode" value="average" ${varies ? "checked" : ""}> No, the amount varies: expect the average of the last
          <input name="average_count" class="num" style="width:56px" value="${b.average_count || 12}"> payments</label></div>
      <div class="lastday" style="margin-bottom:8px"><label class="check"><input type="checkbox" name="last_day" ${b.last_day ? "checked" : ""}>
        On the last day of the month</label><div class="small muted">For things like interest posted at month end: the 28th, 29th, 30th or 31st, whichever is last.</div></div>
      <div style="margin-bottom:8px"><label>Memo</label><input name="memo" style="width:100%" value="${esc(b.memo || "")}"></div>
      ${card ? "" : `<div class="payurlf" style="margin-bottom:8px"><label>Website to pay it</label><input name="pay_url" type="url" inputmode="url" style="width:100%" placeholder="https://www.example.com" value="${esc(b.kind === "bill" ? b.pay_url || "" : "")}"></div>`}
      ${autoFields(b)}`, varies || b.last_day || b.memo || b.auto || (!card && b.kind === "bill" && b.pay_url))}</div>
  </div><datalist id="pl">${S.payees.map(p => `<option value="${esc(p.name)}">`).join("")}</datalist>`;
  const btns = [{ label: locked ? "Close" : "Cancel" }];
  if (bill && !locked) btns.unshift({ label: "Delete", cls: "danger", action: async () => { if (!(await confirmBox("Delete this scheduled item?"))) return false; await api("DELETE", "/api/bills/" + b.id); render(); } });
  if (!locked) btns.push({ label: "Save", cls: "primary", action: async root => {
    const f = formData(root);
    // The other accounts a deposit goes into, each with its amount: set, or the average.
    readSplits();
    Object.keys(f).filter(k => k.startsWith("split_")).forEach(k => delete f[k]);
    if (!xb) f.splits = f.kind === "deposit" ? splits.filter(x => x.account_id || parseAmount(x.amount) > 0)
      .map(x => ({ id: x.id || null, account_id: +x.account_id || null, amount: x.amount, amount_mode: x.amount_mode })) : [];
    if (xb) { f.kind = "transfer"; delete f.account_id; delete f.to_account_id; }
    if (xb && !bill) Object.assign(f, { account_id: b.account_id, x_link_id: b.x_link_id, x_dir: b.x_dir });   // (new: its two ends)
    if (card) { f.kind = "transfer"; f.splits = []; delete f.to_account_id; }
    if (f.kind !== "bill" && "pay_url" in f) f.pay_url = "";   // (only a bill is paid on a website)
    const pays = f.kind === "bill" && !S.shareCtx ? pickOf(scope, f.card_account_id) : null;
    delete f.card_account_id;
    if (f.kind === "bill" && q("[name=card_account_id]", root)) Object.assign(f, { card_account_id: pays ? pays.id : null, card_env_id: pays ? pays.env : null });
    const from = String(f.account_id || ""), to = String(f.to_account_id || "");
    const shOf = v => v.startsWith("sh:") ? sharedOpts.find(a => a.share_id == v.slice(3)) : null;
    const sFrom = shOf(from), sTo = f.kind === "transfer" ? shOf(to) : null;
    if (sFrom || sTo) {
      // Kept with the shared account (its owner sees it too).
      const sh = sFrom || sTo;
      const body = { ...f };
      if (f.kind !== "transfer") body.account_id = sh.id;
      else if (sFrom && sTo) {
        if (sFrom.env_id !== sTo.env_id) throw new Error("Those two shared accounts belong to different people's environments");
        Object.assign(body, { account_id: sFrom.id, to_account_id: sTo.id });
      } else if (sFrom) Object.assign(body, { account_id: sFrom.id, to_account_id: "", x_account_id: +to, x_dir: "out" });
      else Object.assign(body, { account_id: sTo.id, to_account_id: "", x_account_id: +from, x_dir: "in" });
      delete body.splits;   // (one account only, there)
      delete body.card_account_id; delete body.card_env_id;
      await api("POST", "/api/bills", body, sh);
      if (bill && !bill._sh) await api("DELETE", "/api/bills/" + b.id);   // moved to the shared account
      toast("Saved"); render();
      return;
    }
    // The item is kept in the environment of its account (the server moves it there when that changed).
    if (!S.shareCtx && !xb) {
      const a = pickOf(scope, from), t = f.kind === "transfer" && !card ? pickOf(scope, to) : null;
      Object.assign(f, { account_env_id: a ? a.env : S.env, account_id: a ? a.id : null });
      if (!card) Object.assign(f, { to_env_id: t ? t.env : null, to_account_id: t ? t.id : null });
    }
    if (bill) await api("PUT", "/api/bills/" + b.id, f); else await api("POST", "/api/bills", f);
    toast("Saved"); render();
  } });
  const p = dialog(locked ? "Scheduled item" : bill ? "Change scheduled item" : "Schedule a bill or deposit",
    (locked ? `<p class="notice" id="crossNote">${esc(tr(locked))}</p>` : "") + body, btns);
  if (q("#avgOpen")) q("#avgOpen").onclick = e => { e.preventDefault(); averageCard(b.payee || "", hist); };
  const ks = q("#dlgBody [name=kind]");
  // Paid into more than one account: one line per other account, with its amount, set or
  // averaged from what it got before (the main account's is above).
  const splits = (b.splits || []).map(x => ({ id: x.id, account_id: x.account_id,
    amount: x.estimate ? dollars(x.estimate) : (x.amount_mode === "average" ? "" : dollars(x.amount)), amount_mode: x.amount_mode,
    avg: x.amount_mode === "average" && (x.history || []).length ? x.amount : null }));
  function readSplits() {
    qa("#billSplits [data-si]").forEach(r => {
      const x = splits[+r.dataset.si];
      x.account_id = q("select.sp-acct", r).value; x.amount = q("input.sp-amt", r).value; x.amount_mode = q("select.sp-mode", r).value;
    });
  }
  function drawSplits() {
    const main = pickOf(scope, (q("#dlgBody [name=account_id]") || {}).value) || {}, list = main.g ? main.g.list : S.accounts.filter(a => !a.no_money);
    q("#billSplits").innerHTML = splits.length ? `<div class="destline desthead4"><label>Also deposited into</label><label class="num">Amount</label><label>Each time</label><span></span></div>` +
      splits.map((x, i) => `<div class="destline4" data-si="${i}">
        <select class="sp-acct" name="split_${i}_account" aria-label="Also deposited into"><option value="">(choose the account)</option>${list.filter(a => a.id !== main.id && !a.liability && (!a.closed || a.id == x.account_id))
          .map(a => `<option value="${a.id}" ${a.id == x.account_id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>
        <input class="sp-amt num" name="split_${i}_amount" inputmode="decimal" value="${esc(x.amount || "")}" placeholder="${x.amount_mode === "average" ? "estimate" : "0.00"}" aria-label="Amount"
          title="${x.amount_mode === "average" ? (x.avg != null ? tr("Average so far") + ": " + fmt(x.avg, true) : "Starting estimate, until the first one is recorded") : ""}">
        <select class="sp-mode" name="split_${i}_mode" aria-label="Each time"><option value="fixed" data-en="Set amount" ${x.amount_mode !== "average" ? "selected" : ""}>Set amount</option>
          <option value="average" data-en="Average" ${x.amount_mode === "average" ? "selected" : ""}>Average</option></select>
        <button type="button" class="tiny" data-delsplit="${i}" title="Remove this account" aria-label="Remove this account">✕</button></div>`).join("") : "";
    qa("#billSplits [data-delsplit]").forEach(bt => bt.onclick = () => { readSplits(); splits.splice(+bt.dataset.delsplit, 1); drawSplits(); });
    qa("#billSplits input, #billSplits select").forEach(x => { x.addEventListener("input", splitTotal); x.addEventListener("change", () => { readSplits(); drawSplits(); }); });
    splitTotal();
  }
  function splitTotal() {
    const box = q("#splitTotal"); if (!box) return;
    if (!splits.length) { box.textContent = ""; return; }
    let tot = amountCents(q("#dlgBody [name=amount]").value) || 0;
    qa("#billSplits [data-si]").forEach(r => {
      const x = splits[+r.dataset.si], v = amountCents(q("input.sp-amt", r).value) || 0;
      tot += v || (x.avg || 0);
    });
    box.innerHTML = `${esc(tr("Total"))} <b>${fmt(tot, true)}</b>`;
  }
  if (q("#addSplit")) {
    q("#addSplit").onclick = () => { readSplits(); splits.push({ account_id: "", amount: "", amount_mode: "fixed" }); drawSplits();
      const r = qa("#billSplits select.sp-acct"); if (r.length) r[r.length - 1].focus(); };
    q("#dlgBody [name=amount]").addEventListener("input", splitTotal);
    drawSplits();
  }
  if (xb) { ks.value = "transfer"; ks.disabled = true; }
  const upd = () => {
    // "No account" is a bill's (or that of a transfer whose account was deleted): any other kind needs one.
    // So is a card kept as details only, as what it's charged to.
    const as = q("#dlgBody [name=account_id]"), no = q("#noAcct"), ch = q("#chargeTo");
    if (as && no) {
      no.hidden = no.disabled = !(card || ks.value === "bill" || (b.reminder && b.kind === ks.value));
      if (ch) ch.hidden = ch.disabled = no.disabled;
      const reminds = !as.value || isCharge(as.value);
      if (no.disabled && reminds) { const o = [...as.options].find(y => y.value && !isCharge(y.value)); if (o) { as.value = o.value; as.dispatchEvent(new Event("change")); return; } }
      const note = q("#noAcctNote");
      if (note) {
        // (a transfer into a card with a register: marking it paid adds the payment there)
        const to = ks.value === "transfer" && !as.value ? pickOf(scope, q("#dlgBody [name=to_account_id]").value) : null;
        const paysCard = !!to && (to.a ? CARD_TYPES.includes(to.a.type) : !!b.pays_card && to.id === b.to_account_id);
        note.hidden = !reminds;
        note.textContent = tr(paysCard ? "It comes due, and marking it paid adds the payment to the card. Nothing is taken from any account."
          : "It comes due and keeps what you paid. Nothing is added to any account.");
      }
      qa("#dlgBody .autoenterf").forEach(y => { y.style.display = reminds ? "none" : ""; });
    }
    const cp = q("#dlgBody .cardpaysf");
    if (cp) { cp.style.display = ks.value === "bill" ? "" : "none"; q("#cardJump").hidden = !isCharge(q("select", cp).value); }
    const x = q("#dlgBody .xfer"); if (x) x.style.display = ks.value === "transfer" ? "" : "none";
    q("#dlgBody .catf").style.display = ks.value === "transfer" ? "none" : "";
    q("#dlgBody .paycheckf").style.display = ks.value === "deposit" ? "" : "none";
    const sp = q("#dlgBody .splitf"); if (sp) sp.style.display = ks.value === "deposit" ? "" : "none";
    const pu = q("#dlgBody .payurlf"); if (pu) pu.style.display = ks.value === "bill" ? "" : "none";
    // A transfer between two currencies: what usually arrives.
    const xc = q("#dlgBody .xcur");
    if (xc) {
      const cur = name => { const v = q(`#dlgBody [name=${name}]`).value, x = pickOf(scope, v);
        return x && x.a ? x.a : (cross && v === otherV && b.x_currency ? { currency: b.x_currency } : null); };
      const fa = cur("account_id"), ta = cur("to_account_id");
      const two = ks.value === "transfer" && fa && ta && fa.currency !== ta.currency;
      xc.style.display = two ? "" : "none";
      if (two) q("#xcurLabel").textContent = `${tr("Usually arrives")} (${ta.currency})`;
      else if (fa || ks.value !== "transfer") q("#dlgBody [name=received]").value = "";
    }
    payLabel();
  };
  ["account_id", "to_account_id"].forEach(n => { const s = q(`#dlgBody [name=${n}]`); if (s) s.addEventListener("change", () => { upd(); hint(); }); });
  const paysSel = q("#dlgBody [name=card_account_id]");
  if (paysSel) {
    paysSel.addEventListener("change", upd);
    q("#cardJump").onclick = async e => {
      e.preventDefault();
      const c = pickOf(scope, paysSel.value);
      document.getElementById("dlg").close();
      await goEnv(c.env); location.hash = "#/accounts/" + c.id;
    };
  }
  const mainSel = q("#dlgBody [name=account_id]"), toSel = q("#dlgBody [name=to_account_id]"), catSel = q("#dlgBody [name=category_id]");
  if (mainSel) mainSel.addEventListener("change", async () => {
    const v = mainSel.value, env = (pickOf(scope, v) || {}).env || S.env, moved = !S.shareCtx && env !== catEnv;
    if (moved) {   // (another environment: its own categories, the same one by name; its own accounts)
      const was = withCats(() => { const c = cats.find(x => x.id === +catSel.value); return c && catFull(c); });
      const next = await catsOf(env).catch(() => []);
      if (mainSel.value !== v) return;
      cats = next; catEnv = env;
      catSel.innerHTML = withCats(() => catOptions((cats.find(c => catFull(c) === was) || {}).id, { full: true }));
      hint();
    }
    if (q("#billSplits")) { readSplits(); if (moved) splits.forEach(x => { x.id = null; x.account_id = ""; }); drawSplits(); }
    if (toSel) {
      const html = await toOpts(v, toSel.value);
      if (mainSel.value === v) { toSel.innerHTML = html; upd(); }
    }
  });
  // A paycheck's amount is its take-home pay (also as the average, when it varies).
  const payLabel = () => {
    const pc = q("#dlgBody [name=paycheck]").checked && ks.value === "deposit";
    const varies = (q("#dlgBody [name=amount_mode]:checked") || {}).value === "average";
    q("#amtLabel").textContent = varies ? (pc ? "Starting take-home estimate (optional)" : "Starting estimate (optional)") : (pc ? "Take-home pay" : "Amount");
  };
  q("#dlgBody [name=paycheck]").addEventListener("change", payLabel);
  // Says whether this item will count in the Budget's expected income or planned
  // spending: deposits need an income category, bills a spending one.
  const hint = () => {
    const h = q("#budgetHint"); if (!h) return;
    const k = ks.value, cid = +q("#dlgBody [name=category_id]").value;
    const c = cats.find(x => x.id === cid);
    const want = k === "deposit" ? "income" : "expense";
    const varies = (q("#dlgBody [name=amount_mode]:checked") || {}).value === "average";
    const noEst = varies && !(parseAmount(q("#dlgBody [name=amount]").value) > 0) && !hist.length;
    if (k === "transfer" || k === "loan") { h.textContent = ""; return; }
    const at = (q("#dlgBody [name=account_id]") || { value: 1 }).value;
    if (!at || isCharge(at)) { h.textContent = "Not counted in your Budget: nothing is added to any account."; return; }
    if (c && c.kind === want) {
      h.textContent = `Counts toward ${k === "deposit" ? "expected income" : "planned spending"} in your Budget` +
        (noEst ? " once the first one is entered (or give a starting estimate)." : ".");
    } else {
      h.textContent = k === "deposit"
        ? "Pick an income category (for example Investment Income : Interest) to count it in your Budget's expected income."
        : "Pick a spending category to count it in your Budget's planned spending.";
    }
  };
  ks.onchange = () => { upd(); hint(); }; upd();
  wireAutoFields();
  // "Last day of the month" only makes sense for schedules counted in months; ticking it
  // moves the next date to the end of its month.
  const fq = q("#dlgBody [name=frequency]"), ld = q("#dlgBody [name=last_day]"), nd = q("#dlgBody [name=next_date]");
  const lastDayRow = () => { q("#dlgBody .lastday").style.display = MONTH_BASED.includes(fq.value) ? "" : "none"; };
  fq.addEventListener("change", lastDayRow); lastDayRow();
  // Made from a register entry (Make Recurring): the entry is the latest occurrence, so the next
  // date is a period after it, worked out again when How often changes.
  if (b._anchor_tx) fq.addEventListener("change", async () => {
    try { nd.value = (await GET(`/api/transactions/${b._anchor_tx}/recurring?frequency=${encodeURIComponent(fq.value)}`)).next_date; }
    catch (e) { }
  });
  ld.addEventListener("change", () => {
    if (!ld.checked || !nd.value) return;
    const [y, m] = nd.value.split("-").map(Number);
    nd.value = `${y}-${String(m).padStart(2, "0")}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  });
  q("#dlgBody [name=category_id]").addEventListener("change", hint);
  q("#dlgBody [name=amount]").addEventListener("input", hint);
  qa("#dlgBody [name=amount_mode]").forEach(r => r.onchange = () => {
    const v = r.value === "average";
    payLabel();
    q("#avgNote").textContent = v ? "Used until the first payment is recorded; after that the average takes over." : "";
    hint();
  });
  hint();
  if (locked) qa("#dlgBody input, #dlgBody select, #dlgBody textarea, #dlgBody button").forEach(x => { x.disabled = true; });
  return p;
}

// Automatic items: they happen by themselves (autopay, automatic transfer, direct
// deposit). Marked with ⟳; optionally MoneyThistle records them on their date.
function autoFields(b) {
  return `<div class="wide auto-box" style="grid-column:1/-1">
    <label class="check"><input type="checkbox" name="auto" ${b.auto ? "checked" : ""}> It happens automatically <span class="small muted">(autopay, automatic transfer, direct deposit)</span></label>
    <label class="check autoenterf" style="margin-left:24px"><input type="checkbox" name="auto_enter" ${b.auto_enter ? "checked" : ""}> Record it in the register for me on its date</label>
    <div class="small muted autoenterf" style="margin-left:24px">Entered at the expected amount (an amount that varies uses its average); change it in the register if the real amount differs.</div></div>`;
}
function wireAutoFields() {
  const a = q("#dlgBody [name=auto]"), e = q("#dlgBody [name=auto_enter]");
  if (!a || !e) return;
  const upd = () => { e.disabled = !a.checked; if (!a.checked) e.checked = false; e.closest("label").style.opacity = a.checked ? "" : ".5"; };
  a.addEventListener("change", upd); upd();
}
function autoPill(b) {
  if (!b.auto) return "";
  return ` <span class="pill auto" title="${b.auto_enter ? "Happens automatically; MoneyThistle records it on its date" : "Happens automatically (you still record it)"}"><span aria-hidden="true">⟳</span> automatic${b.auto_enter ? ", recorded for you" : ""}</span>`;
}

// An item with no paying account, or charged to a card kept as details only, only reminds (the server says so: "reminder"): it's marked paid, and
// nothing is added anywhere.
const itsAccount = b => b.reminder && !b.account_id ? tr("No account") : b.account_name || "";
function reminderPill(b) {
  return b.reminder ? ` <span class="pill plain" title="${b.account_id ? "Its card is kept as details only: mark it paid and nothing is added to that card"
    : b.pays_card ? "No account pays it here: mark it paid and only the card it pays changes"
    : b.kind === "loan" ? "No account pays it here: mark it paid and only the loan and its escrow account change"
    : "No account pays it here: mark it paid and nothing is added to any account"}">reminder</span>` : "";
}

// How often, saying so when it falls on the last day of the month.
const MONTH_BASED = ["Monthly", "Every other month", "Every three months", "Twice a year", "Yearly", "Every other year"];
function freqLabel(b) { return (b.frequency || "") + (b.last_day ? ", last day of the month" : ""); }

// Scheduled items at a glance: money in (green, +), money out (orange, −), moved
// between your own accounts (blue, ⇄), as a tag and a colored edge on the row. The
// symbols carry the meaning too, for anyone who can't tell the colors apart.
const KIND_LOOK = {
  in: { cls: "green", sym: "+", tip: "Money coming in" },
  out: { cls: "out", sym: "−", tip: "Money going out" },
  move: { cls: "move", sym: "⇄", tip: "Moving money between your accounts" },
};
// A payment into a card is a transfer and a bill at once: both tags, the bill's color.
const isCardPay = b => !!(b && (b.to_card || b.card_account_id || b.x_card));
function kindOf(b) { return b.kind === "deposit" ? "in" : (b.kind === "transfer" && !isCardPay(b) ? "move" : "out"); }
function kindPill(b, labelOverride) {
  if (!labelOverride && isCardPay(b) && b.kind === "transfer") {
    const o = KIND_LOOK.out, m = KIND_LOOK.move;
    return `<span class="pill ${o.cls}" title="${o.tip}"><span class="ksym" aria-hidden="true">${o.sym}</span> ${esc(tr("bill"))}</span> <span class="pill ${m.cls}" title="${m.tip}"><span class="ksym" aria-hidden="true">${m.sym}</span> ${esc(tr("transfer"))}</span>`;
  }
  const label = labelOverride || (b.kind === "loan" ? "loan payment" : b.kind);
  const k = KIND_LOOK[kindOf(b)];
  return `<span class="pill ${k.cls}" title="${k.tip}"><span class="ksym" aria-hidden="true">${k.sym}</span> ${esc(label)}</span>`;
}

// "≈" marks amounts that are an average of past payments, not a fixed amount.
function billAmount(b, signed) {
  if (b.splits && b.splits.length) {
    // (one account per line, each kept on its line)
    const part = (name, amt, avg) => `<div class="splitpart" style="white-space:nowrap"><span translate="no">${esc(name)}</span> ${avg ? "≈ " : ""}${fmt(amt, true)}</div>`;
    return `${fmt(b.split_total)}<div class="small muted">${part(b.account_name, b.amount, b.amount_mode === "average")}${
      b.splits.map(x => part(x.account_name, x.amount, x.amount_mode === "average")).join("")}</div>`;
  }
  const v = b.kind === "deposit" || b.x_dir === "in" ? b.amount : -b.amount;
  if (b.amount_mode !== "average") return fmt(v);
  const n = (b.history || []).length;
  return `<span title="${n ? `Average of the last ${n} payment${n === 1 ? "" : "s"}` : "Starting estimate"}">≈ ${b.amount ? fmt(v) : '<span class="muted">?</span>'}</span>`;
}

// The account an entered bill or deposit goes into, this once (Mike: a paycheck deposited to
// Savings one month). Prefilled with the item's own account, which this never changes (that's
// in the item's Edit card, and it's what Looking ahead projects). Not for transfers.
function occAccountPicker(occ) {
  if (!["bill", "deposit"].includes(occ.kind) || occ.x_link_id || occ._sh) return "";
  const list = accountsHere(occ.account_id);
  return `<div><label>Account</label><select name="account_id">${list.map(a =>
    `<option value="${a.id}" ${a.id == occ.account_id ? "selected" : ""} translate="no">${esc(a.name)}</option>`).join("")}</select></div>`;
}
// An amount that varies, in a record dialog: where the figure filled in comes from.
function variesNote(occ) {
  return occ.amount_mode === "average" ? `<p class="small muted">This amount varies. ${(occ.history || []).length
      ? `Filled in with the average of the last ${occ.history.length} (${occ.history.map(h => fmt(h.amount, true)).join(", ")}).`
      : (occ.amount ? "Filled in with your starting estimate." : "")} Type what you actually paid; it goes into the average for next time.</p>` : "";
}
// A reminder's Enter: how much and when, for its history and its average. Nothing is posted.
function markPaid(id, occ) {
  const card = occ.pays_card ? occ.to_account_name : null;   // (a transfer into a card here: its side is entered)
  const cur = card && S.accounts.find(a => a.id === occ.to_account_id);
  return dialog("Mark paid: " + (occ.payee || tr("Transfer")), `${card ? `<p>This adds the payment to <b translate="no">${esc(card)}</b> and moves the schedule to the next date. Nothing is taken from any account.</p>
    ${occ.received ? `<p class="small muted"><span>The card gets what usually arrives:</span> <b>${fmt(occ.received, true, cur || undefined)}</b></p>` : ""}`
    : "<p>This keeps what you paid and moves the schedule to the next date. Nothing is added to any account.</p>"}
    <div class="form"><div><label>Date</label><input type="date" name="date" value="${occ.date || occ.next_date}"></div>
    <div><label>Amount${occ.amount_mode === "average" ? " this time" : ""}</label><input name="amount" class="num" value="${occ.amount ? dollars(occ.amount) : ""}" placeholder="0.00"></div></div>
    ${variesNote(occ)}`, [...bankButton(occ), { label: "Cancel" }, ...skipButton(occ), {
    label: "Mark paid", cls: "primary", action: async root => {
      await api("POST", `/api/bills/${id}/enter`, formData(root));
      toast("Marked paid"); render();
    }
  }]);
}
async function enterBill(id, occ) {
  if (!occ) { const all = await GET("/api/bills"); occ = all.bills.find(b => b.id == id); }
  if (occ.kind === "loan") return payLoan(occ.loan_account_id, occ);
  if (occ.reminder) return markPaid(id, occ);
  const payAcc = S.accounts.find(a => a.id == occ.account_id);
  if (occ.kind === "deposit" && occ.paycheck && payAcc && !occ._sh && !occ._env) return enterPaycheck(id, occ, payAcc);
  const picker = occAccountPicker(occ);
  // A payment into a card kept by statement balance (the card's own payment, a plain transfer
  // into it, or one from another environment): its statement can go in with the payment.
  const stmt = occ.card_mode === "statement";
  // A transfer between accounts in two currencies: what arrived this time.
  // (with another environment, the other account's: what left it, when the money arrives here)
  const toAcc = occ.kind !== "transfer" ? null : occ.x_link_id ? (occ.x_currency ? { name: occ.x_account_name, currency: occ.x_currency } : null)
    : S.accounts.find(a => a.id == occ.to_account_id);
  const arriving = !!occ.x_link_id && occ.x_dir === "in";
  const twoCur = toAcc && payAcc && toAcc.currency !== payAcc.currency;
  // Split by category this time (Package E): bills and deposits only (a payment to a creditor that
  // isn't an account here is a bill like any other). Never a transfer (a card payment is one: the
  // card's own register has the categories), a loan payment or a paycheck. The item stays one
  // category; the categories of its last split come back, with blank amounts.
  const catSplit = (occ.kind === "bill" || occ.kind === "deposit") && !occ.paycheck && !occ.x_link_id && !(occ.card_account_id && occ.kind === "transfer") && !stmt;
  let memory = [];
  try { memory = JSON.parse(occ.split_cats || "[]") || []; } catch (e) { memory = []; }
  // A card payment carrying the card's statement (a card here): the statement can be split the same way.
  const payTo = occ.card_account_id || (occ.kind === "transfer" && !occ.x_link_id ? occ.to_account_id : null);
  const stmtCard = stmt && payTo && !occ.x_link_id ? S.accounts.find(a => a.id == payTo) : null;
  const p = dialog("Record " + (occ.payee || "this item"), `<p>${picker ? "This adds the transaction to the account chosen below and moves the schedule to the next date."
      : `This adds the transaction to <b>${esc(occ.account_name)}</b> and moves the schedule to the next date.`}</p>
    ${twoCur ? `<div class="notice" style="margin:0 0 10px"><div class="form"><div><label class="req">${esc(tr(arriving ? "Amount that left" : "Amount received"))} (${toAcc.currency})</label>
      <input name="received" class="num" placeholder="0.00" value="${occ.received ? dollars(occ.received) : guessReceived(payAcc.currency, toAcc.currency, occ.amount || 0)}"></div></div>
      <div class="small muted" style="margin-top:4px">${esc(tr(arriving ? `${payAcc.name} and ${toAcc.name} are in different currencies: enter what actually left ${toAcc.name}.`
        : `${payAcc.name} and ${toAcc.name} are in different currencies: enter what actually arrived in ${toAcc.name}.`))}</div></div>` : ""}
    ${stmt ? `<div class="notice" style="margin:0 0 10px"><div class="form">
      <div><label>Statement balance <span class="muted">(from this statement)</span></label><input name="statement_balance" class="num" placeholder="${occ.card_owed ? dollars(occ.card_owed) : "0.00"}">
        <label class="check small" style="margin-top:4px" title="The statement shows a credit (a refund or return bigger than what you owe)"><input type="checkbox" name="statement_in_favor"> In my favor (a credit)</label></div>
      <div><label>Statement closing date</label><input type="date" name="statement_date" value=""></div></div>
      <div class="small muted" style="margin-top:4px">Fill it in and the card first owes this amount (on the closing date${occ.statement_day ? `, the ${ordinal(occ.statement_day)}` : ", or the payment date when empty"}), then this payment brings it down. Leave it empty if you've already entered this statement${occ.last_statement ? ` (last one: ${niceDate(occ.last_statement.date)}, ${fmt(occ.last_statement.balance, true)})` : ""}.</div>
      ${stmtCard ? splitEditorHtml("payStmtSplit", catLabel((stmtCard.details || {}).purpose_category_id), [], false) : ""}</div>` : ""}
    <div class="form">${picker}<div><label>Date</label><input type="date" name="date" value="${occ.date || occ.next_date}"></div>
    <div><label>${(occ.splits || []).length ? esc(tr("Into")) + ` <span translate="no">${esc(occ.account_name)}</span>` : "Amount" + (occ.amount_mode === "average" ? " this time" : "")}</label><input name="amount" class="num" value="${occ.amount ? dollars(occ.amount) : ""}" placeholder="0.00"></div>
    ${splitInputs(occ)}
    <div><label>Number</label><input name="number"></div></div>
    ${catSplit ? splitEditorHtml("billSplit", catLabel(occ.category_id), memory.map(c => ({ category_id: c, amount: "" })), memory.length > 0) : ""}
    ${variesNote(occ)}
    ${heldFilesHtml("ba")}`, [...bankButton(occ), { label: "Cancel" }, ...skipButton(occ, stmt && (root => {
      // A statement balance typed here is recorded; nothing is paid. With none typed, a Skip is only a skip.
      const f = formData(root);
      if (!String(f.statement_balance).trim()) return {};
      const out = { date: f.date, statement_balance: f.statement_balance, statement_date: f.statement_date, statement_in_favor: f.statement_in_favor };
      if (stmtEd && stmtTotal != null) { const sp = stmtEd.read(); if (sp.length) out.statement_split = sp; }
      return out;
    })), {
    label: "Record", cls: "primary", action: async root => {
      const f = formData(root);
      const stated = stmt && !!String(f.statement_balance).trim();
      if (stmt && f.statement_in_favor && !stated) { const e = new Error("Enter the statement balance"); e.field = "statement_balance"; throw e; }
      // ($0: no payment this time; an amount left empty is 0 in the person's favor)
      const none = stated && (String(f.amount).trim() ? amountCents(f.amount) === 0 : f.statement_in_favor);
      if (twoCur && !none && !(parseAmount(f.received) > 0)) { const e = new Error(tr(arriving ? "Enter the amount that left" : "Enter the amount received")); e.field = "received"; throw e; }
      takeSplits(f);
      if (billEd) { const sp = billEd.read(); if (sp.length) f.split = sp; }
      if (stmtEd && stmtTotal != null) { const sp = stmtEd.read(); if (sp.length) f.statement_split = sp; }
      const r = await api("POST", `/api/bills/${id}/enter`, f);
      if (twoCur && !none) keepRate(payAcc.currency, toAcc.currency, amountCents(f.amount) || 0, f.received);
      const n = await held.send(r && r.id);
      toast(none ? "Statement recorded, no payment made" : "Recorded" + filesNote(n)); render();
    }
  }]);
  const held = holdFiles("ba", q("#dlgBody"));
  dateHint(q("#dlgBody [name=date]"));
  // The category split: the amount being split is this occurrence's amount.
  const amtCents = () => { const v = (q("#dlgBody [name=amount]") || {}).value; return v ? amountCents(v) || 0 : null; };
  const billEd = catSplit ? wireSplitEditor("billSplit", amtCents, payAcc) : null;
  if (billEd) q("#dlgBody [name=amount]").addEventListener("input", billEd.refresh);
  // The statement's split: its entry's amount, worked out from the statement balance (new charges only).
  let stmtTotal = null, stmtTimer = null;
  const stmtEd = stmtCard ? wireSplitEditor("payStmtSplit", () => stmtTotal, stmtCard) : null;
  if (stmtEd) {
    stmtEd.box.hidden = true;
    const look = async () => {
      const bal = q("#dlgBody [name=statement_balance]").value;
      if (!bal) { stmtTotal = null; stmtEd.box.hidden = true; return; }
      const qs = new URLSearchParams({ date: q("#dlgBody [name=statement_date]").value || "", balance: bal,
        pay_date: q("#dlgBody [name=date]").value || "" });
      if (q("#dlgBody [name=statement_in_favor]").checked) qs.set("in_favor", "1");
      const r = await GET(`/api/accounts/${stmtCard.id}/statement/preview?${qs}`).catch(() => null);
      stmtTotal = r && r.split_offered ? -r.entry : null;
      stmtEd.box.hidden = stmtTotal == null;
      if (r && r.previous && (r.previous.split || []).length && !qa(".rs-line", stmtEd.box).length) stmtEd.setLines(r.previous.split);
      stmtEd.refresh();
    };
    q("#dlgBody").addEventListener("input", e => {
      if (["statement_balance", "statement_date", "date"].includes(e.target.name)) { clearTimeout(stmtTimer); stmtTimer = setTimeout(look, 300); }
    });
    q("#dlgBody").addEventListener("change", e => { if (["statement_date", "date", "statement_in_favor"].includes(e.target.name)) look(); });
  }
  // A card payment: one tap for the last statement's balance.
  if (payTo) {
    const amtIn = q("#dlgBody [name=amount]"), box = document.createElement("div");
    box.style.marginTop = "4px"; amtIn.parentNode.appendChild(box);
    statementButton(payTo, box, left => { amtIn.value = dollars(left); amtIn.dispatchEvent(new Event("input")); });
  }
  if (stmt) {
    // Paying the statement: the amount follows the statement balance until it's changed by hand. In the
    // person's favor there's nothing to pay: until it's changed by hand, the amount is 0.
    const sb = q("#dlgBody [name=statement_balance]"), amt = q("#dlgBody [name=amount]"), fav = q("#dlgBody [name=statement_in_favor]");
    const expected = amt.value;
    let touched = false;
    amt.addEventListener("input", () => { touched = true; });
    sb.addEventListener("input", () => { if (!touched) amt.value = fav.checked ? "0.00" : sb.value; });
    fav.addEventListener("change", () => { if (!touched) amt.value = fav.checked ? "0.00" : sb.value || expected; });
  }
  return p;
}

// A deposit into more than one account: what reached each of the others this time (filled
// in with what's expected: its set amount or its average).
function splitInputs(occ) {
  return (occ.splits || []).map(x => `<div><label>${esc(tr("Into"))} <span translate="no">${esc(x.account_name)}</span></label>
    <input name="split_${x.id}" class="num" value="${x.amount ? dollars(x.amount) : ""}" placeholder="0.00"
      ${x.amount_mode === "average" ? `title="${esc(tr("Average so far"))}"` : ""}></div>`).join("");
}
function takeSplits(f) {
  const out = {};
  Object.keys(f).filter(k => /^split_\d+$/.test(k)).forEach(k => { out[k.slice(6)] = f[k]; delete f[k]; });
  if (Object.keys(out).length) f.splits = out;
  return out;
}

// A scheduled paycheck coming in: just the take-home pay (the paystub can follow later),
// or the paystub now (gross pay and deductions, started from the last one).
function enterPaycheck(id, occ, acc) {
  const date = occ.date || occ.next_date;
  // (the account it went into this time: chosen below, normally the paycheck's own)
  const into = f => S.accounts.find(a => a.id == f.account_id) || acc;
  const p = dialog("Paycheck from " + (occ.payee || "your employer"), `<p>${occAccountPicker(occ) ? "Into the account chosen below. The schedule then moves to the next payday." : `Into <b>${esc(occ.account_name || acc.name)}</b>. The schedule then moves to the next payday.`}</p>
    <div class="form">${occAccountPicker(occ)}<div><label>Pay date</label><input type="date" name="date" value="${esc(date)}"></div>
      <div><label>${(occ.splits || []).length ? esc(tr("Into")) + ` <span translate="no">${esc(occ.account_name || acc.name)}</span>` : "Take-home pay" + (occ.amount_mode === "average" ? " this time" : "")}</label><input name="amount" class="num" value="${occ.amount ? dollars(occ.amount) : ""}" placeholder="0.00"></div>
      ${splitInputs(occ)}</div>
    <p class="small muted">Only have what reached your bank? Record the take-home pay now; you can add the paystub details (gross pay, taxes and
      deductions) to the entry in the register any time.</p>
    ${heldFilesHtml("pc")}`,
    [...bankButton(occ), { label: "Cancel" }, ...skipButton(occ),
     { label: "Fill in the paystub…", action: async root => {
       const f = formData(root);
       const cents = amountCents(f.amount) || 0;
       const files = held.take();
       const parts = takeSplits(f);
       const splits = (occ.splits || []).map(x => ({ account_id: x.account_id, amount: amountCents(parts[x.id]) || 0 })).filter(x => x.amount);
       const where = into(f);
       setTimeout(() => paystubDialog(where, null, () => render(), { bill_id: id, employer: occ.payee, date: f.date, net: cents || null, files,
         splits: (occ.splits || []).length ? splits : null }), 0);
     } },
     { label: "Record take-home only", cls: "primary", action: async root => {
       const f = formData(root);
       if (!(parseAmount(f.amount) > 0)) { const e = new Error("Enter the take-home pay"); e.field = "amount"; throw e; }
       const parts = takeSplits(f);
       const r = await api("POST", `/api/bills/${id}/enter`, { date: f.date, amount: f.amount, take_home: true, splits: parts,
         ...(f.account_id ? { account_id: f.account_id } : {}) });
       const n = await held.send(r && r.id);
       toast("Paycheck recorded: take-home pay" + filesNote(n)); render();
     } }]);
  const held = holdFiles("pc", q("#dlgBody"));
  return p;
}

// Bills & Deposits: "Coming up" (grouped by account) and "All scheduled items"
// (one sortable, filterable list). Accounts shared into this environment with their
// bills appear in both, marked as shared.
const billView = { days: +localStorage.getItem("hl-bill-days") || 31, q: "", kind: "", account: "", freq: "", sort: "next_date", dir: 1 };

async function loadBillData(days) {
  const own = await GET("/api/bills?days=" + days);
  // All my environments: the others' items too (each acted on in its own environment);
  // accounts shared between my environments then show once, where they live.
  const all = reportScopeAll();
  const mine = new Set(scopeEnvs());
  const others = all ? await Promise.all(S.me.envs.filter(e => e.id !== S.env && mine.has(e.id)).map(e =>
    api("GET", "/api/bills?days=" + days, undefined, { env_id: e.id }).then(d => ({ e, d })).catch(() => ({ e, d: { bills: [], upcoming: [], statements_due: [] } })))) : [];
  const shares = (await GET("/api/shares/incoming").catch(() => [])).filter(a => a.include_bills && !(all && mine.has(a.env_id)));
  const sharedData = await Promise.all(shares.map(sh => api("GET", "/api/bills?days=" + days, undefined, sh)
    .then(d => ({ sh, d })).catch(() => ({ sh, d: { bills: [], upcoming: [] } }))));
  const tag = (x, sh) => ({ ...x, _sh: sh || null, _key: sh ? "s" + sh.share_id : "a" + x.account_id,
    _acct: sh ? `${sh.name} · shared by ${sh.shared_by}` : itsAccount(x) });
  // A transfer between two shared accounts comes back through both shares: keep it once,
  // under the account the money leaves from.
  const pickShared = list => {
    const best = new Map();
    for (const { sh, d } of sharedData) for (const x of d[list]) {
      const key = `${sh.env_id}:${x.id}:${x.date || ""}`;
      const prev = best.get(key);
      if (!prev || (x.account_id === sh.id && prev.sh.id !== prev.x.account_id)) best.set(key, { sh, x });
    }
    return [...best.values()].map(({ sh, x }) => tag(x, sh));
  };
  const here = all ? ((S.me.envs.find(e => e.id === S.env) || {}).name || "") : "";
  const tagEnv = (x, e) => ({ ...x, _env: e, env_id: e.id, env_name: e.name, _key: `e${e.id}-a${x.account_id}`, _acct: `${itsAccount(x)} · ${e.name}` });
  const hereTag = x => all ? { ...tag(x), env_id: S.env, env_name: here, _acct: `${itsAccount(x)} · ${here}` } : tag(x);
  // Items kept in another of my environments that pay an account here (a card here paid from
  // Household's checking): shown with that environment, acted on there.
  const rel = own.related || { bills: [], upcoming: [] };
  const related = list => rel[list].filter(x => !(all && mine.has(x.from_env.id)))
    .map(x => ({ ...tagEnv(x, x.from_env), _key: `e${x.from_env.id}-a${x.account_id}` }));
  return {
    bills: own.bills.map(hereTag).concat(related("bills"), pickShared("bills"), ...others.map(({ e, d }) => d.bills.map(b => tagEnv(b, e)))),
    upcoming: own.upcoming.map(hereTag).concat(related("upcoming"), pickShared("upcoming"), ...others.map(({ e, d }) => d.upcoming.map(u => tagEnv(u, e))))
      .sort((a, b) => (a.date > b.date) - (a.date < b.date)),
    statements_due: (own.statements_due || []).concat(...others.map(({ e, d }) => (d.statements_due || []).map(x => ({ ...x, env_id: e.id, env_name: e.name })))),
  };
}
// May this item be recorded or changed from here? (Shared ones only when every account
// it touches is shared with entering allowed.)
function billEditable(b) {
  const roleOk = b._env ? ["owner", "editor"].includes((S.me.envs.find(e => e.id === b._env.id) || {}).role) : canEdit();
  return roleOk && (!b._sh || b.share_editable !== false && b._sh.can_edit);
}

// Open, record or skip an item, whether it's this environment's or a shared account's.
async function billOpen(b) {
  if (b._env) { await goEnv(b._env.id); b = { ...b, _env: null }; }
  if (b._sh) {
    if (!billEditable(b)) {
      toast(b._sh.can_edit ? `View only: it also moves money in an account ${b._sh.shared_by} hasn't shared with you for entering`
        : `View only: ${b._sh.shared_by} manages this one`, true);
      return;
    }
    if (b.kind === "loan") { toast(`Loan details are changed in ${b._sh.shared_by}'s environment; you can record its payments here`, true); return; }
    return withShare(b._sh, () => editBill(b));
  }
  if (b.kind === "loan") { const a = S.accounts.find(x => x.id == b.loan_account_id); if (a) return editLoan(a); }
  return editBill(b);
}
async function billEnter(u) {
  if (u._env) { await goEnv(u._env.id); u = { ...u, _env: null }; }
  u = { ...u, _skip: !!u.first };   // (opened from a due row: its dialog may skip it)
  return u._sh ? withShare(u._sh, () => enterBill(u.id, u)) : enterBill(u.id, u);
}
// Skip is no longer a button on the rows (Mike's ruling, Finding 61: one tap skipped a bill, worst on
// a phone). The record dialog a due row's Enter opens (a bill or deposit, a paycheck, a loan payment)
// offers "Skip this occurrence" instead: the same request the row's Skip made, so the item moves to
// its next date, with the same message. Only for an occurrence opened from a due row the person may
// change (billEnter marks it); the dialog runs in the item's own environment or shared account
// already, so the request goes there. It sits on its own at the far left of the button row, away from
// Record (Mike, 2026-12-21: a tap aimed at Record landed on Skip).
// read: what a dialog sends with the skip (a card payment's statement, when its balance was typed).
function skipButton(occ, read) {
  if (!occ || !occ._skip) return [];
  return [{ label: "Skip this occurrence", left: true, key: "skip", action: async root => {
    const body = read ? read(root) : {};
    await api("POST", `/api/bills/${occ.id}/skip`, body);
    toast(body.statement_balance ? "Statement recorded, no payment made" : "Skipped to the next date"); render();
  } }];
}
// A link out to the bank: money going out links to where the bill is paid (its own website,
// a card's or a loan's); money coming in or moving between accounts links to the account's site.
// It is a button of the record dialog (Mike's ruling, 2026-12-15: due rows show Enter only), so it
// is there wherever Enter opens it: Home, Bills & Deposits and Quick add. It opens the bank in a new
// tab and the dialog stays open, so Record follows once the payment is made.
function billLink(u) {
  const web = s => /^https?:\/\//i.test(s || "");
  const out = u.kind === "bill" || u.kind === "loan" || isCardPay(u);
  if (out && web(u.pay_url)) return { label: "Pay this bill ↗", href: u.pay_url, key: "pay" };
  if (!out && web(u.account_url)) return { label: "View account ↗", href: u.account_url, key: "view" };
  return null;
}
function bankButton(occ) {
  const l = occ ? billLink(occ) : null;
  return l ? [l] : [];
}
// ---------- One row for what's due (Finding 61) ----------
// Every list of upcoming bills and deposits draws its rows here: Bills & Deposits' Coming up, the
// Home due card (its own items and its Shared accounts block) and Quick add's Due today. The row is
// the same everywhere: the date (with Overdue or Today beside it), the payee with its tags, what it
// is, the amount, and Enter alone (Mark paid on a reminder), which opens the record dialog (where Skip, Pay this bill and View
// account now are, so every row is the same height). Clicking the payee opens the item's editor. What
// a list adds is its own: `account` puts the account on the detail line (lists not grouped by
// account), `freq` the frequency line.
// `ref` is how the list finds the item again (wireDueRows). The row fits the width its list is
// GIVEN, not the window's (Mike's ruling): .duelist is a size container and style.css narrows the
// row inside a skinny one (a phone, or a narrow column on a wide screen) the same way everywhere.
function dueRow(u, ref, o = {}) {
  const what = billWhat(u);
  const detail = o.account ? [itsAccount(u) + (u._sh ? " · " + tr("shared") : ""), what].filter(Boolean).join(" · ") : what;
  return `<tr class="duerow ${u.overdue ? "overdue " : ""}k-${kindOf(u)}">
    <td class="small"><span class="bdate">${esc(niceDate(u.date)).replace(/ (?=.* )/g, "&nbsp;")}</span> ${u.overdue ? '<span class="pill red">Overdue</span>' : (u.date === todayISO() ? '<span class="pill amber">Today</span>' : "")}</td>
    <td class="click duewhat" data-open="${esc(ref)}">${esc(u.payee || "Transfer")}${o.account ? envTag(u) : ""}<div class="tagrow">${kindPill(u)}${reminderPill(u)}${autoPill(u)}</div>
      ${detail ? `<div class="small muted">${esc(detail)}</div>` : ""}${o.freq && u.frequency ? `<div class="small muted billfreq">${esc(freqLabel(u))}</div>` : ""}</td>
    <td class="num">${billAmount(u)}</td>
    <td class="num">${dueActions(u, ref)}</td></tr>`;
}
// A due row's action: Enter alone; for a shared item that can't be recorded from here, "view only".
function dueActions(u, ref) {
  if (!u.first) return "";
  return billEditable(u) ? `<span class="billbtns"><button class="small primary" data-enter="${esc(ref)}">${u.reminder ? "Mark paid" : "Enter"}</button></span>`
    : (u._sh ? '<span class="small muted" title="Recorded in its own environment">view only</span>' : "");
}
// The rows in their list: the size container the row's narrow form keys off.
function dueList(rows) { return `<div class="duelist scrollx"><table>${rows}</table></div>`; }
// Enter opens the record dialog, the payee the item's editor; `pick` turns a row's ref back into its item.
function wireDueRows(root, pick, after) {
  qa(".duerow [data-enter]", root).forEach(b => b.onclick = async () => { await billEnter(pick(b.dataset.enter)); if (after) after(); });
  qa(".duerow [data-open]", root).forEach(c => c.onclick = () => billOpen(pick(c.dataset.open)));
}
function billWhat(b) {
  if (b.card_account_id || b.x_card) return "Card payment to " + (b.to_account_name || "") + (b.pay_full ? " (full balance)" : "")
    + (b.kind === "bill" && b.category_label ? " · " + b.category_label : "");
  if (b.kind === "transfer") return (b.x_dir === "in" ? "Transfer from " : "Transfer to ") + (b.to_account_name || "");
  if (b.kind === "loan") return "Loan payment: " + (b.to_account_name || "") + " (principal, interest, escrow)";
  return b.category_label || "";
}

// The kinds of scheduled item, as the schedule dialog's Type names them; the page's New ▾ menu
// opens that dialog with the kind picked.
const BILL_KINDS = [["bill", "Bill (money out)"], ["deposit", "Deposit (money in)"], ["transfer", "Transfer"]];
// (never asked which environment: the item goes where its account is)
NEW_PICK.newBill = kind => editBill(null, kind);

async function renderBills(sub) {
  const on = drawing("bills");
  await loadBasics();
  const tab = sub === "all" ? "all" : "upcoming";
  const data = await loadBillData(tab === "all" ? 31 : billView.days);
  if (!on()) return;
  const canNew = S.me.envs.some(e => scopeEnvs().includes(e.id) && ["owner", "editor"].includes(e.role));
  view().innerHTML = `<div class="pagehead"><h1>Bills &amp; Deposits</h1></div>
  <div class="toolbar" style="justify-content:flex-end">
    <div class="subtabs"><a href="#/bills" class="${tab === "upcoming" ? "on" : ""}">Coming up</a><a href="#/bills/all" class="${tab === "all" ? "on" : ""}">All scheduled items <span class="pill">${data.bills.length}</span></a></div>
    <span class="grow"></span>
    ${canNew ? newMenu("newBill", BILL_KINDS, "primary") : ""}</div>
  ${S.accounts.length || data.bills.length ? "" : `<div class="notice">Add an account first, then schedule bills for it.</div>`}
  ${statementsDueNote(data.statements_due)}
  ${data.bills.length ? `<div class="small muted kind-legend">${kindPill({ kind: "deposit" })} money in
    ${kindPill({ kind: "bill" })} money out ${kindPill({ kind: "transfer" })} between your accounts</div>` : ""}
  <div id="billBody"></div>`;
  wireStatementsDue();
  if (tab === "upcoming") drawUpcoming(data); else drawAllBills(data);
}

function drawUpcoming(data) {
  const days = billView.days;
  // Automatic items (autopay, direct deposit) can be hidden, to see what needs you: the choice
  // is kept with your sign-in (every browser and phone), the count is for the days shown.
  const autoCount = data.upcoming.filter(u => u.auto).length;
  const showAuto = !(S.ui && S.ui.bills_show_auto === false);
  const shownItems = showAuto ? data.upcoming : data.upcoming.filter(u => !u.auto);
  // One card per account, in date order inside; the busiest account first (then by name).
  // The cards fill at most two balanced columns (layoutBillGroups).
  const groups = new Map();
  for (const u of shownItems) {
    if (!groups.has(u._key)) groups.set(u._key, { name: u._acct, sh: u._sh, items: [] });
    groups.get(u._key).items.push(u);
  }
  const order = [...groups.values()].sort((a, b) => (b.items.length - a.items.length) || a.name.localeCompare(b.name));
  const total = g => g.items.reduce((s, u) => s + (u.kind === "deposit" ? u.amount : -u.amount), 0);
  q("#billBody").innerHTML = `<div class="toolbar small">Show the next
      ${[14, 31, 60, 90].map(n => `<button class="small ${days === n ? "primary" : ""}" data-days="${n}">${n} days</button>`).join("")}
      <label class="check" style="margin:0 0 0 10px" title="Automatic items happen by themselves (autopay, direct deposit). Untick to see only what needs you.">
        <input type="checkbox" id="showAuto" ${showAuto ? "checked" : ""}> Show automatic (${autoCount})</label></div>
    <div class="bill-groups">${order.map((g, gi) => `<div class="card flush" data-gi="${gi}">
      <div style="padding:12px 14px 4px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <h2 style="margin:0">${esc(g.name)}</h2>${g.sh ? `<span class="pill plain">shared</span>${g.sh.can_edit ? "" : '<span class="pill">view only</span>'}` : ""}
        <span style="flex:1"></span><span class="small muted">net ${fmt(total(g))}</span></div>
      ${dueList(g.items.map((u, i) => dueRow(u, u._key + ":" + i, { freq: true })).join(""))}</div>`).join("") ||`<div class="card"><div class="empty">${!showAuto && autoCount ? `Nothing that needs you in the next ${days} days.` : `Nothing due in the next ${days} days.`}
        ${data.bills.length ? `<a href="#/bills/all">See all scheduled items</a>` : "Schedule a bill or deposit with the New button above."}</div></div>`}</div>`;
  const pick = v => { const [key, i] = v.split(":"); return groups.get(key).items[+i]; };
  qa("[data-days]").forEach(b => b.onclick = () => { billView.days = +b.dataset.days; localStorage.setItem("hl-bill-days", billView.days); render(); });
  q("#showAuto").onchange = e => {
    if (S.ui) S.ui.bills_show_auto = e.target.checked;
    api("PUT", "/api/settings", { bills_show_auto: e.target.checked }).catch(() => { });
    drawUpcoming(data);
  };
  wireDueRows(q("#billBody"), pick);
  layoutBillGroups();
}

// Coming up's account cards: at most two columns, each half the content width up to 832px (half
// the widest page). A column is never narrower than what its cards need without scrolling sideways
// (each card's table measured at its narrowest), nor than 520px. Equal halves when both fit; in a
// squeeze the column that needs more keeps its minimum and the other takes the rest; when no split
// fits both, one column, 832px wide until the page is narrower (wider only if a card needs it).
// A lone card takes one standard column. The cards keep their order (down the first column, then
// the second), never split inside a card, choosing the split whose columns come out most even.
// Run again with the header layout (resize, translation, fonts).
const BILL_COL = { gap: 16, max: 832, floor: 520 };
function layoutBillGroups() {
  const box = q(".bill-groups"); if (!box) return;
  const cards = [...box.querySelectorAll(".card[data-gi]")].sort((a, b) => a.dataset.gi - b.dataset.gi);
  if (!cards.length) return;
  const { gap, max, floor } = BILL_COL;
  const W = box.clientWidth, n = cards.length;
  const half = Math.min(max, Math.floor((W - gap) / 2));
  const col = w => { const c = document.createElement("div"); c.className = "bcol"; c.style.width = w + "px"; return c; };
  const place = (widths, split) => {
    box.replaceChildren(...widths.map(col));
    cards.forEach((c, i) => box.children[i < split ? 0 : 1].appendChild(c));
  };
  box.classList.add("cols");
  box.classList.remove("narrow");
  // What each card needs: its table at its narrowest, plus the card's own frame (measured in the
  // row's wide form: "measuring" switches its narrow form off, which is only for a phone-narrow list).
  place([1], n);
  box.classList.add("measuring");
  const need = cards.map(c => {
    const s = c.querySelector(".scrollx");
    return s ? Math.ceil(s.scrollWidth + c.offsetWidth - s.clientWidth) : 0;
  });
  box.classList.remove("measuring");
  const heights = new Map();
  const tall = (i, w) => {
    const k = i + ":" + w;
    if (!heights.has(k)) { cards[i].style.width = w + "px"; heights.set(k, cards[i].getBoundingClientRect().height + gap); cards[i].style.width = ""; }
    return heights.get(k);
  };
  const minOf = (a, b) => Math.max(floor, ...need.slice(a, b));
  let best = null;
  if (n === 1) {
    if (half >= minOf(0, 1)) best = { widths: [half], split: 1 };
  } else {
    for (let k = 1; k < n; k++) {
      const m1 = minOf(0, k), m2 = minOf(k, n);
      let w1 = half, w2 = half;
      if (half < m1 || half < m2) {
        if (m1 + m2 + gap > W) continue;                       // (no room for both)
        if (m1 > half) { w1 = m1; w2 = Math.min(max, W - gap - m1); }
        else { w2 = m2; w1 = Math.min(max, W - gap - m2); }
      }
      let h1 = 0, h2 = 0;
      for (let i = 0; i < n; i++) { if (i < k) h1 += tall(i, w1); else h2 += tall(i, w2); }
      const height = Math.max(h1, h2);
      if (!best || height < best.height) best = { widths: [w1, w2], split: k, height };
    }
  }
  if (best) {
    place(best.widths, best.split);
    // (a last check, measured as placed: no card in two columns scrolls sideways)
    if (![...box.querySelectorAll(".scrollx")].some(s => s.scrollWidth > s.clientWidth + 1)) return;
  }
  const one = Math.min(W, Math.max(Math.min(max, W), ...need));
  box.classList.toggle("narrow", one < floor);
  place([one], n);
}

function drawAllBills(data) {
  const bills = data.bills;
  const accounts = [...new Map(bills.map(b => [b._key, b._acct])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const freqs = [...new Set(bills.map(b => b.frequency))];
  q("#billBody").innerHTML = `<div class="card">
    <div class="toolbar" style="margin:0">
      ${clearFiltersButton("bclear", false)}<input id="bq" placeholder="Search payee, category, memo…" value="${esc(billView.q)}" style="flex:1;min-width:160px">
      <select id="bkind"><option value="">All types</option>${["bill", "deposit", "transfer", "loan"].map(k => `<option value="${k}" ${billView.kind === k ? "selected" : ""}>${k === "loan" ? "Loan payments" : k[0].toUpperCase() + k.slice(1) + "s"}</option>`).join("")}<option value="auto" ${billView.kind === "auto" ? "selected" : ""}>⟳ Automatic</option></select>
      <select id="bacct"><option value="">All accounts</option>${accounts.map(([k, n]) => `<option value="${esc(k)}" ${billView.account === k ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
      <select id="bfreq"><option value="">Any frequency</option>${freqs.map(f => `<option ${billView.freq === f ? "selected" : ""}>${esc(f)}</option>`).join("")}</select>
      </div></div>
  <div class="card flush" style="margin-top:12px"><div class="scrollx" id="allTable"></div></div>`;
  const cols = [["payee", "Payee"], ["kind", "Type"], ["_acct", "Account"], ["frequency", "How often"], ["next_date", "Next"], ["amount", "Amount"]];
  const billFiltering = () => !!(billView.q.trim() || billView.kind || billView.account || billView.freq);
  const draw = () => {
    const s = billView, needle = s.q.trim().toLowerCase();
    q("#bclear").hidden = !billFiltering();
    let rows = bills.filter(b => (!s.kind || (s.kind === "auto" ? b.auto : b.kind === s.kind)) && (!s.account || b._key === s.account) && (!s.freq || b.frequency === s.freq) &&
      (!needle || [b.payee, b.category_label, b.memo, b._acct, b.to_account_name].some(x => (x || "").toLowerCase().includes(needle))));
    const val = b => s.sort === "amount" ? (b.kind === "deposit" ? b.amount : -b.amount) : String(b[s.sort] || "").toLowerCase();
    rows.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * s.dir);
    q("#allTable").innerHTML = `<table><tr>${cols.map(([k, l]) => `<th class="sortable ${k === "amount" ? "num" : ""}" data-sort="${k}">${l}${s.sort === k ? (s.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr>
      ${rows.map((b, i) => `<tr class="click k-${kindOf(b)}" data-row="${i}"><td>${esc(b.payee || "Transfer")}<div class="small muted">${esc(billWhat(b))}</div></td>
        <td><div class="tagrow">${kindPill(b)}${reminderPill(b)}${autoPill(b)}${b.amount_mode === "average" ? '<span class="pill" title="Amount varies: average of past payments">≈ avg</span>' : ""}</div></td>
        <td class="small">${esc(b._acct)}${b._sh ? ' <span class="pill plain">shared</span>' : ""}</td>
        <td class="small">${esc(freqLabel(b))}</td><td class="small" style="white-space:nowrap">${niceDate(b.next_date)}</td><td class="num">${billAmount(b)}</td></tr>`).join("")}</table>
      ${rows.length ? "" : `<div class="empty">${bills.length ? "Nothing matches these filters." : "No bills or deposits scheduled yet."}</div>`}
      <div class="small muted" style="padding:8px 12px">${rows.length} of ${bills.length} · click a column to sort, a row to change it</div>`;
    qa("[data-sort]").forEach(h => h.onclick = () => { const k = h.dataset.sort; billView.dir = billView.sort === k ? -billView.dir : 1; billView.sort = k; draw(); });
    qa("[data-row]").forEach(r => r.onclick = () => billOpen(rows[+r.dataset.row]));
  };
  q("#bq").oninput = e => { billView.q = e.target.value; draw(); };
  q("#bkind").onchange = e => { billView.kind = e.target.value; draw(); };
  q("#bacct").onchange = e => { billView.account = e.target.value; draw(); };
  q("#bfreq").onchange = e => { billView.freq = e.target.value; draw(); };
  wireClearFilters(q("#bq"), q("#bclear"), () => !!(q("#bq").value.trim() || billFiltering()),
    () => { Object.assign(billView, { q: "", kind: "", account: "", freq: "" }); drawAllBills(data); });
  draw();
}
// ---------- BUDGET ----------
let budgetMonth = null;
async function renderBudget() {
  const on = drawing("budget");
  await loadBasics();
  budgetMonth = budgetMonth || todayISO().slice(0, 7);
  const b = await GET("/api/budget?month=" + budgetMonth + scopeQS());
  if (!on()) return;
  if (b.mode === "schedule") return renderScheduleBudget(b);
  const ro = !!b.combined;   // all environments together: for looking; amounts are set in each one
  const dayFrac = b.days_in_month ? b.day_of_month / b.days_in_month : null;
  const section = (kind, title) => {
    const rows = b.rows.filter(r => r.kind === kind);
    return `<div class="card flush"><div style="padding:12px 14px 4px"><h2>${title}</h2></div><table>
      <tr><th>Category</th><th class="num">Each month</th><th class="num">Actual</th><th style="width:30%"></th><th class="num">${kind === "expense" ? "Remaining" : "To come"}</th><th></th></tr>
      ${rows.map(r => `<tr><td>${esc(r.name)}${r.loan ? '<div class="small muted">principal, interest and escrow together</div>' : ""}</td><td class="num">${r.loan || ro ? `<span title="${ro ? `Set in ${esc((r.envs || []).join(" and "))}` : "Set by the loan's payment schedule"}">${fmt(r.budget, true)}</span>` : `<input class="num" data-b="${r.category_id}" value="${r.typed ? dollars(r.typed) : ""}"
          placeholder="${r.scheduled ? dollars(r.scheduled) : "0.00"}" aria-label="Each month for ${esc(r.name)}"${r.scheduled ? ` title="Leave empty to expect what's scheduled: ${esc(fmt(r.scheduled, true))}"` : ""}>`}
        ${r.from_schedule ? `<div class="small muted">from schedule</div>` : (r.typed && r.scheduled ? `<div class="small muted">scheduled ${fmt(r.scheduled, true)}</div>` : "")}</td>
        <td class="num">${fmt(r.actual, true)}${r.shared ? `<div class="small muted" title="Part of this comes from accounts shared with you">incl. ${fmt(r.shared, true)} shared</div>` : ""}</td><td>${budgetBar(r.actual, r.budget, kind === "expense" ? dayFrac : null)}</td>
        <td class="num">${fmt(r.budget - r.actual)}</td><td>${r.loan || ro ? "" : `<button class="small" data-rm="${r.category_id}" title="Take out of the budget">✕</button>`}</td></tr>`).join("")}
      </table>${rows.length ? "" : `<div class="empty">No ${kind} categories in the budget</div>`}</div>`;
  };
  const inBudget = new Set(b.rows.map(r => r.category_id));
  view().innerHTML = `<div class="pagehead"><h1>Budget</h1>${budgetStyleToggle("categories")}</div>
  <div class="toolbar"><button id="prev">◀</button><b style="min-width:150px;text-align:center">${esc(monthName(b.month))}</b><button id="next">▶</button>
    <span class="grow"></span>${ro ? "" : `<select id="addcat"><option value="">Add a category to the budget…</option>
    ${S.cats.filter(c => c.kind !== "none" && !inBudget.has(c.id)).map(c => `<option value="${c.id}">${esc(catFull(c))}</option>`).join("")}</select>
    <button class="primary" id="saveb">Save budget</button>`}</div>
  <div class="grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:16px">
    <div class="card"><div class="muted small">Expected income</div><div class="big">${fmt(b.income_budget)}</div><div class="small muted">received ${fmt(b.income_actual, true)}</div></div>
    <div class="card"><div class="muted small">Planned spending</div><div class="big">${fmt(b.expense_budget)}</div><div class="small muted">spent ${fmt(b.expense_actual, true)}</div></div>
    <div class="card"><div class="muted small">Left over (plan)</div><div class="big">${fmt(b.income_budget - b.expense_budget)}</div><div class="small muted">so far ${fmt(b.income_actual - b.expense_actual, true)}</div></div>
  </div>
  ${notInBudgetHtml(b)}
  <p class="small muted" style="margin-top:-6px">A line left empty expects what your Bills &amp; Deposits schedule holds for the month, entered or still to come; type an amount to set your own.${b.includes_shared ? " Includes accounts shared with you, counted under your categories of the same name." : ""}</p>
  ${aheadNote(b)}
  <div class="grid">${section("expense", "Spending")}${section("income", "Income")}
  ${(b.shared_outside || []).length ? `<div class="card flush"><div style="padding:12px 14px 4px"><h2>From shared accounts, not in your budget</h2>
    <p class="small muted" style="margin:4px 0 0">These were received or spent this month in accounts shared with you, but have no line in your budget, so the totals above leave them out.</p></div>
    <table><tr><th>Category</th><th>Kind</th><th class="num">This month</th><th></th></tr>
    ${b.shared_outside.map(r => `<tr><td>${esc(r.name)}</td><td class="small">${r.kind === "income" ? "Income" : "Spending"}</td><td class="num">${fmt(r.actual, true)}</td>
      <td class="num">${r.category_id ? `<button class="small" data-addb="${r.category_id}">Add to budget</button>` : '<span class="small muted" title="Add a category with this name under Categories to count it">no category with this name</span>'}</td></tr>`).join("")}</table></div>` : ""}</div>`;
  q("#prev").onclick = () => shiftBudgetMonth(-1); q("#next").onclick = () => shiftBudgetMonth(1);
  wireBudgetStyle();
  if (q("#saveb")) q("#saveb").onclick = async () => {
    const items = qa("[data-b]").map(i => ({ category_id: +i.dataset.b, amount: i.value || "0" }));
    await api("PUT", "/api/budget", { items }); toast("Budget saved"); renderBudget();
  };
  const addToBudget = async id => {
    const c = S.cats.find(x => x.id === id);
    if (!c) return;
    await dialog("Add " + c.full_name, `<label>How much each month?</label><input name="amount" class="num" value="0.00">
      ${c.parent_id ? `<p class="small muted">A subcategory with an amount gets its own line; its spending no longer counts toward ${esc(catName(S.cats.find(x => x.id === c.parent_id)) || c.parent_name)}.</p>` : ""}`,
      [{ label: "Cancel" }, { label: "Add", cls: "primary", action: async root => {
        await api("PUT", "/api/budget", { items: [{ category_id: id, amount: formData(root).amount || "0", in_budget: true }] });
      } }]);
    renderBudget();
  };
  if (q("#addcat")) q("#addcat").onchange = e => { if (+e.target.value) addToBudget(+e.target.value); };
  qa("[data-addb]").forEach(x => x.onclick = () => addToBudget(+x.dataset.addb));
  wireNotInBudget(b);
  qa("[data-rm]").forEach(x => x.onclick = async () => { await api("PUT", "/api/budget", { items: [{ category_id: +x.dataset.rm, amount: "0", in_budget: false }] }); renderBudget(); });
}

// Spending outside the budget (Finding 81, Mike's design): the month's spending in categories with no
// budget line, which the figures above leave out, as one line under them ("Not in the budget: $30");
// it opens to each such category and the accounts it was spent from, each account a link to its
// register showing that month. No line when there's none (as the page leaves out its other empty
// parts). Nothing is added to the budget from here; Add a category to the budget does that.
function notInBudgetHtml(b) {
  const n = b.not_in_budget;
  if (!n || !n.amount) return "";
  return `<details class="nib" id="notInBudget"><summary><b>Not in the budget: ${fmt(n.amount, true)}</b>
      <span class="small muted">spent this month in categories with no budget line; ${fmt(b.expense_actual + n.amount, true)} spent in all</span></summary>
    <table class="nibtable">${n.categories.map(g => `<tr class="nibcat"><td>${esc(g.name)}</td><td class="num">${fmt(g.amount, true)}</td></tr>
      ${g.accounts.map(a => `<tr class="nibacct"><td><a href="#/accounts/${a.account_id}" data-nib="${a.account_id}" data-nibenv="${a.env_id || ""}" translate="no">${esc(a.name)}${a.env_name ? ` · ${esc(a.env_name)}` : ""}</a></td>
        <td class="num">${fmt(a.amount, true)}</td></tr>`).join("")}`).join("")}</table>
    <p class="small muted" style="margin:6px 0 0">To count one of these, add its category to the budget.</p></details>`;
}
function wireNotInBudget(b) {
  qa("[data-nib]").forEach(a => a.onclick = async e => {
    e.preventDefault();
    const id = +a.dataset.nib, env = +a.dataset.nibenv;
    if (env && env !== S.env) await goEnv(env);
    // (its register, showing the budget's month)
    REG_FILTERS[id] = { date: { month: String(+b.month.slice(5, 7)), year: b.month.slice(0, 4) } };
    location.hash = "#/accounts/" + id;
  });
}

// Two ways to budget, chosen by each person: by categories (every purchase sorted),
// or by scheduled items (your Bills & Deposits: paychecks in; bills, loan and card
// payments out), for people who don't track every purchase.
function budgetStyleToggle(mode) {
  return `<span class="seg" role="group" aria-label="Budget by">
    <button class="small ${mode === "schedule" ? "on" : ""}" data-bstyle="schedule" aria-pressed="${mode === "schedule"}" title="Paychecks in; bills, loan and card payments out, from your Bills & Deposits">Scheduled items</button><button class="small ${mode === "categories" ? "on" : ""}" data-bstyle="categories" aria-pressed="${mode === "categories"}" title="Every purchase sorted into categories, each with its own amount">Categories</button></span>`;
}
function wireBudgetStyle() {
  qa("[data-bstyle]").forEach(btn => btn.onclick = async () => {
    try {
      setUi(myId(), await api("PUT", "/api/settings", { budget_mode: btn.dataset.bstyle }));
      renderBudget();
    } catch (e) { toast(e.message, true); }
  });
}
function shiftBudgetMonth(n) {
  const [y, m] = budgetMonth.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  budgetMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  renderBudget();
}
// Payments already recorded with next month's date (entered early, or dated wrong):
// they count in their own month, so say where they went.
function aheadNote(b) {
  // Scheduled payments entered early count in their own month: one quiet line, details folded.
  const a = b.entered_ahead || [];
  if (!a.length) return "";
  return `<details class="small aheadnote" style="margin:0 0 12px"><summary class="muted">${a.length === 1 ? "1 payment entered early counts in a later month" : a.length + " payments entered early count in a later month"}</summary>
    <ul style="margin:6px 0 4px 18px;padding:0">${a.map(r => `<li>${esc(r.payee)} · <b>${niceDate(r.date)}</b> · ${fmt(r.amount, true)}${r.account_name ? ` · ${esc(r.account_name)}` : ""}${r.shared ? "" : ` · <a href="#/accounts/${r.account_id}">open register</a>`}</li>`).join("")}</ul>
    <span class="muted">If one was really paid this month, change its date in the register.</span></details>`;
}
// Cards whose purchases are entered: this month's charges are pending, paid later
// through the card payment (which is what "Going out" counts).
function cardChargesCard(b) {
  const c = b.card_charges || [];
  if (!c.length) return "";
  return `<div class="card flush"><div style="padding:12px 14px 4px"><h2>Charged on cards (pending)</h2>
      <p class="small muted" style="margin:4px 0 0">Purchases entered on cards this month. They leave your bank only when the card is paid, so they're not added to "Going out"; the card payment is.</p></div>
    <div class="scrollx"><table><tr><th>Card</th><th class="num">Charged this month</th><th class="num">Owed now</th><th class="num">Credit left</th><th>Next payment</th></tr>
    ${c.map(r => `<tr class="k-out"><td>${r.shared ? esc(r.name) : `<a href="#/accounts/${r.account_id}">${esc(r.name)}</a>`}</td>
      <td class="num">${fmt(r.charged, true)}<div class="small muted">${r.count} entr${r.count === 1 ? "y" : "ies"}${r.credits ? ` · ${fmt(r.credits, true)} refunded` : ""}</div></td>
      <td class="num">${fmt(r.owed, true)}</td><td class="num">${r.available == null ? '<span class="muted">—</span>' : fmt(r.available, true)}</td>
      <td class="small">${r.next_payment_date ? `${niceDate(r.next_payment_date)} · ${r.next_payment ? fmt(r.next_payment, true) : '<span class="muted">amount not set yet</span>'}` : (r.due_day ? `due on the ${ordinal(r.due_day)} (not scheduled)` : '<span class="muted">not scheduled</span>')}</td></tr>`).join("")}
    </table></div></div>`;
}
function renderScheduleBudget(b) {
  const dayFrac = b.days_in_month ? b.day_of_month / b.days_in_month : null;
  const section = (side, title, note) => {
    const rows = b.rows.filter(r => r.side === side);
    if (!rows.length && side === "move") return "";
    return `<div class="card flush"><div style="padding:12px 14px 4px"><h2>${title}</h2>${note ? `<p class="small muted" style="margin:4px 0 0">${note}</p>` : ""}</div>
      <div class="scrollx"><table><tr><th>Item</th><th class="num">This month</th><th class="num">${side === "in" ? "Received" : "Paid"}</th><th style="width:26%"></th><th class="num">Still to come</th></tr>
      ${rows.map(r => { const it = r.item_kind === "transfer" && r.side === "out" ? { kind: "bill" } : { kind: r.item_kind }; return `<tr class="k-${kindOf(it)}"><td>${esc(r.name)} ${kindPill(it, r.item_kind === "transfer" && r.side === "out" ? "payment" : null)}${autoPill(r)}${r.amount_mode === "average" ? ' <span class="pill" title="Amount varies: average of past payments">≈ avg</span>' : ""}
          <div class="small muted">${esc(r.account_name)}${r.to_account_name ? (r.x_dir === "in" ? " ← " : " → ") + esc(r.to_account_name) : ""} · ${esc(freqLabel(r))}</div></td>
        <td class="num">${fmt(r.expected, true)}<div class="small muted">${r.entered + r.to_come} time${r.entered + r.to_come === 1 ? "" : "s"}</div></td>
        <td class="num">${fmt(r.actual, true)}${r.entered ? `<div class="small muted">${r.entered} entered</div>` : ""}</td>
        <td>${budgetBar(r.actual, r.expected, side === "out" ? dayFrac : null)}</td>
        <td class="num">${fmt(Math.max(0, r.expected - r.actual), true)}${r.to_come ? `<div class="small muted">${r.to_come} to come</div>` : ""}</td></tr>`; }).join("")}
      </table></div>${rows.length ? "" : `<div class="empty">Nothing scheduled this month. <a href="#/bills">Add bills and deposits</a>.</div>`}</div>`;
  };
  view().innerHTML = `<div class="pagehead"><h1>Budget</h1>${budgetStyleToggle("schedule")}</div>
  <div class="toolbar"><button id="prev" aria-label="Previous month">◀</button><b style="min-width:150px;text-align:center">${esc(monthName(b.month))}</b><button id="next" aria-label="Next month">▶</button>
    <span class="grow"></span><a class="btn" href="#/bills">Bills &amp; Deposits</a></div>
  <div class="grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:16px">
    <div class="card"><div class="muted small">Coming in</div><div class="big">${fmt(b.income_budget)}</div><div class="small muted">received ${fmt(b.income_actual, true)}</div></div>
    <div class="card"><div class="muted small">Going out</div><div class="big">${fmt(b.expense_budget)}</div><div class="small muted">paid ${fmt(b.expense_actual, true)}</div></div>
    <div class="card"><div class="muted small">Left over</div><div class="big">${fmt(b.income_budget - b.expense_budget)}</div><div class="small muted">so far ${fmt(b.income_actual - b.expense_actual, true)}${b.moved_budget ? ` · ${fmt(b.moved_budget, true)} moved to your other accounts` : ""}</div></div>
  </div>
  <p class="small muted" style="margin-top:-6px">Built from your Bills &amp; Deposits: what each item comes to this month, counting the ones already entered and those still to come.
    Card purchases aren't counted one by one; the card payment is. "Paid" counts what you enter from the schedule, and register entries with the same account and payee.</p>
  ${aheadNote(b)}
  <div class="grid">${section("in", "Coming in")}${section("out", "Going out", "Bills, loan payments and credit card payments.")}
    ${cardChargesCard(b)}
    ${section("move", "Moved between your accounts", "Transfers to savings and the like: not spending, so they're left out of the totals above.")}</div>`;
  q("#prev").onclick = () => shiftBudgetMonth(-1); q("#next").onclick = () => shiftBudgetMonth(1);
  wireBudgetStyle();
}

// ---------- REPORTS ----------
let reportState = { kind: null, range: "this-month" };   // (kind: the area's start, see areaStart)
function rangeDates(r) {
  const t = new Date(); const y = t.getFullYear(), m = t.getMonth();
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  if (r === "this-month") return [iso(new Date(y, m, 1)), iso(t)];
  if (r === "last-month") return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
  if (r === "this-year") return [iso(new Date(y, 0, 1)), iso(t)];
  if (r === "last-year") return [iso(new Date(y - 1, 0, 1)), iso(new Date(y - 1, 11, 31))];
  return [iso(new Date(y, m - 11, 1)), iso(t)];
}
// What Home, Accounts, Bills & Deposits, Budget and Reports show: the environments the bar has in
// view (Mike's rulings, 2026-12-10, retiring each page's own "Show together" picker). The one worked in
// comes first; an item is still changed in its own environment. (Old browser-kept choices are ignored.)
function scopeEnvs() {
  const mine = ((S.me && S.me.envs) || []).map(e => e.id);
  const vis = barEnvs().filter(id => mine.includes(id));
  if (!vis.includes(S.env)) return [S.env];   // (opened from a link elsewhere, or only shared accounts in view)
  return [S.env].concat(vis.filter(id => id !== S.env));
}
function reportScopeAll() { return scopeEnvs().length > 1; }
function scopeQS() { return reportScopeAll() ? "&scope=all&envs=" + scopeEnvs().join(",") : ""; }
// The note tucks up under the page title; when the title's buttons wrap to a row of their own
// (phones, long translations), it starts below them instead (measured, with the header layout).
function fitScopeNotes() {
  qa(".scopenote").forEach(n => {
    const head = n.previousElementSibling;
    const kids = head ? [...head.children].filter(k => k.getClientRects().length) : [];
    if (!kids.length) return;
    const bottom = kids[0].getBoundingClientRect().bottom;
    n.classList.toggle("below", kids.some(k => k.getBoundingClientRect().top >= bottom - 2));
  });
}
// Open something that lives in another of my environments: work there (what's in view stays as it is).
async function goEnv(envId) {
  if (!envId || +envId === S.env) return;
  S.env = +envId; S.navEnv = S.env; S.shareCtx = null; localStorage.setItem("hl-env", S.env);
  await loadBasics();
}
// Links to an account in another of my environments: opened there.
function wireGoEnv() {
  qa("[data-goenv]").forEach(a => a.onclick = async e => {
    e.preventDefault(); await goEnv(+a.dataset.goenv); location.hash = "#/accounts/" + a.dataset.goacct; render();
  });
}
function envTag(x) {
  return reportScopeAll() && x && x.env_name ? ` <span class="pill plain env-tag" title="In ${esc(x.env_name)}">${esc(x.env_name)}</span>` : "";
}
function reportsHead(tabs, st) {
  return `<div class="head" style="display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap"><h1 style="margin-right:auto">Reports</h1></div>
    ${tabStrip("reports", tabs, st.kind, { label: "Reports", href: k => "#/reports/" + k, cls: "reptabs", id: "repTabs", dropCls: "repdrop", dropId: "repSel" })}`;
}
// The Reports picker never wraps: when its row (in whatever language) wouldn't fit on one line,
// the select with the same reports shows in its place, as in Settings. Measured, not guessed.
function fitReportTabs() {
  const row = q("#repTabs"), sel = q("#repSel");
  if (!row || !sel) return;
  // (laid out on one line at their natural widths for a moment: does that line fit?)
  row.hidden = false; row.classList.add("measuring");
  const tight = row.scrollWidth > row.clientWidth + 1;
  row.classList.remove("measuring");
  row.hidden = tight;
  sel.style.display = tight ? "block" : "none";
}
const REPORT_TABS = [["spending", "Where the money goes"], ["income", "Where the money comes from"], ["monthly", "Income vs. spending"], ["networth", "Net worth over time"], ["forecast", "Looking ahead"], ["tax", "Taxes"]];
const reportKinds = () => REPORT_TABS.map(t => t[0]);
async function renderReports() {
  const on = drawing("reports");
  if (!reportKinds().includes(reportState.kind)) reportState.kind = areaStart("reports", reportKinds());
  const st = reportState;
  tabVisit("reports", st.kind);   // (the report last viewed, for this session)
  const allEnvs = reportScopeAll(), sc = scopeQS();
  const tabs = REPORT_TABS;
  let body = "";
  if (st.kind === "tax") {
    view().innerHTML = `${reportsHead(tabs, st)}<div id="taxBody"></div>`;
    await renderTaxReport(q("#taxBody"));
  } else if (st.kind === "spending" || st.kind === "income") {
    const [from, to] = rangeDates(st.range);
    const rows = await GET(`/api/reports/spending?kind=${st.kind === "spending" ? "expense" : "income"}&from=${from}&to=${to}${sc}`);
    if (!on()) return;
    const items = topItems(rows, 10);
    body = `<div class="toolbar">${[["this-month", "This month"], ["last-month", "Last month"], ["this-year", "This year"], ["last-year", "Last year"], ["12", "Last 12 months"]]
      .map(([k, l]) => `<button class="small ${st.range === k ? "primary" : ""}" data-range="${k}">${l}</button>`).join("")}
      <span class="small muted">${niceDate(from)} – ${niceDate(to)}</span></div>
      ${st.kind === "spending" ? `<p class="small muted" id="cardRule">Card spending counts when it's first recorded: a charge on a card where you enter each purchase, when it's charged; a statement on a card kept by statement balance, when the statement closes; a payment to a details-only card, when it's paid.</p>` : ""}
      <div class="grid cols2"><div class="card"><div class="chartwrap">${donut(items, 230)}<div style="flex:1">${legend(items)}</div></div></div>
      <div class="card flush"><table><tr><th>Category</th><th class="num">Total</th><th class="num">Share</th></tr>
      ${rows.map(r => `<tr class="${r.id || allEnvs ? "click" : ""}" ${r.id ? `data-cat="${r.id}"` : (allEnvs ? (r.uncategorized ? 'data-cat="none"' : `data-catname="${esc(r.name)}"`) : "")}><td>${esc(r.name)}${r.includes_shared ? ' <span class="pill green" title="Includes shared accounts">+ shared</span>' : ""}</td><td class="num">${fmt(r.total)}</td><td class="num">${(r.total / Math.max(1, rows.reduce((s, x) => s + x.total, 0)) * 100).toFixed(1)}%</td></tr>`).join("")}
      </table>${rows.length ? "" : `<div class="empty">No transactions in this period</div>`}</div></div><div id="drill"></div>`;
    view().innerHTML = `${reportsHead(tabs, st)}${body}`;
    qa("[data-cat], [data-catname]").forEach(r => r.onclick = async () => {
      // (the same environments the totals cover; money with no category goes by "none")
      const which = r.dataset.cat ? `category=${r.dataset.cat}` : `name=${encodeURIComponent(r.dataset.catname)}`;
      const tx = await GET(`/api/reports/entries?${which}&kind=${st.kind === "spending" ? "expense" : "income"}&from=${from}&to=${to}${sc}`);
      q("#drill").innerHTML = `<div class="card flush" style="margin-top:16px"><div style="padding:12px 14px 4px"><h2>${esc(r.cells[0].textContent)}: ${tx.length} transactions</h2></div>
        <table><tr><th>Date</th><th>Account</th><th>Payee</th><th>Category</th><th class="num">Amount</th></tr>
        ${tx.map(t => `<tr><td class="small">${niceDate(t.date)}</td><td class="small">${esc(t.account_name)}</td><td>${esc(t.payee)}</td><td class="small">${esc(t.category_label)}</td><td class="num">${fmt(t.amount, false, t)}</td></tr>`).join("")}</table></div>`;
    });
  } else if (st.kind === "monthly") {
    const rows = await GET("/api/reports/monthly?months=12" + sc);
    if (!on()) return;
    body = `<div class="card"><div class="small" style="margin-bottom:6px"><span class="pill" style="background:#1f8a8a;color:#fff">Income</span> <span class="pill" style="background:#e08a2e;color:#fff">Spending</span></div>${barChart(rows)}</div>
      <div class="card flush" style="margin-top:16px"><table><tr><th>Month</th><th class="num">Income</th><th class="num">Spending</th><th class="num">Difference</th></tr>
      ${rows.slice().reverse().map(r => `<tr><td>${esc(monthName(r.month))}</td><td class="num">${fmt(r.income)}</td><td class="num">${fmt(r.spending)}</td><td class="num">${fmt(r.net)}</td></tr>`).join("")}</table></div>`;
    view().innerHTML = `${reportsHead(tabs, st)}${body}`;
  } else if (st.kind === "forecast") {
    const days = st.fdays || 90;
    const f = await GET("/api/forecast?days=" + days + sc);
    if (!on()) return;
    // The accounts list under the chart: spending accounts plus anything with scheduled
    // activity, each with a box that shows or hides its line. Which are ticked is
    // remembered per environment; ids that no longer match are dropped, and nothing
    // valid left means the default (the money accounts you spend from).
    const shown = f.accounts.filter(a => a.has_activity || SPENDING_TYPES.includes(a.type));
    const allIds = shown.filter(a => SPENDING_TYPES.includes(a.type) && !a.liability).map(a => String(a.id));
    const valid = new Set(shown.map(a => String(a.id)));
    const saved = fcSaved();
    let chosen = (Array.isArray(saved) ? saved.map(String) : allIds).filter(id => valid.has(id));
    if (Array.isArray(saved) && saved.length && !chosen.length) chosen = allIds.slice();
    let showTotal = fcTotal();
    // A scheduled item picked in the list stays marked while you change the period.
    const evKey = e => [e.date, e.payee, e.account_id, e.amount].join("|");
    const fStart = new Date(f.start + "T00:00:00");
    const dayOf = d => Math.round((new Date(d + "T00:00:00") - fStart) / 864e5);
    let marked = f.events.find(e => evKey(e) === st.fmark) || null;
    body = `<div class="toolbar">${[30, 60, 90, 180, 365].map(n => `<button class="small ${days === n ? "primary" : ""}" data-fdays="${n}">${n} days</button>`).join("")}
        <span class="small muted">From today's balances, plus entries already in your registers for later dates, plus every scheduled bill, deposit, transfer and loan payment not entered yet, each on its date. Bills whose amount varies count at their average (≈).</span></div>
      <div class="card" id="fcCard"><div class="small muted" style="margin-bottom:6px">Tick accounts in the list below to show their lines. Click a scheduled item to mark its day on the chart.
          <a href="#" id="fReset" style="margin-left:10px">Reset accounts</a><a href="#" id="fUnmark" style="margin-left:10px">Clear mark</a></div>
        <div id="fcChart"></div></div>
      <div class="grid cols2" style="margin-top:16px">
        <div class="card flush"><table class="fc-accts"><tr><th class="fc-tick"><input type="checkbox" id="fAll" title="Show all or none" aria-label="Show all accounts"></th><th>Account</th><th class="num">Now</th><th class="num">Lowest</th><th class="num">In ${days} days</th></tr>
          ${shown.map(a => `<tr><td class="fc-tick"><input type="checkbox" id="fa-${a.id}" data-facct="${a.id}"></td>
            <td><label for="fa-${a.id}">${fcLineKey(f, a.id)}${esc(a.name)}</label>${a.low < 0 ? ' <span class="pill red" title="Goes below zero in this period">below 0</span>' : ""}</td>
            <td class="num">${fmt(a.now)}</td><td class="num">${fmt(a.low)}<div class="small muted">${niceDate(a.low_date)}</div></td><td class="num">${fmt(a.end)}</td></tr>`).join("")}
          <tr class="fc-total"><td class="fc-tick"><input type="checkbox" id="fTotal" title="Show the total as a dashed line"></td>
            <td><label for="fTotal">${fcLineKey(f, "total")}Total of the ticked accounts</label></td>
            <td class="num" id="fTotNow"></td><td class="num" id="fTotLow"></td><td class="num" id="fTotEnd"></td></tr></table></div>
        <div class="card flush"><div class="fc-events"><table><tr><th>Date</th><th>What</th><th>Account</th><th class="num">Amount</th></tr>
          ${f.events.map((e, i) => `<tr class="click" data-ev="${i}" title="Click to mark this day on the chart"><td class="small">${niceDate(e.date)}${e.overdue ? ' <span class="pill red">overdue</span>' : ""}</td><td>${esc(e.payee)}${e.entered ? ' <span class="pill plain" title="Already entered in the register for this date">in register</span>' : ""}</td>
            <td class="small">${esc(e.account_name)}</td><td class="num">${e.estimated ? "≈ " : ""}${fmt(e.amount)}</td></tr>`).join("")}</table>
          ${f.events.length ? "" : `<div class="empty">Nothing scheduled. Add bills and deposits to see what's coming.</div>`}</div></div>
      </div>`;
    view().innerHTML = `${reportsHead(tabs, st)}${body}`;
    // Ticking, unticking and marking only redraw the chart and totals: nothing is fetched again.
    const draw = () => {
      qa("[data-facct]").forEach(c => { c.checked = chosen.includes(String(c.dataset.facct)); });
      const all = q("#fAll");
      all.checked = chosen.length === shown.length && shown.length > 0;
      all.indeterminate = chosen.length > 0 && chosen.length < shown.length;
      q("#fReset").hidden = chosen.length === allIds.length && allIds.every(id => chosen.includes(id));
      q("#fUnmark").hidden = !marked;
      let mark = null;
      if (marked) {
        const touched = [marked.account_id, marked.to_account_id].filter(v => v != null).map(String);
        mark = { day: dayOf(marked.date), accounts: touched,
          label: `${niceDate(marked.date)} · ${marked.payee} ${marked.estimated ? "≈ " : ""}${fmt(marked.amount, true)}`,
          note: touched.some(id => chosen.includes(id)) ? "" : `${marked.account_name} isn't ticked` };
      }
      if (chosen.length) fillForecastChart(q("#fcChart"), w => forecastChart(f, chosen, { total: showTotal, mark, w }));
      else { onWidth("chart", null); q("#fcChart").innerHTML = `<div class="empty">Tick an account in the list below to see its forecast.</div>`; }
      fcCharted(f, chosen, showTotal);
      qa(".fc-accts [data-fkey]").forEach(k => { k.outerHTML = fcLineKey(f, k.dataset.fkey); });
      const accs = f.accounts.filter(a => chosen.includes(String(a.id)));
      const tot = Array.from({ length: f.days + 1 }, (_, i) => accs.reduce((s, a) => s + a.series[i], 0));
      const nowTot = accs.reduce((s, a) => s + a.now, 0);
      let lo = 0; tot.forEach((v, i) => { if (v < tot[lo]) lo = i; });
      const loVal = nowTot < tot[lo] ? nowTot : tot[lo], loDay = nowTot < tot[lo] ? 0 : lo;
      const loDate = new Date(fStart); loDate.setDate(loDate.getDate() + loDay);
      q("#fTotNow").innerHTML = accs.length ? fmt(nowTot) : "";
      q("#fTotLow").innerHTML = accs.length ? `${fmt(loVal)}<div class="small muted">${niceDate(new Date(loDate.getTime() - loDate.getTimezoneOffset() * 60000).toISOString().slice(0, 10))}</div>` : "";
      q("#fTotEnd").innerHTML = accs.length ? fmt(tot[tot.length - 1]) : "";
      const tc = q("#fTotal");
      tc.checked = showTotal; tc.disabled = chosen.length < 2;
      tc.title = chosen.length < 2 ? "Tick two or more accounts to show their total" : "Show the total as a dashed line";
      qa("[data-ev]").forEach(r => {
        const e = f.events[+r.dataset.ev];
        r.classList.toggle("sel", e === marked);
        r.classList.toggle("fc-sameday", !!marked && e !== marked && e.date === marked.date);
      });
    };
    qa("[data-fdays]").forEach(b => b.onclick = () => { reportState.fdays = +b.dataset.fdays; renderReports(); });
    const keep = () => { fcSave(chosen); draw(); };
    // Toggle exactly the box that was clicked (ids are text: "3" or "s1" for a shared account).
    qa("[data-facct]").forEach(c => c.onchange = () => {
      const id = String(c.dataset.facct);
      chosen = c.checked ? Array.from(new Set(chosen.concat([id]))) : chosen.filter(x => x !== id);
      keep();
    });
    q("#fAll").onchange = e => { chosen = e.target.checked ? shown.map(a => String(a.id)) : []; keep(); };
    q("#fReset").onclick = e => { e.preventDefault(); chosen = allIds.slice(); fcSave(null); draw(); };
    q("#fTotal").onchange = e => { showTotal = e.target.checked; fcSaveTotal(showTotal); draw(); };
    q("#fUnmark").onclick = e => { e.preventDefault(); marked = null; st.fmark = null; draw(); };
    qa("[data-ev]").forEach(r => r.onclick = () => {
      const e = f.events[+r.dataset.ev];
      marked = marked === e ? null : e;
      st.fmark = marked ? evKey(marked) : null;
      draw();
      // On a small screen the chart may be out of sight: bring it into view.
      const card = q("#fcCard").getBoundingClientRect();
      if (marked && (card.top < 0 || card.bottom > innerHeight)) q("#fcCard").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    draw();
  } else {
    const rows = await GET("/api/reports/networth?months=12" + sc);
    if (!on()) return;
    body = `<div class="card">${lineChart(rows, "net_worth")}</div>
      <div class="card flush" style="margin-top:16px"><table><tr><th>End of</th><th class="num">Net worth</th><th class="num">Change</th></tr>
      ${rows.map((r, i) => ({ r, ch: i ? r.net_worth - rows[i - 1].net_worth : null })).reverse().map(({ r, ch }) => `<tr><td>${esc(monthName(r.month))}</td><td class="num">${fmt(r.net_worth)}</td><td class="num">${ch == null ? "" : fmt(ch)}</td></tr>`).join("")}</table></div>`;
    view().innerHTML = `${reportsHead(tabs, st)}${body}`;
  }
  fitReportTabs();   // (each report has its own address now, #/reports/<kind>: the strip and its drop-down go there)
  qa("[data-range]").forEach(b => b.onclick = () => { reportState.range = b.dataset.range; renderReports(); });
  helpLinkInTitle("reports");
}

// ---------- TAX REPORT ----------
// Everything in categories marked "Tax related" for one year, each entry listed, plus
// money in and out of Health Savings Accounts against the year's IRS limit (all HSAs
// together, employer money included). A summary to hand to a preparer, not tax advice.
function defaultTaxYear() {
  const t = new Date();
  return t.getMonth() < 4 ? t.getFullYear() - 1 : t.getFullYear();   // Jan-Apr: last year's taxes
}
function taxCsv(r) {
  const cell = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out = [["Section", "Category or account", "Date", "Payee", "Account", "Memo", "Amount"]];
  for (const [side, label] of [["income", "Income"], ["expense", "Deductions and expenses"]]) {
    for (const g of r[side]) {
      for (const i of g.items) out.push([label, g.name, i.date, i.payee, i.account_name, i.memo, dollars(i.amount)]);
      out.push([label, g.name + " (total)", "", "", "", "", dollars(g.total)]);
    }
  }
  for (const e of r.pay || []) {
    for (const d of e.earnings) out.push(["Pay: earnings", e.employer, "", d.label, d.goes_to, `${d.count} paystubs`, dollars(d.total)]);
    out.push(["Pay: gross", e.employer, "", "", "", "", dollars(e.gross)]);
    for (const d of e.deductions) out.push(["Pay: taxes and deductions", e.employer, "", d.label, d.goes_to, `${d.count} paystubs`, dollars(-d.total)]);
    out.push(["Pay: take-home", e.employer, "", "", e.accounts.join("; "), "", dollars(e.net)]);
  }
  for (const h of r.hsa) {
    for (const i of h.contributions) {
      const who = i.pretax ? "HSA contribution (pre-tax: employer or payroll)" : "HSA contribution (you, after tax)";
      out.push([who, h.name, i.date, i.from, h.name, i.counts_for !== +i.date.slice(0, 4) ? `counts for ${i.counts_for}` : i.memo, dollars(i.amount)]);
    }
    for (const i of h.withdrawals) out.push(["HSA withdrawal", h.name, i.date, i.to, h.name, i.memo, dollars(i.amount)]);
    if (h.earnings) out.push(["HSA interest and growth", h.name, "", "", h.name, "", dollars(h.earnings)]);
  }
  const t = r.hsa_totals;
  if (r.hsa.length) {
    out.push(["HSA totals", "Contributed by you (after tax)", "", "", "", "", dollars(t.personal)]);
    out.push(["HSA totals", "Contributed by employer (pre-tax)", "", "", "", "", dollars(t.employer)]);
    if (t.limit != null) out.push(["HSA totals", `IRS limit you entered for ${r.year}`, "", "", "", "", dollars(t.limit)]);
    out.push(["HSA totals", "Withdrawals", "", "", "", "", dollars(t.withdrawn)]);
  }
  return out.map(row => row.map(cell).join(",")).join("\r\n");
}
async function renderTaxReport(el) {
  const st = reportState;
  const y = st.taxYear || defaultTaxYear();
  const r = await GET("/api/reports/tax?year=" + y + scopeQS());
  if (!el.isConnected) return;   // (another page, or a newer drawing of this one, took its place)
  const thisYear = new Date().getFullYear();
  const years = []; for (let i = thisYear; i >= thisYear - 6; i--) years.push(i);
  const edit = canEdit() && !S.shareCtx;
  const txRows = items => items.map(i => `<tr><td class="small">${niceDate(i.date)}</td><td>${esc(i.payee)}${i.memo ? `<div class="small muted">${esc(i.memo)}</div>` : ""}</td><td class="small">${esc(i.account_name)}</td><td class="num">${fmt(i.amount)}</td></tr>`).join("");
  const section = (title, groups, hint) => `<div class="card flush taxsec"><div style="padding:12px 14px 4px"><h2>${title}</h2><div class="small muted">${hint}</div></div>
    ${groups.length ? `<table><tr><th>Category</th><th class="num">Total</th></tr>
      ${groups.map((g, gi) => `<tr class="click" data-taxg="${title[0]}${gi}"><td><span class="taxcaret">▸</span> ${esc(g.name)} <span class="small muted">(${g.items.length})</span></td><td class="num">${fmt(g.total)}</td></tr>
        <tr class="taxitems" id="taxg-${title[0]}${gi}" hidden><td colspan="2" style="padding:0"><table class="inner"><tr><th>Date</th><th>Payee</th><th>Account</th><th class="num">Amount</th></tr>${txRows(g.items)}</table></td></tr>`).join("")}
      <tr class="fc-total"><td>Total</td><td class="num">${fmt(groups.reduce((s, g) => s + g.total, 0))}</td></tr></table>`
    : `<div class="empty">Nothing in a tax-related category in ${y}.</div>`}</div>`;
  const t = r.hsa_totals;
  const yearSel = (i, cls) => {
    const made = +i.date.slice(0, 4);
    if (!i.may_move || !edit) return i.counts_for !== made ? `<span class="pill">counts for ${i.counts_for}</span>` : "";
    return `<label class="small">counts for <select class="${cls}" data-taxyear="${i.id}">${[made - 1, made].map(v => `<option ${v === i.counts_for ? "selected" : ""}>${v}</option>`).join("")}</select></label>`;
  };
  const hsaAcct = h => `<div class="card flush taxsec"><div style="padding:12px 14px 4px"><h2>${esc(h.name)}</h2>
      <div class="small muted">${h.source === "employer" ? "Money put in by your employer or through payroll, before tax: it shows on your W-2 (box 12, code W), not as a deduction." : "Money you put in yourself, after tax: deductible on Form 8889."}</div></div>
    <table><tr><th>Date</th><th>Put in / taken out</th><th></th><th class="num">Amount</th></tr>
      ${h.contributions.map(i => `<tr><td class="small">${niceDate(i.date)}</td><td>In from ${esc(i.from || "?")}</td><td>${yearSel(i)}</td><td class="num">${fmt(i.amount)}</td></tr>`).join("")}
      ${h.next_year.map(i => `<tr class="muted"><td class="small">${niceDate(i.date)}</td><td>In from ${esc(i.from || "?")} <span class="small">(made early ${y + 1}: counts for ${y + 1} unless you say ${y})</span></td><td>${yearSel(i)}</td><td class="num">${fmt(i.amount)}</td></tr>`).join("")}
      ${h.earnings ? `<tr><td></td><td>Interest and growth <span class="small muted">(not a contribution)</span></td><td></td><td class="num">${fmt(h.earnings)}</td></tr>` : ""}
      ${h.withdrawals.map(i => `<tr><td class="small">${niceDate(i.date)}</td><td>Out to ${esc(i.to || "?")}</td><td></td><td class="num">${fmt(-i.amount)}</td></tr>`).join("")}
      ${h.contributions.length || h.withdrawals.length || h.earnings || h.next_year.length ? "" : `<tr><td colspan="4" class="empty">Nothing in or out in ${y}.</td></tr>`}
      <tr class="fc-total"><td></td><td>Contributions counted for ${y}</td><td></td><td class="num">${fmt(h.contributed)}</td></tr>
      <tr class="fc-total"><td></td><td>Withdrawals in ${y}</td><td></td><td class="num">${fmt(-h.withdrawn)}</td></tr></table>
    ${h.cards.map(c => `<div class="small" style="padding:8px 14px">${c.paid === c.charged ? '<span class="pill green">matches</span>' : '<span class="pill amber">check</span>'}
      Paid to ${esc(c.name)} from this HSA: <b>${fmt(c.paid, true)}</b>; charged on that card in ${y}: <b>${fmt(c.charged, true)}</b>.
      ${c.paid === c.charged ? "" : "A difference can be a statement not entered yet, a payment made in the next year for this year's charges, or spending on the card that wasn't for the HSA."}</div>`).join("")}</div>`;
  // Pay from paystubs: gross vs take-home per employer, and every tax and deduction.
  const payCard = e => {
    const ded = e.deductions.reduce((s, d) => s + d.total, 0);
    const pct = v => e.gross ? ` <span class="small muted">${(v / e.gross * 100).toFixed(1)}%</span>` : "";
    return `<div class="card flush taxsec"><div style="padding:12px 14px 4px"><h2>${esc(e.employer)}</h2>
        <div class="small muted">${e.paystubs} paystub${e.paystubs === 1 ? "" : "s"}, ${niceDate(e.first)} – ${niceDate(e.last)} · take-home pay into ${esc(e.accounts.join(", "))}</div></div>
      <table><tr><th>Earnings</th><th></th><th class="num">${y}</th></tr>
        ${e.earnings.map(d => `<tr><td>${esc(d.label)}</td><td class="small muted">${esc(d.goes_to)}</td><td class="num">${fmt(d.total)}</td></tr>`).join("")}
        <tr class="fc-total"><td>Gross pay</td><td></td><td class="num">${fmt(e.gross)}</td></tr>
        <tr><th>Taxes and deductions</th><th>Where it went</th><th></th></tr>
        ${e.deductions.map(d => `<tr><td>${esc(d.label)}</td><td class="small muted">${d.transfer ? "→ " : ""}${esc(d.goes_to)}</td><td class="num">${fmt(-d.total)}${pct(d.total)}</td></tr>`).join("")}
        <tr class="fc-total"><td>All taxes and deductions</td><td></td><td class="num">${fmt(-ded)}${pct(ded)}</td></tr>
        <tr class="fc-total"><td><b>Take-home pay</b></td><td></td><td class="num"><b>${fmt(e.net)}</b>${pct(e.net)}</td></tr></table>
      <div class="small muted" style="padding:8px 14px">Check these against your W-2: box 1 is usually gross pay less pre-tax deductions (401(k), HSA, health insurance), and boxes 2, 4 and 6 should match the federal income tax, Social Security and Medicare above.</div></div>`;
  };
  // Paychecks with less filled in than is usual for their employer (each links to its account).
  const pcs = (r.paychecks || []).filter(e => e.flagged.length || e.take_home_only);
  const paycheckCard = pcs.length ? `<div class="card taxsec noprint-soft"><h3 style="margin-top:0">Paychecks to check</h3>
    ${pcs.map(e => `<div style="margin-bottom:8px"><b>${esc(e.employer)}</b>: usually <i>${esc(e.usual_words)}</i>.
      ${e.flagged.length ? `<span class="pill amber">${e.flagged.length} of ${e.count} missing something</span>` : `<span class="pill green">all ${e.count} as usual</span>`}
      ${e.take_home_only && e.usual === "net" ? `<span class="small muted">(take-home pay only: gross pay and taxes aren't in this report for them)</span>` : ""}
      ${e.flagged.length ? `<ul class="small" style="margin:4px 0 0 18px;padding:0">${e.flagged.slice(0, 20).map(p =>
        `<li><a href="#/accounts/${p.account_id}">${esc(niceDate(p.date))}, ${fmt(p.net, true)}</a>: ${esc(p.flag)}</li>`).join("")}${e.flagged.length > 20 ? `<li>…and ${e.flagged.length - 20} more</li>` : ""}</ul>` : ""}</div>`).join("")}
    <div class="small muted">Open the entry in its register and choose <b>Add paystub details</b> (or open the paystub), or <b>Complete as is</b> when that's all it will have.</div></div>` : "";
  const pay = (r.pay && r.pay.length
    ? `<h2 class="taxhead">Pay (from paystubs)</h2>${r.pay.map(payCard).join("")}`
    : `<div class="card small muted taxsec">Want gross vs take-home pay here? Record paychecks as paystubs: in the account the pay goes into, choose <b>Paycheck…</b> above the entry line. Each one after the first starts as a copy of the last.</div>`) + paycheckCard;
  const over = t.room != null && t.room < 0;
  const hsa = !r.hsa.length ? (r.has_hsa_accounts ? "" : `<div class="card small muted taxsec">Have a Health Savings Account? Open it under Accounts, choose <b>Details</b> and tick <b>This is a Health Savings Account (HSA)</b>; its contributions and withdrawals then show here.</div>`)
    : `<h2 class="taxhead">Health Savings Accounts (HSA)</h2>
    <div class="card taxsec"><div class="grid cols2"><div>
      <div class="setrow"><label>You put in (after tax)</label><div><b>${fmt(t.personal, true)}</b> <span class="small muted">deductible, Form 8889 line 2</span></div></div>
      <div class="setrow"><label>Employer / payroll (pre-tax)</label><div><b>${fmt(t.employer, true)}</b> <span class="small muted">on your W-2, box 12 code W</span></div></div>
      <div class="setrow"><label>All HSAs together</label><div><b>${fmt(t.total, true)}</b>${t.limit != null ? ` of ${fmt(t.limit, true)} ${over ? `<span class="pill red">${fmt(-t.room, true)} over the limit</span>` : `<span class="pill green">${fmt(t.room, true)} room left</span>`}` : ""}</div></div>
      <div class="setrow"><label>Withdrawals</label><div><b>${fmt(t.withdrawn, true)}</b> <span class="small muted">Form 8889 line 14a: keep receipts showing they paid for eligible care</span></div></div>
    </div><div>
      <div class="setrow"><label>IRS limit for ${y}</label><div>${edit ? `<input id="hsaLimit" class="small" style="width:9em" inputmode="decimal" value="${t.limit != null ? dollars(t.limit) : ""}" placeholder="e.g. 4400.00"> <button class="small" id="hsaLimitSave">Save</button>` : (t.limit != null ? fmt(t.limit, true) : "not entered")}
        <div class="small muted" style="margin-top:4px">The yearly maximum for <b>all</b> your HSAs together, employer money included: self-only or family coverage, plus the age-55 catch-up if it applies. The IRS sets it each year; your HSA provider lists it.</div></div></div>
    </div></div>${over ? `<div class="small" style="color:var(--red,#c0392b);margin-top:6px">More went in than the limit you entered. Ask your HSA provider about removing the excess before your tax filing deadline.</div>` : ""}</div>
    ${r.hsa.map(hsaAcct).join("")}`;
  el.innerHTML = `<div class="toolbar noprint"><label class="small">Tax year <select id="taxYear">${years.map(v => `<option ${v === y ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <button class="small" id="taxOpen">Show every entry</button><button class="small" id="taxCsv">Download spreadsheet (CSV)</button><button class="small" id="taxPrint">Print or save as PDF</button></div>
    <div class="printonly"><h2>Tax summary for ${y}</h2></div>
    ${(r.other_currencies || []).length ? `<div class="notice" style="margin:0 0 10px">Accounts in other currencies aren't in this report
      (<span translate="no">${r.other_currencies.map(a => `${esc(a.name)} ${esc(a.currency)}`).join(", ")}</span>): a tax return needs official exchange rates, so add those amounts yourself.</div>` : ""}
    <p class="small muted">Everything in categories marked <b>Tax related</b> (change that under Categories), January 1 – December 31, ${y}${r.income.concat(r.expense).some(g => g.items.some(i => i.shared)) || r.hsa.some(h => h.shared) ? ", accounts shared with you included" : ""}.
      A summary to check against your tax forms (W-2, 1099, 1098) or to give your tax preparer; it isn't tax advice.</p>
    ${section("Income", r.income, "Wages, interest, dividends and other income in tax-related categories.")}
    ${section("Deductions and expenses", r.expense, "Medical, charitable gifts, taxes paid, mortgage interest and other tax-related spending.")}
    ${pay}
    ${hsa}`;
  q("#taxYear").onchange = e => { reportState.taxYear = +e.target.value; renderReports(); };
  const openAll = open => qa(".taxitems").forEach(row => { row.hidden = !open; row.previousElementSibling.querySelector(".taxcaret").textContent = open ? "▾" : "▸"; });
  q("#taxOpen").onclick = () => { const anyClosed = qa(".taxitems").some(r => r.hidden); openAll(anyClosed); q("#taxOpen").textContent = anyClosed ? "Hide entries" : "Show every entry"; };
  qa("[data-taxg]").forEach(row => row.onclick = () => {
    const det = q("#taxg-" + row.dataset.taxg); det.hidden = !det.hidden;
    row.querySelector(".taxcaret").textContent = det.hidden ? "▸" : "▾";
  });
  q("#taxPrint").onclick = () => { openAll(true); window.print(); };
  q("#taxCsv").onclick = () => {
    const blob = new Blob([taxCsv(r)], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `MoneyThistle-taxes-${y}.csv`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };
  if (q("#hsaLimitSave")) q("#hsaLimitSave").onclick = async () => {
    try { await api("PUT", "/api/tax/hsa-limit", { year: y, amount: q("#hsaLimit").value.trim() }); toast("Saved"); renderReports(); }
    catch (e) { toast(e.message, true); }
  };
  qa("[data-taxyear]").forEach(s => s.onchange = async () => {
    try { await api("PUT", `/api/transactions/${s.dataset.taxyear}/tax-year`, { tax_year: +s.value }); renderReports(); }
    catch (e) { toast(e.message, true); }
  });
}

// ---------- CATEGORIES ----------
async function editCategory(cat) {
  const c = cat || { name: "", kind: "expense", parent_id: null, tax_related: 0, in_budget: 0 };
  // A category has its own name (shown in any language it has no name for) and a name per
  // language. The own name is the English one unless it was typed in another language (it's
  // then the same as that language's name).
  const had = c.names || {};
  const enIsOwn = cat ? !had.en && !["fr", "es", "pt"].some(l => had[l] === c.name) : LANG === "en";
  const nameIn = l => l === "en" && enIsOwn ? c.name : (had[l] || "");
  const others = LANGS.filter(l => l[0] !== LANG);
  const body = `<div class="form"><div class="wide"><label>Name</label><input name="name" value="${esc(cat ? catName(c) : "")}"></div>
    <details class="wide"><summary>Name in other languages</summary>
      <p class="small muted" style="margin:6px 0">Shown to people who use MoneyThistle in that language. Left empty, they see the name above.</p>
      <div class="form">${others.map(([code, label]) => `<div><label translate="no">${esc(label)}</label><input name="name_${code}" value="${esc(nameIn(code))}" lang="${code}"></div>`).join("")}</div>
    </details>
    <div><label>Kind</label><select name="kind"><option value="expense" ${c.kind === "expense" ? "selected" : ""}>Expense</option><option value="income" ${c.kind === "income" ? "selected" : ""}>Income</option></select></div>
    <div class="wide"><label>Subcategory of</label><select name="parent_id">${catOptions(c.parent_id, { topOnly: true, blank: "(a main category)" })}</select></div>
    <div><label class="check"><input type="checkbox" name="tax_related" ${c.tax_related ? "checked" : ""}> Tax related</label></div>
    <div><label class="check"><input type="checkbox" name="in_budget" ${c.in_budget ? "checked" : ""}> Show in budget</label></div></div>`;
  const btns = [{ label: "Cancel" }];
  if (cat) btns.unshift({ label: "Delete", cls: "danger", action: async () => {
    if (!(await confirmBox(`Delete "${catFull(c)}"? ${c.used ? c.used + " transactions will have no category." : ""}`))) return false;
    await api("DELETE", "/api/categories/" + c.id); render(); } });
  btns.push({ label: "Save", cls: "primary", action: async root => {
    const f = formData(root); if (!f.parent_id) f.parent_id = null;
    let own = cat ? c.name : (f.name || "").trim();
    const names = {};
    for (const [code] of LANGS) {
      const v = String((code === LANG ? f.name : f["name_" + code]) || "").trim();
      delete f["name_" + code];
      if (code === "en" && enIsOwn) { if (v) own = v; continue; }
      // (a name the same as the own name isn't kept as a language's name of its own, unless
      // it was one already or the category is new in that language)
      names[code] = cat && !had[code] && v === own ? "" : v;
    }
    f.name = own; f.names = names;
    if (cat) await api("PUT", "/api/categories/" + c.id, f); else await api("POST", "/api/categories", f);
    toast("Saved"); render(); } });
  return dialog(cat ? "Change category" : "New category", body, btns);
}
async function renderCategories() {
  const on = drawing("settings", "categories");
  await loadBasics();
  if (!on()) return;
  const sect = (kind, title) => `<div class="card flush"><div style="padding:12px 14px 4px"><h2>${title}</h2></div><table class="cattree">
    <tr><th>Category</th><th>Tax</th><th>Budget</th><th class="num">Used</th></tr>
    ${S.cats.filter(c => c.kind === kind).map(c => `<tr class="click" data-c="${c.id}"><td class="${c.parent_id ? "sub" : ""}">${c.parent_id ? "" : "<b>"}${esc(catName(c))}${c.parent_id ? "" : "</b>"}</td>
      <td>${c.tax_related ? '<span class="pill amber">tax</span>' : ""}</td><td>${c.in_budget ? '<span class="pill">budget</span>' : ""}</td><td class="num small">${c.used || ""}</td></tr>`).join("")}</table></div>`;
  view().innerHTML = `<h1>Categories</h1><div class="toolbar"><button class="primary" id="nc">New category</button>
    <span class="small muted">Click a category to rename it, move it or delete it.</span></div>
    <div class="grid cols2">${sect("expense", "Expense categories")}<div class="grid" style="align-content:start">
      <div class="card"><h2>Transfers between my accounts</h2>
        <p class="small" style="margin-top:0">Moving money between your own accounts isn't income or spending, so it has its own entries at the top of every
        Category list: <b>Transfer to …</b> (on a withdrawal) and <b>Transfer from …</b> (on a deposit), one for each account.
        Pick one and the matching entry is added to the other account's register; changing or deleting one changes both.
        Reports and the budget leave transfers out.</p>
        ${S.accounts.length ? `<div class="small muted">Your accounts: ${S.accounts.map(a => esc(a.name)).join(", ")}</div>` : `<div class="small muted">Add accounts to transfer between them.</div>`}
      </div>
      ${sect("income", "Income categories")}</div></div>`;
  q("#nc").onclick = () => editCategory(null);
  qa("[data-c]").forEach(r => r.onclick = () => { const c = S.cats.find(x => x.id == r.dataset.c); if (c.kind !== "none") editCategory(c); });
}

// ---------- BACKUPS ----------
// Nextcloud's WebDAV address is https://SERVER/remote.php/dav/files/USER/FOLDER: made
// from the plain fields, and read back into them.
function ncAddress(server, user, folder) {
  server = server.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(server)) server = "https://" + server;
  const path = folder.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `${server}/remote.php/dav/files/${encodeURIComponent(user)}/${path}`;
}
function ncParts(url) {
  const m = String(url || "").match(/^(https?:\/\/[^/]+(?:\/[^/]+)*?)\/remote\.php\/dav\/files\/([^/]+)\/(.+?)\/?$/i);
  if (!m) return { server: "", folder: "", user: "" };
  const dec = v => { try { return decodeURIComponent(v); } catch (e) { return v; } };
  return { server: m[1], user: dec(m[2]), folder: dec(m[3]) };
}
async function renderBackup() {
  const on = drawing("settings", "backups");
  const [s, list, log] = await Promise.all([GET("/api/backup/settings"), GET("/api/backup/list").catch(e => ({ backups: [], errors: [{ destination: "?", error: e.message }] })), GET("/api/backup/log")]);
  if (!on()) return;
  const locked = k => s.env_locked.includes(k) ? "disabled title='Set by the container (environment variable)'" : "";
  view().innerHTML = `<h1>Backups</h1>
  ${list.errors.map(e => `<div class="notice err">${esc(e.destination)}: ${esc(e.error)}</div>`).join("")}
  <div class="grid cols2">
    <div class="grid" style="align-content:start">
      <div class="card" data-guard="#saveS"><h2>Automatic backups</h2>
        <label class="check"><input type="checkbox" id="on_change" ${s.on_change ? "checked" : ""}> Back up after I make changes</label>
        <div class="small muted" style="margin:0 0 6px 24px">A few minutes after you change something, and when MoneyThistle stops. Older backups are kept by day, week and month.</div>
        ${moreFold("backup-rules", `
        <div class="small muted" style="margin:0 0 6px">After changes: once the app has been quiet for <input id="idle_minutes" class="num" style="width:56px" value="${s.idle_minutes}"> minutes.
          Keep the <input id="keep_change" class="num" style="width:56px" value="${s.keep_change}"> most recent of these.</div>
        <label class="check"><input type="checkbox" id="scheduled" ${s.scheduled ? "checked" : ""}> Also make a scheduled backup every <input id="interval_days" class="num" style="width:56px" value="${s.interval_days}"> days</label>
        <div class="small muted" style="margin:0 0 6px 24px">Keep the <input id="keep_scheduled" class="num" style="width:56px" value="${s.keep_scheduled}"> most recent scheduled backups.
          ${s.last_scheduled ? "Last one: " + niceDate(s.last_scheduled) + "." : "None made yet."}</div>
        <div style="margin:4px 0 8px"><b>Going back further</b>
          <div class="small muted" style="margin-top:2px">Also keep the last backup of each of the latest
            <input id="keep_daily" class="num" style="width:48px" value="${s.keep_daily}"> days,
            <input id="keep_weekly" class="num" style="width:48px" value="${s.keep_weekly}"> weeks and
            <input id="keep_monthly" class="num" style="width:48px" value="${s.keep_monthly}"> months (0 turns one off).
            So a mistake you only notice days or months later can still be undone from a backup made before it,
            even after a busy day of changes. Backups you make with <b>Back up now</b> are never cleared.</div></div>
        <label class="check"><input type="checkbox" id="compress" ${s.compress ? "checked" : ""}> Compress backup files</label>`, false, "When to back up and how many to keep")}
      </div>
      <div class="card" data-guard="#saveS"><h2>Encryption</h2>
        <label class="check"><input type="checkbox" id="encrypt" ${s.encrypt ? "checked" : ""}> Encrypt backups with a password</label>
        <div class="form" style="margin-left:24px"><div class="wide" style="grid-column:1/-1"><label>Backup password <span class="muted">(10 characters or more)</span></label>
          <input id="backup_password" type="password" autocomplete="new-password" placeholder="${s.backup_password_set ? "(saved, type to change)" : ""}"></div></div>
        <p class="small muted" style="margin-left:24px"><b>Write the password down somewhere safe</b>: restoring on another computer, or after losing this one, needs it, and nobody can recover it.</p>
        ${moreFold("backup-crypto", `<p class="small muted" style="margin:0">Each backup is locked with this password (scrypt + ChaCha20, with a tamper check), so a copy on Nextcloud or another server can't be read without it.
          MoneyThistle keeps the password to make backups on its own.
          Every backup is read back after it's saved (same SHA-256, decrypts, every file in it opens) before it counts as done.</p>`, false, "How it works")}
      </div>
      <div class="card" data-guard="#saveS"><h2>Where to keep them</h2>
        <label class="check"><input type="checkbox" id="webdav_enabled" ${s.webdav_enabled ? "checked" : ""}> Back up to Nextcloud</label>
        <div class="form" style="margin-left:24px">
          <div class="wide" style="grid-column:1/-1"><label>Your Nextcloud address</label><input id="nc_server" placeholder="https://cloud.example.com" value="${esc(ncParts(s.webdav_url).server)}" ${locked("WEBDAV_URL")}></div>
          <div><label>User name</label><input id="webdav_user" value="${esc(s.webdav_user)}" autocomplete="off" ${locked("WEBDAV_USER")}></div>
          <div><label>App password</label><input id="webdav_password" type="password" autocomplete="new-password" placeholder="${s.webdav_password_set ? "(saved, type to change)" : ""}" ${locked("WEBDAV_PASSWORD")}></div>
          <div class="wide" style="grid-column:1/-1"><label>Folder there</label><input id="nc_folder" placeholder="MoneyThistle" value="${esc(ncParts(s.webdav_url).folder)}" ${locked("WEBDAV_URL")}></div>
        </div>
        <p class="small muted" style="margin-left:24px">In Nextcloud, open <b>Settings → Security</b> and create an <b>app password</b> for MoneyThistle. The folder is made if it isn't there.</p>
        ${moreFold("backup-where", `
          <label class="check"><input type="checkbox" id="local_enabled" ${s.local_enabled ? "checked" : ""}> Also keep them in a folder</label>
          <div style="margin-left:24px"><input id="local_dir" style="width:100%" value="${esc(s.local_dir)}" ${locked("BACKUP_DIR")}>
            <div class="small muted">In Docker this is the <code>/backups</code> volume. Point it at a synced folder (Nextcloud, Dropbox, a NAS share) if you like.</div></div>
          <div style="margin-top:10px"><label>WebDAV folder address <span class="muted">(another WebDAV server, or a Nextcloud address of your own)</span></label>
            <input id="webdav_url" style="width:100%" value="${esc(s.webdav_url)}" placeholder="https://cloud.example.com/remote.php/dav/files/USERNAME/Backups/Money" ${locked("WEBDAV_URL")}>
            <div class="small muted">Filled in from the Nextcloud fields above. ownCloud, Synology, Box and other WebDAV services take their own address here.</div></div>`,
          s.local_enabled || (s.webdav_url && !ncParts(s.webdav_url).server), "Other places")}
      </div>
      <div class="toolbar"><button class="primary" id="saveS">Save settings</button><button id="now">Back up now</button>
        <button id="restoreFile" title="Put back a backup file you have (from Nextcloud, a USB stick, another computer)">Restore from a file…</button></div>
    </div>
    <div class="grid" style="align-content:start">
      <div class="card flush"><div style="padding:12px 14px 4px"><h2>Your backups</h2></div>
        <table><tr><th>Made</th><th>Kind</th><th title="Why it's kept: recent, or the last of its day, week or month">Kept as</th><th>Where</th><th class="num">Size</th><th></th></tr>
        ${list.backups.map(b => `<tr><td class="small">${esc(niceTime(b.when))}</td><td><span class="pill ${b.kind === "scheduled" ? "green" : (b.kind === "manual" ? "amber" : "")}">${b.kind === "auto" ? "after changes" : b.kind}</span></td>
          <td class="small muted">${esc(b.kept_as || "")}</td>
          <td class="small">${b.destination === "webdav" ? "WebDAV" : "Folder"}</td><td class="num small">${b.size == null ? "" : (b.size / 1024).toFixed(0) + " KB"}</td>
          <td class="num" style="white-space:nowrap">${b.name.endsWith(".enc") ? '<span class="pill" title="Encrypted with the backup password">🔒</span> ' : ""}<button class="small" data-verify="${esc(b.name)}" data-dest="${b.destination}" title="Download it and check it opens">Verify</button>
            <button class="small" data-restore="${esc(b.name)}" data-dest="${b.destination}">Restore</button>
            <button class="small danger trash" data-bdel="${esc(b.name)}" data-dest="${b.destination}" data-when="${esc(b.when)}" data-kind="${esc(b.kind)}" title="Delete this backup" aria-label="Delete this backup">${TRASH_ICON}</button></td></tr>`).join("")}</table>
        ${list.backups.length ? "" : `<div class="empty">No backups yet. Click <b>Back up now</b> to make the first one.</div>`}</div>
      <div class="card flush"><div style="padding:12px 14px 4px"><h2>Recent backup activity</h2></div>
        <table>${log.map(l => `<tr><td class="small">${esc(niceTime(l.at))}</td><td class="small">${esc(l.kind)} → ${esc(l.destination)}</td>
          <td>${l.ok ? '<span class="pill green">done</span>' : '<span class="pill red">failed</span>'}</td><td class="small muted">${esc(l.ok ? (String(l.message || "").includes("verified") ? "verified" + (String(l.message).includes("encrypted") ? " · encrypted" : "") : "") : l.message)}</td></tr>`).join("")}</table>
        ${log.length ? "" : `<div class="empty">Nothing yet</div>`}</div>
    </div>
  </div>`;
  const collect = () => {
    const o = {};
    for (const k of ["on_change", "scheduled", "compress", "local_enabled", "webdav_enabled", "encrypt"]) o[k] = q("#" + k).checked;
    if (q("#backup_password").value) o.backup_password = q("#backup_password").value;
    for (const k of ["idle_minutes", "keep_change", "interval_days", "keep_scheduled", "keep_daily", "keep_weekly", "keep_monthly"]) o[k] = q("#" + k).value;
    for (const k of ["local_dir", "webdav_url", "webdav_user"]) if (!q("#" + k).disabled) o[k] = q("#" + k).value;
    // The simple Nextcloud fields make the WebDAV address, only when they were changed (and
    // never over one typed by hand). Nextcloud's address names the account's own id, which can
    // differ from the sign-in name (an email address): an existing address keeps its id.
    const server = q("#nc_server").value.trim(), folder = q("#nc_folder").value.trim() || "MoneyThistle";
    const was = ncParts(s.webdav_url);
    const changed = !s.webdav_url || server !== was.server || folder !== was.folder;
    if (server && changed && !q("#webdav_url").disabled && q("#webdav_url").value === s.webdav_url) {
      o.webdav_url = ncAddress(server, was.user || q("#webdav_user").value.trim(), folder);
    }
    if (q("#webdav_password").value) o.webdav_password = q("#webdav_password").value;
    return o;
  };
  q("#saveS").onclick = async () => { try { await api("PUT", "/api/backup/settings", collect()); toast("Backup settings saved"); renderBackup().then(settingsSaveBar); } catch (e) { toast(e.message, true); } };
  q("#restoreFile").onclick = () => dialog("Restore from a file", `<p class="small">Everything goes back to how it was in that backup: every environment,
      entry, receipt and sign-in. Changes made since then are lost, so a safety copy of everything as it is now is saved in the backup folder first.</p>
    <div class="form" style="grid-template-columns:1fr"><div><label>Backup file</label><input type="file" id="rfFile" accept=".zip,.enc,.db,.gz"></div>
      <div><label>Backup password <span class="muted">(if it's encrypted with a different one than now)</span></label><input type="password" id="rfPw" autocomplete="off"></div></div>`,
    [{ label: "Cancel" }, { label: "Restore", cls: "danger", action: async root => {
      const file = q("#rfFile", root).files[0];
      if (!file) throw new Error("Choose the backup file first.");
      const r = await uploadRestore("/api/backup/restore-upload", file, q("#rfPw", root).value);
      toast(`Restored ${r.restored}`); setTimeout(() => location.reload(), 1200);
    } }]);
  q("#now").onclick = async () => {
    try {
      await api("PUT", "/api/backup/settings", collect());
      q("#now").disabled = true; q("#now").textContent = "Backing up…";
      const r = await api("POST", "/api/backup/now");
      const bad = r.results.filter(x => !x.ok);
      if (bad.length) toast(bad.map(x => x.destination + ": " + x.error).join("; "), true); else toast("Backup made");
    } catch (e) { toast(e.message, true); }
    renderBackup().then(settingsSaveBar); refreshBackupState();
  };
  // An encrypted backup made with another password (an older one, another computer)
  // asks for it; the saved password is tried first.
  const askPw = () => dialog("Backup password", `<p>This backup was locked with a different password. Type the password it was made with.</p>
    <input type="password" name="pw" autocomplete="off" style="width:100%">`, [{ label: "Cancel", value: null },
    { label: "Use it", cls: "primary", action: root => q("[name=pw]", root).value || null }]);
  const withPw = async (call) => {
    try { return await call(undefined); }
    catch (e) {
      if (!/password/i.test(e.message)) throw e;
      const pw = await askPw();
      if (!pw) throw e;
      return call(pw);
    }
  };
  qa("[data-verify]").forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = "Checking…";
    try {
      const r = await withPw(pw => api("POST", "/api/backup/verify", { name: b.dataset.verify, destination: b.dataset.dest, password: pw }));
      dialog("Backup checked", `<p><span class="pill green">opens correctly</span> ${esc(r.name)}</p>
        <p class="small">Downloaded ${(r.bytes / 1024).toFixed(0)} KB from ${r.destination === "webdav" ? "WebDAV" : "the folder"}${r.encrypted ? ", decrypted with the password," : ""} and every file in it read without errors.</p>
        <p class="small muted">SHA-256: <code style="word-break:break-all">${esc(r.sha256)}</code></p>`, [{ label: "OK", cls: "primary" }]);
    } catch (e) { toast(e.message, true); }
    b.disabled = false; b.textContent = "Verify";
  });
  qa("[data-bdel]").forEach(b => b.onclick = async () => {
    const where = b.dataset.dest === "webdav" ? "Nextcloud / WebDAV" : "the backup folder";
    const when = niceTime(b.dataset.when);
    const kind = b.dataset.kind === "manual" ? "Back up now copy" : (b.dataset.kind === "auto" ? "after-changes backup" : "scheduled backup");
    const others = list.backups.filter(x => x.destination === b.dataset.dest).length - 1;
    const ok = await dialog("Delete this backup?", `<p>The <b>${esc(kind)}</b> from <b>${esc(when)}</b> in ${esc(where)} is deleted for good:
        it can't be restored afterwards.</p>
      <p class="small muted">${others} other backup${others === 1 ? "" : "s"} stay${others === 1 ? "s" : ""} there. The newest one is a copy of everything as of ${esc(niceTime(list.backups.filter(x => x.destination === b.dataset.dest)[0].when))}.</p>
      <label class="check"><input type="checkbox" id="bdelSure"> Yes, delete this backup</label>`,
      [{ label: "Keep it", value: false }, { label: "Delete", cls: "danger", action: root => {
        if (!q("#bdelSure", root).checked) throw new Error("Tick \"Yes, delete this backup\" first.");
        return true;
      } }]);
    if (!ok) return;
    try { await api("POST", "/api/backup/delete", { name: b.dataset.bdel, destination: b.dataset.dest }); toast("Backup deleted"); renderBackup().then(settingsSaveBar); }
    catch (e) { toast(e.message, true); }
  });
  qa("[data-restore]").forEach(b => b.onclick = async () => {
    if (!(await confirmBox("Restore this backup? Everything you changed since it was made will be replaced. A copy of your current file is saved first."))) return;
    try { await withPw(pw => api("POST", "/api/backup/restore", { name: b.dataset.restore, destination: b.dataset.dest, password: pw })); toast("Restored"); await loadBasics(); location.hash = "#/home"; }
    catch (e) { toast(e.message, true); }
  });
}

// Notifications (administrators): a daily summary by email, Pushover, ntfy or Gotify.
async function notifyCard() {
  const n = await GET("/api/notify").catch(() => null);
  if (!n) return "";
  const v = (o, k) => esc(o[k] == null ? "" : o[k]);
  const secret = (ch, k, label) => `<div><label>${label}</label><input name="${ch}.${k}" type="password" autocomplete="off"
      placeholder="${n[ch][k + "_set"] ? "saved (leave empty to keep)" : ""}"></div>`;
  const head = (ch, title, note) => `<div class="nch" style="margin-top:12px;border-top:1px solid var(--line);padding-top:10px">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label class="check" style="margin:0"><input type="checkbox" name="${ch}.enabled" ${n[ch].enabled ? "checked" : ""}> <b>${title}</b></label>
      <span class="small muted" style="flex:1">${note}</span><button type="button" class="small" data-ntest="${ch}">Send test</button></div>
      <div class="small ntest-result" data-nresult="${ch}" role="status"></div>`;
  const admin = n.is_admin_setup;
  const shared = !admin && n.shared_email_available;
  const useShared = shared && n.email.use_shared;
  // Pushover shared by an administrator: one Pushover account with every family phone on it
  // as a device; everyone else only picks their device (a list from Pushover itself).
  const pShared = !admin && n.shared_pushover_available;
  const usePShared = pShared && n.pushover.use_shared;
  const device = `<div class="wide"><label>${usePShared ? "Your devices" : "Devices <span class=\"muted\">(optional)</span>"}</label>
      <div style="display:flex;gap:6px"><span id="poDeviceBox" style="flex:1"><input name="pushover.device" value="${v(n.pushover, "device")}" placeholder="${usePShared ? "your phone's name in Pushover (several: phone,tablet)" : "every device"}"></span>
      <button type="button" class="small" id="poFind" ${usePShared ? "data-auto=\"1\"" : ""} title="Ask Pushover for the device names">Find devices</button></div>
      <div class="small" id="poStatus" role="status"></div></div>`;
  return `<div class="card" id="notifyCard" data-guard="#saveNotify"><h2>Notifications${admin ? ' <span class="pill">administrators</span>' : ""}</h2>
    <p class="small muted" style="margin-top:0">Once a day MoneyThistle sends you a short summary, but only when there's something to say. ${admin
      ? "This setup is the administrators' and covers the environments an administrator is in; everyone else sets up their own here, for the environments they're in (someone's own environment stays theirs)."
      : "It covers the environments you're in. Use your own services and credentials; they're kept for you alone."}</p>
    <div class="form">
      <div><label>Send at (hour, 0-23)</label><input name="hour" class="num" value="${n.hour}"></div>
      <div><label>Bills due within (days, 0 = off)</label><input name="due_days" class="num" value="${n.due_days}"></div>
      <div class="wide" style="grid-column:1/-1">
        ${[["overdue", "Overdue items"], ["statements", "Card statements to enter"], ["auto_due", "Automatic items coming due too (autopay, direct deposit)"], ["auto_recorded", "Automatic items recorded for you"],
          ["below_zero", "Accounts forecast to go below zero (next 14 days)"], ...(admin ? [["backups", "Backup problems"]] : [])]
          .map(([k, l]) => `<label class="check"><input type="checkbox" name="${k}" ${n[k] ? "checked" : ""}> ${l}</label>`).join("")}</div>
    </div>
    ${head("email", "Email", useShared ? "through the shared email server" : "through your mail provider's SMTP server")}
      ${shared ? `<div style="margin:4px 0 6px"><label class="check"><input type="radio" name="email.use_shared" value="1" ${useShared ? "checked" : ""}> Use the email server an administrator shared: just enter your address</label>
        <label class="check"><input type="radio" name="email.use_shared" value="" ${useShared ? "" : "checked"}> Use my own email server</label></div>` : ""}
      ${useShared ? `<div class="form"><div class="wide"><label>Send to</label><input name="email.to" value="${v(n.email, "to")}" placeholder="you@example.com"></div></div></div>` : `
      <div class="form smtpform"><div><label>SMTP server</label><input name="email.host" value="${v(n.email, "host")}" placeholder="smtp.example.com"></div>
        <div class="smtp-port"><label>Port</label><input name="email.port" class="num" inputmode="numeric" maxlength="5" value="${v(n.email, "port")}"></div>
        <div><label>Security</label><select name="email.security">${[["starttls", "STARTTLS (587)"], ["ssl", "SSL/TLS (465)"], ["none", "None (local relay only)"]]
          .map(([k, l]) => `<option value="${k}" ${n.email.security === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div><label>User name</label><input name="email.username" autocomplete="off" value="${v(n.email, "username")}"></div>
        ${secret("email", "password", "App Password").replace("<div>", '<div class="smtp-pass">')}
        <div><label>From</label><input name="email.from" value="${v(n.email, "from")}" placeholder="moneythistle@example.com"></div>
        <div class="wide"><label>Send to</label><input name="email.to" value="${v(n.email, "to")}" placeholder="you@example.com"></div></div>
      ${admin ? `<label class="check" style="margin-top:6px"><input type="checkbox" name="share_email" ${n.share_email ? "checked" : ""}> Share this email server with everyone: they only enter their own address (your password stays hidden)</label>` : ""}</div>`}
    ${head("pushover", "Pushover", usePShared ? "through the Pushover an administrator shared" : "pushover.net: create an application for its token")}
      ${pShared ? `<div style="margin:4px 0 6px"><label class="check"><input type="radio" name="pushover.use_shared" value="1" ${usePShared ? "checked" : ""}> Use the Pushover an administrator shared: just choose your device</label>
        <label class="check"><input type="radio" name="pushover.use_shared" value="" ${usePShared ? "" : "checked"}> Use my own Pushover</label></div>` : ""}
      ${usePShared ? `<div class="form">${device}</div></div>` : `<div class="form">${secret("pushover", "app_token", "Application token")}${secret("pushover", "user_key", "Your user key")}
        ${device}</div>
      ${admin ? `<label class="check" style="margin-top:6px"><input type="checkbox" name="share_pushover" ${n.share_pushover ? "checked" : ""}> Share this Pushover with everyone: add each person's phone as a device on your Pushover account; they only choose theirs (your token and key stay hidden)</label>` : ""}</div>`}
    ${head("ntfy", "ntfy", "ntfy.sh or your own server; pick a hard-to-guess topic")}
      <div class="form"><div><label>Server</label><input name="ntfy.server" value="${v(n.ntfy, "server")}"></div>
        <div><label>Topic</label><input name="ntfy.topic" value="${v(n.ntfy, "topic")}"></div>
        ${secret("ntfy", "token", "Access token (optional)")}</div></div>
    ${head("gotify", "Gotify", "your own Gotify server")}
      <div class="form"><div><label>Server</label><input name="gotify.server" value="${v(n.gotify, "server")}" placeholder="https://gotify.example.com"></div>
        ${secret("gotify", "token", "Application token")}</div></div>
    <div class="toolbar" style="margin-top:12px"><button class="primary" id="saveNotify">Save notifications</button><button id="previewNotify">Preview today's summary</button></div>
    <pre id="notifyPreview" class="small" style="white-space:pre-wrap;display:none;background:var(--surface2);padding:8px;border-radius:6px"></pre>
    <p class="small muted">Passwords and tokens are kept in MoneyThistle's data folder and its backups, and never shown again. The summary leaves out account numbers; it does include amounts and payee names.</p>
  </div>`;
}
function notifyForm() {
  const out = {};
  qa("#notifyCard [name]").forEach(el => {
    if (el.type === "radio" && !el.checked) return;   // only the chosen option
    const [a, b] = el.name.split(".");
    const val = el.type === "checkbox" ? el.checked : el.value;
    if (b) { out[a] = out[a] || {}; out[a][b] = val; } else out[a] = val;
  });
  return out;
}
document.addEventListener("change", async e => {
  // Shared email server or my own: save the choice and show its fields.
  if (!e.target || (e.target.name !== "email.use_shared" && e.target.name !== "pushover.use_shared")) return;
  try { await api("PUT", "/api/notify", notifyForm()); renderSettings(); } catch (err) { toast(err.message, true); }
});
document.addEventListener("click", async e => {
  const t = e.target;
  if (!t || !t.closest || !t.closest("#notifyCard")) return;
  try {
    if (t.id === "saveNotify") { await api("PUT", "/api/notify", notifyForm()); toast("Notifications saved"); renderSettings(); }
    else if (t.id === "previewNotify") {
      const r = await GET("/api/notify/preview");
      const pre = q("#notifyPreview"); pre.style.display = ""; pre.textContent = r.text || "Nothing to report today: no summary would be sent.";
    } else if (t.id === "poFind") {
      // Pushover's own list of devices on the account, to pick from (no typing mistakes).
      // What happens shows beside the button: asking, the list, or why there isn't one.
      const f = notifyForm().pushover || {};
      const status = q("#poStatus");
      status.className = "small muted"; status.textContent = tr("Asking Pushover…"); t.disabled = true;
      let r;
      try { r = await api("POST", "/api/notify/pushover-devices", { use_shared: !!f.use_shared, app_token: f.app_token || "", user_key: f.user_key || "" }); }
      catch (err) { status.className = "small field-err"; status.textContent = err.message; t.disabled = false; return; }
      t.disabled = false;
      status.className = "small muted";
      status.textContent = r.devices.length ? tr(`${r.devices.length} device${r.devices.length === 1 ? "" : "s"} found: tick yours`) : tr("Pushover lists no devices on that account yet");
      // One or more devices, ticked (Pushover takes them as a list); on your own Pushover,
      // none ticked means every device.
      const cur = ((q("#poDeviceBox [name='pushover.device']") || {}).value || "").split(",").map(x => x.trim()).filter(Boolean);
      const shared = !!f.use_shared;
      q("#poDeviceBox").innerHTML = `<input type="hidden" name="pushover.device" value="${esc(cur.join(","))}">
        <div class="podevs">${[...new Set([...r.devices, ...cur])].map(d => `<label class="check" translate="no"><input type="checkbox" data-podev="${esc(d)}" ${cur.includes(d) ? "checked" : ""}> ${esc(d)}</label>`).join("")}</div>
        ${shared ? "" : `<div class="small muted">${esc(tr("None ticked: every device"))}</div>`}`;
      qa("[data-podev]").forEach(cb => cb.onchange = () => {
        q("#poDeviceBox [name='pushover.device']").value = qa("[data-podev]:checked").map(x => x.dataset.podev).join(",");
      });
    } else if (t.dataset && t.dataset.ntest) {
      await api("PUT", "/api/notify", notifyForm());   // test what's on screen
      // The outcome beside the button: plain words first, the technical detail folded away.
      const box = q(`[data-nresult="${t.dataset.ntest}"]`);
      if (box) { box.className = "small ntest-result muted"; box.textContent = tr("Sending…"); }
      const r = await api("POST", "/api/notify/test", { channel: t.dataset.ntest });
      if (r.result === "ok") { if (box) { box.className = "small ntest-result"; box.style.color = "var(--green)"; box.textContent = "✓ " + tr("Test sent: check " + t.dataset.ntest); } }
      else if (box) {
        const [why, detail] = String(r.result).split(". Details: ");
        box.className = "small ntest-result field-err"; box.style.color = "";
        box.innerHTML = `✕ ${esc(tr(why))}${detail ? ` <details class="ntest-detail"><summary>${esc(tr("Details"))}</summary><code>${esc(detail)}</code></details>` : ""}`;
      } else toast("Couldn't send: " + r.result, true);
    }
  } catch (err) { if (e.isTrusted) toast(err.message, true); }   // (the device list asked for by itself fails quietly)
});

// ---------- SETTINGS ----------
// ---------- SETTINGS: one row of sub-tabs (a drop-down list on phones) ----------
// Each has its own address (#/settings/backups...), so bookmarks and Help go straight there.
function settingsTabs() {
  const admin = S.me && S.me.user.is_admin;
  return [["look", "Look"], ["notifications", "Notifications"], ["people", "People & access"], ["categories", "Categories"],
    ...(admin ? [["backups", "Backups"]] : []), ["data", "Your data"], ...(admin ? [["computer", "This computer"]] : [])];
}
const SETTINGS_HELP = { look: "settings", notifications: "notifications", people: "people", categories: "taxes",
  backups: "backups", data: "history", computer: "startstop" };
async function renderSettings(sub) {
  const on = drawing("settings");
  await loadBasics();
  if (!on()) return;
  const tabs = settingsTabs();
  const keys = tabs.map(([k]) => k);
  sub = sub || (location.hash.split("/")[1] === "settings" && location.hash.split("/")[2]) || areaStart("settings", keys);
  if (!keys.includes(sub)) sub = areaStart("settings", keys);
  tabVisit("settings", sub);
  S.viewTarget = null;
  view().innerHTML = `<div class="pagehead"><h1>Settings</h1></div>
    ${tabStrip("settings", tabs, sub, { label: "Settings sections", href: k => "#/settings/" + k })}
    <div id="subview" class="subview"></div>`;
  // The section draws itself into the space under the tabs.
  S.viewTarget = q("#subview");
  S.settingsSub = sub;
  if (sub === "people") await renderPeople();
  else if (sub === "categories") await renderCategories();
  else if (sub === "backups") await renderBackup();
  else if (sub === "notifications") {
    const card = await notifyCard();
    if (!on()) return;
    view().innerHTML = card || '<div class="card"><div class="empty">Notifications couldn\'t be loaded.</div></div>';
    // Using a shared Pushover: its device list comes up by itself.
    const pf = q("#poFind[data-auto]"); if (pf) pf.click();
  } else if (sub === "data") renderDataTab();
  else if (sub === "computer") await renderComputerTab();
  else renderLookTab();
  if (sub !== "computer" && sub !== "data") settingsSaveBar();
}
// A Settings section that is a form gets one bar, at its top and its bottom: Save and Discard
// changes, greyed out until something in it changes (the section's name in the tabs gets a dot
// meanwhile). Sections of actions or information (Your data, This computer) get none; buttons
// that do something at once (Add person, Back up now, Send test) keep their own place and look.
function settingsSaveBar() {
  const sv = q("#subview"); if (!sv || q(".savebar", sv)) return;
  const guards = [...new Set(qa("[data-guard]", sv).map(c => c.dataset.guard))].filter(sel => q(sel, sv));
  if (!guards.length) return;
  // (each card's own Save button stays, hidden: the bar's Save uses them)
  guards.forEach(sel => q(sel, sv).classList.add("bar-saved"));
  const bar = pos => `<div class="savebar savebar-${pos} noprint" role="group" aria-label="Save or discard">
    <button type="button" class="primary" data-bar="save" disabled>Save</button>
    <button type="button" data-bar="discard" disabled>Discard changes</button></div>`;
  sv.insertAdjacentHTML("afterbegin", bar("top"));
  sv.insertAdjacentHTML("beforeend", bar("bottom"));
  const tab = q(".settabs a.on");
  const sync = () => {
    const on = guards.some(g => UNSAVED.has(g));
    qa("[data-bar]", sv).forEach(b => { b.disabled = !on; });
    if (tab) tab.classList.toggle("dirty", on);
  };
  ["input", "change", "click"].forEach(ev => sv.addEventListener(ev, () => setTimeout(sync, 0)));
  qa("[data-bar=save]", sv).forEach(b => b.onclick = async () => {
    qa("[data-bar]", sv).forEach(x => { x.disabled = true; });
    if (!(await saveUnsaved())) sync();
  });
  qa("[data-bar=discard]", sv).forEach(b => b.onclick = () => {
    guards.forEach(g => UNSAVED.delete(g));
    if (S.ui) applyTheme(S.ui);   // (a look tried but not kept goes back)
    renderSettings(S.settingsSub);
  });
  sync();
}
function renderDataTab() {
  view().innerHTML = `<div class="card" style="max-width:820px"><h2>Your data</h2>
    ${canEdit() ? `<div class="setrow"><label>Move in</label><div><button class="small" id="migrateBtn">Bring in everything from another program…</button>
      <div class="small muted" style="margin-top:3px">Microsoft Money, Quicken, Moneydance, YNAB, GnuCash, Mint and more: every account and its history from their export files.</div></div></div>` : ""}
    <div class="setrow"><label>Export</label><div><a class="btn small" href="/api/export.csv?env=${S.env}">Download all transactions (CSV)</a>
      <span class="small muted">for a spreadsheet, or another program</span></div></div>
    <div class="setrow"><label>History</label><div><a class="btn small" href="#/history">Change history</a> <span class="small muted">who added, changed or deleted what; undo</span></div></div>
    ${S.me.user.is_admin ? `<div class="setrow"><label>Backups</label><div><a class="btn small" href="#/settings/backups">Backups</a> <span class="small muted">automatic backups, Nextcloud / WebDAV, restore</span></div></div>` : ""}
    ${envRole() === "owner" ? `<div class="setrow"><label>Start fresh</label><div><button class="small danger" id="freshBtn">Start fresh…</button>
      <div class="small muted" style="margin-top:3px">${curEnv().sample_data && !curEnv().sample_changed ? "Remove the sample data and begin with your own accounts." :
        "Clear this environment back to a new start (its name typed to confirm). A copy of what's there now is kept."}</div></div></div>` : ""}
  </div>`;
  if (q("#migrateBtn")) q("#migrateBtn").onclick = () => migrateDialog();
  if (q("#freshBtn")) q("#freshBtn").onclick = () => startFresh();
}
async function renderComputerTab() {
  const on = drawing("settings", "computer");
  const [vcard, scard] = [await versionCard(), await startupCard()];
  if (!on()) return;
  view().innerHTML = `<div class="grid settings"><div class="grid" style="align-content:start">${vcard}</div>
    <div class="grid" style="align-content:start">${scard}</div></div>`;
  if (q("#restartBtn")) q("#restartBtn").onclick = restartApp;
  if (q("#shutBtn")) q("#shutBtn").onclick = shutDownApp;
  wireUpdatesRow();
  wireStartupCard();
}
function renderLookTab() {
  const ui = Object.assign({}, S.ui);   // (its version too: see settingsVersion)
  const sample = "2026-11-15";
  const dateStyles = [["system", "Like this device"], ["us", "Nov 15, 2026"], ["uk", "15 Nov 2026"], ["eu", "15.11.2026"], ["iso", "2026-11-15"]];
  const isPreset = ACCENTS.some(([, c]) => c === ui.accent);
  const detail = simpleMode() ? "simple" : "full";
  view().innerHTML = `<p class="small muted" style="margin-top:0">Saved on the server, so every device that opens MoneyThistle looks the same.</p>
  <div class="card" style="margin-bottom:14px"><h2>How much MoneyThistle shows you</h2>
    <div class="choice detail-choice" id="detailChoice">
      <label class="${detail === "simple" ? "on" : ""}"><input type="radio" name="detail" value="simple" ${detail === "simple" ? "checked" : ""}>
        <span><b>Simple</b><br><span class="small muted">The everyday things. Extra fields and settings are folded under "More options", ready when you want them.</span></span></label>
      <label class="${detail === "full" ? "on" : ""}"><input type="radio" name="detail" value="full" ${detail === "full" ? "checked" : ""}>
        <span><b>Everything</b><br><span class="small muted">Every field and option open, plus moving accounts between environments.</span></span></label>
    </div>
    <p class="small muted" style="margin-bottom:0">Just for you (each person chooses their own). Whatever you open or close under "More options" is remembered, place by place.</p>
  </div>
  <div class="grid settings">
    <div class="grid" style="align-content:start">
    <div class="card" data-guard="#saveUi"><h2>Appearance</h2>
      <div class="setrow"><label>Theme</label><div class="choice" id="theme">
        ${[["light", "Light"], ["dark", "Dark"], ["auto", "Match this device"], ["contrast", "High contrast"], ["cb-light", "Colorblind-safe light"], ["cb-dark", "Colorblind-safe dark"]].map(([k, l]) =>
          `<label class="${ui.theme === k ? "on" : ""}"><input type="radio" name="theme" value="${k}" ${ui.theme === k ? "checked" : ""}><span class="themeprev ${k}"><i></i></span>${l}</label>`).join("")}
      </div></div>
      <div class="setrow"><label>Accent color</label><div class="swatches" id="swatches">
        ${ACCENTS.map(([n, c]) => `<button type="button" class="swatch ${ui.accent === c ? "on" : ""}" data-c="${c}" title="${n}" style="background:${c}"></button>`).join("")}
        <input type="color" id="custom" value="${esc(ui.accent)}" title="Pick any color" class="${isPreset ? "" : "on"}">
        <span class="small muted" id="accentName">${esc((ACCENTS.find(([, c]) => c === ui.accent) || ["Custom"])[0])}</span>
      </div></div>
      <div class="preview"><div class="ph">Preview</div><div class="pb">
        <button class="primary small" type="button">Button</button><span class="pill">Label</span>
        <span class="pill green">Paid</span><span class="pill red">Overdue</span>
        <div style="flex:1">${budgetBar(60, 100, 0.5)}</div></div></div>
      <p class="small muted" style="margin-bottom:0">Changes show right away; click Save to keep them.</p>
    </div>
    <div class="card"><h2>Coffee cup</h2>
      <label class="check"><input type="checkbox" id="coffeeMine" ${S.ui.coffee !== false ? "checked" : ""} ${S.me.coffee_off ? "disabled" : ""}> Show the coffee cup and the line at the bottom of the page</label>
      ${S.me.user.is_admin ? `<label class="check" style="margin-top:6px"><input type="checkbox" id="coffeeAll" ${S.me.coffee_off ? "checked" : ""}> Hide them for everyone on this MoneyThistle</label>` : ""}
      <p class="small muted" style="margin-bottom:0">MoneyThistle is free. The cup links to the maker's Buy Me a Coffee page, for anyone who'd like to chip in;
      nothing is ever expected, and nothing is sent there unless you click. <span>${S.me.coffee_off ? "An administrator has hidden them for everyone." : "Just for you."}</span></p>
    </div>
    <div class="toolbar" style="margin:0"><button class="primary" id="saveUi">Save settings</button><button id="resetUi">Back to defaults</button><span class="small muted">for Appearance and Language, money and dates</span></div>
    </div>
    <div class="grid" style="align-content:start">
    <div class="card" data-guard="#saveUi"><h2>Language, money and dates</h2>
      <div class="setrow"><label for="lang">Language</label><div><select id="lang" translate="no">
        <option value="" ${!ui.lang ? "selected" : ""}>${esc(tr("Like this browser"))} (${esc(LANGS.find(l => l[0] === pickLang(""))[1])})</option>
        ${LANGS.map(([k, n]) => `<option value="${k}" ${ui.lang === k ? "selected" : ""}>${n}</option>`).join("")}</select>
        <div class="small muted" style="margin-top:3px">Just for you. French, Spanish and Portuguese were translated by AI and haven't been checked by a native speaker yet; anything not translated yet shows in English.</div></div></div>
      <div class="setrow"><label>Example</label><div><span class="small">${fmt(123456, true)} · ${esc(niceDate(sample))}</span>
        <input id="currency" type="hidden" value="${esc(ui.currency)}"></div></div>
      <div class="setrow"><label for="date_style">Date style</label><select id="date_style">
        ${dateStyles.map(([k, l]) => `<option value="${k}" ${ui.date_style === k ? "selected" : ""}>${k === "system" ? l + " (" + new Date(sample + "T00:00:00").toLocaleDateString(LOCALE, { month: "short", day: "numeric", year: "numeric" }) + ")" : l}</option>`).join("")}
      </select></div>
      <div class="setrow"><label for="timezone">Timezone</label><div><select id="timezone" translate="no">${tzOptions(ui.timezone || "",
          `${tr("Like this MoneyThistle")} (${S.me.timezone_default || browserTZ()})`)}</select>
        <div class="small muted" style="margin-top:3px">Just for you: the times you see (backups, the change history) are shown in it, with the zone named. Dates such as what's due today follow this MoneyThistle's own clock, the same for everyone.</div></div></div>
      ${S.me.user.is_admin ? `<div class="setrow"><label for="tzAll">Timezone for everyone</label><div><select id="tzAll" translate="no">${tzOptions(S.me.timezone_admin || "",
          `${tr("The install's own")} (${S.me.install_timezone || browserTZ()})`)}</select>
        <div class="small muted" style="margin-top:3px">What each person here sees until they choose their own. Saved right away.</div></div></div>` : ""}
      <div class="setrow"><label for="due_days">"Due soon" on Home</label><div><input id="due_days" class="num" style="width:70px" value="${ui.due_days}"> <span class="small muted">days ahead</span></div></div>
      <div class="setrow"><label>Home page cards</label><div><a class="btn small" href="#/" id="goCustom">Customize Home…</a> <span class="small muted">show, hide and arrange</span></div></div>
    </div>
    ${S.env ? currencyCard() : ""}
    </div>
  </div>`;
  wireCurrencyCard();

  const live = () => { applyTheme(ui); renderSettingsPreviewText(); };
  const renderSettingsPreviewText = () => {
    q("#accentName").textContent = (ACCENTS.find(([, c]) => c === ui.accent) || ["Custom"])[0];
  };
  qa("#theme input").forEach(r => r.onchange = () => {
    ui.theme = r.value; qa("#theme label").forEach(l => l.classList.toggle("on", l.contains(r))); live();
  });
  qa("#swatches .swatch").forEach(b => b.onclick = () => {
    ui.accent = b.dataset.c; qa("#swatches .swatch").forEach(x => x.classList.toggle("on", x === b));
    q("#custom").value = ui.accent; live();
  });
  q("#custom").oninput = e => { ui.accent = e.target.value; qa("#swatches .swatch").forEach(x => x.classList.remove("on")); live(); };
  q("#goCustom").onclick = () => { S.openCustomize = true; };
  if (q("#tzAll")) q("#tzAll").onchange = async e => {
    try { Object.assign(S.me, await api("PUT", "/api/admin/timezone", { timezone: e.target.value })); toast("Timezone for everyone saved"); }
    catch (err) { toast(err.message, true); }
  };
  q("#coffeeMine").onchange = async e => {
    try { setUi(myId(), await api("PUT", "/api/settings", { coffee: e.target.checked })); drawTopBar(); toast(e.target.checked ? "Coffee cup shown" : "Coffee cup hidden"); }
    catch (err) { toast(err.message, true); }
  };
  if (q("#coffeeAll")) q("#coffeeAll").onchange = async e => {
    try {
      await api("PUT", "/api/admin/coffee", { off: e.target.checked });
      S.me.coffee_off = e.target.checked; drawTopBar(); renderSettings();
      toast(e.target.checked ? "Coffee cup hidden for everyone" : "Coffee cup shown again (each person can still hide it)");
    } catch (err) { toast(err.message, true); }
  };
  qa("#detailChoice input").forEach(r => r.onchange = async () => {
    try {
      setUi(myId(), await api("PUT", "/api/settings", { detail: r.value }));
      toast(r.value === "full" ? "Showing everything" : "Simple: extras folded away");
      drawTopBar(); renderSettings();
    } catch (e) { toast(e.message, true); }
  });
  q("#saveUi").onclick = async () => {
    try {
      const before = S.ui.lang || "";
      setUi(myId(), await api("PUT", "/api/settings", { theme: ui.theme, accent: ui.accent, currency: q("#currency").value.trim(),
        date_style: q("#date_style").value, due_days: q("#due_days").value, lang: q("#lang").value, timezone: q("#timezone").value, version: settingsVersion(ui.version) }));
      // Another language: the page starts again in it (English text already shown can't be
      // put back otherwise).
      if ((S.ui.lang || "") !== before) { try { localStorage.setItem("hl-lang", S.ui.lang || ""); } catch (e) { } location.reload(); return; }
      applyTheme(S.ui); toast("Settings saved"); renderSettings();
    } catch (e) { toast(e.message, true); }
  };
  q("#resetUi").onclick = async () => {
    try {
      setUi(myId(), await api("PUT", "/api/settings", { theme: "light", accent: "#1c4b8a", currency: "", date_style: "system", due_days: 14,
        version: settingsVersion(ui.version) }));
      UNSAVED.delete("#saveUi");
      applyTheme(S.ui); toast("Back to the default look"); renderSettings();
    } catch (e) { toast(e.message, true); }
  };
}
// This environment's main currency (totals, the budget and the tax report are in it) and
// rough rates for the other currencies its accounts use. No exchange rates are looked up.
function currencyCard() {
  const m = S.money || { home: "USD", rates: {} };
  const envName = ((S.me.envs || []).find(e => e.id === S.env) || {}).name || "";
  const used = [...new Set(S.accounts.filter(a => !a._shared).map(a => a.currency).filter(c => c && c !== m.home))];
  const others = [...new Set([...used, ...Object.keys(m.rates)])].sort();
  const ro = canEdit() ? "" : "disabled";
  return `<div class="card" id="curCard" data-guard="#saveCur" style="margin-top:14px"><h2>Currencies</h2>
    <p class="small muted" style="margin-top:0">For everyone in <b translate="no">${esc(envName)}</b>. Each account has its own currency (in its details); totals, the budget and the tax report are in the main one.</p>
    <div class="setrow"><label for="homeCur">Main currency</label><div><select id="homeCur" ${ro}>${curOptions(m.home)}</select></div></div>
    ${others.length ? `<div class="setrow"><label>Rough rates</label><div>
      ${others.map(c => `<div style="margin-bottom:6px">1 ${c} ≈ <input class="num" data-rate="${c}" style="width:90px" value="${esc(m.rates[c] || "")}" placeholder="?" ${ro}> ${m.home}
        <span class="small muted">${esc(curName(c))}</span></div>`).join("")}
      <div class="small muted">Only for totals like net worth, which are then marked approximate. Leave one empty and that currency's accounts aren't counted in them.
        Transfers always use the amount that actually arrived.</div></div></div>`
      : `<p class="small muted">All your accounts are in ${esc(curName(m.home))}. Give an account another currency in its details and a rough rate can be set here.</p>`}
    ${canEdit() ? `<div class="toolbar" style="margin:0"><button class="small primary" id="saveCur">Save currencies</button></div>` : ""}
  </div>`;
}
function wireCurrencyCard() {
  const b = q("#saveCur");
  if (!b) return;
  b.onclick = async () => {
    const rates = {};
    qa("[data-rate]").forEach(i => { rates[i.dataset.rate] = i.value.trim(); });
    try {
      S.money = await api("PUT", "/api/money", { home: q("#homeCur").value, rates });
      for (const k of Object.keys(fmtCache)) delete fmtCache[k];
      toast("Currencies saved"); renderSettings();
    } catch (e) { toast(e.message, true); }
  };
}
// ---------- moving in from another program ----------
// One exported file with every account (QIF, or a CSV export from YNAB, Actual, Mint,
// Firefly III or GnuCash): a preview of each account first, then the person decides
// what happens to each, and everything is brought in.
const MIGRATE_HOWTO = [
  ["Microsoft Money", "File → Export, once for each account (Loose QIF is fine), then choose all the files together here."],
  ["Quicken", "File → Export → QIF File, with \"All accounts\" and Transactions, Account list and Category list ticked."],
  ["Moneydance, KMyMoney, HomeBank, Money Manager Ex, Banktivity", "Export to QIF, all accounts."],
  ["YNAB", "Account settings → Export budget data: use the Register CSV from the download."],
  ["GnuCash", "File → Export → Export Transactions to CSV (all accounts)."],
  ["Actual Budget, Mint, Firefly III", "Export all transactions as CSV."],
];
function bytesToBase64(buf) {
  const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
async function migrateDialog() {
  let files = null, prev = null;
  const aliases = {};
  const intro = `<p>Bring in every account and its history from a file your old program exported. First you'll see what's in it;
      nothing changes until you choose <b>Bring it in</b>.</p>
    <p class="small" style="margin-top:0">Reads QIF files (Microsoft Money, Quicken, Moneydance) and CSV exports with an Account column. A bank download (OFX, QFX, QBO, or a CSV for one account) goes in with Import file in that account's register.</p>
    <details class="acct-more"><summary>How to export from your old program</summary>
      <ul class="small">${MIGRATE_HOWTO.map(([p, h]) => `<li><b>${esc(p)}:</b> ${esc(h)}</li>`).join("")}</ul>
      <p class="small muted">A CSV from any other program works too when it has Account, Date, Payee, Category and Amount columns.</p></details>
    <div style="margin:12px 0"><input type="file" id="migFile" accept=".qif,.csv,.txt" multiple>
      <div class="small muted">One file, or several chosen together (one per account).</div></div>
    <div id="migPrev"></div>
    <p class="small muted">Comes across: accounts, opening balances, categories, payees and every transaction with its splits, transfers and
      cleared marks. Doesn't: scheduled bills, budgets and investment holdings (set those up here afterwards). A backup is a good idea first.</p>`;
  const typeSel = (key, t) => `<select data-migtype="${esc(key)}">${S.meta.account_types.map(x => `<option ${x === t ? "selected" : ""}>${x}</option>`).join("")}</select>`;
  const draw = () => {
    if (!prev) return;
    const box = q("#migPrev");
    box.innerHTML = `<div class="notice" style="margin:0 0 8px">Found a <b>${esc(prev.format)}</b> file: ${prev.accounts.length} account${prev.accounts.length === 1 ? "" : "s"},
        ${prev.transactions} transactions${prev.new_categories.length ? `, ${prev.new_categories.length} categories to add` : ""}.
        ${Object.entries(prev.skipped || {}).map(([k, v]) => ` Not brought in: ${v} ${esc(k)}.`).join("")}
        ${prev.unsplit ? `<div class="small" style="margin-top:4px">${esc(tr(`${prev.unsplit} split entries have a split amount that can't be read: they come in whole, each in one entry, without their splits.`))}</div>` : ""}
        ${(prev.skipped || {})["investment entries"] ? `<div class="small" style="margin-top:4px">Investment accounts come in with their transfers, dividends and interest; buys and sells aren't entries here. Check each account's type, and update an investment's value afterwards.</div>` : ""}</div>
      <div style="max-height:320px;overflow:auto"><table class="migtable"><tr><th>Account in the file</th><th>Bring it in as</th><th class="num">Entries</th><th class="num">Balance</th></tr>
      ${prev.accounts.map(a => `<tr><td><b>${esc(a.name)}</b><div class="small muted">${a.first ? niceDate(a.first) + " – " + niceDate(a.last) : ""}${a.transfers ? ` · ${a.transfers} transfers` : ""}${a.splits ? ` · ${a.splits} splits` : ""}</div></td>
        <td><select data-migto="${esc(a.key)}"><option value="new">A new account</option>
            ${S.accounts.filter(x => !x.no_money).map(x => `<option value="${x.id}" ${a.same_name_id === x.id ? "selected" : ""}>Into ${esc(x.name)}</option>`).join("")}
            <option value="skip">Leave it out</option></select>
          <div data-migtypebox="${esc(a.key)}" style="margin-top:4px">${typeSel(a.key, a.type)}</div></td>
        <td class="num">${a.count}</td><td class="num">${fmt(a.balance, false, a)}</td></tr>`).join("")}</table></div>
      ${prev.missing_transfer_accounts.length ? `<div class="notice" style="margin:10px 0 0"><b>Transfers to accounts not in ${files.length > 1 ? "these files" : "this file"}.</b>
          If one is an account above under another name (or its file isn't chosen yet), match it up so the transfers pair:
          ${prev.missing_transfer_accounts.map(m => `<div style="display:flex;gap:8px;align-items:center;margin-top:4px;flex-wrap:wrap">
            <span>"${esc(m.name)}" <span class="small muted">(${m.count})</span> is</span>
            <select data-alias="${esc(m.name)}"><option value="">not in these files: keep a note on each entry</option>
              ${prev.accounts.map(a => `<option value="${esc(a.key)}" ${aliases[m.name] === a.key ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>`).join("")}</div>` : ""}
      ${prev.new_categories.length ? `<details style="margin-top:8px"><summary class="small">Categories to add (${prev.new_categories.length})</summary>
        <div class="small muted">${prev.new_categories.map(esc).join(" · ")}</div></details>` : ""}
      <p class="small muted">Into an account you already have, entries already there aren't added twice. A transfer between two accounts in the file
        becomes one transfer; one to an account you leave out is kept as a plain entry with a note.</p>`;
    const sync = () => qa("[data-migto]", box).forEach(s => {
      q(`[data-migtypebox="${CSS.escape(s.dataset.migto)}"]`, box).style.display = s.value === "new" ? "" : "none";
    });
    qa("[data-migto]", box).forEach(s => s.addEventListener("change", sync));
    qa("[data-alias]", box).forEach(s => s.addEventListener("change", () => { aliases[s.dataset.alias] = s.value; }));
    sync();
  };
  const p = dialog("Move in from another program", intro, [{ label: "Cancel" }, { label: "Bring it in", cls: "primary", action: async root => {
    if (!prev) throw new Error("Choose the exported file first");
    const choices = {};
    qa("[data-migto]", root).forEach(s => {
      const k = s.dataset.migto;
      choices[k] = { to: s.value === "new" || s.value === "skip" ? s.value : +s.value,
        type: (q(`[data-migtype="${CSS.escape(k)}"]`, root) || {}).value };
    });
    const btn = q("#dlgFoot button.primary"); btn.disabled = true; btn.textContent = "Bringing it in…";
    try {
      const r = await api("POST", "/api/migrate", { files, choices, aliases, lang: LANG });
      await loadBasics();
      toast(`Brought in ${r.added} entries${r.accounts ? ` into ${r.accounts} new account${r.accounts === 1 ? "" : "s"}` : ""}` +
        `${r.transfers ? `, ${r.transfers} transfers` : ""}${r.categories ? `, ${r.categories} categories` : ""}` +
        `${r.duplicates ? ` (${r.duplicates} already there)` : ""}` +
        `${r.before_opening ? `. ${r.before_opening} left out: dated before their account opened` : ""}` +
        `${r.unsplit ? ". " + tr(`${r.unsplit} came in whole, without their splits (a split amount couldn't be read)`) : ""}`);
      location.hash = "#/accounts"; render();
    } finally { btn.disabled = false; btn.textContent = "Bring it in"; }
  } }]);
  q("#migFile").onchange = async e => {
    const picked = Array.from(e.target.files || []);
    files = null; prev = null; q("#migPrev").innerHTML = "";
    if (!picked.length) return;
    if (picked.reduce((s, f) => s + f.size, 0) > 30 * 1024 * 1024) { dialogError(new Error("Those files come to over 30 MB. Export fewer years at a time.")); return; }
    q("#migPrev").innerHTML = `<p class="small muted">Reading ${picked.length === 1 ? esc(picked[0].name) : picked.length + " files"}…</p>`;
    try {
      files = [];
      for (const f of picked) files.push({ filename: f.name, content: bytesToBase64(await f.arrayBuffer()) });
      prev = await api("POST", "/api/migrate/preview", { files, lang: LANG });
      q("#dlgErr").hidden = true;
      draw();
    } catch (err) { q("#migPrev").innerHTML = ""; dialogError(err); }
  };
  return p;
}

// ---------- what new passwords need (card 18; administrators) ----------
function passwordRulesCard() {
  const r = S.me.password_rules || {};
  const box = (k, label) => `<label class="check" style="margin:6px 0 0"><input type="checkbox" name="${k}" ${r[k] ? "checked" : ""}> ${label}</label>`;
  return `<div class="card" id="pwRulesCard"><h2>Password rules</h2>
    <p class="small muted" style="margin-top:-4px">Every new or changed password here is checked. Always, with no way to turn it off: not a very common
      password, no 4 or more keys in a row on a keyboard (like qwer or asdf), no character 3 or more times in a row, and no 4 or more letters
      or numbers in order (like abcd or 1234). Passwords already set keep working; the rules apply the next time one is changed.</p>
    <form id="pwRulesForm" class="form" style="grid-template-columns:1fr">
      <div><label>Minimum length <span class="muted">(8 or more; 12 to start with)</span></label><input type="number" name="min_length" min="8" max="128" step="1" value="${esc(String(r.min_length || 12))}" style="width:90px"></div>
      <div>${box("symbol", "Require a symbol")}${box("number", "Require a number")}${box("upper", "Require a capital letter")}${box("lower", "Require a lowercase letter")}
        <div class="small muted" style="margin-top:4px">These four are off to start with: length matters more than a mix of characters.</div></div>
      <div><button class="small primary" type="submit">Save</button></div></form></div>`;
}
function wirePasswordRulesCard(again) {
  const f = q("#pwRulesForm");
  if (!f) return;
  f.onsubmit = async e => {
    e.preventDefault();
    const body = { min_length: f.elements.min_length.value };
    for (const k of ["symbol", "number", "upper", "lower"]) body[k] = f.elements[k].checked;
    try { S.me.password_rules = await api("PUT", "/api/admin/password-rules", body); again("Password rules saved"); }
    catch (err) { toast(err.message, true); }
  };
}

// ---------- shutting down (copies on a computer) ----------
async function shutDownApp() {
  const st = await GET("/api/admin/startup").catch(() => ({}));
  const back = st.menu ? `MoneyThistle in the ${st.platform === "windows" ? "Start menu" : "applications menu"}${st.desktop ? " or on the desktop" : ""}` : "Start MoneyThistle in its folder";
  const ok = await confirmBox(`Shut down MoneyThistle? It saves and makes its backup first. Until it's started again, nobody can open it, on this computer or any other device. ` +
    `To start it again, use ${back}${st.always ? ", or restart the computer" : st.login ? ", or sign in to the computer again" : ""}.`);
  if (!ok || !await entryLeave()) return;
  try { await api("POST", "/api/admin/shutdown"); } catch (e) { toast(e.message, true); return; }
  q("#envbar").innerHTML = ""; q("#backupState").innerHTML = "";
  LOADS.page++;   // (nothing asked for before is drawn over it)
  view().innerHTML = `<div class="card" style="max-width:560px;margin:40px auto;text-align:center">
    <h2>MoneyThistle is shut down</h2><p class="muted" id="sdMsg">Saving and backing up…</p>
    <p class="small">To use it again, start it with ${esc(back)}${st.always ? " (or restart the computer)" : ""}. This page opens it again by itself once it's running.</p></div>`;
  let down = false;
  const tick = async () => {
    try {
      const r = await fetch("/healthz", { cache: "no-store" });
      if (r.ok && down) { location.reload(); return; }
    } catch (e) {
      if (!down) { down = true; const m = q("#sdMsg"); if (m) m.textContent = "Stopped. Your work is saved."; }
    }
    setTimeout(tick, down ? 3000 : 800);
  };
  setTimeout(tick, 800);
}

// Settings: shortcuts, starting with sign-in or with the computer, shutting down.
async function startupCard() {
  const st = await GET("/api/admin/startup").catch(() => null);
  if (!st) return "";
  if (st.in_docker) return `<div class="card"><h2>Starting and stopping</h2><p class="small muted">In Docker, the container starts with the server
    (its restart policy) and keeps MoneyThistle available. Stop it with <code>docker stop moneythistle</code>; closing the browser never stops it.</p></div>`;
  if (!st.supported) return `<div class="card"><h2>Starting and stopping</h2><p class="small muted">${esc(st.error || "This copy can't set up start-ups.")}</p></div>`;
  const how = st.always_how || {};
  // Windows' permission prompt shows on that computer's screen; the copy Windows started
  // can turn it off itself.
  const canAlways = st.local || st.running_from_task;
  const chk = (id, on, label, note, dis) => `<div class="setrow"><label></label><div>
    <label class="check" style="margin:0"><input type="checkbox" id="${id}" ${on ? "checked" : ""} ${dis ? "disabled" : ""}> ${label}</label>
    <div class="small muted" style="margin-top:2px">${note}</div></div></div>`;
  return `<div class="card" id="startupCard"><h2>Starting and stopping</h2>
    <p class="small muted" style="margin-top:-4px">MoneyThistle is a small server that the browser opens. Closing the browser tab doesn't stop it (phones and other
      computers may be using it); <b>⏻ Shut down</b> at the top does.</p>
    ${st.running_from_task ? `<p class="small"><span class="pill green">started with the computer</span> Windows started this copy when the computer turned on.
      ${st.always ? "" : " It no longer starts that way: it keeps running until you shut it down or restart the computer."}</p>` : ""}
    ${st.error ? `<p class="small notice">${esc(st.error)}</p>` : ""}
    ${`
    ${st.shortcuts_supported ? `<div class="setrow"><label>Icons</label><div>
      <div class="small">${st.menu ? '<span class="pill green">in the Start menu</span> ' : ""}<b>MoneyThistle</b> and <b>Stop MoneyThistle</b> are in the ${st.platform === "windows" ? "Start menu" : "applications menu"}${st.menu ? "" : " (added the next time it starts)"}. MoneyThistle opens it in the browser, starting it first if needed.</div>
      <label class="check" style="margin:6px 0 0"><input type="checkbox" id="suDesktop" ${st.desktop ? "checked" : ""}> Also put a MoneyThistle icon on the desktop</label></div></div>` : ""}
    <div class="setrow"><label>Start by itself</label><div>
      <label class="check" style="margin:0"><input type="radio" name="suWhen" value="none" ${!st.login && !st.always ? "checked" : ""} ${canAlways || !st.always ? "" : "disabled"}> Only when I start it (from its icon)</label>
      <label class="check" style="margin:6px 0 0"><input type="radio" name="suWhen" value="login" ${st.login && !st.always ? "checked" : ""} ${canAlways || !st.always ? "" : "disabled"}> When I sign in to this computer</label>
      <div class="small muted" style="margin:0 0 0 22px">Each time you sign in, it starts in the background (no window) and stays available until you sign out or shut it down. Nothing to start first.</div>
      ${how.kind === "button" ? `<label class="check" style="margin:6px 0 0"><input type="radio" name="suWhen" value="always" ${st.always ? "checked" : ""} ${canAlways ? "" : "disabled"}> When the computer starts, even if nobody signs in</label>
        <div class="small muted" style="margin:0 0 0 22px">Windows starts MoneyThistle every time this computer turns on, before anyone signs in, so a bookmark on your phone or another computer works whenever this computer is on. You don't start it yourself. Choosing this asks for Windows administrator permission once, on this computer's screen; it takes over from the next time the computer starts (this copy keeps running until then). Choosing another option later stops it starting with the computer.</div>
        ${canAlways ? "" : `<div class="notice" style="margin:6px 0 0 22px">To change how it starts, open MoneyThistle in a browser <b>on the computer it runs on</b>: Windows asks for permission there.</div>`}`
      : `<div style="margin-top:8px"><b>When the computer starts, even if nobody signs in</b>${st.always ? ' <span class="pill green">set up</span>' : ""}</div>
        <div class="small muted" style="margin:2px 0 4px">It then starts every time the computer turns on; you don't start it yourself. Paste this into a terminal on this computer (it asks for your password):</div>
        <pre class="cmdbox">${esc(how.text || "")}</pre><button class="small" id="suCopy">Copy</button>`}
    </div></div>`}
  </div>`;
}
function wireStartupCard() {
  const card = q("#startupCard");
  if (!card) return;
  const save = async (body, box, wait) => {
    box.disabled = true;
    if (wait) toast(wait);
    try { await api("PUT", "/api/admin/startup", body); toast("Saved"); }
    catch (e) { toast(e.message, true); }
    render();
  };
  if (q("#suDesktop")) q("#suDesktop").onchange = e => save({ desktop: e.target.checked }, e.target);
  // One choice: by hand, at sign-in, or with the computer (which makes sign-in unnecessary).
  const was = (qa("[name=suWhen]", card).find(r => r.checked) || {}).value;
  qa("[name=suWhen]", card).forEach(r => r.onchange = () => {
    const v = r.value;
    const body = { login: v === "login" };
    if (v === "always" || was === "always") body.always = v === "always";
    save(body, r, body.always !== undefined ? "Windows asks for permission on this computer's screen…" : null);
  });
  if (q("#suCopy")) q("#suCopy").onclick = () => { navigator.clipboard && navigator.clipboard.writeText(q(".cmdbox", card).textContent); toast("Copied"); };
}

// ---------- restart (apply updates) ----------
async function restartApp() {
  const v = await GET("/api/version").catch(() => ({}));
  const note = v.in_docker && !v.files_mounted
    ? "This container runs the files built into its image: a new version comes with a new image (Unraid: the Docker tab's update). Restart anyway?"
    : "MoneyThistle will save, make its after-changes backup if needed, and start again with the current files. This takes a few seconds.";
  if (!(await confirmBox(note))) return;
  try { await api("POST", "/api/admin/restart"); } catch (e) { toast(e.message, true); return; }
  LOADS.page++;   // (nothing asked for before is drawn over it)
  view().innerHTML = `<div class="card" style="max-width:520px;margin:40px auto;text-align:center">
    <h2>Restarting MoneyThistle…</h2><p class="muted" id="rsMsg">Waiting for it to come back.</p></div>`;
  const before = v.running;
  const started = Date.now();
  let wentDown = false;
  const tick = async () => {
    try {
      const r = await fetch("/healthz", { cache: "no-store" });
      const b = r.headers.get("X-HomeLedger-Build");
      if (r.ok && (wentDown || (b && b !== before))) { location.reload(); return; }
    } catch (e) { wentDown = true; }
    if (Date.now() - started > 90000) {
      q("#rsMsg").innerHTML = "It hasn't come back yet. If it was started by Craft Anything's Play or a Docker container without a restart policy, start it again there, then reload this page.";
      return;
    }
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1200);
}

// ---------- new versions (see updates.py) ----------
// How this copy gets a new version: the Windows program installs it (one click, or by itself);
// Docker and Unraid update the container; a copy of the code is replaced by the new one.
function updateHowTo(u) {
  if (u.kind === "docker") return `<div class="small" style="margin-top:6px"><div>Unraid: the Docker tab shows "update ready" for MoneyThistle. Click it to update, or let an auto-update plugin do it.</div>
    <div>Docker Compose: <code translate="no">docker compose pull</code>, then <code translate="no">docker compose up -d</code>.</div></div>`;
  if (u.kind === "source") return `<div class="small" style="margin-top:6px">Get the new version from GitHub, put its files in place of this copy's, then restart.</div>`;
  return "";
}
async function updatesRow() {
  const u = await GET("/api/updates").catch(() => null);
  if (!u) return "";
  const state = u.available ? `<span class="pill amber">Version ${esc(u.latest)} is available</span>
      <a href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">What's new ↗</a>`
    : (u.latest ? `<span class="pill green">up to date</span>` : "");
  return `<div class="setrow"><label>Updates</label><div>
    <div class="small" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${state}
      ${u.checked_at ? `<span class="muted">Checked ${esc(niceDate(u.checked_at.slice(0, 10)))}</span>` : ""}
      ${u.error ? `<span class="muted">GitHub couldn't be reached</span>` : ""}
      <button class="small" id="updCheck">Check now</button></div>
    ${u.can_install ? `<div style="margin-top:6px"><button class="primary small" id="updNow">Update now</button></div>` : (u.available ? updateHowTo(u) : "")}
    <label class="check" style="margin-top:6px"><input type="checkbox" id="updCheckOn" ${u.check ? "checked" : ""}> Check for new versions once a day</label>
    ${u.kind === "windows" ? `<label class="check"><input type="checkbox" id="updAuto" ${u.auto ? "checked" : ""} ${u.check ? "" : "disabled"}> Install new versions by itself</label>` : ""}
    <div class="small muted">Only the newest version number is asked of GitHub: nothing about you or your money is sent.</div>
  </div></div>`;
}
function wireUpdatesRow() {
  const save = async () => {
    try {
      await api("PUT", "/api/updates/settings", { check: q("#updCheckOn").checked, ...(q("#updAuto") ? { auto: q("#updAuto").checked } : {}) });
      toast("Saved"); render();
    } catch (e) { toast(e.message, true); }
  };
  if (q("#updCheckOn")) q("#updCheckOn").onchange = save;
  if (q("#updAuto")) q("#updAuto").onchange = save;
  if (q("#updCheck")) q("#updCheck").onclick = async () => {
    const u = await api("POST", "/api/updates/check");
    toast(u.error ? "GitHub couldn't be reached" : (u.available ? "A new version is available" : "MoneyThistle is up to date"));
    render();
  };
  if (q("#updNow")) q("#updNow").onclick = async () => updateNow(await GET("/api/updates"));
}
// Windows: download, check and install the new version; this page reloads when it's running.
async function updateNow(u) {
  if (!u || !u.can_install) { location.hash = "#/settings/computer"; return; }
  if (!(await confirmBox("Update MoneyThistle now? It saves, makes its backup, installs the new version and starts again by itself. This takes a minute or two."))) return;
  try { await api("POST", "/api/updates/install"); } catch (e) { toast(e.message, true); return; }
  LOADS.page++;   // (nothing asked for before is drawn over it)
  view().innerHTML = `<div class="card" style="max-width:520px;margin:40px auto;text-align:center">
    <h2>Updating MoneyThistle…</h2><p class="muted" id="rsMsg">This page reloads by itself when the new version is running.</p></div>`;
  const started = Date.now();
  const tick = async () => {
    try {
      const r = await fetch("/api/meta", { cache: "no-store" });
      if (r.ok && (await r.json()).version === u.latest) { location.reload(); return; }
    } catch (e) { }
    if (Date.now() - started > 300000) {
      q("#rsMsg").textContent = tr("It's taking longer than expected. Open MoneyThistle from the Start menu, then reload this page.");
      return;
    }
    setTimeout(tick, 3000);
  };
  setTimeout(tick, 5000);
}
// Home, for administrators: a new version is out.
function updateNote(u) {
  if (!u || !u.available) return "";
  return `<div class="notice" style="margin-bottom:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <span>🎉 MoneyThistle ${esc(u.latest)} is available.</span>
    ${u.can_install ? `<button class="small primary" id="homeUpd">Update now</button>` : `<a class="btn small" href="#/settings/computer">How to update</a>`}
    <a class="btn small" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">What's new ↗</a></div>`;
}

async function versionCard() {
  const v = await GET("/api/version").catch(() => null);
  if (!v) return "";
  const w = v.where || {};
  const row = (l, val) => val ? `<div class="setrow"><label>${l}</label><div class="small" style="word-break:break-all">${val}</div></div>` : "";
  return `<div class="card"><h2>MoneyThistle on this computer</h2>
    ${w.mode ? row("Running as", `<b>${esc(w.mode)}</b>${w.host ? ` <span class="muted">on ${esc(w.host)}</span>` : ""}`) : ""}
    ${w.app_folder ? row("App files", `<code>${esc(w.app_folder)}</code>`) : ""}
    ${w.data_file ? row("Data folder", `<code>${esc(w.data_file)}</code>`) : ""}
    ${row("Local backups", w.backup_folder ? `<code>${esc(w.backup_folder)}</code>` : "")}
    ${w.log_file ? row("Log", `<code>${esc(w.log_file)}</code>`) : ""}
    ${row("Started", w.started ? `${esc(w.started)} <span class="muted">(process ${esc(w.process_id)})</span>` : "")}
    <div class="setrow"><label>Version</label><div class="small">${v.version ? `<b>${esc(v.version)}</b> · build ` : ""}<code>${esc(v.running || "?")}</code>
      ${v.update_waiting ? `<span class="pill amber">update waiting</span> <span class="muted">files: <code>${esc(v.files)}</code></span>` : ""}</div></div>
    ${v.is_admin ? await updatesRow() : ""}
    <div class="setrow"><label>Restart or shut down</label><div><button id="restartBtn" ${v.can_restart ? "" : "disabled"}>Restart MoneyThistle</button>
      ${v.is_admin && S.meta && S.meta.can_shutdown ? `<button id="shutBtn" title="Saves, makes its backup, and stops: nobody can open it until it's started again">⏻ Shut down</button>` : ""}
      ${v.can_restart ? "" : `<div class="small" style="margin-top:4px">${v.is_admin
        ? "This copy was started in a way that can't restart itself."
        : "Nothing to apply right now: everyone can restart when an update is waiting; at other times an administrator can."}</div>`}
      <div class="small muted" style="margin-top:4px">${v.in_docker
        ? (v.files_mounted ? "Copy the new app files to the server's app folder, then restart to use them."
          : "Restarts the app. New versions come with a new image: see Updates above.")
        : "Applies updated files: it saves, backs up if needed and starts again."}</div></div></div>
    ${v.is_admin ? await networkRow() : ""}
  </div>`;
}

// Desktop copies listen on this computer only unless an administrator lets other
// devices on the home network (or Tailscale) open it. The network lock (netlock.py) changes it while running.
async function networkRow() {
  const n = await GET("/api/admin/network").catch(() => null);
  if (!n) return "";
  // Your own address: a name a reverse proxy (e.g. Nginx Proxy Manager) or your DNS
  // points at MoneyThistle, shown first at the bottom of every page.
  const own = `<div class="setrow"><label>Your own address</label><div>
    <div style="display:flex;gap:6px;flex-wrap:wrap" data-guard="#saveUrls"><input id="customUrls" style="flex:1;min-width:220px" placeholder="https://ledger.example.com" value="${esc((n.custom_urls || []).join(", "))}">
      <button class="small" id="saveUrls">Save address</button></div>
    <div class="small muted" style="margin-top:4px">If a reverse proxy such as Nginx Proxy Manager gives MoneyThistle an easier name, enter it here (several: separate with commas). It's shown first at the bottom of every page. MoneyThistle doesn't set up the proxy; keep it reachable only on your home network or Tailscale.</div></div></div>`;
  if (n.fixed) return `<div class="setrow"><label>Other devices</label><div class="small muted">${n.in_docker
    ? "Running in Docker: other devices reach it at the server's address and port."
    : "Set when MoneyThistle was started (--host); change it there."}</div></div>${own}`;
  const lk = n.lock;
  const paused = lk && !lk.shared && n.listen_lan;
  const now = n.listening_on_network ? '<span class="pill green">open to your network now</span>'
    : paused ? `<span class="pill amber">${esc(lk.message || "Sharing paused, you're not on your home network")}</span>`
    : '<span class="pill">this computer only now</span>';
  return own + `<div class="setrow"><label>Other devices</label><div>
    <label class="check" style="margin:0"><input type="checkbox" id="lanToggle" ${n.listen_lan ? "checked" : ""}> Let phones and other computers on my home network (or Tailscale) open MoneyThistle</label>
    <div class="small" style="margin-top:4px">${now}
      ${n.restart_needed ? ' <span class="pill amber">restart to apply</span>' : ""}</div>
    ${lk && n.listen_lan ? homeNetworkRow(lk) : ""}
    <div class="small muted" style="margin-top:4px">Use the network address shown at the bottom of the page. On Windows, allow Python through Windows Defender Firewall for <b>private</b> networks when asked (or in its settings if you said no before); otherwise other devices still can't connect.
      <b>Never open it to the public internet.</b></div></div></div>`;
}

// The home network (network lock): once set, sharing follows the router it was set on and
// pauses by itself anywhere else; with none set, sharing works on every network.
function homeNetworkRow(lk) {
  const name = lk.home_label ? esc(lk.home_label) : "the router it was set on";
  const btn = (act, label, cls) => `<button class="small${cls ? " " + cls : ""}" data-home="${act}">${label}</button>`;
  const buttons = !lk.home_set ? btn("set", "Use this network as home")
    : lk.state === "new_router" ? btn("set", "Confirm this router as home", "primary") + btn("forget", "Forget home network")
    : lk.state === "away" ? btn("set", "Use this network as home") + btn("forget", "Forget home network")
    : btn("forget", "Forget home network");
  return `<div style="margin-top:8px"><div class="small"><b>Home network:</b> ${lk.home_set ? name : "not set"}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">${buttons}</div>
    <div class="small muted" style="margin-top:4px">${lk.home_set
      ? "Shared only on this home network, known by its router. Anywhere else sharing pauses by itself and comes back when you're home; Tailscale keeps working."
      : "For a laptop: set your home network and sharing pauses by itself on any other network (a café, a library), then comes back at home."}</div></div>`;
}
document.addEventListener("click", async e => {
  const b = e.target && e.target.closest ? e.target.closest("[data-home]") : null;
  if (!b) return;
  const act = b.dataset.home;
  if (act === "set" && !await confirmBox("Make the network this computer is on now your home network? Phones and computers on it will be able to open MoneyThistle.")) return;
  try {
    await api("PUT", "/api/admin/network", { home: act });
    S.meta = await GET("/api/meta"); showAddresses();
    toast(act === "set" ? "Home network set" : "Home network forgotten"); render();
  } catch (err) { toast(err.message, true); }
});
document.addEventListener("click", async e => {
  if (!e.target || e.target.id !== "saveUrls") return;
  try {
    await api("PUT", "/api/admin/network", { custom_urls: q("#customUrls").value });
    S.meta = await GET("/api/meta"); showAddresses();
    toast("Address saved"); render();
  } catch (err) { toast(err.message, true); }
});
document.addEventListener("change", async e => {
  if (!e.target || e.target.id !== "lanToggle") return;
  try {
    const n = await api("PUT", "/api/admin/network", { listen_lan: e.target.checked });
    toast(n.restart_needed ? "Saved. Restart MoneyThistle to apply it." : "Saved");
    S.meta = await GET("/api/meta").catch(() => S.meta); showAddresses();
    render();
  } catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
});

async function updateBanner() {
  const v = await GET("/api/version").catch(() => null);
  if (!v || !v.update_waiting || !v.can_restart || q("#updNote")) return;
  view().insertAdjacentHTML("afterbegin", `<div class="notice" id="updNote" style="display:flex;align-items:center;gap:10px">
    <span style="flex:1">An update to MoneyThistle is ready. Restart to start using it.</span><button class="small primary" id="updBtn">Restart MoneyThistle</button></div>`);
  q("#updBtn").onclick = restartApp;
}

// Leaving Settings without saving puts the saved look back.
window.addEventListener("hashchange", () => { if (S.ui && !UNSAVED.has("#saveUi")) applyTheme(S.ui); });

// ---------- PEOPLE & ACCESS ----------
const ROLE_TEXT = { owner: "Owner: everything, plus members and connections", editor: "Editor: can enter and change", viewer: "Viewer: can look, not change" };
async function renderPeople(noEnv) {
  const on = drawing(), page = LOADS.page;
  qa("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === "settings"));
  const got = await GET("/api/me");
  if (!on()) return;
  S.me = got;
  drawTopBar();
  const me = S.me.user;
  const [links, envNames, users, shares, people] = await Promise.all([GET("/api/links"), GET("/api/env-names"),
    me.is_admin ? GET("/api/users") : Promise.resolve([]), GET("/api/shares"), GET("/api/people")]);
  if (!on()) return;
  const owned = S.me.envs.filter(e => e.role === "owner");
  const mailOn = !!(S.meta && S.meta.password_reset);   // (email is set up)
  // Connections and shares that ended or were declined stay listed until cleared.
  const gone = x => ["ended", "declined"].includes(x.status);
  const endedL = links.filter(gone).length, endedS = shares.filter(gone).length;
  const roleSel = (name, cur) => `<select name="${name}">${["owner", "editor", "viewer"].map(r => `<option value="${r}" ${r === cur ? "selected" : ""}>${r}</option>`).join("")}</select>`;
  const statusPill = s => ({ pending: '<span class="pill amber">waiting for approval</span>', active: '<span class="pill green">connected</span>',
    declined: '<span class="pill red">declined</span>', ended: '<span class="pill">ended</span>' }[s] || s);
  view().innerHTML = `<div class="pagehead"><h1>People &amp; access</h1><a class="btn small" href="#/history" title="Who added, changed or deleted what">Change history</a></div>
  ${noEnv ? `<div class="notice">You aren't in any environment yet. Create your own below, or ask someone to add you to theirs.</div>` : ""}
  <p class="small muted" style="margin-top:-6px">Each environment is a separate set of accounts. Only its members can see it:
    owners manage members and connections, editors enter and change things, viewers can only look.</p>
  <div class="grid cols2">
    <div class="grid" style="align-content:start">
      <div class="card"><div class="head"><h2>Environments</h2><button class="small primary" id="newEnv">New environment</button></div>
        ${S.me.envs.map(e => `<div class="card" style="margin:10px 0;padding:12px 14px;box-shadow:none">
          <div class="head"><h2 style="margin:0">${esc(e.name)} <span class="pill">${e.role}</span></h2>
            ${e.role === "owner" ? `<span><button class="small" data-rename="${e.id}">Rename</button> <button class="small danger" data-delenv="${e.id}">Delete</button></span>` : ""}</div>
          <table>${e.members.map(m => `<tr><td>${esc(m.display_name)} <span class="small muted">${esc(m.username)}</span></td>
            <td>${e.role === "owner" && m.id !== me.id ? `<select data-role="${e.id}:${esc(m.username)}">${["owner", "editor", "viewer"].map(r => `<option ${r === m.role ? "selected" : ""}>${r}</option>`).join("")}</select>` : `<span class="pill">${m.role}</span>`}</td>
            <td class="num">${e.role === "owner" && m.id !== me.id ? `<button class="small" data-unmember="${e.id}:${m.id}">Remove</button>` : ""}</td></tr>`).join("")}</table>
          ${e.role === "owner" ? `<form class="toolbar" data-addm="${e.id}" style="margin:8px 0 0"><input name="username" placeholder="user name" style="width:150px">
            ${roleSel("role", "editor")}<button class="small" type="submit">Add person</button></form>` : ""}
        </div>`).join("") || `<div class="empty">No environments yet</div>`}
        <p class="small muted" style="margin-bottom:0">${Object.values(ROLE_TEXT).join(" · ")}</p>
      </div>
      <div class="card"><h2>Your sign-in</h2>
        <form id="meForm" class="form" data-guard="#meForm button[type=submit]">
          <div class="wide"><label>Your name</label><input name="display_name" value="${esc(me.display_name)}"></div>
          <div class="wide"><label>Email <span class="muted">(for "forgot password" links)</span></label><input type="email" name="email" autocomplete="email" value="${esc(me.email || "")}" placeholder="you@example.com"></div>
          <div class="wide" style="grid-column:1/-1"><label>Home address <span class="muted">(a card in an environment you own can use it as its billing address)</span></label><textarea name="home_address" rows="3" maxlength="300" autocomplete="street-address">${esc(me.home_address || "")}</textarea></div>
          <div><label>Current password</label><input type="password" name="current_password" autocomplete="current-password"></div>
          <div><label>New password (${pwMin()} or more characters)</label><input type="password" name="password" autocomplete="new-password"></div>
          <div><button class="small primary" type="submit">Save</button></div></form>
        <p class="small muted" style="margin-bottom:0">Signed in as <b>${esc(me.username)}</b>${me.is_admin ? " (administrator)" : ""}.</p></div>
      ${me.is_admin ? `<div class="card"><h2>People who can sign in</h2>
        <table>${users.map(u => `<tr><td>${esc(u.display_name)} <span class="small muted">${esc(u.username)}</span>
            <div class="small muted">${u.email ? esc(u.email) : "no email: can't get a \"forgot password\" link"}</div></td>
          <td>${u.is_admin ? '<span class="pill amber">administrator</span>' : ""}</td>
          <td class="num">${mailOn && u.email && u.id !== me.id ? `<button class="small" data-welcome="${u.id}" title="Their user name, where to open MoneyThistle, what they can see, and a link to choose a new password">Email a welcome</button> ` : ""}<button class="small" data-uemail="${u.id}">Email…</button> <button class="small" data-reset="${u.id}">Password…</button> ${u.id !== me.id ? `<button class="small" data-admin="${u.id}:${u.is_admin ? 0 : 1}">${u.is_admin ? "Not admin" : "Make admin"}</button> <button class="small danger" data-deluser="${u.id}">Delete</button>` : ""}</td></tr>`).join("")}</table>
        <form id="addUser" class="form" style="margin-top:10px">
          <div><label>Name</label><input name="display_name"></div><div><label>User name</label><input name="username"></div>
          <div><label>Starting password${mailOn ? ' <span class="muted">(not needed with a welcome)</span>' : ""}</label><input name="password" type="password" autocomplete="new-password"></div>
          <div><label>Email <span class="muted">(optional)</span></label><input name="email" type="email" autocomplete="off"></div>
          ${owned.length ? `<div><label>Add them to</label><select name="env_id"><option value="">(no environment yet)</option>${owned.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></div>
          <div><label>As</label>${roleSel("role", "editor")}</div>` : ""}
          ${mailOn ? `<div class="wide" style="grid-column:1/-1"><label class="check"><input type="checkbox" name="welcome" checked> Email them a welcome</label>
            <div class="small muted" style="margin-left:24px">Their user name, where to open MoneyThistle, what they can see, and a link to choose their own password (it works once, for 3 days).</div></div>`
            : `<div class="wide small muted" style="grid-column:1/-1">Set up email under Settings › Notifications to send new people a welcome with a link to choose their own password.</div>`}
          <div><label class="check"><input type="checkbox" name="is_admin"> Administrator</label></div>
          <div><label class="check" title="New people start Simple: extras folded under More options. They can change it in Settings › Look."><input type="checkbox" name="show_everything"> Show them everything</label></div>
          <div><button class="small primary" type="submit">Add person</button></div></form>
        <p class="small muted" style="margin-bottom:0">Administrators manage sign-ins, backups and restarts. Someone added sees no money until they're in an
          environment: choose one above, or an environment's owner adds them later.</p></div>` : ""}
      ${me.is_admin ? passwordRulesCard() : ""}
    </div>
    <div class="grid" style="align-content:start">
      <div class="card"><div class="head"><h2>Connections between environments</h2>${owned.length ? '<button class="small primary" id="newLink">Connect an account</button>' : ""}</div>
        <p class="small muted" style="margin-top:0">A connection lets money move between one account here and one in another environment
          (for example personal checking ↔ business checking). An owner of one side asks; an owner of the other side approves and picks the account.
          Once connected, choose "Transfer to …" in either register and the other side is filled in automatically.</p>
        <table>${links.map(l => `<tr><td>${esc(l.account_a_name || "?")} <span class="small muted">(${esc(l.env_a_name)})</span>
            ↔ ${l.account_b_name ? esc(l.account_b_name) : '<span class="muted">to be chosen</span>'} <span class="small muted">(${esc(l.env_b_name)})</span>
            <div class="small muted">asked by ${esc(l.created_by_name || "?")} ${l.created ? "on " + niceDate(userDay(l.created)) : ""}${l.note ? " · " + esc(l.note) : ""}</div></td>
          <td>${statusPill(l.status)}</td>
          <td class="num">${l.can_approve ? `<button class="small primary" data-approve="${l.id}">Approve…</button> <button class="small" data-decline="${l.id}">Decline</button>`
            : (l.can_end ? `<button class="small" data-endlink="${l.id}">${l.status === "pending" ? "Cancel" : "End"}</button>` : "")}</td></tr>`).join("")}</table>
        ${links.length ? "" : `<div class="empty">No connections yet</div>`}
        ${endedL ? `<p class="small muted" style="margin:8px 0 0">${endedL} ended or declined. <button class="small" data-clearended>Clear them</button></p>` : ""}
      </div>
      <div class="card"><div class="head"><h2>Shared accounts</h2>${owned.length ? '<button class="small primary" id="newShare">Share an account</button>' : ""}</div>
        <p class="small muted" style="margin-top:0">Show one account in another environment too, for example your checking account in your
          wife's personal environment. It stays one account with one register; the other environment sees it in its account list,
          either to look at or to enter transactions as well. An owner there approves it.</p>
        <table>${shares.map(s => `<tr><td><b>${esc(s.account_name || "?")}</b> <span class="small muted">(${esc(s.env_a_name)})</span> → ${s.target_name ? esc(s.target_name) + " · " : ""}${s.env_b_name ? esc(s.env_b_name) : '<span class="muted">not accepted yet</span>'}
            <div class="small muted">${s.access === "edit" ? "can view and enter transactions" : "view only"}${s.include_bills ? " · with its bills &amp; deposits" : ""} · asked by ${esc(s.created_by_name || "?")}${s.note ? " · " + esc(s.note) : ""}</div></td>
          <td>${statusPill(s.status)}</td>
          <td class="num">${s.can_approve ? `<button class="small primary" data-sapprove="${s.id}">Approve</button> <button class="small" data-sdecline="${s.id}">Decline</button>` : ""}
            ${s.i_own_a && ["pending", "active"].includes(s.status) ? `<button class="small" data-saccess="${s.id}:${s.access === "edit" ? "view" : "edit"}">${s.access === "edit" ? "Make view only" : "Allow entering"}</button> <button class="small" data-sbills="${s.id}:${s.include_bills ? 0 : 1}">${s.include_bills ? "Stop sharing bills" : "Share bills too"}</button>` : ""}
            ${s.can_end && !s.can_approve ? `<button class="small" data-send="${s.id}">${s.status === "pending" ? "Cancel" : "Stop sharing"}</button>` : ""}</td></tr>`).join("")}</table>
        ${shares.length ? "" : `<div class="empty">No shared accounts yet</div>`}
        ${endedS ? `<p class="small muted" style="margin:8px 0 0">${endedS} ended or declined. <button class="small" data-clearended>Clear them</button></p>` : ""}
      </div>
    </div>
  </div>`;
  const again = async msg => { if (msg) toast(msg); await loadBasics().catch(() => {}); if (page === LOADS.page) renderPeople().then(settingsSaveBar); };
  const run = async (fn, msg) => { try { await fn(); again(msg); } catch (e) { toast(e.message, true); } };
  q("#newEnv").onclick = () => dialog("New environment", `<label>Name</label><input name="name" placeholder="Business">
    <p class="small muted">You'll be its owner. It starts empty, with its own accounts, categories, bills and budget.</p>`,
    [{ label: "Cancel" }, { label: "Create", cls: "primary", action: async root => {
      const r = await api("POST", "/api/envs", formData(root)); S.env = r.id; localStorage.setItem("hl-env", r.id); again("Environment created");
    } }]);
  qa("[data-rename]").forEach(b => b.onclick = () => dialog("Rename environment", `<label>Name</label><input name="name" value="${esc(S.me.envs.find(e => e.id == b.dataset.rename).name)}">`,
    [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async root => { await api("PUT", "/api/envs/" + b.dataset.rename, formData(root)); again("Renamed"); } }]));
  qa("[data-delenv]").forEach(b => b.onclick = async () => {
    if (await confirmBox("Delete this environment? It must have no accounts left.")) run(() => api("DELETE", "/api/envs/" + b.dataset.delenv), "Deleted");
  });
  qa("[data-role]").forEach(s => s.onchange = () => { const [env, user] = s.dataset.role.split(":"); run(() => api("PUT", `/api/envs/${env}/members`, { username: user, role: s.value }), "Saved"); });
  qa("[data-unmember]").forEach(b => b.onclick = async () => { const [env, uid] = b.dataset.unmember.split(":");
    if (await confirmBox("Remove this person from the environment? They won't see it any more.")) run(() => api("DELETE", `/api/envs/${env}/members/${uid}`), "Removed"); });
  qa("[data-addm]").forEach(f => f.onsubmit = e => { e.preventDefault(); run(() => api("PUT", `/api/envs/${f.dataset.addm}/members`, formData(f)), "Added"); });
  wirePasswordRulesCard(again);
  q("#meForm").onsubmit = e => { e.preventDefault(); const d = formData(e.target); if (!d.password) { delete d.password; delete d.current_password; }
    run(() => api("PUT", "/api/me", d), "Saved"); };
  if (q("#addUser")) q("#addUser").onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api("POST", "/api/users", formData(e.target));
      if (r.welcome_error || r.welcome_note) {
        await again();
        toast(r.welcome_error ? "Person added, but the welcome email couldn't be sent: " + r.welcome_error
          : "Person added and welcomed. " + r.welcome_note, true);
      } else again(r.welcome_sent_to ? `Person added; welcome sent to ${r.welcome_sent_to}` : "Person added");
    } catch (err) { toast(err.message, true); }
  };
  qa("[data-welcome]").forEach(b => b.onclick = async () => {
    try {
      const r = await api("POST", `/api/users/${b.dataset.welcome}/welcome`);
      toast(`Welcome sent to ${r.welcome_sent_to}` + (r.welcome_note ? ". " + r.welcome_note : ""), !!r.welcome_note);
    } catch (err) { toast(err.message, true); }
  });
  qa("[data-reset]").forEach(b => b.onclick = () => dialog("Set a new password", `<label>New password (${pwMin()} or more characters)</label><input type="password" name="password" autocomplete="new-password">
    <p class="small muted">They'll be signed out everywhere and use this password next time.</p>`,
    [{ label: "Cancel" }, { label: "Set password", cls: "primary", action: async root => { await api("PUT", "/api/users/" + b.dataset.reset, formData(root)); again("Password set"); } }]));
  qa("[data-uemail]").forEach(b => b.onclick = () => {
    const u = users.find(x => x.id == b.dataset.uemail);
    dialog("Email for " + (u.display_name || u.username), `<label>Email address</label><input type="email" name="email" value="${esc(u.email || "")}" placeholder="name@example.com">
      <p class="small muted">Where a "forgot password" link goes, and a note whenever their password changes. Leave it empty to remove it.</p>`,
      [{ label: "Cancel" }, { label: "Save", cls: "primary", action: async root => { await api("PUT", "/api/users/" + u.id, formData(root)); again("Saved"); } }]);
  });
  qa("[data-admin]").forEach(b => b.onclick = () => { const [id, v] = b.dataset.admin.split(":"); run(() => api("PUT", "/api/users/" + id, { is_admin: v === "1" }), "Saved"); });
  qa("[data-deluser]").forEach(b => b.onclick = async () => { if (await confirmBox("Delete this sign-in? Their environments stay with their other owners.")) run(() => api("DELETE", "/api/users/" + b.dataset.deluser), "Deleted"); });
  qa("[data-decline]").forEach(b => b.onclick = async () => { if (await confirmBox("Decline this connection request?")) run(() => api("POST", `/api/links/${b.dataset.decline}/decline`), "Declined"); });
  qa("[data-endlink]").forEach(b => b.onclick = async () => {
    if (await confirmBox("End this connection? Transfers already made stay in both registers, no longer tied together.")) run(() => api("POST", `/api/links/${b.dataset.endlink}/end`), "Ended");
  });
  qa("[data-approve]").forEach(b => b.onclick = async () => {
    const l = links.find(x => x.id == b.dataset.approve);
    const accts = (await GET(`/api/envs/${l.env_b}/accounts`)).filter(a => !a.no_money);
    dialog("Approve connection", `<p><b>${esc(l.account_a_name)}</b> (${esc(l.env_a_name)}) asks to connect with <b>${esc(l.env_b_name)}</b>.
      Once approved, people who can edit either side can move money between the two accounts.</p>
      <label>Connect it with</label><select name="account_id">${accts.map(a => `<option value="${a.id}" ${a.id === l.account_b ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>`,
      [{ label: "Cancel" }, { label: "Approve", cls: "primary", action: async root => { await api("POST", `/api/links/${l.id}/approve`, formData(root)); again("Connected"); } }]);
  });
  qa("[data-sapprove]").forEach(b => b.onclick = () => {
    const s = shares.find(x => x.id == b.dataset.sapprove);
    const targets = owned.filter(e => e.id !== s.env_a);
    if (s.needs_env && !targets.length) { toast("Create an environment of your own first (New environment), then accept.", true); return; }
    dialog("Accept shared account", `<p><b>${esc(s.created_by_name || "Someone")}</b> shares <b>${esc(s.account_name)}</b> with you
      (${s.access === "edit" ? "view it and enter transactions" : "view only"})${s.include_bills ? ", together with its scheduled bills &amp; deposits" : ""}.</p>
      ${s.needs_env ? `<label>Show it in my environment</label><select name="env_id">${targets.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select>
        <p class="small muted">Everyone in that environment will see it, and it counts in that environment's totals and reports.</p>`
        : `<p>It will show in <b>${esc(s.env_b_name)}</b>.</p>`}`,
      [{ label: "Cancel" }, { label: "Accept", cls: "primary", action: async root => { await api("POST", `/api/shares/${s.id}/approve`, formData(root)); again("Shared"); } }]);
  });
  qa("[data-sdecline]").forEach(b => b.onclick = async () => { if (await confirmBox("Decline this shared account?")) run(() => api("POST", `/api/shares/${b.dataset.sdecline}/decline`), "Declined"); });
  qa("[data-send]").forEach(b => b.onclick = async () => {
    if (await confirmBox("Stop sharing this account? It disappears from the other environment; nothing in it is deleted.")) run(() => api("POST", `/api/shares/${b.dataset.send}/end`), "Stopped");
  });
  qa("[data-saccess]").forEach(b => b.onclick = () => { const [id, a] = b.dataset.saccess.split(":"); run(() => api("PUT", "/api/shares/" + id, { access: a }), "Saved"); });
  if (q("#newShare")) q("#newShare").onclick = async () => {
    const body = `<div class="form" style="grid-template-columns:1fr 1fr">
      <div><label>From your environment</label><select name="env_id">${owned.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></div>
      <div><label>Account</label><select name="account_id"></select></div>
      <div><label>Share with</label><select name="to_user">${people.map(u => `<option value="${u.id}" ${u.id === me.id ? "" : ""}>${esc(u.display_name)} (${esc(u.username)})${u.id === me.id ? " - me, another of my environments" : ""}</option>`).join("")}</select></div>
      <div><label>They may</label><select name="access"><option value="edit">view it and enter transactions</option><option value="view">only view it</option></select></div>
      <div style="grid-column:1/-1"><label class="check"><input type="checkbox" name="include_bills" checked> Share related Bills &amp; Deposits</label><div class="small muted" style="margin-left:24px">Its scheduled bills and deposits show in the other environment too, and ones added there (when entering is allowed) show here.</div></div><div style="grid-column:1/-1"><label>Note for the other owner (optional)</label><input name="note" placeholder="Our joint checking"></div></div>
      <p class="small muted">They choose which of their environments it appears in when they accept, so you never pick from other people's environment names.</p>`;
    const p = dialog("Share an account", body, [{ label: "Cancel" }, { label: "Share", cls: "primary", action: async root => {
      await api("POST", "/api/shares", formData(root)); again("Shared (or waiting for approval)");
    } }]);
    const root = q("#dlgBody");
    const fill = async () => {
      const mine = q("[name=env_id]", root).value;
      const a = await GET(`/api/envs/${mine}/accounts`);
      q("[name=account_id]", root).innerHTML = a.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    };
    q("[name=env_id]", root).onchange = fill;
    fill();
    return p;
  };
  qa("[data-clearended]").forEach(b => b.onclick = async () => {
    if (!(await confirmBox("Clear the connections and shared accounts that ended or were declined from these lists? Entries made through them stay as they are."))) return;
    run(() => api("POST", "/api/connections/clear-ended"), "Ended connections cleared");
  });
  if (q("#newLink")) q("#newLink").onclick = async () => {
    const body = `<div class="form" style="grid-template-columns:1fr 1fr">
      <div><label>From your environment</label><select name="env_id">${owned.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></div>
      <div><label>Account</label><select name="account_id"></select></div>
      <div><label>To environment</label><select name="other_env_id">${envNames.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join("")}</select></div>
      <div><label>Account there</label><select name="other_account_id"></select></div>
      <div style="grid-column:1/-1"><label>Note for the other owner (optional)</label><input name="note" placeholder="For moving money into the business"></div></div>
      <p class="small muted">The other environment's owners have to approve it. If you can't see that environment, they pick the account when they approve.</p>`;
    const p = dialog("Connect an account", body, [{ label: "Cancel" }, { label: "Send request", cls: "primary", action: async root => {
      const d = formData(root); if (!d.other_account_id) delete d.other_account_id;
      await api("POST", "/api/links", d); again("Request sent");
    } }]);
    const root = q("#dlgBody");
    const fillMine = async () => {
      const a = (await GET(`/api/envs/${q("[name=env_id]", root).value}/accounts`)).filter(x => !x.no_money);
      q("[name=account_id]", root).innerHTML = a.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
      const mine = q("[name=env_id]", root).value;
      qa("[name=other_env_id] option", root).forEach(o => o.disabled = o.value === mine);
      const sel = q("[name=other_env_id]", root);
      if (sel.value === mine) { const first = qa("option", sel).find(o => !o.disabled); if (first) sel.value = first.value; }
      fillOther();
    };
    const fillOther = async () => {
      const id = +q("[name=other_env_id]", root).value;
      const member = S.me.envs.some(e => e.id === id);
      const sel = q("[name=other_account_id]", root);
      if (!member) { sel.innerHTML = `<option value="">(their owner picks it)</option>`; sel.disabled = true; return; }
      const a = (await GET(`/api/envs/${id}/accounts`)).filter(x => !x.no_money);
      sel.disabled = false;
      sel.innerHTML = `<option value="">(let their owner pick)</option>` + a.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    };
    q("[name=env_id]", root).onchange = fillMine;
    q("[name=other_env_id]", root).onchange = fillOther;
    fillMine();
    return p;
  };
}

// ---------- router ----------
// ---------- QUICK ADD (made for phones) ----------
// One screen for entering a purchase, deposit or transfer with a thumb: big type
// buttons, a large amount field (the phone's number pad), the last account remembered,
// the category filled in from the payee, one tap to save (with Undo), and today's due
// items to record with one tap. Accounts shared with you for entering are included.
const quick = { kind: "out", last: [] };
async function renderQuick() {
  const on = drawing("quick");
  await loadBasics();
  const shares = (await GET("/api/shares/incoming").catch(() => [])).filter(a => a.can_edit && !a.closed && !a.no_money);
  const due = await GET("/api/bills?days=0").catch(() => ({ upcoming: [] }));
  const today = todayISO();
  const dueNow = (due.upcoming || []).filter(u => u.first && u.date <= today)
    .map(u => ({ ...u, _env: u.env_id && u.env_id !== S.env ? { id: u.env_id, name: u.env_name } : null }));
  // The accounts of the environments in view (another environment's entry is made there).
  const scope = await pickScope(), pairs = {};
  const own = scope.flatMap(g => g.list.filter(a => !a.closed).map(a => ({ ...a, val: pickVal(g.env, a.id) })));
  const saved = localStorage.getItem("hl-quick-acct-" + S.env);
  const acctVal = saved && (own.some(a => a.val === saved) || shares.some(s => "sh:" + s.share_id === saved))
    ? saved : (own.find(a => a.type === "Checking") || own[0] || {}).val || "";
  const k = quick.kind, canGo = k === "move" ? await pickPairs(scope, acctVal, pairs) : null;
  if (!on()) return;
  view().innerHTML = `<div class="quick">
    <h1 style="margin-bottom:10px">Quick add</h1>
    <div class="qkinds" role="group" aria-label="What kind">
      ${[["out", "− Spent", "out"], ["in", "+ Received", "green"], ["move", "⇄ Transfer", "move"]].map(([v, l, c]) =>
        `<button type="button" class="qkind ${c} ${k === v ? "on" : ""}" data-qk="${v}" aria-pressed="${k === v}">${l}</button>`).join("")}
    </div>
    <label class="qlabel" for="qAmount">Amount</label>
    <div class="qamount"><span>${esc(moneyFormat(homeCur()).formatToParts(0).find(p => p.type === "currency")?.value || "$")}</span><input id="qAmount" inputmode="decimal" autocomplete="off" placeholder="0.00" enterkeyhint="next"></div>
    <label class="qlabel" for="qAcct">${k === "in" ? "Into" : "From"} account</label>
    <select id="qAcct" class="qbig">${pickOptions(scope, acctVal, a => !a.closed)}
      ${shares.length && k !== "move" ? `<optgroup label="Shared with you">${shares.map(s => `<option value="sh:${s.share_id}" ${"sh:" + s.share_id === acctVal ? "selected" : ""}>${esc(s.name)} (${esc(s.shared_by)})</option>`).join("")}</optgroup>` : ""}</select>
    ${k === "move" ? `<label class="qlabel" for="qTo">To account</label><select id="qTo" class="qbig">${pickOptions(scope, "", (a, g) => !a.closed && canGo(a, g))}</select><div id="qStmt" style="margin-top:8px"></div>`
      : `<label class="qlabel" for="qPayee">${k === "in" ? "From" : "Paid to"}</label>
         <input id="qPayee" class="qbig" list="qPayees" autocomplete="off" placeholder="${k === "in" ? "Who paid you" : "Store, person, bill…"}">
         <datalist id="qPayees">${S.payees.map(p => `<option value="${esc(p.name)}">`).join("")}</datalist>
         <label class="qlabel" for="qCat">Category</label><select id="qCat" class="qbig"></select>`}
    <details class="qmore"><summary>Date, memo</summary>
      <div class="form" style="margin-top:6px"><div><label>Date</label><input type="date" id="qDate" value="${today}"></div>
      <div><label>Memo</label><input id="qMemo"></div></div></details>
    <button class="primary qsave" id="qSave" type="button">Save</button>
    <div id="qLast">${quick.last.length ? `<div class="small muted" style="margin-top:10px">Saved just now:</div>` + quick.last.map((l, i) => `<div class="qlast"><span>${esc(l.text)}</span><button class="small" data-qundo="${i}">Undo</button></div>`).join("") : ""}</div>
    ${dueNow.length ? `<h2 style="margin-top:22px">Due today</h2>
      ${dueList(dueNow.map((u, i) => dueRow(u, String(i), { account: true })).join(""))}` : ""}
  </div>`;
  // Categories: this environment's, or the shared account's own when one is chosen.
  let catsFor = S.cats;
  const shareOf = v => String(v).startsWith("sh:") ? shares.find(s => "sh:" + s.share_id === v) : null;
  const elsewhereOf = v => { const p = pickOf(scope, v); return p && p.env !== S.env ? { env_id: p.env } : null; };
  const fillCats = async () => {
    const sel = q("#qCat"); if (!sel) return;
    const sh = shareOf(q("#qAcct").value) || elsewhereOf(q("#qAcct").value);
    catsFor = sh ? await api("GET", "/api/categories", undefined, sh).catch(() => []) : S.cats;
    const want = k === "in" ? "income" : "expense";
    sel.innerHTML = `<option value="">Uncategorized</option>` + catsFor.filter(c => c.kind === want)
      .map(c => `<option value="${c.id}">${esc(catFull(c))}</option>`).join("");
  };
  await fillCats();
  q("#qAcct").onchange = async () => { localStorage.setItem("hl-quick-acct-" + S.env, q("#qAcct").value); if (k === "move") renderQuick(); else await fillCats(); };
  // A known payee brings its usual category (only from this environment's list).
  if (q("#qPayee")) q("#qPayee").addEventListener("change", () => {
    const p = S.payees.find(x => x.name.toLowerCase() === q("#qPayee").value.trim().toLowerCase());
    if (p && p.category_id && !shareOf(q("#qAcct").value) && !elsewhereOf(q("#qAcct").value) && q(`#qCat option[value="${p.category_id}"]`)) q("#qCat").value = String(p.category_id);
  });
  qa("[data-qk]").forEach(b => b.onclick = () => { quick.kind = b.dataset.qk; renderQuick(); });
  // Paying a card: one tap for its last statement's balance.
  if (q("#qTo")) {
    const pick = () => statementButton(elsewhereOf(q("#qTo").value) ? null : q("#qTo").value, q("#qStmt"), left => { q("#qAmount").value = (left / 100).toFixed(2); });
    q("#qTo").addEventListener("change", pick); pick();
  }
  q("#qAmount").focus();
  q("#qSave").onclick = async () => {
    const amt = amountCents(q("#qAmount").value);   // (in cents: what's shown is what's sent)
    if (!(amt > 0)) { toast("Enter an amount", true); q("#qAmount").focus(); return; }
    const acct = q("#qAcct").value, sh = shareOf(acct) || elsewhereOf(acct), from = pickOf(scope, acct);
    const body = { date: q("#qDate").value || today, memo: q("#qMemo").value.trim(),
      amount: (k === "in" ? "" : "-") + dollars(amt), account_id: from ? from.id : sh.id };
    let text;
    if (k === "move") {
      const there = pickOf(scope, q("#qTo").value);
      if (!from || !there) { toast("Choose the account the money comes from and the one it goes to", true); return; }
      Object.assign(body, { transfer_account_id: there.id }, there.env !== from.env ? { transfer_env_id: there.env } : {});
      const a = from.a || {}, to = there.a || {};
      if (a.currency && to.currency && a.currency !== to.currency) {
        // Two currencies: what arrived on the other side.
        const got = await askReceived(a, to, amt);
        if (got == null) return;
        body.received = got;
      }
      text = `${fmt(amt, true, a)} to ${to.name || ""}`;
    } else {
      body.payee = q("#qPayee").value.trim();
      if (q("#qCat").value) body.category_id = +q("#qCat").value;
      text = `${k === "in" ? "+" : "−"}${fmt(amt, true)} ${body.payee}`;
    }
    q("#qSave").disabled = true;
    try {
      const r = await api("POST", "/api/transactions", body, sh || undefined);
      quick.last = [{ id: r.id, sh, text }].concat(quick.last).slice(0, 3);
      toast("Saved"); await loadBasics(); renderQuick();
    } catch (e) { toast(e.message, true); q("#qSave").disabled = false; }
  };
  q("#qAmount").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); (q("#qPayee") || q("#qSave")).focus(); } });
  qa("[data-qundo]").forEach(b => b.onclick = async () => {
    const l = quick.last[+b.dataset.qundo];
    try { await api("DELETE", "/api/transactions/" + l.id, undefined, l.sh || undefined); quick.last.splice(+b.dataset.qundo, 1); toast("Removed"); renderQuick(); }
    catch (e) { toast(e.message, true); }
  });
  wireDueRows(view(), ref => dueNow[+ref], () => { if (location.hash.startsWith("#/quick")) renderQuick(); });
}

async function render() {
  const mine = ++LOADS.page, on = () => mine === LOADS.page;
  const parts = (location.hash || "#/home").slice(2).split("/");
  const tab = parts[0] || "home";
  // Which page this is, before any early return (Help, History, a reset link): data pages may use
  // more of a wide screen, the rest keep the reading width (style.css).
  document.body.dataset.page = tab;
  S.viewTarget = null;
  // People, Categories and Backups now live under Settings: old addresses still work.
  const moved = { people: "people", categories: "categories", backup: "backups", backups: "backups" };
  if (moved[tab]) { location.replace("#/settings/" + moved[tab]); return; }
  qa("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === tab));
  if (tab === "reset") { renderReset(parts.slice(1).join("/")); return; }
  try {
    // Leaving a shared account: back to this environment's own lists.
    if (S.shareCtx && !(tab === "accounts" && String(parts[1] || "").startsWith("s"))) {
      S.shareCtx = null; await loadBasics();
    }
    if (!S.meta || !S.me) await loadBasics();
    if (!on()) return;
    // Back on a page that shows what's in view: work in one of those again (not one a link opened).
    const listPage = ["home", "bills", "budget", "reports", "files", "tools", "quick"].includes(tab) || (tab === "accounts" && !parts[1]);
    if (listPage && S.navEnv) { S.navEnv = null; if (barEnvs().length && !barEnvs().includes(S.env)) await loadBasics(); }
    if (!on()) return;
    if (tab === "help") { renderHelp(parts[1]); return; }
    if (tab === "history") { await renderHistory(); return; }
    if (!S.env) { await renderPeople(true); return; }
    if (barShareOnly() && ["home", "accounts", "bills", "budget", "reports", "files"].includes(tab) && !String(parts[1] || "").startsWith("s")
      && !(tab === "accounts" && parts[1] && S.navEnv)) await renderSharedOnly(tab);
    else if (tab === "accounts" && String(parts[1] || "").startsWith("s")) await renderShared(+parts[1].slice(1));
    else if (tab === "accounts") await renderAccounts(parts[1] ? +parts[1] : null);
    else if (tab === "bills") {
      await renderBills(parts[1]);
      // "Open in Bills & Deposits" from a register entry: that scheduled item, opened.
      if (S.openBill) {
        const id = S.openBill; S.openBill = null;
        const b = ((await GET("/api/bills").catch(() => ({ bills: [] }))).bills || []).find(x => x.id == id);
        if (!on()) return;
        if (b) billOpen(b); else toast(tr("That scheduled item isn't here any more"), true);
      }
    }
    else if (tab === "budget") await renderBudget();
    else if (tab === "reports") { if (parts[1]) reportState.kind = parts[1]; await renderReports(); }
    else if (tab === "files") await renderFiles();
    else if (tab === "tools") await renderTools(parts[1], parts[2]);
    else if (tab === "settings") await renderSettings(parts[1]);
    else if (tab === "quick") await renderQuick();
    else await renderHome();
    if (!on()) return;   // (another page was asked for meanwhile: the rest is its business)
    document.body.classList.toggle("on-quick", tab === "quick");
    // This session's memory of where each tab was left (reports: kept by renderReports).
    if (tab !== "reports") navRecord(tab, tab === "accounts" && !/^\d+$/.test(parts[1] || "") ? "" : parts[1]);
    refreshUndo();
    // Something in another of my environments (all-environments views): open it there.
    wireGoEnv();
    helpLinkInTitle(tab);
    maybeStartTour(tab);
    fitScopeNotes();
    setTimeout(layoutHeader, 60);  // (translated tab names can change what fits)
    if (tab !== "home") refreshBackupState();
    if (tab !== "settings") updateBanner();
    if (S.stale && !q("#staleNote")) view().insertAdjacentHTML("afterbegin", `<div class="notice" id="staleNote">${esc(STALE_MSG)}</div>`);
    if (S.pageOld && !q("#reloadNote")) {
      view().insertAdjacentHTML("afterbegin", `<div class="notice" id="reloadNote" style="display:flex;align-items:center;gap:10px">
        <span style="flex:1">MoneyThistle was updated while this page was open. Reload it to use the new version.</span>
        <button class="small primary" id="reloadNow">Reload</button></div>`);
      q("#reloadNow").onclick = () => location.reload();   // (no inline handlers: the page's security policy allows only its own scripts)
    }
  } catch (e) {
    if (!on()) return;
    if (e instanceof NeedSignIn) {
      // Signed out: the language last used on this device, or this browser's.
      S.me = null; try { await setLang(localStorage.getItem("hl-lang") || ""); } catch (x) { }
      renderSignIn(e.message === "setup"); return;
    }
    const msg = e.message === "Not found" || S.stale ? STALE_MSG : e.message;
    view().innerHTML = `<div class="notice err">${esc(msg)}</div>`;
  }
}
// ---------- unsaved settings ----------
// A settings card with its own Save button carries data-guard="<that button>". Changing
// something in it marks it unsaved until that button is clicked; leaving the page then asks
// to save, not save, or keep editing (and reloading or closing the tab gets the browser's
// own warning).
const UNSAVED = new Set();
const markUnsaved = e => {
  if (!e.isTrusted || !e.target.closest) return;
  const c = e.target.closest("[data-guard]");
  if (c && c.closest("#view")) UNSAVED.add(c.dataset.guard);
};
// (a colour swatch is a button: picking one is a change too)
document.addEventListener("click", e => { if (e.target.closest && e.target.closest(".swatch")) markUnsaved(e); }, true);
document.addEventListener("input", markUnsaved, true);
document.addEventListener("change", markUnsaved, true);
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("button");
  if (b) for (const sel of [...UNSAVED]) if (b.matches(sel)) {
    UNSAVED.delete(sel);
    // (a save that was refused, with its error showing, still counts as unsaved)
    const t = document.getElementById("toast");
    t.className = "";
    setTimeout(() => { if (t.className.includes("err") && document.querySelector(sel)) UNSAVED.add(sel); }, 900);
  }
}, true);
document.addEventListener("submit", e => {
  for (const sel of [...UNSAVED]) if (e.target.querySelector(sel)) UNSAVED.delete(sel);
}, true);
window.addEventListener("beforeunload", e => { if (UNSAVED.size || entryDirty()) { e.preventDefault(); e.returnValue = ""; } });
// Saving on the way out: each unsaved card's Save button, then a moment for the answers; a
// save that failed (its error shows) keeps the page open.
async function saveUnsaved() {
  const sels = [...UNSAVED], t = document.getElementById("toast");
  t.className = "";
  for (const sel of sels) { const b = q(sel); if (b) b.click(); }
  await new Promise(r => setTimeout(r, 900));
  if (t.className.includes("err")) { sels.forEach(x => UNSAVED.add(x)); return false; }
  return true;
}
let shownHash = location.hash, routeBusy = false;
window.addEventListener("hashchange", async () => {
  if (routeBusy) return;
  // A dialog belongs to the page that opened it: going elsewhere (a tab, Back, a link) closes
  // it first: straight away when nothing in it changed, otherwise after asking once, here.
  const dlg = document.getElementById("dlg");
  if (dlg && dlg.open) {
    const to = location.hash;
    if (dlg._dirty && dlg._dirty()) {
      history.replaceState(null, "", shownHash || "#/");   // stay here while asking
      routeBusy = true;
      const pick = await askSaveChanges();
      if (pick === "save") {
        q("#dlgFoot button.primary").click();
        // Saved: the dialog closes; a problem shows in it and it stays (and so does the page).
        const t0 = Date.now();
        while (dlg.open && q("#dlgErr").hidden && Date.now() - t0 < 20000) await new Promise(r => setTimeout(r, 100));
      } else if (pick === "discard") dlg.close();
      routeBusy = false;
      if (dlg.open) return;
      location.hash = to;
      return;
    }
    dlg.close();
  }
  if (entryDirty()) {   // (an entry in progress: warned that it won't be saved, then it's cleared)
    const to = location.hash;
    history.replaceState(null, "", shownHash || "#/");   // stay here while asking (no hashchange)
    routeBusy = true;
    const go = await entryLeave();
    routeBusy = false;
    if (go) location.hash = to;
    return;
  }
  if (UNSAVED.size) {
    const to = location.hash;
    history.replaceState(null, "", shownHash || "#/");   // stay here while asking (no hashchange)
    routeBusy = true;
    const sec = location.hash.startsWith("#/settings") || (shownHash || "").startsWith("#/settings")
      ? (settingsTabs().find(([k]) => k === S.settingsSub) || [])[1] : "";
    const pick = await askSaveChanges(sec ? tr(`You have unsaved changes in ${tr(sec)}. Save them before leaving?`)
      : "You changed settings here without saving. Save them before leaving?");
    routeBusy = false;
    if (pick === "keep") return;
    if (pick === "save" && !(await saveUnsaved())) return;
    UNSAVED.clear();
    if (S.ui) applyTheme(S.ui);          // (a look tried but not kept goes back)
    location.hash = to;
    return;
  }
  shownHash = location.hash;
  render();
});
// The header: what fits, measured from the real widths (the tabs' names change with the
// language). Stages: one row; no coffee cup; tabs on a row of their own; the Menu button.
let headerWidth = 0;   // (the document's width when it last ran, whoever asked)
function layoutHeader() {
  headerWidth = document.documentElement.clientWidth;
  fitReportTabs();
  fitScopeNotes();
  layoutBillGroups();
  const top = q("header.top"); if (!top) return;
  const tabs = q("nav.tabs", top), brand = q(".brand", top), env = q("#envbar"), right = q("#backupState");
  if (!tabs || !brand || !env) return;
  top.classList.remove("nocoffee", "tworow", "menu");
  const cs = getComputedStyle(top);
  const W = top.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const kids = [...tabs.children].filter(k => k.tagName === "A");   // (the tabs; the menu's own actions aren't one)
  const wTabs = kids.reduce((n, a) => n + a.getBoundingClientRect().width, 0) + 2 * Math.max(0, kids.length - 1);
  const wBrand = brand.getBoundingClientRect().width, wEnv = env.scrollWidth, wRight = right ? right.getBoundingClientRect().width + 8 : 0;
  const cup = q(".coffee", env), wCup = cup ? cup.getBoundingClientRect().width + 8 : 0;
  const gap = parseFloat(cs.columnGap) || 24, room = 16;
  const one = wBrand + wTabs + wEnv + wRight + gap * 3 + room;
  let cls = [];
  if (one > W) cls = one - wCup <= W ? ["nocoffee"]
    : (wTabs + 4 <= W && wBrand + wEnv - wCup + wRight + 3 * 12 + room <= W ? ["nocoffee", "tworow"] : ["nocoffee", "menu"]);
  top.classList.add(...cls);
  if (!cls.includes("menu")) top.classList.remove("open");
}
// Only a new width can change what fits. A phone's toolbar coming back on an upward scroll resizes the
// height alone, and laying the header out again then would lose the place scrolled to.
let headerFrame = 0;
window.addEventListener("resize", () => {
  if (document.documentElement.clientWidth === headerWidth) return;
  cancelAnimationFrame(headerFrame); headerFrame = requestAnimationFrame(layoutHeader);
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(layoutHeader);
// Narrow screens: the tabs fold into a Menu button; picking a tab closes it again.
(function () {
  const top = q("header.top"), btn = q("#menuBtn");
  const set = open => { top.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); };
  btn.onclick = e => { e.stopPropagation(); set(!top.classList.contains("open")); };
  // (a click anywhere off the open menu, or Escape, closes it)
  document.addEventListener("click", e => { if (top.classList.contains("open") && !e.target.closest("nav.tabs, #menuBtn")) set(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && top.classList.contains("open")) { set(false); btn.focus(); } });
  qa("#tabs a").forEach(a => a.addEventListener("click", () => set(false)));
  window.addEventListener("hashchange", () => set(false));
  // The logo goes Home; already there, it closes the menu and refreshes the page.
  q("#brandHome").addEventListener("click", e => {
    set(false);
    if (location.hash === "#/") { e.preventDefault(); render(); }
  });
})();

// ---------- CHANGE HISTORY ----------
// Who added, changed or deleted what, when and where; entries and scheduled items can be
// undone (by someone who may change that environment).
const HIST_FIELDS = {
  sale: [["date", "Date", v => niceDate(v)], ["price", "Sale price", v => fmt(v, true)]],
  transaction: [["date", "Date", v => niceDate(v)], ["payee", "Payee"], ["amount", "Amount", v => fmt(v, true)], ["_category", "Category"],
    ["_account", "Account"], ["memo", "Memo"], ["number", "Number"], ["status", "Status", v => ({ C: "cleared", R: "reconciled" }[v] || "not cleared")]],
  bill: [["payee", "Payee"], ["amount", "Amount", v => fmt(v, true)], ["frequency", "How often"], ["next_date", "Next", v => niceDate(v)],
    ["_account", "Account"], ["_to_account", "To"], ["_category", "Category"], ["active", "Active", v => v ? "yes" : "no"]],
  account: [["name", "Name"], ["type", "Type"], ["opening_balance", "Opening balance", v => fmt(v, true)], ["closed", "Closed", v => v ? "yes" : "no"]],
  category: [["name", "Name"], ["kind", "Kind"], ["tax_related", "Tax related", v => v ? "yes" : "no"]],
};
function historyDiff(c) {
  const f = HIST_FIELDS[c.kind];
  if (!f || c.action !== "change" && c.action !== "undo" || !c.before || !c.after) return "";
  const show = (fn, v) => v == null || v === "" ? "—" : esc(fn ? fn(v) : String(v));
  const diffs = f.filter(([k]) => String(c.before[k] ?? "") !== String(c.after[k] ?? ""))
    .map(([k, label, fn]) => `<li>${label}: <s>${show(fn, c.before[k])}</s> → <b>${show(fn, c.after[k])}</b></li>`);
  return diffs.length ? `<ul class="histdiff">${diffs.join("")}</ul>` : "";
}
function historyOps(ops) {
  return ops.map(o => `<div class="histop ${o.undone ? "undone" : ""}">
      <div class="histhead"><span class="small muted">${esc(niceTime(o.at))}</span>
        <b>${esc(o.user)}</b>${reportScopeAll() || (S.me.envs || []).length > 1 ? ` <span class="pill plain">${esc(o.env_name)}</span>` : ""}
        ${o.undone ? '<span class="pill">undone</span>' : ""}
        <span style="flex:1"></span>${o.can_undo ? `<button class="small" data-undo="${esc(o.op)}" title="Put back how it was before this">Undo</button>` : ""}</div>
      ${o.changes.slice(0, 12).map(c => `<div class="histline k-${c.action}">${esc(c.summary)}${historyDiff(c)}</div>`).join("")}
      ${o.changes.length > 12 ? `<div class="small muted">and ${o.changes.length - 12} more</div>` : ""}</div>`).join("")
    || `<div class="empty">No changes recorded yet.</div>`;
}
function wireUndo(again) {
  qa("[data-undo]").forEach(b => b.onclick = async () => {
    if (!(await confirmBox("Undo this? Added entries are removed, changed ones go back to how they were, deleted ones come back."))) return;
    try { const r = await api("POST", "/api/history/undo", { op: b.dataset.undo }); toast(`Undone (${r.undone} change${r.undone === 1 ? "" : "s"})`); await loadBasics(); again(); }
    catch (e) { toast(e.message, true); }
  });
}
const histView = { env: "all", user: "", q: "", offset: 0 };
async function renderHistory() {
  const on = drawing("history");
  qa("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === "people"));
  const envs = S.me.envs || [];
  const people = await GET("/api/people").catch(() => []);
  const qs = new URLSearchParams({ env: histView.env, offset: histView.offset });
  if (histView.user) qs.set("user", histView.user);
  if (histView.q) qs.set("q", histView.q);
  const data = await GET("/api/history?" + qs);
  if (!on()) return;
  view().innerHTML = `<div class="pagehead"><h1>Change history</h1></div>
    <p class="small muted" style="margin-top:-6px">Every entry, scheduled item, account, category and budget amount added, changed or deleted in your
      environments, with who did it and when (kept for a year, and in backups). Entries and scheduled items can be undone.</p>
    <div class="toolbar"><select id="hEnv"><option value="all">All my environments</option>${envs.map(e => `<option value="${e.id}" ${histView.env == e.id ? "selected" : ""}>${esc(e.name)}</option>`).join("")}</select>
      <select id="hUser"><option value="">Everyone</option>${people.map(p => `<option value="${p.id}" ${histView.user == p.id ? "selected" : ""}>${esc(p.display_name || p.username)}</option>`).join("")}</select>
      ${clearFiltersButton("hClear", !!(histView.q || histView.user || histView.env !== "all"))}<input id="hQ" type="search" placeholder="Search (payee, account…)" value="${esc(histView.q)}" style="flex:1;min-width:180px;max-width:360px"></div>
    <div class="card">${historyOps(data.ops)}</div>
    <div class="toolbar">${histView.offset ? `<button id="hNewer">◀ Newer</button>` : ""}${data.more ? `<button id="hOlder">Older ▶</button>` : ""}</div>`;
  const again = () => renderHistory();
  q("#hEnv").onchange = e => { histView.env = e.target.value; histView.offset = 0; again(); };
  q("#hUser").onchange = e => { histView.user = e.target.value; histView.offset = 0; again(); };
  q("#hQ").onkeydown = e => { if (e.key === "Enter") { histView.q = e.target.value.trim(); histView.offset = 0; again(); } };
  wireClearFilters(q("#hQ"), q("#hClear"), () => !!(q("#hQ").value.trim() || histView.q || histView.user || histView.env !== "all"),
    () => { Object.assign(histView, { env: "all", user: "", q: "", offset: 0 }); again(); });
  if (q("#hOlder")) q("#hOlder").onclick = () => { histView.offset += 50; again(); };
  if (q("#hNewer")) q("#hNewer").onclick = () => { histView.offset = Math.max(0, histView.offset - 50); again(); };
  wireUndo(again);
}
async function entryHistoryDialog(kind, id, done) {
  const ops = await GET(`/api/history/${kind}/${id}`);
  const p = dialog(kind === "bill" ? "History of this scheduled item" : "History of this entry",
    `<div class="histbox">${historyOps(ops)}</div><p class="small muted">Oldest first. <a href="#/history">All changes</a></p>`, [{ label: "Close" }]);
  wireUndo(() => { document.getElementById("dlg").close(); if (done) done(); });
  return p;
}

// ---------- HELP ----------
// Guides, questions and answers, and what words mean (content in help.js), with a
// search box. #/help/<guide> opens one guide; each page's title has a "?" to its guide.
const HELP_FOR_TAB = { home: "start", accounts: "register", bills: "bills", budget: "budget", reports: "reports",
  categories: "taxes", backup: "backups", settings: "settings", people: "people", quick: "quick", history: "history", files: "receipts" };
// "Settings › Backups", "Reports", "Change history"...: what a Help guide's "Go to" link names.
function placeName(where) {
  const [tab, sub] = where.split("/");
  if (tab === "settings" && sub) {
    const t = [["look", "Look"], ["notifications", "Notifications"], ["people", "People & access"], ["categories", "Categories"],
      ["backups", "Backups"], ["data", "Your data"], ["computer", "This computer"]].find(([k]) => k === sub);
    return "Settings › " + (t ? t[1] : sub);
  }
  if (tab === "history") return "Change history";
  const a = q(`#tabs a[data-tab="${tab}"]`);
  return a ? a.textContent : tab;
}
// A website as a link: one kept without https:// (an older version, an import) still works;
// anything that isn't a web address gives nothing.
function webUrl(w) {
  w = String(w || "").trim();
  if (/^https?:\/\/\S+$/i.test(w)) return w;
  return /^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(w) ? "https://" + w : "";
}
// One "?" for the pair Balance and Cleared (they only make sense together): to their guide.
const BAL_HELP = `<a class="helplink noprint" href="#/help/balances" translate="no" title="Balance and Cleared" aria-label="Balance and Cleared">?</a>`;
function helpLinkInTitle(tab) {
  let id = HELP_FOR_TAB[tab];
  if (tab === "reports" && reportState.kind === "tax") id = "taxes";
  if (tab === "settings") id = SETTINGS_HELP[S.settingsSub] || "settings";
  const h = q("#view h1");
  if (!id || !h || q(".helplink", h) || typeof HELP === "undefined") return;
  const g = HELP.guides.find(x => x.id === id);
  h.insertAdjacentHTML("beforeend", ` <a class="helplink noprint" href="#/help/${id}" translate="no" title="${esc(tr("Help") + ": " + (g ? g.title : ""))}" aria-label="${esc(tr("Help") + ": " + (g ? g.title : ""))}">?</a>`);
}
function renderHelp(open) {
  qa("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === "help"));
  const guides = HELP.guides;
  view().innerHTML = `<h1>Help</h1>
    <div class="toolbar">${clearFiltersButton("helpClear", false)}<input type="search" id="helpQ" placeholder="Search help (e.g. statement, HSA, backup)" aria-label="Search help" style="flex:1;min-width:220px;max-width:460px">
      <button class="primary" id="helpTour">Take the tour</button></div>
    <div class="helpgrid">
      <nav class="card helpnav" aria-label="Guides"><h2>Guides</h2>${guides.map(g => `<a href="#/help/${g.id}" data-hid="${g.id}"${HELP.translated ? ' translate="no"' : ""}>${esc(g.title)}</a>`).join("")}
        <h2 style="margin-top:12px">More</h2><a href="#/help/faq" data-hid="faq">Questions and answers</a><a href="#/help/terms" data-hid="terms">What words mean</a></nav>
      <div id="helpBody"></div></div>`;
  const body = q("#helpBody");
  // Help already in the chosen language isn't looked up again piece by piece.
  const done = HELP.translated ? ' translate="no"' : "";
  const guideHtml = g => `<section class="card helpsec" id="help-${g.id}"><h2${done}>${esc(g.title)}</h2><div${done}>${g.body}</div>
      ${g.tab && g.tab !== "quick" ? `<p class="small"><a href="#/${g.tab}">Go to ${esc(placeName(g.tab))} →</a></p>` : ""}</section>`;
  const faqHtml = list => `<section class="card helpsec" id="help-faq"><h2>Questions and answers</h2>${list.map(f => `<details class="faq"><summary${done}>${esc(f.q)}</summary><div${done}>${f.a}</div></details>`).join("") || `<p class="muted">No questions match.</p>`}</section>`;
  const termsHtml = list => `<section class="card helpsec" id="help-terms"><h2>What words mean</h2><dl class="terms"${done}>${list.map(t => `<dt>${esc(t.term)}</dt><dd>${esc(t.def)}</dd>`).join("") || `<p class="muted">No words match.</p>`}</dl></section>`;
  const text = html => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").toLowerCase();
  const show = () => {
    const f = q("#helpQ").value.trim().toLowerCase();
    q("#helpClear").hidden = !f;
    qa("[data-hid]").forEach(a => a.classList.toggle("on", !f && a.dataset.hid === (open || "start")));
    if (f) {
      // Searching: every guide, question and word containing the text.
      const g = guides.filter(x => text(x.title + " " + x.body).includes(f));
      const fq = HELP.faq.filter(x => text(x.q + " " + x.a).includes(f));
      const t = HELP.terms.filter(x => (x.term + " " + x.def).toLowerCase().includes(f));
      body.innerHTML = (g.length + fq.length + t.length)
        ? g.map(guideHtml).join("") + (fq.length ? faqHtml(fq) : "") + (t.length ? termsHtml(t) : "")
        : `<div class="card empty">Nothing in the help mentions "${esc(f)}". Try another word.</div>`;
      if (fq.length) qa("details.faq", body).forEach(d => { d.open = true; });
      return;
    }
    if (open === "faq") body.innerHTML = faqHtml(HELP.faq);
    else if (open === "terms") body.innerHTML = termsHtml(HELP.terms);
    else body.innerHTML = guideHtml(guides.find(x => x.id === open) || guides[0]);
  };
  q("#helpQ").addEventListener("input", show);
  wireClearFilters(q("#helpQ"), q("#helpClear"), () => !!q("#helpQ").value.trim(), () => { q("#helpQ").value = ""; show(); q("#helpQ").focus(); });
  q("#helpTour").onclick = () => startTour(true);
  show();
  window.scrollTo(0, 0);
}

// ---------- FIRST-RUN TOUR ----------
// A short look around, shown once to each person after they sign in (skip any time;
// replay from Help). Each step points at part of the page; on a phone the menu opens
// so the tabs can be pointed at.
const TOUR = [
  { go: "#/", title: "Welcome to MoneyThistle", text: "A quick look around: about a minute. Skip any time; you can take the tour again from Help." },
  { go: "#/accounts", sel: '#tabs a[data-tab="accounts"]', title: "Accounts", text: "Your checking, savings, cards, loans and investments, each with its register. New entries are typed in the bar at the bottom of a register; you can also import a bank file or record a whole paystub." },
  { go: "#/bills", sel: '#tabs a[data-tab="bills"]', title: "Bills & Deposits", text: "Everything that repeats: bills, paychecks, transfers, card and loan payments. Mark the automatic ones (⟳) and MoneyThistle can record them for you." },
  { go: "#/budget", sel: '#tabs a[data-tab="budget"]', title: "Budget", text: "Plan the month by category, or simply by your scheduled items, and see how it's going." },
  { go: "#/reports", sel: '#tabs a[data-tab="reports"]', title: "Reports", text: "Where the money goes and comes from, net worth, a forecast of your balances, and the year-end tax report." },
  { go: "#/files", sel: '#tabs a[data-tab="files"]', title: "Files", text: "Receipts and papers you keep with entries and accounts, with notes and keywords: search them by account, words or time." },
  { go: "#/tools", sel: '#tabs a[data-tab="tools"]', title: "Tools", text: "Standalone tools you pick up now and then. The Promotional Balances Tracker counts each promotional card balance down to its end date and says what to pay each month to clear it in time." },
  { sel: "#envbar", title: "Which environment", text: "Switch between the sets of accounts you're a member of here." },
  { go: "#/settings", sel: '#tabs a[data-tab="settings"]', title: "Settings", text: "The look, notifications, people and sharing, categories, backups to Nextcloud, moving in from another program, and (for administrators) how MoneyThistle starts on this computer. Each has its own tab inside Settings." },
  { sel: "#quickFab", title: "Quick add", text: "On a phone, this + button enters a transaction in a few taps." },
  { go: "#/help", sel: '#tabs a[data-tab="help"]', title: "Help", text: "Guides, questions and answers, and what words mean. Every page's title has a ? that opens its guide. Keep MoneyThistle on your home network or Tailscale, never the open internet." },
];
let tourShown = false;
function maybeStartTour(tab) {
  // (a language chosen on the tour's first card: the page started again in it, and so does the tour)
  let again = false;
  try { again = sessionStorage.getItem("hl-tour-again") === "1"; sessionStorage.removeItem("hl-tour-again"); } catch (e) { }
  if (again && S.ui && !q(".tour")) { tourShown = true; setTimeout(() => startTour(true), 400); return; }
  if (tourShown || tab === "quick" || !S.ui || S.ui.tour_done || q(".tour") || document.getElementById("dlg").open) return;
  tourShown = true;
  setTimeout(() => startTour(false), 400);
}
function startTour(replay) {
  tourShown = true;
  if (q(".tour")) return;
  const top = q("header.top"), menuWasOpen = top.classList.contains("open");
  const narrow = getComputedStyle(q("#menuBtn")).display !== "none";
  if (narrow) top.classList.add("open");
  const wrap = document.createElement("div");
  wrap.className = "tour";
  wrap.innerHTML = `<div class="tour-spot" hidden></div><div class="tour-box" role="dialog" aria-modal="true" aria-labelledby="tourTitle" tabindex="-1"></div>`;
  document.body.appendChild(wrap);
  const spot = q(".tour-spot", wrap), box = q(".tour-box", wrap);
  const steps = TOUR.filter(s => !s.sel || (() => { const e = q(s.sel); return e && e.getClientRects().length; })());
  // Each step opens the page it describes (from first sign-in and from Help alike); the end
  // comes back to where the tour started.
  const startHash = location.hash || "#/";
  let i = 0;
  const finish = async () => {
    removeEventListener("resize", onResize); document.removeEventListener("keydown", keys, true);
    wrap.remove();
    if ((location.hash || "#/") !== startHash) location.hash = startHash;
    if (narrow && !menuWasOpen) top.classList.remove("open");
    if (!S.ui || !S.ui.tour_done) {
      try { setUi(myId(), await api("PUT", "/api/settings", { tour_done: true })); } catch (e) { /* asked again next time */ }
    }
  };
  // A short screen (a phone on its side): a step about a page leaves the phone menu closed and
  // points at the Menu button instead, and the box docks in a corner away from what it points
  // at, its height capped (the text scrolls inside), so the page it describes stays in view.
  const short = () => innerHeight < 520;
  const viaMenu = s => narrow && short() && s.go && s.sel && s.sel.startsWith("#tabs");
  const setMenu = () => { if (narrow) top.classList.toggle("open", !short()); };
  const onResize = () => { setMenu(steps[i]); place(); };
  function place() {
    const s = steps[i], el = s.sel ? q(viaMenu(s) ? "#menuBtn" : s.sel) : null;
    const r = el ? el.getBoundingClientRect() : null;
    box.style.maxHeight = short() ? innerHeight - 24 + "px" : "";
    box.classList.toggle("dock", short()); wrap.classList.toggle("short", short());
    if (r && r.width && short()) {
      spot.hidden = false;
      Object.assign(spot.style, { left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
      const w = Math.min(360, Math.max(260, innerWidth * 0.42), innerWidth - 24);
      box.style.width = w + "px";
      box.classList.remove("center");
      const h = box.offsetHeight;
      const corners = [[innerWidth - w - 12, innerHeight - h - 12], [12, innerHeight - h - 12], [innerWidth - w - 12, 12], [12, 12]];
      const clear = ([x, y]) => x + w < r.left - 8 || x > r.right + 8 || y + h < r.top - 8 || y > r.bottom + 8;
      const [x, y] = corners.find(clear) || corners[0];
      Object.assign(box.style, { left: x + "px", top: Math.max(12, y) + "px" });
    } else if (r && r.width) {
      spot.hidden = false;
      Object.assign(spot.style, { left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
      const w = Math.min(360, innerWidth - 24);
      box.style.width = w + "px";
      box.style.left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 12)) + "px";
      const below = r.bottom + 14, h = box.offsetHeight || 170;
      box.style.top = (below + h < innerHeight - 8 ? below : Math.max(12, r.top - h - 14)) + "px";
      box.classList.remove("center");
    } else {
      spot.hidden = true;
      box.style.width = Math.min(420, innerWidth - 24) + "px";
      box.style.left = (innerWidth - Math.min(420, innerWidth - 24)) / 2 + "px";
      box.style.top = (short() ? Math.max(12, (innerHeight - box.offsetHeight) / 2) : Math.max(24, innerHeight / 2 - 120)) + "px";
      box.classList.add("center");
    }
  }
  function draw() {
    const s = steps[i], last = i === steps.length - 1;
    box.innerHTML = `<div class="tour-step small muted">${i + 1} of ${steps.length}</div>
      <h2 id="tourTitle">${esc(s.title)}</h2><p>${esc(s.text)}</p>
      ${i === 0 ? `<div class="tourlang"><select id="tourLang" aria-label="Language" translate="no">${LANGS.map(([k, n]) =>
        `<option value="${k}" ${k === LANG ? "selected" : ""}>${n}</option>`).join("")}</select></div>` : ""}
      <div class="tour-btns"><button type="button" class="link" data-t="skip">${last ? "" : "Skip the tour"}</button>
        <span style="flex:1"></span>${i ? `<button type="button" data-t="back">Back</button>` : ""}
        <button type="button" class="primary" data-t="next">${last ? "Done" : i ? "Next" : "Show me around"}</button></div>`;
    q('[data-t="skip"]', box).hidden = last;
    // The language, before the tour starts (already the one this browser asked for): kept as
    // your language, like Settings → Look, and the tour starts again in it.
    if (q("#tourLang", box)) q("#tourLang", box).onchange = async e => {
      const v = e.target.value;
      try { setUi(myId(), await api("PUT", "/api/settings", { lang: v })); } catch (err) { toast(err.message, true); return; }
      try { localStorage.setItem("hl-lang", v); sessionStorage.setItem("hl-tour-again", "1"); } catch (x) { }
      location.reload();
    };
    qa("[data-t]", box).forEach(b => b.onclick = () => {
      const t = b.dataset.t;
      if (t === "skip" || (t === "next" && last)) return finish();
      i += t === "next" ? 1 : -1; draw();
    });
    setMenu(s);
    place();
    if (s.go && (location.hash || "#/") !== s.go) {
      location.hash = s.go;
      setTimeout(() => { setMenu(s); place(); }, 400);   // (a new page closes the phone menu)
    }
    q('[data-t="next"]', box).focus();
  }
  function keys(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(); }
    else if (e.key === "ArrowRight" && i < steps.length - 1) { i++; draw(); }
    else if (e.key === "ArrowLeft" && i > 0) { i--; draw(); }
  }
  addEventListener("resize", onResize);
  document.addEventListener("keydown", keys, true);
  draw();
}

// ---------- type-to-filter lists ----------
// Long drop-down lists (categories, or anything over 15 choices) get a box you type
// into: the list narrows to the choices containing what you typed ("health" shows
// Healthcare and its subcategories, and Insurance : Health). The real <select> stays
// in the page, hidden, so forms and code read and set it as before.
const PICK_MIN = 15;
function pickWanted(sel) {
  return !sel._pick && !sel.multiple && !sel.dataset.native && !sel.closest(".envbar") &&
    (sel.querySelector("optgroup") || sel.options.length > PICK_MIN);
}
function enhanceSelect(sel) {
  const wrap = document.createElement("span");
  wrap.className = "pick";
  const inp = document.createElement("input");
  inp.type = "text"; inp.autocomplete = "off"; inp.spellcheck = false;
  // Only the look-alike classes come along (size), so code finding the list by its
  // class still finds the list, not this box.
  inp.className = ["pick-input"].concat(Array.from(sel.classList).filter(c => ["small", "qbig", "num"].includes(c))).join(" ");
  inp.setAttribute("role", "combobox"); inp.setAttribute("aria-autocomplete", "list"); inp.setAttribute("aria-expanded", "false");
  const lab = sel.getAttribute("aria-label") || (sel.labels && sel.labels[0] && sel.labels[0].textContent.trim()) ||
    (sel.closest("div") && sel.closest("div").querySelector("label") && sel.closest("div").querySelector("label").textContent.trim()) || "";
  if (lab) inp.setAttribute("aria-label", lab);
  inp.title = "Type to narrow the list";
  // Same width as the list it replaces: a percentage stays one, a drawn width is kept.
  const cw = getComputedStyle(sel).width;
  if (/%$/.test(cw)) wrap.style.width = cw;
  else if (sel.offsetWidth) wrap.style.width = (sel.parentElement && sel.offsetWidth >= sel.parentElement.clientWidth - 4) ? "100%" : sel.offsetWidth + "px";
  for (const k of ["width", "maxWidth", "minWidth"]) if (sel.style[k]) wrap.style[k] = sel.style[k];
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(inp); wrap.appendChild(sel);
  sel.classList.add("pick-native");
  sel.tabIndex = -1;
  const list = document.createElement("div");
  list.className = "pick-list"; list.setAttribute("role", "listbox"); list.hidden = true;
  list.id = "pick-" + Math.random().toString(36).slice(2, 9);
  inp.setAttribute("aria-controls", list.id);

  // The choices, with each subcategory's main category (indented options follow theirs).
  const items = () => {
    const out = []; let top = "";
    Array.from(sel.options).forEach((o, i) => {
      const raw = o.textContent.replace(/\u00a0/g, " ");
      const sub = /^\s/.test(raw), name = raw.trim();
      if (!sub) top = name;
      const group = o.parentElement && o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : "";
      out.push({ i, o, name, sub, full: sub && !name.includes(" : ") ? `${top} : ${name}` : name, group });
    });
    return out;
  };
  const label = () => {
    const it = items()[sel.selectedIndex];
    if (!it) return "";
    if (it.o.value === "") { inp.placeholder = it.name; return ""; }
    return it.full;
  };
  const sync = () => {
    if (document.activeElement !== inp || list.hidden) inp.value = label();
    inp.disabled = sel.disabled;
    wrap.style.display = (sel.hidden || sel.style.display === "none") ? "none" : "";
  };
  let shown = [], hl = -1, typed = "";
  const mark = (text, f) => {
    if (!f) return esc(text);
    const k = text.toLowerCase().indexOf(f);
    return k < 0 ? esc(text) : esc(text.slice(0, k)) + "<mark>" + esc(text.slice(k, k + f.length)) + "</mark>" + esc(text.slice(k + f.length));
  };
  const render = () => {
    const f = typed.trim().toLowerCase();
    const all = items();
    if (f) {
      const rank = it => { const n = it.name.toLowerCase(), u = it.full.toLowerCase();
        return n.startsWith(f) || u.startsWith(f) ? 0 : new RegExp("(^|[\\s:/&(-])" + f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(u) ? 1 : 2; };
      shown = all.filter(it => it.o.value !== "" && it.full.toLowerCase().includes(f))
        .map(it => [rank(it), it]).sort((a, b) => a[0] - b[0] || a[1].i - b[1].i).map(x => x[1]);
    } else shown = all;
    if (hl >= shown.length || hl < 0) hl = f ? shown.findIndex(it => !it.o.disabled) : shown.findIndex(it => it.i === sel.selectedIndex);
    let lastGroup = null, h = "";
    shown.forEach((it, k) => {
      if (!f && it.group && it.group !== lastGroup) { h += `<div class="pick-group">${esc(it.group)}</div>`; lastGroup = it.group; }
      h += `<div class="pick-opt${!f && it.sub ? " sub" : ""}${k === hl ? " hl" : ""}${it.i === sel.selectedIndex ? " cur" : ""}${it.o.disabled ? " dis" : ""}" role="option" data-k="${k}" aria-selected="${k === hl}">${mark(f ? it.full : it.name, f)}</div>`;
    });
    list.innerHTML = h || `<div class="pick-empty">Nothing matches "${esc(typed)}"</div>`;
    const cur = list.querySelector(".hl");
    if (cur) cur.scrollIntoView({ block: "nearest" });
  };
  const place = () => {
    const r = inp.getBoundingClientRect();
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const up = below < 180 && above > below;
    const room = Math.max(120, Math.min(340, up ? above : below));
    list.style.left = Math.max(4, Math.min(r.left, innerWidth - Math.max(r.width, 240) - 4)) + "px";
    list.style.minWidth = r.width + "px";
    list.style.maxHeight = room + "px";
    list.style.top = up ? "" : (r.bottom + 2) + "px";
    list.style.bottom = up ? (innerHeight - r.top + 2) + "px" : "";
  };
  // Scrolling the page (or resizing) moves the list along; scrolling inside the list doesn't.
  const onMove = e => { if (!(e.target instanceof Node && list.contains(e.target))) place(); };
  const open = () => {
    if (!list.hidden || inp.disabled) return;
    (inp.closest("dialog") || document.body).appendChild(list);
    list.hidden = false; inp.setAttribute("aria-expanded", "true");
    typed = ""; hl = -1; render(); place();
    addEventListener("scroll", onMove, true); addEventListener("resize", onMove);
  };
  const close = () => {
    if (list.hidden) return;
    list.hidden = true; inp.setAttribute("aria-expanded", "false");
    removeEventListener("scroll", onMove, true); removeEventListener("resize", onMove);
    list.remove(); typed = ""; inp.value = label();
  };
  const choose = it => {
    if (!it || it.o.disabled) return;
    const before = sel.value;
    sel.selectedIndex = it.i;
    close();
    if (sel.value !== before) { sel.dispatchEvent(new Event("input", { bubbles: true })); sel.dispatchEvent(new Event("change", { bubbles: true })); }
  };
  inp.addEventListener("mousedown", () => { if (list.hidden) setTimeout(() => { open(); inp.select(); }, 0); });
  inp.addEventListener("focus", () => inp.select());
  inp.addEventListener("input", () => { open(); typed = inp.value; hl = -1; render(); });
  inp.addEventListener("keydown", e => {
    const step = d => { if (list.hidden) { open(); return; } let k = hl;
      do { k += d; } while (k >= 0 && k < shown.length && shown[k].o.disabled);
      if (k >= 0 && k < shown.length) { hl = k; render(); } };
    if (e.key === "ArrowDown") { e.preventDefault(); step(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); step(-1); }
    else if (e.key === "Enter") { if (!list.hidden) { e.preventDefault(); e.stopPropagation(); if (hl >= 0) choose(shown[hl]); else close(); } }
    else if (e.key === "Escape") { if (!list.hidden) { e.preventDefault(); e.stopPropagation(); close(); } }
    else if (e.key === "Tab") { if (!list.hidden && typed && hl >= 0) choose(shown[hl]); else close(); }
  });
  inp.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== inp) close(); }, 120));
  list.addEventListener("mousedown", e => {
    e.preventDefault();   // keep the typing box focused
    const row = e.target.closest(".pick-opt");
    if (row) choose(shown[+row.dataset.k]);
  });
  // Code that sets the list's value (a payee's usual category...) updates the box too.
  for (const prop of ["value", "selectedIndex"]) {
    const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    Object.defineProperty(sel, prop, { configurable: true, get() { return d.get.call(sel); }, set(v) { d.set.call(sel, v); sync(); } });
  }
  sel.focus = () => inp.focus();
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "style", "hidden"] });
  sel.addEventListener("change", sync);
  sel._pick = inp;
  sync();
}
function enhanceSelects(root) {
  if (root.tagName === "SELECT") { if (pickWanted(root)) enhanceSelect(root); return; }
  if (root.querySelectorAll) root.querySelectorAll("select").forEach(s => { if (pickWanted(s)) enhanceSelect(s); });
}
new MutationObserver(muts => {
  for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains("pick-list")) enhanceSelects(n);
}).observe(document.body, { childList: true, subtree: true });
// A label pointing at an enhanced list puts the cursor in its typing box.
document.addEventListener("click", e => {
  const l = e.target.closest && e.target.closest("label[for]");
  const s = l && document.getElementById(l.htmlFor);
  if (s && s._pick) { e.preventDefault(); s._pick.focus(); }
});
// The environments picker stays open while ticking, and closes with the first click
// anywhere else (or Esc).
document.addEventListener("click", e => {
  qa("details.envpick[open]").forEach(d => { if (!d.contains(e.target)) { d.open = false; S.envpickOpen = false; } });
}, true);
document.addEventListener("keydown", e => {
  if (e.key === "Escape") qa("details.envpick[open]").forEach(d => { d.open = false; d.querySelector("summary").focus(); });
});
// Its list opens toward the side with room: on a phone the button can sit at the left of a
// wrapped row, where a list anchored to its right edge would run off the screen.
document.addEventListener("toggle", e => {
  const d = e.target;
  if (!(d instanceof HTMLDetailsElement) || !d.classList.contains("envpick") || !d.open) return;
  const m = d.querySelector(".envpick-menu"); if (!m) return;
  m.style.left = m.style.right = "";
  const r = m.getBoundingClientRect();
  if (r.left < 8) Object.assign(m.style, { left: "0", right: "auto" });
  else if (r.right > innerWidth - 8) Object.assign(m.style, { left: "auto", right: "0" });
}, true);

render();
setInterval(() => refreshBackupState(), 60000);
