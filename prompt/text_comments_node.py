"""Multiline text with whole-line and trailing // comments."""

import re

_COMMENT = "// "  # A literal ASCII space is part of the marker.


class TextCommentsFunCodeNode:
    CATEGORY = "FunCode/Prompt"
    DESCRIPTION = "双斜杠后加半角空格即可注释整行或行尾。「// 文字」会被过滤，「//文字」原样保留。"
    SEARCH_ALIASES = ["多行文本", "文本注释", "注释文本", "提示词注释", "Text (Multiline)", "comments"]
    RETURN_TYPES = ("STRING",)
    FUNCTION = "filter_comments"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "value": ("STRING", {
                    "multiline": True,
                    "dynamicPrompts": False,
                    "default": "",
                    "placeholder": "示例：正文 // 注释（双斜杠后需加半角空格）",
                    "tooltip": cls.DESCRIPTION,
                }),
            }
        }

    def filter_comments(self, value):
        # Keep each separator only between retained lines, including empty lines.
        parts = re.split(r"(\r\n?|\n)", value)
        result = []
        for i in range(0, len(parts), 2):
            line = parts[i]
            marker = line.find(_COMMENT)
            if marker >= 0:
                line = line[:marker].rstrip()
                if not line:
                    continue
            if result:
                result.append(parts[i - 1])
            result.append(line)
        return ("".join(result),)


class TextProFunCodeNode(TextCommentsFunCodeNode):
    """The frontend stores other drafts in the workflow, outside the execution inputs."""

    DESCRIPTION = "多页提示词草稿。只输出当前页，自动过滤 // 后带半角空格的注释。Ctrl + / 切换行注释。"
    SEARCH_ALIASES = ["提示词草稿", "多页文本", "文本高级版", "多行文本", "文本注释", "drafts", "comments"]
