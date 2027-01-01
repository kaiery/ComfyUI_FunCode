"""LoRA bypass during APPLY_MODEL only. Imported lazily for dynamic rows."""

from contextvars import ContextVar
from copy import copy
import math
from pickle import UnpicklingError
import re

import torch
import comfy.lora
import comfy.lora_convert
import comfy.utils
from safetensors import SafetensorError
from comfy.patcher_extension import WrappersMP
from comfy.weight_adapter import WeightAdapterBase, LoRAAdapter
from comfy.weight_adapter.bypass import BypassForwardHook


# Adapter tensors live on the compute device for one sampler run. The cached
# workflow MODEL only owns CPU tensors. Different clones share no step state.
_run = ContextVar("funcode_curve_run", default=None)


def _sample(executor, *args, **kwargs):
    token = _run.set({})
    try:
        return executor(*args, **kwargs)
    finally:
        _run.reset(token)


class _Hook(BypassForwardHook):
    def __init__(self, module, adapter, offset):
        super().__init__(module, copy(adapter))
        self.offset = offset

    def _bypass_forward(self, x, *args, **kwargs):
        if self.offset is None:
            return super()._bypass_forward(x, *args, **kwargs)
        # Separate q/k/v adapters targeting one fused projection. For a
        # batched Linear the output channel is the LAST axis, even for 3-D x.
        base = self.original_forward(x, *args, **kwargs)
        update = self.adapter.h(x, base)
        _, start, length = self.offset
        result = base.clone()
        result.narrow(1 if self.adapter.is_conv else -1, start, length).add_(update)
        return result

    def inject(self):
        self.had_forward = "forward" in vars(self.module)
        self.had_force = "comfy_force_forward" in vars(self.module)
        super().inject()

    def eject(self):
        if self.original_forward is None:
            return
        super().eject()
        if not self.had_forward:
            del self.module.forward
        if not self.had_force:
            del self.module.comfy_force_forward


def _target(model, key, adapter):
    target, offset = key, None
    if isinstance(key, tuple):
        target, offset, *extra = key
        if any(item is not None for item in extra):
            raise ValueError(f"{target} 含自定义权重变换")
    if not isinstance(adapter, WeightAdapterBase) or not target.endswith(".weight"):
        raise ValueError(f"{target} 含无法随曲线变化的非适配器补丁")
    if all(getattr(type(adapter), fn) is getattr(WeightAdapterBase, fn) for fn in ("h", "g", "bypass_forward")):
        raise ValueError(f"{target} 的适配器未实现旁路计算")
    layer = target.removesuffix(".weight")
    module = model.get_submodule(layer)
    if getattr(module, "weight", None) is None:
        raise ValueError(f"{target} 找不到可用权重")
    if offset is not None:
        if (not isinstance(adapter, LoRAAdapter) or not isinstance(offset, tuple) or len(offset) != 3
                or offset[0] != 0 or offset[1] < 0 or offset[2] <= 0
                or offset[1] + offset[2] > module.weight.shape[0]):
            raise ValueError(f"{target} 不支持该分片方式")
    if isinstance(adapter, LoRAAdapter):
        up, down, alpha, mid, dora, reshape = adapter.weights
        if dora is not None or reshape is not None:
            raise ValueError(f"{target} 含 DoRA 或权重形状变换")
        if down.shape[0] == 0 or (alpha is not None and not math.isfinite(alpha)):
            raise ValueError(f"{target} 的秩或 alpha 无效")
        if isinstance(module, (torch.nn.Linear, torch.nn.Conv1d, torch.nn.Conv2d, torch.nn.Conv3d)):
            outputs = offset[2] if offset else getattr(module, "out_features", None) or module.out_channels
            if up.shape[0] != outputs or (mid is None and up.shape[1] != down.shape[0]):
                raise ValueError(f"{target} 输出维度或秩不匹配")
            if isinstance(module, torch.nn.Linear):
                if down.ndim != 2 or up.ndim != 2 or down.shape[1] != module.in_features:
                    raise ValueError(f"{target} 线性层输入维度不匹配")
                if mid is not None and tuple(mid.shape) != (up.shape[1], down.shape[0]):
                    raise ValueError(f"{target} 中间层维度不匹配")
            else:
                kernel = tuple(module.kernel_size)
                unit = (1,) * len(kernel)
                if (module.groups != 1 or up.shape[2:] not in ((), unit)
                        or down.numel() != down.shape[0] * module.in_channels * (math.prod(kernel) if mid is None else 1)
                        or (mid is None and down.shape[2:] not in ((), kernel))
                        or (mid is not None and (down.shape[2:] != unit or
                            tuple(mid.shape) != (up.shape[1], down.shape[0], *kernel)))):
                    raise ValueError(f"{target} 卷积核、通道数或分组不支持旁路计算")
        elif not hasattr(module, "in_features") or not hasattr(module, "out_features"):
            raise ValueError(f"{target} 不支持 {type(module).__name__} 的旁路计算")
    return layer, adapter, offset


def _error(name, reason):
    return ValueError(f"LoRA「{name}」动态强度加载失败，{reason}。请检查模型兼容性或关闭该行强度曲线。")


def _moss_projections(weights, mapping):
    # Some MOSS exports carry the same update in two layouts. Comfy maps
    # both on fused models, but only the individual projections on split ones.
    groups = {}
    for key in weights:
        match = re.fullmatch(r"(lora_unet_layers_\d+_proj_)(qkv|q|k|v)\.(.+)", key)
        if match:
            prefix, proj, field = match.groups()
            groups.setdefault(prefix, {}).setdefault(proj, {})[field] = weights[key]

    skip = set()
    fields = {"lora_up.weight", "lora_down.weight"}
    for prefix, group in groups.items():
        split = ("q", "k", "v")
        if group.keys() != {"q", "k", "v", "qkv"}:
            continue
        # Leave incomplete pairs and extended adapters to normal validation.
        if any(set(part) - {"alpha"} != fields for part in group.values()):
            continue
        if prefix + "qkv" in mapping:
            redundant = split
        elif all(prefix + proj in mapping for proj in split):
            redundant = ("qkv",)
        else:
            continue
        scales = set()
        for proj, part in group.items():
            up, down = part["lora_up.weight"], part["lora_down.weight"]
            if down.ndim != 2 or up.ndim != 2 or not down.shape[0] or up.shape[1] != down.shape[0]:
                raise ValueError(f"{prefix}{proj} 的维度或秩无效")
            scales.add(part["alpha"].item() / down.shape[0] if "alpha" in part else 1.0)
        fused = group["qkv"]
        downs = [group[p]["lora_down.weight"] for p in split]
        ups = [group[p]["lora_up.weight"] for p in split]
        if (len(scales) != 1 or any(3 * u.shape[0] != fused["lora_up.weight"].shape[0] for u in ups)
                or not torch.equal(fused["lora_down.weight"], torch.cat(downs))
                or not torch.equal(fused["lora_up.weight"], torch.block_diag(*ups))):
            raise ValueError(f"{prefix}qkv 与分开的 Q、K、V 权重或缩放不一致")
        skip.update(f"{prefix}{proj}.{field}" for proj in redundant for field in group[proj])
    return {k: v for k, v in weights.items() if k not in skip} if skip else weights


def _check_coverage(weights, patches):
    # Comfy shares a loaded_keys set across many adapters. Union each set once.
    # No hits is a normal mismatch. Partial MODEL coverage would silently
    # change the user's LoRA. Text encoder weights intentionally stay unused.
    if not patches:
        return
    groups = {id(a.loaded_keys): a.loaded_keys for a in patches.values()}
    loaded = set().union(*groups.values())
    for key in weights:
        if key in loaded or key.startswith(("lora_te", "lora_prior_te", "text_encoder", "clip_", "te1.", "te2.")):
            continue
        if key.startswith(("lora_unet_", "diffusion_model.", "transformer.", "lycoris_")) or any(
                part in key for part in (".lora", ".lokr_", ".hada_", ".oft_", ".diff", ".set_weight", ".w_norm")):
            raise ValueError(f"仅匹配部分 MODEL 补丁，未识别 {key}")


def load_targets(model, name, path):
    """Validate all matched model patches before registering any wrapper."""
    try:
        base = model.model
        if (not all(callable(getattr(model, fn, None)) for fn in ("clone", "get_wrappers", "add_wrapper_with_key"))
                or not all(hasattr(WrappersMP, key) for key in ("APPLY_MODEL", "SAMPLER_SAMPLE"))):
            raise ValueError("当前 ComfyUI 缺少模型包装接口")
        if not callable(getattr(getattr(base, "model_sampling", None), "percent_to_sigma", None)):
            raise ValueError("模型缺少 percent_to_sigma 采样接口")
        for obj in (model, base, base.diffusion_model):
            if "nunchaku" in str(type(obj)).lower():
                raise ValueError("Nunchaku 暂不支持强度曲线")
        data = comfy.utils.load_torch_file(str(path), safe_load=True)
        weights = comfy.lora_convert.convert_lora(data)
        mapping = comfy.lora.model_lora_keys_unet(base, {})
        if base.model_config.unet_config.get("image_model") == "moss_image":
            weights = _moss_projections(weights, mapping)
        patches = comfy.lora.load_lora(weights, mapping, log_missing=False)
        if patches and any(k.endswith(".dora_scale") and k[:-11] in mapping for k in weights):
            raise ValueError("DoRA 分解不能通过旁路动态缩放")
        targets = [_target(base, key, adapter) for key, adapter in patches.items()]
        _check_coverage(weights, patches)
        return targets
    except (AttributeError, TypeError, KeyError, IndexError, ValueError, OSError, RuntimeError,
            EOFError, SafetensorError, UnpicklingError) as exc:
        raise _error(name, exc) from exc


class _Apply:
    def __init__(self, rows):
        self.rows = rows

    def __call__(self, executor, x, t, *args, **kwargs):
        # A direct apply_model call outside KSampler gets a one-call cache.
        cache = _run.get()
        if cache is None:
            cache = {}
        base = executor.class_obj
        levels = t.detach().flatten().tolist() if torch.is_tensor(t) else [float(t)]
        name = self.rows[0][0]
        if not levels or not all(math.isfinite(level) for level in levels):
            raise _error(name, "采样 sigma 为空或非有限数")
        sigma = levels[0]
        if any(level != sigma for level in levels[1:]):
            raise _error(name, "同一批次包含不同的 sigma，请分批采样")
        dtype = t.dtype if torch.is_tensor(t) and t.is_floating_point() else torch.float64
        installed = []
        try:
            for name, curve, targets in self.rows:
                try:
                    sampling = base.model_sampling
                    key = (curve, id(sampling), dtype)
                    if key not in cache:
                        cache[key] = curve.schedule(sampling, dtype)
                    strength = cache[key](sigma)
                    if not strength:
                        continue
                    key = (curve, id(base))
                    if key not in cache:
                        cache[key] = [_Hook(base.get_submodule(layer), adapter, offset)
                                      for layer, adapter, offset in targets]
                    for hook in cache[key]:
                        hook.adapter.multiplier = strength
                        installed.append(hook)
                        hook.inject()
                except (AttributeError, TypeError, IndexError, ValueError, RuntimeError) as exc:
                    raise _error(name, exc) from exc
            return executor(x, t, *args, **kwargs)
        finally:
            # Reverse order matters when several rows modify the same layer.
            for hook in reversed(installed):
                hook.eject()


def attach(model, rows):
    try:
        patched = model.clone()
        # Comfy appends wrappers sharing a key, including those from upstream stacks.
        key = "funcode_lora_curves"
        if not patched.get_wrappers(WrappersMP.SAMPLER_SAMPLE, key):
            patched.add_wrapper_with_key(WrappersMP.SAMPLER_SAMPLE, key, _sample)
        patched.add_wrapper_with_key(WrappersMP.APPLY_MODEL, key, _Apply(rows))
    except (AttributeError, TypeError, ValueError, RuntimeError) as exc:
        raise _error("、".join(name for name, _, _ in rows), exc) from exc
    return patched
