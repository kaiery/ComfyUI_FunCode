import { centerRect, clamp, positionInk, rect, relativeQuad, resizeInk, validSize } from "./paint-geometry.js";
import { paintObject } from "./paint-document.js";
import { PathEditor, pathTools } from "./paint-paths.js";
import { previewPath, rasterize } from "./ink.js";
import { PaintSurface } from "./paint-surface.js";
import { PaintPanel } from "./paint-panel.js";

export class CanvasPaint {
    constructor(editor) {
        this.ed = editor;
        this.current = this.picked = null;
        this.paths = new PathEditor();
        this.pathUndo = [];
        this.pathRedo = [];
        this.settings = {
            color: "#ffffff",
            size: 32,
            alpha: 100,
            hardness: 100,
            outline: 10,
            align: "outside",
            feather: 0,
            tolerance: 32,
            continuous: true,
            smooth: true,
            source: "owner",
        };
        this.sizes = { erase: 36, linked: 10, full: 64 };
        this.tool = "brush";
        this.pathTool = "pen";
        this.surface = new PaintSurface(this);
        this.panel = new PaintPanel(this);
    }

    owner(obj) {
        const id = obj?.ink?.owner;
        return id === 0 ? this.ed.backgroundImage : this.ed.layers.get(id);
    }

    get target() {
        const obj = this.ed.selected;
        return obj?.ink ? this.owner(obj) : (obj ?? this.ed.backgroundImage);
    }

    follow(render = false) {
        for (const obj of this.ed.layers.values()) {
            if (!obj.ink) continue;
            positionInk(obj, this.owner(obj));
            if (render) rasterize(obj, this.surface.zoom());
        }
    }

    create(owner, w, h) {
        const ed = this.ed;
        if (owner?.ink || !validSize(w, h)) return;
        ed.finishText();
        ed.endWarp();
        ed.pick(null);
        const ownerId = owner ? (owner.layerId ?? 0) : null;
        const number = Math.max(0, ...[...ed.layers.values()].map(o => o.ink?.number ?? 0)) + 1;
        const obj = paintObject(ed.nextLayerId++, {
            owner: ownerId,
            number,
            bounds: { x: 0, y: 0, w, h },
            commands: [],
            corners: owner ? centerRect(w, h) : rect((ed.canvasWidth - w) / 2, (ed.canvasHeight - h) / 2, w, h),
        });
        ed.layers.set(obj.layerId, obj);
        ed.canvas.add(obj);
        if (owner) ed.canvas.moveTo(obj, ed.canvas.getObjects().indexOf(owner) + 1);
        this.follow(true);
        ed.pick(obj);
        ed.commit(obj);
        this.begin(obj);
    }

    resize(obj, w, h, anchor) {
        if (!validSize(w, h) || (w === obj.width && h === obj.height)) return;
        obj.ink = resizeInk(obj.ink, w, h, anchor);
        this.ed.commit(obj);
    }

    link(obj, owner) {
        if (owner?.ink || !obj?.ink) return;
        const corners = relativeQuad(obj.quad, owner);
        if (!corners) return this.ed.panel.notify("跟随图层的四角已重叠，请先调整四角", true);
        obj.ink = { ...obj.ink, owner: owner ? (owner.layerId ?? 0) : null, corners };
        if (this.current) this.settings.source = owner ? "owner" : "self";
        this.ed.commit(obj);
    }

    unlinkChildren(parent) {
        for (const obj of this.ed.layers.values()) {
            if (obj.ink?.owner === parent.layerId) obj.ink = { ...obj.ink, owner: null, corners: obj.quad };
        }
    }

    begin(obj, resume = false) {
        if (!obj?.ink || obj.locked || !obj.visible) return;
        if (obj !== this.picked) this.ed.pick(obj);
        this.current = obj;
        this.ed.viewport.watchScale();
        this.paths.reset();
        this.editIndex = null;
        this.lastPoint = null;
        if (!resume) {
            this.settings.source = this.owner(obj) ? "owner" : "self";
            this.setTool("brush");
        }
        this.surface.active(true);
        this.ed.panel.sync();
        this.ed.focus();
    }

    deselect() {
        if (this.current) this.stop(false);
        this.ed.backgroundSelected = false;
        this.picked = null;
    }

    stop(sync = true) {
        if (sync && this.editingPath && this.paths.shapes.length) {
            const hint = this.paths.open ? "路径还没闭合" : "选区还没填充或描边";
            this.ed.panel.notify(hint + "，按 Esc 可取消选区");
            this.ed.focus();
            return;
        }
        this.surface.active(false);
        if (this.editIndex != null) previewPath(this.current, null);
        this.current = null;
        this.ed.viewport.watchScale();
        this.pathUndo.length = this.pathRedo.length = 0;
        this.paths.reset();
        this.editIndex = null;
        if (sync) {
            this.ed.panel.sync();
            this.ed.focus();
        }
    }

    get editingPath() {
        return !!pathTools[this.tool];
    }
    get sizeKey() {
        return this.tool === "erase" ? "erase" : this.current?.ink.owner ? "linked" : "full";
    }

    setTool(tool) {
        if (!this.current) return;
        if (this.paths.open && this.tool !== tool) {
            if (!this.paths.close()) this.paths.removeShape();
        }
        if (this.editIndex !== null && !pathTools[tool]) this.cancelPath();
        this.tool = tool;
        if (this.editingPath) this.pathTool = tool;
        this.settings.size = this.sizes[this.sizeKey];
        this.refresh();
    }

    refresh() {
        this.panel.sync();
        this.surface.draw();
    }

    // Unconfirmed path work is local to this gesture. Ctrl+Z can refine
    // an anchor without accidentally removing the underlying drawing layer.
    recordPath(before) {
        this.pathUndo.push(before);
        if (this.pathUndo.length > 40) this.pathUndo.shift();
        this.pathRedo.length = 0;
    }

    changePath(action) {
        this.recordPath(structuredClone(this.paths));
        action(this.paths);
        this.refresh();
    }

    movePath(delta) {
        if (!this.current || !this.editingPath) return false;
        const from = delta < 0 ? this.pathUndo : this.pathRedo;
        if (!from.length) return false;
        const to = delta < 0 ? this.pathRedo : this.pathUndo;
        to.push(structuredClone(this.paths));
        Object.assign(this.paths, from.pop());
        this.refresh();
        return true;
    }

    change(key, value) {
        this.settings[key] = value;
        if (key === "size") this.sizes[this.sizeKey] = value;
        this.refresh();
    }

    command(type) {
        const { size, outline, color, alpha, hardness, feather, align, smooth } = this.settings;
        return {
            type,
            bounds: this.current.ink.bounds,
            color,
            size: type === "outline" ? outline : size,
            alpha: type === "clear" ? 100 : alpha,
            hardness,
            align,
            smooth,
            selection: this.paths.selection(feather),
        };
    }

    apply(cmd) {
        const obj = this.current;
        if (!obj) return;
        const commands = [...obj.ink.commands];
        if (this.editIndex !== null) commands[this.editIndex] = cmd;
        else commands.push(cmd);
        obj.ink = { ...obj.ink, commands };
        if (this.editingPath) this.cancelPath();
        this.ed.commit(obj);
    }

    cancelPath() {
        if (this.editIndex != null) previewPath(this.current, null);
        this.pathUndo.length = this.pathRedo.length = 0;
        this.paths.reset();
        this.editIndex = null;
        this.refresh();
    }

    pathAction(type) {
        if (!this.paths.ready) return this.ed.panel.notify("请先闭合选区");
        this.apply(this.command(type));
        this.ed.focus();
    }

    editLastPath() {
        const commands = this.current.ink.commands;
        const index = commands.findLastIndex(c => c.selection && ["fill", "outline", "clear"].includes(c.type));
        if (index < 0) return;
        this.pathUndo.length = this.pathRedo.length = 0;
        this.editIndex = index;
        previewPath(this.current, index);
        const cmd = commands[index];
        this.paths.reset(cmd.selection);
        Object.assign(this.settings, {
            color: cmd.color,
            alpha: cmd.alpha,
            feather: cmd.selection.feather,
            align: cmd.align,
            outline: cmd.type === "outline" ? cmd.size : this.settings.outline,
        });
        this.setTool("pen");
        this.ed.panel.notify("调整后点填充或描边替换原路径，Esc 取消");
        this.ed.focus();
    }

    clear() {
        const obj = this.picked;
        if (!obj?.ink.commands.length) return;
        this.cancelPath();
        this.lastPoint = null;
        obj.ink = { ...obj.ink, commands: [] };
        this.ed.commit(obj);
        this.ed.panel.notify("已清空本层，可撤销");
    }

    wheel(e, delta) {
        const input = e.target.closest?.("[data-meter]")?.querySelector("input[type=number]");
        if (!input || !this.current) return false;
        e.preventDefault();
        e.stopPropagation();
        this.ed.focus();
        const k = input.dataset.setting;
        this.change(k, clamp(this.settings[k] - Math.sign(delta) * (e.shiftKey ? 10 : 1), +input.min, +input.max));
        return true;
    }

    key(e, key) {
        if (!this.picked) return false;
        if (this.surface.drag) {
            if (key === "escape") this.surface.end(true);
            return true;
        }
        if (e.ctrlKey || e.metaKey) {
            if (key === "d" && this.current) {
                this.cancelPath();
                return true;
            }
            return false;
        }
        if (e.altKey) return false;
        const tool = { b: "brush", e: "erase", l: "polygon", p: "pen", g: "bucket", i: "picker", m: "rect" }[key];
        if (tool) {
            if (!this.current) this.begin(this.picked);
            this.setTool(tool);
        } else if (!this.current) return false;
        else if (key === "escape") {
            if (this.paths.shapes.length) this.cancelPath();
            else this.stop();
        } else if (key === "delete" || key === "backspace") {
            if (this.editingPath && this.paths.shapes.length) this.changePath(path => path.removePoint());
            else if (this.paths.ready) this.pathAction("clear");
        } else if (key === "enter" && this.paths.open) {
            this.changePath(path => path.close());
        } else if (key === "[" || key === "]") {
            const n = this.editingPath ? "outline" : "size";
            const size = this.settings[n];
            const step = size < 16 ? 1 : size < 48 ? 2 : size < 128 ? 8 : 16;
            this.change(n, clamp(size + (key === "]" ? step : -step), 1, n === "outline" ? 256 : 1024));
        } else return false;
        return true;
    }

    exportPNG() {
        const canvas = this.ed.canvas;
        canvas.exportingInk = true;
        try {
            return canvas.toDataURL({ format: "png" });
        } finally {
            canvas.exportingInk = false;
        }
    }

    dispose() {
        this.surface.dispose();
    }
}
