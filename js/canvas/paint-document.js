import { fabric } from "../lib/fabric-slim.min.js";
import { inCanvasSpace } from "./history.js";
import { installInkRenderer, surface } from "./ink.js";
import { validSize, clamp } from "./paint-geometry.js";
import { applyTransform, snapshotTransform } from "./transforms.js";

const encoded = new WeakMap();
const finite = n => Number.isFinite(n) && Math.abs(n) < 1e8;
const validBox = b => b && validSize(b.w, b.h) && finite(b.x) && finite(b.y);
const validQuad = q => Array.isArray(q) && q.length === 4 && q.every(p => p && finite(p.x) && finite(p.y));
const textKeys = [
    "fontSize",
    "fontFamily",
    "fontWeight",
    "fontStyle",
    "underline",
    "lineHeight",
    "charSpacing",
    "fill",
    "backgroundColor",
];
const blends = [
    "source-over",
    "multiply",
    "screen",
    "overlay",
    "lighten",
    "darken",
    "hard-light",
    "soft-light",
    "difference",
    "exclusion",
];

// Delta + zigzag varints at 1/16 pixel for ink and 1/64 for lassos. Memoize only immutable
// commands so serializing a new stroke doesn't revisit all earlier points.
export function packPoints(points, precision = 16) {
    let binary = "";
    const last = [0, 0];
    for (let i = 0; i < points.length; i++) {
        const n = Math.round(points[i] * precision);
        const d = n - last[i % 2];
        last[i % 2] = n;
        let v = ((d << 1) ^ (d >> 31)) >>> 0;
        while (v >= 128) {
            binary += String.fromCharCode(128 | (v & 127));
            v >>>= 7;
        }
        binary += String.fromCharCode(v);
    }
    return btoa(binary);
}

export function unpackPoints(data, precision = 16) {
    const binary = atob(data),
        points = [];
    let shift = 0,
        v = 0;
    for (let i = 0; i < binary.length; i++) {
        const b = binary.charCodeAt(i);
        v |= (b & 127) << shift;
        if (b & 128) {
            shift += 7;
            if (shift > 28) throw Error("笔画数据无效");
            continue;
        }
        points.push((points.at(-2) || 0) + ((v >>> 1) ^ -(v & 1)) / precision);
        v = shift = 0;
    }
    if (shift || !points.length || points.length % 2 || !points.every(finite)) throw Error("笔画数据无效");
    return points;
}

function encodeCommand(cmd) {
    if (!encoded.has(cmd)) {
        const copy = { ...cmd };
        if (cmd.points) copy.points = packPoints(cmd.points);
        if (cmd.selection) {
            const shapes = cmd.selection.shapes.map(s => (s.free ? { ...s, points: packPoints(s.points.flat(), 64) } : s));
            copy.selection = { ...cmd.selection, shapes };
        }
        encoded.set(cmd, copy);
    }
    return encoded.get(cmd);
}

function validateCommand(cmd) {
    if (
        !validBox(cmd?.bounds) ||
        !["brush", "erase", "bucket", "fill", "outline", "clear"].includes(cmd.type) ||
        !/^#[0-9a-f]{6}$/i.test(cmd.color) ||
        !Number.isFinite(cmd.alpha) ||
        cmd.alpha < 0 ||
        cmd.alpha > 100 ||
        !(cmd.size > 0 && cmd.size <= 2048) ||
        !(cmd.hardness >= 0 && cmd.hardness <= 100)
    )
        throw Error("绘制参数无效");
    if (cmd.selection) {
        const { shapes, feather } = cmd.selection;
        if (Array.isArray(shapes))
            for (const s of shapes) {
                if (!s?.free || typeof s.points !== "string") continue;
                const p = unpackPoints(s.points, 64);
                s.points = [];
                for (let i = 0; i < p.length; i += 2) s.points.push([p[i], p[i + 1]]);
            }
        if (
            !(feather >= 0 && feather <= 128) ||
            !Array.isArray(shapes) ||
            !shapes.length ||
            !shapes.every(
                s =>
                    Array.isArray(s?.points) &&
                    s.points.length >= 3 &&
                    s.points.every(p => Array.isArray(p) && [2, 6].includes(p.length) && p.every(finite))
            )
        )
            throw Error("选区数据无效");
    }
    if (cmd.type === "outline" && !cmd.selection) throw Error("描边缺少路径");
    if (cmd.type === "bucket") {
        if (typeof cmd.runs !== "string") throw Error("填充数据无效");
        const data = atob(cmd.runs);
        let total = 0,
            factor = 1;
        for (let i = 0; i < data.length; i++) {
            const b = data.charCodeAt(i);
            total += factor * (b & 127);
            factor = b & 128 ? factor * 128 : 1;
            if (factor > 2 ** 28) throw Error("填充数据无效");
        }
        if (factor !== 1 || total !== cmd.bounds.w * cmd.bounds.h) throw Error("填充范围无效");
    }
    if (cmd.type === "brush" || cmd.type === "erase") return { ...cmd, points: unpackPoints(cmd.points) };
    return cmd;
}

export function paintObject(id, ink) {
    const obj = new fabric.Image(surface(1, 1), {
        originX: "center",
        originY: "center",
        objectCaching: false,
        strokeWidth: 0,
        hasControls: false,
        hasBorders: false,
        selectable: false,
        evented: false,
    });
    obj.layerId = id;
    obj.ink = ink;
    installInkRenderer(obj);
    return obj;
}

function inputs(data) {
    if (!data) return [];
    return [data.background, ...(data.layers ?? [])]
        .filter(s => s?.image)
        .map(s => ({
            id: Number(s.id ?? 0),
            content: s.contentId ?? s.image.length + "-" + s.image.slice(-64),
        }));
}

export function matchingInputs(doc, data) {
    const source = inputs(data);
    return (
        doc.inputs.length === source.length &&
        doc.inputs.every((s, i) => s.id === source[i].id && s.content === source[i].content)
    );
}

// No source images or undo stacks are embedded into the workflow.
export function paintDocument(editor, encode = true) {
    const objects = editor.canvas.getObjects();
    if (!objects.some(o => o.ink)) return null;
    const layers = objects.map(obj => {
        const common = {
            id: obj.layerId,
            visible: obj.visible,
            locked: !!obj.locked,
            opacity: obj.opacity,
            blend: obj.globalCompositeOperation,
        };
        if (obj.ink)
            return {
                ...common,
                kind: "paint",
                quad: obj.quad,
                ink: encode ? { ...obj.ink, commands: obj.ink.commands.map(encodeCommand) } : obj.ink,
            };
        const transform = inCanvasSpace(obj, snapshotTransform);
        if (obj.type !== "i-text") return { ...common, kind: "image", transform };
        return {
            ...common,
            kind: "text",
            text: obj.text,
            transform,
            style: Object.fromEntries(textKeys.map(key => [key, obj[key]])),
        };
    });
    return {
        version: 1,
        inputs: inputs(editor.currentCanvasData),
        gallery: editor.backgroundImage?.galleryFile,
        active: editor.selected?.layerId,
        layers,
    };
}

export function readPainting(value) {
    if (!value || value.version !== 1 || !Array.isArray(value.inputs) || !Array.isArray(value.layers)) return null;
    // Node properties can be Vue proxies. Read their JSON representation,
    // the same one ComfyUI actually persists, rather than cloning a proxy.
    const doc = JSON.parse(JSON.stringify(value));
    if (!doc.inputs.every(s => Number.isSafeInteger(s?.id) && typeof s.content === "string")) throw Error("图像来源无效");
    const ids = new Set();
    for (const layer of doc.layers) {
        if (
            !Number.isSafeInteger(layer?.id) ||
            layer.id <= 0 ||
            layer.id > 1e8 ||
            ids.has(layer.id) ||
            !["paint", "image", "text"].includes(layer.kind)
        )
            throw Error("图层数据无效");
        ids.add(layer.id);
        if (layer.kind !== "paint") continue;
        const ink = layer.ink;
        if (
            !validBox(ink?.bounds) ||
            !validQuad(ink.corners) ||
            !validQuad(layer.quad) ||
            !Number.isSafeInteger(ink.number) ||
            ink.number <= 0 ||
            !(ink.owner === null || Number.isSafeInteger(ink.owner)) ||
            !Array.isArray(ink.commands)
        )
            throw Error("绘画层尺寸或位置无效");
        ink.commands = ink.commands.map(validateCommand);
    }
    return doc;
}

function restoreStyle(obj, item) {
    obj.opacity = Number.isFinite(item.opacity) ? clamp(item.opacity, 0, 1) : 1;
    obj.globalCompositeOperation = blends.includes(item.blend) ? item.blend : "source-over";
    obj.visible = item.visible !== false;
    obj.locked = !!item.locked;
    obj.evented = obj.selectable = !obj.ink && !obj.locked && obj.visible;
    return { obj };
}

// Match image slots by id. A newly connected overlay may occupy the old
// numeric id of a text or drawing layer, so renumber local layers first.
export function restorePainting(editor, doc, scene) {
    const images = new Map(scene.layers.map(({ obj }) => [obj.layerId, obj]));
    const ids = new Map();
    let next = Math.max(0, ...images.keys(), ...doc.layers.map(l => l.id)) + 1;
    for (const item of doc.layers) {
        if (item.kind !== "image") ids.set(item.id, images.has(item.id) ? next++ : item.id);
    }
    const textIds = doc.layers.filter(item => item.kind === "text").map(item => ids.get(item.id));
    const present = new Set([...(scene.backgroundImage ? [0] : []), ...images.keys(), ...textIds]);
    const source = inputs(scene.currentCanvasData);
    const same = matchingInputs(doc, scene.currentCanvasData);
    const layers = [];
    for (const item of doc.layers) {
        const id = ids.get(item.id) ?? item.id;
        let obj;
        if (item.kind === "image") {
            obj = images.get(id);
            if (!obj) continue;
            images.delete(id);
            if (same || source.find(s => s.id === id)?.content === doc.inputs.find(s => s.id === id)?.content)
                applyTransform(obj, item.transform);
        } else if (item.kind === "text") {
            const style = {};
            for (const key of textKeys) {
                const v = item.style?.[key];
                if (typeof v === "string" || typeof v === "boolean" || finite(v)) style[key] = v;
            }
            obj = new fabric.IText(String(item.text ?? ""), {
                ...style,
                originX: "center",
                originY: "center",
                hiddenTextareaContainer: editor.container,
            });
            obj.layerId = id;
            applyTransform(obj, item.transform);
        } else {
            const owner = ids.get(item.ink.owner) ?? item.ink.owner;
            const linked = owner !== id && present.has(owner);
            obj = paintObject(id, {
                ...item.ink,
                owner: linked ? owner : null,
                corners: linked ? item.ink.corners : item.quad,
            });
        }
        layers.push(restoreStyle(obj, item));
    }
    // Don't resurrect deliberately removed images on a round trip.
    for (const [id, obj] of images) if (!doc.inputs.some(s => s.id === id)) layers.push({ obj });
    if (same && editor.pendingPainting) {
        scene.canvasWidth = editor.canvasWidth;
        scene.canvasHeight = editor.canvasHeight;
        scene.backgroundColor = editor.backgroundColor;
    }
    scene.layers = layers;
    scene.active = ids.get(doc.active) ?? doc.active ?? scene.active;
    return scene;
}
