"""Phase two. Work with disposable model roots and a separate FunCode database."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import Image, folder_paths, package
from lora_stack_fixture import tiny_model, write_lora

loaders = package.loaders
store = loaders.gallery_store
routes = loaders.gallery_routes
node = loaders.LoraStackModelOnlyFunCodeNode


class GalleryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(self.root / "user")))
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths,
                                    {"loras": ([str(self.root / "loras")], {".safetensors", ".pt"})}))
        self.path = "A/海边.v1.safetensors"
        self.query = dict(path=self.path, kind="loras")
        self.model = self.root / "loras" / self.path
        write_lora(self.model, "sky, blue")
        self.side = self.model.with_suffix(".metadata.json")
        self.side.write_text(json.dumps({"base_model": "Studio", "trainedWords": ["style"]}), encoding="utf-8")
        self.model.with_suffix(".trigger.txt").write_text("sun, text", encoding="utf-8")
        self.folder = self.model.with_suffix("")
        self.folder.mkdir()
        (self.folder / "label.txt").write_text("triggerWord: moon", encoding="utf-8")
        Image.new("RGB", (200, 150), "green").save(self.model.with_suffix(".jpg"))
        Image.new("RGB", (20, 30), "pink").save(self.folder / "例1.png")

    def edit(self, revision="", **fields):
        return json.loads(routes._post("edit", dict(self.query, revision=revision, **fields), "a").text)

    def details(self):
        return json.loads(routes._read("details", self.query, "a").text)

    def listing(self, user="a"):
        return json.loads(routes._read("list", {"tab": "loras"}, user).text)["items"][0]

    def backup(self, user="a"):
        return json.loads(routes._read("backup", {}, user).body)

    def preview(self, backup, user="a"):
        return json.loads(routes._post("preview-import", dict(backup=backup), user).text)

    def restore(self, backup, user="a", overwrite=False, token=None):
        data = dict(backup=backup, overwrite=overwrite, token=token or self.preview(backup, user)["token"])
        return json.loads(routes._post("import", data, user).text)

    def test_portable_backup_is_scoped_and_round_trips_without_model_files(self):
        empty = self.backup()
        self.preview(empty)
        self.assertFalse((self.root / "user").exists())
        self.edit(alias="海", notes="备注", triggers="波浪, wind", base="Krea-2/lora",
                  cover=self.details()["media"][1]["id"])
        store.set_favorite("a", "loras", self.path, True)
        store.set_favorite("b", "loras", "private.pt", True)
        for user in ("a", "b"):
            store.save_preset(user, dict(name=user, folder="我的/测试", revision="",
                                         rows=[dict(path=self.path, weight=0.65, enabled=True)]))
        store.save_settings(dict(store.DEFAULTS, delay=700), "")
        store.remember_bases([("index-only", "1", "fake")])
        backup = self.backup()
        self.assertEqual(len(backup["favorites"]), 1)
        self.assertEqual([p["name"] for p in backup["presets"]], ["a"])
        for value in ("private.pt", "index-only", "revision", "owner"):
            self.assertNotIn(value, json.dumps(backup))
        self.model.unlink()
        with patch.object(folder_paths, "get_user_directory", return_value=str(self.root / "target")):
            old = store.trigger_config()[0]
            self.assertEqual(self.restore(backup, "target")["imported"], 4)
            self.assertNotEqual(store.trigger_config()[0], old)
            self.assertEqual(self.backup("target"), backup)
            self.assertFalse(self.backup("a")["favorites"])
            self.assertFalse(self.backup("a")["presets"])
            self.assertEqual(self.restore(backup, "target", True)["imported"], 0)
            self.assertEqual(store.base_count(), 0)

    def test_restore_preserves_unrelated_records_and_checks_preview_revisions(self):
        version = self.edit(notes="old", triggers="old")["revision"]
        backup = self.backup()
        self.edit(version, notes="new", triggers="new")
        backup["favorites"] = ["loras/A/test.pt"]
        preview = self.preview(backup)
        self.assertEqual(preview["counts"]["models"]["changed"], 1)
        self.assertEqual(self.restore(backup)["imported"], 1)
        self.assertEqual(self.details()["fields"]["notes"], "new")
        with self.assertRaises(store.Conflict):
            self.restore(backup, overwrite=True, token=preview["token"])
        store.set_favorite("a", "loras", "A/other.pt", True)
        self.assertEqual(self.restore(backup, overwrite=True)["imported"], 1)
        self.assertEqual(len(self.backup()["favorites"]), 2)
        self.assertEqual(self.details()["triggers"], ["old"])

    def test_restore_rejects_bad_input_and_rolls_back_a_failed_write(self):
        self.edit(notes="keep")
        old = self.backup()
        for bad in [dict(version=2), dict(owner="b"), dict(settings={"weight": 10}),
                    dict(models=old["models"] * 2), dict(favorites=["loras/../x.pt"]),
                    dict(presets=[dict(name="x", rows=[])]), dict(models=[{"path": "loras/x.pt",
                        "fields": dict(old["models"][0]["fields"], cover="../x.jpg")}])]:
            with self.assertRaises(ValueError):
                self.preview(dict(old, **bad))
        batch = dict(old, favorites=["loras/a.pt", "loras/b.pt"])
        put = store._put

        def fail_second(db, owner, section, key, value):
            if key.endswith("b.pt"):
                raise OSError("disk full")
            return put(db, owner, section, key, value)

        with patch.object(store, "_put", side_effect=fail_second), self.assertRaises(OSError):
            self.restore(batch)
        self.assertEqual(old, self.backup())

    def test_read_only_until_first_write_and_no_third_party_changes(self):
        before = {p: p.read_bytes() for p in self.model.parent.rglob("*") if p.is_file()}
        self.assertEqual(self.details()["automatic"], dict(base="Studio", triggers=["style"], source="metadata"))
        self.assertFalse(self.listing().get("favorite"))
        self.assertEqual(store.settings()["settings"], store.DEFAULTS)
        self.assertEqual(store.presets("a"), [])
        self.assertFalse((self.root / "user").exists())
        edited = self.edit(alias="春季", base="自定义", triggers="ocean，Sky, SKY\n无", notes="试验")
        self.assertEqual(self.listing()["alias"], "春季")
        info = json.loads(routes._read("info", self.query, "a").body)
        self.assertEqual(info["alias"], "春季")
        self.assertNotIn("notes", info)
        details = self.details()
        self.assertEqual(details["fields"]["notes"], "试验")
        self.assertEqual(details["triggers"], ["ocean", "Sky"])
        self.assertEqual(details["base"], "自定义")
        self.assertEqual(details["automatic"]["base"], "Studio")
        self.assertEqual(self.edit(edited["revision"])["revision"], "")
        self.assertNotIn("alias", json.loads(routes._read("info", self.query, "a").body))
        self.assertEqual(self.details()["triggers"], ["style"])
        self.assertEqual({p: p.read_bytes() for p in self.model.parent.rglob("*") if p.is_file()}, before)

    def test_same_name_other_user_category_and_favorite_during_edit(self):
        key = self.edit(alias="海")["revision"]
        store.set_favorite("a", "loras", self.path, True)
        self.assertTrue(self.listing()["favorite"])
        self.assertFalse(self.listing("b").get("favorite"))
        self.assertEqual(store.model_record("checkpoints", self.path), ("", {}))
        self.edit(key, alias="浪")
        self.assertTrue(self.listing()["favorite"])
        self.assertEqual(self.listing()["alias"], "浪")
        store.set_favorite("a", "loras", self.path, False)
        self.assertFalse(self.listing().get("favorite"))
        if store.path_key("A") == "a":
            self.assertEqual(store.model_record("loras", self.path.lower())[1]["alias"], "浪")

    def test_parallel_editors_preserve_the_winner(self):
        def save(alias):
            try:
                self.edit(alias=alias)
                return alias
            except store.Conflict:
                return None
        with ThreadPoolExecutor(max_workers=2) as executor:
            winners = list(filter(None, executor.map(save, ("甲", "乙"))))
        self.assertEqual(winners, [self.details()["fields"]["alias"]])
        with self.assertRaises(store.Conflict):
            self.edit(alias="丙")

    def test_custom_triggers_cache_invalidation_and_external_stack(self):
        config = {"rows": [{"path": self.path}]}
        def output(external=False):
            args = ([(self.path, 1, 1)], "{}") if external else (None, config)
            return node().apply_stack(tiny_model(), *args)["result"][1]
        self.assertEqual(output(), "style")
        saved = node.IS_CHANGED(config), node.IS_CHANGED(lora_stack=None)
        rev = self.edit(alias="海")["revision"]
        store.set_favorite("a", "loras", self.path, True)
        self.assertEqual(saved, (node.IS_CHANGED(config), node.IS_CHANGED(lora_stack=None)))
        store.save_model("loras", "unrelated.pt", {"triggers": ["different"]}, "")
        self.assertEqual(saved[0], node.IS_CHANGED(config))
        self.assertNotEqual(saved[1], node.IS_CHANGED(lora_stack=None))
        external = node.IS_CHANGED(lora_stack=None)
        rev = self.edit(rev, triggers="custom, Sky")["revision"]
        self.assertNotEqual(saved[0], node.IS_CHANGED(config))
        self.assertNotEqual(external, node.IS_CHANGED(lora_stack=None))
        pref = store.save_settings({**store.DEFAULTS, "triggerSource": "header"}, "")
        self.assertEqual(output(), "custom, Sky")
        self.assertEqual(output(True), "custom, Sky")
        self.edit(rev, triggers="None")
        self.assertEqual(output(), "sky, blue")
        for source, expected in [("examples", "moon"), ("text", "sun, text"), ("metadata", "style")]:
            old = node.IS_CHANGED(config)
            pref = store.save_settings({**store.DEFAULTS, "triggerSource": source}, pref)
            self.assertNotEqual(old, node.IS_CHANGED(config))
            self.assertEqual(output(), expected)
            self.assertEqual(self.details()["automatic"]["source"], source)
        self.side.write_text("{}", encoding="utf-8")
        self.assertEqual(output(), "sky, blue")

    def test_cover_selection_is_stable_and_scoped_to_the_model(self):
        images = self.details()["media"]
        self.assertEqual([i["name"] for i in images], ["海边.v1.jpg", "海边.v1/例1.png"])
        key = images[1]["id"]
        self.edit(cover=key)
        self.assertEqual(self.listing()["cover"], key)
        # New files sorting before the selected one must not silently change the cover.
        Image.new("RGB", (10, 10), "green").save(self.folder / "0.png")
        self.assertEqual(self.details()["media"][2]["id"], key)
        def image(**params):
            return routes._read("thumbnail", dict(self.query, **params), "a").body
        self.assertNotEqual(image(cover=key), image())
        self.assertEqual(image(cover=key), image(media=key))
        with self.assertRaises(ValueError):
            image(media="../other.jpg")
        with self.assertRaises(FileNotFoundError):
            routes._read("video", dict(self.query, media=key), "a")
        (self.folder / "例1.png").unlink()
        self.assertEqual(image(cover=key), image())
        with self.assertRaises(FileNotFoundError):
            image(media=key)
        with self.assertRaises(store.Conflict):
            self.edit(self.details()["revision"], cover=key)

    def test_nested_presets_versions_switches_and_missing_model(self):
        rows = [dict(path=self.path, weight=-0.125, enabled=False), dict(path="missing.pt", weight=0, enabled=True)]
        data = dict(folder="工作/风格", name="组合一", revision="", rows=rows)
        first = store.save_preset("a", data)
        with self.assertRaises(store.Conflict):
            store.save_preset("a", data)
        second = store.save_preset("a", dict(data, folder="其他"))
        self.assertEqual(store.presets("b"), [])
        self.assertCountEqual(store.presets("a"), [first, second])
        changed = store.save_preset("a", dict(first, rows=rows[::-1]))
        self.assertEqual(changed["rows"], rows[::-1])
        with self.assertRaises(store.Conflict):
            store.save_preset("a", first, True)
        store.save_preset("a", changed, True)
        self.assertEqual(store.presets("a"), [second])

    def test_limits_and_base_cache_invalidation(self):
        self.assertEqual(routes._bases([self.query]), ["Studio"])
        self.side.write_text('{"baseModel":"Other"}', encoding="utf-8")
        self.assertEqual(routes._bases([self.query]), ["Other"])
        self.assertGreater(routes._cache_info()["base"], 0)
        self.assertFalse(any(json.loads(routes._post("clear-cache", {}, "a").text)["cache"].values()))
        with self.assertRaises(ValueError):
            routes._bases([self.query] * 101)
        for changes in [dict(weight=101), dict(step=0), dict(delay=-1), dict(playback="evil"),
                        dict(rememberBase=0), dict(shiftStep=float("nan")), dict(triggerSource="invalid")]:
            with self.assertRaises(ValueError):
                store.save_settings({**store.DEFAULTS, **changes}, "")
        row = dict(path=self.path, weight=1, enabled=False)
        for changes in [dict(folder="../out"), dict(name="group/test"), dict(rows=[]), dict(rows=[row, row]),
                        dict(rows=[dict(row, weight=101)]), dict(rows=[dict(row, path="C:/out.pt")]),
                        dict(rows=[dict(row, enabled="yes")]), dict(rows=[dict(row, path="fake.jpg")])]:
            with self.assertRaises(ValueError):
                store.save_preset("a", {**dict(name="test", rows=[row], revision=""), **changes})
        with self.assertRaises(ValueError):
            self.edit(notes="x" * 4097)
        self.assertEqual(store.presets("a"), [])

    def test_disk_index_survives_memory_eviction_and_clears_only_disposable_records(self):
        self.edit(alias="保留")
        store.set_favorite("u", "loras", self.path, True)
        preset = store.save_preset("u", dict(name="preset", revision="", rows=[
            dict(path=self.path, enabled=True, weight=1)]))
        self.assertEqual(routes._bases([self.query]), ["Studio"])
        self.assertEqual(routes._cache_info()["index"], 1)
        routes._cached_base.cache_clear()
        with patch.object(routes, "_cached_base", side_effect=AssertionError("reread on-disk cache hit")):
            self.assertEqual(routes._bases([self.query]), ["Studio"])
        self.side.unlink()
        self.assertEqual(routes._bases([self.query]), ["Tiny"])
        routes._post("clear-cache", {}, "u")
        self.assertEqual(store.base_count(), 0)
        self.assertEqual(self.listing("u")["alias"], "保留")
        self.assertTrue(self.listing("u")["favorite"])
        self.assertEqual(store.presets("u"), [preset])

    def test_index_unwritable_falls_back_to_in_memory_result(self):
        with patch.object(store, "remember_bases", side_effect=PermissionError):
            self.assertEqual(routes._bases([self.query]), ["Studio"])
