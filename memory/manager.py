"""Native discovery for the manual panel. All actions require a button click."""


class MemoryManagerFunCodeNode:
    DISPLAY_NAME = "Memory Manager FunCode"
    CATEGORY = "FunCode/Utils"
    DESCRIPTION = "独立查看内存和显存用量。手动卸载模型或清除执行缓存，不随工作流运行。"
    SEARCH_ALIASES = ["显存管理", "内存管理", "卸载模型", "free vram", "unload models"]
    RETURN_TYPES = ()
    OUTPUT_NODE = False
    FUNCTION = "execute"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}

    def execute(self):
        # Even API clients that include this virtual panel cannot trigger cleanup.
        return ()
