"""Fixtures for a disposable CPU-only ComfyUI --base-directory. Never install in a live graph."""

from pathlib import Path
from types import SimpleNamespace

import torch


def tiny_model():
    from comfy.model_patcher import ModelPatcher
    module = torch.nn.Module()
    module.diffusion_model = torch.nn.Sequential(torch.nn.Linear(2, 2, bias=False))
    module.diffusion_model[0].weight.data.zero_()
    module.model_config = SimpleNamespace(unet_config={})
    module.model_sampling = SimpleNamespace(percent_to_sigma=lambda p: 1 - p)
    return ModelPatcher(module, torch.device("cpu"), torch.device("cpu"))


def write_lora(path, phrase="light", value=1.0):
    from safetensors.torch import save_file
    path.parent.mkdir(parents=True, exist_ok=True)
    save_file({"lora_unet_0.lora_up.weight": torch.full((2, 1), value),
               "lora_unet_0.lora_down.weight": torch.ones(1, 2)},
              str(path), metadata={"modelspec.trigger_phrase": phrase, "ss_base_model_version": "Tiny"})


class TinySource:
    RETURN_TYPES = ("MODEL", "LORA_STACK")
    FUNCTION = "make"
    CATEGORY = "tests"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}

    def make(self):
        return tiny_model(), [("A/Blue.safetensors", 0.5, 1), ("B/Clip.safetensors", -0.25, 0)]


class TinyResult:
    """Read all three stack outputs on every run, including cache hits."""

    RETURN_TYPES = ()
    FUNCTION = "inspect_stack"
    CATEGORY = "tests"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "words": ("STRING", {"forceInput": True}),
                             "tags": ("STRING", {"forceInput": True})}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def inspect_stack(self, model, words, tags):
        from comfy.model_base import BaseModel
        from comfy.patcher_extension import WrappersMP
        if model.get_all_wrappers(WrappersMP.APPLY_MODEL):
            from unittest.mock import patch
            options = {"wrappers": model.wrappers}
            def forward(x, *args, **kwargs):
                return model.model.diffusion_model(x)
            model.patch_model(torch.device("cpu"))
            try:
                with patch.object(model.model, "_apply_model", forward, create=True):
                    outputs = [BaseModel.apply_model(model.model, torch.eye(2), torch.tensor([sigma]),
                                                     transformer_options=options).tolist()
                               for sigma in [1., .5, 0.]]
            finally:
                model.unpatch_model(torch.device("cpu"))
            return {"ui": {"steps": outputs, "words": [words], "tags": [tags]}, "result": ()}
        weight = model.patch_weight_to_device("diffusion_model.0.weight", torch.device("cpu"), return_weight=True)
        return {"ui": {"weights": weight.tolist(), "words": [words], "tags": [tags]}, "result": ()}


NODE_CLASS_MAPPINGS = {"FunCodeTinySource": TinySource, "FunCodeTinyResult": TinyResult}


def create_fixtures(base):
    import shutil
    import av
    from PIL import Image, ImageDraw
    from fractions import Fraction

    base = Path(base)
    models = base / "models"
    models.mkdir(parents=True, exist_ok=False)
    plugin = base / "custom_nodes" / "FunCode_Lora_Test"
    plugin.mkdir(parents=True)
    shutil.copyfile(__file__, plugin / "__init__.py")
    colors = [("#223654", "#a5d9e4"), ("#7d4448", "#ffc89c"), ("#2b544d", "#bfdd9a"), ("#524876", "#e1c1ed")]
    paths = ["loras/A/Blue", "loras/A/子目录/晚霞 v1.1", "loras/B/Clip", "loras/B/Blue", "loras/B/No preview",
             "checkpoints/Base/Scene", "diffusion_models/Base/Scene", "embeddings/Test/Token"]
    paths += [f"loras/Set/Style {i:03d}" for i in range(120)]
    for i, name in enumerate(paths):
        p = models / (name + ".safetensors")
        write_lora(p, "light, " + p.stem, float(i + 1))
        if "No preview" in name:
            continue
        bg, fg = colors[i % 4]
        image = Image.new("RGB", (320, 430), bg)
        draw = ImageDraw.Draw(image)
        x = 56 + (i * 47) % 120
        draw.ellipse((x, 60, x + 110, 170), fill=fg)
        draw.polygon([(0, 265), (100, 190), (240, 295), (320, 260), (320, 430), (0, 430)], fill=fg)
        draw.polygon([(0, 320), (160, 380), (320, 285), (320, 430), (0, 430)], fill=bg)
        if name.endswith("Clip"):
            with av.open(str(p.with_suffix(".mp4")), mode="w") as out:
                stream = out.add_stream("libx264", rate=Fraction(12))
                stream.width, stream.height, stream.pix_fmt = 320, 430, "yuv420p"
                for k in range(24):
                    frame = image.copy()
                    ImageDraw.Draw(frame).ellipse((30 + 9*k, 290, 70 + 9*k, 330), fill=bg)
                    out.mux(stream.encode(av.VideoFrame.from_image(frame)))
                out.mux(stream.encode())
        else:
            if name == "loras/A/Blue":
                folder = p.with_suffix("")
                folder.mkdir()
                for number, (back, ink) in enumerate(colors[1:], 1):
                    sample = Image.new("RGB", (500, 350), back)
                    art = ImageDraw.Draw(sample)
                    art.ellipse((70 * number, 32, 70 * number + 145, 177), fill=ink)
                    art.polygon([(0, 290), (150, 150), (360, 260), (500, 190), (500, 350), (0, 350)], fill=ink)
                    sample.save(folder / f"示例 {number}.png")
                p.with_suffix(".trigger.txt").write_text("sky, test", encoding="utf-8")
            if i == 3:
                folder = p.with_suffix("")
                folder.mkdir()
                p = folder / "example.jpeg"
            image.save(p.with_suffix(".jpg"))

    add_materials(models)


def add_materials(models):
    import json
    import shutil
    model = models / "loras/Set/Style 007.safetensors"
    folder = model.with_suffix("")
    folder.mkdir(exist_ok=True)
    shutil.copyfile(model.with_suffix(".jpg"), folder / "101.jpg")
    shutil.copyfile(models / "loras/A/Blue.jpg", folder / "102.jpg")
    common = dict(schemaVersion=2, generationId="test", modelId="42", modelVersionId="23", source="civitai",
                  modelName="Studio Palette", modelVersionName="Violet", modelFile=model.name,
                  triggerWords=["oceanmist"], triggerStatus="present")
    main = dict(common, baseModel="Tiny", modelType="Checkpoint", recommendedWeight=0.7,
                author={"name": "Studio"}, modelUrl="https://civitai.red/models/42/?modelVersionId=23",
                cover=dict(imageId="101", fileName=model.stem + ".jpg", mediaFileName="101.jpg"))
    examples = [dict(imageId="102", type="image", fileName="102.jpg", mediaStatus="local", generationStatus="absent"),
                dict(imageId="101", type="image", fileName="101.jpg", mediaStatus="local", generationStatus="available",
                     prompt="violet sky", negativePrompt="haze", seed="18446744073709551615", cfgScale=0)]
    (folder / "model.json").write_text(json.dumps(main), encoding="utf-8")
    (folder / "example.json").write_text(json.dumps(dict(common, examples=examples)), encoding="utf-8")
    (folder / "model.md").write_text('# Studio Palette\n## 说明\n**测试** · [指南](https://example.org/)\n'
                                    '<span style="color: #aabbcc">文本</span>\n'
                                    '### Example Prompt\n\n&gt; `mist`\n\n&gt;\n\n&gt; Negative: `haze`\n\n'
                                    'A &gt; B &amp; C &lt; D &quot;x&quot; &#39;y&#39;&nbsp;&#x2605;\n'
                                    '&lt;img src=x onerror=alert(1)&gt; &amp;gt;\n'
                                    '> line one\n&#62; line two\n&#x3e; line three\n'
                                    '```\n&gt; literal\n```\n'
                                    '<script>alert(1)</script> [unsafe](javascript:alert(1))', encoding="utf-8")


if __name__ == "__main__":
    import sys
    create_fixtures(sys.argv[1])
