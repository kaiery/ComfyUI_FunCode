"""Local ComfyUI routes for the FunCode video gallery and preview."""

import asyncio
import logging

import av
import folder_paths
from aiohttp import web

from ..image.gallery_sources import gallery_listing, gallery_root, require_input
from ..image.input_image_files import file_version
from .input_video_files import (
    VideoFileError,
    delete_input_video,
    input_video_path,
    list_input_videos,
    rename_input_video,
    restore_input_video,
    video_info,
    video_thumbnail,
)


def _read_video(operation, query):
    kind = query.get("type", "input")
    root, filename = gallery_root(kind), query.get("filename")
    result = operation(root, filename)
    if operation is video_info and "type" in query:
        result.update(type=kind, version=file_version(input_video_path(root, filename)))
    return result


def register_video_routes(routes):
    thumbnail_slots = asyncio.Semaphore(3)

    async def run(operation, *args):
        try:
            data = await asyncio.to_thread(operation, *args)
            if isinstance(data, bytes):
                return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})
            return web.json_response(data, headers={"Cache-Control": "no-store"})
        except VideoFileError as error:
            return web.json_response({"error": str(error)}, status=error.status)
        except av.FFmpegError:
            return web.json_response({"error": "Cannot decode this video."}, status=422)
        except FileNotFoundError:
            return web.json_response({"error": "Video no longer exists. Refresh the gallery."}, status=404)
        except PermissionError:
            return web.json_response({"error": "Video is locked or permission was denied."}, status=403)
        except (ValueError, TypeError):
            return web.json_response({"error": "Invalid video request."}, status=400)
        except OSError:
            logging.exception("FunCode video gallery operation failed")
            return web.json_response({"error": "Video file operation failed. Check the ComfyUI log."}, status=500)

    @routes.get("/funcode/input_videos")
    async def listing(request):
        return await run(gallery_listing, dict(request.query), list_input_videos)

    @routes.get("/funcode/input_video/thumbnail")
    async def thumbnail(request):
        async with thumbnail_slots:
            return await run(_read_video, video_thumbnail, dict(request.query))

    @routes.get("/funcode/input_video/info")
    async def info(request):
        return await run(_read_video, video_info, dict(request.query))

    operations = {
        "rename": (rename_input_video, ("filename", "new_name")),
        "delete": (delete_input_video, ("filename",)),
        "restore": (restore_input_video, ("token",)),
    }

    @routes.post("/funcode/input_video/{action:rename|delete|restore}")
    async def file_action(request):
        try:
            payload = await request.json()
        except (ValueError, TypeError):
            payload = None
        if not isinstance(payload, dict):
            return web.json_response({"error": "Expected a JSON object."}, status=400)
        try:
            require_input(request.query, payload)
        except VideoFileError as error:
            return web.json_response({"error": str(error)}, status=error.status)
        operation, fields = operations[request.match_info["action"]]
        return await run(operation, folder_paths.get_input_directory(), *(payload.get(key) for key in fields))
