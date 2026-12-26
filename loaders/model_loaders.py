"""Single selections from the gallery. Keep native loader names and output order."""

from functools import lru_cache

from .model_catalog import embedding_text, relative_name, resolve_model, stamp


@lru_cache(maxsize=1)
def _weight_types():
    # The available precisions depend on ComfyUI. Avoid rescanning its UNET
    # directories each time the execution engine asks for our input schema.
    from nodes import UNETLoader
    return tuple(UNETLoader.INPUT_TYPES()["required"]["weight_dtype"][0])


class _ModelSelection:
    CATEGORY = "FunCode/Loaders"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            cls.FIELD: ("FUNCODE_MODEL_PICKER", {"default": "", "socketless": True,
                                                "tooltip": f"从模型库选择{cls.LABEL}。"}),
        }}

    @classmethod
    def _resolve(cls, value):
        if not value:
            raise ValueError(f"请先从模型库选择{cls.LABEL}。")
        name = relative_name(value)
        try:
            return name, resolve_model(cls.KIND, name)
        except FileNotFoundError:
            raise ValueError(f"在 {cls.KIND} 中找不到 {name}，请重新选择{cls.LABEL}。") from None

    @classmethod
    def VALIDATE_INPUTS(cls, **inputs):
        try:
            cls._resolve(inputs.get(cls.FIELD))
        except (ValueError, OSError) as error:
            return str(error)
        return True

    @classmethod
    def IS_CHANGED(cls, **inputs):
        # Detect in-place file replacements without hashing model weights.
        name, path = cls._resolve(inputs.get(cls.FIELD))
        return name, stamp(path)


class CheckpointLoaderFunCodeNode(_ModelSelection):
    KIND = "checkpoints"
    FIELD = "ckpt_name"
    LABEL = "完整 Checkpoint"
    DESCRIPTION = "从模型库选择完整 Checkpoint，加载模型、文本编码器和 VAE。"
    SEARCH_ALIASES = ["加载检查点", "完整模型", "Checkpoint Loader", "CKPT", "模型图库"]
    RETURN_TYPES = ("MODEL", "CLIP", "VAE")
    FUNCTION = "load_checkpoint"

    def load_checkpoint(self, ckpt_name):
        from nodes import CheckpointLoaderSimple

        name, _ = self._resolve(ckpt_name)
        model, clip, vae = CheckpointLoaderSimple().load_checkpoint(name)
        if model is None or clip is None or vae is None or getattr(vae, "first_stage_model", True) is None:
            raise ValueError(f"{name} 未能提供完整的 MODEL、CLIP 和 VAE。"
                             "若是独立扩散模型，请使用 Diffusion Model Loader FunCode。")
        return model, clip, vae


class DiffusionModelLoaderFunCodeNode(_ModelSelection):
    KIND = "diffusion_models"
    FIELD = "unet_name"
    LABEL = "扩散模型"
    DESCRIPTION = "选择 diffusion_models 或已注册的 unet 模型，使用原生精度选项加载 MODEL。"
    SEARCH_ALIASES = ["加载扩散模型", "UNET Loader", "Diffusion Model", "模型图库"]
    RETURN_TYPES = ("MODEL",)
    FUNCTION = "load_unet"

    @classmethod
    def INPUT_TYPES(cls):
        inputs = super().INPUT_TYPES()
        inputs["required"]["weight_dtype"] = (list(_weight_types()), {"default": "default"})
        return inputs

    @classmethod
    def VALIDATE_INPUTS(cls, unet_name="", weight_dtype="default"):
        if weight_dtype not in _weight_types():
            return "此版本的 ComfyUI 不支持所选的权重精度。"
        return super().VALIDATE_INPUTS(unet_name=unet_name)

    def load_unet(self, unet_name, weight_dtype="default"):
        from nodes import UNETLoader

        name, _ = self._resolve(unet_name)
        if weight_dtype not in _weight_types():
            raise ValueError("此版本的 ComfyUI 不支持所选的权重精度。")
        return UNETLoader().load_unet(name, weight_dtype)


class EmbeddingSelectorFunCodeNode(_ModelSelection):
    KIND = "embeddings"
    FIELD = "embedding_name"
    LABEL = "Embedding"
    DESCRIPTION = "从模型库选择 Embedding，输出可拼接到提示词中的 embedding:相对路径。"
    SEARCH_ALIASES = ["嵌入选择", "词嵌入", "Embedding Selector", "Textual Inversion", "模型图库"]
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("embedding",)
    FUNCTION = "select_embedding"

    @classmethod
    def IS_CHANGED(cls, embedding_name):
        name, path = cls._resolve(embedding_name)
        return embedding_text(name), stamp(path)

    def select_embedding(self, embedding_name):
        name, _ = self._resolve(embedding_name)
        return (embedding_text(name),)
