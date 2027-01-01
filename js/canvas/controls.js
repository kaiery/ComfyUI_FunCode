// Fabric owns the hit testing and transforms. Draw the selection in an SVG
// above its bitmap so handles stay sharp at any preview or graph zoom.
const localControls = new WeakSet();
const corners = ["tl", "tr", "br", "bl"];
const warpCorners = ["warp0", "warp1", "warp2", "warp3"];
const handles = [...corners, "mt", "mb", "ml", "mr", "mtr", ...warpCorners];

function handleMarkup(key) {
    let shape;
    if (key === "mtr") {
        shape = '<circle r="10"/><path d="M4.5 -1.4A4.9 4.9 0 1 0 4.6 1.7 M4.7 -5.4V-1.2H.5"/>';
    } else if (key.startsWith("warp")) {
        shape = '<path d="M0 -7.5 7.5 0 0 7.5 -7.5 0Z"/><circle r="2.25"/>';
    } else {
        const side = key.startsWith("m");
        const w = side ? 16 : 10, h = side ? 6 : 10;
        const rect = ' x="' + (-w / 2) + '" y="' + (-h / 2) +
            '" width="' + w + '" height="' + h + '" rx="' + (side ? 0 : 5) + '"/>';
        shape = '<rect class="ce-rim"' + rect + '<rect' + rect;
    }
    return '<g data-handle="' + key + '">' + shape + '</g>';
}

function placeRotation(obj, unit, view, inset) {
    const knob = obj.controls.mtr;
    if (!knob) return;
    const center = obj.getCenterPoint();
    const angle = obj.angle * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const w = obj.getScaledWidth() / 2 + obj.padding - inset;
    const h = obj.getScaledHeight() / 2 + obj.padding - inset;
    const margin = 12 * unit;
    const fits = (anchor, sx, sy, gap) => {
        const dx = sx * (w + gap * unit), dy = sy * (h + gap * unit);
        const x = center.x + cos * dx - sin * dy;
        const y = center.y + sin * dx + cos * dy;
        if (x < view.left + margin || y < view.top + margin ||
            x > view.right - margin || y > view.bottom - margin) return false;
        knob.anchor = anchor;
        knob.x = sx / 2;
        knob.y = sy / 2;
        knob.offsetX = sx * (gap * unit - inset);
        knob.offsetY = sy * (gap * unit - inset);
        return true;
    };
    // Avoid occupying the part that is still available to grab at a clipped
    // edge. Only full-bleed objects with ample room get an inward knob.
    knob.visible = fits("mt", 0, -1, 30) || fits("mb", 0, 1, 30) ||
        fits("mr", 1, 0, 30) || fits("ml", -1, 0, 30) ||
        fits("br", 1, 1, 22) || fits("bl", -1, 1, 22) ||
        fits("tr", 1, -1, 22) || fits("tl", -1, -1, 22) ||
        (h > 52 * unit && (fits("mt", 0, -1, -30) || fits("mb", 0, 1, -30))) ||
        (w > 52 * unit && (fits("mr", 1, 0, -30) || fits("ml", -1, 0, -30)));
}

export function sizeControls(obj, scale, view) {
    // Fabric shares controls across all objects by default. Keep geometry
    // private to this layer, especially when two nodes have different zooms.
    if (!localControls.has(obj.controls)) {
        obj.controls = Object.fromEntries(Object.entries(obj.controls).map(([key, control]) =>
            [key, Object.create(control)]));
        localControls.add(obj.controls);
    }
    const unit = 1 / scale;
    obj.cornerSize = 10 * unit;
    obj.touchCornerSize = 26 * unit;
    const { width, height, top, left } = obj.getBoundingRect(true, true);
    const clearance = Math.min(left - view.left, top - view.top, view.right - left - width, view.bottom - top - height);
    const w = obj.getScaledWidth() * scale, h = obj.getScaledHeight() * scale;
    // Two 18px corner hit areas must still leave a draggable center on tiny layers.
    const pad = Math.max((36 - Math.min(w, h)) / 2, -8, Math.min(2, clearance * scale - 8));
    // Fabric also applies padding to hit testing. Inset the handles with
    // control offsets so every pixel of a clipped tip stays draggable.
    obj.padding = Math.max(0, pad) * unit;
    const inset = Math.max(0, -pad) * unit;
    for (const [key, ctrl] of Object.entries(obj.controls)) {
        const vertical = key === "ml" || key === "mr";
        const horizontal = key === "mt" || key === "mb";
        if (vertical || horizontal || corners.includes(key)) {
            ctrl.offsetX = -2 * ctrl.x * inset;
            ctrl.offsetY = -2 * ctrl.y * inset;
        }
        if (vertical || horizontal) ctrl.visible = (vertical ? h : w) + pad * 2 >= 44;
        const side = key === "mtr" ? 24 : key.startsWith("warp") ? 21 : 18;
        ctrl.sizeX = (horizontal ? 24 : vertical ? 14 : side) * unit;
        ctrl.sizeY = (vertical ? 24 : horizontal ? 14 : side) * unit;
    }
    placeRotation(obj, unit, view, inset);
}

export class SelectionOverlay {
    constructor(editor, bitmap) {
        this.editor = editor;
        const canvas = editor.canvas;
        bitmap.insertAdjacentHTML("beforeend", '<svg class="ce-selection" aria-hidden="true" hidden>' +
            '<g><path class="ce-halo"/><path class="ce-outline"/>' + handles.map(handleMarkup).join("") + '</g></svg>');
        this.svg = bitmap.querySelector(".ce-selection");
        this.group = this.svg.firstElementChild;
        this.paths = this.group.querySelectorAll(":scope > path");
        this.markers = new Map([...this.group.querySelectorAll("[data-handle]")].map(el => [el.dataset.handle, el]));
        this.readout = document.createElement("div");
        this.readout.className = "ce-readout";
        this.readout.hidden = true;
        editor.panel.stage.append(this.readout);

        // Change only this editor's interactive draw pass. The library omits
        // it entirely when rendering a PNG to an off-screen canvas.
        canvas.drawControls = () => this.draw(canvas.getActiveObject());
        canvas.on("mouse:move", ({ target, transform }) => {
            const obj = canvas.getActiveObject();
            this.highlight(transform?.corner || (obj && obj === target && obj.__corner));
            if (transform?.actionPerformed) this.measure(transform);
        });
        canvas.on("mouse:up", () => { this.readout.hidden = true; });
        canvas.upperCanvasEl.addEventListener("mouseleave", () => this.highlight(null));
    }

    highlight(key) {
        const next = this.markers.get(key);
        if (next === this.hot) return;
        this.hot?.removeAttribute("data-hot");
        this.hot = next;
        next?.setAttribute("data-hot", "");
    }

    measure({ action, target, corner }) {
        const format = n => Number(n.toFixed(this.editor.transformPrecision));
        let value;
        if (action === "rotate") value = format(target.angle) + "°";
        else if (action === "drag") value = "X " + format(target.left) + "　Y " + format(target.top);
        else if (action === "cornerWarp") {
            const p = target.oCoords[corner];
            value = "X " + format(p.x) + "　Y " + format(p.y);
        } else value = Math.round(target.getScaledWidth()) + " × " + Math.round(target.getScaledHeight()) + " px";
        this.readout.textContent = value;
        this.readout.hidden = false;
    }

    draw(obj) {
        if (!obj?.hasControls || obj.isEditing) {
            this.svg.setAttribute("hidden", "");
            this.readout.hidden = true;
            this.highlight(null);
            return;
        }
        // Fabric normally refreshes these inside Object.drawControls.
        obj.setCoords();
        this.svg.removeAttribute("hidden");
        const scale = 10 / obj.cornerSize;
        const points = obj.oCoords;
        const warp = !!points.warp0;
        this.svg.classList.toggle("ce-warp", warp);
        this.group.setAttribute("transform", "scale(" + (1 / scale) + ")");
        const point = key => (points[key].x * scale) + " " + (points[key].y * scale);
        let outline = "M" + (warp ? warpCorners : corners).map(point).join("L") + "Z";
        if (!warp && obj.isControlVisible("mtr")) {
            outline += "M" + point(obj.controls.mtr.anchor ?? "mt") + "L" + point("mtr");
        }
        for (const path of this.paths) path.setAttribute("d", outline);
        for (const [key, marker] of this.markers) {
            const visible = points[key] && obj.isControlVisible(key);
            marker.toggleAttribute("hidden", !visible);
            if (!visible) continue;
            const angle = warp || key === "mtr" ? 0 : obj.angle + (key === "ml" || key === "mr" ? 90 : 0);
            marker.setAttribute("transform", "translate(" + point(key) + ") rotate(" + angle + ")");
        }
    }
}
