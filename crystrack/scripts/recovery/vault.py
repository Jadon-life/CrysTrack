"""Release transport. No general URL, repository, delete or overwrite option."""
import http.client
import json
import re
from urllib.parse import urlsplit

from archive import CAP, receive, sha
from database import check

VAULT = "Jadon-life/CrysTrack-Recovery-Vault"
ASSET = "recovery.gpg"


class Vault:
    def __init__(self, token):
        check(token, "missing vault token")
        self.token = token
        self.private()

    def private(self):
        repo = self.request("GET", "")
        check(repo["full_name"] == VAULT and repo["private"] is True
              and repo["visibility"] == "private" and not repo["fork"]
              and not repo["archived"] and not repo["disabled"], "vault must be private")

    def request(self, method, suffix, data=None, upload=None, destination=None):
        host = "uploads.github.com" if upload else "api.github.com"
        headers = {"Authorization": "Bearer " + self.token, "User-Agent": "CrysTrack-recovery",
                   "Accept": "application/octet-stream" if destination else "application/vnd.github+json"}
        path = "/repos/" + VAULT + suffix
        conn = http.client.HTTPSConnection(host, timeout=300)
        try:
            if upload:
                headers.update({"Content-Length": str(upload.stat().st_size),
                                "Content-Type": "application/octet-stream"})
                with upload.open("rb") as file:
                    conn.request(method, path, body=file, headers=headers)
            else:
                if data:
                    headers["Content-Type"] = "application/json"
                conn.request(method, path, body=json.dumps(data) if data else None, headers=headers)
            response = conn.getresponse()
            if destination and response.status == 302:
                # Never forward the token to the signed download URL.
                url = urlsplit(response.getheader("Location"))
                check(url.scheme == "https" and url.netloc in (
                    "release-assets.githubusercontent.com", "objects.githubusercontent.com",
                    "github-releases.githubusercontent.com"), "unexpected asset redirect")
                conn.close()
                conn = http.client.HTTPSConnection(url.hostname, timeout=300)
                conn.request("GET", url.path + "?" + url.query)
                response = conn.getresponse()
            check(response.status in (200, 201), "vault request failed")
            if destination:
                receive(response, *destination)
            else:
                return json.load(response)
        finally:
            conn.close()

    def download(self, asset, file, digest):
        check(asset["state"] == "uploaded" and asset["name"] == ASSET
              and 0 < asset["size"] <= CAP and asset.get("digest") == "sha256:" + digest,
              "invalid release asset")
        self.request("GET", f"/releases/assets/{int(asset['id'])}", destination=(file, asset["size"]))
        check(sha(file) == digest, "download differs from pinned SHA-256")

    def publish(self, tag, file):
        check(file.name == ASSET and file.stat().st_size <= CAP, "asset size or name")
        digest = sha(file)
        self.private()
        release = self.request("POST", "/releases", {"tag_name": tag, "draft": True,
                                                     "name": tag, "generate_release_notes": False})
        path = f"/releases/{int(release['id'])}"
        asset = self.request("POST", path + "/assets?name=" + ASSET, upload=file)
        self.download(asset, file.with_name("readback.gpg"), digest)
        self.private()
        published = self.request("PATCH", path, {"draft": False, "make_latest": "false"})
        check(not published["draft"] and published["tag_name"] == tag, "publish incomplete")
        return digest

    def retrieve(self, tag, digest, file):
        check(re.fullmatch(r"recovery-[0-9]+-[0-9]+", tag) and re.fullmatch("[a-f0-9]{64}", digest),
              "invalid recovery identifier")
        release = self.request("GET", "/releases/tags/" + tag)
        check(not release["draft"] and release["tag_name"] == tag and len(release["assets"]) == 1,
              "release selection")
        self.download(release["assets"][0], file, digest)
