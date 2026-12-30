"""Offline smoke tests of the exact Python helper bundled into the plugin."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

# Vitest passes the same script that Cockpit sends to python3 -c.
helper = {"__name__": "tls_installer"}
exec(compile(sys.stdin.read(), "tls_installer", "exec"), helper)
install = helper["install"]
RollbackError = helper["RollbackError"]


class TestInstall(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.work.cleanup)
        cls.pairs = []
        for name in ("one", "two"):
            cert = Path(cls.work.name) / f"{name}.crt"
            key = cert.with_suffix(".key")
            subprocess.run([
                "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                "-subj", f"/CN={name}", "-keyout", key, "-out", cert,
            ], check=True, stderr=subprocess.PIPE)
            cls.pairs.append({"cert": cert.read_text(), "key": key.read_text()})

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.directory = Path(work.name) / "gateway" / "tls"
        self.first, self.second = self.pairs

    def upload(self, files):
        install(files, self.directory, os.getgid())

    def contents(self):
        return {path.name: path.read_text() for path in self.directory.iterdir()}

    def test_pair_and_ca_bundle(self):
        self.upload(self.first)
        self.upload({"key": self.first["key"]})
        bundle = self.first["cert"] + self.second["cert"]
        self.upload({"ca": bundle})
        self.assertEqual(self.contents(), {
            "client.crt": self.first["cert"], "client.key": self.first["key"], "ca.crt": bundle,
        })
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o750)
        for path in self.directory.iterdir():
            self.assertEqual(path.stat().st_mode & 0o777, 0o640)

    def test_key_without_certificate(self):
        with self.assertRaisesRegex(ValueError, "matching client certificate"):
            self.upload({"key": self.first["key"]})
        self.assertEqual(self.contents(), {})

    def test_certificate_without_key(self):
        with self.assertRaisesRegex(ValueError, "matching client certificate"):
            self.upload({"cert": self.first["cert"]})
        self.assertEqual(self.contents(), {})

    def test_rejects_unsafe_directory_and_symlink(self):
        self.upload(self.first)
        self.directory.chmod(0o777)
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            self.upload(self.second)
        self.directory.chmod(0o750)
        target = self.directory / "client.key"
        (self.directory / "ca.crt").symlink_to(target)
        with self.assertRaisesRegex(ValueError, "regular file"):
            self.upload({"ca": self.first["cert"]})
        self.assertEqual(target.read_text(), self.first["key"])

    def test_encrypted_key_verifies_password_before_installing(self):
        encrypted = subprocess.run([
            "openssl", "pkey", "-aes256", "-passout", "pass:offline-test",
        ], text=True, input=self.first["key"], capture_output=True, check=True).stdout
        files = {**self.first, "key": encrypted}
        with self.assertRaisesRegex(ValueError, "password"):
            self.upload({**files, "password": "incorrect"})
        self.assertEqual(self.contents(), {})
        self.upload({**files, "password": "offline-test"})
        self.assertEqual(self.contents()["client.key"], encrypted)

    def test_rejects_mismatches_and_invalid_der_before_replacement(self):
        self.upload(self.first)
        before = self.contents()
        invalid = "-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n"
        for files in ({"cert": self.second["cert"]}, {"key": self.second["key"]},
                      {"cert": self.first["cert"], "key": self.second["key"]},
                      {**self.second, "ca": self.first["cert"] + invalid}):
            with self.subTest(fields=files.keys()), self.assertRaises(ValueError):
                self.upload(files)
            self.assertEqual(self.contents(), before)

    def test_second_rename_failure_restores_previous_pair(self):
        self.upload(self.first)
        before = self.contents()
        rename = Path.replace

        def fail_key(path, target):
            if path.name == "client.key":
                raise OSError("simulated write failure")
            return rename(path, target)

        with patch.object(Path, "replace", fail_key), self.assertRaisesRegex(OSError, "write failure"):
            self.upload(self.second)
        self.assertEqual(self.contents(), before)

    def test_third_rename_failure_removes_new_pair_and_keeps_ca(self):
        self.upload({"ca": self.first["cert"]})
        before = self.contents()
        rename = Path.replace

        def fail_ca(path, target):
            self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(path.stat().st_mode & 0o777, 0o640)
            if path.name == "ca.crt":
                raise OSError("CA failure")
            return rename(path, target)

        with patch.object(Path, "replace", fail_ca), self.assertRaisesRegex(OSError, "CA failure"):
            self.upload({**self.second, "ca": self.second["cert"]})
        self.assertEqual(self.contents(), before)

    def test_failed_restore_keeps_backup_and_continues_rollback(self):
        self.upload(self.first)
        rename = Path.replace

        def fail_twice(path, target):
            if path.name in ("ca.crt", "client.key.bak"):
                raise OSError("filesystem error")
            return rename(path, target)

        with patch.object(Path, "replace", fail_twice), self.assertRaisesRegex(RollbackError, "client.key"):
            self.upload({**self.second, "ca": self.second["cert"]})
        self.assertEqual((self.directory / "client.crt").read_text(), self.first["cert"])
        backup, = self.directory.glob("*/client.key.bak")
        self.assertEqual(backup.read_text(), self.first["key"])
        self.assertEqual(backup.parent.stat().st_mode & 0o777, 0o700)

    def test_ancestor_policy(self):
        check = helper["check_ancestors"]
        for path in ("relative/path", "/etc", "/etc/service/../tls", "/tmp/service/tls"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                check(Path(path))

    def test_refuses_symlinked_installed_peer(self):
        self.upload(self.first)
        key = self.directory / "client.key"
        key.rename(self.directory / "other.key")
        key.symlink_to("other.key")
        with self.assertRaisesRegex(ValueError, "symbolic"):
            self.upload({"cert": self.first["cert"]})


if __name__ == "__main__":
    unittest.main(verbosity=2)
