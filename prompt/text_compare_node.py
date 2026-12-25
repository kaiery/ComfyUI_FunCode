"""Preview a pair of strings without changing the values sent downstream."""


class TextCompareFunCodeNode:
    CATEGORY = "FunCode/Prompt"
    DESCRIPTION = "运行后左右对比两段文本，红色表示删除，绿色表示新增。两侧可分别复制原文。"
    SEARCH_ALIASES = ["文本对比", "对比文本", "文字对比", "文本差异", "text diff"]
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("text_a", "text_b")
    OUTPUT_TOOLTIPS = ("左侧原文，不含差异标记。", "右侧原文，不含差异标记。")
    OUTPUT_NODE = True
    FUNCTION = "compare"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text_a": ("STRING", {"forceInput": True, "tooltip": "左侧 A，原始文本。"}),
                "text_b": ("STRING", {"forceInput": True, "tooltip": "右侧 B，对比文本。"}),
            }
        }

    def compare(self, text_a, text_b):
        # ComfyUI concatenates UI lists when mapping over a batch. Keep each pair together.
        return {"ui": {"text_pairs": [{"a": text_a, "b": text_b}]}, "result": (text_a, text_b)}
