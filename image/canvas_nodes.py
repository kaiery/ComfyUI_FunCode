import os
import json
import base64
import hashlib
import logging
from io import BytesIO
from threading import Event, Lock
from uuid import uuid4

import numpy as np
import torch
from PIL import Image
import folder_paths


_CANVAS_TIMEOUT = 30
_canvas_lock = Lock()
_waiting = {}


try:
    import aiohttp.web
    from server import PromptServer

    if not hasattr(PromptServer.instance, '_funcode_canvas_storage'):
        PromptServer.instance._funcode_canvas_storage = {}

    @PromptServer.instance.routes.post("/funcode/canvas_export")
    async def funcode_canvas_export(request):
        data = await request.json()
        node_id = str(data.get("node_id", ""))
        request_id = data.get("request_id")
        storage = PromptServer.instance._funcode_canvas_storage
        with _canvas_lock:
            pending = _waiting.get(node_id)
            if request_id and (not pending or request_id != pending["id"] or pending["event"].is_set()):
                return aiohttp.web.json_response({"status": "expired"}, status=409)
            # A debounced edit may finish after a new job starts. It is not
            # that job's reply. Only legacy clients lack a request id.
            reply = pending if pending and (request_id or pending["legacy"]) else None
            if not reply and node_id not in storage:
                return aiohttp.web.json_response({"status": "not_loaded"}, status=409)
            if data.get("error"):
                if not reply or not request_id:
                    return aiohttp.web.json_response({"status": "error"}, status=400)
                reply["error"] = str(data["error"])[:240]
                reply["event"].set()
                return aiohttp.web.json_response({"status": "ok"})

        image_b64 = data.get("image_b64")
        try:
            if not isinstance(image_b64, str) or not image_b64:
                raise ValueError("Missing PNG")
            img_bytes = base64.b64decode(image_b64.partition(",")[2] if "," in image_b64 else image_b64)
            with Image.open(BytesIO(img_bytes)) as img:
                arr = np.array(img.convert("RGB"), dtype=np.float32) / 255.0
                tensor = torch.from_numpy(arr)[None,]
        except (ValueError, OSError, Image.DecompressionBombError):
            if reply:
                reply["error"] = "浏览器回传的画布图片无法解码，请检查画布尺寸后重试。"
                reply["event"].set()
            return aiohttp.web.json_response({"status": "invalid_image"}, status=400)

        revision = uuid4().hex
        with _canvas_lock:
            if reply and (_waiting.get(node_id) is not reply or reply["event"].is_set()):
                return aiohttp.web.json_response({"status": "expired"}, status=409)
            payload = data.get("payload")
            if not isinstance(payload, dict):
                payload = (reply or storage.get(node_id, {})).get("payload")
            storage[node_id] = {"image": tensor, "payload": payload, "revision": revision}
            if reply:
                reply["image"] = tensor
                reply["event"].set()
        return aiohttp.web.json_response({"status": "ok", "revision": revision})

    @PromptServer.instance.routes.get("/funcode/canvas_request")
    async def funcode_canvas_request(request):
        # The websocket only needs to carry the request id. A browser that
        # missed that notification can retrieve its pending work over HTTP.
        with _canvas_lock:
            job = _waiting.get(request.query.get("node_id"))
            if not job or job["event"].is_set():
                return aiohttp.web.json_response({"pending": False})
            ticket = request.query.get("request_id")
            if ticket:
                if ticket != job["id"]:
                    return aiohttp.web.json_response({"pending": False})
            elif not job["client_id"] or request.query.get("client_id") != job["client_id"]:
                return aiohttp.web.json_response({"pending": False})
        return aiohttp.web.json_response({
            "pending": True, "request_id": job["id"], "canvas_data": job["payload"],
        })

    @PromptServer.instance.routes.post("/funcode/canvas_save")
    async def funcode_canvas_save(request):
        data = await request.json()
        image_b64 = data.get('image_b64')
        filename = data.get('filename') or "canvas.png"
        if not image_b64:
            return aiohttp.web.json_response({"status": "error"}, status=400)
        if ',' in image_b64:
            image_b64 = image_b64.split(',')[1]
        try:
            img_bytes = base64.b64decode(image_b64)
            img = Image.open(BytesIO(img_bytes))
        except Exception:
            return aiohttp.web.json_response({"status": "error"}, status=400)
        input_dir = folder_paths.get_input_directory()
        target_dir = os.path.join(input_dir, "FunCodeCanvas")
        os.makedirs(target_dir, exist_ok=True)
        safe_name = os.path.basename(filename)
        path = os.path.join(target_dir, safe_name)
        try:
            img.save(path, format="PNG")
        except Exception:
            return aiohttp.web.json_response({"status": "error"}, status=500)
        return aiohttp.web.json_response({"status": "ok", "path": f"FunCodeCanvas/{safe_name}"})

    @PromptServer.instance.routes.get("/funcode/canvas_list")
    async def funcode_canvas_list(request):
        input_dir = folder_paths.get_input_directory()
        target_dir = os.path.join(input_dir, "FunCodeCanvas")
        if not os.path.isdir(target_dir):
            return aiohttp.web.json_response({"files": []})
        exts = {'.png', '.jpg', '.jpeg', '.bmp', '.webp', '.tiff', '.gif'}
        names = []
        for f in os.listdir(target_dir):
            p = os.path.join(target_dir, f)
            if os.path.isfile(p) and os.path.splitext(f)[1].lower() in exts:
                names.append(f"FunCodeCanvas/{f}")
        return aiohttp.web.json_response({"files": sorted(names)})

    @PromptServer.instance.routes.get("/funcode/canvas_payload")
    async def funcode_canvas_payload(request):
        node_id = request.query.get('node_id')
        if not node_id:
            return aiohttp.web.json_response({"status": "error"}, status=400)
        storage = PromptServer.instance._funcode_canvas_storage
        info = storage.get(node_id)
        payload = info.get("payload") if info else None
        return aiohttp.web.json_response({"status": "ok", "payload": payload})
except (ImportError, AttributeError):
    logging.exception("Canvas Editor FunCode: could not register canvas routes")


def _tensor_to_image_data(t):
    if len(t.shape) == 3:
        t = t.unsqueeze(0)
    arr = np.clip(t[0].cpu().numpy() * 255, 0, 255).astype(np.uint8)
    if arr.shape[-1] == 1:
        arr = np.repeat(arr, 3, axis=-1)
    buf = BytesIO()
    Image.fromarray(arr).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    return (
        "data:image/png;base64," + base64.b64encode(png_bytes).decode("utf-8"),
        hashlib.sha256(png_bytes).hexdigest(),
    )

_REPLACEMENT_POLICIES = {"reset", "preserve_visual_size", "preserve_transform"}


def _normalize_replacement_policy(value):
    return value if value in _REPLACEMENT_POLICIES else "reset"


def _same_layer_content(layer, previous_layer):
    content_id = layer.get("contentId")
    previous_content_id = previous_layer.get("contentId")
    if isinstance(content_id, str) and isinstance(previous_content_id, str):
        return content_id == previous_content_id
    image = layer.get("image")
    previous_image = previous_layer.get("image")
    return isinstance(image, str) and image == previous_image


def _same_canvas_inputs(current, saved):
    # Match source images, not user-adjustable transforms or canvas size.
    if not isinstance(saved, dict):
        return False
    current = current or {}
    background, old_background = current.get("background"), saved.get("background")
    if (background is None) != (old_background is None):
        return False
    if background is not None and (
        not isinstance(background, dict) or not isinstance(old_background, dict)
        or not _same_layer_content(background, old_background)
    ):
        return False
    layers, old_layers = current.get("layers", []), saved.get("layers", [])
    if not isinstance(layers, list) or not isinstance(old_layers, list):
        return False
    return len(layers) == len(old_layers) and all(
        isinstance(layer, dict) and isinstance(old, dict)
        and layer.get("id") == old.get("id") and _same_layer_content(layer, old)
        for layer, old in zip(layers, old_layers)
    )


def _preserve_visual_size(transform, old_size, new_size):
    if not all(isinstance(value, dict) for value in (transform, old_size, new_size)):
        return transform.copy()
    try:
        old_width = float(old_size["width"])
        old_height = float(old_size["height"])
        new_width = float(new_size["width"])
        new_height = float(new_size["height"])
        old_scale_x = float(transform.get("scaleX", 1))
        old_scale_y = float(transform.get("scaleY", 1))
    except (KeyError, TypeError, ValueError):
        return transform.copy()
    if min(old_width, old_height, new_width, new_height, old_scale_x, old_scale_y) <= 0:
        return transform.copy()
    result = transform.copy()
    result["scaleX"] = old_width * old_scale_x / new_width
    result["scaleY"] = old_height * old_scale_y / new_height
    return result


def _merge_layer_transforms(payload, previous_payload):
    if not isinstance(payload, dict):
        return payload
    if not isinstance(previous_payload, dict):
        return payload

    replacement_policy = _normalize_replacement_policy(
        previous_payload.get("replacementPolicy", payload.get("replacementPolicy"))
    )
    payload["replacementPolicy"] = replacement_policy

    previous_color = previous_payload.get("backgroundColor")
    if isinstance(previous_color, str):
        payload["backgroundColor"] = previous_color

    previous_size = previous_payload.get("canvasSize")
    new_background = payload.get("background")
    previous_background = previous_payload.get("background")
    new_background_size = new_background.get("size") if isinstance(new_background, dict) else None
    previous_background_size = previous_background.get("size") if isinstance(previous_background, dict) else None
    background_size_changed = (
        (isinstance(new_background, dict) and not isinstance(previous_background, dict))
        or (
            isinstance(new_background_size, dict)
            and isinstance(previous_background_size, dict)
            and new_background_size != previous_background_size
        )
    )
    if isinstance(previous_size, dict) and not background_size_changed:
        payload["canvasSize"] = previous_size

    layers = payload.get("layers")
    prev_layers = previous_payload.get("layers")
    if not isinstance(layers, list) or not isinstance(prev_layers, list):
        return payload
    previous_layers_by_id = {}
    for layer in prev_layers:
        if not isinstance(layer, dict):
            continue
        lid = layer.get("id")
        if lid is not None:
            previous_layers_by_id[str(lid)] = layer
    for layer in layers:
        if not isinstance(layer, dict):
            continue
        lid = layer.get("id")
        if lid is None:
            continue
        previous_layer = previous_layers_by_id.get(str(lid))
        if not isinstance(previous_layer, dict):
            continue
        prev_transform = previous_layer.get("transform")
        if not isinstance(prev_transform, dict):
            continue
        if _same_layer_content(layer, previous_layer) or replacement_policy == "preserve_transform":
            layer["transform"] = prev_transform.copy()
        elif replacement_policy == "preserve_visual_size":
            layer["transform"] = _preserve_visual_size(
                prev_transform,
                previous_layer.get("size"),
                layer.get("size"),
            )
    return payload


class CanvasDataFunCodeNode:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "bg_image": ("IMAGE",),
                "overlay1": ("IMAGE",),
                "overlay2": ("IMAGE",),
                "overlay3": ("IMAGE",),
                "overlay4": ("IMAGE",),
                "overlay5": ("IMAGE",),
                "overlay6": ("IMAGE",),
                "overlay7": ("IMAGE",),
                "overlay8": ("IMAGE",),
                "overlay9": ("IMAGE",),
                "overlay10": ("IMAGE",),
            }
        }

    CATEGORY = "FunCode/Canvas"
    RETURN_TYPES = ("CANVAS_DATA",)
    RETURN_NAMES = ("canvas_data",)
    FUNCTION = "build"

    def build(self, bg_image=None, **kwargs):
        data = {
            "background": None,
            "layers": [],
        }
        if bg_image is not None:
            bi, background_content_id = _tensor_to_image_data(bg_image)
            h = int(bg_image.shape[1])
            w = int(bg_image.shape[2])
            data["background"] = {
                "id": 0,
                "image": bi,
                "contentId": background_content_id,
                "size": {"height": h, "width": w},
            }
            data["canvasSize"] = {"height": h, "width": w}
        for k, v in kwargs.items():
            if v is None:
                continue
            if not k.startswith("overlay"):
                continue
            # Handle both "overlay_1" (legacy) and "overlay1" (new) just in case, 
            # but strictly we are moving to "overlay1"
            try:
                if "_" in k:
                    lid = int(k.split("_")[1])
                else:
                    lid = int(k.replace("overlay", ""))
            except ValueError:
                continue
                
            vi, content_id = _tensor_to_image_data(v)
            lh = int(v.shape[1])
            lw = int(v.shape[2])
            data["layers"].append({
                "id": lid,
                "image": vi,
                "contentId": content_id,
                "size": {"height": lh, "width": lw},
            })
        data["layers"].sort(key=lambda x: x["id"])
        return (json.dumps(data),)


class CanvasEditorFunCodeNode:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "hidden": {"unique_id": "UNIQUE_ID", "canvas_revision": "STRING"},
            "optional": {
                "canvas_data": ("CANVAS_DATA", {"forceInput": True}),
            }
        }

    CATEGORY = "FunCode/Canvas"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("image",)
    FUNCTION = "canvas_execute"
    OUTPUT_NODE = True

    @classmethod
    def IS_CHANGED(cls, unique_id, canvas_revision=None, **kwargs):
        # ComfyUI also keys its cache on the upstream graph. A manual load,
        # a pending edit or a different browser must always contact the editor.
        info = PromptServer.instance._funcode_canvas_storage.get(str(unique_id))
        if canvas_revision and info and canvas_revision == info.get("revision"):
            return canvas_revision
        return float("nan")

    def canvas_execute(self, unique_id, canvas_data=None, canvas_revision=None):
        node_id = str(unique_id)
        server = PromptServer.instance
        storage = server._funcode_canvas_storage
        label = f"Canvas Editor FunCode #{node_id}"
        try:
            payload = json.loads(canvas_data) if canvas_data else None
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{label} 无法解析画布数据，请重新载入上游图像。") from exc
        if payload is not None and not isinstance(payload, dict):
            raise ValueError(f"{label} 收到无效的画布数据，请重新载入上游图像。")

        with _canvas_lock:
            previous = storage.get(node_id, {})
            # Only reuse an acknowledged composite of this exact edit AND
            # these inputs. A node number alone is shared across workflows.
            if (canvas_revision and canvas_revision == previous.get("revision")
                    and previous.get("image") is not None
                    and _same_canvas_inputs(payload, previous.get("payload"))):
                return (previous["image"],)
            if node_id in _waiting:
                raise RuntimeError(f"{label} 已在等待上一次合成，请稍后重试。")
            job = {
                "id": uuid4().hex,
                "client_id": getattr(server, "client_id", None) or None,
                "legacy": canvas_revision is None,
                "event": Event(),
                "payload": _merge_layer_transforms(payload, previous.get("payload")),
            }
            _waiting[node_id] = job

        try:
            message = {"node_id": node_id, "request_id": job["id"]}
            if job["legacy"]:
                message["canvas_data"] = job["payload"]
            if not job["client_id"] and not getattr(server, "sockets", True):
                raise RuntimeError(f"{label} 没有已连接的画布页面，请在浏览器中打开工作流后重试。")
            server.send_sync("funcode_canvas_update", message, job["client_id"])
            # Re-notify once after a transient disconnect. The same ticket
            # deduplicates the retry. Keep the original total wait budget.
            remaining = _CANVAS_TIMEOUT
            if not job["legacy"] and remaining > 3:
                if not job["event"].wait(timeout=3):
                    server.send_sync("funcode_canvas_update", message, job["client_id"])
                remaining -= 3
            if not job["event"].wait(timeout=remaining):
                raise RuntimeError(
                    f"{label} 等待浏览器回传合成图超时（{_CANVAS_TIMEOUT} 秒）。"
                    "请打开包含该节点的工作流，确认 ComfyUI 已连接，点击「载入」后重试。"
                )
            if job.get("error") or job.get("image") is None:
                reason = job.get("error") or "浏览器未返回合成图，请重新载入后重试。"
                raise RuntimeError(f"{label} 合成失败。{reason}")
            return (job["image"],)
        finally:
            # A failed job must never replace the last usable snapshot.
            with _canvas_lock:
                _waiting.pop(node_id, None)
