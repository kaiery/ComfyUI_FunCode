import { SelectionOverlay, sizeControls } from "./controls.js";
import { dragLimit, gripBehindFit } from "./drag.js";

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// The viewport only changes CSS on the wrapper. Fabric renders and exports in
// document pixels, including while the same editor is mounted in the dialog.
export class CanvasViewport {
    constructor(editor) {
        this.editor = editor;
        const { stage, root } = editor.panel;
        this.stage = stage;
        this.bitmap = root.querySelector(".ce-bitmap");
        this.bitmap.append(editor.canvas.wrapperEl);
        this.selection = new SelectionOverlay(editor, this.bitmap);
        this.coords = root.querySelector(".ce-coords");
        this.zoom = root.querySelector(".ce-view output");
        this.resize = new ResizeObserver(() => this.layout());
        this.resize.observe(stage);
        this.transforms = new MutationObserver(() => this.handles());
        this.scale = 1;
        this.x = this.y = 0;

        editor.canvas.on("before:transform", ({ transform }) => {
            if (transform.action === "drag") this.constrainDrag(transform);
        });
        this.inlineFit = editor.panel.buttons.inlineFit;
        editor.canvas.on("after:render", () => this.placeFit());
        stage.addEventListener("pointerdown", ev => {
            if (ev.target.closest("button")) return;
            const middle = ev.button === 1;
            if (middle || (this.space && ev.button === 0)) {
                // Nodes 2.0 normally takes the middle button before it reaches
                // a DOM widget. In Classic route it to the same graph view here.
                const graph = middle && !this.expanded && editor.node.graph?.list_of_graphcanvas?.[0];
                if (middle && !this.expanded && !graph?.ds?.mouseDrag) return;
                ev.preventDefault();
                ev.stopPropagation();
                stage.setPointerCapture(ev.pointerId);
                if (graph) graph.ds.stopAnimation?.();
                this.pan = { id: ev.pointerId, graph, clientX: ev.clientX, clientY: ev.clientY };
                stage.classList.add("ce-panning");
            } else if (ev.target === stage && ev.button === 0) {
                editor.pick(null);
            }
        }, true);
        // Keep focus through both clicks and drags. Browsers may synthesize a
        // middle-button mousedown that would start auto-scroll.
        stage.addEventListener("mousedown", ev => {
            if (ev.button === 1) ev.preventDefault();
            if (ev.button !== 0 || ev.target.closest("button")) return;
            ev.preventDefault();
            if (!editor.selected?.isEditing) editor.focus();
        }, true);
        stage.addEventListener("pointermove", ev => {
            const pan = this.pan;
            if (pan?.id === ev.pointerId) {
                const dx = ev.clientX - pan.clientX, dy = ev.clientY - pan.clientY;
                pan.clientX = ev.clientX;
                pan.clientY = ev.clientY;
                if (pan.graph) {
                    pan.graph.ds.mouseDrag(dx, dy);
                    pan.graph.setDirty(true, true);
                } else {
                    const scale = this.hostScale();
                    this.x += dx / scale;
                    this.y += dy / scale;
                    this.position();
                }
            }
            if (!this.expanded) return;
            const r = this.bitmap.getBoundingClientRect();
            const x = Math.floor((ev.clientX - r.left) / this.scale);
            const y = Math.floor((ev.clientY - r.top) / this.scale);
            this.coords.textContent = x >= 0 && x < editor.canvasWidth && y >= 0 && y < editor.canvasHeight ?
                "X " + x + "　Y " + y : "";
        });
        stage.addEventListener("pointerleave", () => this.coords.textContent = "");
        const stopPan = ev => {
            if (ev.pointerId != null && ev.pointerId !== this.pan?.id) return;
            const movedPreview = this.pan && !this.pan.graph;
            this.pan = null;
            stage.classList.remove("ce-panning");
            if (movedPreview) this.handles(true);
        };
        stage.addEventListener("lostpointercapture", stopPan);
        stage.addEventListener("pointercancel", stopPan);
        const { signal } = editor.events;
        window.addEventListener("keyup", ev => { if (ev.code === "Space") this.hand(false); }, { capture: true, signal });
        window.addEventListener("blur", ev => { this.hand(false); stopPan(ev); }, { signal });
    }

    visibleCanvas(image, scale) {
        const stage = this.stage.getBoundingClientRect();
        return {
            left: Math.max(0, (stage.left - image.left) / scale),
            top: Math.max(0, (stage.top - image.top) / scale),
            right: Math.min(this.editor.canvasWidth, (stage.right - image.left) / scale),
            bottom: Math.min(this.editor.canvasHeight, (stage.bottom - image.top) / scale),
        };
    }

    constrainDrag(transform) {
        // Work in canvas coordinates but leave a grab area sized in screen
        // pixels, regardless of ComfyUI zoom or the preview's own magnification.
        const image = this.bitmap.getBoundingClientRect();
        const { canvasWidth: width, canvasHeight: height } = this.editor;
        const scale = image.width / width;
        if (!scale || !transform.actionHandler) return;
        const view = this.visibleCanvas(image, scale);
        if (view.left >= view.right || view.top >= view.bottom) return;
        const canvas = { left: 0, top: 0, right: width, bottom: height };
        const limit = dragLimit(transform.target, view, canvas, 32 / scale);
        // Wrap this gesture only. Keep Fabric's own offsets, events and undo.
        const drag = transform.actionHandler;
        transform.actionHandler = (event, state, x, y) => {
            const delta = limit(x - state.ex, y - state.ey);
            return drag(event, state, state.ex + delta.x, state.ey + delta.y);
        };
    }

    hostScale() {
        return this.expanded ? 1 : this.stage.getBoundingClientRect().width / this.stage.clientWidth || 1;
    }

    wheel(ev, delta) {
        if (this.pan || ev.buttons) return;
        if (!this.editor.selected?.isEditing) this.editor.focus();
        const rect = this.stage.getBoundingClientRect(), scale = this.hostScale();
        this.zoomBy(delta < 0 ? 1.15 : 1 / 1.15,
            (ev.clientX - rect.left - rect.width / 2) / scale,
            (ev.clientY - rect.top - rect.height / 2) / scale);
    }

    hand(active) {
        this.space = active;
        this.stage.classList.toggle("ce-hand", active);
    }

    get expanded() { return !!this.dialog; }

    toggle() {
        const editor = this.editor;
        editor.finishText();
        editor.panel.menus.close();
        const { root, buttons } = editor.panel;
        if (this.dialog) {
            this.hand(false);
            this.pan = null;
            this.host.append(root);
            this.dialog.close();
            this.dialog.remove();
            this.dialog = null;
            buttons.expand.innerHTML = this.expandIcon;
            editor.panel.sidebar.replaceChildren();
            editor.panel.sidebarRows = null;
        } else {
            this.inlineView = this.manual ? { scale: this.scale, x: this.x, y: this.y } : null;
            this.host = root.parentElement;
            this.dialog = document.createElement("dialog");
            this.dialog.className = "fc-ce ce-expanded";
            this.dialog.setAttribute("aria-label", "画布编辑器");
            this.dialog.oncancel = ev => { ev.preventDefault(); this.toggle(); };
            this.expandIcon = buttons.expand.innerHTML;
            buttons.expand.textContent = "完成";
            this.dialog.append(root);
            document.body.append(this.dialog);
            this.dialog.showModal();
        }
        buttons.expand.title = this.expanded ? "完成编辑" : "展开编辑";
        buttons.expand.setAttribute("aria-label", buttons.expand.title);
        editor.panel.sync();
        if (!this.expanded && this.inlineView) {
            Object.assign(this, this.inlineView);
            this.inlineView = null;
            this.manual = true;
            this.layout();
        } else this.fit();
        editor.focus();
    }

    fit(resetInline = false) {
        if (resetInline) this.inlineView = null;
        this.manual = false;
        this.x = this.y = 0;
        this.layout();
    }

    zoomBy(factor, x, y) {
        this.zoomTo(this.scale * factor, x, y);
    }

    zoomTo(scale, x = 0, y = 0) {
        const next = clamp(scale, Math.min(0.05, this.fitScale), Math.max(8, this.fitScale));
        this.x = x - (x - this.x) * next / this.scale;
        this.y = y - (y - this.y) * next / this.scale;
        this.scale = next;
        this.manual = Math.abs(next - this.fitScale) > 1e-6;
        this.layout();
    }

    layout() {
        const w = this.stage.clientWidth, h = this.stage.clientHeight;
        if (w <= 10 || h <= 10) return;
        const { canvasWidth, canvasHeight } = this.editor;
        this.fitScale = Math.min((w - 10) / canvasWidth, (h - 10) / canvasHeight);
        if (!this.manual) this.scale = this.fitScale;
        this.bitmap.style.width = canvasWidth + "px";
        this.bitmap.style.height = canvasHeight + "px";
        this.zoom.value = Number((this.scale * 100).toFixed(1)) + "%";
        this.inlineFit.hidden = this.expanded || !this.manual;
        if (!this.inlineFit.hidden) {
            this.inlineFit.firstChild.textContent = Number((this.scale / this.fitScale).toFixed(2)) + "×";
        }
        this.position();
        this.watchScale();
    }

    placeFit() {
        const fit = this.inlineFit;
        if (fit.hidden) return;
        const { canvasWidth, canvasHeight, layers } = this.editor;
        const right = canvasWidth / 2 + (this.stage.clientWidth / 2 - this.x) / this.scale;
        const bottom = canvasHeight / 2 + (this.stage.clientHeight / 2 - this.y) / this.scale;
        const gap = 8 + 24 / this.hostScale();
        const left = right - (fit.offsetWidth + gap) / this.scale;
        const top = bottom - (fit.offsetHeight + gap) / this.scale;
        const covered = [...layers.values()].some(obj => obj.visible && obj.evented &&
            gripBehindFit(obj, Math.min(right, canvasWidth), Math.min(bottom, canvasHeight), left, top));
        fit.style.bottom = covered ? "min(" + (fit.offsetHeight + gap) + "px, 100% - 32px)" : "";
    }

    position() {
        // Clamp against the fitted picture, not the stage. The gutters on
        // portrait and landscape images must not pull the zoom off the cursor.
        const extra = Math.abs(this.scale - this.fitScale) / 2;
        const dx = this.editor.canvasWidth * extra;
        const dy = this.editor.canvasHeight * extra;
        this.x = clamp(this.x, -dx, dx);
        this.y = clamp(this.y, -dy, dy);
        this.bitmap.style.transform = "translate(-50%, -50%) translate(" + this.x + "px," + this.y +
            "px) scale(" + this.scale + ")";
        this.placeFit();
        this.editor.paint?.surface.layout();
    }

    watchScale() {
        this.transforms.disconnect();
        if (!this.editor.canvas.getActiveObject() && !this.editor.paint?.current) return;
        if (!this.expanded) {
            // Graph zoom changes ancestor transforms, not the observed layout size.
            for (let el = this.stage.parentElement; el && el !== document.body; el = el.parentElement) {
                this.transforms.observe(el, { attributes: true, attributeFilter: ["style"] });
            }
        }
        this.handles(true);
    }

    handles(force = false) {
        const obj = this.editor.canvas.getActiveObject();
        if (!force) this.editor.paint?.surface.layout();
        if (!obj) return this.selection.draw(null);
        const image = this.bitmap.getBoundingClientRect();
        const scale = image.width / this.editor.canvasWidth;
        if (!scale || (!force && Math.abs(obj.cornerSize * scale - 10) < 0.01)) return;
        sizeControls(obj, scale, this.visibleCanvas(image, scale));
        // Graph zoom and switching between handle sets change only the SVG.
        this.selection.draw(obj);
    }

    dispose() {
        this.transforms.disconnect();
        this.resize.disconnect();
        this.dialog?.close();
        this.dialog?.remove();
    }
}
