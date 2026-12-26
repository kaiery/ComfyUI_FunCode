"""Read bounded local sidecars and Safetensors headers, never the weight data."""

from functools import lru_cache
import json
import re

from .model_catalog import path_key, samples, stamp
from .model_materials import materials, versions

MAX_TEXT = 512 * 1024
MAX_HEADER = 8 * 1024 * 1024
EMPTY_VALUES = frozenset({"", "无", "暂无", "none", "null", "n/a"})
EMPTY_WORDS = EMPTY_VALUES | {"无触发词", "暂无触发词", "未记录触发词", "none required", "none / 无需触发词",
                               "无需触发词", "no trigger word required", "no trigger words required"}
EMPTY_BASES = EMPTY_VALUES | {"unknown", "未知"}
LABEL = re.compile(r"^(?:(?:trigger[_ ]?(?:words?|phrase)|activation[_ ]?words?|触发词|激活词)\s*[:：=]\s*)+", re.I)


def unique_words(values):
    result = {}
    for value in values:
        if isinstance(value, str):
            for token in re.split(r"[,，\r\n]+", value):
                word = LABEL.sub("", token.strip()).strip()
                key = word.casefold()
                if key not in EMPTY_WORDS:
                    result.setdefault(key, word)
    return list(result.values())


def _words(value):
    return unique_words(value if isinstance(value, list) else [value])


def _read_text(path):
    if not stamp(path):
        return ""
    try:
        with path.open("rb") as f:
            return f.read(MAX_TEXT).decode("utf-8-sig", errors="replace")
    except OSError:
        return ""


def _object(value):
    return value if isinstance(value, dict) else {}


@lru_cache(maxsize=256)
def _header(model, version):
    if not version or model.suffix.lower() not in (".safetensors", ".sft"):
        return {}
    try:
        with model.open("rb") as f:
            size = int.from_bytes(f.read(8), "little")
            if not 0 < size <= min(version[1] - 8, MAX_HEADER):
                return {}
            meta = _object(_object(json.loads(f.read(size))).get("__metadata__"))
            # Never retain the full training data, tags, or tensor index.
            return {k: meta[k] for k in ("modelspec.trigger_phrase", "trigger_words", "trigger_word",
                                         "triggerWords", "ss_base_model_version", "modelspec.architecture")
                    if k in meta}
    except (ValueError, OSError, RecursionError):
        return {}


def fingerprint(model, preferred="auto", manual=None):
    # Only changes to weights or effective triggers invalidate a loaded stack.
    return stamp(model), tuple(manual or read_metadata(model, preferred)[0])


def _sidecar(sidecar):
    try:
        return _object(json.loads(_read_text(sidecar) or "{}"))
    except (ValueError, RecursionError):
        return {}


def _base(data, header):
    civitai = _object(data.get("civitai"))
    return next((value.strip() for value in (
        data.get("base_model"), data.get("baseModel"), civitai.get("baseModel"),
        header.get("ss_base_model_version"), header.get("modelspec.architecture"),
    ) if isinstance(value, str) and len(value) <= 256 and value.strip().casefold() not in EMPTY_BASES), "")


@lru_cache(maxsize=8192)
def _cached_base(model, version, side_version, group):
    if any(group):
        return materials(model).get("baseModel") or _base({}, _header(model, version))
    # A filter pass should not parse tensor indexes if the sidecar already has the answer.
    base = _base(_sidecar(model.with_suffix(".metadata.json")), {}) if side_version else ""
    return base or _base({}, _header(model, version))


def base_model(model):
    return _cached_base(model, stamp(model), stamp(model.with_suffix(".metadata.json")), versions(model))


def _fields(record, *keys):
    for key in keys:
        words = _words(record.get(key))
        if words:
            return words
    return []


def _examples(model, info):
    from itertools import islice
    fallback = []
    for path in islice(samples(model, (".txt",)), 16):
        text = _read_text(path).strip()
        if not text:
            continue
        if path.name.lower() == "example.txt":
            line = text.splitlines()[0].strip()
            if LABEL.match(line):
                fallback = _words(line)
            elif line.startswith("{") and text.splitlines()[-1].startswith("triggerWord:"):
                # Pre-V2 exports sometimes appended an explicit field after a JSON object.
                fallback = _words(text.splitlines()[-1])
            continue
        tail = text.rsplit("-----其他参数------", 1)[-1].strip().splitlines()
        fields = dict(re.findall(r"^(modelFile|modelId|modelVersionId):[ \t]*([^\n]*)", "\n".join(tail), re.M))
        if fields.get("modelFile") and path_key(fields["modelFile"].strip()) != path_key(model.name):
            continue
        if any(fields.get(k) and info.get(k) and fields[k].strip() != info[k]
               for k in ("modelId", "modelVersionId")):
            return []
        if tail and re.match(r"^triggerWord\s*[:：]", tail[-1], re.I):
            words = _words(tail[-1])
            if words:
                return words
    return fallback


def automatic_metadata(model, preferred="auto", info=None):
    info = materials(model) if info is None else info
    # Preserve pre-V2 workflows only when there is no Helper group at all.
    data = {} if info["v2"] else _sidecar(model.with_suffix(".metadata.json"))
    header = _header(model, stamp(model)) if not info.get("baseModel") else {}
    base = info.get("baseModel") or _base(data, header)
    if info.get("triggerStatus") == "empty":
        return [], base, info["triggerOrigin"]
    readers = {
        "v2": lambda: _words(info.get("triggerWords")),
        "metadata": lambda: _fields(_object(data.get("civitai")), "trainedWords") or
            _fields(data, "trainedWords", "trigger_words", "triggerWords", "trigger_word", "triggerWord"),
        "header": lambda: _fields(header or _header(model, stamp(model)), "modelspec.trigger_phrase",
                                  "trigger_words", "trigger_word", "triggerWords"),
        "examples": lambda: _examples(model, info) if not info["v2"] or info.get("generationId") else [],
        "text": lambda: _words(_read_text(model.with_suffix(".trigger.txt"))),
    }
    for source in sorted(readers, key=lambda name: name != preferred):
        words = readers[source]()
        if words:
            return words, base, info["triggerOrigin"] if source == "v2" else source
    return [], base, ""


def read_metadata(model, preferred="auto"):
    words, base, _ = automatic_metadata(model, preferred)
    return words, base
