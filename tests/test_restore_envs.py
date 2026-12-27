"""Regression tests for the 1.0.42 findings. Run from the MoneyThistle folder: python -m unittest tests.test_restore_envs"""
import os
import shutil
import tempfile
import unittest

from moneyapp.backup import BackupManager
from moneyapp.store import ApiError
from moneyapp.system import System

PW = "plum-Kettle-93"


class RestoreWithEnvironments(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.system = System(self.dir)
        self.bm = BackupManager(self.system, os.path.join(self.dir, "backups"), os.path.join(self.dir, "settings.json"))
        self.alex = self.system.create_user("alex", PW, "", True)
        self.second = self.system.create_env(self.alex, "Household")
        self.acct(1, "Checking")
        self.acct(self.second, "Joint")

    def tearDown(self):
        self.system.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def acct(self, env, name):
        return self.system.store(env).save_account({"name": name, "type": "Checking", "opening_balance": "777"})

    def names(self, env):
        return [a["name"] for a in self.system.store(env).accounts()]

    def backup(self):
        r = self.bm.run("manual")[0]
        self.assertTrue(r["ok"], r)
        return r["name"]

    def test_a_backup_with_two_environments_restores(self):
        name = self.backup()
        self.acct(1, "Later"); self.acct(self.second, "Later too")
        self.bm.restore("folder", name)
        self.assertEqual((self.names(1), self.names(self.second)), (["Checking"], ["Joint"]))

    def test_an_encrypted_backup_with_two_environments_restores_and_its_safety_copy_is_encrypted(self):
        self.bm.update_settings({"encrypt": True, "backup_password": "a long backup password"})
        name = self.backup()
        self.bm.restore("folder", name)
        self.assertEqual(self.names(self.second), ["Joint"])
        self.assertEqual([n for n in os.listdir(os.path.join(self.dir, "backups")) if not n.endswith(".enc")], [])

    def test_verify_makes_the_checks_a_restore_makes(self):
        from unittest import mock
        name = self.backup()
        with mock.patch("moneyapp.system.check_databases", side_effect=ApiError("no")), self.assertRaises(ApiError):
            self.bm.verify("folder", name)

    def test_an_environment_made_after_a_restore_is_empty(self):
        name = self.backup()
        third = self.system.create_env(self.alex, "Private")
        self.acct(third, "Private savings")
        self.bm.restore("folder", name)
        self.assertEqual(self.names(self.system.create_env(self.alex, "New")), [])

    def test_a_deleted_environments_number_is_not_used_again(self):
        third = self.system.create_env(self.alex, "Gone")
        self.system.store(third).delete_account(self.acct(third, "Hidden"))
        self.system.delete_env(third)
        new = self.system.create_env(self.alex, "New")
        self.assertNotEqual(new, third)
        self.assertIsNone(self.system.q1("SELECT 1 FROM changes WHERE env_id=? AND summary LIKE '%Hidden%'", (new,)))

    def test_a_safety_copy_falls_back_to_the_data_folder(self):
        name = self.backup()
        with open(os.path.join(self.dir, "backups", name), "rb") as f:
            blob = f.read()
        s = self.bm._load(); s["local_dir"] = os.path.join(self.dir, "settings.json", "no"); self.bm._save(s)
        self.bm.restore_blob(blob)
        self.assertEqual(self.names(self.second), ["Joint"])
        self.assertEqual(len(os.listdir(os.path.join(self.dir, "backups"))), 2)

    @unittest.skip("B5 (one failed destination shows) is for a later round")
    def test_one_failed_destination_shows(self):
        self.system.log_backup("auto", "folder", "n", False, "full")
        self.system.log_backup("auto", "webdav", "n", True)
        self.assertEqual(self.system.backup_status()["last"]["ok"], 0)
        self.system.log_backup("auto", "folder", "n2", True)
        self.assertEqual(self.system.backup_status()["last"]["ok"], 1)

    @unittest.skip("B8 (a later opening balance is not cleared yet) is for a later round")
    def test_a_later_opening_balance_is_not_cleared_yet(self):
        st = self.system.store(1)
        i = st.save_account({"name": "Soon", "type": "Savings", "opening_balance": "500", "opening_date": "2999-01-01"})
        self.assertEqual(st.account(i)["cleared_balance"], 0)

    # ----- beyond the audit's own tests: the rest of what the 1.0.43 package asks for ---------------
    def test_a_restore_with_nowhere_for_the_safety_copy_restores_nothing(self):
        name = self.backup()
        with open(os.path.join(self.dir, "backups", name), "rb") as f:
            blob = f.read()
        self.acct(self.second, "Later")
        self.bm.default_dir = os.path.join(self.dir, "settings.json", "own")   # (a file, so no folder fits in it)
        s = self.bm._load(); s["local_dir"] = os.path.join(self.dir, "settings.json", "no"); self.bm._save(s)
        with self.assertRaises(ApiError) as e:
            self.bm.restore_blob(blob)
        self.assertEqual(str(e.exception), "A safety copy of what's here now couldn't be saved, so nothing was restored. "
                                           "Check the backup folder in Settings, then try again.")
        self.assertEqual(self.names(self.second), ["Joint", "Later"])

    def test_a_refused_restore_leaves_no_safety_copy(self):
        from unittest import mock
        name = self.backup()
        folder = os.path.join(self.dir, "backups")
        with open(os.path.join(folder, name), "rb") as f:
            blob = f.read()
        with mock.patch("moneyapp.system.check_databases", side_effect=ApiError("no")):
            for restore in (lambda: self.bm.restore("folder", name), lambda: self.bm.restore_blob(blob)):
                with self.assertRaises(ApiError):
                    restore()
        self.assertEqual(os.listdir(folder), [name])

    def test_a_restore_sets_aside_the_file_of_an_environment_made_since(self):
        name = self.backup()
        third = self.system.create_env(self.alex, "Private")
        self.acct(third, "Private savings")
        self.bm.restore("folder", name)
        files = os.listdir(os.path.join(self.dir, "envs"))
        self.assertNotIn(f"env-{third}.db", files)
        self.assertEqual(len([f for f in files if f.startswith(f"env-{third}.db.before-restore-")]), 1)
        self.assertIn(f"env-{self.second}.db", files)
        self.assertGreater(self.system.create_env(self.alex, "New"), third)

    def test_deleting_an_environment_deletes_its_change_history(self):
        third = self.system.create_env(self.alex, "Gone")
        self.system.store(third).delete_account(self.acct(third, "Hidden"))
        count = lambda e: self.system.q1("SELECT COUNT(*) n FROM changes WHERE env_id=?", (e,))["n"]
        others = count(self.second)
        self.assertGreater(count(third), 0)
        self.system.delete_env(third)
        self.assertEqual((count(third), count(self.second)), (0, others))

    def test_only_the_names_a_backup_can_hold_are_accepted(self):
        from moneyapp.store import db_bytes
        from moneyapp.system import check_databases
        db = db_bytes(self.system.db)
        check_databases({"system.db": db, "money.db": db, "envs/env-2.db": db, "envs/env-31.db": db})
        for name in ("other.db", "env-2.db", "envs/other.db", "envs/env-.db", "envs/env-2.db\n", "envs/x/env-2.db",
                     "envs\\env-2.db", "../money.db", "envs/../money.db", "/money.db", "C:/money.db", "ENVS/env-2.db"):
            with self.subTest(name), self.assertRaises(ApiError):
                check_databases({name: db})


if __name__ == "__main__":
    unittest.main()
