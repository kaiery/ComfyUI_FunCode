"""Local gallery records. Only this database is writable, never a model or sidecar."""

from contextlib import closing, contextmanager
import json
import math
from pathlib import Path
import sqlite3
from uuid import uuid4

import folder_paths

from .model_catalog import extensions, linked, path_key, relative_name
from .lora_curve import validate_curve, validate_points

DEFAULTS = {
    "weight": 1, "step": 0.5, "shiftStep": 0.1, "ctrlStep": 0.01, "wheelStep": 0.05,
    "delay": 300, "playback": "hover", "triggerSource": "auto", "rememberBase": False,
    "nameMode": "file", "useRecommendation": False,
}


class Conflict(Exception):
    """The record has changed since the editor opened."""


def _location():
    # Respect --user-directory and --base-directory, including portable installs.
    system = getattr(folder_paths, "get_system_user_directory", None)
    directory = Path(system("funcode")) if system else Path(folder_paths.get_user_directory()) / "__funcode"
    database = directory / "model_gallery.sqlite3"
    for path in (directory, database):
        try:
            if linked(path.lstat()):
                raise OSError("不使用链接存储模型库数据。")
        except FileNotFoundError:
            pass
    return database


@contextmanager
def _connection(write=False):
    path = _location()
    if not write and not path.exists():
        yield None
        return
    if write:
        path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=3)) as db, db:
        if write:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS records (
                owner TEXT, section TEXT, key TEXT, revision TEXT, data TEXT NOT NULL,
                PRIMARY KEY(owner, section, key))""")
        else:
            db.execute("BEGIN")
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'").fetchone():
                yield None
                return
        yield db


def _record(db, owner, section, key):
    row = db and db.execute("SELECT revision, data FROM records WHERE owner=? AND section=? AND key=?",
                            (owner, section, key)).fetchone()
    return (row[0], json.loads(row[1])) if row else ("", {})


def _put(db, owner, section, key, value):
    if value is None:
        db.execute("DELETE FROM records WHERE owner=? AND section=? AND key=?", (owner, section, key))
        return ""
    revision = uuid4().hex
    db.execute("INSERT OR REPLACE INTO records VALUES (?,?,?,?,?)",
               (owner, section, key, revision, json.dumps(value, ensure_ascii=False, allow_nan=False)))
    return revision


def _check(actual, expected):
    if actual != expected:
        raise Conflict("内容已被其他窗口修改，请重新读取后再保存。")


def model_key(kind, name):
    return kind + "/" + path_key(relative_name(name))


def model_record(kind, name):
    with _connection() as db:
        return _record(db, "", "model", model_key(kind, name))


def save_model(kind, name, fields, revision):
    key = model_key(kind, name)
    with _connection(True) as db:
        current, old = _record(db, "", "model", key)
        _check(current, revision)
        if kind == "loras" and old.get("triggers", []) != fields["triggers"]:
            # External stacks are not available to IS_CHANGED, so bump one
            # lightweight generation only on actual trigger edits.
            _put(db, "", "triggers", "", {})
        return _put(db, "", "model", key, fields if any(fields.values()) or "weight" in fields else None)


def set_favorite(user, kind, name, value):
    if type(value) is not bool:
        raise ValueError("收藏状态无效。")
    with _connection(True) as db:
        _put(db, user, "favorite", model_key(kind, name), {} if value else None)


def decorate(items, user):
    with _connection() as db:
        if not db:
            return
        favorites = {row[0] for row in db.execute(
            "SELECT key FROM records WHERE owner=? AND section='favorite'", (user,))}
        models = dict(db.execute("SELECT key, data FROM records WHERE owner='' AND section='model'"))
    for item in items:
        key = model_key(item["kind"], item["path"])
        if key in favorites:
            item["favorite"] = True
        if key in models:
            fields = json.loads(models[key])
            for attr in ("alias", "cover", "coverVideo", "base", "triggers"):
                if fields.get(attr):
                    item[attr] = fields[attr]


def settings():
    with _connection() as db:
        revision, values = _record(db, "", "settings", "")
    return {"revision": revision, "settings": {**DEFAULTS, **values}}


def cached_bases(keys):
    if not keys:
        return {}
    with _connection() as db:
        if not db:
            return {}
        placeholders = ",".join("?" for _ in keys)
        rows = db.execute("SELECT key, revision, data FROM records WHERE owner='' AND section='base_cache' "
                          f"AND key IN ({placeholders})", tuple(keys))
        return {key: (version, json.loads(value)) for key, version, value in rows}


def remember_bases(records):
    if not records:
        return
    # A bounded, disposable index for cold starts. No weights, paths outside
    # the catalog, prompts or full headers are stored in the index.
    with _connection(True) as db:
        db.executemany("INSERT OR REPLACE INTO records VALUES ('','base_cache',?,?,?)",
                       ((key, version, json.dumps(base)) for key, version, base in records))
        db.execute("DELETE FROM records WHERE rowid IN (SELECT rowid FROM records "
                   "WHERE owner='' AND section='base_cache' ORDER BY rowid DESC LIMIT -1 OFFSET 8192)")


def base_count():
    with _connection() as db:
        if not db:
            return 0
        return db.execute("SELECT COUNT(*) FROM records WHERE owner='' AND section='base_cache'").fetchone()[0]


def clear_bases():
    if base_count():
        with _connection(True) as db:
            db.execute("DELETE FROM records WHERE owner='' AND section='base_cache'")


def trigger_config(names=()):
    """Read a consistent snapshot for a whole stack, including connected rows."""
    with _connection() as db:
        generation, _ = _record(db, "", "triggers", "")
        _, values = _record(db, "", "settings", "")
        manual = {name: _record(db, "", "model", model_key("loras", name))[1].get("triggers")
                  for name in names}
    return generation, values.get("triggerSource", "auto"), manual


def _number(value, low, high):
    if type(value) not in (int, float) or not low <= value <= high or not math.isfinite(value):
        raise ValueError(f"数值必须在 {low} 至 {high} 之间。")
    return value


def validate_settings(values):
    if isinstance(values, dict):
        for key in ("nameMode", "useRecommendation"):
            values.setdefault(key, DEFAULTS[key])  # older settings backups
    if not isinstance(values, dict) or values.keys() != DEFAULTS.keys():
        raise ValueError("设置项不完整。")
    _number(values["weight"], -100, 100)
    for key in ("step", "shiftStep", "ctrlStep", "wheelStep"):
        _number(values[key], 0.0001, 100)
    if (type(values["delay"]) is not int or not 0 <= values["delay"] <= 3000
            or type(values["useRecommendation"]) is not bool
            or values["nameMode"] not in ("file", "title", "version")
            or type(values["rememberBase"]) is not bool
            or values["playback"] not in ("hover", "cards", "rows", "off")
            or values["triggerSource"] not in ("auto", "v2", "metadata", "header", "examples", "text")):
        raise ValueError("请检查预览或触发词设置。")


def save_settings(values, revision):
    validate_settings(values)
    with _connection(True) as db:
        _check(_record(db, "", "settings", "")[0], revision)
        return _put(db, "", "settings", "", values)


def text(value, limit):
    if not isinstance(value, str) or len(value) > limit or "\0" in value:
        raise ValueError(f"文本格式无效或超过 {limit} 个字符。")
    return value.strip()


def presets(user):
    with _connection() as db:
        if not db:
            return []
        return [dict(json.loads(data), revision=revision) for revision, data in db.execute(
            "SELECT revision, data FROM records WHERE owner=? AND section='preset' ORDER BY key", (user,))]


def preset_record(data, delete=False):
    folder = text(data.get("folder", ""), 256)
    folder = relative_name(folder) if folder else ""
    name = relative_name(text(data.get("name"), 80))
    if "/" in name or any(ord(c) < 32 for c in name + folder):
        raise ValueError("预设名称不能包含路径分隔符或控制字符。")
    key = (folder + "/" + name).casefold()
    value = None
    if not delete:
        rows = data.get("rows")
        if not isinstance(rows, list) or not 1 <= len(rows) <= 512:
            raise ValueError("每个预设需要 1 至 512 行 LoRA。")
        value = {"folder": folder, "name": name, "rows": []}
        seen = set()
        for row in rows:
            if not isinstance(row, dict) or type(row.get("enabled")) is not bool:
                raise ValueError("预设开关无效。")
            path = relative_name(row.get("path"))
            if len(path) > 2048 or Path(path).suffix.lower() not in extensions("loras") or path_key(path) in seen:
                raise ValueError("预设含重复或无效的 LoRA 路径。")
            seen.add(path_key(path))
            saved = dict(path=path, weight=_number(row.get("weight"), -100, 100), enabled=row["enabled"])
            if "curve" in row:
                saved["curve"] = validate_curve(row["curve"], path)
            value["rows"].append(saved)
    return key, value


def save_preset(user, data, delete=False):
    key, value = preset_record(data, delete)
    with _connection(True) as db:
        revision, _ = _record(db, user, "preset", key)
        if delete and not revision:
            raise Conflict("预设已不存在，请重新读取。")
        _check(revision, data.get("revision"))
        saved = _put(db, user, "preset", key, value)
    return dict(value, revision=saved) if value else None


def curves(user):
    with _connection() as db:
        if not db:
            return []
        return [dict(json.loads(data), revision=revision) for revision, data in db.execute(
            "SELECT revision, data FROM records WHERE owner=? AND section='curve' ORDER BY key", (user,))]


def _curve_name(raw):
    name = text(raw, 80)
    if not name or any(ord(char) < 32 for char in name):
        raise ValueError("请输入不含控制字符的曲线预设名。")
    return name


def curve_record(data):
    if not isinstance(data, dict):
        raise ValueError("曲线预设格式无效。")
    name = _curve_name(data.get("name"))
    points = validate_points(data.get("points"), name)
    models = data.get("models", [])
    if not isinstance(models, list):
        raise ValueError("曲线常用模型列表无效。")
    paths = {}
    for model in models:
        path = relative_name(model)
        key = path_key(path)
        if len(path) > 2048 or Path(path).suffix.lower() not in extensions("loras") or key in paths:
            raise ValueError("常用模型路径重复或格式无效。")
        paths[key] = path
    # Associations share the record revision. Renaming and deleting cannot
    # leave dangling links. Applying a preset only copies its points.
    return name.casefold(), dict(name=name, points=points, models=list(paths.values()))


def save_curve(user, data, delete=False):
    old_key = _curve_name(data.get("previous", data.get("name"))).casefold()
    key, value = (old_key, None) if delete else curve_record(data)
    with _connection(True) as db:
        revision, _ = _record(db, user, "curve", old_key)
        _check(revision, data.get("revision"))
        if (delete or old_key != key) and not revision:
            raise Conflict("曲线预设已不存在，请重新读取。")
        if old_key != key:
            if _record(db, user, "curve", key)[0]:
                raise Conflict("已有同名曲线，请选择其他名称。")
            _put(db, user, "curve", old_key, None)
        saved = _put(db, user, "curve", key, value)
    return dict(value, revision=saved) if value else None
