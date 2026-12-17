import logging

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

# 旧版 ComfyUI 缺少原生视频 API 时，其余 FunCode 节点仍可加载。
try:
    from comfy_api.latest import io, ui
    if not (hasattr(io, "Video") and hasattr(io, "DynamicCombo") and hasattr(ui, "PreviewVideo")):
        raise ImportError("请更新 ComfyUI，当前版本缺少原生视频或动态选项 API。")

    from server import PromptServer
    from .preview_video_node import PreviewVideoFunCodeNode
    from .gallery_routes import register_video_routes
except ImportError as error:
    logging.warning("FunCode: Preview Video FunCode 未加载，请检查 ComfyUI 视频依赖 (%s)", error)
else:
    name = PreviewVideoFunCodeNode.__name__
    NODE_CLASS_MAPPINGS[name] = PreviewVideoFunCodeNode
    NODE_DISPLAY_NAME_MAPPINGS[name] = PreviewVideoFunCodeNode.DISPLAY_NAME

    server = getattr(PromptServer, "instance", None)
    if server is not None:
        register_video_routes(server.routes)
        # 仅为旧 API 工作流迁移类型，节点列表只注册正式版。
        replacements = getattr(server, "node_replace_manager", None)
        if replacements is not None and hasattr(io, "NodeReplace"):
            widgets = ["include_workflow_metadata", "format", "codec", "filename", "file", "auto_save"]
            inputs = [*widgets, "video", "codec.encoding", "codec.encoding.crf"]
            replacements.register(io.NodeReplace(
                old_node_id="PreviewVideoV2FunCodeNode",
                new_node_id=name,
                old_widget_ids=widgets,
                input_mapping=[{"old_id": key, "new_id": key} for key in inputs],
                output_mapping=[{"old_idx": 0, "new_idx": 0}],
            ))

    # Preserve the existing preview and its migrations if comparison dependencies are missing.
    try:
        from .video_compare_node import VideoCompareFunCodeNode
        from .compare_frames import register_compare_routes
    except ImportError as error:
        logging.warning("FunCode: Video Compare FunCode 未加载，请检查 ComfyUI 视频依赖 (%s)", error)
    else:
        compare = VideoCompareFunCodeNode.__name__
        NODE_CLASS_MAPPINGS[compare] = VideoCompareFunCodeNode
        NODE_DISPLAY_NAME_MAPPINGS[compare] = VideoCompareFunCodeNode.DISPLAY_NAME
        if server is not None:
            register_compare_routes(server.routes)
