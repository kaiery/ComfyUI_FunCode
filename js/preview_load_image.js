import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { VirtualImageGrid } from "./preview_image_grid.js";
import { GalleryBrowser, keepGalleryFiles, mediaFile, mediaPath, parentOf, rememberFile, rememberVersion } from "./gallery_sources.js";

function clearImagePreview(node) {
    // Nodes 2.0 renders cached output even after the widget is empty.
    delete app.nodeOutputs?.[node.id];
    node.images = undefined;
    node.imgs = [];
    node.imageIndex = null;
    node.setDirtyCanvas?.(true, true);
}

function trackImage(node, widget) {
    keepGalleryFiles(node, [widget]);
    let request;
    async function verify() {
        request?.abort();
        const value = widget.value;
        const media = mediaFile(value);
        if (!node.graph || !media) return;
        const path = mediaPath(media);
        request = new AbortController();
        const { signal } = request;
        try {
            const params = new URLSearchParams({ type: media.type, filename: path });
            const response = await api.fetchApi("/funcode/input_image/info?" + params, { cache: "no-store", signal });
            const info = await response.json();
            if (!response.ok || info.type !== media.type) throw new Error(info.error || "图片来源不匹配。");
            if (!signal.aborted && widget.value === value) rememberVersion(widget, info.version);
        } catch (error) {
            if (signal.aborted || !node.graph || widget.value !== value) return;
            rememberVersion(widget, null);
            clearImagePreview(node);
            app.extensionManager?.toast?.add({
                severity: "warn", summary: node.title,
                detail: media.type + " / " + path + " · " + error.message, life: 6000,
            });
        }
    }
    // Let the built-in upload widget set the annotated preview in both renderers.
    const callback = widget.callback;
    widget.callback = function () {
        if (widget.value === "") {
            request?.abort();
            return clearImagePreview(node);
        }
        const result = callback?.apply(this, arguments);
        verify();
        return result;
    };
    const initial = requestAnimationFrame(verify);
    const removed = node.onRemoved;
    node.onRemoved = function () {
        cancelAnimationFrame(initial);
        request?.abort();
        return removed?.apply(this, arguments);
    };
}

app.registerExtension({
    name: "FunCode.LoadImageFunCodeNode",
    async nodeCreated(node) {
        if (node.comfyClass !== "LoadImageFunCodeNode") return;

        // 获取图片选择器小部件
        const imageWidget = node.widgets.find(w => w.name === "image");
        if (!imageWidget) return;

        trackImage(node, imageWidget);
        node.addWidget("button", "🖼️ Open Gallery", null, () => {
            showGallery(imageWidget, node);
        });
    },
});

function showGallery(widget, node) {
    // 遮罩层
    const overlay = document.createElement("div");
    overlay.className = "funcode-image-gallery";
    Object.assign(overlay.style, {
        position: "fixed",
        top: "0",
        left: "0",
        width: "100%",
        height: "100%",
        backgroundColor: "rgba(0,0,0,0.85)",
        zIndex: "10000",
        display: "flex",
        flexDirection: "column",
        padding: "20px",
        boxSizing: "border-box",
        fontFamily: "sans-serif"
    });

    // 头部区域
    const header = document.createElement("div");
    Object.assign(header.style, {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "12px",
        marginBottom: "20px",
        color: "#fff"
    });

    const title = document.createElement("h2");
    title.textContent = "Image Gallery";
    title.style.margin = "0";

    // 预览尺寸持久化（仅弹窗内配置）
    const storageKeyWidth = "FunCode.LoadImagePreviewNode.previewWidth";
    const storageKeyHeight = "FunCode.LoadImagePreviewNode.previewHeight";
    const defaultWidth = 280;
    const defaultHeight = 280;
    const minSize = 64;
    const maxSize = 1024;

    const normalizeSize = (value, fallback) => {
        if (value === null || value === "") return fallback;
        const n = Number(value);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(maxSize, Math.max(minSize, Math.round(n)));
    };

    // 从本地存储读取上次设置，找不到则使用默认值
    let previewWidth = normalizeSize(localStorage.getItem(storageKeyWidth), defaultWidth);
    let previewHeight = normalizeSize(localStorage.getItem(storageKeyHeight), defaultHeight);
    const getCurrentRatio = () => {
        const w = Number(previewWidth);
        const h = Number(previewHeight);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 1;
        return w / h;
    };

    // 预览尺寸控制区
    const controls = document.createElement("div");
    Object.assign(controls.style, {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "8px"
    });

    const widthLabel = document.createElement("span");
    widthLabel.textContent = "W";
    Object.assign(widthLabel.style, {
        color: "#fff",
        fontSize: "12px"
    });

    // 宽度滑块与精确输入
    const widthRange = document.createElement("input");
    widthRange.type = "range";
    widthRange.min = String(minSize);
    widthRange.max = String(maxSize);
    widthRange.value = String(previewWidth);
    Object.assign(widthRange.style, {
        width: "120px"
    });

    const widthInput = document.createElement("input");
    widthInput.type = "number";
    widthInput.min = String(minSize);
    widthInput.max = String(maxSize);
    widthInput.value = String(previewWidth);
    Object.assign(widthInput.style, {
        width: "80px",
        padding: "6px 8px",
        borderRadius: "4px",
        border: "1px solid #555",
        backgroundColor: "#222",
        color: "#fff"
    });

    const heightLabel = document.createElement("span");
    heightLabel.textContent = "H";
    Object.assign(heightLabel.style, {
        color: "#fff",
        fontSize: "12px"
    });

    // 高度滑块与精确输入
    const heightRange = document.createElement("input");
    heightRange.type = "range";
    heightRange.min = String(minSize);
    heightRange.max = String(maxSize);
    heightRange.value = String(previewHeight);
    Object.assign(heightRange.style, {
        width: "120px"
    });

    const heightInput = document.createElement("input");
    heightInput.type = "number";
    heightInput.min = String(minSize);
    heightInput.max = String(maxSize);
    heightInput.value = String(previewHeight);
    Object.assign(heightInput.style, {
        width: "80px",
        padding: "6px 8px",
        borderRadius: "4px",
        border: "1px solid #555",
        backgroundColor: "#222",
        color: "#fff"
    });

    const applyBtn = document.createElement("button");
    applyBtn.textContent = "Apply";
    Object.assign(applyBtn.style, {
        padding: "6px 12px",
        cursor: "pointer",
        backgroundColor: "#4CAF50",
        color: "#fff",
        border: "none",
        borderRadius: "4px",
        fontSize: "13px"
    });

    const sizeLabel = document.createElement("span");
    sizeLabel.textContent = "Size";
    Object.assign(sizeLabel.style, {
        color: "#fff",
        fontSize: "12px"
    });

    const sizeRange = document.createElement("input");
    sizeRange.type = "range";
    sizeRange.min = String(minSize);
    sizeRange.max = String(maxSize);
    sizeRange.value = String(previewWidth);
    Object.assign(sizeRange.style, {
        width: "140px"
    });

    const sortSelect = document.createElement("select");
    Object.assign(sortSelect.style, {
        padding: "6px 8px",
        borderRadius: "4px",
        border: "1px solid #555",
        backgroundColor: "#222",
        color: "#fff",
        fontSize: "13px"
    });
    const sortOptions = [
        { value: "mtime_desc", label: "Sort: Modified (newest first)" },
        { value: "default", label: "Sort: Filename (original)" },
        { value: "ascii_asc", label: "Sort: ASCII A→Z" },
        { value: "ascii_desc", label: "Sort: ASCII Z→A" },
        { value: "mtime_asc", label: "Sort: Modified (oldest first)" },
    ];
    sortOptions.forEach(o => {
        const opt = document.createElement("option");
        opt.value = o.value;
        opt.textContent = o.label;
        sortSelect.appendChild(opt);
    });
    sortSelect.value = "mtime_desc";

    const refreshBtn = document.createElement("button");
    refreshBtn.textContent = "Refresh";
    refreshBtn.title = "Reload images and modification times";
    Object.assign(refreshBtn.style, {
        padding: "6px 12px",
        cursor: "pointer",
        backgroundColor: "#444",
        color: "#fff",
        border: "none",
        borderRadius: "4px",
        fontSize: "13px"
    });

    const undoBtn = document.createElement("button");
    undoBtn.textContent = "Undo Delete";
    undoBtn.hidden = true;
    undoBtn.style.cssText = refreshBtn.style.cssText;

    const filterInput = document.createElement("input");
    filterInput.type = "text";
    filterInput.placeholder = "Filter";
    Object.assign(filterInput.style, {
        width: "140px",
        padding: "6px 8px",
        borderRadius: "4px",
        border: "1px solid #555",
        backgroundColor: "#222",
        color: "#fff"
    });

    controls.appendChild(widthLabel);
    controls.appendChild(widthRange);
    controls.appendChild(widthInput);
    controls.appendChild(heightLabel);
    controls.appendChild(heightRange);
    controls.appendChild(heightInput);
    controls.appendChild(applyBtn);
    controls.appendChild(sizeLabel);
    controls.appendChild(sizeRange);
    controls.appendChild(sortSelect);
    controls.appendChild(filterInput);
    controls.appendChild(refreshBtn);
    controls.appendChild(undoBtn);

    // 关闭按钮
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close (Esc)";
    Object.assign(closeBtn.style, {
        padding: "8px 16px",
        cursor: "pointer",
        backgroundColor: "#444",
        color: "#fff",
        border: "none",
        borderRadius: "4px",
        fontSize: "14px"
    });

    header.appendChild(title);
    header.appendChild(controls);
    header.appendChild(closeBtn);
    const navigation = document.createElement("nav");
    navigation.className = "funcode-gallery-navigation";
    navigation.setAttribute("aria-label", "Image directory navigation");
    Object.assign(navigation.style, { flexBasis: "100%", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" });
    const upBtn = document.createElement("button");
    upBtn.textContent = "Up";
    upBtn.title = "Return to the parent directory";
    upBtn.style.cssText = refreshBtn.style.cssText;
    const breadcrumbs = document.createElement("div");
    breadcrumbs.className = "funcode-gallery-breadcrumbs";
    Object.assign(breadcrumbs.style, { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" });
    navigation.appendChild(upBtn);
    navigation.appendChild(breadcrumbs);
    header.appendChild(navigation);
    overlay.appendChild(header);

    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    Object.assign(status.style, {
        color: "#ddd",
        fontSize: "13px",
        marginBottom: "10px",
        display: "none"
    });
    overlay.appendChild(status);
    const showStatus = (message) => {
        status.textContent = message;
        status.style.display = message ? "block" : "none";
    };

    // 图片网格容器
    const container = document.createElement("div");
    container.className = "funcode-gallery-viewport";

    let browser;
    let closed = false;
    let operationPending = false;
    const deletedImages = [];
    const grid = new VirtualImageGrid(container, {
        getState: () => ({
            width: previewWidth, height: previewHeight, ...browser?.state(),
            busy: operationPending || refreshBtn.disabled
        }),
        getImageUrl: (path, width, height) => api.apiURL("/view?" + new URLSearchParams({
            type: browser.type, filename: path.slice(path.lastIndexOf("/") + 1), subfolder: parentOf(path),
            width, height, v: browser.list.versions[path] ?? browser.version,
        })),
        onSelect: path => {
            const value = browser.value(path);
            const previous = widget.value;
            rememberFile(widget, value);
            widget.value = value;
            widget.callback?.(value);
            node.onWidgetChanged?.(widget.name, value, previous, widget);
            node.setDirtyCanvas(true, true);
            cleanup();
        },
        onAction: (action, filename) => { runFileAction(action, filename); },
        onOpenDirectory: directory => browser.enter(directory)
    });
    overlay.appendChild(container);

    // Resize only mounted cards and preserve the first visible image.
    const updatePreviewSize = (width, height) => {
        grid.resize();
        previewWidth = normalizeSize(width, defaultWidth);
        previewHeight = normalizeSize(height, defaultHeight);
        widthInput.value = String(previewWidth);
        heightInput.value = String(previewHeight);
        widthRange.value = String(previewWidth);
        heightRange.value = String(previewHeight);
        sizeRange.value = String(previewWidth);
        localStorage.setItem(storageKeyWidth, String(previewWidth));
        localStorage.setItem(storageKeyHeight, String(previewHeight));
    };

    const applySize = () => {
        updatePreviewSize(widthInput.value, heightInput.value);
    };

    applyBtn.onclick = applySize;
    widthRange.addEventListener("input", (e) => {
        const value = e.target.value;
        widthInput.value = value;
        updatePreviewSize(value, heightInput.value);
    });
    heightRange.addEventListener("input", (e) => {
        const value = e.target.value;
        heightInput.value = value;
        updatePreviewSize(widthInput.value, value);
    });
    widthInput.addEventListener("input", (e) => {
        widthRange.value = e.target.value;
    });
    heightInput.addEventListener("input", (e) => {
        heightRange.value = e.target.value;
    });
    widthInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") applySize();
    });
    heightInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") applySize();
    });

    sizeRange.addEventListener("input", (e) => {
        const ratio = getCurrentRatio();
        const w = normalizeSize(e.target.value, defaultWidth);
        const h = normalizeSize(Math.round(w / (ratio || 1)), defaultHeight);
        updatePreviewSize(w, h);
    });

    const renderNavigation = () => {
        breadcrumbs.innerHTML = "";
        upBtn.hidden = browser.recent;
        if (browser.recent) return;
        const currentDirectory = browser.list.directory;
        const parts = currentDirectory ? currentDirectory.split("/") : [];
        for (let index = 0; index <= parts.length; index++) {
            if (index) {
                const separator = document.createElement("span");
                separator.textContent = "/";
                breadcrumbs.appendChild(separator);
            }
            const button = document.createElement("button");
            const path = parts.slice(0, index).join("/");
            button.textContent = index ? parts[index - 1] : browser.type;
            button.title = path || browser.type;
            button.dataset.directory = path;
            button.style.cssText = refreshBtn.style.cssText;
            if (index === parts.length) button.setAttribute("aria-current", "location");
            button.onclick = () => browser.enter(path);
            breadcrumbs.appendChild(button);
        }
        upBtn.disabled = !currentDirectory || refreshBtn.disabled;
    };

    const setBusy = (busy) => {
        refreshBtn.disabled = busy;
        undoBtn.disabled = busy;
        refreshBtn.textContent = busy ? "Refreshing…" : "Refresh";
        renderNavigation();
        updateUndoButton();
        grid.setBusy(busy);
    };

    // 同步当前图中引用同一个 input 文件的加载图片节点。
    const syncImageWidgets = (oldName, newName) => {
        const nodes = new Set([node, ...(app.graph?._nodes || [])]);
        for (const current of nodes) {
            if (!["LoadImageFunCodeNode", "LoadImage"].includes(current.comfyClass)) continue;
            const image = current.widgets?.find(w => w.name === "image");
            if (!image) continue;
            if (Array.isArray(image.options?.values)) {
                const values = image.options.values.filter(name => name !== oldName);
                if (newName && !values.includes(newName)) values.push(newName);
                image.options.values = values.sort();
            }
            if (oldName && image.value === oldName) {
                image.value = newName || "";
                if (newName && image.callback) {
                    try { image.callback(newName); }
                    catch (error) { console.warn("FunCode gallery: image preview callback failed", error); }
                } else if (!newName) {
                    clearImagePreview(current);
                }
            }
            current.setDirtyCanvas?.(true, true);
        }
    };

    const updateUndoButton = () => {
        undoBtn.hidden = browser.readOnly || deletedImages.length === 0;
        undoBtn.title = deletedImages.length ? `Restore: ${deletedImages[deletedImages.length - 1].filename}` : "";
    };

    const runFileAction = async (action, filename) => {
        if (closed || operationPending || refreshBtn.disabled || browser.readOnly) return;
        const { list } = browser;
        const mtimeCache = list.mtimes;
        let payload;
        if (action === "rename") {
            const basename = filename.slice(filename.lastIndexOf("/") + 1);
            const dot = basename.lastIndexOf(".");
            const stem = window.prompt(`Rename image (keep ${basename.slice(dot)}):`, basename.slice(0, dot));
            if (stem === null) return;
            if (!stem.trim()) { showStatus("Please enter a filename."); return; }
            const newName = stem.trim() + basename.slice(dot);
            if (newName === basename) return;
            payload = { filename, new_name: newName };
        } else if (action === "delete") {
            if (!window.confirm(`Move "${filename}" to recoverable trash?\nSaved workflows referencing this file will need another image.`)) return;
            payload = { filename };
        } else if (action === "restore" && deletedImages.length) {
            payload = { token: deletedImages[deletedImages.length - 1].token };
        } else {
            return;
        }

        operationPending = true;
        browser.lock(true);
        showStatus("Updating image file…");
        try {
            // Do not abort a mutation on close: the server may already have committed it.
            const res = await api.fetchApi(`/funcode/input_image/${action}`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || `File operation failed (${res.status})`);
            if (typeof data?.filename !== "string" || (action === "delete" && typeof data.token !== "string")) {
                throw new Error("Invalid file operation response. Click Refresh to reload the image list.");
            }
            let message;
            if (action === "rename") {
                list.files = list.files.map(name => name === filename ? data.filename : name).sort();
                mtimeCache[data.filename] = data.mtime ?? mtimeCache[filename] ?? 0;
                delete mtimeCache[filename];
                syncImageWidgets(filename, data.filename);
                message = `Renamed to "${data.filename}". Saved workflows using the old name must be updated.`;
            } else if (action === "delete") {
                list.files = list.files.filter(name => name !== filename);
                delete mtimeCache[filename];
                deletedImages.push({ filename, token: data.token });
                syncImageWidgets(filename, null);
                message = `Moved "${filename}" to input/.funcode-trash. Use Undo Delete to restore. Select another image if needed.`;
            } else {
                deletedImages.pop();
                if (parentOf(data.filename) === list.directory) {
                    list.files = [...new Set([...list.files, data.filename])].sort();
                    mtimeCache[data.filename] = data.mtime ?? 0;
                }
                syncImageWidgets(null, data.filename);
                message = `Restored "${data.filename}".`;
            }
            if (!closed) {
                delete list.versions[filename];
                browser.version++;
                browser.updateOptions();
                browser.showFiles({ renamedFrom: action === "rename" ? filename : null, renamedTo: data.filename });
                showStatus(message);
            }
        } catch (error) {
            console.error("FunCode gallery: file operation failed", error);
            if (!closed) showStatus(error.message || "File operation failed. Click Refresh to retry.");
        } finally {
            operationPending = false;
            if (!closed) browser.lock(false);
        }
    };

    undoBtn.onclick = () => runFileAction("restore");

    browser = new GalleryBrowser({
        widget, kind: "images", role: "image", navigation, grid,
        filter: filterInput, sort: sortSelect, status: showStatus, busy: setBusy,
    });
    refreshBtn.onclick = () => browser.load();
    upBtn.onclick = () => browser.enter(parentOf(browser.list.directory));

    // 清理事件、请求、动画帧和尺寸观察器。
    const cleanup = () => {
        closed = true;
        browser.dispose();
        if (document.body.contains(overlay)) document.body.removeChild(overlay);
        document.removeEventListener("keydown", escListener);
    };

    closeBtn.onclick = cleanup;

    const escListener = (e) => {
        if (e.key === "Escape") {
            cleanup();
        }
    };
    document.addEventListener("keydown", escListener);

    renderNavigation();
    updatePreviewSize(previewWidth, previewHeight);

    if (!browser.readOnly) {
        const values = widget.options.values ?? [];
        browser.list.files = values.filter(name => name && !name.endsWith(" [output]") &&
            parentOf(name) === browser.list.directory);
        browser.showFiles();
    }
    document.body.appendChild(overlay);
    browser.open();
    requestAnimationFrame(() => {
        if (document.body.contains(overlay)) {
            filterInput.focus({ preventScroll: true });
        }
    });
}
