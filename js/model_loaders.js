import { app } from "../../scripts/app.js";
import { FloatingPreview } from "./lora_stack/preview.js";
import { displayName, kinds, modelText } from "./model_gallery/catalog.js";
import { openModelGallery } from "./model_gallery/gallery.js";
import { button, copyText, icon, request } from "./model_gallery/media.js";
import { addGalleryWidget, bindPanelNavigation } from "./model_gallery/panel.js";
import { galleryEvents, loadSettings, settings } from "./model_gallery/settings.js";

const pickers = {
    ckpt_name: { kind: "checkpoints", label: "Checkpoint" },
    unet_name: { kind: "diffusion_models", label: "扩散模型" },
    embedding_name: { kind: "embeddings", label: "Embedding" },
};

class ModelPicker {
    constructor({ kind, label }) {
        this.kind = kind;
        this.label = label;
        this.path = "";
        this.preview = new FloatingPreview();
        this.events = new AbortController();
        this.host = document.createElement("div");
        this.host.className = "funcode-model-picker";
        this.host.dataset.kind = kind;
        const root = this.host.attachShadow({ mode: "open" });
        root.innerHTML = `
            <link rel="stylesheet" href="${new URL("./model_gallery/picker.css", import.meta.url).href}">
            <section>
                <button class="selection"><span><span class="directory"></span><strong></strong></span>
                    <small role="status" hidden></small>
                </button>
                ${button("copy", "copy", kind === "embeddings" ? "复制嵌入语法" : "复制模型名称")}
                <button class="open">${icon("gallery")}<span></span></button>
            </section>`;
        const get = selector => root.querySelector(selector);
        this.selection = get(".selection");
        this.status = get("small");
        this.openButton = get(".open");
        this.copy = get("[data-action=copy]");
        this.copyTitle = this.copy.title;
        this.openButton.onclick = this.selection.onclick = () => this.open();
        this.copy.onclick = async () => {
            const path = this.path;
            const ok = await copyText(modelText({ kind, path, embedding: this.info?.embedding }), document.body);
            if (this.events.signal.aborted || path !== this.path) return;
            this.resetCopy();
            this.copy.innerHTML = icon(ok ? "tick" : "close");
            this.copy.title = ok ? "已复制" : "复制失败";
            this.timer = setTimeout(() => this.resetCopy(), 1500);
        };
        this.selection.onpointerenter = this.selection.onpointermove = event => {
            if (event.pointerType !== "touch" && !event.buttons) this.hover();
        };
        this.selection.onpointerleave = () => this.preview.hide();
        bindPanelNavigation(get("section"), this.preview);

        const { signal } = this.events;
        galleryEvents.addEventListener("model", ({ detail }) => {
            if (kind === detail.kind && this.path.toLowerCase() === detail.path.toLowerCase()) this.refresh();
        }, { signal });
        galleryEvents.addEventListener("refresh", () => this.refresh(), { signal });
        galleryEvents.addEventListener("settings", () => this.refresh(), { signal });
        loadSettings();
        this.render();
    }

    get value() { return this.path; }
    set value(value) {
        const next = typeof value === "string" ? value.replaceAll("\\", "/") : "";
        if (next === this.path) return;
        this.path = next;
        this.onSourceChange?.();
        this.refresh();
    }

    bindStack(onBase, onSourceChange) {
        this.onBase = onBase;
        this.onSourceChange = onSourceChange;
        this.upstream = document.createElement("div");
        this.upstream.className = "upstream";
        this.upstream.setAttribute("role", "status");
        this.upstream.innerHTML = "<b>使用外接 MODEL</b><span></span>";
        this.kindLabel = document.createElement("span");
        this.kindLabel.className = "kind";
        this.selection.before(this.upstream, this.kindLabel);
    }

    setExternal(connected, message, orphan) {
        this.upstream.querySelector("span").textContent = message;
        if (this.external === connected && this.orphan === orphan) return;
        this.orphan = orphan;
        this.kindLabel.classList.toggle("orphan", orphan);
        this.kindLabel.textContent = orphan ? "请接入 MODEL" : this.label;
        this.kindLabel.title = orphan ? "使用外接组件时请接入 MODEL，或断开 CLIP 和 VAE 以使用本地 Checkpoint。" : "";
        this.external = connected;
        if (connected) this.closeGallery?.();
        this.refresh();
    }

    open() {
        this.preview.hide();
        this.closeGallery?.();
        this.closeGallery = openModelGallery({
            allowed: this.kind,
            added: this.path ? [this.path] : [],
            onClose: () => { this.closeGallery = null; },
            onUse: path => {
                if (this.path === path) return this.refresh();
                this.value = path;
                this.changed(this.path);
            },
        });
    }

    resetCopy() {
        clearTimeout(this.timer);
        this.copy.title = this.copyTitle;
        this.copy.innerHTML = icon("copy");
    }

    render(error) {
        const name = displayName({ ...this.info, path: this.path }, settings.nameMode);
        if (this.upstream) {
            this.upstream.hidden = !this.external;
            this.openButton.hidden = this.external;
            this.kindLabel.hidden = this.external || (!this.path && !this.orphan);
        }
        this.selection.hidden = this.copy.hidden = this.external || !this.path;
        // An embedding can need its extension to disambiguate another file.
        this.copy.disabled = this.kind === "embeddings" && !this.info;
        this.selection.querySelector(".directory").textContent = this.path.slice(0, this.path.lastIndexOf("/") + 1);
        this.selection.querySelector("strong").textContent = name;
        const warn = this.kind === "embeddings" && /[\s<\[]/.test(this.path);
        this.status.hidden = !error && !warn;
        this.status.textContent = error ? (error.status === 404 ? "文件缺失，请重新选择" : "读取失败，请刷新模型库")
            : warn ? "路径含空格或特殊字符，CLIP 可能截断" : "";
        this.selection.title = error ? this.path + "\n" + error.message
            : warn ? this.path + "\n" + this.status.textContent : this.path;
        this.openButton.querySelector("span").textContent = this.path
            ? (this.upstream ? "更换模型" : "更换") : "选择 " + this.label;
        this.openButton.setAttribute("aria-label", (this.path ? "更换 " : "选择 ") + this.label);
    }

    async refresh() {
        this.controller?.abort();
        this.preview.hide();
        this.resetCopy();
        this.info = null;
        this.onBase?.(null);
        this.render();
        if (this.external || !this.path || this.events.signal.aborted) return;
        const { signal } = this.controller = new AbortController();
        try {
            const info = await request("info", { kind: this.kind, path: this.path }, signal);
            if (signal.aborted) return;
            this.onBase?.(info.base);
            this.info = { ...info, base: info.base || kinds[this.kind] };
            this.version = Date.now();
            this.render();
            if (this.selection.matches(":hover")) this.hover();
        } catch (error) {
            if (!signal.aborted) this.render(error);
        }
    }

    hover() {
        if (!this.closeGallery && this.info && this.preview.row !== this.host) {
            // Keep the copy and replace controls clear of the floating image.
            this.preview.schedule(this.host, { kind: this.kind, path: this.path }, this.info, this.version);
        }
    }

    dispose() {
        this.events.abort();
        this.controller?.abort();
        this.closeGallery?.();
        this.preview.hide();
        clearTimeout(this.timer);
    }
}

function addPicker(node, name) {
    const picker = new ModelPicker(pickers[name]);
    const widget = addGalleryWidget(node, name, picker, "funcode_model_picker", 48, 242);
    widget.modelPicker = picker;
    picker.changed = path => {
        widget.value = path;
        widget.callback?.(path);
        node.graph?.change();
        node.setDirtyCanvas(true, true);
    };
    const removed = node.onRemoved;
    node.onRemoved = function (...args) {
        picker.dispose();
        return removed?.apply(this, args);
    };
    return { widget };
}

app.registerExtension({
    name: "FunCode.ModelLoaders",
    getCustomWidgets() {
        return { FUNCODE_MODEL_PICKER: addPicker };
    },
    nodeCreated(node) {
        if (!node.widgets?.some(w => w.type === "funcode_model_picker") || node.widgets.some(w => w.stackPanel)) return;
        node.setSize([Math.max(390, node.size[0]), node.computeSize()[1]]);
    },
});
