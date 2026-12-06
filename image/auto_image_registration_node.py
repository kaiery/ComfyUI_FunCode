from dataclasses import dataclass

import numpy as np
import torch


MIN_GAIN = 0.000025


@dataclass
class RegistrationResult:
    status: str
    image: np.ndarray | None = None
    before: float | None = None
    after: float | None = None
    confidence: float | None = None

    def report(self):
        parts = [self.status]
        if self.before is not None:
            parts.append(f"相关性 {self.before:.5f} → {self.after:.5f}")
        if self.confidence is not None:
            parts.append(f"全局 ECC {self.confidence:.5f}")
        return " ｜ ".join(parts)


def _registration_gray(cv, image, size):
    small = cv.resize(image, size, interpolation=cv.INTER_AREA)
    gray = cv.cvtColor(small[..., :3], cv.COLOR_RGB2GRAY)
    return cv.GaussianBlur(gray, (0, 0), 1.5)


def _correlation(cv, reference, aligned):
    return cv.computeECC(reference[4:-4, 4:-4], aligned[4:-4, 4:-4])


def _local_offsets(cv, fixed, aligned, grid_size, threshold, max_shift):
    height, width = fixed.shape
    rows = np.linspace(0, height - 1, grid_size).round().astype(int)
    columns = np.linspace(0, width - 1, grid_size).round().astype(int)
    radius = max(24, min(height, width) // grid_size)
    limit = min(height, width) * max_shift
    offsets = np.zeros((grid_size, grid_size, 2), dtype=np.float32)
    criteria = (cv.TERM_CRITERIA_COUNT | cv.TERM_CRITERIA_EPS, 35, 1e-5)

    for row, y in enumerate(rows):
        for column, x in enumerate(columns):
            window = np.s_[max(0, y - radius):y + radius + 1, max(0, x - radius):x + radius + 1]
            ref_patch, moving_patch = fixed[window].copy(), aligned[window].copy()
            if min(ref_patch.std(), moving_patch.std()) < 0.015:
                continue
            try:
                score, matrix = cv.findTransformECC(
                    ref_patch, moving_patch, np.eye(2, 3, dtype=np.float32), cv.MOTION_TRANSLATION, criteria,
                )
                delta = matrix[:, 2]
                if (not np.isfinite(score) or score < threshold or not np.isfinite(delta).all()
                        or np.linalg.norm(delta) > limit):
                    continue
                corrected = cv.warpAffine(
                    moving_patch, matrix, ref_patch.shape[::-1], flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
                    borderMode=cv.BORDER_REFLECT_101,
                )
                if _correlation(cv, ref_patch, corrected) > _correlation(cv, ref_patch, moving_patch) + 0.0001:
                    offsets[row, column] = delta
            except cv.error:
                continue

    grid_x, grid_y = np.meshgrid(
        np.interp(np.arange(width), columns, np.arange(grid_size)).astype(np.float32),
        np.interp(np.arange(height), rows, np.arange(grid_size)).astype(np.float32),
    )
    flow = cv.remap(offsets, grid_x, grid_y, cv.INTER_LINEAR)
    return cv.GaussianBlur(flow, (0, 0), 4)


def _affine_coords(matrix, x, y):
    return (
        matrix[0, 0] * x + matrix[0, 1] * y + matrix[0, 2],
        matrix[1, 0] * x + matrix[1, 1] * y + matrix[1, 2],
    )


def _register_image(cv, reference, target, method, registration_size, ecc_threshold,
                    local_grid_size, max_global_shift, max_local_shift, strength):
    height, width = target.shape[:2]
    if max(height, width) >= 32767:
        return RegistrationResult("跳过：目标尺寸超过 OpenCV 重采样范围")
    if not np.isfinite(reference).all() or not np.isfinite(target).all():
        return RegistrationResult("跳过：输入含非有限像素")

    scale = min(1, registration_size / max(height, width))
    small_width, small_height = round(width * scale), round(height * scale)
    if min(small_width, small_height) < 64:
        return RegistrationResult("跳过：配准分辨率的短边小于 64 px")
    size = (small_width, small_height)
    fixed = _registration_gray(cv, reference, size)
    moving = _registration_gray(cv, target, size)
    if min(fixed.std(), moving.std()) < 0.01:
        return RegistrationResult("跳过：参考图或目标图纹理不足")

    before = _correlation(cv, fixed, moving)
    if not np.isfinite(before):
        return RegistrationResult("跳过：无法计算初始相关性")
    identity = np.eye(2, 3, dtype=np.float32)
    criteria = (cv.TERM_CRITERIA_COUNT | cv.TERM_CRITERIA_EPS, 100, 1e-6)
    try:
        confidence, matrix = cv.findTransformECC(fixed, moving, identity.copy(), cv.MOTION_AFFINE, criteria)
    except cv.error:
        return RegistrationResult("跳过：全局 ECC 未收敛", before=before, after=before)
    if not np.isfinite(confidence) or not np.isfinite(matrix).all():
        return RegistrationResult("跳过：全局 ECC 结果无效", before=before, after=before)
    if confidence < ecc_threshold:
        return RegistrationResult("跳过：全局 ECC 低于阈值", before=before, after=before, confidence=confidence)

    linear_change = matrix[:, :2] - identity[:, :2]
    corners = np.array([(0, 0), (0, small_height - 1), (small_width - 1, 0),
                        (small_width - 1, small_height - 1)])
    corner_shift = np.max(np.abs(corners @ linear_change.T + matrix[:, 2]))
    if np.max(np.abs(linear_change)) > 0.025 or corner_shift > max_global_shift * min(size):
        return RegistrationResult("跳过：全局变形或位移超限", before=before, after=before, confidence=confidence)

    aligned = cv.warpAffine(moving, matrix, size, flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
                            borderMode=cv.BORDER_REFLECT_101)
    affine_score = _correlation(cv, fixed, aligned)
    if not np.isfinite(affine_score) or affine_score < before:
        matrix, aligned, affine_score = identity, moving, before

    x, y = np.meshgrid(np.arange(small_width, dtype=np.float32), np.arange(small_height, dtype=np.float32))
    global_map = _affine_coords(matrix, x, y)

    def score_at_strength(coords, full_score=None):
        dx = (coords[0] - x) * strength
        dy = (coords[1] - y) * strength
        if full_score is None or strength < 1:
            corrected = cv.remap(moving, x + dx, y + dy, cv.INTER_LINEAR, borderMode=cv.BORDER_REFLECT_101)
            full_score = _correlation(cv, fixed, corrected)
        return dx, dy, full_score if np.isfinite(full_score) else before

    dx, dy, after = score_at_strength(global_map, affine_score)
    status = "已应用全局仿射"
    if method == "affine + local" and max_local_shift > 0:
        flow = _local_offsets(cv, fixed, aligned, local_grid_size, ecc_threshold, max_local_shift)
        local_map = _affine_coords(matrix, x + flow[..., 0], y + flow[..., 1])
        local_dx, local_dy, local_score = score_at_strength(local_map)
        if local_score > max(before, after) + MIN_GAIN:
            dx, dy, after = local_dx, local_dy, local_score
            status = "已应用全局仿射与局部校正" if matrix is not identity else "已应用局部校正"

    if after <= before + MIN_GAIN:
        return RegistrationResult("跳过：相关性没有足够改善", before=before, after=before, confidence=confidence)

    # Estimate the inverse displacement at low resolution and resample the original detail once.
    map_x = cv.resize(dx, (width, height), interpolation=cv.INTER_LINEAR) * (width / small_width)
    map_y = cv.resize(dy, (width, height), interpolation=cv.INTER_LINEAR) * (height / small_height)
    map_x += np.arange(width, dtype=np.float32)
    map_y += np.arange(height, dtype=np.float32)[:, None]
    corrected = cv.remap(target, map_x, map_y, cv.INTER_LANCZOS4, borderMode=cv.BORDER_REFLECT_101)
    np.clip(corrected, 0, 1, out=corrected)
    return RegistrationResult(status, corrected, before, after, confidence)


class AutoImageRegistration:
    CATEGORY = "FunCode/Image"
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("image", "report")
    FUNCTION = "register"
    DESCRIPTION = "根据参考图校正目标图的轻微几何偏移，保留目标图尺寸。"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image_reference": ("IMAGE", {"tooltip": "提供位置基准。分块工作流连接未重绘的原始图块。"}),
                "image_target": ("IMAGE", {"tooltip": "连接待校正的图。输出沿用这张图的宽高。"}),
                "enabled": ("BOOLEAN", {"default": True, "tooltip": "关闭时直接输出目标图。"}),
                "method": (["affine + local", "affine"], {"tooltip":
                    "affine + local 先做整体仿射，再尝试修正小范围偏移。affine 只做整体平移、旋转、缩放和剪切校正。"}),
                "registration_size": ("INT", {"default": 640, "min": 64, "max": 2048, "step": 32, "tooltip":
                    "用于估计位移的图像长边上限，默认 640 px。较高值会增加计算量。最终校正仍在目标图原尺寸上执行。"}),
                "ecc_threshold": ("FLOAT", {"default": 0.94, "min": 0.0, "max": 1.0, "step": 0.001,
                    "precision": 3, "tooltip": "接受 ECC 匹配所需的最低置信度，默认 0.94。调高会使配准更保守。"}),
                "local_grid_size": ("INT", {"default": 7, "min": 3, "max": 15, "tooltip":
                    "每轴用于估计局部偏移的网格点数，默认 7 对应 7 × 7。只在 affine + local 模式生效。"}),
                "max_global_shift": ("FLOAT", {"default": 0.035, "min": 0.0, "max": 0.15, "step": 0.001,
                    "precision": 3, "tooltip": "限制整体变换后角点在任一轴的位移。0.035 表示配准工作图短边的 3.5%。"}),
                "max_local_shift": ("FLOAT", {"default": 0.010, "min": 0.0, "max": 0.05, "step": 0.001,
                    "precision": 3, "tooltip": "限制每个网格点的局部偏移幅度。0.010 表示工作图短边的 1%。设为 0 跳过局部校正。"}),
                "strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01,
                    "precision": 2, "tooltip": "应用估计位移的比例。1.00 为完整校正，0.50 只应用一半位移，0 直接输出目标图。"}),
            },
        }

    def register(self, image_reference, image_target, enabled=True, method="affine + local", registration_size=640,
                 ecc_threshold=0.94, local_grid_size=7, max_global_shift=0.035, max_local_shift=0.010, strength=1.0):
        if not enabled or strength == 0:
            return image_target, "跳过：配准已关闭或校正强度为 0"
        for image in (image_reference, image_target):
            if image.ndim != 4 or image.shape[-1] not in (3, 4) or min(image.shape[:3]) < 1:
                raise ValueError("AutoImageRegistration 需要非空 BHWC RGB/RGBA IMAGE。")
        if image_reference.shape[0] not in (1, image_target.shape[0]):
            raise ValueError("AutoImageRegistration 的参考图批次须为 1，或与目标图批次一致。")
        ref_h, ref_w = image_reference.shape[1:3]
        height, width = image_target.shape[1:3]
        # Accept ordinary one-pixel rounding from proportional resizes.
        if abs(ref_w * height - ref_h * width) > max(ref_h, ref_w, height, width):
            return image_target, "跳过：参考图和目标图的宽高比不同"

        try:
            import cv2
        except ImportError as exc:
            raise RuntimeError("AutoImageRegistration 需要 OpenCV。请在 ComfyUI 的 Python 环境安装 opencv-python。") from exc

        reference = image_reference.detach().to(device="cpu", dtype=torch.float32).numpy()
        frames = list(image_target.unbind(0))
        reports = []
        applied = 0
        for index, frame in enumerate(frames):
            target = frame.detach().to(device="cpu", dtype=torch.float32).numpy()
            try:
                result = _register_image(
                    cv2, reference[0 if len(reference) == 1 else index], target, method, registration_size,
                    ecc_threshold, local_grid_size, max_global_shift, max_local_shift, strength,
                )
            except cv2.error:
                result = RegistrationResult("跳过：OpenCV 无法计算或应用配准")
            if result.image is not None:
                frames[index] = torch.from_numpy(result.image).to(device=frame.device, dtype=frame.dtype)
                applied += 1
            reports.append(f"第 {index + 1} 张：{result.report()}")

        report = "\n".join([f"已校正 {applied}/{len(frames)} 张", *reports])
        return torch.stack(frames) if applied else image_target, report
