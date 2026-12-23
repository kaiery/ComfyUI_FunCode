import logging

from .manager import MemoryManagerFunCodeNode

NODE_CLASS_MAPPINGS = {MemoryManagerFunCodeNode.__name__: MemoryManagerFunCodeNode}
NODE_DISPLAY_NAME_MAPPINGS = {MemoryManagerFunCodeNode.__name__: MemoryManagerFunCodeNode.DISPLAY_NAME}

try:
    from comfy_api.latest import io
    if not hasattr(io, "MatchType"):
        raise ImportError("需要支持 MatchType 的 ComfyUI")
    from .cleanup import MemoryCleanupFunCodeNode
except ImportError as error:
    logging.warning("FunCode: Memory Cleanup FunCode 未加载 (%s)", error)
else:
    name = MemoryCleanupFunCodeNode.__name__
    NODE_CLASS_MAPPINGS[name] = MemoryCleanupFunCodeNode
    NODE_DISPLAY_NAME_MAPPINGS[name] = MemoryCleanupFunCodeNode.DISPLAY_NAME
