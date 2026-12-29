"""Manual dispatch entry point. Diagnostics are allowlisted because run logs are public."""
import os
import re
import shutil
import signal
import sys
import tempfile
from pathlib import Path

from archive import crypt, export, get_object, validate_password, verify
from database import check, production
from vault import Vault

stage = "dispatch restrictions"


def report(message):
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
        print(message, file=output)


def interrupted(*_):
    raise RuntimeError("interrupted")


def main():
    global stage
    env = os.environ
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    check(env["GITHUB_REPOSITORY"] == "Jadon-life/CrysTrack"
          and env["GITHUB_ACTOR"] == env["GITHUB_TRIGGERING_ACTOR"] == "Jadon-life"
          and env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and env["GITHUB_REF"] == "refs/heads/main"
          and env.get("RUNNER_DEBUG") != "1" and env["GITHUB_RUN_ATTEMPT"] == "1",
          "invalid dispatch")
    check(shutil.disk_usage("/tmp").free >= 9 * 1024**3, "runner disk capacity")
    with tempfile.TemporaryDirectory(dir="/tmp") as work:
        root = Path(work)
        stage = "private vault access"
        vault = Vault(env["VAULT_TOKEN"])
        stage = "credential format"
        password = env["BACKUP_ENCRYPTION_PASSPHRASE"]
        validate_password(password)
        if sys.argv[1:] == ["backup"]:
            check(env["CONFIRMATION"] == "BACKUP CRYSTRACK PRODUCTION"
                  and env["APPROVED"] == "true", "missing approvals")
            tag = f"recovery-{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}"
            check(re.fullmatch(r"recovery-[0-9]+-1", tag), "invalid run id")
            stage = "read-only PG17 cutoff, schema, counts or private Storage export"
            db = production(env["SUPABASE_DB_URL"])
            data = export(db, root, lambda obj, target: get_object(
                obj, target, env["SUPABASE_URL"], env.get("SUPABASE_SERVICE_ROLE_KEY")), tag)
            stage = "OpenPGP encryption"
            crypt(root, password)
            stage = "private release creation and SHA-256 readback"
            digest = vault.publish(tag, root / "recovery.gpg")
            report(f"### Encrypted upload and readback passed\n\nTag `{tag}`\n\n"
                   f"Ciphertext SHA-256 `{digest}`\n\nSave both independently. Restore still required.")
        elif sys.argv[1:] == ["verify"]:
            tag, digest = env["RECOVERY_TAG"], env["PINNED_SHA256"]
            stage = "selected private asset and pinned ciphertext checksum"
            vault.retrieve(tag, digest, root / "recovery.gpg")
            stage = "decryption, inner hashes, PG17 restore, comparison or disposal"
            data = verify(root, password, digest, tag)
            report(f"### PASS — isolated recovery of `{tag}`\n\n"
                   "- Pinned SHA-256, decryption, payload and dump checksums passed.\n"
                   "- Restored tables, Auth rows, tasks, assignments, goals, sequence values and "
                   "recorded migration rows match the source snapshot.\n"
                   "- Column, relation, index, constraint, policy, function and trigger checks passed.\n"
                   "- Ledger totals, savings targets, allocations and exact stored currency evidence match.\n"
                   "- Storage metadata, object mapping, lengths and SHA-256 passed.\n"
                   "- Disposable PostgreSQL 17 instance removed. No live service or delivery test.")
        else:
            raise RuntimeError("invalid mode")
        if "supabase_migrations.schema_migrations" not in data["evidence"]["history"]:
            report("\n**Review required.** No Supabase application migration ledger. "
                   "Reconcile the manual 0050 rollout record separately before release.")


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        # Never log an exception, SQL, path, URL, response body or child-process output.
        report(f"### FAILED at {stage}\n\nDo not release. Keep previous recovery points.")
        sys.exit(1)
