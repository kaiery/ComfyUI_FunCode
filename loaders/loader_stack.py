"""Gallery loaders with a MODEL-only stack and a separate, unpatched branch."""

from .lora_stack_node import LoraStackModelOnlyFunCodeNode
from .model_catalog import stamp
from .model_loaders import CheckpointLoaderFunCodeNode, DiffusionModelLoaderFunCodeNode


class _LoaderStack(LoraStackModelOnlyFunCodeNode):
    FUNCTION = "load_stack"
    LOADER = None
    COMPONENTS = ()
    OUTPUT_TOOLTIPS = (*LoraStackModelOnlyFunCodeNode.OUTPUT_TOOLTIPS, "本节点应用 LoRA 前的模型，保留上游处理。")

    def __init__(self):
        self._source = None

    @classmethod
    def INPUT_TYPES(cls):
        stack = super().INPUT_TYPES()
        inputs = {
            "model": ("MODEL", {"forceInput": True, "tooltip": "接线后使用上游 MODEL，断开后恢复本地选择。"}),
            "lora_stack": stack["optional"]["lora_stack"],
        }
        for name in cls.COMPONENTS:
            inputs[name] = (name.upper(), {"forceInput": True, "tooltip": "外接 MODEL 时原样传递，不应用 LoRA。"})
        inputs.update(cls.LOADER.INPUT_TYPES()["required"])
        inputs["stack_config"] = stack["optional"]["stack_config"]
        return {"required": {}, "optional": inputs, "hidden": stack["hidden"]}

    @classmethod
    def _selection(cls, inputs):
        if any(name in inputs for name in cls.COMPONENTS):
            raise ValueError("外接 CLIP 或 VAE 时请同时接入 MODEL，或断开外接组件以使用完整 Checkpoint。")
        values = {cls.LOADER.FIELD: inputs.get(cls.LOADER.FIELD, "")}
        if cls.LOADER is DiffusionModelLoaderFunCodeNode:
            values["weight_dtype"] = inputs.get("weight_dtype", "default")
        return values

    @classmethod
    def VALIDATE_INPUTS(cls, stack_config="{}", **inputs):
        result = super().VALIDATE_INPUTS(stack_config)
        # At validation / fingerprint time a connected input is present but None.
        if result is not True or "model" in inputs:
            return result
        try:
            selection = cls._selection(inputs)
        except ValueError as error:
            return str(error)
        # A linked precision is checked by the native loader once its value is known.
        if "weight_dtype" in selection and selection["weight_dtype"] is None:
            del selection["weight_dtype"]
        return cls.LOADER.VALIDATE_INPUTS(**selection)

    @classmethod
    def _source_key(cls, values):
        name, path = cls.LOADER._resolve(values[cls.LOADER.FIELD])
        return name, str(path), stamp(path), values.get("weight_dtype")

    @classmethod
    def IS_CHANGED(cls, stack_config="{}", **inputs):
        source = None if "model" in inputs else cls._source_key(cls._selection(inputs))
        return source, super().IS_CHANGED(stack_config, **inputs)

    def _load(self, values):
        # One raw source per ComfyUI node instance, never one patcher per LoRA
        # combination. Drop the old reference before allocating a replacement.
        key = self._source_key(values)
        if self._source is None or self._source[0] != key:
            self._source = None
            loader = self.LOADER()
            self._source = key, getattr(loader, loader.FUNCTION)(**values)
        return self._source[1]

    def load_stack(self, stack_config="{}", lora_stack=None, unique_id=None, **inputs):
        if "model" in inputs:
            self._source = None
            base = inputs["model"]
            if base is None:
                raise ValueError("上游没有提供有效的 MODEL。")
            components = tuple(_passthrough(inputs, name) for name in self.COMPONENTS)
        else:
            base, *components = self._load(self._selection(inputs))

        output = self.apply_stack(base, lora_stack, stack_config, unique_id)
        model, triggers, tags = output["result"]
        return {"ui": output["ui"], "result": (model, *components, triggers, tags, base)}


def _passthrough(inputs, name):
    if inputs.get(name) is not None:
        return inputs[name]
    # An absent component only affects the branch that actually consumes it.
    from comfy_execution.graph_utils import ExecutionBlocker
    return ExecutionBlocker(f"正在使用外接 MODEL，请同时连接所需的 {name.upper()} 输入。")


class DiffusionLoraStackFunCodeNode(_LoaderStack):
    LOADER = DiffusionModelLoaderFunCodeNode
    DESCRIPTION = "从图库选择扩散模型及加载精度，或连接外部 MODEL。LoRA 仅应用于 model，base_model 保留叠加前的模型。"
    SEARCH_ALIASES = ["扩散模型与 LoRA 栈", "扩散模型加载器", "Diffusion Model Loader", "UNET LoRA Stack"]
    RETURN_TYPES = ("MODEL", "STRING", "STRING", "MODEL")
    RETURN_NAMES = ("model", "trigger_word", "loaded_loras", "base_model")


class CheckpointLoraStackFunCodeNode(_LoaderStack):
    LOADER = CheckpointLoaderFunCodeNode
    COMPONENTS = ("clip", "vae")
    DESCRIPTION = "加载完整 Checkpoint，LoRA 仅作用于 MODEL。外接 MODEL 时可同时接入要透传的 CLIP 和 VAE。"
    SEARCH_ALIASES = ["检查点与 LoRA 栈", "完整模型加载器", "Checkpoint Loader", "CKPT LoRA Stack"]
    RETURN_TYPES = ("MODEL", "CLIP", "VAE", "STRING", "STRING", "MODEL")
    RETURN_NAMES = ("model", "clip", "vae", "trigger_word", "loaded_loras", "base_model")
    OUTPUT_TOOLTIPS = (_LoaderStack.OUTPUT_TOOLTIPS[0], "原始 CLIP，不应用 LoRA。", "原始 VAE。",
                       *_LoaderStack.OUTPUT_TOOLTIPS[1:])
