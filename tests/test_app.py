"""Checks for the money rules and the backups (run: python -m unittest discover -s tests)."""

import base64
import datetime as dt
import gzip
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import time
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from moneyapp.backup import BackupManager  # noqa: E402
from moneyapp.demo import load_sample  # noqa: E402
from moneyapp.server import App, make_server  # noqa: E402
from moneyapp.store import ApiError, Store, add_months, next_occurrence  # noqa: E402
from moneyapp.system import System, check_password  # noqa: E402
from moneyapp import fileio  # noqa: E402


class FakeDav(BaseHTTPRequestHandler):
    """Just enough WebDAV (like Nextcloud) to test uploads, listing, pruning and restore."""
    files = {}
    folders = {"/"}
    auth = "Basic " + base64.b64encode(b"me:secret").decode()

    def log_message(self, *a):
        pass

    def _ok(self):
        if self.headers.get("Authorization") != self.auth:
            self.send_response(401); self.end_headers(); return False
        return True

    def _end(self, code, body=b""):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # Like Nextcloud: only the user's own files area can be looked at or changed;
    # above it (/remote.php/, /remote.php/dav/...) requests are refused.
    strict = False
    home = "/remote.php/dav/files/me/"

    def _above_home(self, p):
        return FakeDav.strict and len(p) < len(self.home) and self.home.startswith(p)

    def do_MKCOL(self):
        if not self._ok(): return
        p = self.path.rstrip("/") + "/"
        if self._above_home(p): return self._end(403)
        if p in self.folders: return self._end(405)
        parent = p.rstrip("/").rsplit("/", 1)[0] + "/"
        if FakeDav.strict and parent not in self.folders: return self._end(409)   # parent missing
        self.folders.add(p); self._end(201)

    def do_PUT(self):
        if not self._ok(): return
        n = int(self.headers["Content-Length"])
        folder = self.path.rsplit("/", 1)[0] + "/"
        if folder not in self.folders: return self._end(409)
        self.files[self.path] = self.rfile.read(n); self._end(201)

    corrupt = False   # serve a changed byte on download (a damaged copy on the server)

    def do_GET(self):
        if not self._ok(): return
        if self.path in self.files:
            body = self.files[self.path]
            if FakeDav.corrupt:
                body = body[:-40] + bytes([body[-40] ^ 1]) + body[-39:]
            return self._end(200, body)
        self._end(404)

    def do_DELETE(self):
        if not self._ok(): return
        self.files.pop(self.path, None); self._end(204)

    def do_PROPFIND(self):
        if not self._ok(): return
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        p = self.path.rstrip("/") + "/"
        if self._above_home(p): return self._end(403)
        if p not in self.folders: return self._end(404)
        items = [f'<d:response><d:href>{p}</d:href></d:response>']
        if self.headers.get("Depth") == "1":
            for k, v in self.files.items():
                if k.rsplit("/", 1)[0] + "/" == p:
                    items.append(f'<d:response><d:href>{k}</d:href><d:propstat><d:prop>'
                                 f'<d:getcontentlength>{len(v)}</d:getcontentlength></d:prop></d:propstat></d:response>')
        self._end(207, ('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' + "".join(items) +
                        '</d:multistatus>').encode())


class Client:
    """A browser stand-in: keeps its sign-in cookie and sends the app's header."""

    def __init__(self, base):
        import http.cookiejar
        self.base = base
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def _req(self, method, path, body=None, env=None, header=True):
        h = {"Content-Type": "application/json"}
        if header:
            h["X-HomeLedger"] = "1"
        if env:
            h["X-HomeLedger-Env"] = str(env)
        return urllib.request.Request(self.base + path, method=method, headers=h,
                                      data=json.dumps(body).encode() if body is not None else None)

    def call(self, method, path, body=None, env=None):
        with self.opener.open(self._req(method, path, body, env)) as r:
            return json.loads(r.read())

    def status(self, method, path, body=None, env=None, header=True):
        try:
            with self.opener.open(self._req(method, path, body, env, header)) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code

    def raw(self, path):
        with self.opener.open(self.base + path) as r:
            return r.read()


class MoneyTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))

    @property
    def store(self):
        # The Personal environment's money file (re-fetched: a restore reopens it).
        return self.system.store(1)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_default_categories(self):
        names = {c["full_name"] for c in self.store.categories()}
        for n in ("Groceries", "Dining Out", "Bills : Electricity", "Wages & Salary : Net Pay",
                  "Healthcare : Dental", "Not an Expense"):
            self.assertIn(n, names)
        g = next(c for c in self.store.categories() if c["full_name"] == "Groceries")
        self.assertTrue(g["in_budget"])

    def test_balances_and_transfers(self):
        a = self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "100"})
        b = self.store.save_account({"name": "Sav", "type": "Savings", "opening_balance": "0"})
        self.store.save_transaction({"account_id": a, "amount": "-25.50", "payee": "Shop"})
        t = self.store.save_transaction({"account_id": a, "amount": "-40", "transfer_account_id": b})
        self.assertEqual(self.store.account(a)["balance"], 10000 - 2550 - 4000)
        self.assertEqual(self.store.account(b)["balance"], 4000)
        self.store.save_transaction({"account_id": a, "amount": "-50", "transfer_account_id": b}, t)
        self.assertEqual(self.store.account(b)["balance"], 5000)
        self.store.delete_transaction(t)
        self.assertEqual(self.store.account(b)["balance"], 0)
        with self.assertRaises(ApiError):
            self.store.save_transaction({"account_id": a, "amount": "0"})

    def test_reconcile(self):
        a = self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "100"})
        t1 = self.store.save_transaction({"account_id": a, "amount": "-30"})
        self.store.save_transaction({"account_id": a, "amount": "-5"})
        with self.assertRaises(ApiError):
            self.store.reconcile(a, "60", None, [t1])
        self.store.reconcile(a, "70", None, [t1])
        self.assertEqual(self.store.transaction(t1)["status"], "R")

    def test_frequencies(self):
        d = dt.date(2026, 1, 31)
        self.assertEqual(next_occurrence(d, "Monthly", 31), dt.date(2026, 2, 28))
        self.assertEqual(next_occurrence(dt.date(2026, 2, 28), "Monthly", 31), dt.date(2026, 3, 31))
        self.assertEqual(next_occurrence(dt.date(2026, 1, 1), "Twice a month", 1), dt.date(2026, 1, 16))
        self.assertEqual(next_occurrence(dt.date(2026, 1, 16), "Twice a month", 1), dt.date(2026, 2, 1))
        self.assertEqual(next_occurrence(dt.date(2026, 1, 5), "Every other week", 5), dt.date(2026, 1, 19))
        self.assertIsNone(next_occurrence(d, "Only once", 31))

    def test_account_details_and_card_payment(self):
        st = self.store
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "1000",
                               "details": {"institution": "Chase", "account_number": "000123456789",
                                           "routing_number": "021000021", "website": "chase.com"}})
        d = st.account(chk)["details"]
        self.assertEqual((d["institution"], d["website"]), ("Chase", "https://chase.com"))
        for bad in ({"routing_number": "12"}, {"website": "javascript:alert(1)"}, {"interest_rate": "lots"}):
            with self.assertRaises(ApiError):
                st.save_account({"name": "X", "type": "Checking", "details": bad})
        # Editing without details (older screens) keeps them.
        st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "1000"}, chk)
        self.assertEqual(st.account(chk)["details"]["institution"], "Chase")
        # A card due on the 5th, paid from checking: one scheduled payment, kept in step.
        card = st.save_account({"name": "Visa", "type": "Credit Card",
                                "details": {"credit_limit": "5000", "due_day": "5", "auto_pay": True,
                                            "pay_from_account_id": chk, "pay_mode": "full",
                                            "track_purchases": True, "website": "https://visa.example"}})
        bills = [b for b in st.bills() if b.get("card_account_id") == card]
        self.assertEqual(len(bills), 1)
        b = bills[0]
        self.assertEqual((b["kind"], b["account_id"], b["to_account_id"], b["frequency"], b["anchor_day"]),
                         ("transfer", chk, card, "Monthly", 5))
        self.assertEqual(dt.date.fromisoformat(b["next_date"]).day, 5)
        self.assertEqual(b["pay_url"], "https://visa.example")
        groc = next(c["id"] for c in st.categories() if c["full_name"] == "Groceries")
        st.save_transaction({"account_id": card, "amount": "-80", "category_id": groc})
        st.save_transaction({"account_id": card, "amount": "-20", "category_id": groc})
        b = next(x for x in st.bills() if x.get("card_account_id") == card)
        self.assertEqual(b["amount"], 10000)                     # full balance owed
        m = dt.date.today().strftime("%Y-%m")
        cc = st.card_charges(m)
        self.assertEqual([(r["name"], r["charged"], r["owed"], r["available"]) for r in cc],
                         [("Visa", 10000, 10000, 490000)])
        # The purchases aren't "going out"; the card payment is.
        lines = st.schedule_lines(m)
        self.assertFalse(any(r["payee"] in ("", "Groceries") for r in lines if r["side"] == "out" and r["kind"] != "transfer"))
        # Due day changed: the schedule follows. Turned off: it stops.
        det = dict(st.account(card)["details"], due_day=20)
        st.save_account({"name": "Visa", "type": "Credit Card", "details": det}, card)
        self.assertEqual(next(x for x in st.bills() if x.get("card_account_id") == card)["anchor_day"], 20)
        st.save_account({"name": "Visa", "type": "Credit Card", "details": dict(det, auto_pay=False)}, card)
        self.assertFalse(any(x.get("card_account_id") == card for x in st.bills()))
        with self.assertRaises(ApiError):   # scheduling needs a due day and a paying account
            st.save_account({"name": "Visa", "type": "Credit Card", "details": {"auto_pay": True}}, card)

    def test_ofx_import(self):
        st = self.store
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "1000", "opening_date": "2030-01-01"})
        # Typed earlier by hand (2 days off the bank's date), and an automatic estimate.
        st.save_transaction({"account_id": chk, "date": "2030-01-03", "amount": "-45.10", "payee": "Gas station"})
        auto = st.save_transaction({"account_id": chk, "date": "2030-01-10", "amount": "-90", "payee": "City Power"})
        st.mark_auto(auto)
        ofx = """OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000123456789</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20300105120000<TRNAMT>-45.10<FITID>A1<NAME>SHELL OIL 123</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20300111<TRNAMT>-97.42<FITID>A2<NAME>CITY POWER &amp; LIGHT</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20300115<TRNAMT>2500.00<FITID>A3<NAME>PAYROLL<MEMO>Net pay</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>3357.48<DTASOF>20300115</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>"""
        rows, info = fileio.parse_ofx(ofx)
        # Review first: the plan changes nothing.
        plan = fileio.plan_import(st, chk, rows)
        self.assertEqual([p["action"] for p in plan], ["match", "correct", "add"])
        self.assertEqual(len(st.transactions(account_id=chk)), 2)
        self.assertEqual(st.balance_on(chk, "2030-01-15"), 100000 - 4510 - 9000)
        # Choices: a match can become a new entry instead.
        other = st.save_account({"name": "Other", "type": "Checking"})
        st.save_transaction({"account_id": other, "date": "2030-01-05", "amount": "-45.10", "payee": "Gas"})
        r = fileio.apply_import(st, other, rows, fileio.plan_import(st, other, rows), {0: "add", 2: "skip"})
        self.assertEqual((r["added"], r["matched"], r["skipped"]), (2, 0, 1))
        self.assertEqual([p["action"] for p in plan], ["match", "correct", "add"])
        self.assertEqual([(r["date"], r["amount"], r["fitid"]) for r in rows],
                         [("2030-01-05", -4510, "A1"), ("2030-01-11", -9742, "A2"), ("2030-01-15", 250000, "A3")])
        self.assertEqual(rows[1]["payee"], "CITY POWER & LIGHT")
        self.assertEqual((info["balance"], info["balance_date"], info["account_last4"]), (335748, "2030-01-15", "6789"))
        r = fileio.import_rows(st, chk, rows)
        self.assertEqual((r["added"], r["matched"], r["corrected"]), (1, 1, 1))
        txs = {t["payee"]: t for t in st.transactions(account_id=chk)}
        self.assertEqual((txs["Gas station"]["fitid"], txs["Gas station"]["status"]), ("A1", "C"))
        self.assertEqual(txs["City Power"]["amount"], -9742)         # the estimate took the bank's amount
        self.assertEqual(st.balance_on(chk, "2030-01-15"), 335748)   # matches the bank
        # The same file again: nothing changes.
        self.assertEqual(fileio.import_rows(st, chk, rows)["added"], 0)
        self.assertEqual(len(st.transactions(account_id=chk)), 3)
        # Version 2 (XML) reads the same way.
        xml = '<?xml version="1.0"?><OFX><STMTTRN><DTPOSTED>20300201</DTPOSTED><TRNAMT>-5.00</TRNAMT><FITID>B1</FITID><NAME>Cafe</NAME></STMTTRN></OFX>'
        self.assertEqual(fileio.parse_ofx(xml)[0][0]["amount"], -500)

    def test_notifications(self):
        from moneyapp.notify import Notifier
        got = []

        class FakeNtfy(BaseHTTPRequestHandler):
            def do_POST(self):
                # (like ntfy: text in the body, or a file uploaded with PUT and the text in ?message=)
                import urllib.parse as up
                n = int(self.headers.get("Content-Length") or 0)
                path, _, query = self.path.partition("?")
                body = self.rfile.read(n)
                msg = up.parse_qs(query).get("message", [None])[0]
                got.append((path, self.headers.get("Title"), self.headers.get("Authorization"),
                            msg if msg is not None else body.decode(), self.command, body[:8]))
                self.send_response(200); self.end_headers()
            do_PUT = do_POST

            def log_message(self, *a):
                pass
        srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeNtfy)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        nt = Notifier(self.system, self.dir)
        st = self.store
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "50"})
        yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
        st.save_bill({"kind": "bill", "payee": "Rent", "account_id": chk, "amount": "900",
                      "frequency": "Monthly", "next_date": yesterday})
        # An automatic item (autopay) happens by itself: no reminder, due or late.
        auto = st.save_bill({"kind": "bill", "payee": "Gym autopay", "account_id": chk, "amount": "30",
                             "frequency": "Monthly", "next_date": yesterday})
        st.set_bill_auto(auto, True, False)
        text = nt.summary()
        self.assertIn("OVERDUE", text)
        self.assertIn("Rent $900.00", text)
        self.assertNotIn("Gym autopay", text)
        self.assertIn("forecast to go below zero", text)
        # ...unless the person asks for those too.
        nt.save({"auto_due": True})
        self.assertIn("Gym autopay", nt.summary())
        nt.save({"auto_due": False})
        self.assertNotIn("Gym autopay", nt.summary())
        # Secrets are kept but never handed back; left empty, they stay.
        pub = nt.save({"ntfy": {"enabled": True, "server": f"http://127.0.0.1:{srv.server_address[1]}",
                                "topic": "ledger-x7", "token": "tok123"}})
        self.assertEqual((pub["ntfy"]["token"], pub["ntfy"]["token_set"]), ("", True))
        nt.save({"ntfy": {"token": ""}})
        self.assertEqual(nt.settings()["ntfy"]["token"], "tok123")
        # Once a day, at its hour.
        early = dt.datetime.combine(dt.date.today(), dt.time(5, 0))
        self.assertEqual(nt.tick(early), {})
        r = nt.tick(dt.datetime.combine(dt.date.today(), dt.time(9, 0)))
        self.assertEqual(r, {"admin": {"ntfy": "ok"}})
        self.assertEqual(got[0][0], "/ledger-x7")
        self.assertEqual((got[0][1], got[0][2]), ("MoneyThistle: today", "Bearer tok123"))
        self.assertIn("Rent", got[0][3])
        # (the daily summary carries the logo itself, uploaded: never an address)
        self.assertEqual((got[0][4], got[0][5][:4]), ("PUT", b"\x89PNG"))
        self.assertEqual(nt.tick(dt.datetime.combine(dt.date.today(), dt.time(10, 0))), {})   # not twice a day
        # Someone else: their own setup, for their own environments. The admin shares the
        # email server; they only give their address (and never see the password).
        uid = self.system.create_user("jo", "another-pass", "Jo", False)
        nt.save({"email": {"enabled": False, "host": "smtp.example.com", "to": "admin@example.com",
                           "password": "s3cret"}, "share_email": True})
        pub = nt.public(uid)
        self.assertTrue(pub["shared_email_available"])
        self.assertEqual(pub["email"]["password"], "")
        pub = nt.save({"email": {"enabled": True, "use_shared": True, "to": "jo@example.com"},
                       "ntfy": {"enabled": True, "server": f"http://127.0.0.1:{srv.server_address[1]}", "topic": "jo-ledger"}}, uid)
        self.assertTrue(pub["email"]["use_shared"])
        self.assertEqual(nt.settings(uid)["email"]["host"], "")     # the server is lent at sending time, not copied
        self.system.exec("INSERT OR IGNORE INTO members(env_id,user_id,role) VALUES(1,?,'viewer')", (uid,))
        self.assertIn("Rent", nt.summary(who=uid))
        self.system.exec("DELETE FROM members WHERE user_id=?", (uid,))
        self.assertEqual(nt.summary(who=uid), "")                    # only the environments Jo is in
        self.system.exec("INSERT INTO members(env_id,user_id,role) VALUES(1,?,'viewer')", (uid,))
        self.assertNotIn("Backups", nt.summary(who=uid))
        got.clear()
        r = nt.tick(dt.datetime.combine(dt.date.today(), dt.time(9, 30)))
        self.assertEqual(r[str(uid)]["ntfy"], "ok")
        self.assertEqual(got[0][0], "/jo-ledger")
        nt.save({"share_email": False})
        with self.assertRaises(ApiError):   # no shared server any more
            nt.save({"email": {"enabled": True, "use_shared": True, "to": "jo@example.com"}}, uid)
        for bad in ({"ntfy": {"enabled": True, "server": "ftp://x", "topic": "t"}},
                    {"email": {"enabled": True, "host": ""}}, {"hour": 30}):
            with self.assertRaises(ApiError):
                nt.save(bad)

    def test_same_day_order(self):
        # A withdrawal entered before the paycheck on the same day looks like the account
        # went negative; moving the paycheck earlier puts the running balance right.
        st = self.store
        a = st.save_account({"name": "Chk", "type": "Checking", "opening_balance": "100", "opening_date": "2030-01-01"})
        w = st.save_transaction({"account_id": a, "date": "2030-01-05", "amount": "-300", "payee": "Rent"})
        p = st.save_transaction({"account_id": a, "date": "2030-01-05", "amount": "1000", "payee": "Paycheck"})
        bal = lambda: {t["payee"]: t["running_balance"] for t in st.transactions(account_id=a)}
        self.assertEqual(bal()["Rent"], -20000)                      # looks negative
        st.move_transaction(p, "earlier")
        self.assertEqual(bal(), {"Paycheck": 110000, "Rent": 80000})
        self.assertEqual([t["payee"] for t in st.transactions(account_id=a)], ["Rent", "Paycheck"])  # newest first
        # A new entry that day goes last; moving past the end does nothing.
        st.save_transaction({"account_id": a, "date": "2030-01-05", "amount": "-5", "payee": "Coffee"})
        self.assertEqual(st.transactions(account_id=a)[0]["payee"], "Coffee")
        self.assertFalse(st.move_transaction(p, "earlier")["moved"])
        with self.assertRaises(ApiError):
            st.move_transaction(p, "sideways")

    def test_card_kept_by_statement(self):
        # The person's case: a new card at 0, paid from checking; the statement balance
        # goes in so the card owes it, and the payment brings it back to 0 (not positive).
        st = self.store
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000",
                               "opening_date": "2030-01-01"})
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_date": "2030-01-01",
                                "details": {"statement_day": "12", "due_day": "5", "auto_pay": True,
                                            "pay_from_account_id": chk, "pay_mode": "full", "card_mode": "statement"}})
        self.assertEqual(st.account(card)["details"]["card_mode"], "statement")
        # Paid before the statement was entered: the card went positive...
        st.save_transaction({"account_id": chk, "date": "2030-02-05", "amount": "-400", "transfer_account_id": card})
        self.assertEqual(st.account(card)["balance"], 40000)
        # ...entering the Jan 12 statement (400 owed) puts it right.
        st.enter_statement(card, "2030-01-12", "400")
        self.assertEqual(st.account(card)["balance"], 0)
        self.assertEqual(st.balance_on(card, "2030-01-12"), -40000)
        # Again for the same date replaces it, it isn't added twice.
        st.enter_statement(card, "2030-01-12", "450")
        self.assertEqual(st.account(card)["balance"], -5000)
        st.enter_statement(card, "2030-01-12", "400")
        # Editing the card's details keeps the last statement (the form doesn't send it).
        det = {k: v for k, v in st.account(card)["details"].items() if k != "last_statement"}
        st.save_account({"name": "Visa", "type": "Credit Card", "opening_date": "2030-01-01", "details": det}, card)
        self.assertEqual(st.account(card)["details"]["last_statement"]["date"], "2030-01-12")
        # Statement with the payment: Feb 12 statement 250, paid on Mar 5 through the schedule.
        bill = next(b for b in st.bills() if b.get("card_account_id") == card)
        st.db.execute("UPDATE bills SET next_date='2030-03-05' WHERE id=?", (bill["id"],)); st.db.commit()
        self.system.enter_scheduled(1, bill["id"], {"statement_balance": "250", "date": "2030-03-05"})
        self.assertEqual(st.balance_on(card, "2030-02-12"), -25000)
        self.assertEqual(st.account(card)["balance"], 0)                 # paid in full
        self.assertEqual(st.account(card)["details"]["last_statement"]["date"], "2030-02-12")
        # What's left to pay on the last statement (for the one-tap "pay the statement"), as of
        # a day in 2030 (payments dated after today aren't made yet).
        from unittest import mock
        import moneyapp.store as store_mod
        with mock.patch.object(store_mod, "today", lambda: dt.date(2030, 3, 25)):
            due = st.statement_due(card)
            self.assertEqual((due["date"], due["balance"], due["left"]), ("2030-02-12", 25000, 0))   # paid in full on Mar 5
            st.enter_statement(card, "2030-03-12", "300")
            st.save_transaction({"account_id": chk, "date": "2030-03-20", "amount": "-100", "transfer_account_id": card})
            due = st.statement_due(card)
            self.assertEqual((due["balance"], due["paid_since"], due["left"]), (30000, 10000, 20000))
        # Today (before any of it), none of those 2030 payments has been made yet.
        self.assertEqual(st.statement_due(card)["paid_since"], 0)
        self.assertIsNone(st.statement_due(chk))

    def test_statement_or_value_before_opening_date_changes_nothing(self):
        # Mike's case: a card set up owing 500 as of Nov 29, then the Nov 19 statement (450)
        # entered. A statement states a balance, it isn't a charge: the card still owes 500.
        st = self.store
        card = st.save_account({"name": "Test Card", "type": "Credit Card", "opening_balance": "-500",
                                "opening_date": "2026-11-29", "details": {"statement_day": "19", "card_mode": "statement"}})
        self.assertIsNone(st.enter_statement(card, "2026-11-19", "450"))
        self.assertEqual(st.account(card)["balance"], -50000)
        self.assertEqual(st.account(card)["details"]["last_statement"]["balance"], 45000)
        # The control case: opened before the statement, the card owes exactly the statement.
        other = st.save_account({"name": "Other Card", "type": "Credit Card", "opening_balance": "-500",
                                 "opening_date": "2026-11-01", "details": {"statement_day": "19", "card_mode": "statement"}})
        st.enter_statement(other, "2026-11-19", "450")
        self.assertEqual(st.account(other)["balance"], -45000)
        # The same for an investment's value dated before it was opened.
        inv = st.save_account({"name": "Brokerage", "type": "Investment", "opening_balance": "1000",
                               "opening_date": "2026-11-29"})
        st.update_value(inv, "2026-11-01", "900")
        self.assertEqual(st.account(inv)["balance"], 100000)
        st.update_value(inv, "2026-11-29", "900")
        self.assertEqual(st.account(inv)["balance"], 90000)

    def test_statement_with_a_plain_transfer_into_the_card(self):
        # A scheduled transfer into a card kept by statement balance (not the card's own
        # payment): it offers the statement too, decided by the card the money goes into.
        st = self.store
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000",
                               "opening_date": "2030-01-01"})
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_date": "2030-01-01",
                                "details": {"statement_day": "12", "card_mode": "statement"}})
        bid = st.save_bill({"kind": "transfer", "payee": "Visa payment", "account_id": chk, "to_account_id": card,
                            "amount": 100, "frequency": "Monthly", "next_date": "2030-03-05"})
        row = next(b for b in st.bills() if b["id"] == bid)
        self.assertEqual((row["card_mode"], row["statement_day"]), ("statement", 12))
        self.assertIsNone(row.get("card_account_id"))
        self.system.enter_scheduled(1, bid, {"statement_balance": "250", "statement_date": "2030-02-12",
                                             "date": "2030-03-05"})
        self.assertEqual(st.balance_on(card, "2030-02-12"), -25000)
        self.assertEqual(st.account(card)["balance"], 0)                 # paid the statement
        self.assertEqual(st.account(card)["details"]["last_statement"]["date"], "2030-02-12")
        # Reminder: closed but not entered.
        self.assertEqual(Store.last_closing(12, dt.date(2030, 3, 11)), dt.date(2030, 2, 12))
        self.assertEqual(Store.last_closing(31, dt.date(2030, 3, 11)), dt.date(2030, 2, 28))
        amex = st.save_account({"name": "Amex", "type": "Credit Card", "opening_date": "2020-01-01",
                                "details": {"statement_day": "1", "card_mode": "statement"}})
        closing = Store.last_closing(1).isoformat()
        self.assertIn({"account_id": amex, "name": "Amex", "closing_date": closing, "website": ""}, st.statements_due())
        st.enter_statement(amex, closing, "120")
        self.assertNotIn("Amex", [d["name"] for d in st.statements_due()])
        st.save_account({"name": "Amex", "type": "Credit Card", "opening_date": "2020-01-01",
                         "details": {"statement_day": "1", "card_mode": "purchases"}}, amex)
        self.assertEqual(st.account(amex)["details"]["card_mode"], "purchases")   # purchases: no reminder
        with self.assertRaises(ApiError):
            st.enter_statement(chk, "2030-01-12", "10")                   # only cards

    def test_automatic_items(self):
        from moneyapp import loans
        st = self.store
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "5000"})
        sav = st.save_account({"name": "Savings", "opening_date": "2019-01-01", "type": "Savings"})
        past = (dt.date.today() - dt.timedelta(days=15)).isoformat()
        # An automatic transfer to savings, recorded for the person: every week due so far.
        xfer = st.save_bill({"kind": "transfer", "payee": "Auto save", "account_id": chk, "to_account_id": sav,
                             "amount": "50", "frequency": "Weekly", "next_date": past, "auto": True, "auto_enter": True})
        # Automatic but recorded by hand; and one whose amount isn't known yet.
        hand = st.save_bill({"kind": "bill", "payee": "Gym", "account_id": chk, "amount": "30",
                             "frequency": "Monthly", "next_date": past, "auto": True})
        unknown = st.save_bill({"kind": "bill", "payee": "Water", "account_id": chk, "amount": "0",
                                "amount_mode": "average", "frequency": "Monthly", "next_date": past,
                                "auto": True, "auto_enter": True})
        b = {x["id"]: x for x in st.bills()}
        self.assertEqual((b[xfer]["auto"], b[xfer]["auto_enter"], b[hand]["auto"], b[hand]["auto_enter"]), (1, 1, 1, 0))
        done = self.system.enter_automatic(1)
        self.assertEqual(len(done), 3)                                     # 15, 8 and 1 days ago
        self.assertEqual(st.account(sav)["balance"], 15000)
        self.assertTrue(all(t["auto"] for t in st.transactions(account_id=sav)))
        b = {x["id"]: x for x in st.bills()}
        self.assertGreater(b[xfer]["next_date"], dt.date.today().isoformat())
        self.assertEqual((b[hand]["next_date"], b[unknown]["next_date"]), (past, past))   # left for the person
        self.assertEqual(self.system.enter_automatic(1), [])              # not again within the minute
        # A loan payment marked automatic is recorded as its usual split.
        loan = loans.save(st, {"name": "Car", "original_amount": "10000", "apr": "6", "payments_per_year": 12,
                               "num_payments": 48, "first_payment": past, "pay_from_account_id": chk})
        lb = next(x for x in st.bills() if x["kind"] == "loan")
        st.set_bill_auto(lb["id"], True, True)
        st.db.execute("UPDATE bills SET next_date=? WHERE id=?", (dt.date.today().isoformat(), lb["id"]))
        st.db.commit()
        self.system._auto_ran.clear()
        self.system.enter_automatic(1)
        ltx = st.transactions(account_id=loan)
        self.assertTrue(ltx and all(t["auto"] for t in ltx))
        # Turning "automatic" off turns off recording too.
        self.assertEqual(st.set_bill_auto(xfer, False, True), {"auto": False, "auto_enter": False})

    def test_last_day_of_month(self):
        # Interest posted at month end: Nov 30, Dec 31, Jan 31, Feb 28...
        a = self.store.save_account({"name": "Sav", "type": "Savings"})
        bid = self.store.save_bill({"kind": "deposit", "payee": "Interest", "account_id": a, "amount": "1",
                                    "frequency": "Monthly", "next_date": "2030-11-30", "last_day": True})
        b = next(x for x in self.store.bills() if x["id"] == bid)
        self.assertTrue(b["last_day"])
        d, seen = dt.date.fromisoformat(b["next_date"]), []
        for _ in range(4):
            seen.append(d.isoformat()); d = next_occurrence(d, b["frequency"], b["anchor_day"])
        self.assertEqual(seen, ["2030-11-30", "2030-12-31", "2031-01-31", "2031-02-28"])
        # Ticking it moves a mid-month date to the month's end; unticking goes back to that day.
        self.store.save_bill({"kind": "deposit", "payee": "Interest", "account_id": a, "amount": "1",
                              "frequency": "Monthly", "next_date": "2030-12-15", "last_day": True}, bid)
        self.assertEqual(next(x for x in self.store.bills() if x["id"] == bid)["next_date"], "2030-12-31")
        self.store.save_bill({"kind": "deposit", "payee": "Interest", "account_id": a, "amount": "1",
                              "frequency": "Monthly", "next_date": "2030-11-30"}, bid)
        self.assertFalse(next(x for x in self.store.bills() if x["id"] == bid)["last_day"])

    def test_overdue_only_past_dates(self):
        a = self.store.save_account({"name": "Chk", "type": "Checking"})
        past = (dt.date.today() - dt.timedelta(days=3)).isoformat()
        self.store.save_bill({"kind": "bill", "payee": "Gym", "account_id": a, "amount": "30",
                              "frequency": "Weekly", "next_date": past})
        occ = [o for o in self.store.upcoming(31) if o["payee"] == "Gym"]
        self.assertTrue(occ[0]["overdue"])
        self.assertFalse(any(o["overdue"] for o in occ[1:]))
        self.assertGreater(len(occ), 3)

    def test_bills(self):
        a = self.store.save_account({"name": "Chk", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "100"})
        bid = self.store.save_bill({"kind": "bill", "payee": "Power", "account_id": a, "amount": "20",
                                    "frequency": "Monthly", "next_date": "2026-03-10"})
        self.store.enter_bill(bid)
        self.assertEqual(self.store.account(a)["balance"], 8000)
        self.assertEqual(self.store.bills()[0]["next_date"], "2026-04-10")
        self.store.skip_bill(bid)
        self.assertEqual(self.store.bills()[0]["next_date"], "2026-05-10")

    def test_bill_links_to_pay_and_to_the_account(self):
        # A bill can keep the website it's paid on ("Pay this bill"); money in or between
        # accounts links to the account's own website ("View account"); a loan's payment to
        # the loan's website. Only web addresses are kept.
        a = self.store.save_account({"name": "Chk", "type": "Checking", "details": {"website": "bank.example.com"}})
        s = self.store.save_account({"name": "Sav", "type": "Savings"})
        bill = self.store.save_bill({"kind": "bill", "payee": "Power", "account_id": a, "amount": "20",
                                     "frequency": "Monthly", "next_date": "2030-03-10", "pay_url": "power.example.com/pay"})
        dep = self.store.save_bill({"kind": "deposit", "payee": "Payroll", "account_id": a, "amount": "900",
                                    "frequency": "Monthly", "next_date": "2030-03-01"})
        xfer = self.store.save_bill({"kind": "transfer", "payee": "Saving", "account_id": a, "to_account_id": s,
                                     "amount": "50", "frequency": "Monthly", "next_date": "2030-03-02"})
        by = {b["id"]: b for b in self.store.bills()}
        self.assertEqual(by[bill]["pay_url"], "https://power.example.com/pay")
        self.assertEqual(by[dep]["account_url"], "https://bank.example.com")
        self.assertEqual(by[xfer]["account_url"], "https://bank.example.com")
        self.assertEqual(by[dep]["pay_url"], "")
        for bad in ("javascript:alert(1)", "not a site", "ftp://x.example.com"):
            with self.assertRaises(ApiError):
                self.store.save_bill({"kind": "bill", "payee": "Power", "account_id": a, "amount": "20",
                                      "frequency": "Monthly", "next_date": "2030-03-10", "pay_url": bad}, bill)
        self.assertEqual({b["id"]: b for b in self.store.bills()}[bill]["pay_url"], "https://power.example.com/pay")
        self.store.save_bill({"kind": "bill", "payee": "Power", "account_id": a, "amount": "20",
                              "frequency": "Monthly", "next_date": "2030-03-10", "pay_url": ""}, bill)
        self.assertEqual({b["id"]: b for b in self.store.bills()}[bill]["pay_url"], "")

    def test_move_in_names_the_file_it_got(self):
        # An OFX bank download is called what it is, never "a CSV"; a PDF is refused plainly.
        from moneyapp import migrate
        ofx = base64.b64encode(b"OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>").decode()
        with self.assertRaises(ApiError) as e:
            migrate.read([{"filename": "sample-checking.ofx", "content": ofx}])
        self.assertIn("This OFX file is a single-account bank download", str(e.exception))
        self.assertNotIn("CSV has", str(e.exception))
        with self.assertRaises(ApiError) as e:
            migrate.read([{"filename": "statement.pdf", "content": base64.b64encode(b"%PDF-1.4 ...").decode()}])
        self.assertIn("isn't a QIF or CSV export", str(e.exception))

    def test_sample_data_has_example_files(self):
        # Files isn't empty with the sample data: a receipt with a grocery entry and a
        # statement kept with Everyday Checking (both plainly marked as samples).
        from moneyapp import attachments
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        self.assertTrue(load_sample(self.store, d))
        files = attachments.search(self.store)
        self.assertEqual(sorted(f["name"] for f in files), ["sample-receipt.pdf", "sample-statement.pdf"])
        rec = next(f for f in files if f["name"] == "sample-receipt.pdf")
        self.assertIsNotNone(rec["transaction_id"])
        st = next(f for f in files if f["name"] == "sample-statement.pdf")
        self.assertEqual(st["account_name"], "Everyday Checking")
        data = attachments.read(d, attachments.get(self.store, st["id"]))
        self.assertTrue(data.startswith(b"%PDF-") and b"SAMPLE" in data)

    def test_sample_reports_budget(self):
        self.assertTrue(load_sample(self.store))
        s = self.store.summary()
        self.assertEqual(len(s["accounts"]), 5)
        self.assertTrue(s["spending"] or dt.date.today().day < 3)
        self.assertEqual(len(self.store.income_vs_spending(12)), 12)
        b = self.store.budget()
        self.assertTrue(any(r["name"] == "Groceries" and r["budget"] == 52000 for r in b["rows"]))

    def test_sample_pay_link_only_for_the_power_bill(self):
        # The one sample item with a website: City Power & Light's "Pay this bill" goes to the
        # demonstration site made for it; no other bill or account gets an invented link.
        self.assertTrue(load_sample(self.store))
        links = {b["payee"]: (b.get("pay_url") or "", b.get("account_url") or "") for b in self.store.bills()}
        self.assertTrue(links["City Power & Light"][0].startswith("https://powerco.thistle.casa"))
        self.assertEqual([p for p, (pay, acct) in links.items() if pay and p != "City Power & Light"], [])
        self.assertEqual([p for p, (pay, acct) in links.items() if acct], [])
        from moneyapp.store import site_of
        self.assertFalse(any(site_of(a.get("details")) for a in self.store.accounts()))

    def test_budget_expects_scheduled(self):
        # A paycheck every other week whose amount varies: the budget's expected income
        # for the month is what was entered plus what's still to come, unless an
        # amount is typed for the line.
        a = self.store.save_account({"name": "Chk", "type": "Checking"})
        pay = next(c["id"] for c in self.store.categories() if c["full_name"] == "Wages & Salary : Net Pay")
        bid = self.store.save_bill({"kind": "deposit", "payee": "Payroll", "account_id": a, "amount": "2000",
                                    "amount_mode": "average", "category_id": pay,
                                    "frequency": "Every other week", "next_date": "2030-03-06"})
        self.store.enter_bill(bid, {"amount": "2100"})          # Mar 6, entered at 2100
        b = self.store.budget("2030-03")
        row = next(r for r in b["rows"] if r["name"] in ("Wages & Salary", "Wages & Salary : Net Pay"))
        self.assertEqual((row["scheduled"], row["budget"], row["from_schedule"]), (420000, 420000, True))  # + Mar 20 at the 2100 average
        self.assertEqual(b["income_budget"], 420000)
        self.assertEqual(b["income_actual"], 210000)
        self.assertEqual(self.store.budget("2030-04")["income_budget"], 420000)   # Apr 3 and 17
        self.store.set_budget([{"category_id": row["category_id"], "amount": "5000"}])
        row = next(r for r in self.store.budget("2030-03")["rows"] if r["category_id"] == row["category_id"])
        self.assertEqual((row["budget"], row["scheduled"], row["from_schedule"]), (500000, 420000, False))
        # Interest on savings, scheduled monthly as a reminder with an amount that varies:
        # its estimate counts, then the average of what was entered.
        sav = self.store.save_account({"name": "Sav", "type": "Savings"})
        interest = next(c["id"] for c in self.store.categories() if c["full_name"] == "Investment Income : Interest")
        ib = self.store.save_bill({"kind": "deposit", "payee": "Interest", "account_id": sav, "amount": "3.50",
                                   "amount_mode": "average", "category_id": interest,
                                   "frequency": "Monthly", "next_date": "2030-03-31"})
        inv = lambda m: next(r for r in self.store.budget(m)["rows"] if r["name"] in ("Investment Income", "Investment Income : Interest"))
        self.assertEqual(inv("2030-03")["budget"], 350)
        self.store.enter_bill(ib, {"amount": "4.10"})
        self.assertEqual((inv("2030-03")["budget"], inv("2030-03")["actual"]), (410, 410))
        self.assertEqual(inv("2030-04")["budget"], 410)          # next month expects the average

    def test_import_csv_and_qif(self):
        a = self.store.save_account({"name": "Chk", "opening_date": "2019-01-01", "type": "Checking"})
        rows = fileio.parse_csv("Date,Description,Amount,Category\n01/05/2026,Fresh Market,-42.10,Groceries\n"
                                "01/06/2026,Payroll,1000.00,\n")
        r = fileio.import_rows(self.store, a, rows)
        self.assertEqual(r["added"], 2)
        self.assertEqual(fileio.import_rows(self.store, a, rows)["skipped"], 2)
        q = fileio.parse_qif("!Type:Bank\nD1/7/26\nT-9.99\nPStreamly\nLHobbies/Leisure:Movies & Video Rentals\n^\n")
        fileio.import_rows(self.store, a, q)
        tx = self.store.transactions(account_id=a)
        self.assertEqual(tx[0]["category_label"], "Hobbies/Leisure : Movies & Video Rentals")
        self.assertEqual(self.store.account(a)["balance"], 100000 - 4210 - 999)

    def test_backup_defaults_and_limits(self):
        s = self.bm.settings()
        self.assertEqual((s["on_change"], s["keep_change"], s["scheduled"], s["interval_days"],
                          s["keep_scheduled"], s["compress"]), (True, 3, True, 14, 3, True))
        with self.assertRaises(ApiError):
            self.bm.update_settings({"interval_days": 100})
        # Never backed up: the scheduled one is due straight away (original: -1 means never).
        self.assertIn("scheduled", self.bm.due())

    def test_local_backup_prune_restore(self):
        a = self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "1"})
        names = []
        for i in range(5):
            r = self.bm.run("auto")
            names.append(r[0]["name"])
            # unique timestamps
            os.utime(self.dir)
            import time; time.sleep(1.05)
        left = [b for b in self.bm.list_all()["backups"] if b["kind"] == "auto"]
        self.assertEqual(len(left), 3)
        self.store.delete_account(a)
        self.assertEqual(self.store.accounts(), [])
        self.bm.restore("folder", left[0]["name"])
        self.assertEqual(len(self.store.accounts()), 1)
        with open(os.path.join(self.dir, "backups", left[0]["name"]), "rb") as f:
            import zipfile, io
            names = zipfile.ZipFile(io.BytesIO(f.read())).namelist()
        self.assertIn("system.db", names)
        self.assertIn("money.db", names)

    def test_webdav_backup(self):
        FakeDav.files, FakeDav.folders = {}, {"/"}
        srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeDav)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{srv.server_address[1]}/remote.php/dav/files/me/Backups/Money"
            self.bm.update_settings({"local_enabled": False, "webdav_enabled": True, "webdav_url": url,
                                     "webdav_user": "me", "webdav_password": "secret"})
            self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "5"})
            r = self.bm.run("scheduled")
            self.assertTrue(r[0]["ok"], r)
            lst = self.bm.list_all()
            self.assertEqual(len(lst["backups"]), 1, lst)
            self.assertEqual(self.bm.settings()["last_scheduled"], dt.date.today().isoformat())
            self.store.delete_account(self.store.accounts()[0]["id"])
            self.bm.restore("webdav", lst["backups"][0]["name"])
            self.assertEqual(self.store.accounts()[0]["name"], "Chk")
            self.bm.update_settings({"webdav_password": "wrong"})
            r = self.bm.run("manual")
            self.assertFalse(r[0]["ok"])
            self.assertIn("refused", r[0]["error"])
            self.assertNotIn("webdav_password", self.bm.public_settings())
        finally:
            srv.shutdown()

    def test_webdav_creates_missing_folders(self):
        # Like Nextcloud: only the user's own files can be touched; the backup folder
        # (three levels deep, none of them there yet) is created, then used.
        FakeDav.files, FakeDav.folders, FakeDav.corrupt = {}, {"/", FakeDav.home}, False
        FakeDav.strict = True
        self.addCleanup(setattr, FakeDav, "strict", False)
        srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeDav)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        url = f"http://127.0.0.1:{srv.server_address[1]}/remote.php/dav/files/me/Finance/Backups/Money Thistle"
        self.bm.update_settings({"local_enabled": False, "webdav_enabled": True, "webdav_url": url,
                                 "webdav_user": "me", "webdav_password": "secret"})
        r = self.bm.run("manual")[0]
        self.assertTrue(r["ok"], r)
        for f in ("/remote.php/dav/files/me/Finance/", "/remote.php/dav/files/me/Finance/Backups/",
                  "/remote.php/dav/files/me/Finance/Backups/Money%20Thistle/"):
            self.assertIn(f, FakeDav.folders)
        self.assertEqual(len(self.bm.list_all()["backups"]), 1)
        self.assertTrue(self.bm.run("manual")[0]["ok"])            # and again, now that it's there

    def test_encryption_vectors(self):
        from moneyapp import crypt
        # RFC 8439, 2.4.2: the "sunscreen" test vector.
        pt = (b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for "
              b"the future, sunscreen would be it.")
        ct = crypt.chacha20(bytes(range(32)), bytes.fromhex("000000000000004a00000000"), pt, 1)
        self.assertEqual(ct.hex(), "6e2e359a2568f98041ba0728dd0d6981e97e7aec1d4360c20a27afccfd9fae0b"
                                   "f91b65c5524733ab8f593dabcd62b3571639d624e65152ab8f530c359f0861d8"
                                   "07ca0dbf500d6a6156a38e088a22b65e52bc514d16ccf806818ce91ab7793736"
                                   "5af90bbf74a35be6b40b8eedf2785e42874d")
        blob = crypt.encrypt(b"money", "a long password")
        self.assertNotIn(b"money", blob)
        self.assertEqual(crypt.decrypt(blob, "a long password"), b"money")
        with self.assertRaises(ApiError):
            crypt.decrypt(blob, "wrong password!")
        with self.assertRaises(ApiError):   # one changed byte is refused, never half-read
            crypt.decrypt(blob[:60] + bytes([blob[60] ^ 1]) + blob[61:], "a long password")

    def test_encrypted_webdav_backup_verified(self):
        # Encrypted backup to a WebDAV server: read back after upload (same SHA-256,
        # decrypts, every file in the zip opens) before it counts; restorable with the
        # password; a copy damaged on the server is caught and removed.
        import hashlib
        FakeDav.files, FakeDav.folders, FakeDav.corrupt = {}, {"/"}, False
        srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeDav)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        url = f"http://127.0.0.1:{srv.server_address[1]}/remote.php/dav/files/me/Backups/Money"
        with self.assertRaises(ApiError):   # encryption needs a password
            self.bm.update_settings({"encrypt": True})
        with self.assertRaises(ApiError):   # a long one
            self.bm.update_settings({"encrypt": True, "backup_password": "short"})
        self.bm.update_settings({"local_enabled": False, "webdav_enabled": True, "webdav_url": url,
                                 "webdav_user": "me", "webdav_password": "secret",
                                 "encrypt": True, "backup_password": "correct horse battery"})
        self.assertTrue(self.bm.public_settings()["backup_password_set"])
        self.assertNotIn("backup_password", self.bm.public_settings())
        self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "5"})
        r = self.bm.run("manual")[0]
        self.assertTrue(r["ok"] and r["verified"] and r["encrypted"], r)
        self.assertTrue(r["name"].endswith(".zip.enc"))
        stored = next(v for k, v in FakeDav.files.items() if k.endswith(r["name"]))
        self.assertEqual(hashlib.sha256(stored).hexdigest(), r["sha256"])
        self.assertTrue(stored.startswith(b"HLEDGER-ENC1"))
        self.assertNotIn(b"SQLite format", stored)              # nothing readable on the server
        v = self.bm.verify("webdav", r["name"])
        self.assertEqual((v["ok"], v["sha256"], v["encrypted"]), (True, r["sha256"], True))
        # Restore: with the saved password; on a "new computer" (password not saved) only
        # with the right one typed in.
        self.store.delete_account(self.store.accounts()[0]["id"])
        self.bm.restore("webdav", r["name"])
        self.assertEqual(self.store.accounts()[0]["name"], "Chk")
        cur = self.bm._load(); cur["backup_password"] = ""; cur["encrypt"] = False; self.bm._save(cur)
        with self.assertRaises(ApiError):
            self.bm.restore("webdav", r["name"])
        with self.assertRaises(ApiError):
            self.bm.restore("webdav", r["name"], "not the password")
        self.bm.restore("webdav", r["name"], "correct horse battery")
        # A copy that comes back changed: not a success, and the bad copy is removed.
        self.bm.update_settings({"encrypt": True, "backup_password": "correct horse battery"})
        FakeDav.corrupt = True
        bad = self.bm.run("manual")[0]
        FakeDav.corrupt = False
        self.assertFalse(bad["ok"])
        self.assertIn("Verification failed", bad["error"])
        self.assertEqual(sum(1 for k in FakeDav.files if k.endswith(".zip.enc")), 1)   # only the good one is left

    def _serve(self):
        app = App(self.system, self.bm)
        httpd = make_server(app, "127.0.0.1", 0)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.shutdown)
        return app, f"http://127.0.0.1:{httpd.server_address[1]}"

    def test_reports_across_environments(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        me = c.call("GET", "/api/me")["user"]["id"]
        home = self.system.create_env(me, "Household")
        p, h = self.system.store(1), self.system.store(home)
        groc_p = next(x["id"] for x in p.categories() if x["full_name"] == "Groceries")
        groc_h = next(x["id"] for x in h.categories() if x["full_name"] == "Groceries")
        mine = p.save_account({"name": "My Checking", "type": "Checking", "opening_balance": "100"})
        joint = h.save_account({"name": "Joint Checking", "type": "Checking", "opening_balance": "1000"})
        today = dt.date.today().isoformat()
        p.save_transaction({"account_id": mine, "date": today, "amount": "-30", "payee": "Shop", "category_id": groc_p})
        h.save_transaction({"account_id": joint, "date": today, "amount": "-70", "payee": "Market", "category_id": groc_h})
        # The joint account is also shared into Personal: it must count once across both.
        sid = self.system.request_share(me, home, joint, "alex", "view")
        self.system.approve_share(me, sid, 1)
        q = f"kind=expense&from={today}&to={today}"
        one = {r["name"]: r["total"] for r in c.call("GET", f"/api/reports/spending?{q}", env=1)}
        self.assertEqual(one["Groceries"], 10000)   # Personal, with the shared joint account
        both = {r["name"]: r["total"] for r in c.call("GET", f"/api/reports/spending?{q}&scope=all", env=1)}
        self.assertEqual(both["Groceries"], 10000)  # not 17000: the shared account counts once
        entries = c.call("GET", f"/api/reports/entries?name=Groceries&{q}", env=1)
        self.assertEqual(sorted(e["amount"] for e in entries), [-7000, -3000])
        self.assertIn("(Household)", next(e for e in entries if e["amount"] == -7000)["account_name"])
        nw = c.call("GET", "/api/reports/networth?months=1&scope=all", env=1)[-1]["net_worth"]
        self.assertEqual(nw, 10000 - 3000 + 100000 - 7000)
        f = c.call("GET", "/api/forecast?days=30&scope=all", env=1)
        self.assertEqual(sorted(a["name"] for a in f["accounts"]), ["Joint Checking · Household", "My Checking · Personal"])
        tax = c.call("GET", f"/api/reports/tax?year={today[:4]}&scope=all", env=1)
        self.assertEqual(tax["all_envs"], ["Personal", "Household"])
        self.assertEqual(c.call("GET", "/api/reports/monthly?months=1&scope=all", env=1)[-1]["spending"], 10000)

    def test_change_history_and_undo(self):
        app, base = self._serve()
        a = Client(base)
        a.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        me = a.call("GET", "/api/me")["user"]["id"]
        a.call("POST", "/api/users", {"username": "tati", "password": "tati-pass-1947", "display_name": "Tati"})
        home = self.system.create_env(me, "Household")
        self.system.set_member(home, "tati", "editor")
        h = self.system.store(home)
        chk = h.save_account({"name": "Joint Checking", "type": "Checking", "opening_balance": "1000"})
        sav = h.save_account({"name": "Joint Savings", "type": "Savings"})
        t = Client(base)
        t.call("POST", "/api/login", {"username": "tati", "password": "tati-pass-1947"})
        tid = t.call("POST", "/api/transactions", {"account_id": chk, "amount": "-42.10", "payee": "Market"}, env=home)["id"]
        t.call("PUT", f"/api/transactions/{tid}", {"account_id": chk, "amount": "-45.10", "payee": "Market"}, env=home)
        t.call("DELETE", f"/api/transactions/{tid}", env=home)
        xid = t.call("POST", "/api/transactions", {"account_id": chk, "amount": "-100", "payee": "Save",
                                                    "transfer_account_id": sav}, env=home)["id"]
        t.call("DELETE", f"/api/transactions/{xid}", env=home)
        hist = a.call("GET", "/api/history")["ops"]
        self.assertEqual([o["user"] for o in hist[:5]], ["Tati"] * 5)
        self.assertTrue(hist[0]["summary"] if "summary" in hist[0] else hist[0]["changes"][0]["summary"].startswith("Deleted entry"))
        self.assertEqual(len(hist[0]["changes"]), 2)          # a transfer: both sides, one action
        self.assertEqual(hist[0]["env_name"], "Household")
        # Undo the transfer's deletion: both sides come back, tied together again.
        a.call("POST", "/api/history/undo", {"op": hist[0]["op"]})
        self.assertEqual(h.account(chk)["balance"], 100000 - 10000)
        self.assertEqual(h.account(sav)["balance"], 10000)
        back = h.q1("SELECT transfer_id FROM transactions WHERE id=?", (xid,))
        self.assertTrue(back["transfer_id"])
        self.assertEqual(a.status("POST", "/api/history/undo", {"op": hist[0]["op"]}), 400)   # already undone
        # Undo the deletion of the market entry, then its change: it's as first entered.
        # (The transfer was given the market entry's old number, so pick the one-change delete.)
        del_op = next(o for o in hist if len(o["changes"]) == 1 and o["changes"][0]["action"] == "delete")
        chg_op = next(o for o in hist if o["changes"][0]["action"] == "change" and o["changes"][0]["object_id"] == tid)
        self.assertEqual(a.status("POST", "/api/history/undo", {"op": chg_op["op"]}), 400)   # later delete first
        a.call("POST", "/api/history/undo", {"op": del_op["op"]})
        a.call("POST", "/api/history/undo", {"op": chg_op["op"]})
        market = h.q1("SELECT id, amount FROM transactions WHERE payee='Market'")
        self.assertEqual(market["amount"], -4210)
        self.assertEqual(h.account(sav)["balance"], 10000)   # the transfer that took its old number is untouched
        # One entry's own history, oldest first, names who did what.
        mine = t.call("GET", f"/api/history/transaction/{market['id']}", env=home)
        self.assertEqual([o["changes"][0]["action"] for o in mine], ["add", "change", "delete", "undo", "undo"])
        self.assertEqual(mine[0]["user"], "Tati")
        self.assertEqual(mine[-1]["user"], "alex")
        # Someone who only views can't undo; nobody sees environments they're not in.
        self.system.set_member(home, "tati", "viewer")
        last = t.call("GET", "/api/history")["ops"][0]
        self.assertFalse(last["can_undo"])
        self.assertEqual(t.status("GET", "/api/history?env=1"), 403)
        # Budget amounts, scheduled items and accounts are recorded too.
        groc = next(c["id"] for c in h.categories() if c["full_name"] == "Groceries")
        a.call("PUT", "/api/budget", {"items": [{"category_id": groc, "amount": "300"}]}, env=home)
        bid = a.call("POST", "/api/bills", {"kind": "bill", "payee": "Power", "account_id": chk, "amount": "80",
                                            "frequency": "Monthly", "next_date": "2026-12-05"}, env=home)["id"]
        a.call("POST", f"/api/bills/{bid}/skip", env=home)
        ops = a.call("GET", f"/api/history?env={home}")["ops"]
        sums = [o["changes"][0]["summary"] for o in ops[:3]]
        self.assertTrue(sums[0].startswith("Skipped a date: Power"))
        self.assertTrue(sums[1].startswith("Added scheduled item: Power"))
        self.assertIn("Groceries 0.00 → 300.00", sums[2])
        a.call("POST", "/api/history/undo", {"op": ops[0]["op"]})   # the skip
        self.assertEqual(h.q1("SELECT next_date FROM bills WHERE id=?", (bid,))["next_date"], "2026-12-05")

    def test_every_route_keeps_environments_apart(self):
        """Every route the server has, tried by someone who must not get through: not signed
        in, signed in but not a member, holding one shared account, and a viewer. A private
        account is marked SECRETB everywhere (its name, entries, bill, receipt): no answer
        to anyone outside may contain it, and nothing of it may change."""
        app, base = self._serve()
        alex = Client(base)
        alex.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        today = dt.date.today().isoformat()
        a1 = alex.call("POST", "/api/accounts", {"name": "Open Checking", "type": "Checking", "opening_balance": "100"}, env=1)["id"]
        a2 = alex.call("POST", "/api/accounts", {"name": "SECRETB Savings", "type": "Savings", "opening_balance": "5000"}, env=1)["id"]
        tx_b = alex.call("POST", "/api/transactions", {"account_id": a2, "amount": "-12.34", "payee": "SECRETB payee",
                                                       "memo": "SECRETB memo"}, env=1)["id"]
        alex.call("POST", "/api/transactions", {"account_id": a1, "amount": "-5", "payee": "Corner shop"}, env=1)
        bill_b = alex.call("POST", "/api/bills", {"kind": "bill", "payee": "SECRETB bill", "account_id": a2, "amount": "9",
                                                  "frequency": "Monthly", "next_date": today}, env=1)["id"]
        att_b = alex.call("POST", f"/api/transactions/{tx_b}/attachments",
                          {"name": "SECRETB.txt", "data": base64.b64encode(b"%PDF-1 SECRETB").decode()}, env=1)
        att_b = (att_b.get("id") or (att_b.get("ids") or [0])[0]) if isinstance(att_b, dict) else 0
        a3 = alex.call("POST", "/api/loans", {"name": "SECRETB Loan", "original_amount": "1000", "apr": "5",
                                              "payments_per_year": 12, "num_payments": 12, "first_payment": today}, env=1)["id"]
        boat = alex.call("POST", "/api/accounts", {"name": "SECRETB Boat", "type": "Asset", "opening_balance": "50",
                                                   "opening_date": today, "details": {"asset_kind": "vehicle"}}, env=1)["id"]
        sale_b = alex.call("POST", f"/api/accounts/{boat}/sale", {"date": today, "price": "50", "legs": [{"to": a2, "amount": "50"}]}, env=1)["id"]
        for who, pw in (("eve", "eve-pass-123"), ("vic", "vic-pass-123")):
            alex.call("POST", "/api/users", {"username": who, "password": pw})
        alex.call("PUT", "/api/envs/1/members", {"username": "vic", "role": "viewer"})
        eve, vic, anon = Client(base), Client(base), Client(base)
        eve.call("POST", "/api/login", {"username": "eve", "password": "eve-pass-123"})
        vic.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-123"})
        hers = eve.call("POST", "/api/envs", {"name": "Eve's home"})["id"]
        sid = alex.call("POST", "/api/shares", {"env_id": 1, "account_id": a1, "to_user": "eve", "access": "edit",
                                                "include_bills": True})["id"]
        eve.call("POST", f"/api/shares/{sid}/approve", {"env_id": hers})

        def snapshot():
            accts = [{k: a[k] for k in ("id", "name", "balance", "closed")} for a in alex.call("GET", "/api/accounts", env=1)
                     if a["id"] in (a2, a3)]
            return json.dumps([accts, alex.call("GET", f"/api/sales/{sale_b}", env=1), alex.call("GET", f"/api/transactions?account={a2}", env=1),
                               [b for b in alex.call("GET", "/api/bills", env=1)["bills"] if b.get("account_id") == a2],
                               alex.call("GET", f"/api/transactions/{tx_b}/attachments", env=1),
                               {k: v for k, v in alex.call("GET", f"/api/loans/{a3}", env=1).items() if k in ("owed", "payment", "apr")},
                               [(e["id"], e["name"], e["members"]) for e in alex.call("GET", "/api/me")["envs"]],
                               alex.call("GET", "/api/categories", env=1)], sort_keys=True, default=str)
        before = snapshot()
        ids = {"accounts": a2, "transactions": tx_b, "bills": bill_b, "attachments": att_b or 1, "loans": a3,
               "envs": 1, "members": 1, "users": 1, "shares": sid, "links": 1, "group": 1, "categories": 1,
               "paystubs": 1, "transaction": tx_b, "sales": sale_b}
        body = {"name": "x", "payee": "x", "amount": "1", "date": today, "account_id": a2, "to_account_id": a2,
                "env_id": 1, "username": "eve", "role": "owner", "confirm": "Personal", "access": "edit",
                "to_user": "eve", "kind": "bill", "frequency": "Monthly", "next_date": today, "status": "R",
                "data": base64.b64encode(b"%PDF-1").decode(), "value": "1", "balance": "1"}

        def path_of(rx):
            parts, out = rx.pattern.strip("^$").replace("\\.", ".").split("/"), []
            for i, p in enumerate(parts):
                if p == "(\\d+)":
                    p = str(ids.get(parts[i - 1], ids.get(parts[i - 2], 1)))
                elif p == "(transaction|bill)":
                    p = "transaction"
                out.append(p)
            return "/".join(out)

        def ask(c, method, path, env=None, share=None):
            h = {"X-HomeLedger": "1", "Content-Type": "application/json"}
            if env:
                h["X-HomeLedger-Env"] = str(env)
            if share:
                h["X-HomeLedger-Share"] = str(share)
            if method == "GET":
                path += ("&" if "?" in path else "?") + f"account={a2}&id={a2}&env=1"
            req = urllib.request.Request(base + path, method=method, headers=h,
                                         data=None if method in ("GET", "DELETE") else json.dumps(body).encode())
            try:
                with c.opener.open(req) as r:
                    return r.status, r.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                return e.code, ""

        skip = {"/api/logout", "/api/me"}            # (would sign the tester out or change them)
        routes = [(m, path_of(rx), scope, share) for m, rx, fn, scope, share in app.routes]
        self.assertGreater(len(routes), 100)
        problems = []
        for m, p, scope, share in routes:
            if p in skip:
                continue
            # Not signed in: only the public routes answer.
            if scope != "public":
                st, _ = ask(anon, m, p, env=1)
                if st != 401:
                    problems.append(f"signed out {m} {p} -> {st}")
            # Signed in, but not a member of environment 1.
            st, text = ask(eve, m, p, env=1)
            if scope in ("env", "admin") and st != 403:
                problems.append(f"outsider {m} {p} -> {st}")
            if "SECRETB" in text:
                problems.append(f"outsider {m} {p} shows the private account")
            # Through the one account shared with her: never the rest of the environment.
            if scope == "env":
                st, text = ask(eve, m, p, env=1, share=sid)
                if share is None and st != 403:
                    problems.append(f"shared account {m} {p} -> {st}")
                if "SECRETB" in text:
                    problems.append(f"shared account {m} {p} shows the private account")
            # A viewer of environment 1: may look, never change.
            st, _ = ask(vic, m, p, env=1)
            if scope == "admin" and st != 403:
                problems.append(f"viewer {m} {p} -> {st}")
            if scope == "env" and m != "GET" and st != 403:
                problems.append(f"viewer {m} {p} -> {st}")
        self.assertEqual(problems, [])
        self.assertEqual(snapshot(), before)          # nothing of the private account changed
        # The CSV export (its own route): not for outsiders.
        self.assertEqual(eve.status("GET", f"/api/export.csv?account={a2}", env=1), 403)
        self.assertEqual(anon.status("GET", "/api/export.csv", env=1), 401)

    def test_other_websites_and_page_policy(self):
        from moneyapp.server import same_site_request
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})

        made = []

        def post(headers):
            h = {"X-HomeLedger": "1", "X-HomeLedger-Env": "1", "Content-Type": "application/json", **headers}
            made.append(1)   # (each a name of its own: two accounts never share one, finding 75)
            req = urllib.request.Request(base + "/api/accounts", method="POST", headers=h,
                                         data=json.dumps({"name": f"X{len(made)}", "type": "Checking"}).encode())
            try:
                with c.opener.open(req) as r:
                    return r.status
            except urllib.error.HTTPError as e:
                return e.code
        host = base.split("//")[1]
        self.assertEqual(post({"Sec-Fetch-Site": "cross-site"}), 403)
        self.assertEqual(post({"Origin": "https://evil.example"}), 403)
        self.assertEqual(post({"Origin": "null"}), 403)
        self.assertEqual(post({"Sec-Fetch-Site": "same-origin", "Origin": base}), 200)
        self.assertEqual(post({"Origin": "http://" + host}), 200)
        # Behind a reverse proxy that changes Host: the address people use comes as X-Forwarded-Host.
        self.assertTrue(same_site_request({"Origin": "https://money.home.lan", "Host": "127.0.0.1:8080",
                                           "X-Forwarded-Host": "money.home.lan"}))
        self.assertFalse(same_site_request({"Origin": "https://money.home.lan.evil.example", "Host": "money.home.lan"}))
        # The page itself: only its own scripts, never inside another site.
        with urllib.request.urlopen(base + "/") as r:
            csp = r.headers.get("Content-Security-Policy") or ""
        self.assertIn("script-src 'self'", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertNotIn("unsafe-eval", csp)
        # No inline scripts or handlers in the page or its screens (the policy would block them).
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "index.html"), encoding="utf-8") as f:
            self.assertNotRegex(f.read(), r"<script>|\son[a-z]+=")
        with open(os.path.join(static, "app.js"), encoding="utf-8") as f:
            self.assertNotRegex(f.read(), r"""\son(click|change|input|load|error|submit)=["']""")

    def test_screen_wording_and_bills_layout(self):
        # The UI round after 1.0.11: one New ▾ menu on Bills & Deposits (the dialog's own kinds),
        # no constant card-payment phrase, the entry bar's paycheck button, Coming up's columns.
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "app.js"), encoding="utf-8") as f:
            js = f.read()
        self.assertNotIn("the card's details follow changes", js)
        self.assertIn('newMenu("newBill", BILL_KINDS, "primary")', js)
        self.assertNotIn('id="nb"', js)
        self.assertIn('id="e_stub"', js)
        self.assertRegex(js, r'id="e_stub"[^>]*>Paycheck…</button>')
        self.assertIn("const BILL_COL = { gap: 16, max: 832, floor: 520 };", js)
        self.assertNotIn("scopeNote(", js)   # (the per-page picker and its note retired with the environment bar, 2026-12-10)
        # A due row shows Enter alone: the bank link and Skip are in the record dialog (2026-12-21).
        self.assertNotIn('class="billacts"', js)
        self.assertIn('<span class="billbtns">', js)
        # A grouped entry (paystub, split) shows the balance after the whole entry in either order.
        self.assertIn("const last = regOldestFirst ? g[g.length - 1] : g[0];", js)
        self.assertNotIn("top.running_balance", js)
        with open(os.path.join(static, "style.css"), encoding="utf-8") as f:
            self.assertNotIn("columns: 460px", f.read())

    def test_sign_in_limit_survives_a_restart(self):
        from moneyapp import system as sysmod
        uid = self.system.create_user("alex", "correct-horse", "Alex", True)
        for _ in range(sysmod.LOGIN_TRIES):
            with self.assertRaises(ApiError):
                self.system.login("alex", "wrong", addr="10.0.0.9")
        again = System(self.dir)                    # MoneyThistle started again
        with self.assertRaises(ApiError) as e:
            again.login("alex", "correct-horse", addr="10.0.0.9")
        self.assertEqual(e.exception.status, 429)
        self.assertTrue(again.login("alex", "correct-horse", addr="10.0.0.10"))   # another address is fine
        self.assertTrue(uid)

    def test_schedule_from_an_entry(self):
        from moneyapp.store import guess_frequency, next_occurrence
        # How often: from the dates alone.
        def series(start, freq, n):
            d, out = dt.date.fromisoformat(start), []
            for _ in range(n):
                out.append(d.isoformat())
                d = next_occurrence(d, freq, dt.date.fromisoformat(start).day)
            return out
        self.assertEqual(guess_frequency(series("2025-01-03", "Monthly", 8)), ("Monthly", False))
        self.assertEqual(guess_frequency(series("2025-01-03", "Every other week", 8)), ("Every other week", False))
        self.assertEqual(guess_frequency(series("2025-01-03", "Weekly", 8)), ("Weekly", False))
        self.assertEqual(guess_frequency(["2025-01-01", "2025-01-15", "2025-02-01", "2025-02-15", "2025-03-01"]),
                         ("Twice a month", False))
        self.assertEqual(guess_frequency(["2025-01-31", "2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31"]),
                         ("Monthly", True))
        self.assertEqual(guess_frequency(series("2024-01-10", "Every three months", 5)), ("Every three months", False))
        self.assertEqual(guess_frequency(series("2020-04-15", "Yearly", 4)), ("Yearly", False))
        self.assertEqual(guess_frequency(["2025-06-01"]), ("Monthly", False))
        # From an entry: the same payee's history in that account.
        st = self.store
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "100"})
        sav = st.save_account({"name": "Savings", "opening_date": "2019-01-01", "type": "Savings"})
        cats = {c["full_name"]: c["id"] for c in st.categories()}
        today = dt.date(2026, 6, 20)
        last = None
        for i, amt in enumerate(["-80.10", "-95.40", "-71.00"]):   # power bill, 5th of each month, varies
            last = st.save_transaction({"account_id": chk, "date": f"2026-0{3 + i}-05", "payee": "City Power",
                                       "amount": amt, "category_id": cats["Bills : Electricity"]})
        g = st.schedule_from_entry(last, today=today)["start"]
        self.assertEqual((g["kind"], g["frequency"], g["next_date"], g["amount_mode"]), ("bill", "Monthly", "2026-07-05", "average"))
        self.assertEqual(g["amount"], round((8010 + 9540 + 7100) / 3))
        self.assertEqual(g["category_id"], cats["Bills : Electricity"])
        # Pay in Wages & Salary is a paycheck; every other week from its dates.
        for d in ("2026-05-01", "2026-05-15", "2026-05-29", "2026-06-12"):
            pay = st.save_transaction({"account_id": chk, "date": d, "payee": "Acme", "amount": "1500",
                                      "category_id": cats["Wages & Salary : Net Pay"]})
        g = st.schedule_from_entry(pay, today=today)["start"]
        self.assertEqual((g["kind"], g["frequency"], g["next_date"], g["amount_mode"], g.get("paycheck")),
                         ("deposit", "Every other week", "2026-06-26", "fixed", True))
        # A transfer: from the account the money left, to the one it reached.
        for d in ("2026-04-20", "2026-05-20", "2026-06-20"):
            x = st.save_transaction({"account_id": chk, "date": d, "payee": "Save", "amount": "-200",
                                    "transfer_account_id": sav})
        g = st.schedule_from_entry(x, today=today)["start"]
        self.assertEqual((g["kind"], g["account_id"], g["to_account_id"], g["next_date"]), ("transfer", chk, sav, "2026-07-20"))
        # Already scheduled: said first.
        self.assertIsNone(st.schedule_from_entry(last, today=today)["already"])
        st.save_bill({"kind": "bill", "payee": "City Power", "account_id": chk, "amount": "80", "frequency": "Monthly",
                      "next_date": "2026-07-05"})
        self.assertEqual(st.schedule_from_entry(last, today=today)["already"]["next_date"], "2026-07-05")
        with self.assertRaises(ApiError):
            st.schedule_from_entry(999999)

    def test_loan_terms_for_an_imported_loan(self):
        # A mortgage brought in from another program: a plain Loan account whose register holds
        # the payments (principal as a transfer, interest beside it, as one split payment).
        from moneyapp import loans
        st = self.store
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "20000"})
        cats = {c["full_name"]: c["id"] for c in st.categories()}
        home = st.save_account({"name": "House", "type": "Loan", "opening_balance": "-150000",
                                "opening_date": "2025-12-20", "notes": "keep me", "favorite": True,
                                "details": {"institution": "Truist", "interest_rate": "3.25"}})
        for i, d in enumerate(("2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05")):
            p = st.save_transaction({"account_id": chk, "date": d, "payee": "Truist", "amount": "-700",
                                     "transfer_account_id": home})
            it = st.save_transaction({"account_id": chk, "date": d, "payee": "Truist", "amount": "-406.25",
                                      "category_id": cats["Loan : Mortgage Interest"]})
            st.db.execute("UPDATE transactions SET group_id=? WHERE id IN (?,?)", (900 + i, p, it))
        st.db.commit()
        before = st.account(home)["balance"]
        s = loans.suggest(st, home, today=dt.date(2026, 4, 20))
        self.assertEqual((s["apr"], s["payee"], s["payments_per_year"], s["pay_from_account_id"]), (3.25, "Truist", 12, chk))
        self.assertEqual((s["payment"], s["payment_mode"], s["first_payment"], s["found_payments"]), (110625, "fixed", "2026-01-05", 4))
        self.assertEqual(s["original_amount"], 15000000)
        self.assertTrue(4 < s["num_payments"] <= 1200)
        # Saving those terms: the register, its balance, notes and favorite stay as they were.
        loans.save(st, {"name": "House", "type": "Loan", **{k: v for k, v in s.items() if k != "found_payments"},
                        "original_amount": s["original_amount"] / 100, "payment": s["payment"] / 100}, home)
        a = st.account(home)
        self.assertEqual((a["balance"], a["notes"], bool(a["favorite"])), (before, "keep me", True))
        info = loans.get(st, home)
        self.assertEqual(info["owed"], -before)
        self.assertTrue(info["payments_left"] > 0 and info["schedule"])
        self.assertEqual(info["bill"]["account_id"], chk)

    def test_coffee_cup_switches(self):
        # Shown by default; each person can hide it for themselves; an administrator for everyone.
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        self.assertTrue(c.call("GET", "/api/settings")["coffee"])
        self.assertFalse(c.call("GET", "/api/me")["coffee_off"])
        c.call("POST", "/api/users", {"username": "vic", "password": "vic-pass-1947"})
        v = Client(base)
        v.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-1947"})
        self.assertFalse(v.call("PUT", "/api/settings", {"coffee": False})["coffee"])
        self.assertTrue(c.call("GET", "/api/settings")["coffee"])          # just for vic
        self.assertEqual(v.status("PUT", "/api/admin/coffee", {"off": True}), 403)
        self.assertTrue(c.call("PUT", "/api/admin/coffee", {"off": True})["coffee_off"])
        self.assertTrue(v.call("GET", "/api/me")["coffee_off"])
        c.call("PUT", "/api/admin/coffee", {"off": False})
        self.assertFalse(v.call("GET", "/api/me")["coffee_off"])

    def test_starting_and_stopping(self):
        from moneyapp import autostart
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        self.assertFalse(c.call("GET", "/api/admin/startup")["supported"])   # not started by main.py
        app.launch_args = ["--data", self.dir]
        stopped = []
        app.request_stop = lambda why="": stopped.append(why)
        self.assertTrue(c.call("GET", "/api/meta")["can_shutdown"])
        # Shortcuts and the sign-in start-up go into this person's own folders (here: a test folder).
        fake = os.path.join(self.dir, "home")
        if autostart.platform() == "windows":
            autostart._folders.update(startup=os.path.join(fake, "Startup"), programs=os.path.join(fake, "Programs"),
                                      desktop=os.path.join(fake, "Desktop"))
            self.addCleanup(autostart._folders.clear)
        else:
            self._env(XDG_CONFIG_HOME=os.path.join(fake, "cfg"), XDG_DATA_HOME=os.path.join(fake, "share"), HOME=fake)
        a = autostart.Autostart(self.dir, app.launch_args)
        if autostart.platform() != "mac":
            # The Start menu entries are made by themselves (at every start, when missing or moved).
            self.assertFalse(a.menu_current())
            a.ensure_menu()
            self.assertTrue(a.menu_current())
            self.assertFalse(autostart.Autostart(self.dir, ["--data", "elsewhere"]).menu_current())
        st = c.call("PUT", "/api/admin/startup", {"desktop": True, "login": True})
        if autostart.platform() != "mac":
            self.assertTrue(st["menu"] and st["desktop"])
        self.assertTrue(st["login"] and not st["always"])
        self.assertTrue(st["local"])          # this test's browser is on the same computer
        made = [os.path.join(r, f) for r, _, fs in os.walk(fake) for f in fs]
        self.assertTrue(made and all(os.path.getsize(p) > 0 for p in made))
        st = c.call("PUT", "/api/admin/startup", {"desktop": False, "login": False})
        self.assertFalse(st["login"] or st["desktop"])
        # The same computer reached at its own network address still counts as this computer.
        app.ctx.addr, app.ctx.server_addr = "192.168.4.20", "192.168.4.20"
        self.assertTrue(app._local())
        app.ctx.addr = "192.168.4.33"
        self.assertFalse(app._local())
        # The icon is a real Windows icon made of the app's pictures.
        with open(autostart.icon_path(self.dir), "rb") as f:
            ico = f.read()
        self.assertEqual(ico[:4], b"\x00\x00\x01\x00")
        self.assertGreaterEqual(struct.unpack("<H", ico[4:6])[0], 2)
        # Starting with Windows: a task with no 3-day time limit, as Windows' own account.
        script = a._service_script()
        self.assertIn("-ExecutionTimeLimit ([TimeSpan]::Zero)", script)
        self.assertIn("-AtStartup", script)
        self.assertIn("'SYSTEM'", script)
        self.assertIn(self.dir.replace("'", "''"), script)
        # Shutting down: administrators only.
        c.call("POST", "/api/users", {"username": "vic", "password": "vic-pass-1947"})
        v = Client(base)
        v.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-1947"})
        self.assertEqual(v.status("POST", "/api/admin/shutdown"), 403)
        self.assertTrue(c.call("POST", "/api/admin/shutdown")["stopping"])
        time.sleep(0.8)
        self.assertEqual(stopped, ["the Shut down button (alex)"])

    def test_sign_in_kept_or_not(self):
        from moneyapp import system as sysmod
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        # Not kept: a browser-session cookie, ended after an hour unused.
        req = c._req("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        with c.opener.open(req) as r:
            self.assertNotIn("Max-Age", r.headers["Set-Cookie"])
        s = self.system.q1("SELECT * FROM sessions ORDER BY created DESC LIMIT 1")
        self.assertEqual(s["remember"], 0)
        with self.system.lock:
            self.system.db.execute("UPDATE sessions SET last_used=? WHERE token_hash=?",
                                   (time.time() - sysmod.IDLE_MINUTES * 60 - 5, s["token_hash"]))
            self.system.db.commit()
        self.assertEqual(c.status("GET", "/api/me"), 401)
        # Kept on this device: 30 days.
        req = c._req("POST", "/api/login", {"username": "alex", "password": "correct-horse", "remember": True})
        with c.opener.open(req) as r:
            self.assertIn(f"Max-Age={30 * 86400}", r.headers["Set-Cookie"])
        s = self.system.q1("SELECT * FROM sessions ORDER BY created DESC LIMIT 1")
        self.assertEqual(s["remember"], 1)
        with self.system.lock:
            self.system.db.execute("UPDATE sessions SET last_used=? WHERE token_hash=?", (time.time() - 86400, s["token_hash"]))
            self.system.db.commit()
        self.assertEqual(c.call("GET", "/api/me")["user"]["username"], "alex")

    def test_addresses_looked_up_again(self):
        app, base = self._serve()
        found = [["http://localhost:8080/", "http://172.22.112.1:8080/"]]
        app.urls, app.find_urls = found[0], lambda: found[0]
        c = Client(base)
        self.assertEqual(c.call("GET", "/api/meta")["addresses"], found[0])
        # Wi-Fi connects after MoneyThistle started with the computer: the list follows.
        found[0] = ["http://localhost:8080/", "http://192.168.4.201:8080/", "http://172.22.112.1:8080/"]
        app._urls_at = 0
        self.assertIn("http://192.168.4.201:8080/", c.call("GET", "/api/meta")["addresses"])

    def test_start_with_computer_choice_is_read_back(self):
        from moneyapp import autostart
        a = autostart.Autostart(self.dir, ["--data", self.dir])
        # Windows PowerShell 5 writes a byte-order mark: it must still read as "on".
        with open(os.path.join(self.dir, "autostart.json"), "wb") as f:
            f.write(b'\xef\xbb\xbf{"always": true}\r\n')
        self.assertTrue(a._load()["always"])
        a._save(folders={"startup": "S", "programs": "P", "desktop": "D"})
        self.assertEqual(a._load(), {"always": True, "folders": {"startup": "S", "programs": "P", "desktop": "D"}})

    def _env(self, **kw):
        old = {k: os.environ.get(k) for k in kw}
        os.environ.update(kw)
        self.addCleanup(lambda: [os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
                                 for k, v in old.items()])

    def test_start_over_from_a_backup_file(self):
        import base64 as b64
        # The old computer: a sign-in, an entry, a receipt, an encrypted backup file.
        old = System(os.path.join(self.dir, "old"))
        old_bm = BackupManager(old, os.path.join(self.dir, "old", "backups"), os.path.join(self.dir, "old", "s.json"))
        old.create_user("alex", "correct-horse", "Alex", True)
        st = old.store(1)
        acct = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "250"})
        st.save_transaction({"account_id": acct, "amount": "-12", "payee": "Hardware"})
        from moneyapp import attachments, crypt
        tid = st.q1("SELECT id FROM transactions")["id"]
        attachments.add(old, st, old.data_dir, tid, 1, {"name": "r.pdf", "data": b64.b64encode(b"%PDF-1.4 r").decode()})
        blob = crypt.encrypt(old.snapshot_bytes(), "a long backup password")
        old.close()
        # The new computer: a fresh install, nobody set up yet.
        app, base = self._serve()
        c = Client(base)
        self.assertTrue(c.call("GET", "/api/meta")["needs_setup"])

        def upload(path, data, pw=None, client=c):
            h = {"X-HomeLedger": "1", "Content-Type": "application/octet-stream", "X-File-Name": "money-auto-x.zip.enc"}
            if pw:
                h["X-Backup-Password"] = b64.b64encode(pw.encode()).decode()
            req = urllib.request.Request(base + path, data=data, method="POST", headers=h)
            try:
                with client.opener.open(req) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e:
                return e.code, json.loads(e.read())
        self.assertEqual(upload("/api/setup/restore-upload", blob, "wrong password")[0], 400)
        self.assertTrue(c.call("GET", "/api/meta")["needs_setup"])          # nothing changed
        code, r = upload("/api/setup/restore-upload", blob, "a long backup password")
        self.assertEqual((code, r["people"]), (200, ["alex"]))
        self.assertFalse(c.call("GET", "/api/meta")["needs_setup"])
        c.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        self.assertEqual([t["payee"] for t in c.call("GET", f"/api/transactions?account={acct}", env=1)], ["Hardware"])
        files = c.call("GET", "/api/attachments", env=1)["files"]
        with c.opener.open(urllib.request.Request(f"{base}/api/attachments/{files[0]['id']}?env=1")) as resp:
            self.assertEqual(resp.read(), b"%PDF-1.4 r")                     # receipts come back too
        self.assertTrue(self.bm.settings()["encrypt"])                         # new backups use the same password
        # Once set up, the start-over door is shut; administrators restore from the Backups page.
        self.assertEqual(upload("/api/setup/restore-upload", blob, "a long backup password", Client(base))[0], 403)
        self.assertEqual(Client(base).status("POST", "/api/setup/webdav-list", {"url": "https://x/"}), 403)
        code, r = upload("/api/backup/restore-upload", blob)          # the saved password is used
        self.assertEqual(code, 200)
        self.assertTrue(any(n.startswith("money-manual-") for n in os.listdir(self.bm.settings()["local_dir"])))

    def test_restore_on_the_command_line(self):
        import subprocess
        src = System(os.path.join(self.dir, "src"))
        src.create_user("alex", "correct-horse", "", True)
        src.store(1).save_account({"name": "Savings", "type": "Savings", "opening_balance": "9"})
        path = os.path.join(self.dir, "money-manual-20261122-120000.zip")
        with open(path, "wb") as f:
            f.write(src.snapshot_bytes())
        src.close()
        dest = os.path.join(self.dir, "dest")
        main = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py")
        r = subprocess.run([sys.executable, main, "--restore", path, "--data", dest, "--port", "8197"],
                           capture_output=True, text=True, timeout=120, env=dict(os.environ, NO_SHORTCUTS="1"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Sign-ins in it: alex", r.stdout)
        back = System(dest)
        self.assertEqual([a["name"] for a in back.store(1).accounts()], ["Savings"])
        back.close()

    def test_paychecks_take_home_and_flags(self):
        from moneyapp import paystubs
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        st = self.system.store(1)
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking"})
        cat = lambda full: next(x["id"] for x in st.categories() if x["full_name"] == full)
        gross_c, fed_c, med_c = cat("Wages & Salary : Gross Pay"), cat("Taxes : Federal Income Tax"), cat("Taxes : Medicare Tax")

        def stub(date, lines, employer="Acme"):
            return c.call("POST", "/api/paystubs", {"employer": employer, "date": date, "account_id": chk, "lines": lines}, env=1)
        full = lambda: [{"side": "earn", "label": "Gross pay", "amount": "2000", "category_id": gross_c},
                        {"side": "deduct", "label": "Federal income tax", "amount": "200", "category_id": fed_c},
                        {"side": "deduct", "label": "Medicare", "amount": "29", "category_id": med_c}]
        # Usually every tax and deduction from Acme.
        for d in ("2026-01-02", "2026-01-16", "2026-01-30"):
            stub(d, full())
        # A scheduled paycheck: entered as take-home only, it's marked and flagged.
        bid = c.call("POST", "/api/bills", {"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "1771",
                                            "frequency": "Every other week", "next_date": "2026-02-13", "paycheck": True}, env=1)["id"]
        self.assertEqual(st.q1("SELECT paycheck FROM bills WHERE id=?", (bid,))["paycheck"], 1)
        tid = c.call("POST", f"/api/bills/{bid}/enter", {"amount": "1771", "take_home": True}, env=1)["id"]
        row = next(t for t in c.call("GET", f"/api/transactions?account={chk}", env=1) if t["id"] == tid)
        self.assertEqual((row["paycheck"], row["pay_flag"]), (1, "missing gross pay and deductions"))
        # A detailed paystub without the usual Medicare: flagged with what's missing.
        g = stub("2026-02-27", [full()[0], full()[1]])["group_id"]
        self.assertEqual(paystubs.flags(st)[("stub", g)], "missing: Medicare")
        # "Complete as is" stops the flag; the paystub says so.
        c.call("POST", "/api/paychecks/complete", {"kind": "stub", "id": g, "complete": True}, env=1)
        self.assertNotIn(("stub", g), paystubs.flags(st))
        self.assertTrue(c.call("GET", f"/api/paystubs/{g}", env=1)["complete"])
        # Adding the paystub details later takes the take-home entry's place, once in the schedule's history.
        r = c.call("POST", "/api/paystubs", {"employer": "Acme", "date": "2026-02-13", "account_id": chk,
                                             "lines": full(), "replace_tx": tid}, env=1)
        self.assertIsNone(st.q1("SELECT id FROM transactions WHERE id=?", (tid,)))
        hist = st.q("SELECT transaction_id FROM bill_history WHERE bill_id=?", (bid,))
        self.assertEqual([h["transaction_id"] for h in hist], [r["ids"][0]])
        self.assertEqual(st.q1("SELECT bill_id FROM paystubs WHERE group_id=?", (r["group_id"],))["bill_id"], bid)
        self.assertEqual(paystubs.flags(st), {})
        # Someone who only ever records take-home pay is never flagged.
        n1 = c.call("POST", "/api/paychecks/net", {"employer": "Corner Cafe", "date": "2026-03-01", "account_id": chk, "net": "640.15"}, env=1)
        c.call("POST", "/api/paychecks/net", {"employer": "Corner Cafe", "date": "2026-03-15", "account_id": chk, "net": "610"}, env=1)
        self.assertEqual(st.q1("SELECT paycheck, amount FROM transactions WHERE id=?", (n1["id"],)), {"paycheck": 1, "amount": 64015})
        self.assertEqual(paystubs.flags(st), {})
        # The tax report lists each employer's paychecks and what's usual for them.
        rep = {e["employer"]: e for e in c.call("GET", "/api/reports/tax?year=2026", env=1)["paychecks"]}
        self.assertEqual((rep["Acme"]["usual"], rep["Acme"]["flagged"]), ("detail", []))
        self.assertEqual((rep["Corner Cafe"]["usual"], rep["Corner Cafe"]["take_home_only"]), ("net", 2))
        self.assertEqual(c.status("POST", "/api/paychecks/net", {"employer": "X", "date": "2026-03-01", "account_id": chk, "net": ""}, env=1), 400)

    def test_paystub_other_deductions(self):
        from moneyapp import paystubs
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        st = self.system.store(1)
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking"})
        cat = lambda full: next(x["id"] for x in st.categories() if x["full_name"] == full)
        gross_c, fed_c = cat("Wages & Salary : Gross Pay"), cat("Taxes : Federal Income Tax")

        def stub(date, lines, employer="Acme"):
            return c.call("POST", "/api/paystubs", {"employer": employer, "date": date, "account_id": chk, "lines": lines}, env=1)
        gross = lambda a="2000": {"side": "earn", "label": "Gross pay", "amount": a, "category_id": gross_c}
        fed = lambda a="200": {"side": "deduct", "label": "Federal income tax", "amount": a, "category_id": fed_c}
        other = lambda a: {"side": "deduct", "label": "Other deductions", "amount": a, "other": True}
        # Acme is usually fully itemized; a paycheck with $300 left over is flagged.
        for d in ("2026-01-02", "2026-01-16", "2026-01-30"):
            stub(d, [gross(), fed()])
        r = stub("2026-02-13", [gross(), fed(), other("300")])
        self.assertEqual(r["net"], 150000)
        self.assertEqual(paystubs.flags(st)[("stub", r["group_id"])], "$300.00 not itemized")
        # The remainder goes to its own expense category and keeps its name.
        p = c.call("GET", f"/api/paystubs/{r['group_id']}", env=1)
        oth = next(ln for ln in p["lines"] if ln.get("other"))
        self.assertEqual((oth["label"], oth["amount"]), ("Other deductions", 30000))
        self.assertEqual(next(x for x in st.categories() if x["id"] == oth["category_id"])["name"], "Paycheck Deductions")
        self.assertEqual(p["flag"], "$300.00 not itemized")
        # Beta usually gives only gross and take-home: the rest in Other deductions isn't flagged.
        for d in ("2026-01-09", "2026-01-23", "2026-02-06"):
            stub(d, [gross("1500"), other("400")], employer="Beta")
        self.assertEqual({k: v for k, v in paystubs.flags(st).items() if k[1] != r["group_id"]}, {})
        rep = {e["employer"]: e for e in c.call("GET", "/api/reports/tax?year=2026", env=1)["paychecks"]}
        self.assertEqual(rep["Beta"]["usual"], "gross")
        # Something added after taxes (a reimbursement) raises take-home pay.
        a = stub("2026-02-20", [gross(), fed(), {"side": "add", "label": "Mileage reimbursement", "amount": "50"}], employer="Gamma")
        self.assertEqual((a["gross"], a["net"]), (200000, 185000))
        amounts = sorted(t["amount"] for t in st.q("SELECT amount FROM transactions WHERE id IN (%s)" % ",".join("?" * len(a["ids"])), a["ids"]))
        self.assertIn(5000, amounts)
        # A paystub picture attached to a take-home paycheck stays with it when the details
        # are added, and when that paystub is edited again.
        import base64
        n = c.call("POST", "/api/paychecks/net", {"employer": "Delta", "date": "2026-03-06", "account_id": chk, "net": "1800"}, env=1)
        c.call("POST", f"/api/transactions/{n['id']}/attachments",
               {"name": "stub.pdf", "data": base64.b64encode(b"%PDF-1.4 stub").decode()}, env=1)
        d = c.call("POST", "/api/paystubs", {"employer": "Delta", "date": "2026-03-06", "account_id": chk,
                                             "lines": [gross("2000"), fed()], "replace_tx": n["id"]}, env=1)
        self.assertEqual([x["name"] for x in c.call("GET", f"/api/transactions/{d['ids'][0]}/attachments", env=1)], ["stub.pdf"])
        d2 = c.call("PUT", f"/api/paystubs/{d['group_id']}", {"employer": "Delta", "date": "2026-03-06", "account_id": chk,
                                                               "lines": [gross("2000"), fed("150")]}, env=1)
        self.assertEqual([x["name"] for x in c.call("GET", f"/api/transactions/{d2['ids'][0]}/attachments", env=1)], ["stub.pdf"])

    def test_backup_without_serialize(self):
        """Python 3.10 has no Connection.serialize(): backups copy through a temporary file."""
        import io
        import sqlite3
        import zipfile
        from moneyapp import store as store_mod
        self.system.store(1).save_account({"name": "Checking", "type": "Checking", "opening_balance": "12.34"})
        was = store_mod._SERIALIZE
        try:
            for flag in ((False, True) if was else (False,)):   # (3.10 can only take the file way)
                store_mod._SERIALIZE = flag
                z = zipfile.ZipFile(io.BytesIO(self.system.snapshot_bytes()))
                money = next(n for n in z.namelist() if n.endswith(".db") and n != "system.db")
                p = os.path.join(self.dir, f"check-{flag}.db")
                with open(p, "wb") as f:
                    f.write(z.read(money))
                con = sqlite3.connect(p)
                self.assertEqual(con.execute("SELECT opening_balance FROM accounts").fetchone()[0], 1234)
                con.close()
        finally:
            store_mod._SERIALIZE = was

    def test_start_fresh(self):
        """Sample data, then Start fresh: an empty file with the starting categories, the old one kept."""
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        env = c.call("GET", "/api/me")["envs"][0]
        self.assertFalse(env["sample_data"])
        c.call("PUT", "/api/money", {"home": "CAD"}, env=1)
        c.call("POST", "/api/sample", {}, env=1)
        self.assertTrue(c.call("GET", "/api/me")["envs"][0]["sample_data"])
        self.assertTrue(c.call("GET", "/api/accounts", env=1))
        # Sample data goes with one click.
        r = c.call("POST", f"/api/envs/{env['id']}/start-fresh", {})
        self.assertIn("before-reset", r["kept"])
        self.assertTrue(os.path.exists(os.path.join(self.dir, r["kept"])))
        self.assertEqual(c.call("GET", "/api/accounts", env=1), [])
        self.assertEqual(c.call("GET", "/api/bills", env=1)["bills"], [])
        cats = c.call("GET", "/api/categories", env=1)
        cats = cats.get("categories", cats) if isinstance(cats, dict) else cats
        self.assertTrue(any(x["name"] == "Bills" and x["names"].get("pt") == "Contas" for x in cats))
        self.assertEqual(c.call("GET", "/api/money", env=1)["home"], "CAD")   # a preference, kept
        self.assertFalse(c.call("GET", "/api/me")["envs"][0]["sample_data"])
        # Real data needs the environment's name typed.
        c.call("POST", "/api/accounts", {"name": "Mine", "type": "Checking", "opening_balance": "10"}, env=1)
        self.assertEqual(c.status("POST", f"/api/envs/{env['id']}/start-fresh", {"confirm": "nope"}), 400)
        self.assertTrue(c.call("GET", "/api/accounts", env=1))
        c.call("POST", f"/api/envs/{env['id']}/start-fresh", {"confirm": env["name"].upper()})
        self.assertEqual(c.call("GET", "/api/accounts", env=1), [])

    def test_category_names(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        cats = c.call("GET", "/api/categories", env=1)
        cats = cats.get("categories", cats) if isinstance(cats, dict) else cats
        bills = next(x for x in cats if x["name"] == "Bills" and not x["parent_id"])
        self.assertEqual(bills["names"].get("pt"), "Contas")
        self.assertEqual(bills["names"].get("fr"), "Factures")
        # A name per language is set, changed and removed; the category's own name stays.
        c.call("PUT", f"/api/categories/{bills['id']}", {"name": "Bills", "kind": "expense",
                                                         "names": {"pt": "Contas da casa", "es": ""}}, env=1)
        st = self.system.store(1)
        names = st.category_names()[bills["id"]]
        self.assertEqual(names.get("pt"), "Contas da casa")
        self.assertNotIn("es", names)
        self.assertEqual(names.get("fr"), "Factures")
        self.assertEqual(st.q1("SELECT name FROM categories WHERE id=?", (bills["id"],))["name"], "Bills")
        # A new category typed in Portuguese, with its English name.
        cid = c.call("POST", "/api/categories", {"name": "Mercado", "kind": "expense",
                                                 "names": {"pt": "Mercado", "en": "Market"}}, env=1)["id"]
        self.assertEqual(st.category_names()[cid], {"pt": "Mercado", "en": "Market"})
        # The paystub insurance subcategories are there, with their names.
        ins = st.q1("SELECT id FROM categories WHERE name='Insurance' AND parent_id IS NULL")["id"]
        subs = {r["name"]: r["id"] for r in st.q("SELECT id, name FROM categories WHERE parent_id=?", (ins,))}
        for n in ("Accident", "Dental", "Disability", "Legal Plan", "Vision", "Health"):
            self.assertIn(n, subs)
        self.assertEqual(st.category_names()[subs["Dental"]].get("pt"), "Odontológico")
        # A file from before them gets them once; one deleted afterwards stays deleted.
        st.db.execute("DELETE FROM categories WHERE id IN (?,?)", (subs["Dental"], subs["Vision"]))
        st.db.execute("DELETE FROM settings WHERE key='categories_v2'")
        st.db.commit()
        st._add_new_categories()
        dental = st.q1("SELECT id FROM categories WHERE name='Dental' AND parent_id=?", (ins,))
        self.assertTrue(dental)
        self.assertEqual(st.category_names()[dental["id"]].get("fr"), "Dentaire")
        st.db.execute("DELETE FROM categories WHERE id=?", (dental["id"],))
        st.db.commit()
        st._add_new_categories()
        self.assertFalse(st.q1("SELECT id FROM categories WHERE name='Dental' AND parent_id=?", (ins,)))
        # Paycheck savings without the account they go to: Savings & Investments, added to older files.
        sav = st.q1("SELECT id FROM categories WHERE name='Savings & Investments' AND parent_id IS NULL")
        self.assertTrue(sav)
        st.db.execute("DELETE FROM categories WHERE id=? OR parent_id=?", (sav["id"], sav["id"]))
        st.db.execute("DELETE FROM settings WHERE key='categories_v3'")
        st.db.commit()
        st._add_new_categories()
        sav = st.q1("SELECT id FROM categories WHERE name='Savings & Investments' AND parent_id IS NULL")
        self.assertEqual(st.category_names()[sav["id"]].get("pt"), "Poupança e investimentos")
        ret = st.q1("SELECT id FROM categories WHERE name='Retirement Plan' AND parent_id=?", (sav["id"],))
        self.assertEqual(st.category_names()[ret["id"]].get("es"), "Plan de jubilación")
        self.assertFalse(st.q1("SELECT id FROM categories WHERE name='Dental' AND parent_id=?", (ins,)))

    def test_currencies(self):
        from moneyapp.store import to_cents
        # Amounts typed in the styles of the Americas and Europe.
        for typed, cents in (("1,234.56", 123456), ("1.234,56", 123456), ("1 234,56", 123456), ("1234,5", 123450),
                             ("1,080", 108000), ("12.50", 1250), ("(12.00)", -1200), ("-5", -500), ("80", 8000)):
            self.assertEqual(to_cents(typed), cents, typed)
        # (since finding 66, 2026-12-14: a currency symbol typed in a field is refused, the account says
        # its currency; a bank file's amounts are still read as they come)
        for typed, cents in (("R$ 1.234,56", 123456), ("$80", 8000)):
            with self.assertRaises(ApiError):
                to_cents(typed)
            self.assertEqual(to_cents(typed, strict=False), cents, typed)
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        st = self.system.store(1)
        us = c.call("POST", "/api/accounts", {"name": "US Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "1000"}, env=1)["id"]
        br = c.call("POST", "/api/accounts", {"name": "Brazil", "opening_date": "2019-01-01", "type": "Checking", "currency": "BRL", "opening_balance": "500"}, env=1)["id"]
        self.assertEqual(st.account(us)["currency"], "USD")
        self.assertEqual(st.account(br)["currency"], "BRL")
        self.assertEqual(c.status("POST", "/api/accounts", {"name": "X", "type": "Checking", "currency": "XYZ"}, env=1), 400)
        # A transfer between currencies needs what arrived; it's kept on the other side.
        self.assertEqual(c.status("POST", "/api/transactions", {"account_id": us, "date": "2026-03-01", "amount": "-200",
                                                                 "transfer_account_id": br}, env=1), 400)
        tid = c.call("POST", "/api/transactions", {"account_id": us, "date": "2026-03-01", "amount": "-200",
                                                   "transfer_account_id": br, "received": "1080"}, env=1)["id"]
        self.assertEqual(st.account(us)["balance"], 80000)
        self.assertEqual(st.account(br)["balance"], 158000)
        row = st.transaction(tid)
        self.assertEqual((row["transfer_amount"], row["transfer_currency"]), (108000, "BRL"))
        # Changing the date alone keeps what arrived.
        c.call("PUT", f"/api/transactions/{tid}", {"account_id": us, "date": "2026-03-02", "amount": "-200",
                                                   "transfer_account_id": br}, env=1)
        self.assertEqual(st.account(br)["balance"], 158000)
        # Totals: per currency, and together only with a rough rate (marked approximate).
        m = c.call("GET", "/api/summary", env=1)["money"]
        self.assertEqual([(x["currency"], x["net_worth"]) for x in m["currencies"]], [("USD", 80000), ("BRL", 158000)])
        self.assertEqual((m["net_worth"], m["left_out"], m["approximate"]), (80000, ["BRL"], False))
        self.assertEqual(c.status("PUT", "/api/money", {"rates": {"BRL": "abc"}}, env=1), 400)
        c.call("PUT", "/api/money", {"rates": {"BRL": "0,20"}}, env=1)
        m = c.call("GET", "/api/summary", env=1)["money"]
        self.assertEqual((m["net_worth"], m["left_out"], m["approximate"]), (80000 + 31600, [], True))
        # Spending in reais counts in reports at the rough rate.
        cat = next(x["id"] for x in st.categories() if x["kind"] == "expense")
        c.call("POST", "/api/transactions", {"account_id": br, "date": "2026-03-05", "amount": "-100", "category_id": cat}, env=1)
        rows = st.spending_by_category("2026-03-01", "2026-03-31")
        self.assertEqual(sum(r["total"] for r in rows), 2000)
        # The tax report keeps to the main currency and names the others.
        self.assertEqual([a["name"] for a in st.tax_report(2026)["other_currencies"]], ["Brazil"])
        # A scheduled transfer can say what usually arrives.
        bid = c.call("POST", "/api/bills", {"kind": "transfer", "payee": "To Brazil", "account_id": us, "to_account_id": br,
                                            "amount": "100", "received": "540", "frequency": "Monthly",
                                            "next_date": "2026-04-01"}, env=1)["id"]
        c.call("POST", f"/api/bills/{bid}/enter", {}, env=1)
        self.assertEqual(st.account(br)["balance"], 158000 - 10000 + 54000)

    def test_simple_or_everything(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        # Any new install's first person, and every new sign-in, starts Simple.
        self.assertEqual(c.call("GET", "/api/settings")["detail"], "simple")
        c.call("POST", "/api/users", {"username": "sis", "password": "sister-pass-1"})
        c.call("POST", "/api/users", {"username": "pro", "password": "pro-pass-123", "show_everything": True})
        self.assertEqual(self.system.ui_settings(self.system.q1("SELECT id FROM users WHERE username='sis'")["id"])["detail"], "simple")
        self.assertEqual(self.system.ui_settings(self.system.q1("SELECT id FROM users WHERE username='pro'")["id"])["detail"], "full")
        # Sign-ins from before the choice existed keep everything.
        with self.system.lock:
            self.system.db.execute("UPDATE users SET ui_json='{}' WHERE username='alex'")
            self.system.db.commit()
        self.assertEqual(c.call("GET", "/api/settings")["detail"], "full")
        # Folds are remembered per person and place; a new overall choice starts them afresh.
        s = c.call("PUT", "/api/settings", {"folds": {"paystub": True, "entry": False, "Bad Key!": True}})
        self.assertEqual(s["folds"], {"paystub": True, "entry": False})
        s = c.call("PUT", "/api/settings", {"folds": {"entry": None}})
        self.assertEqual(s["folds"], {"paystub": True})
        s = c.call("PUT", "/api/settings", {"detail": "simple"})
        self.assertEqual((s["detail"], s["folds"]), ("simple", {}))
        self.assertEqual(c.status("PUT", "/api/settings", {"detail": "expert"}), 400)

    def test_backup_knows_its_version(self):
        import io, zipfile
        from moneyapp import version
        self.assertTrue(version.newer("1.10.0", "1.2.0"))
        self.assertFalse(version.newer("1.0.0", "1.0.0"))
        self.assertTrue(version.newer("2.0", "1.9.9"))
        snap = self.system.snapshot_bytes()
        self.assertEqual(System.backup_info(snap)["version"], version.VERSION)
        self.system.restore_bytes(snap)                        # same version: fine

        def stamped(v):
            src = zipfile.ZipFile(io.BytesIO(snap))
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as z:
                for n in src.namelist():
                    data = src.read(n)
                    if n == "moneythistle-backup.json":
                        info = json.loads(data)
                        if v is None:
                            info.pop("version")
                        else:
                            info["version"] = v
                        data = json.dumps(info).encode()
                    z.writestr(n, data)
            return buf.getvalue()
        self.system.restore_bytes(stamped(None))               # from before 1.0.0: fine
        self.system.restore_bytes(stamped("0.9.0"))            # older: fine (newer code reads older data)
        with self.assertRaises(ApiError) as e:
            self.system.restore_bytes(stamped("99.0.0"))       # newer: update first
        self.assertIn("Update MoneyThistle to 99.0.0", str(e.exception))

    def test_deleting_a_backup(self):
        folder = os.path.join(self.dir, "bk")
        self.bm.update_settings({"local_enabled": True, "local_dir": folder})
        first = self.bm.run("manual")[0]["name"]
        time.sleep(1.1)
        second = self.bm.run("manual")[0]["name"]
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        self.assertEqual(c.call("POST", "/api/backup/delete", {"destination": "folder", "name": first}), {"deleted": first})
        self.assertEqual(os.listdir(folder), [second])
        # The last one stays; names that aren't backups (or try to leave the folder) are refused.
        self.assertEqual(c.status("POST", "/api/backup/delete", {"destination": "folder", "name": second}), 400)
        self.assertEqual(c.status("POST", "/api/backup/delete", {"destination": "folder", "name": "..\\system.db"}), 400)
        self.assertEqual(os.listdir(folder), [second])
        self.assertEqual(self.system.backup_log(1)[0]["kind"], "delete")
        # Administrators only.
        c.call("POST", "/api/users", {"username": "vic", "password": "vic-pass-1947"})
        v = Client(base)
        v.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-1947"})
        self.assertEqual(v.status("POST", "/api/backup/delete", {"destination": "folder", "name": second}), 403)

    def test_source_code_of_this_copy(self):
        import io, zipfile
        from moneyapp import version
        # A copy's own program files, with a data folder, backups and settings beside it.
        root = os.path.join(self.dir, "copy")
        os.makedirs(os.path.join(root, "moneyapp", "static"))
        os.makedirs(os.path.join(root, "data"))
        for p, text in (("main.py", "print('changed')"), ("moneyapp/server.py", "x = 1"), ("LICENSE", "AGPL"),
                        ("moneyapp/static/app.js", "//"), ("data/money.db", "SECRET"), ("settings.json", "pw"),
                        ("moneyapp/backup.db", "SECRET")):
            with open(os.path.join(root, p), "w") as f:
                f.write(text)
        z = zipfile.ZipFile(io.BytesIO(version.source_zip(root)))
        names = sorted(z.namelist())
        self.assertEqual(names, ["moneythistle/LICENSE", "moneythistle/main.py",
                                 "moneythistle/moneyapp/server.py", "moneythistle/moneyapp/static/app.js"])
        self.assertEqual(z.read("moneythistle/main.py"), b"print('changed')")   # changes included
        # Anyone using it can download it, signed in or not.
        app, base = self._serve()
        with urllib.request.urlopen(base + "/api/source.zip") as r:
            self.assertEqual(r.headers["Content-Type"], "application/zip")
            got = zipfile.ZipFile(io.BytesIO(r.read())).namelist()
        self.assertIn("moneythistle/main.py", got)
        self.assertFalse(any("/data/" in n or n.endswith((".db", "settings.json")) for n in got))

    def test_backups_kept_daily_weekly_monthly(self):
        from moneyapp.backup import keep_plan
        s = {"keep_change": 3, "keep_scheduled": 3, "keep_daily": 7, "keep_weekly": 4, "keep_monthly": 12}
        name = lambda d, kind="auto": f"money-{kind}-{d:%Y%m%d-%H%M%S}.zip.enc"
        today = dt.datetime(2026, 11, 22, 20, 0)
        # A busy day: morning, noon and evening backups, then the days and months before.
        names = [name(today.replace(hour=h)) for h in (8, 12, 20)]
        names += [name(today - dt.timedelta(days=d, hours=2)) for d in range(1, 120)]
        names.append(name(today - dt.timedelta(days=3), "manual"))
        keep = keep_plan(names, s)
        self.assertEqual(keep[name(today.replace(hour=20))], "recent")
        self.assertIn(name(today - dt.timedelta(days=1, hours=2)), keep)      # yesterday survives the busy day
        self.assertEqual(keep[name(today - dt.timedelta(days=6, hours=2))], "daily")
        self.assertEqual(keep[name(today - dt.timedelta(days=7, hours=2))], "weekly")   # Sunday: last of its week
        self.assertNotIn(name(today - dt.timedelta(days=8, hours=2)), keep)  # 7 days in all, counting today
        self.assertEqual(sorted(n[11:19] for n, v in keep.items() if v == "weekly"), ["20261101", "20261108", "20261115"])
        self.assertEqual(sorted(n[11:19] for n, v in keep.items() if v == "monthly"),
                         ["20260731", "20260831", "20260930", "20261031"])   # last of each month (all there is)
        self.assertNotIn(name(today - dt.timedelta(days=3), "manual"), keep)  # manual: never in the plan, never deleted
        # Pruning a folder keeps exactly the plan (and every manual backup).
        folder = os.path.join(self.dir, "tiers")
        os.makedirs(folder)
        for n in names:
            open(os.path.join(folder, n), "wb").close()
        from moneyapp.backup import LocalTarget
        self.bm._prune(LocalTarget(folder), "auto", dict(self.bm.settings(), **s))
        left = set(os.listdir(folder))
        self.assertEqual(left, set(keep) | {name(today - dt.timedelta(days=3), "manual")})
        self.assertLess(len(left), 30)
        # Settings: limits, 0 turns a tier off.
        self.assertEqual(self.bm.update_settings({"keep_monthly": 0})["keep_monthly"], 0)
        with self.assertRaises(ApiError):
            self.bm.update_settings({"keep_daily": 120})

    def test_backup_after_start_never_waits_forever(self):
        # Tidying old receipts at start once left each untouched money file with an unfinished
        # change, and every backup waited for it forever (no backup, and every page hung).
        import threading
        self.system.create_env(self.system.create_user("alex", "correct-horse", "", True), "Household")
        App(self.system, self.bm)          # tidies at start
        for e in self.system.q("SELECT id FROM environments"):
            self.assertFalse(self.system.store(e["id"]).db.in_transaction)
        # And a change left open by mistake anywhere doesn't stop a backup either.
        st = self.system.store(1)
        st.db.execute("UPDATE settings SET value=value WHERE 0")
        st.db.execute("INSERT INTO settings(key,value) VALUES('leftover','1')")
        done = []
        t = threading.Thread(target=lambda: done.append(self.system.snapshot_bytes()), daemon=True)
        t.start(); t.join(20)
        self.assertTrue(done, "the backup waited forever")
        self.bm.update_settings({"local_enabled": True, "local_dir": os.path.join(self.dir, "bk")})
        self.assertTrue(self.bm.run("manual")[0]["ok"])

    def test_backups_while_entries_are_saved_never_hang(self):
        # A backup reading everything while entries are saved (each recording its change)
        # once took two locks in opposite orders and every page hung.
        import threading
        st = self.system.store(1)
        self.assertIs(st.lock, self.system.lock)
        acct = st.save_account({"name": "Chk", "type": "Checking", "opening_balance": "10"})
        stop, errors = threading.Event(), []

        def saving():
            try:
                for i in range(150):
                    st.save_transaction({"account_id": acct, "amount": "-1", "payee": f"P{i}"})
            except Exception as e:
                errors.append(e)

        def backing_up():
            try:
                while not stop.is_set():
                    self.system.snapshot_bytes()
            except Exception as e:
                errors.append(e)
        a, b = threading.Thread(target=saving, daemon=True), threading.Thread(target=backing_up, daemon=True)
        a.start(); b.start()
        a.join(60)
        stop.set(); b.join(60)
        self.assertFalse(a.is_alive() or b.is_alive(), "saving and backing up waited for each other")
        self.assertEqual(errors, [])

    def test_receipts_attached_to_entries(self):
        import base64, hashlib, io, zipfile
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        st = self.system.store(1)
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "100"})
        tid = c.call("POST", "/api/transactions", {"account_id": chk, "amount": "-12.34", "payee": "Hardware"}, env=1)["id"]
        photo = b"\xff\xd8\xff\xe0" + b"receipt pixels" * 50
        sha = hashlib.sha256(photo).hexdigest()
        r = c.call("POST", f"/api/transactions/{tid}/attachments",
                   {"name": "IMG_0042.JPG", "data": base64.b64encode(photo).decode()}, env=1)
        self.assertEqual([a["name"] for a in r["attachments"]], ["IMG_0042.JPG"])
        aid = r["id"]
        # Kept once in the data folder, named by its contents; the register shows a paper clip.
        self.assertTrue(os.path.exists(os.path.join(self.dir, "attachments", sha)))
        row = next(t for t in c.call("GET", f"/api/transactions?account={chk}", env=1) if t["id"] == tid)
        self.assertEqual(row["attachments"], 1)
        # Opened in the browser: the file itself, with its type (a link passes the environment in the address).
        with c.opener.open(urllib.request.Request(f"{base}/api/attachments/{aid}?env=1")) as resp:
            self.assertEqual((resp.read(), resp.headers["Content-Type"]), (photo, "image/jpeg"))
        # Only photos and PDFs, recognised by their contents (not their name).
        bad = base64.b64encode(b"<script>alert(1)</script>").decode()
        self.assertEqual(c.status("POST", f"/api/transactions/{tid}/attachments", {"name": "x.jpg", "data": bad}, env=1), 400)
        pdf = c.call("POST", f"/api/transactions/{tid}/attachments",
                     {"name": "invoice", "data": base64.b64encode(b"%PDF-1.4 hello").decode()}, env=1)
        self.assertEqual(pdf["attachments"][1]["name"], "invoice.pdf")
        # In every backup, and back after a restore.
        z = zipfile.ZipFile(io.BytesIO(self.system.snapshot_bytes()))
        self.assertEqual(z.read("attachments/" + sha), photo)
        snap = self.system.snapshot_bytes()
        os.remove(os.path.join(self.dir, "attachments", sha))
        self.system.restore_bytes(snap)
        self.assertTrue(os.path.exists(os.path.join(self.dir, "attachments", sha)))
        # Deleting the entry sets its receipts aside; undoing the delete brings them back.
        c.call("DELETE", f"/api/transactions/{tid}", env=1)
        st = self.system.store(1)
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM attachments WHERE transaction_id IS NOT NULL")["n"], 0)
        newer = c.call("POST", "/api/transactions", {"account_id": chk, "amount": "-1", "payee": "Other"}, env=1)["id"]
        self.assertEqual(c.call("GET", f"/api/transactions/{newer}/attachments", env=1), [])   # not someone else's receipts
        op = next(o for o in c.call("GET", "/api/history")["ops"] if o["changes"][0]["action"] == "delete"
                  and o["changes"][0]["kind"] == "transaction")
        c.call("POST", "/api/history/undo", {"op": op["op"]})
        back = st.q1("SELECT id FROM transactions WHERE payee='Hardware'")["id"]
        self.assertEqual(len(c.call("GET", f"/api/transactions/{back}/attachments", env=1)), 2)
        # Removing one; the history says who attached and removed what.
        c.call("DELETE", f"/api/attachments/{aid}", env=1)
        self.assertEqual(len(c.call("GET", f"/api/transactions/{back}/attachments", env=1)), 1)
        sums = [o["changes"][0]["summary"] for o in c.call("GET", "/api/history")["ops"][:2]]
        self.assertTrue(sums[0].startswith("Removed IMG_0042.JPG from Hardware"))
        # Files nothing lists any more are cleared away (the PDF stays).
        from moneyapp import attachments
        attachments.tidy(self.system)
        self.assertFalse(os.path.exists(os.path.join(self.dir, "attachments", sha)))
        self.assertEqual(len(os.listdir(os.path.join(self.dir, "attachments"))), 1)
        # Papers kept with an account (no entry): a card where only statements are entered.
        card = st.save_account({"name": "Costco Visa", "type": "Credit Card"})
        tv = c.call("POST", f"/api/accounts/{card}/attachments",
                    {"name": "tv.pdf", "data": base64.b64encode(b"%PDF-1.4 tv").decode(),
                     "note": "Big TV, warranty 2 years", "doc_date": "2026-03-14"}, env=1)
        self.assertEqual([(a["name"], a["note"], a["doc_date"]) for a in tv["attachments"]],
                         [("tv.pdf", "Big TV, warranty 2 years", "2026-03-14")])
        tv_id = tv["id"]
        with c.opener.open(urllib.request.Request(f"{base}/api/attachments/{tv_id}?env=1")) as resp:
            self.assertEqual(resp.read(), b"%PDF-1.4 tv")
        # Notes can be added or changed later; search finds words in notes, payees, accounts.
        pdf_id = pdf["id"]
        c.call("PUT", f"/api/attachments/{pdf_id}", {"note": "Drill invoice"}, env=1)
        found = lambda qs: [f["name"] for f in c.call("GET", "/api/attachments" + qs, env=1)["files"]]
        self.assertEqual(found("?q=warranty"), ["tv.pdf"])
        self.assertEqual(found("?q=hardware"), ["invoice.pdf"])          # the entry's payee
        self.assertEqual(found("?q=drill+invoice"), ["invoice.pdf"])     # every word must be found
        self.assertEqual(found("?q=costco"), ["tv.pdf"])                 # the account's name
        self.assertEqual(found(f"?account={card}"), ["tv.pdf"])
        self.assertEqual(found("?from=2026-03-01&to=2026-03-31"), ["tv.pdf"])
        self.assertEqual(sorted(found("")), ["invoice.pdf", "tv.pdf"])
        self.assertEqual(c.status("PUT", f"/api/attachments/{tv_id}", {"doc_date": "soon"}, env=1), 400)
        # Moving the card to another environment takes its papers along.
        me = c.call("GET", "/api/me")["user"]["id"]
        biz = self.system.create_env(me, "Business")
        c.call("POST", "/api/accounts/move", {"to": biz, "accounts": [card]}, env=1)
        self.assertEqual(found(f"?q=warranty"), [])
        moved = c.call("GET", "/api/attachments?q=warranty", env=biz)["files"]
        self.assertEqual([(f["name"], f["account_name"], f["date"]) for f in moved], [("tv.pdf", "Costco Visa", "2026-03-14")])
        # A viewer can look but not add.
        c.call("POST", "/api/users", {"username": "vic", "password": "vic-pass-1947"})
        self.system.set_member(1, "vic", "viewer")
        v = Client(base)
        v.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-1947"})
        self.assertEqual(len(v.call("GET", f"/api/transactions/{back}/attachments", env=1)), 1)
        self.assertEqual(v.status("POST", f"/api/transactions/{back}/attachments", {"name": "a.pdf", "data": base64.b64encode(b"%PDF-1").decode()}, env=1), 403)

    def test_home_and_budget_across_environments(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        me = c.call("GET", "/api/me")["user"]["id"]
        home = self.system.create_env(me, "Household")
        p, h = self.system.store(1), self.system.store(home)
        groc = lambda st: next(x["id"] for x in st.categories() if x["full_name"] == "Groceries")
        mine = p.save_account({"name": "My Checking", "type": "Checking", "opening_balance": "100"})
        joint = h.save_account({"name": "Joint Checking", "type": "Checking", "opening_balance": "1000"})
        today = dt.date.today().isoformat()
        p.save_transaction({"account_id": mine, "date": today, "amount": "-30", "payee": "Shop", "category_id": groc(p)})
        h.save_transaction({"account_id": joint, "date": today, "amount": "-70", "payee": "Market", "category_id": groc(h)})
        p.set_budget([{"category_id": groc(p), "amount": "200", "in_budget": True}])
        h.set_budget([{"category_id": groc(h), "amount": "500", "in_budget": True}])
        s = c.call("GET", "/api/summary?scope=all", env=1)
        self.assertEqual(sorted((a["name"], a["env_name"]) for a in s["accounts"]),
                         [("Joint Checking", "Household"), ("My Checking", "Personal")])
        self.assertEqual(s["net_worth"], 10000 - 3000 + 100000 - 7000)
        self.assertEqual({t["payee"] for t in s["recent"]}, {"Shop", "Market"})
        self.assertEqual(s["spending"][0]["total"], 10000)
        b = c.call("GET", f"/api/budget?scope=all&month={today[:7]}", env=1)
        g = next(r for r in b["rows"] if r["name"] == "Groceries")
        self.assertEqual((g["budget"], g["actual"], b["combined"]), (70000, 10000, True))
        self.assertEqual(sorted(g["envs"]), ["Household", "Personal"])
        # Choosing which environments: Personal + Household, leaving Business out.
        biz = self.system.create_env(me, "Business")
        bs = self.system.store(biz)
        bacct = bs.save_account({"name": "Business Checking", "type": "Checking", "opening_balance": "5000"})
        bs.save_transaction({"account_id": bacct, "date": today, "amount": "-900", "payee": "Supplies", "category_id": groc(bs)})
        every = c.call("GET", "/api/summary?scope=all", env=1)
        self.assertEqual(len(every["accounts"]), 3)
        two = c.call("GET", f"/api/summary?scope=all&envs=1,{home}", env=1)
        self.assertEqual(sorted(a["name"] for a in two["accounts"]), ["Joint Checking", "My Checking"])
        self.assertEqual(two["net_worth"], 10000 - 3000 + 100000 - 7000)
        sp = c.call("GET", f"/api/reports/spending?kind=expense&from={today}&to={today}&scope=all&envs=1,{home}", env=1)
        self.assertEqual(sp[0]["total"], 10000)
        # The one in view is always included; environments you don't belong to never are.
        only = c.call("GET", f"/api/summary?scope=all&envs={biz}", env=home)
        self.assertEqual(sorted(a["name"] for a in only["accounts"]), ["Business Checking", "Joint Checking"])
        self.assertEqual(len(c.call("GET", "/api/summary?scope=all&envs=999", env=1)["accounts"]), 1)

    def test_card_payment_links_however_scheduled(self):
        # A payment into a card is a card payment (a bill too) however it was scheduled: by the
        # card's details or as a plain transfer, here or from another environment. Each links
        # to the card's own website.
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        hchk = c.call("POST", "/api/accounts", {"name": "Joint Checking", "type": "Checking",
                                                "details": {"website": "bank.example.com"}}, env=hh)["id"]
        macys = c.call("POST", "/api/accounts", {"name": "Store Card", "type": "Credit Card",
                                                 "details": {"website": "cards.example.com/pay"}}, env=1)["id"]
        visa = c.call("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card", "details": {
            "website": "visa.example.com", "due_day": 20, "auto_pay": True, "pay_mode": "fixed", "pay_amount": "200",
            "pay_from_env_id": hh, "pay_from_account_id": hchk}}, env=1)["id"]
        # A plain scheduled transfer from Household into the store card, through a connection.
        lid = self.system.owned_link(1, hh, hchk, 1, macys)
        c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Store card", "account_id": hchk, "x_link_id": lid,
                                      "x_dir": "out", "x_label": "Store Card (Personal)", "amount": "35",
                                      "frequency": "Monthly", "next_date": "2030-01-05"}, env=hh)
        # And one inside Personal: a plain transfer into the card.
        pchk = c.call("POST", "/api/accounts", {"name": "My Checking", "type": "Checking"}, env=1)["id"]
        c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Card", "account_id": pchk, "to_account_id": macys,
                                      "amount": "10", "frequency": "Monthly", "next_date": "2030-01-06"}, env=1)
        hb = {b["payee"]: b for b in c.call("GET", "/api/bills", env=hh)["bills"]}
        self.assertEqual((hb["Visa payment"]["to_card"], hb["Visa payment"]["pay_url"]), (True, "https://visa.example.com"))
        self.assertEqual((hb["Store card"]["to_card"], hb["Store card"]["pay_url"]), (True, "https://cards.example.com/pay"))
        pb = c.call("GET", "/api/bills", env=1)
        mine = {b["payee"]: b for b in pb["bills"]}
        self.assertEqual((mine["Card"]["to_card"], mine["Card"]["pay_url"]), (True, "https://cards.example.com/pay"))
        # (it's here too, as this environment's own half: what arrives on the card)
        self.assertEqual((mine["Store card"]["x_dir"], mine["Store card"]["to_card"], mine["Store card"]["pay_url"]),
                         ("in", True, "https://cards.example.com/pay"))
        self.assertNotIn("Store card", [b["payee"] for b in pb["related"]["bills"]])
        # A transfer to an account that isn't a card stays a transfer ("View account").
        sav = c.call("POST", "/api/accounts", {"name": "Savings", "type": "Savings"}, env=1)["id"]
        c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Save", "account_id": pchk, "to_account_id": sav,
                                      "amount": "5", "frequency": "Monthly", "next_date": "2030-01-07"}, env=1)
        save = next(b for b in c.call("GET", "/api/bills", env=1)["bills"] if b["payee"] == "Save")
        self.assertFalse(save.get("to_card"))
        self.assertIsNotNone(visa)
        # A card website kept without https:// (older or imported details) still links.
        st1 = self.system.store(1)
        st1.db.execute("UPDATE accounts SET details=? WHERE id=?", (json.dumps({"website": "store.example.com/pay"}), macys))
        st1.db.commit()
        hb = {b["payee"]: b for b in c.call("GET", "/api/bills", env=hh)["bills"]}
        self.assertEqual(hb["Store card"]["pay_url"], "https://store.example.com/pay")
        # Scheduling through a connection: only one of this account's own.
        with self.assertRaises(Exception):
            c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Nope", "account_id": pchk, "x_link_id": lid,
                                          "x_dir": "out", "amount": "1", "frequency": "Monthly", "next_date": "2030-01-05"}, env=1)

    def test_recent_is_one_line_per_transaction(self):
        # Home's recent entries: a paycheck with its paystub, a split, a transfer: one line each.
        st = self.store
        chk = st.save_account({"name": "Chk", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "100"})
        sav = st.save_account({"name": "Sav", "opening_date": "2019-01-01", "type": "Savings"})
        st.save_transaction({"account_id": chk, "date": "2026-01-03", "payee": "Move", "amount": "-40",
                             "transfer_account_id": sav})
        st.save_transaction({"account_id": chk, "date": "2026-01-02", "payee": "Coffee", "amount": "-4"})
        rec = st.recent_entries(8)
        self.assertEqual([(r["payee"], r["amount"]) for r in rec], [("Move", -4000), ("Coffee", -400)])
        # A loan payment (a split with a transfer part into the loan): one line, its total.
        s2 = Store(os.path.join(self.dir, "loan.db"))
        self.addCleanup(s2.close)
        load_sample(s2)
        rows = s2.recent_entries(30)
        loans = [r for r in rows if r["payee"] == "Riverbank Auto Finance"]
        self.assertTrue(loans)
        self.assertTrue(all(r["category_label"] == "Split" for r in loans), loans)
        self.assertFalse(any((r.get("category_label") or "").startswith("Transfer to Car Loan") for r in rows))

    def test_shared_pushover(self):
        # The administrators' Pushover, shared: someone else only picks their device; the
        # token and key are the administrators' and never shown.
        from moneyapp.notify import Notifier
        import urllib.parse
        nt = Notifier(self.system, self.dir)
        admin = self.system.create_user("alex", "correct-horse", "Alex", True)
        tati = self.system.create_user("tati", "battery-staple", "Tati", False)
        nt.save({"pushover": {"enabled": True, "app_token": "apptok", "user_key": "ukey"}})
        with self.assertRaises(ApiError):   # not shared yet
            nt.save({"pushover": {"enabled": True, "use_shared": True, "device": "tati-phone"}}, tati)
        nt.save({"share_pushover": True})
        pub = nt.public(tati)
        self.assertTrue(pub["shared_pushover_available"])
        self.assertTrue(pub["pushover"]["use_shared"])   # (someone new starts on the shared one)
        with self.assertRaises(ApiError):   # the device is needed
            nt.save({"pushover": {"enabled": True, "use_shared": True, "device": ""}}, tati)
        pub = nt.save({"pushover": {"enabled": True, "use_shared": True, "device": "tati-phone"}}, tati)
        self.assertEqual((pub["pushover"]["app_token"], pub["pushover"]["user_key"]), ("", ""))
        sent = []
        nt._post = lambda url, data, headers=None: sent.append(urllib.parse.parse_qs(data.decode()))
        self.assertEqual(nt.send("T", "B", ["pushover"], who=tati), {"pushover": "ok"})
        self.assertEqual((sent[0]["token"], sent[0]["user"], sent[0]["device"]), (["apptok"], ["ukey"], ["tati-phone"]))
        # More than one device: Pushover takes them as a list.
        nt.save({"pushover": {"enabled": True, "use_shared": True, "device": " tati-phone , tati-tablet ,"}}, tati)
        nt.send("T", "B", ["pushover"], who=tati)
        self.assertEqual(sent[-1]["device"], ["tati-phone,tati-tablet"])
        # Test messages and the daily summary are dressed: the logo, facts in bold; color only
        # for trouble. (Single alerts stay plain.)
        nt.send("T", "Due Dec 3: City Power $94.54 (Checking)\nOVERDUE 2026-11-01: Rent $900.00 (Checking)",
                ["pushover"], who=tati, dressed=True)
        self.assertEqual(sent[-1]["html"], ["1"])
        self.assertIn("<b>City Power $94.54</b>", sent[-1]["message"][0])
        self.assertIn('<font color="#c2352b">OVERDUE', sent[-1]["message"][0])
        self.assertTrue(sent[-1]["attachment_base64"][0] and sent[-1]["attachment_type"] == ["image/png"])
        nt.send("T", "B", ["pushover"], who=tati)
        self.assertNotIn("html", sent[-1])
        # ntfy and Gotify: no picture or app address in any message (the person's ruling); ntfy's
        # dressed messages upload the logo itself, Gotify relies on its own app image.
        posts = []
        nt._post = lambda url, data, headers=None, method="POST": posts.append((url, data, headers or {}, method))
        chans = {"ntfy": {"enabled": True, "server": "https://ntfy.example.com", "topic": "mt-x7"},
                 "gotify": {"enabled": True, "server": "https://gotify.example.com", "token": "gtok"}}
        nt.save(chans, tati)
        for dressed in (True, False):
            posts.clear()
            self.assertEqual(nt.send("T", "Due Dec 3: City Power $94.54 (Checking)", ["ntfy", "gotify"], who=tati, dressed=dressed),
                             {"ntfy": "ok", "gotify": "ok"})
            for url, data, headers, method in posts:
                self.assertFalse(any(k.lower() in ("icon", "attach", "x-icon", "x-attach") for k in headers))
                text = urllib.parse.unquote(url) + " " + (data.decode("utf-8", "replace") if not data.startswith(b"\x89PNG") else "")
                self.assertNotIn("bigImageUrl", text)
                self.assertNotIn("/brand/", text)
                self.assertNotIn(".png", text.replace("filename=moneythistle.png", ""))
        ntfy_put = [p for p in posts if "ntfy" in p[0]]
        self.assertEqual(ntfy_put[0][3], "POST")      # (plain alerts: text only)
        posts.clear()
        nt.send("T", "B", ["ntfy"], who=tati, dressed=True)
        self.assertEqual(posts[0][3], "PUT")           # (dressed: the logo uploaded as a file)
        self.assertTrue(posts[0][1].startswith(b"\x89PNG"))
        self.assertIn("markdown=yes", posts[0][0])
        # Find devices with keys Pushover refuses: a plain reason, whatever its answer looks like.
        import io
        import urllib.request as ureq
        orig = ureq.urlopen
        for body in (b'{"errors": ["application token is invalid"], "status": 0}', b"[1, 2]", b"<html>oops", None):
            def refuse(*a, _b=body, **k):
                raise urllib.error.HTTPError("https://api.pushover.net", 400, "Bad Request", {}, io.BytesIO(_b) if _b is not None else None)
            ureq.urlopen = refuse
            try:
                with self.assertRaises(ApiError) as e:
                    nt.pushover_devices(tati, {"use_shared": True})
                self.assertTrue(str(e.exception).startswith("Pushover didn't accept them"))
            finally:
                ureq.urlopen = orig
        # Failures say why in plain words first.
        from moneyapp.notify import plain_error
        import urllib.error
        self.assertTrue(plain_error(urllib.error.URLError(ConnectionRefusedError(111, "refused"))).startswith("The server refused the connection"))
        self.assertTrue(plain_error(urllib.error.HTTPError("u", 401, "no", {}, None)).startswith("The server rejected the token or key"))
        # Unshared again: her setup stops working until she uses her own.
        nt.save({"share_pushover": False})
        self.assertNotEqual(nt.send("T", "B", ["pushover"], who=tati)["pushover"], "ok")
        self.assertIsNotNone(admin)

    def test_statement_with_a_card_payment_from_another_environment(self):
        # Mike's setup: the card in Personal, kept by statement balance, its payment kept in
        # Household (where the paying account moved). Recording it offers the statement, and
        # the statement goes in the card's own environment.
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        hchk = c.call("POST", "/api/accounts", {"name": "Joint Checking", "type": "Checking", "opening_balance": "3000"}, env=hh)["id"]
        due = (dt.date.today() + dt.timedelta(days=5)).day
        card = c.call("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card", "opening_balance": "-500",
                                                 "details": {"due_day": due, "statement_day": "19", "card_mode": "statement",
                                                             "auto_pay": True, "pay_mode": "fixed", "pay_amount": "200",
                                                             "pay_from_env_id": hh, "pay_from_account_id": hchk}}, env=1)["id"]
        hb = next(b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b["payee"] == "Visa payment")
        self.assertIsNone(hb["card_account_id"])
        self.assertEqual((hb["card_mode"], hb["statement_day"], hb["card_owed"]), ("statement", 19, 50000))
        home = c.call("GET", "/api/summary?days=40", env=hh)
        self.assertTrue(any(u["payee"] == "Visa payment" and u.get("card_mode") == "statement" for u in home["upcoming"]))
        today = dt.date.today().isoformat()
        c.call("POST", f"/api/bills/{hb['id']}/enter", {"statement_balance": "450", "statement_date": today}, env=hh)
        cst = self.system.store(1)
        self.assertEqual(cst.account(card)["details"]["last_statement"]["balance"], 45000)
        self.assertEqual(cst.account(card)["balance"], 0)          # owed the statement's 450, then paid it
        self.assertEqual(self.system.store(hh).account(hchk)["balance"], 300000 - 45000)

    def test_card_paid_from_another_environment_and_deleting(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        hchk = c.call("POST", "/api/accounts", {"name": "Joint Checking", "type": "Checking", "opening_balance": "3000"}, env=hh)["id"]
        due = (dt.date.today() + dt.timedelta(days=5)).day
        card_det = {"due_day": due, "auto_pay": True, "pay_mode": "fixed", "pay_amount": "200",
                    "pay_from_env_id": hh, "pay_from_account_id": hchk}
        card = c.call("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card", "opening_balance": "-500",
                                                 "details": card_det}, env=1)["id"]
        # Kept in Household (where the money leaves), through a connection made by itself.
        hb = [b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b["payee"] == "Visa payment"]
        self.assertEqual(len(hb), 1)
        self.assertEqual((hb[0]["account_id"], hb[0]["x_dir"], hb[0]["amount"]), (hchk, "out", 20000))
        self.assertTrue(self.system.q1("SELECT 1 FROM links WHERE status='active' AND id=?", (hb[0]["x_link_id"],)))
        # Shown in Personal too, saying where it lives; nothing scheduled twice.
        mine = c.call("GET", "/api/bills", env=1)
        self.assertEqual([b["payee"] for b in mine["bills"]], [])
        self.assertEqual([(b["payee"], b["from_env"]["id"]) for b in mine["related"]["bills"]], [("Visa payment", hh)])
        home = c.call("GET", "/api/summary?days=40", env=1)
        self.assertTrue(any(u["payee"] == "Visa payment" and u["env_id"] == hh for u in home["upcoming"]))
        # Recorded (in Household): the card owes less in Personal.
        c.call("POST", f"/api/bills/{hb[0]['id']}/enter", {}, env=hh)
        self.assertEqual(self.system.store(1).account(card)["balance"], -30000)
        # Back to paying it from Personal: Household's stops, the card's own starts.
        pchk = c.call("POST", "/api/accounts", {"name": "My Checking", "type": "Checking", "opening_balance": "800"}, env=1)["id"]
        det = dict(card_det, pay_from_account_id=pchk)
        det.pop("pay_from_env_id")
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card", "opening_balance": "-500",
                                               "details": det}, env=1)
        self.assertFalse([b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b["payee"] == "Visa payment"])
        self.assertEqual([b["card_account_id"] for b in c.call("GET", "/api/bills", env=1)["bills"]], [card])
        # Only between environments you own.
        c.call("POST", "/api/users", {"username": "vic", "password": "vic-pass-123"})
        c.call("PUT", "/api/envs/1/members", {"username": "vic", "role": "editor"})
        v = Client(base)
        v.call("POST", "/api/login", {"username": "vic", "password": "vic-pass-123"})
        self.assertEqual(v.status("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card",
                                                                  "details": card_det}, env=1), 403)
        # Deleting: a transfer to it keeps saying where it went; a connected account asks first.
        st = self.system.store(1)
        st.save_transaction({"account_id": pchk, "amount": "-50", "payee": "Pay card", "transfer_account_id": card})
        req = c._req("DELETE", f"/api/accounts/{card}", None, 1)
        with self.assertRaises(urllib.error.HTTPError) as e:
            c.opener.open(req)
        self.assertEqual(e.exception.code, 409)
        self.assertEqual(json.loads(e.exception.read())["field"], "connected")
        c.call("DELETE", f"/api/accounts/{card}?end=1", env=1)
        self.assertFalse(any(a["id"] == card for a in st.accounts()))
        left = [t for t in st.transactions(account_id=pchk) if t["payee"] == "Pay card"][0]
        self.assertEqual(left["category_label"], "Transfer to Visa (deleted)")
        paid = [t for t in self.system.store(hh).transactions(account_id=hchk) if t["amount"] == -20000][0]
        self.assertEqual(paid["category_label"], "Transfer to Visa (Personal)")
        self.assertEqual(self.system.store(hh).account(hchk)["balance"], 280000)    # its side stays

    def test_card_payment_changes_from_either_side(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        wrong = c.call("POST", "/api/accounts", {"name": "Wrong Checking", "type": "Checking"}, env=1)["id"]
        right = c.call("POST", "/api/accounts", {"name": "Right Checking", "type": "Checking"}, env=1)["id"]
        day = (dt.date.today() + dt.timedelta(days=5)).day
        det = {"due_day": day, "auto_pay": True, "pay_mode": "varies", "pay_amount": "100", "pay_from_account_id": wrong}
        card = c.call("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card", "details": det}, env=1)["id"]
        st = self.system.store(1)
        form = lambda d, **kw: dict(d, pay_amount=f"{d['pay_amount'] / 100:.2f}", **kw)   # as the screen sends it
        bill = next(b for b in c.call("GET", "/api/bills", env=1)["bills"] if b.get("card_account_id") == card)
        # Changed in Bills & Deposits: from another account, a set amount, another day.
        nd = (dt.date.today() + dt.timedelta(days=9)).isoformat()
        c.call("PUT", f"/api/bills/{bill['id']}", {"kind": "transfer", "payee": "Visa payment", "account_id": right,
                                                  "amount": "150", "amount_mode": "fixed", "frequency": "Monthly",
                                                  "next_date": nd}, env=1)
        b2 = next(b for b in c.call("GET", "/api/bills", env=1)["bills"] if b["id"] == bill["id"])
        self.assertEqual((b2["account_id"], b2["to_account_id"], b2["amount"], b2["card_account_id"]), (right, card, 15000, card))
        d = st.account(card)["details"]
        self.assertEqual((d["pay_from_account_id"], d["pay_mode"], d["pay_amount"], d["due_day"]),
                         (right, "fixed", 15000, dt.date.fromisoformat(nd).day))
        # ...and saving the card's details later keeps it (one payment, from the right account).
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card", "details": form(d)}, env=1)
        mine = [b for b in c.call("GET", "/api/bills", env=1)["bills"] if b["to_account_id"] == card]
        self.assertEqual([(b["account_id"], b["amount"]) for b in mine], [(right, 15000)])
        # Paid from Household: changed from Household's Bills & Deposits to its other account.
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        h1 = c.call("POST", "/api/accounts", {"name": "Joint 1", "type": "Checking"}, env=hh)["id"]
        h2 = c.call("POST", "/api/accounts", {"name": "Joint 2", "type": "Checking"}, env=hh)["id"]
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card",
                                               "details": form(d, pay_from_env_id=hh, pay_from_account_id=h1)}, env=1)
        hb = next(b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b.get("x_card"))
        c.call("PUT", f"/api/bills/{hb['id']}", {"payee": "Visa payment", "account_id": h2, "amount": "150",
                                                 "amount_mode": "fixed", "next_date": hb["next_date"]}, env=hh)
        hb2 = next(b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b.get("x_card"))
        self.assertEqual(hb2["account_id"], h2)
        self.assertEqual(self.system.link_other_side(hb2["x_link_id"], hh, h2), (1, card))
        self.assertEqual((st.account(card)["details"]["pay_from_env_id"], st.account(card)["details"]["pay_from_account_id"]), (hh, h2))
        self.assertEqual([b["account_id"] for b in c.call("GET", "/api/bills", env=1)["related"]["bills"]], [h2])
        # Renamed, the card's new name shows on Household's side.
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa Gold", "type": "Credit Card",
                                               "details": form(st.account(card)["details"])}, env=1)
        self.assertIn("Visa Gold (Personal)", [b["to_account_name"] for b in c.call("GET", "/api/bills", env=hh)["bills"]])

    def test_card_payment_left_by_a_move_is_taken_back(self):
        # A move leaves the card's payment as a plain transfer the card doesn't keep; saving
        # the card's details takes it back instead of making a second one.
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        h1 = c.call("POST", "/api/accounts", {"name": "Joint", "type": "Checking"}, env=hh)["id"]
        p1 = c.call("POST", "/api/accounts", {"name": "Mine", "type": "Checking"}, env=1)["id"]
        card = c.call("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card"}, env=1)["id"]
        lid = self.system.owned_link(1, hh, h1, 1, card)
        self.system.store(hh).save_bill({"kind": "transfer", "payee": "Visa payment", "account_id": h1, "amount": "90",
                                         "frequency": "Monthly", "next_date": dt.date.today().isoformat(),
                                         "x_link_id": lid, "x_dir": "out", "x_label": "Visa (Personal)"})
        day = (dt.date.today() + dt.timedelta(days=4)).day
        det = {"due_day": day, "auto_pay": True, "pay_mode": "fixed", "pay_amount": "90",
               "pay_from_env_id": hh, "pay_from_account_id": h1}
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card", "details": det}, env=1)
        hb = [b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b["payee"] == "Visa payment"]
        self.assertEqual(len(hb), 1)                                   # taken back, not a second one
        self.assertEqual(hb[0]["x_card"], f"1:{card}")
        # Now paid from Personal: Household's stops, Personal's is the only one.
        det = dict(det, pay_from_account_id=p1)
        det.pop("pay_from_env_id")
        c.call("PUT", f"/api/accounts/{card}", {"name": "Visa", "type": "Credit Card", "details": det}, env=1)
        self.assertFalse([b for b in c.call("GET", "/api/bills", env=hh)["bills"] if b["payee"] == "Visa payment"])
        self.assertEqual([b["account_id"] for b in c.call("GET", "/api/bills", env=1)["bills"]
                          if b["payee"] == "Visa payment"], [p1])

    def test_looking_ahead_choice_follows_the_person(self):
        # The accounts Looking ahead shows are kept with the sign-in: another browser or a phone
        # (a new sign-in) sees the same, per environment.
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        c.call("PUT", "/api/settings", {"forecast": {"1": ["3", "4", "s2"], "all": ["3"], "../x": ["9"]},
                                        "forecast_total": False})
        phone = Client(base)
        phone.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        s = phone.call("GET", "/api/settings")
        self.assertEqual(s["forecast"], {"1": ["3", "4", "s2"], "all": ["3"]})
        self.assertFalse(s["forecast_total"])
        phone.call("PUT", "/api/settings", {"forecast": {"1": None}})        # back to the usual accounts
        self.assertEqual(c.call("GET", "/api/settings")["forecast"], {"all": ["3"]})
        # Bills & Deposits: hiding automatic items follows the person the same way.
        self.assertNotIn("bills_show_auto", c.call("GET", "/api/settings"))   # (shown unless turned off)
        phone.call("PUT", "/api/settings", {"bills_show_auto": False})
        self.assertFalse(c.call("GET", "/api/settings")["bills_show_auto"])
        # The themes: high contrast and the colorblind-safe pair are choices like dark.
        for th in ("contrast", "cb-light", "cb-dark", "light"):
            self.assertEqual(phone.call("PUT", "/api/settings", {"theme": th})["theme"], th)
        with self.assertRaises(Exception):
            phone.call("PUT", "/api/settings", {"theme": "neon"})
        # The Accounts list: favorites and order are the person's own, per environment.
        phone.call("PUT", "/api/settings", {"accts": {"1": {"fav": [3, "4"], "order": [4, 3, 7, "x"]}, "nope": {"fav": [1]}}})
        self.assertEqual(c.call("GET", "/api/settings")["accts"], {"1": {"fav": [3, 4], "order": [4, 3, 7]}})
        bo = Client(base)   # someone else keeps their own
        c.call("POST", "/api/users", {"username": "bo", "password": "battery-staple", "display_name": "Bo"})
        bo.call("POST", "/api/login", {"username": "bo", "password": "battery-staple"})
        self.assertNotIn("accts", bo.call("GET", "/api/settings"))

    def test_restart_arguments(self):
        # A restart (in place in a container, or as a fresh copy) keeps the data folder and port,
        # opens no new browser tab and loads no sample data.
        import main
        old = sys.argv
        try:
            sys.argv = ["main.py", "--data", "/data", "--port", "9090", "--demo", "--host", "127.0.0.1"]
            self.assertEqual(main.restart_args(), ["--data", "/data", "--port", "9090", "--no-browser"])
        finally:
            sys.argv = old
        self._env(MONEYTHISTLE_INSTALL="docker")
        self.assertTrue(main.in_container())

    def test_clearing_ended_connections(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        hh = c.call("POST", "/api/envs", {"name": "Household"})["id"]
        a = c.call("POST", "/api/accounts", {"name": "Mine", "type": "Checking"}, env=1)["id"]
        b = c.call("POST", "/api/accounts", {"name": "Ours", "type": "Checking"}, env=hh)["id"]
        live = self.system.owned_link(1, 1, a, hh, b)
        old = self.system.exec("INSERT INTO links(env_a,account_a,env_b,account_b,status,created_by,created) "
                               "VALUES(1,?,?,?,'ended',1,'2026-01-01')", (a, hh, b))
        c.call("POST", "/api/users", {"username": "kim", "password": "kim-pass-123"})
        k = Client(base)
        k.call("POST", "/api/login", {"username": "kim", "password": "kim-pass-123"})
        self.assertEqual(k.call("POST", "/api/connections/clear-ended"), {"connections": 0, "shares": 0})   # not theirs
        self.assertEqual(c.call("POST", "/api/connections/clear-ended")["connections"], 1)
        ids = [l["id"] for l in c.call("GET", "/api/links")]
        self.assertIn(live, ids)
        self.assertNotIn(old, ids)

    def test_email_looks(self):
        # Emails go as plain text plus a dressed-up version: the wordmark inside the email
        # (nothing fetched), links, a button for a link on its own line, lists.
        from moneyapp.notify import email_html, _wordmark
        h = email_html("Welcome to MoneyThistle", "Hello <Sam>,\n\n   http://x.lan:8080/#/reset/tok\n\n"
                       "What you can see:\n  - Personal (owner)\n\nSee http://x.lan:8080/ any time.", "logo1")
        self.assertIn('src="cid:logo1"', h)
        self.assertIn("Choose your password", h)
        self.assertIn('<li style="margin:3px 0">Personal (owner)</li>', h)
        self.assertIn('<a href="http://x.lan:8080/"', h)
        self.assertIn("Hello &lt;Sam&gt;", h)               # what people typed can't become markup
        self.assertTrue(_wordmark().startswith(b"\x89PNG"))

    def test_welcome_email_for_a_new_person(self):
        app, base = self._serve()
        app.urls = ["http://127.0.0.1:8080/", "http://192.168.1.20:8080/", "http://tower.tail1234.ts.net:8080/"]
        sent = []
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        c.call("PUT", "/api/me", {"display_name": "Alex"})
        # No email set up: refused, nobody added.
        self.assertEqual(c.status("POST", "/api/users", {"username": "sam", "email": "sam@example.com", "welcome": True}), 400)
        app.notifier.mail_server = lambda: {"host": "smtp.example.com"}
        app.notifier.mail_to = lambda to, title, body: sent.append((to, title, body))
        self.assertEqual(c.status("POST", "/api/users", {"username": "sam", "welcome": True}), 400)   # no address
        # Added with a welcome: no starting password needed, put in Personal as a viewer.
        r = c.call("POST", "/api/users", {"username": "sam", "display_name": "Sam", "email": "sam@example.com",
                                          "welcome": True, "env_id": "1", "role": "viewer"})
        self.assertEqual(r["welcome_sent_to"], "sam@example.com")
        to, title, body = sent[-1]
        self.assertEqual((to, title), ("sam@example.com", "Welcome to MoneyThistle"))
        self.assertIn("Your user name: sam", body)
        self.assertIn("Alex made you a sign-in", body)
        self.assertIn("http://192.168.1.20:8080/", body)
        self.assertIn("tower.tail1234.ts.net", body)
        self.assertIn("Tailscale", body)
        self.assertNotIn("127.0.0.1", body)            # this computer's own address is no use to others
        self.assertIn("Personal (can look, not change)", body)
        # The link lasts days, not minutes.
        row = self.system.q1("SELECT expires - created AS life FROM password_resets ORDER BY created DESC LIMIT 1")
        self.assertGreater(row["life"], 2 * 86400)
        token = re.search(r"#/reset/(\S+)", body).group(1)
        anon = Client(base)
        self.assertEqual(anon.call("GET", "/api/password/reset?token=" + token)["username"], "sam")
        anon.call("POST", "/api/password/reset", {"token": token, "password": "sams-own-pass"})
        anon.call("POST", "/api/login", {"username": "sam", "password": "sams-own-pass"})
        self.assertEqual([e["role"] for e in anon.call("GET", "/api/me")["envs"]], ["viewer"])
        # Sent again later from the people list; administrators only.
        n = len(sent)
        self.assertEqual(c.call("POST", f"/api/users/{r['id']}/welcome")["welcome_sent_to"], "sam@example.com")
        self.assertEqual(len(sent), n + 1)
        self.assertEqual(anon.status("POST", f"/api/users/{r['id']}/welcome"), 403)

    def test_forgot_password_and_recovery(self):
        app, base = self._serve()
        sent = []
        app._mail_later = lambda to, title, body: sent.append((to, title, body))
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        # No mail server: no link, and the page knows not to offer it.
        self.assertFalse(c.call("GET", "/api/meta")["password_reset"])
        self.assertEqual(c.status("POST", "/api/password/forgot", {"username": "alex"}), 400)
        app.notifier.mail_server = lambda: {"host": "smtp.example.com"}
        self.assertTrue(c.call("GET", "/api/meta")["password_reset"])
        # No email on the sign-in: the same answer, nothing sent; same for a made-up name.
        anon = Client(base)
        r1 = anon.call("POST", "/api/password/forgot", {"username": "alex"})
        r2 = anon.call("POST", "/api/password/forgot", {"username": "nobody"})
        self.assertEqual(r1, r2)
        self.assertEqual(sent, [])
        self.assertEqual(c.status("PUT", "/api/me", {"email": "not-an-email"}), 400)
        c.call("PUT", "/api/me", {"email": "alex@example.com"})
        self.assertEqual(c.call("GET", "/api/me")["user"]["email"], "alex@example.com")
        anon.call("POST", "/api/password/forgot", {"username": "ALEX"})
        self.assertEqual(sent[0][0], "alex@example.com")
        token = re.search(r"#/reset/(\S+)", sent[0][2]).group(1)
        self.assertEqual(anon.call("GET", "/api/password/reset?token=" + token)["username"], "alex")
        self.assertEqual(anon.status("POST", "/api/password/reset", {"token": token, "password": "short"}), 400)
        anon.call("POST", "/api/password/reset", {"token": token, "password": "new-horse-battery"})
        self.assertIn("was changed", sent[-1][1])
        # The link works once; the old sign-in is signed out; the new password works.
        self.assertEqual(anon.status("POST", "/api/password/reset", {"token": token, "password": "another-one-9"}), 400)
        self.assertEqual(c.status("GET", "/api/me"), 401)
        self.assertEqual(anon.status("POST", "/api/login", {"username": "alex", "password": "correct-horse"}), 401)
        anon.call("POST", "/api/login", {"username": "alex", "password": "new-horse-battery"})
        # Too many requests from one place are refused.
        codes = [Client(base).status("POST", "/api/password/forgot", {"username": "x"}) for _ in range(6)]
        self.assertIn(429, codes)
        # The link points at a known address, never at a Host header someone sent.
        app.urls = ["http://tower:8080/"]
        app.ctx.host = "evil.example"
        self.assertEqual(app._link_base(), "http://tower:8080/")
        # The recovery command (no email needed): on the computer itself.
        import main
        env = dict(os.environ, MONEYTHISTLE_NEW_PASSWORD="from-the-console-1")
        args = type("A", (), {"data": self.dir, "list_users": False, "reset_password": "Alex"})()
        old = os.environ.get("MONEYTHISTLE_NEW_PASSWORD")
        os.environ["MONEYTHISTLE_NEW_PASSWORD"] = env["MONEYTHISTLE_NEW_PASSWORD"]
        try:
            self.assertEqual(main.recover(args), 0)
        finally:
            if old is None:
                os.environ.pop("MONEYTHISTLE_NEW_PASSWORD", None)
            else:
                os.environ["MONEYTHISTLE_NEW_PASSWORD"] = old
        Client(base).call("POST", "/api/login", {"username": "alex", "password": "from-the-console-1"})
        args.reset_password = "nobody"
        self.assertEqual(main.recover(args), 1)

    def test_http_api(self):
        app, base = self._serve()
        c = Client(base)
        self.assertTrue(c.call("GET", "/api/meta")["needs_setup"])
        self.assertEqual(c.status("GET", "/api/summary", env=1), 401)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        me = c.call("GET", "/api/me")
        self.assertTrue(me["user"]["is_admin"])
        self.assertEqual(me["envs"][0]["role"], "owner")
        aid = c.call("POST", "/api/accounts", {"name": "Chk", "type": "Checking", "opening_balance": "10"}, env=1)["id"]
        c.call("POST", "/api/transactions", {"account_id": aid, "amount": "-2.5", "payee": "Cafe"}, env=1)
        self.assertEqual(c.call("GET", "/api/summary", env=1)["net_worth"], 750)
        with urllib.request.urlopen(base + "/") as r:
            self.assertIn(b"MoneyThistle", r.read())
        self.assertIn(b"Cafe", c.raw("/api/export.csv?env=1"))
        # Changes need the app's own header (other websites can't send it).
        self.assertEqual(c.status("POST", "/api/accounts", {"name": "X"}, env=1, header=False), 403)
        self.assertEqual(c.status("POST", "/api/setup", {"username": "eve", "password": "12345678"}), 403)

    def test_import_transfers(self):
        chk = self.store.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "500"})
        sav = self.store.save_account({"name": "Savings", "opening_date": "2019-01-01", "type": "Savings"})
        q = fileio.parse_qif("!Type:Bank\nD3/1/26\nT-100\nPMove\nL[Savings]\n^\n")
        fileio.import_rows(self.store, chk, q)
        self.assertEqual(self.store.account(sav)["balance"], 10000)
        self.assertEqual(self.store.account(chk)["balance"], 40000)
        # The savings side of the same transfer, imported later, isn't added twice.
        q2 = fileio.parse_qif("!Type:Bank\nD3/1/26\nT100\nPMove\nL[Checking]\n^\n")
        self.assertEqual(fileio.import_rows(self.store, sav, q2)["skipped"], 1)
        self.assertEqual(self.store.transactions(account_id=sav)[0]["category_label"], "Transfer from Checking")

    def test_loan(self):
        from moneyapp import loans
        chk = self.store.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000"})
        cats = {c["full_name"]: c["id"] for c in self.store.categories()}
        # Textbook check: 200,000 at 6% for 360 monthly payments = 1,199.10
        self.assertEqual(loans.calc_payment(20000000, 6.0, 12, 360), 119910)
        first = (dt.date.today().replace(day=1) + dt.timedelta(days=40)).replace(day=1)  # starts next month
        lid = loans.save(self.store, {"name": "Mortgage", "original_amount": "200000", "apr": "6",
                                      "payments_per_year": 12, "num_payments": 360,
                                      "first_payment": first.isoformat(), "escrow": "300",
                                      "interest_category_id": cats["Loan : Mortgage Interest"],
                                      "pay_from_account_id": chk})
        info = loans.get(self.store, lid)
        self.assertEqual(info["owed"], 20000000)
        self.assertEqual(info["next"]["interest"], 100000)       # 200,000 x 0.5%
        self.assertEqual(info["next"]["principal"], 19910)
        self.assertEqual(info["next"]["total"], 119910 + 30000)
        self.assertEqual(info["payments_left"], 360)
        bill = next(b for b in self.store.bills() if b["kind"] == "loan")
        self.assertEqual(bill["amount"], 149910)
        self.store.enter_bill(bill["id"])
        self.assertEqual(self.store.account(lid)["balance"], -(20000000 - 19910))
        self.assertEqual(self.store.account(chk)["balance"], 500000 - 149910)
        lines = self.store.transactions(account_id=chk)
        self.assertEqual(len({t["group_id"] for t in lines if t["group_id"]}), 1)
        self.assertEqual(sorted(t["amount"] for t in lines), [-100000, -30000, -19910])
        info = loans.get(self.store, lid)
        self.assertEqual(info["interest_paid"], 100000)
        self.assertEqual(info["payments_left"], 359)
        self.assertEqual(self.store.bills()[0]["next_date"] > first.isoformat(), True)
        # Deleting the payment removes all its lines, including the loan side.
        self.store.delete_group(lines[0]["group_id"])
        self.assertEqual(self.store.account(lid)["balance"], -20000000)
        # A loan that started years ago: balance owed now comes from the schedule.
        p = loans.preview(self.store, {"original_amount": "200000", "apr": "6", "payments_per_year": 12,
                                       "num_payments": 360, "first_payment": "2016-01-01"})
        self.assertTrue(100 < p["payments_made"] < 360)
        self.assertTrue(0 < p["balance_now"] < 20000000)

    def test_loan_what_if_and_calculator(self):
        from moneyapp import loans
        first = (dt.date.today().replace(day=1) + dt.timedelta(days=40)).replace(day=1)
        lid = loans.save(self.store, {"name": "Mortgage", "original_amount": "200000", "apr": "6",
                                      "payments_per_year": 12, "num_payments": 360,
                                      "first_payment": first.isoformat()})
        before = loans.get(self.store, lid)
        # Nothing changed: the same as the loan itself.
        same = loans.what_if(self.store, lid, {})
        self.assertEqual(same["now"]["payments_left"], 360)
        self.assertEqual(same["then"]["payments_left"], 360)
        self.assertEqual(same["now"]["interest"], before["total_interest_left"])
        # A one-time 10,000 toward principal with the third payment: paid off sooner, less interest.
        once = loans.what_if(self.store, lid, {"extra_once": "10000",
                                               "extra_once_date": loans.schedule(20000000, 6, 12, 119910, first, 1)[2]["date"]})
        self.assertEqual(once["schedule"][2]["extra"], 1000000)
        self.assertEqual(once["schedule"][1]["extra"], 0)
        self.assertTrue(once["then"]["extra_once_applied"])
        self.assertLess(once["then"]["payments_left"], 360)
        self.assertLess(once["then"]["interest"], once["now"]["interest"])
        # Every other week at half the monthly payment: one more monthly payment a year.
        bw = loans.what_if(self.store, lid, {"payments_per_year": 26})
        self.assertEqual(bw["then"]["payment"], 59955)
        self.assertLess(bw["then"]["payoff_date"], bw["now"]["payoff_date"])
        self.assertLess(bw["then"]["interest"], bw["now"]["interest"])
        # Twice a month: the same amount a year, half each time.
        tm = loans.what_if(self.store, lid, {"payments_per_year": 24})
        self.assertEqual(tm["then"]["payment"], 59955)
        # Extra with every payment.
        ex = loans.what_if(self.store, lid, {"extra_each": "100"})
        self.assertTrue(all(r["extra"] == 10000 for r in ex["schedule"][:-1]))
        self.assertLess(ex["then"]["payments_left"], 360)
        # Nothing saved.
        self.assertEqual(loans.get(self.store, lid)["payments_left"], 360)
        self.assertEqual(loans.get(self.store, lid)["payment"], 119910)
        # The calculator: the payment for a price, and what a payment can borrow.
        c = loans.calculate({"price": "30000", "down": "5000", "apr": "6.5", "years": "5"})
        self.assertEqual((c["amount"], c["num_payments"]), (2500000, 60))
        self.assertEqual(c["payment"], loans.calc_payment(2500000, 6.5, 12, 60))
        a = loans.calculate({"mode": "amount", "payment": str(c["payment"] / 100), "down": "5000", "apr": "6.5", "years": "5"})
        self.assertTrue(abs(a["amount"] - 2500000) < 100)     # back to about the same loan
        self.assertEqual(a["price"], a["amount"] + 500000)
        self.assertEqual(loans.calculate({"mode": "amount", "payment": "100", "apr": "0", "years": "1"})["amount"], 120000)
        with self.assertRaises(ApiError):
            loans.calculate({"price": "1000", "apr": "6", "years": "0"})

    def test_budget_by_scheduled_items(self):
        # For people who don't sort every purchase: paychecks in; bills, loan and card
        # payments out; transfers to savings aside; card purchases not counted.
        st = self.store
        chk = st.save_account({"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "5000"})
        sav = st.save_account({"name": "Savings", "opening_date": "2019-01-01", "type": "Savings"})
        card = st.save_account({"name": "Visa", "opening_date": "2019-01-01", "type": "Credit Card"})
        groc = next(c["id"] for c in st.categories() if c["full_name"] == "Groceries")
        pay = st.save_bill({"kind": "deposit", "payee": "Payroll", "account_id": chk, "amount": "2000",
                            "frequency": "Every other week", "next_date": "2030-03-06"})
        st.save_bill({"kind": "bill", "payee": "Power", "account_id": chk, "amount": "120",
                      "frequency": "Monthly", "next_date": "2030-03-20"})
        st.save_bill({"kind": "transfer", "payee": "Visa payment", "account_id": chk, "to_account_id": card,
                      "amount": "500", "frequency": "Monthly", "next_date": "2030-03-15"})
        st.save_bill({"kind": "transfer", "payee": "Save", "account_id": chk, "to_account_id": sav,
                      "amount": "200", "frequency": "Monthly", "next_date": "2030-03-10"})
        st.enter_bill(pay, {"amount": "2100"})                              # Mar 6 paycheck
        st.save_transaction({"account_id": card, "amount": "-75", "date": "2030-03-08", "category_id": groc})
        lines = st.schedule_lines("2030-03")
        by = {r["payee"]: r for r in lines}
        self.assertEqual((by["Payroll"]["side"], by["Payroll"]["actual"], by["Payroll"]["expected"]), ("in", 210000, 410000))
        self.assertEqual((by["Visa payment"]["side"], by["Visa payment"]["expected"]), ("out", 50000))
        self.assertEqual((by["Power"]["side"], by["Save"]["side"]), ("out", "move"))
        b = Store.schedule_budget("2030-03", lines)
        self.assertEqual((b["income_budget"], b["income_actual"], b["expense_budget"], b["moved_budget"]),
                         (410000, 210000, 62000, 20000))                  # the 75 on the card isn't counted
        # Typed into the register instead of entered from the schedule: still counts,
        # and for the date the schedule still shows as overdue (not twice).
        st.save_bill({"kind": "bill", "payee": "Water", "account_id": chk, "amount": "40",
                      "frequency": "Monthly", "next_date": "2020-05-20"})
        st.save_transaction({"account_id": chk, "amount": "-43", "date": "2020-05-21", "payee": "water"})
        w = next(r for r in st.schedule_lines("2020-05") if r["payee"] == "Water")
        self.assertEqual((w["actual"], w["entered"], w["to_come"], w["expected"]), (4300, 1, 0, 4300))

    def test_budget_counts_loan_payments(self):
        # A mortgage payment is spending in the budget: the whole payment (principal,
        # interest and the escrow the lender keeps), once, and the next one expected.
        from moneyapp import loans
        chk = self.store.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000"})
        cats = {c["full_name"]: c["id"] for c in self.store.categories()}
        lid = loans.save(self.store, {"name": "Mortgage", "original_amount": "200000", "apr": "6",
                                      "payments_per_year": 12, "num_payments": 360,
                                      "first_payment": "2030-03-01", "escrow": "300",
                                      "interest_category_id": cats["Loan : Mortgage Interest"],
                                      "pay_from_account_id": chk})
        self.store.set_budget([{"category_id": cats["Loan : Mortgage Interest"], "amount": "0", "in_budget": True}])
        before = self.store.budget("2030-03")
        line = next(r for r in before["rows"] if r.get("loan"))
        self.assertEqual((line["name"], line["actual"], line["budget"]), ("Loan payment: Mortgage", 0, 149910))
        bill = next(b for b in self.store.bills() if b["kind"] == "loan")
        self.store.enter_bill(bill["id"])                       # paid on Mar 1
        b = self.store.budget("2030-03")
        line = next(r for r in b["rows"] if r.get("loan"))
        self.assertEqual((line["actual"], line["budget"]), (149910, 149910))
        interest = next(r for r in b["rows"] if r["category_id"] in (cats["Loan : Mortgage Interest"], cats["Loan"]))
        self.assertEqual(interest["actual"], 0)                  # counted once, in the loan line
        self.assertEqual(b["expense_actual"] - before["expense_actual"], 149910)
        april = next(r for r in self.store.budget("2030-04")["rows"] if r.get("loan"))
        self.assertEqual((april["actual"], april["budget"]), (0, 149910))
        # Recorded with a later month's date: named for the earlier month...
        ahead = self.store.entered_ahead("2030-02")
        self.assertEqual([(r["payee"], r["date"], r["amount"]) for r in ahead], [("Mortgage", "2030-03-01", 149910)])
        # ...and moved back a month, the schedule moves with it: March is due again.
        gid = ahead[0]["group_id"]
        self.assertEqual(self.store.set_group_date(gid, "2030-02-01"), {"date": "2030-02-01", "next_date": "2030-03-01"})
        self.assertEqual(self.store.account(lid)["balance"], -(20000000 - 19910))   # loan side moved, not lost
        feb = next(r for r in self.store.schedule_lines("2030-02") if r["kind"] == "loan")
        mar = next(r for r in self.store.schedule_lines("2030-03") if r["kind"] == "loan")
        self.assertEqual((feb["actual"], mar["actual"], mar["expected"]), (149910, 0, 149910))
        self.assertEqual(self.store.entered_ahead("2030-02"), [])

    def test_varying_bill_average_and_forecast(self):
        a = self.store.save_account({"name": "Chk", "type": "Checking", "opening_balance": "1000"})
        start = dt.date.today()
        bid = self.store.save_bill({"kind": "bill", "payee": "Power", "account_id": a, "amount": "125",
                                    "frequency": "Monthly", "next_date": start.isoformat(),
                                    "amount_mode": "average", "average_count": 3})
        self.assertEqual(self.store.bills()[0]["amount"], 12500)        # estimate first
        for paid in ("100", "140", "90", "200"):
            self.store.enter_bill(bid, {"amount": paid})
        # Average of the last 3 recorded: (140 + 90 + 200) / 3 = 143.33
        self.assertEqual(self.store.bills()[0]["amount"], 14333)
        self.assertEqual(self.store.bills()[0]["estimate"], 12500)
        # Entering without an amount uses the average.
        self.store.enter_bill(bid)
        self.assertEqual(self.store.transactions(account_id=a)[0]["amount"], -14333)
        # Fixed bills still need an amount; varying ones may start empty.
        with self.assertRaises(ApiError):
            self.store.save_bill({"kind": "bill", "account_id": a, "amount": "", "frequency": "Monthly"})
        self.store.save_bill({"kind": "bill", "payee": "Water", "account_id": a, "amount": "",
                              "frequency": "Monthly", "amount_mode": "average"})
        # Forecast: today's balance, plus the payments already entered for later dates, minus
        # the expected bills.
        f = self.store.forecast(200)
        acc = f["accounts"][0]
        self.assertEqual(acc["now"], self.store.balance_on(a, start.isoformat()))
        due = [e for e in f["events"] if e["payee"] == "Power"]
        self.assertTrue(due)
        self.assertEqual(acc["end"], acc["now"] + sum(e["amount"] for e in f["events"] if e["account_id"] == a))
        self.assertEqual(len(acc["series"]), 201)
        # After that 5th payment the last 3 are 90, 200, 143.33: average 144.44.
        self.assertTrue(any(e["estimated"] and e["amount"] == -14444 for e in due))

    def test_forecast_starts_from_today_and_counts_entries_on_their_dates(self):
        # Mike's case (1.0.14): $6,110.05 today; -$44.48 and -$3,071.88 already in the register
        # for later dates; the Truist mortgage, $1,373.52, scheduled but not entered.
        st = self.store
        t = dt.date.today()
        day = lambda n: (t + dt.timedelta(days=n)).isoformat()
        chk = st.save_account({"name": "Chase-Checking", "type": "Checking", "opening_balance": "6110.05",
                               "opening_date": day(-2)})
        st.save_transaction({"account_id": chk, "date": day(2), "payee": "Card payment", "amount": "-44.48"})
        st.save_transaction({"account_id": chk, "date": day(24), "payee": "Transfer", "amount": "-3071.88"})
        bid = st.save_bill({"kind": "bill", "payee": "Truist", "account_id": chk, "amount": "1373.52",
                            "frequency": "Monthly", "next_date": day(2)})
        f = st.forecast(30)
        a = next(x for x in f["accounts"] if x["id"] == chk)
        self.assertEqual(a["now"], 611005)
        self.assertEqual(a["series"][0], 611005)
        self.assertEqual(a["series"][1], 611005)
        self.assertEqual(a["series"][2], 469205)                  # $44.48 and the mortgage, on their day
        self.assertEqual(a["series"][23], 469205)
        self.assertEqual(a["series"][24], 162017)                 # the $3,071.88 on its own day
        self.assertEqual((a["end"], a["low"], a["low_date"]), (162017, 162017, day(24)))
        # The 14-day below-zero warning (notify.py) reads the same series: nothing below zero.
        w = next(x for x in st.forecast(14)["accounts"] if x["id"] == chk)
        self.assertEqual((w["now"], w["low"]), (611005, 469205))
        ev = [(e["date"], e["amount"], bool(e.get("entered"))) for e in f["events"]]
        self.assertEqual(ev, [(day(2), -4448, True), (day(2), -137352, False), (day(24), -307188, True)])
        # Entering the mortgage ahead of its date counts it once, on its date.
        st.enter_bill(bid, {"date": day(2)})
        a = next(x for x in st.forecast(30)["accounts"] if x["id"] == chk)
        self.assertEqual((a["now"], a["series"][2], a["end"]), (611005, 469205, 162017))
        # Even with its schedule set back by hand to that date, it isn't counted twice.
        st.db.execute("UPDATE bills SET next_date=? WHERE id=?", (day(2), bid)); st.db.commit()
        a = next(x for x in st.forecast(30)["accounts"] if x["id"] == chk)
        self.assertEqual((a["series"][2], a["end"]), (469205, 162017))
        # A transfer already entered for later moves both accounts on its date, shown once.
        sav = st.save_account({"name": "Savings", "type": "Savings", "opening_balance": "100", "opening_date": day(-2)})
        st.save_transaction({"account_id": chk, "date": day(5), "payee": "To savings", "amount": "-10",
                             "transfer_account_id": sav})
        f = st.forecast(30)
        s = next(x for x in f["accounts"] if x["id"] == sav)
        self.assertEqual((s["now"], s["series"][4], s["series"][5]), (10000, 10000, 11000))
        self.assertEqual([e["amount"] for e in f["events"] if e["date"] == day(5)], [-1000])

    def test_ui_settings_per_person(self):
        app, base = self._serve()
        a = Client(base)
        a.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        a.call("POST", "/api/users", {"username": "jo", "password": "another-pass"})
        j = Client(base)
        j.call("POST", "/api/login", {"username": "jo", "password": "another-pass"})
        s = a.call("PUT", "/api/settings", {"theme": "dark", "accent": "#1F8A8A", "date_style": "eu", "due_days": "30"})
        self.assertEqual((s["theme"], s["accent"], s["date_style"], s["due_days"]), ("dark", "#1f8a8a", "eu", 30))
        self.assertEqual(j.call("GET", "/api/settings")["theme"], "light")   # each person has their own look
        for bad in ({"theme": "pink"}, {"accent": "red"}, {"due_days": 0}, {"date_style": "x"}):
            self.assertEqual(a.status("PUT", "/api/settings", bad), 400)
        # Home page cards: each person's own, checked and kept whole.
        h = a.call("GET", "/api/settings")["home"]
        self.assertEqual([c["id"] for c in h["cards"]], ["accounts", "due", "recent", "spending", "budget", "forecast"])
        cards = [{"id": "forecast", "show": True, "col": 1}, {"id": "budget", "show": False, "col": 3},
                 {"id": "nonsense", "show": True, "col": 2}, {"id": "forecast", "show": False, "col": 2}]
        s = a.call("PUT", "/api/settings", {"home": {"cards": cards, "forecast_view": "chart", "forecast_days": 60,
                                                     "recent_count": 15, "hide_zero": True}})["home"]
        self.assertEqual(s["cards"][:2], [{"id": "forecast", "show": True, "col": 1}, {"id": "budget", "show": False, "col": 3}])
        self.assertEqual(len(s["cards"]), 6)   # unknown and repeated cards dropped, missing ones added back
        self.assertEqual((s["forecast_view"], s["forecast_days"], s["recent_count"], s["hide_zero"], s["show_networth"]),
                         ("chart", 60, 15, True, True))
        self.assertEqual(a.call("PUT", "/api/settings", {"theme": "light"})["home"]["forecast_view"], "chart")  # other saves keep it
        self.assertEqual(j.call("GET", "/api/settings")["home"]["forecast_view"], "table")
        for bad in ({"forecast_view": "pie"}, {"forecast_days": 45}, {"recent_count": 100}, {"recent_count": "x"}):
            self.assertEqual(a.status("PUT", "/api/settings", {"home": bad}), 400)
        self.assertEqual(a.call("PUT", "/api/settings", {"home": None})["home"]["forecast_view"], "table")
        # Desktop: let other devices on the network open it (admins; after a restart).
        n = a.call("GET", "/api/admin/network")
        self.assertEqual((n["listen_lan"], n["listening_on_network"], n["restart_needed"]), (False, False, False))
        n = a.call("PUT", "/api/admin/network", {"listen_lan": True})
        self.assertEqual((n["listen_lan"], n["restart_needed"]), (True, True))
        with open(os.path.join(self.dir, "network.json"), encoding="utf-8") as f:
            self.assertTrue(json.load(f)["listen_lan"])
        self.assertEqual(j.status("PUT", "/api/admin/network", {"listen_lan": False}), 403)
        # Your own address (e.g. from Nginx Proxy Manager): shown first, the network choice kept.
        n = a.call("PUT", "/api/admin/network", {"custom_urls": "ledger.example.casa"})
        self.assertEqual((n["custom_urls"], n["listen_lan"]), (["https://ledger.example.casa/"], True))
        self.assertEqual(a.call("GET", "/api/meta")["addresses"][0], "https://ledger.example.casa/")
        for bad in ("javascript:alert(1)", "https://bad_host!/", "<script>"):
            self.assertEqual(a.status("PUT", "/api/admin/network", {"custom_urls": bad}), 400)
        # Budget style: each person's own; the budget follows it.
        self.assertEqual(a.call("GET", "/api/settings")["budget_mode"], "categories")
        a.call("PUT", "/api/settings", {"budget_mode": "schedule"})
        self.assertEqual(a.call("GET", "/api/budget", env=1)["mode"], "schedule")
        self.assertEqual(a.call("GET", "/api/summary", env=1)["budget"]["mode"], "schedule")
        self.assertNotIn("mode", a.call("GET", "/api/budget?mode=categories", env=1))
        self.assertEqual(j.call("GET", "/api/settings")["budget_mode"], "categories")
        self.assertEqual(a.status("PUT", "/api/settings", {"budget_mode": "loose"}), 400)

    def test_restart_permission(self):
        from moneyapp import version
        app, base = self._serve()
        calls = []
        app.request_restart = lambda: calls.append(1)
        admin, user = Client(base), Client(base)
        admin.call("POST", "/api/setup", {"username": "boss", "password": "pw-boss-19475"})
        admin.call("POST", "/api/users", {"username": "kim", "password": "pw-kim-194752"})
        user.call("POST", "/api/login", {"username": "kim", "password": "pw-kim-194752"})
        app.build_id = version.build_id()                 # up to date
        self.assertFalse(user.call("GET", "/api/version")["can_restart"])
        self.assertEqual(user.status("POST", "/api/admin/restart"), 403)
        self.assertEqual(admin.status("POST", "/api/admin/restart"), 200)
        app.build_id = "older-build"                      # an update is waiting
        self.assertTrue(user.call("GET", "/api/version")["can_restart"])
        self.assertEqual(user.status("POST", "/api/admin/restart"), 200)
        import time
        for _ in range(50):   # the restart is triggered just after the reply is sent
            if len(calls) == 2:
                break
            time.sleep(0.02)
        self.assertEqual(len(calls), 2)
        self.assertEqual(Client(base).status("POST", "/api/admin/restart"), 401)   # not signed in
        self.assertTrue(admin.call("GET", "/api/meta")["ui_build"])

    def test_shared_transfers_and_loans(self):
        app, base = self._serve()
        me, wife = Client(base), Client(base)
        me.call("POST", "/api/setup", {"username": "me", "password": "pw-me-1947528"})
        me.call("POST", "/api/users", {"username": "wife", "password": "pw-wife-19475"})
        wife.call("POST", "/api/login", {"username": "wife", "password": "pw-wife-19475"})
        hers = wife.call("POST", "/api/envs", {"name": "Personal"})["id"]
        chk = me.call("POST", "/api/accounts", {"name": "Checking", "type": "Checking", "opening_balance": "5000"}, env=1)["id"]
        sav = me.call("POST", "/api/accounts", {"name": "Savings", "type": "Savings"}, env=1)["id"]
        mort = me.call("POST", "/api/loans", {"name": "Mortgage", "original_amount": "200000", "apr": "6",
                                              "payments_per_year": 12, "num_payments": 360,
                                              "first_payment": (dt.date.today() + dt.timedelta(days=3)).isoformat(),
                                              "pay_from_account_id": chk}, env=1)["id"]
        today = dt.date.today().isoformat()
        me.call("POST", "/api/bills", {"kind": "transfer", "payee": "To savings", "account_id": chk, "to_account_id": sav,
                                       "amount": "200", "frequency": "Every other week", "next_date": today}, env=1)
        sids = {}
        for a in (chk, sav, mort):
            s = me.call("POST", "/api/shares", {"env_id": 1, "account_id": a, "to_user": "wife", "access": "edit",
                                                "include_bills": True})["id"]
            wife.call("POST", f"/api/shares/{s}/approve", {"env_id": hers})
            sids[a] = s

        def via(acct, method, path, body=None):
            h = {"X-HomeLedger": "1", "X-HomeLedger-Env": "1", "X-HomeLedger-Share": str(sids[acct]),
                 "Content-Type": "application/json"}
            req = urllib.request.Request(base + path, method=method, headers=h,
                                         data=json.dumps(body).encode() if body is not None else None)
            try:
                with wife.opener.open(req) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e:
                return e.code, None
        kinds = sorted(b["kind"] for b in via(chk, "GET", "/api/bills")[1]["bills"])
        self.assertEqual(kinds, ["loan", "transfer"])                      # both now visible
        self.assertEqual([b["kind"] for b in via(sav, "GET", "/api/bills")[1]["bills"]], ["transfer"])
        self.assertTrue(all(b["share_editable"] for b in via(chk, "GET", "/api/bills")[1]["bills"]))
        up = wife.call("GET", "/api/shares/bills?days=10", env=hers)
        self.assertEqual(sum(1 for u in up if u["payee"] == "To savings" and u["date"] == today), 1)   # once
        # She records the transfer: both accounts move.
        tr = next(b for b in via(chk, "GET", "/api/bills")[1]["bills"] if b["kind"] == "transfer")
        self.assertEqual(via(chk, "POST", f"/api/bills/{tr['id']}/enter", {})[0], 200)
        accts = {a["id"]: a["balance"] for a in me.call("GET", "/api/accounts", env=1)}
        self.assertEqual((accts[chk], accts[sav]), (480000, 20000))
        # She can read the loan to record its payment.
        self.assertEqual(via(chk, "GET", f"/api/loans/{mort}")[0], 200)
        # The mortgage paid from the shared checking is planned spending in both budgets.
        due_month = (dt.date.today() + dt.timedelta(days=3)).strftime("%Y-%m")
        mine = [r for r in me.call("GET", f"/api/budget?month={due_month}", env=1)["rows"] if r.get("loan")]
        theirs = [r for r in wife.call("GET", f"/api/budget?month={due_month}", env=hers)["rows"] if r.get("loan")]
        self.assertEqual([(r["name"], r["budget"]) for r in mine], [("Loan payment: Mortgage", 119910)])
        self.assertEqual([(r["name"], r["budget"]) for r in theirs], [("Loan payment: Mortgage (from Checking, shared)", 119910)])
        # With savings shared view-only, the transfer becomes view-only for her.
        me.call("PUT", f"/api/shares/{sids[sav]}", {"access": "view"})
        self.assertFalse(next(b for b in via(chk, "GET", "/api/bills")[1]["bills"] if b["kind"] == "transfer")["share_editable"])
        self.assertEqual(via(chk, "POST", f"/api/bills/{tr['id']}/skip", {})[0], 403)

    def test_transfer_between_shared_and_own_account(self):
        app, base = self._serve()
        me, wife = Client(base), Client(base)
        me.call("POST", "/api/setup", {"username": "me", "password": "pw-me-1947528", "display_name": "Me"})
        me.call("POST", "/api/users", {"username": "wife", "password": "pw-wife-19475"})
        wife.call("POST", "/api/login", {"username": "wife", "password": "pw-wife-19475"})
        hers = wife.call("POST", "/api/envs", {"name": "Personal"})["id"]
        joint = me.call("POST", "/api/accounts", {"name": "Joint Checking", "type": "Checking", "opening_balance": "3000"}, env=1)["id"]
        mine = wife.call("POST", "/api/accounts", {"name": "Her Checking", "type": "Checking"}, env=hers)["id"]
        sid = me.call("POST", "/api/shares", {"env_id": 1, "account_id": joint, "to_user": "wife", "access": "edit",
                                              "include_bills": True})["id"]
        wife.call("POST", f"/api/shares/{sid}/approve", {"env_id": hers})
        # One-off, from her own register: Her Checking <- Joint Checking (no separate approval needed).
        wife.call("POST", "/api/transactions", {"account_id": mine, "amount": "100", "payee": "Allowance",
                                                "share_xfer": sid}, env=hers)
        bal = lambda c, e: {a["name"]: a["balance"] for a in c.call("GET", "/api/accounts", env=e)}
        self.assertEqual(bal(me, 1)["Joint Checking"], 290000)
        self.assertEqual(bal(wife, hers)["Her Checking"], 10000)
        # Recurring, scheduled from her side and kept with the shared account.
        h = {"X-HomeLedger": "1", "X-HomeLedger-Env": "1", "X-HomeLedger-Share": str(sid), "Content-Type": "application/json"}
        req = urllib.request.Request(base + "/api/bills", method="POST", headers=h, data=json.dumps({
            "kind": "transfer", "payee": "Weekly money", "account_id": joint, "x_account_id": mine, "x_dir": "out",
            "amount": "50", "frequency": "Weekly", "next_date": dt.date.today().isoformat()}).encode())
        with wife.opener.open(req) as r:
            bid = json.loads(r.read())["id"]
        mybill = next(b for b in me.call("GET", "/api/bills", env=1)["bills"] if b["id"] == bid)
        # I see it too; both environments are called "Personal", so hers is labelled with her name.
        self.assertEqual(mybill["to_account_name"], "Her Checking (Personal · wife)")
        # Her forecast counts it for her own account as well.
        fc = wife.call("GET", "/api/forecast?days=10", env=hers)
        her_row = next(a for a in fc["accounts"] if a["id"] == mine)
        self.assertGreater(her_row["end"], her_row["now"])
        # I record it from my side; both registers move.
        me.call("POST", f"/api/bills/{bid}/enter", {}, env=1)
        self.assertEqual(bal(me, 1)["Joint Checking"], 285000)
        self.assertEqual(bal(wife, hers)["Her Checking"], 15000)
        # The automatic connection shows, and ends with the share (schedule stops too).
        links = me.call("GET", "/api/links")
        self.assertIn("shared account", links[0]["note"])
        me.call("POST", f"/api/shares/{sid}/end")
        self.assertEqual(me.call("GET", "/api/links")[0]["status"], "ended")
        self.assertFalse(any(b["id"] == bid for b in me.call("GET", "/api/bills", env=1)["bills"]))
        # A view-only share can't be used for transfers.
        sid2 = me.call("POST", "/api/shares", {"env_id": 1, "account_id": joint, "to_user": "wife", "access": "view"})["id"]
        wife.call("POST", f"/api/shares/{sid2}/approve", {"env_id": hers})
        self.assertEqual(wife.status("POST", "/api/transactions", {"account_id": mine, "amount": "5", "share_xfer": sid2},
                                     env=hers), 403)

    def test_shared_account(self):
        app, base = self._serve()
        me, wife, other = Client(base), Client(base), Client(base)
        me.call("POST", "/api/setup", {"username": "me", "password": "pw-me-1947528"})
        for u in ("wife", "other"):
            me.call("POST", "/api/users", {"username": u, "password": f"pw-{u}-19475"})
        wife.call("POST", "/api/login", {"username": "wife", "password": "pw-wife-19475"})
        other.call("POST", "/api/login", {"username": "other", "password": "pw-other-19475"})
        chk = me.call("POST", "/api/accounts", {"name": "Personal Checking", "type": "Checking",
                                                "opening_balance": "1000"}, env=1)["id"]
        sav = me.call("POST", "/api/accounts", {"name": "My Savings", "type": "Savings"}, env=1)["id"]
        hers = wife.call("POST", "/api/envs", {"name": "Wife Personal"})["id"]
        # Share checking into her environment, entering allowed; she approves.
        # Offered to a person (not an environment); she picks where it appears.
        self.assertIn("wife", [p["username"] for p in wife.call("GET", "/api/people")])
        sid = me.call("POST", "/api/shares", {"env_id": 1, "account_id": chk, "to_user": "wife", "access": "edit"})["id"]
        self.assertEqual(wife.call("GET", "/api/shares/incoming", env=hers), [])           # waits for approval
        self.assertEqual(wife.call("GET", "/api/me")["approvals_waiting"], 1)
        self.assertEqual(other.call("GET", "/api/me")["approvals_waiting"], 0)               # not offered to them
        self.assertEqual(other.status("POST", f"/api/shares/{sid}/approve", {"env_id": hers}), 403)
        self.assertEqual(wife.status("POST", f"/api/shares/{sid}/approve", {"env_id": 1}), 403)  # not her environment
        wife.call("POST", f"/api/shares/{sid}/approve", {"env_id": hers})
        inc = wife.call("GET", "/api/shares/incoming", env=hers)
        self.assertEqual((inc[0]["name"], inc[0]["balance"], inc[0]["can_edit"]), ("Personal Checking", 100000, True))
        self.assertEqual(wife.call("GET", "/api/summary", env=hers)["net_worth"], 100000)   # counts in her totals

        def shared(client, method, path, body=None):
            h = {"X-HomeLedger": "1", "X-HomeLedger-Env": "1", "X-HomeLedger-Share": str(sid),
                 "Content-Type": "application/json"}
            req = urllib.request.Request(base + path, method=method, headers=h,
                                         data=json.dumps(body).encode() if body is not None else None)
            try:
                with client.opener.open(req) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e:
                return e.code, None
        # She opens it: only that account, not my savings, not my other screens.
        st, accts = shared(wife, "GET", "/api/accounts")
        self.assertEqual([a["name"] for a in accts], ["Personal Checking"])
        self.assertEqual(shared(wife, "GET", "/api/summary")[0], 403)
        self.assertEqual(shared(wife, "GET", f"/api/transactions?account={sav}")[1], [])  # forced to the shared one
        # She enters a purchase; it's in the one register.
        st, r = shared(wife, "POST", "/api/transactions", {"account_id": chk, "amount": "-40", "payee": "Pharmacy"})
        self.assertEqual(st, 200)
        self.assertEqual(next(a for a in me.call("GET", "/api/accounts", env=1) if a["id"] == chk)["balance"], 96000)
        # Her reports include the shared account (forecast, spending, net worth).
        fc = wife.call("GET", "/api/forecast?days=30", env=hers)
        self.assertIn("Personal Checking (shared by me)", [a["name"] for a in fc["accounts"]])
        # Every scheduled item points at a line on her chart (shared ones as "s<id>").
        ids = {str(a["id"]) for a in fc["accounts"]}
        for e in fc["events"]:
            self.assertIn(str(e["account_id"]), ids)
            if e.get("to_account_id") is not None:
                self.assertIn(str(e["to_account_id"]), ids)
        groceries = me.call("GET", "/api/categories", env=1)
        cat = next(c["id"] for c in groceries if c["full_name"] == "Groceries")
        me.call("POST", "/api/transactions", {"account_id": chk, "amount": "-60", "payee": "Market", "category_id": cat}, env=1)
        sp = wife.call("GET", "/api/reports/spending?from=2000-01-01&to=2100-01-01", env=hers)
        self.assertEqual(next(r for r in sp if r["name"] == "Groceries")["total"], 6000)
        self.assertEqual(wife.call("GET", "/api/reports/networth?months=1", env=hers)[0]["net_worth"], 90000)
        # Her budget counts the shared account too: a paycheck there is income for her,
        # under her own category of the same name.
        pay_cat = next(c["id"] for c in groceries if c["full_name"] == "Wages & Salary : Net Pay")
        pay = me.call("POST", "/api/transactions", {"account_id": chk, "amount": "2000", "payee": "Payroll",
                                                    "category_id": pay_cat}, env=1)["id"]
        her_cats = wife.call("GET", "/api/categories", env=hers)
        her_wages = next(c["id"] for c in her_cats if c["full_name"] == "Wages & Salary")
        her_groc = next(c["id"] for c in her_cats if c["full_name"] == "Groceries")
        wife.call("PUT", "/api/budget", {"items": [{"category_id": her_wages, "amount": "0", "in_budget": True},
                                                   {"category_id": her_groc, "amount": "0", "in_budget": False}]}, env=hers)
        bud = wife.call("GET", "/api/budget", env=hers)
        self.assertTrue(bud["includes_shared"])
        self.assertEqual(bud["income_actual"], 200000)
        self.assertEqual(next(r for r in bud["rows"] if r["category_id"] == her_wages)["shared"], 200000)
        # Groceries isn't in her budget: shown apart, with her category to add it.
        self.assertIn({"category_id": her_groc, "name": "Groceries", "kind": "expense", "actual": 6000}, bud["shared_outside"])
        self.assertEqual(wife.call("GET", "/api/summary", env=hers)["budget"]["income_actual"], 200000)
        # His own budget isn't changed by sharing.
        self.assertFalse(me.call("GET", "/api/budget", env=1)["includes_shared"])
        me.call("DELETE", f"/api/transactions/{pay}", env=1)
        me.call("DELETE", f"/api/transactions/{me.call('GET', '/api/transactions?account=%d' % chk, env=1)[0]['id']}", env=1)
        self.assertEqual(shared(wife, "POST", "/api/transactions", {"account_id": sav, "amount": "-1"})[0], 403)
        self.assertEqual(shared(wife, "POST", "/api/transactions", {"account_id": chk, "amount": "-1",
                                                                   "transfer_account_id": sav})[0], 403)
        # Bills of the shared account: hidden until "share related bills & deposits" is on.
        power = me.call("POST", "/api/bills", {"kind": "bill", "payee": "Power Co", "account_id": chk, "amount": "80",
                                               "frequency": "Monthly", "next_date": dt.date.today().isoformat()}, env=1)["id"]
        me.call("POST", "/api/bills", {"kind": "bill", "payee": "My savings bill", "account_id": sav, "amount": "5",
                                       "frequency": "Monthly", "next_date": dt.date.today().isoformat()}, env=1)
        self.assertEqual(wife.call("GET", "/api/shares/bills", env=hers), [])
        self.assertEqual(shared(wife, "POST", f"/api/bills/{power}/enter", {})[0], 403)
        me.call("PUT", f"/api/shares/{sid}", {"include_bills": True})
        sb = wife.call("GET", "/api/shares/bills", env=hers)
        self.assertEqual([b["payee"] for b in sb if b["first"]], ["Power Co"])          # not the savings bill
        self.assertTrue(wife.call("GET", "/api/summary", env=hers)["shared_upcoming"])
        self.assertEqual(shared(wife, "POST", f"/api/bills/{power}/enter", {})[0], 200)
        self.assertEqual(next(a for a in me.call("GET", "/api/accounts", env=1) if a["id"] == chk)["balance"], 88000)
        other_bill = next(b for b in me.call("GET", "/api/bills", env=1)["bills"] if b["payee"] == "My savings bill")["id"]
        self.assertEqual(shared(wife, "POST", f"/api/bills/{other_bill}/enter", {})[0], 403)
        # Through the share she sees only that account's bills...
        self.assertEqual([b["payee"] for b in shared(wife, "GET", "/api/bills")[1]["bills"]], ["Power Co"])
        # ...and a bill she adds for it shows up on my side too.
        st, r = shared(wife, "POST", "/api/bills", {"kind": "bill", "payee": "Daycare", "account_id": chk,
                                                     "amount": "300", "frequency": "Monthly"})
        self.assertEqual(st, 200)
        self.assertIn("Daycare", [b["payee"] for b in me.call("GET", "/api/bills", env=1)["bills"]])
        self.assertEqual(shared(wife, "POST", "/api/bills", {"kind": "bill", "payee": "X", "account_id": sav,
                                                              "amount": "1", "frequency": "Monthly"})[0], 403)
        self.assertEqual(shared(wife, "DELETE", f"/api/bills/{other_bill}")[0], 403)
        self.assertEqual(shared(wife, "DELETE", f"/api/bills/{r['id']}")[0], 200)
        # View-only: she can still look but not enter.
        me.call("PUT", f"/api/shares/{sid}", {"access": "view"})
        self.assertEqual(shared(wife, "POST", f"/api/bills/{power}/skip", {})[0], 403)
        self.assertEqual(shared(wife, "GET", "/api/transactions")[0], 200)
        self.assertEqual(shared(wife, "POST", "/api/transactions", {"account_id": chk, "amount": "-1"})[0], 403)
        # Someone outside her environment can't use the share.
        self.assertEqual(shared(other, "GET", "/api/accounts")[0], 403)
        # The account can't be deleted while shared; ending the share removes it from her list.
        self.assertEqual(me.status("DELETE", f"/api/accounts/{chk}", env=1), 409)   # it asks first (end it and delete?)
        wife.call("POST", f"/api/shares/{sid}/end")
        self.assertEqual(wife.call("GET", "/api/shares/incoming", env=hers), [])
        self.assertEqual(shared(wife, "GET", "/api/accounts")[0], 403)

    def test_environments_and_access(self):
        app, base = self._serve()
        me, wife, inlaw = Client(base), Client(base), Client(base)
        me.call("POST", "/api/setup", {"username": "me", "password": "pw-me-1947528"})
        for u in ("wife", "inlaw"):
            me.call("POST", "/api/users", {"username": u, "password": f"pw-{u}-19475"})
        wife.call("POST", "/api/login", {"username": "wife", "password": "pw-wife-19475"})
        inlaw.call("POST", "/api/login", {"username": "inlaw", "password": "pw-inlaw-19475"})
        self.assertEqual(wife.status("POST", "/api/login", {"username": "wife", "password": "nope-nope"}), 401)
        # Personal (env 1) shared with my wife as editor.
        me.call("PUT", "/api/envs/1/members", {"username": "wife", "role": "editor"})
        chk = me.call("POST", "/api/accounts", {"name": "Personal Checking", "type": "Checking",
                                                "opening_balance": "1000"}, env=1)["id"]
        self.assertEqual(len(wife.call("GET", "/api/accounts", env=1)), 1)
        self.assertEqual(inlaw.status("GET", "/api/accounts", env=1), 403)         # not a member
        # My wife's business: I can't see it.
        biz = wife.call("POST", "/api/envs", {"name": "Business"})["id"]
        bchk = wife.call("POST", "/api/accounts", {"name": "Business Checking", "type": "Checking"}, env=biz)["id"]
        self.assertEqual(me.status("GET", "/api/accounts", env=biz), 403)
        self.assertNotIn(biz, [e["id"] for e in me.call("GET", "/api/me")["envs"]])
        # A viewer can look but not change.
        wife.call("PUT", f"/api/envs/{biz}/members", {"username": "inlaw", "role": "viewer"})
        self.assertEqual(inlaw.status("GET", "/api/accounts", env=biz), 200)
        self.assertEqual(inlaw.status("POST", "/api/accounts", {"name": "X", "type": "Cash"}, env=biz), 403)
        # Only owners manage members; editors can't.
        self.assertEqual(wife.status("PUT", "/api/envs/1/members", {"username": "inlaw", "role": "viewer"}), 403)
        # Connection Personal Checking -> Business: I ask, she approves (picks her account).
        lid = me.call("POST", "/api/links", {"env_id": 1, "account_id": chk, "other_env_id": biz})["id"]
        self.assertEqual(me.call("GET", "/api/links/usable?account=%d" % chk, env=1), [])  # not until approved
        self.assertEqual(me.status("POST", f"/api/links/{lid}/approve", {"account_id": bchk}), 403)  # not my side
        self.assertEqual(wife.call("GET", "/api/me")["approvals_waiting"], 1)
        wife.call("POST", f"/api/links/{lid}/approve", {"account_id": bchk})
        usable = me.call("GET", "/api/links/usable?account=%d" % chk, env=1)
        self.assertEqual(usable[0]["account_name"], "Business Checking")
        # Transfer 250 to the business: both registers get their side.
        tid = me.call("POST", "/api/transactions", {"account_id": chk, "amount": "-250", "payee": "Capital",
                                                    "xlink_id": lid}, env=1)["id"]
        self.assertEqual(me.call("GET", "/api/accounts", env=1)[0]["balance"], 75000)
        b = wife.call("GET", "/api/transactions?account=%d" % bchk, env=biz)
        self.assertEqual(b[0]["amount"], 25000)
        self.assertEqual(b[0]["category_label"], "Transfer from Personal Checking (Personal)")
        # Her account isn't mine to change: I see the pair and can't change or delete it.
        change = {"account_id": chk, "amount": "-300", "xlink_id": lid}
        self.assertEqual(me.status("PUT", f"/api/transactions/{tid}", change, env=1), 403)
        self.assertEqual(me.status("DELETE", f"/api/transactions/{tid}", env=1), 403)
        # She may change both: her side changes mine, and deleting removes both.
        wife.call("PUT", f"/api/transactions/{b[0]['id']}", {"account_id": bchk, "amount": "300", "xlink_id": lid}, env=biz)
        self.assertEqual(me.call("GET", "/api/transactions?account=%d" % chk, env=1)[0]["amount"], -30000)
        wife.call("DELETE", f"/api/transactions/{b[0]['id']}", env=biz)
        self.assertEqual(me.call("GET", "/api/transactions?account=%d" % chk, env=1), [])
        self.assertEqual(wife.call("GET", "/api/transactions?account=%d" % bchk, env=biz), [])
        # Either owner can end it; then no more transfers through it.
        wife.call("POST", f"/api/links/{lid}/end")
        self.assertEqual(me.call("GET", "/api/links/usable?account=%d" % chk, env=1), [])
        self.assertEqual(me.status("POST", "/api/transactions", {"account_id": chk, "amount": "-5",
                                                                 "xlink_id": lid}, env=1), 400)
        # People management is for administrators.
        self.assertEqual(wife.status("POST", "/api/users", {"username": "x1", "password": "12345678"}), 403)
        # The backup holds every environment.
        r = self.bm.run("manual")
        self.assertTrue(r[0]["ok"], r)


class TaxReportTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.st = self.system.store(1)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def cat(self, full):
        return next(c["id"] for c in self.st.categories() if c["full_name"] == full)

    def test_tax_report_hsa_and_single_purpose_card(self):
        st = self.st
        health = self.cat("Healthcare")
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000", "opening_date": "2026-01-01"})
        fid = st.save_account({"name": "Fidelity HSA", "type": "Investment", "opening_date": "2026-01-01",
                               "details": {"hsa": True, "hsa_source": "personal"}})
        emp = st.save_account({"name": "Work HSA", "type": "Savings", "opening_date": "2026-01-01",
                               "details": {"hsa": True, "hsa_source": "employer"}})
        card = st.save_account({"name": "HSA card", "type": "Credit Card", "opening_date": "2026-01-01",
                                "details": {"purpose_category_id": health, "statement_day": 9}})
        self.assertEqual(st.account(fid)["details"]["hsa_source"], "personal")
        self.assertEqual(st.account(card)["details"]["purpose_category_id"], health)
        # A liability can't be an HSA; a card's purpose must be a real category.
        self.assertNotIn("hsa", st.account(st.save_account({"name": "L", "type": "Loan", "details": {"hsa": True}}))["details"])
        with self.assertRaises(ApiError):
            st.save_account({"name": "X", "type": "Credit Card", "details": {"purpose_category_id": 99999}})

        st.save_transaction({"account_id": chk, "date": "2026-03-01", "amount": "-3000", "transfer_account_id": fid})
        late = st.save_transaction({"account_id": chk, "date": "2027-02-10", "amount": "-1000", "transfer_account_id": fid})
        late_hsa = st.q1("SELECT transfer_id FROM transactions WHERE id=?", (late,))["transfer_id"]
        st.save_transaction({"account_id": emp, "date": "2026-01-15", "amount": "1400", "payee": "Employer"})
        st.save_transaction({"account_id": fid, "date": "2026-06-30", "amount": "5",
                             "category_id": self.cat("Investment Income : Interest")})
        # The card's statement and charges go to its purpose category without asking.
        st.enter_statement(card, "2026-05-09", "200")
        charge = st.save_transaction({"account_id": card, "date": "2026-05-12", "amount": "-50", "payee": "Pharmacy"})
        self.assertEqual(st.q1("SELECT category_id FROM transactions WHERE id=?", (charge,))["category_id"], health)
        st.save_transaction({"account_id": fid, "date": "2026-05-20", "amount": "-200", "transfer_account_id": card})

        r = st.tax_report(2026)
        hc = next(g for g in r["expense"] if g["name"] == "Healthcare")
        self.assertEqual(hc["total"], 25000)
        self.assertEqual(next(g for g in r["income"] if g["name"] == "Investment Income : Interest")["total"], 500)
        h = {a["name"]: a for a in r["hsa"]}
        self.assertEqual(h["Fidelity HSA"]["contributed"], 300000)
        self.assertEqual(h["Fidelity HSA"]["earnings"], 500)
        self.assertEqual(h["Fidelity HSA"]["withdrawn"], 20000)
        self.assertEqual([i["id"] for i in h["Fidelity HSA"]["next_year"]], [late_hsa])
        self.assertEqual(h["Fidelity HSA"]["cards"], [{"name": "HSA card", "paid": 20000, "charged": 25000}])
        self.assertEqual(h["Work HSA"]["contributed"], 140000)
        self.assertEqual(h["Work HSA"]["source"], "employer")
        self.assertFalse(h["Work HSA"]["contributions"][0]["may_move"])   # employer money: the W-2 year
        # The early-2027 contribution counts for 2026 once marked; not for 2027 then.
        self.assertEqual(st.set_tax_year(late_hsa, 2026), 2026)
        self.assertEqual({a["name"]: a for a in st.tax_report(2026)["hsa"]}["Fidelity HSA"]["contributed"], 400000)
        self.assertEqual({a["name"]: a for a in st.tax_report(2027)["hsa"]}["Fidelity HSA"]["contributed"], 0)
        with self.assertRaises(ApiError):
            st.set_tax_year(late_hsa, 2025)
        with self.assertRaises(ApiError):   # the checking side isn't money into an HSA
            st.set_tax_year(late, 2026)
        # One limit for all HSAs together.
        st.set_hsa_limit(2026, "4400")
        self.assertEqual(st.hsa_limit(2026), 440000)
        st.set_hsa_limit(2026, "")
        self.assertIsNone(st.hsa_limit(2026))


class PaystubTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.st = self.system.store(1)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def cat(self, full):
        return next(c["id"] for c in self.st.categories() if c["full_name"] == full)

    def test_paystub(self):
        from moneyapp import paystubs
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": "2026-01-01"})
        k401 = st.save_account({"name": "401k", "type": "Retirement", "opening_date": "2026-01-01"})
        hsa = st.save_account({"name": "HSA", "type": "Investment", "opening_date": "2026-01-01",
                               "details": {"hsa": True, "hsa_source": "personal"}})
        lines = [
            {"side": "earn", "label": "Gross pay", "amount": "3000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Federal income tax", "amount": "300", "category_id": self.cat("Taxes : Federal Income Tax")},
            {"side": "deduct", "label": "Social Security", "amount": "186", "category_id": self.cat("Taxes : Social Security Tax")},
            {"side": "deduct", "label": "Medicare", "amount": "43.50", "category_id": self.cat("Taxes : Medicare Tax")},
            {"side": "deduct", "label": "401(k)", "amount": "150", "account_id": k401},
            {"side": "deduct", "label": "HSA", "amount": "100", "account_id": hsa},
            {"side": "deduct", "label": "Dental", "amount": "0", "category_id": self.cat("Healthcare : Dental")},
        ]
        # Each refusal names its field.
        with self.assertRaises(ApiError) as cm:
            paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "", "lines": lines})
        self.assertEqual(cm.exception.field, "employer")
        with self.assertRaises(ApiError):
            paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme",
                               "lines": [{"side": "deduct", "label": "Tax", "amount": "5", "account_id": chk}]})
        # A scheduled paycheck at the take-home amount.
        bill = st.save_bill({"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "2220.50",
                             "category_id": self.cat("Wages & Salary : Net Pay"), "frequency": "Every other week",
                             "next_date": "2026-11-06"})
        r = paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme", "lines": lines, "bill_id": bill})
        self.assertEqual((r["gross"], r["net"]), (300000, 222050))
        self.assertEqual(len(r["ids"]), 6)   # the 0 line is left out
        self.assertEqual(st.account(chk)["balance"], 222050)
        self.assertEqual(st.account(k401)["balance"], 15000)
        self.assertEqual(st.account(hsa)["balance"], 10000)
        self.assertEqual(st.q1("SELECT next_date FROM bills WHERE id=?", (bill,))["next_date"], "2026-11-20")
        tx = st.q(st.TX_SELECT + "WHERE t.account_id=?", (chk,))
        self.assertTrue(all(t["paystub"] for t in tx))
        # The budget counts it as take-home pay, once.
        b = st.budget("2026-11")
        rows = {r["name"]: r for r in b["rows"]} if "rows" in b else {}
        actual = st._actuals("2026-11-01", "2026-11-30")
        for cid, v in st._paystub_shift("2026-11-01", "2026-11-30").items():
            actual[cid] = actual.get(cid, 0) + v
        self.assertEqual(actual.get(self.cat("Wages & Salary : Net Pay")), 222050)
        self.assertFalse(actual.get(self.cat("Wages & Salary : Gross Pay")))
        self.assertFalse(actual.get(self.cat("Taxes : Federal Income Tax")))
        sched = {ln["payee"]: ln for ln in st.schedule_lines("2026-11")}
        self.assertEqual(sched["Acme"]["actual"], 222050)
        self.assertEqual(sched["Acme"]["entered"], 1)
        # Entering the next paycheck from the schedule copies the paystub.
        tid = st.enter_bill(bill)
        g2 = st.q1("SELECT group_id FROM transactions WHERE id=?", (tid,))["group_id"]
        self.assertTrue(st.q1("SELECT 1 FROM paystubs WHERE group_id=?", (g2,)))
        self.assertEqual(st.account(chk)["balance"], 2 * 222050)
        sched = {ln["payee"]: ln for ln in st.schedule_lines("2026-11")}
        self.assertEqual((sched["Acme"]["actual"], sched["Acme"]["entered"]), (444100, 2))
        # Editing one: the schedule's record follows.
        edited = [dict(ln) for ln in lines]
        edited[1]["amount"] = "310"
        paystubs.save(st, {"account_id": chk, "date": "2026-11-20", "employer": "Acme", "lines": edited}, g2)
        self.assertEqual(st.account(chk)["balance"], 222050 + 221050)
        sched = {ln["payee"]: ln for ln in st.schedule_lines("2026-11")}
        self.assertEqual(sched["Acme"]["actual"], 222050 + 221050)
        # The year: gross vs net and where it went; payroll HSA money is pre-tax.
        rep = st.tax_report(2026)
        pay = rep["pay"][0]
        self.assertEqual((pay["employer"], pay["paystubs"], pay["gross"], pay["net"]), ("Acme", 2, 600000, 443100))
        fed = next(d for d in pay["deductions"] if d["label"] == "Federal income tax")
        self.assertEqual(fed["total"], 61000)
        self.assertTrue(next(d for d in pay["deductions"] if d["label"] == "401(k)")["transfer"])
        h = rep["hsa"][0]
        self.assertEqual((h["contributed"], h["pretax"], h["after_tax"]), (20000, 20000, 0))
        self.assertEqual(next(g for g in rep["income"] if g["name"] == "Wages & Salary : Gross Pay")["total"], 600000)
        # Template and delete.
        self.assertEqual(paystubs.template(st, employer="acme")["group_id"], g2)
        paystubs.delete(st, g2)
        self.assertEqual(st.account(chk)["balance"], 222050)
        self.assertEqual(st.account(k401)["balance"], 15000)
        self.assertFalse(st.q1("SELECT 1 FROM paystubs WHERE group_id=?", (g2,)))

    def test_split_deposit(self):
        """Direct deposit split between accounts: a set amount into savings, the rest here."""
        from moneyapp import paystubs
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": "2026-01-01"})
        sav = st.save_account({"name": "Savings", "type": "Savings", "opening_date": "2026-01-01"})
        lines = [
            {"side": "earn", "label": "Gross pay", "amount": "4909.65", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Withholding Tax", "amount": "1449.51", "category_id": self.cat("Taxes : Federal Income Tax")},
            {"side": "split", "label": "", "amount": "250", "account_id": sav},
        ]
        # The part elsewhere needs its account, not this one, and can't be more than the take-home pay.
        with self.assertRaises(ApiError):
            paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme",
                               "lines": lines[:2] + [{"side": "split", "amount": "250", "account_id": chk}]})
        with self.assertRaises(ApiError):
            paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme",
                               "lines": lines[:2] + [{"side": "split", "amount": "5000", "account_id": sav}]})
        # The schedule expects what reaches checking.
        bill = st.save_bill({"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "3210.14",
                             "category_id": self.cat("Wages & Salary : Net Pay"), "frequency": "Every other week",
                             "next_date": "2026-11-06"})
        r = paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme", "lines": lines, "bill_id": bill})
        self.assertEqual((r["net"], r["deposit"]), (346014, 321014))
        self.assertEqual(st.account(chk)["balance"], 321014)
        self.assertEqual(st.account(sav)["balance"], 25000)
        self.assertEqual(paystubs.get(st, r["group_id"])["lines"][-1]["label"], "Direct deposit")
        # The budget counts the whole take-home pay as income; the schedule what reached checking.
        actual = st._actuals("2026-11-01", "2026-11-30")
        for cid, v in st._paystub_shift("2026-11-01", "2026-11-30").items():
            actual[cid] = actual.get(cid, 0) + v
        self.assertEqual(actual.get(self.cat("Wages & Salary : Net Pay")), 346014)
        sched = {ln["payee"]: ln for ln in st.schedule_lines("2026-11")}
        self.assertEqual(sched["Acme"]["actual"], 321014)
        # The next one from the schedule is a copy, split the same way.
        st.enter_bill(bill)
        self.assertEqual(st.account(chk)["balance"], 2 * 321014)
        self.assertEqual(st.account(sav)["balance"], 50000)
        # The year: the take-home pay went into both accounts; the split isn't a deduction.
        pay = st.tax_report(2026)["pay"][0]
        self.assertEqual(pay["net"], 2 * 346014)
        self.assertEqual(pay["accounts"], ["Checking", "Savings"])
        self.assertFalse([d for d in pay["deductions"] if d["label"] == "Direct deposit"])
        # Take-home only, into two accounts: each gets its deposit, the take-home pay is the total.
        with self.assertRaises(ApiError) as cm:
            paystubs.save_net(st, {"account_id": chk, "date": "2026-12-04", "employer": "Acme", "net": "3210.14",
                                   "splits": [{"line": 7, "account_id": chk, "amount": "250"}]})
        self.assertEqual(cm.exception.field, "line_7_to")
        before = (st.account(chk)["balance"], st.account(sav)["balance"])
        r = paystubs.save_net(st, {"account_id": chk, "date": "2026-12-04", "employer": "Acme", "net": "3210.14",
                                   "splits": [{"account_id": sav, "amount": "250"}]})
        self.assertEqual((r["net"], r["deposit"]), (346014, 321014))
        self.assertEqual((st.account(chk)["balance"], st.account(sav)["balance"]), (before[0] + 321014, before[1] + 25000))
        actual = st._actuals("2026-12-01", "2026-12-31")
        self.assertEqual(actual.get(self.cat("Wages & Salary : Net Pay")), 346014)
        # Its paystub details later, with the same split: the savings deposit isn't doubled.
        paystubs.save(st, {"account_id": chk, "date": "2026-12-04", "employer": "Acme", "lines": lines, "replace_tx": r["id"]})
        self.assertEqual((st.account(chk)["balance"], st.account(sav)["balance"]), (before[0] + 321014, before[1] + 25000))

    def test_scheduled_split(self):
        """A scheduled deposit into two accounts: each its own amount (set or average), moved and entered together."""
        from moneyapp import paystubs
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": "2026-01-01"})
        sav = st.save_account({"name": "Savings", "type": "Savings", "opening_date": "2026-01-01"})
        net_cat = self.cat("Wages & Salary : Net Pay")
        with self.assertRaises(ApiError) as cm:
            st.save_bill({"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "3210.14", "category_id": net_cat,
                          "frequency": "Every other week", "next_date": "2026-11-06",
                          "splits": [{"account_id": chk, "amount": "250"}]})
        self.assertEqual(cm.exception.field, "split_0_account")
        bid = st.save_bill({"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "3210.14", "category_id": net_cat,
                            "frequency": "Every other week", "next_date": "2026-11-06", "paycheck": True,
                            "splits": [{"account_id": sav, "amount": "250", "amount_mode": "fixed"}]})
        main = next(b for b in st.bills() if b["id"] == bid)
        self.assertEqual((len(main["splits"]), main["split_total"]), (1, 346014))
        child = main["splits"][0]["id"]
        # The forecast counts both accounts.
        fc = {a["id"]: a for a in st.forecast(30)["accounts"]}
        self.assertTrue(fc[sav]["has_activity"])
        # Entered together (take-home only): each account gets its part; both move to the next payday.
        st.enter_bill(bid, {"take_home": True, "amount": "3210.14"})
        self.assertEqual((st.account(chk)["balance"], st.account(sav)["balance"]), (321014, 25000))
        dates = {r["id"]: r["next_date"] for r in st.q("SELECT id, next_date FROM bills")}
        self.assertEqual((dates[bid], dates[child]), ("2026-11-20", "2026-11-20"))
        # Changing the main one keeps the other's id; savings now varies (its average).
        st.save_bill({"kind": "deposit", "payee": "Acme", "account_id": chk, "amount": "3210.14", "category_id": net_cat,
                      "frequency": "Every other week", "next_date": "2026-11-20", "paycheck": True,
                      "splits": [{"id": child, "account_id": sav, "amount": "", "amount_mode": "average"}]}, bid)
        main = next(b for b in st.bills() if b["id"] == bid)
        self.assertEqual((main["splits"][0]["id"], main["splits"][0]["amount_mode"], main["splits"][0]["amount"]),
                         (child, "average", 25000))
        # An amount for this time, then the average follows it.
        st.enter_bill(bid, {"take_home": True, "amount": "3160.14", "splits": {str(child): "300"}})
        self.assertEqual(st.account(sav)["balance"], 55000)
        main = next(b for b in st.bills() if b["id"] == bid)
        self.assertEqual(main["splits"][0]["amount"], 27500)
        # A paystub for the scheduled paycheck: the savings part goes into its schedule too.
        lines = [{"side": "earn", "label": "Gross pay", "amount": "4909.65", "category_id": self.cat("Wages & Salary : Gross Pay")},
                 {"side": "deduct", "label": "Tax", "amount": "1449.51", "category_id": self.cat("Taxes : Federal Income Tax")},
                 {"side": "split", "amount": "250", "account_id": sav}]
        paystubs.save(st, {"account_id": chk, "date": "2026-12-04", "employer": "Acme", "lines": lines, "bill_id": bid})
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM bill_history WHERE bill_id=?", (child,))["n"], 3)
        self.assertEqual(st.q1("SELECT next_date FROM bills WHERE id=?", (child,))["next_date"], "2026-12-18")
        # Lists people read show it once; deleting it removes both.
        self.assertTrue(any(u.get("split_of") for u in st.upcoming(60)))
        self.assertFalse(any(u.get("split_of") for u in st.summary()["upcoming"]))
        st.delete_bill(bid)
        self.assertFalse(st.q1("SELECT 1 FROM bills WHERE id=?", (child,)))

    def test_update_value(self):
        """An investment's value typed in: one Change in Value entry, kept out of spending; a monthly reminder."""
        import datetime as dt
        st = self.st
        old = (dt.date.today() - dt.timedelta(days=60)).isoformat()
        roth = st.save_account({"name": "Roth IRA", "type": "Retirement", "opening_balance": "10000", "opening_date": old})
        house = st.save_account({"name": "House", "type": "Asset", "opening_balance": "300000", "opening_date": old})
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": old})
        due = [x for x in st.statements_due() if x.get("kind") == "value"]
        self.assertEqual([x["name"] for x in due], ["Roth IRA"])   # assets aren't reminded unless asked
        with self.assertRaises(ApiError):
            st.update_value(chk, dt.date.today().isoformat(), "5")
        t = dt.date.today().isoformat()
        r = st.update_value(roth, t, "10,750.25")
        self.assertEqual((r["change"], st.account(roth)["balance"]), (75025, 1075025))
        cat = st.q1("SELECT category_id FROM transactions WHERE id=?", (r["id"],))["category_id"]
        self.assertEqual(st.q1("SELECT kind, name FROM categories WHERE id=?", (cat,))["kind"], "none")
        self.assertEqual(st.category_names()[cat].get("pt"), "Variação de valor")
        # Again the same day: replaced, not added.
        st.update_value(roth, t, "10500")
        self.assertEqual(st.account(roth)["balance"], 1050000)
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM transactions WHERE account_id=?", (roth,))["n"], 1)
        self.assertFalse([x for x in st.statements_due() if x.get("kind") == "value"])
        # Not spending or income.
        month = dt.date.today().replace(day=1).isoformat()
        self.assertFalse(any(x.get("category_id") == cat for x in st.spending_by_category(month, t)))
        self.assertFalse(any(x.get("category_id") == cat for x in st.spending_by_category(month, t, "income")))
        # Saving the details keeps the last value; the reminder can be turned off, or on for an asset.
        acc = st.account(roth)
        st.save_account({"name": "Roth IRA", "type": "Retirement", "opening_balance": "10000", "opening_date": old,
                         "details": {"value_reminder": False}}, roth)
        self.assertEqual(st.account(roth)["details"]["last_value"]["value"], 1050000)
        st.save_account({"name": "House", "type": "Asset", "opening_balance": "300000", "opening_date": old,
                         "details": {"value_reminder": True}}, house)
        self.assertEqual([x["name"] for x in st.statements_due() if x.get("kind") == "value"], ["House"])

    def test_line_order(self):
        """Deductions keep the order they were put in (the paystub's own), also in the copy."""
        from moneyapp import paystubs
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": "2026-01-01"})
        ded = ["Legal AT Deduction", "Dental", "Vision", "Health Care", "Accidental Death"]
        lines = [{"side": "earn", "label": "Gross pay", "amount": "4909.65", "category_id": self.cat("Wages & Salary : Gross Pay")}] + \
            [{"side": "deduct", "label": n, "amount": "5", "category_id": self.cat("Insurance : Health")} for n in ded]
        r = paystubs.save(st, {"account_id": chk, "date": "2026-11-06", "employer": "Acme", "lines": lines})
        got = [ln["label"] for ln in paystubs.get(st, r["group_id"])["lines"] if ln["side"] == "deduct"]
        self.assertEqual(got, ded)
        self.assertEqual([ln["label"] for ln in paystubs.template(st, employer="Acme")["lines"] if ln["side"] == "deduct"], ded)


class OvernightFixTests(unittest.TestCase):
    """Nova's overnight audit of 1.0.15 (ten fixes) and Mike's field report."""

    OFX = ("OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n"
           "<BANKACCTFROM><BANKID>000000000<ACCTID>0000000001<ACCTTYPE>CHECKING</BANKACCTFROM>\n<BANKTRANLIST>\n"
           "<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110<TRNAMT>-23.40<FITID>DUP-1<NAME>CORNER CAFE<MEMO>first coffee</STMTTRN>\n"
           "<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110<TRNAMT>-23.40<FITID>DUP-2<NAME>CORNER CAFE<MEMO>second coffee</STMTTRN>\n"
           "</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n")

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.st = self.system.store(1)
        self.t = dt.date.today()

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def day(self, n):
        return (self.t + dt.timedelta(days=n)).isoformat()

    def cat(self, full):
        return next(c["id"] for c in self.st.categories() if c["full_name"] == full)

    def acct(self, name, typ="Checking", opening="1000"):
        return self.st.save_account({"name": name, "type": typ, "opening_balance": opening, "opening_date": self.day(-60)})

    def bill(self, bid):
        return next((b for b in self.st.bills() if b["id"] == bid), None)

    def history(self, bid):
        return self.st.q("SELECT date, amount, transaction_id FROM bill_history WHERE bill_id=?", (bid,))

    def test_entered_occurrence_follows_its_entry(self):
        # Items 1 and 2's seam, with Mike's field report: an averaged deposit entered, then
        # (a) deleted, (b) edited, (c) moved to another account.
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        due = self.day(5)
        bid = st.save_bill({"kind": "deposit", "payee": "Interest", "account_id": chk, "amount": "90", "frequency": "Monthly",
                            "next_date": due, "amount_mode": "average", "average_count": 12,
                            "category_id": self.cat("Investment Income : Interest")})
        self.assertEqual(self.bill(bid)["amount"], 9000)
        entry = lambda tid, **k: dict({"account_id": chk, "date": due, "payee": "Interest", "amount": "100",
                                       "category_id": self.cat("Investment Income : Interest")}, **k)
        tid = st.enter_bill(bid, {"amount": "100"})
        self.assertEqual((self.bill(bid)["amount"], len(self.history(bid))), (10000, 1))
        self.assertNotEqual(self.bill(bid)["next_date"], due)
        # (a) Deleted: back to the estimate, and the occurrence is due again (enterable, skippable).
        st.delete_transaction(tid)
        self.assertEqual((self.bill(bid)["amount"], self.history(bid), self.bill(bid)["next_date"]), (9000, [], due))
        self.assertTrue(any(u["id"] == bid and u["date"] == due for u in st.upcoming(31)))
        # (b) Entered again and its amount edited: the average follows (and its date too).
        tid = st.enter_bill(bid, {"amount": "100"})
        st.save_transaction(entry(tid, amount="120", date=self.day(6)), tid)
        self.assertEqual(self.bill(bid)["amount"], 12000)
        self.assertEqual([(h["date"], h["amount"]) for h in self.history(bid)], [(self.day(6), 12000)])
        # (c) Moved to another account: still entered (Mike, 2026-12-04: a move severs nothing);
        # only deleting it un-enters it.
        nd = self.bill(bid)["next_date"]
        st.save_transaction(entry(tid, account_id=sav, amount="120"), tid)
        self.assertEqual((self.bill(bid)["amount"], self.bill(bid)["next_date"]), (12000, nd))
        self.assertEqual(st.q1("SELECT account_id FROM bill_history WHERE transaction_id=?", (tid,))["account_id"], sav)
        st.delete_transaction(tid)
        self.assertEqual((self.bill(bid)["amount"], self.history(bid), self.bill(bid)["next_date"]), (9000, [], due))

    def test_history_left_behind_by_older_versions_is_cleared(self):
        # Mike's data: an entry deleted on 1.0.15 left its row (and no occurrence date) behind.
        st = self.st
        chk = self.acct("Checking")
        bid = st.save_bill({"kind": "deposit", "payee": "Interest", "account_id": chk, "amount": "5",
                            "frequency": "Monthly", "next_date": self.day(-1), "amount_mode": "average"})
        tid = st.enter_bill(bid, {"amount": "7"})
        st.db.execute("UPDATE bill_history SET occurrence=NULL")
        st.db.execute("DELETE FROM transactions WHERE id=?", (tid,))   # (as 1.0.15 deleted it)
        st.db.commit()
        st._migrate(); st.db.commit()                                    # (opening the money file)
        self.assertEqual((self.history(bid), self.bill(bid)["next_date"], self.bill(bid)["amount"]),
                         ([], self.day(-1), 500))

    def test_moving_a_grouped_entry_moves_its_history(self):
        # Item 2: a paycheck entered as a paystub, moved to the month before.
        from moneyapp import paystubs
        st = self.st
        chk = self.acct("Checking")
        bid = st.save_bill({"kind": "deposit", "payee": "Honeywell", "account_id": chk, "amount": "800",
                            "frequency": "Monthly", "next_date": "2026-12-01", "paycheck": True,
                            "category_id": self.cat("Wages & Salary : Net Pay")})
        r = paystubs.save(st, {"account_id": chk, "date": "2026-12-01", "employer": "Honeywell", "bill_id": bid, "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})
        st.set_group_date(r["group_id"], "2026-11-27")
        self.assertEqual([(h["date"], h["amount"]) for h in self.history(bid)], [("2026-11-27", 80000)])
        dec = {l["payee"]: l for l in st.schedule_lines("2026-12")}
        self.assertEqual(dec.get("Honeywell", {}).get("actual", 0), 0)
        self.assertEqual(st.entered_ahead("2026-11"), [])
        # Deleting the paystub (all its lines) unrecords it too.
        paystubs.delete(st, r["group_id"])
        self.assertEqual(self.history(bid), [])

    def test_paid_off_loan_has_no_more_payments(self):
        # Item 3: $100 at 0%, two $60 payments; after the second, nothing more is scheduled.
        from moneyapp import loans
        st = self.st
        chk = self.acct("Checking", opening="1000")
        first = (self.t.replace(day=1) + dt.timedelta(days=32)).replace(day=1)
        loans.save(st, {"name": "Tiny Loan", "payee": "TinyLender", "original_amount": "100", "apr": "0",
                        "payments_per_year": 12, "num_payments": 2, "first_payment": first.isoformat(),
                        "payment_mode": "fixed", "payment": "60", "escrow": "0", "pay_from_account_id": chk})
        lb = next(b for b in st.bills() if b["kind"] == "loan")
        st.enter_bill(lb["id"], {"date": first.isoformat()})
        self.assertTrue(any(b["kind"] == "loan" for b in st.bills()))   # one payment left
        st.enter_bill(lb["id"], {"date": add_months(first, 1).isoformat()})
        self.assertFalse(any(b["kind"] == "loan" for b in st.bills()))
        f = st.forecast(365)
        self.assertFalse([e for e in f["events"] if e["payee"] == "TinyLender" and not e.get("entered")])

    def test_card_left_to_pay_ignores_future_payments(self):
        # Item 4: a $450 statement; a payment dated weeks ahead isn't paid yet.
        st = self.st
        chk = self.acct("Checking", opening="2000")
        card = self.acct("Card", "Credit Card", opening="0")
        st.save_transaction({"account_id": card, "date": self.day(-20), "payee": "Store", "amount": "-450"})
        st.enter_statement(card, self.day(-10), "450")
        st.save_transaction({"account_id": chk, "date": self.day(20), "payee": "Card payment", "amount": "-450",
                             "transfer_account_id": card})
        due = st.statement_due(card)
        self.assertEqual((due["paid_since"], due["left"]), (0, 45000))
        st.save_transaction({"account_id": chk, "date": self.day(0), "payee": "Card payment", "amount": "-100",
                             "transfer_account_id": card})
        self.assertEqual(st.statement_due(card)["left"], 35000)   # paid today: counts now

    def test_card_payment_bill_ignores_future_payments(self):
        # Item 4, the bill half: the card's scheduled payment (pay the full balance) expects
        # what's owed today; a payment dated ahead counts once its date comes.
        st = self.st
        chk = self.acct("Checking", opening="2000")
        card = st.save_account({"name": "Due Card", "type": "Credit Card", "opening_balance": "0",
                                "opening_date": self.day(-60),
                                "details": {"statement_day": 19, "card_mode": "statement", "auto_pay": True,
                                            "pay_mode": "full", "pay_from_account_id": chk,
                                            "due_day": (self.t + dt.timedelta(days=3)).day}})
        st.save_transaction({"account_id": card, "date": self.day(-20), "payee": "Store", "amount": "-450"})
        st.enter_statement(card, self.day(-10), "450")
        pay_bill = lambda: next(b for b in st.bills() if b.get("card_account_id") == card)
        self.assertEqual((pay_bill()["amount"], pay_bill()["card_owed"]), (45000, 45000))
        st.save_transaction({"account_id": chk, "date": self.day(20), "payee": "Due Card payment", "amount": "-450",
                             "transfer_account_id": card})
        self.assertEqual((pay_bill()["amount"], pay_bill()["card_owed"]), (45000, 45000))
        self.assertEqual((st.statement_due(card)["paid_since"], st.statement_due(card)["left"]), (0, 45000))
        st.save_transaction({"account_id": chk, "date": self.day(0), "payee": "Due Card payment", "amount": "-100",
                             "transfer_account_id": card})
        self.assertEqual((pay_bill()["amount"], st.statement_due(card)["left"]), (35000, 35000))

    def test_forecast_counts_every_occurrence(self):
        # Item 5: no 40-occurrence cut-off.
        st = self.st
        chk = self.acct("Checking", opening="10000")
        st.save_bill({"kind": "bill", "payee": "Weekly", "account_id": chk, "amount": "10", "frequency": "Weekly",
                      "next_date": self.day(2)})
        f = st.forecast(365)
        n = len([e for e in f["events"] if e["payee"] == "Weekly"])
        self.assertEqual(n, len([d for d in range(2, 366, 7)]))
        a = next(x for x in f["accounts"] if x["id"] == chk)
        self.assertEqual(a["end"], 1000000 - n * 1000)
        st.save_bill({"kind": "bill", "payee": "Daily", "account_id": chk, "amount": "1", "frequency": "Daily",
                      "next_date": self.day(1)})
        self.assertEqual(len([e for e in st.forecast(90)["events"] if e["payee"] == "Daily"]), 90)

    def test_import_keeps_two_identical_charges_with_their_own_bank_ids(self):
        # Item 6: two coffees, same day, same amount, different FITIDs.
        from moneyapp import fileio
        st = self.st
        imp = self.acct("Import Checking")
        rows, _info = fileio.parse_ofx(self.OFX)
        plan = fileio.plan_import(st, imp, rows)
        self.assertEqual([p["action"] for p in plan], ["add", "add"])
        self.assertEqual(fileio.apply_import(st, imp, rows, plan)["added"], 2)
        # The same file again: both skipped (by their bank ids).
        plan = fileio.plan_import(st, imp, rows)
        self.assertEqual([(p["action"], p["why"]) for p in plan], [("skip", "imported before")] * 2)
        # A look-alike skipped row can still be added by choice.
        other = self.acct("Other")
        st.save_transaction({"account_id": other, "date": "2026-11-10", "payee": "Corner Cafe", "amount": "-23.40"})
        csv_rows = [{"date": "2026-11-10", "amount": -2340, "payee": "Corner Cafe"}]
        plan = fileio.plan_import(st, other, csv_rows)
        self.assertEqual(plan[0]["why"], "already in the register")
        self.assertEqual(fileio.apply_import(st, other, csv_rows, plan, {"0": "add"})["added"], 1)

    def test_reconcile_and_cleared_stop_at_their_date(self):
        # Items 7 and 8.
        st = self.st
        rec = self.acct("Rec Checking", opening="1000")
        nov = st.save_transaction({"account_id": rec, "date": self.day(-5), "payee": "November Bill", "amount": "-100"})
        dec = st.save_transaction({"account_id": rec, "date": self.day(20), "payee": "December Bill", "amount": "-50"})
        st.set_status(dec, "R")
        st.reconcile(rec, "900.00", self.day(-1), [nov])                  # the later R entry plays no part
        self.assertEqual(st.q1("SELECT status FROM transactions WHERE id=?", (nov,))["status"], "R")
        st.reconcile(rec, "850.00", self.day(25), [])                    # the later statement still works
        chk = self.acct("Checking", opening="10000")
        x = st.save_transaction({"account_id": chk, "date": self.day(20), "payee": "Bonus", "amount": "5000"})
        st.set_status(x, "C")
        a = st.account(chk)
        self.assertEqual((a["cleared_balance"], a["balance"]), (1000000, 1500000))

    def test_home_net_worth_is_as_of_today(self):
        # Item 9 (Mike's ruling): Home and Reports agree on the current net worth.
        st = self.st
        chk = self.acct("Checking", opening="10000")
        st.save_transaction({"account_id": chk, "date": self.day(20), "payee": "Bonus", "amount": "5000"})
        self.assertEqual(st.summary()["net_worth"], 1000000)
        self.assertEqual(st.net_worth_history(3)[-1]["net_worth"], 1000000)
        self.assertEqual(st.account(chk)["balance"], 1500000)

    def test_lists_show_now_registers_show_everything(self):
        # Mike's ruling (2026-12-03, after 1.0.16): account lists show the balance as of today;
        # the register (and the Accounts table's Register Balance) every entry. The fixture:
        # $2,000 opening on Nov 1, +$500 cleared Nov 20, -$100 Nov 28, -$1,800 dated ahead.
        from unittest import mock
        import moneyapp.store as store_mod
        st = self.st
        with mock.patch.object(store_mod, "today", lambda: dt.date(2026, 12, 3)):
            chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "2000",
                                   "opening_date": "2026-11-01"})
            dep = st.save_transaction({"account_id": chk, "date": "2026-11-20", "payee": "Deposit", "amount": "500"})
            st.set_status(dep, "C")
            st.save_transaction({"account_id": chk, "date": "2026-11-28", "payee": "Store", "amount": "-100"})
            st.save_transaction({"account_id": chk, "date": "2026-12-20", "payee": "Mortgage", "amount": "-1800"})
            a = st.account(chk)
            self.assertEqual((a["balance_today"], a["balance"], a["cleared_balance"]), (240000, 60000, 250000))
            s = st.summary()
            self.assertEqual(s["net_worth"], 240000)
            self.assertEqual(sum(x["balance_today"] for x in s["accounts"]), s["net_worth"])   # rows foot to it
        # The screens: lists render balance_today; Home says "As of today" once; the net worth
        # label is plain again; the Accounts table has Current and Register Balance and totals.
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "app.js"), encoding="utf-8") as f:
            js = f.read()
        self.assertEqual(js.count("<span>Net worth</span>"), 2)
        self.assertNotIn("Net worth (Today)", js)
        self.assertIn("As of today, ${niceDate(d.today || todayISO())}", js)
        self.assertIn('<th class="num">Current Balance</th><th class="num">Register Balance ${BAL_HELP}</th>', js)
        self.assertIn("homeTotal(open, nowBal)", js)
        for row in ("${fmt(nowBal(a), false, a)}</span></a>",):          # Home, accountsList, shared, other envs
            self.assertGreaterEqual(js.count(row), 4)
        self.assertIn("H.hide_zero ? list.filter(a => nowBal(a) !== 0)", js)
        # The register keeps the all-dates figure.
        self.assertIn('<span>Balance <b>${fmt(acc.balance, false, acc)}</b></span>', js)

    def test_card_available_and_value_now_are_as_of_today(self):
        # 1.0.17 leftovers: a card's available credit and a value account's "Balance now".
        st = self.st
        chk = self.acct("Checking", opening="5000")
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "-1000",
                                "opening_date": self.day(-30), "details": {"credit_limit": "5000"}})
        st.save_transaction({"account_id": chk, "date": self.day(10), "payee": "Visa payment", "amount": "-400",
                             "transfer_account_id": card})
        a = st.account(card)
        limit = a["details"]["credit_limit"]
        self.assertEqual((max(0, limit + a["balance_today"]), max(0, limit + a["balance"])), (400000, 440000))
        inv = st.save_account({"name": "Brokerage", "type": "Investment", "opening_balance": "10000",
                               "opening_date": self.day(-30)})
        # (a value dated ahead, as data from before such values were refused can hold)
        from unittest import mock
        import moneyapp.store as store_mod
        with mock.patch.object(store_mod, "today", lambda: self.t + dt.timedelta(days=10)):
            st.update_value(inv, self.day(10), "12000")
        a = st.account(inv)
        self.assertEqual((a["balance_today"], a["balance"]), (1000000, 1200000))
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "app.js"), encoding="utf-8") as f:
            js = f.read()
        self.assertIn("fmt(Math.max(0, d.credit_limit + nowBal(acc)), true)", js)
        self.assertIn('${esc(tr("Balance now"))}: <b>${fmt(nowBal(acc), true, acc)}</b>', js)

    def test_simple_entry_form_has_its_own_columns(self):
        # 1.0.17 add-on: the Simple entry row gets its own grid (above phone widths); the
        # Everything row's template is unchanged.
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "style.css"), encoding="utf-8") as f:
            css = f.read()
        self.assertIn(".entry .row { display: grid; grid-template-columns: 130px 80px 1.4fr 1.6fr 1fr 110px 110px auto;", css)
        block = css[css.index("@media (min-width: 761px) {\n  .entry.compact .row"):]
        block = block[:block.index("\n}")]
        self.assertIn(".entry.compact .row { grid-template-columns: 130px 1.6fr 1.4fr 110px auto; }", block)
        self.assertIn(".entry.xfer.compact .row { grid-template-columns: 130px 1.5fr 1.5fr 110px auto; }", block)   # (a transfer: From and To)
        self.assertIn("130px 1.5fr 1.5fr 110px 130px auto", block)   # (Amount that arrives, when it shows)


class EntryIntegrityTests(unittest.TestCase):
    """Package A (Mike's rulings, 2026-12-04): value dates, the entry lock, entering an occurrence
    into another account, and deleting an account with transfers."""
    setUp, tearDown, day, cat, acct, bill, history = (OvernightFixTests.setUp, OvernightFixTests.tearDown,
                                                     OvernightFixTests.day, OvernightFixTests.cat, OvernightFixTests.acct,
                                                     OvernightFixTests.bill, OvernightFixTests.history)

    def test_values_are_for_today_or_earlier_and_last_updated_is_the_one_in_effect(self):
        st = self.st
        inv = st.save_account({"name": "Brokerage", "type": "Investment", "opening_balance": "1000",
                               "opening_date": self.day(-60)})
        with self.assertRaises(ApiError) as e:
            st.update_value(inv, self.day(1), "1200")
        self.assertEqual((str(e.exception), e.exception.field), ("A value can only be recorded for today or earlier", "date"))
        st.update_value(inv, self.day(-5), "1100")
        st.update_value(inv, self.day(0), "1100")                       # (no change: no entry, still a value)
        self.assertEqual(st.account(inv)["value_date"], self.day(0))
        st.update_value(inv, self.day(-20), "1050")                     # a backdated correction, recorded later
        self.assertEqual(st.account(inv)["value_date"], self.day(0))
        self.assertEqual(st.account(inv)["details"]["last_value"]["date"], self.day(-20))
        # A value already dated ahead (older data) isn't "in effect" until its date.
        other = st.save_account({"name": "House", "type": "Asset", "opening_balance": "300000", "opening_date": self.day(-60)})
        from unittest import mock
        import moneyapp.store as store_mod
        with mock.patch.object(store_mod, "today", lambda: self.t + dt.timedelta(days=9)):
            st.update_value(other, self.day(9), "310000")
        self.assertIsNone(st.account(other)["value_date"])

    def test_cleared_and_reconciled_entries_are_locked(self):
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        tid = st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": "Store", "amount": "-40"})
        entry = lambda **k: dict({"account_id": chk, "date": self.day(-3), "payee": "Store", "amount": "-40"}, **k)
        st.set_status(tid, "C")
        with self.assertRaises(ApiError) as e:
            st.save_transaction(entry(amount="-45", status="C"), tid)
        self.assertEqual(e.exception.status, 409)
        st.save_transaction(entry(status="R"), tid)                     # C to R: only the status
        with self.assertRaises(ApiError):
            st.delete_transaction(tid)
        st.set_status(tid, "C"); st.set_status(tid, "R")                # back and forth freely
        with self.assertRaises(ApiError) as e:
            st.set_status(tid, "")                                      # Uncleared needs the confirmation
        self.assertIn("already been reconciled", str(e.exception))
        st.set_status(tid, "", confirm=True)
        st.save_transaction(entry(amount="-45"), tid)                   # unlocked now
        self.assertEqual(st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], -4500)
        st.delete_transaction(tid)
        # A transfer: its locked side can't be changed through the other side.
        x = st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Move", "amount": "-100",
                                 "transfer_account_id": sav})
        partner = st.q1("SELECT transfer_id FROM transactions WHERE id=?", (x,))["transfer_id"]
        st.set_status(partner, "R")
        with self.assertRaises(ApiError):
            st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Move", "amount": "-120",
                                 "transfer_account_id": sav}, x)
        with self.assertRaises(ApiError):
            st.delete_transaction(x)
        st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Move", "amount": "-100",
                             "transfer_account_id": sav, "status": "C"}, x)   # its own status only: fine
        # A split payment: one locked line locks it all.
        from moneyapp import paystubs
        r = paystubs.save(st, {"account_id": chk, "date": self.day(-1), "employer": "Acme", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})
        st.set_status(r["ids"][1], "C")
        with self.assertRaises(ApiError):
            st.set_group_date(r["group_id"], self.day(-2))
        with self.assertRaises(ApiError):
            paystubs.delete(st, r["group_id"])
        self.assertEqual(len(st.q("SELECT id FROM transactions WHERE group_id=?", (r["group_id"],))), 2)
        # A card statement whose entry is reconciled isn't silently replaced.
        card = self.acct("Card", "Credit Card", opening="0")
        st.save_transaction({"account_id": card, "date": self.day(-20), "payee": "Shop", "amount": "-300"})
        sid = st.enter_statement(card, self.day(-10), "350")
        st.set_status(sid, "R")
        with self.assertRaises(ApiError) as e:
            st.enter_statement(card, self.day(-10), "360")
        self.assertIn("is reconciled", str(e.exception))
        # A value entry likewise.
        inv = st.save_account({"name": "Brokerage", "type": "Investment", "opening_balance": "1000", "opening_date": self.day(-60)})
        vid = st.update_value(inv, self.day(-3), "1100")["id"]
        st.set_status(vid, "C")
        with self.assertRaises(ApiError):
            st.update_value(inv, self.day(-3), "1150")

    def test_the_lock_through_the_api(self):
        app, base = self._serve()
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        chk = c.call("POST", "/api/accounts", {"name": "Checking", "opening_date": "2019-01-01", "type": "Checking", "opening_balance": "100"}, env=1)["id"]
        tid = c.call("POST", "/api/transactions", {"account_id": chk, "date": self.day(-1), "payee": "Shop",
                                                    "amount": "-10", "status": "C"}, env=1)["id"]
        body = {"account_id": chk, "date": self.day(-1), "payee": "Shop", "amount": "-12", "status": "C"}
        self.assertEqual(c.status("PUT", f"/api/transactions/{tid}", body, env=1), 409)
        c.call("POST", f"/api/transactions/{tid}/status", {"status": "R"}, env=1)
        self.assertEqual(c.status("DELETE", f"/api/transactions/{tid}", env=1), 409)
        self.assertEqual(c.status("POST", f"/api/transactions/{tid}/status", {"status": ""}, env=1), 409)
        c.call("POST", f"/api/transactions/{tid}/status", {"status": "", "confirm": True}, env=1)
        c.call("PUT", f"/api/transactions/{tid}", dict(body, status=""), env=1)
        c.call("DELETE", f"/api/transactions/{tid}", env=1)

    def _serve(self):
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        return MoneyTests._serve(self)

    def test_an_occurrence_can_go_into_another_account(self):
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        due = self.day(3)
        bid = st.save_bill({"kind": "deposit", "payee": "Paycheck", "account_id": chk, "amount": "800", "frequency": "Monthly",
                            "next_date": due, "paycheck": True, "amount_mode": "average",
                            "category_id": self.cat("Wages & Salary : Net Pay")})
        tid = self.system.enter_scheduled(1, bid, {"amount": "750", "take_home": True, "account_id": sav})
        x = st.q1("SELECT account_id, amount FROM transactions WHERE id=?", (tid,))
        self.assertEqual((x["account_id"], x["amount"]), (sav, 75000))
        b = self.bill(bid)
        self.assertEqual(b["account_id"], chk)                          # the default never moves
        self.assertNotEqual(b["next_date"], due)                        # the schedule moved on
        self.assertEqual(b["amount"], 75000)                            # counted in its average
        # Editing that entry (still in Savings) keeps it counted; Looking ahead projects Checking.
        st.save_transaction({"account_id": sav, "date": due, "payee": "Paycheck", "amount": "760",
                             "category_id": self.cat("Wages & Salary : Net Pay")}, tid)
        self.assertEqual([(h["amount"]) for h in self.history(bid)], [76000])
        nxt = [e for e in st.forecast(60)["events"] if e["payee"] == "Paycheck" and not e.get("entered")]
        self.assertTrue(nxt and all(e["account_id"] == chk for e in nxt))
        # Moved on to a third account: it stays entered (amount intact, schedule not rolled back,
        # the item's own account unchanged), and can be edited there and stay counted.
        third = self.acct("Brokerage Cash")
        moved_next = self.bill(bid)["next_date"]
        st.save_transaction({"account_id": third, "date": due, "payee": "Paycheck", "amount": "760",
                             "category_id": self.cat("Wages & Salary : Net Pay")}, tid)
        self.assertEqual([h["amount"] for h in self.history(bid)], [76000])
        self.assertEqual((self.bill(bid)["next_date"], self.bill(bid)["account_id"]), (moved_next, chk))
        st.save_transaction({"account_id": third, "date": due, "payee": "Paycheck", "amount": "770",
                             "category_id": self.cat("Wages & Salary : Net Pay")}, tid)
        self.assertEqual([h["amount"] for h in self.history(bid)], [77000])
        self.assertEqual(self.bill(bid)["amount"], 77000)
        # A paycheck's paystub into Savings this time: the paystub flow, counted as the item's.
        from moneyapp import paystubs
        r = paystubs.save(st, {"account_id": sav, "date": b["next_date"], "employer": "Paycheck", "bill_id": bid, "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})
        self.assertEqual(st.q1("SELECT account_id FROM transactions WHERE id=?", (r["ids"][0],))["account_id"], sav)
        self.assertEqual(len(self.history(bid)), 2)
        self.assertEqual(self.bill(bid)["account_id"], chk)
        # A bill paid from another account this once, likewise.
        bill = st.save_bill({"kind": "bill", "payee": "Water", "account_id": chk, "amount": "30", "frequency": "Monthly",
                             "next_date": due})
        wid = st.enter_bill(bill, {"account_id": sav})
        self.assertEqual(st.q1("SELECT account_id FROM transactions WHERE id=?", (wid,))["account_id"], sav)
        self.assertEqual(self.bill(bill)["account_id"], chk)
        # Moving it keeps it entered; deleting it un-enters it (due again): the two paths apart.
        st.save_transaction({"account_id": third, "date": due, "payee": "Water", "amount": "-30"}, wid)
        self.assertEqual((len(self.history(bill)), self.bill(bill)["next_date"] != due), (1, True))
        st.delete_transaction(wid)
        self.assertEqual((self.history(bill), self.bill(bill)["next_date"], self.bill(bill)["account_id"]), ([], due, chk))

    def test_deleting_an_account_keeps_the_survivors_transfer_legs(self):
        st = self.st
        chk = self.acct("Checking", opening="1000")
        old = self.acct("Old Savings", "Savings", opening="500")
        st.save_transaction({"account_id": chk, "date": self.day(-10), "payee": "To savings", "amount": "-200",
                             "transfer_account_id": old})
        st.save_transaction({"account_id": old, "date": self.day(-5), "payee": "Back", "amount": "-50",
                             "transfer_account_id": chk})
        before = st.account(chk)["balance"]
        st.delete_account(old)
        legs = {t["payee"]: t for t in st.transactions(account_id=chk)}
        self.assertEqual((legs["To savings"]["amount"], legs["To savings"]["date"]), (-20000, self.day(-10)))
        self.assertEqual((legs["Back"]["amount"], legs["Back"]["date"]), (5000, self.day(-5)))
        self.assertEqual(legs["To savings"]["category_label"], "Transfer to Old Savings (deleted)")
        self.assertEqual(legs["Back"]["category_label"], "Transfer from Old Savings (deleted)")
        self.assertEqual(st.account(chk)["balance"], before)
        self.assertIsNone(legs["Back"]["transfer_id"])
        # Edited, it's an ordinary entry (and keeps where it came from).
        st.save_transaction({"account_id": chk, "date": self.day(-5), "payee": "Back", "amount": "60"}, legs["Back"]["id"])
        t = next(x for x in st.transactions(account_id=chk) if x["payee"] == "Back")
        self.assertEqual((t["amount"], t["category_label"]), (6000, "Transfer from Old Savings (deleted)"))


class RegisterFilterTests(unittest.TestCase):
    """Package B (Mike's design): the register's column filters and one-click clearing."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)

    def rows(self):
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "1000", "opening_date": "2025-01-01"})
        self.chk = chk
        add = lambda d, payee, amt, **k: st.save_transaction(dict({"account_id": chk, "date": d, "payee": payee, "amount": amt}, **k))
        self.ids = {
            "pay50": add("2026-03-05", "Corner Cafe", "-50"),
            "dep50": add("2026-03-20", "Refund Shop", "50", memo="returned shoes"),
            "big": add("2026-03-31", "Landlord", "-1200"),
            "apr": add("2026-04-01", "Grocer", "-75.25", status="C"),
            "dec": add("2025-12-31", "Year end", "-10"),
            "jan": add("2026-01-01", "New year", "-20", status="R"),
        }
        return st.transactions(account_id=chk)

    def names(self, rows):
        inv = {v: k for k, v in self.ids.items()}
        return sorted(inv[r["id"]] for r in rows if r["id"] in inv)

    def test_amount_is_absolute_with_in_and_out(self):
        from moneyapp.store import filter_register
        rows = self.rows()
        f = lambda **a: self.names(filter_register(rows, {"amount": a}))
        self.assertEqual(f(**{"from": "50", "to": "50"}), ["dep50", "pay50"])           # both directions
        self.assertEqual(f(equals="50"), ["dep50", "pay50"])
        self.assertEqual(f(equals="50", **{"in": True}), ["dep50"])
        self.assertEqual(f(equals="50", out=True), ["pay50"])
        self.assertEqual(f(equals="50", **{"in": True}, out=True), ["dep50", "pay50"])    # both ticked: all
        self.assertEqual(f(equals="50", **{"in": False}, out=False), ["dep50", "pay50"])  # neither: all
        self.assertEqual(f(**{"from": "75.25"}), ["apr", "big"])                           # From alone: at least
        self.assertEqual(f(to="20"), ["dec", "jan"])                                        # To alone: at most
        self.assertEqual(f(**{"from": "100", "to": "50"}), [])                              # reversed: nothing
        self.assertEqual(f(equals="1200", **{"from": "1", "to": "2"}), ["big"])            # Equals wins

    def test_dates_range_equals_and_presets(self):
        from moneyapp.store import date_filter_bounds, filter_register
        rows = self.rows()
        f = lambda **d: self.names(filter_register(rows, {"date": d}))
        self.assertEqual(f(**{"from": "2026-03-20", "to": "2026-03-31"}), ["big", "dep50"])   # bounds included
        self.assertEqual(f(**{"from": "2026-03-31"}), ["apr", "big"])
        self.assertEqual(f(to="2026-01-01"), ["dec", "jan"])
        self.assertEqual(f(**{"from": "2025-12-31", "to": "2026-01-01"}), ["dec", "jan"])     # across a year
        self.assertEqual(f(**{"from": "2026-04-01", "to": "2026-03-01"}), [])                 # reversed: nothing
        self.assertEqual(f(**{"from": "2026-03-20", "to": "2026-03-20"}), ["dep50"])         # one day: a one-day range
        self.assertEqual(f(month="3", year="2026"), ["big", "dep50", "pay50"])               # the whole month
        self.assertEqual(f(month="2", year="2026"), [])
        self.assertEqual(f(day="2026-03-20"), ["apr", "big", "dec", "dep50", "jan", "pay50"])  # no day mode any more
        t = dt.date(2026, 3, 31)
        self.assertEqual(date_filter_bounds({"preset": "last7"}, t), ("2026-03-25", "2026-03-31"))
        self.assertEqual(date_filter_bounds({"preset": "last30"}, t), ("2026-03-02", "2026-03-31"))
        self.assertEqual(date_filter_bounds({"preset": "this_month"}, t), ("2026-03-01", "2026-03-31"))
        self.assertEqual(date_filter_bounds({"preset": "last_month"}, t), ("2026-02-01", "2026-02-28"))
        self.assertEqual(date_filter_bounds({"preset": "last_month"}, dt.date(2026, 1, 15)), ("2025-12-01", "2025-12-31"))
        # Rolling presets end today, recomputed each day (not frozen when they were set).
        self.assertEqual(date_filter_bounds({"preset": "last7"}, dt.date(2026, 4, 2)), ("2026-03-27", "2026-04-02"))
        self.assertEqual(self.names(filter_register(rows, {"date": {"preset": "last7"}}, t)), ["big"])

    def test_checklists_or_within_and_across_columns(self):
        from moneyapp.store import filter_register, register_filters_active
        rows = self.rows()
        g = lambda f: self.names(filter_register(rows, f))
        self.assertEqual(g({"payee": ["Corner Cafe"]}), ["pay50"])
        self.assertEqual(g({"payee": ["Corner Cafe", "Landlord"]}), ["big", "pay50"])          # OR within a column
        self.assertEqual(g({"payee": ["Corner Cafe", "Landlord"], "amount": {"equals": "50"}}), ["pay50"])   # AND across
        self.assertEqual(g({"payee": ["Corner Cafe", "Refund Shop"], "memo": ["returned shoes"]}), ["dep50"])
        self.assertEqual(g({"memo": ["returned shoes"]}), ["dep50"])
        self.assertEqual(g({"payee": ["corner cafe"]}), [])                                    # ticked values, exactly
        self.assertEqual(g({"status": ["C"]}), ["apr"])
        self.assertEqual(g({"status": ["C", "R"]}), ["apr", "jan"])                            # OR
        self.assertEqual(g({"status": ["U"]}), ["big", "dec", "dep50", "pay50"])
        self.assertEqual(g({"payee": ["Corner Cafe", "Landlord", "Grocer"], "date": {"month": "3", "year": "2026"},
                            "amount": {"out": True}}), ["big", "pay50"])
        # Checklists only: a "contains" text is refused, never stored or matched.
        for k in ("payee", "category", "memo", "status"):
            with self.assertRaises(ApiError):
                filter_register(rows, {k: "cafe"})
        self.assertFalse(register_filters_active({"payee": "cafe"}))
        self.assertFalse(register_filters_active({}))
        self.assertFalse(register_filters_active({"payee": [], "status": [""]}))
        self.assertTrue(register_filters_active({"payee": ["Grocer"]}))
        self.assertFalse(register_filters_active({"date": {"from": "", "to": ""}, "amount": {"in": True, "out": True}}))
        self.assertTrue(register_filters_active({"amount": {"in": True}}))
        self.assertTrue(register_filters_active({"date": {"preset": "last30"}}))

    def test_the_text_panels_values_last_90_days_and_everything(self):
        from moneyapp.store import register_values
        st = self.st
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "1000", "opening_date": "2025-01-01"})
        today = dt.date(2026, 6, 30)
        for d, payee, memo in (("2026-06-30", "Costco", "bulk"), ("2026-04-02", "truist", ""), ("2026-04-01", "Old Shop", "x"),
                               ("2025-01-05", "Ancient", ""), ("2026-05-01", "Costco", "")):
            st.save_transaction({"account_id": chk, "date": d, "payee": payee, "amount": "-5", "memo": memo})
        v = register_values(st.transactions(account_id=chk), today)
        self.assertEqual(v["payee"]["recent"], ["Costco", "truist"])                           # 90 days: Apr 2 on
        self.assertEqual(v["payee"]["all"], ["Ancient", "Costco", "Old Shop", "truist"])        # A to Z, any case
        self.assertEqual(v["memo"]["recent"], ["bulk"])                                        # blanks left out
        self.assertIn("category", v)

    def test_filters_through_the_api(self):
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        app, base = MoneyTests._serve(self)
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        self.rows()
        fl = urllib.parse.quote(json.dumps({"amount": {"equals": "50"}, "payee": ["Corner Cafe", "Grocer"]}))
        got = c.call("GET", f"/api/transactions?account={self.chk}&filters={fl}", env=1)
        self.assertEqual([r["payee"] for r in got], ["Corner Cafe"])
        self.assertIsNone(got[0]["running_balance"])
        got = c.call("GET", f"/api/transactions?account={self.chk}&q=shop&filters={fl}", env=1)   # and the search
        self.assertEqual(got, [])
        bad = urllib.parse.quote(json.dumps({"payee": "cafe"}))
        self.assertEqual(c.status("GET", f"/api/transactions?account={self.chk}&filters={bad}", env=1), 400)   # no "contains"
        v = c.call("GET", f"/api/transactions/values?account={self.chk}", env=1)
        self.assertEqual(v["payee"]["all"], sorted(["Corner Cafe", "Grocer", "Landlord", "New year", "Refund Shop", "Year end"]))
        self.assertIn("returned shoes", v["memo"]["all"])

    def test_clear_button_and_the_screen_rule(self):
        js = self.app_js()
        # The clear symbol (no word "Clear"): left of every search box that filters a list, shown only
        # while something filters, clearing the search and every filter at once; Esc does the same.
        self.assertIn('>${CLEAR_FILTER_ICON}</button>', js)
        self.assertNotIn('" hidden"}>Clear</button>', js)
        self.assertIn('${clearFiltersButton("regClear", !!search || filtering)}<input id="search"', js)
        for btn, box in (("f_clear", 'id="f_q"'), ("bclear", 'id="bq"'), ("hClear", 'id="hQ"'), ("helpClear", 'id="helpQ"')):
            i = js.index(f'clearFiltersButton("{btn}"')
            self.assertLess(i, js.index(box, i - 400 if i > 400 else 0))
            self.assertLess(js.index(box, i) - i, 200)                                   # right before its box
        self.assertIn('const clearAll = async () => { if (!await entryLeave()) return; closeFilterPanel(); REG_FILTERS[id] = {}; renderAccounts(id, { q: "" }); };', js)
        self.assertIn('if (e.key === "Escape" && isActive())', js)
        for box in ('wireClearFilters(q("#bq")', 'wireClearFilters(q("#f_q")', 'wireClearFilters(q("#hQ")', 'wireClearFilters(q("#helpQ")'):
            self.assertIn(box, js)
        # The modal filter form is gone: panels under the funnels instead.
        self.assertNotIn("colFilterDialog", js)
        self.assertIn('openFilterPanel(key, { f: filt, account: id, anchor', js)
        # The screen's "anything filtering?" agrees with the server's (when Node is here to run it).
        from moneyapp.store import register_filters_active
        cases = [{}, {"payee": []}, {"memo": ["x"]}, {"status": ["U"]}, {"status": [""]}, {"date": {"from": "", "to": ""}},
                 {"date": {"preset": "last7"}}, {"date": {"month": "3", "year": "2026"}}, {"amount": {"in": True, "out": True}},
                 {"amount": {"out": True}}, {"amount": {"equals": "5"}}, {"payee": "cafe"}]
        self.assertEqual(self.panel_js(js, f"{json.dumps(cases)}.map(regFiltersActive)"),
                         [register_filters_active(c) for c in cases])

    def panel_js(self, js, expr):
        """Runs the screen's filter rules (the part of app.js from `const filled` to the labels)
        in Node and returns what `expr` gives."""
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        start = js.index("const filled = v =>")
        end = js.index("// What a date filter picked")
        script = js[start:end] + f"\nconsole.log(JSON.stringify({expr}));"
        out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def app_js(self):
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "app.js"), encoding="utf-8") as f:
            return f.read()

    def test_the_text_panel(self):
        js = self.app_js()
        vals = {"recent": ["Costco", "Truist"], "all": ["Ancient Costco", "costco outlet", "Costco", "Old Shop", "Truist"]}
        v = json.dumps(vals)
        # Opening: the last 90 days' values; typing widens to the whole register (any case).
        self.assertEqual(self.panel_js(js, f"textPanelList({v}, [], '')"),
                         {"pinned": [], "shown": ["Costco", "Truist"], "found": ["Costco", "Truist"]})
        self.assertEqual(self.panel_js(js, f"textPanelList({v}, [], 'COSTCO').found"), ["Ancient Costco", "costco outlet", "Costco"])
        self.assertEqual(self.panel_js(js, f"textPanelList({v}, [], 'shop').found"), ["Old Shop"])     # beyond 90 days
        # Ticked values stay pinned on top, even when the finder hides them; typing never unticks.
        self.assertEqual(self.panel_js(js, f"textPanelList({v}, ['Truist', 'Old Shop'], 'cos')"),
                         {"pinned": ["Old Shop", "Truist"], "shown": ["Ancient Costco", "costco outlet", "Costco"],
                          "found": ["Ancient Costco", "costco outlet", "Costco"]})
        # Enter ticks everything shown (keeping what was ticked).
        self.assertEqual(self.panel_js(js, f"textPanelEnter({v}, ['Truist'], 'costco')"),
                         ["Truist", "Ancient Costco", "costco outlet", "Costco"])
        self.assertEqual(self.panel_js(js, f"textPanelEnter({v}, [], '')"), ["Costco", "Truist"])
        self.assertEqual(self.panel_js(js, "textPanelToggle(['A', 'B'], 'A', false)"), ["B"])
        self.assertEqual(self.panel_js(js, "textPanelToggle(['A'], 'B', true)"), ["A", "B"])
        # Checklist only: the panel stores a list of values, never a "contains" text.
        self.assertIn("f[key] = next", js)
        self.assertNotIn("contains</label>", js)

    def test_the_date_and_amount_panels_last_touch_wins(self):
        js = self.app_js()
        year = str(dt.date.today().year)
        got = self.panel_js(js, "[datePanelChoice('preset', {preset: 'last30'}), datePanelChoice('any', {}),"
                                "datePanelChoice('month', {month: '3', year: '2026'}), datePanelChoice('month', {month: '3', year: ''}),"
                                "datePanelChoice('month', {month: '', year: '2026'}), datePanelChoice('range', {from: '2026-03-20', to: '2026-03-20'})]")
        self.assertEqual(got, [{"preset": "last30"}, {}, {"month": "3", "year": "2026"}, {"month": "3", "year": year},
                               None, {"from": "2026-03-20", "to": "2026-03-20"}])
        # Exactly one choice is ever the filter: each result has one kind only.
        for g in got:
            if g:
                self.assertEqual(len({"preset", "month", "from"} & set(g)), 1)
        # The one-day range is a single day, the month row the whole month (the server's rules).
        from moneyapp.store import date_filter_bounds
        self.assertEqual(date_filter_bounds(got[5]), ("2026-03-20", "2026-03-20"))
        self.assertEqual(date_filter_bounds(got[2]), ("2026-03-01", "2026-03-31"))
        # Amount: Equals or the range, whichever was touched last; In/Out ride with either.
        got = self.panel_js(js, "[amountPanelChoice({from: '10', to: '20'}, 'equals', {equals: '50'}),"
                                "amountPanelChoice({equals: '50', out: true}, 'range', {from: '10', to: '20'}),"
                                "amountPanelChoice({equals: '50'}, 'dir', {in: true, out: false}),"
                                "amountPanelChoice({from: '10', to: '', in: true}, 'dir', {in: false, out: true}),"
                                "amountPanelChoice({equals: '50', in: true}, 'equals', {equals: ''})]")
        self.assertEqual(got, [{"equals": "50", "in": False, "out": False}, {"from": "10", "to": "20", "in": False, "out": True},
                               {"equals": "50", "in": True, "out": False}, {"from": "10", "to": "", "in": False, "out": True},
                               {"in": True, "out": False}])


class RegisterStylingTests(unittest.TestCase):
    """Package C (Mike's design): the register's three layers, one signed Amount column, and Enter
    closing a filter panel."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)
    app_js = RegisterFilterTests.app_js

    def style_js(self, expr):
        """Runs the register styling rules of app.js in Node (with a plain money format) and
        returns what `expr` gives."""
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        js = self.app_js()
        part = js[js.index("// ---------- register styling"):js.index("// ---------- end of register styling")]
        script = ('const fmt = (c, plain) => "$" + (Math.abs(c) / 100).toFixed(2);\n' + part
                  + f"\nconsole.log(JSON.stringify({expr}));")
        out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_signed_amounts_follow_the_viewed_account(self):
        st = self.st
        chk, card = self.acct("Checking"), self.acct("Card", "Credit Card", "0")
        st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": "Employer", "amount": "800"})   # a deposit
        st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Grocer", "amount": "-45.10"})  # a payment
        st.save_transaction({"account_id": chk, "date": self.day(-1), "payee": "Pay card", "amount": "-120",
                             "transfer_account_id": card})
        amt = lambda acc, payee: next(t["amount"] for t in st.transactions(account_id=acc) if t["payee"] == payee)
        got = self.style_js(f"[signedAmount({amt(chk, 'Employer')}), signedAmount({amt(chk, 'Grocer')}),"
                            f"signedAmount({amt(chk, 'Pay card')}), signedAmount({amt(card, 'Pay card')})]")
        self.assertEqual(got[0], '<span class="sgn in">+</span>$800.00')
        self.assertEqual(got[1], '<span class="sgn out">-</span>$45.10')
        # A transfer: money leaving Checking (orange, -), arriving on the card (blue, +).
        self.assertEqual((got[2], got[3]), ('<span class="sgn out">-</span>$120.00', '<span class="sgn in">+</span>$120.00'))
        # The sign carries the direction hue; the digits carry none (no class, no underline).
        for g in got:
            self.assertEqual(g.count("class="), 1)
            self.assertNotIn("<u>", g)

    def test_the_three_layers(self):
        # Future rows: the future bar, whatever their direction; otherwise the direction.
        self.assertEqual(self.style_js("[regAccent(-500, '2099-01-01', '2026-12-06'), regAccent(500, '2099-01-01', '2026-12-06'),"
                                       "regAccent(-500, '2026-12-06', '2026-12-06'), regAccent(500, '2026-01-01', '2026-12-06')]"),
                         ["future", "future", "out", "in"])
        # Banding counts entries: a split payment's lines share one shade.
        rows = [{"id": 1}, {"id": 2, "group_id": 7}, {"id": 3, "group_id": 7}, {"id": 4}, {"id": 5, "group_id": 9},
                {"id": 6, "group_id": 9}, {"id": 7, "date": "2099-01-01"}]
        self.assertEqual(self.style_js(f"regLineBands({json.dumps(rows)})"), [0, 1, 1, 0, 1, 1, 0])
        js = self.app_js()
        self.assertIn('const look = (i, cents, date) => `${i % 2 ? " band" : ""}${date > today ? " future" : ""} acc-${regAccent(cents, date, today)}`;', js)
        # One Amount column: no Payment or Deposit column left in either register.
        head = js[js.index("function registerHead("):js.index("// ---------- the filter panel")]
        self.assertIn('th("amount", "Amount", "num")', head)
        self.assertNotIn("Payment", head)
        self.assertNotIn("Deposit", head)
        self.assertNotIn('<th class="num">Deposit</th>', js)
        rows_fn = js[js.index("function registerRows("):js.index("function payPills(")]
        self.assertEqual(rows_fn.count("signedAmount("), 3)
        # The colors: Bills & Deposits' money in and money out, yellow for the future; never pink.
        css = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static", "style.css"),
                   encoding="utf-8").read()
        for rule in ("#reg tr.acc-in { --acc: var(--in-line); }", "#reg tr.acc-out { --acc: var(--out-line); }",
                     "#reg tr.acc-future { --acc: var(--amber); }", "#reg .sgn.in { color: var(--in-line); }",
                     "#reg .sgn.out { color: var(--out-line); }", "td:last-child { box-shadow: inset -4px 0 0 var(--acc); }"):
            self.assertIn(rule, css)
        self.assertFalse([l for l in css.splitlines() if l.startswith("#reg") and "--move" in l])
        for theme in ("dark", "contrast", "cb-light", "cb-dark"):
            self.assertRegex(css, r':root\[data-theme="%s"\] \{ --band: [^;]+; --future-ov: ' % theme)

    def test_no_setting_for_the_accents(self):
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        app, base = MoneyTests._serve(self)
        c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        keys = set(c.call("GET", "/api/settings"))
        self.assertFalse({k for k in keys if re.search(r"band|zebra|stripe|direction|edge|bar", k)}, keys)
        self.assertNotIn("regAccents", self.app_js())

    def test_enter_applies_and_closes_the_panel(self):
        js = self.app_js()
        # Text panels: Enter ticks everything shown (that is the filter) and closes the panel.
        self.assertIn("const next = textPanelEnter(P.values, ticked(f[key]), P.find);\n"
                      "      if (next.length === ticked(f[key]).length) { closeFilterPanel(); return; }\n"
                      "      applyFilterPanel(() => { f[key] = next; }, false, true);", js)
        self.assertIn("  if (close && FPANEL === P) closeFilterPanel();\n  try { await P.apply(); }", js)
        vals = {"recent": [], "all": ["Payroll", "PayPal", "Grocer"]}
        got = RegisterFilterTests.panel_js(self, js, f"textPanelEnter({json.dumps(vals)}, [], 'Pay')")
        self.assertEqual(got, ["Payroll", "PayPal"])                      # the register filter: what was showing
        # Date and Amount: Enter applies and closes the same way; mouse and tap leave it open.
        self.assertIn("set(x.dataset.dm ? month() : range(), true);", js)
        self.assertIn('x.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); commit(x, true); } };', js)
        self.assertIn("x.onchange = () => { if (FPANEL && FPANEL.el === el) commit(x); };", js)


class RegisterActionTests(unittest.TestCase):
    """Package D (Mike's design): mass edit, per-tab Undo, Move, Duplicate and Make Recurring,
    all under the entry lock."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)

    def serve(self):
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        app, base = MoneyTests._serve(self)
        self.c = Client(base)
        self.c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        return app

    def req(self, method, path, body=None):
        """One call as the signed-in person: (answer, the undoable action's id or None)."""
        with self.c.opener.open(self.c._req(method, path, body, 1)) as r:
            return json.loads(r.read()), r.headers.get("X-MoneyThistle-Op")

    def add(self, acc, payee, amount, **k):
        return self.req("POST", "/api/transactions", dict({"account_id": acc, "date": self.day(-5), "payee": payee,
                                                           "amount": amount}, **k))[0]["id"]

    def row(self, tid):
        return self.st.q1("SELECT * FROM transactions WHERE id=?", (tid,))

    def check(self, *ops):
        return self.req("POST", "/api/history/undo/check", {"ops": list(ops)})[0]

    def test_mass_edit_counts_skips_and_the_kind_rule(self):
        self.serve()
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        groc = self.cat("Groceries")
        pay = self.add(chk, "Grocer", "-40")
        dep = self.add(chk, "Refund", "25")
        locked = self.add(chk, "Old shop", "-10", status="R")
        xfer = self.add(chk, "To savings", "-100", transfer_account_id=sav)
        pc = self.add(chk, "Employer", "900")
        st.db.execute("UPDATE transactions SET paycheck=1 WHERE id=?", (pc,))
        st.db.commit()
        from moneyapp import paystubs
        split = paystubs.save(st, {"account_id": chk, "date": self.day(-4), "employer": "Work", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})["ids"]
        ids = [pay, dep, locked, xfer, pc, split[0]]
        plan = self.req("POST", "/api/transactions/bulk", {"ids": ids, "changes": {"category_id": groc}})[0]
        self.assertEqual(plan["changed"], 1)
        self.assertEqual(plan["skipped"], {"kind": 1, "locked": 1, "transfer": 1, "paycheck": 1, "split": 1})
        self.assertEqual(plan["total"], -4000)
        self.assertIsNone(self.row(pay)["category_id"])                    # (only counted, not applied)
        done, op = self.req("POST", "/api/transactions/bulk", {"ids": ids, "changes": {"category_id": groc}, "apply": True})
        self.assertTrue(op)
        self.assertEqual(self.row(pay)["category_id"], groc)
        self.assertNotEqual(self.row(dep)["category_id"], groc)            # a deposit takes no spending category
        self.assertEqual(self.row(locked)["category_id"], None)            # the lock holds
        # Memo and Num: never on a locked entry; Amount, Date, Payee and Account are never in bulk.
        res = self.req("POST", "/api/transactions/bulk", {"ids": [pay, locked], "changes": {"memo": "weekly"},
                                                          "apply": True})[0]
        self.assertEqual((res["changed"], res["skipped"]), (1, {"locked": 1}))
        self.assertEqual((self.row(pay)["memo"], self.row(locked)["memo"]), ("weekly", ""))
        for bad in ({"amount": "5"}, {"date": self.day(0)}, {"payee": "x"}, {"account_id": sav}, {"delete": True},
                    {"status": ""}, {"status": "U"}):
            self.assertIn(self.c.status("POST", "/api/transactions/bulk", {"ids": [pay], "changes": bad, "apply": True}, env=1),
                          (400, 409))
        self.assertEqual(self.row(pay)["status"], "")
        # Status: Cleared or Reconciled in bulk, locked ones included (moving between C and R is exempt).
        res, sop = self.req("POST", "/api/transactions/bulk", {"ids": [pay, dep, locked], "changes": {"status": "C"},
                                                               "apply": True})
        self.assertEqual([self.row(i)["status"] for i in (pay, dep, locked)], ["C", "C", "C"])
        # Undoing that bulk status step restores each entry's status at once (Uncleared included).
        self.assertEqual(self.check(sop)[sop]["state"], "ok")
        self.req("POST", "/api/history/undo", {"op": sop})
        self.assertEqual([self.row(i)["status"] for i in (pay, dep, locked)], ["", "", "R"])

    def test_undo_validity_suspends_and_revives(self):
        self.serve()
        chk = self.acct("Checking")
        tid = self.add(chk, "Market", "-42.10")
        body = {"account_id": chk, "date": self.day(-5), "payee": "Market", "amount": "-45.10"}
        _, edit = self.req("PUT", f"/api/transactions/{tid}", body)
        self.assertEqual(self.check(edit)[edit], {"state": "ok", "reason": ""})
        # Changed since (another field than the one it restores doesn't matter; the amount does).
        _, memo = self.req("PUT", f"/api/transactions/{tid}", dict(body, memo="later"))
        self.assertEqual(self.check(edit)[edit]["state"], "ok")              # field level: memo isn't its field
        _, amt = self.req("PUT", f"/api/transactions/{tid}", dict(body, amount="-50", memo="later"))
        self.assertEqual(self.check(edit)[edit], {"state": "suspended", "reason": "changed in a register"})
        self.req("POST", "/api/history/undo", {"op": amt})                    # the intervening change undone
        self.assertEqual(self.check(edit)[edit]["state"], "ok")              # available again on its own
        # The lock binds undo: a since-cleared entry suspends the step, Uncleared revives it.
        _, clr = self.req("POST", f"/api/transactions/{tid}/status", {"status": "C"})
        self.assertEqual(self.check(edit)[edit], {"state": "suspended", "reason": "entry is locked"})
        self.assertEqual(self.c.status("POST", "/api/history/undo", {"op": edit}), 400)
        # Undoing the Mark Cleared itself steps it back to Uncleared (the named undo is the confirmation).
        self.assertEqual(self.check(clr)[clr]["state"], "ok")
        self.req("POST", "/api/history/undo", {"op": clr})
        self.assertEqual(self.row(tid)["status"], "")
        self.req("POST", "/api/history/undo", {"op": edit})
        self.assertEqual((self.row(tid)["amount"], self.row(tid)["memo"]), (-4210, "later"))   # memo kept
        # A deletion comes back with its number.
        _, dele = self.req("DELETE", f"/api/transactions/{tid}")
        self.req("POST", "/api/history/undo", {"op": dele})
        self.assertEqual(self.row(tid)["payee"], "Market")
        # Deleting the account purges every step touching it.
        other = self.acct("Old")
        x = self.add(other, "Gone", "-5")
        _, gone = self.req("PUT", f"/api/transactions/{x}", {"account_id": other, "date": self.day(-5), "payee": "Gone",
                                                             "amount": "-6"})
        self.st.delete_account(other)
        self.assertEqual(self.check(gone)[gone]["state"], "gone")

    def test_make_recurring_and_a_bill_edited_later(self):
        self.serve()
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        tid = self.add(chk, "Internet", "-59.99", category_id=self.cat("Bills : Online/Internet Service"), memo="fiber")
        p = self.req("GET", f"/api/transactions/{tid}/recurring?frequency=Monthly")[0]
        d = dt.date.fromisoformat(self.day(-5))
        self.assertEqual((p["kind"], p["payee"], p["amount"], p["account_id"], p["memo"]), ("bill", "Internet", 5999, chk, "fiber"))
        self.assertEqual(p["category_id"], self.cat("Bills : Online/Internet Service"))
        self.assertEqual(p["next_date"], add_months(d, 1).isoformat())       # the entry is the latest occurrence
        self.assertEqual(self.req("GET", f"/api/transactions/{tid}/recurring?frequency=Weekly")[0]["next_date"],
                         (d + dt.timedelta(weeks=1)).isoformat())
        dep = self.add(chk, "Payroll", "800")
        self.assertEqual(self.req("GET", f"/api/transactions/{dep}/recurring")[0]["kind"], "deposit")
        xfer = self.add(sav, "From checking", "100", transfer_account_id=chk)
        q = self.req("GET", f"/api/transactions/{xfer}/recurring")[0]
        self.assertEqual((q["kind"], q["account_id"], q["to_account_id"]), ("transfer", chk, sav))
        # A split payment: its total, under its biggest part's category.
        from moneyapp import paystubs
        g = paystubs.save(self.st, {"account_id": chk, "date": self.day(-4), "employer": "Work", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})["ids"]
        s = self.req("GET", f"/api/transactions/{g[0]}/recurring")[0]
        self.assertEqual((s["amount"], s["category_id"], s["kind"]), (80000, self.cat("Wages & Salary : Gross Pay"), "deposit"))
        # Saved from the Bills & Deposits card: the card's account is the item's own; the entry is untouched.
        bill, op = self.req("POST", "/api/bills", {k: p[k] for k in ("kind", "payee", "account_id", "category_id",
                                                                     "frequency", "next_date", "memo")} | {"amount": "59.99"})
        self.assertEqual(self.bill(bill["id"])["account_id"], chk)
        self.assertEqual(self.row(tid)["amount"], -5999)
        self.assertEqual(self.history(bill["id"]), [])                       # not linked back to the entry
        # Edited in Bills & Deposits since: the step suspends, saying where.
        b = dict(self.bill(bill["id"]), amount="65")
        self.req("PUT", f"/api/bills/{bill['id']}", b)
        self.assertEqual(self.check(op)[op], {"state": "suspended", "reason": "changed in Bills & Deposits"})

    def test_move_duplicate_and_delete_under_the_lock(self):
        self.serve()
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        eur = st.save_account({"name": "Euro", "type": "Checking", "currency": "EUR", "opening_date": self.day(-60)})
        tid = self.add(chk, "Shop", "-20")
        res, op = self.req("POST", f"/api/transactions/{tid}/account", {"account_id": sav})
        self.assertEqual((self.row(tid)["account_id"], res["from"], res["to"]), (sav, "Checking", "Savings"))
        self.req("POST", "/api/history/undo", {"op": op})                     # Undo covers the move
        self.assertEqual(self.row(tid)["account_id"], chk)
        self.assertEqual(self.c.status("POST", f"/api/transactions/{tid}/account", {"account_id": eur}, env=1), 400)
        xfer = self.add(chk, "To savings", "-5", transfer_account_id=sav)
        self.assertEqual(self.c.status("POST", f"/api/transactions/{xfer}/account", {"account_id": eur}, env=1), 400)
        st.set_status(tid, "C")
        self.assertEqual(self.c.status("POST", f"/api/transactions/{tid}/account", {"account_id": sav}, env=1), 409)
        self.assertEqual(self.c.status("DELETE", f"/api/transactions/{tid}", env=1), 409)   # Delete refused locked
        # Duplicate of a locked entry: a new Uncleared one dated today; the source untouched.
        new = self.req("POST", f"/api/transactions/{tid}/duplicate")[0]["id"]
        self.assertEqual((self.row(new)["status"], self.row(new)["date"], self.row(new)["amount"]), ("", self.day(0), -2000))
        self.assertEqual((self.row(tid)["status"], self.row(tid)["date"]), ("C", self.day(-5)))
        # An entered occurrence moved to another account stays entered (not offered again, never overdue).
        due = self.day(-1)
        bid = st.save_bill({"kind": "bill", "payee": "Water", "account_id": chk, "amount": "30", "frequency": "Monthly",
                            "next_date": due})
        wid = st.enter_bill(bid, {})
        nxt = self.bill(bid)["next_date"]
        self.req("POST", f"/api/transactions/{wid}/account", {"account_id": sav})
        self.assertEqual((self.row(wid)["account_id"], len(self.history(bid)), self.bill(bid)["next_date"]), (sav, 1, nxt))
        self.assertEqual(self.bill(bid)["account_id"], chk)
        self.assertGreater(nxt, self.day(0))                                  # not due, not overdue
        self.assertEqual(self.req("GET", f"/api/transactions?account={sav}")[0][0]["sched_bill_id"], bid)


class DeletionUndoAndCopyTests(unittest.TestCase):
    """Package D fixes (Nova's audit): undoing a deletion brings the whole entry back (its schedule
    link, a paystub's record), and Duplicate works for split payments and paystubs."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req, row = RegisterActionTests.serve, RegisterActionTests.req, RegisterActionTests.row

    def due_items(self):
        return [b for b in self.st.bills() if b["next_date"] <= self.day(0)]

    def test_undoing_the_deletion_of_an_entered_occurrence_restores_its_link(self):
        self.serve()
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        due = self.day(-3)   # (past due when not entered)
        bid = st.save_bill({"kind": "bill", "payee": "Water", "account_id": chk, "amount": "30", "frequency": "Monthly",
                            "next_date": due})
        wid = self.req("POST", f"/api/bills/{bid}/enter", {})[0]
        wid = wid.get("id") or wid.get("transaction_id") if isinstance(wid, dict) else wid
        if not isinstance(wid, int):
            wid = st.q1("SELECT transaction_id FROM bill_history WHERE bill_id=?", (bid,))["transaction_id"]
        entered_next = self.bill(bid)["next_date"]
        for moved in (False, True):
            if moved:   # the same for an occurrence moved to another account first
                self.req("POST", f"/api/transactions/{wid}/account", {"account_id": sav})
            acct = self.row(wid)["account_id"]
            _, op = self.req("DELETE", f"/api/transactions/{wid}")
            self.assertEqual(self.bill(bid)["next_date"], due)                  # deleting it: due again
            self.req("POST", "/api/history/undo", {"op": op})
            self.assertEqual(self.row(wid)["account_id"], acct)                # back where it was deleted from
            h = st.q("SELECT transaction_id, occurrence, account_id FROM bill_history WHERE bill_id=?", (bid,))
            self.assertEqual([(x["transaction_id"], x["occurrence"], x["account_id"]) for x in h], [(wid, due, acct)])
            self.assertEqual(len(self.history(bid)), 1)                         # the item's history shows it
            self.assertEqual(self.bill(bid)["next_date"], entered_next)        # the schedule where it was
            self.assertNotIn(bid, [b["id"] for b in self.due_items()])          # not offered again, not overdue
            got = self.req("GET", f"/api/transactions?account={acct}")[0]
            self.assertEqual(next(r for r in got if r["id"] == wid)["sched_bill_id"], bid)

    def test_undoing_a_paystub_deletion_restores_the_paystub(self):
        self.serve()
        chk = self.acct("Checking")
        res = self.req("POST", "/api/paystubs", {"account_id": chk, "date": self.day(-4), "employer": "Work", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]})[0]
        gid = res["group_id"]
        before = self.req("GET", f"/api/paystubs/{gid}")[0]
        _, op = self.req("DELETE", f"/api/transactions/group/{gid}")
        self.assertEqual(self.c.status("GET", f"/api/paystubs/{gid}", env=1), 404)
        self.req("POST", "/api/history/undo", {"op": op})
        after = self.req("GET", f"/api/paystubs/{gid}")[0]                     # the endpoint answers again
        self.assertEqual({k: after[k] for k in ("employer", "gross", "net", "lines")},
                         {k: before[k] for k in ("employer", "gross", "net", "lines")})
        rows = [r for r in self.req("GET", f"/api/transactions?account={chk}")[0] if r["group_id"] == gid]
        self.assertTrue(rows and all(r["paystub"] for r in rows))              # shown as a paystub, not a "Split"
        # The same through the paystub's own Delete.
        _, op = self.req("DELETE", f"/api/paystubs/{gid}")
        self.req("POST", "/api/history/undo", {"op": op})
        self.assertEqual(self.req("GET", f"/api/paystubs/{gid}")[0]["gross"], before["gross"])

    def test_duplicate_a_split_payment_and_a_paystub_from_an_older_one(self):
        self.serve()
        st = self.st
        chk, loan = self.acct("Checking"), self.acct("Car Loan", "Loan", "-5000")
        groc, fun = self.cat("Groceries"), self.cat("Dining Out")
        old = self.req("POST", "/api/transactions/split", {"account_id": chk, "date": self.day(-20), "payee": "Market", "lines": [
            {"amount": "-30", "memo": "Food", "category_id": groc}, {"amount": "-12.50", "memo": "Lunch", "category_id": fun},
            {"amount": "-100", "memo": "Principal", "transfer_account_id": loan}]})[0]
        self.req("POST", "/api/transactions/split", {"account_id": chk, "date": self.day(-2), "payee": "Market", "lines": [
            {"amount": "-1", "memo": "Newer", "category_id": groc}, {"amount": "-2", "memo": "Newer 2", "category_id": fun}]})
        src = old["ids"][0]
        for i in old["ids"]:
            st.set_status(i, "R")                                               # a locked source copies too
        p = self.req("GET", f"/api/transactions/{src}/copy")[0]
        self.assertEqual((p["kind"], p["date"], p["payee"]), ("split", self.day(0), "Market"))
        self.assertEqual([(l["amount"], l["memo"], l["category_id"], l["transfer_account_id"]) for l in p["lines"]],
                         [(-3000, "Food", groc, None), (-1250, "Lunch", fun, None), (-10000, "Principal", None, loan)])
        new = self.req("POST", "/api/transactions/split", {"account_id": chk, "date": p["date"], "payee": p["payee"],
                                                           "lines": [dict(l, amount=f"{l['amount'] / 100:.2f}") for l in p["lines"]]})[0]
        made = [self.row(i) for i in new["ids"]]
        self.assertTrue(all(m["status"] == "" and m["date"] == self.day(0) and m["group_id"] == made[0]["group_id"] for m in made))
        self.assertEqual(sorted(m["amount"] for m in made), [-10000, -3000, -1250])
        self.assertEqual([self.row(i)["status"] for i in old["ids"]], ["R", "R", "R"])   # the source untouched
        self.assertEqual(st.account(loan)["balance"], -500000 + 20000)          # both principal parts reached the loan
        # A paystub: copied from the one picked, not the most recent.
        mk = lambda d, gross: self.req("POST", "/api/paystubs", {"account_id": chk, "date": d, "employer": "Work", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": gross, "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "100", "category_id": self.cat("Taxes : Federal Income Tax")}]})[0]
        older, newer = mk(self.day(-30), "1500"), mk(self.day(-15), "1600")
        st.set_status(older["ids"][0], "C")
        q = self.req("GET", f"/api/transactions/{older['ids'][0]}/copy")[0]
        self.assertEqual((q["kind"], q["group_id"]), ("paystub", older["group_id"]))
        js = RegisterFilterTests.app_js(self)
        self.assertIn('if (!existing && start.copyOf) from = await GET("/api/paystubs/" + start.copyOf);', js)
        self.assertIn('if (p.kind === "paystub") return paystubDialog(acc, null, rerender, { copyOf: p.group_id });', js)
        self.assertIn('else if (id === "duplicate" && t.group_id) await copyGroupDialog(acc, t, rerender);', js)
        self.assertEqual(self.req("GET", f"/api/paystubs/{newer['group_id']}")[0]["gross"], 160000)   # (not this one)
        self.assertEqual(self.req("GET", f"/api/paystubs/{q['group_id']}")[0]["gross"], 150000)


class SplitsAndLoanReceiptTests(unittest.TestCase):
    """Package E (Mike's design): splitting an entered bill or deposit by category (remainder model,
    split memory), splitting a card statement, and the loan payment's link to its schedule."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req, row = RegisterActionTests.serve, RegisterActionTests.req, RegisterActionTests.row

    def lines(self, tid):
        r = self.row(tid)
        rows = self.st.q("SELECT * FROM transactions WHERE group_id=? ORDER BY id", (r["group_id"],)) if r["group_id"] else [r]
        return [(x["category_id"], x["amount"]) for x in rows]

    def test_the_remainder_model_and_split_memory(self):
        st = self.st
        chk = self.acct("Checking")
        groc, house, fun = self.cat("Groceries"), self.cat("Household"), self.cat("Dining Out")
        bid = st.save_bill({"kind": "bill", "payee": "Costco", "account_id": chk, "amount": "200", "frequency": "Monthly",
                            "next_date": self.day(-1), "category_id": groc})
        self.assertEqual(json.loads(self.bill(bid)["split_cats"]), [])         # no memory the first time
        # Carving: the parts come out of the default; what's left stays in it; the lines total the amount.
        self.assertEqual(st.carve(20000, groc, [{"category_id": house, "amount": "45"}, {"category_id": fun, "amount": ""}]),
                         [(groc, 15500), (house, 4500)])
        self.assertEqual(st.carve(20000, groc, [{"category_id": house, "amount": "200"}]), [(house, 20000)])   # default at 0: left out
        with self.assertRaises(ApiError):
            st.carve(20000, groc, [{"category_id": house, "amount": "200.01"}])  # below 0: can't be saved
        with self.assertRaises(ApiError):
            st.carve(20000, groc, [{"category_id": None, "amount": "5"}])        # every part has a category
        tid = st.enter_bill(bid, {"amount": "200", "split": [{"category_id": house, "amount": "45"},
                                                             {"category_id": fun, "amount": "30"}]})
        self.assertEqual(self.lines(tid), [(groc, -12500), (house, -4500), (fun, -3000)])   # a split payment
        self.assertEqual(sum(a for _, a in self.lines(tid)), -20000)
        b = self.bill(bid)
        self.assertEqual((b["category_id"], json.loads(b["split_cats"])), (groc, [house, fun]))   # item stays one category
        self.assertEqual(self.history(bid)[0]["amount"], 20000)              # entered once, its whole amount
        self.assertEqual(len(self.history(bid)), 1)
        # A deposit too; and with nothing carved, a plain entry.
        dep = st.save_bill({"kind": "deposit", "payee": "Rent from tenant", "account_id": chk, "amount": "900",
                            "frequency": "Monthly", "next_date": self.day(-1), "category_id": self.cat("Wages & Salary : Net Pay")})
        t2 = st.enter_bill(dep, {"split": [{"category_id": self.cat("Wages & Salary : Gross Pay"), "amount": "100"}]})
        self.assertEqual(sorted(a for _, a in self.lines(t2)), [10000, 80000])
        t3 = st.enter_bill(dep, {"split": []})
        self.assertIsNone(self.row(t3)["group_id"])
        # The boundary: never a transfer (a card payment is one) or a loan payment.
        sav = self.acct("Savings", "Savings")
        xb = st.save_bill({"kind": "transfer", "payee": "Save", "account_id": chk, "to_account_id": sav, "amount": "50",
                           "frequency": "Monthly", "next_date": self.day(-1)})
        with self.assertRaises(ApiError):
            st.enter_bill(xb, {"split": [{"category_id": house, "amount": "5"}]})

    def test_statement_split(self):
        self.serve()
        st = self.st
        groc, fun = self.cat("Groceries"), self.cat("Dining Out")
        interest = self.cat("Bank Charges : Interest Paid") if any(c["full_name"] == "Bank Charges : Interest Paid"
                                                                   for c in st.categories()) else fun
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                "details": {"card_mode": "statement", "purpose_category_id": groc}})
        d = self.day(-10)
        p = self.req("GET", f"/api/accounts/{card}/statement/preview?date={d}&balance=500")[0]
        self.assertEqual((p["entry"], p["split_offered"], p["default_category_id"]), (-50000, True, groc))
        self.req("POST", f"/api/accounts/{card}/statement", {"date": d, "balance": "500", "split": [
            {"category_id": fun, "amount": "120"}, {"category_id": interest, "amount": "9.50"}]})
        tid = st.account(card)["details"]["last_statement"]["tid"]
        got = self.lines(tid)
        self.assertEqual(got[0], (groc, -37050))                               # the rest: the card's own category
        self.assertEqual(sum(a for _, a in got), -50000)                       # still owes exactly the statement
        self.assertEqual(st.account(card)["balance"], -50000)
        # Entered again for that date: the split comes back for review; the new one replaces it.
        p = self.req("GET", f"/api/accounts/{card}/statement/preview?date={d}&balance=500")[0]
        self.assertEqual([x["category_id"] for x in p["previous"]["split"]], [fun, interest])
        self.assertEqual(p["entry"], -50000)                                   # (as if the old one weren't there)
        self.req("POST", f"/api/accounts/{card}/statement", {"date": d, "balance": "520", "split": [{"category_id": fun, "amount": "20"}]})
        self.assertEqual(st.account(card)["balance"], -52000)
        # No default set: the rest has no category.
        plain = st.save_account({"name": "Plain", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                 "details": {"card_mode": "statement"}})
        self.req("POST", f"/api/accounts/{plain}/statement", {"date": d, "balance": "100", "split": [{"category_id": fun, "amount": "30"}]})
        t = st.account(plain)["details"]["last_statement"]["tid"]
        self.assertEqual(self.lines(t)[0], (None, -7000))
        # Payments outweighing charges: no split (one line).
        st.save_transaction({"account_id": plain, "date": self.day(-5), "payee": "Refund", "amount": "100"})
        p = self.req("GET", f"/api/accounts/{plain}/statement/preview?date={self.day(-3)}&balance=20&in_favor=1")[0]
        self.assertFalse(p["split_offered"])
        # A card tracked purchase by purchase: no split.
        tracked = st.save_account({"name": "Tracked", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                   "details": {"card_mode": "purchases"}})
        self.assertFalse(self.req("GET", f"/api/accounts/{tracked}/statement/preview?date={d}&balance=50")[0]["split_offered"])
        self.assertEqual(self.c.status("POST", f"/api/accounts/{tracked}/statement", {"date": d, "balance": "50",
                                                                                     "split": [{"category_id": fun, "amount": "5"}]}, env=1), 400)
        # Carried by a scheduled payment: the statement goes in split the same way.
        chk = self.acct("Checking")
        bid = st.save_bill({"kind": "transfer", "payee": "Visa payment", "account_id": chk, "to_account_id": card,
                            "amount": "100", "frequency": "Monthly", "next_date": self.day(-1)})
        self.req("POST", f"/api/bills/{bid}/enter", {"statement_balance": "800", "statement_date": self.day(-2),
                                                    "statement_split": [{"category_id": fun, "amount": "50"}], "amount": "100"})
        last = st.account(card)["details"]["last_statement"]
        self.assertEqual(last["date"], self.day(-2))
        self.assertEqual(sorted(c for c, _ in self.lines(last["tid"])), sorted([groc, fun]))

    def test_the_loan_payment_is_linked_to_its_schedule(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        loan = self.req("POST", "/api/loans", {"name": "Car Loan", "original_amount": "12000", "apr": "6",
                                               "payments_per_year": 12, "num_payments": 48, "first_payment": self.day(-5),
                                               "pay_from_account_id": chk})[0]["id"]
        bill = st.q1("SELECT * FROM bills WHERE kind='loan' AND loan_account_id=?", (loan,))
        due = bill["next_date"]
        # Paid from the loan screen: linked (in its history), and the schedule moved on.
        res, op = self.req("POST", f"/api/loans/{loan}/pay", {"account_id": chk})
        h = st.q("SELECT * FROM bill_history WHERE bill_id=?", (bill["id"],))
        self.assertEqual([(x["transaction_id"], x["occurrence"]) for x in h], [(res["ids"][0], due)])
        self.assertEqual(self.history(bill["id"])[0]["amount"], res["total"])
        nxt = self.bill(bill["id"])["next_date"]
        self.assertGreater(nxt, due)
        rows = self.req("GET", f"/api/transactions?account={chk}")[0]
        self.assertTrue(any(r["sched_bill_id"] == bill["id"] for r in rows if r["group_id"] == self.row(res["ids"][0])["group_id"]))
        # Deleting it: the occurrence is due again. Undoing that: linked again, the schedule as it was.
        gid = self.row(res["ids"][0])["group_id"]
        _, dop = self.req("DELETE", f"/api/transactions/group/{gid}")
        self.assertEqual(self.bill(bill["id"])["next_date"], due)
        self.req("POST", "/api/history/undo", {"op": dop})
        self.assertEqual(self.bill(bill["id"])["next_date"], nxt)
        self.assertEqual(len(st.q("SELECT * FROM bill_history WHERE bill_id=?", (bill["id"],))), 1)
        # Entered from Bills & Deposits: linked the same way, once per occurrence.
        tid = self.req("POST", f"/api/bills/{bill['id']}/enter", {})[0]
        tid = tid.get("id") if isinstance(tid, dict) else tid
        self.assertEqual(len(st.q("SELECT * FROM bill_history WHERE bill_id=?", (bill["id"],))), 2)
        self.assertGreater(self.bill(bill["id"])["next_date"], nxt)
        js = RegisterFilterTests.app_js(self)
        self.assertIn("if (!e.sched) items.push([\"recurring\"]);", js)     # (so no Make Recurring on it)

    def test_the_split_editor_on_the_screen(self):
        js = RegisterFilterTests.app_js(self)
        node = shutil.which("node")
        if node:
            part = js[js.index("function carveLeft("):js.index("function splitEditorHtml(")]
            out = subprocess.run([node, "-e", part + "\nconsole.log(JSON.stringify([carveLeft(20000, [4500, 0, 3000]),"
                                  "carveLeft(20000, [20000]), carveLeft(20000, [20001]), carveLeft(5000, [])]))"],
                                 capture_output=True, text=True, timeout=60)
            self.assertEqual(json.loads(out.stdout), [12500, 0, -1, 5000])  # live remainder; below 0 shows
        # Offered on bills and deposits (a creditor that isn't an account here is a bill); never on a
        # transfer (card payments are transfers), a paycheck or a loan payment (its own form).
        self.assertIn('const catSplit = (occ.kind === "bill" || occ.kind === "deposit") && !occ.paycheck && !occ.x_link_id && '
                      '!occ.card_account_id && !stmt;', js)
        self.assertIn('if (occ.kind === "loan") return payLoan(occ.loan_account_id, occ);', js)
        # Memory: the last split's categories, blank amounts; none the first time.
        self.assertIn('splitEditorHtml("billSplit", catLabel(occ.category_id), memory.map(c => ({ category_id: c, amount: "" })), memory.length > 0)', js)
        # Below 0 can't be saved; the statement's split only for new charges, previous split back for review.
        self.assertIn('fail("The parts add up to more than the amount: take some off before saving");', js)
        self.assertIn("box.hidden = cardMode(d) !== \"statement\" || (r.entry != null && !offered);", js)
        self.assertIn("if ((r.previous.split || []).length) ed.setLines(r.previous.split);", js)
        self.assertIn('if (stmtEd && stmtTotal != null) { const sp = stmtEd.read(); if (sp.length) f.statement_split = sp; }', js)


class LinkedAssetTests(unittest.TestCase):
    """Package G (Mike's design): assets with their own form, linked to loans and lines of credit,
    and the equity beside them."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def acc(self, aid):
        return next(a for a in self.req("GET", "/api/accounts")[0] if a["id"] == aid)

    def loan_body(self, name="Home mortgage", **k):
        return dict({"name": name, "original_amount": "300000", "apr": "6", "payments_per_year": 12, "num_payments": 360,
                     "first_payment": self.day(-40), "balance_now": "250000"}, **k)

    def test_the_asset_form_details(self):
        self.serve()
        house = self.req("POST", "/api/accounts", {"name": "House", "type": "Asset", "opening_balance": "400000",
                                                   "details": {"asset_kind": "property", "institution": "kept",
                                                               "website": "https://www.zillow.com/x"}})[0]["id"]
        d = self.acc(house)["details"]
        self.assertEqual((d["asset_kind"], d["institution"], d["website"]), ("property", "kept", "https://www.zillow.com/x"))
        bond = self.req("POST", "/api/accounts", {"name": "Savings bond", "type": "Asset", "opening_balance": "1000",
                                                  "details": {"asset_kind": "financial", "renewal_date": "2030-06-01",
                                                              "interest_rate": "3.5"}})[0]["id"]
        self.assertEqual(self.acc(bond)["details"]["renewal_date"], "2030-06-01")
        self.assertEqual(self.c.status("POST", "/api/accounts", {"name": "X", "type": "Asset", "details": {"asset_kind": "boat"}}, env=1), 400)
        js = RegisterFilterTests.app_js(self)
        for s in ('isLiab(sel.value) ? "Amount owed" : sel.value === "Asset" ? "Current value" : "Opening balance"',
                  "const ASSET_KINDS = [",
                  # Fields hidden for a physical asset stay in the form (hidden, not removed), so a save keeps them.
                  'const physical = type === "Asset" && kind !== "financial";',
                  'x.style.display = physical ? "none" : "";',
                  '<label>Expiry or renewal date</label><input type="date" name="d_renewal_date"',
                  # The link offers: loan setup and line of credit setup (none, existing, create now)...
                  '${assetLinkHtml((preset && preset.asset_id) || (acc && acc.asset_id), preset && preset._pendingAsset)}',
                  '${assetLinkHtml((a.details || {}).asset_id, opts.pendingAsset)}',
                  '<option value="">None (nothing secures it)</option>', '<option value="new">Create a new asset now…</option>',
                  # ...asset creation (an existing loan or line of credit, or one made right then)...
                  '<option value="newloan">Yes: create the loan now (after this)</option>',
                  '<option value="newloc">Yes: create the line of credit now (after this)</option>',
                  # ...and later from settings, both ways, attach and detach.
                  'editLoan(null, "", { asset_id: acc.id })', 'editAccount(null, "Line of Credit", { linkAsset: acc.id })',
                  'await api("POST", `/api/accounts/${b.dataset.detach}/asset-link`, { asset_id: null });'):
            self.assertTrue(s in js, s)

    def test_link_offers_cardinality_and_equity(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        # Loan setup: a new asset made with it (both at once), an existing one, or none.
        lid = self.req("POST", "/api/loans", self.loan_body(new_asset={"name": "House", "opening_balance": "400000",
                                                                       "details": {"asset_kind": "property"}}))[0]["id"]
        house = self.acc(lid)["asset_id"]
        self.assertTrue(house)
        self.assertEqual(self.acc(house)["type"], "Asset")
        plain = self.req("POST", "/api/loans", self.loan_body("Personal loan", original_amount="5000", balance_now="4000"))[0]["id"]
        self.assertIsNone(self.acc(plain)["asset_id"])                       # none: as before
        # A HELOC on the same house (line of credit setup, attach existing), and a refinance later.
        heloc = self.req("POST", "/api/accounts", {"name": "HELOC", "type": "Line of Credit", "opening_balance": "-20000",
                                                   "details": {"asset_id": house}})[0]["id"]
        refi = self.req("POST", "/api/loans", self.loan_body("Refinance", asset_id=house, balance_now="240000"))[0]["id"]
        a = self.acc(house)
        self.assertEqual(sorted(x["id"] for x in a["linked"]), sorted([lid, heloc, refi]))
        owed = sum(self.acc(i)["balance_today"] for i in (lid, heloc, refi))
        self.assertEqual(a["equity"], a["balance_today"] + owed)                 # value less what's owed
        self.assertNotIn("equity", st.q1("SELECT details FROM accounts WHERE id=?", (house,))["details"])   # never stored
        # One asset per loan: linking it to another moves it.
        car = self.req("POST", "/api/accounts", {"name": "Car", "type": "Asset", "opening_balance": "20000",
                                                 "details": {"asset_kind": "vehicle"}})[0]["id"]
        self.req("POST", f"/api/accounts/{refi}/asset-link", {"asset_id": car})
        self.assertEqual(self.acc(refi)["asset_id"], car)
        self.assertNotIn(refi, [x["id"] for x in self.acc(house)["linked"]])
        # Asset creation: with an existing loan, or the loan made right then (loan form, new_asset).
        boat = self.req("POST", "/api/accounts", {"name": "Boat", "type": "Asset", "opening_balance": "9000",
                                                  "details": {"asset_kind": "vehicle"}, "link_to": [plain]})[0]["id"]
        self.assertEqual(self.acc(plain)["asset_id"], boat)
        # From settings: a loan's settings make its asset; an asset's settings make its loan.
        old = self.req("POST", "/api/loans", self.loan_body("Old mortgage"))[0]["id"]
        cabin = self.req("POST", "/api/accounts", {"name": "Cabin", "type": "Asset", "opening_balance": "90000",
                                                   "link_to": [old]})[0]["id"]
        self.assertEqual(self.acc(old)["asset_id"], cabin)
        van = self.req("POST", "/api/accounts", {"name": "Van", "type": "Asset", "opening_balance": "15000"})[0]["id"]
        vl = self.req("POST", "/api/loans", self.loan_body("Van loan", original_amount="12000", balance_now="9000", asset_id=van))[0]["id"]
        self.assertEqual(self.acc(vl)["asset_id"], van)
        # Net worth is unchanged by links.
        before = self.req("GET", "/api/summary")[0].get("net_worth")
        self.req("POST", f"/api/accounts/{heloc}/asset-link", {"asset_id": ""})   # detach from the loan side
        self.assertEqual(self.req("GET", "/api/summary")[0].get("net_worth"), before)
        self.assertIsNone(self.acc(heloc)["asset_id"])
        self.assertTrue(self.acc(house) and self.acc(heloc))                    # both still there
        # Detach from the asset side (its settings call the same link on the loan): the grouping goes.
        self.req("POST", f"/api/accounts/{vl}/asset-link", {"asset_id": None})
        self.assertEqual((self.acc(van)["linked"], self.acc(van)["equity"]), ([], None))
        # Bad links: not an asset; a loan that isn't linkable target; an account not here.
        self.assertEqual(self.c.status("POST", f"/api/accounts/{lid}/asset-link", {"asset_id": chk}, env=1), 400)
        self.assertEqual(self.c.status("POST", f"/api/accounts/{chk}/asset-link", {"asset_id": house}, env=1), 400)
        self.assertEqual(self.c.status("POST", f"/api/accounts/{lid}/asset-link", {"asset_id": 99999}, env=1), 400)
        # A new asset that can't be made: neither is written (no half state).
        n = len(self.req("GET", "/api/accounts")[0])
        self.assertEqual(self.c.status("POST", "/api/loans", self.loan_body("Bad", new_asset={"name": ""}), env=1), 400)
        self.assertEqual(self.c.status("POST", "/api/loans", dict(self.loan_body("Bad"), apr="x", new_asset={"name": "Z"}), env=1), 400)
        self.assertEqual(len(self.req("GET", "/api/accounts")[0]), n)

    def test_lifecycle_and_limits(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        lid = self.req("POST", "/api/loans", self.loan_body(pay_from_account_id=chk, new_asset={"name": "House", "opening_balance": "400000"}))[0]["id"]
        house = self.acc(lid)["asset_id"]
        # Paying the loan doesn't touch the asset.
        before = self.acc(house)
        self.req("POST", f"/api/loans/{lid}/pay", {"account_id": chk})
        after = self.acc(house)
        self.assertEqual((after["balance_today"], after["details"]), (before["balance_today"], before["details"]))
        # Deleting the asset leaves the loan as it was (the link goes); deleting a loan leaves the asset.
        st.delete_account(house)
        self.assertIsNone(self.acc(lid)["asset_id"])
        self.assertNotIn("asset_id", json.loads(st.q1("SELECT details FROM accounts WHERE id=?", (lid,))["details"]))
        car = self.req("POST", "/api/accounts", {"name": "Car", "type": "Asset", "opening_balance": "20000"})[0]["id"]
        cl = self.req("POST", "/api/loans", self.loan_body("Car loan", original_amount="15000", balance_now="10000", asset_id=car))[0]["id"]
        st.delete_account(cl)
        self.assertEqual((self.acc(car)["balance_today"], self.acc(car)["linked"]), (2000000, []))
        # Another currency: no equity figure.
        euro = self.req("POST", "/api/loans", self.loan_body("Euro loan", original_amount="1000", balance_now="800",
                                                              asset_id=car))[0]["id"]
        st.db.execute("UPDATE accounts SET currency='EUR' WHERE id=?", (euro,))
        st.db.commit()
        self.assertEqual(len(self.acc(car)["linked"]), 1)
        self.assertIsNone(self.acc(car)["equity"])


class SplitEditorTests(unittest.TestCase):
    """Package H (Mike's design): one split editor, two modes, from the register."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req, row = RegisterActionTests.serve, RegisterActionTests.req, RegisterActionTests.row
    lines = SplitsAndLoanReceiptTests.lines

    def info(self, tid):
        return self.req("GET", f"/api/transactions/{tid}/split")[0]

    def save(self, tid, lines=None, remove=False):
        return self.req("POST", f"/api/transactions/{tid}/split", {"lines": lines or [], "remove": remove})[0]

    def test_statement_split_edited_and_made_later(self):
        self.serve()
        st = self.st
        groc, fun, travel = self.cat("Groceries"), self.cat("Dining Out"), self.cat("Household")
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                "details": {"card_mode": "statement", "purpose_category_id": groc}})
        d = self.day(-10)
        self.req("POST", f"/api/accounts/{card}/statement", {"date": d, "balance": "500", "split": [{"category_id": fun, "amount": "120"}]})
        tid = st.account(card)["details"]["last_statement"]["tid"]
        i = self.info(tid)
        self.assertEqual((i["mode"], i["total"], i["remainder_category_id"]), ("split", 50000, groc))
        self.assertEqual([(l["category_id"], l["amount"]) for l in i["lines"]], [(fun, 12000)])
        # Add a line, change one, remove one: the total never moves; the card still owes the statement.
        self.save(tid, [{"category_id": fun, "amount": "100"}, {"category_id": travel, "amount": "50"}])
        self.assertEqual(sorted(self.lines(tid)), sorted([(groc, -35000), (fun, -10000), (travel, -5000)]))
        self.save(tid, [{"category_id": travel, "amount": "80"}])
        self.assertEqual(sorted(self.lines(tid)), sorted([(groc, -42000), (travel, -8000)]))
        self.assertEqual(st.account(card)["balance"], -50000)
        self.assertEqual(self.c.status("POST", f"/api/transactions/{tid}/split", {"lines": [{"category_id": travel, "amount": "600"}]}, env=1), 400)
        # The re-entry path (Package E) still reopens the latest statement's split.
        p = self.req("GET", f"/api/accounts/{card}/statement/preview?date={d}&balance=500")[0]
        self.assertEqual([x["category_id"] for x in p["previous"]["split"]], [travel])
        # Removing the split: one plain entry at the same total, in the card's category.
        self.save(tid, remove=True)
        self.assertEqual(self.lines(tid), [(groc, -50000)])
        self.assertIsNone(self.row(tid)["group_id"])
        # Split later: the plain statement entry gains a split from the register.
        self.assertEqual(self.info(tid)["mode"], "plain")
        self.save(tid, [{"category_id": fun, "amount": "75"}])
        self.assertEqual(sorted(self.lines(tid)), sorted([(groc, -42500), (fun, -7500)]))
        # A card tracked purchase by purchase: its statement entry isn't offered.
        tracked = st.save_account({"name": "Tracked", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                   "details": {"card_mode": "purchases"}})
        st.enter_statement(tracked, d, "40")
        t2 = st.account(tracked)["details"]["last_statement"]["tid"]
        self.assertEqual((self.info(t2)["offered"], self.info(t2)["why"]), (False, "tracked card"))
        self.assertEqual(self.c.status("POST", f"/api/transactions/{t2}/split", {"lines": [{"category_id": fun, "amount": "5"}]}, env=1), 409)

    def test_bill_and_register_splits(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        groc, house, fun = self.cat("Groceries"), self.cat("Household"), self.cat("Dining Out")
        # An entered occurrence: its split edited; the item stays as it is.
        bid = st.save_bill({"kind": "bill", "payee": "Costco", "account_id": chk, "amount": "200", "frequency": "Monthly",
                            "next_date": self.day(-1), "category_id": groc})
        tid = st.enter_bill(bid, {"amount": "200", "split": [{"category_id": house, "amount": "45"}]})
        memory = self.bill(bid)["split_cats"]
        i = self.info(tid)
        self.assertEqual((i["remainder_category_id"], i["scheduled"]), (groc, True))
        self.save(tid, [{"category_id": house, "amount": "60"}, {"category_id": fun, "amount": "10"}])
        self.assertEqual(sorted(self.lines(tid)), sorted([(groc, -13000), (house, -6000), (fun, -1000)]))
        b = self.bill(bid)
        self.assertEqual((b["category_id"], b["split_cats"], b["amount"]), (groc, memory, 20000))   # item untouched
        self.assertEqual([h["amount"] for h in self.history(bid)], [20000])
        # A plain register entry: its own category is the remainder.
        plain = st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": "Market", "amount": "-80", "category_id": groc})
        self.assertEqual((self.info(plain)["mode"], self.info(plain)["remainder_category_id"]), ("plain", groc))
        self.save(plain, [{"category_id": fun, "amount": "20"}])
        self.assertEqual(sorted(self.lines(plain)), sorted([(groc, -6000), (fun, -2000)]))
        # A split whose lines were all typed (no remainder line): the parts must add up exactly.
        ids = [st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Mixed", "amount": a, "category_id": c})
               for a, c in (("-30", groc), ("-20", fun))]
        st.db.execute(f"UPDATE transactions SET group_id=999 WHERE id IN ({ids[0]},{ids[1]})")
        st.db.commit()
        i = self.info(ids[0])
        self.assertEqual((i["remainder"], i["total"], len(i["lines"])), (False, 5000, 2))
        self.assertEqual(self.c.status("POST", f"/api/transactions/{ids[0]}/split", {"lines": [
            {"category_id": groc, "amount": "30"}, {"category_id": fun, "amount": "10"}]}, env=1), 400)   # 10.00 still to place
        self.save(ids[0], [{"category_id": groc, "amount": "25"}, {"category_id": fun, "amount": "25"}])
        self.assertEqual(sorted(self.lines(ids[0])), sorted([(groc, -2500), (fun, -2500)]))
        # The lock binds first; a loan payment group and a transfer are never split here.
        st.set_status(ids[0], "C")
        self.assertEqual((self.info(ids[0])["offered"], self.info(ids[0])["why"]), (False, "locked"))
        self.assertEqual(self.c.status("POST", f"/api/transactions/{ids[0]}/split", {"remove": True}, env=1), 409)
        sav = self.acct("Savings", "Savings")
        x = st.save_transaction({"account_id": chk, "date": self.day(-2), "payee": "Save", "amount": "-10", "transfer_account_id": sav})
        self.assertEqual(self.info(x)["why"], "transfer")
        loan = self.req("POST", "/api/loans", {"name": "Car", "original_amount": "10000", "apr": "5", "payments_per_year": 12,
                                               "num_payments": 48, "first_payment": self.day(-5), "pay_from_account_id": chk})[0]["id"]
        pay = self.req("POST", f"/api/loans/{loan}/pay", {"account_id": chk})[0]
        self.assertEqual(self.info(pay["ids"][0])["why"], "loan")
        self.assertEqual(self.c.status("POST", f"/api/transactions/{pay['ids'][0]}/split", {"remove": True}, env=1), 409)

    def test_a_paystub_on_an_existing_deposit_and_removing_it(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        net = self.cat("Wages & Salary : Net Pay")
        tid = st.save_transaction({"account_id": chk, "date": self.day(-4), "payee": "Paycheck", "amount": "800", "category_id": net})
        self.assertTrue(self.info(tid)["paycheck_offered"])
        stub = {"account_id": chk, "date": self.day(-4), "employer": "Paycheck", "replace_tx": tid, "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": self.cat("Taxes : Federal Income Tax")}]}
        # Its take-home pay must be the entry's amount.
        self.assertEqual(self.c.status("POST", "/api/paystubs", dict(stub, lines=stub["lines"][:1]), env=1), 400)
        res = self.req("POST", "/api/paystubs", stub)[0]
        gid = res["group_id"]
        self.assertEqual(self.req("GET", f"/api/paystubs/{gid}")[0]["gross"], 100000)
        rows = [r for r in self.req("GET", f"/api/transactions?account={chk}")[0] if r["group_id"] == gid]
        self.assertTrue(rows and all(r["paystub"] for r in rows))                 # a paycheck now
        self.assertEqual(sum(r["amount"] for r in rows), 80000)
        self.assertEqual(self.info(res["ids"][0])["mode"], "paystub")             # reopens as a paystub
        # A saved paystub isn't reopened as a category split (and the reverse).
        self.assertEqual(self.c.status("POST", f"/api/transactions/{res['ids'][0]}/split",
                                       {"lines": [{"category_id": net, "amount": "5"}]}, env=1), 409)
        plain = st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": "Bonus", "amount": "100", "category_id": net})
        self.save(plain, [{"category_id": self.cat("Wages & Salary : Gross Pay"), "amount": "40"}])
        self.assertFalse(self.info(plain)["paycheck_offered"])
        self.assertEqual(self.c.status("POST", "/api/paystubs", dict(stub, replace_tx=plain), env=1), 404)
        # Removing the paystub: a plain deposit at the same amount.
        self.req("POST", f"/api/transactions/{res['ids'][0]}/unstub")
        r = self.row(res["ids"][0])
        self.assertEqual((r["amount"], r["group_id"], r["category_id"]), (80000, None, net))
        self.assertEqual(self.c.status("GET", f"/api/paystubs/{gid}", env=1), 404)


class SplitEditorScreenTests(unittest.TestCase):
    """Package H on the screen: the doors (the button, the label) and the modes."""

    def test_doors_modes_and_wording(self):
        js = RegisterFilterTests.app_js(self)
        checks = (
            # One door on the entry line (never a transfer; locked: shown, unavailable), and on a split's view.
            "canEdit() && !acc._shared && !S.shareCtx && !tx.transfer_id && !tx.xlink_id",
            '<button id="e_split" ${locked ? `disabled title="${esc(tr(SPLIT_WHY.locked))}"`',
            'q("#e_split", el).onclick = () => splitEntryEditor(acc, tx, done);',
            'q("#e_editsplit", el).onclick = () => splitEntryEditor(acc, top, close);',
            # "Split" opens the editor as "Paystub" opens the paystub (a loan payment's stays a label).
            '<button type="button" class="pill pillbtn" data-splittag="${top.id}" title="Open the split">Split</button>',
            "if (top) splitEntryEditor(acc, top, () => renderAccounts(id, { q: search }));",
            # The modes: a saved paystub reopens as a paystub; until saved, switching starts the other fresh.
            'if (info.mode === "paystub") return paystubDialog(acc, info.group_id, done);',
            'setTimeout(() => splitEntryEditor(acc, tx, done, "paycheck"), 0);',
            'setTimeout(() => splitEntryEditor(acc, start.splitTx, done, "split"), 0); return true; } });',
            'if (start.splitTx && !existing) btns.unshift({ label: "Category split instead"',
            # Removing a split or a paystub.
            'await api("POST", `/api/transactions/${tx.id}/split`, { remove: true });',
            'await api("POST", `/api/paystubs/${gid}/detach`);',
            # Wording: the "delete and record it again" sentence stays only for loan payments.
            "To change its parts, choose Edit split (or click Split in the register).",
        )
        for s in checks:
            self.assertTrue(s in js, s)
        self.assertEqual(js.count("To change the amounts, delete this payment and record it again."), 1)


class EnvironmentDropdownTests(unittest.TestCase):
    """Package G: the Environment dropdown names whose environment it is (finding 38)."""

    def rules(self, expr):
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        js = RegisterFilterTests.app_js(self)
        part = js[js.index("function envOwnerNames("):js.index("// ---------- end of the environment dropdown rules")]
        out = subprocess.run([node, "-e", part + f"\nconsole.log(JSON.stringify({expr}));"], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_labels_and_order(self):
        mike, ana = {"id": 1, "username": "mike", "display_name": "Mike", "role": "owner"}, \
            {"id": 2, "username": "ana", "display_name": "Ana", "role": "owner"}
        envs = [{"id": 1, "name": "Personal", "role": "viewer", "members": [mike, dict(ana, role="viewer")]},
                {"id": 2, "name": "Household", "role": "owner", "members": [mike, ana]},
                {"id": 3, "name": "Personal", "role": "owner", "members": [ana]}]
        e = json.dumps(envs)
        # As Ana: Mike's Personal is labelled and listed after her own; the co-owned Household stays plain.
        self.assertEqual(self.rules(f"envOrder({e}).map(x => envLabel(x, 2, 'en'))"),
                         ["Household", "Personal", "Personal (Mike's)"])
        self.assertEqual(self.rules(f"envLabel({e}[0], 2, 'fr')"), "Personal (de Mike)")
        # An editor who isn't an owner gets the label too; someone with only their own environments sees no change.
        self.assertEqual(self.rules(f"envLabel(Object.assign({{}}, {e}[0], {{role: 'editor'}}), 2, 'en')"), "Personal (Mike's)")
        own = json.dumps([envs[2], dict(envs[1], id=4, name="Work")])
        self.assertEqual(self.rules(f"envOrder({own}).map(x => envLabel(x, 2, 'en'))"), ["Personal", "Work"])
        js = RegisterFilterTests.app_js(self)
        # The bar lists them in that order with those labels (it selects what's in view since 2026-12-10).
        self.assertIn("const envs = envOrder(S.me.envs);", js)   # (own first, then shared: barEnvGroups)
        self.assertIn("label = envLabel(e, uid, barLang()), mv = barMoveBits(key);", js)


class RegisterActionScreenTests(unittest.TestCase):
    """Package D on the screen: selection, the menus, per-tab Undo and the navigation memory (the
    rules run in Node; the wiring is checked in the source)."""
    app_js = RegisterFilterTests.app_js

    def rules(self, expr):
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        js = self.app_js()
        part = js[js.index("// ---------- register actions (rules)"):js.index("// ---------- end of register actions (rules)")]
        out = subprocess.run([node, "-e", part + f"\nconsole.log(JSON.stringify({expr}));"], capture_output=True, text=True,
                             timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_selection_mode(self):
        keys = ["t1", "g7", "t3", "t4", "t5"]
        self.assertEqual(self.rules(f"selRange({json.dumps(keys)}, 'g7', 't4')"), ["g7", "t3", "t4"])     # Shift-click
        self.assertEqual(self.rules(f"selRange({json.dumps(keys)}, 't4', 't1')"), ["t1", "g7", "t3", "t4"])
        self.assertEqual(self.rules("[selKey({id: 3}), selKey({id: 9, group_id: 7})]"), ["t3", "g7"])
        js = self.app_js()
        # Entering it: the long-pressed entry is the anchor and first selection; the form starts blank.
        self.assertIn("const startSel = k => { SEL = { acct: acc.id, sig, keys: new Set([k]), anchor: k }; rerender(); };", js)
        self.assertIn("if (SEL) massEditForm(acc, rows, rerender);", js)
        self.assertIn('<div><label>Category</label><select id="mCat">${catOptions("", { full: true, blank: "(leave unchanged)" })}', js)
        # The Danger Zone fields are disabled in mass edit; status offers no Uncleared; there's no Delete.
        form = js[js.index("function massEditForm("):js.index("async function bulkApply(")]
        self.assertIn('<label>Date</label><input type="date" disabled', form)
        self.assertIn("<label>Pay to</label><input disabled", form)
        self.assertIn('<label>Amount</label><input class="num" disabled', form)
        self.assertIn('<option value="">Leave unchanged</option><option value="C">Cleared</option><option value="R">Reconciled</option></select>', form)
        self.assertNotIn("Uncleared", form)
        self.assertNotIn("DELETE", form + js[js.index("async function bulkApply("):js.index("function wireRegisterActions(")])
        # Exits: Clear Selection, Esc, another page, a filter or search (the register's signature changes).
        self.assertIn('q("#mClear").onclick = () => { SEL = null; rerender(); };', form)
        self.assertIn('window.addEventListener("hashchange", () => { SEL = null; closeRegMenu(); });', js)
        self.assertIn("if (SEL && (SEL.acct !== id || SEL.sig !== sig ||", js)
        self.assertIn('if (e.key !== "Escape" || !SEL || REG_MENU || FPANEL) return;', js)
        # The header checkbox selects every entry in view.
        self.assertIn('if (e.target.checked) keys.forEach(k => SEL.keys.add(k)); else SEL.keys.clear();', js)

    def test_the_menus(self):
        single = self.rules("regMenu({status: '', payee: 'Shop', category: 'Groceries'}, null).map(i => i[0])")
        self.assertEqual(single, ["edit", "markC", "markR", "filterPayee", "filterCategory", "select", "duplicate", "recurring",
                                  "move", "delete"])
        self.assertNotIn("attachments", single)
        locked = {i[0]: (i[1] if len(i) > 1 else None)
                  for i in self.rules("regMenu({status: 'R', payee: 'Shop', category: 'Groceries', sched: 5}, null)")}
        self.assertTrue(locked["move"] and locked["delete"])                # unavailable under the lock
        self.assertNotIn("recurring", locked)                                # already recurring: absent
        self.assertIn("openBill", locked)
        self.assertIn("markU", locked)                                       # (one entry, confirmed)
        self.assertIn("duplicate", locked)                                   # read-only toward the source
        xfer = [i[0] for i in self.rules("regMenu({status: '', payee: 'Card', transfer: true, other: 4}, null)")]
        self.assertNotIn("move", xfer)                                       # transfers are never moved
        self.assertIn("goOther", xfer)
        mass = [i[0] for i in self.rules("regMenu({status: ''}, {on: true, picked: true, count: 3})")]
        self.assertEqual(mass, ["editSelected", "markC", "markR", "selectAll", "clearSelection"])
        for absent in ("delete", "markU", "filterPayee", "filterCategory"):
            self.assertNotIn(absent, mass)
        self.assertIsNone(self.rules("regMenu({status: ''}, {on: true, picked: false, count: 3})"))   # no-op
        self.assertEqual(self.rules("regMenu({status: ''}, {on: true, picked: true, count: 1})")[0], ["edit"])
        js = self.app_js()
        self.assertIn("if (lastPointer === \"touch\" || regUnlocked) return;", js)  # touch: no menu
        self.assertIn('${SEL.keys.size} ${tr("entries selected")}, ${tr("net")} ${signedAmount(selNet(rows), acc)}', js)

    def test_undo_stacks_and_the_navigation_memory(self):
        got = self.rules("(() => { let s = []; for (let i = 1; i <= 7; i++) s = undoPush(s, {op: 'o' + i}); return s.map(x => x.op); })()")
        self.assertEqual(got, ["o3", "o4", "o5", "o6", "o7"])               # depth 5, oldest pushed out
        self.assertEqual(self.rules("[undoLabel('DELETE', '/api/transactions/5'), undoLabel('PUT', '/api/transactions/5'),"
                                    "undoLabel('POST', '/api/transactions/bulk', {ids: [1, 2, 3], changes: {memo: 'x'}}),"
                                    "undoLabel('POST', '/api/transactions/bulk', {ids: [1, 2], changes: {status: 'C'}}),"
                                    "undoLabel('POST', '/api/transactions/5/account'), undoLabel('POST', '/api/bills')]"),
                         ["deletion of register entry", "edit of register entry", "edit of 3 entries",
                          "Mark Cleared on 2 entries", "move to another account", "new scheduled item"])
        js = self.app_js()
        # Per tab, kept across pages for the session; switching environments or signing out clears them.
        self.assertIn('v.tabs[tab] = undoPush(v.tabs[tab], { op, label: undoLabel(method, url, body) });', js)
        self.assertIn("return v && v.env === S.env && v.tabs ? v : { env: S.env, tabs: {} };", js)
        self.assertIn('q("#signOut").onclick = signOutNow;', js)   # (the bar's and the Menu's Sign out share it)
        self.assertRegex(js, r"async function signOutNow\(\) \{\r?\n  if \(!await entryLeave\(\)\) return;\r?\n  undoClearAll\(\);")   # (an entry in progress: asked first)
        self.assertIn('await dialog("Undo", `<p><span>Undo</span> <span>${esc(tr(top.label))}</span>?</p>`', js)
        self.assertIn('if (method === "DELETE" && /^\\/api\\/accounts\\/\\d+/.test(url)) setTimeout(undoPurge, 0);', js)
        # The memory: explicit destinations win, a fresh session has none, a vanished account falls back.
        self.assertEqual(self.rules("navTarget(navRemember({}, 'accounts', '12'), 'accounts')"), "#/accounts/12")
        self.assertEqual(self.rules("navTarget(navRemember(navRemember({}, 'accounts', '12'), 'accounts', ''), 'accounts')"), None)
        self.assertEqual(self.rules("navTarget({accounts: '12'}, 'accounts', (t, s) => s === '13')"), None)
        self.assertEqual(self.rules("navTarget({}, 'reports')"), None)   # (Reports, Settings, Tools: the tab strips' own rules)
        self.assertEqual(self.rules("navRemember({}, 'home', 'x')"), {})
        self.assertIn("const navKey = () => S.me && S.env ? `mt-nav-${S.me.user.id}-${S.env}` : null;", js)   # per person, per environment
        nav = js[js.index("// ---------- the navigation memory (Package D)"):js.index("// Paying a card: one tap fills in")]
        self.assertNotIn("api(", nav)                                        # never written to settings
        self.assertNotIn("localStorage", nav)
        self.assertIn('const a = e.target.closest && e.target.closest("#tabs a[data-tab]");', nav)   # only a tab tapped


class _FakeListen:
    """Stands in for an HTTP server in the network-lock tests (no real port is opened, so no
    firewall question and no exposure)."""
    opened = []

    def __init__(self, app, host, port):
        if host == "::bad":
            raise OSError("no IPv6")
        self.host, self.done = host, threading.Event()
        _FakeListen.opened.append(host)

    def serve_forever(self):
        self.done.wait()

    def shutdown(self):
        self.done.set()

    def server_close(self):
        pass


class NetworkLockTests(unittest.TestCase):
    """1.0.19 Part 1: sharing on the home network only, known by its router."""
    HOME = {"ip": "192.168.1.1", "mac": "aa:bb:cc:dd:ee:01"}

    def setUp(self):
        from moneyapp import netlock
        self.nl = netlock
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.gw = dict(self.HOME)
        self.listeners = netlock.Listeners(_FakeListen, None, 8080)
        self.addCleanup(self.listeners.close)
        self.lock = netlock.NetLock(self.dir, self.listeners, lookup=lambda: dict(self.gw) if self.gw else None,
                                    tailscale=lambda: ["100.101.102.103"], name=lambda: "Home Wi-Fi")

    def save(self, **v):
        with open(os.path.join(self.dir, "network.json"), "w", encoding="utf-8") as f:
            json.dump(v, f)

    def test_reading_the_router(self):
        nl = self.nl
        route = ("IPv4 Route Table\n=====\nActive Routes:\nNetwork Destination        Netmask          Gateway       Interface  Metric\n"
                 "          0.0.0.0          0.0.0.0      10.0.0.1    10.0.0.20     50\n"
                 "          0.0.0.0          0.0.0.0    192.168.4.1   192.168.4.20     35\n")
        self.assertEqual(nl.parse_route_print(route), "192.168.4.1")              # the lowest metric
        arp = ("\nInterface: 192.168.4.20 --- 0x5\n  Internet Address      Physical Address      Type\n"
               "  192.168.4.10          11-22-33-44-55-66     dynamic\n  192.168.4.1           D4-05-DE-95-0F-52     dynamic\n")
        self.assertEqual(nl.parse_neighbours(arp, "192.168.4.1"), "d4:05:de:95:0f:52")
        self.assertIsNone(nl.parse_neighbours(arp, "192.168.4.2"))
        proc = ("Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n"
                "eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\n"
                "eth0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\n")
        self.assertEqual(nl.parse_proc_route(proc), "192.168.1.1")
        parp = ("IP address       HW type     Flags       HW address            Mask     Device\n"
                "192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:01     *        eth0\n")
        self.assertEqual(nl.parse_neighbours(parp, "192.168.1.1"), "aa:bb:cc:dd:ee:01")
        self.assertEqual(nl.parse_bsd_route("   route to: default\ngateway: 192.168.1.254\n"), "192.168.1.254")
        self.assertEqual(nl.parse_neighbours("? (192.168.1.254) at a:b:c:d:e:f on en0 ifscope [ethernet]", "192.168.1.254"),
                         "0a:0b:0c:0d:0e:0f")
        self.assertIsNone(nl.norm_mac("00-00-00-00-00-00"))
        self.assertIsNone(nl.norm_mac("ff:ff:ff:ff:ff:ff"))

    def test_the_decision(self):
        d = self.nl.decide
        home = {"listen_lan": True, "home": dict(self.HOME, label="Home Wi-Fi")}
        self.assertEqual(d({}, self.HOME), "off")
        self.assertEqual(d({"listen_lan": True}, None), "open")                   # no home set: as before
        self.assertEqual(d(home, self.HOME), "home")
        self.assertEqual(d(home, {"ip": "10.1.1.1", "mac": "11:22:33:44:55:66"}), "away")
        self.assertEqual(d(home, None), "away")                                    # no router at all
        # Same address, another box (the router was replaced, or a stranger's default setup): asks.
        self.assertEqual(d(home, {"ip": "192.168.1.1", "mac": "11:22:33:44:55:66"}), "new_router")
        # The network name never decides anything: same name, another router, still paused.
        self.assertEqual(d(dict(home, home=dict(self.HOME, mac="aa:bb:cc:dd:ee:99", label="NETGEAR")),
                           {"ip": "192.168.1.1", "mac": "aa:bb:cc:dd:ee:01", "label": "NETGEAR"}), "new_router")
        hf = self.nl.hosts_for
        self.assertEqual(hf("open"), ["0.0.0.0", "::"])
        self.assertEqual(hf("home"), ["0.0.0.0", "::"])
        self.assertEqual(hf("off", ["100.101.102.103"]), ["127.0.0.1", "::1"])
        self.assertEqual(hf("away", ["100.101.102.103", "192.168.1.5"]), ["127.0.0.1", "::1", "100.101.102.103"])
        self.assertEqual(hf("new_router", ["100.101.102.103"]), ["127.0.0.1", "::1", "100.101.102.103"])

    def test_home_shares_and_elsewhere_pauses(self):
        self.save(listen_lan=True, home=dict(self.HOME, label="Home Wi-Fi"))
        self.assertEqual(self.lock.evaluate(), "home")
        self.assertEqual(set(self.listeners.hosts()), {"0.0.0.0", "::"})
        self.assertTrue(self.lock.remote_allowed("192.168.1.50"))
        self.gw = {"ip": "10.20.0.1", "mac": "66:55:44:33:22:11"}              # a café
        self.assertEqual(self.lock.evaluate(), "away")
        self.assertNotIn("0.0.0.0", self.listeners.hosts())
        self.assertEqual(self.listeners.hosts()[0], "127.0.0.1")
        st = self.lock.status()
        self.assertEqual((st["shared"], st["message"]), (False, "Sharing paused, you're not on your home network"))
        self.assertFalse(self.lock.remote_allowed("10.20.0.33"))
        self.assertTrue(self.lock.remote_allowed("127.0.0.1"))
        # Tailscale is untouched: still listened on and served while paused.
        self.assertIn("100.101.102.103", self.listeners.hosts())
        self.assertTrue(self.lock.remote_allowed("100.101.102.103"))
        self.gw = dict(self.HOME)                                                  # back home: shared again
        self.assertEqual(self.lock.evaluate(), "home")
        self.assertIn("0.0.0.0", self.listeners.hosts())

    def test_a_new_router_pauses_and_asks_never_opens(self):
        self.save(listen_lan=True, home=dict(self.HOME, label="Home Wi-Fi"))
        self.gw = {"ip": "192.168.1.1", "mac": "aa:bb:cc:dd:ee:77"}
        self.assertEqual(self.lock.evaluate(), "new_router")
        st = self.lock.status()
        self.assertFalse(st["shared"])
        self.assertIn("confirm this one as home", st["message"])
        self.assertNotIn("0.0.0.0", self.listeners.hosts())
        self.assertFalse(self.lock.remote_allowed("192.168.1.50"))
        # The router can't be read at all: still paused (fail closed).
        self.gw = None
        self.assertEqual(self.lock.evaluate(), "away")
        self.assertFalse(self.lock.remote_allowed("192.168.1.50"))

    def test_a_network_change_while_running_rebinds_without_a_restart(self):
        self.save(listen_lan=True, home=dict(self.HOME))
        self.lock.INTERVAL = 0.05
        self.lock.evaluate()
        self.lock.start()
        self.addCleanup(self.lock.stop)

        # The listeners as a finished swap left them. The watcher swaps them on its own thread: it
        # closes them all, then opens each address in turn, holding the listeners' lock throughout, so
        # reading under that lock never catches the moment between (no listeners, or only some).
        def settled():
            with self.listeners.lock:
                return self.listeners.hosts()

        def wait_for(ok, secs=10):
            end = time.monotonic() + secs
            while time.monotonic() < end:
                h = settled()
                if ok(h):
                    return h
                time.sleep(0.02)
            return settled()

        self.assertIn("0.0.0.0", settled())
        self.gw = {"ip": "172.16.0.1", "mac": "12:34:56:78:9a:bc"}               # the laptop wakes elsewhere
        hosts = wait_for(lambda h: "0.0.0.0" not in h and "127.0.0.1" in h)
        self.assertNotIn("0.0.0.0", hosts)
        self.assertEqual(hosts[0], "127.0.0.1")
        # A request from the new network arriving before the watcher's turn is judged afresh.
        self.lock.INTERVAL = 60
        self.gw = dict(self.HOME)
        self.lock.evaluate()
        self.gw = {"ip": "172.16.0.1", "mac": "12:34:56:78:9a:bc"}
        self.lock.checked -= 5
        self.assertFalse(self.lock.remote_allowed("172.16.0.40"))

    def test_no_home_set_is_todays_behaviour(self):
        calls = []
        self.lock.lookup = lambda: calls.append(1) or None
        self.save(listen_lan=True)
        self.assertEqual(self.lock.evaluate(), "open")
        self.assertEqual(set(self.listeners.hosts()), {"0.0.0.0", "::"})
        self.assertTrue(self.lock.remote_allowed("10.20.0.33"))
        self.assertEqual(calls, [])                                                # the router isn't even read
        self.save(listen_lan=False)
        self.assertEqual(self.lock.evaluate(), "off")
        self.assertEqual(self.listeners.hosts(), ["127.0.0.1", "::1"])
        self.assertTrue(self.lock.remote_allowed("127.0.0.1"))

    def test_listeners_never_leave_this_computer_without_a_way_in(self):
        l = self.nl.Listeners(_FakeListen, None, 8080)
        self.addCleanup(l.close)
        l.apply(["127.0.0.1", "::bad"])                       # the IPv6 companion is best effort
        self.assertEqual(l.hosts(), ["127.0.0.1"])
        self.assertFalse(l.apply(["127.0.0.1"]))               # same set: nothing reopened
        l.apply(["::bad"])                                     # the first fails: this computer instead
        self.assertEqual(l.hosts(), ["127.0.0.1"])

    def test_settings_set_forget_and_confirm(self):
        system = System(self.dir)
        self.addCleanup(system.close)
        self.system, self.bm = system, BackupManager(system, os.path.join(self.dir, "backups"),
                                                     os.path.join(self.dir, "settings.json"))
        app, base = MoneyTests._serve(self)
        app.netlock = self.lock
        a = Client(base)
        a.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        n = a.call("PUT", "/api/admin/network", {"listen_lan": True})
        self.assertEqual((n["restart_needed"], n["listening_on_network"], n["lock"]["state"]), (False, True, "open"))
        n = a.call("PUT", "/api/admin/network", {"home": "set"})
        self.assertEqual((n["lock"]["state"], n["lock"]["home_label"]), ("home", "Home Wi-Fi"))
        with open(os.path.join(self.dir, "network.json"), encoding="utf-8") as f:
            saved = json.load(f)
        self.assertEqual(saved["home"]["mac"], "aa:bb:cc:dd:ee:01")              # the router, not the name
        self.gw = {"ip": "10.20.0.1", "mac": "66:55:44:33:22:11"}
        self.lock.checked -= 5
        n = a.call("GET", "/api/admin/network")
        self.assertEqual((n["listening_on_network"], n["lock"]["message"]),
                         (False, "Sharing paused, you're not on your home network"))
        # The router replaced at home: asks; confirming makes it home.
        self.gw = {"ip": "192.168.1.1", "mac": "aa:bb:cc:dd:ee:77"}
        self.lock.checked -= 5
        self.assertEqual(a.call("GET", "/api/admin/network")["lock"]["state"], "new_router")
        n = a.call("PUT", "/api/admin/network", {"home": "set"})
        self.assertEqual(n["lock"]["state"], "home")
        n = a.call("PUT", "/api/admin/network", {"home": "forget"})
        self.assertEqual((n["lock"]["state"], n["lock"]["home_set"]), ("open", False))
        self.gw = None
        self.assertEqual(a.status("PUT", "/api/admin/network", {"home": "set"}), 400)   # no router to record
        self.assertEqual(a.status("PUT", "/api/admin/network", {"home": "maybe"}), 400)
        # Started with --host (or Docker): the lock doesn't apply.
        app.host_fixed = True
        self.assertEqual(a.status("PUT", "/api/admin/network", {"home": "set"}), 400)
        self.assertNotIn("lock", a.call("GET", "/api/admin/network"))


class MigrateTests(unittest.TestCase):
    """Moving in from another program: one file with every account."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.st = self.system.store(1)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    @staticmethod
    def b64(text, enc="utf-8"):
        return base64.b64encode(text.encode(enc)).decode()

    def bal(self, name):
        return next(a["balance"] for a in self.st.accounts() if a["name"] == name)

    def test_qif_moneydance(self):
        """Moneydance's "All accounts" QIF turns the account list mode on and never off: each
        account header is still followed by that account's own entries."""
        text = ("!Option:AutoSwitch\n"
                "!Account\nNMortgage\nTOth L\n^\n!Type:Oth L\nD01/01/2026\nT-200,000.00\nPOpening Balance\nL[Mortgage]\n^\n"
                "D02/01/2026\nT1,000.00\nPPayment\nL[Checking]\n^\n"
                "!Account\nNChecking\nTBank\n^\n!Type:Bank\nD01/01/2026\nT5,000.00\nPOpening Balance\nL[Checking]\n^\n"
                "D02/01/2026\nT-1,000.00\nPPayment\nL[Mortgage]\n^\nD02/03/2026\nT-45.10\nPGrocer\nLGroceries\n^\n"
                "!Account\nNSavings\nTBank\n^\n!Type:Bank\nD01/01/2026\nT2,500.00\nPOpening Balance\nL[Savings]\n^\n")
        from moneyapp import migrate
        accounts, _kinds, _skipped = migrate.parse_qif_all(text)
        self.assertEqual(sorted(accounts), ["Checking", "Mortgage", "Savings"])
        self.assertEqual(accounts["Checking"]["opening"], 500000)
        self.assertEqual(len(accounts["Checking"]["rows"]), 2)
        self.assertEqual(accounts["Savings"]["type"], "Savings")
        self.assertEqual(accounts["Mortgage"]["opening"], -20000000)

    def test_qif_investment_account(self):
        """An investment account (a Roth IRA in Moneydance) comes in, with the transfers into it,
        though its buys and dividends aren't brought in."""
        import base64
        from moneyapp import migrate
        text = ("!Option:AutoSwitch\n"
                "!Account\nNChecking\nTBank\n^\n!Type:Bank\nD01/01/2026\nT5,000.00\nPOpening Balance\nL[Checking]\n^\n"
                "D02/01/2026\nT-500.00\nPRoth contribution\nL[Roth IRA]\n^\n"
                "!Account\nNRoth IRA\nTInvst\n^\n!Type:Invst\nD02/01/2026\nNXIn\nT500.00\nL[Checking]\n$500.00\n^\n"
                "D02/02/2026\nNBuy\nYTotal Market Fund\nI100\nQ5\nT500.00\n^\n")
        accounts, _k, skipped = migrate.parse_qif_all(text)
        self.assertEqual(accounts["Roth IRA"]["type"], "Retirement")
        self.assertEqual(skipped["investment entries"], 1)   # the buy (the transfer in pairs with checking's)
        data = base64.b64encode(text.encode()).decode()
        p = migrate.preview(self.st, [{"filename": "moneydance.qif", "content": data}])
        self.assertEqual(sorted(a["name"] for a in p["accounts"]), ["Checking", "Roth IRA"])
        self.assertFalse(p.get("missing"))
        migrate.bring_in(self.st, [{"filename": "moneydance.qif", "content": data}], {})
        self.assertEqual(self.bal("Roth IRA"), 50000)
        self.assertEqual(self.bal("Checking"), 450000)

    def test_qif_hsa(self):
        """An HSA by its name comes in as Savings, marked as an HSA, also when the program kept it as
        investments; a cash management account as Checking; a mortgage as a Loan. Dividends and
        interest in investment-format entries come across as income."""
        import base64
        from moneyapp import migrate
        text = ("!Account\nNWork HSA\nTBank\n^\n!Type:Bank\nD01/01/2026\nT800.00\nPOpening Balance\nL[Work HSA]\n^\n"
                "!Account\nNFidelity HSA\nTInvst\n^\n!Type:Invst\nD01/02/2026\nNXIn\nT1,200.00\nPOpening Balance\n"
                "L[Fidelity HSA]\n^\nD01/05/2026\nNBuy\nT100.00\n^\nD01/31/2026\nNDiv\nYGovernment Money Market\nT3.12\n^\n"
                "!Account\nNFidelity Cash Management Account\nTInvst\n^\n!Type:Invst\nD01/01/2026\nNXIn\nT2,000.00\n"
                "L[Fidelity Cash Management Account]\n^\nD01/31/2026\nNIntInc\nT1.05\n^\n"
                "!Account\nNMortgage\nTOth L\n^\n!Type:Oth L\nD01/01/2026\nT-200,000.00\nPOpening Balance\nL[Mortgage]\n^\n")
        data = base64.b64encode(text.encode()).decode()
        migrate.bring_in(self.st, [{"filename": "hsa.qif", "content": data}], {})
        accs = {a["name"]: a for a in self.st.accounts()}
        self.assertEqual((accs["Work HSA"]["type"], accs["Work HSA"]["details"].get("hsa")), ("Savings", True))
        self.assertEqual((accs["Fidelity HSA"]["type"], accs["Fidelity HSA"]["details"].get("hsa")), ("Savings", True))
        self.assertEqual(self.bal("Fidelity HSA"), 120312)                  # opening + the dividend
        self.assertEqual(accs["Fidelity Cash Management Account"]["type"], "Checking")
        self.assertEqual(self.bal("Fidelity Cash Management Account"), 200105)
        self.assertEqual(accs["Mortgage"]["type"], "Loan")
        div = self.st.q1("SELECT c.name FROM transactions t JOIN categories c ON c.id=t.category_id WHERE t.amount=312")
        self.assertEqual(div["name"], "Dividends")

    def test_qif_all_accounts(self):
        from moneyapp import migrate
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "samples", "money-export.qif")
        with open(path, encoding="utf-8") as f:
            data = self.b64(f.read(), "cp1252")
        p = migrate.preview(self.st, [{"filename": "money-export.qif", "content": data}])
        acc = {a["name"]: a for a in p["accounts"]}
        self.assertEqual(p["format"], "QIF")
        self.assertEqual(set(acc), {"Main Checking", "Store Card", "Vacation Savings"})
        self.assertEqual((acc["Store Card"]["type"], acc["Vacation Savings"]["type"]), ("Credit Card", "Savings"))
        self.assertEqual(acc["Main Checking"]["opening"], 100000)
        self.assertEqual(acc["Main Checking"]["balance"], 274785)
        self.assertEqual(acc["Main Checking"]["splits"], 1)
        self.assertIn("Salary", p["new_categories"])
        self.assertIn("Home:Repairs", p["new_categories"])
        self.assertEqual(self.st.accounts(), [])   # a preview changes nothing
        out = migrate.bring_in(self.st, [{"filename": "money-export.qif", "content": data}], {})
        self.assertEqual(out["accounts"], 3)
        self.assertEqual(out["transfers"], 2)       # listed in both accounts, made once
        self.assertEqual(out["unmatched_transfers"], 0)
        self.assertEqual(self.bal("Main Checking"), 274785)
        self.assertEqual(self.bal("Store Card"), -12500)
        self.assertEqual(self.bal("Vacation Savings"), 30000)
        cats = {c["full_name"]: c for c in self.st.categories()}
        self.assertEqual(cats["Salary"]["kind"], "income")
        self.assertEqual(cats["Home : Repairs"]["kind"], "expense")
        # The split stays one entry of two parts; cleared/reconciled marks come along.
        chk = next(a["id"] for a in self.st.accounts() if a["name"] == "Main Checking")
        tx = self.st.transactions(account_id=chk, limit=100)
        grp = [t for t in tx if t["group_id"]]
        self.assertEqual(sorted(t["amount"] for t in grp), [-10000, -5000])
        self.assertEqual(next(t for t in tx if t["payee"] == "Corner Market")["status"], "C")
        # Bringing the same file into the same accounts again adds nothing.
        ids = {a["name"]: a["id"] for a in self.st.accounts()}
        again = migrate.bring_in(self.st, [{"filename": "money-export.qif", "content": data}],
                                 {k: {"to": ids[k]} for k in ids})
        self.assertEqual(again["accounts"], 0)
        self.assertEqual(self.bal("Main Checking"), 274785)
        # Leaving an account out: its transfers are kept as plain entries with a note.
        st2 = self.system.store(self.system.create_env(self.system.create_user("sam", "long-password-1"), "Other"))
        out = migrate.bring_in(st2, [{"filename": "money-export.qif", "content": data}], {"Vacation Savings": {"to": "skip"}})
        self.assertEqual(out["unmatched_transfers"], 1)
        self.assertEqual(len(st2.accounts()), 2)

    def test_money_one_file_per_account(self):
        """Microsoft Money exports one account per QIF file: chosen together, each account
        takes its real name from its opening balance, and transfers pair across files.
        A name that differs between files is matched by hand (aliases)."""
        from moneyapp import migrate
        chk = ("!Type:Bank\nD1/1'26\nT500.00\nPOpening Balance\nL[Joint Checking]\n^\n"
               "D2/3'26\nT-75.00\nPTo savings\nL[Rainy Day]\n^\n"
               "D2/9'26\nT-20.00\nPTo the old card\nL[Old Visa]\n^\n")
        sav = "!Type:Bank\nD1/1'26\nT1,000.00\nPOpening Balance\nL[Rainy Day]\n^\nD2/3'26\nT75.00\nPFrom checking\nL[Joint Checking]\n^\n"
        visa = "!Type:CCard\nD1/1'26\nT-40.00\nPOpening Balance\nL[Visa Card]\n^\nD2/9'26\nT20.00\nPPayment\nL[Joint Checking]\n^\n"
        files = [{"filename": "checking.qif", "content": self.b64(chk, "cp1252")},
                 {"filename": "savings.qif", "content": self.b64(sav)}, {"filename": "card.qif", "content": self.b64(visa)}]
        p = migrate.preview(self.st, files)
        self.assertEqual({a["name"] for a in p["accounts"]}, {"Joint Checking", "Rainy Day", "Visa Card"})
        self.assertEqual(p["missing_transfer_accounts"], [{"name": "Old Visa", "count": 1}])
        out = migrate.bring_in(self.st, files, {}, {"Old Visa": "Visa Card"})
        self.assertEqual((out["transfers"], out["unmatched_transfers"]), (2, 0))
        self.assertEqual(self.bal("Joint Checking"), 50000 - 7500 - 2000)
        self.assertEqual(self.bal("Rainy Day"), 107500)
        self.assertEqual(self.bal("Visa Card"), -2000)

    def test_csv_exports(self):
        from moneyapp import migrate
        ynab = ('"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"\n'
                '"Checking","","01/02/2026","Corner Market","Everyday: Groceries","Everyday","Groceries","","$42.10","$0.00","Cleared"\n'
                '"Checking","","01/03/2026","Transfer : Savings","","","","","$100.00","$0.00","Cleared"\n'
                '"Savings","","01/03/2026","Transfer : Checking","","","","","$0.00","$100.00","Cleared"\n'
                '"Checking","","01/01/2026","Starting Balance","Inflow: Ready to Assign","Inflow","Ready to Assign","","$0.00","$500.00","Reconciled"\n')
        out = migrate.bring_in(self.st, [{"filename": "ynab.csv", "content": self.b64(ynab)}], {})
        self.assertEqual((out["accounts"], out["transfers"]), (2, 1))
        self.assertEqual(self.bal("Checking"), 50000 - 4210 - 10000)
        self.assertEqual(self.bal("Savings"), 10000)
        # "Everyday: Groceries" finds the Groceries category already here rather than making another.
        chk = next(a["id"] for a in self.st.accounts() if a["name"] == "Checking")
        self.assertEqual(next(t for t in self.st.transactions(account_id=chk, limit=20) if t["payee"] == "Corner Market")["category_name"], "Groceries")
        # Mint: positive amounts with debit/credit; card payments paired across accounts.
        st2 = self.system.store(self.system.create_env(self.system.create_user("sam", "long-password-1"), "Mint"))
        mint = ('"Date","Description","Original Description","Amount","Transaction Type","Category","Account Name","Labels","Notes"\n'
                '"1/05/2026","Visa Payment","VISA PMT","250.00","debit","Credit Card Payment","Everyday Checking","",""\n'
                '"1/06/2026","Payment Thank You","PAYMENT","250.00","credit","Credit Card Payment","Rewards Visa","",""\n'
                '"1/07/2026","Coffee","COFFEE","4.50","debit","Coffee Shops","Rewards Visa","",""\n')
        out = migrate.bring_in(st2, [{"filename": "mint.csv", "content": self.b64(mint)}], {})
        self.assertEqual(out["transfers"], 1)
        bal = {a["name"]: a for a in st2.accounts()}
        self.assertEqual(bal["Rewards Visa"]["type"], "Credit Card")
        self.assertEqual(bal["Rewards Visa"]["balance"], 25000 - 450)
        self.assertEqual(bal["Everyday Checking"]["balance"], -25000)
        # GnuCash: one row per split; opening balances from Equity; a two-way split.
        st3 = self.system.store(self.system.create_env(self.system.create_user("kim", "long-password-1"), "Gnu"))
        gnu = ('"Date","Transaction ID","Number","Description","Notes","Commodity/Currency","Void Reason","Action","Memo","Full Account Name","Account Name","Amount With Sym","Amount Num.","Value With Sym","Value Num.","Reconcile","Reconcile Date","Rate/Price"\n'
               '"01/01/2026","t1","","Opening","","USD","","","","Assets:Current Assets:Checking Account","Checking Account","$1,000.00","1,000.00","","1,000.00","n","",""\n'
               '"01/01/2026","t1","","Opening","","USD","","","","Equity:Opening Balances","Opening Balances","-$1,000.00","-1,000.00","","-1,000.00","n","",""\n'
               '"01/04/2026","t2","101","Grocer","","USD","","","","Assets:Current Assets:Checking Account","Checking Account","-$60.00","-60.00","","-60.00","c","",""\n'
               '"01/04/2026","t2","","Grocer","","USD","","","food","Expenses:Groceries","Groceries","$40.00","40.00","","40.00","n","",""\n'
               '"01/04/2026","t2","","Grocer","","USD","","","home","Expenses:Household","Household","$20.00","20.00","","20.00","n","",""\n'
               '"01/09/2026","t3","","Pay card","","USD","","","","Assets:Current Assets:Checking Account","Checking Account","-$30.00","-30.00","","-30.00","n","",""\n'
               '"01/09/2026","t3","","Pay card","","USD","","","","Liabilities:Credit Card","Credit Card","$30.00","30.00","","30.00","n","",""\n')
        p = migrate.preview(st3, [{"filename": "gnucash.csv", "content": self.b64(gnu)}])
        self.assertEqual(p["format"], "GnuCash")
        out = migrate.bring_in(st3, [{"filename": "gnucash.csv", "content": self.b64(gnu)}], {})
        bal = {a["name"]: a for a in st3.accounts()}
        self.assertEqual(bal["Checking Account"]["balance"], 100000 - 6000 - 3000)
        self.assertEqual(bal["Credit Card"]["balance"], 3000)
        self.assertEqual(out["transfers"], 1)
        self.assertEqual(len([t for t in st3.transactions(account_id=bal["Checking Account"]["id"], limit=50) if t["group_id"]]), 2)
        # A CSV without an Account column is pointed to the per-account import.
        with self.assertRaises(ApiError):
            migrate.preview(st3, [{"filename": "bank.csv", "content": self.b64("Date,Amount\n2026-01-01,5\n")}])


class MoveAccountsTests(unittest.TestCase):
    """Moving shared accounts from Personal to a Household environment two people own."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_move_to_household(self):
        from moneyapp import moveacct
        sy = self.system
        me = sy.create_user("alex", "long-password-1")
        tati = sy.create_user("tati", "long-password-2")
        home = sy.create_env(me, "Household")
        sy.set_member(home, "tati", "owner")
        p, h = sy.store(1), sy.store(home)
        mine = p.save_account({"name": "My Checking", "type": "Checking", "opening_balance": "100", "opening_date": "2026-01-01"})
        joint = p.save_account({"name": "Joint Checking", "type": "Checking", "opening_balance": "1000", "opening_date": "2026-01-01"})
        pet = p.save_category({"name": "Pets", "kind": "expense"})
        visa = p.save_account({"name": "Joint Visa", "type": "Credit Card", "opening_date": "2026-01-01",
                               "details": {"due_day": 5, "auto_pay": True, "pay_from_account_id": joint, "pay_mode": "fixed",
                                           "pay_amount": "100", "purpose_category_id": pet}})
        p.save_transaction({"account_id": mine, "date": "2026-02-01", "amount": "-500", "transfer_account_id": joint,
                            "payee": "To joint"})
        p.save_transaction({"account_id": visa, "date": "2026-02-03", "amount": "-60", "payee": "Vet"})   # Pets, by its purpose
        p.save_transaction({"account_id": joint, "date": "2026-02-05", "amount": "-100", "transfer_account_id": visa,
                            "payee": "Visa payment"})
        p.save_bill({"kind": "transfer", "payee": "Monthly to joint", "account_id": mine, "to_account_id": joint,
                     "amount": "200", "frequency": "Monthly", "next_date": "2026-03-01"})
        sid = sy.request_share(me, 1, joint, "tati", "edit")
        sy.approve_share(tati, sid, home)
        bal = lambda st, n: next(a["balance"] for a in st.accounts() if a["name"] == n)
        before = {n: bal(p, n) for n in ("My Checking", "Joint Checking", "Joint Visa")}

        plan = moveacct.plan(sy, me, 1, home, [joint, visa])
        self.assertEqual(plan["transfers_to_staying"], [{"moving": "Joint Checking", "staying": "My Checking", "count": 1}])
        self.assertEqual(plan["shares_ending"], 1)
        with self.assertRaises(ApiError):   # only an owner of both may move
            moveacct.plan(sy, tati, 1, home, [joint])
        out = moveacct.move(sy, me, 1, home, [joint, visa])
        self.assertEqual(out["connections_made"], 1)

        # Gone from Personal, in Household, balances the same.
        self.assertEqual([a["name"] for a in p.accounts()], ["My Checking"])
        self.assertEqual({a["name"] for a in h.accounts()}, {"Joint Checking", "Joint Visa"})
        self.assertEqual(bal(p, "My Checking"), before["My Checking"])
        self.assertEqual(bal(h, "Joint Checking"), before["Joint Checking"])
        self.assertEqual(bal(h, "Joint Visa"), before["Joint Visa"])
        # The card payment between two moved accounts is still a plain transfer; the card
        # keeps its payment schedule and its purpose (the category came along).
        hj = next(a for a in h.accounts() if a["name"] == "Joint Checking")
        hv = next(a for a in h.accounts() if a["name"] == "Joint Visa")
        pay = next(t for t in h.transactions(account_id=hj["id"]) if t["payee"] == "Visa payment")
        self.assertEqual(pay["transfer_account_id"], hv["id"])
        self.assertEqual(hv["details"]["pay_from_account_id"], hj["id"])
        self.assertEqual(h.q1("SELECT * FROM bills WHERE card_account_id=?", (hv["id"],))["account_id"], hj["id"])
        self.assertEqual(next(c for c in h.categories() if c["id"] == hv["details"]["purpose_category_id"])["name"], "Pets")
        self.assertEqual(next(t for t in h.transactions(account_id=hv["id"]) if t["payee"] == "Vet")["category_name"], "Pets")
        # The transfer from my personal checking is now a transfer between environments.
        mine_tx = next(t for t in p.transactions(account_id=mine) if t["payee"] == "To joint")
        self.assertTrue(mine_tx["xlink_id"])
        self.assertIsNone(mine_tx["transfer_id"])
        other = h.q1("SELECT * FROM transactions WHERE id=?", (mine_tx["xtx_id"],))
        self.assertEqual((other["account_id"], other["amount"], other["xtx_id"]), (hj["id"], 50000, mine_tx["id"]))
        sy.decorate(1, [mine_tx])
        self.assertEqual(mine_tx["category_label"], "Transfer to Joint Checking (Household)")
        # Deleting one side of it removes the other (it's tied across environments).
        sy.detach_cross(1, mine_tx["id"])
        self.assertIsNone(h.q1("SELECT 1 FROM transactions WHERE id=?", (other["id"],)))
        # The scheduled transfer from my checking now goes across to Household.
        b = p.q1("SELECT * FROM bills WHERE payee='Monthly to joint'")
        self.assertTrue(b["x_link_id"])
        self.assertIsNone(b["to_account_id"])
        self.assertEqual(b["x_label"], "Joint Checking (Household)")
        # The share into Household ended: the account lives there now.
        self.assertEqual(sy.q1("SELECT status FROM shares WHERE id=?", (sid,))["status"], "ended")
        # Tati, an owner of Household, owns them now.
        self.assertEqual(sy.role(tati, home), "owner")

    def test_loan_moves_with_its_payer(self):
        from moneyapp import moveacct, loans
        sy = self.system
        me = sy.create_user("alex", "long-password-1")
        home = sy.create_env(me, "Household")
        p = sy.store(1)
        chk = p.save_account({"name": "Chk", "type": "Checking", "opening_balance": "5000"})
        lid = loans.save(p, {"name": "Car", "original_amount": "10000", "apr": "5", "payments_per_year": 12,
                             "num_payments": 36, "first_payment": "2026-02-01", "pay_from_account_id": chk})
        with self.assertRaises(ApiError):
            moveacct.plan(sy, me, 1, home, [lid])
        moveacct.move(sy, me, 1, home, [lid, chk])
        h = sy.store(home)
        self.assertEqual({a["name"] for a in h.accounts()}, {"Chk", "Car"})
        self.assertTrue(h.q1("SELECT 1 FROM loans"))


class FieldErrorTests(unittest.TestCase):
    """A refused save names the field it's about, so the screen can point at it."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.st = self.system.store(1)

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def field_of(self, data):
        with self.assertRaises(ApiError) as cm:
            self.st.save_account(data)
        return cm.exception.field

    def test_fields(self):
        chk = self.st.save_account({"name": "Chk", "type": "Checking"})
        card = {"name": "Card", "type": "Credit Card"}
        self.assertEqual(self.field_of({"name": " ", "type": "Checking"}), "name")
        self.assertEqual(self.field_of({**card, "opening_balance": "abc"}), "opening_balance")
        self.assertEqual(self.field_of({**card, "details": {"auto_pay": True}}), "due_day")
        self.assertEqual(self.field_of({**card, "details": {"auto_pay": True, "due_day": 5}}), "pay_from_account_id")
        self.assertEqual(self.field_of({**card, "details": {"auto_pay": True, "due_day": 5, "pay_from_account_id": chk,
                                                            "pay_mode": "fixed"}}), "pay_amount")
        self.assertEqual(self.field_of({**card, "details": {"statement_day": 40}}), "statement_day")
        self.assertEqual(self.field_of({**card, "details": {"website": "not a site"}}), "website")


class LastDayTests(unittest.TestCase):
    """Day 31 on a card means the last day of each month."""

    def test_day_31_is_the_last_day(self):
        S = Store
        self.assertEqual(S.last_closing(31, dt.date(2026, 3, 15)), dt.date(2026, 2, 28))
        self.assertEqual(S.last_closing(31, dt.date(2028, 3, 1)), dt.date(2028, 2, 29))
        self.assertEqual(S.last_closing(31, dt.date(2026, 4, 30)), dt.date(2026, 4, 30))
        self.assertEqual(S.last_closing(30, dt.date(2026, 3, 1)), dt.date(2026, 2, 28))
        # 29 and 30 in February: its last day (28, or 29 in a leap year).
        self.assertEqual(S.last_closing(29, dt.date(2026, 3, 1)), dt.date(2026, 2, 28))
        self.assertEqual(S.last_closing(29, dt.date(2028, 3, 1)), dt.date(2028, 2, 29))
        self.assertEqual(S.last_closing(30, dt.date(2028, 3, 1)), dt.date(2028, 2, 29))
        self.assertEqual(next_occurrence(dt.date(2026, 1, 30), "Monthly", 30), dt.date(2026, 2, 28))
        self.assertEqual(next_occurrence(dt.date(2026, 2, 28), "Monthly", 30), dt.date(2026, 3, 30))
        self.assertEqual(next_occurrence(dt.date(2026, 1, 29), "Monthly", 29), dt.date(2026, 2, 28))
        self.assertEqual(next_occurrence(dt.date(2026, 2, 28), "Monthly", 29), dt.date(2026, 3, 29))
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        system = System(d)
        self.addCleanup(system.close)
        st = system.store(1)
        self.assertEqual(st._next_due(31, dt.date(2026, 4, 10)), dt.date(2026, 4, 30))
        self.assertEqual(st._next_due(31, dt.date(2026, 2, 1)), dt.date(2026, 2, 28))
        # The card's scheduled payment keeps to the last day after a short month.
        chk = st.save_account({"name": "Chk", "type": "Checking"})
        card = st.save_account({"name": "Card", "type": "Credit Card", "details": {
            "due_day": 31, "auto_pay": True, "pay_from_account_id": chk, "pay_mode": "fixed", "pay_amount": "50"}})
        bill = st.q1("SELECT * FROM bills WHERE card_account_id=?", (card,))
        self.assertEqual(bill["anchor_day"], 31)
        self.assertEqual(next_occurrence(dt.date(2026, 2, 28), "Monthly", 31), dt.date(2026, 3, 31))
        self.assertEqual(next_occurrence(dt.date(2026, 3, 31), "Monthly", 31), dt.date(2026, 4, 30))


class UpdateTests(unittest.TestCase):
    """Checking GitHub for a newer release, and installing it (GitHub and the setup are faked)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def fake(self, version, setup=b"setup bytes", sha=None):
        import hashlib
        sha = sha or hashlib.sha256(setup).hexdigest()
        base = "https://github.com/MoneyThistle/MoneyThistle/releases/download"
        rel = {"tag_name": f"v{version}", "html_url": "https://github.com/MoneyThistle/MoneyThistle/releases/tag/v" + version,
               "body": "What changed", "published_at": "2026-12-01T10:00:00Z",
               "assets": [{"name": f"MoneyThistle-Setup-{version}.exe", "browser_download_url": f"{base}/setup.exe"},
                          {"name": f"MoneyThistle-Setup-{version}.exe.sha256", "browser_download_url": f"{base}/setup.sha256"}]}
        calls = []

        def get(url, timeout=20, limit=None):
            calls.append(url)
            if url.endswith("/releases/latest"):
                return json.dumps(rel).encode()
            if url.endswith("setup.sha256"):
                return f"{sha}  MoneyThistle-Setup-{version}.exe".encode()
            if url.endswith("setup.exe"):
                return setup
            raise OSError("no such address")
        return get, calls

    def test_check_and_install(self):
        from moneyapp import updates
        from moneyapp.version import VERSION
        major = int(VERSION.split(".")[0])
        get, calls = self.fake(f"{major + 1}.0.0")
        up = updates.Updater(self.dir, get=get, kind="windows")
        launched = []
        up.launch = launched.append
        st = up.check()
        self.assertTrue(st["available"] and st["can_install"])
        self.assertEqual(st["latest"], f"{major + 1}.0.0")
        # Once a day: a second check doesn't ask again (unless forced).
        n = len(calls)
        up.check()
        self.assertEqual(len(calls), n)
        # Remembered across starts.
        self.assertTrue(updates.Updater(self.dir, get=get, kind="windows").status()["available"])
        r = up.install()
        self.assertEqual(r["version"], f"{major + 1}.0.0")
        self.assertTrue(launched[0].endswith(f"MoneyThistle-Setup-{major + 1}.0.0.exe"))
        with open(launched[0], "rb") as f:
            self.assertEqual(f.read(), b"setup bytes")
        shutil.rmtree(os.path.dirname(launched[0]), ignore_errors=True)
        with self.assertRaises(ApiError):   # once at a time
            up.install()

    def test_refused_when_the_checksum_differs(self):
        from moneyapp import updates
        get, _ = self.fake("99.0.0", sha="0" * 64)
        up = updates.Updater(self.dir, get=get, kind="windows")
        up.launch = lambda exe: self.fail("must not run")
        up.check()
        with self.assertRaises(ApiError):
            up.install()
        self.assertFalse(up.status()["installing"])

    def test_docker_and_settings(self):
        from moneyapp import updates
        from moneyapp.version import VERSION
        get, calls = self.fake(VERSION)
        up = updates.Updater(self.dir, get=get, kind="docker")
        st = up.check()
        self.assertFalse(st["available"])                  # the same version: up to date
        with self.assertRaises(ApiError):
            up.save_settings({"auto": True})              # Docker updates the container itself
        up.save_settings({"check": False})
        n = len(calls)
        self.assertFalse(up.check()["check"])
        self.assertEqual(len(calls), n)                   # turned off: GitHub isn't asked
        get2, _ = self.fake("99.0.0")
        up2 = updates.Updater(self.dir, get=get2, kind="docker")
        st = up2.check(force=True)
        self.assertTrue(st["available"])
        self.assertFalse(st["can_install"])               # shown how, not installed
        # GitHub unreachable: said so, nothing breaks.
        up3 = updates.Updater(self.dir, get=lambda *a, **k: (_ for _ in ()).throw(OSError("offline")), kind="source")
        self.assertEqual(up3.check(force=True)["error"], "unreachable")


class DataFolderTests(unittest.TestCase):
    """Where a copy started without --data keeps its money files."""

    def test_fresh_install_uses_the_person_s_app_data_folder(self):
        import main
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        prog = os.path.join(tmp, "program")
        os.makedirs(prog)
        old_file, old_cwd, old_env = main.__file__, os.getcwd(), os.environ.pop("DATA_DIR", None)
        self.addCleanup(os.chdir, old_cwd)
        self.addCleanup(setattr, main, "__file__", old_file)
        if old_env is not None:
            self.addCleanup(os.environ.__setitem__, "DATA_DIR", old_env)
        main.__file__ = os.path.join(prog, "main.py")
        os.chdir(prog)
        # Fresh: nothing beside the program, so the per-person folder.
        self.assertEqual(main.default_data_dir(), main.user_data_dir())
        self.assertIn("oney", os.path.basename(main.user_data_dir()))   # MoneyThistle / moneythistle
        # An existing copy with a data folder beside the program keeps it.
        os.makedirs(os.path.join(prog, "data"))
        open(os.path.join(prog, "data", "system.db"), "wb").close()
        self.assertEqual(os.path.normcase(main.default_data_dir()), os.path.normcase(os.path.join(prog, "data")))
        # DATA_DIR (Docker's /data) always wins.
        os.environ["DATA_DIR"] = os.path.join(tmp, "elsewhere")
        self.addCleanup(os.environ.pop, "DATA_DIR", None)
        self.assertEqual(main.default_data_dir(), os.path.join(tmp, "elsewhere"))


class PackageITests(unittest.TestCase):
    """Package I, Nova's audit of 1.0.21: value snapshots (41), import corrections (42), direction is
    chosen never signed (47/49), times in UTC shown in each person's zone (46), the SMTP row (45)
    and the Looking ahead list (48)."""
    setUp, tearDown, day, cat, acct, serve, req = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, RegisterActionTests.serve, RegisterActionTests.req)

    def value_acct(self, name="Brokerage", opening="1000"):
        return self.st.save_account({"name": name, "type": "Investment", "opening_balance": opening,
                                     "opening_date": self.day(-60)})

    def bal(self, aid):
        return next(a for a in self.st.accounts() if a["id"] == aid)

    def node(self, script):
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        out = subprocess.run([node, "-e", script], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    # ----- 1. value accounts hold snapshots --------------------------------------------------
    def test_backdated_value_leaves_the_latest_dated_value(self):
        st = self.st
        acc = self.value_acct()
        st.update_value(acc, self.day(-1), "2100")
        st.update_value(acc, self.day(-10), "1900")        # typed later, dated earlier
        self.assertEqual(self.bal(acc)["balance_today"], 210000)   # not 2,000: the latest-dated value
        self.assertEqual(self.bal(acc)["balance"], 210000)
        self.assertEqual(st.balance_on(acc, self.day(-5)), 190000)
        self.assertEqual(st.balance_on(acc, self.day(-30)), 100000)
        self.assertEqual(self.bal(acc)["value_date"], self.day(-1))
        # The entries state values; nothing derived is stored (amount 0), the change is worked out when shown.
        rows = st.q("SELECT date, amount, value_cents FROM transactions WHERE account_id=? ORDER BY date", (acc,))
        self.assertEqual([(r["amount"], r["value_cents"]) for r in rows], [(0, 190000), (0, 210000)])
        reg = {r["date"]: r for r in st.transactions(account_id=acc)}
        self.assertEqual((reg[self.day(-10)]["value"], reg[self.day(-10)]["amount"], reg[self.day(-10)]["running_balance"]),
                         (190000, 90000, 190000))
        self.assertEqual((reg[self.day(-1)]["amount"], reg[self.day(-1)]["running_balance"]), (20000, 210000))
        # Chart (net worth over time) reads the same snapshots.
        self.assertEqual(st.net_worth_history(1, [acc])[-1]["net_worth"], 210000)
        # Money moved in after the latest value counts on top of it.
        st.save_transaction({"account_id": acc, "date": self.day(0), "payee": "Contribution", "amount": "50"})
        self.assertEqual(self.bal(acc)["balance_today"], 215000)
        # The same date again replaces that date's value; a future value is refused.
        st.update_value(acc, self.day(-1), "2200")
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM transactions WHERE account_id=? AND date=? AND value_cents IS NOT NULL",
                               (acc, self.day(-1)))["n"], 1)
        self.assertEqual(self.bal(acc)["balance_today"], 225000)
        with self.assertRaises(ApiError):
            st.update_value(acc, self.day(1), "5000")
        # A register entry in Change in Value is refused there: values go through Update value.
        with self.assertRaises(ApiError):
            st.save_transaction({"account_id": acc, "date": self.day(-2), "amount": "-5", "category_id": st._value_category()})
        # Editing a value entry changes the value it states (a value, never a sign).
        vid = st.q1("SELECT id FROM transactions WHERE account_id=? AND date=? AND value_cents IS NOT NULL", (acc, self.day(-10)))["id"]
        with self.assertRaises(ApiError):   # (since finding 76: a value is never negative; refused, not flipped)
            st.save_transaction({"account_id": acc, "value": "-1800"}, vid)
        st.save_transaction({"account_id": acc, "value": "1800"}, vid)
        self.assertEqual(st.balance_on(acc, self.day(-5)), 180000)

    def test_two_values_on_the_newest_date_take_the_one_recorded_last(self):
        st = self.st
        acc = self.value_acct()
        cid = st._value_category()
        for v in (300000, 310000):   # (two on one date: as an import or an undo could leave them)
            st.db.execute("INSERT INTO transactions(account_id,date,payee,category_id,amount,created,value_cents) "
                          "VALUES(?,?,'',?,0,'',?)", (acc, self.day(-2), cid, v))
        st.db.commit()
        self.assertEqual(self.bal(acc)["balance_today"], 310000)
        self.assertEqual(st.balance_on(acc, self.day(-2)), 310000)

    def test_upgrade_converts_delta_entries_unchanged_to_the_cent(self):
        import sqlite3
        if sqlite3.sqlite_version_info < (3, 35):
            self.skipTest("this SQLite can't drop a column to make an old file")
        st = self.st
        acc = self.value_acct("Old brokerage", "1000.00")
        asset = st.save_account({"name": "House", "type": "Asset", "opening_balance": "250000", "opening_date": self.day(-60)})
        cid = st._value_category()
        rows = [(acc, -50, 12345, cid), (acc, -40, 5000, None), (acc, -40, -3333, cid), (acc, -20, 777, cid),
                (acc, -5, -2500, None), (acc, 3, 1111, cid), (asset, -30, 1500000, cid), (asset, -1, -250001, cid)]
        for a, d, amt, c in rows:   # written the old way: each value entry holds a difference
            st.db.execute("INSERT INTO transactions(account_id,date,payee,category_id,amount,created) VALUES(?,?,?,?,?,'')",
                          (a, self.day(d), "" if c else "Contribution", c, amt))
        st.db.commit()
        dates = [self.day(n) for n in range(-62, 6)]
        before = {a: ([st.balance_on(a, d) for d in dates], self.bal(a)["balance"], self.bal(a)["balance_today"],
                      [r["running_balance"] for r in st.transactions(account_id=a)]) for a in (acc, asset)}
        path = st.path
        self.system.close()
        db = sqlite3.connect(path)
        db.execute("ALTER TABLE transactions DROP COLUMN value_cents")
        db.commit()
        db.close()
        self.system = System(self.dir)
        self.st = st = self.system.store(1)
        for a in (acc, asset):
            after = ([st.balance_on(a, d) for d in dates], self.bal(a)["balance"], self.bal(a)["balance_today"],
                     [r["running_balance"] for r in st.transactions(account_id=a)])
            self.assertEqual(after, before[a])
        # They are snapshots now: the value in effect, the change worked out for showing.
        conv = st.q("SELECT amount, value_cents FROM transactions WHERE account_id=? AND category_id=? ORDER BY date", (acc, cid))
        self.assertEqual([r["amount"] for r in conv], [0, 0, 0, 0])
        self.assertEqual(conv[0]["value_cents"], 100000 + 12345)
        self.assertEqual([r["amount"] for r in st.transactions(account_id=acc) if r.get("value") is not None][::-1],
                         [12345, -3333, 777, 1111])

    # ----- 2. an import correction touches only its own entry --------------------------------
    def test_import_correction_leaves_the_other_leg_alone(self):
        from moneyapp import fileio
        st = self.st
        usd = self.acct("USD checking")
        eur = st.save_account({"name": "Euro savings", "type": "Savings", "opening_balance": "0", "opening_date": self.day(-60),
                               "currency": "EUR"})
        tid = st.save_transaction({"account_id": usd, "date": self.day(-3), "payee": "Transfer savings", "amount": "-100",
                                   "transfer_account_id": eur, "received": "92"})
        st.db.execute("UPDATE transactions SET auto=1 WHERE id=?", (tid,))
        st.db.commit()
        rows = [{"date": self.day(-3), "amount": -10500, "payee": "Transfer savings"}]
        plan = fileio.plan_import(st, usd, rows)
        self.assertEqual(plan[0]["action"], "correct")
        fileio.apply_import(st, usd, rows, plan)
        t = st.q1("SELECT amount, transfer_id FROM transactions WHERE id=?", (tid,))
        self.assertEqual(t["amount"], -10500)
        other = st.q1("SELECT account_id, amount FROM transactions WHERE id=?", (t["transfer_id"],))
        self.assertEqual((other["account_id"], other["amount"]), (eur, 9200))   # 92.00 EUR, untouched
        # Same currency: the correction still applies to its own entry, and only to it.
        sav = self.acct("USD savings")
        tid2 = st.save_transaction({"account_id": usd, "date": self.day(-2), "payee": "Sweep out", "amount": "-40",
                                    "transfer_account_id": sav})
        st.db.execute("UPDATE transactions SET auto=1 WHERE id=?", (tid2,))
        st.db.commit()
        rows = [{"date": self.day(-2), "amount": -4250, "payee": "Sweep out"}]
        fileio.apply_import(st, usd, rows, fileio.plan_import(st, usd, rows))
        t2 = st.q1("SELECT amount, transfer_id FROM transactions WHERE id=?", (tid2,))
        self.assertEqual(t2["amount"], -4250)
        self.assertEqual(st.q1("SELECT amount FROM transactions WHERE id=?", (t2["transfer_id"],))["amount"], 4000)

    # ----- 3. direction is chosen, never signed ----------------------------------------------
    def test_statement_owed_and_in_my_favor(self):
        st = self.st
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        st.save_transaction({"account_id": card, "date": self.day(-20), "payee": "Shop", "amount": "-450"})
        st.enter_statement(card, self.day(-10), "450")             # owed: typed as a value
        self.assertEqual(st.balance_on(card, self.day(-10)), -45000)
        with self.assertRaises(ApiError):                          # a typed minus doesn't flip it: refused (finding 76)
            st.enter_statement(card, self.day(-10), "-450")
        self.assertEqual(st.balance_on(card, self.day(-10)), -45000)
        # Mike's laptop: bought and paid off, then $250 of purchases, then the $1,000 laptop returned.
        lap = st.save_account({"name": "Amex", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-90)})
        for d, payee, amt in ((-80, "Laptop", "-1000"), (-60, "Payment", "1000"), (-40, "Groceries", "-250"),
                              (-30, "Laptop return", "1000")):
            st.save_transaction({"account_id": lap, "date": self.day(d), "payee": payee, "amount": amt})
        self.assertEqual(st.balance_on(lap, self.day(-25)), 75000)
        st.enter_statement(lap, self.day(-25), "750", in_favor=True)
        self.assertEqual(st.balance_on(lap, self.day(-25)), 75000)   # exactly the credit
        st.enter_statement(lap, self.day(-25), "735", in_favor=True)   # (a fee not entered yet)
        self.assertEqual(st.balance_on(lap, self.day(-25)), 73500)
        self.assertEqual(st.account(lap)["details"]["last_statement"]["balance"], -73500)
        p = st.statement_preview(lap, self.day(-25), "750", in_favor=True)
        self.assertEqual(p["entry"], 0)   # (the entry it would replace left out: back to exactly the credit)
        self.assertFalse(p["split_offered"])

    def test_api_deposit_and_payment_are_magnitudes(self):
        self.serve()
        chk = self.acct("Checking")
        tid = self.req("POST", "/api/transactions", {"account_id": chk, "date": self.day(-1), "payee": "Odd", "payment": "-50"})[0]["id"]
        self.assertEqual(self.st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], -5000)   # money out, not in
        # (since finding 76, 2026-12-14: a sign that contradicts the field is refused, not dropped)
        self.assertEqual(self.c.status("POST", "/api/transactions", {"account_id": chk, "date": self.day(-1), "payee": "Odd", "deposit": "-50"}), 400)
        tid = self.req("POST", "/api/transactions", {"account_id": chk, "date": self.day(-1), "payee": "Odd", "deposit": "50"})[0]["id"]
        self.assertEqual(self.st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], 5000)
        card = self.st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        self.st.save_transaction({"account_id": card, "date": self.day(-20), "payee": "Shop", "amount": "-450"})
        self.assertEqual(self.c.status("POST", f"/api/accounts/{card}/statement", {"date": self.day(-10), "balance": "-50"}), 400)
        self.req("POST", f"/api/accounts/{card}/statement", {"date": self.day(-10), "balance": "50"})
        self.assertEqual(self.st.balance_on(card, self.day(-10)), -5000)       # owes 50, never +50
        self.req("POST", f"/api/accounts/{card}/statement", {"date": self.day(-10), "balance": "50", "in_favor": True})
        self.assertEqual(self.st.balance_on(card, self.day(-10)), 5000)

    def test_amount_fields_take_values_only(self):
        js = RegisterFilterTests.app_js(self)
        part = js[js.index("const AMOUNT_SEL"):js.index("const isAmountField")]
        got = self.node(part + "\nconsole.log(JSON.stringify(['-50', '+1,234.56', '$ 1 234.56-', '(45.00)', '12,50', 'abc']"
                               ".map(amountClean)));")
        self.assertEqual(got, ["50", "1,234.56", "1234.56", "45.00", "12,50", ""])
        for s in ('document.addEventListener("beforeinput", e => {',
                  '/[^\\d.,]/.test(e.data)) e.preventDefault();',
                  'document.addEventListener("paste", e => {',
                  'el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");',
                  '<input name="opening_balance" class="num" data-signed',
                  # Every listed surface is an amount box the rule covers.
                  '<input id="e_amt" class="num"',                         # the register entry form (new and edit)
                  '<input name="amount" class="num" value="${occ.amount ? dollars(occ.amount) : ""}"',   # Bills & Deposits
                  'class="sp-amt num"',                                    # amount overrides / splits on a card
                  '<input id="e_recv" class="num"',                        # transfer amounts
                  '<input data-rs-amt class="num"',                        # the split editor
                  'class="ln-amt num"',                                    # the paystub editor
                  '<input name="balance" class="num" inputmode="decimal"', # the statement dialog
                  '<input type="checkbox" name="in_favor"> In my favor (a credit)',
                  'f.in_favor = !!q("[name=in_favor]", root).checked;'):
            self.assertIn(s, js)
        self.assertIn('input.num:not([data-signed])', js)

    # ----- 4. times in UTC, shown in each person's timezone ----------------------------------
    def test_times_are_stored_in_utc_and_converted_once(self):
        from moneyapp import timez
        st = self.st
        chk = self.acct("Checking")
        tid = st.save_transaction({"account_id": chk, "date": self.day(-1), "payee": "Now", "amount": "-1"})
        made = dt.datetime.fromisoformat(st.q1("SELECT created FROM transactions WHERE id=?", (tid,))["created"])
        self.assertLess(abs((made - dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)).total_seconds()), 30)
        # An old file: a stamp on the install's clock, not converted yet.
        local = dt.datetime(2026, 7, 4, 9, 30, 0)
        st.db.execute("UPDATE transactions SET created=? WHERE id=?", (local.isoformat(), tid))
        st.db.execute("DELETE FROM settings WHERE key=?", (timez.DONE_KEY,))
        st.db.commit()
        self.system.db.execute("INSERT INTO changes(at,op,user_id,env_id,kind,object_id,action,summary) "
                               "VALUES(?,?,NULL,1,'transaction',?,'add','old')", (local.isoformat(), "oldop", tid))
        self.system.db.execute("DELETE FROM app_settings WHERE key=?", (timez.DONE_KEY,))
        self.system.db.commit()
        self.system.close()
        self.system = System(self.dir)
        self.st = st = self.system.store(1)
        want = local.astimezone(dt.timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")
        self.assertEqual(st.q1("SELECT created FROM transactions WHERE id=?", (tid,))["created"], want)
        self.assertEqual(self.system.q1("SELECT at FROM changes WHERE op='oldop'")["at"], want)
        # Once only: opening it again changes nothing more.
        self.system.close()
        self.system = System(self.dir)
        self.st = self.system.store(1)
        self.assertEqual(self.st.q1("SELECT created FROM transactions WHERE id=?", (tid,))["created"], want)
        # SQLite's own UTC stamps keep their instant; a backup's name keeps the install's clock.
        self.assertEqual(timez.local_to_utc("2026-07-04 09:30:00"), "2026-07-04T09:30:00")
        self.assertTrue(timez.local_naive_to_utc_iso(local).endswith("Z"))

    def test_times_shown_in_the_viewers_zone_with_its_name(self):
        js = RegisterFilterTests.app_js(self)
        part = js[js.index("// Dates are not times (rule 127)"):js.index("// ---------- end of the time helpers")]
        pre = ("const LOCALE = 'en-US'; const S = { ui: { timezone: 'America/Los_Angeles' }, "
               "me: { timezone_default: 'America/New_York', install_offset: -300 } };\n")
        got = self.node(pre + part + "\nconsole.log(JSON.stringify([niceTime('2026-12-08T15:30:00'), userDay('2026-12-08T03:00:00'),"
                                     " (S.ui.timezone = '', niceTime('2026-12-08T15:30:00')), userTZ()]));")
        self.assertIn("7:30", got[0])
        self.assertIn("PST", got[0])                     # converted, and the zone named
        self.assertEqual(got[1], "2026-12-07")           # the viewer's own day
        self.assertIn("10:30", got[2])
        self.assertIn("EST", got[2])                     # the default for everyone here
        self.assertEqual(got[3], "America/New_York")
        # Today follows the install's clock, not the viewer's zone.
        got = self.node(pre + part + "\nconst a = todayISO(); S.me.install_offset = 840; const b = todayISO();"
                        "\nconsole.log(JSON.stringify([a, b, new Date(Date.now() - 300 * 60000).toISOString().slice(0, 10),"
                        " new Date(Date.now() + 840 * 60000).toISOString().slice(0, 10)]));")
        self.assertEqual(got[:2], got[2:])
        for s in ('${esc(niceTime(b.when))}', '"Backed up " + niceTime(st.last_ok.at', '${esc(niceTime(l.at))}',
                  'const when = niceTime(b.dataset.when);', '${esc(niceTime(o.at))}', '<select id="timezone"'):
            self.assertIn(s, js)
        self.assertNotIn("toLocaleString(LOCALE)", js)

    def test_dates_follow_the_install_clock_whatever_the_viewers_zone(self):
        from moneyapp import timez
        self.serve()
        self.req("PUT", "/api/settings", {"timezone": "Pacific/Kiritimati"})   # UTC+14
        me = self.req("GET", "/api/me")[0]
        self.assertEqual(me["install_offset"], timez.install_offset_minutes())
        self.assertEqual(self.req("GET", "/api/settings")[0]["timezone"], "Pacific/Kiritimati")
        summary = self.req("GET", "/api/summary")[0]
        self.assertEqual(summary["today"], dt.date.today().isoformat())
        chk = self.acct("Checking")
        bid = self.st.save_bill({"kind": "bill", "payee": "Power", "account_id": chk, "amount": "90", "frequency": "Monthly",
                                 "next_date": dt.date.today().isoformat()})
        due = [u for u in self.st.upcoming(1) if u.get("id") == bid]
        self.assertEqual([(u["date"], u["overdue"]) for u in due][:1], [(dt.date.today().isoformat(), False)])
        b = self.st.budget()
        if isinstance(b, dict) and "month" in b:
            self.assertEqual(b["month"], dt.date.today().strftime("%Y-%m"))
        with self.assertRaises(Exception):
            self.req("PUT", "/api/settings", {"timezone": "Not a zone!"})

    # ----- 5 and 6. the SMTP row and Looking ahead -------------------------------------------
    def test_smtp_row_and_help(self):
        js = RegisterFilterTests.app_js(self)
        self.assertIn('${secret("email", "password", "App Password")', js)
        self.assertNotIn("Password (an app password is best)", js)
        self.assertIn('<div class="smtp-port"><label>Port</label><input name="email.port" class="num" inputmode="numeric" maxlength="5"', js)
        self.assertIn('"saved (leave empty to keep)"', js)
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "style.css"), encoding="utf-8") as f:
            css = f.read()
        self.assertIn(".form.smtpform .smtp-port input { width: 7ch; }", css)
        self.assertIn(".fc-events { max-height: none; overflow: visible; }", css)
        texts = {"help.js": "app password", "lang/help.fr.js": "mot de passe d'application",
                 "lang/help.es.js": "contraseña de aplicación", "lang/help.pt.js": "senha de app"}
        for f, needle in texts.items():
            with open(os.path.join(static, f), encoding="utf-8") as fh:
                self.assertIn(needle, fh.read().lower(), f)

    def test_looking_ahead_list_takes_the_card_height(self):
        js = RegisterFilterTests.app_js(self)
        self.assertIn('<div class="card flush"><div class="fc-events"><table><tr><th>Date</th><th>What</th>', js)
        self.assertNotIn('<div style="max-height:420px;overflow:auto"><table><tr><th>Date</th><th>What</th>', js)


class PromoTrackerTests(unittest.TestCase):
    """Package F part 1: the Tools tab and the Promotional Balances Tracker (Mike's design)."""
    setUp, tearDown, day, cat, acct, serve, req = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, RegisterActionTests.serve, RegisterActionTests.req)

    def card(self, name="Visa"):
        return self.st.save_account({"name": name, "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-90)})

    def page(self, on=None):
        return self.st.promotions(on)

    def sec(self, name, on=None):
        return next(s for s in self.page(on)["sections"] if s["name"] == name)

    def test_the_settled_payoff_method(self):
        m = self.st.promo_math
        t = self.t
        # 350 days: floor(350 / 30) = 11 months, so 1,100.00 is 100.00 a month (not / 11.7, not / (12 - 1)).
        self.assertEqual(m(110000, (t + dt.timedelta(days=350)).isoformat(), t), {"days": 350, "months": 11, "payment": 10000,
                                                                                  "urgent": False})
        self.assertEqual(m(100000, (t + dt.timedelta(days=359)).isoformat(), t)["months"], 11)
        self.assertEqual(m(100000, (t + dt.timedelta(days=360)).isoformat(), t)["months"], 12)
        self.assertEqual(m(100000, (t + dt.timedelta(days=95)).isoformat(), t)["payment"], 33334)   # (up to the cent)
        # Under 30 days, or past the end: the whole balance, urgent.
        self.assertEqual(m(25000, (t + dt.timedelta(days=29)).isoformat(), t)[ "payment"], 25000)
        self.assertTrue(m(25000, (t + dt.timedelta(days=29)).isoformat(), t)["urgent"])
        late = m(25000, (t - dt.timedelta(days=3)).isoformat(), t)
        self.assertEqual((late["months"], late["payment"], late["urgent"]), (0, 25000, True))
        # (no paid-off state any more: a promotion never sits at zero, see test_zero_balance_removes_the_promotion)
        self.assertNotIn("paid_off", m(0, (t + dt.timedelta(days=100)).isoformat(), t))

    def test_payment_recalculates_and_the_balance_date(self):
        st = self.st
        pid = st.save_promo({"name": "Sofa", "balance": "1200", "end_date": self.day(365), "section_name": "Store card"})
        now = self.sec("Store card")["promos"][0]
        self.assertEqual((now["months"], now["payment"], now["balance_date"]), (12, 10000, self.day(0)))
        # A month later, the same balance unpaid: fewer months, a larger payment (nothing stored).
        later = self.sec("Store card", self.t + dt.timedelta(days=31))["promos"][0]
        self.assertEqual((later["months"], later["payment"]), (11, 10910))
        self.assertNotIn("payment", st.q1("SELECT * FROM promos WHERE id=?", (pid,)))
        # The name or end date alone keep the balance's date; the balance moves it to today.
        st.db.execute("UPDATE promos SET balance_date=? WHERE id=?", (self.day(-40), pid))
        st.db.commit()
        st.save_promo({"name": "Sofa and chair", "end_date": self.day(300)}, pid)
        self.assertEqual(st.q1("SELECT balance_date FROM promos WHERE id=?", (pid,))["balance_date"], self.day(-40))
        with self.assertRaises(ApiError):   # (a value, never a sign: a minus is refused since finding 76)
            st.save_promo({"balance": "-900"}, pid)
        st.save_promo({"balance": "900"}, pid)
        p = self.sec("Store card")["promos"][0]
        self.assertEqual((p["name"], p["balance"], p["balance_date"], p["months"], p["payment"]),
                         ("Sofa and chair", 90000, self.day(0), 10, 9000))

    def test_totals_statement_read_and_nothing_written(self):
        st = self.st
        chk = self.acct("Checking")
        visa, amex = self.card("Visa"), self.card("Amex")
        st.save_transaction({"account_id": visa, "date": self.day(-20), "payee": "TV", "amount": "-1000"})
        st.save_transaction({"account_id": visa, "date": self.day(-15), "payee": "Groceries", "amount": "-250"})
        st.save_transaction({"account_id": chk, "date": self.day(-5), "payee": "Visa payment", "amount": "-100",
                             "transfer_account_id": visa})
        st.save_bill({"kind": "transfer", "payee": "Visa", "account_id": chk, "to_account_id": visa, "amount": "200",
                      "frequency": "Monthly", "next_date": self.day(10)})
        st.enter_statement(visa, self.day(-10), "1250")
        snap = lambda: json.dumps([[(a["id"], a["balance"], a["balance_today"], a["details"]) for a in st.accounts()],
                                   st.q("SELECT * FROM transactions ORDER BY id"), st.q("SELECT * FROM bills ORDER BY id"),
                                   st.q("SELECT * FROM bill_history ORDER BY id")], sort_keys=True, default=str)
        before = snap()
        # Two promotions on the Visa (pointed), one on the Amex (pointed, no statement), two on a typed card.
        p1 = st.save_promo({"name": "TV", "balance": "600", "end_date": self.day(185), "account_id": visa})       # 6 months: 100
        st.save_promo({"name": "Laptop", "balance": "400", "end_date": self.day(125), "account_id": visa})       # 4 months: 100
        st.save_promo({"name": "Phone", "balance": "300", "end_date": self.day(95), "account_id": amex})         # 3 months: 100
        p4 = st.save_promo({"name": "Bed", "balance": "500", "end_date": self.day(155), "section_name": "Store card"})  # 5: 100
        sec_store = st.q1("SELECT section_id FROM promos WHERE id=?", (p4,))["section_id"]
        rug = st.save_promo({"name": "Rug", "balance": "50", "end_date": self.day(20), "section_name": "store CARD"})  # urgent: 50
        self.assertEqual(st.q1("SELECT section_id FROM promos WHERE id=?", (rug,))["section_id"], sec_store)  # (the same section)
        page = self.page()
        v, a, s = (next(x for x in page["sections"] if x["name"] == n) for n in ("Visa", "Amex", "Store card"))
        self.assertEqual((v["promo_total"], a["promo_total"], s["promo_total"]), (20000, 10000, 15000))
        self.assertEqual(page["grand_total"], 45000)
        self.assertFalse(page["approximate"])
        # The one read: Visa's last statement (1,250.00) less its promo balances (600 + 400): likely 250.00.
        self.assertEqual((v["statement_balance"], v["likely_non_promo"], v["suggested_payment"]), (125000, 25000, 45000))
        # No statement on the Amex, and a typed section: no figure, no suggestion.
        for x in (a, s):
            self.assertNotIn("likely_non_promo", x)
            self.assertNotIn("suggested_payment", x)
        self.assertTrue(next(p for p in s["promos"] if p["name"] == "Rug")["urgent"])
        # Moving a promotion to another section, and pointing a typed section's promotion at a card.
        st.save_promo({"account_id": amex}, p4)
        self.assertEqual(self.sec("Amex")["promo_total"], 20000)
        st.save_promo({"section_name": "Old store card"}, p1)
        self.assertEqual(self.sec("Visa")["likely_non_promo"], 125000 - 40000)
        # A typed section can be renamed; a card's takes the card's name. Sections come from their promotions:
        # deleting a section's last promotion takes the section with it (no deleting a section on its own).
        st.rename_promo_section(sec_store, "Store card (old)")
        self.assertEqual(self.sec("Store card (old)")["promo_total"], 5000)
        with self.assertRaises(ApiError):
            st.rename_promo_section(self.sec("Visa")["id"], "Mine")
        self.assertFalse(hasattr(st, "delete_promo_section"))
        laptop = self.sec("Visa")["promos"][0]["id"]
        st.delete_promo(laptop)   # (the Visa's last)
        st.delete_promo(p1)       # (Old store card's only one)
        self.assertEqual(sorted(x["name"] for x in self.page()["sections"]), ["Amex", "Store card (old)"])
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM promo_sections")["n"], 2)
        # A promotion needs a name, a balance, an end date and an account.
        for bad in ({"balance": "1", "end_date": self.day(30), "section_name": "X"},
                    {"name": "x", "end_date": self.day(30), "section_name": "X"},
                    {"name": "x", "balance": "1", "section_name": "X"},
                    {"name": "x", "balance": "1", "end_date": self.day(30)},
                    {"name": "x", "balance": "1", "end_date": self.day(30), "account_id": chk}):
            with self.assertRaises(ApiError):
                st.save_promo(bad)
        # After all of it, statement read included: every account, entry and schedule exactly as before.
        self.assertEqual(snap(), before)
        # A card that's deleted: its section keeps its promotions under the card's name.
        st.delete_account(amex)
        left = self.sec("Amex")
        self.assertIsNone(left["account_id"])
        self.assertEqual(len(left["promos"]), 2)

    def test_over_http_and_on_the_screen(self):
        self.serve()
        r = self.req("POST", "/api/promos", {"name": "TV", "balance": "1100", "end_date": self.day(350), "section_name": "Store card"})[0]
        page = self.req("GET", "/api/promos")[0]
        self.assertEqual(page["grand_total"], 10000)
        self.req("PUT", f"/api/promos/{r['id']}", {"balance": "550"})
        self.assertEqual(self.req("GET", "/api/promos")[0]["grand_total"], 5000)
        self.req("DELETE", f"/api/promos/{r['id']}")
        self.assertEqual(self.req("GET", "/api/promos")[0]["sections"], [])   # (its last: the section went with it)
        js = RegisterFilterTests.app_js(self)
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "index.html"), encoding="utf-8") as f:
            self.assertIn('<a href="#/tools" data-tab="tools"', f.read())
        for s in ('else if (tab === "tools") await renderTools(parts[1], parts[2]);', 'tr("Likely non-promo amount")',
                  '"Each payment is the minimum to consider for that promotion. What you pay the card is the promo total plus any non-promo balance due this month."',
                  '<input name="balance" class="num" inputmode="decimal" placeholder="0.00" value="${p ? dollars(p.balance) : ""}">',
                  "Under a month left: pay the remaining balance now"):
            self.assertIn(s, js)
        self.assertNotIn("coming soon", js.lower())
        needles = {"help.js": "likely", "lang/help.fr.js": "probable", "lang/help.es.js": "probable", "lang/help.pt.js": "provável"}
        for f, needle in needles.items():
            with open(os.path.join(static, f), encoding="utf-8") as fh:
                text = fh.read()
            key = 'id: "promos"' if f == "help.js" else "promos: { title:"
            self.assertIn(key, text, f)
            guide = text.split(key, 1)[1].split("` },", 1)[0].lower()
            self.assertIn(needle, guide, f)
            self.assertIn("30", guide, f)   # (the method, in plain words)
            for brand in ("amex", "american express", "paypal", "synchrony", "citi", "chase", "discover", "best buy"):
                self.assertIsNone(re.search(r"\b" + brand + r"\b", guide), f)   # (no provider named)


class PromoInlineTests(unittest.TestCase):
    """Package F part 1 refinement: the balance edited in place, saving per row or per section, sections
    derived from their promotions, the totals-row layout, end-date order, and zero removing a promotion."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)
    card, page, sec = PromoTrackerTests.card, PromoTrackerTests.page, PromoTrackerTests.sec

    def snap(self):
        st = self.st
        return json.dumps([[(a["id"], a["balance"], a["balance_today"], a["details"]) for a in st.accounts()],
                           st.q("SELECT * FROM transactions ORDER BY id"), st.q("SELECT * FROM bills ORDER BY id")],
                          sort_keys=True, default=str)

    def old_date(self, pid, days=-40):
        self.st.db.execute("UPDATE promos SET balance_date=? WHERE id=?", (self.day(days), pid))
        self.st.db.commit()

    def date_of(self, pid):
        return (self.st.q1("SELECT balance_date FROM promos WHERE id=?", (pid,)) or {}).get("balance_date")

    def test_a_balance_save_always_dates_it_and_the_dialog_rule_stands(self):
        st = self.st
        pid = st.save_promo({"name": "Sofa", "balance": "1200", "end_date": self.day(365), "section_name": "Store card"})
        self.old_date(pid)
        st.save_promo({"balance": "1200.00"}, pid)   # (the same balance: a confirmation, dated today)
        self.assertEqual((self.date_of(pid), self.sec("Store card")["promos"][0]["balance"]), (self.day(0), 120000))
        self.old_date(pid)
        st.save_promo({"name": "Sofa set", "end_date": self.day(330)}, pid)   # (the dialog without the balance)
        self.assertEqual(self.date_of(pid), self.day(-40))
        st.save_promo({"balance": "1100"}, pid)
        p = self.sec("Store card")["promos"][0]
        self.assertEqual((p["balance"], p["balance_date"], p["months"], p["payment"]), (110000, self.day(0), 11, 10000))

    def test_zero_balance_removes_the_promotion(self):
        st = self.st
        before = self.snap()
        with self.assertRaises(ApiError) as e:   # (never created at zero)
            st.save_promo({"name": "Gift", "balance": "0", "end_date": self.day(100), "section_name": "Store card"})
        self.assertIn("non-zero balance", str(e.exception))
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM promos")["n"], 0)
        a = st.save_promo({"name": "Sofa", "balance": "600", "end_date": self.day(200), "section_name": "Store card"})
        b = st.save_promo({"name": "Rug", "balance": "60", "end_date": self.day(100), "section_name": "Store card"})
        self.old_date(a)
        # Zero without the confirmation changes nothing (the screens ask first).
        with self.assertRaises(ApiError):
            st.save_promo({"balance": "0"}, a)
        self.assertEqual((self.sec("Store card")["promos"][-1]["balance"], self.date_of(a)), (60000, self.day(-40)))
        # Confirmed: removed; the section stays while it holds another, and goes with its last.
        st.save_promo({"balance": "0", "remove": True}, a)
        self.assertFalse(st.promo_exists(a))
        self.assertEqual([p["name"] for p in self.sec("Store card")["promos"]], ["Rug"])
        st.save_promo({"balance": "0.00", "remove": True}, b)
        self.assertEqual(self.page()["sections"], [])
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM promo_sections")["n"], 0)
        for p in self.page()["sections"]:
            self.assertNotIn("paid_off", p)
        self.assertEqual(self.snap(), before)   # (the tracker wrote nothing anywhere else)

    def test_sections_come_from_their_promotions_and_the_order(self):
        st = self.st
        visa = self.card("Visa")
        self.assertEqual(self.page()["sections"], [])   # (a card with no promotion isn't shown)
        p1 = st.save_promo({"name": "TV", "balance": "600", "end_date": self.day(200), "account_id": visa})
        p2 = st.save_promo({"name": "Laptop", "balance": "400", "end_date": self.day(90), "account_id": visa})
        p3 = st.save_promo({"name": "Phone", "balance": "300", "end_date": self.day(200), "account_id": visa})   # (same end as TV)
        p4 = st.save_promo({"name": "Chair", "balance": "100", "end_date": self.day(150), "section_name": "A card I don't keep here"})
        self.assertEqual([(s["name"], [p["name"] for p in s["promos"]]) for s in self.page()["sections"]],
                         [("Visa", ["Laptop", "TV", "Phone"]), ("A card I don't keep here", ["Chair"])])
        # Editing an end date re-sorts; equal end dates keep the order they were added in.
        st.save_promo({"end_date": self.day(250)}, p2)
        self.assertEqual([p["name"] for p in self.sec("Visa")["promos"]], ["TV", "Phone", "Laptop"])
        # Moving a section's only promotion elsewhere: that section goes.
        st.save_promo({"account_id": visa}, p4)
        self.assertEqual([s["name"] for s in self.page()["sections"]], ["Visa"])
        # No route deletes or adds a section on its own; deleting a promotion that isn't the last keeps it.
        st.delete_promo(p1)
        self.assertEqual([p["name"] for p in self.sec("Visa")["promos"]], ["Chair", "Phone", "Laptop"])
        for p in (p3, p2, p4):
            st.delete_promo(p)
        self.assertEqual(self.page()["sections"], [])
        bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        routes = [(m, rx.pattern) for m, rx, *_ in App(self.system, bm).routes]
        self.assertEqual([r for r in routes if "promo-sections" in r[1] and r[0] in ("POST", "DELETE")], [])
        self.assertIn(("PUT", r"^/api/promo-sections/(\d+)$"), routes)

    def test_totals_row_and_statement_block_figures(self):
        st = self.st
        visa = self.card("Visa")
        st.save_transaction({"account_id": visa, "date": self.day(-20), "payee": "TV", "amount": "-1500"})
        st.enter_statement(visa, self.day(-10), "1500")
        st.save_promo({"name": "TV", "balance": "600", "end_date": self.day(185), "account_id": visa})      # 100
        st.save_promo({"name": "Laptop", "balance": "400", "end_date": self.day(125), "account_id": visa})  # 100
        st.save_promo({"name": "Bed", "balance": "500", "end_date": self.day(155), "section_name": "Store card"})
        v, s = self.sec("Visa"), self.sec("Store card")
        self.assertEqual((v["promo_balance"], v["promo_total"]), (100000, 20000))
        self.assertEqual((v["statement_date"], v["statement_balance"], v["likely_non_promo"], v["suggested_payment"]),
                         (self.day(-10), 150000, 50000, 70000))
        self.assertNotIn("likely_non_promo", s)
        self.assertEqual(self.page()["grand_total"], v["promo_total"] + s["promo_total"])

    def test_the_inline_rules(self):
        """The pure rules behind the inline box (what a typed value is, when the icon lights, what a section save does)."""
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        js = RegisterFilterTests.app_js(self)
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "i18n.js"), encoding="utf-8") as f:
            i18n = f.read()
        parse = i18n[i18n.index("function parseAmount("):]
        parse = parse[:parse.index("\n}\n", parse.index("function amountCents(")) + 3]   # (and the cents worked out from it)
        part = js[js.index("const PROMO_PENDING"):js.index("// ---------- end of the inline balance rules")]
        expr = ("[promoTyped(''), promoTyped('  '), promoTyped('abc'), promoTyped('0'), promoTyped('0.00'), promoTyped('1,234.56'),"
                " promoDirty(120000, '1200'), promoDirty(120000, '1200.00'), promoDirty(120000, '1199'), promoDirty(120000, ''),"
                " promoSectionPlan([{id: 1, saved: 500, typed: '5.00'}, {id: 2, saved: 500, typed: '7'}, {id: 3, saved: 500, typed: ''},"
                " {id: 4, saved: 500, typed: '0'}])]")
        out = subprocess.run([node, "-e", parse + part + f"\nconsole.log(JSON.stringify({expr}));"], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        got = json.loads(out.stdout)
        self.assertEqual(got[:6], [{"kind": "revert"}, {"kind": "revert"}, {"kind": "revert"}, {"kind": "zero"}, {"kind": "zero"},
                                   {"kind": "save", "cents": 123456}])
        self.assertEqual(got[6:10], [False, False, True, True])
        self.assertEqual(got[10], {"save": [{"id": 2, "cents": 700}], "zero": [4], "revert": [3]})   # (row 1 unchanged: not pending)

    def test_the_screen_markup(self):
        js = RegisterFilterTests.app_js(self)
        tool = js[js.index("// ---------- Tools (Package F part 1)"):js.index("// ---------- end of Tools")]
        for gone in ("Delete section", "data-pdelsec", "promoAddSec", "Add account", "Paid off", "paid_off", "promo-sections\", {",
                     '<td class="num"><b>'):
            self.assertNotIn(gone, tool)
        for s in ('data-psave="${p.key}"\n        title="${esc(tr("Save"))}" aria-label="${esc(tr("Save"))}">${SAVE_ICON}</button>',
                  'data-psavesec="${s.key}" title="${esc(tr("Save"))}" aria-label="${esc(tr("Save"))}">${SAVE_ICON}</button>',
                  '<tr class="promo-totals"><td>${esc(tr("Totals"))}</td>', '<tr class="promo-row${i % 2 ? " band" : ""}"',
                  'promoDialog(d, null, again, "s:" + b.dataset.paddsec)', '"the statement of"'):
            self.assertIn(s.replace("\n", "\r\n") if s.replace("\n", "\r\n") in tool else s, tool)
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        with open(os.path.join(static, "style.css"), encoding="utf-8") as f:
            css = f.read()
        self.assertIn(".promo-table tr.band > td { background-color: var(--band); }", css)
        self.assertIn(".promo-scroll { overflow-x: auto; max-width: 100%; }", css)   # (contained like the register)
        self.assertIn('<div class="promo-scroll"><table class="promo-table">', tool)
        self.assertIn('const plainAmount = cents => ((cents || 0) / 100).toFixed(2);', js)
        self.assertIn(".promo-table tr.promo-totals > td { font-weight: 700; font-size: 15px; background: none;", css)
        for f, bad in (("help.js", "shows as paid off"), ("lang/help.fr.js", "comme soldé"), ("lang/help.es.js", "como saldado"),
                       ("lang/help.pt.js", "como quitado")):
            with open(os.path.join(static, f), encoding="utf-8") as fh:
                text = fh.read()
            key = 'id: "promos"' if f == "help.js" else "promos: { title:"
            guide = text.split(key, 1)[1].split("` },", 1)[0].lower()   # (the tracker's guide: loans may be paid off)
            self.assertNotIn(bad, guide, f)
            self.assertNotIn("section is deleted" if f == "help.js" else "<b>zzz</b>", guide, f)

    def test_on_the_screen_in_a_browser(self):
        """Typing, highlights, Escape, tabbing away, Enter and icon saves, the section save, zero, empty,
        layout weights, sizes and banding, in a real headless Chrome (skipped where there isn't one)."""
        _node_and_chrome(self)
        st = self.st
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        _app, base = MoneyTests._serve(self)
        c = self.c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        c.call("PUT", "/api/settings", {"tour_done": True})   # (no first-run tour over the page)
        visa = self.card("Visa")
        st.save_transaction({"account_id": visa, "date": self.day(-20), "payee": "TV", "amount": "-1850"})
        st.enter_statement(visa, self.day(-10), "1850")
        a1 = st.save_promo({"name": "Couch", "balance": "600", "end_date": self.day(95), "account_id": visa})
        a2 = st.save_promo({"name": "Phone", "balance": "450", "end_date": self.day(155), "account_id": visa})
        a3 = st.save_promo({"name": "Television", "balance": "1100", "end_date": self.day(350), "account_id": visa})
        b1 = st.save_promo({"name": "Bed frame", "balance": "500", "end_date": self.day(125), "section_name": "Store card"})
        b2 = st.save_promo({"name": "Rug", "balance": "80", "end_date": self.day(365), "section_name": "Store card"})   # (12 months: since finding 80 more asks first)
        for pid in (a2, a3, b1, b2):
            self.old_date(pid)
        before = self.snap()
        r = _run_check(self, "promo_screen_check.js", "alex", "correct-horse")
        old, today = self.day(-40), self.day(0)
        self.assertEqual(r["sections"], [["Visa", ["Couch", "Phone", "Television"]], ["Store card", ["Bed frame", "Rug"]]])
        c = r["controls"]
        self.assertEqual((c["delsec"], c["addacct"], c["paid"], c["addsec"]), (False, False, False, 2))
        self.assertTrue(all(n == ["Save", "Save"] for n in c["names"]) and len(c["names"]) == 7)
        self.assertEqual(c["totalsLabel"], ["Totals", "Totals"])
        s = r["style"]
        self.assertTrue(all(w == "400" for w, _ in s["rowCells"]) and all(w == "400" for w in s["inRow"]), s)
        self.assertTrue(all(w == "700" and size == "15px" for w, size in s["totCells"]), s)
        self.assertTrue(all(float(size[:-2]) > float(s["rowCells"][4][1][:-2]) for _w, size in s["totCells"]))
        self.assertEqual(s["stmtExpl"][0], "400")
        self.assertTrue(all(w == "700" and float(z[:-2]) > float(s["stmtExpl"][1][:-2]) for w, z in s["stmtAmts"]))
        self.assertTrue(s["stmtAfterTotals"])
        self.assertFalse(s["storeStmt"])
        self.assertIn("the statement of", s["stmtText"])
        self.assertIn("1,850.00", s["stmtText"])
        self.assertEqual(s["visaBands"][1], s["regBand"])                       # (the register's own band)
        self.assertNotEqual(s["visaBands"][0], s["visaBands"][1])
        self.assertEqual(s["visaBands"][0], s["visaBands"][2])
        self.assertEqual(s["storeBands"][0], s["visaBands"][0])                 # (restarts in each section)
        self.assertNotEqual(s["totalsBg"], s["regBand"])
        self.assertNotEqual(s["stmtBg"], s["regBand"])
        self.assertTrue(r["actions"] and all(off <= 0.5 for off in r["actions"]), r["actions"])   # (Edit and trash level)
        self.assertEqual(r["typed"], {"value": "450.5", "rowLit": True, "secLit": True, "otherSec": False, "a2Lit": False})
        self.assertEqual(r["away"], {"value": "450.5", "rowLit": True, "paySame": True, "grandSame": True, "totSame": True})
        self.assertEqual(r["two"], {"a1": True, "b1": True, "storeSec": True})
        self.assertEqual(r["escape"], {"value": "500.00", "lit": False, "storeSec": False, "a1Still": "450.5", "a1Lit": True, "savedSame": True})
        e = r["enter"]
        self.assertEqual((e["balance"], e["date"], e["value"], e["lit"], e["secLit"]), (45050, today, "450.50", False, False))
        self.assertTrue(e["payChanged"] and e["grandChanged"] and e["totChanged"])
        self.assertEqual(e["focusNext"], f"1:{a2}")
        self.assertEqual(r["confirmEnter"], {"before": old, "after": today, "same": True, "paySame": True, "grandSame": True})
        self.assertFalse(r["iconNoLight"])
        self.assertEqual(r["confirmIcon"], {"before": old, "after": today, "same": True})
        self.assertEqual(r["paste"], "1,234.56")
        self.assertEqual(r["emptyEnter"], {"value": "80.00", "lit": False, "date": old, "before": old})
        self.assertEqual(r["emptyIcon"], {"value": "80.00", "lit": False, "date": old})
        self.assertEqual(r["batchBefore"], {"storeSec": True, "visaSec": True})
        b = r["batch"]
        self.assertEqual((b["b1"], b["b1date"], b["b2"], b["b2date"], b["b2value"], b["storeSec"], b["b1Lit"]),
                         (32100, today, 8000, old, "80.00", False, False))
        self.assertEqual((b["a3value"], b["a3Lit"], b["visaSec"], b["a3saved"]), ("777", True, True, 110000))
        self.assertEqual(r["afterBatchEscape"], {"value": "1100.00", "lit": False})
        self.assertIn("Phone", r["zeroAsk"])
        self.assertIn("removes", r["zeroAsk"])
        z = r["zeroDecline"]
        self.assertEqual((z["exists"], z["same"], z["date"], z["dateBefore"], z["value"], z["lit"]), (True, True, today, today, "450.00", False))
        self.assertIn("Phone", r["zeroAsk2"])
        self.assertEqual(r["zeroConfirm"], {"exists": False, "row": False, "visaSection": True})
        self.assertIn("Television", r["batchZeroAsk"])
        self.assertEqual(r["batchZero"], {"a1": 30000, "a3": 110000, "a3value": "1100.00", "a3Lit": False})
        self.assertEqual(r["addPreset"], "s:1:" + str(next(x["id"] for x in self.page()["sections"] if x["name"] == "Store card")))
        self.assertIn("Lamp", r["added"])
        self.assertIn("Lamp", r["editZeroAsk"], r)
        self.assertIn("Lamp", r["editZeroAsk2"], r)
        self.assertTrue(r["editZeroDecline"] and r["editZeroDecline"]["balance"] == 9000)
        self.assertIsNone(r["editZeroConfirm"], {k: v for k, v in r.items() if k.startswith("edit")})
        # Copy buttons (Mike's request): beside each section's two totals, the grand total and the suggested
        # payment; a click copies the plain number, the icon acknowledges and settles back; no toast or dialog.
        cp = r["copy"]
        # (trimmed, Mike 2026-12-09: none beside a section's total balance or the grand total)
        self.assertEqual((cp["balance"].get("missing"), cp["grand"].get("missing"), cp["balanceCell"], cp["grandStrip"]),
                         (True, True, False, False))
        self.assertEqual(cp["count"], 3)   # (two sections' payment totals and the Visa's suggested payment)
        for k in ("payment", "suggested"):
            c = cp[k]
            self.assertFalse(c.get("missing"), k)
            self.assertEqual((c["value"], c["clip"]), (cp["expect"][k], cp["expect"][k]), k)
            self.assertRegex(c["clip"], r"^-?\d+\.\d\d$")
            self.assertIn(c["value"].split(".")[0][-3:], c["beside"].replace(",", ""), k)   # (beside its own figure)
            self.assertEqual((c["aria"], c["via"], c["copied"], c["title"]), ("Copy amount", "clipboard", True, "Copied"), k)
            self.assertEqual(c["settled"], {"copied": False, "title": "Copy amount"}, k)
        self.assertTrue(cp["aligned"])
        self.assertNotIn("cop", cp["toast"].lower())
        self.assertIsNone(cp["dialog"])
        self.assertIn(r["copyRefused"]["via"], ("fallback", "failed"))
        self.assertIsNone(r["copyRefused"]["err"])
        # A phone in portrait (finding 54): no sideways page scroll; every promotion row and Totals row lives
        # inside its table's own scroll area, which stays inside the card; the far columns are reachable.
        ph = r["phone"]
        self.assertEqual((ph["docWidth"], ph["bodyWidth"]), (ph["innerWidth"], ph["innerWidth"]))
        self.assertEqual(len(ph["sections"]), 2)
        for sec in ph["sections"]:
            self.assertEqual(sec["overflowX"], "auto", sec)
            self.assertLessEqual(sec["wrap"][1], ph["card"][1] + 0.5, sec)
            self.assertTrue(sec["scrollable"], sec)   # (narrower than the table here: it really scrolls)
            self.assertEqual((sec["outside"], sec["crossing"]), (0, 0), sec)
            self.assertTrue(sec["headInside"] and sec["payReachable"] and sec["actReachable"], sec)
            self.assertIn(sec["stmtInside"], (True, None), sec)
        # The tracker wrote nothing anywhere else.
        self.assertEqual(self.snap(), before)


class LoanStartAndBackupUtcTests(unittest.TestCase):
    """Audit findings 52 (a loan's start date, chosen, not derived) and 53 (backup stamps in UTC)."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)

    def terms(self, **k):
        chk = getattr(self, "_chk", None) or self.acct("Checking")
        self._chk = chk
        # A $250,000 mortgage, monthly, its first payment 40 days ago (one already made).
        d = {"name": "Mortgage", "original_amount": "250000", "apr": "6.5", "payments_per_year": 12, "num_payments": 360,
             "first_payment": self.day(-40), "payee": "Bank", "pay_from_account_id": chk,
             "interest_category_id": self.cat("Loan : Mortgage Interest")}
        d.update(k)
        return d

    def bal(self, aid):
        return next(a for a in self.st.accounts() if a["id"] == aid)

    def test_a_past_start_date_counts_today_and_equity_follows(self):
        from moneyapp import loans
        st = self.st
        house = st.save_account({"name": "House", "type": "Asset", "opening_balance": "400000", "opening_date": self.day(-60)})
        mort = loans.save(st, self.terms(balance_now="250000", start_date=self.day(-60)))
        st.link_asset(mort, house)
        self.assertEqual(st.account(mort)["opening_date"], self.day(-60))
        self.assertEqual(self.bal(mort)["balance_today"], -25000000)             # (inside today's figures at once)
        self.assertEqual(self.bal(house)["equity"], 15000000)                    # $400,000 less $250,000
        self.assertEqual(st.summary()["net_worth"], self.bal(self._chk)["balance_today"] + 40000000 - 25000000)
        # Left out, a new loan with no balance typed starts the day before its first payment (still counting today).
        other = loans.save(st, self.terms(name="Second"))
        self.assertEqual(st.account(other)["opening_date"], self.day(-41))
        self.assertLess(self.bal(other)["balance_today"], 0)
        # ...and one with a balance typed starts today.
        third = loans.save(st, self.terms(name="Third", balance_now="100"))
        self.assertEqual(st.account(third)["opening_date"], self.day(0))
        self.assertEqual(loans.preview(st, self.terms(balance_now="100"))["start_default"], self.day(0))
        self.assertEqual(loans.preview(st, self.terms())["start_default"], self.day(-41))

    def test_a_future_start_date_counts_from_that_day(self):
        from moneyapp import loans
        st = self.st
        mort = loans.save(st, self.terms(first_payment=self.day(40), start_date=self.day(10)))
        self.assertEqual(self.bal(mort)["balance_today"], 0)
        self.assertEqual(st.balance_on(mort, self.day(9)), 0)
        self.assertEqual(st.balance_on(mort, self.day(10)), -25000000)
        self.assertEqual(self.bal(mort)["balance"], -25000000)   # (the register's: every entry, any date)

    def test_the_schedule_reads_the_same_whatever_the_start_date(self):
        from moneyapp import loans
        st = self.st
        a = loans.save(st, self.terms(name="Today", balance_now="248000"))          # starts today
        b = loans.save(st, self.terms(name="Derived", balance_now="248000"))
        # (b as the old rule dated it: the day before the next payment)
        nxt = loans.preview(st, self.terms(balance_now="248000"))["next_payment_date"]
        st.db.execute("UPDATE accounts SET opening_date=? WHERE id=?",
                      ((dt.date.fromisoformat(nxt) - dt.timedelta(days=1)).isoformat(), b))
        st.db.commit()
        ga, gb = loans.get(st, a), loans.get(st, b)
        pick = lambda g: (g["next"]["date"], g["payment"], g["next"]["principal"], g["next"]["interest"], g["payoff_date"],
                          g["payments_left"], g["owed"], [(r["date"], r["principal"], r["interest"], r["balance"]) for r in g["schedule"][:24]])
        self.assertEqual(pick(ga), pick(gb))
        self.assertEqual(ga["next"]["date"], nxt)
        self.assertEqual(ga["owed"], 24800000)

    def test_editing_only_the_start_date_redates_the_opening(self):
        from moneyapp import loans
        st = self.st
        mort = loans.save(st, self.terms(first_payment=self.day(40), start_date=self.day(10)))   # (a future anchor)
        before = st.account(mort)
        loan_before = st.q1("SELECT * FROM loans WHERE account_id=?", (mort,))
        bill_before = st.q1("SELECT * FROM bills WHERE loan_account_id=?", (mort,))
        loans.save(st, self.terms(first_payment=self.day(40), start_date=self.day(-5)), mort)   # (balance left empty)
        after = st.account(mort)
        self.assertEqual((after["opening_date"], after["opening_balance"]), (self.day(-5), before["opening_balance"]))
        moved = ("opening_date", "balance_today")   # (the date, and today's figure that follows it)
        self.assertEqual({k: v for k, v in after.items() if k not in moved}, {k: v for k, v in before.items() if k not in moved})
        self.assertEqual(before["balance_today"], 0)
        self.assertEqual(st.q1("SELECT * FROM loans WHERE account_id=?", (mort,)), loan_before)
        self.assertEqual(st.q1("SELECT * FROM bills WHERE loan_account_id=?", (mort,)), bill_before)
        self.assertEqual(self.bal(mort)["balance_today"], before["opening_balance"])
        # Saved again without a start date (an older screen, the API): the date stays.
        loans.save(st, self.terms(first_payment=self.day(40)), mort)
        self.assertEqual(st.account(mort)["opening_date"], self.day(-5))

    def test_the_loan_form_and_help(self):
        js = RegisterFilterTests.app_js(self)
        self.assertIn('<div><label>Start date</label><input type="date" name="start_date" value="${esc(acc && acc.opening_date ? acc.opening_date : "")}"', js)
        self.assertIn('if (!startSet) startEl.value = f.balance_now ? todayISO() : (startOrig || pv.start_default);', js)
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        for f, needle in (("help.js", "start date"), ("lang/help.fr.js", "date de début"), ("lang/help.es.js", "fecha de inicio"),
                          ("lang/help.pt.js", "data de início")):
            with open(os.path.join(static, f), encoding="utf-8") as fh:
                self.assertIn(needle, fh.read().lower(), f)

    def test_backup_stamps_are_utc(self):
        import zipfile
        from moneyapp import backup as bk
        self.st.save_account({"name": "Chk", "type": "Checking", "opening_balance": "1"})
        bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        r = bm.run("manual")[0]
        self.assertTrue(r["ok"], r)
        now = dt.datetime.now(dt.timezone.utc)
        path = os.path.join(self.dir, "backups", r["name"])
        with zipfile.ZipFile(path) as z:
            made = json.loads(z.read("moneythistle-backup.json"))["made"]
        self.assertTrue(made.endswith("Z"), made)
        made_dt = dt.datetime.fromisoformat(made.replace("Z", "+00:00"))
        self.assertLess(abs((made_dt - now).total_seconds()), 10)
        name_dt = dt.datetime.strptime(bk.NAME_RE.match(r["name"]).group(2), "%Y%m%d-%H%M%S").replace(tzinfo=dt.timezone.utc)
        self.assertEqual(name_dt, made_dt)   # (one moment for both)
        # An older backup named on the install's clock lists beside it, each at its own instant.
        local = dt.datetime.now().replace(microsecond=0) - dt.timedelta(days=2)
        old_name = f"money-manual-{local.strftime('%Y%m%d-%H%M%S')}.zip"
        shutil.copy(path, os.path.join(self.dir, "backups", old_name))
        listed = {b["name"]: b["when"] for b in bm.list_all()["backups"]}
        self.assertEqual(listed[r["name"]], made)
        self.assertEqual(listed[old_name], local.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
        self.assertNotIn("utc_names", bm.public_settings())
        # Both verify and restore; the restore's safety copy is named on the UTC clock too.
        for n in (r["name"], old_name):
            self.assertTrue(bm.verify("folder", n)["ok"])
        before = set(os.listdir(os.path.join(self.dir, "backups")))
        bm.restore("folder", r["name"])
        bm.restore("folder", old_name)
        safety = sorted(set(os.listdir(os.path.join(self.dir, "backups"))) - before)
        self.assertEqual(len(safety), 2)
        for n in safety:
            stamp = dt.datetime.strptime(bk.NAME_RE.match(n).group(2), "%Y%m%d-%H%M%S").replace(tzinfo=dt.timezone.utc)
            self.assertLess(abs((stamp - dt.datetime.now(dt.timezone.utc)).total_seconds()), 30)
        self.assertEqual(len(self.system.store(1).accounts()), 1)
        bm.delete("folder", old_name)
        self.assertNotIn(old_name, os.listdir(os.path.join(self.dir, "backups")))


class SplitsRoundTests(unittest.TestCase):
    """The splits round (Mike's rulings, 2026-12-09): a register split's row shows the pill without its
    parts listed, and a split entry's amount changes only together with its rebalanced split."""
    setUp, tearDown, day, cat, acct, bill = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                             OvernightFixTests.cat, OvernightFixTests.acct, OvernightFixTests.bill)
    serve, req, row = RegisterActionTests.serve, RegisterActionTests.req, RegisterActionTests.row
    lines = SplitsAndLoanReceiptTests.lines
    info, save = SplitEditorTests.info, SplitEditorTests.save

    def split_entry(self):
        st = self.st
        self.chk = self.acct("Checking")
        self.groc, self.fun, self.house = self.cat("Groceries"), self.cat("Dining Out"), self.cat("Household")
        tid = st.save_transaction({"account_id": self.chk, "date": self.day(-3), "payee": "Market", "amount": "-100",
                                   "category_id": self.groc})
        self.save(tid, [{"category_id": self.fun, "amount": "30"}])   # (made by the creation carve: 70 + 30)
        return tid

    def amount(self, tid, amount, lines):
        return self.c.status("POST", f"/api/transactions/{tid}/amount", {"amount": amount, "lines": lines}, env=1)

    def test_a_new_amount_saves_only_with_a_split_that_adds_up(self):
        self.serve()
        tid = self.split_entry()
        g, f, h = self.groc, self.fun, self.house
        i = self.info(tid)
        self.assertEqual((i["mode"], i["remainder"], i["total"]), ("split", False, 10000))
        before = sorted(self.lines(tid))
        # Up to 120: the old parts leave 20.00 to place; refused at the API, nothing changes.
        self.assertEqual(self.amount(tid, "120", [{"category_id": g, "amount": "70"}, {"category_id": f, "amount": "30"}]), 400)
        self.assertEqual(sorted(self.lines(tid)), before)
        # Placed by adding a part: the amount and the split together.
        r = self.req("POST", f"/api/transactions/{tid}/amount", {"amount": "120", "lines": [
            {"category_id": g, "amount": "70"}, {"category_id": f, "amount": "30"}, {"category_id": h, "amount": "20"}]})[0]
        self.assertEqual(r["amount"], -12000)
        self.assertEqual(sorted(self.lines(tid)), sorted([(g, -7000), (f, -3000), (h, -2000)]))
        # Down to 90: 30.00 over with the parts as they are; refused; then rebalanced by changing the parts.
        self.assertEqual(self.amount(tid, "90", [{"category_id": g, "amount": "70"}, {"category_id": f, "amount": "30"},
                                                 {"category_id": h, "amount": "20"}]), 400)
        self.assertEqual(sum(a for _, a in self.lines(tid)), -12000)
        self.req("POST", f"/api/transactions/{tid}/amount", {"amount": "90", "lines": [
            {"category_id": g, "amount": "60"}, {"category_id": f, "amount": "30"}]})
        self.assertEqual(sorted(self.lines(tid)), sorted([(g, -6000), (f, -3000)]))
        # A part needs a category: the counting line never takes one, and a part without one is refused.
        self.assertEqual(self.amount(tid, "100", [{"category_id": g, "amount": "60"}, {"category_id": f, "amount": "30"},
                                                  {"amount": "10"}]), 400)
        self.assertEqual(sum(a for _, a in self.lines(tid)), -9000)

    def test_an_interrupted_save_changes_nothing(self):
        self.serve()
        st = self.st
        tid = self.split_entry()
        before = sorted(self.lines(tid))
        rows_before = st.q("SELECT * FROM transactions ORDER BY id")
        # The third part's category doesn't exist: the first two lines are already rewritten when it fails.
        with self.assertRaises(Exception):
            st.rebalance_split(tid, "150", [{"category_id": self.groc, "amount": "70"}, {"category_id": self.fun, "amount": "30"},
                                           {"category_id": 999999, "amount": "50"}])
        self.assertEqual(sorted(self.lines(tid)), before)
        self.assertEqual(st.q("SELECT * FROM transactions ORDER BY id"), rows_before)

    def test_only_a_register_split_the_person_may_edit(self):
        self.serve()
        st = self.st
        tid = self.split_entry()
        # Locked: refused (the lock's own answer), nothing changes.
        st.set_status(tid, "C")
        self.assertEqual(self.amount(tid, "100", [{"category_id": self.groc, "amount": "70"}, {"category_id": self.fun, "amount": "30"}]), 409)
        # An entered bill's split, a plain entry and a paystub keep their own ways.
        bid = st.save_bill({"kind": "bill", "payee": "Costco", "account_id": self.chk, "amount": "200", "frequency": "Monthly",
                            "next_date": self.day(-1), "category_id": self.groc})
        btid = st.enter_bill(bid, {"amount": "200", "split": [{"category_id": self.house, "amount": "45"}]})
        self.assertEqual(self.amount(btid, "200", [{"category_id": self.groc, "amount": "155"}, {"category_id": self.house, "amount": "45"}]), 409)
        plain = st.save_transaction({"account_id": self.chk, "date": self.day(-2), "payee": "Shop", "amount": "-10",
                                     "category_id": self.groc})
        self.assertEqual(self.amount(plain, "10", [{"category_id": self.groc, "amount": "10"}]), 409)

    def test_the_screen_markup(self):
        js = RegisterFilterTests.app_js(self)
        self.assertIn('plainRegisterSplit(g) ? "" : " " + g.slice().reverse().map(p => esc(label(p))).join(" · ")}', js)
        self.assertIn("if (cents !== Math.abs(total)) return { rebalance: true, cents, date: d };", js)
        self.assertIn('await api("POST", `/api/transactions/${top.id}/amount`, { amount: (cents / 100).toFixed(2), lines: parts });', js)
        self.assertIn('splitEditorHtml("editSplit", tr("Still to place"), lines, true)', js)

    def test_on_the_screen_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        st = self.st
        tid = self.split_entry()
        bid = st.save_bill({"kind": "bill", "payee": "Costco", "account_id": self.chk, "amount": "200", "frequency": "Monthly",
                            "next_date": self.day(-1), "category_id": self.groc})
        btid = st.enter_bill(bid, {"amount": "200", "split": [{"category_id": self.house, "amount": "45"}]})
        gid, bgid = self.row(tid)["group_id"], self.row(btid)["group_id"]
        # A loan payment from the same account (its parts are computed: it keeps its Parts field).
        loan = self.req("POST", "/api/loans", {"name": "Car", "original_amount": "10000", "apr": "5", "payments_per_year": 12,
                                               "num_payments": 48, "first_payment": self.day(-5), "pay_from_account_id": self.chk})[0]["id"]
        pay = self.req("POST", f"/api/loans/{loan}/pay", {"account_id": self.chk})[0]
        lgid = self.row(pay["ids"][0])["group_id"]
        r = _run_check(self, "splits_screen_check.js", "alex", "correct-horse",
                              str(self.chk), str(gid), str(bgid), str(self.house), self.day(-5), str(lgid))
        # Item 1: the pill alone on a register split; its parts in the ▸ rows; an entered bill keeps its list.
        self.assertEqual(r["row"], {"summary": "Split", "pill": True, "partsShown": 2})
        self.assertIn(" · ", r["billRow"])
        # The entry line (Mike, 2026-12-09): no Parts field for a category split, a register one or an
        # entered bill's; a loan payment keeps its field. Date, the payee and Amount stay.
        for labels in (r["entrySplit"], r["entryBill"]):
            self.assertNotIn("Parts", labels)
            self.assertIn("Date", labels)
            self.assertIn("Amount", labels)
        self.assertIn("Parts", r["entryLoan"])
        # Item 2: a bigger amount opens the editor with what's left to place; Save is refused at non-zero.
        up = r["up"]
        self.assertTrue(up["why"].startswith("The amount changed, so the split must add up to the new amount"), up)
        self.assertEqual((up["name"], up["left"], up["lines"], up["catOnTop"]), ("Still to place", "$20.00", 2, False))
        self.assertIn("still to place", up["refused"])
        self.assertEqual(r["afterRefused"], [-7000, -3000])
        # Cancel: the old amount and split, exactly.
        self.assertEqual(r["afterCancel"], [-7000, -3000])
        # A smaller amount shows what's over; balanced, it saves the amount and the split together.
        dn = r["down"]
        self.assertEqual((dn["name"], dn["left"]), ("Over", "-$10.00"))
        self.assertEqual(r["afterDown"], [-6000, -3000])
        # Placing with a new part.
        self.assertEqual(r["afterUp"], [-6000, -3000, -2000])
        # The amount unchanged: no editor, the date saved as today.
        self.assertEqual(r["sameAmount"], {"editor": False, "date": self.day(-5), "sum": -11000})

    def test_the_readme_has_no_real_version(self):
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "README.md"), encoding="utf-8") as f:
            readme = f.read()
        self.assertIn("`ghcr.io/moneythistle/moneythistle:<version>` (exactly that\nversion) or `:<major>.<minor>`", readme.replace("\r\n", "\n"))
        self.assertIsNone(re.search(r"moneythistle:\d+\.\d+", readme))


class PromoEnvTests(unittest.TestCase):
    """The tracker's Account list spans the person's editable environments (Mike's design, 2026-12-09):
    a promotion is filed with its card's environment, and moving it there keeps every field."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def world(self):
        """Alex: Personal (1) and Household (owner); Ana's home, where Alex only views."""
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        sysm = self.system
        me = self.c.call("GET", "/api/me")["user"]["id"]
        self.home = sysm.create_env(me, "Household")
        sysm.create_user("ana", "ana-pass-123")
        ana = sysm.q1("SELECT id FROM users WHERE username='ana'")["id"]
        self.anas = sysm.create_env(ana, "Ana's home")
        sysm.set_member(self.anas, "alex", "viewer")
        card = lambda env, name: sysm.store(env).save_account({"name": name, "type": "Credit Card", "opening_balance": "0",
                                                                "opening_date": self.day(-60)})
        self.visa1, self.rewards, self.visa2, self.ana_card = (card(1, "Visa"), card(self.home, "Rewards Card"),
                                                               card(self.home, "Visa"), card(self.anas, "Ana Card"))
        self.chk2 = sysm.store(self.home).save_account({"name": "Joint checking", "type": "Checking", "opening_balance": "0",
                                                        "opening_date": self.day(-60)})

    def promos(self, env):
        return [(p["name"], p["balance"], p["balance_date"], p["end_date"], s["name"])
                for s in self.system.store(env).promotions()["sections"] for p in s["promos"]]

    def test_filing_and_moving_across_environments(self):
        self.world()
        st1, st2 = self.system.store(1), self.system.store(self.home)
        # A card in another editable environment: the promotion is filed there, not here.
        self.c.call("POST", "/api/promos", {"name": "Sofa", "balance": "600", "end_date": self.day(200),
                                             "account_id": self.rewards}, env=self.home)
        self.assertEqual([p[0] for p in self.promos(self.home)], ["Sofa"])
        self.assertEqual(self.promos(1), [])
        # A view-only environment: refused, nothing made.
        self.assertEqual(self.c.status("POST", "/api/promos", {"name": "X", "balance": "1", "end_date": self.day(100),
                                                                "account_id": self.ana_card}, env=self.anas), 403)
        self.assertEqual(self.system.store(self.anas).q1("SELECT COUNT(*) n FROM promos")["n"], 0)
        # Sections and new names stay home.
        self.c.call("POST", "/api/promos", {"name": "Rug", "balance": "50", "end_date": self.day(90), "section_name": "Store card"}, env=1)
        self.assertEqual([p[0] for p in self.promos(1)], ["Rug"])
        # Moving: every field as it was, the balance's date too.
        pid = st1.save_promo({"name": "TV", "balance": "1100", "end_date": self.day(350), "account_id": self.visa1})
        st1.db.execute("UPDATE promos SET balance_date=? WHERE id=?", (self.day(-40), pid))
        st1.db.commit()
        before = next(p for p in self.promos(1) if p[0] == "TV")
        # A failure on the way (not a card there): nothing moves, the original stays.
        self.assertEqual(self.c.status("POST", f"/api/promos/{pid}/move", {"env_id": self.home, "account_id": self.chk2}, env=1), 400)
        self.assertEqual(next(p for p in self.promos(1) if p[0] == "TV"), before)
        # A view-only environment: refused, the original stays.
        self.assertEqual(self.c.status("POST", f"/api/promos/{pid}/move", {"env_id": self.anas, "account_id": self.ana_card}, env=1), 403)
        self.assertTrue(st1.promo_exists(pid))
        r = self.c.call("POST", f"/api/promos/{pid}/move", {"env_id": self.home, "account_id": self.visa2}, env=1)
        self.assertEqual(r["env_id"], self.home)
        self.assertFalse(st1.promo_exists(pid))
        moved = next(p for p in self.promos(self.home) if p[0] == "TV")
        self.assertEqual(moved[:4], before[:4])
        self.assertEqual(moved[4], "Visa")
        self.assertNotIn("TV", [p[0] for p in self.promos(1)])

    def test_the_dialog_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        st1 = self.system.store(1)
        pid = st1.save_promo({"name": "TV", "balance": "1100", "end_date": self.day(350), "account_id": self.visa1})
        st1.db.execute("UPDATE promos SET balance_date=? WHERE id=?", (self.day(-40), pid))
        st1.db.commit()
        r = _run_check(self, "promo_env_check.js", "alex", "correct-horse",
                              f"c:{self.home}:{self.rewards}", f"c:{self.home}:{self.visa2}", str(pid))
        self.assertEqual(r["env"], 1)
        texts = dict(r["addOptions"])
        # Both editable environments' cards, told apart; none from the view-only one.
        self.assertEqual(texts[f"c:{self.home}:{self.rewards}"], "Rewards Card (Household)")
        self.assertEqual(texts[f"c:{self.home}:{self.visa2}"], "Visa (Household)")
        self.assertTrue(any(v.startswith("s:") and t == "Visa" for v, t in r["addOptions"]))   # (this one's own Visa)
        self.assertFalse(any("Ana" in t for _, t in r["addOptions"]))
        self.assertIn("new", texts)
        # Added there, named in the confirmation; this environment unchanged and still shown.
        self.assertIn("Promotion added to Rewards Card in Household", r["addToast"])
        self.assertEqual(r["addedHere"], ["TV"])
        self.assertEqual(r["envAfterAdd"], 1)
        self.assertIn(("Sofa", 60000), [(p[0], p[1]) for p in self.promos(self.home)])
        # Edited to a card in another environment: moved, every field intact.
        self.assertIn(f"c:{self.home}:{self.visa2}", dict(r["editOptions"]))
        self.assertIn("Promotion moved to Visa in Household", r["moveToast"])
        self.assertEqual(r["leftHere"], [])
        moved = next(p for p in self.promos(self.home) if p[0] == "TV")
        self.assertEqual(moved[:4], ("TV", 110000, self.day(-40), self.day(350)))


class TrackerMergeTests(unittest.TestCase):
    """The tracker goes environment neutral (Mike's ruling, 2026-12-09): it gathers the promotions of every
    card the person can write to, plus the typed-name ones of environments they can edit; each promotion is
    changed in its own environment."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def world(self, euro=True):
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        sysm = self.system
        me = self.c.call("GET", "/api/me")["user"]["id"]
        self.home = sysm.create_env(me, "Household")
        sysm.create_user("ana", "ana-pass-123", display_name="Ana")
        ana_id = sysm.q1("SELECT id FROM users WHERE username='ana'")["id"]
        self.anas = sysm.create_env(ana_id, "Ana's home")          # (Alex only views it)
        sysm.set_member(self.anas, "alex", "viewer")
        self.anacards = sysm.create_env(ana_id, "Ana's cards")     # (two cards shared to Alex: one to edit, one to view)
        if euro:
            sysm.store(self.home).set_money_settings({"home": "EUR"})
        card = lambda env, name, cur=None: sysm.store(env).save_account(dict(
            {"name": name, "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)}, **({"currency": cur} if cur else {})))
        self.visa = card(1, "Visa")
        self.rewards = card(self.home, "Rewards Card", "EUR" if euro else None)
        self.home_card = card(self.anas, "Ana Home Card")
        self.ana_visa, self.ana_amex = card(self.anacards, "Ana Visa"), card(self.anacards, "Ana Amex")
        self.ana = Client(self.c.base)
        self.ana.call("POST", "/api/login", {"username": "ana", "password": "ana-pass-123"})
        self.sids = {}
        for acct, access in ((self.ana_visa, "edit"), (self.ana_amex, "view")):
            sid = self.ana.call("POST", "/api/shares", {"env_id": self.anacards, "account_id": acct, "to_user": "alex", "access": access})["id"]
            self.c.call("POST", f"/api/shares/{sid}/approve", {"env_id": self.home})
            self.sids[access] = sid
        P = lambda env, name, bal, days, acct: sysm.store(env).save_promo({"name": name, "balance": bal, "end_date": self.day(days),
                                                                          "account_id": acct})
        self.p_tv = P(1, "TV", "600", 185, self.visa)                       # 100 a month
        self.p_sofa = P(self.home, "Sofa", "500", 155, self.rewards)        # 100 (EUR)
        self.p_rug = P(self.anas, "Rug", "300", 95, self.home_card)          # (view only: not Alex's to pay)
        self.p_anatv = P(self.anacards, "Ana TV", "400", 125, self.ana_visa)  # 100 (shared to edit)
        self.p_amex = P(self.anacards, "Amex promo", "200", 95, self.ana_amex)  # (shared to view only)

    def view(self, env):
        return self.c.call("GET", "/api/tracker", env=env)

    def names(self, v):
        return sorted((s["name"], s["env_id"]) for s in v["sections"])

    def test_the_gathered_view_and_its_totals(self):
        self.world()
        for env in (1, self.home):   # (the same, from either environment)
            v = self.view(env)
            self.assertEqual(self.names(v), sorted([("Visa", 1), ("Rewards Card", self.home), ("Ana Visa", self.anacards)]))
            self.assertEqual(v["sections"][0]["env_id"], env)   # (this environment's first)
            shared = next(s for s in v["sections"] if s["name"] == "Ana Visa")
            self.assertEqual((shared["shared_by"], shared["writable"]), ("Ana", True))
            # Two main currencies: a total each, never one mixed sum (USD: TV + Ana TV; EUR: Sofa).
            self.assertEqual(sorted((g["currency"], g["total"]) for g in v["grand"]), [("EUR", 10000), ("USD", 20000)])
        self.assertEqual(self.view(1)["grand"][0]["currency"], "USD")
        self.assertEqual(self.view(self.home)["grand"][0]["currency"], "EUR")
        # The view-only environment, from inside: its own tracker as ever, read only (and the rest as usual).
        v = self.view(self.anas)
        rug = next(s for s in v["sections"] if s["name"] == "Ana Home Card")
        self.assertEqual((rug["writable"], v["sections"][0]["name"]), (False, "Ana Home Card"))
        self.assertNotIn("Ana Home Card", [c["name"] for c in v["cards"]])
        # The card's owner sees her own (the shared one's promotion is the same one).
        mine = self.ana.call("GET", "/api/tracker", env=self.anacards)
        self.assertIn(("Ana Visa", self.anacards), self.names(mine))
        self.assertEqual(next(s for s in mine["sections"] if s["name"] == "Ana Visa")["promos"][0]["id"], self.p_anatv)
        # Ana owns both of hers: her view gathers both, her own Amex included (it's hers to pay).
        self.assertEqual([s["name"] for s in self.ana.call("GET", "/api/tracker", env=self.anas)["sections"]],
                         ["Ana Home Card", "Ana Visa", "Ana Amex"])
        # Someone whose cards all sit in one environment sees exactly that environment's tracker, totals too.
        self.system.create_user("solo", "solo-pass-123")
        solo_id = self.system.q1("SELECT id FROM users WHERE username='solo'")["id"]
        solo_env = self.system.create_env(solo_id, "Solo")
        so = self.system.store(solo_env)
        card = so.save_account({"name": "Card", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        so.save_promo({"name": "Desk", "balance": "300", "end_date": self.day(95), "account_id": card})
        solo = Client(self.c.base)
        solo.call("POST", "/api/login", {"username": "solo", "password": "solo-pass-123"})
        v, page = solo.call("GET", "/api/tracker", env=solo_env), so.promotions()
        self.assertEqual([(s["name"], s["promo_total"]) for s in v["sections"]], [(s["name"], s["promo_total"]) for s in page["sections"]])
        self.assertEqual(v["grand"], [{"currency": page["home"], "total": page["grand_total"], "approximate": page["approximate"]}])

    def test_changes_go_to_the_promotions_home_and_are_checked(self):
        self.world(euro=False)
        sysm = self.system
        # A shared card (edit): changed at its home; the owner's tracker shows it.
        self.c.call("PUT", f"/api/tracker/promos/{self.anacards}/{self.p_anatv}", {"balance": "350"}, env=1)
        self.assertEqual(sysm.store(self.anacards).q1("SELECT balance FROM promos WHERE id=?", (self.p_anatv,))["balance"], 35000)
        made = self.c.call("POST", "/api/tracker/promos", {"env_id": self.anacards, "account_id": self.ana_visa, "name": "Ana chair",
                                                           "balance": "90", "end_date": self.day(200)}, env=self.home)
        self.assertEqual(made["env_id"], self.anacards)
        ana_view = self.ana.call("GET", "/api/tracker", env=self.anacards)
        self.assertIn("Ana chair", [p["name"] for s in ana_view["sections"] for p in s["promos"]])
        # View only: refused (a view share, a view-only environment), nothing changes.
        for env, pid in ((self.anacards, self.p_amex), (self.anas, self.p_rug)):
            self.assertEqual(self.c.status("PUT", f"/api/tracker/promos/{env}/{pid}", {"balance": "1"}, env=1), 403)
        self.assertEqual(self.c.status("POST", "/api/tracker/promos", {"env_id": self.anacards, "account_id": self.ana_amex,
                                                                        "name": "X", "balance": "1", "end_date": self.day(30)}, env=1), 403)
        self.assertEqual(self.c.status("POST", "/api/tracker/promos", {"env_id": self.anacards, "section_name": "Mine",
                                                                        "name": "X", "balance": "1", "end_date": self.day(30)}, env=1), 403)
        self.assertEqual(sysm.store(self.anacards).q1("SELECT balance FROM promos WHERE id=?", (self.p_amex,))["balance"], 20000)
        # A typed name, set up while in Personal, lives where it was asked to (Household) ...
        r = self.c.call("POST", "/api/tracker/promos", {"env_id": self.home, "section_name": "Store card", "name": "Lamp",
                                                         "balance": "80", "end_date": self.day(150)}, env=1)
        self.assertEqual(r["env_id"], self.home)
        self.assertIn(("Store card", self.home), self.names(self.view(self.home)))
        self.assertEqual([s["name"] for s in sysm.store(self.home).promotions()["sections"] if s["name"] == "Store card"], ["Store card"])
        # ... and an edit moves it home to Personal, under the same name; Household's section goes with it.
        lamp = sysm.store(self.home).q1("SELECT * FROM promos WHERE id=?", (r["id"],))
        moved = self.c.call("POST", f"/api/tracker/promos/{self.home}/{r['id']}/move", {"to_env": 1}, env=1)
        self.assertEqual(moved["env_id"], 1)
        there = sysm.store(1).q1("SELECT p.*, s.name AS section FROM promos p JOIN promo_sections s ON s.id=p.section_id WHERE p.id=?",
                                 (moved["id"],))
        self.assertEqual((there["name"], there["balance"], there["balance_date"], there["end_date"], there["section"]),
                         (lamp["name"], lamp["balance"], lamp["balance_date"], lamp["end_date"], "Store card"))
        self.assertNotIn("Store card", [s["name"] for s in sysm.store(self.home).promotions()["sections"]])
        # A card's promotion moves only with a card; nothing is looked up where the person can't change it.
        self.assertEqual(self.c.status("POST", f"/api/tracker/promos/1/{self.p_tv}/move", {"to_env": self.home}, env=1), 400)
        self.assertEqual(self.c.status("PUT", f"/api/tracker/promos/{self.anas}/999", {"balance": "1"}, env=1), 403)

    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        sysm = self.system
        # (since the environment bar decides what's visible, 2026-12-10: Alex's starred view holds Personal,
        # Household and Ana's Visa, which a new session opens on)
        self.c.call("PUT", "/api/envbar", {"op": "init", "env": 1})
        vid = self.c.call("PUT", "/api/envbar", {"op": "create", "name": "Cards"})["state"]["sel"][2:]
        for key in (f"e:{self.home}", f"s:{self.sids['edit']}"):
            self.c.call("PUT", "/api/envbar", {"op": "members", "view": vid, "key": key, "on": True})
        self.c.call("PUT", "/api/envbar", {"op": "star", "key": f"v:{vid}"})
        r = _run_check(self, "tracker_merge_check.js", "alex", "correct-horse",
                              json.dumps({"home": self.home, "anas": self.anas, "anacards": self.anacards, "sofa": self.p_sofa,
                                          "rewards": self.rewards, "end": self.day(220)}))
        # Personal's tracker: its own section first, then Household's and the shared card, each labeled; nothing
        # from the view-only environment or the view share.
        self.assertEqual(r["personal"]["heads"], ["Visa card", "Rewards Card card (Household)", "Ana Visa card (shared by Ana)"])
        self.assertEqual(r["personal"]["grand"], ["$200.00", "€100.00"])   # (two currencies: a total each)
        # An in-place balance edit on Household's promotion saves there, and its figures follow.
        self.assertEqual(sysm.store(self.home).q1("SELECT balance FROM promos WHERE id=?", (self.p_sofa,))["balance"], 25000)
        self.assertNotEqual(r["afterEdit"]["payment"], r["personal"]["sofaPayment"])
        # Added to Household's card from Personal: stays in view, in its labeled section; named in the confirmation.
        self.assertIn("Promotion added to Rewards Card in Household", r["added"]["toast"])
        self.assertIn("Chair", r["added"]["rows"])
        self.assertIn("Chair", [p["name"] for s in sysm.store(self.home).promotions()["sections"] for p in s["promos"]])
        # A typed name, asked where it lives: Household chosen while standing in Personal.
        self.assertEqual(r["typed"]["envOptions"][0], "Personal")
        self.assertIn("Household", r["typed"]["envOptions"])
        self.assertTrue(r["typed"]["envShown"])
        self.assertIn("Promotion added to Store card in Household", r["typed"]["toast"])   # (filed there: the API test checks the store)
        # Edited to Personal: moved home, Household's section gone.
        self.assertIn("Promotion moved to Store card in Personal", r["moved"]["toast"])
        self.assertIn("Store card", [s["name"] for s in sysm.store(1).promotions()["sections"]])
        self.assertNotIn("Store card", [s["name"] for s in sysm.store(self.home).promotions()["sections"]])
        # In the view-only environment: its own tracker, read only.
        self.assertEqual(r["viewOnly"]["heads"][0], "Ana Home Card card")
        self.assertEqual(r["viewOnly"]["inputs"], 0)


class MenuActionsTests(unittest.TestCase):
    """Mike's field report (2026-12-09): on narrow screens Sign out and Shut down move from the bar into
    the Menu; on wide ones they stay in the bar. One visible copy of each at any width."""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown

    def test_the_markup(self):
        js = RegisterFilterTests.app_js(self)
        css_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static", "style.css")
        with open(css_path, encoding="utf-8") as f:
            css = f.read()
        # One condition for both: header.top's "menu" class, which also shows the Menu button.
        self.assertIn("header.top.menu .menubtn { display: inline-flex;", css)
        self.assertIn("nav.tabs .menu-actions { display: none; }", css)
        self.assertIn("header.top.menu nav.tabs .menu-actions { display: flex;", css)
        self.assertIn("header.top.menu #envbar #signOut, header.top.menu #envbar #shutDown { display: none; }", css)
        self.assertIn('q("#menuSignOut", box).onclick = () => { close(); signOutNow(); };', js)
        self.assertIn('if (q("#menuShutDown", box)) q("#menuShutDown", box).onclick = () => { close(); shutDownApp(); };', js)
        self.assertIn("const canShutDown = () => !!(S.me && S.me.user.is_admin && S.meta && S.meta.can_shutdown);", js)
        self.assertIn('const kids = [...tabs.children].filter(k => k.tagName === "A");', js)   # (the header's fit measures tabs only)

    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        app, base = MoneyTests._serve(self)
        stopped = []
        app.request_stop = lambda why="": stopped.append(why)   # (shutting down is available, as from main.py)
        app.in_docker = False
        c = self.c = Client(base)
        c.call("POST", "/api/setup", {"username": "alex", "password": "correct-horse"})
        c.call("PUT", "/api/settings", {"tour_done": True})
        r = _run_check(self, "menu_actions_check.js", "alex", "correct-horse")
        d = r["desktop"]
        self.assertEqual((d["menuMode"], d["menuBtn"], d["barSignOut"], d["barShutDown"], d["menuSignOut"], d["menuShutDown"]),
                         (False, False, True, True, False, False), d)
        p = r["phoneClosed"]
        self.assertEqual((p["menuMode"], p["menuBtn"], p["barSignOut"], p["barShutDown"]), (True, True, False, False), p)
        self.assertTrue(p["picker"])   # (the name and picker stay in the bar)
        self.assertEqual(p["docWidth"], p["innerWidth"])
        o = r["phoneOpen"]
        self.assertEqual((o["barSignOut"], o["barShutDown"], o["menuSignOut"], o["menuShutDown"]), (False, False, True, True), o)
        self.assertEqual(r["order"], {"afterTabs": True, "divider": "solid", "labels": ["Sign out", "⏻ Shut down"]})
        self.assertIn("Shut down MoneyThistle?", r["shutAsk"] or "")
        self.assertTrue(r["menuClosedAfterShut"])
        self.assertEqual(stopped, [])   # (declined: still running)
        self.assertTrue(r["stillUp"])
        self.assertEqual(r["signedOut"], {"signIn": True, "me": 401, "menuActions": False})


class EnvBarTests(unittest.TestCase):
    """The environment bar selects what's visible (Mike's rulings, 2026-12-10; Space idea 16): one
    environment, one account shared directly, or a view (several, or All). Per person; a new session
    opens on the favorite, else All; at the upgrade, the environment in use, starred."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve

    def world(self):
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        sysm = self.system
        self.me = self.c.call("GET", "/api/me")["user"]["id"]
        self.home = sysm.create_env(self.me, "Household")
        self.biz = sysm.create_env(self.me, "Business")
        sysm.store(self.home).set_money_settings({"home": "EUR"})
        acct = lambda env, name, bal, cur=None: sysm.store(env).save_account(dict(
            {"name": name, "type": "Checking", "opening_balance": bal, "opening_date": self.day(-30)}, **({"currency": cur} if cur else {})))
        self.p_chk = acct(1, "Personal Checking", "100")
        self.h_chk = acct(self.home, "Joint Account", "200", "EUR")
        self.b_chk = acct(self.biz, "Biz Account", "300")
        sysm.create_user("ana", "ana-pass-123", display_name="Ana")
        ana_id = sysm.q1("SELECT id FROM users WHERE username='ana'")["id"]
        self.anacards = sysm.create_env(ana_id, "Ana's cards")
        self.ana_visa = sysm.store(self.anacards).save_account({"name": "Ana Visa", "type": "Credit Card", "opening_balance": "0",
                                                                 "opening_date": self.day(-60)})
        self.ana = Client(self.c.base)
        self.ana.call("POST", "/api/login", {"username": "ana", "password": "ana-pass-123"})
        self.sid = self.ana.call("POST", "/api/shares", {"env_id": self.anacards, "account_id": self.ana_visa, "to_user": "alex",
                                                          "access": "edit"})["id"]
        self.c.call("POST", f"/api/shares/{self.sid}/approve", {"env_id": self.home})

    def bar(self, op=None, **k):
        return self.c.call("PUT", "/api/envbar", dict(op=op, **k)) if op else self.c.call("GET", "/api/envbar")

    def get(self, path, env=1, shares=None, anchor=None, view=None):
        req = self.c._req("GET", path, None, env)
        if shares is not None:
            req.add_header("X-HomeLedger-Shares", shares)
        if anchor is not None:
            req.add_header("X-HomeLedger-Anchor", str(anchor))
        if view is not None:
            req.add_header("X-HomeLedger-View", view)
        with self.c.opener.open(req) as r:
            return json.loads(r.read())

    def test_a_direct_share_in_the_view_counts_wherever_it_was_accepted(self):
        # Finding 58: a view of Personal + Ana's Visa (accepted into Household, which isn't in view).
        self.world()
        ast = self.system.store(self.anacards)
        groc = ast.q1("SELECT id FROM categories WHERE name='Groceries'")["id"]
        ast.save_transaction({"account_id": self.ana_visa, "date": self.day(-2), "amount": "-45", "payee": "Market", "category_id": groc})
        frm = f"from={self.day(-10)}&to={self.day(0)}"
        view = dict(env=1, shares=str(self.sid), anchor=1, view="1")
        self.assertEqual([a["name"] for a in self.get("/api/shares/incoming", **view)], ["Ana Visa"])   # (the Accounts list)
        self.assertEqual(sum(r["total"] for r in self.get(f"/api/reports/spending?kind=expense&{frm}", **view)), 4500)
        s = self.get("/api/summary", **view)
        self.assertEqual(([a["name"] for a in s["shared_accounts"]], s["net_worth"]), (["Ana Visa"], 10000 - 4500))
        # Not in view: exactly as before (d019c1d).
        out = dict(env=1, shares="-", anchor=1, view="1")
        self.assertEqual(self.get("/api/shares/incoming", **out), [])
        self.assertEqual(self.get("/api/summary", **out), self.get("/api/summary", env=1, shares="-"))
        self.assertEqual(self.get(f"/api/reports/spending?kind=expense&{frm}", **out), [])
        # Only another environment's own call (the screens asking Business for its list): nothing added there.
        self.assertEqual(self.get("/api/shares/incoming", env=self.biz, shares=str(self.sid), anchor=1, view="1"), [])
        # Household in view too: counted once, where it was accepted.
        both = dict(env=1, shares=str(self.sid), anchor=1, view=f"1,{self.home}")
        self.assertEqual(sum(r["total"] for r in self.get(f"/api/reports/spending?kind=expense&{frm}&scope=all&envs=1,{self.home}", **both)), 4500)
        s = self.get(f"/api/summary?scope=all&envs=1,{self.home}", **both)
        self.assertEqual([a["name"] for a in s["shared_accounts"]], ["Ana Visa"])
        self.assertEqual([a["name"] for a in self.get("/api/shares/incoming", **both)], [])   # (listed with Household instead)
        self.assertEqual([a["name"] for a in self.get("/api/shares/incoming", env=self.home, shares=str(self.sid), anchor=1,
                                                      view=f"1,{self.home}")], ["Ana Visa"])
        # Selected alone (the shared-only pages ask from where it was accepted): once.
        self.assertEqual([a["name"] for a in self.get("/api/shares/incoming", env=self.home, shares=str(self.sid), anchor=self.home,
                                                      view="-")], ["Ana Visa"])

    def test_the_personal_order(self):
        self.world()
        rules = lambda expr: EnvironmentDropdownTests.rules(self, expr)
        mine = lambda i, n: {"id": i, "name": n, "role": "owner", "members": []}
        theirs = {"id": 9, "name": "Ana's", "role": "editor", "members": [{"id": 2, "role": "owner", "display_name": "Ana"}]}
        envs = json.dumps([mine(1, "Personal"), mine(2, "Household"), mine(3, "Business"), theirs, mine(4, "Cabin")])
        # A stored order ranks within each group: own before shared holds; one not in it (Cabin) comes after.
        self.assertEqual(rules(f"envOrder({envs}, [9, 3, 1]).map(e => e.name)"), ["Business", "Personal", "Household", "Cabin", "Ana's"])
        self.assertEqual(rules(f"envOrder({envs}).map(e => e.name)"), ["Personal", "Household", "Business", "Cabin", "Ana's"])
        # Kept per person with the bar, across a fresh sign-in; views keep theirs when only environments move.
        b = self.bar("reorder", envs=[self.biz, 1, self.home], shares=[self.sid])
        self.assertEqual((b["state"]["eorder"], b["state"]["sorder"]), ([self.biz, 1, self.home], [self.sid]))
        again = Client(self.c.base)
        again.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        self.assertEqual(again.call("GET", "/api/envbar")["state"]["eorder"], [self.biz, 1, self.home])
        self.assertEqual(self.ana.call("GET", "/api/envbar")["state"]["eorder"], [])
        js = RegisterFilterTests.app_js(self)
        # The same order for the bar's menu and the chooser of where something new goes.
        self.assertIn("const envs = envOrder(S.me.envs);", js)
        self.assertIn("${envOrder(vis).map(e =>", js)

    def test_the_rules(self):
        from moneyapp import envbar
        envs, shares = [1, 2, 3], [9]
        s, r = envbar.resolve(None, envs, shares)
        self.assertEqual((s["sel"], r["members"]), ("all", ["e:1", "e:2", "e:3", "s:9"]))   # (nothing yet: All)
        s = envbar.apply(s, "init", {"env": 2}, envs, shares, "x")
        self.assertEqual((s["sel"], s["fav"], s["init"]), ("e:2", "e:2", True))   # (the upgrade: where they were, starred)
        self.assertEqual(envbar.apply(s, "init", {"env": 3}, envs, shares, "x")["sel"], "e:2")   # (once only)
        s = envbar.apply(s, "create", {"name": "Home stuff"}, envs, shares, "v1")
        self.assertEqual((s["sel"], s["views"][0]["members"]), ("v:v1", ["e:2"]))   # (seeded with the selection)
        s = envbar.apply(s, "members", {"view": "v1", "key": "s:9", "on": True}, envs, shares, "")
        s = envbar.apply(s, "members", {"view": "v1", "key": "e:1", "on": True}, envs, shares, "")
        self.assertEqual(envbar.resolve(s, envs, shares)[1]["members"], ["e:1", "e:2", "s:9"])
        # Never empty; never "All" changed; names unique (any case), "All" taken.
        s2 = envbar.apply(s, "create", {"name": "Solo"}, envs, shares, "v2")
        s2 = envbar.apply(s2, "select", {"key": "e:3"}, envs, shares, "")
        self.assertEqual(s2["views"][1]["members"], ["e:1", "e:2", "s:9"])
        last = s2
        for key in ("e:1", "e:2"):
            last = envbar.apply(last, "members", {"view": "v2", "key": key, "on": False}, envs, shares, "")
        with self.assertRaises(ApiError) as e:
            envbar.apply(last, "members", {"view": "v2", "key": "s:9", "on": False}, envs, shares, "")
        self.assertIn("can't be empty", str(e.exception))
        for bad in ("home STUFF", "All", "", "x" * 41):
            with self.assertRaises(ApiError):
                envbar.apply(s, "create", {"name": bad}, envs, shares, "v9")
        with self.assertRaises(ApiError):
            envbar.apply(s, "rename", {"view": "all", "name": "Z"}, envs, shares, "")
        with self.assertRaises(ApiError):
            envbar.apply(s, "star", {"key": "all"}, envs, shares, "")
        with self.assertRaises(ApiError):
            envbar.apply(s2, "rename", {"view": "v2", "name": "Home Stuff"}, envs, shares, "")
        # Gone entries are skipped without touching the view; all gone: All. The favorite clears with its target.
        s3 = envbar.apply(s, "star", {"key": "s:9"}, envs, shares, "")
        s3, r3 = envbar.resolve(s3, [1, 2], [])
        self.assertEqual((r3["members"], s3["views"][0]["members"], s3["fav"]), (["e:1", "e:2"], ["e:1", "e:2", "s:9"], None))
        s4, r4 = envbar.resolve(s, [3], [])
        self.assertEqual((s4["sel"], r4["members"]), ("all", ["e:3"]))
        # One favorite; starring it again clears it; a session opens on it, else on All.
        s5 = envbar.apply(s, "star", {"key": "v:v1"}, envs, shares, "")
        self.assertEqual(s5["fav"], "v:v1")
        self.assertEqual(envbar.apply(envbar.apply(s5, "select", {"key": "e:3"}, envs, shares, ""), "session", {}, envs, shares, "")["sel"], "v:v1")
        s6 = envbar.apply(s5, "star", {"key": "v:v1"}, envs, shares, "")
        self.assertIsNone(s6["fav"])
        self.assertEqual(envbar.apply(s6, "session", {}, envs, shares, "")["sel"], "all")
        # Delete: the selected one goes back to All; a starred one takes the star with it. Reorder keeps every view.
        s7 = envbar.apply(s5, "delete", {"view": "v1"}, envs, shares, "")
        self.assertEqual((s7["sel"], s7["fav"], s7["views"]), ("all", None, []))
        s8 = envbar.apply(s2, "reorder", {"order": ["v2"]}, envs, shares, "")
        self.assertEqual([v["id"] for v in s8["views"]], ["v2", "v1"])

    def test_the_bar_over_the_api(self):
        self.world()
        b = self.bar()
        self.assertFalse(b["state"]["init"])
        self.assertEqual([(s["share_id"], s["name"], s["shared_by"]) for s in b["shares"]], [(self.sid, "Ana Visa", "Ana")])
        b = self.bar("init", env=self.home)
        self.assertEqual((b["state"]["sel"], b["state"]["fav"], b["resolved"]["envs"]), (f"e:{self.home}", f"e:{self.home}", [self.home]))
        b = self.bar("select", key="all")
        self.assertEqual((b["resolved"]["envs"], b["resolved"]["shares"]), ([1, self.home, self.biz], [self.sid]))
        b = self.bar("create", name="Family")
        vid = b["state"]["sel"][2:]
        b = self.bar("members", view=vid, key=f"e:{self.biz}", on=False)
        self.assertEqual(b["resolved"]["members"], ["e:1", f"e:{self.home}", f"s:{self.sid}"])
        self.assertEqual(self.c.status("PUT", "/api/envbar", {"op": "rename", "view": vid, "name": ""}), 400)
        self.assertEqual(self.c.status("PUT", "/api/envbar", {"op": "select", "key": "e:999"}), 404)
        self.assertEqual(self.c.status("PUT", "/api/envbar", {"op": "members", "view": vid, "key": f"e:{self.anacards}", "on": True}), 404)
        # Kept per person: Ana's bar is her own.
        self.assertEqual(self.ana.call("GET", "/api/envbar")["state"]["views"], [])
        # The defaults follow the browser tab, not the sign-in (Mike's ruling, 2026-12-11; revised from the
        # sign-in rule): a new sign-in changes nothing here; the remembered selection and the favorite are as
        # they were, and each tab asks for what it shows (?sel=), its own, never stored by asking.
        again = Client(self.c.base)
        again.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        b = again.call("GET", "/api/envbar")
        self.assertEqual((b["state"]["sel"], b["state"]["fav"]), (f"v:{vid}", f"e:{self.home}"))
        b = again.call("GET", f"/api/envbar?sel=e:{self.home}")
        self.assertEqual((b["resolved"]["sel"], b["resolved"]["envs"], b["state"]["sel"]), (f"e:{self.home}", [self.home], f"v:{vid}"))
        self.assertEqual(again.call("GET", "/api/envbar?sel=v:gone")["resolved"]["sel"], "all")   # (a tab's view deleted elsewhere: All)
        # A change made in one tab keeps that tab's selection in the answer (a star, here), and selecting
        # saves the person's remembered selection (where a new tab starts with nothing starred).
        b = again.call("PUT", "/api/envbar", {"op": "star", "key": f"e:{self.home}", "sel": "e:1"})
        self.assertEqual((b["resolved"]["sel"], b["state"]["fav"]), ("e:1", None))
        b = again.call("PUT", "/api/envbar", {"op": "select", "key": f"e:{self.biz}", "sel": "e:1"})
        self.assertEqual((b["resolved"]["sel"], b["state"]["sel"]), (f"e:{self.biz}", f"e:{self.biz}"))
        # Nothing about the bar is kept with the money data.
        self.assertNotIn("envbar", json.dumps(self.system.store(1).q("SELECT * FROM accounts")))

    def test_shared_accounts_count_only_in_view(self):
        self.world()
        shared = lambda h: [a["name"] for a in self.get("/api/shares/incoming", env=self.home, shares=h)]
        self.assertEqual(shared(None), ["Ana Visa"])         # (no header: an older screen, the API: as before)
        self.assertEqual(shared(str(self.sid)), ["Ana Visa"])
        self.assertEqual(shared("-"), [])                    # (not in view: not counted)
        # Its spending counts in the receiving environment's figures only while it's in view.
        ast = self.system.store(self.anacards)
        groc = ast.q1("SELECT id FROM categories WHERE name='Groceries'")["id"]
        ast.save_transaction({"account_id": self.ana_visa, "date": self.day(-2), "amount": "-45", "payee": "Market", "category_id": groc})
        spent = lambda h: sum(r["total"] for r in self.get(f"/api/reports/spending?kind=expense&from={self.day(-10)}&to={self.day(0)}",
                                                           env=self.home, shares=h))
        self.assertEqual((spent(str(self.sid)), spent("-")), (4500, 0))
        # Shared accounts are never where something new goes: the bar only offers environments to create in
        # (the screens ask among those in view), and an account can't be added through a share.
        self.assertEqual(self.c.status("POST", "/api/accounts", {"name": "X", "type": "Checking"}, env=self.anacards), 403)

    def test_one_selection_behaves_as_before(self):
        # Equivalence: with one environment in view the screens send what they sent before (no scope),
        # and with no account shared directly the shares header changes no answer at all.
        self.world()
        today = dt.date.today().isoformat()
        for env in (1, self.home, self.biz):
            for path in ("/api/summary", "/api/accounts", f"/api/budget?month={today[:7]}", "/api/bills?days=30",
                         f"/api/reports/spending?kind=expense&from={self.day(-60)}&to={today}", "/api/forecast?days=30"):
                if env == self.home:
                    # (Household receives the direct share: it counts only while selected, so that list differs by it alone)
                    a, b = self.get(path, env=env, shares=str(self.sid)), self.get(path, env=env)
                else:
                    a, b = self.get(path, env=env, shares="-"), self.get(path, env=env)
                self.assertEqual(a, b, (env, path))
        js = RegisterFilterTests.app_js(self)
        self.assertIn('function scopeQS() { return reportScopeAll() ? "&scope=all&envs=" + scopeEnvs().join(",") : ""; }', js)

    def test_the_tracker_follows_the_view(self):
        self.world()
        st = lambda env: self.system.store(env)
        card = lambda env, name: st(env).save_account({"name": name, "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        c1, cb = card(1, "Visa"), card(self.biz, "Biz Card")
        st(1).save_promo({"name": "TV", "balance": "600", "end_date": self.day(185), "account_id": c1})
        st(self.biz).save_promo({"name": "Desk", "balance": "300", "end_date": self.day(95), "account_id": cb})
        st(self.anacards).save_promo({"name": "Ana TV", "balance": "400", "end_date": self.day(125), "account_id": self.ana_visa})
        names = lambda envs, shares: sorted(p["name"] for s in self.get(f"/api/tracker?envs={envs}", env=1, shares=shares)["sections"]
                                            for p in s["promos"])
        self.assertEqual(names("1", "-"), ["TV"])                                     # (Personal alone)
        self.assertEqual(names(f"1,{self.biz}", "-"), ["Desk", "TV"])                 # (a view with Business)
        self.assertEqual(names(f"1,{self.home},{self.biz}", str(self.sid)), ["Ana TV", "Desk", "TV"])   # (All)
        self.assertEqual(names("-", str(self.sid)), ["Ana TV"])                       # (only the shared card in view)
        # The grand total covers what shows.
        v = self.get(f"/api/tracker?envs=1,{self.biz}", env=1, shares="-")
        self.assertEqual(sum(g["total"] for g in v["grand"]), sum(s["promo_total"] for s in v["sections"]))
        # Where a new promotion can go stays as 1.0.25 shipped it (every card the person can write to).
        self.assertEqual(sorted(c["name"] for c in self.get("/api/tracker?envs=1", env=1, shares="-")["cards"]),
                         ["Ana Visa", "Biz Card", "Visa"])

    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        # (a second account shared directly, so the "Shared with me" line can be ordered)
        amex = self.system.store(self.anacards).save_account({"name": "Ana Amex", "type": "Credit Card", "opening_balance": "0",
                                                               "opening_date": self.day(-60)})
        sid2 = self.ana.call("POST", "/api/shares", {"env_id": self.anacards, "account_id": amex, "to_user": "alex", "access": "view"})["id"]
        self.c.call("POST", f"/api/shares/{sid2}/approve", {"env_id": self.home})
        self.system.create_user("solo", "solo-pass-123")
        self.system.create_env(self.system.q1("SELECT id FROM users WHERE username='solo'")["id"], "Solo")
        r = _run_check(self, "env_bar_check.js", "alex", "correct-horse",
                              json.dumps({"home": self.home, "biz": self.biz, "sid": self.sid, "sid2": sid2, "hchk": self.h_chk,
                                          "solo": ["solo", "solo-pass-123"]}))
        u = r["upgrade"]   # (the upgrade: where they were, starred; everything as before)
        self.assertEqual((u["button"], u["starred"], u["underlined"], u["ticks"]), ("Personal", ["Personal"], ["Personal"], 0))
        self.assertEqual(u["heads"], ["Views", "Shared with me"])
        self.assertEqual(u["rows"], ["All", "+ New view", "Personal", "Household", "Business", "Ana Visa shared by Ana", "Ana Amex shared by Ana"])
        self.assertEqual((u["scopeQS"], u["hasBiz"], u["hasMine"]), ("", False, True))
        self.assertEqual(u["pickers"], 0)   # (no per-page "Show together" picker on Home, Accounts, Bills, Budget, Reports)
        a = r["all"]
        self.assertEqual((a["button"], a["ticks"], a["underlined"]), ("All", 0, ["All"]))
        self.assertTrue(a["hasBiz"] and a["hasMine"] and a["hasShared"])
        self.assertTrue("€" in a["home"] and "$" in a["home"])   # (two main currencies: a total each)
        self.assertIn("Net worth\n$400.00", a["home"])          # (never dollars and euros added up as one)
        self.assertIn("€200.00", a["home"].split("Net worth")[1])
        self.assertEqual(r["longPressKept"], 3)
        n = r["newView"]
        self.assertEqual((n["button"], n["ticks"], n["checked"]), ("Family", 5, 5))   # (seeded from All, then editable)
        self.assertFalse(n["hasBiz"])   # (Business ticked off: its accounts leave the page)
        self.assertTrue(n["emptyAsked"])
        self.assertEqual(n["dup"], "You already have a view with that name")
        # (one view, but environments and shared accounts can still be ordered: Reorder is offered)
        self.assertEqual(n["ctx"], ["Rename", "Delete", "Reorder"])
        self.assertEqual(n["renamed"], "Our family")
        self.assertEqual(r["longPress"], ["Rename", "Delete", "Reorder"])
        o = r["reorder"]
        self.assertEqual((o["firstArrows"], o["lastArrows"], o["after"]), (["Move down"], ["Move up"], ["All", "Zed", "Our family"]))
        s = r["stars"]
        self.assertEqual((s["viewsAfterStar"][0], s["starred"]), ("Our family", ["Our family"]))
        self.assertEqual(s["afterEnvStar"], ["Business"])   # (one favorite: starring another moves it)
        self.assertEqual(s["envLine"][0], "Business")        # (first in its line)
        g = r["navigate"]
        self.assertEqual((g["button"], g["hash"]), ("Our family", f"#/accounts/{self.h_chk}"))   # (going somewhere never changes it)
        self.assertEqual(g["unticked"], "#/accounts")    # (Item 4: the page's environment left the view)
        c = r["create"]
        self.assertEqual((c["asked"], c["value"]), (True, ""))   # (several in view: asked, nothing chosen)
        self.assertEqual(c["options"], ["Personal", "Household"])
        self.assertTrue(c["where"])
        self.assertFalse(c["askedAlone"])   # (one environment in view: no question)
        sh = r["sharedOnly"]
        self.assertEqual(sh["button"], "Ana Visa")
        self.assertIn("Ana Visa", sh["home"])
        self.assertNotIn("Personal Checking", sh["home"])
        self.assertEqual(sh["createOptions"], ["Personal", "Household", "Business"])   # (every own environment, none chosen)
        self.assertEqual(r["files"], ["Personal", "Household"])   # (search covers what's in view)
        self.assertEqual(r["oldChoice"], False)   # (the old browser-kept choice changes nothing)
        # Environments order within their group (right-click an environment: reorder mode); the starred one
        # (Business) leads; the chooser of where something new goes follows the same order; kept per person.
        e = r["envOrder"]
        self.assertTrue(e["entered"] > 0)
        self.assertEqual(e["arrows"], {"Personal": ["Move down"], "Household": ["Move up"], "Business": []})
        self.assertEqual(e["after"], ["Business", "Household", "Personal"])
        self.assertEqual(e["chooser"], ["Household", "Personal"])
        fresh = Client(self.c.base)
        fresh.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        st = fresh.call("GET", "/api/envbar")["state"]
        self.assertEqual((st["eorder"], st["sorder"]), ([self.biz, self.home, 1], [sid2, self.sid]))
        # Shared accounts order within their section; a starred one leads it.
        self.assertEqual(r["shareOrder"]["after"], ["Ana Amex shared by Ana", "Ana Visa shared by Ana"])
        self.assertEqual(r["shareOrder"]["starred"], ["Ana Visa shared by Ana", "Ana Amex shared by Ana"])
        # The menu's width and anchoring (Mike's ruling, 2026-12-10): its contents' width up to the cap,
        # hanging from the button (left edges lined up) when that fits, else its right edge at the screen's
        # right edge less the margin; never off screen, never the full screen width on a phone.
        for w in r["widths"]:
            vw, cap = w["vw"], min(380, w["vw"] - 16)
            self.assertFalse(w["overflow"], w)
            self.assertLessEqual(w["right"], vw - 8 + 1, w)
            self.assertGreaterEqual(w["left"], -0.5, w)
            self.assertLessEqual(w["width"], cap + 1, w)
            self.assertLess(w["width"], vw - 16 - 1, w)
            if w["btnLeft"] + w["width"] <= vw - 8:
                self.assertAlmostEqual(w["left"], w["btnLeft"], delta=1, msg=w)
            else:
                self.assertAlmostEqual(w["right"], vw - 8, delta=1, msg=w)
            # (the floor, Mike's ruling 2026-12-10: never narrower than the smaller of 260px and the screen less 16px)
            self.assertGreaterEqual(w["width"], min(260, vw - 16) - 0.5, w)
        self.assertEqual(sorted(w["vw"] for w in r["widths"]), [360, 390, 1400])
        self.assertTrue(all(w["width"] >= 259.5 for w in r["widths"]), r["widths"])   # (260px applies in full at 360 too)
        self.assertTrue(any(w["shortRows"] for w in r["widths"]), r["widths"])         # (short names: the floor, not the rows, set it)
        lw = r["longWidth"]   # (a long view name at 360 wide: the menu moves left to fit, fully on screen)
        self.assertAlmostEqual(lw["right"], lw["vw"] - 8, delta=1, msg=lw)
        self.assertGreaterEqual(lw["left"], -0.5, lw)
        self.assertLess(lw["left"], lw["btnLeft"] - 1, lw)
        self.assertEqual(r["solo"], {"views": False})   # (one environment, nothing shared: no Views)


class HistorySweepTests(unittest.TestCase):
    """Finding 60: history rows left behind by deletions before 1.0.16 are swept at open (history follows
    the register); a paystub edit that removes a split part unrecords that part; the Average card's dates
    don't wrap."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "money.db")
        self.st = Store(self.path)
        self.chk = self.st.save_account({"name": "Checking", "type": "Checking", "opening_date": "2026-01-01"})
        self.sav = self.st.save_account({"name": "Savings", "type": "Savings", "opening_date": "2026-01-01"})
        self.inc = self.st.q1("SELECT id FROM categories WHERE kind='income' ORDER BY id LIMIT 1")["id"]

    def tearDown(self):
        self.st.db.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def reopen(self):
        self.st.db.close()
        self.st = Store(self.path)
        return self.st

    def paycheck(self, **k):
        return self.st.save_bill(dict({"kind": "deposit", "payee": "Honeywell", "account_id": self.chk, "amount": "1000",
                                       "category_id": self.inc, "frequency": "Every other week", "next_date": "2026-11-27",
                                       "amount_mode": "average"}, **k))

    def history(self, bid):
        return [(r["date"], r["amount"]) for r in self.st.q("SELECT date, amount FROM bill_history WHERE bill_id=? ORDER BY date, id", (bid,))]

    def next_date(self, bid):
        return self.st.q1("SELECT next_date FROM bills WHERE id=?", (bid,))["next_date"]

    def tx_of(self, bid, date):
        return self.st.q1("SELECT transaction_id t FROM bill_history WHERE bill_id=? AND date=? ORDER BY id DESC LIMIT 1", (bid, date))["t"]

    def test_mikes_paycheck(self):
        st, bid = self.st, self.paycheck()
        st.enter_bill(bid, {"amount": "1000"})
        # (another entry after it, as in any real register: the deleted entry's id isn't handed out again)
        st.save_transaction({"account_id": self.chk, "date": "2026-11-28", "payee": "Grocer", "amount": "-20"})
        # A pre-1.0.16 deletion: the entry goes, its history row stays, the schedule doesn't move.
        st.db.execute("DELETE FROM transactions WHERE id=?", (self.tx_of(bid, "2026-11-27"),))
        st.db.execute("UPDATE bills SET next_date='2026-11-27' WHERE id=?", (bid,))   # (and redone)
        st.db.commit()
        st.enter_bill(bid, {"amount": "1100"})
        st.enter_bill(bid, {"amount": "1200"})
        self.assertEqual(self.history(bid), [("2026-11-27", 100000), ("2026-11-27", 110000), ("2026-12-11", 120000)])
        before = self.next_date(bid)
        st = self.reopen()
        self.assertEqual(self.history(bid), [("2026-11-27", 110000), ("2026-12-11", 120000)])   # (Nov 27 once)
        self.assertEqual(self.next_date(bid), before)                                         # (the schedule unmoved)
        self.assertEqual(next(b for b in st.bills() if b["id"] == bid)["amount"], 115000)     # (the average counts it once)
        self.reopen()   # (idempotent)
        self.assertEqual(self.history(bid), [("2026-11-27", 110000), ("2026-12-11", 120000)])

    def test_the_masked_leftover(self):
        # Nova's scenario A: the deleted entry was the newest, so the redo took its id: two rows, one entry.
        st, bid = self.st, self.paycheck()
        st.enter_bill(bid, {"amount": "1000"})
        gone = self.tx_of(bid, "2026-11-27")
        st.db.execute("DELETE FROM transactions WHERE id=?", (gone,))
        st.db.execute("UPDATE bills SET next_date='2026-11-27' WHERE id=?", (bid,))
        st.db.commit()
        st.enter_bill(bid, {"amount": "1100"})
        self.assertEqual(self.tx_of(bid, "2026-11-27"), gone)   # (the id was handed out again)
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM bill_history WHERE transaction_id=?", (gone,))["n"], 2)
        st.enter_bill(bid, {"amount": "1200"})
        before = self.next_date(bid)
        st = self.reopen()
        self.assertEqual(self.history(bid), [("2026-11-27", 110000), ("2026-12-11", 120000)])   # (Nov 27 once, as entered)
        self.assertEqual(self.next_date(bid), before)
        self.assertEqual(next(b for b in st.bills() if b["id"] == bid)["amount"], 115000)
        self.reopen()
        self.assertEqual(self.history(bid), [("2026-11-27", 110000), ("2026-12-11", 120000)])

    def test_the_masked_paystub_redo(self):
        # First entered as a plain value ($1,000), deleted before 1.0.16, redone as a paystub whose first
        # line took the deleted entry's id; the paystub's deposit (what reached checking) is $1,100.
        from moneyapp import paystubs
        st, bid = self.st, self.paycheck(paycheck=True)
        st.enter_bill(bid, {"amount": "1000", "take_home": True})
        gone = self.tx_of(bid, "2026-11-27")
        st.db.execute("DELETE FROM transactions WHERE id=?", (gone,))
        st.db.execute("UPDATE bills SET next_date='2026-11-27' WHERE id=?", (bid,))
        st.db.commit()
        tax = st.q1("SELECT id FROM categories WHERE kind='expense' ORDER BY id LIMIT 1")["id"]
        lines = [{"side": "earn", "label": "Gross pay", "amount": "1500", "category_id": self.inc},
                 {"side": "deduct", "label": "Tax", "amount": "200", "category_id": tax},
                 {"side": "split", "amount": "200", "account_id": self.sav}]
        g = paystubs.save(st, {"account_id": self.chk, "date": "2026-11-27", "employer": "Honeywell", "lines": lines, "bill_id": bid})
        self.assertEqual((g["ids"][0], g["deposit"]), (gone, 110000))
        self.assertEqual(self.history(bid), [("2026-11-27", 100000), ("2026-11-27", 110000)])
        self.reopen()
        self.assertEqual(self.history(bid), [("2026-11-27", 110000)])   # (once, at what the paystub says reached checking)

    def unlinked(self, bid, date, amount):
        self.st.db.execute("INSERT INTO bill_history(bill_id, date, amount, transaction_id, occurrence) VALUES(?,?,?,NULL,?)",
                           (bid, date, amount, date))
        self.st.db.commit()

    def test_an_unlinked_duplicate(self):
        # Mike's live shape: an unlinked record beside the Nov 27 paystub's own record, then Dec 11.
        from moneyapp import paystubs
        st = self.st
        bid = self.paycheck(amount="3000", paycheck=True, splits=[{"account_id": self.sav, "amount": "250", "amount_mode": "fixed"}])
        lines = [{"side": "earn", "label": "Gross pay", "amount": "3465.31", "category_id": self.inc},
                 {"side": "split", "amount": "250", "account_id": self.sav}]
        g = paystubs.save(st, {"account_id": self.chk, "date": "2026-11-27", "employer": "Honeywell", "lines": lines, "bill_id": bid})
        self.assertEqual(g["deposit"], 321531)
        self.unlinked(bid, "2026-11-27", 321531)
        st.enter_bill(bid, {"take_home": True, "amount": "2850.16"})
        self.assertEqual(self.history(bid), [("2026-11-27", 321531), ("2026-11-27", 321531), ("2026-12-11", 285016)])
        before = self.next_date(bid)
        st = self.reopen()
        self.assertEqual(self.history(bid), [("2026-11-27", 321531), ("2026-12-11", 285016)])
        self.assertFalse(st.q1("SELECT 1 FROM bill_history WHERE bill_id=? AND transaction_id IS NULL", (bid,)))
        self.assertEqual(self.next_date(bid), before)
        self.assertEqual(next(b for b in st.bills() if b["id"] == bid)["amount"], round((321531 + 285016) / 2))   # (each date once)

    def test_unlinked_records_that_stay(self):
        st = self.st
        # Standalone (nothing linked for its date), and two unlinked twins with nothing linked: untouched.
        a = self.paycheck()
        self.unlinked(a, "2026-10-30", 90000)
        b = self.paycheck(payee="Acme")
        self.unlinked(b, "2026-10-16", 50000)
        self.unlinked(b, "2026-10-16", 50000)
        # Its only linked sibling is an orphan (entry gone): the orphan goes, the unlinked record stays.
        c = self.paycheck(payee="Globex")
        st.enter_bill(c, {"amount": "1000"})
        st.save_transaction({"account_id": self.chk, "date": "2026-11-28", "payee": "Grocer", "amount": "-20"})
        st.db.execute("DELETE FROM transactions WHERE id=?", (self.tx_of(c, "2026-11-27"),))
        st.db.commit()
        self.unlinked(c, "2026-11-27", 100000)
        st = self.reopen()
        self.assertEqual(self.history(a), [("2026-10-30", 90000)])
        self.assertEqual(self.history(b), [("2026-10-16", 50000), ("2026-10-16", 50000)])
        self.assertEqual(self.history(c), [("2026-11-27", 100000)])
        self.assertTrue(st.q1("SELECT 1 FROM bill_history WHERE bill_id=? AND transaction_id IS NULL", (c,)))

    def test_an_unrelated_entry_took_the_id(self):
        st, bid = self.st, self.paycheck()
        st.enter_bill(bid, {"amount": "1000"})
        gone = self.tx_of(bid, "2026-11-27")
        st.db.execute("DELETE FROM transactions WHERE id=?", (gone,))
        st.db.commit()
        other = st.save_transaction({"account_id": self.chk, "date": "2026-11-29", "payee": "Grocer", "amount": "-20"})
        self.assertEqual(other, gone)
        st.db.execute("UPDATE bills SET next_date='2026-11-27' WHERE id=?", (bid,))
        st.db.commit()
        st.enter_bill(bid, {"amount": "1100"})   # (the redo, under a fresh id)
        self.assertEqual(len(self.history(bid)), 2)
        before = self.next_date(bid)
        self.reopen()
        self.assertEqual((self.history(bid), self.next_date(bid)), ([("2026-11-27", 110000)], before))
        self.assertTrue(self.st.q1("SELECT 1 FROM transactions WHERE id=?", (gone,)))   # (the grocer's entry untouched)

    def test_rows_that_describe_their_entries_stay(self):
        from moneyapp import paystubs
        st = self.st
        bid = self.paycheck(amount="3000", paycheck=True, splits=[{"account_id": self.sav, "amount": "", "amount_mode": "average"}])
        child = next(b for b in st.bills() if b["id"] == bid)["splits"][0]["id"]
        lines = [{"side": "earn", "label": "Gross pay", "amount": "4000", "category_id": self.inc},
                 {"side": "split", "amount": "300", "account_id": self.sav}]
        paystubs.save(st, {"account_id": self.chk, "date": "2026-11-27", "employer": "Honeywell", "lines": lines, "bill_id": bid})
        # (a paystub's row: what reached checking, not its first line's amount; a split child's row)
        first = st.q1("SELECT amount FROM transactions WHERE id=?", (self.tx_of(bid, "2026-11-27"),))["amount"]
        self.assertNotEqual(first, self.history(bid)[0][1])
        # An entry whose date was edited before 1.0.16 (history didn't follow edits then): its row kept the old date.
        other = self.paycheck(payee="City Water", kind="bill", next_date="2026-11-10", amount_mode="fixed", amount="45")
        st.enter_bill(other, {})
        st.db.execute("UPDATE transactions SET date='2026-11-12' WHERE id=?", (self.tx_of(other, "2026-11-10"),))
        st.db.commit()
        rows = [dict(r) for r in st.q("SELECT * FROM bill_history ORDER BY id")]
        bills = [dict(r) for r in st.q("SELECT * FROM bills ORDER BY id")]
        st = self.reopen()
        self.assertEqual([dict(r) for r in st.q("SELECT * FROM bill_history ORDER BY id")], rows)
        self.assertEqual([dict(r) for r in st.q("SELECT * FROM bills ORDER BY id")], bills)
        self.assertEqual(self.history(child), [("2026-11-27", 30000)])

    def test_the_latest_occurrence_is_due_again(self):
        st, bid = self.st, self.paycheck()
        st.enter_bill(bid, {"amount": "1000"})
        self.assertEqual(self.next_date(bid), "2026-12-11")
        st.db.execute("DELETE FROM transactions WHERE id=?", (self.tx_of(bid, "2026-11-27"),))
        st.db.commit()
        self.reopen()
        self.assertEqual((self.history(bid), self.next_date(bid)), ([], "2026-11-27"))

    def test_nothing_to_sweep_changes_nothing(self):
        st, bid = self.st, self.paycheck()
        st.enter_bill(bid, {"amount": "1000"})
        st.enter_bill(bid, {"amount": "1050"})
        st.db.execute("INSERT INTO bill_history(bill_id, date, amount, transaction_id) VALUES(?, '2026-10-30', 90000, NULL)", (bid,))
        st.db.commit()
        rows = [dict(r) for r in st.q("SELECT * FROM bill_history ORDER BY id")]
        bills = [dict(r) for r in st.q("SELECT * FROM bills ORDER BY id")]
        st = self.reopen()
        self.assertEqual([dict(r) for r in st.q("SELECT * FROM bill_history ORDER BY id")], rows)   # (a row with no entry noted stays)
        self.assertEqual([dict(r) for r in st.q("SELECT * FROM bills ORDER BY id")], bills)

    def test_removing_a_paystubs_split_part(self):
        from moneyapp import paystubs
        st = self.st
        bid = self.paycheck(amount="3000", paycheck=True, splits=[{"account_id": self.sav, "amount": "", "amount_mode": "average"}])
        child = next(b for b in st.bills() if b["id"] == bid)["splits"][0]["id"]
        gross = st.q1("SELECT id FROM categories WHERE kind='income' ORDER BY id LIMIT 1")["id"]
        lines = [{"side": "earn", "label": "Gross pay", "amount": "4000", "category_id": gross},
                 {"side": "split", "amount": "300", "account_id": self.sav}]
        g = paystubs.save(st, {"account_id": self.chk, "date": "2026-11-27", "employer": "Honeywell", "lines": lines, "bill_id": bid})
        self.assertEqual(self.history(child), [("2026-11-27", 30000)])
        main_before = [(r["date"], r["transaction_id"] is not None) for r in st.q("SELECT * FROM bill_history WHERE bill_id=?", (bid,))]
        # The edit removes the split part: the savings schedule no longer remembers it.
        paystubs.save(st, {"account_id": self.chk, "date": "2026-11-27", "employer": "Honeywell", "lines": lines[:1]}, g["group_id"])
        self.assertEqual(self.history(child), [])
        self.assertFalse(st.q1("SELECT 1 FROM bill_history h WHERE NOT EXISTS (SELECT 1 FROM transactions x WHERE x.id=h.transaction_id)"))
        self.assertEqual([(r["date"], r["transaction_id"] is not None) for r in st.q("SELECT * FROM bill_history WHERE bill_id=?", (bid,))],
                         main_before)
        self.assertEqual(self.history(bid), [("2026-11-27", 400000)])   # (the paycheck itself: now all of it reached checking)
        self.assertEqual(st.account(self.sav)["balance"], 0)


class AverageCardTests(unittest.TestCase):
    """The "Average of the last N" card as it was at 1.0.26 (its dates were never the problem), and the
    register's dates on one line (Mike, 2026-12-11: the rider meant the register all along)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day

    def test_in_a_browser(self):
        _node_and_chrome(self)
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        st = self.system.store(1)
        chk = st.save_account({"name": "Checking", "type": "Checking", "opening_date": self.day(-120)})
        inc = st.q1("SELECT id FROM categories WHERE kind='income' ORDER BY id LIMIT 1")["id"]
        payee = "Honeywell International Aerospace Payroll Services"
        bid = st.save_bill({"kind": "deposit", "payee": payee, "account_id": chk, "amount": "1000", "category_id": inc,
                            "frequency": "Every other week", "next_date": self.day(-50), "amount_mode": "average"})
        for amt in ("1234567.89", "1198765.43", "1250000.01"):
            st.enter_bill(bid, {"amount": amt})
        st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": "The Extraordinarily Long Name Hardware Emporium and Garden Centre",
                             "memo": "Shelves, brackets, paint, brushes and a very long list of other things", "amount": "-987654.32"})
        r = _run_check(self, "avg_card_check.js", "alex", "correct-horse", str(bid), str(chk))
        d = r["desktop"]
        self.assertTrue(d["rows"] >= 2, d)
        self.assertTrue(all(x["oneLine"] for x in d["cells"]), d)       # (a full date and a full amount, one line each row)
        self.assertRegex(d["cells"][0]["date"], r"20\d\d")
        self.assertTrue(any("1,2" in x["amount"] for x in d["cells"]), d)
        # The register: every visible date whole on one line, at a desktop width and on a phone.
        for g in (r["register"], r["registerPhone"]):
            self.assertGreaterEqual(g["count"], 4, g)
            self.assertTrue(g["oneLine"], g)
            self.assertTrue(all(re.search(r"20\d\d", x) for x in g["dates"]), g)

    def test_the_card_styles_are_1_0_26s(self):
        css = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static", "style.css"),
                   encoding="utf-8").read()
        self.assertIn("dialog.avgcard { max-width: 340px; max-height: 70vh; overflow: auto; }", css)
        self.assertIn("dialog.avgcard .dbody { padding: 6px 12px 12px; }", css)
        self.assertNotIn("dialog.avgcard td", css)
        self.assertIn("#reg td.rdate { white-space: nowrap; }", css)


class LoanToolTests(unittest.TestCase):
    """Tools round 1, part 2 (Mike's rulings, 2026-12-11): the Loan Calculator in Tools, on the Accounts
    calculator's engine, with the payoff date and the payment schedule added to its answer."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day

    def calc(self, **k):
        from moneyapp import loans
        return loans.calculate(dict({"apr": "6", "years": "5", "payments_per_year": "12"}, **k))

    def test_the_engine(self):
        from moneyapp import loans
        r = self.calc(price="20000")
        self.assertEqual((r["payment"], r["num_payments"], r["amount"], r["price"]), (38666, 60, 2000000, 2000000))
        self.assertEqual(r["interest"], sum(s["interest"] for s in r["schedule"]))
        self.assertEqual(r["total"], r["amount"] + r["interest"])
        self.assertEqual(r["payoff_date"], r["schedule"][-1]["date"])
        self.assertEqual(sum(s["principal"] for s in r["schedule"]), r["amount"])
        self.assertEqual(r["schedule"][-1]["balance"], 0)
        self.assertEqual(r["schedule"][0]["date"], dt.date.today().isoformat())   # (from today, as the engine works it)
        # With a down payment: the loan is the price less it.
        r = self.calc(price="20000", down="5000")
        self.assertEqual((r["amount"], r["down"], r["price"]), (1500000, 500000, 2000000))
        # The other direction: what a payment buys, rounded down to the cent, plus the down payment.
        r = self.calc(mode="amount", payment="386.66", down="1000")
        rate = 0.06 / 12
        self.assertEqual(r["amount"], int(38666 * (1 - (1 + rate) ** -60) / rate))
        self.assertEqual(r["amount"], 2000020)   # ($386.66 is a little over the exact payment for $20,000)
        self.assertEqual(r["price"], r["amount"] + 100000)
        # 0%: the payment times the number of payments, both ways.
        r = self.calc(price="1200", apr="0", years="1")
        self.assertEqual((r["payment"], r["interest"], r["total"]), (10000, 0, 120000))
        self.assertEqual(self.calc(mode="amount", payment="100", apr="0", years="1")["amount"], 120000)
        # How many payments: years x payments per year, from 1 to 1200.
        self.assertEqual(self.calc(price="1000", years="100")["num_payments"], 1200)
        self.assertEqual(self.calc(price="1000", years="0.0833")["num_payments"], 1)
        for years in ("0", "101"):
            with self.assertRaises(ApiError):
                self.calc(price="1000", years=years)
        # Nothing about the answer the Accounts dialog reads changed.
        self.assertTrue({"apr", "payments_per_year", "num_payments", "payment", "amount", "down", "price", "interest",
                         "total"} <= set(r))

    def test_in_a_browser(self):
        _node_and_chrome(self)
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        from moneyapp import loans
        from moneyapp.store import add_months
        first = add_months(dt.date.today(), 1).isoformat()
        r = _run_check(self, "loan_tool_check.js", "alex", "correct-horse",
                              json.dumps({"first": first, "shot": os.environ.get("LOAN_SHOT")}))
        self.assertEqual(r["tools"], ["Promotional Balances Tracker", "Loan Calculator", "Extra Payment Explorer", "Refinance Break-Even"])   # (a tab each, since 2026-12-11)
        self.assertEqual(r["cards"], ["Loan Calculator"])
        p = r["price"]
        self.assertEqual(p["lines"]["Each payment"], "$386.66")
        self.assertEqual(p["lines"]["Loan amount"], "$20,000.00")
        self.assertIn("Interest over the loan", p["lines"])
        self.assertIn("Total of the payments", p["lines"])
        self.assertRegex(p["lines"]["Payoff date"], r"20\d\d")
        self.assertFalse(p["schedOpen"])                   # (closed until asked for)
        s = r["schedule"]
        self.assertEqual(s["rows"], 60)
        self.assertEqual(s["principal"], 2000000)          # (the principal paid adds up to the loan)
        self.assertEqual(s["lastBalance"], 0)
        self.assertEqual(s["lastDate"], p["lines"]["Payoff date"])
        a = r["afford"]   # (the other direction: what a payment buys)
        self.assertEqual(a["lines"]["Each payment"], "$386.66")
        self.assertEqual(a["lines"]["Price"], "$20,000.20")   # (the engine's figure, rounded down to the cent)
        self.assertFalse(a["priceShown"])
        self.assertTrue(r["setup"]["opened"])              # ("Set up this loan…": the new loan form, filled in)
        self.assertEqual((r["setup"]["amount"], r["setup"]["payments"]), ("20000.00", "60"))
        # The loans package: the final payment told apart, a loan never paid off, the payment cap.
        b = r["toolCards"]["breakdown"]
        self.assertEqual((b["Number of payments"], b["Breakdown"], b["Total of the payments"]),
                         ("1040", "1039 payments of $1.92 and 1 payment of $5.12", "$2,000.00"))
        self.assertEqual(r["toolCards"]["never"], "This payment doesn't cover the interest, so the loan would never be paid off.")
        self.assertIn("up to 1200 payments", r["toolCards"]["cap"])
        self.assertEqual(r["toolNever"], {"setup": True, "sched": False})
        self.assertEqual(r["phone"], {"inside": True, "page": True})
        # (the link under the Accounts list opens this one: there's no calculator dialog; Tools round 2)
        self.assertEqual(r["link"], {"hash": "#/tools/loan", "dialog": False})
        # Duet Package 3: a first payment date a month out moves the payoff a month later, the
        # payment the same; a down payment covering the price is explained; a blank rate is asked for.
        nice = lambda iso: (lambda d: f"{d:%b} {d.day}, {d.year}")(dt.date.fromisoformat(iso))
        base = {"apr": "6", "years": "5", "payments_per_year": "12", "price": "20000"}
        blank, moved = loans.calculate(base)["payoff_date"], loans.calculate(dict(base, first_payment=first))["payoff_date"]
        self.assertEqual(moved, add_months(dt.date.fromisoformat(blank), 1).isoformat())
        self.assertEqual((r["toolBlank"]["Payoff date"], r["toolFirst"]["Payoff date"]), (nice(blank), nice(moved)))
        self.assertEqual(r["toolBlank"]["Each payment"], r["toolFirst"]["Each payment"])
        msg = "The down payment covers the whole price, so there's no loan to calculate."
        self.assertEqual(r["toolCovered"], {"text": msg, "sched": False})
        self.assertIn("Enter the interest rate", r["toolBlankRate"])


class ToolsRoundTwoTests(unittest.TestCase):
    """Tools round 2 (2026-12-25): the Extra Payment Explorer (the one what-if), Refinance Break-Even, and
    the Loan Calculator's one home. The prompt's worked examples A to I are here, to the cent and the day."""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown

    def loan(self, name, owed, payments, env=1, due="2027-02-01", **k):
        """A loan at 6% paying $386.66 a month, its next payment February 1, 2027 whatever today is (its
        scheduled payment says so), with that many payments left."""
        from moneyapp import loans
        st = self.system.store(env)
        pay = next((a["id"] for a in st.accounts() if a["name"] == "Paying"), None) or \
            st.save_account({"name": "Paying", "type": "Checking", "opening_balance": "0", "opening_date": "2026-01-01"})
        lid = loans.save(st, dict({"name": name, "original_amount": owed, "balance_now": owed, "apr": "6", "payments_per_year": 12,
                                   "num_payments": payments, "first_payment": due, "start_date": "2026-12-01",
                                   "payment_mode": "fixed", "payment": "386.66", "pay_from_account_id": pay}, **k))
        st.db.execute("UPDATE bills SET next_date=? WHERE loan_account_id=?", (due, lid))
        st.db.commit()
        return lid

    def civic(self):
        """The car loan of the fix round's examples: $10,365.86 at 6.9%, 32 payments of $355.57 left, the next one
        December 25, 2026."""
        return self.loan("Civic", "10365.86", 32, due="2026-12-25", apr="6.9", payment="355.57")

    def what_if(self, lid, today="2026-12-25", **k):
        """(the day it's asked is fixed: a split payment and a repeating extra depend on it)"""
        from moneyapp import loans
        return loans.what_if(self.st, lid, k, today=dt.date.fromisoformat(today))

    @staticmethod
    def figures(x):
        return x["payments_left"], x["payoff_date"], x["interest"]

    def test_the_explorers_worked_examples(self):
        lid = self.loan("Car", "20000", 60)
        every = lambda amount, date, times: {"extra_every": amount, "extra_every_date": date, "extra_every_ppy": times}   # noqa: E731
        for name, k, want in (
                ("A", {"extra_once": "1000", "extra_once_date": "2027-01-01"}, (57, "2031-10-01", 286564)),
                ("B", {"extra_each": "100"}, (47, "2030-12-01", 244435)),
                ("C", every("1000", "2027-01-01", "1"), (48, "2031-01-01", 240231)),
                ("D", every("1000", "2027-01-01", "2"), (39, "2030-04-01", 198857)),
                ("E", every("250", "2027-01-01", "4"), (48, "2031-01-01", 250026)),
                ("F", every("150", "2027-03-15", "12"), (43, "2030-08-01", 225577))):
            with self.subTest(name):
                r = self.what_if(lid, **k)
                self.assertEqual(self.figures(r["now"]), (60, "2032-01-01", 319935))
                self.assertEqual(self.figures(r["then"]), want)
        extra = {s["date"]: s["extra"] for s in r["schedule"]}   # (F: March 15 lands with April 1)
        self.assertEqual([extra[d] for d in ("2027-02-01", "2027-03-01", "2027-04-01", "2027-05-01")], [0, 0, 15000, 15000])

    def test_the_repeating_extras_rules(self):
        lid = self.loan("Car", "20000", 60)
        # Together with the others: each payment's extra is the sum of those due.
        r = self.what_if(lid, extra_each="10", extra_once="100", extra_once_date="2027-03-01",
                         extra_every="50", extra_every_date="2027-02-15", extra_every_ppy="4")
        self.assertEqual([s["extra"] for s in r["schedule"][:5]], [1000, 16000, 1000, 1000, 6000])
        self.assertTrue(r["then"]["extra_once_applied"])
        # Several due before one payment go with it; the 31st keeps to each month's end.
        r = self.what_if(lid, extra_every="50", extra_every_date="2026-12-31", extra_every_ppy="12")
        self.assertEqual([s["extra"] for s in r["schedule"][:3]], [10000, 5000, 5000])   # (Dec 31 and Jan 31; Feb 28)
        # After the loan is paid off: never lands, and a one-time extra that late is told apart still.
        r = self.what_if(lid, extra_every="50", extra_every_date="2040-01-01", extra_every_ppy="1")
        self.assertEqual(self.figures(r["then"]), self.figures(r["now"]))
        r = self.what_if(lid, extra_every="50", extra_every_ppy="12", extra_once="100", extra_once_date="2040-01-01")
        self.assertFalse(r["then"]["extra_once_applied"])
        self.assertEqual(r["schedule"][0]["extra"], 5000)   # (no start date: from the next payment)
        for bad in ({"extra_every": "-5"}, {"extra_every": "5", "extra_every_ppy": "26"}, {"extra_every": "5", "extra_every_ppy": "x"},
                    {"extra_every": "5", "extra_every_date": "soon"}):
            with self.assertRaises(ApiError):
                self.what_if(lid, **bad)

    def test_without_a_repeating_extra_the_answers_are_1_0_41s(self):
        """Figures taken from the what-if as released in 1.0.41, for the same loan and inputs. (Paying at another
        frequency, only the dates have moved since: the halves start before the due date.)"""
        lid = self.loan("Car", "20000", 60)
        for k, pay, want in PINS_1_0_41:
            with self.subTest(k):
                r = self.what_if(lid, **k)
                self.assertEqual((r["then"]["payment"],) + self.figures(r["then"]), (pay,) + want)

    def test_a_split_payment_meets_each_due_date(self):
        """The fix round's examples P and Q (Mike's rulings, 2026-12-25): halves phased to the due dates, and a
        changed frequency ending on the loan's own payoff date."""
        rows = lambda r, n: [(s["date"], s["payment"], s["interest"]) for s in r["schedule"][:n]]   # noqa: E731
        car = self.civic()                                    # P: due today, no room for a first half
        r = self.what_if(car, payments_per_year="24")
        self.assertEqual(self.figures(r["now"]), (32, "2029-07-25", 101257))
        self.assertEqual((r["then"]["payment"],) + self.figures(r["then"]), (17778, 63, "2029-07-25", 99687))
        self.assertEqual(rows(r, 1), [("2026-12-25", 35557, 5960)])
        self.assertEqual([s["date"] for s in r["schedule"][1:5]], ["2027-01-10", "2027-01-25", "2027-02-10", "2027-02-25"])
        self.assertEqual({s["payment"] for s in r["schedule"][1:-1]}, {17778})
        # (the last one is what's left, a little under a regular half: $11,362.73 in all, principal and interest)
        self.assertEqual((r["schedule"][-1]["payment"], r["then"]["total"]), (16258, 1036586 + 99687))
        lid = self.loan("Car", "20000", 60)                   # Q: room for the first half
        r = self.what_if(lid, today="2027-01-01", payments_per_year="24")
        self.assertEqual((r["then"]["payment"],) + self.figures(r["then"]), (19333, 120, "2032-01-01", 317047))
        self.assertEqual(rows(r, 1), [("2027-01-16", 19333, 5000)])
        self.assertEqual([s["date"] for s in r["schedule"][1:4]], ["2027-02-01", "2027-02-16", "2027-03-01"])
        self.assertEqual(r["now"]["interest"] - r["then"]["interest"], 2888)
        # The last day with room, and the first without: the 16th, or 14 days before for every other week.
        for ppy, last, half, after in (("24", "2027-01-16", "2027-01-16", "2027-02-16"), ("26", "2027-01-18", "2027-01-18", "2027-02-15")):
            with self.subTest(ppy):
                self.assertEqual(rows(self.what_if(lid, today=last, payments_per_year=ppy), 1)[0][:2], (half, 19333))
                late = (dt.date.fromisoformat(last) + dt.timedelta(days=1)).isoformat()
                r = self.what_if(lid, today=late, payments_per_year=ppy)
                self.assertEqual(rows(r, 1), [("2027-02-01", 38666, 10000)])
                self.assertEqual(rows(r, 2)[1][:2], (after, 19333))
        # Whatever the frequency and the day, by each due date the full payments due have been made.
        for ppy in ("24", "26"):
            for today in ("2026-12-25", "2027-01-20", "2027-02-01"):
                r = self.what_if(lid, today=today, payments_per_year=ppy)
                due = dt.date(2027, 2, 1)
                for k in range(1, 50):
                    paid = sum(s["payment"] for s in r["schedule"] if s["date"] <= due.isoformat())
                    self.assertGreaterEqual(paid, k * 38666, (ppy, today, due))
                    due = add_months(due, 1)
        # A due day at the month's end keeps to it.
        end = self.loan("Month End", "20000", 60, due="2027-01-31")
        r = self.what_if(end, today="2027-01-01", payments_per_year="24")
        self.assertEqual([s["date"] for s in r["schedule"][:5]], ["2027-01-16", "2027-01-31", "2027-02-16", "2027-02-28", "2027-03-16"])
        # An extra goes with the first payment of the new series on or after its date.
        r = self.what_if(lid, today="2027-01-01", payments_per_year="24", extra_once="100", extra_once_date="2027-01-10",
                         extra_every="50", extra_every_date="2027-02-10", extra_every_ppy="12")
        self.assertEqual([s["extra"] for s in r["schedule"][:5]], [10000, 0, 5000, 0, 5000])

    def test_another_frequency_ends_no_later_than_the_loan(self):
        car, lid = self.civic(), self.loan("Car", "20000", 60)
        for loan in (car, lid):
            for ppy in ("1", "2", "4", "6", "24", "26", "52"):
                for today in ("2026-12-25", "2027-01-20"):
                    with self.subTest((loan, ppy, today)):
                        r = self.what_if(loan, today=today, payments_per_year=ppy)
                        self.assertLessEqual(r["then"]["payoff_date"], r["now"]["payoff_date"])
                        self.assertEqual(r["schedule"][-1]["balance"], 0)
        # Weekly: its last payment is moved to the payoff date and clears what's left.
        r = self.what_if(car, payments_per_year="52")
        self.assertEqual([s["date"] for s in r["schedule"][-2:]], ["2029-07-20", "2029-07-25"])
        # Paying less than the frequency's usual payment still asks how much longer it takes.
        r = self.what_if(lid, payments_per_year="24", payment="150")
        self.assertGreater(r["then"]["payoff_date"], r["now"]["payoff_date"])

    def test_a_repeating_extra_counts_from_the_next_payment(self):
        """The fix round's example R: what came due before the next payment was never paid, so it isn't counted."""
        lid = self.loan("Car", "20000", 60)
        r = self.what_if(lid, today="2027-01-01", extra_every="250", extra_every_date="2026-08-01", extra_every_ppy="4")
        self.assertEqual([s["extra"] for s in r["schedule"][:4]], [25000, 0, 0, 25000])
        self.assertEqual(self.figures(r["then"]), (48, "2031-01-01", 252137))
        self.assertEqual(r["now"]["interest"] - r["then"]["interest"], 67798)
        # Its own dates are kept (the next one is February 28, with the March payment, then March 31).
        r = self.what_if(lid, today="2027-01-01", extra_every="50", extra_every_date="2026-08-31", extra_every_ppy="12")
        self.assertEqual([s["extra"] for s in r["schedule"][:3]], [0, 5000, 5000])
        # A start date still to come is as it was: each one goes with the first payment on or after it.
        r = self.what_if(lid, today="2027-01-01", extra_every="50", extra_every_date="2027-01-01", extra_every_ppy="12")
        self.assertEqual([s["extra"] for s in r["schedule"][:2]], [10000, 5000])

    def test_the_refinance_total_and_the_principal_alternative(self):
        from moneyapp import loans
        car = self.civic()
        w = self.what_if(car, extra_once="250")               # the closing costs on the principal, with the next payment
        saved = w["now"]["interest"] - w["then"]["interest"]
        self.assertEqual((w["extra_once"], w["schedule"][0]["extra"], saved), (25000, 25000, 4861))
        self.assertEqual((w["now"]["total"], w["then"]["total"], w["then"]["final_payment"]), (1137843, 1132982, 5715))
        r = loans.refinance(self.st, car, {"apr": "5.0", "num_payments": "32", "costs": "250"})
        self.assertEqual((r["then"]["payment"], r["then"]["interest"], r["saved"], r["net"]), (34668, 72796, 28461, 3461))
        self.assertEqual((r["then"]["total"] + r["costs"], r["even"]), (1134382, {"n": 29, "date": "2029-04-25"}))
        self.assertEqual((saved - r["net"], r["life"]), (1400, None))
        r = loans.refinance(self.st, car, {"apr": "4.0", "num_payments": "32", "costs": "250"})
        self.assertEqual((r["then"]["payment"], r["then"]["interest"], r["saved"], r["net"]), (34206, 57992, 43265, 18265))
        self.assertEqual(r["net"] - saved, 13404)
        # The closing costs rolled into the new loan (Mike's ruling, 2026-12-26), beside the same figures paid in cash.
        rolled = lambda x: (x["payment"],) + self.figures(x) + (x["final_payment"], x["total"], x["saved"])   # noqa: E731
        r = loans.refinance(self.st, car, {"apr": "5.0", "num_payments": "32", "costs": "250"})
        self.assertEqual(rolled(r["rolled"]), (35504, 32, "2029-07-25", 74552, 35514, 1136138, 1705))
        r = loans.refinance(self.st, car, {"apr": "3.0", "num_payments": "60", "costs": "350"})
        self.assertEqual(rolled(r["rolled"]), (19255, 60, "2031-11-25", 83714, 19255, 1155300, -17457))
        self.assertEqual((r["then"]["payment"],) + self.figures(r["then"]) + (r["then"]["final_payment"], r["then"]["total"] + r["costs"], r["net"]),
                         (18626, 60, "2031-11-25", 80977, 18629, 1152563, -14720))
        w = self.what_if(car, extra_once="350")
        self.assertEqual(self.figures(w["then"]) + (w["then"]["final_payment"], w["then"]["total"]), (31, "2029-06-25", 94486, 29362, 1131072))
        self.assertEqual((w["now"]["interest"] - w["then"]["interest"], w["now"]["interest"] - w["then"]["interest"] - r["net"]), (6771, 21491))
        for none in ("", "0"):
            self.assertIsNone(loans.refinance(self.st, car, {"apr": "5", "costs": none})["rolled"])
        # W: a longer term, compared over both loans' whole lives.
        house = self.loan("House", "300000", 240, apr="6.5", payment="1896.20")
        r = loans.refinance(self.st, house, {"apr": "6.0", "num_payments": "360", "costs": "3000"})
        self.assertEqual(self.figures(r["now"]) + (r["now"]["total"],), (240, "2047-01-01", 32208598, 62208598))
        self.assertEqual(self.figures(r["then"]) + (r["then"]["total"],), (360, "2057-01-01", 34751544, 64751544))
        self.assertEqual((r["then"]["payment"], r["saving"], r["life"]), (179865, 9755, 2542946))
        self.assertEqual((r["saved"], r["net"]), (-2542946, -2842946))
        # (it loses money in all, so month 31, where the lower payments reach the closing costs, isn't a break-even)
        self.assertEqual((r["needed"], r["even"]), (31, None))
        # The car loan over 60 payments the same: month 2 on the payments alone, $608.52 lost in all.
        r = loans.refinance(self.st, car, {"apr": "5.0", "num_payments": "60", "costs": "250"})
        self.assertEqual((r["then"]["payment"], r["then"]["final_payment"], r["then"]["payoff_date"]), (19562, 19537, "2031-11-25"))
        self.assertEqual((r["then"]["interest"], r["then"]["total"] + r["costs"], r["net"]), (137109, 1198695, -60852))
        self.assertEqual((r["needed"], r["even"]), (2, None))
        # A loan that would never be paid off as it is has no baseline to measure against.
        stuck = self.loan("Stuck", "20000", 60, payment="50")
        r = loans.refinance(self.st, stuck, {"apr": "5", "costs": "100", "num_payments": "60"})
        self.assertEqual((r["saved"], r["net"], r["life"], r["rolled"]["saved"]), (None, None, None, None))

    def test_the_refinance_worked_examples(self):
        from moneyapp import loans
        lid = self.loan("Truck", "18000", 54)
        ask = lambda **k: loans.refinance(self.st, lid, k)   # noqa: E731
        r = ask(apr="4.5", costs="900")                      # G (the term left out: the payments left)
        self.assertEqual((r["now"]["payment"],) + self.figures(r["now"]), (38666, 54, "2031-07-01", 254112))
        self.assertEqual((r["then"]["payment"], r["saving"], r["then"]["interest"], r["then"]["payments_left"]), (36884, 1782, 191762, 54))
        self.assertEqual(r["now"]["interest"] - r["then"]["interest"], 62350)
        # (month 51 on the payments alone, but it loses money in all: no break-even point; Mike's ruling, 2026-12-26)
        self.assertEqual((r["needed"], r["net"], r["even"]), (51, -27650, None))
        r = ask(apr="4.5", costs="623.50")                   # (a net of exactly zero still has one, one cent less doesn't)
        self.assertEqual((r["net"], r["even"]), (0, {"n": 35, "date": "2029-12-01"}))
        r = ask(apr="4.5", costs="623.51")
        self.assertEqual((r["net"], r["even"]), (-1, None))
        r = ask(apr="5.9", costs="900", num_payments="54")   # H
        self.assertEqual((r["then"]["payment"], r["saving"], r["then"]["interest"]), (38035, 631, 253914))
        self.assertEqual((r["needed"], r["even"]), (143, None))
        r = ask(apr="4.5", costs="300", num_payments="54")   # I
        self.assertEqual(r["even"], {"n": 17, "date": "2028-06-01"})
        # No saving; a longer term that pays less each month and more interest in all; nothing to make up for.
        r = ask(apr="9", costs="300")
        self.assertLess(r["saving"], 0)
        self.assertEqual((r["needed"], r["even"]), (None, None))
        r = ask(apr="5.5", num_payments="120")
        self.assertTrue(r["saving"] > 0 and r["then"]["interest"] > r["now"]["interest"])
        self.assertEqual((r["needed"], r["even"]), (1, None))   # (it costs more in all: no break-even point)
        r = ask(apr="5.5")
        self.assertEqual(r["even"], {"n": 1, "date": "2027-02-01"})
        for bad in ({"apr": ""}, {"apr": "101"}, {"apr": "nan"}, {"apr": "5", "num_payments": "1201"}, {"apr": "5", "num_payments": "x"},
                    {"apr": "5", "costs": "-1"}):
            with self.assertRaises(ApiError):
                ask(**bad)
        # Nothing saved.
        self.assertEqual(loans.get(self.st, lid)["payment"], 38666)
        self.assertEqual(self.st.account(lid)["balance"], -1800000)

    def test_who_may_ask(self):
        """A person who may only look can use both; through a share, only a loan shared with its bills."""
        lid, other = self.loan("Car", "20000", 60), self.loan("Truck", "18000", 54)
        RegisterActionTests.serve(self)
        me = self.c.call("GET", "/api/me")["user"]["id"]
        for who in ("vic", "eve"):
            self.system.create_user(who, "pass-" + who + "-123")
        self.system.set_member(1, "vic", "viewer")
        vic, eve = Client(self.c.base), Client(self.c.base)
        vic.call("POST", "/api/login", {"username": "vic", "password": "pass-vic-123"})
        eve.call("POST", "/api/login", {"username": "eve", "password": "pass-eve-123"})
        hers = eve.call("POST", "/api/envs", {"name": "Eve's"})["id"]
        urls = [f"/api/loans/%d/{x}" for x in ("what-if?extra_each=5", "refinance?apr=5")]
        for u in urls:
            self.assertEqual(vic.status("GET", u % lid, env=1), 200)
            self.assertEqual(eve.status("GET", u % lid, env=1), 403)
        sid = self.c.call("POST", "/api/shares", {"env_id": 1, "account_id": lid, "to_user": "eve", "access": "view", "include_bills": True})["id"]
        eve.call("POST", f"/api/shares/{sid}/approve", {"env_id": hers})
        row = next(a for a in eve.call("GET", "/api/shares/incoming", env=hers) if a["share_id"] == sid)
        self.assertEqual((row["has_loan"], row["currency"]), (1, "USD"))   # (what the picker reads)

        def through(path):
            req = eve._req("GET", path, None, 1)
            req.add_header("X-HomeLedger-Share", str(sid))
            try:
                return eve.opener.open(req).status
            except urllib.error.HTTPError as e:
                return e.code
        self.assertEqual([through(u % lid) for u in urls], [200, 200])
        self.assertEqual([through(u % other) for u in urls], [403, 403])
        self.assertTrue(me)

    def test_one_implementation_of_each(self):
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "moneyapp", "static", "app.js"), encoding="utf-8") as f:
            js = f.read()
        self.assertEqual(js.count("/api/loans/calculate"), 2)   # (the one call, and the comment that names it)
        self.assertNotIn("loanCalculator(", js)
        self.assertNotIn("loanWhatIf(", js)

    def test_in_a_browser(self):
        from moneyapp import loans
        _node_and_chrome(self)
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        uid = self.c.call("GET", "/api/me")["user"]["id"]
        car, truck = self.loan("Car", "20000", 60), self.loan("Truck", "18000", 54)
        self.civic()
        self.loan("Long House", "300000", 240, apr="6.5", payment="1896.20")
        home, empty = self.system.create_env(uid, "Household"), self.system.create_env(uid, "Spare")
        house = self.loan("House", "20000", 60, env=home)
        self.system.create_user("bea", "bea-pass-123")
        bea = self.system.q1("SELECT id FROM users WHERE username='bea'")["id"]
        seen, hers = self.system.create_env(bea, "Bea's shared"), self.system.create_env(bea, "Bea's own")
        self.system.set_member(seen, "alex", "viewer")
        self.loan("Viewed Loan", "20000", 60, env=seen)
        lent, hidden = self.loan("Shared Loan", "18000", 54, env=hers), self.loan("Private Loan", "18000", 54, env=hers)
        b = Client(self.c.base)
        b.call("POST", "/api/login", {"username": "bea", "password": "bea-pass-123"})
        for aid, bills in ((lent, True), (hidden, False)):
            sid = b.call("POST", "/api/shares", {"env_id": hers, "account_id": aid, "to_user": "alex", "access": "view", "include_bills": bills})["id"]
            self.c.call("POST", f"/api/shares/{sid}/approve", {"env_id": 1})
            lent_sid = sid if bills else lent_sid
        before = [loans.get(self.st, i) for i in (car, truck)]
        names = {"en": "Go to Loan", "fr": "Aller au prêt", "es": "Ir al préstamo", "pt": "Ir para o empréstimo"}
        r = _run_check(self, "loan_explorer_check.js", "alex", "correct-horse", json.dumps(
            {"car": {"env": 1, "id": car}, "empty": empty, "share": lent_sid, "go": names, "shots": os.environ.get("EXPLORER_SHOTS")}))
        # The loan's What if…: its name and place kept, the Explorer opened with that loan, and the way back.
        self.assertEqual(r["whatIfName"], "What if…")
        d = r["door"]
        self.assertEqual((d["hash"], d["button"], d["loan"], d["dialog"]), (f"#/tools/extra/e:1:{car}", "Return to Loan", "Car", False))
        self.assertEqual(r["asItStands"]["rows"]["Paid off"], ["Jan 1, 2032", "Jan 1, 2032"])
        self.assertEqual(r["asItStands"]["now"], "Still owed $20,000.00 · Interest rate 6% · Next payment Feb 1, 2027")
        self.assertFalse(r["asItStands"]["sched"])
        f = r["f"]
        self.assertEqual((f["rows"]["Paid off"], f["rows"]["Payments left"], f["rows"]["Interest still to pay"]),
                         (["Jan 1, 2032", "Aug 1, 2030"], ["60", "43"], ["$3,199.35", "$2,255.77"]))
        self.assertIn("17 month(s) sooner", f["verdict"])
        self.assertIn("$943.58 less interest", f["verdict"])
        self.assertTrue(f["open"])
        self.assertEqual(f["sched"][0], ["Date", "Payment", "Principal", "Extra", "Interest", "Balance"])
        self.assertEqual((f["sched"][2][3], f["sched"][3][0], f["sched"][3][3]), ("", "Apr 1, 2027", "$150.00"))
        self.assertEqual(r["biweekly"]["pay"], "193.33")
        self.assertEqual((r["doorPicked"]["button"], r["doorPicked"]["loan"]), ("Return to Loan", "Truck"))
        self.assertIn("$18,000.00", r["doorPicked"]["now"])
        self.assertEqual(r["returned"], {"hash": f"#/accounts/{car}", "title": "Car"})   # (the loan that opened it)
        # From Tools: Go to Loan, following the loan picked; view-only loans offered, one shared without its bills not.
        self.assertEqual((r["direct"]["button"], r["direct"]["loan"]), ("Go to Loan", "Car"))
        self.assertEqual(sorted(r["direct"]["offered"]), ["Car", "Civic", "House", "Long House", "Shared Loan", "Truck", "Viewed Loan"])
        self.assertEqual((r["directPicked"]["button"], r["directPicked"]["loan"]), ("Go to Loan", "House"))
        self.assertEqual(r["went"], {"hash": f"#/accounts/{house}", "title": "House"})
        self.assertEqual((r["viewed"]["Payments left"][0], r["shared"]["Payments left"][0]), ("60", "54"))
        self.assertEqual(r["sharedWent"], {"hash": f"#/accounts/s{lent_sid}", "title": "Shared Loan"})
        so = r["shareOnly"]
        self.assertEqual((so["offered"], so["button"], r["shareOnlyWent"]), (["Shared Loan"], "Go to Loan", f"#/accounts/s{lent_sid}"))
        self.assertEqual((r["outside"]["offered"], r["outside"]["button"]), (["Car"], "Return to Loan"))
        self.assertEqual(r["outsideReturned"], {"hash": f"#/accounts/{car}", "title": "Car"})
        # Refinance Break-Even.
        self.assertEqual((r["refiStart"]["button"], r["refiStart"]["loan"], r["refiStart"]["out"]), ("Go to Loan", "Car", "Fill in the new interest rate."))
        self.assertEqual(r["refiTerm"], "54")
        ORDER = ["Monthly payment", "Payments left", "Payoff date", "Final payment", "Interest still to pay", "Total still to pay",
                 "Saved vs your loan as it stands"]

        def matrix(x, heads, rows, marks):
            """The matrix, a column at a time (as the prompt gives it), and each row's marks: b(est), w(orst) or none."""
            m = x["matrix"]
            self.assertEqual((m["heads"], m["order"]), (heads, ORDER))
            self.assertEqual([[m["rows"][k][i] for k in ORDER] for i in range(len(heads))], rows)
            self.assertEqual([m["marks"][k] for k in ORDER], marks)
            self.assertEqual((m["said"], m["unmarked"]), (True, 0))   # (a sign and its words, never colour alone)
        STANDS = "Your loan as it stands"
        g = r["G"]["matrix"]["rows"]
        self.assertEqual(r["G"]["matrix"]["heads"], [STANDS, "Refinance at 4.5%", "Refinance at 4.5%, costs rolled in", "$900.00 to principal instead"])
        self.assertEqual([[g[k][i] for k in ORDER if k != "Final payment"] for i in (0, 1)],
               [["$386.66", "54", "Jul 1, 2031", "$2,541.12", "$20,541.12", "–"],
                ["$368.84", "54", "Jul 1, 2031", "$1,917.62", "$20,817.62", "-$276.50"]])
        # (G reaches its closing costs at month 51 on the payments, and loses $276.50 in all)
        self.assertEqual(r["G"]["verdict"], "This refinance doesn't break even: it costs you $276.50 more than your current loan in total.")
        self.assertEqual(r["H"]["verdict"], "This refinance doesn't break even: it would take 143 payments to make up for the closing "
                                            "costs, and the new loan has only 54.")
        self.assertEqual(r["H"]["matrix"]["rows"]["Interest still to pay"][:2], ["$2,541.12", "$2,539.14"])
        self.assertEqual(r["I"]["verdict"], "This refinance breaks even at month 17, with the Jun 1, 2028 payment.")
        self.assertIn("isn't lower than the one you make now", r["worse"]["verdict"])
        self.assertEqual(r["worse"]["matrix"]["marks"]["Monthly payment"], "b-wb")
        self.assertEqual(r["refiWent"], {"hash": f"#/accounts/{truck}", "title": "Truck"})
        # The closing costs put to other uses: nothing at zero, both columns once there are some, never a question
        # (Mike's rulings, 2026-12-26); the principal's stands there before a rate is in too.
        a = r["alt"]
        for k, x in a.items():
            self.assertEqual((x["buttons"], x["label"]), (0, "Closing costs"), k)
        for k in ("blank", "zero"):
            self.assertEqual((a[k]["matrix"], a[k]["diff"]), (None, None), k)
        four = [STANDS, "Refinance at 5%", "Refinance at 5%, costs rolled in", "$250.00 to principal instead"]
        stands = ["$355.57", "32", "Jul 25, 2029", "$355.76", "$1,012.57", "$11,378.43", "–"]
        principal = ["$355.57", "32", "Jul 25, 2029", "$57.15", "$963.96", "$11,329.82", "$48.61"]
        matrix(a["noRate"], [four[0], four[3]], [stands, principal], ["--", "--", "--", "wb", "wb", "wb", "wb"])
        self.assertEqual(a["noRate"]["diff"], "Fill in the new interest rate to compare this with refinancing.")
        self.assertNotIn("rolled-in", a["noRate"]["note"])
        # The car loan at 5% over 32 payments: four columns, one table in all, as wide as the card.
        five = a["five"]
        matrix(five, four, [stands, ["$346.68", "32", "Jul 25, 2029", "$346.74", "$727.96", "$11,343.82", "$34.61"],
                            ["$355.04", "32", "Jul 25, 2029", "$355.14", "$745.52", "$11,361.38", "$17.05"], principal],
               ["wb-w", "----", "----", "w--b", "wb--", "w--b", "w--b"])
        self.assertEqual((five["tables"], five["wide"]), (1, True))
        self.assertEqual(five["verdict"], "This refinance breaks even at month 29, with the Apr 25, 2029 payment.")
        self.assertEqual(five["diff"], "Your principal comes out ahead by $14.00: it saves you $48.61, while the refinance saves you $34.61.")
        for said in ("The refinance's total includes the $250.00 in closing costs.", "The principal column's total includes the $250.00 it repays.",
                     "The rolled-in column borrows the closing costs as part of the new loan", "you owe that money anyway, so it isn't a fee."):
            self.assertIn(said, five["note"])
        self.assertIsNone(five["life"])                                            # (the same term)
        self.assertIn("keeping your current loan as it is and making no extra payment", five["page"])
        self.assertNotIn("In total, refinancing", five["page"])
        # At 3% over 60 payments with $350: the refinance costs, so the gap is the two figures' sum.
        three = a["three"]
        matrix(three, [STANDS, "Refinance at 3%", "Refinance at 3%, costs rolled in", "$350.00 to principal instead"], [
            stands, ["$186.26", "60", "Nov 25, 2031", "$186.29", "$809.77", "$11,525.63", "-$147.20"],
            ["$192.55", "60", "Nov 25, 2031", "$192.55", "$837.14", "$11,553.00", "-$174.57"],
            ["$355.57", "31", "Jun 25, 2029", "$293.62", "$944.86", "$11,310.72", "$67.71"]],
            ["wb-w", "-wwb", "-wwb", "wb--", "wb--", "--wb", "--wb"])
        self.assertEqual(three["verdict"], "This refinance doesn't break even: it costs you $147.20 more than your current loan in total.")
        self.assertEqual(three["diff"], "Your principal comes out ahead by $214.91: it saves you $67.71, while the refinance costs you $147.20.")
        # At 5% over 60 payments it wins only the payment, and what it costs over its whole life is said.
        sixty = a["sixty"]
        self.assertEqual([sixty["matrix"]["rows"][k][1] for k in ORDER], ["$195.62", "60", "Nov 25, 2031", "$195.37", "$1,371.09", "$11,986.95", "-$608.52"])
        self.assertEqual(sixty["verdict"], "This refinance doesn't break even: it costs you $608.52 more than your current loan in total.")
        self.assertRegex(sixty["life"], r"^Your payment would be \$159\.95 lower each month\. Over its whole life, the new loan costs you "
                                        r"\$358\.52 more than your current loan, before closing costs\.$")
        self.assertEqual(a["four"]["diff"], "The refinance comes out ahead by $134.04: it saves you $182.65, while the principal payment saves you $48.61.")
        self.assertEqual(a["four"]["matrix"]["marks"]["Saved vs your loan as it stands"], "wb--")
        # Example W.
        W = a["W"]["matrix"]
        self.assertEqual(W["heads"], [STANDS, "Refinance at 6%", "Refinance at 6%, costs rolled in", "$3,000.00 to principal instead"])
        self.assertEqual([[W["rows"][k][i] for k in ORDER] for i in (0, 1, 3)], [
            ["$1,896.20", "240", "Jan 1, 2047", "$168,894.18", "$322,085.98", "$622,085.98", "–"],
            ["$1,798.65", "360", "Jan 1, 2057", "$1,800.09", "$347,515.44", "$650,515.44", "-$28,429.46"],
            ["$1,896.20", "240", "Jan 1, 2047", "$157,983.65", "$314,175.45", "$614,175.45", "$7,910.53"]])
        self.assertEqual(a["W"]["verdict"], "This refinance doesn't break even: it costs you $28,429.46 more than your current loan in total.")
        # With no closing costs, typed as zero or cleared: two columns, nothing about the other uses.
        for k in ("zeroAgain", "cleared"):
            self.assertEqual((a[k]["matrix"]["heads"], a[k]["diff"]), ([STANDS, "Refinance at 6.5%"], None))
            self.assertNotIn("closing costs", a[k]["note"])
        # What was typed is still there, worked out, on coming back in the same browser tab; not in a new one.
        k = r["keep"]
        self.assertEqual(k["left"][:10], "#/accounts")
        self.assertEqual((k["extraAfter"], k["refiAfter"], k["loanAfter"]), (k["extraBefore"], k["refiBefore"], k["loanBefore"]))
        self.assertEqual((k["extraAfter"]["loan"], k["extraAfter"]["typed"]["extra_every"], k["extraAfter"]["typed"]["extra_every_ppy"],
                          k["extraAfter"]["typed"]["payments_per_year"]), ("Truck", "150", "4", "26"))
        self.assertNotEqual(*k["extraAfter"]["rows"]["Interest still to pay"])
        self.assertEqual((k["refiAfter"]["loan"], k["refiAfter"]["typed"]),
                         ("Civic", {"apr": "5", "num_payments": "60", "costs": "250"}))
        self.assertEqual(k["refiOld"], [k["refiBefore"]] * 2)
        self.assertEqual(k["refiAfter"]["matrix"], sixty["matrix"])
        self.assertEqual((k["loanAfter"]["typed"]["lt_mode"], k["loanAfter"]["typed"]["payment"], k["loanAfter"]["price"]), ("amount", "386.66", False))
        self.assertIn("Price", k["loanAfter"]["out"])
        self.assertEqual((k["door"]["loan"], k["door"]["button"], k["door"]["typed"]), ("Car", "Return to Loan", dict(k["extraNew"]["typed"])))
        self.assertEqual(k["stored"], {"tab": ["mt-tool-N-extra", "mt-tool-N-loan", "mt-tool-N-refi"], "device": []})
        self.assertEqual((k["freshExtra"]["loan"], k["freshExtra"]["typed"]), (k["extraNew"]["loan"], k["extraNew"]["typed"]))
        self.assertEqual((k["freshRefi"]["typed"]["apr"], k["freshRefi"]["typed"]["costs"], k["freshRefi"]["matrix"]), ("", "", None))
        self.assertEqual((k["freshLoan"]["typed"]["lt_mode"], k["freshLoan"]["typed"]["apr"], k["freshLoan"]["out"]), ("payment", "", None))
        # No loan in view: said, and no button.
        for tool in ("extra", "refi"):
            self.assertIsNone(r["none"][tool]["button"])
            self.assertIn("There's no loan in view", r["none"][tool]["text"])
        # The calculator's link under the Accounts list.
        self.assertEqual((r["linkName"], r["link"]), ("Loan calculator", {"hash": "#/tools/loan", "dialog": False}))
        # A phone, in every language.
        go, back = {}, {}
        for lang, p in r["phone"].items():
            for tool in ("extra", "refi"):
                table = {"table": True, "inside": True, "scrolls": True, "hidden": [], "moved": 0} if tool == "refi" else None
                self.assertEqual(p[tool], {"page": True, "card": True, "out": [], "cells": [], "matrix": table}, (lang, tool))
            self.assertEqual(p["columns"], 4)
            go[lang], back[lang] = p["button"], p["back"]
        self.assertEqual(go, names)
        self.assertEqual(back, {"en": "Return to Loan", "fr": "Retour au prêt", "es": "Volver al préstamo", "pt": "Voltar ao empréstimo"})
        self.assertEqual(r["missing"], {"en": [], "fr": [], "es": [], "pt": []})
        self.assertEqual([loans.get(self.st, i) for i in (car, truck)], before)   # (nothing on the loans changed)


# (what_if's own answers in 1.0.41 for a $20,000 loan at 6%, 60 payments of $386.66 from 2027-02-01)
PINS_1_0_41 = [
    ({}, 38666, (60, "2032-01-01", 319935)),
    ({"extra_each": "100"}, 38666, (47, "2030-12-01", 244435)),
    ({"extra_once": "1000", "extra_once_date": "2027-01-01"}, 38666, (57, "2031-10-01", 286564)),
    ({"extra_once": "2500", "extra_once_date": "2028-06-10", "extra_each": "25"}, 38666, (49, "2031-02-01", 249723)),
    ({"payments_per_year": "26"}, 19333, (119, "2031-07-28", 287785)),
    ({"payments_per_year": "24"}, 19333, (120, "2032-01-01", 317047)),
    ({"payments_per_year": "26", "payment": "200", "extra_each": "10"}, 20000, (108, "2031-02-24", 261041)),
    ({"payment": "300"}, 30000, (82, "2033-11-01", 438881)),
    ({"payment": "500"}, 50000, (45, "2030-10-01", 237035)),
    ({"extra_once": "50", "extra_once_date": "2040-01-01"}, 38666, (60, "2032-01-01", 319935)),
]


class DuetPackageThreeTests(unittest.TestCase):
    """Duet Package 3 (2026-12-15), loans: decimal-comma rates and a blank rate refused (finding 67), the
    calculator's first payment date (finding 70), and a down payment that covers the price (finding 77)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day

    def calc(self, **k):
        from moneyapp import loans
        return loans.calculate(dict({"apr": "5.5", "years": "5", "payments_per_year": "12", "price": "20000"}, **k))

    def test_rates(self):
        from moneyapp import loans
        self.assertEqual(self.calc(apr="5,5")["payment"], self.calc(apr="5.5")["payment"])
        self.assertEqual(self.calc(apr="5,5")["apr"], 5.5)
        for blank in ("", "  ", None):
            with self.assertRaises(ApiError) as e:
                self.calc(apr=blank)
            self.assertIn("Enter the interest rate", str(e.exception))
        z = self.calc(apr="0", price="1200", years="1")
        self.assertEqual((z["apr"], z["payment"], z["interest"]), (0.0, 10000, 0))   # (a typed 0: a genuine 0% loan)
        # Loan creation reads the rate the same way.
        RegisterActionTests.serve(self)
        terms = {"name": "Car", "original_amount": "18000", "apr": "5,5", "payments_per_year": 12, "num_payments": 60,
                 "first_payment": self.day(10), "payment_mode": "calc"}
        lid = self.c.call("POST", "/api/loans", terms, env=1)["id"]
        self.assertEqual(loans.get(self.system.store(1), lid)["apr"], 5.5)
        self.assertEqual(self.c.status("POST", "/api/loans", dict(terms, name="Van", apr=""), env=1), 400)
        with self.assertRaises(ApiError) as e:
            loans._terms(self.system.store(1), dict(terms, apr=""))
        self.assertIn("Enter the interest rate", str(e.exception))

    def test_the_first_payment_date(self):
        from moneyapp.store import add_months
        t = dt.date.today()
        blank = self.calc()
        self.assertEqual((blank["schedule"][0]["date"], blank["first_payment"]), (t.isoformat(), t.isoformat()))   # (blank: today, as before)
        payoff = dt.date.fromisoformat(blank["payoff_date"])
        self.assertEqual(payoff, add_months(t, 59))
        for months in (1, 3):
            r = self.calc(first_payment=add_months(t, months).isoformat())
            self.assertEqual(r["schedule"][0]["date"], add_months(t, months).isoformat())
            self.assertEqual(r["payoff_date"], add_months(payoff, months).isoformat())
            self.assertEqual((r["payment"], r["interest"], len(r["schedule"])), (blank["payment"], blank["interest"], 60))

    def test_a_down_payment_covering_the_price(self):
        for down in ("20000", "25000"):
            r = self.calc(down=down)
            self.assertEqual((r["covered"], r["schedule"], r["payment"]), (True, [], 0))
        r = self.calc(down="19999.99")
        self.assertEqual((r["covered"], r["amount"], len(r["schedule"])), (False, 1, 1))
        self.assertFalse(self.calc()["covered"])
        self.assertIn('if (r.covered) { last = null; out.innerHTML = LOAN_COVERED_HTML(); return; }', RegisterFilterTests.app_js(self))


class TabStripTests(unittest.TestCase):
    """Tools gets a tab per tool, and every tab strip (Tools, Reports, Settings) a default-tab star (Mike's
    rulings, 2026-12-11): a new browser tab opens on the starred tab (the first without one); within a browser
    tab the last tab used there; one default per area, per person; a drop-down with the same stars on narrow
    screens. (The defaults follow the browser tab, the sign-in unchanged: revised the same day.)"""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown

    def test_over_the_api(self):
        RegisterActionTests.serve(self)
        c = self.c
        t = c.call("GET", "/api/envbar")["tabs"]
        self.assertEqual(t, {a: {"fav": None} for a in ("tools", "reports", "settings")})
        t = c.call("PUT", "/api/tabs", {"area": "tools", "op": "star", "tab": "loan"})
        self.assertEqual(c.call("GET", "/api/envbar")["tabs"]["tools"], {"fav": "loan"})
        # (only the defaults are kept here; the last tab used is each browser tab's own, in its session storage)
        again = Client(c.base)
        again.call("POST", "/api/login", {"username": "alex", "password": "correct-horse"})
        self.assertEqual(again.call("GET", "/api/envbar")["tabs"]["tools"], {"fav": "loan"})   # (a sign-in changes nothing)
        self.assertEqual(again.call("PUT", "/api/tabs", {"area": "tools", "op": "star", "tab": "loan"})["tools"]["fav"], None)
        for bad in ({"area": "home", "op": "star", "tab": "x"}, {"area": "tools", "op": "pin", "tab": "x"},
                    {"area": "tools", "op": "visit", "tab": "loan"}, {"area": "tools", "op": "star", "tab": "Bad Tab!"}):
            self.assertEqual(c.status("PUT", "/api/tabs", bad), 400)
        self.assertEqual(Client(c.base).status("PUT", "/api/tabs", {"area": "tools", "op": "star", "tab": "loan"}), 401)

    def test_in_a_browser(self):
        _node_and_chrome(self)
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.system.create_user("bea", "bea-pass-123")
        bea = self.system.q1("SELECT id FROM users WHERE username='bea'")["id"]
        self.system.create_env(bea, "Bea's")
        b = Client(self.c.base)
        b.call("POST", "/api/login", {"username": "bea", "password": "bea-pass-123"})
        b.call("PUT", "/api/settings", {"tour_done": True})
        home = self.system.create_env(self.c.call("GET", "/api/me")["user"]["id"], "Household")
        r = _run_check(self, "tab_strip_check.js", "alex", "correct-horse", "bea", "bea-pass-123",
                              json.dumps({"home": home}))
        tracker = {"tracker": True, "loan": False, "on": "Promotional Balances Tracker"}
        loan = {"tracker": False, "loan": True, "on": "Loan Calculator"}
        self.assertEqual(r["strip"], ["Promotional Balances Tracker", "Loan Calculator", "Extra Payment Explorer", "Refinance Break-Even"])
        self.assertEqual((r["first"], r["switched"]), (tracker, loan))           # (one tool at a time)
        self.assertEqual(r["starred"]["tools"], tracker)                          # (starring doesn't move the selection)
        none = {"promos": False, "loan": False, "extra": False, "refi": False}
        self.assertEqual(r["starred"]["stars"], dict(none, loan=True))
        self.assertEqual(r["starred"]["label"], "Default tab; activate to clear")
        self.assertEqual(r["freshStar"], loan)                                    # (a new session opens on the star)
        self.assertEqual(r["inSession"], tracker)                                 # (within it: the last tab used)
        self.assertEqual(r["moved"], dict(none, promos=True))
        self.assertEqual(r["cleared"], none)
        self.assertEqual(r["freshNone"], tracker)                                 # (no star: the first tab)
        self.assertEqual(r["reportsStars"], 6)
        self.assertEqual((r["freshReports"], r["freshSettings"]), ("#/reports/income", "#/settings/categories"))
        self.assertEqual(r["freshTools"], tracker)                                # (each area its own default)
        p = r["phone"]
        self.assertEqual((p["strip"], p["drop"]), ("none", "block"))
        self.assertEqual(p["entries"], [{"name": n, "star": True} for n in r["strip"]])
        self.assertEqual(p["picked"], loan)
        self.assertEqual(p["afterStar"], {"tools": loan, "pressed": "true", "open": True})
        self.assertEqual(p["fresh"], loan)                                        # (set in the drop-down, honored next session)
        # The defaults follow the browser tab; the sign-in carries over to a new tab as it always has.
        t = r["tabs"]
        self.assertTrue(t["signedIn"])
        self.assertEqual(t["secondTools"], {"tracker": False, "loan": True})   # (a new tab: the star)
        self.assertEqual(t["firstTools"], tracker)                             # (this tab: its own last used)
        self.assertEqual((t["secondReports"], t["secondSettings"]), ("#/reports/income", "#/settings/categories"))
        self.assertEqual(t["thirdReports"], "#/reports/spending")              # (star cleared: the first tab)
        self.assertEqual(r["bar"], {"newTabStar": "Household", "secondNow": "All", "firstStill": "Personal",
                                    "newTabRemembered": "All"})
        o = r["other"]   # (another person: their own defaults)
        self.assertEqual(o["tools"], tracker)
        self.assertEqual(o["stars"], none)
        self.assertEqual(o["reports"], "#/reports/spending")


class DuetPackageOneTests(unittest.TestCase):
    """Duet Package 1 (2026-12-14): stale statements and the suggested-payment floor (finding 62), promo
    end-date rules (finding 80), the tracker's intended-use note (task 22), the translation checker on
    Node 21+ (finding 82) and the port /api/meta reports (finding 83)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day

    def card(self, stmt=None, ago=5, promos=()):
        st = self.system.store(1)
        cid = st.save_account({"name": f"Card {len(st.accounts())}", "type": "Credit Card", "opening_balance": "0",
                               "opening_date": self.day(-200)})
        if stmt is not None:
            st.enter_statement(cid, self.day(-ago), stmt)
        for i, bal in enumerate(promos):
            st.save_promo({"name": f"P{i}", "balance": bal, "end_date": self.day(185), "account_id": cid})
        return st, cid

    def section(self, st, cid):
        return next(s for s in st.promotions()["sections"] if s["account_id"] == cid)

    # ----- Item 1: finding 62 -----
    def test_a_statement_above_the_promotions(self):
        st, cid = self.card("3000", 5, ["2500"])
        s = self.section(st, cid)
        self.assertEqual((s["likely_non_promo"], s["suggested_payment"]), (50000, s["promo_total"] + 50000))
        self.assertFalse(s["promos_exceed_statement"])

    def test_promotions_above_the_statement(self):
        st, cid = self.card("3000", 5, ["3500"])
        s = self.section(st, cid)
        self.assertEqual((s["likely_non_promo"], s["suggested_payment"]), (0, s["promo_total"]))   # (floored, never below the promotions)
        self.assertTrue(s["promos_exceed_statement"])
        js = RegisterFilterTests.app_js(self)
        self.assertIn("${copyBtn(s.suggested_payment, \"suggested\")}", js)   # (Copy takes the floored figure)
        self.assertIn('tr("The promotions add up to more than this statement\'s balance, so the likely non-promo amount is counted as zero.")', js)

    def test_a_stale_statement(self):
        st, cid = self.card("3000", 31, ["2500"])
        s = self.section(st, cid)
        self.assertNotIn("likely_non_promo", s)
        self.assertNotIn("suggested_payment", s)
        self.assertEqual((s["statement_stale"], s["statement_balance"]), (True, 300000))   # (shown, said to be old)
        self.assertIn("this statement is over a month old, so no payment is suggested from it.", RegisterFilterTests.app_js(self))
        st, cid = self.card("3000", 30, ["2500"])   # (exactly 30 days: still worked out)
        s = self.section(st, cid)
        self.assertEqual((s["likely_non_promo"], s.get("statement_stale")), (50000, None))

    def test_no_statement_untouched(self):
        st, cid = self.card(None, promos=["2500"])
        s = self.section(st, cid)
        for k in ("statement_balance", "likely_non_promo", "suggested_payment", "statement_stale", "promos_exceed_statement"):
            self.assertNotIn(k, s)

    # ----- Item 2: finding 80 -----
    def test_end_dates(self):
        st, cid = self.card()
        P = lambda end, **k: st.save_promo(dict({"name": "TV", "balance": "1200", "end_date": end, "account_id": cid}, **k))
        with self.assertRaises(ApiError) as e:
            P(self.day(-1))                                            # (yesterday: refused on create)
        self.assertIn("passed", str(e.exception))
        pid = P(self.day(31))                                          # (next month: as ever)
        with self.assertRaises(ApiError):
            st.save_promo({"end_date": self.day(-1)}, pid)             # (and on edit)
        self.assertEqual(st.q1("SELECT end_date FROM promos WHERE id=?", (pid,))["end_date"], self.day(31))
        twelve = P(self.day(365))                                      # (exactly 12 months left: no question)
        self.assertEqual(st.promo_math(120000, self.day(365))["months"], 12)
        with self.assertRaises(ApiError) as e:
            P(self.day(400))                                           # (13 months: refused unconfirmed)
        self.assertEqual(e.exception.status, 409)
        self.assertIn(f"13 months left, ending {self.day(400)}", str(e.exception))
        n = st.q1("SELECT COUNT(*) n FROM promos")["n"]
        long_ = P(self.day(400), confirmed=True)                       # (confirmed: saved, no hard cap)
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM promos")["n"], n + 1)
        P(self.day(365 * 9), confirmed=True)
        # A balance or a name alone is never asked about; the end date is, when it changes (audit card 29).
        st.save_promo({"balance": "1100"}, long_)
        st.save_promo({"name": "Big TV", "balance": "1100", "end_date": self.day(400)}, long_)
        with self.assertRaises(ApiError) as e:
            st.save_promo({"end_date": self.day(430)}, long_)
        self.assertEqual(e.exception.status, 409)
        with self.assertRaises(ApiError) as e:
            st.save_promo({"end_date": self.day(-1)}, long_)
        self.assertIn("passed", str(e.exception))
        self.assertEqual(st.q1("SELECT end_date FROM promos WHERE id=?", (long_,))["end_date"], self.day(400))
        st.save_promo({"end_date": self.day(430), "confirmed": True}, long_)
        st.save_promo({"balance": "1100"}, twelve)
        # The settled payoff formula is unchanged.
        self.assertEqual(st.promo_math(120000, self.day(185)), {"days": 185, "months": 6, "payment": 20000, "urgent": False})

    def test_unconfirmed_over_the_api(self):
        RegisterActionTests.serve(self)
        st, cid = self.card()
        body = {"env_id": 1, "account_id": cid, "name": "Sofa", "balance": "900", "end_date": self.day(420)}
        self.assertEqual(self.c.status("POST", "/api/tracker/promos", body, env=1), 409)
        self.assertEqual(self.c.status("POST", "/api/tracker/promos", dict(body, end_date=self.day(-2)), env=1), 400)
        self.assertEqual(st.q1("SELECT COUNT(*) n FROM promos")["n"], 0)
        made = self.c.call("POST", "/api/tracker/promos", dict(body, confirmed=True), env=1)
        self.assertEqual(self.c.status("PUT", f"/api/tracker/promos/1/{made['id']}", {"balance": "800"}, env=1), 200)
        far = {"balance": "800", "end_date": self.day(450)}
        self.assertEqual(self.c.status("PUT", f"/api/tracker/promos/1/{made['id']}", far, env=1), 409)
        self.assertEqual(self.c.status("PUT", f"/api/tracker/promos/1/{made['id']}", dict(far, confirmed=True), env=1), 200)

    def test_the_long_promotion_dialog_in_a_browser(self):
        _node_and_chrome(self)
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        st, cid = self.card()
        short = st.save_promo({"name": "Desk", "balance": "300", "end_date": self.day(200), "account_id": cid})
        r = _run_check(self, "promo_long_check.js", "alex", "correct-horse",
                              json.dumps({"end": self.day(400), "later": self.day(430), "card": f"c:1:{cid}", "short": f"1:{short}"}))
        months = st.promo_math(100, self.day(400))["months"]
        self.assertEqual(months, 13)
        self.assertEqual(r["asked"], f"This promotion has 13 months left, ending {r['endShown']}. Is that right?")
        self.assertIn(self.day(400)[:4], r["endShown"])
        self.assertEqual((r["afterCancel"]["formOpen"], r["afterCancel"]["promos"]), (True, 1))   # (cancelled: nothing saved)
        self.assertEqual((r["afterConfirm"]["promos"], r["afterConfirm"]["formOpen"]), (2, False), r["afterConfirm"])
        self.assertEqual([r[k] for k in ("inlineLongAsked", "inlineShortAsked", "sectionAsked", "renameAsked")], [False] * 4)
        self.assertIn("Armchair", r["afterRename"])
        self.assertTrue(r["dateAsked"])              # (another far end date: asked)
        long_ = st.q1("SELECT * FROM promos WHERE name='Armchair'")
        self.assertEqual((long_["end_date"], long_["balance"]), (self.day(430), 43000))

    # ----- Item 3: task 22 -----
    def test_the_intended_use_note(self):
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        en = "<p>This tool is meant to be checked regularly, each time you schedule a payment. Update each balance as it changes, and pay the amount it shows then. It is built for the usual short 0% card promotions, measured in months. For a long payoff at a fixed amount, a loan account at 0% will serve you better, because its payment stays the same every month.</p>"
        firsts = {"help.js": "<p>This tool is meant", "lang/help.fr.js": "<p>Cet outil est fait pour être consulté régulièrement",
                  "lang/help.es.js": "<p>Esta herramienta está pensada para revisarse con frecuencia",
                  "lang/help.pt.js": "<p>Esta ferramenta foi feita para ser consultada com frequência"}
        for f, first in firsts.items():
            s = open(os.path.join(static, f), encoding="utf-8").read()
            start = re.search(r'(id: "promos"|\n    promos: \{)', s).end()
            opening_end = s.index("</p>", start) + len("</p>")
            self.assertEqual(s[opening_end:].lstrip().find(first), 0, f)   # (right after the opening paragraph)
        self.assertIn(en, open(os.path.join(static, "help.js"), encoding="utf-8").read())

    # ----- Item 4: finding 82 -----
    def test_the_translation_checker(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        check = os.path.join(root, "tests", "i18n_check.js")
        self.assertIn('Object.defineProperty(globalThis, "navigator", { value: { languages: ["en"] }', open(check, encoding="utf-8").read())
        # Node 21+ has a navigator only a getter can give: made so here, the checker still runs to the end.
        stub = os.path.join(self.dir, "node21.js")
        with open(stub, "w", encoding="utf-8") as f:
            f.write('Object.defineProperty(globalThis, "navigator", { get() { return {}; }, configurable: true });\n')
        out = subprocess.run([node, "-r", stub, check, "fr", "Latest statement"], capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn('"Latest statement" => "Dernier relevé"', out.stdout)
        # A translation taken out: the checker says so again.
        tmp = os.path.join(self.dir, "copy")
        shutil.copytree(os.path.join(root, "moneyapp", "static"), os.path.join(tmp, "moneyapp", "static"))
        os.makedirs(os.path.join(tmp, "tests"))
        shutil.copy(check, os.path.join(tmp, "tests"))
        fr = os.path.join(tmp, "moneyapp", "static", "lang", "fr.js")
        s = open(fr, encoding="utf-8").read()
        s2 = s.replace('"Latest statement": "Dernier relevé",', "")
        self.assertNotEqual(s, s2)
        open(fr, "w", encoding="utf-8").write(s2)
        out = subprocess.run([node, "-r", stub, os.path.join(tmp, "tests", "i18n_check.js"), "fr", "Latest statement"],
                             capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertNotIn('=> "Dernier relevé"', out.stdout)
        self.assertRegex(out.stdout, r"untranslated [1-9]")

    # ----- Item 5: finding 83 -----
    def test_meta_reports_the_bound_port(self):
        import socket
        def free():
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                return s.getsockname()[1]
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        for args, env in (([f"--port", str(free())], {}), ([], {"PORT": str(free())})):
            port = int(args[1]) if args else int(env["PORT"])
            data = tempfile.mkdtemp()
            e = dict(os.environ, **env, NO_SHORTCUTS="1")
            e.pop("PUBLIC_PORT", None)
            if not env:
                e.pop("PORT", None)
            p = subprocess.Popen([sys.executable, os.path.join(root, "main.py"), *args, "--data", data, "--no-browser"],
                                 env=e, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                meta = None
                for _ in range(120):
                    try:
                        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=2) as r:
                            meta = json.loads(r.read()); break
                    except OSError:
                        time.sleep(0.25)
                self.assertIsNotNone(meta, "the server didn't start")
                self.assertEqual(meta["port"], port)   # (started with --port, or with no port argument: what it bound)
            finally:
                p.terminate(); p.wait(timeout=30)
                shutil.rmtree(data, ignore_errors=True)
        # A server bound to a port the system picked reports that one, never 8080.
        RegisterActionTests.serve(self)
        self.assertEqual(self.c.call("GET", "/api/meta")["port"], int(self.c.base.rstrip("/").rsplit(":", 1)[1]))


class DuetPackageTwoTests(unittest.TestCase):
    """Duet Package 2 (2026-12-14), the shared amount reading: a one-trillion ceiling (finding 84), typed
    amounts read strictly while bank files stay lenient (finding 66), and signs that contradict a field
    refused (finding 76)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def post(self, body):
        """A typed entry over the API: (status, its amount or the message)."""
        try:
            with self.c.opener.open(self.c._req("POST", "/api/transactions", dict({"account_id": self.chk, "date": self.day(-1),
                                                                                  "payee": "Typed"}, **body), 1)) as r:
                tid = json.loads(r.read())["id"]
            return 200, self.system.store(1).q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"]
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read()).get("error")

    def ready(self):
        self.serve()
        self.chk = self.system.store(1).save_account({"name": "Checking", "type": "Checking", "opening_balance": "0",
                                                      "opening_date": self.day(-60)})

    # ----- Item 1: finding 84 -----
    def test_the_ceiling(self):
        from moneyapp import fileio
        from moneyapp.store import to_cents
        self.ready()
        self.assertEqual(self.post({"deposit": "1,000,000,000,000.00"}), (200, 10 ** 14))        # (exactly a trillion)
        self.assertEqual(self.post({"deposit": "1,000,000,000,000.01"}), (400, "Amount is too large."))
        csv_ok = "Date,Payee,Amount\n2026-12-01,Big,1000000000000.00\n"
        self.assertEqual([r["amount"] for r in fileio.parse_csv(csv_ok)], [10 ** 14])
        with self.assertRaises(ApiError) as e:
            fileio.parse_csv("Date,Payee,Amount\n2026-12-01,Big,1000000000000.01\n")
        self.assertEqual(str(e.exception), "Amount is too large.")
        self.assertEqual((to_cents("1234.56"), to_cents("-0.01"), to_cents("999999999999.99")), (123456, -1, 99999999999999))

    # ----- Item 2: finding 66 -----
    def test_typed_amounts_are_read_strictly(self):
        from moneyapp.store import to_cents
        self.ready()
        for typed in ("12abc", "$45.00", "€100", "1e3", "12-3", "1.2.3", "1,2.3.4"):
            code, msg = self.post({"deposit": typed})
            self.assertEqual(code, 400, typed)
            self.assertIn("could not be read as an amount", msg, typed)
        for typed, cents in (("0.125", 13), ("0,125", 13), ("3.459", 345900), ("1 234,56", 123456), ("1,234.56", 123456),
                             ("1.234,56", 123456)):
            self.assertEqual(to_cents(typed), cents, typed)
        self.assertEqual(self.post({"deposit": "1 234,56"}), (200, 123456))

    def test_bank_files_stay_lenient(self):
        from moneyapp import fileio
        self.ready()
        rows = fileio.parse_csv('Date,Payee,Amount\n2026-12-01,Shop,"$1,234.56"\n2026-12-02,Odd,12abc\n2026-12-03,Fee,-45.00\n')
        self.assertEqual([r["amount"] for r in rows], [123456, 1200, -4500])   # (as today)
        st = self.system.store(1)
        fileio.import_rows(st, self.chk, rows, skip_duplicates=False)
        got = sorted((t["payee"], t["amount"]) for t in st.transactions(account_id=self.chk))
        self.assertEqual(got, [("Fee", -4500), ("Odd", 1200), ("Shop", 123456)])   # (a file's sign sets the kind)

    def test_the_screens_read_the_same(self):
        # The JavaScript and Python readings agree, case for case.
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        from moneyapp.store import strict_number
        static = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "moneyapp", "static")
        src = open(os.path.join(static, "i18n.js"), encoding="utf-8").read()
        fn = src[src.index("function parseAmount("):]
        fn = fn[:fn.index("\n}\n") + 3]
        cases = ["12abc", "$45.00", "€100", "1e3", "12-3", "0.125", "0,125", "3.459", "1 234,56", "1,234.56", "1.234,56", "1.2.3",
                 "1,2.3.4", "(45.67)", "-45.67", "+12", "1,080", "12.", ".5", "1.234.567", "1,234,567.89", "12,34.5", "( 12 )",
                 "1000000000000.00", "1000000000000.01", "-", "()", "4 500,25", "0", "007", "1,5"]
        out = subprocess.run([node, "-e", fn + f"\nconsole.log(JSON.stringify({json.dumps(cases)}.map(c => {{ const n = parseAmount(c); return Number.isNaN(n) ? null : n; }})));"],
                             capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        js = json.loads(out.stdout)
        for c, j in zip(cases, js):
            try:
                s = strict_number(c)
                py = float(s) if s else None
                if py is not None and abs(round(py * 100)) > 10 ** 14:
                    py = None
            except ApiError:
                py = None
            self.assertEqual(py, j, c)

    # ----- Item 3: finding 76 -----
    def test_signs_that_contradict_the_field(self):
        from moneyapp import loans
        from moneyapp.store import DEPOSIT_NEGATIVE
        self.ready()
        st = self.system.store(1)
        self.assertEqual(self.post({"payment": "-45.67"}), (200, -4567))          # (agrees: a 45.67 withdrawal)
        self.assertEqual(self.post({"payment": "(45.67)"}), (200, -4567))
        self.assertEqual(self.post({"deposit": "-45.67"}), (400, DEPOSIT_NEGATIVE))
        self.assertEqual(self.post({"deposit": "(45.67)"}), (400, DEPOSIT_NEGATIVE))
        self.assertEqual(self.post({"deposit": "45.67"}), (200, 4567))
        with self.assertRaises(ApiError) as e:
            st.save_promo({"name": "TV", "balance": "-100", "end_date": self.day(100), "section_name": "Store"})
        self.assertIn("can't be negative", str(e.exception))
        base = {"apr": "6", "years": "5", "payments_per_year": "12"}
        with self.assertRaises(ApiError) as e:
            loans.calculate(dict(base, price="20000", down="-5000"))
        self.assertEqual(str(e.exception), "A down payment can't be negative.")   # (no longer quietly +5000)
        with self.assertRaises(ApiError) as e:
            loans.calculate(dict(base, price="-20000"))
        self.assertEqual(str(e.exception), "A price can't be negative.")
        self.assertEqual(self.c.status("GET", "/api/loans/calculate?price=20000&down=-5000&apr=6&years=5&payments_per_year=12", env=1), 400)
        groc = st.q1("SELECT id FROM categories WHERE name='Groceries'")["id"]
        with self.assertRaises(ApiError) as e:
            st.set_budget([{"category_id": groc, "amount": "-50", "in_budget": True}])
        self.assertEqual(str(e.exception), "A budget amount can't be negative.")
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "-500", "opening_date": self.day(-30)})
        self.assertEqual(st.account(card)["balance"], -50000)                    # (an opening balance: either sign, as ever)
        js = RegisterFilterTests.app_js(self)
        self.assertIn('[out ? "payment" : "deposit"]: out ? typed : arrived', js)   # (the register sends what was typed)


class DuetPackageFourTests(unittest.TestCase):
    """Duet Package 4 (2026-12-15), imports: QIF split lines kept (finding 68, sharing the move-in's
    reader), duplicates as a pool the file spends (finding 71), CSV headings in four languages and a
    mapping screen (finding 69)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve

    def ready(self):
        self.serve()
        self.st = self.system.store(1)
        self.chk = self.st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "0", "opening_date": "2026-01-01"})

    def entries(self):
        return sorted((t["date"], t["amount"], t["payee"]) for t in self.st.transactions(account_id=self.chk))

    # ----- Item 1: finding 68 -----
    QIF = "!Type:Bank\nD12/01/2026\nT-80.00\nPShop\nLHousehold\nSGroceries\n$-50.00\nSHousehold\n$-30.00\n^\n"

    def test_qif_split_lines(self):
        from moneyapp import fileio
        self.ready()
        rows = fileio.parse_qif(self.QIF)
        self.assertEqual([(s["category"], s["amount"]) for s in rows[0]["splits"]], [("Groceries", -5000), ("Household", -3000)])
        plan = fileio.plan_import(self.st, self.chk, rows)
        self.assertEqual([(s["category"], s["amount"]) for s in plan[0]["splits"]], [("Groceries", -5000), ("Household", -3000)])
        fileio.import_rows(self.st, self.chk, rows)
        ts = self.st.q("SELECT t.amount, t.group_id, c.name FROM transactions t LEFT JOIN categories c ON c.id=t.category_id "
                       "WHERE t.account_id=? ORDER BY t.id", (self.chk,))
        self.assertEqual([(t["name"], t["amount"]) for t in ts], [("Groceries", -5000), ("Household", -3000)])
        self.assertTrue(ts[0]["group_id"] and ts[0]["group_id"] == ts[1]["group_id"])   # (one entry, two splits)
        self.assertEqual(self.st.account(self.chk)["balance"], -8000)

    def test_qif_without_splits_and_malformed_splits(self):
        from moneyapp import fileio
        plain = fileio.parse_qif("!Type:Bank\nD12/01/2026\nT-80.00\nPShop\nLHousehold\n^\n")
        self.assertEqual(plain, [{"date": "2026-12-01", "amount": -8000, "payee": "Shop", "category": "Household"}])
        for bad in ("SGroceries\n$-50.00\nSHousehold\n$-20.00\n",   # (the parts don't add up to the entry)
                    "SGroceries\n$abc\nSHousehold\n$-30.00\n"):     # (a part that can't be read)
            r = fileio.parse_qif(f"!Type:Bank\nD12/01/2026\nT-80.00\nPShop\nLHousehold\n{bad}^\n")
            self.assertEqual((r[0]["amount"], r[0]["category"], "splits" in r[0]), (-8000, "Household", False))

    def test_the_move_in_reads_splits_as_before(self):
        from moneyapp import migrate
        accts, _k, _s = migrate.parse_qif_all(self.QIF.replace("!Type:Bank", "!Type:Bank"), "Checking")
        row = next(iter(accts.values()))["rows"][0]
        self.assertEqual([(s["category"], s["transfer_to"], s["amount"]) for s in row["splits"]],
                         [("Groceries", None, -5000), ("Household", None, -3000)])
        one, _k, _s = migrate.parse_qif_all("!Type:Bank\nD12/01/2026\nT-80.00\nPShop\nSGroceries\n$-80.00\n^\n", "Checking")
        r1 = next(iter(one.values()))["rows"][0]
        self.assertEqual((r1["splits"], r1["category"]), (None, "Groceries"))   # (one part: its category, as ever)

    # ----- Item 2: finding 71 -----
    def test_duplicates_are_a_pool(self):
        from moneyapp import fileio
        line = {"date": "2026-12-01", "amount": -450, "payee": "Cafe"}
        cases = ((0, 2, (2, 0)), (1, 2, (1, 1)), (2, 2, (0, 2)), (1, 3, (2, 1)))
        for in_register, in_file, (added, skipped) in cases:
            self.tearDown(); self.setUp(); self.ready()
            for _ in range(in_register):
                self.st.save_transaction({"account_id": self.chk, "date": "2026-12-01", "amount": "-4.50", "payee": "Cafe"})
            rows = [dict(line) for _ in range(in_file)]
            plan = fileio.plan_import(self.st, self.chk, rows)
            self.assertEqual(sum(p["action"] == "skip" for p in plan), skipped, (in_register, in_file))
            twins = [p.get("twin", False) for p in plan if p["action"] != "skip"]
            self.assertEqual(twins.count(True), max(0, added - (1 if in_register == 0 else 0)) if added else 0, (in_register, in_file))
            got = fileio.import_rows(self.st, self.chk, rows)
            self.assertEqual((got["added"], got["skipped"]), (added, skipped))
            self.assertEqual(len(self.entries()), max(in_register, in_file))
        # The same file twice: the second import adds nothing.
        self.tearDown(); self.setUp(); self.ready()
        rows = [dict(line), dict(line), {"date": "2026-12-02", "amount": -900, "payee": "Shop"}]
        self.assertEqual(fileio.import_rows(self.st, self.chk, rows)["added"], 3)
        again = fileio.import_rows(self.st, self.chk, [dict(r) for r in rows])
        self.assertEqual((again["added"], again["skipped"]), (0, 3))
        # (bank ids are still known by their id)
        ofx = [{"date": "2026-12-03", "amount": -100, "payee": "X", "fitid": "A1"}, {"date": "2026-12-03", "amount": -100, "payee": "X", "fitid": "A2"}]
        self.assertEqual(fileio.import_rows(self.st, self.chk, ofx)["added"], 2)
        self.assertEqual(fileio.import_rows(self.st, self.chk, [dict(r) for r in ofx])["added"], 0)

    # ----- Item 3: finding 69 -----
    def test_headings_in_four_languages(self):
        from moneyapp import fileio
        for text in ("Date;Libellé;Montant\n15/12/2026;Boulangerie;-12,50\n",
                     "Fecha;Fecha valor;Concepto;Importe\n15/12/2026;16/12/2026;Panadería;-12,50\n",
                     "Data;Descrição;Valor\n15/12/2026;Padaria;-12,50\n",
                     "Date opération;Libellé;Débit;Crédit\n15/12/2026;Boulangerie;12,50;\n",
                     "Data;Histórico;Débito;Crédito\n15/12/2026;Padaria;12,50;\n"):
            r = fileio.parse_csv(text)
            self.assertEqual((r[0]["date"], r[0]["amount"]), ("2026-12-15", -1250), text)
            self.assertIn(r[0]["payee"], ("Boulangerie", "Panadería", "Padaria"), text)
        # (English files as before)
        r = fileio.parse_csv("Date,Description,Amount,Memo\n2026-12-15,Bakery,-12.50,bread\n")
        self.assertEqual((r[0]["payee"], r[0]["amount"], r[0]["memo"]), ("Bakery", -1250, "bread"))
        # No alias quietly takes another field's column: one that's part of another field's heading only matches exactly.
        for k, _l, names in fileio.CSV_FIELDS:
            for k2, _l2, names2 in fileio.CSV_FIELDS:
                if k == k2:
                    continue
                for a in names:
                    if a.startswith("="):
                        continue
                    for b in names2:
                        self.assertNotIn(a, b.lstrip("="), f"{k}:{a} inside {k2}:{b}")

    def test_the_mapping_screen_over_the_api(self):
        self.ready()
        text = "Day;What;How much;Ref\n15/12/2026;Bakery;-12,50;x1\n"
        pv = self.c.call("POST", "/api/import", {"account_id": self.chk, "text": text, "filename": "a.csv", "preview": True}, env=1)
        self.assertTrue(pv["needs_mapping"])
        self.assertEqual([f["key"] for f in pv["fields"]], ["date", "amount", "debit", "credit", "payee", "memo", "category", "number",
                                                             "status", "group"])   # (Status and Split group: audit card 7)
        self.assertEqual(pv["headers"], ["Day", "What", "How much", "Ref"])
        both = {"date": 0, "amount": 0}
        self.assertEqual(self.c.status("POST", "/api/import", {"account_id": self.chk, "text": text, "filename": "a.csv", "preview": True,
                                                               "mapping": both}, env=1), 400)   # (one column, two fields: refused)
        m = {"date": 0, "payee": 1, "amount": 2, "memo": 3}
        pv = self.c.call("POST", "/api/import", {"account_id": self.chk, "text": text, "filename": "a.csv", "preview": True, "mapping": m}, env=1)
        self.assertEqual([(p["payee"], p["amount"]) for p in pv["plan"]], [("Bakery", -1250)])
        self.c.call("POST", "/api/import", {"account_id": self.chk, "text": text, "filename": "a.csv", "mapping": m, "remember": True}, env=1)
        # The same headings next time: matched by the remembered mapping; other headings: asked again.
        again = "Day;What;How much;Ref\n16/12/2026;Grocer;-30,00;x2\n"
        pv = self.c.call("POST", "/api/import", {"account_id": self.chk, "text": again, "filename": "b.csv", "preview": True}, env=1)
        self.assertNotIn("needs_mapping", pv)
        self.assertEqual([(p["payee"], p["amount"]) for p in pv["plan"]], [("Grocer", -3000)])
        other = "Day;What;Sum\n16/12/2026;Grocer;-30,00\n"
        pv = self.c.call("POST", "/api/import", {"account_id": self.chk, "text": other, "filename": "c.csv", "preview": True}, env=1)
        self.assertTrue(pv.get("needs_mapping"))
        # (without the screens, a file the headings can't map is refused as before)
        self.assertEqual(self.c.status("POST", "/api/import", {"account_id": self.chk, "text": other, "filename": "c.csv"}, env=1), 400)

    def test_the_mapping_screen_in_a_browser(self):
        _node_and_chrome(self)
        self.ready()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        r = _run_check(self, "import_map_check.js", "alex", "correct-horse", str(self.chk))
        self.assertEqual(r["fields"], ["Date", "Amount", "Debit (money out)", "Credit (money in)", "Payee or description", "Memo", "Category", "Number",
                                       "Status", "Split group", "Dates are written"])   # (audit cards 7 and 1)
        self.assertTrue(r["twiceFlagged"] and r["blocked"])                     # (one column for two fields: flagged, the import waits)
        self.assertEqual(r["review"], ["Bakery"])                               # (sorted out: on to the review)
        self.assertEqual(self.entries(), [("2026-12-15", -1250, "Bakery")])
        self.assertTrue(self.system.store(1).get_setting("csv_mappings"))       # (remembered)


class DialogEnterTests(unittest.TestCase):
    """Finding 59 (Mike's ruling, 2026-12-11): Enter in a dialog does what its primary button does, and a
    dialog never closes from Enter alone (a one-field dialog's form used to submit and close, unsaved)."""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown
    serve = RegisterActionTests.serve

    def test_the_wiring(self):
        js = RegisterFilterTests.app_js(self)
        self.assertIn('q("#dlgForm").onsubmit = e => {\n      e.preventDefault();\n      const p = q("#dlgFoot button.primary");\n'
                      '      if (p && !p.disabled) p.click();', js)

    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        r = _run_check(self, "dialog_enter_check.js", "alex", "correct-horse")
        # New environment: name typed, Enter: created, dialog closed.
        self.assertFalse(r["create"]["open"])
        self.assertIn("Cabin", r["create"]["envs"])
        # Rename environment: Enter saves.
        self.assertFalse(r["rename"]["open"])
        self.assertIn("Lake House", r["rename"]["envs"])
        self.assertNotIn("Cabin", r["rename"]["envs"])
        # An invalid value: the error shows, the dialog stays, nothing made.
        self.assertTrue(r["invalid"]["open"])
        self.assertTrue(r["invalid"]["error"])
        self.assertEqual(len(r["invalid"]["envs"]), len(r["rename"]["envs"]))
        # No primary button: Enter does nothing.
        self.assertEqual(r["noPrimary"], {"open": True, "result": "pending"})
        # Several fields: Enter changes nothing (no action, still open); a click still saves.
        self.assertEqual((r["multi"]["open"], r["multi"]["ran"], r["multi"]["result"]), (True, 0, "pending"))
        self.assertEqual(r["multi"]["afterClick"], {"open": False, "ran": 1})
        # Escape, the ✕ and the unsaved-changes guard as before.
        self.assertFalse(r["escape"]["open"])
        self.assertTrue(r["guard"]["asked"])


def _node_and_chrome(test):
    node = shutil.which("node")
    chrome = os.environ.get("CHROME") or next((p for p in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") if os.path.exists(p)), None)
    if not node or not chrome:
        test.skipTest("node and Chrome are needed for the screen check")
    return node, chrome


def _answering(base, limit=120):
    """The test server answers: asked until it does, so no check starts before it. Only a dead one uses up the limit."""
    end = time.monotonic() + limit
    while True:
        try:
            with urllib.request.urlopen(base + "/healthz", timeout=5) as r:
                r.read()
                return
        except OSError as e:
            if time.monotonic() >= end:
                raise AssertionError(f"The test server at {base} didn't answer in {limit} s: {e}") from e
        time.sleep(0.2)


def _run_check(test, name, *args):
    """A browser check (tests/<name>) against the test's own server, once that answers: what it observed. One that
    fails, or prints nothing that can be read, fails the test with its error and the end of what it wrote to stderr."""
    node, chrome = _node_and_chrome(test)
    _answering(test.c.base)
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), name)
    text = lambda b: (b or b"").decode("utf-8", "replace").strip()
    try:
        out = subprocess.run([node, "--experimental-websocket", script, test.c.base, chrome, *map(str, args)],
                             capture_output=True, timeout=600)
    except subprocess.TimeoutExpired as e:
        test.fail(f"{name} hadn't finished after {e.timeout:.0f} s; its stderr ends: {text(e.stderr)[-2000:] or '(empty)'}")
    said = f"; its stderr ends: {text(out.stderr)[-2000:] or '(empty)'}"
    try:
        r = json.loads(text(out.stdout).splitlines()[-1])
    except (IndexError, ValueError):
        test.fail(f"{name} printed no answer to read (exit {out.returncode}): {text(out.stdout)[-300:] or '(nothing)'}{said}")
    if "error" in r:
        test.fail(f"{name}: {r['error']}{said}")
    return r


class PhoneScrollTests(unittest.TestCase):
    """A phone's toolbar coming back changes only the window's height: the page keeps its place (Mike, 2026-12-26)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve

    def test_a_height_only_resize_keeps_the_place(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.c.call("POST", "/api/sample", {}, env=1)
        r = _run_check(self, "phone_scroll_check.js", "alex", "correct-horse")
        for page in ("home", "bills"):
            with self.subTest(page):
                y = r[page]["y"]
                self.assertGreater(y, 250)   # (well down the page: a jump would show)
                self.assertEqual({k: r[page][k] for k in ("start", "resizes", "shrunk", "grown")},
                                 {"start": y, "resizes": y, "shrunk": y, "grown": y}, r[page])
        # A new width still changes the header's stage, both ways.
        self.assertEqual(r["menu"], {"phone": True, "wide": False, "phoneAgain": True})


class DuetPackageFiveTests(unittest.TestCase):
    """Duet Package 5 (2026-12-15): one row for every due list and a phone-width sweep (finding 61),
    account names unique in an environment (finding 75), spending outside the budget (finding 81),
    the privilege drop for containers only (finding 64), and the CSV columns always viewable
    (the addendum to finding 69)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve

    LONG = "Northern Regional Water Sewer And Environmental Services Authority Quarterly Payment Plan"

    # ----- Item 1: finding 61 -----
    def world(self):
        """The sample world, a very long payee and a seven-figure amount, and an account shared in with its bills."""
        self.serve()
        sysm = self.system
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.c.call("POST", "/api/sample", {}, env=1)
        accts = self.c.call("GET", "/api/accounts", env=1)
        self.chk = next(a["id"] for a in accts if a["type"] == "Checking")
        self.c.call("POST", "/api/bills", {"kind": "bill", "payee": self.LONG, "account_id": self.chk, "amount": "1234567.89",
                                           "frequency": "Monthly", "next_date": self.day(-1)}, env=1)
        self.c.call("POST", "/api/bills", {"kind": "deposit", "payee": "Supercalifragilisticexpialidocious-Holdings-International",
                                           "account_id": self.chk, "amount": "2345678.90", "frequency": "Monthly",
                                           "next_date": self.day(0)}, env=1)
        self.c.call("POST", "/api/transactions", {"account_id": self.chk, "date": self.day(-2), "payee": self.LONG,
                                                  "amount": "-1234567.89"}, env=1)
        self.c.call("POST", "/api/transactions", {"account_id": self.chk, "checkpoint": True, "date": self.day(-1),
                                                  "balance": "-1234567.89", "memo": "From the bank's website, checked twice"}, env=1)
        # (the combined package: a bill paid online and a transfer from an account with a website, both
        # due today; their links point at this test server, never out to the internet)
        self.pay_url = self.c.base + "/pay-lakeside"
        self.c.call("POST", "/api/bills", {"kind": "bill", "payee": "Lakeside Electric", "account_id": self.chk, "amount": "61.25",
                                           "frequency": "Monthly", "next_date": self.day(0), "pay_url": self.pay_url}, env=1)
        self.view_url = self.c.base + "/brookside-online"
        brook = self.c.call("POST", "/api/accounts", {"name": "Brookside Savings", "type": "Savings", "opening_balance": "2500",
                                                      "opening_date": self.day(-60), "details": {"website": self.view_url}}, env=1)["id"]
        self.c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Brookside sweep", "account_id": brook, "to_account_id": self.chk,
                                           "amount": "150", "frequency": "Monthly", "next_date": self.day(0)}, env=1)
        sysm.create_user("ana", "ana-pass-123", display_name="Ana")
        ana_id = sysm.q1("SELECT id FROM users WHERE username='ana'")["id"]
        anas = sysm.create_env(ana_id, "Ana's home")
        joint = sysm.store(anas).save_account({"name": "Ana Joint Checking", "type": "Checking", "opening_balance": "0",
                                               "opening_date": self.day(-60)})
        ana = Client(self.c.base)
        ana.call("POST", "/api/login", {"username": "ana", "password": "ana-pass-123"})
        ana.call("POST", "/api/bills", {"kind": "bill", "payee": self.LONG, "account_id": joint, "amount": "1234567.89",
                                        "frequency": "Monthly", "next_date": self.day(1)}, env=anas)
        self.sid = ana.call("POST", "/api/shares", {"env_id": anas, "account_id": joint, "to_user": "alex", "access": "edit",
                                                    "include_bills": True})["id"]
        self.c.call("POST", f"/api/shares/{self.sid}/approve", {"env_id": 1})

    def test_one_row_for_every_due_list(self):
        js = RegisterFilterTests.app_js(self)
        # Every due list draws its rows with dueRow: no list keeps its own row markup any more.
        for old in ('data-qenter', 'data-senter', 'data-sskip', 'data-sedit', 'data-enterenv', 'class="qdue', 'function billActions',
                    'function sharedBillsSection', 'data-skip=', '<a class="btn small" href="#/bills">'):
            self.assertNotIn(old, js)
        self.assertEqual(js.count("<tr class=\"duerow"), 1)
        for surface in ('dueList(g.items.map((u, i) => dueRow(', 'dueList(dueOwn.map((u, i) => dueRow(',
                        'dueList(dueShared.map((u, i) => dueRow(', 'dueList(dueNow.map((u, i) => dueRow('):
            self.assertIn(surface, js)
        css = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static", "style.css"), encoding="utf-8").read()
        self.assertIn("@container duelist (width < 518px)", css)
        self.assertNotIn(".bill-groups.narrow", css)   # (the narrow form keys off the list's width, once)

    def test_skip_is_in_the_record_dialog(self):
        js = RegisterFilterTests.app_js(self)
        # The four record dialogs a row's button opens offer it (a reminder's Mark paid is one); nothing else does.
        self.assertEqual(js.count("...skipButton(occ)"), 4)
        self.assertIn('label: "Skip this occurrence"', js)
        self.assertIn('u = { ...u, _skip: !!u.first };', js)
        # The request is the one Skip made: the item moves to its next date.
        self.serve()
        chk = self.c.call("POST", "/api/accounts", {"name": "Checking", "type": "Checking", "opening_balance": "0",
                                                    "opening_date": self.day(-30)}, env=1)["id"]
        bid = self.c.call("POST", "/api/bills", {"kind": "bill", "payee": "Power", "account_id": chk, "amount": "80",
                                                 "frequency": "Monthly", "next_date": self.day(0)}, env=1)["id"]
        self.c.call("POST", f"/api/bills/{bid}/skip", {}, env=1)
        nxt = next(b for b in self.c.call("GET", "/api/bills", env=1)["bills"] if b["id"] == bid)["next_date"]
        self.assertGreater(nxt, self.day(0))

    def test_the_phone_width_sweep(self):
        _node_and_chrome(self)
        self.world()
        r = _run_check(self, "phone_sweep_check.js", "alex", "correct-horse", self.chk, self.sid)
        if os.environ.get("SWEEP_PRINT"):   # (the surface-by-surface results, for a report)
            print(json.dumps({w: {n: [v["sw"], v["w"], v["ok"]] for n, v in p.items()} for w, p in r["sweep"].items()}, indent=1))
            print(json.dumps({k: r[k] for k in ("desktop", "skinny", "skipOnRows")}))
        bad ={f"{w} {name}": (v["sw"], v["w"], v["culprits"]) for w, pages in r["sweep"].items() for name, v in pages.items() if not v["ok"]}
        self.assertEqual(bad, {})
        self.assertEqual(sorted(r["sweep"]), ["360", "390"])
        self.assertEqual(len(r["sweep"]["390"]), 15)
        for w in ("390", "360"):
            cps = r["sweep"][w]["Register"]["checkpoint"]   # (a balance checkpoint row on the register)
            self.assertTrue(cps and all(c["fits"] and c["bars"] and c["label"] for c in cps), (w, cps))
            home = r["sweep"][w]["Home"]["due"]
            self.assertEqual(len(home), 2)   # (its own items and the Shared accounts block)
            self.assertTrue(all(d["fits"] and d["amounts"] and d["enters"] and d["rows"] for d in home), home)
            for page in ("Bills: Coming up", "Quick Add"):
                self.assertTrue(all(d["fits"] and d["amounts"] and d["enters"] for d in r["sweep"][w][page]["due"]), (w, page))
        # A wide screen: Home in columns, the due card inside its column, nothing sideways.
        self.assertGreater(r["desktop"]["columns"], 1)
        self.assertTrue(r["desktop"]["ok"] and r["desktop"]["card"]["inColumn"], r["desktop"])
        self.assertTrue(all(d["fits"] for d in r["desktop"]["due"]))
        self.assertTrue(r["skinny"]["ok"] and all(d["fits"] and d["enters"] for d in r["skinny"]["due"]), r["skinny"])
        self.assertEqual(r["skipOnRows"], 0)
        CombinedLookingAheadDialogTests.check_sweep(self, r, self.pay_url, self.view_url)

    # ----- Item 2: finding 75 -----
    def new(self, name, env=1, status=False, **k):
        body = dict({"name": name, "type": "Checking", "opening_balance": "0", "opening_date": self.day(-30)}, **k)
        if status:
            return self.c.status("POST", "/api/accounts", body, env=env)
        return self.c.call("POST", "/api/accounts", body, env=env)["id"]

    def refusal(self, method, path, body, env=1):
        try:
            self.c.call(method, path, body, env=env)
        except urllib.error.HTTPError as e:
            return json.loads(e.read())["error"]
        self.fail("not refused")

    def test_two_accounts_never_share_a_name(self):
        self.serve()
        chase = self.new("Chase Checking")
        for twin in ("Chase Checking", "chase checking", "  CHASE CHECKING  "):
            self.assertEqual(self.new(twin, status=True), 400, twin)
        msg = self.refusal("POST", "/api/accounts", {"name": "Chase Checking ", "type": "Checking", "opening_balance": "0"})
        self.assertIn('"Chase Checking - 1234"', msg)
        self.assertNotIn("closed", msg)
        # Another environment is another file: the same name is fine there.
        home = self.system.create_env(self.system.q1("SELECT id FROM users WHERE username='alex'")["id"], "Household")
        self.assertTrue(self.new("Chase Checking", env=home))
        # Renaming onto a name that's taken is refused; a name of its own is fine; saving it unrenamed is fine.
        sav = self.new("Chase Savings")
        acc = lambda aid: self.c.call("GET", f"/api/accounts", env=1)
        body = {"name": "chase checking", "type": "Savings", "opening_balance": "0", "opening_date": self.day(-30)}
        self.assertEqual(self.c.status("PUT", f"/api/accounts/{sav}", body, env=1), 400)
        self.c.call("PUT", f"/api/accounts/{sav}", dict(body, name="Chase Savings - 9876"), env=1)
        self.c.call("PUT", f"/api/accounts/{chase}", {"name": "Chase Checking", "type": "Checking", "opening_balance": "0",
                                                       "opening_date": self.day(-30), "notes": "main account"}, env=1)
        self.assertEqual(sorted(a["name"] for a in acc(1)), ["Chase Checking", "Chase Savings - 9876"])

    def test_a_closed_account_keeps_its_name_and_a_deleted_one_frees_it(self):
        self.serve()
        old = self.new("Wells Checking")
        self.c.call("PUT", f"/api/accounts/{old}", {"name": "Wells Checking", "type": "Checking", "opening_balance": "0",
                                                     "opening_date": self.day(-30), "closed": True}, env=1)
        msg = self.refusal("POST", "/api/accounts", {"name": "wells checking", "type": "Checking", "opening_balance": "0"})
        self.assertIn("A closed account here is already named", msg)
        self.assertIn('"wells checking - 1234"', msg)
        # Deleted: the name is free at once (its transfers keep saying "(deleted)").
        self.c.call("DELETE", f"/api/accounts/{old}", env=1)
        again = self.new("Wells Checking")
        self.assertTrue(again)

    def test_reopening_a_duplicate_from_before_runs_the_same_check(self):
        """Two accounts sharing a name from before this rule: left as they are (never renamed), each can
        still be saved; reopening the closed one while the other holds the name is refused."""
        self.serve()
        st = self.system.store(1)
        a = self.new("Joint")
        b = self.new("Joint - old")
        st.db.execute("UPDATE accounts SET name='Joint', closed=1 WHERE id=?", (b,))   # (as an older version allowed)
        st.db.commit()
        keep = {"name": "Joint", "type": "Checking", "opening_balance": "0", "opening_date": self.day(-30)}
        self.c.call("PUT", f"/api/accounts/{a}", dict(keep, notes="still fine"), env=1)          # (unchanged name: saved)
        self.c.call("PUT", f"/api/accounts/{b}", dict(keep, notes="still closed", closed=True), env=1)
        self.assertEqual(self.c.status("PUT", f"/api/accounts/{b}", keep, env=1), 400)        # (reopened: refused)
        self.assertEqual(st.q1("SELECT closed FROM accounts WHERE id=?", (b,))["closed"], 1)
        self.c.call("PUT", f"/api/accounts/{b}", dict(keep, name="Joint - 4321"), env=1)      # (with a name of its own: reopened)
        self.assertEqual(sorted((r["name"], r["closed"]) for r in st.q("SELECT name, closed FROM accounts")),
                         [("Joint", 0), ("Joint - 4321", 0)])
        # Account deletion has no undo (History undoes entries and scheduled items); a move from another
        # environment keeps its own numbering rule, now comparing names the same way.
        from moneyapp import history
        self.assertEqual(history.UNDOABLE, {"transaction": "transactions", "bill": "bills"})

    def test_a_loan_and_its_new_asset_need_names_of_their_own(self):
        self.serve()
        st = self.system.store(1)
        with self.assertRaises(Exception):
            st.save_with_asset({"name": "House", "opening_balance": "300000", "opening_date": self.day(-30)},
                               lambda asset_id: st.save_account({"name": "house", "type": "Line of Credit", "opening_balance": "0"}),
                               "house")
        self.assertEqual(st.q("SELECT name FROM accounts"), [])   # (nothing written)

    # ----- Item 3: finding 81 -----
    def budget_world(self):
        self.serve()
        st = self.system.store(1)
        self.chk = self.new("Checking")
        self.card = self.new("Visa", type="Credit Card")
        cid = lambda n: next(c["id"] for c in st.categories() if c["full_name"] == n)
        self.groc, self.house = cid("Groceries"), cid("Household")
        self.c.call("PUT", "/api/budget", {"items": [{"category_id": self.groc, "amount": "100"}]}, env=1)
        self.month = self.day(0)[:7]
        first = self.month + "-01"
        for acc, cat, amt in ((self.chk, self.groc, "-80"), (self.chk, self.house, "-20"), (self.card, self.house, "-10")):
            self.c.call("POST", "/api/transactions", {"account_id": acc, "date": first, "payee": "Shop", "amount": amt,
                                                      "category_id": cat}, env=1)
        return st

    def test_spending_outside_the_budget_is_said(self):
        self.budget_world()
        b = self.c.call("GET", f"/api/budget?month={self.month}", env=1)
        self.assertEqual(b["expense_actual"], 8000)                       # (the budgeted figures as before)
        self.assertEqual([(r["name"], r["actual"]) for r in b["rows"] if r["kind"] == "expense" and r["actual"]], [("Groceries", 8000)])
        nib = b["not_in_budget"]
        self.assertEqual(nib["amount"], 3000)                              # (Not in the budget: $30)
        self.assertEqual([(g["name"], g["amount"], [(a["name"], a["amount"], a["account_id"]) for a in g["accounts"]])
                          for g in nib["categories"]],
                         [("Household", 3000, [("Checking", 2000, self.chk), ("Visa", 1000, self.card)])])
        # Nothing was put into the budget by saying so.
        self.assertFalse(next(c for c in self.system.store(1).categories() if c["id"] == self.house)["in_budget"])
        # A month with none: no line (the screen shows nothing when the amount is 0).
        nxt = self.c.call("GET", "/api/budget?month=2099-01", env=1)["not_in_budget"]
        self.assertEqual(nxt, {"amount": 0, "categories": []})
        # Household put into the budget mid-month: its spending moves out of the disclosure onto its line.
        self.c.call("PUT", "/api/budget", {"items": [{"category_id": self.house, "amount": "0", "in_budget": True}]}, env=1)
        b = self.c.call("GET", f"/api/budget?month={self.month}", env=1)
        self.assertEqual(b["not_in_budget"]["amount"], 0)
        self.assertEqual(b["expense_actual"], 11000)
        js = RegisterFilterTests.app_js(self)
        self.assertIn("if (!n || !n.amount) return \"\";", js)
        self.assertIn('REG_FILTERS[id] = { date: { month: String(+b.month.slice(5, 7)), year: b.month.slice(0, 4) } };', js)

    def test_spending_outside_the_budget_across_environments(self):
        self.budget_world()
        me = self.system.q1("SELECT id FROM users WHERE username='alex'")["id"]
        home = self.system.create_env(me, "Household")
        hchk = self.new("Joint", env=home)
        house2 = next(c["id"] for c in self.system.store(home).categories() if c["full_name"] == "Household")
        self.c.call("POST", "/api/transactions", {"account_id": hchk, "date": self.month + "-02", "payee": "Shop", "amount": "-5",
                                                  "category_id": house2}, env=home)
        b = self.c.call("GET", f"/api/budget?month={self.month}&scope=all&envs=1,{home}", env=1)
        if not b.get("combined"):
            self.skipTest("no all-environments budget with this query")
        g = b["not_in_budget"]["categories"][0]
        self.assertEqual((g["name"], g["amount"]), ("Household", 3500))
        self.assertEqual(sorted((a["name"], a["env_id"]) for a in g["accounts"]), [("Checking", 1), ("Joint", home), ("Visa", 1)])

    # ----- Item 4: finding 64 -----
    def root_start(self, container=False, env=None):
        """drop_privileges as a root start would run it, with nothing really changed: what it would
        hand over (chown) and become (setuid/setgid)."""
        import main
        from unittest import mock
        data = os.path.join(self.dir, "data")
        os.makedirs(data, exist_ok=True)
        open(os.path.join(data, "money.db"), "w").close()
        calls = {"chown": [], "setuid": [], "setgid": []}
        keep = {k: os.environ.get(k) for k in ("PUID", "PGID", "MONEYTHISTLE_INSTALL", "UMASK")}
        try:
            for k in keep:
                os.environ.pop(k, None)
            os.environ.update(env or {})
            with mock.patch.object(os, "geteuid", create=True, return_value=0), \
                    mock.patch.object(main, "in_container", return_value=container), \
                    mock.patch.object(os, "chown", create=True, side_effect=lambda p, u, g: calls["chown"].append((u, g))), \
                    mock.patch.object(os, "setgroups", create=True), \
                    mock.patch.object(os, "setgid", create=True, side_effect=lambda g: calls["setgid"].append(g)), \
                    mock.patch.object(os, "setuid", create=True, side_effect=lambda u: calls["setuid"].append(u)), \
                    mock.patch.object(os, "umask"):
                main.drop_privileges([data])
        finally:
            for k, v in keep.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            os.environ.pop("HOME", None) if os.environ.get("HOME") == "/tmp" else None
        return calls

    def test_the_privilege_drop_is_for_containers(self):
        home = os.environ.get("HOME")
        try:
            # Plain Linux, started as root, no container markers, no PUID: stays root, data untouched.
            self.assertEqual(self.root_start(), {"chown": [], "setuid": [], "setgid": []})
            # In a container: dropped as before (Unraid's nobody:users by default).
            c = self.root_start(container=True)
            self.assertEqual((c["setuid"], c["setgid"], set(c["chown"])), ([99], [100], {(99, 100)}))
            # PUID set explicitly (outside a container too): dropped to that uid.
            c = self.root_start(env={"PUID": "1000", "PGID": "1000"})
            self.assertEqual((c["setuid"], c["setgid"], set(c["chown"])), ([1000], [1000], {(1000, 1000)}))
        finally:
            if home is not None:
                os.environ["HOME"] = home

    # ----- Item 5: the addendum to finding 69 -----
    CSV = "Date,Description,Amount,Notes\n2026-12-01,Bakery,-12.50,bread\n2026-12-02,Grocer,-30.00,food\n"

    def preview(self, text=None, filename="b.csv", **k):
        return self.c.call("POST", "/api/import", dict({"account_id": self.chk, "text": text or self.CSV, "filename": filename,
                                                        "preview": True}, **k), env=1)

    def test_the_columns_of_any_csv_can_be_checked(self):
        self.serve()
        self.chk = self.new("Checking")
        # Matched from the headings: the review says which column is which.
        pv = self.preview()
        cols = pv["csv"]
        self.assertEqual(cols["headers"], ["Date", "Description", "Amount", "Notes"])
        self.assertEqual({k: v for k, v in cols["mapping"].items() if v is not None}, {"date": 0, "payee": 1, "amount": 2, "memo": 3})
        self.assertFalse(cols["remembered"])
        self.assertEqual([f["key"] for f in cols["fields"]][:2], ["date", "amount"])
        self.assertEqual([p["payee"] for p in pv["plan"]], ["Bakery", "Grocer"])
        # Changed on the columns screen: Notes as the payee; the preview follows, nothing saved yet.
        m = dict(cols["mapping"], payee=3, memo=None)
        self.assertEqual([p["payee"] for p in self.preview(mapping=m)["plan"]], ["bread", "food"])
        self.assertEqual(self.system.store(1).q1("SELECT COUNT(*) n FROM transactions")["n"], 0)
        # The same rules as the screen for headings that can't say: one column for two fields is refused.
        self.assertEqual(self.c.status("POST", "/api/import", {"account_id": self.chk, "text": self.CSV, "filename": "b.csv",
                                                               "preview": True, "mapping": dict(m, memo=3)}, env=1), 400)
        # Remembered (imported with "Remember these columns"): the next file with these headings uses them, and says so.
        self.c.call("POST", "/api/import", {"account_id": self.chk, "text": self.CSV, "filename": "b.csv", "mapping": m,
                                            "remember": True}, env=1)
        pv = self.preview()
        self.assertTrue(pv["csv"]["remembered"])
        self.assertEqual(pv["csv"]["mapping"]["payee"], 3)
        # OFX and QIF are as they were: no columns to check.
        qif = "!Type:Bank\nD12/03/2026\nT-5.00\nPCoffee\n^\n"
        self.assertNotIn("csv", self.preview(qif, "b.qif"))
        ofx = ("OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203"
               "<TRNAMT>-5.00<FITID>1<NAME>Coffee</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>")
        self.assertNotIn("csv", self.preview(ofx, "b.ofx"))
        js = RegisterFilterTests.app_js(self)
        self.assertIn('importMapping(acc, filename, text, cols,', js)   # (the same screen, not a second one)
        self.assertEqual(js.count("function importMapping("), 1)

    def test_the_package_five_screens(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.chk = self.new("Checking")
        self.c.call("POST", "/api/bills", {"kind": "bill", "payee": "Power", "account_id": self.chk, "amount": "80",
                                           "frequency": "Monthly", "next_date": self.day(0)}, env=1)
        st = self.system.store(1)
        house = next(c["id"] for c in st.categories() if c["full_name"] == "Household")
        month = self.day(0)[:7]
        self.c.call("POST", "/api/transactions", {"account_id": self.chk, "date": month + "-01", "payee": "Shop", "amount": "-20",
                                                  "category_id": house}, env=1)
        r = _run_check(self, "pkg5_screens_check.js", "alex", "correct-horse", self.chk, month)
        # Finding 61: no Skip on the rows; the record dialog has it beside Record and Cancel, and it skips.
        self.assertEqual(r["rowSkips"], 0)
        self.assertIn("Skip this occurrence", r["recordButtons"])
        self.assertIn("Cancel", r["recordButtons"])
        self.assertFalse(r["afterSkip"]["open"])
        self.assertIn("Skipped", r["afterSkip"]["toast"])
        self.assertTrue(r["editorTitle"])
        # Finding 75: the greyed example, gone once typing starts.
        self.assertEqual(r["placeholder"], {"text": "State Bank Checking - 1234", "shown": True})
        self.assertFalse(r["placeholderTyping"])
        # Finding 81: the line, its breakdown, and the register for that month.
        self.assertTrue(r["nib"]["line"].startswith("Not in the budget:"), r["nib"])
        self.assertEqual(r["nib"]["cats"], ["Household"])
        self.assertEqual(len(r["nib"]["accounts"]), 1)
        self.assertEqual(r["register"]["hash"], f"#/accounts/{self.chk}")
        self.assertEqual(json.loads(r["register"]["filter"]), {"month": str(int(month[5:])), "year": month[:4]})
        # The addendum to finding 69.
        self.assertTrue(r["hasColumnsButton"])
        self.assertTrue(r["mapTitle"].startswith("Choose the columns"))
        self.assertEqual({k: v for k, v in r["autoMapping"].items() if v != ""}, {"date": "0", "payee": "1", "amount": "2", "memo": "3"})
        self.assertTrue(r["afterCancel"]["title"].startswith("Review import"))
        self.assertEqual(r["afterCancel"]["payees"], r["reviewBefore"])
        self.assertEqual(r["afterCancel"]["kept"], "skip")
        self.assertTrue(r["twice"]["flagged"])
        self.assertTrue(r["twice"]["stillOpen"].startswith("Choose the columns"))
        self.assertTrue(r["reviewAfter"]["title"].startswith("Review import"))
        self.assertEqual(r["reviewAfter"]["payees"], ["bread", "food"])
        self.assertEqual(r["reviewAfter"]["note"], "Columns as you chose them")


def _blocklist_tool():
    import importlib.util
    spec = importlib.util.spec_from_file_location("blocklist_tool", os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "tools", "blocklist.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class PasswordPolicyTests(unittest.TestCase):
    """Duet Package 6 (finding 87, Mike's rulings): 12 characters and not on the bundled list of common
    passwords, through one check for every new password; the list ships with the app (no network at
    any point) and says where it came from; the release stops on a stale list unless refreshed or
    overridden with a reason."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve
    GOOD = "lantern-orchard-47"

    def refused(self, client, method, path, body):
        try:
            client.call(method, path, body, env=1)
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())["error"]
        self.fail(f"{path} accepted {body}")

    def test_the_rule_on_creating_a_person(self):
        from moneyapp import passwords
        # The very first person (setup), and one an administrator adds.
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        anon = Client(MoneyTests._serve(self)[1])
        for pw, why in (("password", passwords.TOO_SHORT), ("passwordpassword", passwords.TOO_COMMON),
                        ("PasswordPassword", passwords.TOO_COMMON), ("tulip-vase7", passwords.TOO_SHORT)):
            self.assertEqual(self.refused(anon, "POST", "/api/setup", {"username": "alex", "password": pw}), (400, why), pw)
        self.assertEqual(len("tulip-vase7"), 11)
        self.assertFalse(self.system.has_users())
        anon.call("POST", "/api/setup", {"username": "alex", "password": self.GOOD})
        for pw, why in (("password", passwords.TOO_SHORT), ("passwordpassword", passwords.TOO_COMMON),
                        ("iloveyou1234", passwords.TOO_COMMON), ("tulip-vase7", passwords.TOO_SHORT)):
            self.assertEqual(self.refused(anon, "POST", "/api/users", {"username": "kim", "password": pw}), (400, why), pw)
        anon.call("POST", "/api/users", {"username": "kim", "password": "tulip-vase-77"})   # (12+ and uncommon)
        Client(anon.base).call("POST", "/api/login", {"username": "kim", "password": "tulip-vase-77"})
        # No composition rules: twelve lower-case letters are enough when they aren't common.
        self.system.create_user("lee", "quietmeadows")

    def test_the_rule_on_changing_a_password(self):
        from moneyapp import passwords
        self.serve()
        me = {"current_password": "correct-horse"}
        for pw, why in (("password", passwords.TOO_SHORT), ("passwordpassword", passwords.TOO_COMMON),
                        ("tulip-vase7", passwords.TOO_SHORT)):
            self.assertEqual(self.refused(self.c, "PUT", "/api/me", dict(me, password=pw)), (400, why), pw)
        self.c.call("PUT", "/api/me", dict(me, password=self.GOOD), env=1)
        Client(self.c.base).call("POST", "/api/login", {"username": "alex", "password": self.GOOD})
        # An administrator setting someone's, a reset link, and the command line all go through the same check.
        kim = self.system.create_user("kim", "tulip-vase-77")
        self.assertEqual(self.refused(self.c, "PUT", f"/api/users/{kim}", {"password": "passwordpassword"})[1], passwords.TOO_COMMON)
        with self.assertRaises(ApiError) as e:
            self.system.set_password(kim, "password")
        self.assertEqual(str(e.exception), passwords.TOO_SHORT)
        js_src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "system.py"), encoding="utf-8").read()
        self.assertEqual(js_src.count("check_new_password(password, self.password_rules())"), 2)   # (creating and setting: one shared check)
        self.assertNotIn("< 8", js_src)

    def welcome_ready(self):
        """Alex signed in as the administrator, with email set up; returns the emails sent."""
        app, sent = self.serve(), []
        app.notifier.mail_server = lambda: {"host": "smtp.example.com"}
        app.notifier.mail_to = lambda to, title, body: sent.append((to, title, body))
        return sent

    def placeholders(self, *first):
        """Starting passwords as made (24 random bytes), these ones first; other tokens (sign-ins, links) untouched."""
        from unittest import mock
        real, queue, made = secrets.token_urlsafe, list(first), []

        def fake(n=None):
            if n != 24:
                return real(n)
            made.append(queue.pop(0) if queue else real(n))
            return made[-1]
        p = mock.patch("moneyapp.passwords.secrets.token_urlsafe", fake)
        p.start()
        self.addCleanup(p.stop)
        return made

    def add_sam(self):
        return self.c.call("POST", "/api/users", {"username": "sam", "display_name": "Sam", "email": "sam@example.com", "welcome": True})

    def test_a_welcome_placeholder_that_breaks_a_rule_is_replaced_unseen(self):
        from moneyapp import passwords
        sent = self.welcome_ready()
        bad, good = "Kx7-mQ2_vT1234pLw9Zr-hB5nYc8Jd3G", "Kx7-mQ2_vT9wRpLw6Zr-hB5nYc8Jd3Gs"
        with self.assertRaises(ApiError) as e:
            passwords.check_new_password(bad)
        self.assertEqual(str(e.exception), passwords.KEYBOARD)
        passwords.check_new_password(good)
        made = self.placeholders(bad, good)
        r = self.add_sam()
        self.assertEqual(made, [bad, good])   # (the first thrown away, the second used)
        self.assertEqual(r["welcome_sent_to"], "sam@example.com")
        self.assertEqual(len(sent), 1)
        for pw in made:                       # (neither is told to anyone)
            self.assertNotIn(pw, json.dumps(r))
            self.assertNotIn(pw, "".join(sent[0]))
        anon = Client(self.c.base)
        self.assertEqual(anon.status("POST", "/api/login", {"username": "sam", "password": bad}), 401)
        stored = self.system.q1("SELECT pw_hash FROM users WHERE username='sam'")["pw_hash"]
        self.assertFalse(check_password(bad, stored))
        self.assertTrue(check_password(good, stored))
        # One an administrator types is checked once and refused, as ever: never replaced.
        self.assertEqual(self.refused(self.c, "POST", "/api/users", {"username": "kim", "email": "kim@example.com", "welcome": True,
                                                                      "password": bad}), (400, passwords.KEYBOARD))
        self.assertEqual((len(made), len(sent)), (2, 1))

    def test_a_welcome_placeholder_follows_this_installations_rules(self):
        from moneyapp import passwords
        sent = self.welcome_ready()
        # Every option on, and the longest minimum there is: longer than one random piece (32 characters).
        rules = self.system.set_password_rules({"min_length": passwords.MIN_CEILING, "symbol": True, "number": True, "upper": True, "lower": True})
        self.placeholders()
        self.assertEqual(self.add_sam()["welcome_sent_to"], "sam@example.com")
        self.assertEqual(len(sent), 1)
        for _ in range(50):
            passwords.check_new_password(passwords.placeholder_password(rules), rules)
        # A candidate fine by the defaults but not here (no number) is thrown away too.
        plain, good = "Kx-mQ_vTwRpLwZr-hBnYcJdGsHtKvNbQ", "Kx7-mQ2_vT9wRpLw6Zr-hB5nYc8Jd3Gs"
        passwords.check_new_password(plain)
        rules = self.system.set_password_rules({"min_length": 20})
        self.placeholders(plain, good)
        self.assertEqual(passwords.placeholder_password(rules), good)
        self.assertEqual(len(passwords.placeholder_password(dict(passwords.DEFAULT_RULES))), 32)   # (its strength as before)

    def test_a_missing_list_stops_the_placeholder_too(self):
        from unittest import mock
        from moneyapp import passwords
        with mock.patch.object(passwords, "_common", None), mock.patch.object(passwords, "read_list", side_effect=OSError):
            with self.assertRaises(ApiError) as e:   # (said at once, not tried for ever)
                passwords.placeholder_password(dict(passwords.DEFAULT_RULES))
        self.assertEqual(e.exception.status, 500)

    def test_a_password_from_before_the_rule_still_signs_in(self):
        from moneyapp import passwords
        from moneyapp.system import hash_password
        self.serve()
        # Set under the old rule (8 characters, no list): kept, never checked at sign-in.
        kim = self.system.create_user("kim", "tulip-vase-77")
        self.system.exec("UPDATE users SET pw_hash=? WHERE id=?", (hash_password("password"), kim))
        k = Client(self.c.base)
        k.call("POST", "/api/login", {"username": "kim", "password": "password"})
        self.assertEqual(k.call("GET", "/api/me")["user"]["username"], "kim")
        # Held to the rule when it's next changed.
        self.assertEqual(self.refused(k, "PUT", "/api/me", {"current_password": "password", "password": "password1"})[1],
                         passwords.TOO_SHORT)
        k.call("PUT", "/api/me", {"current_password": "password", "password": self.GOOD}, env=1)
        Client(self.c.base).call("POST", "/api/login", {"username": "kim", "password": self.GOOD})

    def test_the_list_is_checked_with_no_network(self):
        import socket
        from unittest import mock
        from moneyapp import passwords
        src = open(passwords.__file__, encoding="utf-8").read()
        for net in ("import socket", "urllib", "http.client", "requests"):
            self.assertNotIn(net, src)
        def no_network(*a, **k):
            raise OSError("the network is off")
        with mock.patch.object(socket, "socket", side_effect=no_network), \
                mock.patch.object(socket, "create_connection", side_effect=no_network), \
                mock.patch.object(socket, "getaddrinfo", side_effect=no_network), \
                mock.patch.object(passwords, "_common", None):   # (read from disk again, with the network off)
            self.assertTrue(passwords.is_common("PasswordPassword"))
            with self.assertRaises(ApiError) as e:
                self.system.create_user("kim", "passwordpassword")
            self.assertEqual(str(e.exception), passwords.TOO_COMMON)
            self.assertTrue(self.system.create_user("kim", "tulip-vase-77"))

    def test_the_bundled_list_says_where_it_came_from(self):
        from moneyapp import passwords
        header, entries = passwords.read_list()
        for key in ("source-name", "source-url", "source-version", "source-file-sha256", "retrieved", "entries", "sha256"):
            self.assertTrue(header.get(key), key)
        self.assertEqual(int(header["entries"]), len(entries))
        self.assertEqual(header["sha256"], hashlib.sha256("".join(e + "\n" for e in entries).encode("utf-8")).hexdigest())
        self.assertIn(header["source-version"], header["source-url"])
        self.assertRegex(header["retrieved"], r"^\d{4}-\d\d-\d\d$")
        self.assertTrue(10000 <= len(entries) <= 100000)
        self.assertEqual(entries, passwords.normalise(entries))
        self.assertEqual(_blocklist_tool().verify(), [])
        # It ships: the Windows setup and the container image both copy moneyapp/ whole.
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        self.assertIn("COPY moneyapp ./moneyapp", open(os.path.join(here, "Dockerfile"), encoding="utf-8").read())
        self.assertIn('shutil.copytree(os.path.join(HERE, "moneyapp")', open(os.path.join(here, "tools", "build_windows.py"), encoding="utf-8").read())

    def test_the_release_check(self):
        from moneyapp import passwords
        tool = _blocklist_tool()
        d = tempfile.mkdtemp()
        try:
            upstream = os.path.join(d, "upstream.txt")
            with open(upstream, "w", encoding="utf-8") as f:
                f.write("123456\nPassword\npassword\n\nqwerty \nletmein\n")
            mine = os.path.join(d, "list.txt")
            tool.refresh(mine, commit="abc123", upstream_file=upstream, today="2026-12-15", out=lambda *_: None)
            self.assertEqual(tool.verify(mine), [])
            self.assertEqual(passwords.read_list(mine)[1], ["123456", "letmein", "password", "qwerty"])
            note, over = os.path.join(d, "note.md"), os.path.join(d, "override.json")
            said = []
            # Identical (normalised, so case, blanks and order don't count): passes silently.
            with open(upstream, "w", encoding="utf-8") as f:
                f.write("letmein\nQWERTY\n123456\npassword\n")
            self.assertEqual(tool.check(mine, upstream, over, said.append, note), 0)
            self.assertEqual(said, [])
            # Stale: stops, with the size of the change.
            with open(upstream, "w", encoding="utf-8") as f:
                f.write("letmein\nqwerty\n123456\npassword\ndragon\nmonkey\n")
            self.assertEqual(tool.check(mine, upstream, over, said.append, note), 1)
            text = "\n".join(said)
            self.assertIn("Bundled list: 4 entries. Source's latest: 6 entries.", text)
            self.assertIn("In the source but not bundled: 2. Bundled but no longer in the source: 0.", text)
            self.assertIn("First added: dragon, monkey", text)
            self.assertFalse(os.path.exists(note))
            # An override recorded for exactly this difference, with a reason: proceeds, and says why.
            h = passwords.entries_hash(["123456", "dragon", "letmein", "monkey", "password", "qwerty"])
            with open(over, "w", encoding="utf-8") as f:
                json.dump({"upstream_sha256": "0" * 64, "reason": "an older override"}, f)
            self.assertEqual(tool.check(mine, upstream, over, said.append, note), 1)   # (another difference's: no)
            with open(over, "w", encoding="utf-8") as f:
                json.dump({"upstream_sha256": h, "reason": ""}, f)
            self.assertEqual(tool.check(mine, upstream, over, said.append, note), 1)   # (no reason: no)
            with open(over, "w", encoding="utf-8") as f:
                json.dump({"upstream_sha256": h, "reason": "source changed the day of the release"}, f)
            self.assertEqual(tool.check(mine, upstream, over, said.append, note), 0)
            self.assertIn("source changed the day of the release", open(note, encoding="utf-8").read())
            # Refreshed and checked again: passes; its header says the new version.
            self.assertTrue(tool.refresh(mine, commit="def456", upstream_file=upstream, out=lambda *_: None))
            self.assertEqual(tool.check(mine, upstream, None, said.append, note), 0)
            self.assertEqual(passwords.read_list(mine)[0]["source-version"], "def456")
            self.assertFalse(tool.refresh(mine, commit="ghi789", upstream_file=upstream, out=lambda *_: None))   # (unchanged: not rewritten)
            # A damaged file never passes.
            with open(mine, "a", encoding="utf-8") as f:
                f.write("extra\n")
            self.assertEqual(tool.check(mine, upstream, None, said.append, note), 1)
        finally:
            shutil.rmtree(d, ignore_errors=True)
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "workflows")
        rel = open(os.path.join(here, "release.yml"), encoding="utf-8").read()
        self.assertIn("python tools/blocklist.py check", rel)
        self.assertEqual(rel.count("needs: blocklist"), 2)   # (neither the setup nor the image without it)
        ref = open(os.path.join(here, "blocklist-refresh.yml"), encoding="utf-8").read()
        self.assertIn("schedule:", ref)
        self.assertIn("python tools/blocklist.py refresh", ref)
        self.assertIn("gh pr create", ref)

    def test_sign_in_throttling_is_unchanged(self):
        from moneyapp import system as sysmod
        self.assertEqual((sysmod.LOGIN_TRIES, sysmod.LOGIN_WINDOW), (10, 600))   # (as in 1.0.31)
        self.system.create_user("alex", "correct-horse")
        for _ in range(sysmod.LOGIN_TRIES):
            with self.assertRaises(ApiError) as e:
                self.system.login("alex", "wrong", addr="10.0.0.7")
            self.assertEqual(e.exception.status, 401)
        with self.assertRaises(ApiError) as e:
            self.system.login("alex", "correct-horse", addr="10.0.0.7")
        self.assertEqual(e.exception.status, 429)



class BalanceCheckpointTests(unittest.TestCase):
    """Balance checkpoints (Mike's design, 2026-12-21): a register entry stating the balance the bank
    shows, on checking, savings and cash accounts; every balance walks from the latest one."""
    setUp, tearDown, day, cat, acct = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                       OvernightFixTests.cat, OvernightFixTests.acct)
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def add(self, acc, payee, amount, n=-5, **k):
        return self.st.save_transaction(dict({"account_id": acc, "date": self.day(n), "payee": payee, "amount": amount}, **k))

    def cp(self, acc, balance, n=0, memo=""):
        return self.st.save_transaction({"account_id": acc, "checkpoint": True, "date": self.day(n), "balance": balance,
                                         "memo": memo})

    def reg(self, acc):
        """The register oldest first: (id, running balance)."""
        return [(r["id"], r["running_balance"]) for r in reversed(self.st.transactions(account_id=acc))]

    def bal_at(self, acc, tid):
        return dict(self.reg(acc))[tid]

    def world(self):
        st = self.st
        chk = self.acct("Checking")                      # opening 1000.00, 60 days ago
        self.a = self.add(chk, "Grocer", "-100", n=-20, status="C")
        self.b = self.add(chk, "Employer", "500", n=-15)
        self.k = self.cp(chk, "2500", n=-10, memo="From the bank's site")
        self.c1 = self.add(chk, "Power", "-50", n=-5, status="C")
        self.c2 = self.add(chk, "Cafe", "-5", n=-2)
        self.f = self.add(chk, "Rent ahead", "-700", n=5)  # (dated after today: Register balance only)
        return chk

    # ----- one walk, every surface -----
    def test_every_surface_reads_the_same_balance(self):
        self.serve()
        st = self.st
        chk = self.world()
        acc = st.account(chk)
        # From the checkpoint on: 2500 - 50 - 5 = 2445 today; cleared counts only Power; Register adds the rent.
        self.assertEqual(acc["balance_today"], 244500)
        self.assertEqual(acc["cleared_balance"], 245000)
        self.assertEqual(acc["balance"], 174500)
        self.assertEqual(st.balance_walk(chk, self.day(0)), 244500)
        self.assertEqual(st.balance_on(chk, self.day(0)), 244500)
        self.assertEqual(self.reg(chk)[-1][1], acc["balance"])                       # the register's last line
        self.assertEqual(self.bal_at(chk, self.k), 250000)
        self.assertEqual(self.bal_at(chk, self.c2), 244500)
        home = self.c.call("GET", "/api/summary", env=1)
        self.assertEqual(next(a for a in home["accounts"] if a["id"] == chk)["balance_today"], 244500)
        self.assertEqual(home["net_worth"], 244500)
        listed = next(a for a in self.c.call("GET", "/api/accounts", env=1) if a["id"] == chk)
        self.assertEqual((listed["balance"], listed["cleared_balance"], listed["balance_today"]), (174500, 245000, 244500))
        ahead = next(a for a in self.c.call("GET", "/api/forecast?days=30", env=1)["accounts"] if a["id"] == chk)
        self.assertEqual(ahead["now"], 244500)
        self.assertEqual(ahead["end"], 174500)
        self.assertEqual(st.net_worth_history(2)[-1]["net_worth"], 244500)
        # Before the checkpoint every surface still walks the old way (opening and entries).
        self.assertEqual(st.balance_on(chk, self.day(-11)), 140000)
        self.assertEqual(self.bal_at(chk, self.b), 140000)
        # One walk: the anchoring rule lives in Store.balance_walk; the other names call it.
        self.assertIs(Store.value_balance, Store.balance_walk)
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "store.py"), encoding="utf-8").read()
        self.assertEqual(src.count('"value_cents IS NOT NULL AND date<=?" + ex + " ORDER BY date DESC, seq DESC, id DESC LIMIT 1"'), 1)
        self.assertEqual(src.count("self._anchor(aid, d, exclude)"), 1)   # (one anchor lookup, inside the walk)

    def test_backfill_before_a_checkpoint_never_moves_it(self):
        st = self.st
        chk = self.world()
        after = [x for x in self.reg(chk) if x[0] in (self.k, self.c1, self.c2, self.f)]
        before_k = self.bal_at(chk, self.b)
        # Add, change and delete entries before it: the balance just before it moves; it and after don't.
        x = self.add(chk, "Forgotten", "-30", n=-12)
        self.assertEqual(self.bal_at(chk, x), before_k - 3000)
        self.assertEqual([y for y in self.reg(chk) if y[0] in (self.k, self.c1, self.c2, self.f)], after)
        st.save_transaction({"account_id": chk, "date": self.day(-12), "payee": "Forgotten", "amount": "-80"}, x)
        self.assertEqual(self.bal_at(chk, x), before_k - 8000)
        st.delete_transaction(self.b)
        self.assertEqual(self.bal_at(chk, x), before_k - 50000 - 8000)
        self.assertEqual([y for y in self.reg(chk) if y[0] in (self.k, self.c1, self.c2, self.f)], after)
        self.assertEqual(st.account(chk)["balance_today"], 244500)
        # Entries before it still show and still count in category reports.
        groc = self.cat("Groceries")
        st.save_transaction({"account_id": chk, "date": self.day(-12), "payee": "Forgotten", "amount": "-80",
                             "category_id": groc}, x)
        self.assertIn(x, [i for i, _ in self.reg(chk)])
        self.assertIn(8000, [r["total"] for r in st.spending_by_category(self.day(-30), self.day(0))])
        self.assertEqual([y for y in self.reg(chk) if y[0] in (self.k, self.c1, self.c2, self.f)], after)

    def test_placement_and_reordering_within_its_day(self):
        st = self.st
        chk = self.acct("Checking")
        e1 = self.add(chk, "Morning", "-10", n=0)
        e2 = self.add(chk, "Noon", "-20", n=0)
        k = self.cp(chk, "900", n=0)
        later = self.add(chk, "Evening", "-5", n=0)
        today = [i for i, _ in self.reg(chk)]
        self.assertEqual(today, [e1, e2, k, later])                       # after the day so far; later entries after it
        self.assertEqual(self.bal_at(chk, later), 89500)
        # A past date: last on that day.
        p1 = self.add(chk, "Past one", "-1", n=-3)
        p2 = self.add(chk, "Past two", "-2", n=-3)
        kp = self.cp(chk, "700", n=-3)
        self.assertEqual([i for i, _ in self.reg(chk)][:3], [p1, p2, kp])
        # Moves within its day (exempt from the lock: it's cleared), never past the day's edge.
        self.assertEqual(st.q1("SELECT status FROM transactions WHERE id=?", (k,))["status"], "C")
        self.assertTrue(st.move_transaction(k, "earlier")["moved"])
        self.assertEqual([i for i, _ in self.reg(chk)][3:], [e1, k, e2, later])
        self.assertEqual(self.bal_at(chk, e2), 88000)                          # (now it anchors before Noon)
        self.assertTrue(st.move_transaction(k, "earlier")["moved"])
        self.assertFalse(st.move_transaction(k, "earlier")["moved"])            # first of its day: it stays
        self.assertEqual(st.q1("SELECT date FROM transactions WHERE id=?", (k,))["date"], self.day(0))
        self.assertFalse(st.move_transaction(kp, "later")["moved"])             # last of its day: it stays
        self.assertEqual(st.q1("SELECT date FROM transactions WHERE id=?", (kp,))["date"], self.day(-3))
        # A new date (an edit, not a reorder) puts it last on that day.
        st.save_transaction({"account_id": chk, "date": self.day(-3), "balance": "650"}, k)
        self.assertEqual([i for i, _ in self.reg(chk)][:4], [p1, p2, kp, k])
        # The screen: arrows and dragging stay within the day.
        js = RegisterFilterTests.app_js(self)
        self.assertIn("g.dataset.date !== from.dataset.date", js)

    def test_dates_and_account_types_refused(self):
        st = self.st
        chk = self.acct("Checking")
        with self.assertRaises(ApiError) as e:
            self.cp(chk, "1", n=1)
        self.assertIn("today or earlier", str(e.exception))
        with self.assertRaises(ApiError) as e:
            self.cp(chk, "1", n=-61)
        self.assertIn("edit its opening balance instead", str(e.exception))
        self.cp(chk, "1", n=-60)                                               # (its opening date is fine)
        k = self.cp(chk, "2", n=-1)
        with self.assertRaises(ApiError):
            st.save_transaction({"account_id": chk, "date": self.day(2)}, k)   # (an edit can't date it ahead either)
        for typ in ("Savings", "Cash"):
            self.cp(self.acct(typ + " one", typ), "5")
        for typ in ("Credit Card", "Line of Credit", "Loan", "Investment", "Retirement", "Asset"):
            with self.assertRaises(ApiError) as e:
                self.cp(self.acct(typ + " one", typ), "5")
            self.assertIn("checking, savings and cash", str(e.exception))
        js = RegisterFilterTests.app_js(self)
        self.assertIn('const CHECKPOINT_TYPES = ["Checking", "Savings", "Cash"];', js)
        self.assertIn('const cp = !tx && CHECKPOINT_TYPES.includes(acc.type) && !acc._shared && !S.shareCtx,', js)
        self.assertIn('${cp ? `<button type="button" class="small" id="e_cp"', js)

    def test_not_money_in_or_out(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        groc = self.cat("Groceries")
        self.add(chk, "Grocer", "-40", n=-3, category_id=groc)
        self.add(chk, "Employer", "900", n=-3)
        st.set_budget([{"category_id": groc, "amount": "200"}]) if hasattr(st, "set_budget") else None
        month = self.day(0)[:7]
        reads = lambda: [self.c.call("GET", u, env=1) for u in (
            f"/api/reports/spending?from={self.day(-30)}&to={self.day(0)}",
            f"/api/reports/spending?from={self.day(-30)}&to={self.day(0)}&kind=income",
            "/api/reports/monthly?months=3", f"/api/budget?month={month}")]
        before = reads()
        k = self.cp(chk, "5000", n=-1, memo="statement")
        self.assertEqual(reads(), before)
        row = st.transaction(k)
        self.assertEqual((row["amount"], row["category_id"], row["payee"], row["number"]), (0, None, "", ""))
        self.assertEqual(row["value"], 500000)
        self.assertFalse(st.q1("SELECT 1 FROM bill_history WHERE transaction_id=?", (k,)))
        self.assertFalse(st.q1("SELECT 1 FROM payees WHERE name=''"))
        self.assertNotIn(k, [t["id"] for t in st.recent_entries(20)])
        # A category or an amount sent with it changes nothing; splitting, scheduling and copying are refused.
        st.save_transaction({"account_id": chk, "date": self.day(-1), "category_id": groc, "amount": "-75", "payee": "X"}, k)
        row = st.transaction(k)
        self.assertEqual((row["amount"], row["category_id"], row["payee"], row["value"]), (0, None, "", 500000))
        for method, path in (("GET", f"/api/transactions/{k}/split"), ("GET", f"/api/transactions/{k}/recurring"),
                             ("GET", f"/api/transactions/{k}/schedule-guess"), ("POST", f"/api/transactions/{k}/duplicate"),
                             ("GET", f"/api/transactions/{k}/copy"), ("POST", f"/api/transactions/{k}/split"),
                             ("POST", f"/api/transactions/{k}/account")):
            self.assertEqual(self.c.status(method, path, {"lines": [], "account_id": chk}, env=1), 400, path)
        plan = st.bulk_edit([k], {"category_id": groc, "memo": "m"})
        self.assertEqual((plan["changed"], plan["skipped"]), (0, {"checkpoint": 1}))
        self.assertEqual(plan["reasons"], {"checkpoint": "balance checkpoints"})

    def test_permanently_cleared_yet_never_locked(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        u = self.add(chk, "Open check", "-30", n=-4)
        k = self.cp(chk, "800", n=-2, memo="first")
        self.assertEqual(st.transaction(k)["status"], "C")
        self.assertEqual(st.transaction(u)["status"], "")                     # (marks nothing else cleared)
        for to in ("", "R"):
            self.assertEqual(self.c.status("POST", f"/api/transactions/{k}/status", {"status": to, "confirm": True}, env=1), 409)
        self.assertEqual(st.transaction(k)["status"], "C")
        self.assertEqual(st.bulk_edit([k], {"status": "R"}, apply=True)["changed"], 0)
        # Editable (date, balance, memo) and deletable despite being cleared: the lock doesn't apply.
        st.save_transaction({"account_id": chk, "date": self.day(-1), "balance": "-25.50", "memo": "second"}, k)
        row = st.transaction(k)
        self.assertEqual((row["date"], row["value"], row["memo"], row["status"]), (self.day(-1), -2550, "second", "C"))
        self.assertEqual(st.account(chk)["balance_today"], -2550)              # (signed: overdrawn)
        self.assertFalse([key for key in row if "cleared" in key])              # (no cleared date anywhere)
        js = RegisterFilterTests.app_js(self)
        cp_row = js[js.index("if (r.one && r.one.checkpoint) {"):js.index("if (r.one) {\n      const t = r.one;\n      return `<tr class=\"click${look(")]
        self.assertNotIn("data-st=", cp_row)
        self.assertNotIn("future", cp_row)
        self.assertNotIn("selBox", cp_row)
        self.assertEqual(self.c.status("DELETE", f"/api/transactions/{k}", env=1), 200)

    def test_no_difference_is_worked_out_anywhere(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")                      # opening 1000.00
        self.add(chk, "Grocer", "-100", n=-5)
        k = self.cp(chk, "1234.56", n=-3)
        row = st.transaction(k)
        self.assertEqual(row["amount"], 0)                                     # (not 33456, the gap from 900)
        for r in st.transactions(account_id=chk):
            self.assertNotIn(33456, [v for v in r.values() if isinstance(v, int)])
        self.assertFalse(st.q1("SELECT 1 FROM transactions WHERE amount<>0 AND id=?", (k,)))
        csv_text = self.c.raw(f"/api/export.csv?account={chk}&env=1").decode()
        self.assertNotIn("334.56", csv_text)
        line = next(l for l in csv_text.splitlines() if l.endswith("1234.56"))
        self.assertEqual(line.split(",")[6], "")                               # (Amount blank)
        hist = st._describe("transaction", st._snap("transactions", k))
        self.assertEqual(hist, f"Balance checkpoint 1,234.56 · {self.day(-3)} · Checking")
        js = RegisterFilterTests.app_js(self)
        form = js[js.index("function checkpointForm("):js.index("// The entry line under a register.")]
        self.assertNotIn("amount", form.lower().replace("amount)", ""))

    def test_reconcile_starts_from_the_latest_checkpoint(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        old = self.add(chk, "Before", "-60", n=-20)
        k = self.cp(chk, "2000", n=-10)
        same_day = self.add(chk, "Same day after", "-10", n=-10)
        a = self.add(chk, "After one", "-100", n=-5, status="C")
        b = self.add(chk, "After two", "300", n=-3)
        late = self.add(chk, "After the statement", "-7", n=-1)
        sc = self.c.call("GET", f"/api/accounts/{chk}/reconcile?date={self.day(-2)}", env=1)
        self.assertEqual(sc["start"], 200000)
        self.assertEqual(sc["checkpoint"], {"id": k, "date": self.day(-10)})
        self.assertEqual([t["id"] for t in sc["items"]], [same_day, a, b])     # (not before it, not it, not after the date)
        # Ticking an entry before the checkpoint does nothing for this statement.
        # (2000 - 10 - 100 + 300 = 2190: the entry before it, ticked too, isn't part of it and stays as it was)
        st.reconcile(chk, "2190.00", self.day(-2), [old, k, same_day, a, b])
        self.assertEqual({t: st.transaction(t)["status"] for t in (old, k, same_day, a, b, late)},
                         {old: "", k: "C", same_day: "R", a: "R", b: "R", late: ""})
        # The next statement starts from the checkpoint plus what's reconciled since.
        self.assertEqual(st.reconcile_scope(chk, self.day(0))["start"], 219000)
        # Before any checkpoint: the opening balance plus what's reconciled, as before.
        self.assertIsNone(st.reconcile_scope(chk, self.day(-15))["checkpoint"])
        self.assertEqual(st.reconcile_scope(chk, self.day(-15))["start"], 100000)
        js = RegisterFilterTests.app_js(self)
        self.assertIn("/api/accounts/${acc.id}/reconcile?date=", js)
        self.assertNotIn('all.filter(t => t.status === "R").reduce', js)

    def test_export_and_move_in_rebuild_checkpoints(self):
        self.serve()
        st = self.st
        chk = st.save_account({"name": "House Checking", "type": "Checking", "opening_balance": "0", "opening_date": self.day(-30)})
        self.add(chk, "Opening deposit", "1000", n=-30)
        e1 = self.add(chk, "Before it", "-40", n=-7)
        k = self.cp(chk, "1500.25", n=-7, memo="Bank app, morning")
        e2 = self.add(chk, "After it", "-25", n=-7)
        self.add(chk, "Later", "-5", n=-2)
        k2 = self.cp(chk, "-3.10", n=-1)
        text = self.c.raw(f"/api/export.csv?account={chk}&env=1").decode()
        self.assertEqual(text.splitlines()[0].split(",")[-1], "Balance checkpoint")
        text = base64.b64encode(text.encode()).decode()   # (as the move-in screen sends it)
        # A fresh install brings the file in: the checkpoints come back in their places.
        from moneyapp import migrate
        d2 = tempfile.mkdtemp()
        try:
            st2 = System(d2).store(1)
            pv = migrate.preview(st2, [{"filename": "moneythistle.csv", "content": text}])
            self.assertEqual(pv["accounts"][0]["balance"], st.account(chk)["balance"])
            out = migrate.bring_in(st2, [{"filename": "moneythistle.csv", "content": text}], {})
            self.assertEqual(out.get("checkpoints"), 2)
            new = st2.accounts()[0]
            rows = list(reversed(st2.transactions(account_id=new["id"])))
            day7 = [(r["payee"], r["checkpoint"], r.get("value"), r["memo"]) for r in rows if r["date"] == self.day(-7)]
            self.assertEqual(day7, [("Before it", 0, None, ""), ("", 1, 150025, "Bank app, morning"), ("After it", 0, None, "")])
            cps = [r for r in rows if r["checkpoint"]]
            self.assertEqual([(r["date"], r["value"], r["status"], r["amount"]) for r in cps],
                             [(self.day(-7), 150025, "C", 0), (self.day(-1), -310, "C", 0)])
            self.assertEqual(new["balance"], st.account(chk)["balance"])
            self.assertEqual([r["running_balance"] for r in rows][-4:], [x[1] for x in self.reg(chk)][-4:])
            # Bringing it in again doesn't add them twice.
            again = migrate.bring_in(st2, [{"filename": "moneythistle.csv", "content": text}], {"House Checking": {"to": new["id"]}})
            self.assertEqual(st2.q1("SELECT COUNT(*) n FROM transactions WHERE checkpoint=1")["n"], 2)
        finally:
            shutil.rmtree(d2, ignore_errors=True)
        # A file from another program (no such column) is read as before.
        help_js = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static", "help.js"), encoding="utf-8").read()
        self.assertIn("Other programs have no balance checkpoints: a file opened in another program loses them.", help_js)

    def test_delete_confirmation_shows_the_balance_without_it(self):
        self.serve()
        st = self.st
        chk = self.acct("Checking")
        self.add(chk, "Grocer", "-100", n=-5)
        k = self.cp(chk, "50", n=-3)
        self.add(chk, "Cafe", "-5", n=-1)
        self.assertEqual(st.account(chk)["balance"], 4500)
        shown = self.c.call("GET", f"/api/transactions/{k}/without", env=1)["balance"]
        self.assertEqual(shown, 89500)
        self.assertEqual(st.account(chk)["balance"], 4500)                     # (asking deletes nothing)
        self.c.call("DELETE", f"/api/transactions/{k}", env=1)
        self.assertEqual(st.account(chk)["balance"], shown)
        plain = self.add(chk, "Plain", "-1", n=-1)
        self.assertEqual(self.c.status("GET", f"/api/transactions/{plain}/without", env=1), 400)

    def test_help_and_translations(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static")
        help_js = open(os.path.join(here, "help.js"), encoding="utf-8").read()
        sect = help_js[help_js.index('{ id: "balances"'):help_js.index('{ id: "cards"')]
        for words in ("Balance checkpoints", "today or earlier", "never before the account opened",
                      "An entry the bank counts later", "Other programs have no balance checkpoints"):
            self.assertIn(words, sect)
        for code, words in (("fr", "Points de contrôle du solde"), ("es", "Puntos de control del saldo"),
                            ("pt", "Pontos de controle do saldo")):
            h = open(os.path.join(here, "lang", f"help.{code}.js"), encoding="utf-8").read()
            self.assertIn(words, h[h.index("balances:"):h.index("cards:")])
            lang = open(os.path.join(here, "lang", f"{code}.js"), encoding="utf-8").read()
            for en in ("Balance checkpoint", "Delete this balance checkpoint? Without it, the balance of {} would be {}.",
                       "A balance checkpoint can only be dated today or earlier"):
                self.assertIn(json.dumps(en, ensure_ascii=False) + ":", lang)
        app = open(os.path.join(here, "app.js"), encoding="utf-8").read()
        for text in (sect, app[app.index("function checkpointForm("):app.index("// The entry line under a register.")],
                     app[app.index("if (r.one && r.one.checkpoint) {"):app.index("if (r.one) {")]):
            self.assertNotIn("\u2014", text)
        self.assertNotIn("Correction", sect)

    def test_the_register_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        chk = self.acct("Everyday Checking")
        card = self.acct("Rewards Card", "Credit Card", "0")
        self.add(chk, "Grocer", "-45.10", n=-20)
        self.add(chk, "Power co", "-88.20", n=-6)
        k1 = self.cp(chk, "1520", n=-6, memo="Online banking")
        self.add(chk, "Cafe", "-4.50", n=0)
        k2 = self.cp(chk, "-12.34", n=0)
        self.add(chk, "Late deposit", "20", n=0)
        r = _run_check(self, "checkpoint_check.js", "alex", "correct-horse", chk, card)
        rows = {int(x["id"]): x for x in r["rows"]}
        self.assertEqual(set(rows), {k1, k2})
        for x in rows.values():
            self.assertIn("acc-checkpoint", x["cls"])
            self.assertNotIn("future", x["cls"])
            self.assertEqual((x["status"], x["statusClick"], x["amount"], x["category"], x["payee"], x["selBox"]),
                             ("C", False, "", "", "Balance checkpoint", False))
        self.assertEqual(rows[k1]["memo"], "Online banking")
        self.assertEqual(rows[k2]["balance"], "-$12.34")
        for theme, t in r["themes"].items():
            self.assertTrue(t["left"] and t["right"] and not t["overlay"] and t["variable"], (theme, t))
        self.assertEqual(len({t["want"] for t in r["themes"].values()}), 5)       # (each theme its own purple)
        self.assertTrue(r["offered"])
        self.assertFalse(r["cardOffered"])
        self.assertEqual(r["newForm"]["others"], [])
        self.assertEqual(r["newForm"]["max"], self.day(0))
        added = next(x for x in r["afterAdd"] if x["memo"] == "Checked online")
        self.assertEqual(added["balance"], "$250.00")
        self.assertEqual((r["viewing"]["bal"], r["viewing"]["disabled"], r["viewing"]["status"]), ("250.00", True, False))
        self.assertIn("Edited memo", [x["memo"] for x in r["afterEdit"]])
        self.assertEqual(r["without"]["balance"], 766)
        self.assertEqual(r["confirm"], "Delete this balance checkpoint? Without it, the balance of Everyday Checking would be $7.66.")
        self.assertEqual(r["afterCancel"], 3)
        self.assertEqual(r["menu"], ["Edit", "Delete"])
        self.assertTrue(all(a["arrows"] == 2 for a in r["arrows"]))
        mv = r["moved"]
        self.assertNotEqual(mv["before"], mv["after"])
        self.assertEqual(sorted(mv["before"]), sorted(mv["after"]))
        self.assertEqual(self.st.transaction(int(mv["id"]))["date"], self.day(0))


class CombinedLookingAheadDialogTests(unittest.TestCase):
    """The combined package (2026-12-21): Home's Looking ahead on phones (the Balances table stacks by
    the width the card is given; the chart's lines are numbered), Pay this bill and View account moved
    from the due rows into the record dialog with Skip at its far left, and the "Where the money went"
    donut centered when its legend goes under it. The browser half runs in the phone sweep
    (DuetPackageFiveTests.test_the_phone_width_sweep), which calls check_sweep."""

    def js(self):
        return RegisterFilterTests.app_js(self)

    def css(self):
        return open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static", "style.css"), encoding="utf-8").read()

    def test_due_rows_show_enter_only(self):
        js = self.js()
        # One row for every list (Home, its Shared accounts block, Coming up, Quick add): Enter alone.
        self.assertIn("function dueActions(u, ref) {", js)
        self.assertNotIn("link: true", js)
        self.assertNotIn("billLink(u).trim()", js)
        self.assertNotIn(".billacts", self.css())

    def test_pay_and_view_are_in_the_record_dialog(self):
        js = self.js()
        # The four dialogs a row's button opens (an item, a paycheck, a loan payment, a reminder) carry the link,
        # on the same conditions as the rows had it.
        self.assertEqual(js.count("[...bankButton(occ), { label: \"Cancel\" }, ...skipButton(occ)"), 4)
        self.assertIn('return { label: "Pay this bill ↗", href: u.pay_url, key: "pay" };', js)
        self.assertIn('return { label: "View account ↗", href: u.account_url, key: "view" };', js)
        # A link in the dialog opens a new tab; the dialog is left open and unchanged.
        self.assertIn('a.target = "_blank"; a.rel = "noopener noreferrer";', js)
        # Reused labels: translated already.
        for lang in ("fr", "es", "pt"):
            text = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static", "lang", lang + ".js"), encoding="utf-8").read()
            self.assertIn('"Pay this bill ↗":', text)
            self.assertIn('"View account ↗":', text)

    def test_skip_sits_at_the_far_left(self):
        js = self.js()
        self.assertIn('label: "Skip this occurrence", left: true, key: "skip"', js)
        self.assertIn("[...buttons.filter(b => b.left), ...buttons.filter(b => !b.left)]", js)
        css = self.css()
        self.assertIn("dialog .dfoot .dleft { margin-right: auto; }", css)
        self.assertIn("flex-wrap: wrap; gap: 8px; justify-content: flex-end;", css)

    def test_looking_ahead_balances_stack_by_the_cards_width(self):
        js = self.js()
        home = js[js.index("function homeForecast("):js.index("async function renderHome()")]
        self.assertNotIn("scrollx", home)   # (the stopgap is gone)
        self.assertIn('<div class="fcbal" id="homeFcBal">', home)
        self.assertIn("box.clientWidth < 400 ||", home)
        self.assertIn("new ResizeObserver(", home)
        self.assertNotIn("innerWidth", home)   # (the card's width, never the window's)
        self.assertIn("fitBalances(q(\"#homeFcBal\"));", js)
        css = self.css()
        self.assertIn(".fcbal.stacked tr.fcb-head { display: none; }", css)
        self.assertIn(".fcbal .fcb-l { display: none; }", css)

    def test_chart_lines_are_numbered(self):
        js = self.js()
        chart = js[js.index("function forecastChart("):js.index("const SPENDING_TYPES")]
        self.assertNotIn("a.name.length", chart)   # (no gutter sized for names)
        self.assertIn("r: labels ? 24 : 14", chart)
        self.assertIn('class="endlabel endnum" aria-hidden="true"', chart)
        self.assertIn('role="img" aria-label=', chart)
        # Home's legend and Reports' list carry the same numbers (one helper).
        self.assertIn('<span class="lnum" aria-hidden="true">${fcNum(f, id)}</span>', js)
        self.assertIn("fcLineKey(f, \"total\")}Total of the ticked accounts", js)

    def test_the_chart_legend_has_one_entry_per_line(self):
        js, css = self.js(), self.css()
        home = js[js.index("function homeForecast("):js.index("function fitBalances(")]
        legend = home[home.index('class="small fc-legend"'):home.index("Same accounts as Reports")]
        self.assertNotIn("inline-block", legend)
        self.assertEqual(legend.count('<div class="fc-legi">'), 2)   # (each account, and Total)
        self.assertIn(".fc-legend .fc-legi { display: block;", css)

    def test_the_balances_observer_is_let_go(self):
        js = self.js()
        fit = js[js.index("function fitBalances("):js.index("async function renderHome(")]
        self.assertIn('onWidth("balances", box, fit);', fit)
        self.assertIn("if (widthObservers[slot]) { widthObservers[slot].disconnect(); delete widthObservers[slot]; }", fit)
        self.assertIn("if (!box.isConnected) { obs.disconnect();", fit)
        self.assertEqual(js.count("new ResizeObserver("), 1)   # (one watcher, shared by the table and the chart)

    def test_the_chart_is_drawn_at_its_boxs_width(self):
        js = self.js()
        chart = js[js.index("function forecastChart("):js.index("const SPENDING_TYPES")]
        self.assertNotIn("max-width", chart)
        self.assertIn('onWidth("chart", box, () => { box.innerHTML = draw(Math.max(280, box.clientWidth || 760)); });', js)
        # (one drawing for Home and Reports, both through it; neither works out a width of its own)
        self.assertEqual(js.count("fillForecastChart("), 3)
        self.assertNotIn('q("#fcCard").clientWidth', js)
        self.assertNotIn("Math.max(320, fcBox.clientWidth)", js)

    def test_the_donut_centers_only_when_its_legend_goes_under_it(self):
        self.assertIn('[data-card="spending"] .chartwrap { justify-content: center; }', self.css())

    @staticmethod
    def check_sweep(t, r, pay_url, view_url):
        """The phone sweep's observations for this package."""
        for w in ("390", "360"):
            home = r["sweep"][w]["Home"]
            # Looking ahead, Balances: stacked, three labelled figures each, all whole, nothing sideways.
            for k in ("looking", "back"):
                la = home[k]
                t.assertTrue(la["stacked"] and not la["scrollx"] and la["cardFits"] and la["figures"] and la["names"], (w, k, la))
                t.assertTrue(la["millions"], la)
                t.assertEqual(la["labels"], [["Now", "Lowest", "In 30 days"]] * la["rows"])
                t.assertFalse(la["head"])
            t.assertTrue(home["ok"], home)
        for key in ("desktop", "skinny", "wide"):
            v = r[key]
            t.assertTrue(v["ok"], (key, v["culprits"]))
            for k in ("looking", "back"):   # (room for the table: the four columns as before)
                la = v[k]
                t.assertTrue(not la["stacked"] and la["head"] and la["columns"] == 4 and la["rowDisplay"] == "table-row"
                             and not la["scrollx"] and la["cardFits"] and la["figures"], (key, k, la))
                t.assertEqual(la["labels"], [[]] * la["rows"])
        # A wide window with the card given a skinny column: it stacks (the card's width decides).
        sq = r["desktop"]["squeezed"]
        t.assertTrue(sq["stacked"] and sq["cardFits"] and sq["figures"] and sq["millions"] and r["desktop"]["squeezedPage"]["ok"], sq)
        t.assertFalse(r["desktop"]["unsqueezed"]["stacked"])
        # The chart: numbered lines matching the legend (Total last), no names on the plot, the plot
        # nearly the card's width (a 24px strip for the numbers at the right).
        for where in [r["sweep"]["390"]["Home"], r["sweep"]["360"]["Home"], r["desktop"], r["skinny"], r["wide"]]:
            ch = where["chart"]
            t.assertEqual(sorted(ch["nums"], key=int), [x["n"] for x in ch["legend"]])
            t.assertEqual([x["n"] for x in ch["legend"]], [str(i + 1) for i in range(len(ch["legend"]))])
            t.assertEqual(ch["legend"][-1]["name"], "Total")
            t.assertTrue(all(x["key"] and x["name"] for x in ch["legend"]))
            t.assertTrue(all(n.isdigit() for n in ch["nums"]), ch["nums"])
            t.assertEqual(ch["right"], 24)
            t.assertGreaterEqual(ch["plot"], 0.66, ch)
            t.assertGreaterEqual(ch["svgWidth"], ch["cardWidth"] - 34)
            t.assertTrue(ch["pageOk"] and ch["cardFits"])
            for x in ch["legend"]:
                t.assertIn(f'{x["n"]} {x["name"]}', ch["label"])
            # Each legend entry on a line of its own (three accounts or more, plus Total): no two
            # entries share a row, at any card width (the fix of 2026-12-21; inline entries had
            # let "4 Total" flow up beside entry 3).
            lg = ch["legend"]
            t.assertGreaterEqual(len(lg), 4, lg)
            t.assertEqual(len({x["top"] for x in lg}), len(lg), lg)
            for a, b in zip(lg, lg[1:]):
                t.assertGreaterEqual(b["top"], a["bottom"] - 1, (a, b))
            t.assertEqual(len({x["left"] for x in lg}), 1, lg)
        rep = r["reports"]   # (Reports draws the same chart: its list is the legend)
        t.assertTrue(rep and rep["ok"] and rep["right"] == 24, rep)
        t.assertEqual(sorted(rep["nums"], key=int), [x["n"] for x in rep["list"] if x["ticked"]])
        t.assertEqual([x["n"] for x in rep["list"] if not x["ticked"]], [""])
        t.assertEqual(len({x["top"] for x in rep["list"]}), len(rep["list"]), rep["list"])   # (one per row)
        # The chart fills its card (fix of 2026-12-21): drawn at its box's own width (never a fixed
        # width stretched or capped), as wide as the card less its padding, the plot spanning it with
        # only the amounts at the left and the numbers' strip at the right, the numbers at the lines'
        # ends. On Home and in Reports, at 390, 360, about 1000, 1300 and 2200.
        def fills(fl, why):
            t.assertTrue(fl, why)
            t.assertLessEqual(abs(fl["svgWidth"] - fl["cardInner"]), 1, (why, fl))
            t.assertLessEqual(abs(fl["vbWidth"] - fl["boxWidth"]), 1, (why, fl))
            t.assertEqual(fl["right"], 24, (why, fl))
            t.assertGreaterEqual(fl["plotPx"], fl["cardInner"] - fl["axis"] - 24 - 2, (why, fl))
            t.assertTrue(fl["endsAtLines"] and fl["ends"] == 5, (why, fl))
        places = {"390": r["sweep"]["390"]["Home"]["chart"], "360": r["sweep"]["360"]["Home"]["chart"],
                  "1300": r["desktop"]["chart"], "1000": r["skinny"]["chart"], "2200": r["wide"]["chart"]}
        reps = {"390": r["phoneReports"]["390"], "360": r["phoneReports"]["360"],
                "1300": rep, "1000": r["skinny"]["reportsChart"], "2200": r["wide"]["reportsChart"]}
        for w in places:
            fills(places[w]["fill"], ("home", w))
            fills(reps[w]["fill"], ("reports", w))
            t.assertEqual(len({x["top"] for x in reps[w]["list"]}), len(reps[w]["list"]), (w, reps[w]["list"]))
        t.assertGreater(reps["2200"]["fill"]["svgWidth"], 1500)   # (no cap however wide the card)
        # A phone turned to landscape and back, the chart open: drawn again to fill each width.
        for k in ("turnHome", "turnReports"):
            tn = r[k]
            for o in ("portrait", "landscape", "portraitAgain"):
                fills(tn[o], (k, o))
            t.assertGreater(tn["landscape"]["svgWidth"], tn["portrait"]["svgWidth"], (k, tn))
            t.assertEqual(tn["portraitAgain"]["svgWidth"], tn["portrait"]["svgWidth"], (k, tn))
        # The donut: centered over its legend on a phone, side by side (unchanged) on a wide screen.
        for w in ("390", "360"):
            dn = r["sweep"][w]["Home"]["donut"]
            t.assertTrue(dn["stacked"] and abs(dn["offset"]) <= 1, dn)
        for key in ("desktop", "skinny", "wide"):
            dn = r[key]["donut"]
            t.assertTrue(dn["sideBySide"] and not dn["stacked"] and dn["donutLeft"] == 0, (key, dn))
        # Rows: Enter alone (or nothing, for a later occurrence), on every surface.
        for w in ("390", "360"):
            for page in ("Home", "Bills: Coming up", "Quick Add"):
                p = r["sweep"][w][page]
                t.assertTrue(p["rows"] and all(x["acts"] in (["Enter"], []) for x in p["rows"]), (w, page))
                d = p["dialogs"]
                pay, view, neither = d["Lakeside Electric"], d["Brookside"], d["Northern Regional"]
                t.assertEqual(pay["pay"], [{"tag": "A", "target": "_blank", "href": pay_url, "text": "Pay this bill ↗"}], (w, page))
                t.assertEqual(pay["view"], [])
                t.assertEqual(view["view"], [{"tag": "A", "target": "_blank", "href": view_url, "text": "View account ↗"}], (w, page))
                t.assertEqual(view["pay"], [])
                t.assertEqual(neither["labels"], ["Skip this occurrence", "Cancel", "Record"])
                for dl in (pay, view, neither):
                    t.assertTrue(dl["open"] and dl["skipFirst"] and dl["apart"] and dl["inside"] and dl["fits"], (w, page, dl))
                    t.assertEqual(dl["skipLeft"], 16)
                    t.assertEqual(dl["restRight"], 16)
                t.assertEqual(pay["labels"], ["Skip this occurrence", "Pay this bill ↗", "Cancel", "Record"])
                t.assertEqual(view["labels"], ["Skip this occurrence", "View account ↗", "Cancel", "Record"])
        t.assertTrue(all(x["acts"] in (["Enter"], []) for x in r["desktop"]["rows"]))
        # Using it: Pay this bill opens a tab, the dialog stays open with what was typed, Record records;
        # View account the same, then Skip skips.
        u = r["use"]
        t.assertTrue(u["payClicked"] and u["tabsAfterPay"] == u["tabsBefore"] + 1, u)
        t.assertEqual(u["afterPay"], {"open": True, "amount": "61.25", "number": "conf-77", "hash": u["hash"], "title": "Record Lakeside Electric"})
        t.assertEqual(u["afterRecord"], {"open": False, "toast": "Recorded"})
        t.assertTrue(u["viewClicked"] and u["tabsAfterView"] == u["tabsAfterPay"] + 1, u)
        t.assertEqual(u["afterView"], {"open": True, "hash": "#/bills"})
        t.assertEqual(u["afterSkip"], {"open": False, "toast": "Skipped to the next date"})


class SecurityCorePackageTests(unittest.TestCase):
    """The security and money-core package (1.0.32 audit cards 12 to 18 and 20, and item 9), Mike's
    decisions of 2026-12-21 and 2026-12-22."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req = RegisterActionTests.serve, RegisterActionTests.req
    GOOD = "lantern-orchard-47"

    def count(self, table, where="1=1", args=()):
        return self.st.q1(f"SELECT COUNT(*) n FROM {table} WHERE {where}", args)["n"]

    # ----- card 13: one transaction each, nothing half-written --------------------------------------
    def test_statement_reentry_with_a_bad_split_changes_nothing(self):
        st = self.st
        groc, fun = self.cat("Groceries"), self.cat("Dining Out")
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60),
                                "details": {"card_mode": "statement", "purpose_category_id": groc}})
        d = self.day(-10)
        tid = st.enter_statement(card, d, "500", split=[{"category_id": fun, "amount": "120"}])
        before = (st.q("SELECT * FROM transactions ORDER BY id"), st.account(card)["balance"],
                  st.account(card)["details"]["last_statement"])
        # Entered again for that date with parts adding up to more than the entry: refused...
        hist = self.system.q1("SELECT COUNT(*) n FROM changes")["n"]
        with self.assertRaises(ApiError) as e:
            st.enter_statement(card, d, "520", split=[{"category_id": fun, "amount": "900"}])
        self.assertEqual(self.system.q1("SELECT COUNT(*) n FROM changes")["n"], hist)   # (no change-history row)
        self.assertIn("add up to more", str(e.exception))
        # ...and the first statement's entry, the balance and last_statement are exactly as before.
        self.assertFalse(st.db.in_transaction)
        after = lambda: (st.q("SELECT * FROM transactions ORDER BY id"), st.account(card)["balance"],
                         st.account(card)["details"]["last_statement"])
        self.assertEqual(after(), before)
        self.assertEqual(before[2]["tid"], tid)
        # No partial state for the next successful commit to flush.
        st.save_account({"name": "Unrelated", "type": "Savings", "opening_balance": "1", "opening_date": self.day(-60)})
        self.assertEqual(after(), before)

    def test_bill_entry_with_a_bad_split_value_changes_nothing(self):
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        nd = self.day(-1)
        dep = st.save_bill({"kind": "deposit", "payee": "Acme pay", "account_id": chk, "amount": "1000", "frequency": "Monthly",
                            "next_date": nd, "category_id": self.cat("Wages & Salary : Net Pay"),
                            "splits": [{"account_id": sav, "amount": "100"}]})
        child = st.split_bills(dep)[0]["id"]
        hist = self.system.q1("SELECT COUNT(*) n FROM changes")["n"]
        with self.assertRaises(ApiError):
            st.enter_bill(dep, {"splits": {str(child): "1O0"}})     # (a typo: the letter O)
        self.assertFalse(st.db.in_transaction)

        def unchanged(extra=0):
            self.assertEqual(self.count("transactions"), 0)
            self.assertEqual(self.count("bill_history"), 0)
            self.assertEqual(self.bill(dep)["next_date"], nd)
            # (no change-history row either; extra: the unrelated account's own)
            self.assertEqual(self.system.q1("SELECT COUNT(*) n FROM changes")["n"], hist + extra)
        unchanged()
        st.save_account({"name": "Unrelated", "type": "Savings", "opening_balance": "1", "opening_date": self.day(-60)})
        unchanged(1)                                                      # (nothing flushed by a later commit)
        # The typo fixed: exactly one deposit and one history row (and the other account's part).
        tid = st.enter_bill(dep, {"splits": {str(child): "100"}})
        self.assertEqual(self.count("transactions", "account_id=?", (chk,)), 1)
        self.assertEqual(st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], 100000)
        self.assertEqual(len(self.history(dep)), 1)
        self.assertEqual(self.count("transactions", "account_id=?", (sav,)), 1)
        self.assertNotEqual(self.bill(dep)["next_date"], nd)

    def test_bill_edit_with_a_bad_split_changes_nothing(self):
        st = self.st
        chk, sav = self.acct("Checking"), self.acct("Savings", "Savings")
        data = {"kind": "deposit", "payee": "Acme pay", "account_id": chk, "amount": "1000", "frequency": "Monthly",
                "next_date": self.day(5), "category_id": self.cat("Wages & Salary : Net Pay")}
        dep = st.save_bill(dict(data))
        with self.assertRaises(ApiError):
            st.save_bill(dict(data, amount="1250", splits=[{"account_id": sav, "amount": "-5"}]), dep)
        self.assertFalse(st.db.in_transaction)
        self.assertEqual(self.bill(dep)["amount"], 100000)
        self.assertEqual(st.split_bills(dep), [])
        st.save_account({"name": "Unrelated", "type": "Savings", "opening_balance": "1", "opening_date": self.day(-60)})
        self.assertEqual(self.bill(dep)["amount"], 100000)            # (still, after a later unrelated commit)
        st.save_bill(dict(data, amount="1250", splits=[{"account_id": sav, "amount": "50"}]), dep)
        self.assertEqual((self.bill(dep)["amount"], len(st.split_bills(dep))), (125000, 1))

    def test_one_operation_alone_still_commits_and_rebalance_shares_the_shape(self):
        st = self.st
        chk = self.acct("Checking")
        st.save_transaction({"account_id": chk, "date": self.day(-1), "payee": "Shop", "amount": "-5"})
        self.assertFalse(st.db.in_transaction)                         # (committed on its own)
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "store.py"), encoding="utf-8").read()
        for fn in ("def enter_statement", "def enter_bill", "def save_bill", "def rebalance_split"):
            body = src.split(fn, 1)[1].split("\n    def ", 1)[0]
            self.assertIn("with self.atomic():", body, fn)
            self.assertNotIn("self.db.commit()", body, fn)

    # ----- card 14: nothing dated before an account opened -------------------------------------------
    def test_entries_before_the_opening_date_are_refused(self):
        st = self.st
        a = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "100", "opening_date": self.day(-30)})
        b = st.save_account({"name": "Savings", "type": "Savings", "opening_balance": "50", "opening_date": self.day(-10)})
        bal = lambda: (st.account(a)["balance"], st.account(b)["balance"])
        start = bal()
        with self.assertRaises(ApiError) as e:
            st.save_transaction({"account_id": a, "date": self.day(-31), "payee": "Early", "amount": "-5"})
        self.assertEqual(str(e.exception), f"Checking opened on {self.day(-30)}: its opening balance already covers "
                                           "everything up to that date, so an entry can't be dated before it.")
        self.assertEqual(e.exception.field, "date")
        self.assertEqual((bal(), self.count("transactions")), (start, 0))
        # Editing an entry's date back before the opening date: refused the same way.
        tid = st.save_transaction({"account_id": a, "date": self.day(-5), "payee": "Shop", "amount": "-5"})
        with self.assertRaises(ApiError) as e:
            st.save_transaction({"account_id": a, "date": self.day(-40), "payee": "Shop", "amount": "-5"}, tid)
        self.assertIn("opened on", str(e.exception))
        self.assertEqual(st.q1("SELECT date FROM transactions WHERE id=?", (tid,))["date"], self.day(-5))
        # A transfer dated before either account opened.
        with self.assertRaises(ApiError) as e:
            st.save_transaction({"account_id": a, "date": self.day(-20), "payee": "Move", "amount": "-10",
                                 "transfer_account_id": b})
        self.assertTrue(str(e.exception).startswith("Savings opened on"))
        with self.assertRaises(ApiError):
            st.save_transaction({"account_id": b, "date": self.day(-35), "payee": "Move", "amount": "10",
                                 "transfer_account_id": a})
        st.save_transaction({"account_id": a, "date": self.day(-2), "payee": "Move", "amount": "-10", "transfer_account_id": b})
        # An entry already there from before (grandfathered) can still be changed without moving its date.
        st.db.execute("INSERT INTO transactions(account_id,date,payee,amount,created) VALUES(?,?,?,?,?)",
                      (a, self.day(-50), "Old", -100, "2026-01-01 00:00:00"))
        st.db.commit()
        old = st.q1("SELECT id FROM transactions WHERE payee='Old'")["id"]
        st.save_transaction({"account_id": a, "date": self.day(-50), "payee": "Old one", "amount": "-1"}, old)
        # A transfer to another environment's account, dated before that one opened: refused before
        # either side is written (this side isn't saved alone).
        uid = self.system.create_user("alex", self.GOOD, "", True)
        biz = self.system.create_env(uid, "Business")
        bst = self.system.store(biz)
        late = bst.save_account({"name": "Business checking", "type": "Checking", "opening_balance": "0",
                                 "opening_date": self.day(-5)})
        lid = self.system.request_link(uid, 1, a, biz, late)
        self.system.approve_link(uid, lid, late)
        n = self.count("transactions")
        with self.assertRaises(ApiError) as e:
            self.system.cross_transfer(1, {"account_id": a, "date": self.day(-8), "payee": "To the business",
                                           "amount": "-20", "xlink_id": lid})
        self.assertTrue(str(e.exception).startswith("Business checking opened on"))
        self.assertEqual((self.count("transactions"), bst.q1("SELECT COUNT(*) n FROM transactions")["n"]), (n, 0))
        self.system.cross_transfer(1, {"account_id": a, "date": self.day(-1), "payee": "To the business",
                                       "amount": "-20", "xlink_id": lid})
        self.assertEqual(bst.q1("SELECT COUNT(*) n FROM transactions")["n"], 1)

    def test_an_import_shows_rows_before_the_opening_date_as_errors(self):
        st = self.st
        a = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "100", "opening_date": self.day(-30)})
        rows = [{"date": self.day(-40), "amount": -500, "payee": "Too early", "memo": "", "fitid": "E1"},
                {"date": self.day(-3), "amount": -700, "payee": "In time", "memo": "", "fitid": "E2"}]
        plan = fileio.plan_import(st, a, rows)
        self.assertEqual([p["action"] for p in plan], ["error", "add"])
        self.assertIn("opened on", plan[0]["why"])
        r = fileio.apply_import(st, a, rows, plan, {0: "add"})          # (even when asked: never added)
        self.assertEqual((r["added"], r["not_imported"]), (1, 1))
        self.assertEqual([t["payee"] for t in st.transactions(account_id=a)], ["In time"])

    def test_moving_in_leaves_out_rows_before_the_opening_date(self):
        """Bringing everything in from another program into an account that opened later: the rows
        dated before it opened are left out and counted (not a half-done move-in)."""
        from moneyapp import migrate
        st = self.st
        a = st.save_account({"name": "Checking", "type": "Checking", "opening_balance": "100", "opening_date": "2026-03-01"})
        text = ("!Account\nNChecking\nTBank\n^\n!Type:Bank\n"
                "D02/10/2026\nT-40.00\nPToo early\n^\nD03/05/2026\nT-25.00\nPIn time\n^\n")
        data = base64.b64encode(text.encode()).decode()
        r = migrate.bring_in(st, [{"filename": "money.qif", "content": data}], {"Checking": {"to": str(a)}})
        self.assertEqual((r["added"], r.get("before_opening")), (1, 1))
        self.assertEqual([t["payee"] for t in st.transactions(account_id=a)], ["In time"])
        self.assertEqual(st.account(a)["balance"], 7500)

    # ----- card 16: every database checked before anything is touched --------------------------------
    def damaged_zip(self):
        import io as _io
        import zipfile
        buf = _io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:   # (correct CRCs: the zip itself is fine)
            z.writestr("moneythistle-backup.json", json.dumps({"version": "1.0.0"}))
            z.writestr("system.db", b"SQLite format 3\x00" + os.urandom(8000))
            z.writestr("money.db", b"SQLite format 3\x00" + os.urandom(8000))
        return buf.getvalue()

    def test_a_damaged_backup_is_refused_and_the_install_still_opens(self):
        from moneyapp.backup import check_backup
        self.system.create_user("alex", self.GOOD, "", True)
        self.acct("Checking")
        bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        bm.settings()
        blob = self.damaged_zip()
        check_backup(blob)                                               # (passes the zip's own checks)
        files = sorted(os.listdir(self.dir))
        with self.assertRaises(ApiError) as e:
            bm.restore_blob(blob)
        self.assertIn("That backup is damaged", str(e.exception))
        with self.assertRaises(ApiError):
            self.system.restore_bytes(blob)
        keep = lambda names: [x for x in names if x not in ("backups", "settings.json")]
        self.assertEqual(keep(sorted(os.listdir(self.dir))), keep(files))
        self.assertEqual([a["name"] for a in self.system.store(1).accounts()], ["Checking"])
        again = System(self.dir)                                         # (still opens from scratch)
        self.assertEqual([u["username"] for u in again.users()], ["alex"])
        self.assertEqual([a["name"] for a in again.store(1).accounts()], ["Checking"])
        again.close()

    def test_a_good_backup_still_restores(self):
        self.system.create_user("alex", self.GOOD, "", True)
        self.acct("Checking")
        snap = self.system.snapshot_bytes()
        self.acct("Later")
        self.system.restore_bytes(snap)
        self.assertEqual([a["name"] for a in self.system.store(1).accounts()], ["Checking"])

    def test_restore_on_the_command_line_into_a_damaged_folder(self):
        src = System(os.path.join(self.dir, "src"))
        src.create_user("alex", self.GOOD, "", True)
        src.store(1).save_account({"name": "Savings", "type": "Savings", "opening_balance": "9"})
        path = os.path.join(self.dir, "money-manual-20261222-120000.zip")
        with open(path, "wb") as f:
            f.write(src.snapshot_bytes())
        src.close()
        dest = os.path.join(self.dir, "dest")
        System(dest).close()
        for n in ("system.db", "money.db"):                              # (both live databases damaged)
            with open(os.path.join(dest, n), "wb") as f:
                f.write(b"SQLite format 3\x00" + os.urandom(6000))
        import sqlite3
        con = sqlite3.connect(os.path.join(dest, "system.db"))
        try:
            with self.assertRaises(sqlite3.DatabaseError):                # (MoneyThistle can't open it)
                con.execute("PRAGMA integrity_check").fetchall()
        finally:
            con.close()
        main = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "main.py")
        r = subprocess.run([sys.executable, main, "--restore", path, "--data", dest, "--port", "8196"],
                           capture_output=True, text=True, timeout=120, env=dict(os.environ, NO_SHORTCUTS="1"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Sign-ins in it: alex", r.stdout)
        aside = [n for n in os.listdir(dest) if n.startswith("damaged-")]
        self.assertEqual(len(aside), 1)                                  # (the damaged files are kept, moved aside)
        self.assertEqual(sorted(os.listdir(os.path.join(dest, aside[0]))), ["money.db", "system.db"])
        back = System(dest)
        self.assertEqual([a["name"] for a in back.store(1).accounts()], ["Savings"])
        self.assertEqual(back.backup_log(1)[0]["kind"], "restore")
        back.close()
        # A damaged backup into a damaged folder: refused, and the folder is left as it was.
        bad = os.path.join(self.dir, "money-manual-20261222-130000.zip")
        with open(bad, "wb") as f:
            f.write(self.damaged_zip())
        for n in ("system.db", "money.db"):
            with open(os.path.join(dest, n), "wb") as f:
                f.write(b"SQLite format 3\x00" + b"x" * 5000)
        r = subprocess.run([sys.executable, main, "--restore", bad, "--data", dest, "--port", "8196"],
                           capture_output=True, text=True, timeout=120, env=dict(os.environ, NO_SHORTCUTS="1"))
        self.assertEqual(r.returncode, 1)
        self.assertIn("That backup is damaged", r.stderr)
        self.assertEqual(len([n for n in os.listdir(dest) if n.startswith("damaged-")]), 1)
        with open(os.path.join(dest, "money.db"), "rb") as f:
            self.assertEqual(f.read(), b"SQLite format 3\x00" + b"x" * 5000)

    # ----- card 12: one first administrator -----------------------------------------------------------
    def test_parallel_setup_makes_one_administrator(self):
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        _app, base = MoneyTests._serve(self)
        n = 8
        gate, out = threading.Barrier(n), []

        def one(i):
            c = Client(base)
            gate.wait()
            try:
                c.call("POST", "/api/setup", {"username": f"admin{i}", "password": self.GOOD})
                out.append((200, None))
            except urllib.error.HTTPError as e:
                out.append((e.code, json.loads(e.read())["error"]))
        ts = [threading.Thread(target=one, args=(i,)) for i in range(n)]
        [t.start() for t in ts]
        [t.join(60) for t in ts]
        self.assertEqual(sorted(c for c, _ in out), [200] + [403] * (n - 1))
        self.assertEqual({m for c, m in out if c == 403}, {"MoneyThistle is already set up; sign in instead"})
        users = self.system.users()
        self.assertEqual((len(users), users[0]["is_admin"]), (1, 1))
        # The same straight into the system, without the server's first check.
        other = System(os.path.join(self.dir, "other"))
        gate2, res = threading.Barrier(n), []

        def direct(i):
            gate2.wait()
            try:
                res.append(other.create_user(f"p{i}", self.GOOD, "", True, only_first=True))
            except ApiError as e:
                res.append(str(e))
        ts = [threading.Thread(target=direct, args=(i,)) for i in range(n)]
        [t.start() for t in ts]
        [t.join(60) for t in ts]
        self.assertEqual(sum(isinstance(r, int) for r in res), 1)
        self.assertEqual(len(other.users()), 1)
        other.close()

    # ----- card 15: uploads checked before they're read, streamed under the cap ------------------------
    def upload(self, base, path, data, pw=None, client=None):
        h = {"X-HomeLedger": "1", "Content-Type": "application/octet-stream", "X-File-Name": "money-manual-x.zip"}
        if pw:
            h["X-Backup-Password"] = base64.b64encode(pw.encode()).decode()
        req = urllib.request.Request(base + path, data=data, method="POST", headers=h)
        try:
            with (client.opener if client else urllib.request.build_opener()).open(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def leftovers(self):
        return [n for n in os.listdir(self.dir) if n.startswith(".restore-upload-")]

    def test_an_unsigned_upload_is_refused_before_its_body_is_read(self):
        import socket
        self.serve()
        host, port = self.c.base.split("//")[1].split(":")
        s = socket.create_connection((host, int(port)), timeout=10)
        t0 = time.time()
        s.sendall((f"POST /api/backup/restore-upload HTTP/1.1\r\nHost: {host}:{port}\r\nX-HomeLedger: 1\r\n"
                   f"Content-Type: application/octet-stream\r\nContent-Length: {1900 * 1024 * 1024}\r\n\r\n").encode())
        got = b""
        while b"\r\n\r\n" not in got:
            chunk = s.recv(4096)
            if not chunk:
                break
            got += chunk
        s.close()
        self.assertTrue(got.startswith(b"HTTP/1.0 401") or got.startswith(b"HTTP/1.1 401"), got[:40])
        self.assertLess(time.time() - t0, 3)                          # (promptly: nothing was waited for)
        self.assertEqual(self.leftovers(), [])

    def test_restore_uploads_stream_under_the_cap_and_leave_no_temp_file(self):
        from unittest import mock
        from moneyapp import server as srv
        from moneyapp import crypt
        self.serve()
        self.acct("Checking")
        blob = crypt.encrypt(self.system.snapshot_bytes(), "a long backup password")
        self.acct("Later")
        # Signed in as the administrator: works, streamed into a temporary file that's then removed.
        code, r = self.upload(self.c.base, "/api/backup/restore-upload", blob, "a long backup password", self.c)
        self.assertEqual(code, 200, r)
        self.assertEqual([a["name"] for a in self.system.store(1).accounts()], ["Checking"])
        self.assertEqual(self.leftovers(), [])
        # Refused (a wrong password) and failed (something breaks part way): no temp file either.
        self.assertEqual(self.upload(self.c.base, "/api/backup/restore-upload", blob, "not the password", self.c)[0], 400)
        self.assertEqual(self.leftovers(), [])
        with mock.patch.object(BackupManager, "restore_blob", side_effect=RuntimeError("broke")):
            self.assertEqual(self.upload(self.c.base, "/api/backup/restore-upload", blob, "a long backup password", self.c)[0], 500)
        self.assertEqual(self.leftovers(), [])
        # Over the cap: refused (here as declared, before reading) ...
        with mock.patch.object(srv, "UPLOAD_CAP", 1000):
            code, r = self.upload(self.c.base, "/api/backup/restore-upload", blob, "a long backup password", self.c)
        self.assertEqual((code, r["error"]), (413, "That file is larger than 2 GB"))
        self.assertEqual(self.leftovers(), [])
        # ... and while streaming, counting what arrives: no more than the cap is ever read.
        import io as _io
        src, dest = _io.BytesIO(b"x" * 50000), _io.BytesIO()
        with self.assertRaises(ApiError) as e:
            srv.stream_upload(src, 50000, dest, cap=10000)
        self.assertEqual(e.exception.status, 413)
        self.assertLessEqual(src.tell(), 10001)
        self.assertLessEqual(len(dest.getvalue()), 10000)
        with self.assertRaises(ApiError):                              # (an upload that stops short)
            srv.stream_upload(_io.BytesIO(b"abc"), 10, _io.BytesIO())
        # Not an administrator: refused before reading.
        kim = self.system.create_user("kim", "tulip-vase-77")
        k = Client(self.c.base)
        k.call("POST", "/api/login", {"username": "kim", "password": "tulip-vase-77"})
        self.assertEqual(self.upload(self.c.base, "/api/backup/restore-upload", blob, "a long backup password", k)[0], 403)
        self.assertTrue(kim)
        self.assertEqual(self.leftovers(), [])

    def test_the_setup_restore_upload_streams_too(self):
        from moneyapp import crypt
        src = System(os.path.join(self.dir, "old"))
        src.create_user("alex", self.GOOD, "", True)
        blob = crypt.encrypt(src.snapshot_bytes(), "a long backup password")
        src.close()
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        _app, base = MoneyTests._serve(self)
        self.assertEqual(self.upload(base, "/api/setup/restore-upload", blob, "wrong")[0], 400)
        self.assertEqual(self.leftovers(), [])
        code, r = self.upload(base, "/api/setup/restore-upload", blob, "a long backup password")
        self.assertEqual((code, r["people"]), (200, ["alex"]))
        self.assertEqual(self.leftovers(), [])
        # Set up now: the door is shut before anything is read.
        self.assertEqual(self.upload(base, "/api/setup/restore-upload", blob, "a long backup password")[0], 403)
        self.assertEqual(self.leftovers(), [])

    # ----- card 20: a backup's scrypt settings ----------------------------------------------------------
    def test_unreasonable_key_settings_get_the_clean_refusal(self):
        import struct
        from unittest import mock
        from moneyapp import crypt
        good = crypt.encrypt(b"PK hello", "a long backup password")
        for n, r in ((2 ** 20, 32), (3, 8), (0, 8)):
            blob = crypt.MAGIC + struct.pack(">III", n, r, 1) + good[len(crypt.MAGIC) + 12:]
            with mock.patch("hashlib.scrypt", side_effect=AssertionError("scrypt must not run")):
                with self.assertRaises(ApiError) as e:
                    crypt.decrypt(blob, "a long backup password")
            self.assertEqual((str(e.exception), e.exception.status), (crypt.DAMAGED, 400), (n, r))
        # In the pre-setup window too: a clean 400, never a 500 or the library's own words.
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        _app, base = MoneyTests._serve(self)
        for n, r in ((2 ** 20, 32), (3, 8), (0, 8)):
            blob = crypt.MAGIC + struct.pack(">III", n, r, 1) + good[len(crypt.MAGIC) + 12:]
            self.assertEqual(self.upload(base, "/api/setup/restore-upload", blob, "a long backup password"),
                             (400, {"error": crypt.DAMAGED}))
        # The app's own settings, and other sane ones another version might write, still decrypt.
        self.assertEqual(crypt.decrypt(good, "a long backup password"), b"PK hello")
        for n, r, p in ((2 ** 14, 8, 1), (2 ** 16, 8, 1), (2 ** 15, 4, 2)):
            with mock.patch.object(crypt, "N", n), mock.patch.object(crypt, "R", r), mock.patch.object(crypt, "P", p):
                blob = crypt.encrypt(b"PK other", "a long backup password")
            self.assertEqual(crypt.decrypt(blob, "a long backup password"), b"PK other")

    # ----- card 17: a user name nobody has takes as long ------------------------------------------------
    def test_a_missing_user_name_still_checks_a_password(self):
        from unittest import mock
        from moneyapp import system as sysmod
        self.system.create_user("alex", self.GOOD, "", True)
        seen = []
        real = sysmod.check_password

        def spy(pw, stored):
            seen.append(stored)
            return real(pw, stored)
        msgs = []
        with mock.patch.object(sysmod, "check_password", spy), mock.patch.object(sysmod.time, "sleep"):
            for name in ("nobody", "alex"):
                with self.assertRaises(ApiError) as e:
                    self.system.login(name, "wrong password here")
                msgs.append((str(e.exception), e.exception.status))
        self.assertEqual(msgs[0], msgs[1])
        self.assertEqual(msgs[0], ("Wrong user name or password", 401))
        self.assertEqual(seen[0], sysmod.DUMMY_HASH)                    # (the nobody try: the dummy hash)
        self.assertNotEqual(seen[1], sysmod.DUMMY_HASH)
        # Even if the dummy check said yes, a name nobody has never signs in.
        with mock.patch.object(sysmod, "check_password", lambda pw, stored: True), mock.patch.object(sysmod.time, "sleep"):
            with self.assertRaises(ApiError) as e:
                self.system.login("nobody", "anything")
            self.assertEqual(str(e.exception), "Wrong user name or password")

    # ----- card 18: the password rules ----------------------------------------------------------------
    def refuse(self, pw, rules=None):
        from moneyapp import passwords
        with self.assertRaises(ApiError, msg=pw) as e:
            passwords.check_new_password(pw, rules)
        self.assertNotIn(pw.lower(), str(e.exception).lower())       # (never repeats the password)
        return str(e.exception)

    def test_keyboard_runs(self):
        from moneyapp import passwords as p
        self.assertTrue(p.has_keyboard_run("qwertyuiopas"))
        for run in ("qwer", "trew", "asdf", "fdsa", "ZXCV", "uiop",       # QWERTY, both ways, any case
                    "aoeu", "htns", "snth", "pyfg",                       # Dvorak
                    "arst", "tsra", "neio", "wfpg",                       # Colemak
                    "azer", "qsdf", "wxcv",                               # AZERTY
                    "tzui", "yxcv", "iuzt",                               # QWERTZ
                    "90-=", "=-09", "5678", "`123"):                      # the number row
            self.assertTrue(p.has_keyboard_run(run), run)
            self.assertEqual(self.refuse(f"lantern{run}orchard"), p.KEYBOARD, run)   # (inside a longer password)
        for fine in ("qwe", "lantern-orchard-47", "quietmeadows", "tulip-vase-77", "qaws", "1357"):
            self.assertFalse(p.has_keyboard_run(fine), fine)

    def test_repeats(self):
        from moneyapp import passwords as p
        for bad in ("lanternooorchard", "lanternAaAorchard", "lantern-777-x"):
            self.assertEqual(self.refuse(bad), p.REPEATS, bad)
        for fine in ("lanternoorchard", "lantern-a-a-a-47", "balloon-tulip-7"):
            self.assertFalse(p.has_repeat(fine), fine)
        p.check_new_password("lanternoorchard")

    def test_sequences(self):
        from moneyapp import passwords as p
        for run in ("abcd", "wxyz", "dcba", "ZYXW", "1234", "9876", "3456"):
            self.assertTrue(p.has_sequence(run), run)
        for bad in ("lanternabcdx", "lanternwxyzx", "lanterndcbax"):
            self.assertEqual(self.refuse(bad), p.SEQUENCE, bad)
        for wrap in ("yzab", "zabc", "8901", "9012", "abc9", "abce", "13579"):
            self.assertFalse(p.has_sequence(wrap), wrap)                  # (no wraparound, no gaps)
        p.check_new_password("lanternyzabx-7")

    def test_the_options_and_the_minimum_length(self):
        from moneyapp import passwords as p
        # Off by default: no symbol, number or capital needed.
        self.assertEqual(self.system.password_rules(), p.DEFAULT_RULES)
        p.check_new_password("lanternorchardfig")
        for k, missing, ok in (("symbol", "lanternorchard47", "lantern-orchard47"), ("number", "lantern-orchard", "lantern-orchard7"),
                               ("upper", "lantern-orchard-47", "Lantern-orchard-47"), ("lower", "LANTERN-ORCHARD-47", "LANTERN-orchard-47")):
            self.assertEqual(self.refuse(missing, {k: True}), p.NEEDS[k], k)
            p.check_new_password(ok, {k: True})
        # The minimum: what the administrator set, never below 8.
        self.assertEqual(self.refuse("tulip-vase-77", {"min_length": 14}), "Passwords need at least 14 characters")
        p.check_new_password("kiwi-47x", {"min_length": 8})
        self.assertEqual(self.refuse("kiwi-4x", {"min_length": 5}), "Passwords need at least 8 characters")
        for bad in (7, 0, "twelve", 129):
            with self.assertRaises(ApiError):
                self.system.set_password_rules({"min_length": bad})
        self.assertEqual(self.system.set_password_rules({"min_length": "10", "number": True})["min_length"], 10)
        with self.assertRaises(ApiError) as e:
            self.system.create_user("kim", "lantern-orchard")             # (the installation's own options apply)
        self.assertEqual(str(e.exception), p.NEEDS["number"])
        self.system.create_user("kim", "fig-tree-47")                  # (10 is enough now)

    def test_the_rules_through_the_screens(self):
        from moneyapp import passwords as p
        self.serve()
        me = self.c.call("GET", "/api/me")
        self.assertEqual(me["password_rules"], p.DEFAULT_RULES)
        self.assertEqual(self.c.call("GET", "/api/meta")["password_min"], 12)
        r = self.c.call("PUT", "/api/admin/password-rules", {"min_length": 9, "symbol": True}, env=1)
        self.assertEqual(r, dict(p.DEFAULT_RULES, min_length=9, symbol=True))
        self.assertEqual(self.c.call("GET", "/api/meta")["password_min"], 9)
        self.assertEqual(self.c.status("PUT", "/api/admin/password-rules", {"min_length": 7}, env=1), 400)
        kim = self.system.create_user("kim", "fig-tree!-47")
        k = Client(self.c.base)
        k.call("POST", "/api/login", {"username": "kim", "password": "fig-tree!-47"})
        self.assertEqual(k.status("PUT", "/api/admin/password-rules", {"min_length": 8}, env=1), 403)
        self.assertTrue(kim)
        # Grandfathered: a password that breaks the rules still signs in; changing to another is refused.
        from moneyapp.system import hash_password
        self.system.exec("UPDATE users SET pw_hash=? WHERE id=?", (hash_password("qwerty-aaa"), kim))
        k = Client(self.c.base)
        k.call("POST", "/api/login", {"username": "kim", "password": "qwerty-aaa"})
        try:
            k.call("PUT", "/api/me", {"current_password": "qwerty-aaa", "password": "lantern-asdf!"}, env=1)
            self.fail("accepted a keyboard run")
        except urllib.error.HTTPError as e:
            self.assertEqual((e.code, json.loads(e.read())["error"]), (400, p.KEYBOARD))
        k.call("PUT", "/api/me", {"current_password": "qwerty-aaa", "password": "lantern-orchard-47!"}, env=1)

    # ----- item 9: the release workflow's list check signs in --------------------------------------------
    def test_the_release_list_check_sends_the_workflow_token(self):
        import io as _io
        import textwrap
        from unittest import mock
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        lines = open(os.path.join(root, ".github", "workflows", "release.yml"), encoding="utf-8").read().split("\n")
        i = next(n for n, l in enumerate(lines) if l.strip() == "- name: Common-password list is current")
        step = lines[i:i + 30]
        self.assertIn("GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}", [l.strip() for l in step])
        start = next(n for n, l in enumerate(lines) if l.strip() == "python - <<'PY'")
        end = next(n for n in range(start + 1, len(lines)) if lines[n].strip() == "PY")
        script = textwrap.dedent("\n".join(lines[start + 1:end]))
        seen = []

        class Resp(_io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False
        _header, entries = _blocklist_tool().passwords.read_list()

        def fake(req, timeout=None):
            seen.append((req.full_url, dict(req.header_items())))
            if req.full_url.startswith("https://api.github.com/"):
                return Resp(json.dumps([{"sha": "0" * 40}]).encode())
            return Resp("".join(e + "\n" for e in entries).encode())
        here = os.getcwd()
        os.chdir(root)
        try:
            with mock.patch.object(urllib.request, "urlopen", fake), mock.patch.dict(os.environ, {"GITHUB_TOKEN": "t0ken"}), \
                    mock.patch.object(sys, "stdout", _io.StringIO()):
                with self.assertRaises(SystemExit) as e:
                    exec(compile(script, "release.yml", "exec"), {"__name__": "__main__"})
        finally:
            os.chdir(here)
        self.assertEqual(e.exception.code, 0)                              # (the same check: identical lists pass)
        api = [h for u, h in seen if u.startswith("https://api.github.com/")]
        raw = [h for u, h in seen if not u.startswith("https://api.github.com/")]
        self.assertEqual([h.get("Authorization") for h in api], ["Bearer t0ken"])
        self.assertTrue(raw and all("Authorization" not in h for h in raw))   # (the token only goes to the API)


class ImportsPackageTests(unittest.TestCase):
    """The imports package (1.0.35 audit cards 1 to 11), Mike's decisions of 2026-12-22."""
    setUp, tearDown, day, cat = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat
    serve, req = RegisterActionTests.serve, RegisterActionTests.req

    def acct(self, name="Checking", typ="Checking"):
        return self.st.save_account({"name": name, "type": typ, "opening_balance": "1000", "opening_date": "2026-01-01"})

    def rows(self, aid):
        return self.st.q("SELECT * FROM transactions WHERE account_id=? ORDER BY id", (aid,))

    def preview(self, aid, text, filename="bank.csv", **k):
        return self.req("POST", "/api/import", dict({"account_id": aid, "text": text, "filename": filename,
                                                     "preview": True, "lang": "en"}, **k))[0]

    def commit(self, aid, text, pv, filename="bank.csv", **k):
        return self.req("POST", "/api/import", dict({"account_id": aid, "text": text, "filename": filename, "choices": {},
                                                     "lang": "en", "reviewed": pv["reviewed"]}, **k))[0]

    @staticmethod
    def app_js():
        return open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "moneyapp", "static", "app.js"),
                    encoding="utf-8").read()

    # ----- card 1: the date order, decided once per file --------------------------------------------
    PT = "Data;Descrição;Valor\n01/12/2026;Mercado;-10,00\n05/12/2026;Padaria;-5,00\n13/12/2026;Farmácia;-7,50\n"

    def test_a_portuguese_csv_reads_every_date_day_first(self):
        got = fileio.read_csv(self.PT)
        self.assertEqual([r["date"] for r in got["rows"]], ["2026-12-01", "2026-12-05", "2026-12-13"])
        self.assertEqual((got["dates"]["order"], got["dates"]["why"]), ("dmy", "file"))
        # A month-first file still reads month first, the whole file.
        us = "Date,Description,Amount\n12/01/2026,A,-1\n12/05/2026,B,-2\n12/13/2026,C,-3\n"
        got = fileio.read_csv(us)
        self.assertEqual([r["date"] for r in got["rows"]], ["2026-12-01", "2026-12-05", "2026-12-13"])
        self.assertEqual(got["dates"]["order"], "mdy")
        # Dates that don't say: the headings' language, then the Date style setting, then the language.
        amb = "Date,Description,Amount\n12/01/2026,A,-1\n12/05/2026,B,-2\n"
        self.assertEqual(fileio.read_csv(amb, hints={"lang": "en"})["rows"][0]["date"], "2026-12-01")
        self.assertEqual(fileio.read_csv(amb, hints={"lang": "fr"})["rows"][0]["date"], "2026-01-12")
        self.assertEqual(fileio.read_csv(amb, hints={"lang": "fr", "date_style": "us"})["dates"]["why"], "setting")
        self.assertEqual(fileio.read_csv(amb, hints={"lang": "en", "date_style": "uk"})["rows"][0]["date"], "2026-01-12")
        pt_amb = "Data;Descrição;Valor\n01/12/2026;Mercado;-10,00\n05/12/2026;Padaria;-5,00\n"
        self.assertEqual(fileio.read_csv(pt_amb, hints={"lang": "en"})["dates"], {"order": "dmy", "why": "headings",
                         "sample": "01/12/2026", "sample_read": "2026-12-01"})
        # QIF the same way: one order for the whole file.
        qif = "!Type:Bank\nD01/12/2026\nT-1.00\nPA\n^\nD13/12/2026\nT-2.00\nPB\n^\n"
        self.assertEqual([r["date"] for r in fileio.read_qif(qif)["rows"]], ["2026-12-01", "2026-12-13"])

    def test_the_date_order_is_shown_in_review_changeable_and_remembered(self):
        self.serve()
        chk = self.acct()
        amb = "Date,Description,Amount\n12/01/2026,A,-1\n12/05/2026,B,-2\n"
        pv = self.preview(chk, amb)
        self.assertEqual((pv["dates"]["order"], pv["dates"]["why"], pv["dates"]["sample_read"]), ("mdy", "language", "2026-12-01"))
        self.assertEqual(self.preview(chk, amb, lang="pt")["dates"]["order"], "dmy")
        # Changed on the columns screen and remembered with the columns for these headings.
        cols = pv["csv"]["mapping"]
        pv2 = self.preview(chk, amb, mapping=cols, date_order="dmy")
        self.assertEqual((pv2["dates"]["why"], pv2["plan"][0]["date"]), ("chosen", "2026-01-12"))
        out = self.commit(chk, amb, pv2, mapping=cols, date_order="dmy", remember=True)
        self.assertEqual(out["added"], 2)
        self.assertEqual({r["date"] for r in self.rows(chk)}, {"2026-01-12", "2026-05-12"})
        again = self.preview(chk, amb.replace("-1\n", "-9\n"))
        self.assertEqual((again["dates"]["order"], again["dates"]["why"]), ("dmy", "remembered"))
        # The review shows it under Check the columns; the columns screen and a QIF's review change it.
        js = self.app_js()
        self.assertIn("${importDatesLine(pv)}", js)
        self.assertLess(js.index('id="impCols"'), js.index("${importDatesLine(pv)}"))
        self.assertIn('id="mapOrder"', js)
        self.assertIn('id="impOrder"', js)

    # ----- card 2: a split row compared with a split group's total --------------------------------
    QIF_SPLIT = ("!Type:Bank\nD12/10/2026\nT-40.00\nPMarket\nSGroceries\n$-25.00\nSDining Out\n$-15.00\n^\n")

    def test_a_split_qif_imported_twice_is_one_group(self):
        self.serve()
        chk = self.acct()
        for n in range(2):
            pv = self.preview(chk, self.QIF_SPLIT, "bank.qif")
            self.assertEqual(pv["plan"][0]["action"], "add" if n == 0 else "skip")
            self.commit(chk, self.QIF_SPLIT, pv, "bank.qif")
        rows = self.rows(chk)
        self.assertEqual((len(rows), len({r["group_id"] for r in rows}), sum(r["amount"] for r in rows)), (2, 1, -4000))
        self.assertTrue(rows[0]["group_id"])

    def test_two_identical_split_purchases_in_one_file_both_land(self):
        chk = self.acct()
        two = self.QIF_SPLIT * 2
        got = fileio.import_rows(self.st, chk, fileio.parse_qif(two))
        self.assertEqual(got["added"], 2)
        rows = self.rows(chk)
        self.assertEqual((len(rows), len({r["group_id"] for r in rows})), (4, 2))
        # And the file again: each one is already there, one for one.
        self.assertEqual(fileio.import_rows(self.st, chk, fileio.parse_qif(two))["skipped"], 2)
        self.assertEqual(len(self.rows(chk)), 4)

    # ----- card 3: the commit carries out the plan that was reviewed ---------------------------------
    def test_a_match_whose_entry_was_deleted_meanwhile_writes_nothing(self):
        self.serve()
        chk = self.acct()
        tid = self.st.save_transaction({"account_id": chk, "date": "2026-12-01", "payee": "Store", "amount": "-50"})
        text = "Date,Payee,Amount\n2026-12-03,Store #5,-50.00\n2026-12-04,Cafe,-3.00\n"
        pv = self.preview(chk, text)
        self.assertEqual([p["action"] for p in pv["plan"]], ["match", "add"])
        self.st.delete_transaction(tid)   # (in another session, between the review and Import these)
        before = self.st.q("SELECT * FROM transactions ORDER BY id")
        out = self.commit(chk, text, pv)
        self.assertTrue(out["changed"])
        self.assertEqual([p["action"] for p in out["plan"]], ["add", "add"])   # (the refreshed review)
        self.assertEqual(self.st.q("SELECT * FROM transactions ORDER BY id"), before)
        # Imported from the refreshed review: as it now says.
        self.assertEqual(self.commit(chk, text, out)["added"], 2)

    def test_a_vanished_target_never_turns_into_an_added_entry(self):
        chk = self.acct()
        tid = self.st.save_transaction({"account_id": chk, "date": "2026-12-01", "payee": "Store", "amount": "-50"})
        rows = fileio.parse_csv("Date,Payee,Amount\n2026-12-03,Store #5,-50.00\n2026-12-04,Cafe,-3.00\n")
        plan = fileio.plan_import(self.st, chk, rows)
        self.st.delete_transaction(tid)
        n = len(self.rows(chk))
        with self.assertRaises(fileio.ImportChanged):
            with self.st.atomic():
                fileio.apply_import(self.st, chk, rows, plan)
        self.assertEqual(len(self.rows(chk)), n)        # (not even the Cafe line before it)
        self.assertFalse(self.st.db.in_transaction)

    def test_a_row_before_the_opening_date_is_never_written_whatever_is_chosen(self):
        chk = self.acct()
        rows = fileio.parse_csv("Date,Payee,Amount\n2025-06-01,Old,-5.00\n2026-12-04,Cafe,-3.00\n")
        plan = fileio.plan_import(self.st, chk, rows)
        self.assertEqual([p["action"] for p in plan], ["error", "add"])
        for want in ("add", "skip"):
            got = fileio.apply_import(self.st, chk, rows, [p for p in plan if p["action"] == "error"], {0: want})
            self.assertEqual((got["not_imported"], got["skipped"], got["added"]), (1, 0, 0))
        self.assertEqual(len(self.rows(chk)), 0)

    # ----- card 4: one list, exact likenesses first --------------------------------------------------
    def test_nova_probe_in_both_line_orders(self):
        for lines in (["2026-12-03,Store #5,-50.00", "2026-12-01,Store,-50.00"],
                      ["2026-12-01,Store,-50.00", "2026-12-03,Store #5,-50.00"]):
            st = self.st
            chk = self.acct(f"Checking {lines[0][8:10]}")
            st.save_transaction({"account_id": chk, "date": "2026-12-01", "payee": "Store", "amount": "-50"})
            text = "Date,Payee,Amount\n" + "\n".join(lines) + "\n"
            plan = fileio.plan_import(st, chk, fileio.parse_csv(text))
            by = {p["payee"]: p["action"] for p in plan}
            self.assertEqual(by, {"Store": "skip", "Store #5": "add"}, lines)
            got = fileio.import_rows(st, chk, fileio.parse_csv(text))
            self.assertEqual((got["skipped"], got["added"], len(self.rows(chk))), (1, 1, 2), lines)

    # ----- card 5: a minus after the number ------------------------------------------------------------
    def test_a_trailing_minus_reads_as_negative_in_csv_and_qif(self):
        from moneyapp.store import to_cents
        csv_rows = fileio.parse_csv("Date,Payee,Amount\n2026-12-01,A,59.99-\n2026-12-02,B,(59.99)\n2026-12-03,C,-59.99\n"
                                    "2026-12-04,D,59.99\n")
        self.assertEqual([r["amount"] for r in csv_rows], [-5999, -5999, -5999, 5999])
        qif = "!Type:Bank\nD12/01/2026\nT59.99-\nPA\n^\nD12/02/2026\nT(59.99)\nPB\n^\nD12/03/2026\nT-59.99\nPC\n^\n"
        self.assertEqual([r["amount"] for r in fileio.parse_qif(qif)], [-5999, -5999, -5999])
        for text, cents in (("59,99-", -5999), ("$1,234.56-", -123456), ("R$ 1.234,56", 123456), ("(1.234,56)", -123456),
                            ("+5.00", 500), ("$-5", -500)):
            self.assertEqual(to_cents(text, strict=False), cents, text)

    # ----- card 6: rows that aren't entries, skipped where it can be seen --------------------------
    def test_a_repeated_header_and_a_total_line_are_skipped_and_reported(self):
        self.serve()
        chk = self.acct()
        text = ("Date,Payee,Amount\n2026-12-01,A,-1.00\n\nDate,Payee,Amount\n2026-12-02,B,-2.00\nTotal,,-3.00\n")
        pv = self.preview(chk, text)
        self.assertEqual([p["payee"] for p in pv["plan"]], ["A", "B"])
        self.assertEqual(pv["skipped_rows"], [{"line": 4, "reason": "The headings again", "text": "Date,Payee,Amount"},
                                              {"line": 6, "reason": "A total or balance line", "text": "Total,,-3.00"}])
        out = self.commit(chk, text, pv)
        self.assertEqual((out["added"], out["rows_skipped"], out["not_imported"]), (2, 2, 0))
        # A dozen of them: still read, each listed with its line and why.
        many = "Date,Payee,Amount\n" + "".join(f"2026-12-{d:02},P{d},-1.00\nTotal,,-{d}.00\n" for d in range(1, 13))
        got = fileio.read_csv(many)
        self.assertEqual((len(got["rows"]), len(got["skipped"])), (12, 12))
        self.assertEqual([s["line"] for s in got["skipped"]], list(range(3, 26, 2)))
        # Nothing readable at all: refused plainly.
        with self.assertRaises(ApiError) as e:
            fileio.read_csv("Date,Payee,Amount\nTotal,,-3.00\nnot a date,X,1\n")
        self.assertIn("Nothing in this file could be read as an entry", str(e.exception))
        # The review folds them away, grouped by why when there are many, the text in a capped area.
        js = self.app_js()
        self.assertIn('<details class="imp-skipped small">', js)
        self.assertIn("rows skipped`", js)
        self.assertIn("max-height:24vh;overflow:auto", js)

    # ----- card 7: the app's own export comes back with its marks and splits ----------------------
    def test_export_keeps_status_and_splits_through_a_reimport(self):
        st = self.st
        chk = self.acct()
        tid = st.save_transaction({"account_id": chk, "date": "2026-12-01", "payee": "Rent", "amount": "-900"})
        st.db.execute("UPDATE transactions SET status='R' WHERE id=?", (tid,))
        st.db.commit()
        st.save_split({"account_id": chk, "date": "2026-12-05", "payee": "Big store", "lines": [
            {"amount": "-50", "category_id": self.cat("Groceries")}, {"amount": "-30", "category_id": self.cat("Household")}]})
        text = fileio.export_csv(st, chk)
        self.assertIn("Split group", text.splitlines()[0])
        fresh = st.save_account({"name": "Fresh", "type": "Checking", "opening_balance": "0", "opening_date": "2026-01-01"})
        got = fileio.import_rows(st, fresh, fileio.parse_csv(text))
        self.assertEqual(got["added"], 2)
        rows = self.rows(fresh)
        rent = next(r for r in rows if r["payee"] == "Rent")
        self.assertEqual(rent["status"], "R")
        parts = [r for r in rows if r["payee"] == "Big store"]
        self.assertEqual(len(parts), 2)
        self.assertEqual(len({r["group_id"] for r in parts}), 1)
        self.assertTrue(parts[0]["group_id"])
        self.assertEqual(sorted((r["amount"], r["category_id"]) for r in parts),
                         [(-5000, self.cat("Groceries")), (-3000, self.cat("Household"))])

    # ----- card 8: a loan's escrow account comes along, or its link is dropped on purpose -----------
    def test_moving_a_loan_without_its_escrow_account_asks_and_says_what_happened(self):
        from moneyapp import loans, moveacct
        sy = self.system
        me = sy.create_user("alex", "long-password-1")
        home = sy.create_env(me, "Household")
        p = sy.store(1)
        chk = p.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000", "opening_date": "2026-01-01"})
        esc = p.save_account({"name": "Escrow", "type": "Savings", "opening_balance": "0", "opening_date": "2026-01-01"})
        lid = loans.save(p, {"name": "Mortgage", "original_amount": "200000", "apr": "6", "payments_per_year": 12,
                             "num_payments": 360, "first_payment": "2027-01-01", "escrow": "300",
                             "escrow_account_id": esc, "pay_from_account_id": chk})
        self.assertEqual(p.q1("SELECT escrow FROM loans WHERE account_id=?", (lid,))["escrow"], 30000)
        plan = moveacct.plan(sy, me, 1, home, [lid, chk])
        self.assertEqual(plan["escrow_left_behind"], [{"loan": "Mortgage", "escrow": "Escrow", "moving": "loan"}])
        with self.assertRaises(ApiError) as e:
            moveacct.move(sy, me, 1, home, [lid, chk])
        self.assertIn("drop the escrow link", str(e.exception))
        self.assertEqual(len(sy.store(home).accounts()), 0)               # (nothing moved)
        out = moveacct.move(sy, me, 1, home, [lid, chk], drop_escrow=True)
        self.assertEqual(out["escrow_links_dropped"], [{"loan": "Mortgage", "escrow": "Escrow", "moving": "loan"}])
        h = sy.store(home)
        loan = h.q1("SELECT * FROM loans")
        self.assertIsNone(loan["escrow_account_id"])
        self.assertEqual(loan["escrow"], 30000)
        self.assertEqual([a["name"] for a in p.accounts()], ["Escrow"])
        # The move screen shows the choice, and its result says what happened.
        js = self.app_js()
        self.assertIn('id="dropEscrow"', js)
        self.assertIn("drop_escrow:", js)
        self.assertIn("Escrow link dropped for", js)

    def test_a_loan_moved_with_its_escrow_account_keeps_the_link(self):
        from moneyapp import loans, moveacct
        sy = self.system
        me = sy.create_user("alex", "long-password-1")
        home = sy.create_env(me, "Household")
        p = sy.store(1)
        chk = p.save_account({"name": "Checking", "type": "Checking", "opening_balance": "5000", "opening_date": "2026-01-01"})
        esc = p.save_account({"name": "Escrow", "type": "Savings", "opening_balance": "0", "opening_date": "2026-01-01"})
        lid = loans.save(p, {"name": "Mortgage", "original_amount": "200000", "apr": "6", "payments_per_year": 12,
                             "num_payments": 360, "first_payment": "2027-01-01", "escrow": "300",
                             "escrow_account_id": esc, "pay_from_account_id": chk})
        self.assertEqual(moveacct.plan(sy, me, 1, home, [lid, chk, esc])["escrow_left_behind"], [])
        out = moveacct.move(sy, me, 1, home, [lid, chk, esc])
        self.assertEqual(out["escrow_links_dropped"], [])
        h = sy.store(home)
        self.assertEqual(h.q1("SELECT escrow_account_id FROM loans")["escrow_account_id"],
                         next(a["id"] for a in h.accounts() if a["name"] == "Escrow"))

    # ----- card 9: UTF-16 files, and a plain refusal when the encoding can't be read ------------------
    def test_a_utf16_csv_moves_in_and_an_unreadable_one_says_why(self):
        from moneyapp import migrate
        text = "Account,Date,Payee,Amount\r\nChecking,2026-12-01,Shop,-5.00\r\nChecking,2026-12-02,Cafe,-3.00\r\n"
        plain = migrate.read([{"filename": "export.csv", "content": base64.b64encode(text.encode()).decode()}])
        for raw in (text.encode("utf-16"), text.encode("utf-16-le"), text.encode("utf-16-be")):
            got = migrate.read([{"filename": "export.csv", "content": base64.b64encode(raw).decode()}])
            self.assertEqual(got["accounts"]["Checking"]["rows"], plain["accounts"]["Checking"]["rows"])
        out = migrate.bring_in(self.st, [{"filename": "export.csv", "content": base64.b64encode(text.encode("utf-16")).decode()}], {})
        self.assertEqual(out["added"], 2)
        bad = b"Account,Date,Amount\r\nChecking,\x00\x00\x002026-12-01\x00,5\x00\x00\r\n"
        with self.assertRaises(ApiError) as e:
            migrate.read([{"filename": "export.csv", "content": base64.b64encode(bad).decode()}])
        self.assertIn("text encoding couldn't be read", str(e.exception))
        self.assertNotIn("column", str(e.exception))

    # ----- card 10: a split amount that can't be read, in a move-in ---------------------------------
    def test_a_bad_split_amount_in_a_move_in_lands_unsplit_and_is_reported(self):
        from moneyapp import migrate
        qif = ("!Option:AutoSwitch\n!Account\nNChecking\nTBank\n^\nNSavings\nTBank\n^\n!Clear:AutoSwitch\n"
               "!Account\nNChecking\nTBank\n^\n!Type:Bank\nD12/01/2026\nT-40.00\nPMarket\nSGroceries\n$-25.00\n"
               "SDining Out\n$abc\n^\nD12/02/2026\nT-10.00\nPShop\nLGroceries\n^\n"
               "!Account\nNSavings\nTBank\n^\n!Type:Bank\nD12/03/2026\nT100.00\nPDeposit\nLSalary\n^\n")
        files = [{"filename": "everything.qif", "content": base64.b64encode(qif.encode()).decode()}]
        pv = migrate.preview(self.st, files)
        self.assertEqual((sorted(a["name"] for a in pv["accounts"]), pv["unsplit"]), (["Checking", "Savings"], 1))
        out = migrate.bring_in(self.st, files, {})
        self.assertEqual((out["accounts"], out["added"], out["unsplit"]), (2, 3, 1))
        chk = next(a["id"] for a in self.st.accounts() if a["name"] == "Checking")
        market = [r for r in self.rows(chk) if r["payee"] == "Market"]
        self.assertEqual((len(market), market[0]["amount"], market[0]["group_id"]), (1, -4000, None))
        js = self.app_js()
        self.assertIn("prev.unsplit", js)
        self.assertIn("r.unsplit", js)

    # ----- card 11: OFX 1.02 without closing tags ---------------------------------------------------
    OFX_OPEN = ("OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n"
                "<BANKACCTFROM><BANKID>000000000<ACCTID>0000004321<ACCTTYPE>CHECKING</BANKACCTFROM>\n<BANKTRANLIST>\n"
                "<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261210<TRNAMT>-23.40<FITID>OPEN-1<NAME>CORNER CAFE<MEMO>coffee\n"
                "<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261211<TRNAMT>100.00<FITID>OPEN-2<NAME>REFUND\n"
                "</BANKTRANLIST><LEDGERBAL><BALAMT>1076.60<DTASOF>20261212</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n")

    def test_ofx_with_unclosed_transactions_reads_like_the_closed_version(self):
        closed = self.OFX_OPEN.replace("<MEMO>coffee\n", "<MEMO>coffee</STMTTRN>\n").replace("<NAME>REFUND\n", "<NAME>REFUND</STMTTRN>\n")
        rows, info = fileio.parse_ofx(self.OFX_OPEN)
        self.assertEqual([(r["fitid"], r["amount"], r["payee"], r["memo"]) for r in rows],
                         [("OPEN-1", -2340, "CORNER CAFE", "coffee"), ("OPEN-2", 10000, "REFUND", "")])
        self.assertEqual(info, {"balance": 107660, "balance_date": "2026-12-12", "account_last4": "4321"})
        self.assertEqual(fileio.parse_ofx(closed), (rows, info))
        chk = self.acct()
        self.assertEqual(fileio.import_rows(self.st, chk, rows)["added"], 2)
        self.assertEqual(fileio.import_rows(self.st, chk, fileio.parse_ofx(closed)[0])["skipped"], 2)


class PayeeFillTests(unittest.TestCase):
    """Choosing a payee in a new entry reset its date to today (Mike's field report, 1.0.34): the fill-in
    draws the form again, and now keeps what was entered the way the kind buttons do."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    acct, cat, serve = OvernightFixTests.acct, OvernightFixTests.cat, RegisterActionTests.serve

    def test_one_way_to_draw_it_again(self):
        js = RegisterFilterTests.app_js(self)
        self.assertEqual(js.count("const redrawAs = (k, amt) => {"), 1)
        self.assertIn("redrawAs(b.dataset.k)", js)
        self.assertIn('redrawAs(p.last_amount > 0 ? "deposit" : "payment", dollars(Math.abs(p.last_amount)))', js)

    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        chk, groc = self.acct("Checking"), self.cat("Groceries")
        self.st.db.execute("UPDATE accounts SET opening_date='2026-01-01' WHERE id=?", (chk,))
        self.st.db.commit()
        inc = self.st.q1("SELECT id FROM categories WHERE kind='income' ORDER BY id LIMIT 1")["id"]
        add = lambda payee, amount, cat: self.st.save_transaction({"account_id": chk, "date": self.day(-3), "payee": payee,
                                                                    "amount": amount, "category_id": cat})
        add("Paypal - Chewy", "-42.50", groc)
        add("Employer", "1500", inc)
        other = add("Corner Cafe", "-4.10", self.cat("Dining Out"))
        r = _run_check(self, "payee_fill_check.js", "alex", "correct-horse", chk, other)
        self.assertEqual((r["start"]["date"], r["start"]["kind"]), (self.day(0), "payment"))   # (a new entry starts on today)
        kept = {"date": "2026-09-11", "num": "1042", "memo": "Backfilled"}
        self.assertEqual(r["filled"], dict(kept, payee="paypal - chewy", amt="42.50", cat=str(groc), kind="payment"))
        saved = self.st.q("SELECT date, number, amount, category_id FROM transactions WHERE memo='Backfilled'")
        self.assertEqual([tuple(x.values()) for x in map(dict, saved)], [("2026-09-11", "1042", -4250, groc)])
        self.assertEqual(r["deposit"], dict(kept, payee="Employer", amt="1500.00", cat=str(inc), kind="deposit"))
        self.assertEqual(r["typedAmount"], dict(kept, payee="Paypal - Chewy", amt="7.25", cat=str(groc), kind="payment"))
        # The kind buttons keep all five fields.
        five = dict(kept, payee="Somebody new", amt="7.25", cat="")
        self.assertEqual((r["toDeposit"], r["toPayment"]), (dict(five, kind="deposit"), dict(five, kind="payment")))
        # An existing entry being edited: only the payee typed changes.
        self.assertEqual(r["editAfter"], dict(r["editBefore"], payee="Paypal - Chewy"))
        self.assertEqual(r["editBefore"]["amt"], "4.10")


class BrowserCheckWaitTests(unittest.TestCase):
    """The browser checks wait for a state of the page (tests/page_wait.js), never for a fixed time."""

    def test_no_check_sleeps(self):
        here = os.path.dirname(os.path.abspath(__file__))
        checks = [f for f in os.listdir(here) if f.endswith("_check.js") and f != "i18n_check.js"]   # (that one opens no page)
        self.assertGreaterEqual(len(checks), 16)
        for f in checks:
            with open(os.path.join(here, f), encoding="utf-8") as fh:
                js = fh.read()
            self.assertIn('require("./page_wait.js")', js, f)
            self.assertNotRegex(js, r"\bsleep\b|setTimeout", f)

    # Node with a clock of its own: setTimeout and Date.now are replaced before page_wait.js is loaded, and
    # time moves to the next timer only when nothing else is left to run. 30 s pass at once, always the same.
    CLOCK = """
      const real = setImmediate, timers = new Map(); let now = 0, ids = 0;
      Date.now = () => now;
      globalThis.setTimeout = (fn, ms) => { timers.set(++ids, { at: now + (+ms || 0), fn }); return ids; };
      globalThis.clearTimeout = id => { timers.delete(id); };
      const tick = () => {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (next) { timers.delete(next[0]); now = Math.max(now, next[1].at); next[1].fn(); }
        real(tick);
      };
      const after = (ms, v) => new Promise((res, rej) => setTimeout(() => v instanceof Error ? rej(v) : res(v), ms));
      const never = () => new Promise(() => {});
      const { poll, pageWaits } = require(process.argv[1]);
      const loose = []; process.on("unhandledRejection", e => loose.push(String(e)));
      const run = async wait => {
        const out = {};
        try { out.value = await wait(); } catch (e) { out.error = e.message; }
        out.ms = now;
        await after(60000);   // (time for whatever a look given up on still does)
        console.log(JSON.stringify({ ...out, loose })); process.exit(0);
      };
      real(tick);
    """

    def wait(self, js):
        node = shutil.which("node")
        if not node:
            self.skipTest("node is needed to try the browser checks' wait")
        helper = os.path.join(os.path.dirname(os.path.abspath(__file__)), "page_wait.js")
        out = subprocess.run([node, "-e", self.CLOCK + js, helper], capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        r = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(r["loose"], [])   # (nothing a look left behind goes unhandled)
        return r

    def test_a_look_that_hangs_once_does_not_use_up_the_wait(self):
        r = self.wait("let n = 0; run(() => poll(() => ++n === 1 ? never() : 'look ' + n, 'it'));")
        self.assertEqual((r.get("value"), r["ms"]), ("look 2", 5200))   # (one look's limit, one pause)

    def test_a_late_answer_or_failure_goes_nowhere(self):
        # The first look answers "yes" after 6 s, the second fails after 7 s: both long given up on.
        r = self.wait("""let n = 0; run(() => poll(() => { n++;
            return n === 1 ? after(6000, "late") : n === 2 ? after(7000, new Error("late failure")) : n > 10 && "look " + n; }, "it"));""")
        self.assertEqual((r.get("value"), r["ms"]), ("look 11", 2 * 5200 + 8 * 200))

    def test_a_page_that_never_answers_reads_as_a_stall(self):
        r = self.wait("run(() => poll(never, 'signed in'));")
        self.assertEqual(r["ms"], 30000)
        self.assertEqual(r["error"], "Waited 30 s and the page stopped answering (looks in a row without an answer at the end: 6, "
                                     "each given up to 5 s). Awaited: signed in")
        # Wrong answers for 10 s first: only the looks after them count.
        r = self.wait("run(() => poll(() => Date.now() < 10000 ? false : never(), 'signed in'));")
        self.assertEqual(r["ms"], 30000)
        self.assertIn("stopped answering (looks in a row without an answer at the end: 4,", r["error"])

    def test_a_state_that_never_comes_reads_as_one(self):
        r = self.wait("run(() => poll(() => false, 'signed in'));")
        self.assertEqual((r["error"], r["ms"]), ("Waited 30 s and this never came: signed in", 30000))
        r = self.wait("run(() => poll(() => { throw new Error('no form'); }, 'signed in'));")
        self.assertEqual(r["error"], "Waited 30 s and this never came: signed in (last look: no form)")
        # A page that answers "no" after 0.9 s every time: the look the end cuts short isn't a stall.
        r = self.wait("run(() => poll(() => after(900, false), 'signed in'));")
        self.assertEqual((r["error"], r["ms"]), ("Waited 30 s and this never came: signed in", 30000))
        # A stall that passes, then wrong answers to the end.
        r = self.wait("let n = 0; run(() => poll(() => ++n === 1 ? never() : false, 'signed in'));")
        self.assertEqual(r["error"], "Waited 30 s and this never came: signed in")

    def test_a_page_still_at_work_is_waited_for(self):
        # The page answers "no" for 45 s with a request under way, then yes: a slow machine only makes it slower.
        page = "(expr => after(0, expr === 'there' ? Date.now() > 45000 && 'yes' : { work: Date.now() < %d ? 'a request to /api/meta' : '', failed: '%s' }))"
        r = self.wait("run(() => pageWaits(null, %s).until('there', 'the dialog open'));" % (page % (45000, "")))
        self.assertEqual(r.get("value"), "yes")
        self.assertLess(r["ms"], 46000)
        # Nothing left to do: 30 s, as ever, and what failed in the page is said.
        r = self.wait("run(() => pageWaits(null, %s).until('there', 'the dialog open'));" % (page % (1000, "no answer")))
        self.assertEqual((r["error"], r["ms"]), ("Waited 30 s and this never came: the dialog open (failed in the page: no answer)", 30000))
        # At work for ever: 120 s and no more.
        r = self.wait("run(() => pageWaits(null, expr => after(0, expr === 'there' ? false : { work: 'a request to /x' })).until('there', 'it'));")
        self.assertEqual((r["error"], r["ms"]), ("Waited 120 s and this never came: it (the page is still at: a request to /x)", 120000))

    def test_rest_keeps_the_newest_reason(self):
        # The fifth look answers after 9 s, when the sixth already has and those after it hang: the sixth's stands.
        r = self.wait("""let n = 0; run(() => pageWaits(null, () => ++n < 6 ? after(n === 5 ? 9000 : 0, n === 5 ? "old" : "early") : n === 6 ? "new" : never()).rest());""")
        self.assertIn("stopped answering", r["error"])
        self.assertTrue(r["error"].endswith("the page at rest (still: new)"), r["error"])

    def test_a_page_that_cannot_say_adds_nothing(self):
        # Asked for its notices when the wait is over, the page fails, or hangs: the message is as it was.
        for answer in ("Promise.reject(new Error('gone'))", "never()"):
            r = self.wait("run(() => pageWaits(null, expr => expr.includes('.notice.err') ? %s : after(0, false)).until('there', 'it'));" % answer)
            self.assertEqual(r["error"], "Waited 30 s and this never came: it", answer)


class CheckFailureNoticeTests(unittest.TestCase):
    """A browser check that fails says what the page showed: its error notices (Mike, 2026-12-26), the last error
    toasts and the start of its text; a page that couldn't reach the server is reloaded (Mike, 2026-12-27)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve

    def test_a_failed_wait_quotes_the_page(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        r = _run_check(self, "failure_notice_check.js", "alex", "correct-horse")
        # Each message ends in the start of the page's text.
        texts = {}
        def said(k):
            m = re.fullmatch(r'(.*?) \(the page shows: "(.*)"\)', r[k], re.S)
            self.assertTrue(m, r[k])
            texts[k] = m[2]
            self.assertLessEqual(len(m[2]), 300)
            return m[1]
        plain = "Waited 30 s and this never came: something else on the page (#never)"
        # No error notice showing (the sign-in form's is there, hidden): only that text is added.
        self.assertEqual(said("quiet"), plain)
        self.assertIn("Keep me signed in", texts["quiet"])
        # The app's own: a wrong password, then a dialog's error, whichever way the check waits.
        self.assertTrue(r["wrong"])
        self.assertEqual(said("signIn"), f"{plain} (the page says: {r['wrong']})")
        name = " (the page says: The name is taken)"
        self.assertEqual(said("dialog"), plain + name)
        self.assertEqual(said("fromNode"), "Waited 30 s and this never came: a new file" + name)
        rest = said("rest")
        self.assertTrue(rest.startswith("Waited 30 s and this never came: the page at rest (still: "), rest)
        self.assertTrue(rest.endswith(name), rest)
        # Two at once: both.
        self.assertEqual(said("two"), plain + " (the page says: No such account / The name is taken)")
        # The dialog closed and the notice gone: nothing added again.
        self.assertEqual(said("after"), plain)
        # Error toasts, gone from the page: the last five, newest last. One that says it worked isn't an error.
        self.assertEqual(said("worked"), plain)
        self.assertEqual(said("toast"), plain + " (error toasts before that: That didn't work)")
        self.assertEqual(said("toasts"), plain + " (error toasts before that: Refused 1 / Refused 2 / Refused 3 / Refused 4 / Refused 5)")
        # An error that isn't a wait's says what the page showed too; a wait's says it once.
        self.assertTrue(said("other").startswith("Error: Something broke\n"), r["other"])
        self.assertEqual(r["once"].count("the page shows"), 1)
        # Words not there yet (another language's): awaited by name.
        self.assertTrue(r["words"].startswith('Waited 30 s and this never came: "Accueil" on the page (#tabs a[data-tab="home"])'), r["words"])
        # A page that couldn't reach the server: reloaded, before the sign-in and just after it; three times at most.
        self.assertEqual((r["reloaded"], r["kept"], r["signedIn"]), (True, True, True))
        self.assertIn("the sign-in form (reloaded 3 times: the page couldn't reach the server)", r["unreached"])
        self.assertIn("(the page says: Can't reach MoneyThistle.", r["unreached"])


class CheckHarnessTests(unittest.TestCase):
    """What stands between a test and its browser check (_run_check): the server answers first, and a check that
    fails or prints nothing says why (Mike, 2026-12-27)."""

    def test_a_server_that_starts_late_is_waited_for(self):
        class Late(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.end_headers()

            def log_message(self, *a):
                pass
        srv = ThreadingHTTPServer(("127.0.0.1", 0), Late, bind_and_activate=False)
        self.addCleanup(srv.server_close)
        srv.server_bind()   # (its address is known; it doesn't listen yet)
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        with self.assertRaisesRegex(AssertionError, "didn't answer in 0 s"):
            _answering(base, limit=0)
        def start():
            srv.server_activate(); srv.serve_forever()
        later = threading.Timer(0.5, start); later.daemon = True; later.start()
        _answering(base, limit=60)
        srv.shutdown()

    def test_a_failed_check_brings_its_stderr(self):
        node, chrome = _node_and_chrome(self)
        here = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, here, True)
        self.dir = here
        self.system = System(here)
        self.addCleanup(self.system.close)
        self.bm = BackupManager(self.system, os.path.join(here, "backups"), os.path.join(here, "settings.json"))
        self.c = Client(MoneyTests._serve(self)[1])
        for js, says in (('console.error("why it broke"); console.log(JSON.stringify({ error: "it broke" }));', "it broke; its stderr ends: "),
                         ('console.error("why it broke"); console.log("not an answer");', "printed no answer to read (exit 0): not an answer; its stderr ends: "),
                         ('console.error("why it broke"); process.exit(3);', "printed no answer to read (exit 3): (nothing); its stderr ends: ")):
            script = os.path.join(here, "it.js")
            with open(script, "w", encoding="utf-8") as f:
                f.write(js)
            with self.assertRaises(AssertionError) as e:
                _run_check(self, script)   # (a whole path stands for itself)
            self.assertIn(says, str(e.exception))
            self.assertIn("why it broke", str(e.exception))


class LoansAndPaystubsTests(unittest.TestCase):
    """The loans and paystubs package (audit cards 19, 21-26, 30 and 31)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    acct, cat = OvernightFixTests.acct, OvernightFixTests.cat

    def calc(self, **k):
        from moneyapp import loans
        return loans.calculate(dict({"apr": "6", "years": "5", "payments_per_year": "12"}, **k))

    def loan(self, **k):
        from moneyapp import loans
        return loans.save(self.st, dict({"name": "Loan", "original_amount": "1200", "apr": "0", "payments_per_year": 12,
                                         "num_payments": 12, "first_payment": self.day(10), "start_date": self.day(-50)}, **k))

    def test_the_summary_is_the_schedules_own(self):
        # Card 19: $2,000 at 0% over 20 years, weekly.
        r = self.calc(price="2000", apr="0", years="20", payments_per_year="52")
        s = r["schedule"]
        self.assertEqual((r["num_payments"], len(s), r["term"]), (1040, 1040, 1040))
        self.assertEqual((r["total"], sum(x["payment"] for x in s)), (200000, 200000))
        self.assertEqual((r["payoff_date"], s[-1]["balance"]), (s[-1]["date"], 0))
        # "1039 payments of $1.92 and 1 payment of $5.12"
        self.assertEqual({x["payment"] for x in s[:-1]}, {192})
        self.assertEqual((r["payment"], r["final_payment"]), (192, 512))
        # Rounded up to the cent, a tiny payment finishes early: the summary says what happens, and the
        # term asked for is still there for "Set up this loan".
        r = self.calc(price="2065", apr="0", years="20", payments_per_year="52")
        self.assertEqual((r["num_payments"], r["term"], r["total"]), (len(r["schedule"]), 1040, 206500))
        self.assertEqual((r["num_payments"], r["schedule"][-1]["balance"]), (1038, 0))
        # The payment cap is what's named, both ways round.
        for k in ({"price": "2000"}, {"mode": "amount", "payment": "10"}):
            with self.assertRaises(ApiError) as e:
                self.calc(years="30", payments_per_year="52", **k)
            self.assertIn("up to 1200 payments", str(e.exception))
            self.assertNotIn("years", str(e.exception))

    def test_a_payment_that_never_pays_the_loan_off(self):
        # Card 23, both ways round.
        for k in ({"price": "500"}, {"mode": "amount", "payment": "10"}):
            r = self.calc(apr="24", years="32", **k)
            self.assertTrue(r["never_ends"])
            self.assertEqual([r[f] for f in ("num_payments", "interest", "total", "payoff_date", "final_payment", "schedule")],
                             [None, None, None, None, None, []])
        r = self.calc(price="20000")
        self.assertEqual((r["never_ends"], r["payment"], r["num_payments"]), (False, 38666, 60))

    def test_years_that_are_no_number(self):
        # Card 30.
        for years in ("nan", "inf", "-inf", "abc", "-5", "0", "-1e308", "1e308"):
            with self.assertRaises(ApiError, msg=years):
                self.calc(price="1000", years=years)
        RegisterActionTests.serve(self)
        for years in ("nan", "inf"):
            self.assertEqual(self.c.status("GET", f"/api/loans/calculate?price=1000&apr=6&years={years}", env=1), 400)
        self.assertEqual(self.calc(price="1000", years="2,5")["num_payments"], 30)

    def test_the_final_payment_clears_the_balance(self):
        # Card 31: the audit's case, then realistic mortgages.
        from moneyapp import loans
        from moneyapp.store import add_months
        r = self.calc(price="5000", apr="9", years="30")
        self.assertEqual((r["num_payments"], r["schedule"][-1]["balance"]), (360, 0))
        self.assertEqual(r["payoff_date"], add_months(self.t, 359, self.t.day).isoformat())
        for price in range(5000, 350001, 34500):
            for apr in (3, 5.25, 6.875, 9, 12):
                for years in (15, 30):
                    n = years * 12
                    pay = loans.calc_payment(price * 100, apr, 12, n)
                    rows = loans.schedule(price * 100, apr, 12, pay, self.t, self.t.day, term=n)
                    self.assertEqual((len(rows), rows[-1]["balance"]), (n, 0), (price, apr, years))
        # The loan's own schedule and What if keep to the same term, before and after some payments.
        chk = self.acct("Checking", opening="9000")
        lid = self.loan(original_amount="5000", apr="9", num_payments=360, pay_from_account_id=chk)
        bill = next(b for b in self.st.bills() if b["kind"] == "loan")["id"]
        for left in (360, 359, 358):
            info, w = loans.get(self.st, lid), loans.what_if(self.st, lid, {})
            self.assertEqual((info["payments_left"], info["schedule"][-1]["balance"]), (left, 0))
            self.assertEqual((w["now"]["payments_left"], w["then"]["payments_left"]), (left, left))
            self.assertEqual(w["now"]["payoff_date"], info["payoff_date"])
            self.st.enter_bill(bill)
        # Paying less isn't held to the term: it takes longer. Paying more ends sooner.
        less = loans.what_if(self.st, lid, {"payment": "39"})
        self.assertGreater(less["then"]["payments_left"], less["now"]["payments_left"])
        self.assertEqual(less["schedule"][-1]["balance"], 0)
        self.assertLess(loans.what_if(self.st, lid, {"extra_each": "10"})["then"]["payments_left"], 300)

    def test_the_last_payment_of_a_loan(self):
        # The loan's Pay offers the adjusted final payment, and it leaves nothing owed.
        from moneyapp import loans
        chk = self.acct("Checking")
        lid = self.loan(original_amount="100", num_payments=3, pay_from_account_id=chk)
        self.assertEqual([loans.get(self.st, lid)["payment"]] + [r["payment"] for r in loans.get(self.st, lid)["schedule"]],
                         [3333, 3333, 3333, 3334])
        bill = next(b for b in self.st.bills() if b["kind"] == "loan")["id"]
        self.st.enter_bill(bill)
        self.st.enter_bill(bill)
        self.assertEqual(loans.get(self.st, lid)["next"]["principal"], 3334)
        self.st.enter_bill(bill)
        self.assertEqual(loans.get(self.st, lid)["owed"], 0)

    def test_a_loan_past_its_term_keeps_its_regular_payment(self):
        from moneyapp import loans
        lid = self.loan(first_payment=self.day(-400), num_payments=6, balance_now="250")
        info = loans.get(self.st, lid)
        self.assertEqual([r["payment"] for r in info["schedule"]], [20000, 5000])
        self.assertEqual(info["next"]["principal"], 20000)

    def test_an_imported_loan_with_payments_missing_keeps_its_length(self):
        # The register has 2 of the payments made over about a year: the term is counted by dates, so the
        # saved loan isn't cut short with everything left in one last payment.
        from moneyapp import loans
        from moneyapp.store import add_months
        chk = self.st.save_account({"name": "Checking", "type": "Checking", "opening_date": self.day(-500)})
        lid = self.st.save_account({"name": "Old", "type": "Loan", "opening_balance": "-5000", "opening_date": self.day(-500)})
        first = add_months(self.t.replace(day=1), -12)
        for d in (first, add_months(first, 1)):
            self.st.save_transaction({"account_id": chk, "date": d.isoformat(), "payee": "Bank", "amount": "-100",
                                      "transfer_account_id": lid})
        s = loans.suggest(self.st, lid)
        loans.save(self.st, dict(s, name="Old", original_amount="5000", payment="100"), lid)
        info = loans.get(self.st, lid)
        self.assertEqual((info["owed"], info["payments_left"]), (480000, 48))
        self.assertEqual({r["payment"] for r in info["schedule"]}, {10000})

    def test_a_typed_balance_owed_is_what_is_owed(self):
        # Card 21: two $100 payments recorded on $1,200, then $900 typed; then with other entries there too.
        from moneyapp import loans
        chk = self.acct("Checking")
        lid = self.loan(pay_from_account_id=chk)
        for d in (-20, -10):
            loans.pay(self.st, lid, {"principal": "100", "date": self.day(d)})
        self.assertEqual(loans.get(self.st, lid)["owed"], 100000)
        entries = lambda: self.st.q("SELECT * FROM transactions ORDER BY id")
        before = entries()
        self.loan_edit(lid, "900")
        self.assertEqual((loans.get(self.st, lid)["owed"], self.st.account(lid)["balance"]), (90000, -90000))
        self.assertEqual((entries(), loans.get(self.st, lid)["payments_recorded"]), (before, 2))
        self.st.save_transaction({"account_id": lid, "date": self.day(0), "payee": "Interest charge", "amount": "-12.34"})
        self.st.save_transaction({"account_id": lid, "date": self.day(0), "payee": "Adjustment", "amount": "5"})
        for typed, cents in (("900", 90000), ("0", 0), ("2500.01", 250001)):
            self.loan_edit(lid, typed)
            self.assertEqual((loans.get(self.st, lid)["owed"], self.st.account(lid)["balance"]), (cents, -cents))
        self.assertEqual(self.st.totals([self.st.account(lid)])["net_worth"], -250001)
        # Left empty, the balance stays.
        self.loan_edit(lid, "")
        self.assertEqual(loans.get(self.st, lid)["owed"], 250001)

    def loan_edit(self, lid, owed):
        from moneyapp import loans
        loans.save(self.st, {"name": "Loan", "original_amount": "1200", "apr": "0", "payments_per_year": 12, "num_payments": 12,
                             "first_payment": self.day(10), "balance_now": owed}, lid)

    def test_interest_paid_without_a_category(self):
        # Card 22: $0.88 of interest, with escrow the lender holds beside it (uncategorized too).
        from moneyapp import loans
        chk = self.acct("Checking")
        lid = self.loan(pay_from_account_id=chk, escrow="50")
        loans.pay(self.st, lid, {"principal": "99.12", "interest": "0.88", "escrow": "50", "memo": "extra note"})
        info = loans.get(self.st, lid)
        self.assertEqual((info["interest_paid"], info["payments_recorded"]), (88, 1))
        # With a category: the lines in it, as before.
        cat = self.cat("Loan : Loan Interest")
        other = self.loan(name="Other", pay_from_account_id=chk, interest_category_id=cat)
        loans.pay(self.st, other, {"principal": "50", "interest": "1.25"})
        self.assertEqual(loans.get(self.st, other)["interest_paid"], 125)

    def test_a_principal_larger_than_what_is_owed(self):
        # Card 25.
        from moneyapp import loans
        chk = self.acct("Checking")
        lid = self.loan(pay_from_account_id=chk)
        count = lambda: self.st.q1("SELECT COUNT(*) n FROM transactions")["n"]
        with self.assertRaises(ApiError) as e:
            loans.pay(self.st, lid, {"principal": "1200.01"})
        self.assertIn("owes 1,200.00", str(e.exception))
        self.assertEqual((e.exception.field, count()), ("principal", 0))
        loans.pay(self.st, lid, {"principal": "1200"})   # (exactly what's owed: fine)
        self.assertEqual(loans.get(self.st, lid)["owed"], 0)
        n = count()
        with self.assertRaises(ApiError) as e:
            loans.pay(self.st, lid, {"principal": "5000"})
        self.assertIn("owes 0.00", str(e.exception))
        self.assertEqual((count(), self.st.account(lid)["balance"]), (n, 0))

    def test_a_split_added_to_a_paystub_later(self):
        # Card 24: the same end as a paystub recorded with the split from the start.
        from moneyapp import paystubs
        st = self.st
        gross = lambda: {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": self.cat("Wages & Salary : Gross Pay")}
        ends = []
        for i, late in enumerate((False, True)):
            chk, sav = self.acct(f"Checking {i}", opening="0"), self.acct(f"Savings {i}", "Savings", opening="0")
            bid = st.save_bill({"kind": "deposit", "payee": f"Acme {i}", "account_id": chk, "amount": "750", "paycheck": True,
                                "category_id": self.cat("Wages & Salary : Net Pay"), "frequency": "Every other week",
                                "next_date": self.day(-3), "splits": [{"account_id": sav, "amount": "250"}]})
            child = st.q1("SELECT id FROM bills WHERE split_of=?", (bid,))["id"]
            split = {"side": "split", "amount": "250", "account_id": sav}
            # (a deduction already going to Savings isn't a split: it doesn't stand in for one)
            fund = {"side": "deduct", "label": "Fund", "amount": "10", "account_id": sav}
            d = {"account_id": chk, "date": self.day(-3), "employer": f"Acme {i}", "bill_id": bid}
            r = paystubs.save(st, dict(d, lines=[gross(), fund] if late else [gross(), fund, split]))
            if late:
                self.assertEqual(st.q("SELECT * FROM bill_history WHERE bill_id=?", (child,)), [])
                r = paystubs.save(st, dict(d, lines=[gross(), fund, split]), r["group_id"])
            for again in range(2):   # (and saving it again records nothing twice)
                hist = [(h["date"], h["amount"]) for h in st.q("SELECT * FROM bill_history WHERE bill_id=?", (child,))]
                main = [(h["date"], h["amount"]) for h in st.q("SELECT * FROM bill_history WHERE bill_id=?", (bid,))]
                ends.append((hist, main, st.account(sav)["balance"], st.account(chk)["balance"]))
                r = paystubs.save(st, dict(d, lines=[gross(), fund, split]), r["group_id"])
        self.assertEqual(ends[0], ([(self.day(-3), 25000)], [(self.day(-3), 74000)], 26000, 74000))
        self.assertEqual(ends, [ends[0]] * 4)

    def test_paystub_details_keep_the_paychecks_amount(self):
        # Card 26: $1,000 recorded; a paystub that comes to $900 is refused, one that comes to $1,000 isn't.
        from moneyapp import paystubs
        st = self.st
        chk = self.acct("Checking", opening="0")
        tid = paystubs.save_net(st, {"account_id": chk, "date": self.day(-3), "employer": "Acme", "net": "1000"})["id"]
        body = lambda gross, tax: {"account_id": chk, "date": self.day(-3), "employer": "Acme", "replace_tx": tid, "lines": [
            {"side": "earn", "label": "Gross pay", "amount": gross, "category_id": self.cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": tax, "category_id": self.cat("Taxes : Federal Income Tax")}]}
        before = st.q("SELECT * FROM transactions ORDER BY id")
        with self.assertRaises(ApiError) as e:
            paystubs.save(st, body("1100", "200"))
        self.assertIn("The take-home pay must be the entry's amount (1,000.00)", str(e.exception))
        self.assertEqual((st.q("SELECT * FROM transactions ORDER BY id"), st.account(chk)["balance"]), (before, 100000))
        self.assertEqual(st.q("SELECT * FROM paystubs"), [])
        r = paystubs.save(st, body("1200", "200"))
        self.assertEqual((r["deposit"], st.account(chk)["balance"]), (100000, 100000))
        self.assertIsNone(st.q1("SELECT 1 FROM transactions WHERE id=?", (tid,)))


class TrackerWordingSiteTests(unittest.TestCase):
    """The tracker, wording and site package (audit cards 27-29 and 32-39)."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    acct, cat, serve = OvernightFixTests.acct, OvernightFixTests.cat, RegisterActionTests.serve

    # ----- card 27 -----
    def test_forecast_credits_what_arrives(self):
        usd = self.acct("Dollars")
        eur = self.st.save_account({"name": "Euros", "type": "Checking", "currency": "EUR", "opening_balance": "0", "opening_date": self.day(-60)})
        sav = self.acct("Savings", "Savings", "0")
        body = {"kind": "transfer", "payee": "Move", "account_id": usd, "amount": "100", "frequency": "Yearly", "next_date": self.day(5)}
        self.st.save_bill(dict(body, to_account_id=eur, received="90"))
        end = lambda: {a["id"]: a["end"] for a in self.st.forecast(30)["accounts"]}
        self.assertEqual(end(), {usd: 90000, eur: 9000, sav: 0})
        self.st.save_bill(dict(body, to_account_id=sav))          # (one currency: as before)
        self.assertEqual(end(), {usd: 80000, eur: 9000, sav: 10000})
        bid = self.st.q1("SELECT id FROM bills WHERE to_account_id=?", (eur,))["id"]
        self.st.enter_bill(bid)                                   # (what entering it does)
        self.assertEqual(self.st.q1("SELECT amount FROM transactions WHERE account_id=?", (eur,))["amount"], 9000)

    # ----- card 28 -----
    def test_the_latest_dated_statement_stays(self):
        st = self.st
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        st.save_promo({"name": "TV", "balance": "100", "end_date": self.day(200), "account_id": card})
        figures = lambda: next((s["statement_date"], s["statement_balance"], s["likely_non_promo"]) for s in st.promotions()["sections"])
        entries = lambda: [tuple(r.values()) for r in st.q("SELECT date, amount FROM transactions WHERE account_id=? ORDER BY date, id", (card,))]
        new, old = self.day(-8), self.day(-9)
        tid = st.enter_statement(card, new, "450")
        self.assertEqual(figures(), (new, 45000, 35000))
        st.enter_statement(card, old, "300")
        self.assertEqual(figures(), (new, 45000, 35000))
        self.assertEqual(st.statement_due(card)["date"], new)
        self.assertEqual(entries(), [(old, -30000), (new, -15000)])   # (the later one still states 450)
        # The earlier one entered again for its date still replaces its entry.
        self.assertEqual(st.statement_preview(card, old, "310")["entry"], -31000)
        st.enter_statement(card, old, "310")
        self.assertEqual(entries(), [(old, -31000), (new, -14000)])
        # A later date moves it on; the same date replaces it; one whose entry is deleted gives way.
        later = self.day(-2)
        tid = st.enter_statement(card, later, "900")
        self.assertEqual(figures()[:2], (later, 90000))
        st.delete_transaction(tid)
        st.enter_statement(card, self.day(-3), "800")
        self.assertEqual(figures()[:2], (self.day(-3), 80000))

    # ----- the leftovers package: an earlier statement leaves the later ones true -----
    def test_an_earlier_statement_keeps_the_later_ones_true(self):
        st = self.st
        groc, fun = self.cat("Groceries"), self.cat("Dining Out")
        d1, d2, d3 = self.day(-70), self.day(-40), self.day(-10)

        def new_card(name):
            return st.save_account({"name": name, "type": "Credit Card", "opening_balance": "-50", "opening_date": self.day(-90),
                                    "details": {"card_mode": "statement", "purpose_category_id": groc}})
        # Month 2, then month 1: month 2 still shows what it states, and so does the card.
        card = new_card("Visa")
        tid = st.enter_statement(card, d2, "450")
        st.enter_statement(card, d1, "300")
        self.assertEqual((st.balance_on(card, d1), st.balance_on(card, d2)), (-30000, -45000))
        self.assertEqual(st.account(card)["balance"], -45000)
        self.assertEqual(st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], -15000)
        self.assertEqual(st.account(card)["details"]["last_statement"]["balance"], 45000)
        # Several later ones, one of them a credit: each stays true, in order; month 1 entered again too.
        st.enter_statement(card, d3, "20", in_favor=True)
        for owed in ("310", "600", "300"):
            st.enter_statement(card, d1, owed)
            self.assertEqual([st.balance_on(card, d) for d in (d1, d2, d3)], [-int(owed) * 100, -45000, 2000])
        # A credit that isn't the latest statement is still read as one.
        fav = new_card("Favor")
        st.enter_statement(fav, d2, "20", in_favor=True)
        st.enter_statement(fav, d3, "80")
        st.enter_statement(fav, d1, "300")
        self.assertEqual([st.balance_on(fav, d) for d in (d1, d2, d3)], [-30000, 2000, -8000])
        # The same with a split one: the difference is on its remainder line, the parts as typed.
        split = new_card("Split")
        tid = st.enter_statement(split, d2, "450", split=[{"category_id": fun, "amount": "120"}])
        st.enter_statement(split, d1, "300")
        lines = lambda: {r["category_id"]: r["amount"] for r in st.q("SELECT category_id, amount FROM transactions WHERE group_id="
                         "(SELECT group_id FROM transactions WHERE id=?)", (tid,))}
        self.assertEqual(lines(), {groc: -3000, fun: -12000})
        self.assertEqual(st.balance_on(split, d2), -45000)
        self.assertEqual(st.split_info(tid)["total"], 15000)
        # Parts that took the whole entry: the difference makes the remainder line.
        whole = new_card("Whole")
        tid = st.enter_statement(whole, d2, "450", split=[{"category_id": fun, "amount": "400"}])
        st.enter_statement(whole, d1, "300")
        self.assertEqual(lines(), {groc: 25000, fun: -40000})
        self.assertEqual(st.balance_on(whole, d2), -45000)

    def test_an_earlier_statement_is_refused_when_a_later_one_is_locked(self):
        st = self.st
        fun = self.cat("Dining Out")
        d1, d2, d3 = self.day(-70), self.day(-40), self.day(-10)
        for i, split in enumerate((None, [{"category_id": fun, "amount": "120"}])):
            card = st.save_account({"name": f"Visa {i}", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-90),
                                    "details": {"card_mode": "statement"}})
            tid = st.enter_statement(card, d2, "450", split=split)
            st.enter_statement(card, d3, "500")
            st.set_status(tid, "R")
            before = st.q("SELECT * FROM transactions ORDER BY id"), st.account(card)["details"]
            hist = self.system.q1("SELECT COUNT(*) n FROM changes")["n"]
            with self.assertRaises(ApiError) as e:
                st.enter_statement(card, d1, "300")
            self.assertEqual(str(e.exception), f"The statement entry already entered for {d2} is reconciled, so it can't be changed "
                                               "or deleted. Mark it Uncleared first.")
            self.assertEqual((st.q("SELECT * FROM transactions ORDER BY id"), st.account(card)["details"]), before)
            self.assertEqual(self.system.q1("SELECT COUNT(*) n FROM changes")["n"], hist)
            # (one dated before the card opened adds no entry, so it touches nothing and goes in)
            st.enter_statement(card, self.day(-95), "10")
            self.assertEqual(st.q("SELECT * FROM transactions ORDER BY id"), before[0])

    # ----- card 33 -----
    def test_start_fresh_on_sample_data(self):
        self.serve()
        fresh = lambda **b: self.c.status("POST", "/api/envs/1/start-fresh", b)
        def me():
            e = self.c.call("GET", "/api/me")["envs"][0]
            return e["sample_data"], e["sample_changed"]
        entry = lambda: self.c.call("POST", "/api/transactions", {"account_id": self.c.call("GET", "/api/accounts", env=1)[0]["id"],
                                                                  "date": self.day(0), "payee": "Mine", "payment": "5"}, env=1)
        self.assertEqual(me(), (False, False))
        self.c.call("POST", "/api/sample", {}, env=1)
        for path in ("accounts", "bills", "budget", "tracker?envs=1", "transactions"):   # (looking changes nothing)
            self.c.call("GET", "/api/" + path, env=1)
        self.assertEqual(me(), (True, False))
        self.assertEqual(fresh(), 200)                                    # (untouched: one click)
        name = self.c.call("GET", "/api/me")["envs"][0]["name"]
        cats = self.c.call("GET", "/api/categories", env=1)
        promo = {"env_id": 1, "section_name": "Store card", "name": "TV", "balance": "100", "end_date": self.day(90)}
        changes = {"an entry": entry, "a promotion": lambda: self.c.call("POST", "/api/tracker/promos", promo, env=1),
                   "a budget amount": lambda: self.c.call("PUT", "/api/budget", {"items": [{"category_id": self.system.store(1).q1(
                       "SELECT id FROM categories WHERE name='Groceries'")["id"], "amount": "5"}]}, env=1),
                   "a receipt": lambda: self.c.call("POST", f"/api/accounts/{self.c.call('GET', '/api/accounts', env=1)[0]['id']}/attachments",
                                                    {"name": "a.pdf", "data": base64.b64encode(b"%PDF-1.4 x").decode()}, env=1)}
        for what, change in changes.items():
            self.c.call("POST", "/api/sample", {}, env=1)
            self.assertEqual(me(), (True, False), what)
            change()
            self.assertEqual(me(), (True, True), what)
            self.assertEqual((fresh(), fresh(confirm="nope")), (400, 400), what)
            self.assertTrue(self.c.call("GET", "/api/accounts", env=1), what)
            self.assertEqual(fresh(confirm=name), 200, what)
            self.assertEqual(self.c.call("GET", "/api/accounts", env=1), [], what)
        self.assertEqual(len(self.c.call("GET", "/api/categories", env=1)), len(cats))
        # A sample from before this was kept track of, or loaded over someone's own category: asked too.
        self.c.call("POST", "/api/sample", {}, env=1)
        st = self.system.store(1)
        st.db.execute("DELETE FROM settings WHERE key='sample_untouched'")
        st.db.commit()
        self.assertEqual((me(), fresh(), fresh(confirm=name)), ((True, True), 400, 200))
        self.system.store(1).save_category({"name": "My hobby", "kind": "expense"})
        self.c.call("POST", "/api/sample", {}, env=1)
        self.assertEqual(me(), (True, True))

    # ----- card 37 -----
    def test_half_cents_round_up(self):
        from moneyapp import fileio
        from moneyapp.store import to_cents
        for typed, cents in (("0.125", 13), ("0.135", 14), ("0,125", 13), ("-0.125", -13), ("0.1249", 12), ("0.005", 1), ("1.005", 100500), ("2.50", 250),
                             ("1234567890.1250", 123456789013)):
            self.assertEqual((typed, to_cents(typed)), (typed, cents))
            self.assertEqual((typed, to_cents(typed, strict=False)), (typed, cents))
        rows = fileio.parse_csv("Date,Payee,Amount\n2026-12-01,A,.125\n2026-12-02,B,-.125\n2026-12-03,C,0.135\n2026-12-04,D,1.080\n")
        self.assertEqual([r["amount"] for r in rows], [13, -13, 14, 108000])   # (1.080: still thousands)
        chk = self.acct("Checking")
        tid = self.st.save_transaction({"account_id": chk, "date": self.day(0), "payee": "X", "deposit": "0.125"})
        self.assertEqual(self.st.q1("SELECT amount FROM transactions WHERE id=?", (tid,))["amount"], 13)
        for strict in (True, False):
            with self.assertRaises(ApiError) as e:
                to_cents("9" * 60, strict=strict)
            self.assertEqual(str(e.exception), "Amount is too large.")

    # ----- card 39 -----
    def test_messages_name_the_label(self):
        chk = self.acct("Checking")
        card = self.st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60)})
        from moneyapp import loans
        def said(fn):
            with self.assertRaises(ApiError) as e:
                fn()
            return str(e.exception)
        tail = " could not be read as an amount: type digits with a decimal mark, without letters or symbols"
        loan = {"price": "1", "apr": "5", "years": "5"}
        cases = {"Withdrawal": lambda: self.st.save_transaction({"account_id": chk, "payment": "abc"}),
                 "Deposit": lambda: self.st.save_transaction({"account_id": chk, "deposit": "abc"}),
                 "Balance the bank shows": lambda: self.st.save_transaction({"account_id": chk, "checkpoint": True, "balance": "abc"}),
                 "New balance on the statement": lambda: self.st.enter_statement(card, self.day(-1), "abc"),
                 "Statement balance": lambda: self.st.enter_statement(card, self.day(-1), "abc", label="Statement balance"),
                 "Statement ending balance": lambda: self.st.reconcile(chk, "abc", self.day(0), []),
                 "Down payment or trade-in": lambda: loans.calculate(dict(loan, down="abc"))}
        for label, fn in cases.items():
            self.assertEqual(said(fn), f"'{label}'" + tail)
        plain = "The amount could not be read: type digits with a decimal mark, without letters or symbols"
        groc = self.cat("Groceries")
        self.assertEqual(said(lambda: self.st.set_budget([{"category_id": groc, "amount": "abc"}])), plain)
        # Every label given to the amount reader, and both messages, in each language: none left in English.
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        labels = set(cases)
        for f in ("store", "loans", "paystubs", "server", "system"):
            src = open(os.path.join(root, "moneyapp", f + ".py"), encoding="utf-8").read()
            labels |= set(re.findall(r'(?:to_cents|typed_amount)\((?:[^()"]|"[^"]*"[])]|\([^()]*\))*, "([^"+-]+)"', src))
        self.assertGreater(len(labels), 20, labels)
        self.assertEqual([x for x in labels if not x[0].isupper()], [])   # (no internal names)
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        shown = {"fr": "« Retrait » n'a pas pu être lu", "es": "No se pudo leer 'Retiro' como un monto", "pt": "Não foi possível ler 'Saque' como um valor"}
        for lang, start in shown.items():
            texts = sorted(labels)
            out = subprocess.run([node, "-e", """
                const fs = require("fs"), [root, lang, list] = process.argv.slice(1);
                global.document = { documentElement: {}, body: {} }; global.location = { search: "" }; global.localStorage = { getItem() { return null; } };
                const read = f => fs.readFileSync(root + "/moneyapp/static/" + f, "utf8");
                (0, eval)(read("i18n.js") + ";LANG = " + JSON.stringify(lang) + ";global.tr = tr; global.I18N = I18N;");
                (0, eval)(read("lang/" + lang + ".js"));
                console.log(JSON.stringify(JSON.parse(list).map(t => tr(t))));""", root, lang,
                                  json.dumps([f"'{x}'" + tail for x in texts] + texts + [plain])],
                                 capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr)
            got = json.loads(out.stdout)
            n = len(texts)
            for label, msg, name in zip(texts, got[:n], got[n:2 * n]):
                self.assertIn(name, msg, (lang, label))
                self.assertNotIn("could not", msg)
                if name == label:   # (spelled the same in that language)
                    self.assertIn(label, ("Principal",), lang)
            self.assertTrue(got[texts.index("Withdrawal")].startswith(start), got[texts.index("Withdrawal")])
            self.assertNotIn("could not", got[-1])

    # ----- card 38 -----
    def test_the_release_steps_name_the_website(self):
        doc = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "PUBLISHING.md"), encoding="utf-8").read()
        steps = doc[doc.index("## Publishing a new version"):doc.index("## If a release is bad")]
        self.assertRegex(steps, r"(?m)^\d+\. \*\*Update the website's What's new\*\*")

    # ----- cards 32, 33, 34 and 36, on the screen -----
    def test_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        chk = self.acct("Checking")
        self.st.save_account({"name": "Euros", "type": "Checking", "currency": "EUR", "opening_balance": "0", "opening_date": self.day(-60)})
        inv = self.acct("Fund", "Investment")
        value = self.st.update_value(inv, self.day(-1), "1200")["id"]
        self.assertEqual(self.c.status("PUT", "/api/budget", {"items": [{"category_id": self.cat("Groceries"), "amount": "50"}]}, env=1), 200)
        env = self.system.create_env(self.system.q1("SELECT id FROM users WHERE username='alex'")["id"], "Tryout")
        self.c.call("POST", "/api/sample", {}, env=env)
        r = _run_check(self, "tracker_wording_check.js", "alex", "correct-horse", chk, inv, value, env)
        # Card 36: every control's accessible name is its visible label; the amounts bring up the number pad.
        common = {"e_date": "Date", "e_num": "Number", "e_cat": "Category", "e_memo": "Memo", "e_st": "Status"}
        modes = {"payment": {"e_payee": "Pay to", "e_amt": "Amount"}, "deposit": {"e_payee": "From (payer)", "e_amt": "Amount"},
                 "transfer": {"e_from": "From", "e_to": "To", "e_amt": "Amount", "e_recv": "Amount that arrives (EUR)"},
                 "value": {"e_payee": "From (payer)", "e_amt": "Value on that date"}}
        for mode, own in modes.items():
            got = r["names"][mode]
            want = dict(common, **own)
            if mode == "transfer":   # (no payee, number or category)
                want = {k: x for k, x in want.items() if k not in ("e_num", "e_cat")}
            if mode == "value":
                want["e_payee"] = got["e_payee"]["label"]   # (a value entry has no direction: whichever the form shows)
                self.assertIn(want["e_payee"], ("Pay to", "From (payer)"))
            self.assertEqual({k: v["name"] for k, v in got.items()}, want, mode)
            self.assertEqual({k: v["label"] for k, v in got.items()}, want, mode)
            self.assertEqual({k for k, v in got.items() if v["mode"] == "decimal"}, {"e_amt", "e_recv"} & set(got), mode)
        self.assertEqual({k: (v["name"], v["mode"]) for k, v in r["names"]["checkpoint"].items()},
                         {"cp_date": ("Date", ""), "cp_bal": ("Balance the bank shows", ""), "cp_memo": ("Memo", "")})   # (it takes a minus: no number pad)
        self.assertEqual({k: v["name"] for k, v in r["names"]["french"].items()}, {k: v["label"] for k, v in r["names"]["french"].items()})
        self.assertEqual(r["names"]["french"]["e_cat"]["name"], "Catégorie")
        self.assertTrue(r["editLink"])                                    # (the link is still there, beside the label)
        # Card 34: one month at a time, both ways, in both styles; card 32: the month's last day.
        next_dates = {"2026-01-31": "2026-02-28", "2026-01-29": "2026-02-28", "2028-01-31": "2028-02-29", "2028-01-29": "2028-02-29",
                      "2026-03-31": "2026-04-30", "2026-10-31": "2026-11-30", "2026-12-31": "2027-01-31", "2026-05-15": "2026-06-15"}
        for zone in ("Europe/Paris", "Pacific/Auckland", "America/Chicago"):
            z = r["zones"][zone]
            self.assertEqual(z["zone"], zone)
            for style in ("categories", "schedule"):
                self.assertEqual(z[style], ["2026-12", "2027-01", "2027-02", "2027-01", "2026-12", "2026-11"], (zone, style))
            self.assertEqual(z["dates"], next_dates, zone)
        # Card 33: the light wording, then the full one once something is added.
        light, full = r["fresh"]["untouched"], r["fresh"]["changed"]
        self.assertIn("The sample data goes", light["text"])
        self.assertFalse(light["asks"])
        self.assertIn("every account, entry", full["text"])
        self.assertIn("is kept in MoneyThistle's data folder", full["text"])
        self.assertTrue(full["asks"])
        self.assertEqual((r["fresh"]["wrong"], r["fresh"]["left"]), ("Type the environment's name to confirm", 0))


class CrossEnvironmentTests(unittest.TestCase):
    """The view decides what a picker offers, a scheduled item's account picks its environment, and a
    transfer between environments is only changed with both of its accounts in view and in reach."""
    setUp, tearDown, day = OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day
    serve = RegisterActionTests.serve
    ACCESS = "This transfer can't be changed or deleted here: its other account isn't yours to change"
    VIEW = "This transfer's other account isn't in the current view. Switch the view to All to change or delete it"

    def world(self):
        """Alex owns Personal (1), Household and Business; Tati is an editor in Household only. Household has
        a euro account too."""
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        sysm = self.system
        self.me = self.c.call("GET", "/api/me")["user"]["id"]
        self.home, self.biz = sysm.create_env(self.me, "Household"), sysm.create_env(self.me, "Business")
        acct = lambda env, name, **k: sysm.store(env).save_account(dict(   # noqa: E731
            {"name": name, "type": "Checking", "opening_balance": "1000", "opening_date": self.day(-60)}, **k))
        self.p_chk, self.p_sav = acct(1, "My Checking"), acct(1, "My Savings", type="Savings")
        self.h_chk, self.h_eur = acct(self.home, "Joint Checking"), acct(self.home, "Euro Account", currency="EUR")
        self.b_chk = acct(self.biz, "Shop Checking")
        self.tati = self.person("tati", "editor")

    def person(self, name, role):
        self.system.create_user(name, name + "-pass-123")
        self.system.set_member(self.home, name, role)
        c = Client(self.c.base)
        c.call("POST", "/api/login", {"username": name, "password": name + "-pass-123"})
        return c

    def ask(self, method, path, body=None, env=1, view=None, who=None):
        """(status, answer) with the environments in view, as the screens send them."""
        c = who or self.c
        req = c._req(method, path, body, env)
        if view is not None:
            req.add_header("X-HomeLedger-View", ",".join(map(str, view)) or "-")
            req.add_header("X-HomeLedger-Shares", "-")
        try:
            with c.opener.open(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def schedule(self, bid=None, env=1, who=None, view=None, **k):
        body = dict({"kind": "transfer", "payee": "Move", "account_env_id": self.home, "account_id": self.h_chk,
                     "to_env_id": self.biz, "to_account_id": self.b_chk, "amount": "50", "frequency": "Monthly",
                     "next_date": self.day(3)}, **k)
        return self.ask("PUT" if bid else "POST", "/api/bills" + (f"/{bid}" if bid else ""), body, env, view, who)

    def rows(self, env):
        return self.system.store(env).q("SELECT * FROM bills ORDER BY id")

    def bills(self, env, view=None, who=None):
        return self.ask("GET", "/api/bills?days=31", None, env, view, who)[1]

    # ----- scheduled items -----
    def test_a_scheduled_transfer_between_environments_is_one_half_in_each(self):
        self.world()
        st, r = self.schedule()   # (from Personal's page, between two others: nothing filed in Personal)
        self.assertEqual((st, r["env_id"]), (200, self.home))
        self.assertEqual(self.rows(1), [])
        (h,), (b,) = self.rows(self.home), self.rows(self.biz)
        self.assertEqual((h["account_id"], h["x_dir"], b["account_id"], b["x_dir"]), (self.h_chk, "out", self.b_chk, "in"))
        self.assertTrue(h["x_link_id"] == b["x_link_id"] and h["x_pair"] and h["x_pair"] == b["x_pair"])
        # Each shows in its own environment, once, and in its forecast; the two together are one item to come.
        for env, other in ((self.home, "Shop Checking"), (self.biz, "Joint Checking")):
            d = self.bills(env)
            self.assertEqual([(x["payee"], x["x_account_name"], x["amount"]) for x in d["bills"]], [("Move", other, 5000)])
            self.assertEqual(d["related"]["bills"], [])
        ends = lambda env: [a["end"] for a in self.c.call("GET", "/api/forecast?days=20", env=env)["accounts"] if a["id"] in (self.h_chk, self.b_chk) and "Checking" in a["name"]]   # noqa: E731
        self.assertEqual((ends(self.home), ends(self.biz)), ([95000], [105000]))
        s = self.c.call("GET", f"/api/summary?scope=all&envs={self.home},{self.biz}", env=self.home)
        self.assertEqual([u["x_dir"] for u in s["upcoming"]], ["out"])
        # Changed from the receiving side: both halves follow.
        st, r = self.schedule(b["id"], self.biz, amount="70", next_date=self.day(5), payee="Rent share")
        self.assertEqual((st, r), (200, {"id": b["id"], "env_id": self.biz}))
        for env in (self.home, self.biz):
            self.assertEqual([(x["payee"], x["amount"], x["next_date"]) for x in self.rows(env)], [("Rent share", 7000, self.day(5))])
        # Recorded from either side: one transfer, both schedules move on together.
        self.assertEqual(self.ask("POST", f"/api/bills/{b['id']}/enter", {"amount": "70", "date": self.day(0)}, self.biz)[0], 200)
        self.assertEqual([self.system.store(e).q("SELECT amount FROM transactions") for e in (self.home, self.biz)],
                         [[{"amount": -7000}], [{"amount": 7000}]])
        (h,), (b,) = self.rows(self.home), self.rows(self.biz)
        self.assertEqual(h["next_date"], b["next_date"])
        self.assertGreater(h["next_date"], self.day(20))
        self.assertEqual([len(self.system.store(e).q("SELECT * FROM bill_history")) for e in (self.home, self.biz)], [1, 1])
        # Skipped or deleted from either side: both.
        self.ask("POST", f"/api/bills/{h['id']}/skip", {}, self.home)
        self.assertEqual(self.rows(self.home)[0]["next_date"], self.rows(self.biz)[0]["next_date"])
        self.assertEqual(self.ask("DELETE", f"/api/bills/{b['id']}", None, self.biz)[0], 200)
        self.assertEqual((self.rows(self.home), self.rows(self.biz)), ([], []))

    def test_a_scheduled_transfer_between_environments_is_undone_whole(self):
        self.world()
        body = {"kind": "transfer", "payee": "Move", "account_env_id": self.home, "account_id": self.h_chk, "to_env_id": self.biz,
                "to_account_id": self.b_chk, "amount": "50", "frequency": "Monthly", "next_date": "2030-02-10", "last_day": True}
        dates = lambda: [[x["next_date"] for x in self.rows(e)] for e in (self.home, self.biz)]   # noqa: E731
        r, op = RegisterActionTests.req(self, "POST", "/api/bills", body)
        self.assertEqual(dates(), [["2030-02-28"], ["2030-02-28"]])
        self.c.call("POST", "/api/history/undo", {"op": op})
        self.assertEqual(dates(), [[], []])
        r, op = RegisterActionTests.req(self, "POST", "/api/bills", body)
        self.c.call("POST", f"/api/bills/{r['id']}/enter", {"amount": "50"}, env=self.home)
        self.assertEqual(dates(), [["2030-03-31"], ["2030-03-31"]])
        # Its entry deleted: due again on both sides.
        tid = self.system.store(self.home).q1("SELECT id FROM transactions")["id"]
        self.c.call("DELETE", f"/api/transactions/{tid}", env=self.home)
        self.assertEqual(dates(), [["2030-02-28"], ["2030-02-28"]])

    def test_scheduled_halves_in_two_currencies_keep_their_own_amounts(self):
        self.world()
        st, r = self.schedule(account_env_id=1, account_id=self.p_chk, to_env_id=self.home, to_account_id=self.h_eur, received="45")
        self.assertEqual(st, 200)
        (p,), (h,) = self.rows(1), self.rows(self.home)
        self.assertEqual((p["amount"], p["received"], h["amount"], h["received"]), (5000, 4500, 4500, 5000))
        # Recorded where it arrives: what was scheduled to leave leaves the other side.
        self.assertEqual(self.ask("POST", f"/api/bills/{h['id']}/enter", {"amount": "46"}, self.home)[0], 200)
        self.assertEqual([self.system.store(e).q1("SELECT amount FROM transactions")["amount"] for e in (1, self.home)], [-5000, 4600])

    def test_changing_the_paid_from_account_refiles_a_bill(self):
        self.world()
        cat = lambda env, name: next(c["id"] for c in self.system.store(env).categories() if c["full_name"] == name)   # noqa: E731
        bid = self.schedule(kind="bill", payee="Power", account_env_id=1, account_id=self.p_chk, to_env_id=None,
                            to_account_id=None, category_id=cat(1, "Groceries"))[1]["id"]
        self.ask("POST", f"/api/bills/{bid}/enter", {"amount": "50", "date": self.day(0)}, 1)
        st, r = self.schedule(bid, 1, kind="bill", payee="Power", account_env_id=self.home, account_id=self.h_chk, to_env_id=None,
                              to_account_id=None, category_id=cat(self.home, "Groceries"), next_date=self.day(9))
        self.assertEqual((st, r["env_id"]), (200, self.home))
        self.assertEqual(self.rows(1), [])
        (h,) = self.rows(self.home)
        self.assertEqual((h["id"], h["payee"], h["account_id"], h["next_date"], h["category_id"]),
                         (r["id"], "Power", self.h_chk, self.day(9), cat(self.home, "Groceries")))
        self.assertEqual([x["amount"] for x in self.system.store(self.home).q("SELECT * FROM bill_history")], [5000])
        # A bill made a transfer to another environment, then a transfer's "from" changed: it follows its account.
        self.assertEqual(self.schedule(h["id"], self.home)[0], 200)
        self.assertEqual([len(self.rows(e)) for e in (1, self.home, self.biz)], [0, 1, 1])
        st, r = self.schedule(self.rows(self.home)[0]["id"], self.home, account_env_id=1, account_id=self.p_chk)
        self.assertEqual((st, r["env_id"]), (200, 1))
        self.assertEqual([[x["x_dir"] for x in self.rows(e)] for e in (1, self.home, self.biz)], [["out"], [], ["in"]])

    def test_a_scheduled_pick_the_person_cannot_use_is_refused(self):
        self.world()
        ann = self.person("ann", "viewer")
        mine = self.system.create_env(self.system.q1("SELECT id FROM users WHERE username='ann'")["id"], "Ann's")
        own = self.system.store(mine).save_account({"name": "Ann Checking", "type": "Checking", "opening_date": self.day(-9)})
        bid = self.schedule(env=mine, who=ann, kind="bill", payee="Phone", account_env_id=mine, account_id=own)[1]["id"]
        before = self.rows(mine)
        # Household she can only look at; Business she isn't in at all; and an account that isn't there.
        for env, acct, status, words in ((self.home, self.h_chk, 403, "You can look at Joint Checking but not use it here"),
                                         (self.biz, self.b_chk, 403, "You don't have access to that environment"),
                                         (mine, 9999, 400, "Choose one of your accounts")):
            for k in ({"kind": "bill"}, {"kind": "deposit"}, {"to_env_id": mine, "to_account_id": own}):
                for target in (bid, None):
                    st, r = self.schedule(target, mine, ann, **dict({"account_env_id": env, "account_id": acct}, **k))
                    self.assertEqual(st, status, (env, k, r))
                    self.assertIn(words, r["error"])
        self.assertEqual(self.rows(mine), before)   # (nothing moved, nothing made)
        self.assertEqual((self.rows(self.home), self.rows(self.biz)), ([], []))
        # Two environments that aren't connected, one only edited: refused in its own words.
        tid = self.system.create_env(self.system.q1("SELECT id FROM users WHERE username='tati'")["id"], "Tati's")
        hers = self.system.store(tid).save_account({"name": "Tati Checking", "type": "Checking", "opening_date": self.day(-9)})
        st, r = self.schedule(env=tid, who=self.tati, to_env_id=tid, to_account_id=hers)
        self.assertEqual((st, r["error"].split(".")[0]), (403, "These two accounts aren't connected"))

    def test_a_scheduled_transfer_needs_both_accounts_to_be_changed(self):
        self.world()
        self.schedule()
        (h,), (b,) = self.rows(self.home), self.rows(self.biz)
        # Seen whole from one environment, not changed or deleted there; recorded in any view.
        for env, row in ((self.home, h), (self.biz, b)):
            x = self.bills(env, [env])["bills"][0]
            self.assertEqual((x["x_block"], bool(x["x_account_name"])), ("view", True))
            for st, r in (self.schedule(row["id"], env, view=[env], amount="1"), self.ask("DELETE", f"/api/bills/{row['id']}", None, env, [env]),
                          self.ask("PUT", f"/api/bills/{row['id']}/auto", {"auto": True}, env, [env])):
                self.assertEqual((st, r["error"]), (403, self.VIEW))
        self.assertEqual((self.rows(self.home), self.rows(self.biz)), ([h], [b]))
        # Tati, with Household only: her view covers everything she has, and it still isn't hers to change.
        x = self.bills(self.home, [self.home], self.tati)["bills"][0]
        self.assertEqual((x["x_account_name"], x["x_block"]), ("Shop Checking", "access"))
        for st, r in (self.schedule(h["id"], self.home, self.tati, amount="1"), self.ask("DELETE", f"/api/bills/{h['id']}", None, self.home, None, self.tati)):
            self.assertEqual((st, r["error"]), (403, self.ACCESS))
        self.assertEqual(self.ask("POST", f"/api/bills/{h['id']}/enter", {"amount": "50"}, self.home, [self.home], self.tati)[0], 200)
        # Both in view: changed and deleted normally.
        both = [self.home, self.biz]
        self.assertIsNone(self.bills(self.home, both)["bills"][0]["x_block"])
        self.assertEqual(self.schedule(h["id"], self.home, view=both, amount="60")[0], 200)
        self.assertEqual(self.ask("DELETE", f"/api/bills/{h['id']}", None, self.home, both)[0], 200)
        self.assertEqual((self.rows(self.home), self.rows(self.biz)), ([], []))

    def test_a_card_payment_paid_from_another_environment_moves_there(self):
        self.world()
        card = self.system.store(1).save_account({"name": "Visa", "type": "Credit Card", "opening_date": self.day(-60), "details": {
            "due_day": 20, "auto_pay": True, "pay_mode": "fixed", "pay_amount": "200", "pay_from_account_id": self.p_chk}})
        (p,) = self.rows(1)
        st, r = self.schedule(p["id"], 1, payee="Visa payment", account_env_id=self.home, account_id=self.h_chk, amount="250")
        self.assertEqual((st, r["env_id"]), (200, self.home))
        (h,) = [x for x in self.rows(self.home) if x["active"]]
        self.assertEqual((h["x_card"], h["account_id"], h["amount"]), (f"1:{card}", self.h_chk, 25000))
        self.assertEqual([x for x in self.rows(1) if x["active"]], [])
        self.assertEqual(self.system.store(1).account(card)["details"]["pay_from_env_id"], self.home)
        # And back.
        self.assertEqual(self.schedule(h["id"], self.home, payee="Visa payment", account_env_id=1, account_id=self.p_chk)[1]["env_id"], 1)
        self.assertEqual([x for x in self.rows(self.home) if x["active"]], [])
        self.assertEqual([x["card_account_id"] for x in self.rows(1) if x["active"]], [card])

    # ----- the register -----
    def entry(self, tid=None, env=None, acct=None, view=None, who=None, **k):
        """A transfer from Household's checking to Business's, as the Transfer form sends it."""
        body = dict({"account_id": acct or self.h_chk, "date": self.day(-2), "payment": "40", "memo": "", "status": "", "number": "",
                     "payee": "", "transfer_env_id": self.biz, "transfer_account_id": self.b_chk}, **k)
        return self.ask("PUT" if tid else "POST", "/api/transactions" + (f"/{tid}" if tid else ""), body, env or self.home, view, who)

    def tx(self, env):
        return self.system.store(env).q("SELECT * FROM transactions ORDER BY id")

    def listed(self, env, acct, view=None, who=None):
        return self.ask("GET", f"/api/transactions?account={acct}", None, env, view, who)[1]

    def test_a_register_transfer_between_environments_is_a_linked_pair(self):
        self.world()
        st, r = self.entry(memo="Till float")
        self.assertEqual(st, 200)
        (h,), (b,) = self.tx(self.home), self.tx(self.biz)
        self.assertEqual((h["amount"], b["amount"], h["xlink_id"], h["xtx_id"], b["xtx_id"]), (-4000, 4000, b["xlink_id"], b["id"], h["id"]))
        # A number (and a payee) it carries stays through a change that doesn't touch them.
        self.system.store(self.home).db.execute("UPDATE transactions SET number='1042', payee='Shop' WHERE id=?", (h["id"],))
        t = self.listed(self.home, self.h_chk)[0]
        self.assertEqual(self.entry(h["id"], number=t["number"], payee=t["payee"], payment="45")[0], 200)
        (h,), (b,) = self.tx(self.home), self.tx(self.biz)
        self.assertEqual((h["number"], h["payee"], h["amount"], b["amount"]), ("1042", "Shop", -4500, 4500))
        # Turned into a withdrawal: its other side goes.
        self.assertEqual(self.entry(h["id"], transfer_env_id=None, transfer_account_id=None, category_id=None)[0], 200)
        self.assertEqual((len(self.tx(self.home)), self.tx(self.home)[0]["xlink_id"], self.tx(self.biz)), (1, None, []))

    def test_a_register_transfer_in_two_currencies_says_what_arrives(self):
        self.world()
        st, r = self.entry(env=1, acct=self.p_chk, transfer_env_id=self.home, transfer_account_id=self.h_eur)
        self.assertEqual((st, "enter how much arrived in Euro Account" in r["error"]), (400, True))
        self.assertEqual((self.tx(1), self.tx(self.home)), ([], []))   # (neither side saved)
        self.assertEqual(self.entry(env=1, acct=self.p_chk, transfer_env_id=self.home, transfer_account_id=self.h_eur, received="36.50")[0], 200)
        self.assertEqual([t["amount"] for e in (1, self.home) for t in self.tx(e)], [-4000, 3650])
        t = self.listed(1, self.p_chk)[0]
        self.assertEqual((t["x_account_name"], t["x_currency"], t["x_amount"]), ("Euro Account", "EUR", 3650))

    def test_a_transfer_is_changed_only_with_both_accounts_in_view_and_in_reach(self):
        self.world()
        tid = self.entry()[1]["id"]
        before = (self.tx(self.home), self.tx(self.biz))
        # The owner, one environment in view: both accounts named, nothing changed or deleted.
        t = self.listed(self.home, self.h_chk, [self.home])[0]
        self.assertEqual((t["x_account_name"], t["x_env_name"], t["x_block"]), ("Shop Checking", "Business", "view"))
        for st, r in (self.entry(tid, payment="1", view=[self.home]), self.ask("DELETE", f"/api/transactions/{tid}", None, self.home, [self.home]),
                      self.ask("DELETE", f"/api/transactions/{before[1][0]['id']}", None, self.biz, [self.biz])):
            self.assertEqual((st, r["error"]), (403, self.VIEW))
        # Tati shares Household, not Business: she sees where it went and can't change it, whatever is in view.
        for view in ([self.home], None):
            t = self.listed(self.home, self.h_chk, view, self.tati)[0]
            self.assertEqual((t["category_label"], t["x_account_name"], t["x_block"]), ("Transfer to Shop Checking (Business)", "Shop Checking", "access"))
            for st, r in (self.entry(tid, payment="1", view=view, who=self.tati),
                          self.entry(tid, transfer_env_id=None, transfer_account_id=None, view=view, who=self.tati),
                          self.ask("DELETE", f"/api/transactions/{tid}", None, self.home, view, self.tati)):
                self.assertEqual((st, r["error"]), (403, self.ACCESS))
        self.assertEqual((self.tx(self.home), self.tx(self.biz)), before)
        # A receipt isn't a change to the entry.
        png = base64.b64encode(b"%PDF-1 receipt").decode()
        self.assertEqual(self.ask("POST", f"/api/transactions/{tid}/attachments", {"name": "r.pdf", "data": png}, self.home, [self.home], self.tati)[0], 200)
        # Both in view: as any entry.
        both = [self.home, self.biz]
        self.assertIsNone(self.listed(self.home, self.h_chk, both)[0]["x_block"])
        self.assertEqual(self.entry(tid, payment="55", view=both)[0], 200)
        self.assertEqual(self.ask("DELETE", f"/api/transactions/{tid}", None, self.home, both)[0], 200)
        self.assertEqual((self.tx(self.home), self.tx(self.biz)), ([], []))

    def test_an_older_load_never_draws_over_a_newer_one(self):
        _node_and_chrome(self)
        self.world()
        r = _run_check(self, "stale_load_check.js", "alex", "correct-horse", "all", json.dumps(
            {"home": self.home, "biz": self.biz, "p_chk": self.p_chk, "p_sav": self.p_sav}))
        has = lambda got, **want: self.assertEqual({k: got[k] for k in want}, want)
        home, mine = r["start"]["title"], "My Checking,My Savings"
        has(r["start"], sel="all", biz=True)
        has(r["viewNew"], sel="e:1", biz=False)
        has(r["viewLate"], sel="e:1", button="Personal", biz=False, title=home)   # (Business stays off Home)
        has(r["pageLate"], hash="#/bills", title="Bills & Deposits")
        has(r["registerLate"], hash=f"#/accounts/{self.p_sav}", title="My Savings")
        for k in ("barLate", "accountsLate"):
            has(r[k], sel="e:1", button="Personal", biz=False, title=home, accounts=mine)
        self.assertEqual(r["waiting"], "Waiting")
        has(r["slow"], sel="all", biz=True, title=home)

    def test_an_entry_in_progress(self):
        _node_and_chrome(self)
        self.world()
        x = self.entry(env=1, acct=self.p_chk)[1]["id"]
        s = self.entry(env=1, acct=self.p_chk, transfer_env_id=None, transfer_account_id=self.p_sav, payment="12")[1]["id"]
        before = len(self.tx(1))
        r = _run_check(self, "cross_env_check.js", "alex", "correct-horse", "progress", json.dumps(
            {"home": self.home, "biz": self.biz, "h_chk": self.h_chk, "b_chk": self.b_chk, "p_chk": self.p_chk, "p_sav": self.p_sav, "x": x, "s": s}))
        typed = {"date": self.day(-4), "memo": "Note", "amt": "12.34", "editing": False}
        has = lambda got, want: self.assertEqual({k: got[k] for k in want}, want)
        # The view changed and still has the account: everything typed stays, nothing's asked.
        has(r["kept"], {**typed, "ask": None, "sel": "e:1", "kind": "payment", "payee": "Half", "receipt": True, "note": ""})
        has(r["cleared"], {**typed, "ask": None, "kind": "transfer", "ends": ["My Checking", "(choose the account)"],
                           "note": "The account you picked isn't in this view, so it was cleared."})
        self.assertEqual(r["noteGone"], "")
        has(r["stays"], {**typed, "kind": "transfer", "ends": ["My Checking", "My Savings"], "note": ""})
        # Leaving: warned; staying keeps it, going ahead clears it.
        self.assertEqual(r["asked"], ["Leave without saving?", "This entry isn't saved. If you leave, what you typed is cleared.",
                                      "Keep editing", "Leave without saving"])
        has(r["keep"], {**typed, "sel": "all", "kind": "transfer", "ends": ["My Checking", "My Savings"]})
        self.assertEqual(r["left"], {"sel": f"e:{self.home}", "open": False})
        has(r["after"], {"kind": "payment", "date": self.day(0), "payee": "", "memo": "", "amt": ""})
        self.assertEqual(r["unload"], [False, True])
        self.assertEqual((r["page"][0][0], r["page"][1:]), ("Leave without saving?", [f"#/accounts/{self.p_chk}", f"#/accounts/{self.p_chk}", "5"]))
        self.assertEqual(r["link"], [True, 1, 1])
        self.assertEqual(r["cleanAmt"], "")
        self.assertEqual(r["kindOnly"], [None, "deposit", None, "#/bills"])
        # An edit of a transfer between environments: only while both of its accounts are in view.
        has(r["both"], {"ask": None, "amt": "55", "editing": True, "kind": "transfer"})
        self.assertEqual((r["oneGone"], r["member"]), (True, [2, "55"]))
        has(r["editLeft"], {"sel": "e:1", "amt": "", "editing": False})
        has(r["edit"], {"ask": None, "amt": "66", "editing": True})
        self.assertFalse(r["saved"])
        has(r["moved"], {"editing": True, "ends": ["My Checking", "(choose the account)"]})
        self.assertTrue(r["moved"]["note"])
        self.assertEqual(r["back"], ["My Checking", "My Savings"])
        self.assertEqual(r["checkpoint"], "812.50")
        now = {t["id"]: t["amount"] for t in self.tx(1)}
        self.assertEqual((len(now), now[x], now[s]), (before, -4000, -6600))   # (only the saved change was kept)

    def test_the_transfer_form(self):
        _node_and_chrome(self)
        self.world()
        self.system.store(1).save_account({"name": "Euro Savings", "type": "Savings", "currency": "EUR", "opening_date": self.day(-60)})
        x = self.entry(env=1, acct=self.p_chk, number="1042")[1]["id"]
        s = self.entry(env=1, acct=self.p_chk, number="77", payee="Old note", transfer_env_id=None, transfer_account_id=self.p_sav, payment="12")[1]["id"]
        r = _run_check(self, "cross_env_check.js", "alex", "correct-horse", "form", json.dumps(
            {"home": self.home, "biz": self.biz, "h_chk": self.h_chk, "b_chk": self.b_chk, "p_chk": self.p_chk, "p_sav": self.p_sav, "x": x, "s": s}))
        self.assertEqual(r["pill"], [["Withdrawal", "true"], ["Deposit", "false"], ["Transfer", "false"]])
        self.assertEqual(r["group"], "Kind of entry")
        self.assertEqual(r["categoriesOnly"], [0, 0])             # (no account or connection in the category picker)
        self.assertEqual(r["fields"], ["Date", "From", "To", "Memo", "Amount", "Status"])
        self.assertEqual(r["compactFields"], ["Date", "From", "To", "Amount"])
        self.assertEqual(r["kept"], {"date": self.day(-4), "amt": "18.25", "memo": "Kept", "st": "C"})
        # Pinning: one side is always this register's account.
        self.assertEqual(r["start"], ["My Checking", "(choose the account)"])
        self.assertEqual(r["pickTo"], ["My Checking", "My Savings"])
        self.assertEqual(r["pickFrom"], ["Joint Checking", "My Checking"])
        self.assertEqual(r["pickBoth"], ["My Checking", "Joint Checking"])
        self.assertEqual(r["pickToAgain"], ["My Checking", "Shop Checking"])
        self.assertEqual(r["one"], ["Euro Savings", "My Checking", "My Savings"])
        self.assertEqual(r["arrives"], [False, "Amount that arrives (EUR)"])
        # The layout: one bottom row under Enter holds Balance checkpoint, Paycheck and Add a receipt, which ends
        # under Enter. (By structure, a few pixels allowed: fonts differ from one system to the next.)
        lay = r["layout"]
        for where, m in (("desktop", lay), ("390", r["phone"]["390"])):
            self.assertTrue(m["oneRow"], where)
            self.assertLessEqual(abs(m["attach"]["right"] - m["enter"]["right"]), 4, (where, m))
            self.assertGreaterEqual(m["cp"]["top"], m["enter"]["bottom"], (where, m))
        self.assertEqual(lay["other"], ["Balance checkpoint", "Paycheck…"])
        for w, m in r["phone"].items():
            self.assertLessEqual(abs(m["attach"]["right"] - m["enter"]["right"]), 4, (w, m))
            self.assertFalse(m["overflow"], w)
        self.assertEqual(r["checkpoint"], {"pills": ["Withdrawal", "Deposit", "Transfer"], "pressed": 0, "back": "Transfer"})
        # Saved from the form, two currencies: what arrives as typed.
        self.assertEqual(sorted(t["amount"] for t in self.tx(1) if t["memo"] == "Euros"), [-2000, 1800])
        # An entry between environments, Business not in view: read whole, not changed.
        self.assertEqual(r["blocked"], {"pressed": "Transfer", "from": "My Checking", "to": "Shop Checking (Business)", "note": self.VIEW, "open": 0,
                                        "edit": False, "del": False, "receipts": True})
        self.assertEqual((r["free"]["edit"], r["free"]["to"]), (True, "Shop Checking"))
        nums = {t["id"]: t for t in self.tx(1)}
        self.assertEqual((nums[x]["number"], nums[x]["amount"]), ("1042", -4100))
        self.assertEqual((nums[s]["number"], nums[s]["payee"], nums[s]["amount"]), ("77", "Old note", -1300))
        self.assertEqual(self.tx(self.biz)[0]["amount"], 4100)
        # Quick add: its accounts follow the view too, and an entry is made where its account is.
        self.assertEqual(r["quickAll"], ["Personal", "Household", "Business"])
        self.assertEqual(r["quickOne"], ["Euro Savings", "My Checking", "My Savings"])
        self.assertEqual([t["amount"] for t in self.tx(self.home)], [-900])
        self.assertEqual(sorted(t["amount"] for t in self.tx(self.biz)), [900, 4100])

    def test_the_scheduled_item_editor(self):
        _node_and_chrome(self)
        self.world()
        self.schedule(payee="Shared cost")
        r = _run_check(self, "cross_env_check.js", "alex", "correct-horse", "bills", json.dumps(
            {"home": self.home, "biz": self.biz, "h_chk": self.h_chk, "b_chk": self.b_chk, "p_chk": self.p_chk}))
        self.assertFalse(r["asked"])   # (no question about the environment)
        self.assertEqual(r["all"], ["Personal: My Checking, My Savings", "Household: Euro Account, Joint Checking", "Business: Shop Checking"])
        self.assertEqual(r["one"], ["My Checking", "My Savings"])   # (one environment in view: its own)
        self.assertEqual(r["arrives"], [False, "Usually arrives (EUR)"])
        self.assertEqual(r["cards"], {"Personal": 0, "Household": 2, "Business": 1})   # (each half where it belongs)
        self.assertEqual((r["locked"]["note"], r["locked"]["buttons"], r["locked"]["open"]), (self.VIEW, ["Close"], 0))
        self.assertEqual(r["locked"]["picks"], ["Joint Checking", "Shop Checking"])
        self.assertEqual((r["open"]["note"], r["open"]["buttons"]), ("", ["Delete", "Cancel", "Save"]))
        self.assertEqual(r["moved"], self.home)


class LeftoversPackageTests(unittest.TestCase):
    """The triaged leftovers (2026-12-24): unfinished entries and in-page actions, cancelling something new in
    another environment, what the screens show against what's saved, and small forms and wording."""
    setUp, tearDown, day, cat = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                 OvernightFixTests.cat)
    serve = RegisterActionTests.serve

    def world(self):
        """The environment bar's world (an account of Ana's shared into Household), with a few entries."""
        EnvBarTests.world(self)
        st = self.system.store(1)
        self.tx = st.save_transaction({"account_id": self.p_chk, "date": self.day(-3), "payee": "Shop", "amount": "-20"})
        st.save_transaction({"account_id": self.p_chk, "date": self.day(-15), "payee": "Cafe", "amount": "-7"})
        parts = [st.save_transaction({"account_id": self.p_chk, "date": self.day(-4), "payee": "Market", "amount": a}) for a in ("-5", "-6")]
        st.db.execute("UPDATE transactions SET group_id=1 WHERE id IN (?,?)", parts)
        st.db.commit()
        self.shared_tx = self.system.store(self.anacards).save_transaction(
            {"account_id": self.ana_visa, "date": self.day(-3), "payee": "Shoes", "amount": "-30"})

    def look(self, part):
        return _run_check(self, "leftovers_check.js", "alex", "correct-horse", part, json.dumps(
            {"chk": self.p_chk, "tx": self.tx, "group": 1, "share": self.sid, "sharedTx": self.shared_tx, "home": self.home, "biz": self.biz}))

    # ----- commit 2 -----
    def asked(self, part, *actions):
        _node_and_chrome(self)
        self.world()
        r = self.look(part)
        for k in actions:
            x = r[k]
            self.assertEqual((x["asked"], x["again"]), (True, True), k)
            self.assertEqual(x["kept"], ["Half|12.34", x["before"]], k)      # (nothing changed, nothing lost)
            self.assertNotEqual(x["left"][1], x["before"], k)               # (it happened)
            self.assertNotIn("Half", x["left"][0], k)
            self.assertNotIn("12.34", x["left"][0], k)
        return r

    def test_an_unfinished_entry_and_the_rows_and_search(self):
        r = self.asked("drafts", "shared", "row", "group", "search", "clear", "escape")
        self.assertEqual(r["clean"], [False, str(self.tx)])                 # (nothing typed: no question)
        self.assertEqual(r["row"]["left"], ["Shop|20.00", str(self.tx)])
        self.assertEqual(r["shared"]["left"], ["Shoes|30.00", str(self.shared_tx)])
        self.assertEqual([r[k]["left"][1] for k in ("search", "clear", "escape")], [1, 3, 3])

    def test_an_unfinished_entry_and_the_filters(self):
        r = self.asked("filters", "tick", "status", "amount", "date", "menu")
        self.assertEqual([r[k]["left"][1][0] for k in ("tick", "status", "amount", "date", "menu")], [1, 0, 1, 2, 1])

    def test_cancelling_something_new_goes_back_to_where_it_was(self):
        _node_and_chrome(self)
        self.world()
        r = self.look("create")
        self.assertEqual((r["was"]["env"], r["during"]), (1, self.home))
        for k in ("cancel", "escape", "close", "loan", "loanEscape", "handedCancel", "assetCancel"):
            self.assertEqual(r[k], r["was"], k)
        self.assertEqual((r["handed"], r["asset"], r["toolDuring"]), ([self.home, True], self.home, self.home))
        self.assertEqual(r["tool"][1:], [r["tool"][0], "10000"])
        self.assertEqual(r["shared"][1:], [r["shared"][0], "Half|9"])
        self.assertEqual(r["shared"][0]["share"], self.sid)
        self.assertEqual((r["sharedDuring"], r["sharedCancel"]), (self.biz, r["shared"][0]))
        self.assertEqual((r["saved"]["env"], r["saved"]["title"], r["saved"]["last"]), (self.home, r["saved"]["title"], str(self.home)))
        self.assertTrue(r["saved"]["title"].startswith("Vacation"))
        self.assertEqual([a["name"] for a in self.system.store(1).accounts()], ["Personal Checking"])

    # ----- commit 3 -----
    def test_what_the_screens_show_is_what_is_saved(self):
        _node_and_chrome(self)
        self.world()
        from moneyapp.store import to_cents
        st = self.system.store(1)
        sav = st.save_account({"name": "Savings", "type": "Savings", "opening_balance": "0", "opening_date": self.day(-30)})
        groc, fun = (next(c["id"] for c in st.categories() if c["full_name"] == n) for n in ("Groceries", "Dining Out"))

        def split(*lines):
            return st.save_split({"account_id": self.p_chk, "date": self.day(-6), "payee": "Parts", "lines": [
                dict({"amount": a, "memo": "", "category_id": c}, **k) for a, c, k in lines]})
        small = split(("-0.15", groc, {}), ("-0.13", fun, {}))
        mixed = split(("-3", groc, {}), ("-5", None, {"transfer_account_id": sav}), ("-4", fun, {}))
        # (1.005 typed is one thousand and five, as 3.459 always was: only 1.0050 says 1.005)
        typed = ["0.145", "0.125", "-0.145", "1.005", "1.0050", "-1.0050", "(0.145)", "0,145", "1,234.565", "1.234,565", "0.1449", "8.165",
                 "8.1650", "2.6750", ".285", "0.575", "1 234,5650", "12.", "0", "", "abc", "1.2.3", "1000000000000.01"]

        def server(x):
            try:
                return to_cents(x) if x else None
            except ApiError:
                return None
        n = len(st.q("SELECT id FROM transactions"))
        r = _run_check(self, "leftovers_check.js", "alex", "correct-horse", "cents", json.dumps(
            {"chk": self.p_chk, "typed": typed, "small": small["ids"][0], "smallGroup": small["group_id"], "mixed": mixed["group_id"], "other": fun}))
        self.assertEqual(r["cents"], [server(x) for x in typed])
        self.assertEqual(r["cents"][:6], [15, 13, -15, 100500, 101, -101])
        self.assertEqual(r["total"], {"0.145": "Total $0.28", "1.0050": "Total $1.16"})
        self.assertEqual((r["left"], r["leftZero"]), ("$0.08", "$0.00"))
        self.assertEqual(r["rebalance"], ["-$0.35", "$0.07", "$0.00"])
        self.assertEqual(sorted(x["amount"] for x in st.q("SELECT amount FROM transactions WHERE group_id=?", (small["group_id"],))), [-22, -13])
        start = st.reconcile_scope(self.p_chk)["start"]
        money = lambda c: f"{'-' if c < 0 else ''}${abs(c) / 100:,.2f}"   # noqa: E731
        self.assertEqual(r["diff"], [money(c - start) for c in (15, -15, 101)])
        self.assertEqual(st.q1("SELECT amount FROM transactions WHERE payee='Quick'")["amount"], -101)
        self.assertIn("1.01", r["quick"])
        # The copy: categories only, and the transfer part says what it is and stays one.
        a, x, b = r["copy"]
        for p, name in ((a, "Groceries"), (b, "Dining Out")):
            self.assertEqual((p["groups"], p["values"], p["note"]), (["Expense", "Income", "Other"], [], None))
            self.assertIn(name, p["picked"])
        self.assertEqual((x["groups"], x["note"]), (None, "Transfer to Savings\nStays a transfer, as in the original payment."))
        made = st.q("SELECT * FROM transactions WHERE account_id=? AND payee='Parts' AND date=? ORDER BY id", (self.p_chk, self.day(0)))
        self.assertEqual([(m["amount"], m["category_id"], bool(m["transfer_id"])) for m in made], [(-300, fun, False), (-500, None, True), (-400, fun, False)])
        self.assertEqual(st.account(sav)["balance"], 1000)
        self.assertEqual(len(st.q("SELECT id FROM transactions")), n + 1 + 4)
        self.assertNotIn("registerCatOptions", RegisterFilterTests.app_js(self))

    # ----- commit 4 -----
    def test_the_entry_card_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        st = self.system.store(1)
        sav = st.save_account({"name": "Savings", "type": "Savings", "opening_balance": "0", "opening_date": self.day(-30)})
        mixed = st.save_split({"account_id": self.p_chk, "date": self.day(-6), "payee": "Parts", "lines": [
            {"amount": "-3", "memo": "One"}, {"amount": "-5", "memo": "Two", "transfer_account_id": sav}]})
        cat = lambda n: next(c["id"] for c in st.categories() if c["full_name"] == n)   # noqa: E731
        stub = self.c.call("POST", "/api/paystubs", {"account_id": self.p_chk, "date": self.day(-5), "employer": "Work", "lines": [
            {"side": "earn", "label": "Gross pay", "amount": "1000", "category_id": cat("Wages & Salary : Gross Pay")},
            {"side": "deduct", "label": "Tax", "amount": "200", "category_id": cat("Taxes : Federal Income Tax")}]}, env=1)
        r = _run_check(self, "leftovers_check.js", "alex", "correct-horse", "forms", json.dumps(
            {"chk": self.p_chk, "tx": self.tx, "group": 1, "mixed": mixed["group_id"], "stub": stub["group_id"],
             "widths": [[1300, 480], [1300, 420], [390, 0]]}))
        # The read-only views: every label belongs to its box, every box has its label.
        for k, labels in (("split", ["Date", "Pay to", "Amount"]), ("mixed", ["Date", "Pay to", "Parts", "Amount"]),
                          ("stub", ["Date", "From (payer)", "Gross pay", "Take-home pay"])):
            self.assertEqual(r[k], {"labels": labels, "paired": True, "inputs": True}, k)
        # The checkpoint box takes a minus, so it doesn't ask for the decimal pad (an iPhone's has no minus key).
        self.assertEqual(r["checkpoint"], {"mode": None, "im": "", "signed": True, "amount": False, "typed": "-12.50"})
        # The kind row wraps in the card it's given, not by the window: nothing sticks out of it.
        for w, at in r["width"].items():
            self.assertEqual({k: v[0] for k, v in at.items()}, {k: 0 for k in at}, w)
            self.assertEqual(len(at), 10, at)
            for k in ("payment", "transfer", "viewing", "editing", "split") if w != "390" else at:
                self.assertEqual(at[k], [0, 0, 0], (w, k))

    def test_a_date_refusal_names_the_label(self):
        self.world()
        st, ask = self.system.store(1), lambda *a, **k: CrossEnvironmentTests.ask(self, *a, **k)
        card = st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "0", "opening_date": self.day(-60), "details": {
            "due_day": 20, "auto_pay": True, "pay_mode": "fixed", "pay_amount": "200", "pay_from_account_id": self.p_chk}})
        inv = st.save_account({"name": "Brokerage", "type": "Investment", "opening_balance": "10", "opening_date": self.day(-60)})
        val = st.update_value(inv, self.day(-3), "1100")["id"]
        pay = st.q1("SELECT id FROM bills WHERE card_account_id=?", (card,))["id"]
        promo = st.save_promo({"name": "TV", "balance": "100", "end_date": self.day(200), "section_name": "Elsewhere"})
        promo = promo["id"] if isinstance(promo, dict) else promo
        st.db.execute("UPDATE promos SET balance_date='soon' WHERE id=?", (promo,))
        st.db.commit()
        bad, chk = "soon", self.p_chk
        bill = {"kind": "bill", "payee": "Power", "account_id": chk, "amount": "5", "frequency": "Monthly", "next_date": bad}
        entry = {"account_id": chk, "date": bad, "payee": "X", "payment": "5"}
        cases = [
            ("Next date", "POST", "/api/bills", bill), ("Next date", "PUT", f"/api/bills/{pay}", dict(bill, kind="transfer", to_account_id=card)),
            ("Date paid", "PUT", "/api/transactions/group/1", {"date": bad}),
            ("Statement date", "POST", f"/api/accounts/{card}/statement", {"date": bad, "balance": "5"}),
            ("Statement date", "GET", f"/api/accounts/{card}/statement/preview?date={bad}&balance=5", None),
            ("Statement date", "GET", f"/api/accounts/{chk}/reconcile?date={bad}", None),
            ("Statement date", "POST", f"/api/accounts/{chk}/reconcile", {"statement_balance": "5", "statement_date": bad, "ids": []}),
            ("Balance date", "POST", f"/api/tracker/promos/1/{promo}/move", {"to_env": self.home}),
            ("Date", "POST", f"/api/accounts/{inv}/value", {"date": bad, "value": "5"}), ("Date", "PUT", f"/api/transactions/{val}", {"account_id": inv, "date": bad, "value": "5"}),
            ("Date", "POST", "/api/transactions", entry), ("Date", "PUT", f"/api/transactions/{self.tx}", entry),
            ("Date", "POST", "/api/transactions", dict(entry, transfer_env_id=self.biz, transfer_account_id=self.b_chk)),
            ("Date", "GET", f"/api/accounts/{card}/statement/preview?pay_date={bad}&balance=5", None)]
        for label, method, path, body in cases:
            code, r = ask(method, path, body)
            self.assertEqual((code, r.get("error")), (400, f"'{label}' must be a date like 2026-01-31"), (method, path))
        from moneyapp.store import parse_date
        with self.assertRaises(ApiError) as e:
            parse_date(bad)
        self.assertEqual(str(e.exception), "'Date' must be a date like 2026-01-31")   # (a caller naming nothing)
        # In the person's language, the label included.
        node = shutil.which("node")
        if not node:
            self.skipTest("node isn't installed")
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        labels = sorted({c[0] for c in cases})
        for lang, words in (("fr", "doit être une date"), ("es", "debe ser una fecha"), ("pt", "precisa ser uma data")):
            out = subprocess.run([node, "-e", """
                const fs = require("fs"), [root, lang, list] = process.argv.slice(1);
                global.document = { documentElement: {}, body: {} }; global.location = { search: "" }; global.localStorage = { getItem() { return null; } };
                const read = f => fs.readFileSync(root + "/moneyapp/static/" + f, "utf8");
                (0, eval)(read("i18n.js") + ";LANG = " + JSON.stringify(lang) + ";global.tr = tr; global.I18N = I18N;");
                (0, eval)(read("lang/" + lang + ".js"));
                console.log(JSON.stringify(JSON.parse(list).map(x => [tr("'" + x + "' must be a date like 2026-01-31"), tr(x)])));""",
                                  root, lang, json.dumps(labels)], capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr)
            for label, (msg, name) in zip(labels, json.loads(out.stdout)):
                self.assertIn(words, msg, (lang, label))
                self.assertIn(name, msg, (lang, label))
                if (lang, label) != ("fr", "Date"):   # (the same word in French)
                    self.assertNotEqual(name, label, lang)


class PhysicalAssetTests(unittest.TestCase):
    """A physical asset (property, vehicle, other physical) holds no money (Mike's ruling, 2026-12-24):
    value entries only. Investment, Retirement and financial assets take money as before."""
    setUp, tearDown, day, cat = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                 OvernightFixTests.cat)
    serve = RegisterActionTests.serve

    def world(self):
        EnvBarTests.world(self)
        st = self.st1 = self.system.store(1)
        new = lambda s, name, typ, bal="0", **det: s.save_account(   # noqa: E731
            {"name": name, "type": typ, "opening_balance": bal, "opening_date": self.day(-60), "details": det})
        self.sav = new(st, "Savings", "Savings")
        self.k401 = new(st, "My 401k", "Retirement", "1000")
        self.car = new(st, "Car", "Asset", "20000", asset_kind="vehicle")
        self.house = new(st, "House", "Asset", "300000", asset_kind="property")
        self.ring = new(st, "Ring", "Asset", "900", asset_kind="physical")
        self.bond = new(st, "Bond", "Asset", "500", asset_kind="financial")
        self.plain = new(st, "Unsorted", "Asset", "70")   # (its kind was never chosen)
        self.van = new(self.system.store(self.biz), "Biz Van", "Asset", "9000", asset_kind="vehicle")

    def ask(self, method, path, body=None, env=1):
        return CrossEnvironmentTests.ask(self, method, path, body, env=env)

    def counts(self):
        return [[s.q1(f"SELECT COUNT(*) n FROM {t}")["n"] for t in ("transactions", "bills", "loans")]
                for s in (self.st1, self.system.store(self.biz))] + [self.system.q1("SELECT COUNT(*) n FROM links")["n"]]

    def old_entry(self, other=None, **k):
        """A money entry in the car from before the rule."""
        self.st1.refuse_physical, self.st1.physical_assets = lambda *a, **k: None, lambda aids: []
        try:
            return self.st1.save_transaction(dict({"account_id": self.car, "date": self.day(-5), "payee": "Old", "amount": "50",
                                                   "transfer_account_id": other}, **k))
        finally:
            del self.st1.refuse_physical, self.st1.physical_assets

    def test_every_way_in_is_refused(self):
        self.world()
        chk, d = self.p_chk, self.day(-1)
        gross = next(c["id"] for c in self.st1.categories() if c["full_name"] == "Wages & Salary : Gross Pay")
        entry = {"account_id": chk, "date": d, "payee": "X", "payment": "5"}
        bill = {"kind": "bill", "payee": "B", "account_id": chk, "amount": "5", "frequency": "Monthly", "next_date": d}
        loan = {"name": "L", "original_amount": "1000", "apr": "5", "payments_per_year": 12, "num_payments": 12,
                "first_payment": self.day(5), "pay_from_account_id": chk}
        stub = {"account_id": chk, "date": d, "employer": "W", "lines": [
            {"side": "earn", "label": "Gross", "amount": "100", "category_id": gross}]}
        tid = self.st1.save_transaction({"account_id": chk, "date": d, "payee": "Shop", "amount": "-20"})
        bid = self.st1.save_bill(dict(bill))
        for phys in (self.car, self.house, self.ring):
            before = self.counts()
            for method, path, body in (
                    ("POST", "/api/transactions", dict(entry, account_id=phys)),
                    ("POST", "/api/transactions", {"account_id": phys, "date": d, "payee": "X", "deposit": "5"}),
                    ("POST", "/api/transactions", dict(entry, transfer_account_id=phys)),
                    ("POST", "/api/transactions", dict(entry, account_id=phys, transfer_account_id=chk)),
                    ("PUT", f"/api/transactions/{tid}", dict(entry, transfer_account_id=phys)),
                    ("POST", f"/api/transactions/{tid}/account", {"account_id": phys}),
                    ("POST", "/api/transactions/split", {"account_id": chk, "date": d, "lines": [
                        {"amount": "-1"}, {"amount": "-2", "transfer_account_id": phys}]}),
                    ("POST", "/api/bills", dict(bill, account_id=phys)),
                    ("POST", "/api/bills", dict(bill, kind="transfer", to_account_id=phys)),
                    ("POST", "/api/bills", dict(bill, kind="transfer", account_id=phys, to_account_id=chk)),
                    ("POST", "/api/bills", dict(bill, kind="deposit", splits=[{"account_id": phys, "amount": "1"}])),
                    ("POST", f"/api/bills/{bid}/enter", {"account_id": phys, "amount": "5"}),
                    ("POST", "/api/loans", dict(loan, pay_from_account_id=phys)),
                    ("POST", "/api/loans", dict(loan, escrow="5", escrow_account_id=phys)),
                    ("POST", "/api/accounts", {"name": "Visa", "type": "Credit Card", "details": {
                        "due_day": 20, "auto_pay": True, "pay_mode": "varies", "pay_from_account_id": phys}}),
                    ("POST", "/api/paystubs", dict(stub, account_id=phys)),
                    ("POST", "/api/paystubs", dict(stub, lines=stub["lines"] + [
                        {"side": "deduct", "label": "To it", "amount": "5", "account_id": phys}]))):
                code, r = self.ask(method, path, body)
                self.assertEqual(code, 400, (method, path, body, r))
                self.assertIn("is a physical asset, so it holds no money", r["error"], (method, path, body))
            self.assertEqual(self.counts(), before)   # (nothing written, not even a part)
        # Between environments, either way round and scheduled: nor is a connection left behind.
        before = self.counts()
        for path, body in (("/api/transactions", dict(entry, transfer_account_id=self.van, transfer_env_id=self.biz)),
                           ("/api/transactions", dict(entry, account_id=self.car, transfer_account_id=self.b_chk, transfer_env_id=self.biz)),
                           ("/api/bills", dict(bill, kind="transfer", account_env_id=1, to_env_id=self.biz, to_account_id=self.van))):
            code, r = self.ask("POST", path, body)
            self.assertEqual(code, 400, r)
            self.assertIn("holds no money", r["error"])
        self.assertEqual(self.counts(), before)

    def links(self):
        return self.system.q("SELECT * FROM links ORDER BY id")

    def refused_link(self, name, path, body):
        """The connection is refused, naming the asset, and no request is made or changed."""
        before = self.links()
        code, r = self.ask("POST", path, body)
        self.assertEqual((code, r["error"]), (400, f"{name} is a physical asset, so it holds no money and can't be connected."))
        self.assertEqual(self.links(), before)

    def test_a_connection_to_one_is_not_made(self):
        self.world()
        body = {"env_id": 1, "account_id": self.p_chk, "other_env_id": self.biz}
        for aid, name in ((self.car, "Car"), (self.house, "House"), (self.ring, "Ring")):
            self.refused_link(name, "/api/links", dict(body, account_id=aid))
            self.refused_link(name, "/api/links", dict(body, account_id=aid, other_account_id=self.b_chk))
        self.refused_link("Biz Van", "/api/links", dict(body, other_account_id=self.van))
        self.assertEqual(self.links(), [])

    def test_a_connection_to_one_is_not_approved(self):
        self.world()
        body = {"env_id": 1, "account_id": self.p_chk, "other_env_id": self.biz}
        # The approving side picks one.
        lid = self.c.call("POST", "/api/links", body)["id"]
        self.refused_link("Biz Van", f"/api/links/{lid}/approve", {"account_id": self.van})
        # A request from before the rule, naming one on either side.
        for account_a, account_b, name in ((self.car, self.b_chk, "Car"), (self.sav, self.van, "Biz Van")):
            old = self.system.exec("INSERT INTO links(env_a,account_a,env_b,account_b,status,created_by,created,approved_a_by) "
                                   "VALUES(1,?,?,?,'pending',?,'2026-12-01',?)", (account_a, self.biz, account_b, self.me, self.me))
            self.refused_link(name, f"/api/links/{old}/approve", {})
        self.assertEqual({x["status"] for x in self.links()}, {"pending"})

    def test_a_connection_between_money_accounts_still_works(self):
        self.world()
        for account, other in ((self.p_chk, None), (self.bond, self.b_chk)):   # (a financial asset takes money)
            lid = self.c.call("POST", "/api/links", {"env_id": 1, "account_id": account, "other_env_id": self.biz,
                                                     "other_account_id": other})["id"]
            self.c.call("POST", f"/api/links/{lid}/approve", {"account_id": self.b_chk})
            usable = self.c.call("GET", f"/api/links/usable?account={account}", env=1)
            self.assertEqual([(x["link_id"], x["account_id"]) for x in usable], [(lid, self.b_chk)])
        biz = self.system.store(self.biz)
        was = biz.account(self.b_chk)["balance"]
        self.c.call("POST", "/api/transactions", {"account_id": self.p_chk, "date": self.day(-1), "payment": "5",
                                                  "transfer_account_id": self.b_chk, "transfer_env_id": self.biz}, env=1)
        self.assertEqual(biz.account(self.b_chk)["balance"], was + 500)

    def test_what_takes_money_still_does(self):
        self.world()
        st, chk, d = self.st1, self.p_chk, self.day(-1)
        for acct in (self.k401, self.bond, self.plain):
            was = st.account(acct)["balance"]
            self.assertFalse(st.account(acct)["no_money"])
            self.c.call("POST", "/api/transactions", {"account_id": chk, "date": d, "payment": "25", "transfer_account_id": acct}, env=1)
            self.assertEqual(st.account(acct)["balance"], was + 2500)
            self.c.call("POST", "/api/transactions", {"account_id": acct, "date": d, "payment": "10", "transfer_account_id": chk}, env=1)   # a withdrawal
            self.c.call("POST", "/api/transactions", {"account_id": acct, "date": d, "deposit": "1", "payee": "Interest"}, env=1)
            self.assertEqual(st.account(acct)["balance"], was + 1600)
            self.c.call("POST", "/api/bills", {"kind": "transfer", "payee": "Monthly", "account_id": chk, "to_account_id": acct,
                                               "amount": "5", "frequency": "Monthly", "next_date": self.day(9)}, env=1)

    def test_a_value_entry_is_unaffected(self):
        self.world()
        st = self.st1
        tid = self.c.call("POST", f"/api/accounts/{self.car}/value", {"date": self.day(-3), "value": "18000"}, env=1)["id"]
        self.assertEqual(st.account(self.car)["balance"], 1800000)
        self.c.call("PUT", f"/api/transactions/{tid}", {"account_id": self.car, "date": self.day(-2), "value": "17500", "status": ""}, env=1)
        self.assertEqual(st.account(self.car)["balance"], 1750000)
        self.c.call("DELETE", f"/api/transactions/{tid}", env=1)
        self.assertEqual(st.account(self.car)["balance"], 2000000)

    def test_an_entry_from_before_can_be_deleted_not_changed(self):
        self.world()
        st, chk = self.st1, self.p_chk
        t1, t2 = self.old_entry(), self.old_entry(chk)
        body = {"account_id": self.car, "date": self.day(-5), "payee": "Old", "deposit": "50"}
        for change in ({"deposit": "60"}, {"payee": "New"}, {"memo": "m"}, {"date": self.day(-4)}, {"transfer_account_id": self.sav}):
            code, r = self.ask("PUT", f"/api/transactions/{t1}", dict(body, **change))
            self.assertEqual(code, 400, change)
            self.assertIn("holds no money", r["error"])
        self.assertEqual(self.ask("POST", f"/api/transactions/{t1}/duplicate")[0], 400)
        plan = st.bulk_edit([t1], {"memo": "all"}, apply=True)
        self.assertEqual((plan["changed"], plan["skipped"]), (0, {"physical": 1}))
        # Cleared, it's locked: its status can still change, so it can be unlocked and deleted.
        self.c.call("PUT", f"/api/transactions/{t1}", dict(body, status="C"), env=1)
        self.assertNotEqual(self.ask("DELETE", f"/api/transactions/{t1}")[0], 200)
        self.c.call("PUT", f"/api/transactions/{t1}", dict(body, status="", confirm=True), env=1)
        self.c.call("DELETE", f"/api/transactions/{t1}", env=1)
        # A transfer, from its other side: deleting takes both halves; or it's pointed somewhere that takes money.
        other = st.q1("SELECT transfer_id t FROM transactions WHERE id=?", (t2,))["t"]
        self.c.call("PUT", f"/api/transactions/{other}", {"account_id": chk, "date": self.day(-5), "payee": "Old", "payment": "50",
                                                          "transfer_account_id": self.sav}, env=1)
        self.assertEqual(st.account(self.sav)["balance"], 5000)
        t3 = self.old_entry(chk)
        self.c.call("DELETE", f"/api/transactions/{t3}", env=1)
        self.assertEqual(st.q("SELECT id FROM transactions WHERE account_id=?", (self.car,)), [])

    def test_the_screens_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        val = self.st1.update_value(self.car, self.day(-3), "18000")["id"]
        # (two of Ana's accounts shared in for entering, and a connection waiting for Business to approve)
        anas, shared = self.system.store(self.anacards), []
        for name, typ, det in (("Ana's Car", "Asset", {"asset_kind": "vehicle"}), ("Ana's Checking", "Checking", {})):
            aid = anas.save_account({"name": name, "type": typ, "opening_balance": "700", "opening_date": self.day(-60), "details": det})
            shared.append(self.ana.call("POST", "/api/shares", {"env_id": self.anacards, "account_id": aid, "to_user": "alex",
                                                                "access": "edit"})["id"])
            self.c.call("POST", f"/api/shares/{shared[-1]}/approve", {"env_id": 1})
        link = self.system.request_link(self.me, 1, self.sav, self.biz)
        r = _run_check(self, "physical_asset_check.js", "alex", "correct-horse", json.dumps(
            {"chk": self.p_chk, "car": self.car, "val": val, "day": self.day(-1), "biz": self.biz, "link": link,
             "sharedCar": shared[0], "sharedChk": shared[1],
             "names": {"car": "Car", "checking": "Personal Checking", "shared car": "Ana's Car", "shared checking": "Ana's Checking"},
             "file": "Account,Date,Payee,Category,Amount\nCar,2026-01-05,Shop,Groceries,-5.00\nSavings,2026-01-06,Shop,Groceries,-6.00\n"}))
        no, yes = {"Car", "House", "Ring", "Biz Van"}, {"My 401k", "Bond", "Unsorted", "Savings"}
        self.assertEqual(set(r["pickers"]), {"entry from", "entry to", "bill account", "bill from", "bill to", "quick out", "quick in",
                                             "quick from", "quick to", "move", "paycheck into"})
        for where, names in r["pickers"].items():
            self.assertEqual(no & set(names), set(), where)
            self.assertLessEqual(yes, set(names), where)
        self.assertEqual([n for n in r["category"] if n in no | yes], [])
        # The vehicle's register: date and value only.
        self.assertEqual(r["form"], {"labels": ["Date", "Value on that date"], "inputs": ["e_date", "e_value"], "buttons": ["Enter"], "kinds": 0})
        self.assertEqual(r["dialog"], ["Date", "Value on that date"])
        self.assertTrue(r["leave"])      # (typed and not saved: asked before leaving)
        self.assertEqual(r["carried"], [self.day(-1), "17500"])
        got = self.st1.q("SELECT date, value_cents, amount FROM transactions WHERE account_id=? ORDER BY date", (self.car,))
        self.assertEqual([tuple(x.values()) for x in got], [(self.day(-3), 1800000, 0), (self.day(-1), 1750000, 0)])
        # An existing value entry opens, and edits, as before.
        self.assertEqual(r["existing"], {"kinds": 0, "value": "18000.00", "edit": True, "saved": True})
        self.assertEqual(r["financial"], {"kinds": 3, "stub": True})
        # Nothing to balance in a physical asset, its own or shared in; money accounts keep the button, and it opens.
        self.assertEqual(r["balance"], {"car": False, "checking": True, "shared car": False, "shared checking": True, "opens": True})
        # A file's entries never go into one, not even one with the same name.
        self.assertEqual([x["chosen"] for x in r["into"]], ["new", str(self.sav)])
        for x in r["into"]:
            self.assertEqual({"Into " + n for n in no} & set(x["names"]), set())
            self.assertLessEqual({"Into " + n for n in yes}, set(x["names"]))
        # Nor is one an end of a connection.
        self.assertEqual(no & set(r["connect"]["from"]), set())
        self.assertLessEqual(yes, set(r["connect"]["from"]))
        self.assertEqual(r["connect"]["to"], ["(let their owner pick)", "Biz Account"])
        self.assertEqual(r["connect"]["approve"], ["Biz Account"])


class CloseDeleteTests(unittest.TestCase):
    """Closing an account drops the bills and promotions connected to it; deleting one asks (Mike, 2026-12-28)."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve = RegisterActionTests.serve

    def raw(self, bid):
        return self.st.q1("SELECT * FROM bills WHERE id=?", (bid,))

    def points(self, bid):
        r = self.raw(bid)
        return r["kind"], r["active"], r["to_account_id"], r["card_account_id"], r["loan_account_id"]

    def card(self, name, promos=1):
        """A card paid by itself from checking, also paid by a transfer from savings, with promotions; one
        payment of each is already made. (the card, its own bill, the transfer)"""
        st = self.st
        aid = st.save_account(self.form(name))
        own = st.q1("SELECT id FROM bills WHERE card_account_id=?", (aid,))["id"]
        extra = st.save_bill({"kind": "transfer", "payee": name + " extra", "account_id": self.sav, "to_account_id": aid,
                              "amount": "25", "next_date": self.day(3)})
        for bid in (own, extra):
            st.enter_bill(bid, {})
        for i in range(promos):
            st.save_promo({"name": f"{name} promo {i}", "balance": "600", "end_date": self.day(200), "account_id": aid})
        return aid, own, extra

    def form(self, name, **k):
        return dict({"name": name, "type": "Credit Card", "opening_balance": "-500", "opening_date": self.day(-60),
                     "details": {"auto_pay": True, "due_day": 15, "pay_mode": "fixed", "pay_amount": "50", "pay_from_account_id": self.chk}}, **k)

    def world(self):
        self.chk, self.sav = self.acct("Checking"), self.acct("Savings", "Savings")
        self.power = self.st.save_bill({"kind": "bill", "payee": "Electric", "account_id": self.chk, "amount": "80", "next_date": self.day(4)})
        self.st.save_promo({"name": "Sofa", "balance": "900", "end_date": self.day(200), "section_name": "Store card"})

    def promos(self):
        return sorted((s["name"], s["account_id"], p["name"]) for s in self.st.promotions()["sections"] for p in s["promos"])

    def test_closing_drops_what_is_connected(self):
        self.world()
        st = self.st
        aid, own, extra = self.card("Visa")
        self.assertEqual(st.connected(aid), {"bills": 2, "promos": 1})
        paid, power = [self.history(b) for b in (own, extra)], self.raw(self.power)
        self.assertEqual([len(h) for h in paid], [1, 1])
        entries = st.q("SELECT * FROM transactions ORDER BY id")
        # From its form, with auto-pay still ticked there: the payment isn't scheduled again by the same save.
        st.save_account(self.form("Visa", closed=True), aid)
        self.assertEqual((st.account(aid)["closed"], self.raw(own)["active"], self.raw(extra)["active"]), (1, 0, 0))
        self.assertEqual([self.history(b) for b in (own, extra)], paid)
        self.assertEqual(self.promos(), [("Store card", None, "Sofa")])
        self.assertEqual(st.connected(aid), {"bills": 0, "promos": 0})
        # The bill paid from checking, and every entry: as they were.
        self.assertEqual((self.raw(self.power), st.q("SELECT * FROM transactions ORDER BY id")), (power, entries))
        # Saved again while closed: still nothing scheduled.
        st.save_account(self.form("Visa", closed=True, notes="old card"), aid)
        self.assertEqual((self.raw(own)["active"], self.raw(extra)["active"]), (0, 0))
        # Closing the account bills are paid from leaves them alone.
        st.set_closed(self.chk, True)
        self.assertEqual(self.raw(self.power), power)

    def test_closing_with_nothing_connected_changes_only_that(self):
        self.world()
        cash = self.acct("Wallet", "Cash")
        before = [self.st.q("SELECT * FROM bills"), self.promos()]
        self.assertEqual(self.st.connected(cash), {"bills": 0, "promos": 0})
        self.st.save_account({"name": "Wallet", "type": "Cash", "opening_balance": "1000", "opening_date": self.day(-60), "closed": True}, cash)
        self.assertEqual([self.st.q("SELECT * FROM bills"), self.promos()], before)
        self.assertEqual(self.st.account(cash)["closed"], 1)

    def test_reopening_restores_nothing(self):
        self.world()
        aid, own, extra = self.card("Visa")
        self.st.set_closed(aid, True)
        self.st.set_closed(aid, False)
        self.assertEqual((self.st.account(aid)["closed"], self.raw(own)["active"], self.raw(extra)["active"]), (0, 0, 0))
        self.assertEqual(self.promos(), [("Store card", None, "Sofa")])
        # (its details saved open with auto-pay on: the card's own payment is scheduled, as ever; nothing else)
        self.st.save_account(self.form("Visa"), aid)
        self.assertEqual((self.raw(own)["active"], self.raw(extra)["active"]), (1, 0))

    def test_a_refused_close_drops_nothing(self):
        self.world()
        aid, own, extra = self.card("Visa")
        with self.assertRaises(ApiError):
            self.st.save_account(self.form("Checking", closed=True), aid)
        self.assertEqual((self.st.account(aid)["closed"], self.st.connected(aid)), (0, {"bills": 2, "promos": 1}))

    def test_deleting_and_keeping(self):
        self.world()
        st = self.st
        aid, own, extra = self.card("Visa", promos=2)
        paid = [[h["amount"] for h in self.history(b)] for b in (own, extra)]
        st.delete_account(aid)
        for bid, payee, source in ((own, "Visa payment", self.chk), (extra, "Visa extra", self.sav)):
            self.assertEqual(self.points(bid), ("bill", 1, None, None, None))
            b = self.bill(bid)
            self.assertEqual((b["payee"], b["account_id"]), (payee, source))
        self.assertEqual([[h["amount"] for h in self.history(b)] for b in (own, extra)], paid)
        self.assertEqual(self.promos(), [("Store card", None, "Sofa"), ("Visa", None, "Visa promo 0"), ("Visa", None, "Visa promo 1")])
        # A kept one is entered like any bill.
        st.enter_bill(extra, {})
        self.assertEqual(st.q1("SELECT amount, transfer_id FROM transactions WHERE account_id=? ORDER BY id DESC", (self.sav,)),
                         {"amount": -2500, "transfer_id": None})
        self.assertEqual(st.q("PRAGMA foreign_key_check"), [])

    def test_deleting_and_dropping(self):
        self.world()
        aid, own, extra = self.card("Visa")
        self.st.delete_account(aid, drop=True)
        for bid in (own, extra):
            self.assertEqual(self.points(bid), ("bill", 0, None, None, None))
            self.assertEqual(len(self.history(bid)), 1)
        self.assertEqual(self.promos(), [("Store card", None, "Sofa")])
        self.assertIsNotNone(self.bill(self.power))

    def test_closed_then_deleted_keeps_the_history(self):
        self.world()
        aid, own, extra = self.card("Visa")
        self.st.set_closed(aid, True)
        self.st.delete_account(aid)
        self.assertEqual([(self.raw(b)["active"], len(self.history(b))) for b in (own, extra)], [(0, 1), (0, 1)])

    def loan(self, owed="9000"):
        from moneyapp import loans
        return loans.save(self.st, {"name": "Car loan", "original_amount": "10000", "balance_now": owed, "apr": "6", "payments_per_year": 12,
                                    "num_payments": 60, "first_payment": self.day(10), "pay_from_account_id": self.chk, "payee": "Lender"})

    def test_a_loan(self):
        self.world()
        st, one = self.st, lambda lid: st.q1("SELECT id FROM bills WHERE loan_account_id=?", (lid,))["id"]
        # Kept: a plain bill that can be entered. (nothing left to point its payment at)
        lid = self.loan()
        bid = one(lid)
        self.assertEqual(st.connected(lid), {"bills": 1, "promos": 0})
        st.delete_account(lid)
        self.assertEqual(self.points(bid), ("bill", 1, None, None, None))
        st.enter_bill(bid, {})
        self.assertEqual(len(self.history(bid)), 1)
        # Dropped: stopped, never erased.
        lid = self.loan()
        bid = one(lid)
        st.delete_account(lid, drop=True)
        self.assertEqual(self.raw(bid)["active"], 0)
        # Closed: its payment stops, and changing its terms doesn't schedule it again.
        from moneyapp import loans
        lid = self.loan()
        bid = one(lid)
        st.set_closed(lid, True)
        loans.save(st, {"name": "Car loan", "original_amount": "10000", "apr": "5", "payments_per_year": 12, "num_payments": 60,
                        "first_payment": self.day(10), "pay_from_account_id": self.chk}, lid)
        self.assertEqual((st.account(lid)["closed"], self.raw(bid)["active"]), (1, 0))

    def test_a_paid_off_loan_is_not_asked_about(self):
        self.world()
        lid = self.loan()
        bid = self.st.q1("SELECT id FROM bills WHERE loan_account_id=?", (lid,))["id"]
        extra = self.st.save_bill({"kind": "transfer", "payee": "Extra", "account_id": self.sav, "to_account_id": lid, "amount": "5"})
        self.st.save_transaction({"account_id": lid, "date": self.day(0), "payee": "Paid off", "amount": "9000"})
        self.assertEqual(self.st.connected(lid)["bills"], 1)   # (its payment isn't scheduled any more)
        self.st.delete_account(lid)
        self.assertEqual((self.raw(bid)["active"], self.raw(extra)["active"]), (0, 1))

    def test_over_http(self):
        self.serve()
        self.world()
        (a, own_a, _), (b, own_b, _) = self.card("Visa"), self.card("Amex")
        self.assertEqual(self.c.call("GET", f"/api/accounts/{a}/connected", env=1), {"bills": 2, "promos": 1})
        self.c.call("DELETE", f"/api/accounts/{a}?drop=1", env=1)
        self.c.call("DELETE", f"/api/accounts/{b}?drop=0", env=1)
        self.assertEqual((self.raw(own_a)["active"], self.raw(own_b)["active"]), (0, 1))
        self.assertEqual(self.promos(), [("Amex", None, "Amex promo 0"), ("Store card", None, "Sofa")])

    def test_the_dialogs_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.world()
        cards = {k: self.card(n, p) for k, n, p in (("visa", "Visa", 1), ("keep", "Amex", 2), ("drop", "Discover", 1), ("last", "Mastercard", 1))}
        plain, loan = self.acct("Wallet", "Cash"), self.loan()
        loan_bill = self.st.q1("SELECT id FROM bills WHERE loan_account_id=?", (loan,))["id"]
        r = _run_check(self, "close_delete_check.js", "alex", "correct-horse", json.dumps(
            dict({k: v[0] for k, v in cards.items()}, plain=plain, loan=loan, loanTitle="Loan details")))
        says = "Closing this account will also drop 2 scheduled bills and 1 promotion connected to it."
        self.assertEqual(r["close"], {"before": "", "ticked": says, "unticked": "", "again": ""})
        self.assertEqual(r["quiet"], "")
        ask, yes = ["Cancel", "Delete and drop", "Delete and keep"], ["Cancel", "Yes"]
        two = {"asked": "Connected to it: 2 scheduled bills and 2 promotions. Keep or drop?", "buttons": ask}
        self.assertEqual((r["off"], r["still"], r["keep"]), (two, True, two))
        self.assertEqual(r["drop"], {"asked": "Connected to it: 2 scheduled bills and 1 promotion. Keep or drop?", "buttons": ask})
        self.assertEqual(r["none"], {"asked": "", "buttons": yes})
        self.assertEqual(r["loan"], {"asked": "Connected to it: 1 scheduled bill. Keep or drop?", "buttons": ask})
        # What each answer did.
        self.assertEqual([self.raw(b)["active"] for k in ("visa", "keep", "drop") for b in cards[k][1:]], [0, 0, 1, 1, 0, 0])
        self.assertEqual(self.points(loan_bill), ("bill", 1, None, None, None))
        self.assertEqual({p[0] for p in self.promos()}, {"Store card", "Amex", "Mastercard"})
        # On a phone, in each language: it all fits, in that language.
        for lang, p in r["phone"].items():
            self.assertTrue(p["noticeFits"] and p["fits"], (lang, p))
            if lang != "en":
                for en in ("Closing", "scheduled", "Connected", "Keep", "drop", "plain", "tracker"):
                    self.assertNotIn(en, " ".join([p["notice"], p["body"], *p["buttons"]]), lang)


class ReminderBillTests(unittest.TestCase):
    """Bills outlive the account that paid them: with no paying account, a bill only reminds (Mike, 2026-12-28)."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req, raw = RegisterActionTests.serve, RegisterActionTests.req, CloseDeleteTests.raw

    def item(self, payee, account=None, amount="80", **k):
        return self.st.save_bill(dict({"kind": "bill", "payee": payee, "account_id": account, "amount": amount,
                                       "frequency": "Monthly", "next_date": self.day(0)}, **k))

    def world(self):
        """Old checking pays a bill that varies (paid twice), one that pays itself and a transfer to savings
        (made once); a paycheck goes into it."""
        self.old, self.new, self.sav = self.acct("Old checking"), self.acct("New checking"), self.acct("Savings", "Savings")
        self.power = self.item("Electric", self.old, amount_mode="average", category_id=self.cat("Bills : Electricity"), next_date=self.day(-40))
        self.gym = self.item("Gym", self.old, "30", auto=True, auto_enter=True, next_date=self.day(9))
        self.move = self.item("To savings", self.old, "25", kind="transfer", to_account_id=self.sav, next_date=self.day(-20))
        self.pay = self.item("Work", self.old, "900", kind="deposit", next_date=self.day(3))
        for amount in ("70", "90"):
            self.st.enter_bill(self.power, {"amount": amount})
        self.st.enter_bill(self.move, {})

    def money(self):
        return self.st.q("SELECT * FROM transactions ORDER BY id"), {a["id"]: a["balance"] for a in self.st.accounts()}

    def paid(self, bid):
        return [(h["date"], h["amount"]) for h in self.history(bid)]

    def reopen(self):
        self.st.close()
        self.st.reopen()

    def test_deleting_the_paying_account(self):
        self.world()
        st, kept = self.st, (self.power, self.gym, self.move)
        stopped = self.item("Stopped", self.old, frequency="Only once")
        st.enter_bill(stopped, {})
        self.assertEqual(st.connected(self.old), {"bills": 0, "promos": 0, "reminders": 3, "deposits": 1})
        rows, paid = [self.raw(b) for b in kept], [self.paid(b) for b in kept]
        self.assertEqual([len(p) for p in paid], [2, 0, 1])
        st.delete_account(self.old)
        # All they were, but the account (and the autopay that went with it).
        self.assertEqual([self.raw(b) for b in kept], [dict(r, account_id=None, auto=0, auto_enter=0) for r in rows])
        self.assertEqual([self.paid(b) for b in kept], paid)
        self.assertEqual((self.raw(self.move)["to_account_id"], self.raw(self.move)["kind"]), (self.sav, "transfer"))
        self.assertEqual((self.raw(self.pay), self.raw(stopped)), (None, None))
        self.assertEqual(st.q("PRAGMA foreign_key_check"), [])
        for b in kept:
            self.assertEqual((self.bill(b)["reminder"], self.bill(b)["account_name"]), (True, "No account"))
        self.assertEqual(self.bill(self.power)["amount"], 8000)
        # Opening the file again sweeps none of it away, nor moves a date back.
        after = [self.raw(b) for b in kept]
        self.reopen()
        self.assertEqual(([self.raw(b) for b in kept], [self.paid(b) for b in kept]), (after, paid))

    def test_a_bill_moved_to_another_account_first_keeps_its_past_too(self):
        self.world()
        self.st.save_bill({"kind": "bill", "payee": "Electric", "account_id": self.new, "amount": "80", "amount_mode": "average",
                           "next_date": self.raw(self.power)["next_date"]}, self.power)
        row, paid = self.raw(self.power), self.paid(self.power)
        self.st.delete_account(self.old)
        self.reopen()
        self.assertEqual((self.raw(self.power), self.paid(self.power)), (row, paid))

    def test_marking_paid(self):
        self.world()
        st = self.st
        st.delete_account(self.old)
        for bid in (self.power, self.move):
            before, due, n = self.money(), self.raw(bid)["next_date"], len(self.paid(bid))
            self.assertIsNone(st.enter_bill(bid, {"amount": "110", "date": self.day(-1), "account_id": self.new}))
            self.assertEqual(self.money(), before)
            self.assertGreater(self.raw(bid)["next_date"], due)
            self.assertEqual(self.history(bid)[n:], [{"date": self.day(-1), "amount": 11000, "transaction_id": None}])
        # The average follows what was marked, and is what's marked when no amount is given.
        self.assertEqual(self.bill(self.power)["amount"], 9000)
        st.enter_bill(self.power, {})
        self.assertEqual(self.paid(self.power)[-1][1], 9000)
        # Skipping records nothing.
        due, n = self.raw(self.power)["next_date"], len(self.paid(self.power))
        st.skip_bill(self.power)
        self.assertGreater(self.raw(self.power)["next_date"], due)
        self.assertEqual(len(self.paid(self.power)), n)
        for bad in ({"amount": "x"}, {"date": "soon"}, {"amount": "0"}):
            with self.assertRaises(ApiError):
                st.enter_bill(self.power, bad)
        self.assertEqual(len(self.paid(self.power)), n)

    def test_a_transfer_pointed_at_an_account_again(self):
        self.world()
        st = self.st
        st.delete_account(self.old)
        form = lambda **k: dict({"kind": "transfer", "payee": "To savings", "to_account_id": self.sav, "amount": "35",
                                 "next_date": self.day(0)}, **k)
        st.save_bill(form(), self.move)   # (changed while it only reminds)
        self.assertTrue(self.bill(self.move)["reminder"])
        n = len(self.paid(self.move))
        st.save_bill(form(account_id=self.new), self.move)
        tid = st.enter_bill(self.move, {})
        t = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        o = st.q1("SELECT * FROM transactions WHERE id=?", (t["transfer_id"],))
        self.assertEqual((t["account_id"], t["amount"], o["account_id"], o["amount"]), (self.new, -3500, self.sav, 3500))
        self.assertEqual(len(self.paid(self.move)), n + 1)
        with self.assertRaises(ApiError):   # (an ordinary transfer can't lose its account by hand)
            st.save_bill(form(), self.move)

    def test_a_reminder_from_the_start_and_back(self):
        self.world()
        st = self.st
        water = self.item("Water", amount="40", amount_mode="average", auto=True, auto_enter=True)
        self.assertEqual((self.raw(water)["account_id"], self.raw(water)["auto_enter"]), (None, 0))
        self.assertFalse(st.set_bill_auto(water, True, True)["auto_enter"])
        self.assertEqual(self.system.enter_automatic(1), [])
        st.enter_bill(water, {"amount": "50"})
        nd = self.raw(water)["next_date"]
        st.save_bill({"kind": "bill", "payee": "Water", "account_id": self.new, "amount": "40", "amount_mode": "average", "next_date": nd}, water)
        # Entered the same day the last one was marked paid: both stay, also once the file is opened again.
        tid = st.enter_bill(water, {"amount": "60", "date": self.day(0)})
        self.assertEqual(st.q1("SELECT account_id, amount FROM transactions WHERE id=?", (tid,)), {"account_id": self.new, "amount": -6000})
        self.reopen()
        self.assertEqual(([a for _, a in self.paid(water)], self.bill(water)["amount"]), ([5000, 6000], 5500))
        # Its account cleared: a reminder again.
        st.save_bill({"kind": "bill", "payee": "Water", "account_id": "", "amount": "40", "next_date": nd}, water)
        self.assertTrue(self.bill(water)["reminder"])
        for kind in ("deposit", "transfer"):
            with self.assertRaises(ApiError):
                self.item("Nowhere", kind=kind, to_account_id=self.sav)

    def test_no_money_moves(self):
        """Not in the budget by schedule, the categories' scheduled amounts or Looking ahead."""
        self.world()
        st, power, m = self.st, self.cat("Bills : Electricity"), self.day(0)[:7]
        look = lambda: (st.schedule_lines(m), st._scheduled_rows(m), st.forecast(60))
        quiet = look()
        water = self.item("Water", amount="40", category_id=power)
        self.assertEqual(look(), quiet)
        st.enter_bill(water, {"amount": "50"})
        self.assertEqual((look(), st.entered_ahead(m)), (quiet, []))
        # Pointed at an account: what was marked paid before still isn't money that moved.
        st.save_bill({"kind": "bill", "payee": "Water", "account_id": self.new, "amount": "40", "category_id": power,
                      "next_date": self.raw(water)["next_date"]}, water)
        self.assertEqual([l["actual"] for l in st.schedule_lines(m) if l["bill_id"] == water], [])
        self.assertNotEqual(st.forecast(60), quiet[2])
        st.delete_account(self.old)
        self.assertEqual({l["payee"] for l in st.schedule_lines(m)} & {"Electric", "Gym", "To savings"}, set())
        # Still due, everywhere what's due is listed.
        self.assertIn("Electric", {u["payee"] for u in st.summary(60, 5)["upcoming"]})

    def test_the_daily_summary_names_it(self):
        self.item("Water", amount="40")
        from moneyapp.notify import Notifier
        n = Notifier(self.system, self.dir)
        s = dict(n.settings("admin"), due_days=5, overdue=True)
        self.assertIn("Water $40.00 (No account)", n.summary(s))

    def test_undo_takes_a_mark_back(self):
        self.serve()
        water = self.item("Water", amount="40")
        due = self.raw(water)["next_date"]
        out, op = self.req("POST", f"/api/bills/{water}/enter", {"amount": "44"})
        self.assertEqual((out["id"], len(self.paid(water))), (None, 1))
        self.assertTrue(op)
        self.req("POST", "/api/history/undo", {"op": op})
        self.assertEqual((self.raw(water)["next_date"], self.paid(water)), (due, []))

    def test_a_card_payment(self):
        """Its card's own payment, the paying account gone: marked paid it touches nothing, statement included; given
        an account, it and the card's details follow."""
        self.serve()
        self.world()
        card = self.st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "-500", "opening_date": self.day(-60), "details": {
            "auto_pay": True, "due_day": 15, "statement_day": 1, "card_mode": "statement", "pay_mode": "fixed", "pay_amount": "50", "pay_from_account_id": self.old}})
        own = self.st.q1("SELECT id FROM bills WHERE card_account_id=?", (card,))["id"]
        self.c.call("DELETE", f"/api/accounts/{self.old}", env=1)
        self.assertEqual((self.raw(own)["account_id"], self.raw(own)["to_account_id"], self.raw(own)["active"]), (None, card, 1))
        before = self.money()
        self.c.call("POST", f"/api/bills/{own}/enter", {"amount": "50", "statement_balance": "300"}, env=1)
        self.assertEqual(self.money(), before)
        form = {"kind": "transfer", "payee": "Visa payment", "amount": "60", "next_date": self.raw(own)["next_date"], "account_env_id": 1}
        self.c.call("PUT", f"/api/bills/{own}", dict(form, account_id=None), env=1)
        self.assertEqual((self.raw(own)["account_id"], self.raw(own)["amount"]), (None, 6000))
        self.c.call("PUT", f"/api/bills/{own}", dict(form, account_id=self.new), env=1)
        self.assertEqual((self.raw(own)["account_id"], self.st.account(card)["details"]["pay_from_account_id"]), (self.new, self.new))
        self.c.call("POST", f"/api/bills/{own}/enter", {"amount": "60"}, env=1)
        self.assertEqual(self.st.account(card)["balance"], -44000)

    def test_with_another_environment(self):
        self.serve()
        two = self.c.call("POST", "/api/envs", {"name": "Second"})["id"]
        there = self.system.store(two)
        acct = there.save_account({"name": "Far checking", "type": "Checking", "opening_balance": "100", "opening_date": self.day(-60)})
        water = self.item("Water", amount="40")
        self.st.enter_bill(water, {"amount": "50"})
        form = {"kind": "bill", "payee": "Water", "amount": "40", "next_date": self.day(9), "account_env_id": two, "account_id": acct}
        got = self.c.call("PUT", f"/api/bills/{water}", form, env=1)
        self.assertEqual((got["env_id"], self.raw(water)), (two, None))
        self.assertEqual(there.q("SELECT amount, by_hand FROM bill_history WHERE bill_id=?", (got["id"],)), [{"amount": 5000, "by_hand": 1}])
        # A reminder to pay into an account goes with that account when it moves.
        self.world()
        self.st.delete_account(self.old)
        from moneyapp import moveacct
        moveacct.move(self.system, self.system.q1("SELECT id FROM users")["id"], 1, two, [self.sav])
        b = there.q1("SELECT * FROM bills WHERE payee='To savings'")
        self.assertEqual((b["account_id"], there.account(b["to_account_id"])["name"], self.raw(self.move)), (None, "Savings", None))
        self.assertEqual(there.q("SELECT amount, by_hand FROM bill_history WHERE bill_id=?", (b["id"],)), [{"amount": 2500, "by_hand": 1}])

    def test_a_file_from_before_opens_with_its_bills(self):
        self.world()
        st = self.st
        child = self.item("Work", self.old, "900", kind="deposit", splits=[{"account_id": self.sav, "amount": "50"}])
        st.close()
        # The table as it was: an account needed, no by_hand, plus an index of its own.
        import sqlite3
        db = sqlite3.connect(st.path)
        db.executescript("PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;")
        sql = db.execute("SELECT sql FROM sqlite_master WHERE name='bills'").fetchone()[0]
        was = re.sub(r"\baccount_id INTEGER REFERENCES", "account_id INTEGER NOT NULL REFERENCES", sql, count=1)
        self.assertNotEqual(was, sql)
        db.executescript(re.sub(r'^CREATE TABLE "?bills"?', "CREATE TABLE b2", was) + ";INSERT INTO b2 SELECT * FROM bills;DROP TABLE bills;"
                         "ALTER TABLE b2 RENAME TO bills;ALTER TABLE bill_history DROP COLUMN by_hand;CREATE INDEX mine ON bills(payee);")
        read = lambda d: [d.execute(q).fetchall() for q in (
            "SELECT * FROM bills ORDER BY id", "SELECT id,bill_id,date,amount,transaction_id,occurrence,account_id FROM bill_history ORDER BY id",
            "SELECT * FROM transactions ORDER BY id", "SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")]
        cols = lambda d: [tuple(r)[1:3] + tuple(r)[4:] for r in d.execute("PRAGMA table_info(bills)")]
        before, names, keys = read(db), cols(db), sorted(db.execute("PRAGMA foreign_key_list(bills)").fetchall())
        self.assertEqual(len(before[1]), 3)
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE bills SET account_id=NULL")
        db.rollback()
        db.close()
        for _ in range(2):   # (and again: nothing left to do)
            st.reopen()
            self.assertEqual([[tuple(r) for r in x] for x in read(st.db)], before)
            self.assertEqual((cols(st.db), sorted(tuple(r) for r in st.db.execute("PRAGMA foreign_key_list(bills)"))), (names, keys))
            self.assertEqual((st.db.execute("PRAGMA foreign_keys").fetchone()[0], st.q("PRAGMA foreign_key_check")), (1, []))
            st.close()
        st.reopen()
        self.assertEqual(len(st.split_bills(child)), 1)
        st.delete_account(self.old)
        self.assertIsNone(self.raw(self.power)["account_id"])
        self.assertIsNone(self.raw(child))

    def test_the_screens_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.world()
        self.st.save_bill({"kind": "bill", "payee": "Electric", "account_id": self.old, "amount": "80", "amount_mode": "average",
                           "next_date": self.day(0)}, self.power)
        visa = self.acct("Visa", "Credit Card", "-500")
        both = self.acct("Both")
        self.item("Visa extra", self.new, "5", kind="transfer", to_account_id=visa)
        self.item("Into both", self.new, "5", kind="transfer", to_account_id=both)
        self.item("From both", both, "5", next_date=self.day(20))
        before = len(self.st.q("SELECT id FROM transactions WHERE account_id!=?", (self.old,)))
        r = _run_check(self, "reminder_bill_check.js", "alex", "correct-horse", json.dumps(
            {"old": self.old, "new": self.new, "both": both, "visa": visa, "power": self.power}))
        self.assertEqual(r["delete"], ["3 scheduled bills are paid from this account. They will become reminders, so you can point them at another account later.",
                                       "1 scheduled deposit goes into this account and will be deleted with it."])
        self.assertEqual(r["deleteButtons"], ["Cancel", "Yes"])
        self.assertEqual(r["one"], ["1 scheduled bill is paid from this account. It will become a reminder, so you can point it at another account later."])
        self.assertEqual((r["oneAsked"], r["neither"]), ("Connected to it: 1 scheduled bill. Keep or drop?", []))
        for size in ("desktop", "phone"):
            v = r[size]
            for page in ("bills", "home", "all"):
                self.assertIn("No account", v[page]["text"], (size, page))
                self.assertIn("reminder", v[page]["text"], (size, page))
                self.assertTrue(v[page]["fits"], (size, page, v[page]))
                for bad in ("null", "undefined", "NaN"):
                    self.assertNotIn(bad, v[page]["text"], (size, page))
            self.assertEqual((v["button"], v["title"], v["buttons"]), ("Mark paid", "Mark paid: Electric", ["Skip this occurrence", "Cancel", "Mark paid"]))
            self.assertEqual((v["amount"], v["fields"], v["dialogFits"]), ("80.00" if size == "desktop" else "86.67", ["date", "amount"], True))
        self.assertEqual([a for _, a in self.paid(self.power)][2:], [10000, 12000])
        # Made in the form: a reminder from the start, then given an account there.
        self.assertEqual(r["form"], {"note": True, "hint": "Not counted in your Budget: nothing is added to any account.", "autoEnter": False,
                                     "deposit": {"offered": False, "chosen": True}, "opened": ""})
        b = self.st.q1("SELECT * FROM bills WHERE payee='Trash pickup'")
        self.assertEqual((b["account_id"], b["kind"], b["amount"]), (self.new, "bill", 1200))
        self.assertEqual(len(self.st.q("SELECT id FROM transactions")), before)
        for lang, p in r["languages"].items():
            self.assertTrue(p["fits"], lang)
            for en in ("No account", "reminder", "Mark paid", "Nothing is added", "keeps what"):
                self.assertNotIn(en, p["text"], lang)


class LoanReminderTests(unittest.TestCase):
    """A loan's payment outlives the account that paid it; marked paid, it still pays the loan (Mike, 2026-12-28)."""
    setUp, tearDown, day, cat, acct, bill, history = (
        OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day, OvernightFixTests.cat,
        OvernightFixTests.acct, OvernightFixTests.bill, OvernightFixTests.history)
    serve, req, raw = RegisterActionTests.serve, RegisterActionTests.req, CloseDeleteTests.raw
    money, paid, reopen = ReminderBillTests.money, ReminderBillTests.paid, ReminderBillTests.reopen

    def form(self, **k):
        return dict({"name": "Car", "payee": "Auto Bank", "original_amount": "1200", "apr": "6", "payments_per_year": 12, "num_payments": 12,
                     "first_payment": self.day(0), "start_date": self.day(-1), "escrow": "20", "escrow_account_id": self.esc,
                     "pay_from_account_id": self.old}, **k)

    def world(self, paid=1, **k):
        from moneyapp import loans
        self.loans = loans
        self.old, self.new, self.esc = self.acct("Old checking"), self.acct("New checking"), self.acct("Escrow", "Savings", "0")
        self.lid = loans.save(self.st, self.form(**k))
        self.bid = self.sched()["id"]
        for _ in range(paid):
            self.st.enter_bill(self.bid, {})

    def sched(self):
        rows = self.st.q("SELECT * FROM bills WHERE loan_account_id=?", (self.lid,))
        self.assertLessEqual(len(rows), 1)
        return rows[0] if rows else None

    def agree(self):
        self.assertEqual(self.st.q1("SELECT pay_from_account_id FROM loans")["pay_from_account_id"], self.sched()["account_id"])

    def balance(self, aid):
        return self.st.account(aid)["balance"]

    def test_deleting_the_paying_account(self):
        self.world(auto=True)
        st = self.st
        st.set_bill_auto(self.bid, True, True)
        self.assertEqual(st.connected(self.old), {"bills": 0, "promos": 0, "reminders": 1})
        row, paid, owed = self.raw(self.bid), self.paid(self.bid), self.balance(self.lid)
        self.assertEqual(paid, [(self.day(0), 12328)])
        st.delete_account(self.old)
        self.assertEqual(self.raw(self.bid), dict(row, account_id=None, auto=0, auto_enter=0))
        self.assertEqual((row["kind"], row["loan_account_id"], row["active"]), ("loan", self.lid, 1))
        self.assertEqual((self.paid(self.bid), self.balance(self.lid), st.q("PRAGMA foreign_key_check")), (paid, owed, []))
        self.assertTrue(self.bill(self.bid)["reminder"])
        self.assertTrue(self.loans.get(st, self.lid)["bill"]["reminder"])
        self.agree()
        # Saved again (nothing changed, then its terms), and the file opened again: still there, still a reminder.
        after = self.raw(self.bid)
        self.loans.save(st, self.form(pay_from_account_id=""), self.lid)
        self.assertEqual(self.raw(self.bid), after)
        self.reopen()
        self.assertEqual((self.raw(self.bid), self.paid(self.bid)), (after, paid))
        self.loans.save(st, self.form(pay_from_account_id="", escrow="30"), self.lid)
        self.assertEqual(self.raw(self.bid), dict(after, amount=13328))
        self.assertEqual(self.system.enter_automatic(1), [])

    def test_what_goes_with_the_account(self):
        """A paid-off loan's payment and a stopped one aren't scheduled: not counted, and gone with it."""
        self.world(paid=0)
        st = self.st
        self.loans.pay(st, self.lid, {"principal": "1200", "interest": "0"})
        self.assertEqual((self.raw(self.bid)["active"], self.bill(self.bid)), (1, None))
        shut = self.loans.save(st, self.form(name="Shut"))
        st.set_closed(shut, True)
        self.assertEqual(st.connected(self.old), {"bills": 0, "promos": 0})
        st.delete_account(self.old)
        self.assertEqual(st.q("SELECT id FROM bills"), [])

    def test_marking_paid_pays_the_loan(self):
        self.world()
        st = self.st
        st.delete_account(self.old)
        before, terms, due = self.loans.get(st, self.lid), st.q("SELECT * FROM loans"), self.raw(self.bid)["next_date"]
        n, new = before["next"], self.balance(self.new)
        self.assertEqual((n["escrow"], n["principal"] + n["interest"]), (2000, 10328))
        had = {t["id"] for t in st.q("SELECT id FROM transactions")}
        tid = st.enter_bill(self.bid, {"account_id": self.new})   # (an account given is not used: none pays it)
        made = [t for t in st.q("SELECT * FROM transactions ORDER BY id") if t["id"] not in had]
        self.assertEqual([(t["id"] == tid, t["account_id"], t["amount"], t["date"], t["payee"], t["memo"], t["category_id"], t["transfer_id"]) for t in made],
                         [(True, self.lid, n["principal"], due, "Auto Bank", "Principal", None, None),
                          (False, self.esc, 2000, due, "Auto Bank", "Escrow", None, None)])
        self.assertEqual(self.history(self.bid)[-1], {"date": due, "amount": 12328, "transaction_id": tid})
        self.assertGreater(self.raw(self.bid)["next_date"], due)
        after = self.loans.get(st, self.lid)
        self.assertEqual((self.balance(self.new), st.q("SELECT * FROM loans"), after["owed"]), (new, terms, before["owed"] - n["principal"]))
        # The loan's schedule goes on as it would have: one payment fewer, the same end and the same last payment.
        self.assertEqual(after["schedule"][-1]["payment"], before["schedule"][-1]["payment"])
        self.assertEqual((after["payments_left"], after["payoff_date"]), (before["payments_left"] - 1, before["payoff_date"]))
        kept = self.paid(self.bid)
        self.reopen()
        self.assertEqual(self.paid(self.bid), kept)
        # All the way: the last one pays it off, and nothing is scheduled any more.
        for _ in range(after["payments_left"]):
            st.enter_bill(self.bid, {})
        self.assertEqual((self.balance(self.lid), self.bill(self.bid)), (0, None))

    def test_amounts_typed(self):
        self.world(paid=0)
        st = self.st
        st.delete_account(self.old)
        was = (self.raw(self.bid), self.money())
        for bad in ({"principal": "1200.01"}, {"principal": "-5"}, {"interest": "x"}, {"principal": "0", "interest": "0", "escrow": "0"},
                    {"date": "soon"}, {"date": self.day(-300)}):
            with self.assertRaises(ApiError, msg=str(bad)):
                st.enter_bill(self.bid, bad)
            self.assertEqual((self.raw(self.bid), self.money(), self.paid(self.bid)), (*was, []))
        st.enter_bill(self.bid, {"principal": "200", "interest": "7", "escrow": "0", "date": self.day(1), "memo": "by phone"})
        self.assertEqual((self.paid(self.bid), self.balance(self.lid), self.balance(self.esc)), ([(self.day(1), 20700)], -100000, 0))
        self.assertEqual(st.q1("SELECT memo FROM transactions ORDER BY id DESC")["memo"], "Principal · by phone")
        # Interest only: no entry anywhere, the record alone. Escrow the lender holds is only in the total.
        n = len(st.q("SELECT id FROM transactions"))
        self.assertIsNone(st.enter_bill(self.bid, {"principal": "0", "interest": "9", "escrow": "0"}))
        self.loans.save(st, self.form(pay_from_account_id="", escrow_account_id=None), self.lid)
        self.assertEqual(len(st.q("SELECT id FROM transactions")), n)
        st.enter_bill(self.bid, {"principal": "50", "interest": "5", "escrow": "20"})
        self.assertEqual((len(st.q("SELECT id FROM transactions")), self.paid(self.bid)[-1][1], self.balance(self.esc)), (n + 1, 7500, 0))
        self.reopen()
        self.assertEqual([a for _, a in self.paid(self.bid)], [20700, 900, 7500])

    def test_deleting_its_entry_makes_it_due_again(self):
        self.serve()
        self.world()
        st = self.st
        st.delete_account(self.old)
        row, paid, money = self.raw(self.bid), self.paid(self.bid), self.money()
        tid = st.enter_bill(self.bid, {})
        full = (self.raw(self.bid), st.q("SELECT * FROM bill_history"), self.money())
        esc = st.q1("SELECT id FROM transactions WHERE account_id=? ORDER BY id DESC", (self.esc,))["id"]
        st.set_status(esc, "C")
        with self.assertRaises(ApiError):
            st.delete_transaction(tid)
        st.set_status(esc, "", confirm=True)
        self.assertEqual((st.q("SELECT * FROM bill_history"), self.money()), full[1:])
        _, op = self.req("DELETE", f"/api/transactions/{tid}")
        self.assertEqual((self.raw(self.bid), self.paid(self.bid), self.money()), (row, paid, money))
        # Undone: both entries, their record and the schedule are back, and still go together.
        self.req("POST", "/api/history/undo", {"op": op})
        self.assertEqual((self.raw(self.bid), st.q("SELECT * FROM bill_history"), self.money()), full)
        # Its amount changed: the total stays what was paid.
        t = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        st.save_transaction({"account_id": self.lid, "date": self.day(1), "payee": t["payee"], "memo": t["memo"], "amount_cents": t["amount"] - 100}, tid)
        self.assertEqual(self.paid(self.bid)[-1], (self.day(1), 12328))
        # Deleting the escrow's entry alone leaves the payment as it is; the principal's then goes alone.
        other = self.acct("Bystander")
        st.delete_transaction(esc)
        st.save_transaction({"account_id": other, "date": self.day(0), "payee": "Shop", "amount_cents": -500})   # (may take its number)
        self.assertEqual(len(self.paid(self.bid)), 2)
        st.delete_transaction(tid)
        self.assertEqual((self.raw(self.bid), self.paid(self.bid), self.balance(other)), (row, paid, 99500))

    def test_undo_takes_a_mark_back(self):
        self.serve()
        self.world()
        self.st.delete_account(self.old)
        was = (self.raw(self.bid), self.paid(self.bid), self.money())
        out, op = self.req("POST", f"/api/bills/{self.bid}/enter", {"principal": "50"})
        self.assertTrue(out["id"] and op)
        self.req("POST", "/api/history/undo", {"op": op})
        self.assertEqual((self.raw(self.bid), self.paid(self.bid), self.money()), was)

    def test_the_loan_form(self):
        """Pay from cleared: a reminder, not erased; chosen again: it posts, its past kept."""
        self.world()
        st = self.st
        row, paid = self.raw(self.bid), self.paid(self.bid)
        self.loans.save(st, self.form(pay_from_account_id=""), self.lid)
        self.assertEqual((self.raw(self.bid), self.paid(self.bid)), (dict(row, account_id=None), paid))
        self.agree()
        st.enter_bill(self.bid, {})
        nd = self.raw(self.bid)["next_date"]
        self.loans.save(st, self.form(pay_from_account_id=self.new), self.lid)
        self.assertEqual((self.raw(self.bid)["account_id"], self.raw(self.bid)["next_date"], len(self.paid(self.bid))), (self.new, nd, 2))
        self.agree()
        owed, n = self.balance(self.lid), self.loans.get(st, self.lid)["next"]
        tid = st.enter_bill(self.bid, {})
        t = st.q1("SELECT * FROM transactions WHERE id=?", (tid,))
        self.assertEqual((t["account_id"], t["amount"], bool(t["transfer_id"]), bool(t["group_id"])), (self.new, -n["principal"], True, True))
        self.assertEqual((self.balance(self.new), self.balance(self.lid)), (100000 - n["total"], owed + n["principal"]))
        # One with no paying account from the start has no schedule, as before.
        none = self.loans.save(st, self.form(name="By hand", pay_from_account_id=""))
        self.assertEqual(st.q("SELECT id FROM bills WHERE loan_account_id=?", (none,)), [])

    def test_a_stopped_payment_stays_stopped(self):
        self.world()
        st = self.st
        st.set_closed(self.lid, True)
        st.set_closed(self.lid, False)
        self.loans.save(st, self.form(pay_from_account_id=""), self.lid)
        self.assertEqual((self.sched()["active"], len(self.paid(self.bid))), (0, 1))
        self.loans.save(st, self.form(pay_from_account_id=self.new), self.lid)
        self.assertEqual((self.sched()["active"], self.sched()["account_id"]), (1, self.new))

    def test_no_spending_and_nothing_scheduled(self):
        self.world(paid=0)
        st, m = self.st, self.day(0)[:7]
        self.assertEqual(st.loan_lines(m)[0]["scheduled"], 12328)
        st.delete_account(self.old)
        look = lambda: (st.loan_lines(m), st.schedule_lines(m), st._scheduled_rows(m), st._actuals(self.day(-40), self.day(40)), st.entered_ahead(m))
        self.assertEqual(look(), ([], [], [], {}, []))
        self.assertEqual([e for e in st.forecast(60)["events"] if e["kind"] == "loan"], [])
        self.assertIn(self.bid, {u["id"] for u in st.summary(60, 5)["upcoming"]})
        st.enter_bill(self.bid, {})
        self.assertEqual(look(), ([], [], [], {}, []))

    def test_an_earlier_payment_moved_keeps_the_schedule(self):
        self.world()
        st = self.st
        gid = st.q1("SELECT MAX(group_id) g FROM transactions")["g"]
        self.loans.save(st, self.form(pay_from_account_id=""), self.lid)
        st.enter_bill(self.bid, {})
        nd = self.raw(self.bid)["next_date"]
        st.db.execute("UPDATE accounts SET opening_date=?", (self.day(-90),))
        st.set_group_date(gid, self.day(-40))
        self.assertEqual(self.raw(self.bid)["next_date"], nd)

    def test_moving_the_loan_to_another_environment(self):
        self.serve()
        self.world()
        two = self.c.call("POST", "/api/envs", {"name": "Second"})["id"]
        self.st.delete_account(self.old)
        self.st.enter_bill(self.bid, {})
        nd = self.raw(self.bid)["next_date"]
        from moneyapp import moveacct
        moveacct.move(self.system, self.system.q1("SELECT id FROM users")["id"], 1, two, [self.lid, self.esc])
        there = self.system.store(two)
        b = there.q1("SELECT * FROM bills WHERE kind='loan'")
        self.assertEqual((self.raw(self.bid), b["account_id"], b["next_date"], there.account(b["loan_account_id"])["name"]), (None, None, nd, "Car"))
        h = there.q("SELECT * FROM bill_history ORDER BY id")
        self.assertEqual([x["amount"] for x in h], [12328, 12328])
        there.delete_transaction(h[1]["transaction_id"])
        esc = there.q1("SELECT id FROM accounts WHERE name='Escrow'")["id"]
        self.assertEqual(there.account(esc)["balance"], 2000)

    def test_the_screens_in_a_browser(self):
        _node_and_chrome(self)
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.world(payments_per_year=52)   # (weekly: the next one is always among what's coming up)
        r = _run_check(self, "loan_reminder_check.js", "alex", "correct-horse", json.dumps({"old": self.old, "loan": self.lid}))
        self.assertEqual(r["delete"], ["1 scheduled bill is paid from this account. It will become a reminder, so you can point it at another account later."])
        for size in ("desktop", "phone"):
            v = r[size]
            self.assertEqual((v["button"], v["title"], v["buttons"]), ("Mark paid", "Mark paid: Car", ["Skip this occurrence", "Cancel", "Mark paid"]), size)
            self.assertEqual((v["fields"], v["fits"]), (["date", "principal", "interest", "escrow", "memo"], True), size)
        self.assertEqual((r["loanPage"]["title"], r["loanPage"]["fields"]), ("Mark paid: Car", ["date", "principal", "interest", "escrow", "memo"]))
        self.assertEqual([a for _, a in self.paid(self.bid)][1:], [5000 + r["desktop"]["rest"], 6000 + r["phone"]["rest"]])
        self.assertEqual(self.balance(self.esc), 6000)
        self.assertIn("Principal", r["register"])
        for lang, p in r["languages"].items():
            self.assertTrue(p["fits"], lang)
            for en in ("This lowers", "Mark paid", "Nothing is taken", "No account pays"):
                self.assertNotIn(en, p["text"], lang)


class PurchaseTests(unittest.TestCase):
    """A loan made with what it buys (Mike's design, 2026-12-24): one total, or a price and named fees;
    a down payment; and one existing loan's balance rolled in."""
    setUp, tearDown, day, cat = (OvernightFixTests.setUp, OvernightFixTests.tearDown, OvernightFixTests.day,
                                 OvernightFixTests.cat)
    serve = RegisterActionTests.serve

    def world(self):
        self.serve()
        self.c.call("PUT", "/api/settings", {"tour_done": True})
        self.st = st = self.system.store(1)
        new = lambda name, typ, bal, **det: st.save_account(   # noqa: E731
            {"name": name, "type": typ, "opening_balance": bal, "opening_date": self.day(-60), "details": det})
        self.chk = new("Checking", "Checking", "20000")
        self.rogue = new("Rogue", "Asset", "12880", asset_kind="vehicle")
        self.old = new("Rogue Loan", "Loan", "-6200", asset_id=self.rogue)

    def ask(self, method, path, body=None, env=1):
        return CrossEnvironmentTests.ask(self, method, path, body, env=env)

    def loan(self, price, mode="simple", **p):
        return {"name": "New Loan", "apr": "6", "payments_per_year": 12, "num_payments": 60, "first_payment": self.day(30),
                "pay_from_account_id": self.chk, "purchase": dict({"mode": mode, "price": price}, **p)}

    def new_asset(self, **k):
        return dict({"name": "New Car", "opening_date": self.day(0), "details": {"asset_kind": "vehicle"}}, **k)

    def worth(self):
        return self.st.summary()["net_worth"]

    def by_name(self, name):
        return next((a for a in self.st.accounts() if a["name"] == name), None)

    def register(self, aid):
        """[(label, memo, amount)] in register order."""
        return [(r["category_label"], r["memo"], r["amount"]) for r in reversed(self.st.transactions(aid))]

    def test_simple_and_itemized_cost(self):
        self.world()
        was = self.worth()
        lid = self.c.call("POST", "/api/loans", dict(self.loan("25950"), new_asset=self.new_asset()), env=1)["id"]
        self.assertEqual((self.by_name("New Car")["balance"], self.st.account(lid)["balance"]), (2595000, -2595000))
        self.assertEqual(self.worth(), was)
        fee = self.cat("Automobile : Maintenance") if any(c["full_name"] == "Automobile : Maintenance" for c in self.st.categories()) \
            else next(c["id"] for c in self.st.categories() if c["kind"] == "expense")
        fees = [{"name": "Documentation", "amount": "500", "category_id": fee}, {"name": "Transportation", "amount": "450", "category_id": fee}]
        body = dict(self.loan("25000", "itemized", fees=fees), name="Second Loan", new_asset=self.new_asset(name="Second Car"))
        lid = self.c.call("POST", "/api/loans", body, env=1)["id"]
        self.assertEqual((self.by_name("Second Car")["balance"], self.st.account(lid)["balance"]), (2500000, -2595000))
        self.assertEqual(self.worth(), was - 95000)   # (the fees are spent; the car is worth its price)
        got = self.c.call("GET", f"/api/loans/{lid}", env=1)
        self.assertEqual((got["original_amount"], got["purchase"]["cost"], got["purchase"]["price"]), (2595000, 2595000, 2500000))
        self.assertEqual([(f["name"], f["amount"]) for f in got["purchase"]["fees"]], [("Documentation", 50000), ("Transportation", 45000)])
        self.assertEqual(self.by_name("Second Car")["linked"][0]["id"], lid)
        self.assertEqual(self.st._actuals(self.day(0), self.day(0)), {fee: -95000})

    def test_a_balance_rolled_in(self):
        self.world()
        was = self.worth()
        body = dict(self.loan("30000", roll_from=self.old, down="5000", down_account_id=self.chk), new_asset=self.new_asset())
        shown = self.c.call("POST", "/api/loans/preview", dict(body, start_date=self.day(0)), env=1)["opening"]
        self.assertEqual((shown["cost"], shown["down"], shown["roll"]["amount"], shown["owed"]), (3000000, 500000, 620000, 3120000))
        lid = self.c.call("POST", "/api/loans", body, env=1)["id"]
        self.assertEqual(self.worth(), was)
        self.assertEqual(self.st.account(lid)["balance"], -3120000)
        self.assertEqual(self.c.call("GET", f"/api/loans/{lid}", env=1)["purchase"], shown)
        old = self.st.account(self.old)
        self.assertEqual((old["balance"], old["closed"]), (0, 1))
        self.assertEqual(self.register(self.old)[-1], ("Transfer from New Loan", "Balance rolled into the new loan", 620000))
        self.assertIn(("Transfer to Rogue Loan", "Balance rolled into the new loan", -620000), self.register(lid))
        self.assertEqual(self.st.account(self.chk)["balance"], 1500000)
        # Neither one is a loan payment in the budget.
        self.assertEqual([x for x in self.st.loan_lines() if x["actual"]], [])

    def test_what_is_refused_writes_nothing(self):
        self.world()
        paid = self.st.save_account({"name": "Paid Off", "type": "Loan", "opening_balance": "0", "opening_date": self.day(-60)})
        euro = self.st.save_account({"name": "Euro Loan", "type": "Loan", "opening_balance": "-5", "opening_date": self.day(-60), "currency": "EUR"})
        late = self.st.save_account({"name": "Late Loan", "type": "Loan", "opening_balance": "-50", "opening_date": self.day(-60)})
        self.st.save_transaction({"account_id": late, "date": self.day(3), "amount": "5"})
        state = lambda: [self.st.q(f"SELECT * FROM {t}") for t in ("accounts", "transactions", "loans", "bills")]   # noqa: E731
        before = state()
        for p, why in (({"roll_from": paid}, "owes nothing"), ({"roll_from": euro}, "same currency"), ({"roll_from": late}, "entries dated after"),
                       ({"roll_from": self.chk}, "loan or line of credit"), ({"down": "30000", "down_account_id": self.chk}, "nothing to borrow"),
                       ({"down": "5"}, "holds money"), ({"down": "5", "down_account_id": self.rogue}, "physical asset"),
                       ({"mode": "itemized", "fees": [{"name": "Doc", "amount": "5"}]}, "category"), ({"price": ""}, "Enter the price")):
            b = self.loan("30000")
            b["purchase"].update(p)
            code, r = self.ask("POST", "/api/loans", dict(b, new_asset=self.new_asset()))
            self.assertEqual(code, 400, p)
            self.assertIn(why, r["error"])
        code, r = self.ask("POST", "/api/loans", self.loan("30000"))   # (no asset)
        self.assertEqual(code, 400)
        self.assertEqual(state(), before)

    def test_the_form_in_a_browser(self):
        _node_and_chrome(self)
        self.world()
        small = self.st.save_account({"name": "Small Loan", "type": "Loan", "opening_balance": "-500", "opening_date": self.day(-60)})
        fee = next(c["id"] for c in self.st.categories() if c["kind"] == "expense")
        pics = [os.environ["SELL_PICS"]] if os.environ.get("SELL_PICS") else []
        r = _run_check(self, "sell_asset_check.js", "alex", "correct-horse", json.dumps({"small": small, "cat": fee, "rogue": self.rogue, "old": self.old, "chk": self.chk}), *pics)
        s, r = r["sale"], r["purchase"]
        self.assertTrue(r["off"] and r["typed"] and r["fits"] and r["phone"], r)
        for part in ("Documentation", "+$950.00", "Small Loan", "+$500.00", "$26,450.00"):
            self.assertIn(part, r["opening"])
        lid = self.by_name("Buggy Loan")["id"]
        self.assertEqual((self.st.account(lid)["balance"], self.by_name("Buggy")["balance"]), (-2645000, 2500000))
        self.assertEqual((self.st.account(small)["balance"], self.st.account(small)["closed"]), (0, 1))
        # The sale: Mike's roll-in, then changed (a $4,000 payment leaves $2,200 to roll in).
        self.assertEqual(s["linked"], str(self.old))
        self.assertIn("$10,000.00", s["none"])
        self.assertIn("$1,000.00", s["over"])
        self.assertIn("$1,000.00", s["refused"])
        self.assertIn("$6,200.00", s["owed"])
        self.assertEqual(s["placed"], "All of it is placed")
        for k in ("cleared", "plain", "fits", "phone", "entry", "viewFits", "viewPhone"):
            self.assertTrue(s[k], k)
        for part in ("$12,880.00", "$2,880.00", "$10,000.00", "Rogue Loan", "Checking", "Next Car", "Next Loan", "$31,200.00"):
            self.assertIn(part, s["view"])
        self.assertIn("Sold", s["register"])
        self.assertEqual(s["again"], [[str(self.old), "5000.00"], [str(self.chk), "5000.00"]])
        self.assertEqual(s["changed"], "$32,200.00")
        # Then deleted, from the same view.
        self.assertEqual((self.by_name("Next Loan"), self.st.account(self.old)["balance"], self.st.account(self.rogue)["balance"]), (None, -620000, 1288000))


class AssetSaleTests(unittest.TestCase):
    """Selling a physical asset: one event, one record (Mike's design and worked examples, 2026-12-24)."""
    setUp, tearDown, day, cat = PurchaseTests.setUp, PurchaseTests.tearDown, PurchaseTests.day, PurchaseTests.cat
    serve, ask, worth, by_name, register = (PurchaseTests.serve, PurchaseTests.ask, PurchaseTests.worth, PurchaseTests.by_name,
                                            PurchaseTests.register)

    def world(self):
        """The Rogue, carried at $12,880 with $6,200 owed on it, and $20,000 in checking."""
        PurchaseTests.world(self)
        self.sav = self.st.save_account({"name": "Savings", "type": "Savings", "opening_balance": "0", "opening_date": self.day(-60)})

    def body(self, price, *legs, **k):
        return dict({"date": self.day(0), "price": price, "legs": [{"to": t, "amount": a} for t, a in legs]}, **k)

    def buying(self, price, mode="simple", loan=True, **p):
        return {"asset_name": "New Car", "kind": "vehicle", "purchase": dict({"mode": mode, "price": price}, **p),
                "loan": {"name": "New Loan", "apr": "6", "payments_per_year": 12, "num_payments": 60, "first_payment": self.day(30),
                         "pay_from_account_id": self.chk} if loan else None}

    def sell(self, *a, **k):
        return self.c.call("POST", f"/api/accounts/{self.rogue}/sale", self.body(*a, **k), env=1)["id"]

    def change(self, sid, *a, **k):
        return self.c.call("PUT", f"/api/sales/{sid}", self.body(*a, **k), env=1)

    def refused(self, why, method, path, body=None, code=400):
        before = self.state()
        got, r = self.ask(method, path, body)
        self.assertEqual(got, code, r)
        self.assertIn(why, r["error"])
        self.assertEqual(self.state(), before)

    def state(self):
        return [self.st.q(f"SELECT * FROM {t} ORDER BY 1") for t in ("accounts", "transactions", "loans", "bills", "sales")]

    def bal(self, aid):
        return self.st.account(aid)["balance"]

    def rolled(self, **k):
        """Mike's roll-in: $5,000 on the old loan, $5,000 to checking, a $30,000 car taking on the $1,200 left."""
        return self.sell("10000", (self.old, "5000"), (self.chk, "5000"), replacement=self.buying("30000", roll_from=self.old, **k))

    # ----- the worked examples -----
    def test_the_rogue_traded_in_at_10000(self):
        self.world()
        was = self.worth()
        sid = self.sell("10000", (self.old, "5000"), (self.chk, "5000"))
        self.assertEqual(self.worth() - was, -288000)
        rows = [(r["category_label"], r["amount"], r["running_balance"]) for r in reversed(self.st.transactions(self.rogue))]
        self.assertEqual(rows, [("Change in Value", -288000, 1000000), ("Sold", -1000000, 0)])
        rogue = self.st.account(self.rogue)
        self.assertEqual((rogue["closed"], rogue["balance"], rogue["balance_today"], rogue["linked"]), (1, 0, 0, []))
        self.assertNotIn(self.rogue, [a["id"] for a in self.st.accounts(include_closed=False)])
        # A partial leg: the rest of the loan stays, open and off the sold car.
        old = self.st.account(self.old)
        self.assertEqual((old["balance"], old["closed"], old["asset_id"]), (-120000, 0, None))
        self.assertEqual(self.register(self.old), [("Transfer from Rogue", "", 500000)])
        self.assertEqual((self.register(self.chk), self.bal(self.chk)), ([("Transfer from Rogue", "", 500000)], 2500000))
        # Nothing of it is income or spending, and no money entry went into the car.
        self.assertEqual({k: v for k, v in self.st._actuals("2000-01-01", self.day(1)).items() if v}, {})
        self.assertEqual(self.st.spending_by_category("2000-01-01", self.day(1)), [])
        self.assertEqual(self.st.q("SELECT id FROM transactions WHERE account_id=? AND value_cents IS NULL", (self.rogue,)), [])
        s = self.c.call("GET", f"/api/sales/{sid}", env=1)
        self.assertEqual((s["before"], s["change"], s["price"], [(x["name"], x["amount"]) for x in s["legs"]]),
                         (1288000, -288000, 1000000, [("Rogue Loan", 500000), ("Checking", 500000)]))
        self.assertEqual(self.st.net_worth_history(1)[-1]["net_worth"], self.worth())

    def test_what_the_form_is_told(self):
        self.world()
        self.st.update_value(self.rogue, self.day(-10), "11000")
        self.st.save_transaction({"account_id": self.chk, "date": self.day(-5), "amount": "-200", "transfer_account_id": self.old})
        at = lambda d: self.c.call("GET", f"/api/accounts/{self.rogue}/sale?date={self.day(d)}", env=1)   # noqa: E731
        self.assertEqual([(at(d)["value"], at(d)["loans"][0]["owed"]) for d in (-20, -7, 0)], [(1288000, 620000), (1100000, 620000), (1100000, 600000)])
        self.refused("is owed 6,000.00", "POST", f"/api/accounts/{self.rogue}/sale", self.body("6100", (self.old, "6100")))
        sid = self.sell("6100", (self.old, "6000"), (self.chk, "100"))
        self.assertEqual((at(0)["value"], at(0)["loans"][0]["owed"], at(0)["sale"]["id"]), (1100000, 600000, sid))   # (without its own entries)
        self.assertEqual((self.bal(self.old), self.st.account(self.old)["closed"]), (0, 0))

    def test_the_legs_total_the_price_exactly(self):
        self.world()
        path = f"/api/accounts/{self.rogue}/sale"
        self.refused("4,000.00 too much", "POST", path, self.body("1000", (self.chk, "5000")))   # (Mike's $1,000 trade-in)
        self.refused("1.00 still to place", "POST", path, self.body("10000", (self.chk, "5000"), (self.old, "4999")))
        self.refused("10,000.00 still to place", "POST", path, self.body("10000"))
        sid = self.sell("10000", (self.chk, "10000"))
        self.refused("too much", "PUT", f"/api/sales/{sid}", self.body("9000", (self.chk, "10000")))
        self.refused("still to place", "PUT", f"/api/sales/{sid}", self.body("11000", (self.chk, "10000")))

    def test_the_1200_rolls_into_the_new_loan(self):
        self.world()
        was = self.worth()
        sid = self.rolled()
        self.assertEqual(self.worth() - was, -288000)
        new, old = self.by_name("New Loan"), self.st.account(self.old)
        self.assertEqual((new["balance"], self.by_name("New Car")["balance"]), (-3120000, 3000000))
        self.assertEqual((old["balance"], old["closed"]), (0, 1))
        self.assertEqual(self.register(self.old)[-1], ("Transfer from New Loan", "Balance rolled into the new loan", 120000))
        self.assertIn(("Transfer to Rogue Loan", "Balance rolled into the new loan", -120000), self.register(new["id"]))
        s = self.c.call("GET", f"/api/sales/{sid}", env=1)["replacement"]
        self.assertEqual((s["purchase"]["roll"]["amount"], s["purchase"]["owed"], s["loan"]["original_amount"]), (120000, 3120000, 3120000))
        self.assertEqual(new["asset_id"], self.by_name("New Car")["id"])

    def test_the_25000_car_with_950_of_fees(self):
        self.world()
        was, fee = self.worth(), next(c["id"] for c in self.st.categories() if c["kind"] == "expense")
        fees = [{"name": "Documentation", "amount": "500", "category_id": fee}, {"name": "Transportation", "amount": "450", "category_id": fee}]
        sid = self.sell("10000", ("new", "4000"), (self.chk, "6000"), replacement=self.buying(
            "25000", "itemized", fees=fees, down="1000", down_account_id=self.sav))
        p = self.c.call("GET", f"/api/sales/{sid}", env=1)["replacement"]["purchase"]
        self.assertEqual((p["cost"], p["toward"], p["down"], p["owed"]), (2595000, 400000, 100000, 2095000))
        self.assertEqual((self.by_name("New Car")["balance"], self.by_name("New Loan")["balance"], self.bal(self.sav)), (2500000, -2095000, -100000))
        self.assertEqual(self.worth() - was, -288000 - 95000)
        self.assertEqual({k: v for k, v in self.st._actuals("2000-01-01", self.day(1)).items() if v}, {fee: -95000})

    def test_a_1000_trade_in_corrected_to_10000(self):
        self.world()
        was = self.worth()
        sid = self.sell("1000", (self.old, "500"), (self.chk, "500"), replacement=self.buying("30000", roll_from=self.old))
        self.assertEqual((self.worth() - was, self.by_name("New Loan")["balance"]), (-1188000, -3570000))
        ids = {a["name"]: a["id"] for a in self.st.accounts()}
        legs = {r["id"] for r in self.st.q("SELECT id FROM transactions WHERE part LIKE 'leg:%'")}
        self.change(sid, "10000", (self.old, "5000"), (self.chk, "5000"), replacement=self.buying("30000", roll_from=self.old))
        self.assertEqual({a["name"]: a["id"] for a in self.st.accounts()}, ids)
        self.assertEqual({r["id"] for r in self.st.q("SELECT id FROM transactions WHERE part LIKE 'leg:%'")}, legs)
        self.assertEqual((self.worth() - was, self.by_name("New Loan")["balance"], self.bal(self.old)), (-288000, -3120000, 0))
        self.assertEqual(self.c.call("GET", f"/api/loans/{ids['New Loan']}", env=1)["original_amount"], 3120000)
        self.assertEqual(len(self.st.q("SELECT id FROM transactions WHERE account_id=?", (self.rogue,))), 2)

    def test_a_rolled_in_loan_gets_its_schedule_and_promotions_back(self):
        """Closed by the sale, what's connected to it is dropped; the sale deleted, that's taken back too (2026-12-28)."""
        self.world()
        extra = self.st.save_bill({"kind": "transfer", "payee": "Extra", "account_id": self.chk, "to_account_id": self.old, "amount": "5"})
        look = lambda: self.st.q("SELECT p.name, p.balance, p.balance_date, p.end_date, s.account_id FROM promos p "
                                 "JOIN promo_sections s ON s.id=p.section_id")
        self.st.db.execute("INSERT INTO promo_sections(id,name,account_id) VALUES(50,'',?)", (self.old,))
        self.st.db.execute("INSERT INTO promos(section_id,name,balance,balance_date,end_date) VALUES(50,'Roof',50000,?,?)",
                           (self.day(-20), self.day(100)))
        self.st.db.commit()
        bills, promos = self.st.q("SELECT id, active FROM bills ORDER BY id"), look()
        sid = self.rolled()
        self.assertEqual((self.st.q1("SELECT active FROM bills WHERE id=?", (extra,))["active"], look()), (0, []))
        self.c.call("DELETE", f"/api/sales/{sid}", env=1)
        got = {b["id"]: b["active"] for b in self.st.q("SELECT id, active FROM bills")}
        self.assertEqual({b["id"]: got[b["id"]] for b in bills}, {b["id"]: b["active"] for b in bills})
        self.assertEqual([b for b in got if got[b] and b not in {x["id"] for x in bills}], [])
        self.assertEqual(look(), promos)

    # ----- changing it -----
    def test_an_edit_moves_dates_and_legs(self):
        self.world()
        sid = self.sell("10000", (self.old, "5000"), (self.chk, "5000"))
        self.change(sid, "9000", (self.sav, "3000"), (self.old, "6000"), date=self.day(-4))
        self.assertEqual((self.bal(self.chk), self.bal(self.sav), self.bal(self.old), self.bal(self.rogue)), (2000000, 300000, -20000, 0))
        self.assertEqual({r["date"] for r in self.st.q("SELECT date FROM transactions")}, {self.day(-4)})
        self.assertEqual(self.st.balance_on(self.rogue, self.day(-5)), 1288000)
        # A cleared leg is locked like any entry: what would change it is refused, the rest goes through.
        leg = self.st.q1("SELECT id FROM transactions WHERE account_id=?", (self.sav,))["id"]
        self.st.set_status(leg, "C")
        self.refused("cleared", "PUT", f"/api/sales/{sid}", self.body("9000", (self.sav, "2000"), (self.old, "6000"), (self.chk, "1000"), date=self.day(-4)), 409)
        self.change(sid, "9500", (self.sav, "3000"), (self.old, "6000"), (self.chk, "500"), date=self.day(-4))
        self.assertEqual((self.bal(self.chk), self.st.q1("SELECT status s FROM transactions WHERE id=?", (leg,))["s"]), (2050000, "C"))

    def test_a_used_account_is_not_taken_back(self):
        self.world()
        sid = self.rolled()
        lid, sale = self.by_name("New Loan")["id"], f"/api/sales/{sid}"
        legs = ((self.old, "5000"), (self.chk, "5000"))
        pay = self.st.save_transaction({"account_id": self.chk, "date": self.day(0), "amount": "-100", "transfer_account_id": lid})
        self.refused("New Loan has been used since", "PUT", sale, self.body("10000", *legs), 409)
        self.refused("can't be taken back out", "PUT", sale, self.body("10000", *legs, replacement=self.buying("30000")), 409)
        self.refused("New Loan has been used since", "PUT", sale, self.body("10000", *legs, replacement=self.buying(
            "30000", loan=False, down="30000", down_account_id=self.chk)), 409)
        self.change(sid, "10000", (self.old, "4000"), (self.chk, "6000"), replacement=self.buying("31000", roll_from=self.old))   # (figures may change)
        self.assertEqual(self.bal(lid), -(3100000 + 220000 - 10000))
        self.st.delete_transaction(pay)
        # Unused again: the roll-in comes out (the old loan is open and owes it), then the whole purchase.
        self.change(sid, "10000", *legs, replacement=self.buying("30000"))
        old = self.st.account(self.old)
        self.assertEqual((old["balance"], old["closed"], self.bal(lid)), (-120000, 0, -3000000))
        self.change(sid, "10000", *legs)
        self.assertIsNone(self.by_name("New Loan") or self.by_name("New Car"))
        self.assertEqual(self.st.q("SELECT id FROM bills"), [])

    def test_bought_without_a_loan(self):
        self.world()
        was, fee = self.worth(), next(c["id"] for c in self.st.categories() if c["kind"] == "expense")
        fees = [{"name": "Documentation", "amount": "100", "category_id": fee}]
        path, b = f"/api/accounts/{self.rogue}/sale", lambda **p: self.body("10000", ("new", "10000"), replacement=self.buying(   # noqa: E731
            "12000", "itemized", loan=False, fees=fees, **p))
        self.refused("isn't paid for yet", "POST", path, b())
        self.refused("more than it costs", "POST", path, b(down="3000", down_account_id=self.chk))
        self.c.call("POST", path, b(down="2100", down_account_id=self.chk), env=1)
        self.assertEqual(self.worth() - was, -288000 - 10000)
        self.assertEqual((self.bal(self.chk), self.by_name("New Car")["balance"], self.by_name("New Loan")), (1790000, 1200000, None))
        self.assertIn(("Transfer to New Car", "Down payment", -200000), self.register(self.chk))

    # ----- what's refused, and what an entry of it takes -----
    def test_what_a_sale_refuses(self):
        self.world()
        path = f"/api/accounts/{self.rogue}/sale"
        car = self.st.save_account({"name": "Van", "type": "Asset", "opening_balance": "5", "opening_date": self.day(-60), "details": {"asset_kind": "vehicle"}})
        card = self.st.save_account({"name": "Visa", "type": "Credit Card", "opening_balance": "-50", "opening_date": self.day(-60)})
        self.refused("is owed 6,200.00", "POST", path, self.body("10000", (self.old, "6201"), (self.chk, "3799")))
        self.refused("physical asset", "POST", path, self.body("10000", (car, "10000")))
        self.refused("holds money", "POST", path, self.body("10", (card, "10")))
        self.refused("listed once", "POST", path, self.body("10", (self.chk, "5"), (self.chk, "5")))
        self.refused("what you're buying", "POST", path, self.body("10", ("new", "10")))
        self.refused("today or earlier", "POST", path, self.body("10", (self.chk, "10"), date=self.day(1)))
        self.refused("opened on", "POST", path, self.body("10", (self.chk, "10"), date=self.day(-70)))
        self.refused("Enter the sale price", "POST", path, self.body("", (self.chk, "10")))
        self.refused("physical asset is sold", "POST", f"/api/accounts/{self.sav}/sale", self.body("10", (self.chk, "10")))
        self.st.update_value(self.rogue, self.day(-1), "12000")
        self.refused("value recorded on", "POST", path, self.body("10", (self.chk, "10"), date=self.day(-2)))
        self.sell("10", (self.chk, "10"))
        self.refused("already sold", "POST", path, self.body("10", (self.chk, "10")), 409)

    def test_its_parts_are_changed_only_through_it(self):
        self.world()
        self.st.update_value(self.rogue, self.day(0), "12500")   # (the same day: the sale comes after it)
        self.sell("10000", (self.chk, "10000"))
        self.assertEqual([r["running_balance"] for r in reversed(self.st.transactions(self.rogue))], [1250000, 1000000, 0])
        leg = self.st.q1("SELECT * FROM transactions WHERE account_id=?", (self.chk,))
        body = {"account_id": self.chk, "date": leg["date"], "payee": leg["payee"], "amount": "10000"}
        self.refused("part of the sale of Rogue", "PUT", f"/api/transactions/{leg['id']}", dict(body, amount="9000"), 409)
        self.refused("part of the sale of Rogue", "DELETE", f"/api/transactions/{leg['id']}", None, 409)
        self.refused("part of the sale of Rogue", "POST", f"/api/transactions/{leg['id']}/account", {"account_id": self.sav}, 409)
        self.assertEqual(self.st.bulk_edit([leg["id"]], {"memo": "x"}, apply=True)["skipped"], {"sale": 1})
        self.c.call("PUT", f"/api/transactions/{leg['id']}", dict(body, status="C"), env=1)   # (its status is the bank's)
        rows = self.st.q("SELECT id FROM transactions WHERE account_id=? ORDER BY seq, id", (self.rogue,))
        self.refused("part of the sale", "DELETE", f"/api/transactions/{rows[1]['id']}", None, 409)
        self.refused("part of the sale", "PUT", f"/api/transactions/{rows[2]['id']}", {"account_id": self.rogue, "value": "5"}, 409)
        self.refused("was sold on", "POST", f"/api/accounts/{self.rogue}/value", {"date": self.day(0), "value": "5"})
        with self.assertRaisesRegex(ApiError, "part of the sale"):
            self.st.move_transaction(rows[0]["id"], "later")
        self.refused("stays closed", "PUT", f"/api/accounts/{self.rogue}", {"name": "Rogue", "type": "Asset", "opening_balance": "12880",
                                                                          "opening_date": self.day(-60), "closed": False})
        self.refused("was sold on", "POST", f"/api/accounts/{self.old}/asset-link", {"asset_id": self.rogue})

    # ----- deleting the sale -----
    def books(self):
        """Everything the app keeps here, but what only says when it changed."""
        return [self.st.q(f"SELECT * FROM {t} ORDER BY id") for t in ("accounts", "transactions", "bills", "sales")] + \
            [self.st.q("SELECT * FROM loans"), self.worth()]

    def test_a_fresh_sale_deleted_leaves_no_trace(self):
        self.world()
        self.st.update_value(self.rogue, self.day(-3), "12500")
        before, fee = self.books(), next(c["id"] for c in self.st.categories() if c["kind"] == "expense")
        fees = [{"name": "Documentation", "amount": "950", "category_id": fee}]
        legs = ((self.old, "5000"), (self.chk, "4000"), ("new", "1000"))
        for bought in (None, self.buying("25000", "itemized", fees=fees, down="700", down_account_id=self.sav, roll_from=self.old),
                       self.buying("3000", "itemized", loan=False, fees=fees, down="2950", down_account_id=self.sav)):
            sid = self.sell("10000", *(legs if bought else legs[:1] + ((self.chk, "5000"),)), replacement=bought)
            self.assertNotEqual(self.books(), before)
            self.c.call("DELETE", f"/api/sales/{sid}", env=1)
            self.assertEqual(self.books(), before)
        rogue = self.st.account(self.rogue)
        self.assertEqual((rogue["balance"], rogue["closed"], [x["id"] for x in rogue["linked"]]), (1250000, 0, [self.old]))
        self.assertEqual(self.ask("DELETE", f"/api/sales/{sid}")[0], 404)
        # An edited sale goes back as cleanly, to the day before any of it.
        sid = self.rolled()
        self.change(sid, "9000", (self.old, "6000"), (self.sav, "3000"), date=self.day(-1), replacement=self.buying("31000", roll_from=self.old))
        self.c.call("DELETE", f"/api/sales/{sid}", env=1)
        self.assertEqual(self.books(), before)

    def test_a_sale_whose_new_loan_took_a_payment_stays(self):
        self.world()
        sid = self.rolled()
        lid, car, sale = self.by_name("New Loan")["id"], self.by_name("New Car")["id"], f"/api/sales/{sid}"
        self.c.call("POST", f"/api/loans/{lid}/pay", {"date": self.day(0), "from_account_id": self.chk}, env=1)
        self.refused("New Loan has been used since the sale, so the sale can't be deleted", "DELETE", sale, None, 409)
        for r in self.st.q("SELECT id FROM transactions WHERE account_id=? AND sale_id IS NULL", (lid,)):
            if self.st.q1("SELECT 1 FROM transactions WHERE id=?", (r["id"],)):
                self.st.delete_transaction(r["id"])
        # The new car's value stated since, a scheduled item, a loan linked to it: each is a use too.
        self.st.update_value(car, self.day(0), "29000")
        self.refused("New Car has been used", "DELETE", sale, None, 409)
        self.st.delete_transaction(self.st.q1("SELECT id FROM transactions WHERE account_id=?", (car,))["id"])
        loc = self.st.save_account({"name": "Line", "type": "Line of Credit", "opening_balance": "0", "opening_date": self.day(-60), "details": {"asset_id": car}})
        self.refused("New Car has been used", "DELETE", sale, None, 409)
        self.st.link_asset(loc, None)
        # A cleared part is locked, like any entry.
        leg = self.st.q1("SELECT id FROM transactions WHERE part=?", (f"leg:{self.chk}",))["id"]
        self.st.set_status(leg, "C")
        self.refused("cleared", "DELETE", sale, None, 409)
        self.st.set_status(leg, "", confirm=True)
        self.c.call("DELETE", sale, env=1)
        self.assertEqual((self.bal(self.old), self.st.account(self.old)["closed"], self.by_name("New Loan")), (-620000, 0, None))

    def test_a_sale_deleted_after_its_new_loan_was(self):
        self.world()
        sid = self.rolled()
        self.c.call("DELETE", f"/api/accounts/{self.by_name('New Loan')['id']}", env=1)
        self.assertEqual(self.c.call("GET", f"/api/sales/{sid}", env=1)["replacement"]["loan_name"], "New Loan (deleted)")
        self.c.call("DELETE", f"/api/sales/{sid}", env=1)
        self.assertEqual((self.bal(self.old), self.bal(self.rogue), self.bal(self.chk), self.by_name("New Car")), (-620000, 1288000, 2000000, None))

    # ----- accounts deleted, or moved, afterwards -----
    def test_the_sold_asset_deleted(self):
        self.world()
        sid = self.rolled()
        self.st.set_status(self.st.q1("SELECT id FROM transactions WHERE part=?", (f"leg:{self.chk}",))["id"], "C")
        others = lambda: {a["name"]: (a["balance"], a["closed"]) for a in self.st.accounts() if a["id"] != self.rogue}   # noqa: E731
        entries = lambda: [(r["id"], r["date"], r["amount"]) for r in self.st.q(   # noqa: E731
            "SELECT * FROM transactions WHERE account_id<>? ORDER BY id", (self.rogue,))]
        before, rows, worth = others(), entries(), self.worth()
        self.c.call("DELETE", f"/api/accounts/{self.rogue}", env=1)
        self.assertEqual((others(), entries(), self.worth()), (before, rows, worth))
        self.assertEqual(self.register(self.chk), [("Transfer from Rogue (deleted)", "", 500000)])
        self.assertIn(("Transfer from Rogue (deleted)", "", 500000), self.register(self.old))
        self.assertEqual(self.st.q("SELECT id FROM sales"), [])
        self.assertEqual([r for a in (self.chk, self.old) for r in self.st.transactions(a) if r["sale_id"]], [])
        self.assertEqual(self.ask("GET", f"/api/sales/{sid}")[0], 404)
        self.assertEqual(self.ask("PUT", f"/api/sales/{sid}", self.body("1", (self.chk, "1")))[0], 404)

    def test_an_account_holding_a_leg_deleted(self):
        self.world()
        sid = self.sell("10000", (self.sav, "5000"), (self.chk, "5000"))
        self.c.call("DELETE", f"/api/accounts/{self.sav}", env=1)
        leg = self.c.call("GET", f"/api/sales/{sid}", env=1)["legs"][0]
        self.assertEqual((leg["name"], leg["amount"], leg["account_id"], leg["gone"]), ("Savings (deleted)", 500000, None, True))
        b = self.body("11000", (self.chk, "6000"))
        b["legs"].append({"gone": True, "name": "Savings (deleted)", "amount": "5000"})
        self.c.call("PUT", f"/api/sales/{sid}", b, env=1)
        self.assertEqual(self.bal(self.chk), 2600000)

    def test_an_account_of_it_moved_to_another_environment(self):
        self.world()
        sid = self.sell("10000", (self.sav, "4000"), (self.chk, "6000"))
        me = self.c.call("GET", "/api/me")["user"]["id"]
        there = self.system.create_env(me, "Household")
        from moneyapp import moveacct
        moveacct.move(self.system, me, 1, there, [self.sav])
        s2 = self.system.store(there)
        r = s2.transactions(s2.accounts()[0]["id"])[0]
        self.assertEqual((r["category_label"], r["amount"], r["sale_id"]), ("Transfer from Rogue", 400000, None))
        self.assertTrue(self.c.call("GET", f"/api/sales/{sid}", env=1)["legs"][0]["gone"])

    def test_it_is_in_the_history_and_not_undone_there(self):
        self.world()
        self.sell("10000", (self.chk, "10000"))
        op = self.c.call("GET", "/api/history", env=1)["ops"][0]
        self.assertIn("Sold Rogue: 10,000.00", [c["summary"] for c in op["changes"]])
        self.assertFalse(op["can_undo"])


class _WatchedLock:
    """The system's own lock, watched: who holds it, and who is waiting for it."""

    def __init__(self, lock):
        self.lock, self.owner, self.depth, self.waiting = lock, None, 0, set()

    def __enter__(self):
        me = threading.get_ident()
        if not self.lock.acquire(blocking=False):
            self.waiting.add(me)
            self.lock.acquire()
            self.waiting.discard(me)
        self.owner, self.depth = me, self.depth + 1

    def __exit__(self, *a):
        self.depth -= 1
        if not self.depth:
            self.owner = None
        self.lock.release()


class OverlappingSettingsTests(unittest.TestCase):
    """Two saves of one person's settings at the same moment both stay (lost settings race, 2026-12-24).
    The overlap is forced: nothing is written until both saves are ready to write (each has read the
    record), or until the other save is seen waiting for the lock the first one holds."""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown
    PUT = {"theme": ("/api/settings", {"theme": "dark"}),
           "days": ("/api/settings", {"due_days": 21}),
           "tab": ("/api/tabs", {"area": "tools", "op": "star", "tab": "loan"}),
           "star": ("/api/envbar", {"op": "star", "key": "e:1"}),
           "view": ("/api/envbar", {"op": "create", "name": "Both"})}

    def overlap(self, first, second, other=None):
        """Sends the two saves (the second as `other`, when given) so that they overlap."""
        sysm, write = self.system, self.system.save_ui_settings
        lock = sysm.lock = _WatchedLock(sysm.lock)
        ready, late, answers = set(), [], {}

        def held_write(uid, record):
            me = threading.get_ident()
            ready.add(me)
            end = time.monotonic() + 30
            while len(ready) < 2 and not (lock.owner == me and lock.waiting):
                if time.monotonic() > end:   # (never expected: the test fails, nothing hangs)
                    late.append(me)
                    break
                time.sleep(0.002)
            write(uid, record)

        def send(client, name):
            path, body = self.PUT[name]
            answers[name] = client.status("PUT", path, body)

        sysm.save_ui_settings = held_write
        try:
            ts = [threading.Thread(target=send, args=a, daemon=True) for a in ((self.c, first), (other or self.c, second))]
            [t.start() for t in ts]
            [t.join(60) for t in ts]
        finally:
            del sysm.save_ui_settings
            sysm.lock = lock.lock
        self.assertEqual(late, [], "the two saves never overlapped")
        self.assertEqual(answers, {first: 200, second: 200})

    def kept(self, client):
        """Which of the changes the person's settings hold."""
        s, bar = client.call("GET", "/api/settings"), client.call("GET", "/api/envbar")
        return {name for name, there in (("theme", s["theme"] == "dark"), ("days", s["due_days"] == 21),
                                         ("tab", bar["tabs"]["tools"]["fav"] == "loan"), ("star", bar["state"]["fav"] == "e:1"),
                                         ("view", [v["name"] for v in bar["state"]["views"]] == ["Both"])) if there}

    def both_stay(self, first, second):
        RegisterActionTests.serve(self)
        self.assertEqual(self.kept(self.c), set())
        self.overlap(first, second)
        self.assertEqual(self.kept(self.c), {first, second})

    def test_settings_and_tabs(self):
        self.both_stay("theme", "tab")

    def test_settings_and_the_environment_bar(self):
        self.both_stay("theme", "star")

    def test_tabs_and_the_environment_bar(self):
        self.both_stay("tab", "star")

    def test_settings_twice(self):
        self.both_stay("theme", "days")

    def test_the_environment_bar_twice(self):
        self.both_stay("star", "view")

    def test_two_people_never_touch_each_other(self):
        RegisterActionTests.serve(self)
        self.system.create_user("bea", "bea-pass-123")
        bea = Client(self.c.base)
        bea.call("POST", "/api/login", {"username": "bea", "password": "bea-pass-123"})
        self.overlap("theme", "tab", bea)
        self.assertEqual((self.kept(self.c), self.kept(bea)), ({"theme"}, {"tab"}))

    def test_a_refused_change_writes_nothing_and_frees_the_lock(self):
        RegisterActionTests.serve(self)
        self.c.call("PUT", "/api/settings", {"theme": "dark"})
        for path, body in (("/api/settings", {"due_days": 21, "theme": "no such theme"}), ("/api/envbar", {"op": "star", "key": "all"})):
            self.assertEqual(self.c.status("PUT", path, body), 400)
        self.assertEqual(self.kept(self.c), {"theme"})
        self.c.call("PUT", "/api/tabs", self.PUT["tab"][1])   # (a request of its own thread: the lock is free)
        self.assertEqual(self.kept(self.c), {"theme", "tab"})


class ConnectionQueueTests(unittest.TestCase):
    """A burst of new connections while the server is too busy to accept any: all of them wait in line,
    none is refused (connection queue, 2026-12-27). With Python's default line of 5, Windows refused some
    in every round: it retries a refused connection for about 2 seconds, then gives up, so the stall is
    longer than that. (Linux makes the caller wait and try again instead, so only Windows can show the fault.)"""
    setUp, tearDown = OvernightFixTests.setUp, OvernightFixTests.tearDown
    PAGE = ("/", "/style.css", "/i18n.js", "/help.js", "/app.js", "/api/meta")   # (six at once, as a browser asks)
    TABS, ROUNDS, STALL = 4, 2, 3

    def burst(self, host):
        bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        httpd = make_server(App(self.system, bm), host, 0)
        self.addCleanup(httpd.server_close)
        accept, free = httpd.get_request, threading.Event()

        def busy_accept():
            free.wait(30)
            return accept()
        httpd.get_request = busy_accept
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.shutdown)
        self.addCleanup(free.set)   # (runs first: a held accept would keep shutdown waiting)
        answers = []

        def ask(path):
            conn = http.client.HTTPConnection(host, httpd.server_address[1], timeout=60)
            try:
                conn.request("GET", path)
                r = conn.getresponse()
                r.read()
                answers.append(r.status)
            except OSError as e:
                answers.append(type(e).__name__)
            finally:
                conn.close()

        for _ in range(self.ROUNDS):
            free.clear()
            asks = [threading.Thread(target=ask, args=(p,)) for p in self.PAGE * self.TABS]
            for t in asks:
                t.start()
            time.sleep(self.STALL)
            free.set()
            for t in asks:
                t.join()
        lost = [a for a in answers if a != 200]
        self.assertEqual(lost, [], f"{len(lost)} of {len(answers)} connections lost")

    def test_a_burst_loses_no_connection(self):
        self.burst("127.0.0.1")

    def test_a_burst_loses_no_connection_on_ipv6(self):
        try:
            with socket.socket(socket.AF_INET6) as s:
                s.bind(("::1", 0))
        except OSError:
            self.skipTest("no IPv6 on this computer")
        self.burst("::1")


if __name__ == "__main__":
    unittest.main()
