import { interpolate } from "./curve.js";

// A tiny non-zero value still loads a LoRA. Never label it as a skipped zero.
export const decimal = n => String(Number(n && Math.abs(n) < .0001 ? n.toPrecision(3) : n.toFixed(4)));
export const dash = index => ["", "8 4", "3 3", "10 3 2 3", "1 3", "12 5"][index % 6];
export const ink = index => index === 0 ? "var(--fc-accent)" :
    "light-dark(hsl(" + (index * 137) % 360 + " 64% 36%), hsl(" + (index * 137) % 360 + " 70% 72%))";

function extent(series) {
    let low = Infinity, high = -Infinity;
    for (const line of series) {
        for (const [, y] of line.points) {
            low = Math.min(low, y);
            high = Math.max(high, y);
        }
    }
    if (!series.length) return [-1, 1];
    if (low === high) {
        const margin = Math.max(.5, Math.abs(low) / 2);
        return [low - margin, high + margin];
    }
    return [low, high];
}

// Also include every knot so that a narrow peak survives screen downsampling.
function path(points, fn, x, y, count) {
    const positions = new Set(points.map(p => p[0]));
    for (let i = 0; i <= count; i++) positions.add(i / count);
    return "M" + Array.from(positions).sort((a, b) => a - b).map(t =>
        x(t).toFixed(2) + "," + y(fn(t)).toFixed(2)).join("L");
}

export function thumbnail(points) {
    const [low, high] = extent([{ points }]);
    return path(points, interpolate(points), p => 2 + 52 * p, w => 15 - 12 * (w - low) / (high - low), 52);
}

export function curvePlot(svg, signal, actions) {
    let series = [], selected = -1, editable = false, drag, scale, cursor = .5;
    const line = (x, y, x2, y2, css = "") =>
        `<line class="${css}" x1="${x}" y1="${y}" x2="${x2}" y2="${y2}"/>`;
    const text = (x, y, value, anchor = "middle") =>
        `<text x="${x}" y="${y}" text-anchor="${anchor}">${value}</text>`;

    function read(t) {
        cursor = Math.min(1, Math.max(0, t));
        const marker = svg.querySelector(".guide");
        if (marker) marker.setAttribute("transform", "translate(" + scale.x(cursor) + ",0)");
        actions.read(cursor, series);
    }
    function draw() {
        const w = svg.clientWidth, h = svg.clientHeight;
        if (!w || !h) return;
        const [low, high] = drag?.range ?? extent(series);
        const left = 66, top = 26, width = Math.max(20, w - left - 23), height = Math.max(20, h - top - 46);
        const x = t => left + width * t;
        const y = value => top + height * (high - value) / (high - low);
        scale = { x, y, range: [low, high], left, top, width, height };
        const parts = [text(4, 13, "模型强度", "start"), text(x(.5), h - 6, "采样进度")];
        for (let i = 0; i <= 4; i++) {
            const t = i / 4, level = low + (high - low) * t;
            parts.push(line(x(t), top, x(t), y(low)), text(x(t), y(low) + 19, (t * 100) + "%"),
                line(left, y(level), x(1), y(level)), text(left - 10, y(level) + 4, decimal(level), "end"));
        }
        if (low <= 0 && high >= 0) parts.push(line(left, y(0), x(1), y(0), "zero-axis"));
        for (const s of series) {
            parts.push(`<path stroke="${ink(s.index)}" stroke-dasharray="${dash(s.index)}"
                d="${path(s.points, s.fn, x, y, Math.min(600, Math.ceil(width)))}"/>`);
        }
        parts.push(line(0, top - 8, 0, y(low) + 5, "guide"));
        if (editable) {
            series[0].points.forEach(([p, v], i) => {
                parts.push(`<circle data-point="${i}" cx="${x(p)}" cy="${y(v)}" r="${i === selected ? 6 : 5}"
                    class="${i === selected ? "selected" : ""}"/>`);
            });
        }
        svg.innerHTML = parts.join("");
        read(cursor);
    }

    function at(event) {
        const rect = svg.getBoundingClientRect();
        const { range: [low, high], left, top, width, height } = scale;
        const t = (event.clientX - rect.left - left) / width;
        const v = high - (event.clientY - rect.top - top) / height * (high - low);
        return [t, v];
    }
    function hit(event) {
        const point = event.target.dataset.point;
        return point === undefined ? -1 : Number(point);
    }
    svg.onpointerdown = event => {
        if (!editable || event.button !== 0 || hit(event) < 0) return;
        event.preventDefault();
        svg.focus({ preventScroll: true });
        svg.setPointerCapture(event.pointerId);
        const index = hit(event);
        drag = { index, id: event.pointerId, range: scale.range, from: at(event), initial: series[0].points[index] };
        actions.select(index);
    };
    svg.onpointermove = event => {
        if (!scale) return;
        const [t, v] = at(event);
        if (drag && drag.id === event.pointerId) {
            const [p, y] = drag.initial;
            const x = drag.index === 0 || drag.index === series[0].points.length - 1 ? p : p + t - drag.from[0];
            actions.change(drag.index, x, y + v - drag.from[1]);
        }
        read(t);
    };
    svg.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        draw();
    };
    svg.ondblclick = event => {
        if (!editable || hit(event) >= 0 || !scale) return;
        const [t, v] = at(event);
        actions.add(t, v);
    };
    svg.oncontextmenu = event => {
        event.preventDefault();
        if (editable && hit(event) >= 0) actions.remove(hit(event));
    };
    svg.onkeydown = event => {
        if (!editable) return;
        if (event.key === "Delete") actions.remove(selected);
        else if (event.key.startsWith("Arrow")) {
            const [x, y] = series[0].points[selected];
            const dx = { ArrowLeft: -.001, ArrowRight: .001 }[event.key] || 0;
            const dy = { ArrowUp: .01, ArrowDown: -.01 }[event.key] || 0;
            actions.change(selected, x + dx, y + dy);
        } else return;
        event.preventDefault();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(svg);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    return (lines, index = -1) => {
        series = lines.map(s => ({ ...s, fn: interpolate(s.points) }));
        selected = index;
        editable = index >= 0;
        if (editable && !drag) cursor = series[0].points[index][0];
        draw();
    };
}
