"""Bringing transactions in from files (no bank connection needed) and out again.

Reads CSV files (most banks offer a CSV download) and QIF files (the classic
money-program exchange format). Writes CSV.
"""

import csv
import datetime as dt
import io

from .store import ApiError, to_cents

DATE_FORMATS = ["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%d.%m.%Y", "%d/%m/%Y", "%Y/%m/%d",
                "%m-%d-%Y", "%b %d, %Y", "%d %b %Y"]


def parse_any_date(s, prefer_dmy=False):
    s = (s or "").strip().replace("'", "/")
    fmts = DATE_FORMATS
    if prefer_dmy:
        fmts = ["%d/%m/%Y", "%d.%m.%Y"] + fmts
    for f in fmts:
        try:
            return dt.datetime.strptime(s, f).date()
        except ValueError:
            pass
    # QIF short years like 1/31/26
    try:
        m, d, y = s.replace("-", "/").split("/")
        y = int(y.strip())
        y += 2000 if y < 70 else (1900 if y < 100 else 0)
        return dt.date(y, int(m), int(d))
    except Exception:
        raise ApiError(f"Can't read the date '{s}'")


def _pick(header, *names, taken=()):
    """The column whose heading is one of these names (exactly, then containing one). A name starting
    with "=" only ever matches exactly (finding 69: "valor" mustn't take a "Fecha valor" column). A
    column another field has already taken is never taken again."""
    low = [h.strip().lower() for h in header]
    for n in names:
        n = n.lstrip("=")
        for i, h in enumerate(low):
            if h == n and i not in taken:
                return i
    for n in names:
        if n.startswith("="):
            continue
        for i, h in enumerate(low):
            if n in h and i not in taken:
                return i
    return None


# The fields of a CSV import and the headings banks give them (finding 69: English, French, Spanish
# and Portuguese). Matched in this order, each column used once.
CSV_FIELDS = [
    ("date", "Date", ("date", "posted", "booking date", "transaction date",
                      "date opération", "date de l'opération", "date operation", "date comptable", "date valeur",
                      "fecha", "fecha operación", "fecha operacion", "fecha valor", "fecha contable",
                      "data", "data lançamento", "data lancamento", "data do movimento", "data movimento")),
    ("amount", "Amount", ("amount", "montant", "importe", "monto", "cantidad", "=valor", "montante", "quantia")),
    ("debit", "Debit (money out)", ("debit", "withdrawal", "payment", "débit", "cargo", "débito", "debito", "saída", "saida")),
    ("credit", "Credit (money in)", ("credit", "deposit", "crédit", "abono", "crédito", "credito", "entrada")),
    ("payee", "Payee or description", ("payee", "description", "name", "merchant",
                                       "libellé", "libelle", "bénéficiaire", "beneficiaire", "tiers",
                                       "concepto", "descripción", "descripcion", "beneficiario", "comercio",
                                       "descrição", "descricao", "histórico", "historico", "favorecido", "estabelecimento")),
    ("memo", "Memo", ("memo", "note", "notes", "reference",
                      "commentaire", "référence", "observaciones", "referencia", "nota",
                      "observação", "observacao", "referência")),
    ("category", "Category", ("category", "catégorie", "categorie", "categoría", "categoria")),
    ("number", "Number", ("number", "check", "check number", "=num", "numéro", "numero", "n° de chèque", "chèque",
                          "número", "cheque", "documento")),
]


def csv_rows(text):
    """A CSV file's heading row and data rows."""
    text = text.lstrip("ï»¿﻿")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    rows = [r for r in rows if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise ApiError("The file has no rows to import")
    return rows[0], rows[1:]


def csv_auto_map(header):
    """Each field's column from the headings alone ({field: column number or None})."""
    out, taken = {}, set()
    for key, _label, names in CSV_FIELDS:
        i = _pick(header, *names, taken=taken)
        out[key] = i
        if i is not None:
            taken.add(i)
    return out


def csv_header_key(header):
    """What identifies a set of headings, to remember a mapping for it (and for nothing else)."""
    return "\x1f".join(h.strip().lower() for h in header)


class NeedsMapping(ApiError):
    """The headings don't say clearly which column is which: the screens ask (finding 69)."""

    def __init__(self, header, guess):
        super().__init__("The CSV needs a 'Date' column and an 'Amount' column (or 'Debit'/'Credit')")
        self.header, self.guess = header, guess


def csv_mapping_problem(m, ncols):
    """Why a mapping can't be used, or None: a date, an amount (or debit/credit), each column once."""
    used = [i for i in m.values() if i is not None]
    if any(not isinstance(i, int) or not 0 <= i < ncols for i in used):
        raise ApiError("That column isn't in the file")
    if len(used) != len(set(used)):
        return "One column can't be used for two fields: choose a different column for one of them"
    if m.get("date") is None or (m.get("amount") is None and m.get("debit") is None and m.get("credit") is None):
        return "Choose the Date column, and the Amount column (or Debit and Credit)"
    return None


def csv_mapping_clean(mapping):
    """A mapping as the screens send it, as parse_csv uses it: every field, a column number or None."""
    m = {k: (int(v) if v not in (None, "") else None) for k, v in mapping.items() if k in dict((f[0], 1) for f in CSV_FIELDS)}
    for k, _l, _n in CSV_FIELDS:
        m.setdefault(k, None)
    return m


def parse_csv(text, mapping=None):
    """A CSV file's entries. `mapping` ({field: column}) says which column is which; without one the
    headings decide (csv_auto_map), and when they can't, NeedsMapping says so."""
    header, data = csv_rows(text)
    if mapping is None:
        m = csv_auto_map(header)
        if csv_mapping_problem(m, len(header)):
            raise NeedsMapping(header, m)
    else:
        m = csv_mapping_clean(mapping)
        problem = csv_mapping_problem(m, len(header))
        if problem:
            raise ApiError(problem)
    di, pi, ai, debit, credit, mi, ci, ni = (m[k] for k in ("date", "payee", "amount", "debit", "credit", "memo", "category", "number"))
    out = []
    for r in data:
        def col(i):
            return r[i].strip() if i is not None and i < len(r) else ""
        if ai is not None and col(ai):
            amount = to_cents(col(ai), strict=False)
        else:
            amount = to_cents(col(credit) or 0, strict=False) - abs(to_cents(col(debit) or 0, strict=False))
        out.append({"date": parse_any_date(col(di)).isoformat(), "payee": col(pi), "amount": amount,
                    "memo": col(mi), "category": col(ci), "number": col(ni)})
    return out


# ----- QIF split lines (shared by the register import and the move-in, migrate.parse_qif_all) -----
def qif_add(rec, code, val):
    """One line of a QIF entry into its record: S (a split's category, or [account] for a transfer),
    E (its memo) and $ (its amount) collect in order, kept aligned with their S; other codes as is."""
    if code in ("S", "E", "$"):
        rec.setdefault(code, [])
        if code == "S":
            rec["S"].append(val)
            rec.setdefault("E", []), rec.setdefault("$", [])
        elif code == "E":
            rec["E"] += [""] * (len(rec.get("S", [])) - 1 - len(rec["E"]))
            rec["E"].append(val)
        else:
            rec["$"] += [""] * (len(rec.get("S", [])) - 1 - len(rec["$"]))
            rec["$"].append(val)
    else:
        rec[code] = val


def qif_splits(rec):
    """A QIF entry's split lines as (splits, single): splits when it has two or more parts with an
    amount ([{category, transfer_to, memo, amount}]), else None; single: the one part when it has
    exactly one (it says the entry's category or transfer)."""
    if not rec.get("S"):
        return None, None
    splits = []
    for i, sc in enumerate(rec["S"]):
        sc = sc.strip()
        st = sc[1:-1].strip() if sc.startswith("[") and sc.endswith("]") else None
        amt = to_cents(rec["$"][i], strict=False) if i < len(rec.get("$", [])) else 0
        if amt:
            splits.append({"category": None if st is not None else (sc.split("/")[0] or None),
                           "transfer_to": st, "memo": rec["E"][i] if i < len(rec.get("E", [])) else "",
                           "amount": amt})
    if len(splits) <= 1:
        return None, (splits[0] if splits else None)
    return splits, None


def parse_qif(text):
    out, cur, rec = [], {}, {}

    def finish():
        # Split lines (finding 68), read by the code the move-in uses: kept when there are two or more
        # and they add up to the entry; otherwise the entry stays in its one category, as before.
        try:
            splits, _one = qif_splits(rec)
        except ApiError:   # (a split amount that can't be read: the entry as before, never a failed import)
            splits = None
        if splits and "amount" in cur and sum(s["amount"] for s in splits) == cur["amount"]:
            cur["splits"] = splits
        if "date" in cur and "amount" in cur:
            out.append(cur)
    for line in text.splitlines():
        if not line:
            continue
        code, val = line[0], line[1:].strip()
        if code == "!":
            continue
        if code == "^":
            finish()
            cur, rec = {}, {}
            continue
        if code in ("S", "E", "$"):
            qif_add(rec, code, val)
        elif code == "D":
            cur["date"] = parse_any_date(val).isoformat()
        elif code in ("T", "U"):
            cur["amount"] = to_cents(val, strict=False)
        elif code == "P":
            cur["payee"] = val
        elif code == "M":
            cur["memo"] = val
        elif code == "N":
            cur["number"] = val
        elif code == "L":
            cur["category"] = val
        elif code == "C":
            cur["status"] = "R" if val.upper() in ("X", "R") else ("C" if val == "*" else "")
    finish()
    if not out:
        raise ApiError("No transactions found in the QIF file")
    return out


def parse_ofx(text):
    """OFX / QFX / QBO bank downloads (version 1 SGML or version 2 XML): each
    transaction with the bank's own id (FITID), plus the balance the bank reports."""
    import re
    if "<OFX" not in text.upper():
        raise ApiError("This doesn't look like an OFX/QFX file")

    def field(block, tag):
        m = re.search(rf"<{tag}>\s*([^<\r\n]*)", block, re.I)
        return m.group(1).strip() if m else ""

    def ofx_date(s):
        m = re.match(r"(\d{4})(\d{2})(\d{2})", s or "")
        if not m:
            raise ApiError(f"Can't read the date '{s}'")
        return dt.date(int(m[1]), int(m[2]), int(m[3])).isoformat()

    def unescape(s):
        return s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&apos;", "'").replace("&quot;", '"')

    out = []
    for block in re.findall(r"<STMTTRN>(.*?)</STMTTRN>", text, re.I | re.S):
        amt = field(block, "TRNAMT")
        posted = field(block, "DTPOSTED") or field(block, "DTUSER")
        if not amt or not posted:
            continue
        name = unescape(field(block, "NAME") or field(block, "PAYEEID"))
        memo = unescape(field(block, "MEMO"))
        out.append({"date": ofx_date(posted), "amount": to_cents(amt.replace(",", ".") if amt.count(",") == 1 and "." not in amt else amt, strict=False),
                    "payee": name or memo, "memo": memo if name else "",
                    "number": field(block, "CHECKNUM"), "fitid": field(block, "FITID"),
                    "status": "C"})
    if not out:
        raise ApiError("No transactions found in the OFX/QFX file")
    bal = re.search(r"<LEDGERBAL>(.*?)(</LEDGERBAL>|<AVAILBAL>|</STMTRS>|</CCSTMTRS>)", text, re.I | re.S)
    info = {}
    if bal:
        b = field(bal.group(1), "BALAMT")
        d = field(bal.group(1), "DTASOF")
        if b:
            info = {"balance": to_cents(b, strict=False), "balance_date": ofx_date(d) if d else None}
    acct = field(text, "ACCTID")
    if acct:
        info["account_last4"] = acct[-4:]
    return out, info


def match_category(store, name):
    """Find a category from text like 'Bills:Electricity' or 'Groceries'."""
    if not name or name.startswith("["):
        return None
    parts = [p.strip().lower() for p in name.replace(" : ", ":").split(":")]
    cats = store.categories()
    if len(parts) >= 2:
        for c in cats:
            if c["parent_name"] and c["parent_name"].lower() == parts[0] and c["name"].lower() == parts[1]:
                return c["id"]
    for c in cats:
        if not c["parent_id"] and c["name"].lower() == parts[-1]:
            return c["id"]
    for c in cats:
        if c["name"].lower() == parts[-1]:
            return c["id"]
    return None


def transfer_account(store, account_id, name):
    """QIF writes transfers as [Account name] in the category; CSV may say 'Transfer to X'."""
    if not name:
        return None
    n = name.strip()
    if n.startswith("[") and n.endswith("]"):
        n = n[1:-1]
    else:
        low = n.lower()
        for prefix in ("transfer to ", "transfer from "):
            if low.startswith(prefix):
                n = n[len(prefix):]
                break
        else:
            return None
    for a in store.accounts():
        if a["name"].lower() == n.strip().lower() and a["id"] != account_id:
            return a["id"]
    return None


def _first_word(s):
    w = "".join(ch if ch.isalnum() else " " for ch in (s or "").lower()).split()
    return w[0] if w else ""


def plan_import(store, account_id, rows, skip_duplicates=True):
    """What importing would do with each row, changing nothing (shown for review):
    - skip: the bank's id (OFX FITID) was imported before, or the same date, amount and
      payee is already there ("same" names that entry, which takes the bank's id);
    - match: an entry already in the register (typed, entered from the schedule, or
      recorded automatically) with the same amount within 4 days: it takes the bank's
      id and is marked cleared instead of a second one being added;
    - correct: an automatic entry recorded at an estimate (same payee, same direction,
      within 4 days) takes the bank's real amount;
    - add: a new entry."""
    # A row with the bank's own id (FITID) that wasn't imported before is a charge of its own,
    # even when another one has the same date, amount and payee (two coffees at one cafe): it's
    # only "already there" if a register entry without a bank id looks the same.
    # Register entries that look the same (date, amount, payee) are a pool the file's lines spend, one
    # for one (finding 71, Mike's model): a line is "already in the register" only while an unspent one
    # is left for it. A twin earlier in the same file is never by itself a reason to skip: twins beyond
    # the pool are added and flagged for a look.
    pool, by_fitid, open_rows = {}, set(), []
    if skip_duplicates:
        file_ids = any(r.get("fitid") for r in rows)
        for t in store.transactions(account_id=account_id, limit=100000):
            if t.get("checkpoint"):   # (a balance checkpoint is no bank line: nothing matches it)
                continue
            if not (t.get("fitid") and file_ids):   # (one with a bank id is known by its id)
                pool.setdefault((t["date"], t["amount"], (t["payee"] or "").lower()), []).append(t)
            if t.get("fitid"):
                by_fitid.add(t["fitid"])
            else:
                open_rows.append(t)
    near = lambda a, b: abs((dt.date.fromisoformat(a) - dt.date.fromisoformat(b)).days) <= 4
    brief = lambda t: {"id": t["id"], "date": t["date"], "payee": t["payee"], "amount": t["amount"],
                       "auto": bool(t.get("auto"))}
    plan, in_file = [], {}
    for i, r in enumerate(rows):
        fitid = r.get("fitid") or ""
        item = {"i": i, "date": r["date"], "payee": r.get("payee", ""), "amount": r["amount"],
                "memo": r.get("memo", ""), "fitid": fitid}
        if r.get("splits"):   # (a split entry from a QIF file: its parts, for the review)
            item["splits"] = [{"category": s["category"] or (f"[{s['transfer_to']}]" if s["transfer_to"] else ""),
                               "amount": s["amount"], "memo": s.get("memo") or ""} for s in r["splits"]]
        key = (r["date"], r["amount"], (r.get("payee") or "").lower())
        if r["amount"] == 0 or (fitid and fitid in by_fitid):
            item.update(action="skip", why="imported before" if r["amount"] else "zero amount")
        elif skip_duplicates and pool.get(key):
            same = pool[key].pop(0)   # (one register entry spent)
            item.update(action="skip", why="already in the register")
            if same in open_rows:
                open_rows.remove(same)
                item["same"] = brief(same)
        elif _before_opening(store, account_id, r):
            # (audit card 14: dated before this account, or a transfer's other one, opened. Never
            # added; the preview says why, with the same words as anywhere else)
            item.update(action="error", why=_before_opening(store, account_id, r))
        else:
            if not fitid and in_file.get(key):
                item["twin"] = True   # (the same as an earlier line of this file: added, worth a look)
            hit = next((t for t in open_rows if t["amount"] == r["amount"] and near(t["date"], r["date"])), None)
            fix = None if hit else next(   # (a cleared or reconciled entry's amount is locked)
                (t for t in open_rows if t.get("auto") and t.get("status") not in ("C", "R") and (t["amount"] < 0) == (r["amount"] < 0)
                 and near(t["date"], r["date"]) and _first_word(t["payee"]) == _first_word(r.get("payee"))), None)
            if hit or fix:
                open_rows.remove(hit or fix)
                item.update(action="match" if hit else "correct", target=brief(hit or fix))
            else:
                item["action"] = "add"
        if fitid:
            by_fitid.add(fitid)
        in_file[key] = in_file.get(key, 0) + 1
        plan.append(item)
    return plan


def _before_opening(store, account_id, r):
    """Why a file's row can't be added because of its date (store.refuse_before_opening's words),
    or ""."""
    others = [transfer_account(store, account_id, f"[{s['transfer_to']}]") for s in r.get("splits") or [] if s.get("transfer_to")]
    others.append(transfer_account(store, account_id, r.get("category")))
    try:
        store.refuse_before_opening([account_id] + [a for a in others if a], r["date"])
    except ApiError as e:
        return str(e)
    return ""


def apply_import(store, account_id, rows, plan, choices=None):
    """Carry out a plan. `choices` ({row number: action}) can turn a match or a
    correction into "add" (it's a different entry), a row that looks like one already in the
    register into "add" (it really is another one), and anything into "skip"."""
    payees = {p["name"].lower(): p["category_id"] for p in store.payees()}
    choices = {int(k): v for k, v in (choices or {}).items()}
    counts = {"added": 0, "skipped": 0, "matched": 0, "corrected": 0, "not_imported": 0}
    for item in plan:
        r = rows[item["i"]]
        action = item["action"]
        want = choices.get(item["i"])
        lookalike = action == "skip" and item.get("why") == "already in the register"
        if want == "skip" or (want == "add" and (action in ("match", "correct") or lookalike)):
            action = want
        fitid = item.get("fitid") or None
        if action == "error":   # (never added: see plan_import)
            counts["not_imported"] += 1
            continue
        if action == "skip":
            if item.get("same") and fitid:
                with store.lock:
                    store.db.execute("UPDATE transactions SET fitid=? WHERE id=?", (fitid, item["same"]["id"]))
                    store.db.commit()
            counts["skipped"] += 1
            continue
        if action in ("match", "correct"):
            t = store.q1("SELECT id, transfer_id FROM transactions WHERE id=?", (item["target"]["id"],))
            if not t:
                action = "add"
            else:
                with store.lock:
                    # The estimate becomes the bank's amount, on this entry only (Package I, finding 42):
                    # the other side of a transfer keeps its own amount in its own currency, never
                    # overwritten by a correction from this account's file.
                    if action == "correct":
                        store.db.execute("UPDATE transactions SET amount=? WHERE id=?", (r["amount"], t["id"]))
                    store.db.execute("UPDATE transactions SET fitid=?, status=CASE WHEN status='' THEN 'C' ELSE status END "
                                     "WHERE id=?", (fitid, t["id"]))
                    store.db.commit()
                    store.changed()
                counts["matched" if action == "match" else "corrected"] += 1
                continue
        tx = {"account_id": account_id, "date": r["date"], "payee": r.get("payee", ""),
              "amount_cents": r["amount"], "memo": r.get("memo", ""),
              "number": r.get("number", ""), "status": r.get("status", "")}
        if r.get("splits"):
            # A split entry (finding 68): one register entry, its parts grouped like any split, each in
            # its own category (or a transfer); the parts add up to the entry.
            ids = []
            for part in r["splits"]:
                ptx = dict(tx, amount_cents=part["amount"], memo=part.get("memo") or r.get("memo", ""))
                other = transfer_account(store, account_id, f"[{part['transfer_to']}]") if part.get("transfer_to") else None
                if other:
                    ptx["transfer_account_id"] = other
                else:
                    ptx["category_id"] = match_category(store, part.get("category"))
                ids.append(store.save_transaction(ptx))
            with store.lock:
                gid = store.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"]
                store.db.execute(f"UPDATE transactions SET group_id=? WHERE id IN ({','.join('?' * len(ids))})", [gid] + ids)
                if fitid:
                    store.db.execute("UPDATE transactions SET fitid=? WHERE id=?", (fitid, ids[0]))
                store.db.commit()
                store.changed()
            counts["added"] += 1
            continue
        other = transfer_account(store, account_id, r.get("category"))
        if other:
            tx["transfer_account_id"] = other
        else:
            tx["category_id"] = match_category(store, r.get("category")) or payees.get((r.get("payee") or "").lower())
        tid = store.save_transaction(tx)
        if fitid:
            with store.lock:
                store.db.execute("UPDATE transactions SET fitid=? WHERE id=?", (fitid, tid))
                store.db.commit()
        counts["added"] += 1
    return counts


def import_rows(store, account_id, rows, skip_duplicates=True, choices=None):
    """Plan and carry out an import in one go (see plan_import)."""
    return apply_import(store, account_id, rows, plan_import(store, account_id, rows, skip_duplicates), choices)

def export_csv(store, account_id=None):
    buf = io.StringIO()
    w = csv.writer(buf)
    # A balance checkpoint is marked in its own column (the balance it states; its Amount is left
    # blank), so moving this file into MoneyThistle builds it again, in its place within its day
    # (the rows are in register order). Other programs have no such entry and lose it.
    w.writerow(["Date", "Account", "Number", "Payee", "Category", "Memo", "Amount", "Status", "Balance checkpoint"])
    rows = store.transactions(account_id=account_id, limit=10 ** 9)
    rows.reverse()
    for t in rows:
        cp = bool(t.get("checkpoint"))
        w.writerow([t["date"], t["account_name"], t["number"], t["payee"], t["category_label"],
                    t["memo"], "" if cp else f"{t['amount'] / 100:.2f}", t["status"],
                    f"{t['value'] / 100:.2f}" if cp else ""])
    return buf.getvalue()
