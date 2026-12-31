import { app } from "../../../scripts/app.js";
import { bindPanelNavigation } from "../model_gallery/panel.js";
import { button, icon, request } from "../model_gallery/media.js";
import { baseNameFor, displayName, label } from "../model_gallery/catalog.js";
import { normalizeHex } from "../node_colors/palette.js";
import { openColorPanel } from "../node_colors/panel.js";
import { changeCanvas } from "../node_colors/selection.js";
import { galleryEvents, loadSettings, settings } from "../model_gallery/settings.js";
import { openModelGallery } from "../model_gallery/gallery.js";
import { openEditor } from "../model_gallery/editor.js";
import { adjust, choose, enabled, moveRow, parseConfig, toggle } from "./state.js";
import { FloatingPreview } from "./preview.js";
import { openPresets } from "./presets.js";
import { attachSort } from "./sortable.js";
import { curveError } from "./curve.js";
import { openCurve } from "./curve_editor.js";
import { thumbnail, decimal } from "./curve_plot.js";

const itemFor = row => ({ kind: "loras", path: row.path });
const formatWeight = weight => Number.isInteger(weight) ? weight.toFixed(1) : String(weight);

function tint(el, hex) {
    el.classList.toggle("colored", !!hex);
    if (hex) el.style.setProperty("--row-color", hex);
    else el.style.removeProperty("--row-color");
}

function showName({ el, path, check }, alias) {
    const name = alias ? path.slice(0, path.lastIndexOf("/") + 1) + alias : label(path);
    el.querySelector(".name span").textContent = name;
    check.setAttribute("aria-label", "启用 " + name);
    el.querySelector("[data-action=edit]").setAttribute("aria-label", "编辑模型 " + name);
}

function weightTips({ el, input }) {
    const tip = `单击 ±${settings.step} · Shift ±${settings.shiftStep} · Ctrl ±${settings.ctrlStep}`;
    el.querySelector("[data-action=minus]").title = "减小权重 · " + tip;
    el.querySelector("[data-action=plus]").title = "增大权重 · " + tip;
    input.title = `输入权重 · 聚焦后滚轮 ±${settings.wheelStep} · 双击重置为 ${formatWeight(settings.weight)}`;
}

function showCurve(entry) {
    const { el, row, input, curveButton } = entry;
    if (entry.lastCurve === row.curve && entry.lastWeight === row.weight) return;
    entry.lastCurve = row.curve;
    entry.lastWeight = row.weight;
    const problem = curveError(row);
    const active = !problem && row.curve?.enabled;
    const values = active ? row.curve.points.map(p => p[1]) : [row.weight];
    el.classList.toggle("muted", !problem && values.every(v => v === 0));
    el.querySelector(".weight").hidden = input.disabled = !!active;
    curveButton.classList.toggle("invalid", !!problem);
    curveButton.setAttribute("aria-pressed", String(!!active));
    const span = curveButton.querySelector("span");
    span.textContent = problem ? "修复" : active ? "" : "∿";
    span.hidden = !!active;
    const svg = curveButton.querySelector("svg");
    svg.style.display = active ? "" : "none";
    if (active) svg.firstElementChild.setAttribute("d", thumbnail(row.curve.points));
    const tip = active ? ["编辑强度曲线", "起点 " + decimal(values[0]) + " · 终点 " + decimal(values.at(-1)),
        "最小 " + decimal(Math.min(...values)) + " · 最大 " + decimal(Math.max(...values)),
        "保留的静态权重 " + row.weight].join("\n") : "编辑强度曲线";
    curveButton.title = problem || tip;
    curveButton.setAttribute("aria-label", problem || tip);
}

export class StackPanel {
    constructor() {
        this.state = parseConfig();
        this.entries = new Map();
        this.colors = new Map();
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
                    <button type="button" class="run-toggle" hidden aria-expanded="false" aria-controls="run-details">
                        ${icon("right")}<span></span>
                    </button>
                    <button class="presets" title="保存、追加或覆盖 LoRA 组合">${icon("folder")}预设</button>
                    <button class="open" title="选择 LoRA" aria-label="选择 LoRA">${icon("gallery")}选择</button>
                </header>
                <div class="content" tabindex="0" aria-label="LoRA 列表">
                    <div class="external" hidden></div>
                    <div id="run-details" hidden></div>
                    <div class="rows"></div>
                    <div class="empty">从模型库添加 LoRA</div>
                </div>
            </section>`;
        this.root = root;
        this.content = root.querySelector(".content");
        this.list = root.querySelector(".rows");
        this.external = root.querySelector(".external");
        this.runToggle = root.querySelector(".run-toggle");
        this.runDetails = root.querySelector("#run-details");
        this.runToggle.onclick = () => this.setRunOpen(this.runDetails.hidden);
        this.all = root.querySelector("header input");
        this.all.onchange = () => {
            this.state.solo = null;
            for (const row of this.state.rows) row.enabled = this.all.checked;
            this.commit();
        };
        root.querySelector(".solo").onclick = () => { this.state.solo = null; this.commit(); };
        root.querySelector(".open").onclick = () => this.open();
        root.querySelector(".presets").onclick = () => {
            this.preview.hide();
            this.closePresets = openPresets(this.state, (next, append) => {
                this.state = next;
                this.commit();
                this.content.scrollTop = append ? this.content.scrollHeight : 0;
            }, () => { this.closePresets = null; });
        };
        this.events = new AbortController();
        const { signal } = this.events;
        galleryEvents.addEventListener("settings", () => {
            for (const entry of this.entries.values()) weightTips(entry);
            this.refresh();
        }, { signal });
        galleryEvents.addEventListener("model", event => {
            if (event.detail.kind === "loras") this.refresh(event.detail.path);
        }, { signal });
        galleryEvents.addEventListener("refresh", () => this.refresh(), { signal });
        loadSettings();
        this.cancelSort = attachSort(this.list, (from, to) => {
            if (moveRow(this.state.rows, from, to)) this.commit();
        }, () => this.preview.hide());
        bindPanelNavigation(root.querySelector("section"), this.preview, this.content, this.list);
        this.content.onscroll = () => {
            this.preview.hide();
            this.closeColors?.();
        };
        this.render();
    }

    get value() {
        return JSON.stringify(this.state);
    }

    set value(data) {
        const state = parseConfig(data);
        if (JSON.stringify(state) === this.value) return;
        this.closeCurve?.();
        this.preview.hide();
        this.state = state;
        this.render();
    }

    commit() {
        this.preview.hide();
        this.render();
        this.changed?.(this.value);
    }

    restoreColors(saved) {
        this.closeColors?.();
        this.colors.clear();
        if (saved && typeof saved === "object" && !Array.isArray(saved)) {
            for (const [key, value] of Object.entries(saved)) {
                const path = key.replaceAll("\\", "/");
                const hex = normalizeHex(value);
                if (hex && this.entries.has(path)) this.colors.set(path, hex);
            }
        }
        for (const [path, entry] of this.entries) tint(entry.el, this.colors.get(path));
    }

    openColors({ el, path }, anchor) {
        if (anchor.getAttribute("aria-expanded") === "true") return this.closeColors?.();
        const canvas = app.canvas;
        const graph = canvas?.graph;
        const isValid = () => graph && canvas.graph === graph && !canvas.read_only &&
            !canvas.selectOnly && el.isConnected && this.entries.get(path)?.el === el;
        if (!isValid()) return;
        this.preview.hide();
        this.closeColors = openColorPanel({
            title: "LoRA 行配色", anchor, toggleOnAnchor: true, current: this.colors.get(path),
            isValid,
            bounds: () => {
                const { left, right } = this.host.getBoundingClientRect();
                const { top, bottom } = el.getBoundingClientRect();
                return { left, right, top, bottom };
            },
            onPreview: hex => {
                tint(el, hex);
                return () => tint(el, this.colors.get(path));
            },
            onApply: hex => {
                if ((this.colors.get(path) ?? null) === hex) return;
                changeCanvas(canvas, () => {
                    if (hex) this.colors.set(path, hex);
                    else this.colors.delete(path);
                    tint(el, hex);
                });
            },
            onClose: () => {
                anchor.setAttribute("aria-expanded", "false");
                this.closeColors = null;
            },
        });
        anchor.setAttribute("aria-expanded", "true");
    }

    editModel(entry) {
        if (this.closeEditor) return;
        this.preview.hide();
        this.closeColors?.();
        this.editorEntry = entry;
        this.closeEditor = openEditor(itemFor(entry), () => {
            this.closeEditor = this.editorEntry = null;
        });
    }

    editCurve(entry) {
        const canvas = app.canvas, graph = canvas?.graph;
        if (!graph || canvas.read_only || canvas.selectOnly) return;
        this.preview.hide();
        this.closeColors?.();
        this.closeCurve?.();
        const { row, path, el } = entry;
        this.editing = row;
        this.closeCurve = openCurve(this.state, row, el.querySelector(".name span").textContent, curve => {
            if (canvas.graph !== graph || this.entries.get(path)?.row !== row || row.path !== path ||
                JSON.stringify(curve) === JSON.stringify(row.curve)) return;
            changeCanvas(canvas, () => {
                if (curve === undefined) delete row.curve;
                else row.curve = curve;
                this.commit();
            });
        }, () => { this.closeCurve = this.editing = null; });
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
            onClose: () => { this.closeGallery = null; },
            replacing,
            onRemove: path => this.remove(path),
            onUse: (path, weight = settings.weight) => {
                if (!choose(this.state, path, replacing, weight)) return false;
                if (this.colors.has(replacing)) this.colors.set(path, this.colors.get(replacing));
                this.commit();
                if (!replacing) this.content.scrollTop = this.content.scrollHeight;
                return true;
            },
        });
    }

    refresh(path) {
        this.preview.hide();
        this.version = Date.now();
        for (const entry of this.entries.values()) {
            if (!path || entry.path.toLowerCase() === path.toLowerCase()) this.fetchInfo(entry);
        }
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
            showName(entry, displayName({ ...info, path }, settings.nameMode));
            const base = baseNameFor({ path, base: info.base });
            entry.info = { ...info, base };
            if (base) {
                const source = info.manualBase ? "手动设置" : info.base ? "来自模型元数据" : "由一级目录推断";
                el.querySelector(".name").title = `${path}\n基础模型 ${base}（${source}）`;
            }
            if (el.matches(":hover") && !el.querySelector(".row-tools:hover")) this.hover(entry);
        } catch (err) {
            if (abort.signal.aborted) return;
            showName(entry);
            el.classList.add(err.status === 404 ? "missing" : "failed");
            el.querySelector(".name").title = err.message + " · " + path;
        }
    }

    hover(entry) {
        if (!entry.info || this.closeColors || this.closeCurve || this.closeEditor ||
            this.preview.row === entry.el || this.list.querySelector(".dragging")) return;
        this.preview.schedule(entry.el, itemFor(entry), entry.info, this.version);
    }

    createRow(path) {
        const el = document.createElement("div");
        el.className = "row";
        el.dataset.path = path;
        tint(el, this.colors.get(path));
        el.innerHTML = `
            ${button("drag", "drag", "拖动排序或使用上下方向键")}
            <input type="checkbox" title="启用 · Alt 单击单独启用或恢复">
            <div class="name"><span></span><small class="zero">零权重 · 跳过</small>
                <button data-action="replace">缺失 · 重新定位</button>
                <button data-action="retry">读取失败 · 重试</button>
            </div>
            <div class="row-tools">
                ${button("edit", "edit", "编辑模型与浏览示例")}
                <button data-action="curve" aria-haspopup="dialog"><svg viewBox="0 0 56 18" aria-hidden="true">
                    <path fill="none" stroke="currentColor" stroke-width="1.7"/></svg><span></span></button>
            </div>
            <div class="weight">
                ${button("minus", "left", "减小权重")}
                <input type="number" min="-100" max="100" step="any" aria-label="模型权重">
                ${button("plus", "right", "增大权重")}
            </div>
            <div class="actions">
                ${button("color", "palette", "设置行颜色")}
                ${button("remove", "close", "从列表移除")}
            </div>`;
        const color = el.querySelector("[data-action=color]");
        el.querySelector("[data-action=edit]").setAttribute("aria-haspopup", "dialog");
        color.setAttribute("aria-haspopup", "dialog");
        color.setAttribute("aria-expanded", "false");
        const check = el.querySelector("input[type=checkbox]");
        const input = el.querySelector("input[type=number]");
        const entry = { el, path, check, input, curveButton: el.querySelector("[data-action=curve]") };
        weightTips(entry);
        showName(entry);
        // A click or weight change hides the preview without leaving the row.
        el.onpointerenter = el.onpointermove = el.onpointerup = event => {
            if (event.target.closest(".row-tools")) this.preview.hide();
            else if (event.pointerType !== "touch" && !event.buttons) this.hover(entry);
        };
        el.onpointerleave = () => this.preview.hide();
        check.onclick = event => {
            toggle(this.state, entry.row, event.altKey);
            this.commit();
        };
        input.oninput = () => {
            if (!input.disabled && Number.isFinite(input.valueAsNumber) && input.validity.valid) {
                entry.row.weight = input.valueAsNumber;
                this.commit();
            }
        };
        input.onblur = () => { input.value = formatWeight(entry.row.weight); };
        input.addEventListener("wheel", event => {
            if (input.disabled || this.root.activeElement !== input || !event.deltaY || event.shiftKey || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const weight = adjust(entry.row.weight, -Math.sign(event.deltaY), event, settings);
            input.value = formatWeight(weight);
            if (weight === entry.row.weight) return;
            entry.row.weight = weight;
            this.commit();
        }, { passive: false });
        input.onkeydown = event => {
            if (event.key === "Enter" || event.key === "Escape") input.blur();
        };
        input.ondblclick = () => {
            if (input.disabled) return;
            entry.row.weight = settings.weight;
            input.value = formatWeight(settings.weight);
            this.commit();
        };
        el.onclick = event => {
            const control = event.target.closest("button");
            if (!control) return;
            const action = control.dataset.action;
            const row = entry.row;
            if (action === "minus" || action === "plus") {
                if (input.disabled) return;
                row.weight = adjust(row.weight, action === "plus" ? 1 : -1, event, settings);
            } else if (action === "remove") return this.remove(row.path);
            else if (action === "replace") return this.open(row.path);
            else if (action === "retry") return this.fetchInfo(entry);
            else if (action === "color") return this.openColors(entry, control);
            else if (action === "edit") return this.editModel(entry);
            else if (action === "curve") return this.editCurve(entry);
            else return;
            this.commit();
        };
        this.fetchInfo(entry);
        return entry;
    }

    drop(entry) {
        if (this.editorEntry === entry) this.closeEditor();
        if (this.editing === entry.row) this.closeCurve?.();
        this.closeColors?.();
        this.colors.delete(entry.path);
        entry.abort?.abort();
        entry.el.remove();
        this.entries.delete(entry.path);
    }

    render() {
        const { rows, solo } = this.state;
        if (this.editing && !rows.includes(this.editing)) this.closeCurve?.();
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
            showCurve(entry);
            if (this.root.activeElement !== entry.input) entry.input.value = formatWeight(row.weight);
            if (entry.el !== next) this.list.insertBefore(entry.el, next);
            next = entry.el.nextElementSibling;
        }
    }

    showFailure(message) {
        this.showRun([]);
        const line = document.createElement("div");
        line.className = "warning";
        line.textContent = line.title = "上次加载失败 · " + message;
        this.external.replaceChildren(line);
        this.external.hidden = false;
    }

    setRunOpen(open) {
        if (open === !this.runDetails.hidden) return;
        if (open) this.listScroll = this.content.scrollTop;
        this.runDetails.hidden = !open;
        this.runToggle.setAttribute("aria-expanded", String(open));
        this.content.scrollTop = open ? this.external.offsetHeight : this.listScroll;
    }

    showRun(feedback) {
        const { runToggle, runDetails } = this;
        this.setRunOpen(false);
        runDetails.replaceChildren();
        runToggle.hidden = !feedback.some(r => r.mode !== "静态");
        const active = feedback.filter(r => r.mode === "动态" && r.status === "已挂载").length;
        runToggle.classList.toggle("curve-active", active > 0);
        if (runToggle.hidden) return;
        runToggle.querySelector("span").textContent = active ? active + " 条曲线已生效" : "运行详情";
        runToggle.title = active ? "上次运行 · " + active + " 条 LoRA 强度曲线已生效" : "上次运行 · 内部栈详情";
        runToggle.setAttribute("aria-label", runToggle.title);
        for (const { path, mode, low, high, status } of feedback) {
            const line = document.createElement("div");
            const range = low === high ? decimal(low) : decimal(low) + " ～ " + decimal(high);
            line.textContent = [status, mode, range, path].join(" · ");
            line.title = line.textContent;
            runDetails.append(line);
        }
    }

    showExternal(rows, unmatched = [], feedback = []) {
        this.showRun(feedback);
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
        this.events.abort();
        this.closeCurve?.();
        this.closePresets?.();
        this.closeGallery?.();
        this.cancelSort();
        this.preview.hide();
        for (const entry of this.entries.values()) this.drop(entry);
    }
}
