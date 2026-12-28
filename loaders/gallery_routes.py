"""Model files are read-only. Mutations are limited to FunCode's gallery records."""

import asyncio
import json
import sqlite3

from aiohttp import web

from . import gallery_backup, gallery_store as store
from .lora_metadata import _cached_base, _header, automatic_metadata, base_model, unique_words
from .model_catalog import VIDEOS, _media_names, companions, embedding_text, list_models, path_key, resolve_model, stamp
from .model_materials import _identical, directory, gallery_media, materials, read, summary, versions
from .model_preview import _still, selected_artwork, thumbnail

CACHES = {"thumbnail": _still, "header": _header, "base": _cached_base, "media": _media_names,
          "materials": summary, "duplicates": _identical}


def _cache_info():
    counts = {name: fn.cache_info().currsize for name, fn in CACHES.items()}
    counts["index"] = store.base_count()
    return counts


def _describe(kind, name, model, edit):
    revision, fields = store.model_record(kind, name)
    profile = materials(model, edit)
    if kind == "loras":
        preferred = store.settings()["settings"]["triggerSource"]
        words, base, source = automatic_metadata(model, preferred, profile)
    else:
        words, base, source = [], base_model(model), ""
    info = model.stat()
    result = dict(size=info.st_size, modified=info.st_mtime, video=bool(next(companions(model, VIDEOS), None)),
                  triggers=fields.get("triggers") or words, base=fields.get("base") or base)
    if edit or profile["v2"]:
        result.update(modelName=profile.get("modelName"), modelVersionName=profile.get("modelVersionName"),
                      triggerStatus=profile.get("triggerStatus"),
                      triggerOrigin="manual" if fields.get("triggers") else source, warnings=profile["warnings"])
    if "weight" in fields or profile.get("recommendedWeight") is not None:
        result["suggestedWeight"] = fields.get("weight", profile.get("recommendedWeight"))
    if fields.get("alias"):
        result["alias"] = fields["alias"]
    if kind == "embeddings":
        result["embedding"] = embedding_text(name)
    if fields.get("base"):
        result["manualBase"] = True
    if fields.get("cover"):
        result["cover"] = fields["cover"]
        result["coverVideo"] = fields["coverVideo"]
        result["video"] |= fields["coverVideo"]
    if edit:
        media = gallery_media(model, profile, fields.get("cover"))
        folder = directory(model)
        if folder and not profile["v2"]:
            raw = read(folder / "example.txt")
            if raw:
                lines = raw.splitlines()
                if lines and lines[0].startswith(("触发词", "triggerWord:")):
                    lines.pop(0)
                profile["legacyExamples"] = "\n".join(lines).strip()
        result.update(revision=revision, fields=fields, automatic=dict(triggers=words, base=base, source=source),
                      media=media, profile=profile)
    return result


def _read(action, query, user):
    if action == "backup":
        return web.Response(body=gallery_backup.export_data(user), content_type="application/json",
                            headers={"Cache-Control": "private, no-store"})
    if action == "settings":
        return web.json_response({**store.settings(), "cache": _cache_info(), "defaults": store.DEFAULTS})
    if action == "presets":
        return web.json_response(dict(presets=store.presets(user), caseInsensitive=path_key("A") == "a"))
    if action == "curves":
        return web.json_response(dict(curves=store.curves(user), caseInsensitive=path_key("A") == "a"))
    if action == "list":
        result = list_models(query.get("tab"), query.get("kind"))
        store.decorate(result["items"], user)
        return web.json_response(result)
    kind, name = query.get("kind"), query.get("path")
    model = resolve_model(kind, name)
    if action in ("info", "details"):
        return web.json_response(_describe(kind, name, model, action == "details"))
    media = selected_artwork(model, query["media"]) if "media" in query else None
    if action == "thumbnail":
        edge = {"64": 128, "card": 448, "hover": 650, "detail": 1280}.get(query.get("size"), 448)
        data = _still(media, stamp(media), edge) if media else thumbnail(model, edge, query.get("cover"))
        if data is None:
            return web.Response(status=204)
        return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "private, no-cache"})
    video = media or next(companions(model, VIDEOS), None)
    if not video or video.suffix.lower() not in VIDEOS:
        raise FileNotFoundError
    return web.FileResponse(video, headers={"Cache-Control": "private, no-cache",
                                            "X-Content-Type-Options": "nosniff"})


def _bases(models):
    # The browser only requests these bounded batches when filtering by base.
    if not isinstance(models, list) or len(models) > 100:
        raise ValueError("每次最多读取 100 个基础模型。")
    entries = []
    for item in models:
        if not isinstance(item, dict):
            raise ValueError("模型参数无效。")
        kind, name = item.get("kind"), item.get("path")
        try:
            path = resolve_model(kind, name)
            version = stamp(path), stamp(path.with_suffix(".metadata.json")), versions(path)
            entries.append((store.model_key(kind, name), path, version))
        except OSError:
            entries.append((None, None, None))
    cached = store.cached_bases([key for key, _, _ in entries if key])
    result, fresh = [], []
    for key, path, version in entries:
        if not key:
            result.append("")
            continue
        stamp_id = json.dumps(version)
        if key in cached and cached[key][0] == stamp_id:
            result.append(cached[key][1])
            continue
        base = _cached_base(path, *version)
        fresh.append((key, stamp_id, base))
        result.append(base)
    try:
        store.remember_bases(fresh)
    except (OSError, sqlite3.Error):
        pass  # The in-memory cache also works on read-only installations.
    return result


def _edit(kind, name, model, data):
    fields = {key: store.text(data.get(key, ""), limit) for key, limit in
              (("alias", 150), ("base", 100), ("notes", 4096), ("cover", 32))}
    fields["triggers"] = unique_words([store.text(data.get("triggers", ""), 4096)]) if kind == "loras" else []
    if kind == "loras" and data.get("weight") is not None:
        fields["weight"] = store._number(data["weight"], -100, 100)
    if fields["cover"]:
        try:
            cover = selected_artwork(model, fields["cover"])
        except FileNotFoundError:
            raise store.Conflict("封面素材已变更，请重新读取或恢复自动封面。") from None
        fields["coverVideo"] = cover.suffix.lower() in VIDEOS
    revision = store.save_model(kind, name, fields, data.get("revision"))
    return dict(fields=fields, revision=revision)


def _index(models, triggers):
    if not isinstance(models, list) or len(models) > 100:
        raise ValueError("每次最多索引 100 个模型。")
    result = []
    preferred = store.settings()["settings"]["triggerSource"]
    for item in models:
        if not isinstance(item, dict):
            raise ValueError("模型参数无效。")
        kind, name = item.get("kind"), item.get("path")
        try:
            model = resolve_model(kind, name)
        except OSError:
            result.append({})
            continue
        profile = materials(model)
        entry = {key: profile.get(key) for key in ("modelName", "modelVersionName")}
        if triggers and kind == "loras":
            entry["detectedTriggers"] = automatic_metadata(model, preferred, profile)[0]
        result.append(entry)
    return result


def _post(action, data, user):
    if action in ("preview-import", "import"):
        return web.json_response(gallery_backup.restore(user, data, apply=action == "import"))
    if action == "index":
        return web.json_response(dict(items=_index(data.get("models"), data.get("triggers") is True)))
    if action == "bases":
        return web.json_response(dict(bases=_bases(data.get("models"))))
    if action == "clear-cache":
        store.clear_bases()
        for fn in CACHES.values():
            fn.cache_clear()
        return web.json_response(dict(cache=_cache_info()))
    if action == "settings":
        values = data.get("settings")
        revision = store.save_settings(values, data.get("revision"))
        return web.json_response(dict(settings=values, revision=revision))
    if action in ("preset", "delete-preset"):
        return web.json_response(dict(preset=store.save_preset(user, data, action == "delete-preset")))
    if action in ("curve", "delete-curve"):
        return web.json_response(dict(curve=store.save_curve(user, data, action == "delete-curve")))
    kind, name = data.get("kind"), data.get("path")
    model = resolve_model(kind, name)
    if action == "favorite":
        store.set_favorite(user, kind, name, data.get("favorite"))
        return web.json_response({"favorite": data["favorite"]})
    return web.json_response(_edit(kind, name, model, data))


def register_gallery_routes(server):
    scan = asyncio.Semaphore(1)
    decode = asyncio.Semaphore(3)
    details = asyncio.Semaphore(6)
    index = asyncio.Semaphore(1)
    transfers = asyncio.Semaphore(1)
    limits = {"list": scan, "thumbnail": decode, "bases": index, "index": index, "clear-cache": index,
              "backup": transfers, "preview-import": transfers, "import": transfers}
    routes = server.routes

    @routes.get("/funcode/models/{action:list|thumbnail|info|details|video|settings|presets|curves|backup}")
    @routes.post("/funcode/models/{action:favorite|edit|settings|preset|delete-preset|curve|delete-curve|clear-cache|bases|index|preview-import|import}")
    async def request_model(request):
        action = request.match_info["action"]
        try:
            user = server.user_manager.get_request_user_id(request) if action in (
                "list", "favorite", "presets", "preset", "delete-preset", "curves", "curve", "delete-curve",
                "backup", "preview-import", "import") else ""
            if request.method == "POST":
                if request.content_type != "application/json":
                    return web.json_response({"error": "需要 JSON 请求。"}, status=415)
                # Allow room for the confirmation token outside the backup.
                limit = gallery_backup.MAX_BYTES + 1024 if action in ("preview-import", "import") else 2 * 1024 * 1024
                raw = bytearray()
                async for chunk in request.content.iter_chunked(65536):
                    raw.extend(chunk)
                    if len(raw) > limit:
                        return web.json_response({"error": "数据过大。"}, status=413)
                data = await asyncio.to_thread(json.loads, raw)
                if not isinstance(data, dict):
                    raise ValueError("参数格式错误。")
                handler = _post
            else:
                data = dict(request.query)
                handler = _read
            async with limits.get(action, details):
                return await asyncio.to_thread(handler, action, data, user)
        except store.Conflict as exc:
            return web.json_response({"error": str(exc)}, status=409)
        except (TypeError, UnicodeError, RecursionError, json.JSONDecodeError):
            return web.json_response({"error": "请求格式错误。"}, status=400)
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except FileNotFoundError:
            return web.json_response({"error": "模型或预览文件未找到。"}, status=404)
        except KeyError:
            return web.json_response({"error": "未知的 ComfyUI 用户。"}, status=403)
        except (OSError, sqlite3.Error):
            return web.json_response({"error": "无法访问本地模型或图库数据，请检查文件和权限。"}, status=503)
