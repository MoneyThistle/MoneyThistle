"""Bringing transactions in from files (no bank connection needed) and out again.

Reads CSV files (most banks offer a CSV download) and QIF files (the classic
money-program exchange format). Writes CSV.
"""

import csv
import datetime as dt
import io
import re

from .store import ApiError, to_cents

# Dates that aren't day/month or month/day numbers (year first, or a month's name).
DATE_FORMATS = ["%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%b %d, %Y", "%d %b %Y", "%B %d, %Y", "%d %B %Y"]
_NUMERIC_DATE = re.compile(r"(\d{1,2})([/.\-])(\d{1,2})[/.\-](\d{2}|\d{4})")


def _day_month(s):
    """A date written as two small numbers and a year (12/05/2026, 5.12.26, 1/31'26): (first, second,
    year, separator), or None."""
    m = _NUMERIC_DATE.fullmatch((s or "").strip().replace("'", "/"))
    if not m:
        return None
    y = int(m[4])
    y += 2000 if y < 70 else (1900 if y < 100 else 0)
    return int(m[1]), int(m[3]), y, m[2]


def parse_any_date(s, order=None):
    """A date from a file. order: "dmy" (day first) or "mdy" (month first), as decided once for the
    whole file (date_order_for, audit card 1); without one, month first (day first when written with
    dots), the other way round only when that can't be a date."""
    s = (s or "").strip().replace("'", "/")
    p = _day_month(s)
    if p:
        a, b, y, sep = p
        day_first = order == "dmy" or (order is None and sep == ".")
        tries = [(a, b) if day_first else (b, a)]
        if order is None:
            tries.append(tries[0][::-1])
        for d, m in tries:
            try:
                return dt.date(y, m, d)
            except ValueError:
                pass
        raise ApiError(f"Can't read the date '{s}'")
    for f in DATE_FORMATS:
        try:
            return dt.datetime.strptime(s, f).date()
        except ValueError:
            pass
    raise ApiError(f"Can't read the date '{s}'")


def _file_says(values):
    """"dmy" or "mdy" when the file's own dates settle it, else None: a first number over 12 makes the
    whole file day first (audit card 1); a second number over 12, month first; dates written with
    dots are day first (as they are wherever they're used)."""
    parts = [p for p in map(_day_month, values) if p]
    if any(a > 12 for a, _b, _y, _s in parts):
        return "dmy"
    if any(b > 12 for _a, b, _y, _s in parts):
        return "mdy"
    if parts and all(s == "." for _a, _b, _y, s in parts):
        return "dmy"
    return None


# Heading words in English (any other heading word a CSV_FIELDS name holds is French, Spanish or
# Portuguese: day-first languages, for a file whose dates don't say).
ENGLISH_HEADINGS = {"date", "posted", "booking date", "transaction date", "amount", "debit", "withdrawal", "payment",
                    "credit", "deposit", "payee", "description", "name", "merchant", "memo", "note", "notes",
                    "reference", "category", "number", "check", "check number", "num", "status", "split group"}


def _headings_say(header):
    names = {n.lstrip("=") for _k, _l, ns in CSV_FIELDS for n in ns} - ENGLISH_HEADINGS
    return "dmy" if any((h or "").strip().lower() in names for h in header or []) else None


def date_order_for(values, header=None, hints=None):
    """How a file writes its dates, decided once for the whole file (audit card 1): (order, why), or
    (None, None) when it has no date that could be read either way. In turn: its own dates (why
    "file"), its headings' language ("headings"), the Date style setting ("setting": US is month
    first, UK and Europe day first; "This device" and ISO say nothing here), then the language the
    screens are in ("language": English month first, French, Spanish and Portuguese day first)."""
    if not any(_day_month(v) for v in values):
        return None, None
    hints = hints or {}
    order = _file_says(values)
    if order:
        return order, "file"
    order = _headings_say(header)
    if order:
        return order, "headings"
    style = hints.get("date_style") or "system"
    if style == "us":
        return "mdy", "setting"
    if style in ("uk", "eu"):
        return "dmy", "setting"
    return ("mdy" if (hints.get("lang") or "en") == "en" else "dmy"), "language"


def _date_info(values, order, why, chosen=None):
    """What the review shows about the file's dates: the order, why, and one of its dates as read."""
    if chosen in ("dmy", "mdy"):
        order, why = chosen, "chosen"
    if not order:
        return None
    sample = next((v for v in values if _day_month(v) and _day_month(v)[0] != _day_month(v)[1]), None) or \
        next((v for v in values if _day_month(v)), None)
    try:
        read = parse_any_date(sample, order).isoformat() if sample else None
    except ApiError:
        read = None
    return {"order": order, "why": why, "sample": sample, "sample_read": read}


def read_status(v):
    """A cleared or reconciled mark as a file writes it: "R", "C" or "" (shared by every import)."""
    v = (v or "").strip().lower()
    return "R" if v in ("x", "r", "reconciled", "true", "yes") else ("C" if v in ("*", "c", "cleared") else "")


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
# and Portuguese). Matched in this order, each column used once. Status and Split group are what
# MoneyThistle's own export writes (audit card 7), so its file comes back with its marks and splits.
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
    ("status", "Status", ("=status", "=cleared", "=statut", "=estado", "=situação", "=situacao")),
    ("group", "Split group", ("=split group",)),
]


def csv_table(text):
    """A CSV file's heading row, its other rows with their line numbers in the file [(line, cells)],
    and the character between its columns. Blank lines are left out."""
    text = text.lstrip("ï»¿﻿")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    rows = []
    for cells in reader:
        if any(c.strip() for c in cells):
            rows.append((reader.line_num, cells))
    if len(rows) < 2:
        raise ApiError("The file has no rows to import")
    return rows[0][1], rows[1:], dialect.delimiter


def csv_rows(text):
    """A CSV file's heading row and data rows."""
    header, data, _sep = csv_table(text)
    return header, [cells for _n, cells in data]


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


# Why a row of a CSV file isn't read as an entry (audit card 6), in plain words for the review.
SKIP_HEADINGS = "The headings again"
SKIP_TOTAL = "A total or balance line"
SKIP_NO_DATE = "No date"
SKIP_DATE = "The date can't be read"
SKIP_AMOUNT = "The amount can't be read"
TOTAL_WORDS = ("total", "totals", "subtotal", "sum", "balance", "closing balance", "opening balance",
               "solde", "totaux", "saldo", "suma", "soma")
NOTHING_READ = "Nothing in this file could be read as an entry: no row has a date and an amount that can be read"


def _transfer_name(label):
    """The account a category text names as a transfer ("[Savings]", "Transfer to Savings"), or None."""
    n = (label or "").strip()
    if n.startswith("[") and n.endswith("]"):
        return n[1:-1].strip() or None
    low = n.lower()
    for prefix in ("transfer to ", "transfer from "):
        if low.startswith(prefix):
            return n[len(prefix):].strip() or None
    return None


def read_csv(text, mapping=None, order=None, hints=None):
    """A CSV file read for an import: {"rows", "skipped", "dates"}. `mapping` ({field: column}) says
    which column is which; without one the headings decide (csv_auto_map), and when they can't,
    NeedsMapping says so. `order` ("dmy"/"mdy") is how its dates are written when the person chose;
    otherwise it's decided once for the file (date_order_for). A row that can't be read as an entry
    (the headings again, a total line, a date or amount that can't be read) is left out and listed in
    "skipped" with its line number and why (audit card 6); a file with no readable row is refused.
    Rows sharing a Split group (MoneyThistle's own export, audit card 7) come back as one split entry."""
    header, data, sep = csv_table(text)
    if mapping is None:
        m = csv_auto_map(header)
        if csv_mapping_problem(m, len(header)):
            raise NeedsMapping(header, m)
    else:
        m = csv_mapping_clean(mapping)
        problem = csv_mapping_problem(m, len(header))
        if problem:
            raise ApiError(problem)
    di, pi, ai, debit, credit, mi, ci, ni, si, gi = (m[k] for k in ("date", "payee", "amount", "debit", "credit", "memo",
                                                                   "category", "number", "status", "group"))
    def col(r, i):
        return r[i].strip() if i is not None and i < len(r) else ""
    values = [col(r, di) for _n, r in data]
    found, why = date_order_for(values, header, hints)
    use = order if order in ("dmy", "mdy") else found
    heads = [h.strip().lower() for h in header]
    out, skipped, groups = [], [], {}
    for line, r in data:
        def skip(reason):
            skipped.append({"line": line, "reason": reason, "text": sep.join(r)})
        if [c.strip().lower() for c in r] == heads:
            skip(SKIP_HEADINGS)
            continue
        if any(c.strip().lower().rstrip(":") in TOTAL_WORDS for c in r[:max(len(header), 1)]) and not col(r, di)[:1].isdigit():
            skip(SKIP_TOTAL)
            continue
        if not col(r, di):
            skip(SKIP_NO_DATE)
            continue
        try:
            date = parse_any_date(col(r, di), use).isoformat()
        except ApiError:
            skip(SKIP_DATE)
            continue
        try:
            if ai is not None and col(r, ai):
                amount = to_cents(col(r, ai), strict=False)
            else:
                amount = to_cents(col(r, credit) or 0, strict=False) - abs(to_cents(col(r, debit) or 0, strict=False))
        except ApiError as e:
            if str(e) == "Amount is too large.":
                raise   # (a real amount over the ceiling refuses the file, as it always has: finding 84)
            skip(SKIP_AMOUNT)
            continue
        row = {"date": date, "payee": col(r, pi), "amount": amount, "memo": col(r, mi), "category": col(r, ci),
               "number": col(r, ni)}
        if si is not None:
            row["status"] = read_status(col(r, si))
        ref = col(r, gi)
        if ref:
            if ref in groups:
                # A part of a split entry already begun: one more line of it.
                g = groups[ref]
                g["amount"] += amount
                g["splits"].append(_split_part(row))
                continue
            row["splits"] = [_split_part(row)]
            groups[ref] = row
        out.append(row)
    for row in out:
        if row.get("splits") is not None:
            if len(row["splits"]) > 1:
                row["category"] = ""
            else:
                row.pop("splits")
    if not out:
        raise ApiError(NOTHING_READ)
    return {"rows": out, "skipped": skipped, "dates": _date_info(values, found, why, order)}


def _split_part(row):
    other = _transfer_name(row["category"])
    return {"category": None if other else (row["category"] or None), "transfer_to": other,
            "memo": row["memo"], "amount": row["amount"]}


def parse_csv(text, mapping=None, order=None, hints=None):
    """A CSV file's entries (read_csv's rows)."""
    return read_csv(text, mapping, order, hints)["rows"]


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


def qif_entry_splits(rec):
    """qif_splits, with the fallback both imports share (finding 68, audit card 10): a split amount
    that can't be read leaves the entry whole, in its own category, never a failed import.
    (splits, single, unreadable)."""
    try:
        splits, one = qif_splits(rec)
        return splits, one, False
    except ApiError:
        return None, None, True


def qif_date_values(text):
    """Every date a QIF file writes (its D lines), to decide how it writes them (date_order_for)."""
    return [line[1:].strip() for line in text.splitlines() if line[:1] == "D"]


def read_qif(text, order=None, hints=None):
    """A QIF file read for an import: {"rows", "dates"} (see read_csv)."""
    values = qif_date_values(text)
    found, why = date_order_for(values, None, hints)
    use = order if order in ("dmy", "mdy") else found
    out, cur, rec = [], {}, {}

    def finish():
        # Split lines (finding 68), read by the code the move-in uses: kept when there are two or more
        # and they add up to the entry; otherwise the entry stays in its one category, as before.
        splits, _one, _bad = qif_entry_splits(rec)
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
            cur["date"] = parse_any_date(val, use).isoformat()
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
    return {"rows": out, "dates": _date_info(values, found, why, order)}


def parse_qif(text, order=None, hints=None):
    return read_qif(text, order, hints)["rows"]


def parse_ofx(text):
    """OFX / QFX / QBO bank downloads (version 1 SGML or version 2 XML): each
    transaction with the bank's own id (FITID), plus the balance the bank reports."""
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
    # Each transaction block runs to its </STMTTRN>, or, in version 1 files that leave it out (SGML
    # lets them; audit card 11), to the next <STMTTRN> or the end of the transaction list.
    for chunk in re.split(r"<STMTTRN>", text, flags=re.I)[1:]:
        block = re.split(r"</STMTTRN>|</BANKTRANLIST>|<LEDGERBAL>|<AVAILBAL>", chunk, maxsplit=1, flags=re.I)[0]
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
    n = _transfer_name(name)
    if not n:
        return None
    for a in store.accounts():
        if a["name"].lower() == n.strip().lower() and a["id"] != account_id and not a["details_only"]:
            return a["id"]
    return None


def _first_word(s):
    w = "".join(ch if ch.isalnum() else " " for ch in (s or "").lower()).split()
    return w[0] if w else ""


def _register_entries(store, account_id):
    """The account's register as the entries a file's lines are compared with (newest first), each
    once: a split entry is one entry, its parts' total (audit card 2). Also every bank id it holds."""
    out, groups, fitids = [], {}, set()
    for t in store.transactions(account_id=account_id, limit=10 ** 9):
        if t.get("checkpoint"):   # (a balance checkpoint is no bank line: nothing matches it)
            continue
        if t.get("fitid"):
            fitids.add(t["fitid"])
        g = t.get("group_id")
        if g and g in groups:
            e = groups[g]
            e["ids"].append(t["id"])
            e["amount"] += t["amount"]
            e["fitid"] = e["fitid"] or t.get("fitid") or ""
            e["auto"] = e["auto"] or bool(t.get("auto"))
            continue
        e = {"id": t["id"], "ids": [t["id"]], "date": t["date"], "payee": t["payee"] or "", "amount": t["amount"],
             "fitid": t.get("fitid") or "", "auto": bool(t.get("auto")), "status": t.get("status") or "",
             "group": bool(g)}
        if g:
            groups[g] = e
        out.append(e)
    return out, fitids


def plan_import(store, account_id, rows, skip_duplicates=True):
    """What importing would do with each row, changing nothing (shown for review):
    - skip: the bank's id (OFX FITID) was imported before, or the same date, amount and
      payee is already there ("same" names that entry, which takes the bank's id);
    - error: dated before the account (or a transfer's other one) opened: never added (audit card 14);
    - match: an entry already in the register (typed, entered from the schedule, or
      recorded automatically) with the same amount within 4 days: it takes the bank's
      id and is marked cleared instead of a second one being added;
    - correct: an automatic entry recorded at an estimate (same payee, same direction,
      within 4 days) takes the bank's real amount;
    - add: a new entry.
    The register is one list of entries (a split entry once, at its total) that the file's lines
    spend, one for one (finding 71, audit card 4, Mike's design): first every line looks for an entry
    exactly like it (date, amount, payee), each found entry leaving the list; then the lines still
    left look for a near one among what remains. So no entry answers two lines, whatever their order.
    A line with the bank's own id (FITID) that wasn't imported before is a charge of its own, even when
    another one has the same date, amount and payee (two coffees at one cafe): it's only "already
    there" if a register entry without a bank id looks the same. A twin earlier in the same file is
    never by itself a reason to skip: twins beyond the register's are added and flagged for a look."""
    entries, by_fitid = _register_entries(store, account_id) if skip_duplicates else ([], set())
    file_ids = any(r.get("fitid") for r in rows)
    near = lambda a, b: abs((dt.date.fromisoformat(a) - dt.date.fromisoformat(b)).days) <= 4
    brief = lambda e: {"id": e["id"], "ids": list(e["ids"]), "date": e["date"], "payee": e["payee"],
                       "amount": e["amount"], "auto": e["auto"]}
    key_of = lambda r: (r["date"], r["amount"], (r.get("payee") or "").lower())
    plan, seen, later = [], {}, []
    # Pass one, in the file's order: what was imported before, and exact likenesses.
    for i, r in enumerate(rows):
        fitid = r.get("fitid") or ""
        item = {"i": i, "date": r["date"], "payee": r.get("payee", ""), "amount": r["amount"],
                "memo": r.get("memo", ""), "fitid": fitid}
        if r.get("splits"):   # (a split entry from the file: its parts, for the review)
            item["splits"] = [{"category": s["category"] or (f"[{s['transfer_to']}]" if s["transfer_to"] else ""),
                               "amount": s["amount"], "memo": s.get("memo") or ""} for s in r["splits"]]
        key = key_of(r)
        if not fitid and seen.get(key):
            item["twin"] = True   # (the same as an earlier line of this file: worth a look if added)
        seen[key] = seen.get(key, 0) + 1
        same = None
        if r["amount"] == 0 or (fitid and fitid in by_fitid):
            item.update(action="skip", why="imported before" if r["amount"] else "zero amount")
        elif skip_duplicates:
            same = next((e for e in entries if (e["date"], e["amount"], e["payee"].lower()) == key
                         and not (e["fitid"] and file_ids)), None)   # (one with a bank id is known by its id)
        if same:
            entries.remove(same)   # (one register entry spent)
            item.update(action="skip", why="already in the register")
            if not same["fitid"]:
                item["same"] = brief(same)
        if fitid:
            by_fitid.add(fitid)
        if "action" in item:
            item.pop("twin", None)
        else:
            later.append(item)
        plan.append(item)
    # The lines left: dated before the account opened (audit card 14: never added, and never spends
    # an entry), then near likenesses among the entries not yet spent, then new entries.
    for item in later:
        r = rows[item["i"]]
        why = _before_opening(store, account_id, r)
        if why:
            item.update(action="error", why=why)
            item.pop("twin", None)
            continue
        free = [e for e in entries if not e["fitid"]]
        hit = next((e for e in free if e["amount"] == r["amount"] and near(e["date"], r["date"])), None)
        fix = None if hit else next(   # (a cleared or reconciled entry's amount is locked; a split's is its parts')
            (e for e in free if e["auto"] and not e["group"] and e["status"] not in ("C", "R")
             and (e["amount"] < 0) == (r["amount"] < 0) and near(e["date"], r["date"])
             and _first_word(e["payee"]) == _first_word(r.get("payee"))), None)
        if hit or fix:
            entries.remove(hit or fix)
            item.update(action="match" if hit else "correct", target=brief(hit or fix))
        else:
            item["action"] = "add"
    return plan


def plan_signature(plan):
    """What a plan does, row by row, to compare the plan the person reviewed with the one about to be
    carried out (audit card 3): [row, action, the entry it changes, the entry it's like]."""
    return [[p["i"], p["action"], (p.get("target") or {}).get("id"), (p.get("same") or {}).get("id")] for p in plan]


class ImportChanged(ApiError):
    """The register changed since the review: nothing was imported (audit card 3)."""

    def __init__(self):
        super().__init__("Your register changed since you reviewed this file, so nothing was imported yet. Look at the review again.")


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
    register into "add" (it really is another one), and anything but an error into "skip". A row
    dated before the account opened is never written, whatever is chosen (audit card 14). An entry
    the plan changes that is no longer there stops the import (ImportChanged), never turning into
    an added one: run it inside store.atomic() so that nothing is written then (audit card 3)."""
    payees = {p["name"].lower(): p["category_id"] for p in store.payees()}
    choices = {int(k): v for k, v in (choices or {}).items()}
    counts = {"added": 0, "skipped": 0, "matched": 0, "corrected": 0, "not_imported": 0}
    for item in plan:
        r = rows[item["i"]]
        action = item["action"]
        if action == "error":   # (never added: see plan_import)
            counts["not_imported"] += 1
            continue
        want = choices.get(item["i"])
        lookalike = action == "skip" and item.get("why") == "already in the register"
        if want == "skip" or (want == "add" and (action in ("match", "correct") or lookalike)):
            action = want
        fitid = item.get("fitid") or None
        if action == "skip":
            if item.get("same") and fitid:
                with store.lock:
                    store.db.execute("UPDATE transactions SET fitid=? WHERE id=?", (fitid, item["same"]["id"]))
                    store._commit()
            counts["skipped"] += 1
            continue
        if action in ("match", "correct"):
            ids = item["target"].get("ids") or [item["target"]["id"]]
            there = store.q(f"SELECT id FROM transactions WHERE id IN ({','.join('?' * len(ids))})", ids)
            if len(there) != len(ids):
                raise ImportChanged()
            with store.lock:
                # The estimate becomes the bank's amount, on this entry only (Package I, finding 42):
                # the other side of a transfer keeps its own amount in its own currency, never
                # overwritten by a correction from this account's file.
                if action == "correct":
                    store.refuse_physical([account_id])
                    store.refuse_sale(ids)
                    store.db.execute("UPDATE transactions SET amount=? WHERE id=?", (r["amount"], ids[0]))
                store.db.execute("UPDATE transactions SET fitid=? WHERE id=?", (fitid, ids[0]))
                store.db.execute(f"UPDATE transactions SET status=CASE WHEN status='' THEN 'C' ELSE status END "
                                 f"WHERE id IN ({','.join('?' * len(ids))})", ids)
                store._commit()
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
                store._commit()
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
                store._commit()
        counts["added"] += 1
    return counts


def import_rows(store, account_id, rows, skip_duplicates=True, choices=None):
    """Plan and carry out an import in one go (see plan_import)."""
    with store.atomic():
        return apply_import(store, account_id, rows, plan_import(store, account_id, rows, skip_duplicates), choices)


def export_csv(store, account_id=None):
    buf = io.StringIO()
    w = csv.writer(buf)
    # A balance checkpoint is marked in its own column (the balance it states; its Amount is left
    # blank), so moving this file into MoneyThistle builds it again, in its place within its day
    # (the rows are in register order). Other programs have no such entry and lose it. The parts of a
    # split entry share a Split group number (audit card 7), so importing the file builds the one
    # entry again; with Status, its cleared and reconciled marks come back too.
    w.writerow(["Date", "Account", "Number", "Payee", "Category", "Memo", "Amount", "Status", "Split group",
                "Balance checkpoint"])
    rows = store.transactions(account_id=account_id, limit=10 ** 9)
    rows.reverse()
    for t in rows:
        cp = bool(t.get("checkpoint"))
        w.writerow([t["date"], t["account_name"], t["number"], t["payee"], t["category_label"],
                    t["memo"], "" if cp else f"{t['amount'] / 100:.2f}", t["status"], t.get("group_id") or "",
                    f"{t['value'] / 100:.2f}" if cp else ""])
    return buf.getvalue()
