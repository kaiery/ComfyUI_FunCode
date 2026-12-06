import importlib.util
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import cv2
import numpy as np
import torch


def load_node_module(name):
    path = Path(__file__).resolve().parents[1] / "image" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SmartTilePlanner = load_node_module("smart_tile_planner_node").SmartTilePlannerFunCodeNode
AutoImageRegistration = load_node_module("auto_image_registration_node").AutoImageRegistration
h3_reference = load_node_module("h3_image_reference_conditioning_node")


class SmartTilePlannerTests(unittest.TestCase):
    def plan(self, width, height, candidate=3072, overlap=256, steps=6):
        image = torch.empty(1, 1, 1, 3).expand(1, height, width, 3)
        return SmartTilePlanner().plan(image, candidate, overlap, steps)

    def test_asymmetric_plan_drives_split_and_report_with_same_values(self):
        plan = self.plan(3584, 5120)
        self.assertEqual(plan["result"][:5], (3584, 3072, 256, 3584, 5120))
        panel, = plan["ui"]["tile_plan"]
        self.assertEqual(panel["image_size"], "3584 × 5120 px")
        self.assertEqual(panel["tile_size"], "3584 × 3072 px")
        self.assertEqual(panel["layout"], "2 行 × 1 列")
        self.assertIn("累计采样步数 24 → 12", panel["details"])

    def test_threshold_is_inclusive_and_only_applies_to_two_tiles(self):
        for width, expected_width in [(4608, 4608), (4609, 3072), (6144, 3072)]:
            with self.subTest(width=width):
                self.assertEqual(self.plan(width, 3072)["result"][0], expected_width)

    def test_extreme_short_axis_and_large_overlap(self):
        plan = self.plan(2, 198, candidate=128, overlap=4096, steps=0)
        self.assertEqual(plan["result"][:5], (2, 128, 4096, 2, 198))
        self.assertEqual(plan["ui"]["tile_plan"][0]["layout"], "4 行 × 1 列")
        self.assertNotIn("累计采样步数", plan["result"][-1])


class ImageRegistrationTests(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(20261206)
        image = np.full((224, 288, 3), 0.15, dtype=np.float32)
        for _ in range(85):
            center = tuple(int(v) for v in rng.integers(16, [272, 208]))
            radius = int(rng.integers(3, 13))
            color = tuple(rng.uniform(0.25, 0.95, 3))
            cv2.circle(image, center, radius, color, -1)
        self.reference = cv2.GaussianBlur(image, (3, 3), 0.7)
        self.node = AutoImageRegistration()

    def warp(self, matrix):
        return cv2.warpAffine(self.reference, np.asarray(matrix, dtype=np.float32), (288, 224),
                              borderMode=cv2.BORDER_REFLECT_101)

    def register(self, target, reference=None, **options):
        if reference is None:
            reference = self.reference
        return self.node.register(torch.from_numpy(reference).unsqueeze(0),
                                  torch.from_numpy(target).unsqueeze(0), **options)

    def error(self, image):
        return np.abs(image[12:-12, 12:-12] - self.reference[12:-12, 12:-12]).mean()

    def test_translation_recovers_coordinates_even_with_smaller_reference(self):
        target = self.warp([[1, 0, 5], [0, 1, -4]])
        small = cv2.resize(self.reference, (144, 112), interpolation=cv2.INTER_AREA)
        corrected, report = self.register(target, reference=small, method="affine")
        self.assertEqual(corrected.shape, (1, 224, 288, 3))
        self.assertLess(self.error(corrected[0].numpy()), self.error(target) * 0.15)
        self.assertIn("已应用全局仿射", report)

    def test_small_rotation_and_scale(self):
        target = self.warp(cv2.getRotationMatrix2D((144, 112), 0.65, 1.008))
        corrected, report = self.register(target)
        self.assertLess(self.error(corrected[0].numpy()), self.error(target) * 0.25)
        self.assertIn("已校正 1/1", report)

    def test_local_correction_improves_over_affine(self):
        x, y = np.meshgrid(np.arange(288, dtype=np.float32), np.arange(224, dtype=np.float32))
        target = cv2.remap(self.reference, x + 1.7 * np.sin(2 * np.pi * y / 224), y + 0.6,
                           cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101)
        affine, _ = self.register(target, method="affine")
        local, report = self.register(target)
        self.assertIn("局部校正", report)
        self.assertLess(self.error(local[0].numpy()), self.error(affine[0].numpy()) * 0.75)

    def test_batch_broadcast_and_passthrough_for_unneeded_correction(self):
        shifted = self.warp([[1, 0, 5], [0, 1, -4]])
        flat = np.full_like(self.reference, 0.25)
        target = torch.from_numpy(np.stack([shifted, self.reference, flat]))
        reference = torch.from_numpy(self.reference).unsqueeze(0)
        corrected, report = self.node.register(reference, target)
        self.assertEqual(corrected.shape, target.shape)
        self.assertTrue(torch.equal(corrected[1:], target[1:]))
        self.assertIn("已校正 1/3", report)
        self.assertIn("纹理不足", report)

    def test_nonmatching_aspect_ratio_and_disabled_preserve_original_tensor(self):
        target = torch.from_numpy(self.reference).unsqueeze(0)
        reference = target[:, :, :200]
        for options in ({}, {"enabled": False}, {"strength": 0}):
            with self.subTest(options=options):
                result, report = self.node.register(reference, target, **options)
                self.assertIs(result, target)
                self.assertIn("跳过", report)


class H3ReferenceConditioningTests(unittest.TestCase):
    def test_reference_size_uses_original_downscale_and_alignment_rules(self):
        tile = np.zeros((1409, 2241, 3), dtype=np.float32)
        for preset, expected in [
            ("跟随分块", (1440, 2272)), ("1024", (1024, 1632)),
            ("1280", (1280, 2048)), ("1536", (1440, 2272)),
        ]:
            with self.subTest(preset=preset):
                prepared = h3_reference._prepare_reference(cv2, tile, preset)
                self.assertEqual(prepared.shape[1:3], expected)

    def test_follow_tile_encodes_vae_once_beyond_native_reference_limit(self):
        image = torch.zeros(1, 1, 1, 3).expand(1, 2112, 2304, 3)
        reference_latent = torch.zeros(1, 24, 1, 132, 144)
        sample_latent = {"samples": torch.zeros(1, 24, 1, 64, 96)}
        clip = object()
        vae = SimpleNamespace(encode=Mock(return_value=reference_latent))
        positive = [[torch.zeros(1), {}]]
        native = Mock(return_value=SimpleNamespace(args=(positive, sample_latent)))
        modules = {
            "comfy_extras.nodes_minimax_h3": SimpleNamespace(MiniMaxH3ImageConditioning=SimpleNamespace(execute=native)),
            "node_helpers": SimpleNamespace(conditioning_set_values=lambda terms, values: [[terms[0][0], values]]),
        }
        with patch.dict(sys.modules, modules):
            conditioning, latent = h3_reference.H3ImageReferenceConditioningFunCodeNode().encode(
                clip, vae, image, "keep composition", width=1536, height=1024, 视觉编码尺寸="跟随分块",
            )

        vae.encode.assert_called_once()
        prepared = vae.encode.call_args.args[0]
        self.assertEqual(prepared.shape, (1, 2112, 2304, 3))
        self.assertEqual((native.call_args.kwargs["width"], native.call_args.kwargs["height"]), (1536, 1024))
        self.assertIs(native.call_args.kwargs["images"]["image_0"], prepared)
        self.assertNotIn("vae", native.call_args.kwargs)
        ref, = conditioning[0][1]["minimax_refs"]
        self.assertEqual((ref["latent_w"], ref["latent_h"]), (144, 132))
        self.assertIs(ref["latent"], reference_latent)
        self.assertIs(latent, sample_latent)


class WorkflowTextTests(unittest.TestCase):
    def test_h3_workflow_keeps_chinese_titles_and_notes(self):
        workflow_path = Path(__file__).resolve().parents[1] / "workflows" / "H3_Image_Tiled_Upscale_V1.4_FunCode.json"
        workflow = json.loads(workflow_path.read_text(encoding="utf-8"))
        titles = [item["title"] for item in workflow["nodes"] + workflow["groups"]]
        notes = [node["widgets_values"][0] for node in workflow["nodes"] if node["type"] == "Note"]
        self.assertIn("16 · H3 参考编码 / 视觉编码尺寸", titles)
        self.assertIn("B · 图块与原生采样尺寸", titles)
        self.assertIn("D · H3 参考编码与条件", titles)
        for label in titles + notes:
            self.assertNotIn("??", label)


if __name__ == "__main__":
    unittest.main()
