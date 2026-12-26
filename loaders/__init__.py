from server import PromptServer

from .gallery_routes import register_gallery_routes
from .lora_stack_node import LoraStackModelOnlyFunCodeNode
from .model_loaders import (CheckpointLoaderFunCodeNode, DiffusionModelLoaderFunCodeNode,
                            EmbeddingSelectorFunCodeNode)

NODE_CLASS_MAPPINGS = {
    "LoraStackModelOnlyFunCodeNode": LoraStackModelOnlyFunCodeNode,
    "CheckpointLoaderFunCodeNode": CheckpointLoaderFunCodeNode,
    "DiffusionModelLoaderFunCodeNode": DiffusionModelLoaderFunCodeNode,
    "EmbeddingSelectorFunCodeNode": EmbeddingSelectorFunCodeNode,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "LoraStackModelOnlyFunCodeNode": "LoRA Stack Model Only FunCode",
    "CheckpointLoaderFunCodeNode": "Checkpoint Loader FunCode",
    "DiffusionModelLoaderFunCodeNode": "Diffusion Model Loader FunCode",
    "EmbeddingSelectorFunCodeNode": "Embedding Selector FunCode",
}

_server = getattr(PromptServer, "instance", None)
if _server is not None:
    register_gallery_routes(_server)
