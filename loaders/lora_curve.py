"""The version 1 LoRA curve format. Coordinates are progress and absolute strength."""

from bisect import bisect_right
import math


def validate_points(points, name):
    if not isinstance(points, list) or not 2 <= len(points) <= 32:
        raise ValueError(f"{name} 的强度曲线需要 2 至 32 个控制点。")
    previous = -1
    for i, point in enumerate(points, 1):
        prefix = f"{name} 的强度曲线第 {i} 点"
        if (not isinstance(point, list) or len(point) != 2
                or any(type(n) not in (float, int) for n in point)):
            raise ValueError(f"{prefix} 应为 [进度, 强度] 两个数字。")
        x, y = point
        if not (0 <= x <= 1 and x > previous):
            raise ValueError(f"{prefix} 进度必须在 0% 至 100% 内，且大于前一点。")
        if (i == 1 and x != 0) or (i == len(points) and x != 1):
            raise ValueError(f"{prefix} 端点进度必须为 0% 或 100%。")
        if not -100 <= y <= 100:
            raise ValueError(f"{prefix} 强度必须在 -100 至 100 之间。")
        previous = x
    return points


def validate_curve(curve, name):
    if (not isinstance(curve, dict) or curve.keys() != {"version", "enabled", "points"}
            or type(curve["version"]) is not int or curve["version"] != 1
            or type(curve["enabled"]) is not bool):
        raise ValueError(f"{name} 的强度曲线版本、开关或字段无效，请重置或移除曲线。")
    validate_points(curve["points"], name)
    return curve


class Curve:
    """Shape-preserving cubic Hermite spline. Keep in sync with js/lora_stack/curve.js."""

    def __init__(self, points):
        self.x, self.y = zip(*points)
        widths = [b - a for a, b in zip(self.x, self.x[1:])]
        slopes = [(b - a) / dx for a, b, dx in zip(self.y, self.y[1:], widths)]
        # A subnormal interval can overflow its slope. Keep both adjacent
        # tangents flat instead of propagating inf/NaN into normal intervals.
        slopes = [s if math.isfinite(s) else 0.0 for s in slopes]
        tangents = [slopes[0]]
        for left, right in zip(slopes, slopes[1:]):
            tangents.append(left / 2 + right / 2 if left * right > 0 else 0.0)
        tangents.append(slopes[-1])
        # Fritsch–Carlson limiter. Zero slopes include all constant segments.
        for i, slope in enumerate(slopes):
            if not slope:
                tangents[i] = tangents[i + 1] = 0.0
            else:
                radius = math.hypot(tangents[i] / slope, tangents[i + 1] / slope)
                if radius > 3:
                    tangents[i] *= 3 / radius
                    tangents[i + 1] *= 3 / radius
        self.tangents = tangents

    def __call__(self, progress):
        if progress <= 0:
            return self.y[0]
        if progress >= 1:
            return self.y[-1]
        i = bisect_right(self.x, progress) - 1
        a, b = self.y[i:i + 2]
        if progress == self.x[i] or a == b:
            return a
        width = self.x[i + 1] - self.x[i]
        t = (progress - self.x[i]) / width
        delta = (1 - t) * self.tangents[i] - t * self.tangents[i + 1]
        value = a + (b - a) * t * t * (3 - 2 * t) + width * t * (1 - t) * delta
        return min(max(a, b), max(min(a, b), value))

    def schedule(self, sampling, dtype):
        """Project the full training range, including narrow peaks, onto descending sigmas."""
        import torch

        positions = sorted(set(self.x).union(i / 100 for i in range(101)))
        levels = [float(sampling.percent_to_sigma(p)) for p in positions]
        if any(math.isnan(n) for n in levels) or any(a < b for a, b in zip(levels, levels[1:])):
            raise ValueError("模型的 sigma 映射无效或不按降噪顺序递减。")
        # Compare at the same precision as the model input. The start sentinel
        # can be larger than fp16's finite range.
        boundaries = torch.tensor(levels, device="cpu", dtype=dtype).neg().tolist()
        values = tuple(map(self, positions))

        def at(sigma):
            return values[max(0, bisect_right(boundaries, -sigma) - 1)]

        return at
