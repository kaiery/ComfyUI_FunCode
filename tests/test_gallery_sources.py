"""End-to-end file identity and read-only gallery behavior with synthetic media only."""
from io import BytesIO
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import Image, InputImpl, folder_paths, package
from test_video_compare import create_browser_fixtures as create_clips, write_clip

sources = package.image.gallery_sources
images = package.image.input_image_files
videos = package.video.input_video_files
frames = package.video.compare_frames
load = package.image.LoadImageFunCodeNode
preview = package.video.PreviewVideoFunCodeNode
compare = package.video.VideoCompareFunCodeNode
group = "项目 A/镜头 03"
picture = group + "/角色 #1.png"
movie = group + "/影片 #1.mp4"
suffix = " [output]"


def create_browser_fixtures(base):
    """Build synthetic Input/Output trees for gallery_sources.browser.test.cjs."""
    base = Path(base)
    source = base / "input"
    if source.exists() or (base / "output").exists():
        raise FileExistsError("Use a fresh, disposable ComfyUI base directory")
    create_clips(source)
    for kind, size, color, clip, cover in (
        ("input", (120, 72), (250, 60, 30, 255), "A.mp4", "input.png"),
        ("output", (320, 180), (10, 80, 230, 64), "C.mp4", "cover.png"),
    ):
        root = base / kind
        (root / group).mkdir(parents=True)
        art = Image.new("RGBA", size, color)
        art.save(root / picture)
        art.save(root / cover)
        shutil.copyfile(source / clip, root / movie)
    result = base / "output"
    shutil.copyfile(source / "B.mp4", result / group / "版本 二.mp4")
    shutil.copyfile(source / "D.mkv", result / group / "无损.mkv")
    history = result / "旧镜头"
    history.mkdir()
    for i in range(114):
        video = history / f"历史 {i:03}.mp4"
        image = video.with_suffix(".png")
        shutil.copyfile(source / "C.mp4", video)
        Image.new("RGB", (160, 90), (22 + i, 40, 140)).save(image)
        for path in (video, image):
            os.utime(path, (1700000000 + i,) * 2)


class GallerySources(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.input = self.root / "input"
        self.output = self.root / "output"
        self.temp = self.root / "temp"
        for kind, root in (("input", self.input), ("output", self.output), ("temp", self.temp)):
            (root / group).mkdir(parents=True)
            self.enterContext(patch.object(folder_paths, "get_" + kind + "_directory", return_value=str(root)))

    def test_schema_and_one_level_listing_do_not_walk_output(self):
        (self.input / movie).touch()
        (self.input / picture).touch()
        with patch.object(folder_paths, "get_output_directory", side_effect=AssertionError("eager Output scan")):
            self.assertIn(picture, load.INPUT_TYPES()["required"]["image"][0])
            self.assertIn(movie, preview.GET_NODE_INFO_V1()["input"]["optional"]["file"][1]["options"])
            self.assertIn(movie, compare.GET_NODE_INFO_V1()["input"]["optional"]["file_a"][1]["options"])
        with patch("os.scandir", wraps=os.scandir) as scan:
            self.assertEqual(sources.gallery_listing({"type": "output"}, videos.list_input_videos)["directories"], ["项目 A"])
            self.assertEqual(scan.call_count, 1)

    def test_directory_links_are_excluded_from_browsing_and_execution(self):
        (self.input / picture).touch()
        (self.input / movie).touch()
        link = self.output / "redirect"
        if os.name == "nt":
            # Junctions work even where creating a Windows symlink is restricted.
            import _winapi
            _winapi.CreateJunction(str(self.input), str(link))
            self.addCleanup(link.rmdir)
        else:
            link.symlink_to(self.input, target_is_directory=True)
            self.addCleanup(link.unlink)
        for read in (images.list_input_directory, videos.list_input_videos):
            self.assertNotIn("redirect", sources.gallery_listing({"type": "output"}, read)["directories"])
            self.assertEqual(sources.gallery_listing({"type": "recent"}, read)["files"], [])
            with self.assertRaises(images.ImageFileError):
                sources.gallery_listing({"type": "output", "directory": "redirect"}, read)
        self.assertIsNot(load.VALIDATE_INPUTS("redirect/" + picture + suffix), True)
        self.assertIsNot(compare.validate_inputs(file_b="redirect/" + movie + suffix), True)

    def test_input_management_leaves_output_namesakes_untouched(self):
        for name, rename, delete, restore in (
            (picture, images.rename_input_image, images.delete_input_image, images.restore_input_image),
            (movie, videos.rename_input_video, videos.delete_input_video, videos.restore_input_video),
        ):
            original, render = self.input / name, self.output / name
            original.write_bytes(b"local")
            render.write_bytes(b"generated")
            changed = rename(self.input, name, "changed" + original.suffix)["filename"]
            self.assertEqual(render.read_bytes(), b"generated")
            token = delete(self.input, changed)["token"]
            self.assertEqual(render.read_bytes(), b"generated")
            restore(self.input, token)
            self.assertEqual((self.input / changed).read_bytes(), b"local")
            self.assertEqual(render.read_bytes(), b"generated")

    def test_output_image_matches_annotated_path_and_alpha_mask(self):
        Image.new("RGB", (8, 4), "red").save(self.input / picture)
        Image.new("RGBA", (15, 9), (0, 0, 255, 64)).save(self.output / picture)
        self.assertIs(load.VALIDATE_INPUTS(picture + suffix), True)
        image, mask = load().load_image(picture + suffix)
        self.assertEqual(tuple(image.shape), (1, 9, 15, 3))
        self.assertEqual(image[0, 0, 0].tolist(), [0, 0, 1])
        self.assertEqual(tuple(mask.shape), (1, 9, 15))
        self.assertAlmostEqual(float(mask[0, 0, 0]), 1 - 64 / 255)
        for value in (picture, picture + " [input]"):
            old, empty = load().load_image(value)
            self.assertEqual(tuple(old.shape), (1, 4, 8, 3))
            self.assertEqual(float(empty.sum()), 0)
        tag = load.IS_CHANGED(picture + suffix)
        self.assertNotEqual(tag, load.IS_CHANGED(picture))
        Image.new("RGB", (17, 9), "green").save(self.output / picture)
        self.assertNotEqual(tag, load.IS_CHANGED(picture + suffix))
        (self.output / picture).unlink()
        self.assertIn("Output / " + picture, load.VALIDATE_INPUTS(picture + suffix))
        with self.assertRaises(images.ImageFileError):
            load().load_image(picture + suffix)

    def test_preview_and_both_compare_sides_return_original_video(self):
        write_clip(self.input / movie, range(3))
        write_clip(self.output / movie, range(7))
        other = "第二版.mp4"
        write_clip(self.output / other, range(10))
        before = {f: f.read_bytes() for root in (self.input, self.output) for f in root.rglob("*.mp4")}
        self.assertIs(preview.validate_inputs(file=movie + suffix), True)
        self.assertIs(compare.validate_inputs(file_a=movie, file_b=movie + suffix), True)
        with patch.object(folder_paths, "get_temp_directory", side_effect=AssertionError("copied local video")):
            for left, right in ((movie, movie + suffix), (other + suffix, movie + suffix)):
                result = compare.execute(file_a=left, file_b=right)
                a, b = result.ui["compare_videos"]
                self.assertEqual(a["type"], "input" if left == movie else "output")
                self.assertEqual(b, dict(side="b", type="output", subfolder=group, filename="影片 #1.mp4", encoded=False))
                self.assertEqual(result.result[1].get_stream_source(), str(self.output / movie))
        result = preview.execute(file=movie + suffix, auto_save=True)
        self.assertEqual(result.result[0].get_stream_source(), str(self.output / movie))
        self.assertEqual(result.ui["images"][0]["type"], "temp")
        self.assertEqual(result.ui["video_info"][0]["frames"], 7)
        self.assertNotEqual(preview.fingerprint_inputs(file=movie), preview.fingerprint_inputs(file=movie + suffix))
        self.assertNotEqual(compare.fingerprint_inputs(file_a=movie), compare.fingerprint_inputs(file_a=movie + suffix))
        self.assertEqual(before, {f: f.read_bytes() for root in (self.input, self.output) for f in root.rglob("*.mp4")})
        (self.output / movie).unlink()
        self.assertIn("Output / " + movie, preview.validate_inputs(file=movie + suffix))
        self.assertIn("Output / " + movie, compare.validate_inputs(file_b=movie + suffix))
        self.assertTrue(compare.validate_inputs(video_b=None, file_b=movie + suffix))

    def test_index_frame_overwrite_and_output_origin_of_encoded_proxy(self):
        write_clip(self.input / movie, range(3))
        write_clip(self.output / movie, range(7), width=256)
        query = {"type": "output", "filename": movie}
        first = frames._request(query)
        self.assertEqual(first["frames"], 7)
        self.assertEqual(frames._request(dict(query, type="input"))["frames"], 3)
        image, _ = frames._request(dict(query, version=first["version"], frame="4"), True)
        self.assertEqual(Image.open(BytesIO(image)).width, 256)
        write_clip(self.output / movie, range(9), width=320)
        self.assertNotEqual(first["version"], frames._request(query)["version"])
        with self.assertRaises(images.ImageFileError) as err:
            frames._request(dict(query, version=first["version"], frame="4"), True)
        self.assertEqual(err.exception.status, 409)
        lossless = self.output / group / "无损.mkv"
        write_clip(lossless, range(9), codec="ffv1")
        wire = InputImpl.VideoFromFile(str(lossless))
        result = compare.execute(file_a=movie + suffix, video_b=wire)
        self.assertIs(result.result[1], wire)
        a, b = result.ui["compare_videos"]
        self.assertEqual((a["type"], b["type"]), ("output", "temp"))
        self.assertEqual(b["frame_source"], {"type": "output", "filename": group + "/无损.mkv",
                                             "version": frames.file_version(lossless)})
        self.assertEqual(frames._request(b["frame_source"])["frames"], 9)

    def test_recent_snapshot_pagination_full_search_and_refresh(self):
        other = self.output / "旧镜头"
        other.mkdir()
        for i in range(113):
            path = other / f"shot {i:03}.mp4"
            path.touch()
            os.utime(path, (1700000000 + i,) * 2)
        (self.output / picture).touch()
        (self.temp / movie).touch()
        (self.input / movie).touch()
        hidden = self.output / images.TRASH_DIRECTORY
        hidden.mkdir()
        (hidden / "private.mp4").touch()

        def recent(**kw):
            return sources.gallery_listing(dict(kw, type="recent"), videos.list_input_videos)
        page = recent()
        self.assertEqual((len(page["files"]), page["total"]), (100, 113))
        self.assertEqual(page["files"][0], "旧镜头/shot 112.mp4")
        self.assertEqual(set(page["files"]), set(page["versions"]))
        (self.output / movie).touch()
        token = page["snapshot"]
        with patch("os.scandir", side_effect=AssertionError("unnecessary rescan")):
            more = recent(snapshot=token, offset="100")
            self.assertEqual(len(more["files"]), 13)
            self.assertFalse(set(page["files"]).intersection(more["files"]))
            self.assertEqual(recent(snapshot=token, q="旧镜头/SHOT 001")["files"], ["旧镜头/shot 001.mp4"])
            self.assertEqual(recent(snapshot=token, sort="mtime_asc")["files"][0], "旧镜头/shot 000.mp4")
        refreshed = recent()
        self.assertEqual(refreshed["total"], 114)
        self.assertEqual(refreshed["files"][0], movie)
        self.assertNotEqual(refreshed["snapshot"], token)
        self.assertEqual(sources.gallery_listing({"type": "recent"}, images.list_input_directory)["files"], [picture])
        for query in (dict(type="temp"), dict(type="output", directory="../input"),
                      dict(type="recent", directory="../input"), dict(type="recent", offset="-1")):
            with self.assertRaises(images.ImageFileError):
                sources.gallery_listing(query, videos.list_input_videos)

    def test_path_checks_and_missing_partial_sources_never_fall_back(self):
        for bad in ("../bad.png", "C:/bad.png", "/image.png", "img\\bad.png", ".funcode-trash/bad.png", movie):
            self.assertIsNot(load.VALIDATE_INPUTS(bad + suffix), True)
        for bad in ("../a.mp4", "C:/video.mp4", ".funcode-trash/abc.mp4", picture):
            self.assertIsNot(preview.validate_inputs(file=bad + suffix), True)
        self.assertIsNot(preview.validate_inputs(file=movie + " [temp]"), True)
        self.assertIsNot(load.VALIDATE_INPUTS(picture + " [temp]"), True)
        (self.output / picture).write_bytes(b"incomplete")
        with self.assertRaises(images.ImageFileError) as exc:
            package.image.load_image_node._image_info("output", picture)
        self.assertEqual(exc.exception.status, 422)
        with patch.object(images.os.path, "islink", return_value=True):
            self.assertIsNot(load.VALIDATE_INPUTS(picture + suffix), True)
            with self.assertRaises(images.ImageFileError):
                frames._request(dict(type="output", filename=movie))
        for data in ({"source": "recent"}, {"type": "output"}, {"type": "temp"}):
            with self.assertRaises(images.ImageFileError):
                sources.require_input({}, data)
            with self.assertRaises(images.ImageFileError):
                sources.require_input(data, {})


class VideoSourceRoutes(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from aiohttp import web
        from aiohttp.test_utils import TestClient, TestServer

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.input = Path(tmp.name) / "input"
        self.output = Path(tmp.name) / "output"
        for kind, root, width in (("input", self.input, 160), ("output", self.output, 224)):
            (root / group).mkdir(parents=True)
            write_clip(root / movie, range(5), width=width)
            self.enterContext(patch.object(folder_paths, "get_" + kind + "_directory", return_value=str(root)))
        routes = web.RouteTableDef()
        package.video.register_video_routes(routes)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def test_listing_info_poster_and_read_only_namesakes(self):
        prefix = "/funcode/input_video"
        params = dict(type="output", filename=movie)
        result = await self.client.get(prefix + "s", params=dict(type="output", directory=group))
        data = await result.json()
        self.assertEqual(data["files"], [movie])
        info = await (await self.client.get(prefix + "/info", params=params)).json()
        self.assertEqual(info["type"], "output")
        self.assertEqual(info["width"], 224)
        self.assertEqual(info["version"], data["versions"][movie])
        poster = await self.client.get(prefix + "/thumbnail", params=params)
        self.assertEqual(Image.open(BytesIO(await poster.read())).width, 224)
        self.assertEqual((await self.client.get(prefix + "/info", params=dict(params, type="temp"))).status, 400)
        for action in ("rename", "delete", "restore"):
            response = await self.client.post(prefix + "/" + action, json=dict(params, new_name="altered.mp4"))
            self.assertEqual(response.status, 403)
            response = await self.client.post(prefix + "/" + action + "?type=recent", json={"filename": movie})
            self.assertEqual(response.status, 403)
        self.assertTrue((self.input / movie).exists())
        self.assertTrue((self.output / movie).exists())
        (self.output / movie).write_bytes(b"still writing")
        self.assertEqual((await self.client.get(prefix + "/info", params=params)).status, 422)
        (self.output / movie).unlink()
        self.assertEqual((await self.client.get(prefix + "/info", params=params)).status, 404)
