"""Phase four. Local V2 groups, no real model downloads or production database."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import folder_paths, package
from lora_stack_fixture import write_lora, tiny_model

routes = package.loaders.gallery_routes
store = package.loaders.gallery_store
node = package.loaders.LoraStackModelOnlyFunCodeNode


class MaterialsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(root / "user")))
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths, {"loras": ([str(root)], {".safetensors"})}))
        self.name = "Moss/5-概念/Slider.v1.safetensors"
        self.model = root / self.name
        self.query = dict(path=self.name, kind="loras")
        self.stack = {"rows": [self.query]}
        write_lora(self.model, "header")
        self.folder = self.model.with_suffix("")
        self.folder.mkdir()
        self.common = dict(schemaVersion=2, generationId="batch", source="civitai", modelId="31", modelVersionId="42",
                           modelName="Slider | MOSS", modelVersionName="v1", modelFile=self.model.name,
                           triggerWords=["c2n0n"], triggerStatus="present")
        self.main = dict(self.common, modelType="Checkpoint", baseModel="MOSS Image", recommendedWeight=0.75,
                         modelUrl="https://civitai.red/models/31/?modelVersionId=42",
                         description={"modelHtml": "<script>alert(1)</script>"})
        self.example = dict(self.common, examples=[])
        self.write("model.md", "# Slider")
        self.publish()

    def write(self, name, data):
        (self.folder / name).write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")

    def publish(self):
        self.write("model.json", self.main)
        self.write("example.json", self.example)

    def get(self, action="details"):
        return json.loads(routes._read(action, self.query, "a").text)

    def post(self, action="edit", **fields):
        return json.loads(routes._post(action, dict(self.query, **fields), "a").text)

    def test_model_identity_and_no_trigger_pollution(self):
        self.write("model.md", "# Slider\n\n[Guide](https://example.org/)")
        self.model.with_suffix(".metadata.json").write_text('{"trainedWords":["wrong"]}')
        data = self.get()
        self.assertNotIn("modelHtml", str(data))
        self.assertEqual(data["profile"]["modelType"], "Checkpoint")
        self.assertEqual(data["profile"]["modelUrl"], self.main["modelUrl"])
        self.assertEqual(data["triggerOrigin"], "modelV2")
        self.assertEqual(self.get("info")["triggers"], ["c2n0n"])
        self.assertEqual(routes._bases([self.query]), ["MOSS Image"])
        self.assertEqual(routes._index([self.query], True)[0]["detectedTriggers"], ["c2n0n"])
        self.assertNotIn("profile", self.get("info"))
        _, words, tags = node().apply_stack(tiny_model(), stack_config=self.stack)["result"]
        self.assertEqual((words, tags), ("c2n0n", "<lora:Moss/5-概念/Slider.v1:1>"))

    def test_conflicts_empty_unknown_backup(self):
        self.example["triggerWords"] = ["backup"]
        self.publish()
        self.assertTrue(self.get()["warnings"])
        self.assertEqual(self.get()["triggers"], ["c2n0n"])
        self.main.update(triggerWords=[], triggerStatus="empty")
        self.publish()
        self.assertEqual(self.get()["triggers"], [])
        saved = self.post(revision="", triggers="Manual")
        self.assertEqual(self.get()["triggers"], ["Manual"])
        self.post(revision=saved["revision"])
        self.main["triggerStatus"] = "unknown"
        self.publish()
        self.assertEqual(self.get()["triggers"], ["backup"])
        self.write("model.json", "{")
        self.assertEqual(self.get()["triggerOrigin"], "exampleV2")
        self.example.update(triggerWords=[], triggerStatus="unknown")
        self.publish()
        self.assertEqual(self.get()["triggers"], ["header"])

    def test_invalid_identity_pending_and_unknown_version(self):
        for change in (dict(generationId="other"), dict(modelVersionId="43"), dict(modelFile="bad.pt")):
            self.write("example.json", dict(self.example, **change))
            self.assertEqual(self.get()["triggers"], ["header"])
            self.assertTrue(self.get()["warnings"])
        self.publish()
        marker = ".liblib-helper-v2.pending.json"
        self.write(marker, {})
        self.assertNotIn("markdown", self.get()["profile"])
        self.assertEqual(self.get()["triggers"], ["header"])
        (self.folder / marker).unlink()
        for change in (dict(modelFile="../bad"), dict(schemaVersion=9), dict(triggerWords="bad")):
            self.write("model.json", dict(self.main, **change))
            self.write("example.json", dict(self.example, **change))
            self.assertEqual(self.get()["triggers"], ["header"])
        self.write("model.json", dict(self.main, modelUrl="https://civitai.red/models/31/?modelVersionId=999"))
        self.assertFalse(self.get()["profile"]["modelUrl"])
        self.write("model.json", dict(self.main, modelUrl="https://civitai.red.example.org/"))
        self.assertFalse(self.get()["profile"]["modelUrl"])

    def test_media_identity_cover_order_failures_and_zero(self):
        for i in range(101, 111):
            name = str(i) + (".mp4" if i == 101 else ".jpeg")
            (self.folder / name).write_bytes(bytes([i]))
            status = "failed" if i == 103 else "absent" if i in (105, 107, 108) else "available"
            self.example["examples"].insert(0, dict(imageId=str(i), fileName=name, mediaStatus="local",
                type="video" if i == 101 else "image", generationStatus=status, prompt="prompt-" + str(i),
                cfgScale=0, seed="18446744073709551615"))
        self.publish()
        saved = self.get()["media"][0]["id"]
        self.post(revision="", cover=saved)
        outer = self.model.with_suffix(".mp4")
        outer.write_bytes(bytes([101]))
        self.main["cover"] = dict(imageId="101", fileName=outer.name, mediaFileName="101.mp4")
        self.publish()
        media = self.get()["media"]
        self.assertEqual(len(media), 10)
        self.assertEqual(media[0]["id"], saved)
        self.assertEqual(sum("prompt" in m["example"] for m in media), 6)
        for i, item in enumerate(media, 101):
            example = item["example"]
            self.assertEqual(example["imageId"], str(i))
            if "prompt" in example:
                self.assertEqual(example["prompt"], "prompt-" + str(i))
                self.assertEqual(example["cfgScale"], 0)
                self.assertEqual(example["seed"], "18446744073709551615")
        self.example["examples"][0]["imageId"] = "999"
        self.publish()
        self.assertNotIn("example", self.get()["media"][-1])

    def test_liblib_uuid_only_with_title_folder_and_version_url(self):
        for data in (self.main, self.example):
            data.update(source="liblib", modelId="uuid-123", modelVersionId="v-123",
                        modelFile=None, modelName="Slider", modelVersionName="v1")
        self.main.update(cover=dict(fileName="Slider.v1.png"),
                         modelUrl="https://www.liblib.ai/modelinfo/uuid-123?versionUuid=v-123")
        self.publish()
        self.assertEqual(self.get()["profile"]["modelUrl"], self.main["modelUrl"])
        self.assertEqual(self.get()["triggers"], ["c2n0n"])
        self.main.update(cover=dict(fileName="somebody.png"))
        self.publish()
        self.assertEqual(self.get()["triggers"], ["header"])

    def test_liblib_and_manual_weight_backup(self):
        for data in (self.main, self.example):
            data.update(source="liblib", modelId="uuid-123", modelVersionId=None)
        self.publish()
        self.assertEqual(self.get()["profile"]["source"], "liblib")
        self.assertEqual(self.get("info")["suggestedWeight"], 0.75)
        self.post(revision="", weight=0)
        backup = json.loads(routes._read("backup", {}, "a").body)
        self.assertEqual(backup["models"][0]["fields"]["weight"], 0)
        self.assertEqual(self.get("info")["suggestedWeight"], 0)
        backup["settings"] = {k: v for k, v in store.DEFAULTS.items() if k not in ("nameMode", "useRecommendation")}
        self.post("preview-import", backup=backup)
        with self.assertRaises(ValueError):
            self.post(revision="", weight=101)

    def test_trigger_changes_only_invalidate_execution_when_effective(self):
        node().apply_stack(tiny_model(), [(self.name, 1, 0)])
        def keys():
            return node.IS_CHANGED(self.stack), node.IS_CHANGED(lora_stack=None)
        saved = keys()
        unrelated = node.IS_CHANGED(lora_stack=None, unique_id="other")
        self.main.update(modelName="Revised", baseModel="Krea-2/lora")
        self.example.update(modelName="Revised")
        self.publish()
        self.assertEqual(saved, keys())
        self.assertEqual(routes._bases([self.query]), ["Krea-2/lora"])
        self.main["triggerWords"] = self.example["triggerWords"] = ["changed"]
        self.publish()
        self.assertTrue(all(a != b for a, b in zip(saved, keys())))
        self.assertEqual(unrelated, node.IS_CHANGED(lora_stack=None, unique_id="other"))

    def test_old_text_ignores_author_prose_and_unrelated_examples(self):
        for name in ("model.json", "example.json"):
            (self.folder / name).unlink()
        write_lora(self.model, "none")
        self.write("named.txt", "触发词：wrong\n-----其他参数------\ntriggerWord: 触发词：c2n0n")
        self.write("example.txt", "触发词：example\n\nprompt")
        self.assertEqual(self.get()["triggers"], ["c2n0n"])
        self.assertEqual(self.get()["profile"]["legacyExamples"], "prompt")
        self.write("named.txt", "triggerWord: None / 无需触发词")
        self.assertEqual(self.get()["triggers"], ["example"])
        self.write("example.txt", "caption\n触发词：wrong")
        self.assertEqual(self.get()["triggers"], [])
