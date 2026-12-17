"""Run with ComfyUI's Python. No model, GPU or existing media files are needed."""

import importlib.util
import json
import math
from fractions import Fraction
from io import BytesIO
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

try:
    import av
    from PIL import Image
    import torch
    import folder_paths
    from comfy.cli_args import args
except ImportError as error:
    raise unittest.SkipTest("Preview Video tests require the ComfyUI Python environment.") from error


def load_package(name="funcode_video_tests"):
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location(name, root / "__init__.py")
    package = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = package
    spec.loader.exec_module(package)
    return package


with patch.object(args, "cpu", True):
    package = load_package()
    from comfy_api.latest import InputImpl, Types

files = package.video.input_video_files
node_class = package.NODE_CLASS_MAPPINGS["PreviewVideoFunCodeNode"]


def make_clip():
    return InputImpl.VideoFromComponents(Types.VideoComponents(
        images=torch.linspace(0, 1, 6).reshape(6, 1, 1, 1).expand(6, 96, 160, 3),
        frame_rate=Fraction(12),
        audio={"waveform": torch.sin(torch.arange(24000) * 0.05).reshape(1, 1, -1) * 0.1, "sample_rate": 48000},
    ))


class PreviewVideoTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.input = self.root / "input"
        self.input.mkdir()
        self.temp = self.root / "temp"
        self.enterContext(patch.object(folder_paths, "get_input_directory", return_value=str(self.input)))
        self.enterContext(patch.object(folder_paths, "get_temp_directory", return_value=str(self.temp)))
        self.enterContext(patch.object(folder_paths, "get_output_directory", side_effect=AssertionError("output used")))
        self.enterContext(patch.object(args, "disable_metadata", False))
        self.enterContext(patch.object(node_class, "hidden", SimpleNamespace(
            extra_pnginfo={"workflow": {"nodes": [{"id": 7, "title": "样本"}]}},
            prompt={"7": {"class_type": "PreviewVideoFunCodeNode"}},
        )))
        self.video = make_clip()

    def preview(self, **kwargs):
        result = node_class.execute(**kwargs)
        media, = result.ui["images"]
        self.assertEqual(media["type"], "temp")
        self.assertTrue(result.ui["animated"][0])
        path = self.temp / media["subfolder"] / media["filename"]
        self.assertTrue(path.is_file())
        self.assertTrue(path.resolve().is_relative_to(self.temp))
        return path, result

    def test_package_name_schema_and_input_choices(self):
        (self.input / "picture.png").touch()
        (self.input / "中文").mkdir()
        (self.input / "中文" / "样本.MP4").touch()
        info = node_class.GET_NODE_INFO_V1()
        self.assertEqual(info["name"], "PreviewVideoFunCodeNode")
        self.assertEqual(info["display_name"], "Preview Video FunCode")
        self.assertEqual(package.NODE_DISPLAY_NAME_MAPPINGS[info["name"]], info["display_name"])
        self.assertEqual(info["category"], "FunCode/Video")
        self.assertTrue(info["output_node"])
        self.assertEqual(list(info["output"]), ["VIDEO"])
        self.assertEqual(info["input"]["optional"]["video"][0], "VIDEO")
        self.assertEqual(info["input"]["optional"]["file"][1]["options"], ["", "中文/样本.MP4"])
        self.assertIsNot(node_class.validate_inputs(), True)
        self.assertIs(node_class.validate_inputs(video=None, file="missing.mp4"), True)
        self.assertIsNone(node_class.fingerprint_inputs(video=None, file="missing.mp4"))

    def test_older_comfyui_keeps_image_nodes_when_video_api_is_missing(self):
        from comfy_api import latest
        with patch.object(latest, "io", SimpleNamespace()), self.assertLogs(level="WARNING") as logs:
            old = load_package("funcode_video_compat_tests")
        self.assertIn("LoadImageFunCodeNode", old.NODE_CLASS_MAPPINGS)
        self.assertIn("EmptyLatentFunCodeNode", old.NODE_CLASS_MAPPINGS)
        self.assertNotIn("PreviewVideoFunCodeNode", old.NODE_CLASS_MAPPINGS)
        self.assertNotIn("PreviewVideoV2FunCodeNode", old.NODE_CLASS_MAPPINGS)
        self.assertTrue(any("Preview Video FunCode" in line for line in logs.output))

    def test_only_final_preview_is_registered_and_save_is_a_hidden_opt_in(self):
        self.assertEqual(list(package.video.NODE_CLASS_MAPPINGS),
                         ["PreviewVideoFunCodeNode", "VideoCompareFunCodeNode"])
        self.assertNotIn("PreviewVideoV2FunCodeNode", package.NODE_CLASS_MAPPINGS)
        self.assertNotIn("PreviewVideoV2FunCodeNode", package.NODE_DISPLAY_NAME_MAPPINGS)
        info = node_class.GET_NODE_INFO_V1()
        self.assertIn("output/", info["input"]["required"]["filename"][1]["tooltip"])
        self.assertEqual(list(info["input"]["optional"]), ["video", "file", "auto_save"])
        kind, options = info["input"]["optional"]["auto_save"]
        self.assertEqual(kind, "BOOLEAN")
        self.assertTrue(options["hidden"] and options["socketless"])
        self.assertIs(options["default"], False)
        prefix = "剧集/分镜/片段"
        result = node_class.execute(video=self.video, filename=prefix)
        self.assertEqual(result.ui["images"][0], {
            "type": "temp", "subfolder": "funcode_preview_video", "filename": "片段_00001_.mp4",
        })
        self.assertNotIn("save_prefix", result.ui)
        self.assertIs(result.result[0], self.video)
        self.assertIsNone(node_class.fingerprint_inputs(video=None, file="absent.mp4", auto_save=False))
        self.assertTrue(math.isnan(node_class.fingerprint_inputs(video=None, auto_save=True)))

    def test_saves_one_numbered_output_per_execution_with_audio_and_no_temp_copy(self):
        output = self.root / "output"
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(output)))
        video_module = package.video.preview_video_node
        with patch.object(video_module, "_save_preview", wraps=video_module._save_preview) as encode:
            for counter in (1, 2):
                result = node_class.execute(video=self.video, file="missing.mp4", auto_save=True,
                                          filename=r"项目 A\%width%x%height%/样片_%width%x%height%.mp4")
                self.assertIs(result.result[0], self.video)
                self.assertEqual(encode.call_count, counter)
                media, = result.ui["images"]
                self.assertEqual((media["type"], media["subfolder"]), ("output", "项目 A/160x96"))
                self.assertEqual(media["filename"], f"样片_160x96_{counter:05}_.mp4")
                with av.open(str(output / "项目 A" / "160x96" / media["filename"])) as saved:
                    self.assertTrue(saved.streams.audio)
                    self.assertEqual(json.loads(saved.metadata["comment"])["workflow"], node_class.hidden.extra_pnginfo["workflow"])
                    self.assertEqual(len(list(saved.decode(video=0))), 6)
        self.assertFalse(self.temp.exists())
        self.assertEqual(len(list((output / "项目 A" / "160x96").iterdir())), 2)

    def test_plain_names_use_output_root_and_counters_are_per_directory(self):
        output = self.root / "output"
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(output)))
        for prefix, folder, expected in [
            ("成片", "", "成片_00001_.mp4"),
            ("剧集/成片", "剧集", "成片_00001_.mp4"),
            ("video/成片", "video", "成片_00001_.mp4"),
            ("成片.mp4", "", "成片_00002_.mp4"),
            ("项目/镜头/", "项目/镜头", "ComfyUI_preview_00001_.mp4"),
        ]:
            with self.subTest(prefix=prefix):
                result = node_class.execute(video=self.video, auto_save=True, filename=prefix)
                media, = result.ui["images"]
                self.assertEqual(media, {"type": "output", "subfolder": folder, "filename": expected})
                self.assertGreater((output / folder / expected).stat().st_size, 0)

    def test_rejects_unsafe_output_prefixes_before_creating_directories(self):
        output = self.root / "output"
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(output)))
        for prefix in ("../escape", "a/../escape", r"a\..\unsafe", "/tmp/out", r"C:\tmp\out",
                       r"\\host\share\clip", "D:drive/clip", "a//b", "a/AUX/file", "a/..", "a/./b"):
            with self.subTest(prefix=prefix), self.assertRaises(files.VideoFileError):
                node_class.execute(video=self.video, auto_save=True, filename=prefix)
        self.assertFalse(output.exists())

    def test_local_files_ignore_stale_save_flags_and_keep_the_original(self):
        local = self.input / "local.mp4"
        self.video.save_to(str(local))
        original = local.read_bytes()
        self.assertEqual(node_class.fingerprint_inputs(file=local.name, auto_save=True),
                         node_class.fingerprint_inputs(file=local.name))
        path, result = self.preview(file=local.name, auto_save=True, filename="项目/片段", include_workflow_metadata=False)
        self.assertEqual(result.result[0].get_stream_source(), str(local))
        self.assertEqual(path.name, "片段_00001_.mp4")
        with av.open(str(path)) as saved:
            self.assertNotIn("comment", saved.metadata)
        self.assertEqual(local.read_bytes(), original)

    def test_failed_save_leaves_no_partial_output(self):
        output = self.root / "output"
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(output)))
        with patch.object(package.video.preview_video_node, "_save_preview", side_effect=OSError("failed")):
            with self.assertRaisesRegex(OSError, "failed"):
                node_class.execute(video=self.video, auto_save=True)
        self.assertFalse(any(output.rglob("*.mp4")))

    def test_audio_passthrough_media_summary_and_vhs_comment(self):
        path, result = self.preview(video=self.video, file="missing.mp4", filename=r"..\escape/示例 #1.mp4")
        self.assertEqual(path.name, "示例 #1_00001_.mp4")
        self.assertIs(result.result[0], self.video)
        self.assertEqual(result.ui["video_info"], [
            {"width": 160, "height": 96, "fps": 12.0, "frames": 6, "duration": 0.5},
        ])
        self.assertIn(b"\xa9cmt", path.read_bytes())
        with av.open(str(path)) as container:
            comment = json.loads(container.metadata["comment"])
            self.assertEqual(comment["workflow"], node_class.hidden.extra_pnginfo["workflow"])
            self.assertEqual(json.loads(comment["prompt"]), node_class.hidden.prompt)
            self.assertEqual(len(list(container.decode(video=0))), 6)
        with av.open(str(path)) as container:
            self.assertGreater(sum(frame.samples for frame in container.decode(audio=0)), 0)
        again, _ = self.preview(video=self.video, filename="示例 #1")
        self.assertEqual(again.name, "示例 #1_00002_.mp4")
        self.assertEqual(set(path.parent.iterdir()), {path, again})

    def test_metadata_switch_and_global_disable(self):
        for disable, embed in [(False, False), (True, True)]:
            with self.subTest(disable=disable, embed=embed), patch.object(args, "disable_metadata", disable):
                path, _ = self.preview(video=self.video, include_workflow_metadata=embed)
                with av.open(str(path)) as container:
                    self.assertNotIn("comment", container.metadata)
                    self.assertNotIn("workflow", container.metadata)

    def test_disabled_metadata_does_not_copy_a_previous_workflow_from_input(self):
        original, _ = self.preview(video=self.video)
        clip = InputImpl.VideoFromFile(str(original))
        clean, _ = self.preview(video=clip, include_workflow_metadata=False)
        self.assertIn(b"\xa9cmt", original.read_bytes())
        with av.open(str(clean)) as container:
            self.assertNotIn("comment", container.metadata)
            self.assertTrue(container.streams.audio)
            self.assertEqual(len(list(container.decode(video=0))), 6)

    def test_native_file_selection_fingerprint_and_reencode(self):
        child = self.input / "子目录"
        child.mkdir()
        path = child / "视频 #1.mp4"
        self.video.save_to(str(path))
        relative = "子目录/视频 #1.mp4"
        self.assertTrue(node_class.validate_inputs(file=relative))
        fingerprint = node_class.fingerprint_inputs(file=relative)
        preview, result = self.preview(file=relative, codec={
            "codec": "h264", "encoding": {"encoding": "re-encode", "crf": 23.0},
        })
        self.assertEqual(result.result[0].get_stream_source(), str(path))
        self.assertNotEqual(preview, path)
        with av.open(str(preview)) as container:
            self.assertEqual(container.streams.video[0].codec_context.name, "h264")
            self.assertTrue(container.streams.audio)
        path.write_bytes(b"changed")
        self.assertNotEqual(node_class.fingerprint_inputs(file=relative), fingerprint)

    def test_invalid_codec_and_failed_remux_leave_no_broken_preview(self):
        with self.assertRaisesRegex(ValueError, "WebM"):
            node_class.execute(video=self.video, format="webm", codec={"codec": "h264"})
        with patch.object(package.video.preview_video_node, "_remux_preview", side_effect=OSError("failed")):
            with self.assertRaisesRegex(OSError, "failed"):
                node_class.execute(video=self.video)
        self.assertFalse(any(path.is_file() for path in self.temp.rglob("*")))

    def test_non_mp4_uses_requested_container_with_audio_and_metadata(self):
        if "mkv" not in Types.VideoContainer.as_input():
            self.skipTest("ComfyUI does not support MKV")
        path, _ = self.preview(video=self.video, format="mkv")
        with av.open(str(path)) as container:
            self.assertIn("matroska", container.format.name)
            self.assertTrue(container.streams.audio)
            self.assertIn("workflow", json.loads(container.metadata["COMMENT"]))


class VideoGalleryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from aiohttp import web
        from aiohttp.test_utils import TestClient, TestServer

        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.child = self.root / "子目录"
        self.child.mkdir()
        self.source = self.child / "片段 #1.mp4"
        self.relative = "子目录/片段 #1.mp4"
        make_clip().save_to(str(self.source))
        (self.root / "image.png").write_bytes(b"keep")
        (self.root / "audio.wav").touch()
        (self.root / "片段 #1.mp4").write_bytes(b"namesake")
        self.enterContext(patch.object(folder_paths, "get_input_directory", return_value=str(self.root)))
        self.temp = self.root / "temp"
        self.output = self.root / "output"
        self.enterContext(patch.object(folder_paths, "get_temp_directory", return_value=str(self.temp)))
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(self.output)))
        routes = web.RouteTableDef()
        package.video.register_video_routes(routes)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def action(self, action, payload, expected=200):
        response = await self.client.post(f"/funcode/input_video/{action}", json=payload)
        self.assertEqual(response.status, expected)
        return await response.json()

    async def test_obsolete_copy_endpoint_is_removed(self):
        media = {"type": "input", "subfolder": "子目录", "filename": self.source.name}
        response = await self.client.post("/funcode/preview_video/save", json={"media": media, "filename": "copy"})
        self.assertEqual(response.status, 404)
        self.assertFalse(self.output.exists())

    async def test_video_only_listing_thumbnail_and_info(self):
        response = await self.client.get("/funcode/input_videos")
        listing = await response.json()
        self.assertEqual(listing["files"], ["片段 #1.mp4"])
        self.assertEqual(listing["directories"], ["子目录"])
        child = await self.client.get("/funcode/input_videos", params={"directory": "子目录"})
        self.assertEqual((await child.json())["files"], [self.relative])
        response = await self.client.get("/funcode/input_video/thumbnail", params={"filename": self.relative})
        self.assertEqual(response.content_type, "image/jpeg")
        with Image.open(BytesIO(await response.read())) as image:
            self.assertEqual(image.size, (160, 96))
            # The clip opens on a black frame. The poster should show the next one.
            self.assertGreater(image.convert("L").getextrema()[1], 12)
        details = await self.client.get("/funcode/input_video/info", params={"filename": self.relative})
        self.assertEqual(await details.json(), {"width": 160, "height": 96, "frames": 6, "fps": 12, "duration": 0.5})

    async def test_poster_keeps_aspect_ratio_without_upscaling_or_changing_source(self):
        clip = InputImpl.VideoFromComponents(Types.VideoComponents(
            images=torch.ones(1, 720, 1280, 3), frame_rate=Fraction(24),
        ))
        path = self.root / "wide.mp4"
        clip.save_to(str(path))
        before = path.read_bytes()
        poster = files.video_thumbnail(self.root, "wide.mp4")
        with Image.open(BytesIO(poster)) as image:
            self.assertEqual(image.size, (512, 288))
        self.assertEqual(path.read_bytes(), before)
        response = await self.client.get("/funcode/input_video/thumbnail", params={"filename": "片段 #1.mp4"})
        self.assertEqual(response.status, 422)

    async def test_rename_delete_and_restore_are_confined_to_subfolder(self):
        original = self.source.read_bytes()
        data = await self.action("rename", {"filename": self.relative, "new_name": "改名.mp4"})
        self.assertEqual(data["filename"], "子目录/改名.mp4")
        deleted = await self.action("delete", {"filename": data["filename"]})
        listing = files.list_input_videos(self.root)
        self.assertNotIn(".funcode-trash", listing["directories"])
        new = self.child / "改名.mp4"
        new.write_bytes(b"conflict")
        await self.action("restore", {"token": deleted["token"]}, 409)
        self.assertEqual(new.read_bytes(), b"conflict")
        new.unlink()
        await self.action("restore", {"token": deleted["token"]})
        self.assertEqual(new.read_bytes(), original)
        self.assertEqual((self.root / "片段 #1.mp4").read_bytes(), b"namesake")

    async def test_rejects_image_operations_path_escape_redirects_and_bad_tokens(self):
        for name in ("image.png", "../outside.mp4", "C:/clip.mp4", "a\\\\b.mp4", ".funcode-trash/file.mp4"):
            expected = 403 if name.startswith(".funcode") else 400
            await self.action("delete", {"filename": name}, expected)
            for endpoint in ("info", "thumbnail"):
                result = await self.client.get(f"/funcode/input_video/{endpoint}", params={"filename": name})
                self.assertEqual(result.status, expected)
        for target in ("x.mkv", "photo.jpg", "dir/file.mp4", "AUX.mp4"):
            await self.action("rename", {"filename": self.relative, "new_name": target}, 400)
        await self.action("restore", {"token": "../outside"}, 400)
        await self.action("rename", [], 400)
        with patch.object(files.os.path, "islink", return_value=True):
            with self.assertRaises(files.VideoFileError):
                files.input_video_path(self.root, self.relative)
        self.assertTrue(self.source.exists())
        self.assertEqual((self.root / "image.png").read_bytes(), b"keep")

    async def test_video_restore_does_not_accept_image_trash(self):
        deleted = package.image.input_image_files.delete_input_image(self.root, "image.png")
        await self.action("restore", {"token": deleted["token"]}, 400)
        package.image.input_image_files.restore_input_image(self.root, deleted["token"])
        self.assertEqual((self.root / "image.png").read_bytes(), b"keep")


if __name__ == "__main__":
    unittest.main()
