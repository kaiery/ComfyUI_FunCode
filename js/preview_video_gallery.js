import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { VirtualImageGrid } from "./preview_image_grid.js";

const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const basename = path => path.slice(path.lastIndexOf("/") + 1);
const storage = "FunCode.PreviewVideoFunCodeNode.";
const clamp = value => Math.min(1024, Math.max(64, Math.round(Number(value) || 280)));

export function clearVideoPreview(node) {
    delete app.nodeOutputs[node.id];
    node.images = undefined;
    node.videoContainer?.querySelector("video")?.pause();
    node.videoContainer?.replaceChildren();
    node.videoContainer = undefined;
    const player = node.widgets?.find(widget => widget.type === "video");
    if (player) {
        const atMinimum = Math.abs(player.computedHeight - player.computeLayoutSize?.(node).minHeight) < 1;
        node.removeWidget(player);
        if (atMinimum) node.setSize([node.size[0], node.computeSize()[1]]);
    }
    node.setDirtyCanvas(true, true);
}

function selectFile(node, widget, value) {
    const previous = widget.value;
    widget.value = value;
    widget.callback?.(value);
    node.onWidgetChanged?.(widget.name, value, previous, widget);
    node.setDirtyCanvas(true, true);
}

function syncFiles(node, oldPath, newPath) {
    const nodes = new Set([node, ...(node.graph?._nodes ?? app.graph?._nodes ?? [])]);
    for (const current of nodes) {
        if (!["PreviewVideoFunCodeNode", "VideoCompareFunCodeNode", "LoadVideo"].includes(current.comfyClass)) continue;
        const names = current.comfyClass === "VideoCompareFunCodeNode" ? ["file_a", "file_b"] : ["file"];
        for (const file of current.widgets?.filter(w => names.includes(w.name)) ?? []) {
            if (Array.isArray(file.options?.values)) {
                const values = file.options.values.filter(path => path !== oldPath);
                if (newPath && !values.includes(newPath)) values.push(newPath);
                file.options.values = values.sort();
            }
            if (oldPath && file.value === oldPath) {
                selectFile(current, file, newPath || "");
                if (!newPath && current.comfyClass === "LoadVideo") clearVideoPreview(current);
            }
        }
    }
}

// 缩略图沿用图库的虚拟网格。只给当前悬停卡片创建一个静音播放器。
class VideoGrid extends VirtualImageGrid {
    createCard(filename) {
        const card = super.createCard(filename);
        if (filename.endsWith("/")) return card;
        card.img.onerror = () => {
            card.img.onerror = null;
            card.img.removeAttribute("src");
            card.img.alt = "Preview unavailable";
        };
        card.item.addEventListener("pointerenter", event => {
            if (event.pointerType === "touch" || this.getState().busy) return;
            this.stopPreview();
            this.hoverTimer = setTimeout(() => {
                if (!card.item.isConnected || this.disposed) return;
                const player = document.createElement("video");
                this.player = player;
                player.muted = player.loop = player.playsInline = true;
                player.style.cssText = "position:absolute;top:10px;pointer-events:none;object-fit:contain;background:#222;visibility:hidden";
                player.style.width = card.img.style.width;
                player.style.height = card.img.style.height;
                player.onplaying = () => { player.style.visibility = "visible"; };
                player.src = api.apiURL(`/view?${new URLSearchParams({
                    type: "input", filename: basename(filename), subfolder: parentOf(filename),
                    v: this.getState().version,
                })}`);
                card.item.insertBefore(player, card.img.nextSibling);
                player.play().catch(() => { if (this.player === player) this.stopPreview(); });
            }, 250);
        });
        card.item.addEventListener("pointerleave", () => this.stopPreview());
        return card;
    }

    stopPreview() {
        clearTimeout(this.hoverTimer);
        if (!this.player) return;
        this.player.pause();
        this.player.removeAttribute("src");
        this.player.load();
        this.player.remove();
        this.player = null;
    }

    render() {
        super.render();
        if (this.player && !this.player.isConnected) this.stopPreview();
    }

    dispose() {
        this.stopPreview();
        super.dispose();
    }
}

async function request(path, options) {
    const response = await api.fetchApi(path, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Video request failed (${response.status})`);
    return data;
}

export function openVideoGallery(node, file) {
    const dialog = document.createElement("dialog");
    dialog.className = "funcode-video-gallery";
    // 固定模板和独立样式。目录名、文件名及提示始终通过 textContent 设置。
    dialog.innerHTML = `
        <style>
            .funcode-video-gallery[open] {
                display:flex; flex-direction:column; box-sizing:border-box; gap:12px; padding:20px;
                width:100%; height:100%; max-width:none; max-height:none; margin:0;
                color:#fff; border:0; background:rgba(0,0,0,.85); font:13px sans-serif;
            }
            .funcode-video-gallery :is(header, section, label, nav, .video-gallery-path) {display:flex; align-items:center; flex-wrap:wrap; gap:8px}
            .funcode-video-gallery header {justify-content:space-between; gap:12px}
            .funcode-video-gallery h2 {margin:0; font-size:21px}
            .funcode-video-gallery :is(header,nav) :is(button,select,input:not([type="range"])) {
                background:#222; color:#fff; border:1px solid #555; border-radius:4px; padding:6px 8px; font:13px sans-serif;
            }
            .funcode-video-gallery :is(header,nav) button {cursor:pointer; background:#444; padding:6px 12px; border:0}
            .funcode-video-gallery :is(header,nav) button:disabled {opacity:.55; cursor:default}
            .funcode-video-gallery header button[data-action="apply"] {background:#35853a}
            .funcode-video-gallery nav button[data-action="upload"] {background:#30557a}
            .funcode-video-gallery nav .video-gallery-path {flex:1; min-width:120px}
            .funcode-video-gallery input[type="range"] {width:120px}
            .funcode-video-gallery input[type="number"] {width:72px}
            .funcode-video-gallery input[type="search"] {width:140px}
            .funcode-video-gallery nav button {overflow:hidden; white-space:nowrap; text-overflow:ellipsis; max-width:100%}
            .funcode-video-gallery nav [aria-current] {color:#ade2b1}
            .funcode-video-gallery [role="status"]:empty {display:none}
            @media(max-width:1390px) {
                .funcode-video-gallery header section {order:1; flex-basis:100%}
                .funcode-video-gallery input[type="range"] {width:94px}
            }
        </style>
        <header>
            <h2>Video Gallery</h2>
            <section>
                <label>W <input type="range" aria-label="Width"></label><input type="number" aria-label="Width in pixels">
                <label>H <input type="range" aria-label="Height"></label><input type="number" aria-label="Height in pixels">
                <button data-action="apply">Apply</button>
                <label>Size <input type="range" aria-label="Size"></label>
                <select aria-label="Sort">
                    <option value="mtime_desc">Sort: Modified (newest first)</option>
                    <option value="default">Sort: Filename (original)</option>
                    <option value="asc">Sort: ASCII A→Z</option>
                    <option value="desc">Sort: ASCII Z→A</option>
                    <option value="mtime_asc">Sort: Modified (oldest first)</option>
                </select>
                <input type="search" placeholder="Filter" aria-label="Filter">
                <button data-action="refresh">Refresh</button>
            </section>
            <button data-action="close">Close (Esc)</button>
        </header>
        <nav aria-label="Input directory navigation">
            <div class="video-gallery-path"></div>
            <button data-action="restore" hidden>Undo Delete</button>
            <input type="file" hidden>
            <button data-action="upload" title="Upload a video to the current input folder">Upload Video</button>
        </nav>
        <div role="status"></div>
        <div class="funcode-gallery-viewport"></div>
    `;
    const find = selector => dialog.querySelector(selector);
    const action = name => find(`button[data-action="${name}"]`);
    const [widthRange, heightRange, sizeRange] = dialog.querySelectorAll('input[type="range"]');
    const [widthInput, heightInput] = dialog.querySelectorAll('input[type="number"]');
    const sort = find("select");
    const filter = find('input[type="search"]');
    const picker = find('input[type="file"]');
    const nav = find(".video-gallery-path");
    const undo = action("restore");
    const status = find('[role="status"]');
    const controller = new AbortController();
    const deleted = [];
    let listing = { directory: "", files: [], directories: [], mtimes: {} };
    let busy = false;
    let closed = false;
    let timer;
    let version = 0;
    let width = clamp(localStorage.getItem(storage + "previewWidth"));
    let height = clamp(localStorage.getItem(storage + "previewHeight"));

    const grid = new VideoGrid(find(".funcode-gallery-viewport"), {
        getState: () => ({ width, height, selected: file.value, busy, version }),
        getImageUrl: filename => api.apiURL(`/funcode/input_video/thumbnail?${new URLSearchParams({
            filename, v: version,
        })}`),
        onSelect: filename => {
            selectFile(node, file, filename);
            dialog.close();
        },
        onOpenDirectory: path => load(path, false),
        onAction: (operation, filename) => mutate(operation, filename),
    });

    function resize(w, h) {
        grid.stopPreview();
        grid.resize();
        width = clamp(w);
        height = clamp(h);
        widthRange.value = widthInput.value = sizeRange.value = width;
        heightRange.value = heightInput.value = height;
        localStorage.setItem(storage + "previewWidth", width);
        localStorage.setItem(storage + "previewHeight", height);
    }
    for (const input of [widthInput, widthRange, heightInput, heightRange, sizeRange]) {
        input.min = 64;
        input.max = 1024;
    }
    for (const [range, input] of [[widthRange, widthInput], [heightRange, heightInput]]) {
        input.oninput = () => { range.value = input.value; };
        input.onkeydown = event => { if (event.key === "Enter") resize(widthInput.value, heightInput.value); };
        range.oninput = () => resize(widthRange.value, heightRange.value);
    }
    sizeRange.oninput = () => resize(sizeRange.value, sizeRange.value * height / width);
    action("apply").onclick = () => resize(widthInput.value, heightInput.value);

    function showFiles(options = {}) {
        const query = filter.value.trim().toLowerCase();
        const matches = path => basename(path).toLowerCase().includes(query);
        const folders = listing.directories.filter(matches).sort((a, b) => a.localeCompare(b));
        const files = listing.files.filter(matches);
        const { mtimes } = listing;
        if (sort.value === "asc") files.sort((a, b) => a.localeCompare(b));
        if (sort.value === "desc") files.sort((a, b) => b.localeCompare(a));
        if (sort.value === "mtime_asc") files.sort((a, b) => mtimes[a] - mtimes[b]);
        if (sort.value === "mtime_desc") files.sort((a, b) => mtimes[b] - mtimes[a]);
        grid.setFiles([...folders.map(path => path + "/"), ...files], options);
    }

    function navigation() {
        nav.replaceChildren();
        const { directory } = listing;
        const addButton = (name, path) => {
            const button = document.createElement("button");
            button.textContent = name;
            button.title = path || "input";
            button.disabled = busy || (name === "Up" && !directory);
            button.onclick = () => load(path, false);
            nav.append(button);
            return button;
        };
        addButton("Up", parentOf(directory));
        let current = addButton("input", "");
        let path = "";
        for (const part of directory.split("/").filter(Boolean)) {
            path = path ? `${path}/${part}` : part;
            nav.append(" / ");
            current = addButton(part, path);
        }
        current.setAttribute("aria-current", "location");
    }

    function setBusy(value) {
        busy = value;
        if (busy) grid.stopPreview();
        grid.setBusy(busy);
        action("refresh").disabled = undo.disabled = busy;
        action("upload").disabled = busy || !listing.extensions;
        undo.hidden = !deleted.length;
        undo.title = deleted.length ? `Restore: ${deleted.at(-1).filename}` : "";
        navigation();
    }

    async function load(directory = listing.directory, preservePosition = true) {
        if (closed || busy) return;
        setBusy(true);
        status.textContent = "Loading input videos…";
        try {
            const data = await request(`/funcode/input_videos?directory=${encodeURIComponent(directory)}`, {
                cache: "no-store", signal: controller.signal,
            });
            if (closed) return;
            if (directory !== listing.directory) filter.value = "";
            listing = data;
            picker.accept = data.extensions.join(",");
            version = Date.now();
            const values = file.options?.values;
            if (Array.isArray(values)) {
                file.options.values = [...new Set(["", ...values.filter(p => parentOf(p) !== directory), ...data.files])].sort();
            }
            showFiles({ preservePosition });
            status.textContent = data.files.length || data.directories.length ? "" : "No videos or folders in this directory.";
        } catch (error) {
            if (!closed) status.textContent = `Could not refresh videos. ${error.message}`;
        } finally {
            if (!closed) setBusy(false);
        }
    }

    // 交给 ComfyUI 自带的上传接口处理同名文件，不允许覆盖。
    action("upload").onclick = () => picker.click();
    picker.onchange = async () => {
        const video = picker.files[0];
        picker.value = "";
        if (!video || busy || closed) return;
        if (!listing.extensions.some(ext => video.name.toLowerCase().endsWith(ext))) {
            status.textContent = "Please select a supported video file.";
            return;
        }
        const body = new FormData();
        body.append("image", video);
        body.append("type", "input");
        body.append("subfolder", listing.directory);
        setBusy(true);
        status.textContent = "Uploading video…";
        try {
            const response = await api.fetchApi("/upload/image", { method: "POST", body, signal: controller.signal });
            if (!response.ok) throw new Error(`Upload failed (${response.status}). Check the file size and server log.`);
            const { name, subfolder } = await response.json();
            if (closed || controller.signal.aborted) return;
            const path = subfolder ? `${subfolder}/${name}` : name;
            syncFiles(node, null, path);
            selectFile(node, file, path);
            dialog.close();
        } catch (error) {
            if (!closed) status.textContent = error.message;
        } finally {
            if (!closed) setBusy(false);
        }
    };

    async function mutate(operation, filename) {
        if (closed || busy) return;
        grid.stopPreview();
        let payload = { filename };
        if (operation === "rename") {
            const name = basename(filename);
            const dot = name.lastIndexOf(".");
            const stem = window.prompt(`Rename video (keep ${name.slice(dot)}):`, name.slice(0, dot));
            if (stem === null) return;
            if (!stem.trim()) { status.textContent = "Please enter a filename."; return; }
            payload.new_name = stem.trim() + name.slice(dot);
            if (payload.new_name === name) return;
        } else if (operation === "delete") {
            if (!window.confirm(`Move "${filename}" to recoverable trash?\nSaved workflows referencing this file will need another video.`)) return;
        } else if (operation === "restore" && deleted.length) {
            payload = { token: deleted.at(-1).token };
        } else return;

        setBusy(true);
        status.textContent = "Updating video file…";
        try {
            // 关闭弹窗时，已提交的文件操作仍需要完成并更新画布引用。
            const data = await request(`/funcode/input_video/${operation}`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
            });
            const newPath = operation === "delete" ? null : data.filename;
            if (operation === "delete") deleted.push(data);
            if (operation === "restore") deleted.pop();
            syncFiles(node, filename, newPath);
            if (closed) return;
            listing.files = listing.files.filter(path => path !== filename);
            delete listing.mtimes[filename];
            if (newPath && parentOf(newPath) === listing.directory) {
                listing.files.push(newPath);
                listing.files.sort();
                listing.mtimes[newPath] = data.mtime;
            }
            showFiles({ renamedFrom: filename, renamedTo: newPath });
            status.textContent = {
                rename: `Renamed to "${data.filename}". Update saved workflows using the old name.`,
                delete: `Moved "${data.filename}" to input/.funcode-trash. Use Undo Delete to restore.`,
                restore: `Restored "${data.filename}".`,
            }[operation];
        } catch (error) {
            status.textContent = error.message;
        } finally {
            if (!closed) setBusy(false);
        }
    }

    filter.oninput = () => {
        clearTimeout(timer);
        timer = setTimeout(() => showFiles({ preservePosition: false }), 120);
    };
    sort.onchange = () => showFiles({ preservePosition: false });
    undo.onclick = () => mutate("restore");
    action("refresh").onclick = () => load();
    action("close").onclick = () => dialog.close();
    dialog.addEventListener("close", () => {
        closed = true;
        controller.abort();
        clearTimeout(timer);
        grid.dispose();
        dialog.remove();
    }, { once: true });

    document.body.append(dialog);
    dialog.showModal();
    resize(width, height);
    load();
    filter.focus({ preventScroll: true });
}
