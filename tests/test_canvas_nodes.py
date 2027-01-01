"""Run with ComfyUI's Python. The fixture uses no running server or files."""

import asyncio
import base64
import importlib.util
import json
import math
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web
from PIL import Image


def load_module():
    server = SimpleNamespace(routes=web.RouteTableDef(), client_id="tab", send_sync=Mock())
    spec = importlib.util.spec_from_file_location(
        "canvas_nodes", Path(__file__).resolve().parents[1] / "image" / "canvas_nodes.py"
    )
    module = importlib.util.module_from_spec(spec)
    fake = SimpleNamespace(PromptServer=SimpleNamespace(instance=server))
    with patch.dict("sys.modules", {"server": fake, "folder_paths": SimpleNamespace()}):
        spec.loader.exec_module(module)
    return module, server


canvas, host = load_module()


class CanvasSyncTests(unittest.TestCase):
    def setUp(self):
        self.node = canvas.CanvasEditorFunCodeNode()
        self.source = {
            "background": {"id": 0, "contentId": "base"},
            "layers": [{"id": 1, "contentId": "portrait"}],
        }
        self.raw = json.dumps(self.source)
        self.saved = {"revision": "ok", "image": object(), "payload": self.source}
        host._funcode_canvas_storage = {"17": self.saved}
        host.send_sync = Mock()
        self.assertFalse(canvas._waiting)
        short = patch.object(canvas, "_CANVAS_TIMEOUT", 0.01)
        short.start()
        self.addCleanup(short.stop)

    def tearDown(self):
        self.assertFalse(canvas._waiting)

    def export(self, **data):
        req = SimpleNamespace(json=AsyncMock(return_value={"node_id": "17", **data}))
        return asyncio.run(canvas.funcode_canvas_export(req))

    def get_job(self, **params):
        req = SimpleNamespace(query={"node_id": "17", **params})
        return json.loads(asyncio.run(canvas.funcode_canvas_request(req)).text)

    @staticmethod
    def png():
        buffer = BytesIO()
        Image.new("RGB", (4, 3), (42, 64, 87)).save(buffer, "PNG")
        return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")

    def test_reuse_requires_both_receipt_and_matching_sources(self):
        self.assertEqual(self.node.canvas_execute("17", self.raw, "ok"), (self.saved["image"],))
        host.send_sync.assert_not_called()
        for layer, key in (("background", "contentId"), ("layers", "contentId"), ("layers", "id")):
            data = json.loads(self.raw)
            item = data[layer] if layer == "background" else data[layer][0]
            item[key] = "different"
            with self.assertRaisesRegex(RuntimeError, "超时"):
                self.node.canvas_execute("17", json.dumps(data), "ok")
        self.assertEqual(self.node.IS_CHANGED("17", "ok"), "ok")
        self.assertTrue(math.isnan(self.node.IS_CHANGED("17", "other")))

    def test_timeout_never_returns_none_or_discards_previous_image(self):
        for receipt in (None, "", "unknown"):
            with self.assertRaisesRegex(RuntimeError, r"Canvas Editor FunCode #17.*超时"):
                self.node.canvas_execute("17", self.raw, receipt)
            self.assertIs(host._funcode_canvas_storage["17"], self.saved)
            self.assertFalse(self.get_job(client_id="tab")["pending"])

    def test_http_recovery_and_correlated_response(self):
        def receive(name, message, client):
            self.assertEqual((name, client), ("funcode_canvas_update", "tab"))
            self.assertNotIn("canvas_data", message)
            self.assertFalse(self.get_job(client_id="another")["pending"])
            self.assertFalse(self.get_job(request_id="expired")["pending"])
            work = self.get_job(client_id="tab")
            self.assertEqual(work["request_id"], message["request_id"])
            self.assertEqual(work["canvas_data"]["background"], self.source["background"])
            response = self.export(request_id=work["request_id"], image_b64=self.png(), payload=work["canvas_data"])
            self.assertEqual(response.status, 200)
            self.assertIn("revision", json.loads(response.text))
        host.send_sync.side_effect = receive
        result, = self.node.canvas_execute(17, self.raw, "")
        self.assertEqual(tuple(result.shape), (1, 3, 4, 3))
        self.assertAlmostEqual(result[0, 0, 0, 0].item(), 42 / 255, places=6)
        self.assertIs(host._funcode_canvas_storage["17"]["image"], result)

    def test_late_reply_and_background_save_cannot_release_later_request(self):
        with self.assertRaisesRegex(RuntimeError, "超时"):
            self.node.canvas_execute("17", self.raw, "")
        expired = host.send_sync.call_args.args[1]["request_id"]
        def receive(name, message, client):
            response = self.export(request_id=expired, image_b64=self.png())
            self.assertEqual(response.status, 409)
            self.assertIs(host._funcode_canvas_storage["17"], self.saved)
            self.assertEqual(self.export(image_b64=self.png()).status, 200)
            self.assertTrue(self.get_job(client_id="tab")["pending"])
            self.export(request_id=message["request_id"], error="无法读取图片")
        host.send_sync.side_effect = receive
        with self.assertRaisesRegex(RuntimeError, "无法读取图片"):
            self.node.canvas_execute("17", self.raw, "")

    def test_bad_png_and_export_error_reach_execution(self):
        for fields, message in (({"image_b64": "invalid"}, "解码"), ({"error": "导出失败"}, "导出失败")):
            host.send_sync.side_effect = lambda name, job, sid: self.export(request_id=job["request_id"], **fields)
            with self.assertRaisesRegex(RuntimeError, message):
                self.node.canvas_execute("17", self.raw, "")
            self.assertIs(host._funcode_canvas_storage["17"], self.saved)

    def test_dispatch_error_is_visible_and_cleanup_allows_retry(self):
        host.send_sync.side_effect = OSError("unavailable")
        with self.assertRaisesRegex(OSError, "unavailable"):
            self.node.canvas_execute("17", self.raw, "")
        self.assertEqual(self.node.canvas_execute("17", self.raw, "ok"), (self.saved["image"],))

    def test_retry_uses_the_same_ticket_and_does_not_repeat_the_image_payload(self):
        notifications = []

        def deliver(name, message, client):
            notifications.append(message.copy())
            if len(notifications) == 2:
                self.export(request_id=message["request_id"], image_b64=self.png())

        host.send_sync.side_effect = deliver
        with patch.object(canvas, "_CANVAS_TIMEOUT", 5):
            image, = self.node.canvas_execute("17", self.raw, "")
        self.assertEqual(len(notifications), 2)
        self.assertEqual(notifications[0], notifications[1])
        self.assertNotIn("canvas_data", notifications[0])
        self.assertEqual(tuple(image.shape), (1, 3, 4, 3))

    def test_missing_browser_or_malformed_input_is_explained(self):
        with patch.object(host, "sockets", {}, create=True), patch.object(host, "client_id", None):
            with self.assertRaisesRegex(RuntimeError, "没有已连接"):
                self.node.canvas_execute("17", self.raw)
        for bad in ("{", "42"):
            with self.assertRaisesRegex(ValueError, "画布数据"):
                self.node.canvas_execute("17", bad)
        host.send_sync.assert_not_called()

    def test_legacy_client_can_still_load_an_unconnected_canvas(self):
        def receive(name, message, client):
            self.assertIsNone(message["canvas_data"])
            self.assertEqual(self.export(image_b64=self.png()).status, 200)
        host._funcode_canvas_storage.clear()
        host.send_sync.side_effect = receive
        image, = self.node.canvas_execute("17")
        self.assertEqual(tuple(image.shape), (1, 3, 4, 3))


if __name__ == "__main__":
    unittest.main()
