"""Portable model gallery data. Never open an uploaded database or a model file."""

from hashlib import sha256
import json
from pathlib import Path
import re

from . import gallery_store as store
from .lora_metadata import unique_words
from .model_catalog import extensions

FORMAT = "FunCode.ModelGallery"
VERSION = 2
MAX_BYTES = 16 * 1024 * 1024
LEGACY_SECTIONS = ("models", "favorites", "presets", "settings")
SECTIONS = (*LEGACY_SECTIONS, "curves")


def export_data(user):
    result = dict(format=FORMAT, version=VERSION, models=[], favorites=[], presets=[], settings=None, curves=[])
    with store._connection() as db:
        if db:
            rows = db.execute("""SELECT section, key, data FROM records WHERE
                (owner='' AND section IN ('model','settings')) OR
                (owner=? AND section IN ('favorite','preset','curve')) ORDER BY section, key""", (user,))
            for section, key, data in rows:
                if section == "model":
                    result["models"].append(dict(path=key, fields=json.loads(data)))
                elif section == "settings":
                    result["settings"] = json.loads(data)
                elif section == "favorite":
                    result["favorites"].append(key)
                else:
                    result[section + "s"].append(json.loads(data))
    # Keep static-only exports readable by older installations.
    if not result["curves"] and not any("curve" in row for p in result["presets"] for row in p["rows"]):
        result.pop("curves")
        result["version"] = 1
    encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_BYTES:
        raise ValueError("备份超过 16 MiB，请停机后备份完整数据库。")
    return encoded


def _model_path(path):
    if not isinstance(path, str):
        raise ValueError("备份中的模型路径无效。")
    kind, _, name = path.partition("/")
    key = store.model_key(kind, name)
    if Path(name).suffix.lower() not in extensions(kind):
        raise ValueError("备份中的模型扩展名无效。")
    return key


def _fields(key, fields):
    if not isinstance(fields, dict) or not (any(fields.values()) or "weight" in fields):
        raise ValueError("模型资料为空或格式错误。")
    values = {k: store.text(fields.get(k, ""), size) for k, size in
              (("alias", 150), ("base", 100), ("notes", 4096), ("cover", 32))}
    words = fields.get("triggers")
    if (not isinstance(words, list) or any(not isinstance(w, str) or "\0" in w for w in words)
            or len(",".join(words)) > 4096 or unique_words(words) != words
            or (words and not key.startswith("loras/"))):
        raise ValueError("备份中的触发词无效。")
    values["triggers"] = words
    if values["cover"]:
        if not re.fullmatch("[0-9a-f]{32}", values["cover"]) or type(fields.get("coverVideo")) is not bool:
            raise ValueError("备份中的封面信息无效。")
        values["coverVideo"] = fields["coverVideo"]
    if "weight" in fields and key.startswith("loras/"):
        values["weight"] = store._number(fields["weight"], -100, 100)
    if values != fields:
        raise ValueError("备份中的模型字段无效。")
    return values


def _records(data, user):
    if (not isinstance(data, dict) or data.get("format") != FORMAT
            or type(data.get("version")) is not int or data["version"] not in (1, VERSION)
            or data.keys() != {"format", "version", *(LEGACY_SECTIONS if data["version"] == 1 else SECTIONS)}
            or not isinstance(data.get("curves", []), list)
            or any(not isinstance(data[k], list) for k in ("models", "favorites", "presets"))):
        raise ValueError("请选择受支持的 FunCode 模型库 JSON 备份。")
    for item in data["models"]:
        if not isinstance(item, dict) or item.keys() != {"path", "fields"}:
            raise ValueError("模型记录格式错误。")
        key = _model_path(item["path"])
        yield ("", "model", key), _fields(key, item["fields"])
    for path in data["favorites"]:
        yield (user, "favorite", _model_path(path)), {}
    for item in data["presets"]:
        if not isinstance(item, dict):
            raise ValueError("预设记录格式错误。")
        key, value = store.preset_record(item)
        if item != value or (data["version"] == 1 and any("curve" in row for row in value["rows"])):
            raise ValueError("预设字段无效。")
        yield (user, "preset", key), value
    for item in data.get("curves", []):
        key, value = store.curve_record(item)
        if item != value:
            raise ValueError("曲线预设字段无效。")
        yield (user, "curve", key), value
    if data["settings"] is not None:
        store.validate_settings(data["settings"])
        yield ("", "settings", ""), data["settings"]


def restore(user, data, *, apply):
    records = {}
    for identity, value in _records(data.get("backup"), user):
        if identity in records:
            raise ValueError("备份中有重复记录，请检查文件。")
        records[identity] = value
    overwrite = data.get("overwrite", False)
    if type(overwrite) is not bool:
        raise ValueError("请选择有效的导入方式。")
    counts = {name: dict(added=0, changed=0, same=0) for name in SECTIONS}
    changes = []
    fingerprint = sha256()
    # Bind the confirmation to both the backup and the versions shown in the
    # preview. Ignore edits outside this import and changes to disposable caches.
    with store._connection(write=apply) as db:
        for identity, value in records.items():
            revision, current = store._record(db, *identity)
            fingerprint.update(json.dumps([identity, value, revision], sort_keys=True,
                                          ensure_ascii=False).encode("utf-8"))
            section = identity[1]
            state = "added" if not revision else "same" if current == value else "changed"
            counts[section if section == "settings" else section + "s"][state] += 1
            if state == "added" or (state == "changed" and overwrite):
                changes.append((identity, value, current))
        token = fingerprint.hexdigest()
        if not apply:
            return dict(counts=counts, token=token)
        if data.get("token") != token:
            raise store.Conflict("备份或本地资料已变化，请重新选择文件并核对。")
        triggers_changed = False
        for identity, value, current in changes:
            store._put(db, *identity, value)
            if identity[1] == "model" and current.get("triggers", []) != value["triggers"]:
                triggers_changed = True
        if triggers_changed:
            store._put(db, "", "triggers", "", {})
        revision, settings = store._record(db, "", "settings", "")
        return dict(imported=len(changes), revision=revision, settings={**store.DEFAULTS, **settings})
