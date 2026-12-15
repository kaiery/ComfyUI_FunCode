"""Adapted from elgalardi/ComfyUI-PreviewVideo 1.2.3 (MIT, see LICENSE)."""

import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory

import av
import folder_paths
from comfy.cli_args import args
from comfy_api.latest import Input, InputImpl, Types, io, ui

from ..image.input_image_files import _input_path, _validate_component
from .input_video_files import VideoFileError, input_video_path, list_input_video_paths

PREVIEW_FOLDER = "funcode_preview_video"


def _filename_stem(value):
    # /view 拒绝含 ".." 的文件名。不同系统的路径分隔符都只取末段。
    name = (value or "").strip().replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r"\.(mp4|mkv|mov|webm)$", "", name, flags=re.I)
    name = re.sub(r'[<>:"|?*\x00-\x1f]|\.\.+', "_", name)
    name = name[:120].encode("utf-8")[:220].decode("utf-8", "ignore").strip(" .")
    return name or "ComfyUI_preview"


def _output_prefix(root, filename):
    value = (filename or "").strip().replace("\\", "/")
    parts = value.split("/")
    if value.startswith("/") or re.match(r"^[A-Za-z]:", value) or any(p in (".", "..") for p in parts):
        raise VideoFileError("filename 请使用 output 下的相对路径，例如 项目/镜头/成片。")
    if len(parts) > 1:
        # 与图库共用逐级校验，拒绝目录跳转和符号链接。
        _input_path(root, "/".join(parts[:-1]))
    parts[-1] = _filename_stem(parts[-1])
    return "/".join(parts)


def _reserve_preview(filename, width, height, extension, *, save=False):
    if save:
        root = folder_paths.get_output_directory()
        prefix = _output_prefix(root, filename)
    else:
        root = folder_paths.get_temp_directory()
        prefix = f"{PREVIEW_FOLDER}/{_filename_stem(filename)}"
    folder, stem, counter, subfolder, _ = folder_paths.get_save_image_path(prefix, root, width, height)
    subfolder = subfolder.replace("\\", "/")
    if save and subfolder and "%" in prefix:
        # ComfyUI 会将目录中的 %width% 等模板展开成实际路径。
        _input_path(root, subfolder)
    while True:
        path = Path(folder) / f"{stem}_{counter:05}_.{extension}"
        if save:
            _validate_component(path.name)
        try:
            path.touch(exist_ok=False)
            return path, subfolder
        except FileExistsError:
            counter += 1


def _remux_preview(source, output_path, metadata):
    # VHS 读取 MP4 的 ©cmt 或 WebM/MKV 的 COMMENT。由扩展名选择容器，音视频只复制一次。
    options = {"movflags": "faststart"} if output_path.suffix in (".mp4", ".mov") else {}
    with av.open(str(output_path), "w", options=options) as output:
        if metadata:
            output.metadata["comment"] = json.dumps(metadata)
        streams = {
            stream: output.add_stream_from_template(stream, opaque=True)
            for stream in source.streams
            if stream.codec_context is not None
        }
        for packet in source.demux():
            if packet.stream in streams and (packet.dts is not None or packet.pts is not None):
                packet.stream = streams[packet.stream]
                output.mux(packet)


def _save_preview(video, path, container, codec, crf, metadata):
    with TemporaryDirectory(dir=path.parent) as scratch:
        encoded = Path(scratch) / ("source" + path.suffix)
        video.save_to(str(encoded), format=container, codec=Types.VideoCodec(codec), crf=crf, metadata=None)
        with av.open(str(encoded)) as source:
            # VideoFromFile 即便传入 metadata=None 也会复制输入视频中的旧工作流。
            tags = {key.lower() for key in source.metadata}
            if metadata or tags.intersection({"workflow", "prompt", "extra_pnginfo", "comment"}):
                _remux_preview(source, path, metadata)
                return
        encoded.replace(path)


def _codec_input():
    crf = io.Float.Input(
        "crf", default=23.0, min=0.0, max=51.0, step=1.0,
        tooltip="数值越小，画质越高，临时文件通常越大。",
    )
    encoding = io.DynamicCombo.Input(
        "encoding", display_name="encoding mode", optional=True,
        options=[
            io.DynamicCombo.Option("auto", []),
            io.DynamicCombo.Option("re-encode", [crf]),
        ],
        tooltip="auto 尽可能复用原视频流。选择 re-encode 可指定 CRF。",
    )
    return io.DynamicCombo.Input(
        "codec",
        options=[
            io.DynamicCombo.Option("auto", []),
            io.DynamicCombo.Option("h264", [encoding]),
        ],
        tooltip="预览编码。WebM 请选择 auto。",
    )


class PreviewVideoFunCodeNode(io.ComfyNode):
    DISPLAY_NAME = "Preview Video FunCode"

    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id=cls.__name__,
            display_name=cls.DISPLAY_NAME,
            category="FunCode/Video",
            search_aliases=["视频预览", "预览视频", "video preview", "temporary video", "保存视频", "save video"],
            description="本地选片只预览。接入 VIDEO 后可点击左下角磁盘，从下次运行开始保存到 output。原视频可继续连接下游。",
            inputs=[
                io.Video.Input("video", optional=True, tooltip="接入 VIDEO 时优先预览上游，断开后使用下方所选文件。"),
                io.Combo.Input(
                    "file", optional=True, default="", socketless=True,
                    options=["", *list_input_video_paths(folder_paths.get_input_directory())],
                    tooltip="未连接 VIDEO 时，从 input 选择视频。Open Gallery 可浏览子目录。",
                ),
                io.Boolean.Input(
                    "include_workflow_metadata", display_name="embed workflow", default=True,
                    tooltip="在预览中嵌入工作流。安装 Video Helper Suite 后可拖回下载的 MP4 恢复工作流。",
                ),
                io.Combo.Input(
                    "format", options=Types.VideoContainer.as_input(), default="auto",
                    tooltip="预览容器格式。建议使用 auto 或 mp4，其他格式能否播放取决于浏览器。",
                ),
                _codec_input(),
                io.String.Input(
                    "filename", default="ComfyUI_preview",
                    tooltip=(
                        "相对 output 的文件名前缀。填「成片」保存在 output/，填「项目/成片」保存在 output/项目/。"
                        "支持 %date:yyyy-MM-dd% 等模板，自动添加编号和扩展名。"
                    ),
                ),
                # 保持原有控件顺序，左下角按钮只在接入 VIDEO 时控制此值。
                io.Boolean.Input(
                    "auto_save", optional=True, default=False, socketless=True, extra_dict={"hidden": True},
                ),
            ],
            hidden=[io.Hidden.prompt, io.Hidden.extra_pnginfo],
            is_output_node=True,
            outputs=[io.Video.Output("video", display_name="video", tooltip="未经预览编码修改的原始视频。")],
        )

    @classmethod
    def fingerprint_inputs(cls, file="", **inputs):
        # 自动保存时每次排队都需要一个新文件，即使上游返回缓存。
        if "video" in inputs and inputs.get("auto_save") is True:
            return float("nan")
        # 缓存检查阶段，连线的输入会以 None 传入，仍优先使用上游。
        if "video" in inputs or not file:
            return None
        stat = Path(input_video_path(folder_paths.get_input_directory(), file)).stat()
        return stat.st_mtime_ns, stat.st_size

    @classmethod
    def validate_inputs(cls, video=..., file=""):
        if video is not ...:
            return True
        if not file:
            return "请连接 VIDEO，或点击 Open Gallery 选择视频。"
        try:
            input_video_path(folder_paths.get_input_directory(), file)
        except VideoFileError as error:
            return str(error)
        return True

    @classmethod
    def execute(
        cls,
        video: Input.Video = None,
        include_workflow_metadata: bool = True,
        format: str = "auto",
        codec: io.DynamicCombo.Type = None,
        filename: str = "ComfyUI_preview",
        file: str = "",
        auto_save: bool = False,
    ) -> io.NodeOutput:
        # 先区分连线与本地文件。即使旧工作流或 API 带有已开启的开关，本地文件也只写临时预览。
        save = video is not None and auto_save is True
        if video is None:
            if not file:
                raise ValueError("请连接 VIDEO，或点击 Open Gallery 选择视频。")
            video = InputImpl.VideoFromFile(input_video_path(folder_paths.get_input_directory(), file))
        container = Types.VideoContainer("mp4" if format == "auto" else format)
        codec = codec or {"codec": "auto"}
        codec_name = codec["codec"]
        if format == "webm" and codec_name == "h264":
            raise ValueError("WebM 不支持 H.264，请将 codec 设为 auto 或将 format 设为 mp4。")
        encoding = codec.get("encoding") or {}
        crf = encoding.get("crf") if encoding.get("encoding") == "re-encode" else None

        width, height = video.get_dimensions()
        frames = video.get_frame_count()
        fps = float(video.get_frame_rate())
        info = {
            "width": width, "height": height, "frames": frames,
            "fps": fps, "duration": frames / fps if fps > 0 else 0,
        }
        metadata = {}
        if include_workflow_metadata and not args.disable_metadata and cls.hidden is not None:
            metadata.update(cls.hidden.extra_pnginfo or {})
            if cls.hidden.prompt is not None:
                metadata["prompt"] = json.dumps(cls.hidden.prompt)

        path, subfolder = _reserve_preview(
            filename, width, height, Types.VideoContainer.get_extension(container), save=save,
        )
        try:
            _save_preview(video, path, container, codec_name, crf, metadata)
        except BaseException:
            path.unlink(missing_ok=True)
            raise

        media = ui.SavedResult(path.name, subfolder, io.FolderType.output if save else io.FolderType.temp)
        preview = ui.PreviewVideo([media]).as_dict()
        preview["video_info"] = [info]
        return io.NodeOutput(video, ui=preview)
