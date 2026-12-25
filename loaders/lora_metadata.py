"""Read bounded local sidecars and Safetensors headers, never the weight data."""

from functools import lru_cache
import json
import re

from .model_catalog import samples, stamp

MAX_TEXT = 512 * 1024
MAX_HEADER = 8 * 1024 * 1024
EMPTY_VALUES = frozenset({"", "无", "暂无", "none", "null", "n/a"})
EMPTY_WORDS = EMPTY_VALUES | {"无触发词", "暂无触发词", "未记录触发词"}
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


def sources(model):
    return (model.with_suffix(".metadata.json"), *samples(model, (".txt",)), model.with_suffix(".trigger.txt"))


def fingerprint(model):
    return tuple((p.name, stamp(p)) for p in (model, *sources(model)))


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
def _cached_base(model, version, side_version):
    # A filter pass should not parse tensor indexes if the sidecar already has the answer.
    base = _base(_sidecar(model.with_suffix(".metadata.json")), {}) if side_version else ""
    return base or _base({}, _header(model, version))


def base_model(model):
    return _cached_base(model, stamp(model), stamp(model.with_suffix(".metadata.json")))


def _fields(record, *keys):
    for key in keys:
        words = _words(record.get(key))
        if words:
            return words
    return []


def _examples(model):
    # An example.txt often contains entire workflow prompts. Only labeled lines count.
    from itertools import islice
    for path in islice(samples(model, (".txt",)), 16):
        words = unique_words(line for line in _read_text(path).splitlines() if LABEL.match(line.strip()))
        if words:
            return words
    return []


def automatic_metadata(model, preferred="auto"):
    data = _sidecar(model.with_suffix(".metadata.json"))
    header = _header(model, stamp(model))
    base = _base(data, header)
    readers = {
        "metadata": lambda: _fields(_object(data.get("civitai")), "trainedWords") or
            _fields(data, "trainedWords", "trigger_words", "triggerWords", "trigger_word", "triggerWord"),
        "header": lambda: _fields(header, "modelspec.trigger_phrase", "trigger_words", "trigger_word", "triggerWords"),
        "examples": lambda: _examples(model),
        "text": lambda: _words(_read_text(model.with_suffix(".trigger.txt"))),
    }
    for source in sorted(readers, key=lambda name: name != preferred):
        words = readers[source]()
        if words:
            return words, base, source
    return [], base, ""


def read_metadata(model, preferred="auto"):
    words, base, _ = automatic_metadata(model, preferred)
    return words, base
