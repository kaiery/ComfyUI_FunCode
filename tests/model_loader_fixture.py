"""Disposable CPU fixtures. All tensors are synthetic. No installed weights are read."""

from pathlib import Path
import shutil

import torch

CHECKPOINT = "示例/Harbor.v1.ckpt"
DIFFUSION = "示例/Harbor.v1.pt"
EMBEDDING = "示例/Harbor.v1.safetensors"


def write_picker_models(root):
    from comfy.ldm.modules.diffusionmodules.openaimodel import UNetModel
    from comfy.sd1_clip import SD1ClipModel
    from comfy.taesd.taesd import TAESD
    from safetensors.torch import save_file

    ckpt = root / "checkpoints" / CHECKPOINT
    unet = root / "diffusion_models" / DIFFUSION
    token = root / "embeddings" / EMBEDDING
    for path in (ckpt, unet, token):
        if path.exists():
            raise FileExistsError(path)
        path.parent.mkdir(parents=True, exist_ok=True)

    # One small input stage with SD1 context. Use shape-only modules and
    # broadcast scalar storage so the fixture files stay well under 1 MiB.
    net = UNetModel(image_size=16, in_channels=4, model_channels=320, out_channels=4, num_res_blocks=1,
                    channel_mult=(1,), num_heads=8, use_spatial_transformer=True, context_dim=768,
                    transformer_depth=[1], transformer_depth_output=[0, 0], transformer_depth_middle=-2,
                    device="meta")
    zero = torch.tensor(0.0)
    diffusion = {key: zero.expand(value.shape) for key, value in net.state_dict().items()}
    torch.save(diffusion, unet)
    clip = SD1ClipModel(device="meta")
    combined = {"model.diffusion_model." + key: value for key, value in diffusion.items()}
    combined.update({"cond_stage_model." + key.removeprefix("clip_l."): zero.expand(value.shape)
                     for key, value in clip.state_dict().items()})
    combined.update({"first_stage_model." + key: zero.expand(value.shape)
                     for key, value in TAESD().state_dict().items()})
    combined["first_stage_model.vae_scale"] = torch.tensor(1.0)
    torch.save(combined, ckpt)
    save_file({"emb_params": torch.full((1, 768), 0.375)}, str(token))


def write_browser_examples(root):
    # Populate multiple viewports without relying on an installed model library.
    directory = root / "diffusion_models" / "示例" / "批次"
    directory.mkdir()
    for number in range(1, 151):
        shutil.copyfile(root / "diffusion_models" / DIFFUSION, directory / f"Z-{number}.pt")
    tokens = root / "embeddings" / "示例"
    torch.save({"emb_params": torch.full((1, 768), 0.125)}, tokens / "Harbor.v1.pt")
    shutil.copyfile(root / "embeddings" / EMBEDDING, tokens / "With space.safetensors")


def write_curve_examples(root):
    # Two of the disposable gallery entries also target the sample checkpoint.
    from safetensors.torch import save_file
    for number in (118, 119):
        target = root / "loras" / "Set" / f"Style {number}.safetensors"
        key = "lora_unet_input_blocks_1_1_transformer_blocks_0_attn1_to_q"
        save_file({key + ".lora_up.weight": torch.full((320, 1), .001),
                   key + ".lora_down.weight": torch.ones((1, 320))}, str(target),
                  metadata={"modelspec.trigger_phrase": f"Style {number}"})


if __name__ == "__main__":
    import sys
    from comfy.cli_args import args
    args.cpu = True
    import nodes  # Initialize the native loader modules in ComfyUI's order.
    from lora_stack_fixture import create_fixtures

    base = Path(sys.argv[1])
    create_fixtures(base)
    write_picker_models(base / "models")
    write_browser_examples(base / "models")
    write_curve_examples(base / "models")
