"""Phase three. Use only synthetic tensors and isolated registered roots."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import folder_paths, package, torch
from model_loader_fixture import CHECKPOINT, DIFFUSION, EMBEDDING, write_picker_models
from nodes import CheckpointLoaderSimple, UNETLoader

loaders = package.loaders
catalog = loaders.model_catalog
routes = loaders.gallery_routes
checkpoint = loaders.CheckpointLoaderFunCodeNode
diffusion = loaders.DiffusionModelLoaderFunCodeNode
embedding = loaders.EmbeddingSelectorFunCodeNode


class ModelLoaderTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(self.root / "user")))
        folders = {kind: ([str(self.root / kind)], folder_paths.supported_pt_extensions)
                   for kind in catalog.KINDS}
        folders["diffusion_models"][0].insert(0, str(self.root / "unet"))
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths, folders))
        self.enterContext(patch.object(folder_paths, "filename_list_cache", {}))

    def put(self, kind, name):
        path = self.root / kind / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
        return path

    def test_registration_and_native_options(self):
        for node, title, field, outputs in [
            (checkpoint, "Checkpoint Loader FunCode", "ckpt_name", ("MODEL", "CLIP", "VAE")),
            (diffusion, "Diffusion Model Loader FunCode", "unet_name", ("MODEL",)),
            (embedding, "Embedding Selector FunCode", "embedding_name", ("STRING",)),
        ]:
            self.assertIs(package.NODE_CLASS_MAPPINGS[node.__name__], node)
            self.assertEqual(package.NODE_DISPLAY_NAME_MAPPINGS[node.__name__], title)
            self.assertEqual(node.CATEGORY, "FunCode/Loaders")
            self.assertEqual(node.RETURN_TYPES, outputs)
            inputs = node.INPUT_TYPES()["required"]
            self.assertEqual(inputs[field][0], "FUNCODE_MODEL_PICKER")
            self.assertTrue(inputs[field][1]["socketless"])
            self.assertEqual(inputs[field][1]["default"], "")
        self.assertEqual(diffusion.INPUT_TYPES()["required"]["weight_dtype"][0],
                         UNETLoader.INPUT_TYPES()["required"]["weight_dtype"][0])

    def test_reject_empty_missing_outside_and_wrong_model_category(self):
        for node in [checkpoint, diffusion, embedding]:
            self.put("loras", "other.pt")
            for value in ("", None, 1, [], {}, "other.pt", "C:/model.pt", "/model.pt",
                          "../loras/other.pt", "X\\..\\model.pt", "folder/test.jpg", "bad\0name.pt"):
                with self.subTest(node=node.KIND, name=value):
                    self.assertIsInstance(node.VALIDATE_INPUTS(**{node.FIELD: value}), str)
                    with self.assertRaises(ValueError):
                        getattr(node(), node.FUNCTION)(value)
            self.put(node.KIND, "old.pt")
            self.assertIs(node.VALIDATE_INPUTS(**{node.FIELD: "old.pt"}), True)
        self.assertIsInstance(diffusion.VALIDATE_INPUTS("old.pt", "fp99"), str)
        with self.assertRaises(ValueError):
            diffusion().load_unet("old.pt", "fp99")

    def test_scoped_gallery_keeps_identically_named_models_separate(self):
        name = "Base/Scene.safetensors"
        for kind in ("checkpoints", "diffusion_models"):
            self.put(kind, name)
            loaders.gallery_store.set_favorite("test", kind, name, kind == "checkpoints")
        self.put("unet", "Legacy/test.pt")
        self.put("unet", name)
        def names(**query):
            response = routes._read("list", dict(tab="checkpoints", **query), "test")
            return {(i["kind"], i["path"], bool(i.get("favorite"))) for i in json.loads(response.body)["items"]}
        a = {("checkpoints", name, True)}
        b = {("diffusion_models", name, False), ("diffusion_models", "Legacy/test.pt", False)}
        self.assertEqual(names(), a | b)
        self.assertEqual(names(kind="checkpoints"), a)
        self.assertEqual(names(kind="diffusion_models"), b)
        self.assertEqual(catalog.resolve_model("diffusion_models", name), self.root / "unet" / name)
        for bad in ["loras", "embeddings", "input", "../outside", ""]:
            with self.assertRaises(ValueError):
                names(kind=bad)

    def test_native_loaders_get_normalized_real_path_and_requested_precision(self):
        path = "Base/Test.v1.safetensors"
        windows = path.replace("/", "\\")
        for node in [checkpoint, diffusion]:
            self.put(node.KIND, path)
            routes._post("edit", dict(kind=node.KIND, path=path, alias="自定义名称", revision=""), "test")
        result = object(), object(), object()
        with patch.object(CheckpointLoaderSimple, "load_checkpoint", return_value=result) as call:
            self.assertEqual(checkpoint().load_checkpoint(windows), result)
            call.assert_called_once_with(path)
        with patch.object(UNETLoader, "load_unet", return_value=result[:1]) as call:
            for dtype in UNETLoader.INPUT_TYPES()["required"]["weight_dtype"][0]:
                self.assertEqual(diffusion().load_unet(windows, dtype), result[:1])
                call.assert_called_with(path, dtype)
        with patch.object(CheckpointLoaderSimple, "load_checkpoint", return_value=(object(), None, None)):
            with self.assertRaisesRegex(ValueError, "CLIP"):
                checkpoint().load_checkpoint(path)

    def test_refresh_when_weights_change_but_not_when_alias_changes(self):
        for node in [checkpoint, diffusion, embedding]:
            path = self.put(node.KIND, "A/model.v2.pt")
            inputs = {node.FIELD: "A/model.v2.pt"}
            before = node.IS_CHANGED(**inputs)
            routes._post("edit", dict(kind=node.KIND, path="A/model.v2.pt", alias="海岸", revision=""), "test")
            self.assertEqual(node.IS_CHANGED(**inputs), before)
            path.write_bytes(b"replacement")
            self.assertNotEqual(node.IS_CHANGED(**inputs), before)

    def test_embedding_text_matches_copy_and_handles_suffix_collisions(self):
        name = "Group/词.v2.pt"
        self.put("embeddings", name)
        prior = embedding.IS_CHANGED(name)
        self.assertEqual(embedding().select_embedding(name.replace("/", "\\")), ("embedding:Group/词.v2",))
        cases = {
            name: "embedding:Group/词.v2.pt",
            "Group/词.v2.safetensors": "embedding:Group/词.v2",
            "Group/词.v2.pt.safetensors": "embedding:Group/词.v2.pt.safetensors",
            "a(b).bin": r"embedding:a\(b\)",
            "different.pth": "embedding:different.pth",
        }
        for path in cases:
            self.put("embeddings", path)
        self.assertNotEqual(prior, embedding.IS_CHANGED(name))
        listing = catalog.list_models("embeddings")["items"]
        self.assertEqual({i["path"]: i["embedding"] for i in listing}, cases)
        for path, expected in cases.items():
            self.assertEqual(embedding().select_embedding(path), (expected,))
            info = routes._read("info", dict(kind="embeddings", path=path), "test")
            self.assertEqual(json.loads(info.body)["embedding"], expected)

    def test_native_cpu_checkpoint_diffusion_and_embedding_tokenization(self):
        write_picker_models(self.root)
        with torch.inference_mode():
            model, clip, vae = checkpoint().load_checkpoint(CHECKPOINT)
            standalone, = diffusion().load_unet(DIFFUSION, "default")
            self.assertEqual(model.model.diffusion_model.in_channels, standalone.model.diffusion_model.in_channels)
            self.assertIsNotNone(vae.first_stage_model)
            prompt, = embedding().select_embedding(EMBEDDING)
            self.assertEqual(prompt, "embedding:示例/Harbor.v1")
            tokens = clip.tokenize(prompt)
            tensor = tokens["l"][0][1][0]
            self.assertTrue(torch.equal(tensor, torch.full((768,), 0.375)))
            self.assertEqual(clip.encode_from_tokens(tokens).shape, (1, 77, 768))

            other = "示例/Harbor.v1.pt"
            torch.save({"emb_params": torch.full((1, 768), 0.125)}, self.root / "embeddings" / other)
            selected, = embedding().select_embedding(other)
            self.assertEqual(selected, "embedding:" + other)
            self.assertTrue(torch.equal(clip.tokenize(selected)["l"][0][1][0], torch.full((768,), 0.125)))
