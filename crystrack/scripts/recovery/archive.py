"""Package one unmodified database snapshot and the corresponding object bytes."""
import datetime
import hashlib
import http.client
import json
import subprocess
import tarfile
from urllib.parse import quote

from database import PROJECT, SAFE_ENV, check, dump, evidence, inspect, objects, restore

CAP = 1800 * 1024 * 1024
BLOCK = 1024 * 1024


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def receive(stream, path, length):
    check(0 <= length <= CAP, "invalid content length")
    with path.open("xb") as output:
        while chunk := stream.read(BLOCK):
            length -= len(chunk)
            check(length >= 0, "oversize download")
            output.write(chunk)
    check(length == 0, "short download")


def get_object(obj, path, url, key):
    host = PROJECT + ".supabase.co"
    check(url.rstrip("/") == "https://" + host and (obj["public"] or key), "Storage configuration")
    parts = [obj["bucket"], *obj["name"].split("/")]
    check(all(p not in ("", ".", "..") for p in parts), "unsupported Storage key")
    access = "public" if obj["public"] else "authenticated"
    route = f"/storage/v1/object/{access}/" + "/".join(quote(p, safe="") for p in parts)
    headers = {"Accept-Encoding": "identity", "Cache-Control": "no-cache"}
    if not obj["public"]:
        headers["apikey"] = key
        if not key.startswith("sb_secret_"):
            headers["Authorization"] = "Bearer " + key
    conn = http.client.HTTPSConnection(host, timeout=120)
    try:
        conn.request("GET", route, headers=headers)
        response = conn.getresponse()
        check(response.status == 200 and not response.getheader("Content-Encoding"),
              "Storage export failed")
        if obj["etag"]:
            check(response.getheader("ETag", "").strip('"') == obj["etag"].strip('"'),
                  "Storage version mismatch")
        receive(response, path, obj["bytes"])
    finally:
        conn.close()


def export(db, root, fetch, tag):
    with db.cutoff():
        info = inspect(db)
        records = objects(db)
        report = evidence(db, info["included"])
        dump(db, root / "database.dump", info)
        timestamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with tarfile.open(root / "payload.tar", "x") as tar:
        tar.add(root / "database.dump", "database.dump")
        hashes = []
        for index, obj in enumerate(records):
            target = root / str(index)
            fetch(obj, target)
            check(target.stat().st_size == obj["bytes"], "Storage length mismatch")
            hashes.append(sha(target))
            tar.add(target, str(index))
            target.unlink()
            check(tar.offset < CAP, "archive exceeds single asset limit")
    # Storage is not transactional with PostgreSQL. Require a separately approved
    # write pause AND reject any observed metadata drift while fetching bytes.
    check(objects(db) == records, "Storage changed during export")
    manifest = {"format": 1, "tag": tag, "project": PROJECT, "exported_utc": timestamp,
                "database": info, "evidence": report, "object_count": len(records),
                "objects": records, "object_sha256": hashes, "dump_sha256": sha(root / "database.dump"),
                "archive_sha256": sha(root / "payload.tar")}
    (root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=True))
    with tarfile.open(root / "envelope.tar", "x") as tar:
        for name in ("manifest.json", "payload.tar"):
            tar.add(root / name, name)
    check((root / "envelope.tar").stat().st_size <= CAP, "archive too large")
    return manifest


def validate_password(password):
    check(40 <= len(password) <= 128 and password.isascii() and password.isprintable()
          and password.strip() == password, "invalid recovery credential format")


def crypt(root, password, decrypt=False):
    validate_password(password)
    home = root / "gnupg"
    home.mkdir(mode=0o700, exist_ok=True)
    args = ["gpg", "--no-options", "--homedir", str(home), "--batch", "--no-tty",
            "--pinentry-mode", "loopback", "--no-symkey-cache", "--passphrase-fd", "0"]
    if decrypt:
        args += ["--max-output", str(CAP), "--output", str(root / "envelope.tar"),
                 "--decrypt", str(root / "recovery.gpg")]
    else:
        args += ["--cipher-algo", "AES256", "--s2k-mode", "3", "--s2k-digest-algo", "SHA512",
                 "--s2k-count", "65011712", "--compress-algo", "none", "--force-mdc",
                 "--output", str(root / "recovery.gpg"), "--symmetric", str(root / "envelope.tar")]
    subprocess.run(args, input=(password+"\n").encode(), env=SAFE_ENV, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def unpack(root, archive, entries):
    # Never extract archive paths, symlinks or device files.
    total = 0
    with tarfile.open(root / archive, "r:") as tar:
        for name in entries:
            item = tar.next()
            check(item and item.isfile() and item.name == name, "unexpected archive entry")
            total += item.size
            check(total <= CAP, "archive size limit")
            with tar.extractfile(item) as source:
                receive(source, root / name, item.size)
        check(tar.next() is None, "extra archive entries")


def verify(root, password, digest, tag):
    check(sha(root / "recovery.gpg") == digest, "ciphertext mismatch")
    crypt(root, password, decrypt=True)
    unpack(root, "envelope.tar", ["manifest.json", "payload.tar"])
    manifest = json.loads((root / "manifest.json").read_bytes())
    records = manifest["objects"]
    check(manifest["format"] == 1 and manifest["tag"] == tag and manifest["project"] == PROJECT
          and manifest["object_count"] == len(records) == len(manifest["object_sha256"])
          and sha(root / "payload.tar") == manifest["archive_sha256"], "manifest mismatch")
    unpack(root, "payload.tar", ["database.dump", *map(str, range(len(records)))])
    check(sha(root / "database.dump") == manifest["dump_sha256"], "dump mismatch")
    for index, obj in enumerate(records):
        file = root / str(index)
        check(file.stat().st_size == obj["bytes"] and sha(file) == manifest["object_sha256"][index],
              "recovered object mismatch")
    restored = restore(root / "database.dump", manifest["database"], manifest["evidence"])
    check(records == restored, "recovered object mapping mismatch")
    return manifest
