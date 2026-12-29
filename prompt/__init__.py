from .prompt_groups_node import PromptGroupsFunCodeNode
from .text_comments_node import TextCommentsFunCodeNode
from .text_compare_node import TextCompareFunCodeNode

NODE_CLASS_MAPPINGS = {
    "PromptGroupsFunCodeNode": PromptGroupsFunCodeNode,
    "TextCommentsFunCodeNode": TextCommentsFunCodeNode,
    "TextCompareFunCodeNode": TextCompareFunCodeNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "PromptGroupsFunCodeNode": "Prompt Groups FunCode",
    "TextCommentsFunCodeNode": "Text (Multiline Comments) FunCode",
    "TextCompareFunCodeNode": "Text Compare FunCode",
}
