import os
import asyncio
import logging
import folder_paths
from PIL import Image, ImageOps
import numpy as np
import torch
from .gallery_sources import fingerprint, gallery_listing, gallery_root, require_input, resolve_file
from .input_image_files import (
    ImageFileError,
    file_version,
    image_path,
    rename_input_image,
    delete_input_image,
    restore_input_image,
    list_input_directory,
    list_input_image_paths,
)


def _image_info(kind, relative):
    path = image_path(gallery_root(kind), relative)
    try:
        with Image.open(path) as source:
            source.verify()
    except (OSError, SyntaxError, ValueError) as error:
        raise ImageFileError("图片暂时无法读取，可能仍在写入。请稍后刷新。", 422) from error
    return {"type": kind, "version": file_version(path)}


try:
    import aiohttp.web
    from server import PromptServer

    async def _gallery_file_operation(request, operation, fields):
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ImageFileError("Expected a JSON object.")
            require_input(request.query, payload)
            result = await asyncio.to_thread(
                operation, folder_paths.get_input_directory(),
                *(payload.get(field) for field in fields),
            )
            return aiohttp.web.json_response(result)
        except ImageFileError as error:
            return aiohttp.web.json_response({"error": str(error)}, status=error.status)
        except (ValueError, TypeError):
            return aiohttp.web.json_response({"error": "Invalid request."}, status=400)
        except FileNotFoundError:
            return aiohttp.web.json_response({"error": "The image no longer exists. Refresh the gallery."}, status=404)
        except PermissionError:
            return aiohttp.web.json_response({"error": "The image is locked or permission was denied."}, status=403)
        except OSError:
            logging.exception("FunCode gallery file operation failed")
            return aiohttp.web.json_response({"error": "File operation failed. Check the ComfyUI log."}, status=500)

    @PromptServer.instance.routes.post("/funcode/input_image/rename")
    async def funcode_input_image_rename(request):
        return await _gallery_file_operation(request, rename_input_image, ("filename", "new_name"))

    @PromptServer.instance.routes.post("/funcode/input_image/delete")
    async def funcode_input_image_delete(request):
        return await _gallery_file_operation(request, delete_input_image, ("filename",))

    @PromptServer.instance.routes.post("/funcode/input_image/restore")
    async def funcode_input_image_restore(request):
        return await _gallery_file_operation(request, restore_input_image, ("token",))

    async def _gallery_read(operation, *args):
        try:
            result = await asyncio.to_thread(operation, *args)
            return aiohttp.web.json_response(result, headers={"Cache-Control": "no-store"})
        except ImageFileError as error:
            return aiohttp.web.json_response({"error": str(error)}, status=error.status)
        except (ValueError, TypeError):
            return aiohttp.web.json_response({"error": "Invalid request."}, status=400)
        except PermissionError:
            return aiohttp.web.json_response({"error": "Permission to read this directory was denied."}, status=403)
        except OSError:
            return aiohttp.web.json_response({"error": "Could not read this directory. Refresh or return to its parent."}, status=500)

    @PromptServer.instance.routes.get("/funcode/input_images")
    async def funcode_input_images(request):
        return await _gallery_read(gallery_listing, dict(request.query), list_input_directory)

    @PromptServer.instance.routes.get("/funcode/input_image/info")
    async def funcode_image_info(request):
        return await _gallery_read(_image_info, request.query.get("type", "input"), request.query.get("filename"))

    @PromptServer.instance.routes.post("/funcode/input_files_mtime")
    async def funcode_input_files_mtime(request):
        try:
            payload = await request.json()
        except Exception:
            payload = {}

        filenames = payload.get("filenames") if isinstance(payload, dict) else []
        if not isinstance(filenames, list):
            filenames = []

        input_dir = folder_paths.get_input_directory()
        mtimes = {}
        for name in filenames:
            try:
                mtimes[name] = os.path.getmtime(image_path(input_dir, name))
            except (ImageFileError, OSError):
                continue

        return aiohttp.web.json_response({"mtimes": mtimes})
except (ImportError, AttributeError):
    pass  # ComfyUI may import node definitions before creating the server.


class LoadImageFunCodeNode:
    @classmethod
    def INPUT_TYPES(s):
        # 包含子目录的相对路径，使保存的工作流重新打开后仍能选择原文件。
        files = list_input_image_paths(folder_paths.get_input_directory())

        # A new node has no implicit selection. Reopened workflows still supply a filename.
        return {"required":
                    {"image": (["", *files], {"image_upload": True, "default": ""})},
                }

    CATEGORY = "FunCode/Image"
    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("image", "mask")
    FUNCTION = "load_image"

    def load_image(self, image):
        # 读取原图并处理 EXIF 方向
        kind, relative, path = resolve_file(image, image_path)
        try:
            with Image.open(path) as source:
                i = ImageOps.exif_transpose(source)
        except (OSError, SyntaxError, ValueError) as error:
            raise ValueError(f"无法读取 {kind.title()} / {relative}，请确认图片已写入完成。") from error
        # 转 RGB 并归一化到 0~1
        image = i.convert("RGB")
        image = np.array(image).astype(np.float32) / 255.0
        # ComfyUI 期望的批次维度
        image = torch.from_numpy(image)[None,]
        # 生成 alpha 反相遮罩
        if 'A' in i.getbands():
            # alpha 通道 0~1，并转为反相掩码
            mask = np.array(i.getchannel('A')).astype(np.float32) / 255.0
            mask = 1. - torch.from_numpy(mask)
            # 增加 batch 维度 (1, H, W)
            mask = mask.unsqueeze(0)
        else:
            # 无 alpha 时返回默认空遮罩，大小需与 image 一致 (1, H, W)
            # image shape is (1, H, W, 3)
            mask = torch.zeros((1, image.shape[1], image.shape[2]), dtype=torch.float32, device="cpu")
        return (image, mask)

    @classmethod
    def IS_CHANGED(s, image):
        return fingerprint(image, image_path)

    @classmethod
    def VALIDATE_INPUTS(s, image):
        try:
            resolve_file(image, image_path)
        except ImageFileError as error:
            return str(error)
        return True
