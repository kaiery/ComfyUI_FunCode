"""Ordered MODEL-only LoRA stacks with optional per-row strength curves."""

from collections import OrderedDict
from threading import Lock
import json
import math
from pathlib import Path

from .gallery_store import trigger_config
from .lora_curve import Curve, validate_curve
from .lora_metadata import fingerprint, read_metadata, unique_words
from .model_catalog import extensions, path_key, relative_name, resolve_model


# IS_CHANGED cannot inspect connected outputs. Watch only external files actually
# encountered by this process, not the entire model library.
_external_files = OrderedDict()
_files_lock = Lock()


def _watch_external(unique_id, external):
    names = tuple(entry["path"] for entry in external if not entry["reason"])
    with _files_lock:
        _external_files[unique_id] = names
        _external_files.move_to_end(unique_id)
        while len(_external_files) > 256:
            _external_files.popitem(last=False)


def _weight(value):
    if isinstance(value, bool) or not isinstance(value, (str, float, int)):
        raise ValueError("LoRA 权重需要静态数字。")
    try:
        number = float(value)
    except (ValueError, OverflowError) as exc:
        raise ValueError("LoRA 权重需要静态数字。") from exc
    if not math.isfinite(number) or not -100 <= number <= 100:
        raise ValueError("LoRA 权重必须在 -100 至 100 之间。")
    return number


def _path(value):
    name = relative_name(value)
    if Path(name).suffix.lower() in extensions("loras"):
        return name
    # Some stackers drop the file extension. Resolve only exact, unambiguous paths.
    matches = []
    for suffix in sorted(extensions("loras")):
        try:
            resolve_model("loras", name + suffix)
            matches.append(name + suffix)
        except FileNotFoundError:
            continue
    if len(matches) == 1:
        return matches[0]
    raise ValueError(f"请提供包含扩展名的 LoRA 相对路径：{name}")


def _config(value):
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, dict) or not isinstance(value.get("rows", []), list):
        raise ValueError("LoRA 列表格式错误。")
    rows = {}
    for item in value.get("rows", []):
        if not isinstance(item, dict) or not isinstance(item.get("enabled", True), bool):
            raise ValueError("LoRA 行配置无效。")
        name = _path(item.get("path"))
        key = path_key(name)
        if key in rows:
            raise ValueError(f"列表中有重复的 LoRA：{name}")
        weight = _weight(item.get("weight", 1))
        mode = "静态"
        if "curve" in item:
            config = validate_curve(item["curve"], name)
            if config["enabled"]:
                curve = Curve(config["points"])
                if min(curve.y) == max(curve.y):
                    weight, mode = float(curve.y[0]), "水平线"
                else:
                    weight, mode = curve, "动态"
        rows[key] = (name, weight, item.get("enabled", True), mode)
    solo = value.get("solo")
    if solo is not None:
        solo = path_key(relative_name(solo))
        if solo not in rows:
            raise ValueError("单独启用的 LoRA 不在列表中。")
    return rows, solo


def _external(stack):
    entries = {}
    if stack is None:
        return entries
    if not isinstance(stack, (list, tuple)):
        raise ValueError("外接 lora_stack 需要 LORA_STACK 列表。")
    for entry in stack:
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            raise ValueError("外接静态栈需要 (模型路径, 模型权重, CLIP 权重) 条目。")
        # Some stackers use slot 3 for a schedule instead of a CLIP scalar.
        # Never discard structured data, even if an internal row masks it.
        extra = entry[3] if len(entry) > 3 else None
        disabled = isinstance(extra, dict) and extra.get("enabled") is False and len(extra) == 1
        if (len(entry) > 4 or any(isinstance(value, (dict, list, tuple)) for value in entry[1:3])
                or not (extra is None or extra is False or disabled)):
            raise ValueError(f"外接栈「{entry[0]}」含扩展配置，请在上游关闭曲线、分块权重并输出静态条目。")
        if entry[0] in (None, "None", ""):
            continue
        name = _path(entry[0])
        try:
            weight = _weight(entry[1])
        except ValueError as exc:
            raise ValueError(f"外接栈「{name}」{exc}请在上游输出静态权重。") from exc
        entries[path_key(name)] = (name, weight)
    return entries


def plan(stack_config, lora_stack, feedback=None):
    rows, solo = _config(stack_config)
    active, external = [], []
    for key, (name, weight) in _external(lora_stack).items():
        reason = "单独启用中" if solo else "内部覆盖" if key in rows else "零权重" if not weight else ""
        external.append(dict(path=name, weight=weight, reason=reason))
        if not reason:
            active.append((name, weight))
    for key, (name, weight, enabled, mode) in rows.items():
        selected = key == solo if solo else enabled
        if weight and selected:
            active.append((name, weight))
        if feedback is not None:
            values = weight.y if isinstance(weight, Curve) else (weight,)
            reason = "" if selected else "Solo 排除" if solo else "已禁用"
            feedback[name] = dict(path=name, mode=mode, low=min(values), high=max(values),
                                  status=reason or ("已挂载" if weight else "零权重"))
    return [(name, weight, resolve_model("loras", name)) for name, weight in active], external


def _unchanged(before, after):
    # Native add_patches updates patches_uuid for weights. A config-only LoRA
    # may instead replace a module in object_patches. Unknown wrappers pass through.
    version = getattr(before, "patches_uuid", None)
    if version is None or version != getattr(after, "patches_uuid", None) or before is after:
        return False
    old = getattr(before, "object_patches", None)
    new = getattr(after, "object_patches", None)
    return (isinstance(old, dict) and isinstance(new, dict) and old.keys() == new.keys()
            and all(old[name] is new[name] for name in old))


class LoraStackModelOnlyFunCodeNode:
    CATEGORY = "FunCode/Loaders"
    # Re-emit the read-only external stack when ComfyUI reuses cached downstream outputs.
    HAS_INTERMEDIATE_OUTPUT = True
    DESCRIPTION = "仅作用于 MODEL。内部行可按采样进度调节强度曲线，覆盖同路径外接静态条目。Alt 单击开关可单独启用。"
    SEARCH_ALIASES = ["LoRA 栈", "LoRA栈", "模型图库", "LoRA Stack", "LoRA Loader Model Only"]
    RETURN_TYPES = ("MODEL", "STRING", "STRING")
    RETURN_NAMES = ("model", "trigger_word", "loaded_loras")
    OUTPUT_TOOLTIPS = ("应用 LoRA 后的模型。", "已匹配的有效行触发词，含动态行。",
                       "仅输出静态和水平线的实际权重标签。动态曲线请保存工作流以复现。")
    FUNCTION = "apply_stack"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"model": ("MODEL", {"forceInput": True, "tooltip": "基础扩散模型。"})},
            "hidden": {"unique_id": "UNIQUE_ID"},
            "optional": {
                "lora_stack": ("LORA_STACK", {"forceInput": True, "tooltip": "外接静态 LoRA 栈，忽略 CLIP 权重。"}),
                "stack_config": ("FUNCODE_LORA_LIST", {"socketless": True, "default": "{}"}),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, stack_config="{}"):
        # Validate the local list before ComfyUI schedules the base model.
        try:
            plan(stack_config, None)
        except (ValueError, OSError) as error:
            return str(error)
        return True

    @classmethod
    def IS_CHANGED(cls, stack_config="{}", **kwargs):
        # ComfyUI marks connected inputs as None here. Only an external
        # stack can contain active paths we don't yet know.
        active, _ = plan(stack_config, None)
        external = "lora_stack" in kwargs
        if not active and not external:
            return ()
        watched = {name: path for name, _, path in active}
        if external:
            with _files_lock:
                paths = _external_files.get(kwargs.get("unique_id"), ())
            for name in paths:
                try:
                    watched.setdefault(name, resolve_model("loras", name))
                except (OSError, ValueError):
                    continue  # Disappeared or remounted since the last execution.
        generation, preferred, manual = trigger_config(watched)
        return (generation if external else "", preferred, tuple(
            (name, fingerprint(path, preferred, manual.get(name))) for name, path in watched.items()))

    def apply_stack(self, model, lora_stack=None, stack_config="{}", unique_id=None):
        from nodes import LoraLoaderModelOnly

        feedback = {}
        active, external = plan(stack_config, lora_stack, feedback)
        if lora_stack is not None:
            _watch_external(unique_id, external)
        triggers, tags, unmatched, dynamic = [], [], [], []
        if active:
            _, preferred, manual = trigger_config(name for name, _, _ in active)
        for name, weight, path in active:
            if isinstance(weight, Curve):
                try:
                    from . import lora_curve_runtime as runtime
                except (ImportError, AttributeError) as exc:
                    raise ValueError(f"「{name}」缺少 ComfyUI 旁路接口，请更新 ComfyUI 或关闭强度曲线。") from exc
                targets = runtime.load_targets(model, name, path)
                matched = bool(targets)
                if matched:
                    dynamic.append((name, weight, targets))
            else:
                patched, = LoraLoaderModelOnly().load_lora_model_only(model, name, weight)
                matched = not _unchanged(model, patched)
                if matched:
                    model = patched
                    number = str(int(weight)) if weight.is_integer() else str(weight)
                    tags.append(f"<lora:{name.rsplit('.', 1)[0]}:{number}>")
            if not matched:
                unmatched.append(name)
                if name in feedback:
                    feedback[name]["status"] = "未匹配"
                continue
            words = manual.get(name) or read_metadata(path, preferred)[0]
            triggers.extend(words)
        if dynamic:
            model = runtime.attach(model, dynamic)
        return {"ui": {"external_loras": external, "unmatched_loras": unmatched,
                       "lora_rows": list(feedback.values())},
                "result": (model, ", ".join(unique_words(triggers)), " ".join(tags))}
