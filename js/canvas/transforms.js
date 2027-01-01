import { normalizeWarpCorners, isDefaultWarpCorners } from "./warp.js";

export const fields = {
    left:   { label: "X", name: "水平位置", step: 1, unit: "px" },
    top:    { label: "Y", name: "垂直位置", step: 1, unit: "px" },
    scaleX: { label: "横向", name: "横向缩放", step: 0.01, unit: "×" },
    scaleY: { label: "纵向", name: "纵向缩放", step: 0.01, unit: "×" },
    angle:  { label: "旋转", name: "旋转角度", step: 1, unit: "°" },
};

export const isScale = key => key === "scaleX" || key === "scaleY";
export const stepFor = (key, ev) => fields[key].step * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1);

export function setNumber(obj, key, value, ratio) {
    if (!Number.isFinite(value) || (isScale(key) && value <= 0)) return false;
    const props = { [key]: value };
    if (ratio && key === "scaleX") props.scaleY = value * ratio;
    if (ratio && key === "scaleY") props.scaleX = value / ratio;
    obj.set(props);
    return true;
}

export function readTransform(payload) {
    const source = payload?.transform ?? payload;
    if (!source || typeof source !== "object") return null;
    const result = {};
    for (const key of Object.keys(fields)) {
        const raw = source[key];
        if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) continue;
        const value = Number(raw);
        if (Number.isFinite(value) && (!isScale(key) || value > 0)) result[key] = value;
    }
    for (const key of ["flipX", "flipY"]) {
        if (typeof source[key] === "boolean") result[key] = source[key];
    }
    const corners = normalizeWarpCorners(source.warpCorners);
    if (corners) result.warpCorners = corners;
    else if (source.warpCorners === null) result.warpCorners = null;
    return Object.keys(result).length ? result : null;
}

export function snapshotTransform(obj) {
    const snapshot = {};
    for (const key of Object.keys(fields)) {
        snapshot[key] = Number(obj[key].toFixed(isScale(key) ? 6 : 4));
    }
    snapshot.flipX = !!obj.flipX;
    snapshot.flipY = !!obj.flipY;
    const corners = normalizeWarpCorners(obj.warpCorners);
    if (corners && !isDefaultWarpCorners(corners)) snapshot.warpCorners = corners;
    return snapshot;
}

export function applyTransform(obj, source, mode = "all") {
    const props = readTransform(source);
    if (!props) return;
    if (mode === "sr") {
        delete props.left;
        delete props.top;
        delete props.warpCorners;
    } else if (obj.type !== "image") {
        delete props.warpCorners;
    }
    obj.set(props);
    obj.dirty = true;
}

export async function saveTransformFile(obj, payload) {
    const text = JSON.stringify(payload, null, 2);
    const name = "transform_layer_" + obj.layerId + "_" + Date.now() + ".json";
    if (window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: name,
                types: [{ description: "JSON", accept: { "application/json": [".json"] } }],
            });
            const writable = await handle.createWritable();
            await writable.write(text);
            await writable.close();
            return;
        } catch (error) {
            if (error.name === "AbortError") return;
        }
    }
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}

// A field owns its draft until commit. Never parse the other four rounded display values.
export function bindNumber(editor, field) {
    const key = field.dataset.field;
    const input = field.querySelector("input");
    const label = field.querySelector("span");
    const info = fields[key];
    input.setAttribute("aria-label", info.name);
    input.title = info.name + " · ↑ ↓ 微调，Shift ×10，Alt ×0.1，Esc 还原";
    label.title = info.name + " · 左右拖动调整，双击重置";
    if (key === "left" || key === "top") {
        const tip = "滚轮每格 1 px，Shift 10 px，Alt 0.1 px";
        input.title = info.name + " · " + tip + " · ↑ ↓ 微调，Esc 还原";
        label.title += " · " + tip;
    }
    let draft;

    function begin() {
        const obj = editor.selected;
        if (!obj || draft) return;
        draft = {
            obj, start: obj[key], ratio: editor.scaleLockEnabled ? obj.scaleY / obj.scaleX : null,
            before: isScale(key) ? { scaleX: obj.scaleX, scaleY: obj.scaleY } : { [key]: obj[key] },
        };
    }
    function preview(value, format) {
        if (!draft || draft.obj !== editor.selected) return;
        if (setNumber(draft.obj, key, value, draft.ratio)) {
            editor.preview(draft.obj);
            if (format) input.value = String(Number(value.toFixed(6)));
        }
    }
    function end(cancel = false) {
        if (!draft) return;
        const { obj, before } = draft;
        draft = null;
        if (cancel) obj.set(before);
        if (cancel || !Object.keys(before).some(k => obj[k] !== before[k])) {
            editor.preview(obj);
        } else {
            editor.commit(obj);
        }
        editor.panel.syncNumbers();
    }
    function valid() {
        return input.value.trim() !== "" && Number.isFinite(Number(input.value)) &&
            (!isScale(key) || Number(input.value) > 0);
    }

    input.onfocus = () => { begin(); input.select(); };
    input.oninput = () => {
        begin();
        if (valid()) preview(Number(input.value), false);
    };
    input.onblur = () => end(!valid());
    input.onkeydown = e => {
        if (e.isComposing) return;
        if (e.key === "Escape" || e.key === "Enter") {
            e.preventDefault();
            end(e.key === "Escape" || !valid());
            editor.focus();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            begin();
            if (!draft) return;
            const value = draft.obj[key] + (e.key === "ArrowUp" ? 1 : -1) * stepFor(key, e);
            preview(Number(value.toFixed(6)), true);
        }
    };

    label.onpointerdown = e => {
        if (e.button !== 0 || input.disabled) return;
        e.preventDefault();
        document.activeElement?.blur();
        editor.focus();
        begin();
        if (!draft) return;
        label.setPointerCapture(e.pointerId);
        label.onpointermove = move => {
            if (!draft) return;
            const delta = Math.trunc((move.clientX - e.clientX) / 3);
            preview(draft.start + delta * stepFor(key, move), true);
        };
    };
    label.onlostpointercapture = () => {
        label.onpointermove = null;
        end();
    };
    label.onpointercancel = () => end(true);
    label.ondblclick = () => {
        if (input.disabled) return;
        begin();
        const value = key === "left" ? editor.canvasWidth / 2 :
            key === "top" ? editor.canvasHeight / 2 : isScale(key) ? 1 : 0;
        preview(value, true);
        end();
    };
    return (obj, precision) => {
        if (draft && draft.obj === obj) return;
        input.disabled = !obj;
        const digits = isScale(key) ? Math.max(precision, 2) : precision;
        input.value = obj ? obj[key].toFixed(digits) : "";
    };
}
