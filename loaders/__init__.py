from server import PromptServer

from .gallery_routes import register_gallery_routes
from .lora_stack_node import LoraStackModelOnlyFunCodeNode

NODE_CLASS_MAPPINGS = {"LoraStackModelOnlyFunCodeNode": LoraStackModelOnlyFunCodeNode}
NODE_DISPLAY_NAME_MAPPINGS = {"LoraStackModelOnlyFunCodeNode": "LoRA Stack Model Only FunCode"}

_server = getattr(PromptServer, "instance", None)
if _server is not None:
    register_gallery_routes(_server.routes)
