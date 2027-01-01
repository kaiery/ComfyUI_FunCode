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
        shape = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) +
            '" width="' + w + '" height="' + h + '" rx="' + (side ? 3 : 2) + '"/>';
    }
    return '<g data-handle="' + key + '">' + shape + '</g>';
}

function placeRotation(obj, unit) {
    const knob = obj.controls.mtr;
    if (!knob) return;
    const center = obj.getCenterPoint();
    const angle = obj.angle * Math.PI / 180;
    const distance = obj.getScaledHeight() / 2 + obj.padding + 30 * unit;
    const fits = sign => {
        const x = center.x + Math.sin(angle) * distance * sign;
        const y = center.y - Math.cos(angle) * distance * sign;
        const margin = 12 * unit;
        return x >= margin && y >= margin && x <= obj.canvas.width - margin && y <= obj.canvas.height - margin;
    };
    // Prefer the outside edge. Full-bleed layers need an inward handle.
    const above = fits(1);
    const below = !above && fits(-1);
    knob.y = below ? 0.5 : -0.5;
    knob.offsetY = (above ? -30 : 30) * unit;
}

export function sizeControls(obj, scale) {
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
    const clearance = Math.min(left, top, obj.canvas.width - left - width, obj.canvas.height - top - height);
    const w = obj.getScaledWidth() * scale, h = obj.getScaledHeight() * scale;
    obj.padding = clearance < 12 * unit ? -Math.min(8 * unit, width / 6, height / 6) :
        Math.max(4, (30 - Math.min(w, h)) / 2) * unit;
    for (const [key, ctrl] of Object.entries(obj.controls)) {
        const vertical = key === "ml" || key === "mr";
        const horizontal = key === "mt" || key === "mb";
        if (vertical || horizontal) ctrl.visible = (vertical ? h : w) >= 44;
        const side = key === "mtr" ? 24 : key.startsWith("warp") ? 21 : 18;
        ctrl.sizeX = (horizontal ? 24 : vertical ? 14 : side) * unit;
        ctrl.sizeY = (vertical ? 24 : horizontal ? 14 : side) * unit;
    }
    placeRotation(obj, unit);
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
            outline += "M" + point(obj.controls.mtr.y > 0 ? "mb" : "mt") + "L" + point("mtr");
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
