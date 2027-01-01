import { snapshotTransform } from "./transforms.js";

const common = [
    "left", "top", "scaleX", "scaleY", "flipX", "flipY", "skewX", "skewY", "angle",
    "opacity", "globalCompositeOperation", "visible", "selectable", "evented", "locked",
];
const text = [
    "text", "fontFamily", "fontSize", "fill", "backgroundColor", "fontStyle", "fontWeight",
    "underline", "lineHeight", "charSpacing",
];

// Fabric temporarily stores child coordinates relative to an ActiveSelection.
// Use the same conversion as its serializer, without flattening the user's selection.
export function inCanvasSpace(obj, read) {
    const canvas = obj.canvas;
    if (!obj.group || obj.group.type !== "activeSelection") return read(obj);
    const previous = canvas._realizeGroupTransformOnObject(obj);
    try {
        return read(obj);
    } finally {
        canvas._unwindGroupTransformOnObject(obj, previous);
    }
}

function properties(obj) {
    const props = {};
    for (const key of common) props[key] = obj[key];
    if (obj.type === "i-text") {
        for (const key of text) props[key] = obj[key];
        props.styles = structuredClone(obj.styles);
    } else {
        props.warpCorners = structuredClone(obj.warpCorners);
    }
    return props;
}

function capture(editor) {
    const layers = editor.canvas.getObjects().map(obj => ({
        obj, props: inCanvasSpace(obj, properties), ink: obj.ink,
    }));
    const { canvasWidth, canvasHeight, backgroundColor, backgroundImage, currentCanvasData } = editor;
    return {
        canvasWidth, canvasHeight, backgroundColor, backgroundImage, currentCanvasData, layers,
        active: editor.selected?.layerId,
    };
}

function same(a, b) {
    return a && a.canvasWidth === b.canvasWidth && a.canvasHeight === b.canvasHeight &&
        a.backgroundColor === b.backgroundColor && a.backgroundImage === b.backgroundImage &&
        a.layers.length === b.layers.length && a.layers.every(({ obj, props, ink }, index) =>
            obj === b.layers[index].obj && ink === b.layers[index].ink &&
            JSON.stringify(props) === JSON.stringify(b.layers[index].props));
}

// History is local to this editor. Keep image references, never a PNG per operation.
export class CanvasHistory {
    constructor(editor) {
        this.editor = editor;
        this.reset();
    }

    reset() {
        this.lastWheel = null;
        this.states = [capture(this.editor)];
        this.index = 0;
    }

    rememberSelection(obj) {
        const state = this.states[this.index];
        if (obj && state.layers.some(layer => layer.obj === obj)) state.active = obj.layerId;
    }

    push(wheelAxis) {
        const state = capture(this.editor);
        if (same(this.states[this.index], state)) return false;
        // A continuous wheel adjustment on one coordinate is one undo step.
        const now = performance.now();
        const previous = this.lastWheel;
        const merge = wheelAxis && previous?.axis === wheelAxis &&
            previous.obj === this.editor.selected && now - previous.time < 350;
        this.lastWheel = wheelAxis ? { obj: this.editor.selected, axis: wheelAxis, time: now } : null;
        if (merge && same(this.states[this.index - 1], state)) {
            this.states.pop();
            this.lastWheel = null;
        } else {
            this.states.splice(merge ? this.index : this.index + 1, Infinity, state);
        }
        if (this.states.length > 41) this.states.shift();
        this.index = this.states.length - 1;
        return true;
    }

    get canUndo() { return this.index > 0; }
    get canRedo() { return this.index < this.states.length - 1; }

    move(delta) {
        this.lastWheel = null;
        const editor = this.editor;
        if (editor.paint.movePath(delta)) return;
        editor.finishText();
        const target = this.states[this.index + delta];
        if (!target) return;
        this.index += delta;
        editor.replaceScene(target, true);
        editor.scheduleExport();
    }
}

export function payloadFor(editor) {
    const base = editor.currentCanvasData;
    return {
        ...base,
        background: base?.background ?? null,
        backgroundColor: editor.backgroundColor,
        canvasSize: { width: editor.canvasWidth, height: editor.canvasHeight },
        replacementPolicy: editor.replacementPolicy,
        layers: (base?.layers ?? []).map(layer => {
            const obj = editor.layers.get(Number(layer.id));
            return obj?.type === "image" && !obj.ink
                ? { ...layer, transform: inCanvasSpace(obj, snapshotTransform) }
                : layer;
        }),
    };
}
