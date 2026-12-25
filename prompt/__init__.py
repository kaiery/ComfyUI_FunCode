from .prompt_groups_node import PromptGroupsFunCodeNode
from .text_compare_node import TextCompareFunCodeNode

NODE_CLASS_MAPPINGS = {
    "PromptGroupsFunCodeNode": PromptGroupsFunCodeNode,
    "TextCompareFunCodeNode": TextCompareFunCodeNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "PromptGroupsFunCodeNode": "Prompt Groups FunCode",
    "TextCompareFunCodeNode": "Text Compare FunCode",
}
