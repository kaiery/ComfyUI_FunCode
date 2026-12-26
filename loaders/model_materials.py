"""Read Liblib Helper V2 groups from a validated model's own directory only."""

from collections import Counter
from functools import lru_cache
import json
import math
import stat
from urllib.parse import parse_qs, urlsplit

from .model_catalog import linked, path_key, stamp

PENDING = ".liblib-helper-v2.pending.json"
MAX_JSON = 4 * 1024 * 1024
MAX_TEXT = 512 * 1024
COMMON = ("generationId", "source", "modelId", "modelVersionId", "modelFile", "modelName", "modelVersionName")


def directory(model):
    folder = model.with_suffix("")
    try:
        info = folder.lstat()
        if stat.S_ISDIR(info.st_mode) and not linked(info):
            return folder
    except OSError:
        pass


def versions(model):
    folder = directory(model)
    if folder:
        return tuple(stamp(folder / name) for name in ("model.json", "example.json", PENDING))
    return (None, None, None)


def read(path, limit=MAX_TEXT):
    version = stamp(path)
    if version and version[1] <= limit:
        try:
            with path.open("rb") as f:
                data = f.read(limit + 1)
            if len(data) <= limit:
                return data.decode("utf-8-sig")
        except (OSError, UnicodeError):
            pass
    return ""


def _bounded(value, depth=0):
    if depth > 16:
        return False
    if isinstance(value, dict):
        return len(value) <= 512 and all(_bounded(v, depth + 1) for v in value.values())
    if isinstance(value, list):
        return len(value) <= 1024 and all(_bounded(v, depth + 1) for v in value)
    return not isinstance(value, float) or math.isfinite(value)


def _text(value, limit=512):
    return value.strip() if isinstance(value, str) and len(value) <= limit else ""


def weight(value):
    if type(value) in (int, float) and -100 <= value <= 100:
        return value


def _url(value, source):
    url = _text(value, 2048)
    try:
        parsed = urlsplit(url)
        sites = ("civitai.com", "civitai.red") if source == "civitai" else ("liblib.ai", "liblib.art", "liblibai.com")
        host = parsed.hostname or ""
        if (parsed.scheme == "https" and not parsed.username and not parsed.password and "\\" not in url
                and parsed.port in (None, 443) and any(host == site or host.endswith("." + site) for site in sites)):
            return url
    except ValueError:
        pass
    return ""


def _model_url(obj, warnings):
    url = _url(obj.get("modelUrl"), obj.get("source"))
    if not url:
        return ""
    parts = urlsplit(url)
    path = parts.path.strip("/").split("/")
    query = parse_qs(parts.query)
    if obj["source"] == "liblib":
        extra = obj.get("sourceExtra") if isinstance(obj.get("sourceExtra"), dict) else {}
        uuid = extra.get("uuid") or obj["modelId"]
        version_uuid = extra.get("versionUuid") or obj["modelVersionId"]
        if (path[:2] != ["modelinfo", uuid] or
                any(key in query and query[key] != [expected] for key, expected in (
                    ("versionUuid", version_uuid), ("modelVersionUuid", version_uuid),
                    ("modelVersionId", obj["modelVersionId"]), ("versionId", obj["modelVersionId"])))):
            warnings.append("来源链接与模型或版本不符，已隐藏")
            return ""
        return url
    version = query.get("modelVersionId", [])
    if (len(path) < 2 or path[:2] != ["models", obj.get("modelId")]
            or (version and version != [obj.get("modelVersionId")])):
        warnings.append("来源链接与模型或版本不符，已隐藏")
        return ""
    if not version and obj.get("modelVersionId", "") and obj["modelVersionId"].isdecimal():
        url += ("&" if parts.query else "?") + "modelVersionId=" + obj["modelVersionId"]
    return url


def _load(model, name, warnings):
    try:
        obj = json.loads(read(model.with_suffix("") / name, MAX_JSON))
        if not isinstance(obj, dict) or not _bounded(obj):
            raise ValueError
        # Reject unpaired surrogates as well as corrupt or excessively nested JSON.
        json.dumps(obj, ensure_ascii=False).encode("utf-8")
        if obj.get("schemaVersion") != 2:
            warnings.append(name + " 格式版本不支持")
            return {}
        if (not all(k in obj for k in COMMON) or obj.get("source") not in ("civitai", "liblib") or not _text(obj.get("generationId"))
                or any(obj.get(k) is not None and not _text(obj[k]) for k in COMMON)):
            raise ValueError
        words, status = obj.get("triggerWords"), obj.get("triggerStatus")
        if (not isinstance(words, list) or status not in ("present", "empty", "unknown")
                or bool(words) != (status == "present") or not all(_text(w) for w in words)
                or sum(map(len, words)) > 8192):
            raise ValueError
        if name == "example.json" and not isinstance(obj.get("examples"), list):
            raise ValueError
        return obj
    except (ValueError, RecursionError, OSError):
        warnings.append(name + " 无法解析、字段无效或超过限制")
        return {}


def _matches(model, obj):
    filename = obj.get("modelFile") or obj.get("sourceFile")
    if filename:
        return bool(_text(filename)) and path_key(filename) == path_key(model.name)
    # Without a weight filename the Helper uses the platform title and version
    # tab for the directory and companion cover. Require both platform IDs.
    if obj.get("source") != "liblib" or not obj.get("modelId") or not obj.get("modelVersionId"):
        return False
    cover = obj.get("cover")
    outer = _text(cover.get("fileName")) if isinstance(cover, dict) else ""
    expected = f'{obj["modelName"]}_{obj["modelVersionName"] or obj["modelVersionId"]}'
    return path_key(model.stem) in (path_key(expected), path_key(outer.rpartition(".")[0]))


def _group(model, version, details=False):
    main, backup, pending = version
    warnings = []
    info = {"warnings": warnings, "v2": any(version)}
    if not info["v2"]:
        return info
    if pending:
        warnings.append("资料写入尚未完成，暂不使用此批资料")
        return info
    a = _load(model, "model.json", warnings) if main else {}
    b = _load(model, "example.json", warnings) if backup else {}
    if a and b and any(a.get(key) != b.get(key) for key in COMMON):
        warnings.append("两份 JSON 的批次或模型身份不一致，已隔离")
        return info
    obj = a or b
    if not obj:
        return info
    size = a.get("fileSize")
    if (not _matches(model, obj)
            or (size is not None and size != (stamp(model) or (0, None))[1])):
        warnings.append("模型文件名或大小无法核对，已忽略此批资料")
        return info
    if a and b and any(a[k] != b[k] for k in ("triggerStatus", "triggerWords")):
        warnings.append("两份触发词不同，优先使用 model.json")
    if not a or not b:
        warnings.append("模型资料不完整，仅使用 " + ("model.json" if a else "example.json"))
    selected = b if b and (not a or a["triggerStatus"] == "unknown") else obj
    info.update({k: obj.get(k) for k in COMMON})
    info.update(triggerWords=selected["triggerWords"], triggerStatus=selected["triggerStatus"],
                triggerOrigin="exampleV2" if selected is b else "modelV2",
                baseModel=_text(a.get("baseModel"), 256), recommendedWeight=weight(a.get("recommendedWeight")))
    if details:
        author = a.get("author") if isinstance(a.get("author"), dict) else {}
        candidates = a.get("weightCandidates")
        info.update(author=_text(author.get("name")), authorUrl=_url(author.get("url"), obj["source"]),
                    modelUrl=_model_url(a, warnings), modelType=_text(a.get("modelType")),
                    publishedAt=_text(a.get("publishedAt")), sourceFile=_text(a.get("sourceFile")),
                    tags=[t for t in a["tags"] if _text(t)][:64] if isinstance(a.get("tags"), list) else [],
                    cover=a.get("cover") if isinstance(a.get("cover"), dict) else {},
                    examples=b.get("examples", []),
                    weightCandidates=[v for v in candidates if isinstance(v, dict)][:16]
                    if isinstance(candidates, list) else [])
        if a:
            info["markdown"] = read(model.with_suffix("") / "model.md")
            if not info["markdown"]:
                warnings.append("缺少 model.md 或文件无法读取")
    if versions(model) != version:
        return dict(v2=True, warnings=["资料正在变化，请刷新后重试"])
    return info


@lru_cache(maxsize=2048)
def summary(model, size, version):
    # Cache only identity and trigger fields. Never cache prompts, HTML or artwork here.
    return _group(model, version)


def materials(model, details=False):
    version = versions(model)
    if details:
        return _group(model, version, True)
    return summary(model, (stamp(model) or (0, None))[1], version)


def _match_examples(info):
    rows = [r for r in info.pop("examples", []) if isinstance(r, dict)]
    names = Counter(path_key(_text(r.get("fileName"))) for r in rows)
    ids = Counter(_text(r.get("imageId")) for r in rows)
    result = {}
    for row in rows:
        name = path_key(_text(row.get("fileName")))
        identity = _text(row.get("imageId"))
        if (not name or "/" in name or ":" in name or names[name] != 1 or (row.get("imageId") is not None and not identity)
                or (identity and ids[identity] != 1) or row.get("mediaStatus") != "local"):
            continue
        stem = name.rsplit(".", 1)[0]
        if identity and stem.isdecimal() and identity != stem:
            continue
        status = row.get("generationStatus")
        if status not in ("available", "failed", "absent", "unverified"):
            continue
        result[name] = dict(imageId=identity, generationStatus=status, type=_text(row.get("type")))
        if status == "available":
            for key in ("prompt", "negativePrompt", "sampler", "scheduler", "cfgScale", "steps",
                        "width", "height", "seed", "model", "resources", "extra"):
                if row.get(key) not in (None, "", [], {}):
                    result[name][key] = row[key]
    info["unavailableCount"] = len(rows) - len(result)
    return result


@lru_cache(maxsize=256)
def _identical(left, right, left_stamp, right_stamp):
    if not left_stamp or not right_stamp or left_stamp[1] != right_stamp[1] or left_stamp[1] > 64 * 1024 * 1024:
        return False
    try:
        with left.open("rb") as a, right.open("rb") as b:
            for _ in range(left_stamp[1] // 65536 + 1):
                if a.read(65536) != b.read(65536):
                    return False
            return True
    except OSError:
        return False


def gallery_media(model, info, saved_cover):
    """Join only server-enumerated artwork. Keep both opaque IDs usable by existing workflows."""
    from .model_preview import artwork
    examples = _match_examples(info)
    cover = info.pop("cover", {})
    outside, inside = [], []
    for path, item in artwork(model):
        if path.parent == model.parent:
            outside.append((path, item))
            continue
        example = examples.pop(path_key(path.name), None)
        if example and example["type"] == ("video" if item["video"] else "image"):
            item["example"] = example
        elif example:
            info["unavailableCount"] += 1
        inside.append((path, item))
    info["unavailableCount"] += len(examples)
    for outer, item in outside:
        matches = []
        for inner, other in inside:
            if item["video"] != other["video"]:
                continue
            linked_id = (cover.get("fileName") == outer.name and cover.get("mediaFileName") == inner.name
                         and cover.get("imageId") and cover["imageId"] == other.get("example", {}).get("imageId"))
            if linked_id:
                matches = [(inner, other)]
                break
            if _identical(outer, inner, stamp(outer), stamp(inner)):
                matches.append((inner, other))
        if len(matches) == 1:
            inner, other = matches[0]
            inside.remove(matches[0])
            if saved_cover == other["id"]:
                item.update(other)
            elif "example" in other:
                item["example"] = other["example"]
    return [item for _, item in outside + inside]
