"""
Assurance opinions: assurance/<product_slug>/<name>.json, format charter-assurance/0
(Delegation Charter Specification v0.1.3, "Assurance opinions").

An opinion is an independent assurer's signed statement about one charter
version. The registry checks it and shows it; it never issues one. The spec
bars the registry operator, the platform vendor, the owner, the approvers and
anyone paid to write the charter from signing opinions, so Almma.AI cannot
sign an opinion published here.

What the registry can check by machine: the schema, the assurer's Ed25519
signature, that the opinion names this entry's current charter (ID, version and
SHA-256), and that the assurer's URL is not the registry operator's or the
product's own site. What it cannot check: who the assurer really is, or their
accreditations. Those are shown as the assurer claims them, and the page says so.

Files in a pull request are data only: symlinks refused, size-capped, JSON only.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

from .entry import MAX_BYTES, EntryError, read_bytes

FORMAT = "charter-assurance/0"
NAME = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,62})\.json$")
SCHEMA_PATH = Path(__file__).parent / "schemas" / "charter-assurance-0.schema.json"
# The registry operator may never be an assurer for opinions published here.
OPERATOR_HOSTS = ("almma.ai",)


def _canonical(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _host(url) -> str:
    try:
        return (urlparse(str(url)).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


def _same_site(a: str, b: str) -> bool:
    """True when one host is the other or a subdomain of it."""
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


def load_opinion(path: Path) -> dict:
    raw = read_bytes(path)
    try:
        op = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as e:
        raise EntryError(f"{path.name} is not valid JSON: {e}")
    if not isinstance(op, dict):
        raise EntryError(f"{path.name} must hold an object")
    return op


def signature_ok(op: dict) -> bool:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    try:
        pub = Ed25519PublicKey.from_public_bytes(base64.b64decode(op["assurer"]["public_key"].split(":", 1)[1]))
        pub.verify(base64.b64decode(op["signature"].split(":", 1)[1]),
                   _canonical({k: v for k, v in op.items() if k != "signature"}))
        return True
    except (InvalidSignature, KeyError, IndexError, ValueError, TypeError):
        return False


def check_opinion(op: dict, entry, charter_raw: bytes) -> list[str]:
    """Problems that keep an opinion out of the registry. Empty when it may be published."""
    from jsonschema import Draft202012Validator, FormatChecker
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    errs = [f"{'/'.join(map(str, e.absolute_path)) or '(top)'}: {e.message}"
            for e in Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(op)]
    if errs:
        return errs
    if not signature_ok(op):
        errs.append("the signature does not verify against assurer.public_key")
    ch = op["charter"]
    if ch["id"] != entry.charter.get("id") or ch["version"] != entry.charter.get("version"):
        errs.append(f"the opinion names {ch['id']} v{ch['version']}, but this entry's charter is "
                    f"{entry.charter.get('id')} v{entry.charter.get('version')}")
    if ch["hash"] != "sha256:" + hashlib.sha256(charter_raw).hexdigest():
        errs.append("the opinion's charter hash does not match this entry's charter.json")
    fp = op.get("fingerprint")
    if fp and fp != (entry.charter.get("binding") or {}).get("fingerprint"):
        errs.append("the opinion covers a fingerprint the charter does not carry")
    host = _host(op["assurer"]["url"])
    if any(_same_site(host, h) for h in OPERATOR_HOSTS):
        errs.append("the registry operator cannot be the assurer for opinions published in this registry")
    if _same_site(host, _host(entry.product.get("website"))):
        errs.append("the assurer's URL is the product's own site; an assurer must be independent of the owner")
    if op["valid_until"] < op["issued_at"]:
        errs.append("valid_until is before issued_at")
    return errs


def standing(op: dict, current_hash: str, today: str | None = None) -> str:
    """'current', or the reason it lapsed (spec: a new version or the end date ends an opinion)."""
    today = today or date.today().isoformat()
    if op.get("charter", {}).get("hash") != current_hash:
        return "lapsed: the charter has changed since"
    if str(op.get("valid_until", "")) < today:
        return f"lapsed: expired {op.get('valid_until')}"
    return "current"


def opinions_for(repo: Path, slug: str) -> list[tuple[str, dict]]:
    """(file name, opinion) for every readable opinion file on this branch, by name."""
    d = repo / "assurance" / slug
    if not d.is_dir() or d.is_symlink():
        return []
    out = []
    for p in sorted(d.glob("*.json")):
        try:
            out.append((p.name, load_opinion(p)))
        except EntryError:
            continue
    return out


__all__ = ["FORMAT", "NAME", "MAX_BYTES", "check_opinion", "load_opinion", "opinions_for", "signature_ok", "standing"]
