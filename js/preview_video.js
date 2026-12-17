/* Adapted from elgalardi/ComfyUI-PreviewVideo 1.2.3 (MIT, see ../video/LICENSE). */
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { applyTextReplacements } from "../../scripts/utils.js";
import { clearVideoPreview, openVideoGallery } from "./preview_video_gallery.js";
import { keepGalleryFiles, mediaFile, mediaPath, rememberVersion } from "./gallery_sources.js";

const NODE_TYPE = "PreviewVideoFunCodeNode";
const INFO_HEIGHT = 22;
const RESIZE_CORNER = 16;
const MIN_PLAYER_HEIGHT = 96;
const outputPath = ({ subfolder, filename }) => ["output", subfolder, filename].filter(Boolean).join("/");

// Nodes 2.0 把播放器放在所有控件之后，并另绘一行尺寸。只调整本节点有摘要时的布局。
const vueStyle = document.createElement("style");
const videoNodes = `[data-node-type="${NODE_TYPE}"]`;
vueStyle.textContent = `
    ${videoNodes} [data-widget-type="funcode_video_info"] { order: 1; }
    ${videoNodes}:has(.funcode-video-info)
        .video-preview > [role="region"] + .text-center.text-muted-foreground { display: none; }
    .funcode-video-info { padding: 0 10px; }
    .dom-widget > .funcode-video-info { padding-right: 0; }
    .funcode-video-summary { display: inline-flex; align-items: center; gap: 3px; }
    .funcode-video-save {
        display: inline-grid; place-items: center; width: 22px; height: 22px;
        margin: 0; padding: 0; border: 0; border-radius: 4px;
        cursor: pointer; color: inherit; background: transparent; touch-action: manipulation;
    }
    .funcode-video-save:hover { background: color-mix(in srgb, currentColor 12%, transparent); }
    .funcode-video-save:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
    .funcode-video-save svg { width: 17px; height: 17px; opacity: .65; }
    .funcode-video-save[aria-pressed="true"] svg { opacity: 1; color: #0a9c70; fill: currentColor; }
    .funcode-video-save .save-check { display: none; stroke: white; }
    .funcode-video-save[aria-pressed="true"][data-saved="true"] .save-check { display: inline; }
`;
document.head.append(vueStyle);

function createFooter(node, onToggle) {
    const row = document.createElement("div");
    const size = document.createElement("span");
    const details = document.createElement("span");
    row.className = "funcode-video-info";
    const summary = document.createElement("span");
    summary.className = "funcode-video-summary";
    let button;
    if (onToggle) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "funcode-video-save";
        button.setAttribute("aria-label", "自动保存视频");
        button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path fill-rule="evenodd" d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v6h8V3Z"/>
            <path class="save-check" fill="none" stroke-width="2.6" d="m7.5 15 3 3 6-6"/>
        </svg>`;
        // 避免按钮操作触发画布拖拽、双击或播放快捷键。
        for (const event of ["pointerdown", "mousedown", "dblclick"]) {
            button.addEventListener(event, e => e.stopPropagation());
        }
        button.addEventListener("keydown", e => {
            if (e.key === " " || e.key === "Enter") e.stopPropagation();
        });
        button.addEventListener("click", e => {
            e.stopPropagation();
            onToggle();
        });
        summary.append(button);
    }
    summary.append(size);
    row.append(summary, details);

    // 装不下时整组次要信息换到裁切区域，始终优先显示原始宽高。
    Object.assign(row.style, {
        display: "flex",
        flexWrap: "wrap",
        alignContent: "flex-start",
        justifyContent: "space-between",
        columnGap: "8px",
        overflow: "hidden",
        whiteSpace: "nowrap",
        boxSizing: "border-box",
        width: "100%",
        height: `${INFO_HEIGHT}px`,
        maxHeight: `${INFO_HEIGHT}px`,
        lineHeight: `${INFO_HEIGHT}px`,
        fontFamily: "system-ui, sans-serif",
        fontVariantNumeric: "tabular-nums",
        color: "var(--fg-color, #ddd)",
    });
    Object.assign(size.style, {
        fontFamily: "ui-monospace, Consolas, monospace",
        fontSize: "12px",
        fontWeight: "600",
    });
    Object.assign(details.style, { fontSize: "11px", opacity: "0.75" });

    const widget = node.addDOMWidget("video_info", "funcode_video_info", row, {
        serialize: false,
        hideOnZoom: false,
        margin: 0,
        getMinHeight: () => INFO_HEIGHT,
        getMaxHeight: () => INFO_HEIGHT,
        // 经典画布先命中控件，再判断缩放区。DOM 和 LiteGraph 都要让出右下角。
        onDraw(widget) {
            widget.width = Math.max(1, node.size[0] - RESIZE_CORNER);
        },
    });
    widget.serialize = false;

    return {
        widget,
        setSaveStatus(auto, saved) {
            if (!button) return;
            button.setAttribute("aria-pressed", String(auto));
            button.dataset.saved = String(!!saved);
            const action = auto ? "关闭自动保存" : "开启自动保存";
            const current = saved ? ` · 当前视频已保存到 ${outputPath(saved)}` : "";
            button.title = `点击${action}，下次运行生效${current}`;
        },
        update({ width, height, fps, frames, duration }) {
            size.textContent = `${width} × ${height} px`;
            details.textContent = [
                fps > 0 && `${Number(fps.toFixed(3))} fps`,
                frames != null && `${frames} 帧`,
                duration > 0 && `${duration.toFixed(2)} 秒`,
            ].filter(Boolean).join(" · ");
            row.title = [size.textContent, details.textContent].filter(Boolean).join(" · ");
        },
    };
}

function downloadVideo(media) {
    const query = new URLSearchParams({
        filename: media.filename,
        subfolder: media.subfolder ?? "",
        type: media.type ?? "temp",
    });
    const link = document.createElement("a");
    link.href = api.apiURL(`/view?${query}`);
    link.download = media.filename;
    document.body.append(link);
    link.click();
    link.remove();
}

// 经典画布会把视频加载时的宽高当成缩放下限。只在首次预览和自动适配时使用这个高度。
const fittedSizes = new WeakMap();

function isFitted(node) {
    const size = fittedSizes.get(node);
    return size && Math.abs(node.size[0] - size[0]) < 1 && Math.abs(node.size[1] - size[1]) < 1;
}

function followPlayerHeight(node, widget) {
    if (!widget.element) return;
    const flexibleSize = () => ({ minWidth: 0, minHeight: MIN_PLAYER_HEIGHT });
    const observer = new MutationObserver(() => {
        // ComfyUI 每次换片都会重新赋值 computeLayoutSize。
        if (widget.computeLayoutSize === flexibleSize) return;
        const height = widget.computeLayoutSize?.(node)?.minHeight;
        if (!height) return;
        const preferred = node.computeSize()[1];
        const fit = isFitted(node) || node.size[1] <= preferred - height;
        widget.computeLayoutSize = flexibleSize;
        if (fit) {
            const target = Math.max(preferred, node.computeSize()[1]);
            node.setSize([node.size[0], target]);
            fittedSizes.set(node, [...node.size]);
        }
        node.setDirtyCanvas(true, true);
    });
    observer.observe(widget.element, { childList: true });
    const onRemove = widget.onRemove;
    widget.onRemove = function () {
        observer.disconnect();
        fittedSizes.delete(node);
        return onRemove?.apply(this, arguments);
    };
}

app.registerExtension({
    name: `FunCode.${NODE_TYPE}`,
    beforeConfigureGraph(workflow) {
        // 两版控件顺序相同。只迁移类型和默认标题，保留节点 ID、连线、动态编码参数和自定义标题。
        const previous = "PreviewVideoV2FunCodeNode";
        for (const graph of [workflow, ...(workflow.definitions?.subgraphs ?? [])]) {
            for (const node of graph.nodes ?? []) {
                if (node.type !== previous) continue;
                node.type = NODE_TYPE;
                if (node.title === "Preview Video V2 FunCode") node.title = "Preview Video FunCode";
                if (node.properties?.["Node name for S&R"] === previous) {
                    node.properties["Node name for S&R"] = NODE_TYPE;
                }
            }
        }
    },
    nodeCreated(node) {
        if (node.comfyClass !== NODE_TYPE) return;
        // 新建时为视频和完整一行摘要留出空间，载入工作流后沿用保存的尺寸。
        if (node.size[0] < 320) node.setSize([320, node.size[1]]);

        const filename = node.widgets?.find(widget => widget.name === "filename");
        if (filename) {
            filename.serializeValue = () => typeof filename.value === "string"
                ? applyTextReplacements(app, filename.value) : filename.value;
        }

        const file = node.widgets?.find(widget => widget.name === "file");
        const embedWorkflow = node.widgets?.find(widget => widget.name === "include_workflow_metadata");
        const autoSave = node.widgets?.find(widget => widget.name === "auto_save");
        const inputLink = name => node.inputs?.find(input => input.name === name)?.link ?? null;
        const linked = () => inputLink("video") != null;
        if (autoSave) {
            autoSave.hidden = true;
            autoSave.serializeValue = () => linked() && autoSave.value === true;
        }

        let footer;
        let media;
        let loading;
        function updateStatus() {
            footer?.setSaveStatus(autoSave?.value === true, media?.type === "output" ? media : null);
        }
        function toggleAutoSave() {
            if (!autoSave || !linked()) return;
            const before = autoSave.value === true;
            node.graph?.beforeChange?.(node);
            autoSave.value = !before;
            node.onWidgetChanged?.(autoSave.name, !before, before, autoSave);
            node.graph?.afterChange?.(node);
            updateStatus();
            node.setDirtyCanvas(true, true);
        }
        function showInfo(value, info) {
            media = value;
            footer ??= createFooter(node, linked() && autoSave ? toggleAutoSave : null);
            if (info) footer.update(info);
            updateStatus();
            node.setDirtyCanvas(true, true);
        }
        function clearPreview() {
            const fit = isFitted(node) || node.size[1] <= node.computeSize()[1] + 1;
            media = null;
            if (footer) node.removeWidget(footer.widget);
            footer = null;
            clearVideoPreview(node);
            if (fit) node.setSize([node.size[0], node.computeSize()[1]]);
        }

        // 动态编码控件在重开工作流或切换选项后会按最小高度重排，保留播放器已有的空间。
        const wrappedCombos = new WeakSet();
        function keepHeight(callback, restoring = false) {
            return function () {
                const height = node.size[1];
                const result = callback?.apply(this, arguments);
                if ((restoring || footer) && height > node.size[1]) node.setSize([node.size[0], height]);
                watchCodecWidgets();
                return result;
            };
        }
        function watchCodecWidgets() {
            for (const widget of node.widgets ?? []) {
                if (widget.name !== "codec" && widget.name !== "codec.encoding") continue;
                if (wrappedCombos.has(widget)) continue;
                widget.callback = keepHeight(widget.callback);
                wrappedCombos.add(widget);
            }
        }
        watchCodecWidgets();
        node.onAfterGraphConfigured = keepHeight(node.onAfterGraphConfigured, true);

        // 只去掉播放器自动撑开的高度，重开后按当前视频重新适配。
        const onSerialize = node.onSerialize;
        node.onSerialize = function (data) {
            onSerialize?.apply(this, arguments);
            if (!footer || !data.size || !isFitted(this)) return;
            const player = this.widgets.find(widget => widget.type === "video");
            const height = player?.computeLayoutSize?.(this)?.minHeight;
            if (!height) return;
            const gap = globalThis.LiteGraph?.NODE_WIDGET_GAP ?? 4;
            // 接线时保留可点击的底栏，本地模式等选片后才显示尺寸。
            const controls = this.computeSize()[1] - height - gap - (linked() ? 0 : INFO_HEIGHT + gap);
            if (controls > 0 && controls < data.size[1]) data.size = [data.size[0], controls];
        };
        async function previewSelection() {
            loading?.abort();
            if (!node.graph || linked()) return;
            const value = file.value;
            const input = mediaFile(value);
            if (!input) return clearPreview();
            const path = mediaPath(input);
            loading = new AbortController();
            const { signal } = loading;
            try {
                const params = new URLSearchParams({ type: input.type, filename: path });
                const response = await api.fetchApi(`/funcode/input_video/info?${params}`, {
                    signal, cache: "no-store",
                });
                const info = await response.json();
                if (signal.aborted || !node.graph || linked() || file.value !== value) return;
                if (!response.ok) throw new Error(info.error || "Cannot read video information.");
                if ((info.type ?? "input") !== input.type) throw new Error("请更新 ComfyUI 后端。");
                rememberVersion(file, info.version);
                // A fresh output object also invalidates the native player's URL cache.
                app.nodeOutputs[node.id] = { images: [input], animated: [true] };
                showInfo(input, info);
            } catch (error) {
                if (signal.aborted) return;
                rememberVersion(file, null);
                clearPreview();
                app.extensionManager?.toast?.add({
                    severity: "warn", summary: node.title, detail: `${input.type} / ${path} · ${error.message}`, life: 6000,
                });
            }
        }
        if (file) {
            keepGalleryFiles(node, [file]);
            const gallery = node.addWidget("button", "Open Gallery", null,
                () => { if (!linked()) openVideoGallery(node, file); }, { serialize: false });
            gallery.serialize = false;
            const callback = file.callback;
            file.callback = function (...args) {
                const result = callback?.apply(this, args);
                previewSelection();
                return result;
            };
            let activeLink;
            const syncSource = () => {
                if (!node.graph) return;
                const link = inputLink("video");
                const connected = link != null;
                const sourceChanged = link !== activeLink;
                // 换源同时移除旧播放器和按钮，不能把本地文件误当成上游结果。
                if (sourceChanged && (footer || media)) clearPreview();
                const before = node.computeSize()[1];
                file.disabled = gallery.disabled = connected;
                file.hidden = gallery.hidden = connected;
                // 本地加载收起开关。若它有独立的布尔连线，留出端口行以便断线。
                if (embedWorkflow) embedWorkflow.hidden = !connected && inputLink(embedWorkflow.name) == null;
                if (connected) {
                    loading?.abort();
                    // 第一次排队前就能选择是否保存，无需先生成一遍。
                    if (!footer && autoSave) showInfo(null);
                } else if (autoSave) {
                    autoSave.value = false;
                }
                const after = node.computeSize()[1];
                if (before !== after && (activeLink !== undefined || node.size[1] <= before)) {
                    node.setSize([node.size[0], Math.max(after, node.size[1] + after - before)]);
                }
                activeLink = link;
                node.setDirtyCanvas(true, true);
                if (sourceChanged && !connected && (file.value || media)) previewSelection();
            };
            const onConnectionsChange = node.onConnectionsChange;
            node.onConnectionsChange = function (type, slot, ...args) {
                const result = onConnectionsChange?.call(this, type, slot, ...args);
                const name = this.inputs?.[slot]?.name;
                if (type === 1 && (name === "video" || name === "include_workflow_metadata")) queueMicrotask(syncSource);
                return result;
            };
            const initialSync = requestAnimationFrame(syncSource);
            const onRemoved = node.onRemoved;
            node.onRemoved = function () {
                cancelAnimationFrame(initialSync);
                loading?.abort();
                return onRemoved?.apply(this, arguments);
            };
        }

        const onExecuted = node.onExecuted;
        node.onExecuted = function (output) {
            const result = onExecuted?.apply(this, arguments);
            loading?.abort();
            showInfo(output?.images?.[0] ?? output?.video?.[0], output?.video_info?.[0]);
            return result;
        };

        // 原生播放器可能在 onExecuted 之后异步创建。信息栏始终排在播放器下方。
        const addDOMWidget = node.addDOMWidget;
        node.addDOMWidget = function (name, type, ...args) {
            const widget = addDOMWidget.call(this, name, type, ...args);
            if (type !== "video") return widget;
            followPlayerHeight(this, widget);
            if (footer) {
                const index = this.widgets.indexOf(footer.widget);
                if (index >= 0) this.widgets.push(...this.widgets.splice(index, 1));
            }
            return widget;
        };

        const getExtraMenuOptions = node.getExtraMenuOptions;
        node.getExtraMenuOptions = function (_, options) {
            const result = getExtraMenuOptions?.apply(this, arguments);
            const selected = media;
            if (selected?.filename) {
                const local = selected.type === "input" || (selected.type === "output" && !linked());
                const content = local ? "Download original video" : "Download video";
                options.unshift({ content, callback: () => downloadVideo(selected) });
            }
            return result;
        };
    },
});
