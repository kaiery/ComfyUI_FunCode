"""Two independent VIDEO inputs, with an interactive comparison UI and original outputs."""

from pathlib import Path
from uuid import uuid4

import av
import folder_paths
from comfy_api.latest import InputImpl, Types, io
from comfy_execution.graph_utils import ExecutionBlocker

from ..image.gallery_sources import fingerprint, gallery_root, resolve_file
from ..image.input_image_files import _input_path, file_version
from .compare_frames import COMPARE_FOLDER, tensor_sources
from .input_video_files import VideoFileError, input_video_path, list_input_video_paths
from .preview_video_node import _remux_preview


def _whole_file(video):
    # Only the complete source can be remuxed. A trimmed/cropped VIDEO must keep its edits.
    if not isinstance(video, InputImpl.VideoFromFile):
        return None
    if not all(hasattr(video, attr) for attr in ("get_stream_source", "get_active_trim_window", "get_active_crop_rect")):
        return None
    if any(video.get_active_trim_window()) or video.get_active_crop_rect() is not None:
        return None
    return video.get_stream_source()


def _frame_reference(source):
    """Allow exact frames from a non-browser codec without exposing absolute paths."""
    if isinstance(source, (str, Path)):
        for kind in ("input", "output"):
            root = gallery_root(kind)
            try:
                relative = Path(source).relative_to(root).as_posix()
                checked = input_video_path(root, relative)
                return {"type": kind, "filename": relative, "version": file_version(checked)}
            except (VideoFileError, ValueError, OSError):
                continue
    return None


def _copy_streams(file, destination):
    with av.open(file) as source:
        if not source.streams.video:
            raise ValueError("输入文件中没有视频流。")
        codec = source.streams.video[0].codec_context.name
        if codec in ("vp8", "vp9") or (codec == "av1" and "mp4" not in source.format.name):
            destination = destination.with_suffix(".webm")
        elif codec not in ("h264", "av1"):
            return None
        try:
            _remux_preview(source, destination, {})
        except (av.FFmpegError, ValueError):
            # For example, WebM cannot contain AAC audio.
            destination.unlink(missing_ok=True)
            return None
    return destination


def _preview(video):
    _, folder = _input_path(folder_paths.get_temp_directory(), COMPARE_FOLDER)
    Path(folder).mkdir(parents=True, exist_ok=True)
    path = Path(folder) / f"{uuid4().hex}.mp4"
    try:
        source = _whole_file(video)
        original = _copy_streams(source, path) if source is not None else None
        media = dict(type="temp", subfolder=COMPARE_FOLDER, encoded=not original)
        if original:
            path = original
        else:
            reference = _frame_reference(source)
            if reference:
                media["frame_source"] = reference
            video.save_to(str(path), format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264,
                          crf=15, metadata=None)
            if isinstance(video, InputImpl.VideoFromComponents):
                # Do not keep tensors alive beyond ComfyUI's own execution cache.
                tensor_sources[str(path)] = video.get_components().images
        return path, dict(media, filename=path.name)
    except BaseException:
        path.unlink(missing_ok=True)
        path.with_suffix(".webm").unlink(missing_ok=True)
        raise


class VideoCompareFunCodeNode(io.ComfyNode):
    DISPLAY_NAME = "Video Compare FunCode"

    @classmethod
    def define_schema(cls):
        options = ["", *list_input_video_paths(folder_paths.get_input_directory())]
        return io.Schema(
            node_id=cls.__name__, display_name=cls.DISPLAY_NAME, category="FunCode/Video",
            search_aliases=["视频对比", "对比视频", "video compare", "A/B", "ICAT"],
            description="同步播放、滑动、并排或 A/B 对比。暂停后逐帧检查。各路独立接线或从图库选片。",
            inputs=[
                io.Video.Input("video_a", optional=True, tooltip="参考视频。接线时优先使用此输入。"),
                io.Video.Input("video_b", optional=True, tooltip="对比视频。接线时优先使用此输入。"),
                *[io.Combo.Input(f"file_{side}", optional=True, socketless=True, default="", options=options.copy(),
                                 tooltip=f"{side.upper()} 未接线时，可从 Input 或 Output 选择视频。") for side in ("a", "b")],
            ],
            outputs=[io.Video.Output(name, display_name=name, tooltip="透传原视频，空侧不执行下游。")
                     for name in ("video_a", "video_b")],
            is_output_node=True,
        )

    @classmethod
    def validate_inputs(cls, video_a=..., video_b=..., file_a="", file_b=""):
        if video_a is ... and video_b is ... and not (file_a or file_b):
            return "请至少连接一路 VIDEO，或从 A / B 图库选择视频。"
        for side, video, file in (("A", video_a, file_a), ("B", video_b, file_b)):
            if video is ... and file:
                try:
                    resolve_file(file, input_video_path)
                except VideoFileError as error:
                    return f"{side} · {error}"
        return True

    @classmethod
    def fingerprint_inputs(cls, file_a="", file_b="", **inputs):
        stamps = []
        for side, file in (("a", file_a), ("b", file_b)):
            if f"video_{side}" not in inputs and file:
                stamps.append((side, *fingerprint(file, input_video_path)))
        return tuple(stamps) or None

    @classmethod
    def execute(cls, video_a=None, video_b=None, file_a="", file_b=""):
        media, outputs, created = [], [], {}
        try:
            for side, video, file in (("a", video_a, file_a), ("b", video_b, file_b)):
                if video is not None:
                    if id(video) not in created:
                        created[id(video)] = _preview(video)
                    item = created[id(video)][1]
                elif file:
                    kind, relative, path = resolve_file(file, input_video_path)
                    video = InputImpl.VideoFromFile(path)
                    folder, _, name = relative.rpartition("/")
                    item = dict(type=kind, subfolder=folder, filename=name, encoded=False)
                else:
                    outputs.append(ExecutionBlocker(None))
                    continue
                media.append(dict(side=side, **item))
                outputs.append(video)
            if not media:
                raise ValueError("请至少选择一路视频。")
            return io.NodeOutput(*outputs, ui={"compare_videos": media})
        except BaseException:
            for path, _ in created.values():
                path.unlink(missing_ok=True)
            raise
