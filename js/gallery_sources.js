import { api } from "../../scripts/api.js";

export const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const basename = path => path.slice(path.lastIndexOf("/") + 1);
const titles = { input: "Input", output: "Output", recent: "最近生成" };

export function mediaFile(value) {
    if (!value || typeof value !== "string") return null;
    const type = value.endsWith(" [output]") ? "output" : "input";
    const path = value.replace(/ \[(input|output)\]$/, "");
    return { type, filename: basename(path), subfolder: parentOf(path) };
}

export const mediaPath = media => media.subfolder ? media.subfolder + "/" + media.filename : media.filename;

// Keep runtime stamps out of workflow JSON. A refresh only reloads a preview if
// its own file changed, never just because another render became the newest.
const previews = new WeakMap();
export function rememberVersion(widget, version) {
    previews.set(widget, { value: widget.value, version });
}

// Output is never enumerated in the node schema. Add only the actual selection locally.
export function rememberFile(widget, path = widget.value) {
    if (path && Array.isArray(widget.options?.values) && !widget.options.values.includes(path)) {
        widget.options.values = [...widget.options.values, path];
    }
}

export function keepGalleryFiles(node, widgets) {
    const restore = () => {
        for (const widget of widgets) {
            if (mediaFile(widget.value)?.type === "output") rememberFile(widget);
        }
    };
    const configure = node.onConfigure;
    node.onConfigure = function () {
        const result = configure?.apply(this, arguments);
        restore();
        return result;
    };
    const refresh = node.refreshComboInNode;
    node.refreshComboInNode = function () {
        const result = refresh?.apply(this, arguments);
        // ComfyUI replaces combo options immediately after calling the node hook.
        queueMicrotask(restore);
        return result;
    };
}

function history(key) {
    try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (["input", "output", "recent"].includes(saved?.source)) return saved;
    } catch { /* Storage is optional. */ }
    return {};
}

function emptyList(directory) {
    return { directory, files: [], directories: [], mtimes: {}, versions: {} };
}

export class GalleryBrowser {
    constructor({ widget, kind, role, navigation, grid, filter, sort, status, busy, changed }) {
        Object.assign(this, { widget, kind, grid, filter, sort, status, busy, changed });
        this.key = "FunCode.OpenGallery." + role;
        this.memory = history(this.key);
        const selected = mediaFile(widget.value);
        this.source = selected?.type ?? this.memory.source ?? (role.startsWith("compare.") ? "recent" : "input");
        this.list = emptyList(selected?.subfolder ?? this.directoryFor(this.source));
        this.version = Date.now();
        this.group = document.createElement("div");
        this.group.className = "funcode-gallery-sources";
        this.group.setAttribute("role", "group");
        this.group.setAttribute("aria-label", "图库来源");
        this.tabs = Object.keys(titles).map(source => {
            const tab = document.createElement("button");
            tab.type = "button";
            tab.dataset.source = source;
            tab.textContent = titles[source];
            tab.onclick = () => {
                if (this.locked || source === this.source) return;
                this.load({ source, directory: this.directoryFor(source), restore: true, preservePosition: false });
            };
            this.group.appendChild(tab);
            return tab;
        });
        this.note = document.createElement("span");
        this.note.className = "funcode-gallery-origin";
        this.more = document.createElement("button");
        this.more.type = "button";
        this.more.dataset.action = "more";
        this.more.textContent = "加载更多";
        this.more.onclick = () => this.load({ more: true, reuse: true });
        this.group.appendChild(this.note);
        this.group.appendChild(this.more);
        navigation.appendChild(this.group);
        this.controls();

        filter.addEventListener("input", () => {
            clearTimeout(this.timer);
            this.more.disabled = true;
            this.timer = setTimeout(() => this.refine(), 120);
        });
        sort.addEventListener("change", () => this.refine());
    }

    get type() { return this.source === "input" ? "input" : "output"; }
    get readOnly() { return this.source !== "input"; }
    get recent() { return this.source === "recent"; }
    get selected() {
        const media = mediaFile(this.widget.value);
        return media?.type === this.type ? mediaPath(media) : null;
    }

    directoryFor(source) {
        return source === "recent" ? "" : this.memory[source] || "";
    }

    value(path) {
        return this.readOnly ? path + " [output]" : path;
    }

    state() {
        return {
            source: this.source, type: this.type, selected: this.selected, readOnly: this.readOnly,
            recent: this.recent, mtimes: this.list.mtimes, versions: this.list.versions, version: this.version,
        };
    }

    controls() {
        for (const tab of this.tabs) {
            tab.setAttribute("aria-pressed", String(tab.dataset.source === this.source));
            tab.disabled = !!this.locked;
        }
        const count = this.list.files.length;
        this.note.textContent = this.recent ? "只读 · " + count + " / " + (this.list.total ?? count)
            : this.readOnly ? "只读" : "";
        this.note.hidden = !this.readOnly;
        this.more.hidden = !this.recent || !(count < this.list.total);
        this.more.disabled = !!this.controller;
    }

    lock(active) {
        this.locked = active;
        this.busy(active);
        this.controls();
    }

    open() {
        return this.load({ restore: true, preservePosition: false, locate: true });
    }

    enter(directory) {
        return this.load({ directory, preservePosition: false });
    }

    refine() {
        clearTimeout(this.timer);
        if (this.recent && this.controller && !this.list.snapshot) return;
        if (this.recent) this.load({ reuse: true, preservePosition: false });
        else this.showFiles({ preservePosition: false });
    }

    showFiles(options = {}) {
        if (this.closed) return;
        const { files, directories, mtimes } = this.list;
        this.controls();
        if (this.recent) {
            this.grid.setFiles(files, options);
            return;
        }
        const query = this.filter.value.trim().toLowerCase();
        const matches = path => basename(path).toLowerCase().includes(query);
        const folders = directories.filter(matches).sort((a, b) => a.localeCompare(b));
        const matchesList = files.filter(matches);
        const mode = this.sort.value.replace("ascii_", "");
        if (mode === "asc") matchesList.sort((a, b) => a.localeCompare(b));
        if (mode === "desc") matchesList.sort((a, b) => b.localeCompare(a));
        if (mode === "mtime_asc") matchesList.sort((a, b) => (mtimes[a] || 0) - (mtimes[b] || 0));
        if (mode === "mtime_desc") matchesList.sort((a, b) => (mtimes[b] || 0) - (mtimes[a] || 0));
        this.grid.setFiles([...folders.map(path => path + "/"), ...matchesList], options);
    }

    updateOptions() {
        if (this.readOnly) return;
        const { directory, files } = this.list;
        const values = this.widget.options?.values;
        if (!Array.isArray(values)) return;
        const keep = values.filter(path => !path || path.endsWith(" [output]") || parentOf(path) !== directory);
        this.widget.options.values = [...new Set([...(this.kind === "videos" ? [""] : []), ...keep, ...files])].sort();
    }

    refreshSelection(selected, locate) {
        if (!selected) return "";
        const { directory, files, versions } = this.list;
        // Absence on one page of search results does not imply deletion.
        if (this.recent && !Object.hasOwn(versions, selected)) return "";
        if (!this.recent && !locate && directory !== parentOf(selected)) return "";
        const exists = files.includes(selected);
        const previous = previews.get(this.widget);
        const version = exists ? versions[selected] : null;
        if (previous && previous.value === this.widget.value && version !== undefined && previous.version !== version) {
            rememberVersion(this.widget, version);
            this.widget.callback?.(this.widget.value);
        }
        return !exists && locate ? "找不到 " + titles[this.type] + " / " + selected + "，请重新选择。" : "";
    }

    async read(directory, reuse, more, signal) {
        let path = "/funcode/input_" + this.kind + "?directory=" + encodeURIComponent(directory);
        if (this.readOnly) path += "&type=" + this.source;
        if (this.recent) {
            const params = new URLSearchParams({
                q: this.filter.value.trim(), sort: this.sort.value.replace("ascii_", ""),
                offset: more ? this.list.files.length : 0,
            });
            if (reuse && this.list.snapshot) params.set("snapshot", this.list.snapshot);
            path += "&" + params;
        }
        const response = await api.fetchApi(path, { cache: "no-store", signal });
        const data = await response.json();
        if (!response.ok) {
            const error = new Error(data?.error || "Gallery request failed (" + response.status + ")");
            error.status = response.status;
            throw error;
        }
        const validPath = p => typeof p === "string" && p && !p.endsWith("/") &&
            (this.recent || parentOf(p) === directory);
        if ((data?.type ?? "input") !== this.source || data.directory !== directory ||
            !Array.isArray(data.files) || !data.files.every(validPath) ||
            !Array.isArray(data.directories) || !data.directories.every(validPath)) {
            throw new Error("图库响应与来源不符，请检查 ComfyUI 后端是否已更新。");
        }
        return data;
    }

    async load({ source = this.source, directory = this.list.directory, restore = false,
        preservePosition = true, more = false, reuse = false, locate = false } = {}) {
        if (this.closed || this.locked || (this.controller && source === this.source && !reuse)) return;
        clearTimeout(this.timer);
        this.controller?.abort();
        this.controller = new AbortController();
        const { signal } = this.controller;
        const switching = this.source !== source;
        if (switching) {
            this.source = source;
            this.list = emptyList(directory);
            this.filter.value = "";
            if (this.recent) this.sort.value = "mtime_desc";
            this.grid.setFiles([], { preservePosition: false });
        }
        if (this.recent && !reuse) this.list.snapshot = null;
        this.busy(true);
        this.controls();
        this.status(this.recent ? "正在读取最近生成的文件…" : "Loading " + source + " " + this.kind + "…");
        try {
            let data;
            const query = this.filter.value, order = this.sort.value;
            try {
                data = await this.read(directory, reuse, more, signal);
            } catch (error) {
                if (signal.aborted || !restore || !directory || ![400, 403, 404].includes(error.status)) throw error;
                directory = "";
                data = await this.read("", false, false, signal);
            }
            if (signal.aborted) return;
            if (this.recent && (query !== this.filter.value || order !== this.sort.value)) {
                // Reuse the first scan if the user typed while it was in flight.
                this.list.snapshot = data.snapshot;
                return this.load({ reuse: true, preservePosition: false });
            }
            if (directory !== this.list.directory) this.filter.value = "";
            let warning = "";
            if (!data.mtimes || typeof data.mtimes !== "object" || Array.isArray(data.mtimes)) {
                data.mtimes = {};
                warning = "The modification times could not be loaded. Click Refresh to retry.";
            }
            data.versions ??= {};
            if (more) {
                data.files = [...this.list.files, ...data.files];
                data.mtimes = { ...this.list.mtimes, ...data.mtimes };
                data.versions = { ...this.list.versions, ...data.versions };
            }
            this.list = data;
            this.memory.source = source;
            if (!this.recent) this.memory[source] = directory;
            try { localStorage.setItem(this.key, JSON.stringify(this.memory)); } catch { /* Optional. */ }
            this.version = Math.max(Date.now(), this.version + 1);
            this.updateOptions();
            const selected = this.selected;
            warning = this.refreshSelection(selected, locate) || warning;
            this.showFiles({ preservePosition, locate: locate ? selected : null });
            this.changed?.(data);
            const empty = this.recent ? "没有匹配的生成结果。" : "No " + this.kind + " or folders in this directory.";
            this.status(warning || (data.files.length || data.directories.length ? "" : empty));
        } catch (error) {
            if (!signal.aborted) this.status("Could not refresh " + this.kind + ". " + error.message);
        } finally {
            if (!signal.aborted) {
                this.controller = null;
                this.busy(false);
                this.controls();
            }
        }
    }

    dispose() {
        this.closed = true;
        clearTimeout(this.timer);
        this.controller?.abort();
        this.grid.dispose();
    }
}
