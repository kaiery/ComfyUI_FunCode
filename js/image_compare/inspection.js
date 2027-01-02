// Work on decoded previews only. Limit scratch buffers to one strip at a time.
export function difference(canvas, a, b, mode) {
    const w = a.naturalWidth, h = a.naturalHeight;
    if (w !== b.naturalWidth || h !== b.naturalHeight)
        throw new Error("预览差异需要两图尺寸相同，请先对齐图片");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const gain = mode === "heat" ? 1 : +mode;
    ctx.globalCompositeOperation = "copy";
    for (let y = 0; y < h; y += 128) {
        const rows = Math.min(128, h - y);
        // Clear only the active strip when drawing transparent source pixels.
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, y, w, rows);
        ctx.clip();
        ctx.drawImage(a, 0, y, w, rows, 0, y, w, rows);
        const pixels = ctx.getImageData(0, y, w, rows);
        const p = pixels.data;
        ctx.drawImage(b, 0, y, w, rows, 0, y, w, rows);
        const q = ctx.getImageData(0, y, w, rows).data;
        ctx.restore();
        for (let i = 0; i < p.length; i += 4) {
            for (let k = i; k < i + 3; k++) p[k] = Math.abs(p[k] - q[k]) * gain;
            if (mode === "heat") {
                const heat = Math.max(p[i], p[i + 1], p[i + 2]) * 3;
                p[i] = heat;
                p[i + 1] = heat - 255;
                p[i + 2] = heat - 510;
            }
            p[i + 3] = 255;
        }
        ctx.putImageData(pixels, 0, y);
    }
}

export function magnify(canvas, a, b, { x, y, zoom, dx, dy, vertical, factor }) {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    const r = Math.floor(Math.min(78, w / 4, h / 4));
    if (canvas.width !== 2 * r) canvas.width = canvas.height = 2 * r;
    const place = (at, size) => Math.max(2, Math.min(size - 2 * r - 2, at + (at < size / 2 ? 10 : -2 * r - 10)));
    canvas.style.left = place(x * w, w) + "px";
    canvas.style.top = place(y * h, h) + "px";
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, 2 * r, 2 * r);
    for (const [index, image] of [a, b].entries()) {
        const fit = Math.min(w / image.naturalWidth, h / image.naturalHeight);
        const width = image.naturalWidth * fit, height = image.naturalHeight * fit;
        ctx.save();
        ctx.beginPath();
        if (vertical) ctx.rect(0, index * r, 2 * r, r);
        else ctx.rect(index * r, 0, r, 2 * r);
        ctx.clip();
        ctx.translate(r, r);
        ctx.scale(factor, factor);
        ctx.translate((dx - x) * w, (dy - y) * h);
        ctx.scale(zoom, zoom);
        ctx.drawImage(image, (w - width) / 2, (h - height) / 2, width, height);
        ctx.restore();
    }
    ctx.fillStyle = "#fffd";
    if (vertical) ctx.fillRect(0, r, 2 * r, 1);
    else ctx.fillRect(r, 0, 1, 2 * r);
}
