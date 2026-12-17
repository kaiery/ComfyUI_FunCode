"""Run with ComfyUI Python and unittest discovery. Fixtures are isolated, CPU-only videos."""
from fractions import Fraction
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import Image, InputImpl, av, folder_paths, make_clip, package
from comfy_execution.graph_utils import ExecutionBlocker

node = package.video.VideoCompareFunCodeNode
frames = package.video.compare_frames


def write_clip(path, pts, rate=24, width=160, height=96, codec="libx264"):
    with av.open(str(path), "w") as dest:
        stream = dest.add_stream(codec, rate=rate)
        stream.width, stream.height, stream.pix_fmt = width, height, "yuv420p"
        if codec == "libx264":
            stream.options = {"bf": "3", "g": "48", "sc_threshold": "0"}
        for i, timestamp in enumerate(pts):
            frame = av.VideoFrame.from_image(Image.new("RGB", (width, height), (i * 7 % 255, 64, 150)))
            frame.pts = timestamp
            frame.time_base = Fraction(1, rate)
            dest.mux(stream.encode(frame))
        dest.mux(stream.encode(None))


def create_browser_fixtures(directory):
    """Populate a new, disposable input folder. Refuse to replace existing samples."""
    root = Path(directory)
    root.mkdir(parents=True, exist_ok=True)
    for name, count, fps, width, height, codec in [
        ("A.mp4", 144, 24, 640, 360, "libx264"),
        ("B.mp4", 300, 60, 960, 540, "libx264"),
        ("C.mp4", 72, 24, 360, 640, "libx264"),
        ("D.mkv", 36, 24, 320, 180, "ffv1"),
    ]:
        path = root / name
        if path.exists():
            raise FileExistsError(path)
        write_clip(path, range(count), fps, width, height, codec)


class CompareTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.temp = self.root / "temp"
        self.input = self.root / "input"
        self.input.mkdir()
        self.enterContext(patch.object(folder_paths, "get_input_directory", return_value=str(self.input)))
        self.enterContext(patch.object(folder_paths, "get_temp_directory", return_value=str(self.temp)))
        self.enterContext(patch.object(folder_paths, "get_output_directory", side_effect=AssertionError("output used")))

    def test_schema_and_empty_sides(self):
        write_clip(self.input / "A.mp4", [0, 1])
        info = node.GET_NODE_INFO_V1()
        self.assertIs(package.NODE_CLASS_MAPPINGS["VideoCompareFunCodeNode"], node)
        self.assertEqual(info["display_name"], "Video Compare FunCode")
        self.assertEqual(info["category"], "FunCode/Video")
        self.assertTrue(info["output_node"])
        self.assertEqual(info["output"], ["VIDEO", "VIDEO"])
        for suffix in ("a", "b"):
            self.assertEqual(info["input"]["optional"]["video_" + suffix][0], "VIDEO")
            self.assertEqual(info["input"]["optional"]["file_" + suffix][1]["options"], ["", "A.mp4"])
        self.assertIsNot(node.validate_inputs(), True)
        self.assertIs(node.validate_inputs(video_a=None, file_a="missing.mp4"), True)
        self.assertIsNot(node.validate_inputs(video_a=None, file_b="missing.mp4"), True)
        self.assertIsNone(node.fingerprint_inputs(video_b=None, file_b="missing.mp4"))
        self.assertTrue(node.fingerprint_inputs(video_b=None, file_a="A.mp4"))
        with self.assertRaises(ValueError):
            node.execute()
        result = node.execute(file_b="A.mp4")
        self.assertIsInstance(result.result[0], ExecutionBlocker)
        self.assertEqual(result.result[1].get_stream_source(), str(self.input / "A.mp4"))
        self.assertEqual(result.ui["compare_videos"][0]["side"], "b")
        self.assertFalse(self.temp.exists())

    def test_mixed_and_native_tensor_precision(self):
        path = self.input / "中文 #1.mp4"
        write_clip(path, range(8))
        video = make_clip()
        result = node.execute(video_b=video, file_b="ignore.mp4", file_a=path.name)
        self.assertIs(result.result[1], video)
        self.assertEqual(result.result[0].get_stream_source(), str(path))
        a, b = result.ui["compare_videos"]
        self.assertEqual(a["type"], "input")
        self.assertTrue(b["encoded"])
        self.assertEqual(b["subfolder"], frames.COMPARE_FOLDER)
        index = frames._request(b)
        self.assertEqual(index["frames"], 6)
        data, origin = frames._request(dict(b, frame="3", version=index["version"]), True)
        self.assertEqual(origin, "tensor")
        self.assertEqual(Image.open(BytesIO(data)).getpixel((0, 0)), (153, 153, 153))
        self.assertEqual(len(list(self.temp.rglob("*.mp4"))), 1)
        with av.open(str(self.temp / b["subfolder"] / b["filename"])) as media:
            self.assertTrue(media.streams.audio)
        del video, result
        _, origin = frames._request(dict(b, frame="3", version=index["version"]), True)
        self.assertEqual(origin, "stream")

    def test_remux_both_and_edited_video(self):
        path = self.input / "src.mp4"
        write_clip(path, range(48))
        source = InputImpl.VideoFromFile(str(path))
        video = node.execute(video_a=source, video_b=source)
        self.assertEqual(video.result, (source, source))
        a, b = video.ui["compare_videos"]
        self.assertEqual(a["filename"], b["filename"])
        self.assertFalse(b["encoded"])
        self.assertEqual(frames._request(a)["frames"], 48)
        original = frames._request({"type": "input", "filename": path.name})
        first, _ = frames._request(dict(type="input", filename=path.name, frame=24, version=original["version"]), True)
        same, _ = frames._request(dict(a, frame=24, version=frames._request(a)["version"]), True)
        self.assertEqual(same, first)
        trimmed = InputImpl.VideoFromFile(str(path), start_time=1, duration=0.5)
        result = node.execute(video_a=trimmed)
        self.assertIs(result.result[0], trimmed)
        item, = result.ui["compare_videos"]
        self.assertTrue(item["encoded"])
        self.assertNotIn("frame_source", item)
        self.assertEqual(frames._request(item)["frames"], 12)

    def test_browser_proxy_keeps_validated_gallery_reference_only(self):
        self.enterContext(patch.object(folder_paths, "get_output_directory", return_value=str(self.root / "output")))
        path = self.input / "lossless.mkv"
        write_clip(path, range(10), codec="ffv1")
        media, = node.execute(video_b=InputImpl.VideoFromFile(str(path))).ui["compare_videos"]
        self.assertTrue(media["encoded"])
        self.assertEqual(media["frame_source"], dict(type="input", filename=path.name, version=frames.file_version(path)))
        self.assertEqual(frames._request(media)["frames"], 10)
        external = self.root / "external.mkv"
        external.write_bytes(path.read_bytes())
        media, = node.execute(video_a=InputImpl.VideoFromFile(str(external))).ui["compare_videos"]
        self.assertNotIn("frame_source", media)
        self.assertNotIn(str(self.root), str(media))

    def test_webm_remux_and_single_frame(self):
        path = self.input / "test.webm"
        write_clip(path, range(19), codec="libvpx-vp9")
        item, = node.execute(video_a=InputImpl.VideoFromFile(str(path))).ui["compare_videos"]
        self.assertTrue(item["filename"].endswith(".webm"))
        self.assertFalse(item["encoded"])
        self.assertEqual(frames._request(item)["frames"], 19)
        source = self.input / "single.mp4"
        write_clip(source, [0])
        query = dict(type="input", filename=source.name)
        index = frames._request(query)
        self.assertEqual(index["frames"], 1)
        self.assertAlmostEqual(index["duration"], 1 / 24)
        data, _ = frames._request(dict(query, frame="0", version=index["version"]), True)
        self.assertEqual(Image.open(BytesIO(data)).size, (160, 96))

    def test_cleanup_both_on_second_failure(self):
        with self.assertRaises(frames.VideoFileError):
            node.execute(video_a=make_clip(), file_b="../outside.mp4")
        self.assertFalse(list(self.temp.rglob("*.mp4")))

    def test_seek_against_sequential_decode(self):
        for name, times in [("bframes", list(range(100))),
                            ("vfr", [2, 3, 5, 8, 12, 13, 18, 19, 21, 22])]:
            with self.subTest(name=name):
                path = self.input / (name + ".mp4")
                write_clip(path, times)
                query = dict(type="input", filename=path.name)
                result = frames._request(query)
                self.assertEqual(result["frames"], len(times))
                if name == "vfr":
                    for actual, expected in zip(result["times"], times):
                        self.assertAlmostEqual(actual, (expected - times[0]) / 24, places=4)
                else:
                    self.assertAlmostEqual(result["duration"], 100 / 24)
                    self.assertIsNone(result["times"])
                with av.open(str(path)) as reference:
                    pixels = [frame.to_image().tobytes() for frame in reference.decode(video=0)]
                for n in (len(times)-1, 0, 1, len(times)//2, 4, len(times)-2):
                    data, origin = frames._request(dict(query, frame=n, version=result["version"]), True)
                    self.assertEqual(origin, "stream")
                    self.assertEqual(Image.open(BytesIO(data)).tobytes(), pixels[n])


class CompareRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from aiohttp import web
        from aiohttp.test_utils import TestClient, TestServer

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.enterContext(patch.object(folder_paths, "get_input_directory", return_value=str(self.root)))
        self.enterContext(patch.object(folder_paths, "get_temp_directory", return_value=str(self.root)))
        self.path = self.root / "对比 #1.mp4"
        write_clip(self.path, range(12))
        routes = web.RouteTableDef()
        package.video.register_compare_routes(routes)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def get(self, route, status=200, **query):
        response = await self.client.get("/funcode/video_compare/" + route, params=query)
        self.assertEqual(response.status, status)
        return response

    async def test_index_png_and_stale_file(self):
        query = dict(type="input", filename=self.path.name)
        info = await (await self.get("index", **query)).json()
        self.assertEqual(info["frames"], 12)
        query["version"] = info["version"]
        picture = await self.get("frame", frame="8", **query)
        self.assertEqual(picture.content_type, "image/png")
        self.assertEqual(picture.headers["X-Frame-Source"], "stream")
        self.assertEqual(Image.open(BytesIO(await picture.read())).size, (160, 96))
        for n in ["-1", "1.5", "12", "NaN"]:
            await self.get("frame", 400, frame=n, **query)
        self.path.write_bytes(b"changed")
        await self.get("frame", 409, frame="1", **query)

    async def test_restrict_sources(self):
        with patch.object(folder_paths, "get_output_directory", return_value=str(self.root / "out")):
            await self.get("index", 404, type="output", filename=self.path.name)
        for kind, path in (("recent", self.path.name), ("output", "../bad.mp4"), ("input", "../bad.mp4"), ("input", "a.png"),
                           ("input", "D:/video.mp4"), ("temp", self.path.name),
                           ("temp", "../" + "a"*32 + ".mp4")):
            await self.get("index", 400, type=kind, filename=path)
        await self.get("index", 403, type="input", filename=".funcode-trash/a.mp4")
        await self.get("index", 404, type="temp", filename="1"*32 + ".mp4")
        self.path.write_bytes(b"broken")
        await self.get("index", 422, type="input", filename=self.path.name)
