from .load_image_node import LoadImageFunCodeNode
from .image_compare_node import ImageCompareFunCodeNode
from .empty_latent_node import EmptyLatentFunCodeNode
from .canvas_nodes import CanvasDataFunCodeNode, CanvasEditorFunCodeNode
from .smart_tile_planner_node import SmartTilePlannerFunCodeNode
from .auto_image_registration_node import AutoImageRegistration
from .h3_image_reference_conditioning_node import H3ImageReferenceConditioningFunCodeNode

NODE_CLASS_MAPPINGS = {
    "LoadImageFunCodeNode": LoadImageFunCodeNode,
    "ImageCompareFunCodeNode": ImageCompareFunCodeNode,
    "EmptyLatentFunCodeNode": EmptyLatentFunCodeNode,
    "CanvasDataFunCodeNode": CanvasDataFunCodeNode,
    "CanvasEditorFunCodeNode": CanvasEditorFunCodeNode,
    "SmartTilePlannerFunCodeNode": SmartTilePlannerFunCodeNode,
    "AutoImageRegistration": AutoImageRegistration,
    "H3ImageReferenceConditioningFunCodeNode": H3ImageReferenceConditioningFunCodeNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "LoadImageFunCodeNode": "Load Image FunCode",
    "ImageCompareFunCodeNode": "Compare Images FunCode",
    "EmptyLatentFunCodeNode": "Empty Latent FunCode",
    "CanvasDataFunCodeNode": "Canvas Data FunCode",
    "CanvasEditorFunCodeNode": "Canvas Editor FunCode",
    "SmartTilePlannerFunCodeNode": "智能分块规划 (Smart Tile Planner)",
    "AutoImageRegistration": "Auto Image Registration (自动图像配准)",
    "H3ImageReferenceConditioningFunCodeNode": "H3 Image 参考编码 (FunCode)",
}
