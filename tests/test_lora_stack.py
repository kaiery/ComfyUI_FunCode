"""Local tests using tiny CPU patches, no downloaded model or network access."""
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import Image, folder_paths, package, torch
from lora_stack_fixture import tiny_model, write_lora
from nodes import LoraLoaderModelOnly

loaders = package.loaders
node = loaders.LoraStackModelOnlyFunCodeNode
catalog = loaders.model_catalog
metadata = loaders.lora_metadata
preview = loaders.model_preview


class StackTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(self.root / "user")))
        folders = {k: ([str(self.root / k)], {".safetensors", ".pt"}) for k in catalog.KINDS}
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths, folders))
        self.a = "A/蓝色.safetensors"
        self.b = "B/model.v1.safetensors"
        self.model = self.root / "loras" / self.a
        write_lora(self.model, "light, Blue", 2.0)
        write_lora(self.root / "loras" / self.b, "blue, vivid", 4.0)

    def test_schema_and_noop(self):
        self.assertIs(package.NODE_CLASS_MAPPINGS[node.__name__], node)
        self.assertEqual(node.RETURN_NAMES, ("model", "trigger_word", "loaded_loras"))
        self.assertEqual(node.RETURN_TYPES, ("MODEL", "STRING", "STRING"))
        self.assertEqual(node.INPUT_TYPES()["optional"]["lora_stack"][0], "LORA_STACK")
        self.assertEqual(node.INPUT_TYPES()["optional"]["stack_config"][0], "FUNCODE_LORA_LIST")
        base = object()
        self.assertEqual(node().apply_stack(base)["result"], (base, "", ""))
        config = {"rows": [{"path": "missing.pt", "weight": 0}, {"path": self.a, "enabled": False}]}
        result = node().apply_stack(base, [(self.a, 1, 0)], json.dumps(config))
        self.assertEqual(result["result"], (base, "", ""))
        self.assertEqual(result["ui"]["external_loras"][0]["reason"], "内部覆盖")

    def test_real_rank_one_patches_match_native_in_order(self):
        base = tiny_model()
        expected, = LoraLoaderModelOnly().load_lora_model_only(base, self.a, 0.75)
        expected, = LoraLoaderModelOnly().load_lora_model_only(expected, self.b, -0.25)
        stack = [(self.a.replace("/", "\\"), .75, 10), (self.b, .9, -5)]
        result = node().apply_stack(base, stack, {"rows": [{"path": self.b, "weight": -0.25}]})
        output, words, tags = result["result"]
        key = "diffusion_model.0.weight"
        self.assertEqual([p[0] for p in output.patches[key]], [.75, -.25])
        self.assertFalse(base.patches)
        actual = output.patch_weight_to_device(key, torch.device("cpu"), return_weight=True)
        native = expected.patch_weight_to_device(key, torch.device("cpu"), return_weight=True)
        self.assertTrue(torch.equal(actual, native))
        self.assertTrue(torch.equal(actual, torch.full((2, 2), .5)))
        self.assertEqual(words, "light, Blue, vivid")
        self.assertEqual(tags, "<lora:A/蓝色:0.75> <lora:B/model.v1:-0.25>")
        self.assertEqual(len(result["ui"]["external_loras"]), 2)

    def test_incompatible_lora_is_reported_and_omitted_from_both_outputs(self):
        from safetensors.torch import save_file
        save_file({"unrelated.diff": torch.ones(2, 2)}, str(self.model),
                  metadata={"modelspec.trigger_phrase": "should not appear"})
        base = tiny_model()
        with self.assertLogs(level="WARNING"):
            result = node().apply_stack(base, [(self.a, 1, 0)])
        self.assertEqual(result["result"], (base, "", ""))
        self.assertEqual(result["ui"]["unmatched_loras"], [self.a])

    def test_solo_overrides_switches_and_external(self):
        config = {"rows": [{"path": self.a, "enabled": False}, {"path": self.b}], "solo": self.a}
        active, _ = loaders.lora_stack_node.plan(config, [("missing.pt", 1, 1)])
        self.assertEqual([(name, w) for name, w, _ in active], [(self.a, 1)])
        self.assertFalse(config["rows"][0]["enabled"])

    def test_external_duplicates_extensions_and_invalid_curves(self):
        active, _ = loaders.lora_stack_node.plan({}, [(self.a, 0, 3), ("A/蓝色", 0.8, 0)])
        self.assertEqual([(name, w) for name, w, _ in active], [(self.a, .8)])
        with self.assertRaisesRegex(ValueError, "曲线"):
            loaders.lora_stack_node.plan({}, [(self.a, 1, 1, {"enabled": True})])
        with self.assertRaisesRegex(ValueError, "重复"):
            loaders.lora_stack_node.plan({"rows": [{"path": self.a}, {"path": self.a}]}, None)
        for weight in [float("nan"), float("inf"), 101, "error", True]:
            with self.assertRaises(ValueError):
                loaders.lora_stack_node.plan({}, [(self.a, weight, 1)])

    def test_missing_preflight_before_applying_anything(self):
        self.assertIn("missing.pt", node.VALIDATE_INPUTS({"rows": [{"path": "missing.pt"}]}))
        self.assertIs(node.VALIDATE_INPUTS({"rows": [{"path": "missing.pt", "enabled": False}]}), True)
        with patch.object(LoraLoaderModelOnly, "load_lora_model_only") as load:
            with self.assertRaisesRegex(FileNotFoundError, "missing.pt"):
                node().apply_stack(None, [(self.a, 1, 1), ("missing.pt", 1, 1)])
            load.assert_not_called()

    def test_trigger_priority_and_file_version(self):
        side = self.model.with_suffix(".metadata.json")
        config = json.dumps({"rows": [{"path": self.a}]})
        old = node.IS_CHANGED(config)
        side.write_text('{"civitai":{"trainedWords":["cool", "Vivid, cool"]},"base_model":"Anima"}')
        self.assertEqual(metadata.read_metadata(self.model), (["cool", "Vivid"], "Anima"))
        self.assertNotEqual(old, node.IS_CHANGED(config))
        side.write_text("broken")
        self.assertEqual(metadata.read_metadata(self.model), (["light", "Blue"], "Tiny"))
        self.model.write_bytes(b"\xff" * 8)
        self.model.with_suffix(".trigger.txt").write_text("separate")
        self.assertEqual(metadata.read_metadata(self.model)[0], ["separate"])
        examples = self.model.with_suffix("")
        examples.mkdir()
        (examples / "example.txt").write_text('{"prompt": "ordinary caption"}\ntriggerWord: 触发词：blue sky，ocean',
                                               encoding="utf-8")
        self.assertEqual(metadata.read_metadata(self.model)[0], ["blue sky", "ocean"])

    def test_placeholder_words_are_skipped_in_previews_and_stack_output(self):
        self.model.with_suffix(".metadata.json").write_text(json.dumps({
            "base_model": "Null", "civitai": {"trainedWords": ["无", "NONE", "Null"]},
        }), encoding="utf-8")
        self.assertEqual(metadata.read_metadata(self.model), (["light", "Blue"], "Tiny"))
        write_lora(self.model, "None")
        examples = self.model.with_suffix("")
        examples.mkdir()
        (examples / "example.txt").write_text("triggerWord: 触发词：无", encoding="utf-8")
        self.assertEqual(metadata.read_metadata(self.model), ([], "Tiny"))
        _, words, tags = node().apply_stack(tiny_model(), [(self.a, 1, 0)])["result"]
        self.assertEqual(words, "")
        self.assertEqual(tags, "<lora:A/蓝色:1>")
        self.model.with_suffix(".trigger.txt").write_text(
            "暂无触发词, 无袖, null, Null style, NONE, 无袖, Sky", encoding="utf-8")
        self.assertEqual(metadata.read_metadata(self.model)[0], ["无袖", "Null style", "Sky"])
        _, words, _ = node().apply_stack(tiny_model(), [(self.a, 1, 0), (self.b, 1, 0)])["result"]
        self.assertEqual(words, "无袖, Null style, Sky, blue, vivid")

    def test_invalid_paths_and_wrong_categories(self):
        for path in ("../a.pt", "a/../../a.pt", "C:\\input\\a.pt", "/a.pt", "\\\\host\\a.pt",
                     "a/.. /b.pt", ".git/a.pt", "a.jpg", "file.pt:x", ""):
            with self.assertRaises(ValueError):
                catalog.resolve_model("loras", path)
        with self.assertRaises(ValueError):
            catalog.list_models("input")
        with self.assertRaises(ValueError):
            catalog.resolve_model("input", self.a)

    def test_multiple_roots_and_model_categories(self):
        other = self.root / "more"
        folder_paths.folder_names_and_paths["loras"][0].append(str(other))
        write_lora(other / self.a)
        write_lora(other / "C/蓝色.safetensors")
        for kind in ("checkpoints", "diffusion_models", "embeddings"):
            write_lora(self.root / kind / self.b)
        self.assertEqual(catalog.resolve_model("loras", self.a), self.model)
        self.assertEqual(len(catalog.list_models("loras")["items"]), 3)
        self.assertEqual([item["kind"] for item in catalog.list_models("checkpoints")["items"]],
                         ["checkpoints", "diffusion_models"])
        self.assertEqual(len(catalog.list_models("embeddings")["items"]), 1)

    @unittest.skipUnless(catalog._logical_key, "Native name ordering requires Windows")
    def test_explorer_order_uses_filename_before_directory(self):
        expected = ["Z10/@Kook.pt", "Z2/@redbook.pt", "Z2/@小红书经典款.pt", "Z2/074.pt",
                    "Z10/2020.pt", "Z2/Style 2.pt", "Z10/Style 2.pt", "Z2/Style 10.pt"]
        for name in reversed(expected):
            model = self.root / "embeddings" / name
            model.parent.mkdir(parents=True, exist_ok=True)
            model.touch()
        result = catalog.list_models("embeddings")
        self.assertTrue(result["windowsOrder"])
        self.assertEqual([item["path"] for item in result["items"]], expected)
        self.assertEqual(result["folderNames"], ["Z2", "Z10"])

    def test_fallback_without_native_comparator(self):
        with patch.object(catalog, "_logical_key", None):
            result = catalog.list_models("loras")
        self.assertFalse(result.get("windowsOrder"))
        self.assertEqual({item["path"] for item in result["items"]}, {self.a, self.b})

    def test_still_fallback_refresh_and_no_preview(self):
        self.assertIsNone(preview.thumbnail(self.model, 128))
        folder = self.model.with_suffix("")
        folder.mkdir()
        (folder / "bad.jpg").write_bytes(b"broken")
        Image.new("RGB", (320, 160), "blue").save(folder / "test.jpeg")
        data = preview.thumbnail(self.model, 128)
        self.assertEqual(Image.open(BytesIO(data)).size, (128, 64))
        picture = self.model.with_suffix(".PNG")
        Image.new("RGB", (108, 160), "red").save(picture)
        self.assertNotEqual(preview.thumbnail(self.model, 128), data)
        Image.new("RGB", (32, 32), "white").save(picture)
        self.assertEqual(Image.open(BytesIO(preview.thumbnail(self.model, 128))).size, (32, 32))
