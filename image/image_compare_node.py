"""A/B previews and lossless, batch-aware IMAGE composition."""

import re

import torch
import torch.nn.functional as F


def _resize(batch, height, width):
    if batch.shape[1:3] == (height, width):
        return batch
    # Interpolate premultiplied colors so transparent pixels cannot bleed into edges.
    data = batch.movedim(-1, 1).float()
    rgba = data.shape[1] == 4
    if rgba:
        data = torch.cat((data[:, :3] * data[:, 3:], data[:, 3:]), dim=1)
    data = F.interpolate(data, size=(height, width), mode="bilinear", align_corners=False,
                         antialias=height < batch.shape[1] or width < batch.shape[2])
    if rgba:
        data[:, :3].div_(data[:, 3:].clamp_min(1e-10))
    return data.movedim(1, -1).to(batch.dtype)


def _fill(region, batch):
    # Broadcast the last frame into any spare rows without materializing a repeated batch.
    count, channels = len(batch), batch.shape[-1]
    region[:count, ..., :channels] = batch
    if channels < region.shape[-1]:
        region[:count, ..., channels:] = 1
    if count < len(region):
        region[count:] = region[count - 1:count]


def compose(a, b, layout):
    if a is None or not len(a):
        return b
    if b is None or not len(b):
        return a
    if any(x.ndim != 4 or x.shape[-1] not in (3, 4) or min(x.shape[1:3]) < 1 for x in (a, b)):
        raise ValueError("图像对比需要有效的 RGB 或 RGBA 图片")
    _, h, w, ca = a.shape
    _, bh, bw, cb = b.shape
    count = max(len(a), len(b))
    channels = max(ca, cb)
    b = b.to(a)
    # A locked split uses full image coordinates, independent of the viewport.
    split = re.fullmatch(r"分割 (左右|上下) (\d{1,5})", layout)
    if split:
        parts = int(split[2])
        if parts > 10000:
            raise ValueError("分割比例必须在 0% 到 100% 之间")
        if w * bh != bw * h:
            raise ValueError("当前分割需要 A、B 宽高比相同，请先对齐图片或选择普通拼接")
        dim = 2 if split[1] == "左右" else 1
        length = a.shape[dim]
        cut = (length * parts + 5000) // 10000
        out = a.new_empty((count, h, w, channels))
        if cut:
            _fill(out.narrow(dim, 0, cut), a.narrow(dim, 0, cut))
        if cut < length:
            _fill(out.narrow(dim, cut, length - cut),
                  _resize(b, h, w).narrow(dim, cut, length - cut))
        return out
    if layout not in ("横向 AB", "横向 BA", "竖向 AB", "竖向 BA"):
        raise ValueError("未知拼接方式，请重新选择")
    if layout.startswith("横向"):
        dim = 2
        b = _resize(b, h, max(1, round(bw * h / bh)))
        size = (h, w + b.shape[2])
    else:
        dim = 1
        b = _resize(b, max(1, round(bh * w / bw)), w)
        size = (h + b.shape[1], w)
    first, second = (a, b) if layout.endswith("AB") else (b, a)
    out = a.new_empty((count, *size, channels))
    left, right = out.split((first.shape[dim], second.shape[dim]), dim=dim)
    _fill(left, first)
    _fill(right, second)
    return out


class ImageCompareFunCodeNode:
    CATEGORY = "FunCode/Image"
    DESCRIPTION = "移动鼠标对比图像，独立翻页。IMAGE 按所选布局输出整批图像，短批次复用末张。"
    SEARCH_ALIASES = ["图像对比", "图片对比", "对比图像", "Image Compare", "A/B"]
    OUTPUT_NODE = True
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "compare"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "optional": {
            "image_a": ("IMAGE",),
            "image_b": ("IMAGE",),
            "layout": ("FUNCODE_IMAGE_LAYOUT", {"socketless": True, "default": "横向 AB"}),
        }}

    def compare(self, image_a=None, image_b=None, layout="横向 AB"):
        from comfy_execution.graph_utils import ExecutionBlocker
        from nodes import PreviewImage

        output = compose(image_a, image_b, layout)
        if output is None or not len(output):
            output = ExecutionBlocker(None)
        preview = PreviewImage()
        result = {}
        for side, batch in (("a", image_a), ("b", image_b)):
            images = []
            if batch is not None and len(batch):
                images = preview.save_images(batch, f"funcode.compare.{side}")["ui"]["images"]
            result[f"{side}_images"] = images
        return {"ui": result, "result": (output,)}
