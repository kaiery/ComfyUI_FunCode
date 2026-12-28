// Workflow points store absolute strengths. Scaling is only used when creating a preset.
export const shapes = {
    flat: ["平坦", [[0, 1], [1, 1]]],
    out: ["淡出", [[0, 1], [1, 0]]],
    in: ["淡入", [[0, 0], [1, 1]]],
    easeOut: ["缓出", [[0, 1], [.25, .92], [.75, .08], [1, 0]]],
    easeIn: ["缓入", [[0, 0], [.25, .08], [.75, .92], [1, 1]]],
    middle: ["中间增强", [[0, 0], [.35, 1], [.65, 1], [1, 0]]],
};

export function presetPoints(key, weight) {
    if (key !== "flat" && weight === 0) throw new Error("静态权重为零，请填写非零目标强度。");
    if (!Number.isFinite(weight) || Math.abs(weight) > 100) throw new Error("目标强度应在 -100 至 100 之间。");
    return shapes[key][1].map(([x, y]) => [x, weight * y]);
}

export function checkPoints(points) {
    if (!Array.isArray(points) || points.length < 2 || points.length > 32) {
        throw new Error("强度曲线需要 2 至 32 个控制点。");
    }
    let previous = -1;
    for (const [i, point] of points.entries()) {
        const prefix = "第 " + (i + 1) + " 点";
        if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) {
            throw new Error(prefix + " 需要位置和强度两个数字。");
        }
        const [x, y] = point;
        if (x < 0 || x > 1 || x <= previous) throw new Error(prefix + " 进度须在 0% 至 100% 内且大于前一点。");
        if ((i === 0 && x !== 0) || (i === points.length - 1 && x !== 1)) {
            throw new Error(prefix + " 端点位置必须为 0% 或 100%。");
        }
        if (Math.abs(y) > 100) throw new Error(prefix + " 强度应在 -100 至 100 之间。");
        previous = x;
    }
    return points;
}

export function curveError(row) {
    if (!Object.hasOwn(row, "curve")) return "";
    const c = row.curve;
    if (c?.version !== 1 || typeof c.enabled !== "boolean" || Object.keys(c).length !== 3) {
        return row.path + " 的曲线版本、开关或字段无效，请重置或移除曲线。";
    }
    try {
        checkPoints(c.points);
        return "";
    } catch (error) {
        return row.path + " · " + error.message;
    }
}

export function effectivePoints(row) {
    return row.curve?.enabled && !curveError(row) ? row.curve.points : presetPoints("flat", row.weight);
}

// Fritsch–Carlson slope limiting, identical to loaders/lora_curve.py.
export function interpolate(points) {
    const slopes = points.slice(1).map(([x, y], i) => {
        const slope = (y - points[i][1]) / (x - points[i][0]);
        return Number.isFinite(slope) ? slope : 0;
    });
    const m = [slopes[0]];
    for (let i = 1; i < slopes.length; i++) {
        const a = slopes[i - 1], b = slopes[i];
        m.push(a * b > 0 ? a / 2 + b / 2 : 0);
    }
    m.push(slopes.at(-1));
    slopes.forEach((s, i) => {
        if (!s) m[i] = m[i + 1] = 0;
        else {
            const radius = Math.hypot(m[i] / s, m[i + 1] / s);
            if (radius > 3) {
                m[i] *= 3 / radius;
                m[i + 1] *= 3 / radius;
            }
        }
    });
    return progress => {
        if (progress <= 0) return points[0][1];
        if (progress >= 1) return points.at(-1)[1];
        const i = points.findIndex(([x]) => x > progress) - 1;
        const [start, a] = points[i], [end, b] = points[i + 1];
        if (progress === start || a === b) return a;
        const width = end - start, t = (progress - start) / width;
        const delta = (1 - t) * m[i] - t * m[i + 1];
        const value = a + (b - a) * t * t * (3 - 2 * t) + width * t * (1 - t) * delta;
        return Math.min(Math.max(a, b), Math.max(Math.min(a, b), value));
    };
}
