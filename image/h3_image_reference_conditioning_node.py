import numpy as np
import torch


REFERENCE_SIZES = ["跟随分块", "1024", "1280", "1536", "1792", "2048"]


def _prepare_reference(cv, tile, vision_size):
    height, width = tile.shape[:2]
    if vision_size != "跟随分块":
        scale = int(vision_size) / min(width, height)
        ref_width, ref_height = (max(32, round(side * scale / 32) * 32) for side in (width, height))
        if max(ref_width, ref_height) < max(width, height):
            tile = cv.resize(tile, (ref_width, ref_height), interpolation=cv.INTER_CUBIC)

    height, width = tile.shape[:2]
    aligned = ((width + 31) // 32 * 32, (height + 31) // 32 * 32)
    if aligned != (width, height):
        tile = cv.resize(tile, aligned, interpolation=cv.INTER_CUBIC)
    return torch.from_numpy(np.clip(tile, 0, 1)).unsqueeze(0)


class H3ImageReferenceConditioningFunCodeNode:
    CATEGORY = "FunCode/Image"
    RETURN_TYPES = ("CONDITIONING", "LATENT")
    RETURN_NAMES = ("positive", "latent")
    FUNCTION = "encode"
    DESCRIPTION = "使用 MiniMax H3 Image 的原生视觉条件编码，并按所选尺寸直接编码 VAE 参考图。"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "clip": ("CLIP", {"tooltip": "连接 MiniMax H3 Image 对应的 Qwen 编码器，用于编码提示词和参考图。"}),
                "vae": ("VAE", {"tooltip": "连接 MiniMax H3 Image 的 VAE，按视觉编码尺寸生成参考 latent。"}),
                "image_reference": ("IMAGE", {"tooltip": "连接未经参考缩放的原始图块，每个列表项为一张图。"}),
                "prompt": ("STRING", {"default": "", "multiline": True, "dynamicPrompts": True,
                                       "tooltip": "用于逐块重绘的提示词，可描述需要保留的构图、颜色与期望画质。"}),
                "width": ("INT", {"default": 2048, "min": 32, "max": 16384, "step": 32,
                                  "tooltip": "采样输出宽度，与视觉编码尺寸独立。"}),
                "height": ("INT", {"default": 2048, "min": 32, "max": 16384, "step": 32,
                                   "tooltip": "采样输出高度，与视觉编码尺寸独立。"}),
                "视觉编码尺寸": (REFERENCE_SIZES, {"default": "1024", "tooltip":
                    "VAE 参考短边，仅缩小。跟随分块使用原始图块尺寸，参考图不足 32 倍数时向上对齐。"}),
            },
        }

    def encode(self, clip, vae, image_reference, prompt, width, height, 视觉编码尺寸="1024"):
        if any(side < 32 or side > 16384 or side % 32 for side in (width, height)):
            raise ValueError("H3 Image 参考编码的采样宽高须为 32–16384 内的 32 倍数。")
        if (image_reference.ndim != 4 or image_reference.shape[0] != 1
                or min(image_reference.shape[1:3]) < 1 or image_reference.shape[-1] < 3):
            raise ValueError("H3 Image 参考编码需要单张 RGB 图像或原生分块输出的 IMAGE List。")

        try:
            import cv2
        except ImportError as exc:
            raise RuntimeError("H3 Image 参考编码需要在 ComfyUI 的 Python 环境安装 OpenCV。") from exc
        from comfy_extras.nodes_minimax_h3 import MiniMaxH3ImageConditioning
        from node_helpers import conditioning_set_values

        tile = image_reference[0, ..., :3].detach().to(device="cpu", dtype=torch.float32).numpy()
        prepared = _prepare_reference(cv2, tile, 视觉编码尺寸)
        # Reuse the native Qwen path. Encode the VAE reference once at the selected size.
        native = MiniMaxH3ImageConditioning.execute(
            clip=clip, prompt=prompt, width=width, height=height, images={"image_0": prepared},
        )
        positive, latent = native.args
        reference_latent = vae.encode(prepared)
        positive = conditioning_set_values(positive, {"minimax_refs": [{
            "kind": "image",
            "latent_h": reference_latent.shape[-2],
            "latent_w": reference_latent.shape[-1],
            "latent": reference_latent,
        }]})
        return positive, latent
