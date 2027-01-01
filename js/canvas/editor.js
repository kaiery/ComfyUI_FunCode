import { fabric } from "../lib/fabric-slim.min.js";
import { CanvasPanel } from "./panel.js";
import { CanvasViewport } from "./viewport.js";
import { CanvasHistory, payloadFor } from "./history.js";
import { editCorners, installWarpRenderer } from "./warp.js";
import { applyTransform, stepFor } from "./transforms.js";
import { CanvasPaint } from "./paint.js";
import { matchingInputs, paintDocument, readPainting, restorePainting } from "./paint-document.js";

const dimension = (value, fallback) => Number.isFinite(Number(value)) ? Math.max(16, Math.round(value)) : fallback;
const color = (value, fallback) => /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
const policy = (value, fallback) => ["reset", "preserve_visual_size", "preserve_transform"].includes(value) ? value : fallback;

function decodeImage(url) {
    return new Promise((resolve, reject) => {
        fabric.Image.fromURL(url, (image, error) => {
            if (error || !image?.width || !image?.height) return reject(new Error("无法读取图片"));
            image.set({ originX: "center", originY: "center" });
            resolve(image);
        }, { crossOrigin: "anonymous" });
    });
}

// Re-running an unchanged input must not reconstruct the editor and lose local
// text, stacking order, opacity or visibility. Transforms belong to the editor.
function sameInputs(a, b) {
    const matches = (x, y) => x === y || (x && y && x.id === y.id &&
        (x.contentId && y.contentId ? x.contentId === y.contentId : x.image === y.image));
    return !!a && !!b && matches(a.background, b.background) &&
        a.layers?.length === b.layers?.length && a.layers?.every((layer, i) => matches(layer, b.layers[i]));
}

export class FunCanvas {
    constructor(node, api, queueManager) {
        this.node = node;
        this.api = api;
        this.queueManager = queueManager;
        this.events = new AbortController();
        this.layers = new Map();
        this.nextLayerId = 1;
        this.transformPrecision = 2;
        this.scaleLockEnabled = true;
        this.transformPasteMode = "all";
        this.backgroundImage = null;
        this.currentCanvasData = null;
        // A gallery replacement or an empty scene can still be a deliberate edit
        // to the most recently loaded inputs. Keep their identity across undo.
        this.lastInputs = null;
        this.revision = 0;
        this.hasExportSlot = false;
        const props = node.properties ??= {};
        this.canvasWidth = dimension(props.canvasWidth, 512);
        this.canvasHeight = dimension(props.canvasHeight, 512);
        this.backgroundColor = color(props.canvasBackgroundColor, "#000000");
        this.replacementPolicy = policy(props.overlayReplacementPolicy, "reset");
        this.canvas = new fabric.Canvas(document.createElement("canvas"), {
            width: this.canvasWidth, height: this.canvasHeight, backgroundColor: this.backgroundColor,
            preserveObjectStacking: true, selection: true, enableRetinaScaling: false,
        });
        this.panel = new CanvasPanel(this);
        this.container = this.panel.root;
        this.displayWrapper = this.panel.stage;
        this.controlPanel = this.panel.controls;
        this.textPanel = this.panel.text;
        this.viewport = new CanvasViewport(this);
        this.paint = new CanvasPaint(this);
        this.history = new CanvasHistory(this);
        this.bindEvents();
        this.panel.sync();
    }

    get selected() {
        const obj = this.canvas.getActiveObject();
        return obj?.layerId && this.layers.get(obj.layerId) === obj ? obj : this.paint?.picked ?? null;
    }

    isCanvasEmpty() {
        return !this.backgroundImage && !this.layers.size;
    }

    focus() {
        // ComfyUI's capture-phase history handler defers to focused inputs.
        // Keep canvas focus on the button input so Ctrl+Z never travels both histories.
        this.panel.focusTarget.focus({ preventScroll: true });
    }

    bindEvents() {
        const { canvas, panel, events: { signal } } = this;
        const select = () => {
            if (this.replacing) return;
            if (canvas.getActiveObject()) this.paint.deselect();
            this.history.rememberSelection(this.selected);
            if (this.warpEditingObject && this.selected !== this.warpEditingObject) this.endWarp();
            if (!panel.menus.menu?.classList.contains("ce-menu-layers")) panel.menus.close();
            this.viewport.watchScale();
            panel.sync();
        };
        for (const name of ["selection:created", "selection:updated", "selection:cleared"]) canvas.on(name, select);
        for (const name of ["object:moving", "object:scaling", "object:rotating", "object:warping"]) {
            canvas.on(name, () => { this.paint.follow(); panel.syncNumbers(); });
        }
        canvas.on("mouse:down", ({ target, e }) => {
            if (e?.button !== 0 || target || this.paint.current) return;
            const p = canvas.getPointer(e);
            const bg = this.backgroundImage;
            this.paint.deselect();
            this.backgroundSelected = !!bg && Math.abs(p.x-bg.left) <= bg.width/2 && Math.abs(p.y-bg.top) <= bg.height/2;
            panel.sync();
        });
        canvas.on("object:modified", ({ target }) => this.commit(target));
        canvas.on("mouse:up", ({ e }) => {
            if (!this.selected?.isEditing && e?.button === 0 && this.displayWrapper.contains(e.target)) this.focus();
        });
        canvas.on("text:changed", ({ target }) => panel.syncTextName(target));
        canvas.on("text:editing:entered", ({ target }) => {
            target.hiddenTextarea.onblur = () => {
                if (target.isEditing && target.hiddenTextarea) target.exitEditing();
            };
        });
        canvas.on("text:editing:exited", () => canvas.requestRenderAll());
        canvas.upperCanvasEl.addEventListener("contextmenu", e => {
            e.preventDefault();
            e.stopPropagation();
            const obj = canvas.findTarget(e, false);
            if (!obj) return;
            this.pick(obj);
            panel.menus.open("context", { left: e.clientX, top: e.clientY, bottom: e.clientY });
        }, { signal });

        // Nodes 2.0 forwards wheel events to the graph in ancestor capture.
        // Intercept only this editor's preview and editable X/Y fields first.
        window.addEventListener("wheel", e => {
            if (!this.container.contains(e.target)) return;
            const delta = e.deltaY || (e.shiftKey && e.deltaX);
            if (!delta) return;
            if (this.paint.wheel(e, delta)) return;
            const stage = this.displayWrapper.contains(e.target);
            const key = e.target.closest?.("[data-field]")?.dataset.field;
            if (!stage && (!(key === "left" || key === "top") || !this.selected)) return;
            e.preventDefault();
            e.stopPropagation();
            panel.menus.close();
            if (stage) {
                this.viewport.wheel(e, delta);
                return;
            }
            if (e.buttons) return;
            this.focus(); // Commit any input draft first.
            const obj = this.selected;
            if (!obj) return;
            obj.set(key, Number((obj[key] - Math.sign(delta) * stepFor(key, e)).toFixed(6)));
            this.commit(obj, key);
        }, { capture: true, passive: false, signal });

        // Scope shortcuts to this editor's focused descendant, including in the
        // expanded window. A selection alone never owns a document shortcut.
        window.addEventListener("keydown", e => {
            if (!(e.target instanceof HTMLElement) || e.isComposing) return;
            // Native middle-button panning in Nodes 2.0 returns focus to the
            // graph. Space-drag should still pan the preview under the cursor.
            if (e.code === "Space" && this.viewport.manual && this.displayWrapper.matches(":hover") &&
                (e.target === document.body || e.target === this.node.graph?.list_of_graphcanvas?.[0]?.canvas)) {
                this.focus();
                this.viewport.hand(true);
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            if (!this.container.contains(e.target)) return;
            if (e.target === this.selected?.hiddenTextarea && e.key === "Escape") {
                this.finishText();
                this.focus();
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            if (e.target !== panel.focusTarget && (e.target.matches("input,select,textarea") || e.target.isContentEditable)) return;
            const key = e.key.toLowerCase();
            if (e.target !== panel.focusTarget && (key === "control" || key === "meta")) {
                this.focus();
                return;
            }
            if (this.paint.key(e, key)) {
                // The drawing gesture or path consumed the key.
            } else if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
                this.history.move(key === "y" || e.shiftKey ? 1 : -1);
            } else if (key === "delete" || key === "backspace") {
                if (!e.repeat) this.removeSelection();
            } else if (key === "escape" && this.warpEditingObject) {
                this.toggleWarp();
            } else if (key === "escape" && this.viewport.expanded) {
                this.viewport.toggle();
            } else if (e.code === "Space" && e.target === panel.focusTarget) {
                this.viewport.hand(true);
            } else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        }, { capture: true, signal });
        this.container.addEventListener("keydown", e => {
            if (e.target.matches("input,select,textarea")) e.stopPropagation();
        }, { signal });
        document.addEventListener("pointerdown", e => {
            if (this.container.contains(document.activeElement) && !this.container.contains(e.target)) {
                document.activeElement.blur();
            }
        }, { capture: true, signal });
    }

    pick(obj) {
        this.focus();
        if (obj !== this.paint.current) this.paint.deselect();
        if (obj && !obj.ink && !obj.isBackground) this.canvas.setActiveObject(obj);
        else {
            this.canvas.discardActiveObject();
            this.backgroundSelected = !!obj?.isBackground;
            this.paint.picked = obj?.ink ? obj : null;
            this.history.rememberSelection(this.selected);
            this.panel.sync();
        }
        this.canvas.requestRenderAll();
    }

    preview(obj) {
        obj.setCoords();
        this.paint.follow();
        this.canvas.requestRenderAll();
        this.panel.syncNumbers();
    }

    commit(obj, wheelAxis) {
        if (this.replacing || this.disposed) return;
        obj?.setCoords();
        this.paint.follow(true);
        this.viewport.handles(true);
        this.canvas.requestRenderAll();
        this.syncMetadata();
        if (this.history.push(wheelAxis)) this.scheduleExport();
        this.panel.sync();
    }

    syncMetadata() {
        Object.assign(this.node.properties, {
            canvasWidth: this.canvasWidth, canvasHeight: this.canvasHeight,
            canvasBackgroundColor: this.backgroundColor, overlayReplacementPolicy: this.replacementPolicy,
        });
        if (!this.pendingPainting) {
            const doc = paintDocument(this);
            if (doc) this.node.properties.canvasPainting = doc;
            else delete this.node.properties.canvasPainting;
        }
        this.node.setDirtyCanvas(true, true);
    }

    configure(props) {
        this.pendingPainting = null;
        try { this.pendingPainting = readPainting(props.canvasPainting); }
        catch (error) { this.panel.notify(error.message || "无法读取绘画层", true); }
        this.backgroundColor = color(props.canvasBackgroundColor, this.backgroundColor);
        this.replacementPolicy = policy(props.overlayReplacementPolicy, this.replacementPolicy);
        this.canvas.backgroundColor = this.backgroundColor;
        this.setCanvasSize(props.canvasWidth, props.canvasHeight, true);
        if (this.pendingPainting && !this.pendingPainting.inputs.length && !this.pendingPainting.gallery) {
            this.restoreLocalScene(null);
        }
        this.canvas.requestRenderAll();
        this.history.reset();
        this.panel.sync();
    }

    resize(width, height, keepView = false) {
        const sameSize = width === this.canvasWidth && height === this.canvasHeight;
        this.canvasWidth = width;
        this.canvasHeight = height;
        if (!sameSize) this.canvas.setDimensions({ width, height });
        if (this.backgroundImage) {
            this.backgroundImage.set({ left: width / 2, top: height / 2 });
            this.backgroundImage.setCoords();
        }
        if (!keepView || !sameSize) this.viewport.fit(true);
    }

    setCanvasSize(w, h, skipExport = false) {
        w = dimension(w, this.canvasWidth);
        h = dimension(h, this.canvasHeight);
        if (w === this.canvasWidth && h === this.canvasHeight) return;
        this.finishText();
        if (this.canvas.getActiveObject()?.type === "activeSelection") this.canvas.discardActiveObject();
        for (const obj of this.layers.values()) {
            if (obj.ink) {
                if (obj.ink.owner === null) {
                    const dx = obj.left * (w / this.canvasWidth - 1);
                    const dy = obj.top * (h / this.canvasHeight - 1);
                    obj.ink = { ...obj.ink, corners: obj.quad.map(p => ({ x:p.x+dx, y:p.y+dy })) };
                }
                continue;
            }
            obj.left *= w / this.canvasWidth;
            obj.top *= h / this.canvasHeight;
            obj.setCoords();
        }
        this.resize(w, h);
        if (!skipExport) this.commit();
    }

    addTextLayer() {
        this.finishText();
        const text = new fabric.IText("文字", {
            left: this.canvasWidth / 2, top: this.canvasHeight / 2, originX: "center", originY: "center",
            fontSize: 72, fontFamily: "Arial", fill: "#ffffff", backgroundColor: "", lineHeight: 1.2,
            hiddenTextareaContainer: this.container,
        });
        text.layerId = this.nextLayerId++;
        this.layers.set(text.layerId, text);
        this.canvas.add(text);
        this.pick(text);
        this.commit(text);
        this.editText(text);
    }

    editText(obj) {
        if (obj.type !== "i-text" || obj.locked || !obj.visible) return;
        obj.enterEditing();
        obj.selectAll();
        this.canvas.requestRenderAll();
    }

    finishText() {
        const obj = this.selected;
        if (obj?.isEditing) obj.exitEditing();
    }

    setTextStyle(key, value, preview = false) {
        const obj = this.selected;
        if (obj?.type !== "i-text") return;
        obj.set(key, value);
        obj.dirty = true;
        if (preview) this.preview(obj);
        else this.commit(obj);
    }

    toggleLayer(obj, key) {
        if (this.canvas.getActiveObjects().includes(obj) || this.selected === obj) this.pick(null);
        obj[key] = !obj[key];
        obj.selectable = obj.evented = !obj.ink && !obj.locked && obj.visible;
        this.commit(obj);
    }

    removeSelection() {
        const objects = this.paint.picked ? [this.paint.picked] : this.canvas.getActiveObjects();
        if (!objects.length) return;
        this.paint.deselect();
        for (const obj of objects) this.paint.unlinkChildren(obj);
        this.canvas.discardActiveObject();
        for (const obj of objects) {
            this.layers.delete(obj.layerId);
            this.canvas.remove(obj);
        }
        this.commit();
    }

    arrange(method) {
        const obj = this.selected;
        if (!obj) return;
        obj[method]();
        this.commit(obj);
    }

    center(axis) {
        const obj = this.selected;
        if (!obj) return;
        if (axis !== "y") obj.left = this.canvasWidth / 2;
        if (axis !== "x") obj.top = this.canvasHeight / 2;
        this.commit(obj);
    }

    flip(key) {
        const obj = this.selected;
        if (!obj) return;
        obj.set(key, !obj[key]);
        this.commit(obj);
    }

    endWarp() {
        if (!this.warpEditingObject) return;
        editCorners(this.warpEditingObject, false);
        this.warpEditingObject = null;
    }

    toggleWarp() {
        const obj = this.selected;
        if (obj?.type !== "image") return;
        if (this.warpEditingObject) this.endWarp();
        else {
            editCorners(obj, true);
            this.warpEditingObject = obj;
        }
        this.viewport.handles(true);
        this.panel.sync();
        this.focus();
    }

    resetTransform(mode) {
        const obj = this.selected;
        if (!obj) return;
        if (mode === "all" || mode === "position") obj.set({ left: this.canvasWidth / 2, top: this.canvasHeight / 2 });
        if (mode === "all" || mode === "size") obj.set({ scaleX: 1, scaleY: 1 });
        if (mode === "all" || mode === "rotation") obj.set({ angle: 0, flipX: false, flipY: false });
        if (mode === "all" || mode === "warp") {
            delete obj.warpCorners;
            obj.dirty = true;
        }
        this.commit(obj);
    }

    paste(payload) {
        const obj = this.selected;
        if (!obj || !payload) return;
        applyTransform(obj, payload, this.transformPasteMode);
        this.commit(obj);
    }

    // Decode a replacement completely before touching the visible canvas. A bad
    // gallery file must never turn the last good image into a blank export.
    replaceScene(scene, keepView = false) {
        const drawing = keepView && this.paint.current;
        this.paint.deselect();
        this.pendingPainting = null;
        this.replacing = true;
        try {
            this.panel.menus.close();
            this.endWarp();
            this.canvas.clear();
            this.layers.clear();
            this.currentCanvasData = scene.currentCanvasData;
            this.canvas.backgroundColor = this.backgroundColor = scene.backgroundColor;
            this.canvas.backgroundImage = this.backgroundImage = scene.backgroundImage;
            if (this.backgroundImage) {
                this.backgroundImage.isBackground = true;
                this.backgroundImage.selectable = this.backgroundImage.evented = false;
            }
            this.resize(scene.canvasWidth, scene.canvasHeight, keepView);
            this.nextLayerId = 1;
            for (const { obj, props, ink } of scene.layers) {
                if (ink) obj.ink = ink;
                if (props) obj.set(structuredClone(props));
                obj.dirty = true;
                this.layers.set(obj.layerId, obj);
                this.nextLayerId = Math.max(this.nextLayerId, obj.layerId + 1);
                this.canvas.add(obj);
                obj.setCoords();
            }
            this.paint.follow(true);
            const active = this.layers.get(scene.active);
            if (active?.selectable) this.canvas.setActiveObject(active);
            else if (active?.ink && !active.locked && active.visible) this.paint.picked = active;
        } finally {
            this.replacing = false;
        }
        this.syncMetadata();
        this.viewport.watchScale();
        this.canvas.requestRenderAll();
        this.panel.sync();
        if (drawing && drawing === this.paint.picked) this.paint.begin(drawing,true);
    }

    resetCanvas() {
        this.replaceScene({
            canvasWidth: this.canvasWidth, canvasHeight: this.canvasHeight,
            backgroundColor: this.backgroundColor, backgroundImage: null, currentCanvasData: null, layers: [],
        });
        this.commit();
    }

    async importImage(url, galleryFile) {
        const revision = ++this.revision;
        try {
            const image = await decodeImage(url);
            if (revision !== this.revision || this.disposed) return;
            image.galleryFile = galleryFile;
            this.replaceScene({
                canvasWidth: image.width, canvasHeight: image.height, backgroundImage: image,
                backgroundColor: this.backgroundColor, currentCanvasData: null, layers: [],
            });
            this.commit();
            this.panel.notify("已替换画布");
        } catch {
            this.panel.notify("读取图片失败，未替换画布", true);
        }
    }

    async applyCanvasData(data, forceReset = false) {
        if (!data || (!forceReset && sameInputs(data, this.lastInputs))) return;
        const revision = ++this.revision;
        const background = data.background;
        const source = (data.layers ?? []).filter(layer => layer?.image);
        const [image, ...images] = await Promise.all([
            background?.image ? decodeImage(background.image) : null,
            ...source.map(layer => decodeImage(layer.image)),
        ]);
        if (this.disposed || this.revision !== revision) return;
        const w = dimension(data.canvasSize?.width ?? background?.size?.width ?? image?.width, this.canvasWidth);
        const h = dimension(data.canvasSize?.height ?? background?.size?.height ?? image?.height, this.canvasHeight);
        const layers = images.map((obj, i) => {
            obj.layerId = Number(source[i].id) || i + 1;
            installWarpRenderer(obj);
            obj.set({ left: w / 2, top: h / 2 });
            if (source[i].transform) applyTransform(obj, source[i].transform);
            return { obj };
        });
        this.replacementPolicy = policy(data.replacementPolicy, this.replacementPolicy);
        const scene = {
            canvasWidth: w, canvasHeight: h, backgroundImage: image,
            backgroundColor: color(data.backgroundColor, this.backgroundColor),
            currentCanvasData: data, layers, active: layers.at(-1)?.obj.layerId,
        };
        const doc = this.pendingPainting ?? paintDocument(this, false);
        if (doc) restorePainting(this,doc,scene);
        this.replaceScene(scene);
        if (doc && doc.inputs.length && !matchingInputs(doc,data)) this.inputChanged = true;
        this.lastInputs = data;
        this.history.reset();
        this.panel.sync();
    }

    restoreLocalScene(backgroundImage) {
        this.replaceScene(restorePainting(this,this.pendingPainting,{
            canvasWidth: this.canvasWidth, canvasHeight: this.canvasHeight, backgroundImage,
            backgroundColor: this.backgroundColor, layers: [], currentCanvasData: null,
        }));
        this.history.reset();
        this.panel.sync();
    }

    async fetchAndApplyLatestData() {
        const revision = this.revision;
        try {
            const gallery = this.pendingPainting?.gallery;
            if (typeof gallery === "string" && /^FunCodeCanvas\/[^\\/]+\.(png|jpg|jpeg|webp|bmp|tiff?|gif)$/i.test(gallery)) {
                const query = new URLSearchParams({ filename: gallery.split("/")[1], type: "input", subfolder: "FunCodeCanvas" });
                const image = await decodeImage(this.api.apiURL("/view?" + query));
                if (this.disposed || revision !== this.revision || !this.pendingPainting) return;
                image.galleryFile = gallery;
                this.restoreLocalScene(image);
            }
            const res = await this.api.fetchApi("/funcode/canvas_payload?node_id=" + encodeURIComponent(this.node.id));
            if (!res.ok) return;
            const { payload } = await res.json();
            if (this.disposed || this.hasExportSlot || !payload) return;
            this.hasExportSlot = true;
            if (this.pendingPainting && !matchingInputs(this.pendingPainting,payload)) return;
            if (revision === this.revision && this.isCanvasEmpty()) await this.applyCanvasData(payload);
        } catch {
            this.panel.notify("无法恢复上次画布，可重新载入上游", true);
        }
    }

    async load() {
        if (this.panel.buttons.load.disabled) return;
        this.panel.buttons.load.disabled = true;
        this.panel.buttons.load.textContent = "…";
        this.panel.notify("正在载入…");
        this.loadTimer = setTimeout(() => this.loadDone("尚未收到画布数据，请检查队列"), 60000);
        try {
            // The backend merges replacement policy and transforms from its
            // previous slot before sending the new images to the browser.
            if (this.exportTimer) {
                clearTimeout(this.exportTimer);
                this.exportTimer = null;
                await this.exportToServer();
            } else if (this.exportTask) {
                await this.exportTask.catch(() => {});
            }
            if (this.disposed) return;
            await this.queueManager.queueOutputNodes([this.node.id]);
        } catch {
            this.loadDone("载入失败，请检查队列");
        }
    }

    loadDone(error) {
        const button = this.panel.buttons.load;
        if (error || this.inputChanged || button.disabled) this.panel.notify(error ||
            (this.inputChanged ? "上游图像已更换，绘画层已保留，请核对位置" : "已载入"), !!error);
        this.inputChanged = false;
        button.disabled = false;
        button.textContent = "载入";
        clearTimeout(this.loadTimer);
        this.loadTimer = null;
    }

    confirmedRevision() {
        const accepted = this.lastExport;
        if (this.loadTimer || this.pendingPainting || this.selected?.isEditing || this.canvas._currentTransform) return "";
        return accepted?.edit === this.revision ? accepted.receipt : "";
    }

    watchExecution() {
        // The small notification can be lost on reconnect. Also check once
        // after queueing / reaching this node, scoped to the submitting client.
        clearTimeout(this.requestTimer);
        this.requestTimer = setTimeout(() => this.fetchRequest(), 1000);
    }

    async fetchRequest(ticket, retry = true) {
        if (this.disposed || (ticket && ticket === this.lastRequestId)) return;
        const query = new URLSearchParams({ node_id: this.node.id });
        if (ticket) query.set("request_id", ticket);
        else if (this.api.clientId) query.set("client_id", this.api.clientId);
        else return;
        try {
            const res = await this.api.fetchApi("/funcode/canvas_request?" + query, { cache: "no-store" });
            if (res.status === 404) return; // backend predating request ids
            if (!res.ok) throw new Error("无法获取画布合成请求");
            const job = await res.json();
            if (job.pending) await this.execute(job.canvas_data, job.request_id);
        } catch (error) {
            if (this.disposed) return;
            if (retry) {
                clearTimeout(this.requestTimer);
                this.requestTimer = setTimeout(() => this.fetchRequest(ticket, false), 1300);
            } else if (ticket || this.loadTimer) {
                await this.failRequest(ticket, error.message || "获取画布请求失败，请检查 ComfyUI 连接");
            }
        }
    }

    async execute(data, requestId) {
        if (this.disposed || (requestId && requestId === this.lastRequestId)) return;
        this.lastRequestId = requestId;
        clearTimeout(this.requestTimer);
        this.hasExportSlot = true;
        clearTimeout(this.exportTimer);
        this.exportTimer = null;
        ++this.revision;
        try {
            const reload = this.loadTimer && (!this.currentCanvasData || this.isCanvasEmpty());
            await this.applyCanvasData(data, reload);
            if (this.disposed) throw new Error("画布已关闭，请打开原工作流后重试");
            if (this.pendingPainting || (data && data !== this.lastInputs && !sameInputs(data, this.lastInputs))) {
                throw new Error("原图尚未载入完成，请重新载入");
            }
            // An execution is waiting on a fresh PNG, never the debounce timer.
            await this.exportToServer(requestId);
            this.loadDone();
        } catch (error) {
            await this.failRequest(requestId, error.message || "画布同步失败");
        }
    }

    async failRequest(requestId, message) {
        if (!this.disposed) this.loadDone(message);
        if (!requestId) return;
        // Release the waiting backend immediately even when rendering failed
        // before the browser could generate a PNG.
        await this.api.fetchApi("/funcode/canvas_export", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ node_id: String(this.node.id), request_id: requestId, error: message.slice(0, 240) }),
        }).catch(() => {});
    }

    scheduleExport() {
        ++this.revision;
        if (!this.hasExportSlot || this.disposed) return;
        clearTimeout(this.exportTimer);
        this.exportTimer = setTimeout(() => {
            this.exportTimer = null;
            this.exportToServer().catch(error => this.panel.notify(error.message, true));
        }, 160);
    }

    async send(path, fields) {
        // Fabric 4 exports through renderCanvas on a temporary surface, which
        // cancels the pending screen frame. Paint it before exporting the PNG.
        if (this.canvas.isRendering) this.canvas.renderAll();
        const image_b64 = this.paint.exportPNG();
        if (!image_b64.startsWith("data:image/png")) throw new Error("PNG 导出失败，请检查画布尺寸");
        const response = await this.api.fetchApi("/funcode/canvas_" + path, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...fields, image_b64 }),
        });
        if (response.status === 413) throw new Error("画布数据超过 ComfyUI 的上传大小限制，请检查画布尺寸");
        if (!response.ok) throw new Error("画布同步失败，请检查 ComfyUI 连接（HTTP " + response.status + "）");
        return response;
    }

    async exportToServer(requestId) {
        if (!this.hasExportSlot || this.disposed) return;
        const send = async () => {
            if (this.disposed) {
                if (requestId) throw new Error("画布已关闭，请打开原工作流后重试");
                return;
            }
            const edit = this.revision;
            const response = await this.send("export", {
                node_id: String(this.node.id), payload: payloadFor(this), request_id: requestId,
            });
            const { revision } = await response.json();
            if (revision && edit === this.revision) this.lastExport = { edit, receipt: revision };
        };
        // Serialize writes so a slow older request cannot overwrite a later edit.
        this.exportTask = (this.exportTask ?? Promise.resolve()).then(send, send);
        return this.exportTask;
    }

    async saveCanvas() {
        const button = this.panel.buttons.save;
        if (button.disabled) return;
        if (this.pendingPainting) return this.panel.notify("请先载入原图，恢复绘画层后再保存");
        button.disabled = true;
        try {
            const response = await this.send("save", { filename: "canvas_" + Date.now() + ".png" });
            const { path } = await response.json();
            if (this.disposed) return;
            this.panel.notify("已保存到 input/FunCodeCanvas", false, {
                label: "查看图库", title: "input/" + path, run: () => this.panel.menus.gallery(path),
            });
        } catch {
            this.panel.notify("保存失败，请检查连接和画布尺寸", true);
        } finally {
            button.disabled = false;
        }
    }

    dispose() {
        this.disposed = true;
        this.paint.dispose();
        this.events.abort();
        clearTimeout(this.requestTimer);
        clearTimeout(this.loadTimer);
        clearTimeout(this.exportTimer);
        this.finishText();
        this.panel.dispose();
        this.viewport.dispose();
        this.canvas.dispose();
        this.container.remove();
    }
}
