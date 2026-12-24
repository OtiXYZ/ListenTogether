#!/usr/bin/env python3
"""Activate a verified Android release without restarting the listening room."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

HASH = re.compile(r"[0-9a-f]{64}")
APK = re.compile(r"Tongpin-Android-[1-9][0-9]*-[0-9a-f]{16}\.apk")
MANIFEST = "android-update.json"
LATEST = "Tongpin-Android-latest.apk"
MAX_APK = 64 * 1024 * 1024


def digest(path):
    with path.open("rb") as handle:
        result = hashlib.sha256()
        for block in iter(lambda: handle.read(65_536), b""):
            result.update(block)
        return result.hexdigest()


def verified_apk(path, manifest):
    return (path.is_file() and not path.is_symlink() and path.stat().st_size == manifest["size"]
            and digest(path) == manifest["sha256"])


def publish(stage, root, previous_apk, manifest_sha256, previous_sha256):
    manifest_path = stage / MANIFEST
    if manifest_path.is_symlink() or not manifest_path.is_file() or manifest_path.stat().st_size > 16_384:
        raise ValueError("Missing or oversized Android update manifest")
    raw = manifest_path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != manifest_sha256 or not HASH.fullmatch(previous_sha256):
        raise ValueError("Update receipt checksum does not match")
    manifest = json.loads(raw)
    code, size = manifest.get("versionCode"), manifest.get("size")
    sha, filename = manifest.get("sha256"), manifest.get("apk")
    min_sdk = manifest.get("minSdk")
    if (type(manifest.get("schema")) is not int or manifest["schema"] != 1
            or manifest.get("packageName") != "xyz.otisuki.tongpin"
            or manifest.get("siteHost") != "music-direct.otisuki.xyz"
            or type(code) is not int or not 1 <= code <= 2_147_483_647
            or type(size) is not int or not 1 <= size <= MAX_APK
            or type(min_sdk) is not int or not 28 <= min_sdk <= 1000
            or not re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,5}){2,3}", str(manifest.get("versionName")))
            or not isinstance(manifest.get("notes"), str) or len(manifest["notes"].encode("utf-16-le")) > 1200
            or not isinstance(sha, str) or not HASH.fullmatch(sha)
            or filename != f"Tongpin-Android-{code}-{sha[:16]}.apk"):
        raise ValueError("Invalid Android update manifest")
    source = stage / filename
    if not verified_apk(source, manifest):
        raise ValueError("APK bytes differ from the verified release")

    releases = root / "releases"
    releases.mkdir(parents=True, exist_ok=True, mode=0o755)
    current = root / "current"
    destination = releases / f"{code}-{sha[:16]}"
    with (root / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        prior = current.resolve(strict=True) if current.is_symlink() else None
        if prior is not None:
            if prior.parent != releases.resolve():
                raise ValueError("Unexpected Android update directory")
            prior_manifest = (prior / MANIFEST).read_bytes()
            if prior_manifest == raw and verified_apk(prior / filename, manifest) and verified_apk(prior / LATEST, manifest):
                return {"versionCode": code, "versionName": manifest["versionName"], "sha256": sha, "active": str(prior), "alreadyActive": True}
            if code <= json.loads(prior_manifest)["versionCode"]:
                raise ValueError("Refusing to downgrade the Android update feed")
            previous_apk = prior / LATEST
        elif current.exists():
            raise ValueError("Android update current path must be a symlink")
        if digest(previous_apk) != previous_sha256:
            raise ValueError("Published APK changed since preparation")

        if destination.exists():
            if ((destination / MANIFEST).read_bytes() != raw
                    or not verified_apk(destination / filename, manifest)
                    or not verified_apk(destination / LATEST, manifest)):
                raise ValueError("Existing staged release differs from the verified update")
        else:
            with tempfile.TemporaryDirectory(prefix=".prepare-", dir=releases) as temporary:
                ready = Path(temporary) / "release"
                ready.mkdir(mode=0o755)
                if prior is not None:
                    for old_apk in prior.iterdir():
                        if APK.fullmatch(old_apk.name) and old_apk.is_file() and not old_apk.is_symlink():
                            os.link(old_apk, ready / old_apk.name)
                shutil.copyfile(source, ready / filename)
                if not verified_apk(ready / filename, manifest):
                    raise ValueError("APK changed during publication")
                (ready / filename).chmod(0o644)
                os.link(ready / filename, ready / LATEST)
                (ready / MANIFEST).write_bytes(raw)
                (ready / MANIFEST).chmod(0o644)
                ready.rename(destination)
        with tempfile.TemporaryDirectory(prefix=".activate-", dir=root) as temporary:
            link = Path(temporary) / "current"
            link.symlink_to(destination.relative_to(root))
            os.replace(link, current)
        return {"versionCode": code, "versionName": manifest["versionName"], "sha256": sha, "active": str(destination)}


def private_stage(path):
    root = Path(os.environ.get("TONGPIN_STAGE_ROOT", "/root/release-staging"))
    if Path("/root") not in root.parents or root.resolve(strict=True) != root:
        raise ValueError("TONGPIN_STAGE_ROOT must be a real subdirectory of /root")
    directory = Path(path).resolve(strict=True)
    if root not in directory.parents or not directory.is_dir():
        raise ValueError("Use a private stage below TONGPIN_STAGE_ROOT")
    return directory


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--previous-sha256", required=True)
    args = parser.parse_args()
    stage = private_stage(args.stage)
    os.umask(0o022)
    result = publish(stage, Path("/opt/listentogether/android-updates"),
                     Path("/opt/listentogether/current/public/downloads") / LATEST,
                     args.manifest_sha256, args.previous_sha256)
    print(json.dumps(result))
