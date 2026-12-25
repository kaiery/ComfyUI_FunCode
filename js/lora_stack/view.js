import { button, copyText, icon, request } from "../model_gallery/media.js";
import { label, modelText } from "../model_gallery/catalog.js";
import { openModelGallery } from "../model_gallery/gallery.js";
import { adjust, choose, enabled, moveRow, parseConfig, toggle } from "./state.js";
import { FloatingPreview } from "./preview.js";
import { attachSort } from "./sortable.js";

const weightTip = "单击 ±0.5 · Shift ±0.1 · Ctrl ±0.01";
const itemFor = row => ({ kind: "loras", path: row.path });
const formatWeight = weight => Number.isInteger(weight) ? weight.toFixed(1) : String(weight);

export class StackPanel {
    constructor() {
        this.state = parseConfig();
        this.entries = new Map();
        this.preview = new FloatingPreview();
        this.version = Date.now();
        this.host = document.createElement("div");
        this.host.className = "funcode-lora-stack";
        this.host.dataset.captureWheel = "true";
        const root = this.host.attachShadow({ mode: "open" });
        root.innerHTML = `<link rel="stylesheet" href="${new URL("./style.css", import.meta.url).href}">
            <section>
                <header>
                    <label title="全部启用或禁用"><input type="checkbox" aria-label="全部启用或禁用">
                        <span class="count"></span> 已启用</label>
                    <button class="solo" hidden title="退出单独启用，恢复原开关">Solo ×</button>
                    <button class="open">${icon("gallery")}选择 LoRA</button>
                </header>
                <div class="content" tabindex="0" aria-label="LoRA 列表">
                    <div class="external" hidden></div>
                    <div class="rows"></div>
                    <div class="empty">从模型库添加 LoRA</div>
                </div>
            </section>`;
        this.root = root;
        this.content = root.querySelector(".content");
        this.list = root.querySelector(".rows");
        this.external = root.querySelector(".external");
        this.all = root.querySelector("header input");
        this.all.onchange = () => {
            this.state.solo = null;
            for (const row of this.state.rows) row.enabled = this.all.checked;
            this.commit();
        };
        root.querySelector(".solo").onclick = () => { this.state.solo = null; this.commit(); };
        root.querySelector(".open").onclick = () => this.open();
        this.cancelSort = attachSort(this.list, (from, to) => {
            if (moveRow(this.state.rows, from, to)) this.commit();
        }, () => this.preview.hide());
        for (const name of ["pointerdown", "mousedown", "pointerup", "click", "dblclick", "keydown", "wheel"]) {
            root.querySelector("section").addEventListener(name, event => {
                if (name === "pointerdown" || name === "wheel") this.preview.hide();
                event.stopPropagation();
            });
        }
        this.content.onscroll = () => this.preview.hide();
        this.render();
    }

    get value() {
        return JSON.stringify(this.state);
    }

    set value(data) {
        const state = parseConfig(data);
        if (JSON.stringify(state) === this.value) return;
        this.preview.hide();
        this.state = state;
        this.render();
    }

    commit() {
        this.preview.hide();
        this.render();
        this.changed?.(this.value);
    }

    remove(path) {
        const index = this.state.rows.findIndex(row => row.path === path);
        if (index < 0) return false;
        this.state.rows.splice(index, 1);
        if (this.state.solo === path) this.state.solo = null;
        this.commit();
        return true;
    }

    open(replacing) {
        this.preview.hide();
        this.closeGallery?.();
        this.closeGallery = openModelGallery({
            added: this.state.rows.map(row => row.path),
            replacing,
            onRefresh: () => this.refresh(),
            onRemove: path => this.remove(path),
            onUse: path => {
                if (!choose(this.state, path, replacing)) return false;
                this.commit();
                if (!replacing) this.content.scrollTop = this.content.scrollHeight;
                return true;
            },
        });
    }

    refresh() {
        this.version = Date.now();
        for (const entry of this.entries.values()) this.fetchInfo(entry);
    }

    async fetchInfo(entry) {
        const { el, path } = entry;
        entry.abort?.abort();
        const abort = entry.abort = new AbortController();
        const item = itemFor(entry);
        entry.info = null;
        el.classList.remove("missing", "failed");
        el.querySelector(".name").title = path;
        try {
            const info = await request("info", item, abort.signal);
            if (abort.signal.aborted) return;
            const folder = path.includes("/") ? path.split("/")[0] : "";
            // Keep folder spelling when the metadata differs only in case.
            const base = !info.base || info.base.toLowerCase() === folder.toLowerCase() ? folder : info.base;
            entry.info = { ...info, base };
            if (base) {
                const source = info.base ? "来自模型元数据" : "由一级目录推断";
                el.querySelector(".name").title = `${path}\n基础模型 ${base}（${source}）`;
            }
            if (el.matches(":hover")) this.hover(entry);
        } catch (err) {
            if (abort.signal.aborted) return;
            el.classList.add(err.status === 404 ? "missing" : "failed");
            el.querySelector(".name").title = err.message + " · " + path;
        }
    }

    hover(entry) {
        if (!entry.info || this.preview.row === entry.el || this.list.querySelector(".dragging")) return;
        this.preview.schedule(entry.el, itemFor(entry), entry.info, this.version);
    }

    createRow(path) {
        const el = document.createElement("div");
        el.className = "row";
        el.dataset.path = path;
        el.innerHTML = `
            ${button("drag", "drag", "拖动排序或使用上下方向键")}
            <input type="checkbox" title="启用 · Alt 单击单独启用或恢复">
            <div class="name"><span></span><small class="zero">零权重 · 跳过</small>
                <button data-action="replace">缺失 · 重新定位</button>
                <button data-action="retry">读取失败 · 重试</button>
            </div>
            <div class="weight">
                ${button("minus", "left", "减小权重 · " + weightTip)}
                <input type="number" min="-100" max="100" step="any" aria-label="模型权重" title="输入权重 · 聚焦后滚轮 ±0.05 · 双击重置为 1.0">
                ${button("plus", "right", "增大权重 · " + weightTip)}
            </div>
            <div class="actions">
                ${button("copy", "copy", "复制当前 LoRA 标签")}
                ${button("remove", "close", "从列表移除")}
            </div>`;
        const check = el.querySelector("input[type=checkbox]");
        const input = el.querySelector("input[type=number]");
        const entry = { el, path, check, input };
        check.setAttribute("aria-label", "启用 " + label(path));
        el.querySelector(".name span").textContent = label(path);
        // A click or weight change hides the preview without leaving the row.
        el.onpointerenter = el.onpointermove = el.onpointerup = event => {
            if (event.pointerType !== "touch" && !event.buttons) this.hover(entry);
        };
        el.onpointerleave = () => this.preview.hide();
        check.onclick = event => {
            toggle(this.state, entry.row, event.altKey);
            this.commit();
        };
        input.oninput = () => {
            if (Number.isFinite(input.valueAsNumber) && input.validity.valid) {
                entry.row.weight = input.valueAsNumber;
                this.commit();
            }
        };
        input.onblur = () => { input.value = formatWeight(entry.row.weight); };
        input.addEventListener("wheel", event => {
            if (this.root.activeElement !== input || !event.deltaY) return;
            event.preventDefault();
            const weight = adjust(entry.row.weight, -Math.sign(event.deltaY), event);
            input.value = formatWeight(weight);
            if (weight === entry.row.weight) return;
            entry.row.weight = weight;
            this.commit();
        }, { passive: false });
        input.onkeydown = event => {
            if (event.key === "Enter" || event.key === "Escape") input.blur();
        };
        input.ondblclick = () => {
            entry.row.weight = 1;
            input.value = "1.0";
            this.commit();
        };
        el.onclick = async event => {
            const control = event.target.closest("button");
            if (!control) return;
            const action = control.dataset.action;
            const row = entry.row;
            if (action === "minus" || action === "plus") {
                row.weight = adjust(row.weight, action === "plus" ? 1 : -1, event);
            } else if (action === "remove") return this.remove(row.path);
            else if (action === "replace") return this.open(row.path);
            else if (action === "retry") return this.fetchInfo(entry);
            else if (action === "copy") {
                const ok = await copyText(modelText(itemFor(row), row.weight), document.body);
                if (!el.isConnected) return;
                clearTimeout(entry.timer);
                control.innerHTML = icon(ok ? "tick" : "close");
                control.title = ok ? "已复制" : "复制失败，请检查剪贴板权限";
                entry.timer = setTimeout(() => {
                    control.innerHTML = icon("copy");
                    control.title = "复制当前 LoRA 标签";
                }, 1500);
                return;
            } else return;
            this.commit();
        };
        this.fetchInfo(entry);
        return entry;
    }

    drop(entry) {
        clearTimeout(entry.timer);
        entry.abort?.abort();
        entry.el.remove();
        this.entries.delete(entry.path);
    }

    render() {
        const { rows, solo } = this.state;
        const count = rows.filter(row => enabled(this.state, row)).length;
        this.all.checked = !!rows.length && count === rows.length;
        this.all.indeterminate = count > 0 && count < rows.length;
        this.all.disabled = !rows.length;
        this.root.querySelector(".count").textContent = count + " / " + rows.length;
        this.root.querySelector(".solo").hidden = !solo;
        this.root.querySelector(".empty").hidden = rows.length > 0 || !this.external.hidden;
        const keep = new Set(rows.map(row => row.path));
        for (const entry of this.entries.values()) if (!keep.has(entry.path)) this.drop(entry);
        let next = this.list.firstElementChild;
        for (const row of rows) {
            const entry = this.entries.get(row.path) || this.createRow(row.path);
            this.entries.set(row.path, entry);
            entry.row = row;
            entry.check.checked = enabled(this.state, row);
            entry.el.classList.toggle("off", !entry.check.checked);
            entry.el.classList.toggle("soloed", solo === row.path);
            entry.el.classList.toggle("muted", !row.weight);
            if (this.root.activeElement !== entry.input) entry.input.value = formatWeight(row.weight);
            if (entry.el !== next) this.list.insertBefore(entry.el, next);
            next = entry.el.nextElementSibling;
        }
    }

    showExternal(rows, unmatched = []) {
        this.external.replaceChildren();
        this.external.hidden = !rows?.length && !unmatched.length;
        for (const path of unmatched) {
            const line = document.createElement("div");
            line.className = "warning";
            line.textContent = "上次运行未匹配到权重 · " + label(path);
            line.title = line.textContent;
            this.external.append(line);
        }
        if (rows?.length) {
            const heading = document.createElement("strong");
            heading.textContent = "上次运行 · 外接栈（只读）";
            this.external.append(heading);
            for (const { path, weight, reason } of rows) {
                const line = document.createElement("div");
                line.textContent = label(path) + "  ·  " + weight + (reason ? "  ·  " + reason : "");
                line.title = line.textContent;
                this.external.append(line);
            }
        }
        this.render();
    }

    dispose() {
        this.closeGallery?.();
        this.cancelSort();
        this.preview.hide();
        for (const entry of this.entries.values()) this.drop(entry);
    }
}
