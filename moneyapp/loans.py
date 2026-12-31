"""Loans and mortgages: terms, the payment split (principal / interest / escrow),
the remaining balance and the payment schedule.

The loan is an account whose balance is what you still owe (stored negative,
like other debts). Each payment from your bank account becomes up to three
lines that share a group id:
  - principal: a transfer into the loan account (lowers what you owe),
  - interest: an expense in the interest category,
  - escrow: an expense in a category, a transfer to an escrow account, or,
    when the lender keeps the escrow, an expense with no category.
Interest for a payment = balance owed x APR / payments per year, rounded to the
cent; the fixed payment uses the standard amortization formula.
"""

import datetime as dt
import json
import math

from .store import ApiError, guess_frequency, next_occurrence, parse_date, prev_occurrence, to_cents, typed_amount

FREQ_BY_PPY = {1: "Yearly", 2: "Twice a year", 4: "Every three months", 6: "Every other month",
               12: "Monthly", 24: "Twice a month", 26: "Every other week", 52: "Weekly"}
PPY_BY_FREQ = {v: k for k, v in FREQ_BY_PPY.items()}
MAX_PAYMENTS = 1200   # the payment cap: the longest schedule worked out, and the longest term taken


def period_rate(apr, ppy):
    return (apr or 0) / 100.0 / ppy


def calc_payment(principal_cents, apr, ppy, n):
    """Principal + interest per payment that pays the loan off in n payments (never less than a cent)."""
    if n <= 0:
        raise ApiError("Number of payments must be at least 1")
    r = period_rate(apr, ppy)
    if r == 0:
        return max(1, int(round(principal_cents / n)))
    return max(1, int(round(principal_cents * r / (1 - (1 + r) ** -n))))


def split_payment(owed, apr, ppy, payment, final=False):
    """(principal, interest) of the next payment when `owed` cents are owed. The term's final payment
    clears whatever is left, so what rounding left over goes into it, as lenders do (audit card 31)."""
    interest = int(round(owed * period_rate(apr, ppy)))
    return (owed if final else max(0, min(payment - interest, owed))), interest


def schedule(owed, apr, ppy, payment, start_date, anchor_day, limit=MAX_PAYMENTS,
             extra_each=0, extra_once=0, extra_once_date=None, term=None, extra_every=None,
             until=None, first=None):
    """Payments from start_date until the loan is paid off.

    term: how many payments the term still has; that one is the final payment and clears the balance.
    None: no term to keep to, so the regular payments go on until nothing is owed.
    until: the last date a payment may fall on (another way to end the term): the payment on that
    date clears the balance, whether or not one was due then.
    first: (payment, payments a year) of the first payment, when it's still paid the way the loan is
    paid now and only those after it follow the new `ppy` (see _phase).
    extra_each: more principal paid with every payment; extra_once: more principal paid once,
    with the first payment on or after extra_once_date (the first payment when not given).
    extra_every: (cents, first date, frequency, day of the month it keeps to), more principal paid
    again and again; each time it comes due it goes with the first payment on or after that date, as
    extra_once does. All the extras given apply together.
    A row's "extra" is that additional principal; "payment" includes it."""
    freq = FREQ_BY_PPY.get(ppy, "Monthly")
    rows, d, n, once_left = [], start_date, 0, extra_once
    every, due, every_freq, due_day = extra_every or (0, None, None, None)
    while owed > 0 and n < limit:
        pay, per_year = first if first and not n else (payment, ppy)
        principal, interest = split_payment(owed, apr, per_year, pay, final=n + 1 == term or d == until)
        extra = extra_each
        if once_left and (extra_once_date is None or d >= extra_once_date):
            extra, once_left = extra + once_left, 0
        while every and due <= d:
            extra += every
            due = next_occurrence(due, every_freq, due_day)
        extra = max(0, min(extra, owed - principal))
        if principal + extra <= 0:
            break  # payment doesn't cover the interest: it would never end
        owed -= principal + extra
        rows.append({"n": n + 1, "date": d.isoformat(), "principal": principal, "interest": interest,
                     "extra": extra, "payment": principal + interest + extra, "balance": owed})
        d = next_occurrence(d, freq, anchor_day)
        if until and d > until:
            d = until
        n += 1
    return rows


def principal_for(payment_cents, apr, ppy, n):
    """The most that can be borrowed for this payment (principal + interest) over n payments."""
    if n <= 0:
        raise ApiError("Number of payments must be at least 1")
    r = period_rate(apr, ppy)
    if r == 0:
        return int(payment_cents * n)
    return int(payment_cents * (1 - (1 + r) ** -n) / r)


def _summary(rows, owed):
    """Payments left, payoff date and what is still to be paid, for a schedule."""
    return {"payments_left": len(rows), "payoff_date": rows[-1]["date"] if rows else None,
            "final_payment": rows[-1]["payment"] if rows else None,
            "interest": sum(r["interest"] for r in rows), "total": sum(r["payment"] for r in rows),
            "never_ends": owed > 0 and (not rows or rows[-1]["balance"] > 0)}


def _rate(v):
    """A typed interest rate (finding 67): read like the years, a decimal comma or point ("5,5" is
    5.5), a % sign allowed. Blank is refused, never taken as 0% (a typed 0 is a genuine 0% loan)."""
    s = str(v if v is not None else "").replace("%", "").strip()
    if not s:
        raise ApiError("Enter the interest rate (APR %): 0 for a loan without interest", field="apr")
    try:
        apr = float(s.replace(",", "."))
    except ValueError:
        raise ApiError("The interest rate must be a number", field="apr")
    if not 0 <= apr <= 100:
        raise ApiError("APR must be between 0 and 100")
    return apr


def _term(n):
    """A loan's number of payments, checked against the payment cap."""
    if not 1 <= n <= MAX_PAYMENTS:
        raise ApiError(f"Number of payments must be between 1 and {MAX_PAYMENTS}")
    return n


def _apr_ppy_n(data):
    apr = _rate(data.get("apr"))
    try:
        ppy = int(data.get("payments_per_year") or 12)
        years = float(str(data.get("years") or 0).replace(",", "."))
        if not math.isfinite(years):   # ("nan" and "inf" read as numbers; audit card 30)
            raise ValueError
    except ValueError:
        raise ApiError("Payments per year and years must be numbers")
    if ppy not in FREQ_BY_PPY:
        raise ApiError("Payments per year must be 1, 2, 4, 6, 12, 24, 26 or 52")
    payments = years * ppy
    if payments <= 0.5:
        raise ApiError("Enter how many years, up to 100")
    # Past the payment cap: the cap is what's named, not the years (30 years of weekly payments is
    # under 100 years; audit card 19).
    if payments > MAX_PAYMENTS + 0.5:
        raise ApiError(f"The calculator works out up to {MAX_PAYMENTS} payments, and this loan would take more. "
                       "Try a shorter loan or paying less often.")
    return apr, ppy, int(round(payments))


def calculate(data):
    """The loan calculator: nothing is saved.

    mode "payment": the price (less a down payment or trade-in) is borrowed; gives the payment.
    mode "amount": the payment you can afford; gives what you can borrow, and with the down
    payment, the price you can afford.

    The summary is read from the schedule itself (audit card 19): the count is its rows, the total
    their sum, the payoff date the last one's. final_payment: the last payment, which takes what
    rounding left over. term: the payments asked for, what "Set up this loan" starts from (the
    schedule can only be shorter: a tiny payment rounded up to the cent can finish early).
    never_ends: the payment doesn't cover the interest, so there are no such figures (card 23)."""
    apr, ppy, n = _apr_ppy_n(data)
    down = typed_amount(data.get("down") or 0, "Down payment or trade-in", "+", "A down payment can't be negative.")
    if (data.get("mode") or "payment") == "amount":
        payment = typed_amount(data.get("payment"), "Payment I can afford", "+", "A payment can't be negative.")
        if not payment:
            raise ApiError("Enter the payment you can afford")
        amount = principal_for(payment, apr, ppy, n)
        price = amount + down
    else:
        price = typed_amount(data.get("price"), "Price or loan amount", "+", "A price can't be negative.")
        if not price:
            raise ApiError("Enter the price or loan amount")
        amount = max(0, price - down)
        payment = calc_payment(amount, apr, ppy, n) if amount else 0
    # The first payment (finding 70, Mike's design): on the date given, the rest following it; blank is
    # today, as before (most people want the payment, not the dates).
    first = parse_date(data["first_payment"], "first payment date") if str(data.get("first_payment") or "").strip() \
        else dt.date.today()
    rows = schedule(amount, apr, ppy, payment, first, first.day, term=n)
    sm = _summary(rows, amount)
    never = sm["never_ends"]
    # (the Tools page shows these too: its payoff date and the amortization schedule)
    return {"apr": apr, "payments_per_year": ppy, "term": n, "payment": payment, "amount": amount,
            "down": down, "price": price, "never_ends": never,
            "num_payments": None if never else sm["payments_left"], "interest": None if never else sm["interest"],
            "total": None if never else sm["total"], "payoff_date": sm["payoff_date"],
            "final_payment": rows[-1]["payment"] if rows else None,
            "schedule": rows, "first_payment": first.isoformat(),
            # (finding 77: the down payment meets the price, so there's nothing to borrow; said, not refused)
            "covered": (data.get("mode") or "payment") != "amount" and price > 0 and down >= price}


def converted_payment(payment, ppy, new_ppy):
    """The payment for paying new_ppy times a year instead of ppy: the same amount a year,
    except monthly to every other week, which pays half the monthly payment each time
    (26 halves: one extra monthly payment a year, the usual "biweekly" plan)."""
    if ppy == 12 and new_ppy == 26:
        return int(round(payment / 2))
    return int(round(payment * ppy / new_ppy))


EVERY_PPY = (12, 4, 2, 1)   # how often a repeating extra can come: times a year


def _phase(start, anchor, ppy, new_ppy, today):
    """When a loan's next payment is due on `start`, how paying new_ppy times a year begins (Mike's
    ruling, 2026-12-25): (date of the first payment, whether it's still the loan's regular one).

    Twice a month or every other week splits a monthly payment in halves, and each due date must be
    met in full: the first half lands one split period before the next due date, the other on it.
    With no room left for that first half (its day is already past), the next payment is the regular
    full one on its due date, and the halves follow it. Any other change starts on the due date."""
    if ppy != 12 or new_ppy not in (24, 26):
        return start, False
    freq = FREQ_BY_PPY[new_ppy]
    half = prev_occurrence(start, freq, anchor)
    # (a next payment moved off the loan's usual day has no half landing on it: paid in full too)
    if half < today or next_occurrence(half, freq, anchor) != start:
        return start, True
    return half, False


def _extra_every(data, start, stream_start, today):
    """The repeating extra of a what-if as schedule() takes it, or None: an amount, the date it
    starts (the next payment's when left out) and how many times a year it comes. Started before
    today, it counts from the first payment worked out (stream_start) on: what came due before that
    was never paid, so it's left out (Mike's ruling, 2026-12-25)."""
    amount = typed_amount(data.get("extra_every") or 0, "Extra toward principal, repeating", "+", "An extra payment can't be negative.")
    if not amount:
        return None
    try:
        times = int(data.get("extra_every_ppy") or 12)
    except ValueError:
        times = 0
    if times not in EVERY_PPY:
        raise ApiError("A repeating extra comes monthly, quarterly, every 6 months or yearly")
    first = parse_date(data["extra_every_date"], "date the extra starts") if data.get("extra_every_date") else start
    freq, due = FREQ_BY_PPY[times], first
    while first < today and due < stream_start:
        due = next_occurrence(due, freq, first.day)
    return amount, due, freq, first.day


def what_if(store, aid, data, today=None):
    """The loan as it is against the same loan with other payments; nothing is saved."""
    today = today or dt.date.today()
    loan, owed, start, anchor, _, left = _plan(store, aid)
    apr, ppy, pay = loan["apr"], loan["payments_per_year"], loan["payment"]
    try:
        new_ppy = int(data.get("payments_per_year") or ppy)
    except ValueError:
        raise ApiError("Payments per year must be a number")
    if new_ppy not in FREQ_BY_PPY:
        raise ApiError("Payments per year must be 1, 2, 4, 6, 12, 24, 26 or 52")
    usual = pay if new_ppy == ppy else converted_payment(pay, ppy, new_ppy)
    new_pay = typed_amount(data["payment"], "Each payment (principal + interest)", "+", "A payment can't be negative.") if data.get("payment") not in (None, "") \
        else usual
    extra_each = typed_amount(data.get("extra_each") or 0, "Extra toward principal with every payment", "+", "An extra payment can't be negative.")
    extra_once = typed_amount(data.get("extra_once") or 0, "Extra toward principal, once", "+", "An extra payment can't be negative.")
    once_date = parse_date(data["extra_once_date"], "date of the extra payment") if data.get("extra_once_date") else None
    begin, full = _phase(start, anchor, ppy, new_ppy, today)
    every = _extra_every(data, start, begin, today)
    now = schedule(owed, apr, ppy, pay, start, anchor, term=left)
    was = _summary(now, owed)
    # Paying at least as much keeps to the loan's term; paid at another frequency, it ends no later than
    # the loan as it is would. Paying less is asking how much longer it takes, so there it's an outcome.
    keeps = new_pay + extra_each >= usual
    term = left if keeps and new_ppy == ppy else None
    until = dt.date.fromisoformat(was["payoff_date"]) if keeps and new_ppy != ppy and now and not was["never_ends"] else None
    def with_once(once):
        return schedule(owed, apr, new_ppy, new_pay, begin, anchor, extra_each=extra_each,
                        extra_once=once, extra_once_date=once_date, term=term, extra_every=every,
                        until=until, first=(pay, ppy) if full else None)
    then = with_once(extra_once)
    return {"owed": owed, "apr": apr, "start": start.isoformat(), "extra_once": extra_once,
            "now": {**was, "payment": pay, "payments_per_year": ppy},
            "then": {**_summary(then, owed), "payment": new_pay, "payments_per_year": new_ppy,
                     "extra_once_applied": not extra_once or then != with_once(0)},
            "schedule": then[:1200]}


def refinance(store, aid, data):
    """Should this loan be refinanced? What's owed now, at a new rate over a new term (the payments
    left when not given), against the loan as it is; nothing is saved. The closing costs are paid in
    cash. The new loan is paid as often as this one, from the same next payment date.

    saving: this payment less the new one. needed: how many payments of saving reach the closing
    costs (None when there's no saving). even: that payment, when the new loan lasts that long and the
    refinance doesn't lose money in all (a net below zero has no break-even point).

    saved: the interest saved over the whole life of both loans; net: that less the closing costs
    (either may be negative). life: how much more (or less, negative) the new loan costs over its
    life, closing costs apart, when its term isn't what this loan has left. All three are measured
    against keeping this loan as it is with no extra payment, and None if it would never be paid off.

    rolled: the same refinance with the closing costs borrowed in the new loan instead of paid in
    cash (Mike's ruling, 2026-12-26), its saved the same measure: this loan's total less its own.
    None without closing costs. Everything above is about the one paid in cash."""
    loan, owed, start, anchor, _, left = _plan(store, aid)
    ppy, pay = loan["payments_per_year"], loan["payment"]
    if owed <= 0:
        raise ApiError("Nothing is owed on this loan")
    apr = _rate(data.get("apr"))
    now = schedule(owed, loan["apr"], ppy, pay, start, anchor, term=left)
    try:
        n = _term(int(data.get("num_payments") or left or len(now)))
    except ValueError:
        raise ApiError("Number of payments must be a whole number")
    costs = typed_amount(data.get("costs") or 0, "Closing costs", "+", "Closing costs can't be negative.")
    new_pay = calc_payment(owed, apr, ppy, n)
    then = schedule(owed, apr, ppy, new_pay, start, anchor, term=n)
    saving = pay - new_pay
    needed = max(1, -(-costs // saving)) if saving > 0 else None
    was, new = _summary(now, owed), _summary(then, owed)
    endless = was["never_ends"] or new["never_ends"]
    saved = None if endless else was["interest"] - new["interest"]
    net = None if endless else saved - costs
    even = needed and needed <= len(then) and not (net is not None and net < 0)
    rolled = None
    if costs:
        roll_pay = calc_payment(owed + costs, apr, ppy, n)
        roll = _summary(schedule(owed + costs, apr, ppy, roll_pay, start, anchor, term=n), owed + costs)
        rolled = {**roll, "payment": roll_pay, "payments_per_year": ppy, "apr": apr,
                  "saved": None if was["never_ends"] or roll["never_ends"] else was["total"] - roll["total"]}
    return {"owed": owed, "costs": costs, "saving": saving, "needed": needed, "rolled": rolled,
            "saved": saved, "net": net,
            "life": None if endless or n == len(now) else new["total"] - was["total"],
            "even": {"n": needed, "date": then[needed - 1]["date"]} if even else None,
            "now": {**was, "payment": pay, "payments_per_year": ppy, "apr": loan["apr"]},
            "then": {**new, "payment": new_pay, "payments_per_year": ppy, "apr": apr}}


def payment_dates_until(first, ppy, until):
    """How many payments fall on or before `until`, and the first one after it."""
    freq = FREQ_BY_PPY.get(ppy, "Monthly")
    d, k = first, 0
    while d <= until and k < 5000:
        k += 1
        d = next_occurrence(d, freq, first.day)
    return k, d


def _terms(store, data, aid=None):
    original = typed_amount(data.get("original_amount"), "Loan amount (principal)", "+", "A loan amount can't be negative.")
    if not original:
        raise ApiError("Enter the loan amount")
    apr = _rate(data.get("apr"))   # (finding 67: "5,5" is 5.5; blank is refused, not 0%)
    try:
        ppy = int(data.get("payments_per_year") or 12)
        n = int(data.get("num_payments") or 0)
    except ValueError:
        raise ApiError("Payments per year and number of payments must be numbers")
    if ppy not in FREQ_BY_PPY:
        raise ApiError("Payments per year must be 1, 2, 4, 6, 12, 24, 26 or 52")
    _term(n)
    first = parse_date(data.get("first_payment") or dt.date.today().isoformat(), "first payment date")
    mode = data.get("payment_mode") or "calc"
    payment = calc_payment(original, apr, ppy, n) if mode == "calc" else typed_amount(data.get("payment"), "Use this amount", "+", "A payment can't be negative.")
    if not payment:
        raise ApiError("Enter the payment amount")
    def opt_int(k):
        v = data.get(k)
        return int(v) if v not in (None, "", 0, "0") else None
    was = store.q1("SELECT pay_from_account_id FROM loans WHERE account_id=?", (aid,)) if aid else None
    for k in ("escrow_account_id", "pay_from_account_id"):
        if k == "pay_from_account_id" and was and was[k] and was[k] == opt_int(k) and was[k] in store.details_only_cards():
            continue   # (its card is kept as details only since: the payment only reminds, and the loan can still be changed)
        field = "escrow_to" if k == "escrow_account_id" else k
        if opt_int(k) and not store.q1("SELECT 1 FROM accounts WHERE id=?", (opt_int(k),)):
            raise ApiError("Choose one of your accounts", field=field)
        store.refuse_physical([opt_int(k)], field)
    return {"original_amount": original, "apr": apr, "payments_per_year": ppy, "num_payments": n,
            "first_payment": first.isoformat(), "payment_mode": mode, "payment": payment,
            "escrow": typed_amount(data.get("escrow") or 0, "Escrow per payment", "+", "Escrow can't be negative."),
            "escrow_category_id": opt_int("escrow_category_id"), "escrow_account_id": opt_int("escrow_account_id"),
            "interest_category_id": opt_int("interest_category_id"),
            "pay_from_account_id": opt_int("pay_from_account_id"),
            "payee": (data.get("payee") or "").strip()}


# ----- a loan made with what it buys (Mike's design, 2026-12-24) ---------------------------------
# The purchase is one total, or a price (what the asset is worth) and named fees (each spending in a
# category, on the loan only). Less what a sold asset puts toward it and a down payment, plus one
# existing loan's or line of credit's balance rolled in, that's what the new loan opens owing. Its
# register shows each piece: the opening balance is the price less the sold asset's part; the fees,
# the down payment and the balance rolled in (both transfers) are entries dated the same day.
def purchase_figures(store, p, date, currency, toward=0, paid=0, skip=()):
    """What a purchase comes to, checked; nothing is written. toward: what a sold asset puts toward
    it; paid: what the same sale pays on the loan rolled in, not recorded yet; skip: entries already
    recorded for this purchase or its sale, left out of what that loan owes (all cents)."""
    mode = p.get("mode")
    if mode not in ("simple", "itemized"):
        raise ApiError("Choose one total price, or the price and each fee", field="pur_mode")
    price = typed_amount(p.get("price"), "Price", "+", "A price can't be negative.") if p.get("price") not in (None, "") else 0
    if not price:
        raise ApiError("Enter the price", field="pur_price")
    fees = []
    for f in (p.get("fees") or []) if mode == "itemized" else []:
        name = str(f.get("name") or "").strip()
        amt = typed_amount(f.get("amount") or 0, "Fee", "+", "A fee can't be negative.")
        if not amt and not name:
            continue   # (a blank row)
        if not name or not amt:
            raise ApiError("Each fee needs a name and an amount", field="pur_fees")
        cat = store.q1("SELECT id FROM categories WHERE id=?", (int(f.get("category_id") or 0),))
        if not cat:
            raise ApiError(f"Choose a category for {name}", field="pur_fees")
        fees.append({"name": name, "category_id": cat["id"], "amount": amt})
    down = typed_amount(p.get("down") or 0, "Down payment", "+", "A down payment can't be negative.")
    src = store.money_account(p.get("down_account_id"), currency, "pur_from") if down else None
    roll = None
    if int(p.get("roll_from") or 0):
        a = store.q1("SELECT id, name, type, currency, closed, details FROM accounts WHERE id=?", (int(p["roll_from"]),))
        marks = ",".join("?" * len(skip))
        mine = store.q1(f"SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE account_id=? AND id IN ({marks})",
                        [a["id"]] + list(skip))["s"] if a and skip else 0
        if not a or a["type"] not in store.LINKABLE or (a["closed"] and not mine):
            raise ApiError("Choose an open loan or line of credit to roll in", field="pur_roll")
        store.same_currency(a, currency, "pur_roll")
        if date > dt.date.today().isoformat():
            raise ApiError("A balance is rolled in today or earlier, not on a day still to come", field="pur_roll")
        if json.loads(a["details"] or "{}").get("pay_from_env_id"):
            raise ApiError(f"{a['name']} is paid automatically from another environment. Turn that off in its account "
                           "details first.", field="pur_roll")
        if store.q1(f"SELECT 1 FROM transactions WHERE account_id=? AND date>? AND id NOT IN ({marks})",
                    [a["id"], date] + list(skip)):
            raise ApiError(f"{a['name']} has entries dated after {date}, so its balance can't be rolled in on that day",
                           field="pur_roll")
        amount = -(store.balance_walk(a["id"]) - mine) - paid
        if amount <= 0:
            raise ApiError(f"{a['name']} owes nothing, so there's no balance to roll in", field="pur_roll")
        roll = {"account_id": a["id"], "name": a["name"], "amount": amount}
    cost = price + sum(f["amount"] for f in fees)
    return {"mode": mode, "price": price, "fees": fees, "cost": cost, "toward": toward, "down": down,
            "down_account_id": src and src["id"], "down_name": src and src["name"], "roll": roll,
            "owed": cost - toward - down + (roll["amount"] if roll else 0)}


def buy(store, data, asset, asset_id=None, aid=None, toward=0, lines=None, skip=()):
    """Write an asset and the loan it's bought with (run inside store.atomic()): both accounts, the
    link, and the entries of its purchase. data: the loan's form, with `purchase`. asset_id and aid:
    the accounts when they're there already (a sale edited). lines(wanted): writes the entries
    ({part: entry}); left out, they're new ones."""
    date = parse_date(asset.get("opening_date") or dt.date.today().isoformat(), "As of").isoformat()
    currency = store.q1("SELECT currency FROM accounts WHERE id=?", (asset_id,))["currency"] if asset_id \
        else asset.get("currency") or store.money_settings()["home"]
    fig = purchase_figures(store, data["purchase"], date, currency, toward=toward, skip=skip)
    if fig["owed"] <= 0:
        raise ApiError("That covers the whole cost, so there's nothing to borrow", field="pur_down")
    asset = dict(asset, opening_balance=f"{fig['price'] / 100:.2f}")
    terms = dict(data, currency=currency, start_date=date)

    def loan(new_id):
        lid = save(store, terms, aid, opening=fig)
        store.link_asset(lid, new_id)
        return lid
    if asset_id:
        store.save_account(asset, asset_id)
        lid = loan(asset_id)
    else:
        asset_id, lid = store.save_with_asset(asset, loan, data.get("name"))
    (lines or (lambda wanted: [store.write_part(k, tx) for k, tx in wanted.items()]))(purchase_lines(fig, lid, date))
    if fig["roll"]:
        store.retire_debt(fig["roll"]["account_id"])
    return asset_id, lid, fig


def purchase_lines(fig, lid, date):
    """The entries of a purchase in its loan's register: {part: entry}."""
    out = {f"fee:{i}": {"account_id": lid, "date": date, "payee": f["name"], "amount_cents": -f["amount"],
                        "category_id": f["category_id"]} for i, f in enumerate(fig["fees"])}
    if fig["down"]:
        out["down"] = {"account_id": fig["down_account_id"], "date": date, "memo": "Down payment",
                       "amount_cents": -fig["down"], "transfer_account_id": lid}
    if fig["roll"]:   # (in the old loan's register it reads "Transfer from <the new loan>")
        out["roll"] = {"account_id": lid, "date": date, "memo": "Balance rolled into the new loan",
                       "amount_cents": -fig["roll"]["amount"], "transfer_account_id": fig["roll"]["account_id"]}
    return out


def preview(store, data, aid=None):
    """What the form would create: payment, payments made so far, balance owed now. With a purchase,
    what it comes to line by line (`opening`), and the payment on what's borrowed."""
    p = data.get("purchase")
    if p:
        cents = lambda k: typed_amount(p.get(k) or 0, "Amount", "+")   # noqa: E731
        date = parse_date(data.get("start_date") or dt.date.today().isoformat(), "As of").isoformat()
        # (an edited sale: what it recorded already is left out, and what's typed now stands for it)
        skip = [r["id"] for r in store.q("SELECT id FROM transactions WHERE sale_id=?", (int(p.get("sale_id") or 0),))]
        fig = purchase_figures(store, p, date, data.get("currency") or store.money_settings()["home"],
                               toward=cents("toward"), paid=cents("paid"), skip=skip)
        out = {"opening": fig}
        if fig["owed"] > 0 and data.get("apr") not in (None, "") and data.get("num_payments"):
            t = _terms(store, dict(data, original_amount=f"{fig['owed'] / 100:.2f}"))
            out.update(t, payments_made=0, balance_now=fig["owed"], next_payment_date=t["first_payment"], start_default=date)
        return out
    t = _terms(store, data, aid)
    first = dt.date.fromisoformat(t["first_payment"])
    # Payments dated before today count as made; one due today is still to record.
    made, nxt = payment_dates_until(first, t["payments_per_year"], dt.date.today() - dt.timedelta(days=1))
    made = min(made, t["num_payments"])
    rows = schedule(t["original_amount"], t["apr"], t["payments_per_year"], t["payment"], first, first.day,
                    limit=max(made, 1), term=t["num_payments"])
    if not made:
        owed = t["original_amount"]
    else:
        owed = rows[min(made, len(rows)) - 1]["balance"] if rows else t["original_amount"]
    return {**t, "payments_made": made, "balance_now": owed, "next_payment_date": nxt.isoformat(),
            "start_default": start_default(data, first).isoformat()}


def start_default(data, first):
    """What the loan form's Start date starts as: today when a current balance owed is typed (an
    existing loan: that's today's balance), else the day before the first payment (a new loan: the
    money arrived just before payments begin). The person can set any date."""
    return dt.date.today() if data.get("balance_now") not in (None, "") else first - dt.timedelta(days=1)


def save(store, data, aid=None, opening=None):
    """Create or change a loan account with its terms and its scheduled payment. `opening`: the figures
    of the purchase it's made with (see buy): what it opens owing, and its first payment, are theirs.

    The loan's start date (audit finding 52, Mike's ruling: "The Loan should have a start date
    associated with it. That's the date that the loan needs to start showing up in calculations.")
    is the account's opening date, chosen on the form (`start_date`), never derived from the payment
    schedule: the loan counts in balances, net worth, equity and the forecast from that day. Left
    out, a new loan starts on start_default's date; a changed loan keeps its date unless a new
    balance owed is typed (then today, the balance's own date). A changed start date always re-dates
    the opening balance, even with the balance untouched. The schedule still reads the balance owed
    as standing just before the next payment: that reading doesn't depend on this date."""
    name = (data.get("name") or "").strip()
    if not name:
        raise ApiError("A loan needs a name")
    if opening:
        data = {k: v for k, v in data.items() if k not in ("purchase", "balance_now")}
        data["original_amount"] = f"{opening['owed'] / 100:.2f}"
    t = _terms(store, data, aid)
    p = preview(store, data, aid)
    start = parse_date(data["start_date"], "start date") if data.get("start_date") not in (None, "") else None
    with store.lock:
        typed = data.get("balance_now") not in (None, "")
        owed_now = typed_amount(data["balance_now"], "Balance owed now", "+", "The balance owed can't be negative.") if typed else p["balance_now"]
        first = dt.date.fromisoformat(t["first_payment"])
        nxt = first if opening else dt.date.fromisoformat(p["next_payment_date"])
        acct = {"name": name, "type": data.get("type") or "Loan", "notes": data.get("notes") or "",
                "favorite": data.get("favorite"), "closed": data.get("closed")}
        if aid:
            old = store.account(aid)
            # (what the loan form doesn't ask about stays as it was: notes, favorite, closed)
            for k in ("notes", "favorite", "closed"):
                if k not in data:
                    acct[k] = old.get(k)
            # A typed balance owed is what's owed once everything already in the account is counted
            # (payments, interest charges, fees, adjustments; audit card 21): the opening balance is
            # set so the two together come to exactly that figure. The entries stay as they are.
            recorded = old["balance"] - old["opening_balance"]
            acct["opening_balance"] = f"{(-owed_now - recorded if typed else old['opening_balance']) / 100:.2f}"
            if opening:   # (the rest of it is entries: see purchase_lines)
                acct["opening_balance"] = f"{(opening['toward'] - opening['price']) / 100:.2f}"
            acct["opening_date"] = (start or (dt.date.today() if typed else None) or
                                    dt.date.fromisoformat(old["opening_date"])).isoformat()
            store.save_account(acct, aid)
        else:
            acct["opening_balance"] = f"{(opening['toward'] - opening['price'] if opening else -owed_now) / 100:.2f}"
            if opening:
                acct["currency"] = data.get("currency")
            acct["opening_date"] = (start or start_default(data, first)).isoformat()
            aid = store.save_account(acct)
        cols = list(t.keys())
        store.db.execute(f"INSERT INTO loans(account_id,{','.join(cols)}) VALUES(?{',?' * len(cols)}) "
                         f"ON CONFLICT(account_id) DO UPDATE SET " + ",".join(f"{c}=excluded.{c}" for c in cols),
                         [aid] + [t[c] for c in cols])
        if opening:
            store.db.execute("UPDATE loans SET purchase=? WHERE account_id=?", (json.dumps(opening), aid))
        # (a closed loan's payment isn't scheduled again)
        if not store.account(aid)["closed"] or store.q1("SELECT 1 FROM bills WHERE loan_account_id=? AND active=1", (aid,)):
            _sync_bill(store, aid, t, nxt)
        store._commit()
        store.changed()
    return aid


def _sync_bill(store, aid, t, next_date):
    """Keep one scheduled 'loan payment' item for the loan (shown in Bills and Home), paid from the account
    the loan says. With none it only reminds (see Store.reminder_only): a schedule there is never erased
    here (Mike's ruling, 2026-12-28), and none is made."""
    bill = store.q1("SELECT * FROM bills WHERE kind='loan' AND loan_account_id=?", (aid,))
    if not bill and not t["pay_from_account_id"]:
        return
    name = store.q1("SELECT name FROM accounts WHERE id=?", (aid,))["name"]
    vals = (t["payee"] or name, t["pay_from_account_id"], t["payment"] + t["escrow"],
            FREQ_BY_PPY[t["payments_per_year"]], dt.date.fromisoformat(t["first_payment"]).day)
    if bill:
        # Keep the bill's own next date (it moves as payments are recorded).
        store.db.execute("UPDATE bills SET payee=?, account_id=?, amount=?, frequency=?, anchor_day=? "
                         "WHERE id=?", vals + (bill["id"],))
        # (a stopped one is scheduled again only by an account to pay it; a reminder has no register to be recorded in)
        store.db.execute("UPDATE bills SET active=1 WHERE id=?" if t["pay_from_account_id"] else
                         "UPDATE bills SET auto_enter=0 WHERE id=?", (bill["id"],))
    else:
        store.db.execute("INSERT INTO bills(kind,payee,account_id,amount,frequency,next_date,anchor_day,"
                         "loan_account_id,memo) VALUES('loan',?,?,?,?,?,?,?,'')",
                         vals[:4] + (next_date.isoformat(), vals[4], aid))


def suggest(store, aid, today=None):
    """Loan terms for a loan account that has none yet (brought in from another program),
    worked out from its own register: the rate from its details, the lender, the payments
    (each one whole: when the money came as part of a split payment, the whole payment), how
    often, where they come from, and the first one. A starting point for the person to check
    against a statement; nothing is saved."""
    today = today or dt.date.today()
    acc = store.account(aid)
    det = acc.get("details") or {}
    owed = max(0, -acc["balance"])
    rows = store.q("SELECT t.date, t.amount, o.account_id AS from_acct, o.group_id AS from_group "
                   "FROM transactions t LEFT JOIN transactions o ON o.id=t.transfer_id "
                   "WHERE t.account_id=? AND t.amount>0 ORDER BY t.date, t.id", (aid,))
    pays = []
    for r in rows:
        amt = r["amount"]
        if r["from_group"]:
            g = store.q1("SELECT SUM(amount) AS s FROM transactions WHERE group_id=? AND account_id=?",
                         (r["from_group"], r["from_acct"]))
            amt = abs(g["s"] or 0) or amt
        pays.append({"date": r["date"], "amount": amt, "from": r["from_acct"]})
    recent = pays[-6:]
    common = lambda xs: max(set(xs), key=xs.count) if xs else None   # noqa: E731
    payment = common([p["amount"] for p in recent]) or 0
    freq, _ = guess_frequency(sorted({p["date"] for p in pays}))
    ppy = PPY_BY_FREQ.get(freq, 12)
    try:
        apr = float(det.get("interest_rate") or 0)
    except (TypeError, ValueError):
        apr = 0.0
    if pays:
        first = pays[0]["date"]
    else:
        first = (dt.date.fromisoformat(acc["opening_date"]) + dt.timedelta(days=30)).isoformat() \
            if acc.get("opening_date") else today.isoformat()
    left = len(schedule(owed, apr, ppy, payment, today, today.day)) if payment and owed else 0
    # The term is counted as the loan's schedule counts it (_plan): the payment dates gone by, then
    # those left. Counting the payments found instead would end the term early when some are missing.
    gone, _ = payment_dates_until(dt.date.fromisoformat(first), ppy, today - dt.timedelta(days=1))
    return {"original_amount": abs(acc.get("opening_balance") or 0) or owed, "apr": apr, "payments_per_year": ppy,
            "num_payments": max(1, min(MAX_PAYMENTS, gone + left)) if (pays or left) else 360,
            "first_payment": first, "payment_mode": "fixed" if payment else "calc", "payment": payment,
            "payee": det.get("institution") or "", "pay_from_account_id": common([p["from"] for p in recent if p["from"]]),
            "found_payments": len(pays)}


def _plan(store, aid):
    """The loan's terms, what is owed now, its next payment date and payment day, its bill, and how
    many payments its term still has from that date (None once the term is over)."""
    loan = store.q1("SELECT * FROM loans WHERE account_id=?", (aid,))
    if not loan:
        raise ApiError("This account has no loan details", 404)
    owed = max(0, -store.account(aid)["balance"])
    bill = store.q1("SELECT * FROM bills WHERE kind='loan' AND loan_account_id=? AND active=1", (aid,))
    if bill:
        start = dt.date.fromisoformat(bill["next_date"])
    else:
        _, start = payment_dates_until(dt.date.fromisoformat(loan["first_payment"]), loan["payments_per_year"],
                                      dt.date.today() - dt.timedelta(days=1))
    first = dt.date.fromisoformat(loan["first_payment"])
    gone, _ = payment_dates_until(first, loan["payments_per_year"], start - dt.timedelta(days=1))
    left = loan["num_payments"] - gone
    return loan, owed, start, first.day, bill, left if left > 0 else None


def get(store, aid):
    loan, owed, start, anchor, bill, left = _plan(store, aid)
    acc = store.account(aid)
    rows = schedule(owed, loan["apr"], loan["payments_per_year"], loan["payment"], start, anchor, term=left)
    principal, interest = split_payment(owed, loan["apr"], loan["payments_per_year"], loan["payment"], final=left == 1)
    # Interest paid: the payments' lines in the loan's interest category. With no such category pay()
    # leaves that line uncategorized, so those are summed (audit card 22), not the principal (a
    # transfer) and not escrow the lender holds, uncategorized too but labelled as pay() writes it.
    paid = store.q1(
        "SELECT COALESCE(SUM(CASE WHEN t.category_id=? OR (? IS NULL AND t.category_id IS NULL AND "
        "t.transfer_id IS NULL AND COALESCE(t.memo,'') NOT LIKE 'Escrow%') THEN -t.amount END),0) AS interest, "
        "COUNT(DISTINCT t.group_id) AS payments FROM transactions t WHERE t.group_id IN "
        "(SELECT p.group_id FROM transactions p JOIN transactions q ON q.id=p.transfer_id "
        " WHERE q.account_id=? AND p.group_id IS NOT NULL)",
        (loan["interest_category_id"], loan["interest_category_id"], aid))
    names = {a["id"]: a["name"] for a in store.accounts()}
    cats = {c["id"]: c["full_name"] for c in store.categories()}
    return {**loan, "purchase": json.loads(loan["purchase"]) if loan["purchase"] else None, "account": acc, "owed": owed,
            "bill": bill and dict(bill, reminder=store.reminder_only(bill)),
            "next": {"date": start.isoformat(), "principal": principal, "interest": interest,
                     "escrow": loan["escrow"] if owed else 0,
                     "total": principal + interest + (loan["escrow"] if owed else 0)},
            "payments_left": len(rows), "payoff_date": rows[-1]["date"] if rows else None,
            "total_interest_left": sum(r["interest"] for r in rows),
            "interest_paid": paid["interest"], "payments_recorded": paid["payments"],
            "never_ends": owed > 0 and not rows,
            "schedule": rows[:600],
            "pay_from_name": names.get(loan["pay_from_account_id"]),
            "escrow_account_name": names.get(loan["escrow_account_id"]),
            "escrow_category_name": cats.get(loan["escrow_category_id"]),
            "interest_category_name": cats.get(loan["interest_category_id"])}


def _amounts(info, data):
    """One payment's principal, interest and escrow (cents): what's typed, else the next payment's own."""
    def amount(key):
        v = data.get(key)
        return typed_amount(v, key.capitalize(), "+", "Payment amounts can't be negative.") if v not in (None, "") else info["next"][key]
    principal = amount("principal")
    if principal > info["owed"]:   # (only a typed one can be: the default is capped; audit card 25)
        raise ApiError(f"This loan owes {info['owed'] / 100:,.2f}, so the principal can't be more than that", field="principal")
    interest, escrow = amount("interest"), amount("escrow")
    if principal + interest + escrow == 0:
        raise ApiError("Nothing to pay")
    return principal, interest, escrow


def pay_outside(store, aid, data):
    """A payment made with money that isn't in any account here (a loan payment that only reminds, marked
    paid; Mike's ruling, 2026-12-28): the principal lowers what's owed, in the loan's own register, and the
    escrow goes into its account when one is set. Interest, and escrow with no account, are only in the
    total. data: as pay()'s, with its date. Run inside store.atomic()."""
    info = get(store, aid)
    principal, interest, escrow = _amounts(info, data)
    payee = (data.get("payee") or info["payee"] or info["account"]["name"]).strip()
    memo = (data.get("memo") or "").strip()

    def entry(account_id, cents, part):
        return store.save_transaction({"account_id": account_id, "date": data["date"], "payee": payee, "amount_cents": cents,
                                       "memo": part + (f" · {memo}" if memo else "")})
    to = info["escrow_account_id"] if escrow else None
    # (an escrow account in another currency is refused, as pay() refuses it)
    credit = store._received(aid, to, -escrow, None) if to else 0
    return {"principal_id": entry(aid, principal, "Principal") if principal else None,
            "escrow_id": entry(to, credit, "Escrow") if to else None, "total": principal + interest + escrow}


def pay(store, aid, data=None):
    """Record one payment: principal to the loan, interest and escrow as expenses,
    all from the paying account, kept together as one group."""
    data = data or {}
    loan = store.q1("SELECT * FROM loans WHERE account_id=?", (aid,))
    if not loan:
        raise ApiError("This account has no loan details", 404)
    info = get(store, aid)
    src = int(data.get("account_id") or loan["pay_from_account_id"] or 0)
    if not src or src == aid:
        raise ApiError("Choose the account the payment comes from")
    store.refuse_physical([src])
    principal, interest, escrow = _amounts(info, data)
    if escrow:   # (before any part is written)
        store.refuse_physical([loan["escrow_account_id"]])
    date = data.get("date") or info["next"]["date"]
    payee = (data.get("payee") or loan["payee"] or info["account"]["name"]).strip()
    memo = (data.get("memo") or "").strip()
    number = str(data.get("number") or "")
    with store.lock:
        gid = (store.q1("SELECT COALESCE(MAX(group_id),0)+1 AS g FROM transactions")["g"])
        ids = []
        def line(amount_cents, part, **kw):
            tx = {"account_id": src, "date": date, "payee": payee, "number": number,
                  "memo": f"{part}" + (f" · {memo}" if memo else ""), "amount_cents": -amount_cents}
            tx.update(kw)
            ids.append(store.save_transaction(tx))
        if principal:
            line(principal, "Principal", transfer_account_id=aid)
        if interest:
            line(interest, "Interest", category_id=loan["interest_category_id"])
        if escrow:
            if loan["escrow_account_id"] and loan["escrow_account_id"] != src:
                line(escrow, "Escrow", transfer_account_id=loan["escrow_account_id"])
            else:
                line(escrow, "Escrow", category_id=loan["escrow_category_id"])
        marks = ",".join("?" * len(ids))
        store.db.execute(f"UPDATE transactions SET group_id=? WHERE id IN ({marks})", [gid] + ids)
        store._commit()
        store.changed()
    return {"group_id": gid, "ids": ids, "principal": principal, "interest": interest, "escrow": escrow,
            "total": principal + interest + escrow}
