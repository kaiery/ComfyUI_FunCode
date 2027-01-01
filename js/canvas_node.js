import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { FunCanvas } from "./canvas/editor.js";
import { queueManager } from "./queue_shortcut.js";

const style = document.createElement("link");
style.rel = "stylesheet";
style.href = new URL("./canvas/style.css", import.meta.url).href;
document.head.append(style);

const instances = new Map();
api.addEventListener("funcode_canvas_update", ({ detail }) => {
    instances.get(String(detail?.node_id))?.execute(detail.canvas_data);
});

app.registerExtension({
    name: "FunCode.CanvasNodes",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "CanvasDataFunCodeNode") {
            const onNodeCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function() {
                const res = onNodeCreated?.apply(this, arguments);
                this.properties = this.properties || {};
                if (!this.properties.overlayCount) this.properties.overlayCount = 1;
                const syncInputs = () => {
                    const overlays = (this.inputs || []).filter(i => i.name.startsWith("overlay"));
                    let count = overlays.length;
                    while (count < this.properties.overlayCount) {
                        const idx = count + 1;
                        this.addInput(`overlay${idx}`, "IMAGE");
                        count += 1;
                    }
                    while (count > this.properties.overlayCount) {
                        // Find input with current max index (e.g. overlay5)
                        const inputName = `overlay${count}`;
                        const index = this.inputs.findIndex(i => i.name === inputName || i.name === `overlay_${count}`);
                        if (index >= 0) this.removeInput(index);
                        count -= 1;
                    }
                    // Force resize to fit content after modifying inputs
                    const size = this.computeSize();
                    this.setSize([this.size[0], size[1]]);
                };
                this.syncInputs = syncInputs;
                this.syncInputs();
                const addBtn = this.addWidget("button", "Add Overlay", null, () => {
                    if (this.properties.overlayCount < 10) {
                        this.properties.overlayCount += 1;
                        this.syncInputs();
                        this.setDirtyCanvas(true, true);
                    }
                });
                const removeBtn = this.addWidget("button", "Remove Overlay", null, () => {
                    if (this.properties.overlayCount > 1) {
                        this.properties.overlayCount -= 1;
                        this.syncInputs();
                        this.setDirtyCanvas(true, true);
                    }
                });
                addBtn.serialize = false;
                removeBtn.serialize = false;
                return res;
            };
            const onConfigure = nodeType.prototype.onConfigure;
            nodeType.prototype.onConfigure = function(o) {
                onConfigure?.apply(this, arguments);
                this.properties = this.properties || {};
                if (o?.properties?.overlayCount) this.properties.overlayCount = o.properties.overlayCount;
                setTimeout(() => {
                    if (this.syncInputs) {
                        this.syncInputs();
                    } else {
                        // Fallback if syncInputs wasn't attached (e.g. if onNodeCreated logic differs)
                        const overlays = (this.inputs || []).filter(i => i.name.startsWith("overlay"));
                        let count = overlays.length;
                        while (count < this.properties.overlayCount) {
                            const idx = count + 1;
                            this.addInput(`overlay${idx}`, "IMAGE");
                            count += 1;
                        }
                    }
                }, 0);
            };
        }
        if (nodeData.name !== "CanvasEditorFunCodeNode") return;
        const added = nodeType.prototype.onAdded;
        nodeType.prototype.onAdded = function() {
            added?.apply(this, arguments);
            const element = this.canvasElement = document.createElement("div");
            element.style.cssText = "position:relative;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;contain:size;container:ce-host / size";
            const editor = this.canvasInstance = new FunCanvas(this, api, queueManager);
            element.append(editor.container);
            this.addDOMWidget("canvas", "canvas", element, {
                serialize: false,
                getMinHeight: () => 260,
            });
            instances.set(String(this.id), editor);
            requestAnimationFrame(() => {
                if (editor.disposed) return;
                if (this.size[0] <= 220 && this.size[1] <= 340) this.setSize([640, 760]);
                editor.fetchAndApplyLatestData();
                this.setDirtyCanvas(true, true);
            });
        };
        const configure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function(data) {
            const result = configure?.apply(this, arguments);
            if (data?.properties) this.canvasInstance?.configure(data.properties);
            return result;
        };
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function() {
            const key = String(this.id);
            if (instances.get(key) === this.canvasInstance) instances.delete(key);
            this.canvasInstance?.dispose();
            this.canvasInstance = null;
            return removed?.apply(this, arguments);
        };
    },
});
