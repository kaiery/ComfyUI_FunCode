"""Read-only endpoints shared by FunCode model browsers."""

import asyncio

from aiohttp import web

from .lora_metadata import read_metadata
from .model_catalog import VIDEOS, companions, list_models, resolve_model
from .model_preview import thumbnail


def _read(action, query):
    if action == "list":
        return web.json_response(list_models(query.get("tab")))
    kind, name = query.get("kind"), query.get("path")
    model = resolve_model(kind, name)
    if action == "thumbnail":
        edge = {"64": 128, "card": 448, "hover": 650}.get(query.get("size"), 448)
        data = thumbnail(model, edge)
        if data is None:
            return web.Response(status=204)
        return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "private, no-cache"})
    video = next(companions(model, VIDEOS), None)
    if action == "video":
        if not video:
            raise FileNotFoundError
        return web.FileResponse(video, headers={"Cache-Control": "private, no-cache",
                                                "X-Content-Type-Options": "nosniff"})
    words, base = read_metadata(model) if kind == "loras" else ([], "")
    info = model.stat()
    return web.json_response(dict(size=info.st_size, modified=info.st_mtime, video=bool(video),
                                  triggers=words, base=base))


def register_gallery_routes(routes):
    scan = asyncio.Semaphore(1)
    decode = asyncio.Semaphore(3)
    details = asyncio.Semaphore(6)

    @routes.get("/funcode/models/{action:list|thumbnail|info|video}")
    async def request_model(request):
        action = request.match_info["action"]
        limit = scan if action == "list" else decode if action == "thumbnail" else details
        try:
            async with limit:
                return await asyncio.to_thread(_read, action, dict(request.query))
        except (ValueError, TypeError) as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except FileNotFoundError:
            return web.json_response({"error": "模型或预览文件未找到。"}, status=404)
        except OSError:
            return web.json_response({"error": "无法读取本地模型或预览文件。"}, status=403)
