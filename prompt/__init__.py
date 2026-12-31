from .prompt_groups_node import PromptGroupsFunCodeNode
from .text_comments_node import TextCommentsFunCodeNode, TextProFunCodeNode
from .text_compare_node import TextCompareFunCodeNode

NODE_CLASS_MAPPINGS = {
    "PromptGroupsFunCodeNode": PromptGroupsFunCodeNode,
    "TextCommentsFunCodeNode": TextCommentsFunCodeNode,
    "TextProFunCodeNode": TextProFunCodeNode,
    "TextCompareFunCodeNode": TextCompareFunCodeNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "PromptGroupsFunCodeNode": "Prompt Groups FunCode",
    "TextCommentsFunCodeNode": "Text FunCode",
    "TextProFunCodeNode": "Text Pro FunCode",
    "TextCompareFunCodeNode": "Text Compare FunCode",
}
