"""Paired loader and stack nodes. Isolated roots, synthetic CPU weights only."""

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import folder_paths, package, torch
from lora_stack_fixture import tiny_model, write_lora
from model_loader_fixture import CHECKPOINT, DIFFUSION, write_picker_models, write_curve_examples
from comfy_execution.graph_utils import ExecutionBlocker
from comfy.patcher_extension import WrappersMP
from nodes import CheckpointLoaderSimple, UNETLoader


loaders = package.loaders
diff = loaders.DiffusionLoraStackFunCodeNode
ckpt = loaders.CheckpointLoraStackFunCodeNode
A, B = "Set/Style 118.safetensors", "Set/Style 119.safetensors"
SOURCES = [(diff, "unet_name", DIFFUSION), (ckpt, "ckpt_name", CHECKPOINT)]


class LoaderStackTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(self.root / "user")))
        folders = {k: ([str(self.root / k)], folder_paths.supported_pt_extensions) for k in loaders.model_catalog.KINDS}
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths, folders))
        self.enterContext(patch.object(folder_paths, "filename_list_cache", {}))
        self.enterContext(patch("comfy.model_management.get_torch_device", return_value=torch.device("cpu")))
        write_lora(self.root / "loras" / A, "light, blue")
        write_lora(self.root / "loras" / B, "Blue, vivid", 2.0)

    def put(self, node, path):
        target = self.root / node.LOADER.KIND / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.touch()
        return target

    def test_registration_and_contract(self):
        for node, name, _ in SOURCES:
            title = "Diffusion" if node is diff else "Checkpoint"
            self.assertIs(package.NODE_CLASS_MAPPINGS[node.__name__], node)
            self.assertEqual(package.NODE_DISPLAY_NAME_MAPPINGS[node.__name__], title + " + LoRA Stack FunCode")
            self.assertEqual(node.CATEGORY, "FunCode/Loaders")
            self.assertTrue(node.HAS_INTERMEDIATE_OUTPUT)
            ports = () if node is diff else ("clip", "vae")
            self.assertEqual(node.RETURN_NAMES, ("model", *ports, "trigger_word", "loaded_loras", "base_model"))
            self.assertEqual(node.RETURN_TYPES, ("MODEL", *(p.upper() for p in ports), "STRING", "STRING", "MODEL"))
            self.assertEqual(len(node.OUTPUT_TOOLTIPS), len(node.RETURN_TYPES))
            inputs = node.INPUT_TYPES()
            self.assertEqual(inputs["required"], {})
            self.assertEqual(inputs["hidden"]["unique_id"], "UNIQUE_ID")
            optional = inputs["optional"]
            for key in ("model", "lora_stack", *ports):
                self.assertTrue(optional[key][1]["forceInput"])
            self.assertTrue(optional[name][1]["socketless"])
            self.assertEqual(optional["stack_config"][0], "FUNCODE_LORA_LIST")
            self.assertEqual("weight_dtype" in optional, node is diff)
        self.assertEqual(diff.INPUT_TYPES()["optional"]["weight_dtype"][0],
                         UNETLoader.INPUT_TYPES()["required"]["weight_dtype"][0])
        self.assertIn("model", loaders.LoraStackModelOnlyFunCodeNode.INPUT_TYPES()["required"])
        self.assertNotIn("stack_config", loaders.CheckpointLoaderFunCodeNode.INPUT_TYPES()["required"])

    def test_validation_skips_only_inactive_source(self):
        for node, field, path in SOURCES:
            self.assertIn("选择", node.VALIDATE_INPUTS())
            self.assertIn("找不到", node.VALIDATE_INPUTS(**{field: path}))
            self.assertIs(node.VALIDATE_INPUTS(model=None, **{field: path}), True)
            self.assertIn("曲线", node.VALIDATE_INPUTS(model=None,
                          stack_config={"rows": [{"path": A, "curve": {"enabled": True}}]}))
            self.assertEqual(node.IS_CHANGED(model=None, **{field: path}), (None, ()))
            self.put(node, path)
            self.assertIs(node.VALIDATE_INPUTS(**{field: path}), True)
        self.assertIn("精度", diff.VALIDATE_INPUTS(unet_name=DIFFUSION, weight_dtype="fp99"))
        self.assertIs(diff.VALIDATE_INPUTS(unet_name=DIFFUSION, weight_dtype=None), True)
        for key in ("clip", "vae"):
            self.assertIn("MODEL", ckpt.VALIDATE_INPUTS(ckpt_name=CHECKPOINT, **{key: None}))
            with self.assertRaisesRegex(ValueError, "MODEL"):
                ckpt().load_stack(ckpt_name=CHECKPOINT, **{key: object()})
        with patch.object(CheckpointLoaderSimple, "load_checkpoint", return_value=(object(), None, None)):
            with self.assertRaisesRegex(ValueError, "CLIP"):
                ckpt().load_stack(ckpt_name=CHECKPOINT)

    def test_connected_components_never_inherit_local_checkpoint(self):
        base, clip, vae = tiny_model(), object(), object()
        node = ckpt()
        self.put(ckpt, CHECKPOINT)
        with patch.object(CheckpointLoaderSimple, "load_checkpoint", return_value=(tiny_model(), object(), object())) as load:
            node.load_stack(ckpt_name=CHECKPOINT)
            self.assertEqual(node.load_stack(ckpt_name="missing.pt", model=base, clip=clip, vae=vae)["result"],
                             (base, clip, vae, "", "", base))
            model, no_clip, no_vae, *rest = node.load_stack(model=base)["result"]
            self.assertIs(model, base)
            self.assertEqual(rest, ["", "", base])
            for key, output in [("CLIP", no_clip), ("VAE", no_vae)]:
                self.assertIsInstance(output, ExecutionBlocker)
                self.assertIn(key, output.message)
            self.assertEqual(load.call_count, 1)
            node.load_stack(ckpt_name=CHECKPOINT)
            self.assertEqual(load.call_count, 2)
        with self.assertRaisesRegex(ValueError, "MODEL"):
            node.load_stack(model=None)

    def test_single_source_cache_tracks_file_precision_and_path(self):
        file = self.put(diff, DIFFUSION)
        self.put(diff, "other.pt")
        node = diff()
        with patch.object(UNETLoader, "load_unet", side_effect=lambda *_: (tiny_model(),)) as load:
            first = node.load_stack(unet_name=DIFFUSION)["result"][0]
            for weight in (.3, -.1, .8):
                value = dict(rows=[dict(path=A, weight=weight)])
                model, _, _, base = node.load_stack(unet_name=DIFFUSION.replace("/", "\\"), stack_config=value)["result"]
                self.assertIs(base, first)
                self.assertFalse(base.patches)
                self.assertEqual([p[0] for p in model.patches["diffusion_model.0.weight"]], [weight])
            self.assertEqual(load.call_count, 1)
            stamp = node.IS_CHANGED(unet_name=DIFFUSION)
            file.write_bytes(b"changed")
            self.assertNotEqual(stamp, node.IS_CHANGED(unet_name=DIFFUSION))
            self.assertIsNot(first, node.load_stack(unet_name=DIFFUSION)["result"][0])
            precision = next(x for x in UNETLoader.INPUT_TYPES()["required"]["weight_dtype"][0] if x != "default")
            node.load_stack(unet_name=DIFFUSION, weight_dtype=precision)
            load.assert_called_with(DIFFUSION, precision)
            node.load_stack(unet_name="other.pt")
            node.load_stack(unet_name=DIFFUSION)
            self.assertEqual(load.call_count, 5)

    def test_external_overlay_solo_and_file_watches(self):
        for node, _, _ in SOURCES:
            source = tiny_model()
            already = diff().load_stack(model=source, stack_config={"rows": [{"path": A, "weight": .2}]})["result"][0]
            stack = [(A, .5, 1), (B, .8, 0)]
            local = dict(rows=[dict(path=B, weight=-.25)])
            result = node().load_stack(model=already, stack_config=local, lora_stack=stack, unique_id="pair")
            model, *_, words, tags, base = result["result"]
            self.assertIs(base, already)
            self.assertEqual([p[0] for p in base.patches["diffusion_model.0.weight"]], [.2])
            self.assertEqual([p[0] for p in model.patches["diffusion_model.0.weight"]], [.2, .5, -.25])
            self.assertEqual(words, "light, blue, vivid")
            self.assertEqual(tags, "<lora:Set/Style 118:0.5> <lora:Set/Style 119:-0.25>")
            self.assertEqual(result["ui"]["external_loras"][-1]["reason"], "内部覆盖")
            def fingerprint():
                return node.IS_CHANGED(model=None, lora_stack=None, stack_config=local, unique_id="pair")
            before = fingerprint()
            # Windows keeps the safetensors mapping open on the patched branch.
            path = self.root / "loras" / A
            info = path.stat()
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000_000))
            self.assertNotEqual(fingerprint(), before)
            local["solo"] = B
            result = node().load_stack(model=source, stack_config=local, lora_stack=stack)
            self.assertEqual(result["result"][-2], "<lora:Set/Style 119:-0.25>")

    @torch.inference_mode()
    def test_native_checkpoint_and_diffusion_with_dynamic_and_static_rows(self):
        write_picker_models(self.root)
        write_curve_examples(self.root)
        config = dict(rows=[dict(path=A, weight=.6), dict(path=B,
                      curve=dict(version=1, enabled=True, points=[[0, 0], [1, 1]]))])
        for cls, field, name in SOURCES:
            node = cls()
            inputs = {field: name}
            output = node.load_stack(stack_config=config, **inputs)
            model, *components, words, tags, base = output["result"]
            self.assertEqual(words, "Style 118, Style 119")
            self.assertEqual(tags, "<lora:Set/Style 118:0.6>")
            self.assertEqual([row["mode"] for row in output["ui"]["lora_rows"]], ["静态", "动态"])
            self.assertTrue(model.patches)
            self.assertFalse(base.patches)
            self.assertTrue(model.get_all_wrappers(WrappersMP.APPLY_MODEL))
            self.assertFalse(base.get_all_wrappers(WrappersMP.APPLY_MODEL))
            self.assertEqual(node.load_stack(**inputs)["result"], (base, *components, "", "", base))
            if cls is ckpt:
                clip, vae = components
                self.assertIsNotNone(vae.first_stage_model)
                self.assertEqual(clip.encode_from_tokens(clip.tokenize("test")).shape, (1, 77, 768))
