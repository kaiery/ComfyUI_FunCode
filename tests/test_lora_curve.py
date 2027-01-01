"""Exercise native Comfy wrappers, adapters and SQLite with isolated CPU models."""
from copy import deepcopy
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

from test_preview_video import folder_paths, package, torch
from lora_stack_fixture import tiny_model, write_lora
from comfy.model_base import BaseModel
from comfy.patcher_extension import WrappersMP, WrapperExecutor
from safetensors.torch import save_file
import comfy.lora

loaders = package.loaders
Curve = loaders.lora_curve.Curve
store = loaders.gallery_store
backup = loaders.gallery_backup
node = loaders.LoraStackModelOnlyFunCodeNode
A, B = "first/Blue.safetensors", "second/Blue.safetensors"
UP, DOWN = [[0, 0], [1, 1]], [[0, 1], [1, 0]]


def row(name=A, points=UP, weight=0.8, enabled=True):
    return dict(path=name, enabled=enabled, weight=weight,
                curve=dict(version=1, enabled=True, points=points))


def apply(model, *rows, **kwargs):
    return node().apply_stack(model, stack_config=dict(rows=list(rows)), **kwargs)


def run(model, levels, interrupt=False, shape=(1, 2)):
    # Exercise the real model.apply_model path and both Comfy wrapper levels.
    base = model.model
    options = dict(wrappers=model.wrappers, sample_sigmas=torch.tensor(levels))
    def forward(x, t, *args, **kwargs):
        out = base.diffusion_model(x)
        if interrupt:
            raise InterruptedError("cancel")
        return out

    def sample():
        return [BaseModel.apply_model(base, torch.ones(shape), torch.tensor([level], dtype=torch.float32),
                                      transformer_options=options) for level in levels]

    with patch.object(base, "_apply_model", forward, create=True):
        return WrapperExecutor.new_executor(sample, model.get_all_wrappers(WrappersMP.SAMPLER_SAMPLE)).execute()


class CurveTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(folder_paths, "get_user_directory", return_value=str(root / "user")))
        self.enterContext(patch.dict(folder_paths.folder_names_and_paths,
                                    {"loras": ([str(root)], {".safetensors", ".pt"})}))
        self.path = root / A
        write_lora(self.path, "sky, blue")
        write_lora(root / B, "sky, dusk", 2.0)
        self.base = tiny_model()
        self.base.model.model_sampling = SimpleNamespace(percent_to_sigma=lambda p: 1 - p)
        self.enterContext(patch("comfy.model_management.get_torch_device", return_value=torch.device("cpu")))

    def test_shared_math_and_extrema(self):
        for case in json.loads(Path(__file__).with_name("lora_curve_cases.json").read_text()):
            curve = Curve(case["points"])
            for x, y in case["values"]:
                self.assertAlmostEqual(curve(x), y, delta=1e-6)
        points = [[i/31, val] for i, val in enumerate([0, 80, 81, -3] * 8)]
        self.assertIs(node.VALIDATE_INPUTS(dict(rows=[row(points=points)])), True)
        curve = Curve(points)
        for (x, y), (u, v) in zip(points, points[1:]):
            for i in range(21):
                z = curve(x + (u - x) * i / 20)
                self.assertTrue(min(y, v) - 1e-9 <= z <= max(y, v) + 1e-9)

    def test_invalid_config_cannot_skip_by_disabling(self):
        cases = [[], [[0, 0]], [[i / 32, 1] for i in range(33)], [[0, 1], [0, 2], [1, 0]],
                 [[0, 0], [.6, 0], [.3, 2], [1, 0]], [[.1, 2], [1, 0]], [[0, 1], [.9, 2]]]
        cases += [[[0, bad], [1, 0]] for bad in [101, -101, None, True, "5", float("nan"), float("inf")]]
        for change in [dict(points=p) for p in cases] + [dict(version=2), dict(enabled=0), dict(version=True)]:
            entry = row(enabled=False)
            entry["curve"].update(change)
            self.assertIn(A, node.VALIDATE_INPUTS(dict(rows=[entry])))
            with self.assertRaisesRegex(ValueError, A):
                store.preset_record(dict(name="bad", rows=[entry]))

    def test_absolute_and_non_linear_schedule_does_not_restart(self):
        self.base.model.model_sampling.percent_to_sigma = lambda p: (1 - p)**2
        data = row(points=[[0, .2], [.5, .5], [1, .1]])
        result = apply(self.base, data)
        model, words, tags = result["result"]
        self.assertEqual((words, tags), ("sky, blue", ""))
        self.assertEqual(result["ui"]["lora_rows"][0]["status"], "已挂载")
        for levels, wanted in [([1., .25, .25, 0.], [.2, .5, .5, .1]), ([.25, .0625], [.5, .35])]:
            for tensor, w in zip(run(model, levels), wanted):
                torch.testing.assert_close(tensor, torch.full((1, 2), 2 * w))
        data["curve"]["enabled"] = False
        static, _, tags = apply(self.base, data)["result"]
        self.assertEqual(tags, "<lora:first/Blue:0.8>")
        self.assertEqual(static.patches["diffusion_model.0.weight"][0][0], .8)

    def test_narrow_peak_mixed_order_and_skip(self):
        peak = row(points=[[0, 0], [.4, 0], [.401, 1], [.402, 0], [1, 0]], weight=0)
        result = apply(self.base, peak, row(B, [[0, -.5], [1, -.5]]), row("missing.pt", [[0, 0], [1, 0]]))
        model, words, tags = result["result"]
        self.assertEqual(words, "sky, blue, dusk")
        self.assertEqual(tags, "<lora:second/Blue:-0.5>")
        self.assertEqual([r["mode"] for r in result["ui"]["lora_rows"]], ["动态", "水平线", "水平线"])
        # Actually apply the native constant patch to the module for this run.
        model.patch_model(torch.device("cpu"))
        try:
            for tensor, value in zip(run(model, [.6, .599, .598]), [-2., 0., -2.]):
                torch.testing.assert_close(tensor, torch.full_like(tensor, value))
        finally:
            model.unpatch_model(torch.device("cpu"))

    def test_chained_and_same_layer_calls_restore_forward(self):
        first = apply(self.base, row(weight=0))["result"][0]
        chained = apply(first, row(B, DOWN))["result"][0]
        together = apply(self.base, row(), row(B, DOWN))["result"][0]
        layer = self.base.model.diffusion_model[0]
        original = layer.forward
        for output in [chained, together]:
            with self.assertRaises(InterruptedError):
                run(output, [.5], True)
            for tensor, value in zip(run(output, [1., .5, .5, 0.]), [4., 3., 3., 2.]):
                torch.testing.assert_close(tensor, torch.full_like(tensor, value))
            self.assertEqual(original, layer.forward)
            self.assertFalse(hasattr(layer, "comfy_force_forward"))
            self.assertEqual(run(self.base, [.5])[0].sum(), 0)
            self.assertEqual(run(first, [.5])[0].sum(), 2)

    def test_fused_projection_last_axis(self):
        self.base.model.diffusion_model[0] = torch.nn.Linear(2, 6, bias=False)
        self.base.model.diffusion_model[0].weight.data.zero_()
        mapping = {"lora_unet_0": ("diffusion_model.0.weight", (0, 2, 2))}
        with patch.object(comfy.lora, "model_lora_keys_unet", return_value=mapping):
            model = apply(self.base, row())["result"][0]
        out, = run(model, [.5], shape=(1, 3, 2))
        torch.testing.assert_close(out, torch.tensor([0., 0., 1., 1., 0., 0.]).expand_as(out))

    def test_moss_dual_projection_export_applies_once(self):
        prefix = "lora_unet_layers_0_proj_"
        weights = {}
        for i, proj in enumerate("qkv", 1):
            weights[prefix + proj + ".lora_down.weight"] = torch.tensor([[1., 1.]])
            weights[prefix + proj + ".lora_up.weight"] = torch.full((2, 1), float(i))
            weights[prefix + proj + ".alpha"] = torch.tensor(.5)
        weights[prefix + "qkv.lora_down.weight"] = torch.ones(3, 2)
        weights[prefix + "qkv.lora_up.weight"] = torch.block_diag(
            *(weights[prefix + proj + ".lora_up.weight"] for proj in "qkv"))
        weights[prefix + "qkv.alpha"] = torch.tensor(1.5)
        save_file(weights, str(self.path))
        self.base.model.model_config.unet_config = {"image_model": "moss_image"}
        for fused in (False, True):
            with self.subTest(fused=fused):
                names = ("qkv",) if fused else ("q", "k", "v")
                layers = torch.nn.ModuleDict({name: torch.nn.Linear(2, 6 if fused else 2, bias=False)
                                              for name in names})
                for layer in layers.values():
                    layer.weight.data.zero_()
                layers.forward = lambda x: torch.cat([layer(x) for layer in layers.values()], dim=-1)
                self.base.model.diffusion_model = layers
                mapping = {prefix + name: f"diffusion_model.{name}.weight" for name in names}
                if fused:
                    for i, name in enumerate("qkv"):
                        mapping[prefix + name] = ("diffusion_model.qkv.weight", (0, 2 * i, 2))
                with patch.object(comfy.lora, "model_lora_keys_unet", return_value=mapping):
                    model = apply(self.base, row())["result"][0]
                expected = torch.tensor([1., 1., 2., 2., 3., 3.])
                for out, strength in zip(run(model, [1., .5, 0.], shape=(1, 3, 2)), [0., .5, 1.]):
                    torch.testing.assert_close(out, (strength * expected).expand_as(out))

        for field in ("alpha", "lora_down.weight", "lora_up.weight"):
            key = prefix + "qkv." + field
            path = self.path.with_name(field + ".safetensors")
            save_file({**weights, key: weights[key] + 1}, str(path))
            with patch.object(comfy.lora, "model_lora_keys_unet", return_value=mapping):
                with self.assertRaisesRegex(ValueError, "qkv.*不一致"):
                    apply(self.base, row("first/" + path.name))

    def test_unsupported_and_unmatched(self):
        self.path.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, f"{A}.*关闭"):
            apply(self.base, row())
        save_file({"none.diff": torch.ones(1)}, str(self.path))
        result = apply(self.base, row())
        self.assertEqual(result["result"], (self.base, "", ""))
        self.assertEqual(result["ui"]["unmatched_loras"], [A])
        save_file({"lora_unet_0.diff": torch.ones(2, 2)}, str(self.path))
        with self.assertRaisesRegex(ValueError, A):
            apply(self.base, row())
        self.base.model.model_sampling = None
        with self.assertRaisesRegex(ValueError, "percent_to_sigma"):
            apply(self.base, row())

    def test_solo_and_coverage(self):
        for entry in [(A, {"curve": UP}, 1), (A, 1, {"enabled": True}), (A, 1, [1, 0]),
                      (A, 1, 1, {"lbw": "1,0"}), (A, 1, 1, {"enabled": False, "other": 1}),
                      (A, 1, 1, None, "unknown"), (A, "curve", 1)]:
            with self.assertRaisesRegex(ValueError, f"外接栈.*{A}.*上游"):
                apply(self.base, row(), lora_stack=[entry])
        data = dict(rows=[row(enabled=False), row(B)], solo=A)
        result = node().apply_stack(self.base, [(A, .5, 1)], data)
        self.assertEqual(result["result"][1], "sky, blue")
        data["solo"] = None
        result = node().apply_stack(self.base, [(A, .5, 1)], data)
        self.assertEqual(result["result"][1], "sky, dusk")
        self.assertEqual(result["ui"]["external_loras"][0]["reason"], "内部覆盖")

    def test_partial_patches_unsupported_backends_and_text_encoder_exclusion(self):
        weights = {"lora_unet_0.lora_up.weight": torch.ones(2, 1),
                   "lora_unet_0.lora_down.weight": torch.ones(1, 2),
                   "lora_te1_unknown.lora_down.weight": torch.ones(1, 3)}
        save_file(weights, str(self.path))
        self.assertEqual(run(apply(self.base, row())["result"][0], [.5])[0].sum(), 2)
        for key, reason in [("lora_unet_1.lora_up.weight", "部分 MODEL"),
                            ("lora_unet_0.dora_scale", "DoRA"),
                            ("lora_unet_0.diff_b", "非适配器")]:
            save_file({**weights, key: torch.ones(2)}, str(self.path))
            with self.assertRaisesRegex(ValueError, f"{A}.*{reason}.*关闭"):
                apply(self.base, row())
        with patch.object(self.base, "get_wrappers", None):
            with self.assertRaisesRegex(ValueError, f"{A}.*包装接口.*关闭"):
                apply(self.base, row())
        with patch.object(self.base.model, "diffusion_model", type("NunchakuMock", (torch.nn.Module,), {})()):
            with self.assertRaisesRegex(ValueError, f"{A}.*Nunchaku.*关闭"):
                apply(self.base, row())
        self.assertFalse(hasattr(self.base.model.diffusion_model[0], "comfy_force_forward"))

    def test_conv_native_and_no_io_per_step(self):
        conv = torch.nn.Conv2d(2, 2, 3, padding=1, bias=False)
        conv.weight.data.zero_()
        self.base.model.diffusion_model[0] = conv
        save_file({"lora_unet_0.lora_up.weight": torch.ones(2, 1, 1, 1),
                   "lora_unet_0.lora_down.weight": torch.ones(1, 2, 3, 3)}, str(self.path))
        model = apply(self.base, row())["result"][0]
        with patch("comfy.utils.load_torch_file", side_effect=AssertionError("unexpected load")):
            for tensor, weight in zip(run(model, [1., .5, 0.], shape=(1, 2, 3, 3)), [0., .5, 1.]):
                self.assertEqual(tensor[0, 0, 1, 1].item(), weight * 18)
        self.assertFalse(hasattr(conv, "comfy_force_forward"))
        self.assertNotIn("forward", vars(conv))

    def test_failed_injection_unwinds_already_installed_hooks(self):
        model = apply(self.base, row(), row(B))["result"][0]
        runtime = loaders.lora_curve_runtime
        inject = runtime._Hook.inject
        seen = []

        def fail_second(hook):
            if seen:
                raise RuntimeError("test failure")
            seen.append(hook)
            inject(hook)

        with patch.object(runtime._Hook, "inject", fail_second):
            with self.assertRaisesRegex(ValueError, f"{B}.*test failure.*关闭"):
                run(model, [.5])
        self.assertIsNone(runtime._run.get())
        self.assertIsNone(seen[0].original_forward)
        self.assertEqual(run(self.base, [.5])[0].sum(), 0)
        self.assertEqual(run(model, [.5])[0].sum(), 6)

    def test_batch_sigma_validation(self):
        model = apply(self.base, row())["result"][0]
        repeated, = run(model, [[.5, .5]], shape=(2, 2))
        torch.testing.assert_close(repeated, torch.ones_like(repeated))
        for levels in [[.4, .5], [float("nan")], []]:
            with self.assertRaisesRegex(ValueError, f"{A}.*sigma"):
                run(model, [levels])
        self.assertNotIn("forward", vars(model.model.diffusion_model[0]))

    def test_personal_curves_rename_and_backup_conflicts(self):
        empty = json.loads(backup.export_data("u"))
        self.assertEqual(empty["version"], 1)
        backup.restore("u", {"backup": empty}, apply=False)
        store.save_preset("u", dict(name="group", rows=[row()], revision=""))
        saved = store.save_curve("u", dict(name="up", points=UP, revision="", models=[A]))
        renamed = store.save_curve("u", dict(saved, previous="up", name="new"))
        self.assertEqual(store.curves("u"), [renamed])
        self.assertEqual(store.curves("v"), [])
        with self.assertRaises(store.Conflict):
            store.save_curve("u", saved)
        data = json.loads(backup.export_data("u"))
        self.assertEqual(data["version"], 2)
        preview = backup.restore("v", dict(backup=data), apply=False)
        self.assertEqual(preview["counts"]["curves"]["added"], 1)
        backup.restore("v", dict(backup=data, token=preview["token"]), apply=True)
        self.assertEqual(json.loads(backup.export_data("v")), data)
        stale = backup.restore("u", dict(backup=data), apply=False)
        store.save_curve("u", renamed, delete=True)
        with self.assertRaises(store.Conflict):
            backup.restore("u", dict(backup=data, token=stale["token"]), apply=True)
        for bad in (dict(points=[]), dict(models=["../x.pt"]), dict(points=[[0,1],[1,101]])):
            invalid = deepcopy(data)
            invalid["curves"][0].update(bad)
            with self.assertRaises(ValueError):
                backup.restore("u", dict(backup=invalid), apply=True)
            self.assertEqual(store.curves("u"), [])
        self.assertEqual(store.presets("u")[0]["rows"], [row()])

    def test_curve_import_is_atomic_with_preset_and_model_links(self):
        store.save_preset("source", dict(name="pair", rows=[row(), row(B, DOWN)], revision=""))
        store.save_curve("source", dict(name="common", points=UP, revision="", models=[A, B]))
        data = json.loads(backup.export_data("source"))
        preview = backup.restore("target", dict(backup=data), apply=False)
        original = store._put
        writes = []

        def fail_on_curve(db, owner, section, key, value):
            writes.append(section)
            result = original(db, owner, section, key, value)
            if section == "curve":
                raise OSError("write interrupted")
            return result

        with patch.object(store, "_put", fail_on_curve), self.assertRaisesRegex(OSError, "interrupted"):
            backup.restore("target", dict(backup=data, token=preview["token"]), apply=True)
        self.assertEqual(writes, ["preset", "curve"])
        self.assertEqual(store.curves("target"), [])
        self.assertEqual(store.presets("target"), [])
        self.assertEqual(json.loads(backup.export_data("source")), data)
        backup.restore("target", dict(backup=data, token=preview["token"]), apply=True)
        self.assertEqual(json.loads(backup.export_data("target")), data)
