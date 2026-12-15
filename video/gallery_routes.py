"""Local ComfyUI routes for the FunCode video gallery and preview."""

import asyncio
import logging

import av
import folder_paths
from aiohttp import web

from .input_video_files import (
    VideoFileError,
    delete_input_video,
    list_input_videos,
    rename_input_video,
    restore_input_video,
    video_info,
    video_thumbnail,
)


def register_video_routes(routes):
    thumbnail_slots = asyncio.Semaphore(3)

    async def run(operation, *args):
        try:
            data = await asyncio.to_thread(operation, folder_paths.get_input_directory(), *args)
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
        return await run(list_input_videos, request.query.get("directory", ""))

    @routes.get("/funcode/input_video/thumbnail")
    async def thumbnail(request):
        async with thumbnail_slots:
            return await run(video_thumbnail, request.query.get("filename"))

    @routes.get("/funcode/input_video/info")
    async def info(request):
        return await run(video_info, request.query.get("filename"))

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
        operation, fields = operations[request.match_info["action"]]
        return await run(operation, *(payload.get(key) for key in fields))
