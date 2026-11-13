#!/usr/bin/env python3
"""Validate a signed web bundle and activate its two host manifests together."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HOSTS = ("otisuki.xyz", "music-direct.otisuki.xyz")
MAX_ARCHIVE = 16 * 1024 * 1024
MAX_FILE = 8 * 1024 * 1024
MAX_TOTAL = 32 * 1024 * 1024
NAME = r"[A-Za-z0-9][A-Za-z0-9._-]{0,90}"
WEB_ASSET = re.compile(rf"music\.html|{NAME}\.(?:js|css)|assets/{NAME}\.svg|vendor/qrcode\.(?:js|LICENSE\.txt)")
REQUIRED = {"music.html", "app.js", "styles.css", "android-safe-area.css", "vendor/qrcode.js"}


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(65_536), b""):
            result.update(block)
    return result.hexdigest()


def regular(path, limit):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        raise ValueError(f"Invalid release file {path.name}")
    return info.st_size


def decode(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError("Invalid signed manifest encoding")
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


def read_manifest(path, host, verification):
    regular(path, 16 * 1024)
    raw = path.read_bytes()
    envelope = json.loads(raw)
    payload = decode(envelope["payload"])
    sig = verification / "signature"
    sig.write_bytes(decode(envelope["signature"]))
    subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(verification / "public.pem"), "-signature", str(sig)],
                   input=payload, check=True, capture_output=True)
    value = json.loads(payload)
    fields = ("webRevision", "minAppVersionCode", "maxAppVersionCode", "size")
    if any(type(value.get(field)) is not int or not 1 <= value[field] <= 2_147_483_647 for field in fields):
        raise ValueError("Invalid Android web update revision, compatibility or size")
    sha = value.get("sha256")
    if (type(value.get("schema")) is not int or value["schema"] != 1 or value.get("siteHost") != host or value["size"] > MAX_ARCHIVE
            or value["minAppVersionCode"] > value["maxAppVersionCode"]
            or not re.fullmatch(r"[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}", str(value.get("versionName")))
            or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha)
            or value.get("archive") != f"Tongpin-Web-{value['webRevision']}-{sha[:16]}.zip"
            or not isinstance(value.get("notes"), str) or len(value["notes"].encode("utf-16-le")) > 1200):
        raise ValueError("Invalid signed Android web update manifest")
    return raw, value


def validate_archive(path, release):
    if regular(path, MAX_ARCHIVE) != release["size"] or digest(path) != release["sha256"]:
        raise ValueError("Android web archive differs from the signed manifest")
    with zipfile.ZipFile(path) as archive:
        files = archive.infolist()
        names = {entry.filename for entry in files}
        if (len(files) > 256 or len(names) != len(files) or not REQUIRED <= names
                or any(not WEB_ASSET.fullmatch(entry.filename) or entry.file_size > MAX_FILE
                       or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG) for entry in files)
                or sum(entry.file_size for entry in files) > MAX_TOTAL or archive.testzip() is not None):
            raise ValueError("Invalid Android web archive contents")


def publish(stage, root, compatibility_narrowing_reason=None):
    if compatibility_narrowing_reason is not None:
        if not isinstance(compatibility_narrowing_reason, str) or not compatibility_narrowing_reason.strip():
            raise ValueError("Compatibility narrowing requires a non-empty reason")
        compatibility_narrowing_reason = compatibility_narrowing_reason.strip()
    public_key = stage / "public-key.txt"
    regular(public_key, 4096)
    releases = root / "releases"
    releases.mkdir(parents=True, exist_ok=True)
    current = root / "current"
    with (root / ".publish.lock").open("a") as lock, tempfile.TemporaryDirectory(prefix=".web-verify-") as temporary:
        fcntl.flock(lock, fcntl.LOCK_EX)
        verification = Path(temporary)
        subprocess.run(["openssl", "pkey", "-pubin", "-inform", "DER", "-out", str(verification / "public.pem")],
                       input=base64.b64decode(public_key.read_text().strip(), validate=True), check=True, capture_output=True)
        manifests = {host: read_manifest(stage / host / "manifest.json", host, verification) for host in HOSTS}
        release = manifests[HOSTS[0]][1]
        if any({**value, "siteHost": release["siteHost"]} != release for _, value in manifests.values()):
            raise ValueError("Host manifests describe different web updates")
        source = stage / release["archive"]
        validate_archive(source, release)
        prior = current.resolve(strict=True) if current.is_symlink() else None
        if (prior and prior.parent != releases.resolve()) or (prior is None and current.exists()):
            raise ValueError("Invalid current Android web release path")
        previous = {}
        if prior:
            previous = {host: read_manifest(prior / host / "manifest.json", host, verification) for host in HOSTS}
            if all(previous[host][0] == manifests[host][0] for host in HOSTS):
                for host in HOSTS:
                    validate_archive(prior / host / release["archive"], release)
                return release
            if any(value["webRevision"] >= release["webRevision"] for _, value in previous.values()):
                raise ValueError("Android web revisions must increase")
            narrowed = {host: [value["minAppVersionCode"], value["maxAppVersionCode"]]
                        for host, (_, value) in previous.items()
                        if release["minAppVersionCode"] > value["minAppVersionCode"]
                        or release["maxAppVersionCode"] < value["maxAppVersionCode"]}
            if narrowed:
                if compatibility_narrowing_reason is None:
                    raise ValueError("Android web update narrows APK compatibility; validate the affected APKs "
                                     "or explicitly use --allow-compatibility-narrowing REASON")
                print(json.dumps({"warning": "Narrowing Android web update APK compatibility",
                                  "previousRanges": narrowed,
                                  "newRange": [release["minAppVersionCode"], release["maxAppVersionCode"]],
                                  "reason": compatibility_narrowing_reason}, ensure_ascii=False), file=sys.stderr)
        destination = releases / f"{release['webRevision']}-{release['sha256'][:16]}"
        if not destination.exists():
            with tempfile.TemporaryDirectory(prefix=".web-stage-", dir=releases) as temp:
                prepared = Path(temp) / "ready"
                prepared.mkdir(mode=0o755)
                for host, (raw, _) in manifests.items():
                    files = prepared / host
                    files.mkdir(mode=0o755)
                    if prior:
                        prior_release = previous[host][1]
                        old = prior / host / prior_release["archive"]
                        validate_archive(old, prior_release)
                        os.link(old, files / old.name)
                    shutil.copyfile(source, files / source.name)
                    validate_archive(files / source.name, release)
                    (files / "manifest.json").write_bytes(raw)
                prepared.rename(destination)
        for host, (raw, _) in manifests.items():
            if (destination / host / "manifest.json").read_bytes() != raw:
                raise ValueError("Existing Android web release has different manifests")
            validate_archive(destination / host / source.name, release)
        with tempfile.TemporaryDirectory(prefix=".web-activate-", dir=root) as temp:
            link = Path(temp) / "current"
            link.symlink_to(destination.relative_to(root))
            os.replace(link, current)
        return release


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--allow-compatibility-narrowing", metavar="REASON",
                        help="Explicitly allow dropping previously supported APK versions, with a reason")
    arguments = parser.parse_args()
    stage = arguments.stage.resolve(strict=True)
    if not stage.is_relative_to(Path("/root/listentogether-deploy")):
        parser.error("Use a private stage in /root/listentogether-deploy")
    os.umask(0o022)
    print(json.dumps(publish(stage, Path("/opt/listentogether/android-web-updates"),
                             arguments.allow_compatibility_narrowing), ensure_ascii=False))
