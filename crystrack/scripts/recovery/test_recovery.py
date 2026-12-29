"""Offline synthetic rehearsal, no production URLs contacted or secrets required."""
import io
import secrets
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from archive import crypt, export, get_object, receive, sha, verify
from database import PROJECT, canonical_definition, disposable, production
from vault import VAULT, Vault

TAG = "recovery-123-1"


class Rehearsal(unittest.TestCase):
    def test_round_trip(self):
        password = secrets.token_urlsafe(48)
        blobs = [b"\x00\xffabc", b""]

        def fetch(obj, file):
            file.write_bytes(blobs[obj["id"]-1])

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with disposable() as db:
                db.sql(Path(__file__).with_name("synthetic.sql").read_text())
                preflight = db.sql(Path(__file__).with_name("preflight.sql").read_text())
                self.assertIn("allocate_general_savings", preflight)
                self.assertIn("unknown_sizes", preflight)
                original = export(db, root, fetch, TAG)
                self.assertEqual(original["evidence"]["history"],
                                 {"supabase_migrations.schema_migrations": ["0050"]})
                self.assertIn(["goals", "5000.00", "250.00"], original["evidence"]["financial"])
                self.assertIn(["ledger", "saving", "saving", True, 1, "500.00"],
                              original["evidence"]["financial"])
                self.assertIn(["allocated", "250.00"], original["evidence"]["financial"])
                self.assertEqual(original["object_count"], 2)
            crypt(root, password)
            cipher = root / "recovery.gpg"
            digest = sha(cipher)
            self.assertNotIn(b"manifest.json", cipher.read_bytes())
            self.assertNotIn(b"one/a", cipher.read_bytes())
            restored = root / "restored"
            restored.mkdir()
            shutil.copyfile(cipher, restored / cipher.name)
            with self.assertRaisesRegex(RuntimeError, "ciphertext mismatch"):
                verify(restored, password, "0"*64, TAG)
            self.assertFalse((restored / "gnupg").exists())
            wrong = root / "wrong"
            wrong.mkdir()
            shutil.copyfile(cipher, wrong / cipher.name)
            with self.assertRaises(subprocess.CalledProcessError):
                verify(wrong, secrets.token_urlsafe(48), digest, TAG)
            self.assertEqual(verify(restored, password, digest, TAG), original)
            self.assertEqual([(restored / str(i)).read_bytes() for i in range(2)], blobs)

    def test_changed_storage_rejected(self):
        with tempfile.TemporaryDirectory() as tmp, disposable() as db:
            db.sql(Path(__file__).with_name("synthetic.sql").read_text())

            def drift(obj, file):
                file.write_bytes(bytes(obj["bytes"]))
                db.sql("UPDATE storage.objects SET name='changed' WHERE id=1;")

            with self.assertRaisesRegex(RuntimeError, "Storage changed"):
                export(db, Path(tmp), drift, TAG)
            self.assertFalse((Path(tmp) / "envelope.tar").exists())

    def test_network_guards(self):
        with self.assertRaises(RuntimeError):
            production("postgres://postgres:dummy@localhost:5432/postgres")
        with self.assertRaises(RuntimeError):
            production(f"postgres://postgres.{PROJECT}:dummy@aws-0-test.pooler.supabase.com:6543/postgres")
        with patch("vault.Vault.request", return_value={"full_name": VAULT, "private": False}):
            with self.assertRaisesRegex(RuntimeError, "private"):
                Vault("dummy")
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RuntimeError):
                receive(io.BytesIO(b"a"), Path(tmp) / "short", 2)
            with self.assertRaises(RuntimeError):
                get_object({}, Path(tmp) / "file", "https://example.invalid", "dummy")

    def test_storage_transport(self):
        with tempfile.TemporaryDirectory() as tmp, patch("archive.http.client.HTTPSConnection") as client:
            response = client.return_value.getresponse.return_value
            response.status = 200
            response.getheader.side_effect = [None, '"abc"']
            response.read.side_effect = [b"a", b""]
            obj = {"public": False, "name": "one/a + ₦.png", "bucket": "private", "etag": "abc", "bytes": 1}
            get_object(obj, Path(tmp) / "file", "https://" + PROJECT + ".supabase.co", "dummy")
            self.assertEqual(client.return_value.request.call_args.args,
                             ("GET", "/storage/v1/object/authenticated/private/one/a%20%2B%20%E2%82%A6.png"))

    def test_public_storage_uses_no_key(self):
        with tempfile.TemporaryDirectory() as tmp, patch("archive.http.client.HTTPSConnection") as client:
            response = client.return_value.getresponse.return_value
            response.status = 200
            response.getheader.return_value = None
            response.read.return_value = b""
            obj = {"public": True, "name": "a", "bucket": "open", "etag": None, "bytes": 0}
            get_object(obj, Path(tmp) / "file", "https://" + PROJECT + ".supabase.co", None)
            call = client.return_value.request.call_args
            self.assertEqual(call.args, ("GET", "/storage/v1/object/public/open/a"))
            self.assertFalse({"apikey", "Authorization"} & call.kwargs["headers"].keys())

    def test_release_transport(self):
        # Exercise draft -> upload -> readback -> publish without a real vault.
        with tempfile.TemporaryDirectory() as tmp, patch("vault.http.client.HTTPSConnection") as client:
            response = client.return_value.getresponse.return_value
            file = Path(tmp) / "recovery.gpg"
            file.write_bytes(b"synthetic ciphertext")
            repo = dict(full_name=VAULT, private=True, visibility="private", fork=False,
                        archived=False, disabled=False)
            asset = dict(state="uploaded", name=file.name, digest="sha256:" + sha(file),
                         size=file.stat().st_size, id=22)
            response.status = 200
            response.read.side_effect = [file.read_bytes(), b""]
            with patch("vault.json.load", side_effect=[repo, repo, {"id": 11}, asset, repo,
                                                       {"draft": False, "tag_name": TAG}]):
                vault = Vault("dummy")
                self.assertEqual(vault.publish(TAG, file), sha(file))
            self.assertEqual([c.args[0] for c in client.return_value.request.call_args_list],
                             ["GET", "GET", "POST", "POST", "GET", "GET", "PATCH"])
            with self.assertRaisesRegex(RuntimeError, "invalid release asset"):
                vault.download(asset, file, "0"*64)
            with self.assertRaisesRegex(RuntimeError, "invalid recovery identifier"):
                vault.retrieve("../untrusted", sha(file), file)

    def test_preserves_check_values(self):
        cast = "(ARRAY['a'::character varying, 'b'::character varying])::text[]"
        self.assertEqual(canonical_definition(cast),
                         "ARRAY[('a'::character varying)::text, ('b'::character varying)::text]")
        self.assertNotEqual(canonical_definition(cast), canonical_definition(cast.replace("'b'", "'c'")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
