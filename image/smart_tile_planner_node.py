from typing import NamedTuple


class TileAxis(NamedTuple):
    size: int
    count: int
    edge_overlap: int


def _tile_axis(length, size, overlap):
    size = min(length, size)
    remaining = length - size
    if remaining == 0:
        return TileAxis(size, 1, 0)

    # Match the native SplitImageToTileList stride and last-tile backshift.
    stride = round(max(size * 0.25, size - overlap))
    intervals = (remaining + stride - 1) // stride
    last_gap = remaining - (intervals - 1) * stride
    return TileAxis(size, intervals + 1, size - last_gap)


def _smart_axis(length, base):
    if base.count == 2 and base.edge_overlap * 2 >= base.size:
        return TileAxis(length, 1, 0)
    return base


class SmartTilePlannerFunCodeNode:
    CATEGORY = "FunCode/Image"
    RETURN_TYPES = ("INT", "INT", "INT", "INT", "INT", "STRING")
    RETURN_NAMES = ("tile_width", "tile_height", "overlap", "final_width", "final_height", "report")
    HAS_INTERMEDIATE_OUTPUT = True
    FUNCTION = "plan"
    DESCRIPTION = "按实际图像尺寸规划原生分块，横纵独立判断并显示最终布局。"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE", {"tooltip": "输入准备分块的图像。放大工作流应把缩放后的同一张图同时接到这里和原生 Split。"}),
                "candidate_size": ("INT", {"default": 3072, "min": 64, "max": 16384, "tooltip":
                    "宽、高共用的初始块尺寸。两轴各自判断，若某轴原本恰好切成两块且实际重叠达到该轴块尺寸的 50%，就沿该轴使用整图尺寸。最终块可能大于候选尺寸。"}),
                "overlap": ("INT", {"default": 256, "min": 0, "max": 4096, "tooltip":
                    "原生 Split 和 Merge 共用的重叠设置，单位为像素。末端图块会回移以覆盖图像边缘，实际重叠可在分块详情中查看。"}),
            },
            "optional": {
                "steps": ("INT", {"default": 0, "min": 0, "max": 10000,
                                  "tooltip": "用于计算总块数 × 单块采样步数。可连接与 KSampler 共用的步数。0 表示省略累计步数。"}),
            },
        }

    def plan(self, image, candidate_size, overlap, steps=0):
        height, width = image.shape[1:3]
        if not (1 <= width <= 32768 and 1 <= height <= 32768):
            raise ValueError("智能分块规划：图像宽高必须在 1–32768 像素之间。")
        if not (64 <= candidate_size <= 16384 and 0 <= overlap <= 4096):
            raise ValueError("智能分块规划：候选尺寸须为 64–16384，重叠须为 0–4096。")

        base_x = _tile_axis(width, candidate_size, overlap)
        base_y = _tile_axis(height, candidate_size, overlap)
        final_x = _smart_axis(width, base_x)
        final_y = _smart_axis(height, base_y)
        before = base_x.count * base_y.count
        after = final_x.count * final_y.count
        base_area = before * base_x.size * base_y.size
        final_area = after * final_x.size * final_y.size

        image_size = f"{width} × {height} px"
        tile_size = f"{final_x.size} × {final_y.size} px"
        layout = f"{final_y.count} 行 × {final_x.count} 列"
        details = [
            f"横向改单块 {'是' if final_x != base_x else '否'} ｜ 纵向改单块 {'是' if final_y != base_y else '否'}",
            f"分块布局 {base_y.count} 行 × {base_x.count} 列 → {layout}",
            f"总块数 {before} → {after}",
            f"右侧末端重叠 {base_x.edge_overlap} → {final_x.edge_overlap} px",
            f"底部末端重叠 {base_y.edge_overlap} → {final_y.edge_overlap} px",
            f"总图块像素面积减少 {1 - final_area / base_area:.1%}",
        ]
        if steps > 0:
            details.insert(3, f"累计采样步数 {before * steps} → {after * steps}（每块 {steps} 步）")
        detail_text = "\n".join(details)
        summary = f"输出图片尺寸 {image_size} ｜ 最终分块尺寸 {tile_size} ｜ {layout}"
        return {
            "ui": {"tile_plan": [{"image_size": image_size, "tile_size": tile_size,
                                   "layout": layout, "details": detail_text}]},
            "result": (final_x.size, final_y.size, overlap, width, height, f"{summary}\n{detail_text}"),
        }
