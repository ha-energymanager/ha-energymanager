from datetime import datetime, timezone
import re
import hashlib
import json
from urllib.parse import urlsplit

from packaging.specifiers import SpecifierSet
from packaging.version import Version

SEVERITIES = ("critical", "warning", "info", "success")
TARGETS = {"all", "em_version", "prerelease_version", "branch", "inverter_brand", "retailer", "integration", "integration_version"}
PRERELEASE_BRANCHES = ("test", "development")


def parse_prerelease(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d+\.\d+\.\d+(?:a|b|rc)\d+", value):
        return None
    try:
        return str(Version(value))
    except ValueError:
        return None


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("Invalid timestamp")
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Timestamp requires timezone")
    return result


def validate(payload):
    if not isinstance(payload, dict) or type(payload.get("schema_version")) is not int or payload["schema_version"] != 1:
        raise ValueError("Unsupported schema")
    alerts = payload.get("alerts")
    if not isinstance(alerts, list) or len(alerts) > 30:
        raise ValueError("Invalid alerts list")
    result = []
    seen = set()
    for item in alerts:
        if not isinstance(item, dict):
            raise ValueError("Invalid alert")
        aid = item.get("id")
        if not isinstance(aid, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", aid) or aid in seen:
            raise ValueError("Invalid or duplicate alert ID")
        seen.add(aid)
        if type(item.get("active")) is not bool or item.get("severity") not in SEVERITIES:
            raise ValueError("Invalid alert status")
        clean = {key: item[key] for key in ("id", "active", "severity")}
        for key, limit in (("title", 200), ("message", 4000), ("action_label", 100), ("action_url", 1000)):
            value = item.get(key, "")
            if not isinstance(value, str) or len(value) > limit or (key in ("title", "message") and not value.strip()):
                raise ValueError("Invalid " + key)
            clean[key] = value
        if clean["action_url"]:
            url = urlsplit(clean["action_url"])
            if url.scheme != "https" or not url.hostname or url.username or url.password:
                raise ValueError("Only HTTPS links allowed")
        for key in ("published_at", "updated_at", "expires_at"):
            value = item.get(key)
            if value is not None:
                timestamp(value)
            clean[key] = value
        if "acknowledgeable" in item:
            if type(item["acknowledgeable"]) is not bool:
                raise ValueError("Invalid acknowledgeable")
            clean["acknowledgeable"] = item["acknowledgeable"]
        for key in ("repeat_hours", "snooze_hours"):
            if key in item:
                hours = item[key]
                if type(hours) is not int or not 1 <= hours <= 8760:
                    raise ValueError("Invalid " + key)
                clean[key] = hours
        targets = item.get("targets", {"all": True})
        if not isinstance(targets, dict) or not targets or set(targets) - TARGETS:
            raise ValueError("Invalid targets")
        if "all" in targets and (targets["all"] is not True or len(targets) != 1):
            raise ValueError("all must be true and exclusive")
        for key, value in targets.items():
            if key == "all":
                continue
            if key in ("em_version", "prerelease_version", "integration_version"):
                if not isinstance(value, str) or not value or len(value) > 200:
                    raise ValueError("Invalid version range")
                SpecifierSet(value)
            elif not isinstance(value, list) or not value or len(value) > 50 or any(not isinstance(v, str) or not v.strip() or len(v) > 100 for v in value):
                raise ValueError("Invalid target list")
        if "integration_version" in targets and ("integration" not in targets or len(targets["integration"]) != 1):
            raise ValueError("Integration version requires exactly one integration")
        clean["targets"] = targets
        result.append(clean)
    return result


def matches(item, site, now=None):
    now = now or datetime.now(timezone.utc)
    if not item["active"] or (item["expires_at"] and timestamp(item["expires_at"]) <= now):
        return False
    targets = item["targets"]
    if targets.get("all"):
        return True
    for key, value in targets.items():
        if key in ("em_version", "prerelease_version", "integration_version"):
            if key == "prerelease_version":
                if site.get("branch") not in PRERELEASE_BRANCHES:
                    return False
                actual = parse_prerelease(site.get(key))
            elif key == "em_version":
                actual = site.get(key)
            else:
                actual = site.get("integrations", {}).get(targets["integration"][0].casefold())
            try:
                if not actual or not SpecifierSet(value).contains(Version(actual), prereleases=True):
                    return False
            except ValueError:
                return False
        elif key == "integration":
            if not any(v.casefold() in site.get("integrations", {}) for v in value):
                return False
        elif str(site.get(key, "")).casefold() not in [v.casefold() for v in value]:
            return False
    return True


def alert_revision(item):
    content = [item[key] for key in ("severity", "title", "message", "action_label", "action_url")]
    return hashlib.sha256(json.dumps(content).encode("utf-8")).hexdigest()


def suppression_applies(item, record, now):
    if not isinstance(record, dict) or not item["active"] or record.get("revision") != alert_revision(item):
        return False
    if item["expires_at"] and timestamp(item["expires_at"]).timestamp() <= now:
        return False
    if record.get("mode") == "acknowledge":
        return item.get("acknowledgeable") is True
    if record.get("mode") == "snooze":
        hours = item.get("snooze_hours")
        until = record.get("until")
        return hours is not None and record.get("hours") == hours and type(until) in (int, float) and now < until <= now + hours * 3600
    return False
