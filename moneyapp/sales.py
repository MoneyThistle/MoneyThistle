"""Selling a physical asset (Mike's design, 2026-12-24): one event, kept as one record.

A physical asset's value is stated, never flowed, until it's sold. The sale turns that value back
into money exactly once, on its date:
  1. the asset's value is restated to the sale price (a value entry), then goes to zero (the sale),
  2. the price, and only the price, is split into legs: deposits in accounts that hold money,
     payments on loans and lines of credit, and an amount toward a replacement bought in the same
     event (the new asset and, when there's borrowing, its loan: see loans.buy),
  3. the asset is closed, and the loans that were on it are detached.
No money entry is ever posted into the sold asset: a leg is an entry in the account it goes to,
labelled with the asset's name. Every entry of the sale carries its sale_id and which `part` of it it
is; they're changed only through the sale. Saving a new sale and saving an edited one is the same
path: each entry is written, or changed in place, from the figures given, all of it or none.
"""

import json

from . import loans
from .store import ApiError, parse_date, today, typed_amount, utc_stamp


NEW = -1   # (no entry's sale_id: with a sale not made yet, every entry is somebody else's)


def _money(cents):
    return f"{cents / 100:,.2f}"


def _row(store, sid):
    s = store.q1("SELECT * FROM sales WHERE id=?", (int(sid),))
    if not s:
        raise ApiError("No such sale", 404)
    return dict(s, data=json.loads(s["data"]))


def _entries(store, sid):
    """The sale's own entries by part (a transfer's other side is "<part>:to")."""
    return {r["part"]: r for r in store.q("SELECT * FROM transactions WHERE sale_id=? ORDER BY id", (sid,))}


def balance_without(store, aid, date, sid=None):
    """An account's balance at the end of a day as if this sale had no entries in it."""
    a = store.q1("SELECT opening_balance, opening_date FROM accounts WHERE id=?", (aid,))
    bal = a["opening_balance"] if a["opening_date"] <= date else 0
    for r in store.q("SELECT amount, value_cents FROM transactions WHERE account_id=? AND date<=? AND COALESCE(sale_id,0)<>? "
                     "ORDER BY date, seq, id", (aid, date, sid or NEW)):
        bal = bal + r["amount"] if r["value_cents"] is None else r["value_cents"]
    return bal


def _used(store, aid, sid, tied=()):
    """The name of an account this sale made that has been used since (entries, scheduled items or
    files that aren't the sale's own, a loan linked to it since, or tied: accounts shared with or
    connected to another environment); None when it hasn't, or is gone."""
    a = store.q1("SELECT name FROM accounts WHERE id=?", (aid or 0,))
    own = store.q1("SELECT new_loan_id FROM sales WHERE id=?", (sid,))["new_loan_id"]
    if a and (aid in tied or store.q1("SELECT 1 FROM attachments WHERE account_id=?", (aid,))
              or any(x["id"] != own for x in store.account(aid).get("linked") or [])):
        return a["name"]
    if a and (store.q1("SELECT 1 FROM transactions WHERE account_id=? AND COALESCE(sale_id,0)<>?", (aid, sid))
              or store.q1("SELECT 1 FROM bills WHERE account_id=? OR to_account_id=?", (aid, aid))):
        return a["name"]
    return None


def info(store, aid, date=None):
    """What the sale's form needs for a date: what the asset is worth, and what each loan and line of
    credit is owed (its payoff), both without this sale's own entries; and the sale, when it's sold."""
    acc = store.account(aid)
    sid = acc["sale_id"]
    d = parse_date(date or (sid and _row(store, sid)["date"]) or today().isoformat(), "Sale date").isoformat()
    kept = {r["account_id"] for r in _entries(store, sid).values()} if sid else set()
    return {"date": d, "value": balance_without(store, aid, d, sid), "currency": acc["currency"],
            "loans": [{"id": a["id"], "name": a["name"], "owed": max(0, -balance_without(store, a["id"], d, sid)),
                       "linked": a.get("asset_id") == aid}
                      for a in store.accounts() if a["type"] in store.LINKABLE and a["currency"] == acc["currency"]
                      and (not a["closed"] or a["id"] in kept)],
            "sale": get(store, sid) if sid else None}


def get(store, sid):
    """The sale as one view: the value before it, the price, every leg, and what was bought."""
    s = _row(store, sid)
    d = s["data"]
    asset = store.account(s["asset_id"])
    names = {a["id"]: a["name"] for a in store.accounts()}
    legs = [dict(x, name=names.get(x.get("account_id"), x["name"])) for x in d["legs"]]
    before = balance_without(store, asset["id"], s["date"], s["id"])
    out = {"id": s["id"], "asset_id": asset["id"], "asset_name": asset["name"], "currency": asset["currency"], "date": s["date"],
           "price": s["price"], "before": before, "change": s["price"] - before, "legs": legs, "replacement": None}
    r = d.get("replacement")
    if r:
        lid, nid = s["new_loan_id"], s["new_asset_id"]
        out["replacement"] = dict(r, asset_id=nid, loan_id=lid, asset_name=names.get(nid, r["asset_name"]),
                                  loan_name=names.get(lid, r["loan_name"]), loan=loans.get(store, lid) if lid else None)
        p = out["replacement"]["purchase"]
        for x in [p["roll"]] if p["roll"] else []:
            x["name"] = names.get(x["account_id"], x["name"])
        if nid:
            out["replacement"]["kind"] = store.account(nid)["details"].get("asset_kind")
    return out


def _legs(store, b, date, price, currency, old, sid):
    """The legs as given, checked: they total the price exactly, and none pays a loan more than it's owed."""
    was = old["data"]["legs"] if old else []
    out, seen = [], set()
    for x in b.get("legs") or []:
        amt = typed_amount(x.get("amount") or 0, "Amount", "+", "A sale's amounts can't be negative.")
        if not amt:
            continue   # (a blank row)
        if x.get("gone"):   # (its account was deleted since: only its name and amount are kept)
            if not any(w.get("gone") and w["name"] == x.get("name") for w in was):
                raise ApiError("Choose where each amount goes", field="sale_legs")
            key, leg = ("gone", x["name"]), {"account_id": None, "name": x["name"], "gone": True}
        elif x.get("to") == "new":
            key, leg = "new", {"account_id": None, "name": "", "new": True}
        else:
            a = store.q1("SELECT id, name, type, currency, closed FROM accounts WHERE id=?", (int(x.get("to") or 0),))
            if not a:
                raise ApiError("Choose where each amount goes", field="sale_legs")
            kept = any(w["account_id"] == a["id"] for w in was)
            if a["type"] in store.LINKABLE:
                if a["closed"] and not kept:
                    raise ApiError("That account is closed", field="sale_legs")
                store.same_currency(a, currency, "sale_legs")
                owed = max(0, -balance_without(store, a["id"], date, sid))
                if amt > owed:
                    raise ApiError(f"{a['name']} is owed {_money(owed)} on {date}, so it can't take more than that", field="sale_legs")
            elif not kept:
                store.money_account(a["id"], currency, "sale_legs")
            key, leg = a["id"], {"account_id": a["id"], "name": a["name"]}
        if key in seen:
            raise ApiError("Each account can be listed once", field="sale_legs")
        seen.add(key)
        out.append(dict(leg, amount=amt))
    left = price - sum(x["amount"] for x in out)
    if left:
        raise ApiError(f"The amounts must add up to the sale price: {_money(abs(left))} "
                       f"{'still to place' if left > 0 else 'too much'}", field="sale_legs")
    return out


def _sync(store, sid, wanted, mine):
    """Make the sale's entries whose part `mine` picks exactly the ones wanted ({part: entry}): changed
    in place, added or removed (a cleared or reconciled one that would change is refused)."""
    have = {p: r for p, r in _entries(store, sid).items() if mine(p) and not p.endswith(":to")}
    for part, r in have.items():
        if part not in wanted:
            store.delete_transaction(r["id"], own=True)
    for part, tx in wanted.items():
        store.write_part(part, tx, have.get(part), sid)


def _state_value(store, sid, aid, date, price):
    """The sold asset's two entries, after everything else that day: worth the price, then nothing."""
    have = _entries(store, sid)
    seq = store.q1("SELECT COALESCE(MAX(seq),0) m FROM transactions WHERE account_id=? AND date=? AND COALESCE(sale_id,0)<>?",
                   (aid, date, sid))["m"]
    for part, value, at in (("restate", price, seq + 10), ("sold", 0, seq + 20)):
        r = have.get(part)
        if r and (r["date"], r["value_cents"]) != (date, value):
            store.assert_unlocked([r["id"]])
        if r:
            store.db.execute("UPDATE transactions SET date=?, value_cents=?, seq=? WHERE id=?", (date, value, at, r["id"]))
            tid = r["id"]
        else:
            tid = store.db.execute(
                "INSERT INTO transactions(account_id,date,category_id,amount,created,seq,value_cents,sale_id,part) VALUES(?,?,?,0,?,?,?,?,?)",
                (aid, date, store._value_category(), utc_stamp(), at, value, sid, part)).lastrowid
        store._log_row("transaction", tid, r, store._snap("transactions", tid))


def _unroll(store, s, undo):
    """Give a balance that was rolled in back to its loan or line of credit: open again, its own
    scheduled payments and promotions back (the entry that moved it is removed by the caller)."""
    rid = undo.pop("roll", None)
    bills, promos = undo.pop("bills", []), undo.pop("promos", [])
    if rid and store.q1("SELECT 1 FROM accounts WHERE id=?", (rid,)):
        for i in bills:
            store.db.execute(f"UPDATE bills SET active=1 WHERE id=:i AND {store.CONNECTED}", {"i": i, "a": rid})
        store.set_closed(rid, False)
        store.restore_promos(rid, promos)


def _not_used(store, aid, sid, what, tied=()):
    name = _used(store, aid, sid, tied)
    if name:
        raise ApiError(f"{name} has been used since the sale, so {what}.", 409)


def _replace(store, s, b, date, toward, currency, undo, tied):
    """What was bought with the sale: made, changed in place, or (while nothing else uses it) taken
    back. Returns what the sale keeps about it, and the accounts it made."""
    sid, nid, lid = s["id"], s["new_asset_id"], s["new_loan_id"]
    was = s["data"].get("replacement")
    if was and was.get("gone"):   # (an account of it was deleted: it stays as it is, out of the sale's reach)
        if toward != was["purchase"]["toward"]:
            raise ApiError("An account of this purchase was deleted or moved, so what went toward it can't change", field="sale_legs")
        return was, nid, lid
    want = b.get("replacement") or None
    if toward and not want:
        raise ApiError("Say what you're buying, or take off the amount toward it", field="sale_legs")
    p = dict((want or {}).get("purchase") or {})
    form = (want or {}).get("loan") or None
    rolls = int(p.get("roll_from") or 0) if form else 0
    if want and p.get("roll_from") and not form:
        raise ApiError("A balance is rolled into a new loan: choose one", field="pur_roll")
    mine = lambda part: not part.startswith("leg:") and part not in ("restate", "sold")   # noqa: E731
    if undo.get("roll") and undo["roll"] != rolls:
        _not_used(store, lid, sid, "the balance rolled into it can't be taken back out", tied)
        _sync(store, sid, {}, lambda part: part == "roll")
        _unroll(store, s, undo)
    if lid and not form:
        _not_used(store, lid, sid, "it can't be taken out of the sale", tied)
        _sync(store, sid, {}, mine)
        store.delete_account(lid, own=True)
        lid = None
    if not want:
        if nid:
            _not_used(store, nid, sid, "it can't be taken out of the sale", tied)
            _sync(store, sid, {}, mine)
            store.delete_account(nid, own=True)
        return None, None, None
    for made in (nid, lid):   # (its own entries stay after the day it opened)
        first = made and store.q1("SELECT a.name, MIN(t.date) d FROM transactions t JOIN accounts a ON a.id=t.account_id "
                                  "WHERE t.account_id=? AND COALESCE(t.sale_id,0)<>?", (made, sid))
        if first and first["d"] and first["d"] < date:
            raise ApiError(f"{first['name']} has entries dated before {date}, so the sale can't move to that day", field="sale_date")
    kind = want.get("kind") or "vehicle"
    asset = {"name": want.get("asset_name"), "type": "Asset", "opening_date": date, "currency": currency, "details": {"asset_kind": kind}}
    if nid:   # (everything else about it stays)
        cur = store.account(nid)
        asset.update({k: cur[k] for k in ("notes", "favorite", "closed")}, details=dict(cur["details"], asset_kind=kind))
    skip = [r["id"] for part, r in _entries(store, sid).items() if mine(part)]
    if form:
        if rolls and undo.get("roll") != rolls:
            undo["roll"] = rolls
            undo["bills"] = [x["id"] for x in store.q(f"SELECT id FROM bills WHERE active=1 AND {store.CONNECTED}", {"a": rolls})]
            undo["promos"] = store.promos_on(rolls)
        nid, lid, fig = loans.buy(store, dict(form, purchase=p), asset, nid, lid, toward,
                                  lambda wanted: _sync(store, sid, wanted, mine), skip)
    else:
        fig = loans.purchase_figures(store, p, date, currency, toward=toward)
        fees = fig["cost"] - fig["price"]
        if fig["owed"]:
            raise ApiError(f"{_money(abs(fig['owed']))} " + ("isn't paid for yet: add it to the down payment, or put it on a new loan"
                           if fig["owed"] > 0 else "more than it costs: lower the down payment or what goes toward it"), field="pur_down")
        if fees > fig["down"]:
            raise ApiError("With no new loan, the fees are paid from the down payment's account: it must cover them", field="pur_down")
        asset["opening_balance"] = f"{fig['price'] / 100:.2f}"
        store.check_physical_kind(kind)
        nid = store.save_account(asset, nid)
        wanted = {k: dict(tx, account_id=fig["down_account_id"]) for k, tx in loans.purchase_lines(dict(fig, down=0), None, date).items()}
        if fig["down"] > fees:
            wanted["buy"] = {"account_id": fig["down_account_id"], "date": date, "payee": asset["name"], "memo": "Down payment",
                             "amount_cents": fees - fig["down"]}
        _sync(store, sid, wanted, mine)
    names = {i: store.q1("SELECT name FROM accounts WHERE id=?", (i,))["name"] for i in (nid, lid) if i}
    return {"asset_name": names[nid], "kind": kind, "loan_name": names.get(lid, ""), "purchase": fig}, nid, lid


def save(store, b, aid=None, sid=None, tied=()):
    """Sell an asset (aid), or change a sale (sid): everything about it is worked out again from the
    figures given. A refusal anywhere writes nothing."""
    with store.atomic():
        old = _row(store, sid) if sid else None
        aid = old["asset_id"] if old else int(aid)
        acc = store.account(aid)
        if not old:
            if not store.holds_no_money(acc["type"], acc["details"]):
                raise ApiError("Only a property, a vehicle or another physical asset is sold this way")
            if acc["sale_id"]:
                raise ApiError(f"{acc['name']} is already sold: open its sale to change it", 409)
            if acc["closed"]:
                raise ApiError("That account is closed")
        date = parse_date(b.get("date") or today().isoformat(), "Sale date").isoformat()
        if date > today().isoformat():
            raise ApiError("A sale can only be dated today or earlier", field="sale_date")
        if date < acc["opening_date"]:
            store.refuse_before_opening([aid], date)
        later = store.q1("SELECT MAX(date) d FROM transactions WHERE account_id=? AND date>? AND COALESCE(sale_id,0)<>?", (aid, date, sid or NEW))["d"]
        if later:
            raise ApiError(f"{acc['name']} has a value recorded on {later}, after the sale. Delete it, or choose a later sale date.",
                           field="sale_date")
        price = typed_amount(b.get("price") or 0, "Sale price", "+", "A sale price can't be negative.")
        if not price:
            raise ApiError("Enter the sale price", field="sale_price")
        legs = _legs(store, b, date, price, acc["currency"], old, sid)
        before = store._snap("sales", sid) if sid else None
        if not old:
            sid = store.db.execute("INSERT INTO sales(asset_id,date,price,data) VALUES(?,?,?,?)",
                                   (aid, date, price, json.dumps({"legs": [], "undo": {}}))).lastrowid
        s = _row(store, sid)
        undo = s["data"]["undo"]
        _state_value(store, sid, aid, date, price)
        # (the payment on a loan about to be rolled in comes first: what's rolled in is what it leaves)
        _sync(store, sid, {f"leg:{x['account_id']}": {"account_id": x["account_id"], "date": date, "payee": acc["name"],
                                                      "amount_cents": x["amount"]} for x in legs if x["account_id"]},
              lambda part: part.startswith("leg:"))
        toward = sum(x["amount"] for x in legs if x.get("new"))
        bought, nid, lid = _replace(store, s, b, date, toward, acc["currency"], undo, tied)
        if not old:
            undo["links"] = [x["id"] for x in acc.get("linked") or []]
            for i in undo["links"]:
                store.link_asset(i, None)
        store.db.execute("UPDATE sales SET date=?, price=?, data=?, new_asset_id=?, new_loan_id=? WHERE id=?",
                         (date, price, json.dumps({"legs": legs, "replacement": bought, "undo": undo}), nid, lid, sid))
        if not acc["closed"]:
            store.set_closed(aid, True)
        store.changed()
        store._log_row("sale", sid, before, store._snap("sales", sid),
                       f"{'Changed the sale of' if old else 'Sold'} {acc['name']}: {_money(price)}")
    return sid


def remove(store, sid, tied=()):
    """Delete a sale: the whole event taken back as one act. Its entries go, and the accounts it made;
    a balance rolled in goes back to its loan; the asset is open again, worth what it was, with the
    loans that were on it. Refused, with nothing changed, when an account it made has been used since
    (it's named) or an entry of it is cleared or reconciled."""
    with store.atomic():
        s = _row(store, sid)
        before = store._snap("sales", sid)
        aid, undo, made = s["asset_id"], s["data"]["undo"], [i for i in (s["new_loan_id"], s["new_asset_id"]) if i]
        name = store.account(aid)["name"]
        for i in made:
            _not_used(store, i, sid, "the sale can't be deleted. Delete the account, or what was added to it, first", tied)
        for r in store.q("SELECT id FROM transactions WHERE sale_id=? ORDER BY id", (sid,)):
            if store.q1("SELECT 1 FROM transactions WHERE id=?", (r["id"],)):   # (a transfer's other side went with it)
                store.delete_transaction(r["id"], own=True)
        _unroll(store, s, undo)
        for i in made:
            store.delete_account(i, own=True)
        store.db.execute("DELETE FROM sales WHERE id=?", (sid,))
        store.set_closed(aid, False)
        for i in undo.get("links", []):   # (unless it was put on another asset since)
            a = store.q1("SELECT details FROM accounts WHERE id=?", (i,))
            if a and not json.loads(a["details"] or "{}").get("asset_id"):
                store.link_asset(i, aid)
        store.changed()
        store._log_row("sale", sid, before, None, f"Deleted the sale of {name}")


def forget(store, aids, suffix=""):
    """Accounts about to be deleted (or moved to another environment). A sold asset takes its sale's
    record with it: the entries elsewhere stand as ordinary ones, still saying where the money came
    from. An account holding a part of a sale leaves it: the sale keeps its name only."""
    aids = {int(a) for a in aids}
    marks = ",".join("?" * len(aids))
    names = {r["id"]: r["name"] for r in store.q("SELECT id, name FROM accounts")}
    label = lambda i: names.get(i, "?") + (suffix if i in aids else "")   # noqa: E731
    for r in store.q("SELECT id FROM sales"):
        s = _row(store, r["id"])
        d, sid = s["data"], s["id"]
        gone = s["asset_id"] in aids
        # (an entry the sale lets go of keeps its label: the sold asset, or what was bought)
        for part, who in (("leg:%", s["asset_id"]), ("buy", s["new_asset_id"])):
            if not who:
                continue   # (deleted before: its label says so already)
            store.db.execute("UPDATE transactions SET gone_transfer=? WHERE sale_id=? AND part LIKE ?" +
                             ("" if gone or who in aids else f" AND account_id IN ({marks})"),
                             [label(who), sid, part] + ([] if gone or who in aids else list(aids)))
        if gone:
            store.db.execute("UPDATE transactions SET sale_id=NULL WHERE sale_id=?", (sid,))
            store.db.execute("DELETE FROM sales WHERE id=?", (sid,))
            continue
        if not suffix:   # (moved, not deleted: a transfer with it becomes one between environments, no longer the sale's)
            store.db.execute(f"UPDATE transactions SET sale_id=NULL WHERE sale_id=? AND transfer_id IN "
                             f"(SELECT id FROM transactions WHERE account_id IN ({marks}))", [sid] + list(aids))
            if s["new_loan_id"] in aids:
                d["undo"].pop("roll", None), d["undo"].pop("bills", None)
        store.db.execute(f"UPDATE transactions SET sale_id=NULL WHERE sale_id=? AND account_id IN ({marks})", [sid] + list(aids))
        for x in d["legs"]:
            if x["account_id"] in aids:
                x.update(name=label(x["account_id"]), account_id=None, gone=True)
        b = d.get("replacement")
        if b:
            p = b["purchase"]
            for i, box, key in ((s["new_asset_id"], b, "asset_name"), (s["new_loan_id"], b, "loan_name"), (p["down_account_id"], p, "down_name"),
                                (p["roll"] and p["roll"]["account_id"], p["roll"], "name")):
                if i in aids:
                    box[key], b["gone"] = label(i), True
            if p["down_account_id"] in aids:
                p["down_account_id"] = None
            if p["roll"] and p["roll"]["account_id"] in aids:
                p["roll"]["account_id"] = None
        u = d["undo"]
        u["links"] = [i for i in u.get("links", []) if i not in aids]
        if u.get("roll") in aids:
            u.pop("roll"), u.pop("bills", None)
        store.db.execute("UPDATE sales SET data=?, new_asset_id=?, new_loan_id=? WHERE id=?",
                         (json.dumps(d), None if s["new_asset_id"] in aids else s["new_asset_id"],
                          None if s["new_loan_id"] in aids else s["new_loan_id"], sid))
