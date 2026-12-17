"""Display-time indexes and bounded, on-demand PNG decoding for Video Compare."""

import asyncio
import logging
import os
import re
import weakref
from array import array
from dataclasses import dataclass
from functools import lru_cache
from io import BytesIO
from itertools import pairwise

import av
import folder_paths
from aiohttp import web
from PIL import Image

from .input_video_files import VideoFileError, input_video_path

COMPARE_FOLDER = "funcode_video_compare"
tensor_sources = weakref.WeakValueDictionary()


def _path(kind, filename):
    if kind == "input":
        return input_video_path(folder_paths.get_input_directory(), filename)
    if kind == "temp" and re.fullmatch(r"[0-9a-f]{32}\.(mp4|webm)", filename or ""):
        return input_video_path(folder_paths.get_temp_directory(), f"{COMPARE_FOLDER}/{filename}")
    raise VideoFileError("无效的对比视频来源。")


@dataclass
class FrameIndex:
    pts: array
    unit: float
    fps: float
    duration: float
    width: int
    height: int
    sequential: bool

    def describe(self, version):
        # Most sources have a uniform frame interval. Only send a table for nonuniform PTS.
        step = self.pts[1] - self.pts[0] if len(self.pts) > 1 else 0
        uniform = all(p == self.pts[0] + i * step for i, p in enumerate(self.pts))
        times = None if uniform else [(p - self.pts[0]) * self.unit for p in self.pts]
        return dict(width=self.width, height=self.height, frames=len(self.pts), fps=self.fps,
                    duration=self.duration, interval=step * self.unit or self.duration,
                    times=times, version=version)


@lru_cache(maxsize=8)
def _index(path, version):
    """Demux only timestamps, in presentation order. Never retain a sequence of decoded images."""
    with av.open(path) as container:
        if not container.streams.video:
            raise VideoFileError("文件中没有视频流。", 422)
        stream = container.streams.video[0]
        unit = float(stream.time_base)
        fps = float(stream.average_rate or stream.guessed_rate or 0)
        packets = []
        last_pts = last_duration = None
        missing = False
        for packet in container.demux(stream):
            if not packet.size or packet.is_discard:
                continue
            if packet.pts is None:
                missing = True
                break
            packets.append(packet.pts)
            if last_pts is None or packet.pts > last_pts:
                last_pts, last_duration = packet.pts, packet.duration
        packets.sort()
        sequential = (missing or not packets or bool(stream.frames and stream.frames != len(packets))
                      or any(a == b for a, b in pairwise(packets)))
        pts = array("q", packets)
        if stream.duration and pts and (not last_duration or last_duration <= 0):
            last_duration = stream.duration - (pts[-1] - pts[0])

    with av.open(path) as container:
        frames = container.decode(video=0)
        first = next(frames, None)
        if first is None:
            raise VideoFileError("视频中没有可解码的画面。", 422)
        width, height = first.width, first.height
        if getattr(first, "rotation", 0) % 180:
            width, height = height, width
        # Some containers include hidden preroll, missing timestamps or multiple frames per packet.
        if sequential or first.pts != pts[0]:
            sequential = True
            pts = array("q", [first.pts or 0])
            last_duration = getattr(first, "duration", 0)
            for frame in frames:
                timestamp = frame.pts
                if timestamp is None or timestamp <= pts[-1]:
                    timestamp = pts[-1] + max(1, round(1 / ((fps or 25) * unit)))
                pts.append(timestamp)
                last_duration = getattr(frame, "duration", 0)
    tail = last_duration if last_duration and last_duration > 0 else (
        pts[-1] - pts[-2] if len(pts) > 1 else 1 / ((fps or 25) * unit))
    duration = (pts[-1] - pts[0] + tail) * unit
    return FrameIndex(pts, unit, fps or len(pts) / duration, duration, width, height, sequential)


def _to_image(frame):
    image = frame.to_image()
    angle = getattr(frame, "rotation", 0)
    return image.rotate(angle, expand=True) if angle else image


def _decode(path, index, number):
    target = index.pts[number]
    if not index.sequential:
        try:
            with av.open(path) as source:
                stream = source.streams.video[0]
                source.seek(target, stream=stream, backward=True)
                for frame in source.decode(stream):
                    if frame.pts == target:
                        return _to_image(frame)
                    if frame.pts is not None and frame.pts > target:
                        break
        except av.FFmpegError:
            pass
    # A failed seek must never be presented as an adjacent frame.
    with av.open(path) as source:
        for i, frame in enumerate(source.decode(video=0)):
            if i == number:
                return _to_image(frame)
    raise VideoFileError("无法定位该帧。", 422)


def file_version(path):
    stat = os.stat(path)
    return f"{stat.st_mtime_ns:x}-{stat.st_size:x}"


def _request(query, frame=False):
    path = _path(query.get("type"), query.get("filename"))
    version = file_version(path)
    if frame and query.get("version") != version:
        raise VideoFileError("文件已改变，请重新选片。", 409)
    index = _index(path, version)
    if not frame:
        return index.describe(version)
    number = int(query.get("frame", ""))
    if not 0 <= number < len(index.pts):
        raise VideoFileError("帧号超出视频范围。")
    images = tensor_sources.get(path)
    if images is not None and number < len(images):
        rgb = images[number, ..., :3].detach().mul(255).round().clamp(0, 255).byte().cpu().numpy()
        image = Image.fromarray(rgb)
        origin = "tensor"
    else:
        image = _decode(path, index, number)
        origin = "stream"
    buffer = BytesIO()
    image.save(buffer, format="PNG", compress_level=1)
    return buffer.getvalue(), origin


def register_compare_routes(routes):
    slots = asyncio.Semaphore(2)

    async def serve(request, frame):
        headers = {"Cache-Control": "no-store"}
        try:
            async with slots:
                data = await asyncio.to_thread(_request, dict(request.query), frame)
            if frame:
                body, origin = data
                headers["X-Frame-Source"] = origin
                return web.Response(body=body, content_type="image/png", headers=headers)
            return web.json_response(data, headers=headers)
        except VideoFileError as error:
            return web.json_response({"error": str(error)}, status=error.status)
        except FileNotFoundError:
            return web.json_response({"error": "视频已失效，请重新选择或运行。"}, status=404)
        except av.FFmpegError:
            return web.json_response({"error": "无法解码该视频。"}, status=422)
        except (ValueError, TypeError, OverflowError):
            return web.json_response({"error": "无效的视频或帧号。"}, status=400)
        except OSError:
            logging.exception("FunCode video comparison failed")
            return web.json_response({"error": "读取视频失败。"}, status=500)

    @routes.get("/funcode/video_compare/index")
    async def index(request):
        return await serve(request, False)

    @routes.get("/funcode/video_compare/frame")
    async def frame(request):
        return await serve(request, True)
