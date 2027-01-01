import { app } from "../../../scripts/app.js";
import { branches, directoryTree, filterModels, keyOf, modelText } from "./catalog.js";
import { button, copyText, icon, mediaUrl, post, request } from "./media.js";
import { ModelGrid } from "./model_card.js";
import { baseFilter } from "./base_filter.js";
import { openEditor } from "./editor.js";
import { galleryEvents, loadSettings, openSettings, settings } from "./settings.js";

const labels = { loras: "LoRA", checkpoints: "Checkpoint", diffusion_models: "扩散模型", embeddings: "Embedding" };
const storageKey = tab => "FunCode.ModelGallery.v1." + tab;
const scaleKey = storageKey("cardScale");

function preferences(tab) {
    try {
        return JSON.parse(localStorage.getItem(storageKey(tab))) || {};
    } catch {
        return {};
    }
}

export function openModelGallery({ added, onUse, onRemove, onClose, replacing, allowed = "loras" }) {
    const single = allowed !== "loras";
    const initialTab = allowed === "diffusion_models" ? "checkpoints" : allowed;
    const restricted = single && initialTab === "checkpoints";
    const tabs = { loras: labels.loras, checkpoints: restricted ? labels[allowed] : labels.checkpoints,
        embeddings: labels.embeddings };
    const preferenceKey = key => restricted && key === initialTab ? "picker." + allowed : key;
    const incompatible = single ? "此节点仅可选择 " + labels[allowed] : "此类别无法加入 LoRA 栈";
    const host = document.createElement("div");
    host.className = "funcode-model-gallery";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./gallery.css", import.meta.url).href}">
        <dialog aria-label="模型库" hidden>
            <header>
                <strong>模型库</strong>
                <nav>${Object.entries(tabs).map(([key, name]) => `<button data-tab="${key}">${name}</button>`).join("")}</nav>
                <span class="spacer"></span>
                <button id="settings" title="模型库设置" aria-label="模型库设置">${icon("settings")}设置</button>
                ${button("close", "close", "关闭")}
            </header>
            <aside><h3>目录</h3><div id="tree"></div></aside>
            <main>
                <div class="filters">
                    <label class="search">${icon("search")}<input type="search" aria-label="搜索模型名称或路径"></label>
                    <select id="scope" aria-label="搜索范围">
                        <option value="current">当前目录</option><option value="all">全部目录</option>
                    </select>
                    <label id="extended" title="同时搜索正式名称、版本和触发词"><input type="checkbox">扩展搜索</label>
                    <label class="size">卡片大小
                        <input id="size" type="range" min="75" max="175" step="5" value="100" aria-label="卡片大小">
                    </label>
                    <button id="reset-size" title="恢复默认卡片大小" aria-label="恢复默认卡片大小">100%</button>
                    <label id="added"><input type="checkbox">已添加</label>
                    <button id="locate" hidden title="清除筛选并定位已选模型">${icon("tick")}定位已选</button>
                    <select id="order" aria-label="排序">
                        <option value="asc">名称 ↑</option><option value="desc">名称 ↓</option>
                        <option value="new">最近修改</option><option value="old">最早修改</option>
                    </select>
                    ${button("refresh", "refresh", "刷新模型列表")}
                </div>
                <div class="summary">
                    <span id="location"></span><span id="total"></span>
                    <div class="base-filter" hidden>
                        <button id="base-toggle" aria-expanded="false" aria-controls="bases"><span>基础模型</span>${icon("right")}</button>
                        ${button("clear-base", "close", "清除基础模型筛选")}
                        <div id="bases" hidden>
                            <div id="base-status" role="status"></div><div id="base-list"></div>
                        </div>
                    </div>
                    <button id="favorites" aria-pressed="false">${icon("star")}仅收藏</button>
                    <span id="base-progress" role="status"></span>
                    <span id="mode"></span>
                </div>
                <div class="results"><div id="viewport" tabindex="-1" aria-label="模型列表"></div><div id="empty" role="status"></div></div>
            </main>
            <output hidden></output>
        </dialog>`;
    const get = selector => root.querySelector(selector);
    const dialog = get("dialog"), tree = get("#tree"), viewport = get("#viewport");
    const search = get("input[type=search]"), scope = get("#scope"), order = get("#order");
    const extended = get("#extended input");
    const onlyAdded = get("#added input"), empty = get("#empty"), toast = get("output");
    const size = get("#size"), resetSize = get("#reset-size");
    const favorites = get("#favorites"), locate = get("#locate");
    const base = baseFilter(dialog, apply, drawResults);
    try { size.value = localStorage.getItem(scaleKey) || size.defaultValue; } catch { /* storage disabled */ }
    const state = {
        width: 168, height: 218, scale: size.valueAsNumber / 100, allowed, single,
        // Map catalog spelling to the exact path saved in the workflow.
        added: new Map(added.map(path => [path, path])), index: new Map(), busy: true,
    };
    let tab, directory, expanded, items, treeRoot, controller, selectedKey, closed = false;
    const lifetime = new AbortController();
    let toastTimer, searchTimer;
    function notice(message) {
        clearTimeout(toastTimer);
        toast.textContent = message;
        toast.hidden = false;
        toastTimer = setTimeout(() => { toast.hidden = true; }, 1800);
    }

    function select(key) {
        const item = state.index.get(key);
        if (item.kind !== allowed) return notice(incompatible);
        if (!single && state.added.has(item.path) && (replacing || !onRemove)) return notice("已在列表中");
        state.pending = state.pending === key ? null : key;
        grid.updateCards();
    }

    function dismissConfirmation() {
        // Buttons hide and virtual cards can be recycled. Keep Escape in the dialog.
        viewport.focus({ preventScroll: true });
        state.pending = null;
        grid.updateCards();
    }

    function modalClosed() {
        state.modal = null;
        if (!closed) viewport.focus({ preventScroll: true });
    }
    async function act(action, key) {
        const item = state.index.get(key);
        if (!item) return;
        if (action === "copy") {
            const ok = await copyText(modelText(item, settings.weight), dialog);
            if (!closed) notice(ok ? "已复制模型信息" : "复制失败，请检查剪贴板权限");
            return;
        }
        if (action === "star") {
            if (item.saving) return;
            item.saving = true;
            const current = controller;
            grid.updateCards();
            try {
                const result = await post("favorite", { kind: item.kind, path: item.path, favorite: !item.favorite });
                if (closed || current !== controller) return;
                item.favorite = result.favorite;
                viewport.focus({ preventScroll: true });
                if (state.favorites) apply(grid.captureAnchor());
            } catch (error) {
                if (!closed) notice(error.message);
            } finally {
                item.saving = false;
                if (!closed && current === controller) grid.updateCards();
            }
            return;
        }
        if (action === "edit") {
            dismissConfirmation();
            grid.stopHover();
            state.modal = openEditor(item, modalClosed, (fields, automatic) => {
                Object.assign(item, { alias: fields.alias, base: fields.base, detectedBase: automatic.base,
                    triggers: fields.triggers?.length ? fields.triggers : null, detectedTriggers: automatic.triggers,
                    cover: fields.cover, coverVideo: fields.coverVideo });
                apply(grid.captureAnchor());
                notice("已保存模型资料");
            });
            return;
        }
        if (key !== state.pending || item.kind !== allowed) return;
        if (single && action === "use") {
            onUse(item.path);
            return close();
        }
        if (action === "use" && !state.added.has(item.path)) {
            let weight = settings.weight;
            if (settings.useRecommendation && !replacing) {
                const current = controller;
                try {
                    const info = await request("info", { kind: item.kind, path: item.path }, current.signal);
                    if (closed || current !== controller || key !== state.pending || state.added.has(item.path)) return;
                    weight = info.suggestedWeight ?? weight;
                } catch (error) {
                    if (!current.signal.aborted) notice(error.message);
                    return;
                }
            }
            if (!onUse(item.path, weight)) return notice("已在列表中");
            state.added.set(item.path, item.path);
            if (replacing) return close();
            notice("已添加 · 可继续选择");
        } else if (action === "remove" && !replacing && onRemove && state.added.has(item.path)) {
            if (!onRemove(state.added.get(item.path))) return notice("未能从当前列表移除");
            state.added.delete(item.path);
            notice("已从当前 LoRA 栈移除");
        }
        dismissConfirmation();
        if (action === "remove" && onlyAdded.checked) apply(grid.captureAnchor());
    }

    const grid = new ModelGrid(viewport, {
        getState: () => state,
        getImageUrl: key => mediaUrl(state.index.get(key), "card", state.version),
        onSelect: select,
        onAction: act,
    });
    viewport.addEventListener("scroll", () => grid.stopHover(), { passive: true });
    let sizeAnchor;
    function resizeCards() {
        resetSize.textContent = size.value + "%";
        size.setAttribute("aria-valuetext", resetSize.textContent);
        const scale = size.valueAsNumber / 100;
        if (state.scale === scale) return;
        // Reusing the same model throughout a drag avoids drifting back a
        // few cards each time the column count changes.
        sizeAnchor ??= grid.captureAnchor();
        state.scale = scale;
        grid.stopHover();
        grid.resize(sizeAnchor);
    }
    function saveSize() {
        sizeAnchor = null;
        try { localStorage.setItem(scaleKey, size.value); } catch { /* storage disabled */ }
    }
    size.oninput = resizeCards;
    size.onchange = saveSize;
    size.onpointercancel = () => { sizeAnchor = null; };
    resetSize.onclick = () => {
        size.value = size.defaultValue;
        resizeCards();
        saveSize();
    };
    resizeCards();

    function drawTree(focusBranch, control = "folder") {
        const fragment = document.createDocumentFragment();
        let focusTarget;
        function add(branch, depth) {
            const row = document.createElement("div");
            const open = expanded.has(branch.path);
            row.className = "branch";
            row.style.paddingLeft = depth * 14 + "px";
            row.classList.toggle("current", branch.path === directory);
            row.innerHTML = `<button class="fold" aria-label="展开或收起目录">${icon("right")}</button>
                <button class="folder">${icon("folder")}<span></span><small></small></button>`;
            const fold = row.firstElementChild, folder = row.lastElementChild;
            if (branch === focusBranch) focusTarget = control === "fold" ? fold : folder;
            if (!branch.children.size) fold.style.visibility = "hidden";
            fold.setAttribute("aria-expanded", String(open));
            fold.onclick = () => {
                if (open) expanded.delete(branch.path);
                else expanded.add(branch.path);
                drawTree(branch, "fold");
            };
            folder.title = branch.path || branch.name;
            folder.querySelector("span").textContent = depth ? branch.name : "全部 " + tabs[tab];
            folder.querySelector("small").textContent = branch.count;
            folder.onclick = () => {
                directory = branch.path;
                expanded.add(directory);
                scope.value = "current";
                drawTree(branch);
                apply();
            };
            fragment.append(row);
            if (open) for (const child of branches(branch)) add(child, depth + 1);
        }
        add(treeRoot, 0);
        tree.replaceChildren(fragment);
        // Replacing the clicked button drops focus to the canvas and loses Escape.
        focusTarget?.focus({ preventScroll: true });
    }

    // File names are available immediately. Enrich only the requested scope,
    // in batches, without sending descriptions or prompts to the grid.
    let indexing;
    async function enrich(global, filters, before) {
        indexing?.abort();
        const searching = !!filters.query.trim();
        const full = searching && filters.searchMode === "all";
        if (!full && settings.nameMode === "file") return;
        const triggers = full && tab === "loras";
        const current = indexing = new AbortController();
        const pending = items.filter(item => (global || keyOf(item).startsWith(directory))
            && !(triggers ? item.searched : item.named));
        if (!pending.length) return;
        try {
            for (let i = 0; i < pending.length; i += 80) {
                const batch = pending.slice(i, i + 80);
                const models = batch.map(({ kind, path }) => ({ kind, path }));
                const response = await post("index", { models, triggers }, current.signal);
                if (current.signal.aborted) return;
                batch.forEach((item, j) => Object.assign(item, response.items[j],
                    { named: true, searched: triggers || item.searched }));
                grid.updateCards();
            }
            if (searching && !state.pending && !state.modal) {
                const after = filterModels(items, filters);
                if (after.length !== before.length || after.some((item, i) => before[i] !== item)) {
                    base.filter(after, grid.captureAnchor());
                }
            }
        } catch (error) {
            if (!current.signal.aborted) notice("资料索引未完成 · " + error.message);
        }
    }
    function apply(restore, keepSelection = false) {
        if (state.busy || closed) return;
        // A just-finished tab load may have already applied the typed search.
        clearTimeout(searchTimer);
        if (!keepSelection) state.pending = null;
        grid.stopHover();
        const global = scope.value === "all" && !!search.value.trim();
        const filters = {
            directory, query: search.value, global, order: order.value,
            searchMode: tab === "loras" && !extended.checked ? settings.nameMode : "all",
            favorites: state.favorites,
            onlyAdded: tab === allowed && onlyAdded.checked, added: state.added, windowsOrder: state.windowsOrder,
        };
        const results = filterModels(items, filters);
        if (state.pending && !results.includes(state.index.get(state.pending))) state.pending = null;
        enrich(global, filters, results);
        get("#location").textContent = global || directory === treeRoot.path ? "全部 " + tabs[tab]
            : directory.slice(0, -1).split("/").join("  /  ");
        base.filter(results, restore);
    }

    function drawResults(results, progress, restore, preservePosition = false) {
        get("#total").textContent = results.length.toLocaleString() + " 个模型";
        get("#base-progress").textContent = progress;
        empty.textContent = results.length ? "" : progress || (items.length ? "没有匹配的模型" : "本类别暂无模型");
        grid.setFiles(results.map(keyOf), { preservePosition, locate: restore?.locate });
        if (restore?.filename && (restore.index || restore.offset)) grid.anchor = restore;
    }

    function save() {
        if (!tab || !items || state.busy) return;
        const prefs = { directory, expanded: [...expanded], order: order.value, treeTop: tree.scrollTop };
        if (settings.rememberBase) prefs.base = base.value;
        if (!search.value && !onlyAdded.checked && !state.favorites && (base.value === null || settings.rememberBase)) {
            prefs.anchor = grid.captureAnchor();
        }
        try { localStorage.setItem(storageKey(preferenceKey(tab)), JSON.stringify(prefs)); } catch { /* storage disabled */ }
    }

    function updateSearchHint() {
        search.placeholder = tab !== "loras" ? "搜索路径、名称或版本"
            : extended.checked ? "搜索路径、名称、版本或触发词" : "搜索文件名、路径或卡片名称";
    }

    async function load(next, refresh = false) {
        save();
        // A completed import must reach the stacks even if the gallery closes during the scan.
        if (refresh) galleryEvents.dispatchEvent(new Event("refresh"));
        base.close();
        base.stop();
        get(".base-filter").hidden = true;
        indexing?.abort();
        controller?.abort();
        const current = controller = new AbortController();
        const prefs = preferences(preferenceKey(next));
        tab = next;
        state.busy = true;
        state.pending = null;
        state.version = Date.now();
        state.source = tab + state.version;
        grid.stopHover();
        grid.setFiles([], { preservePosition: false });
        tree.replaceChildren();
        get("#location").textContent = "";
        get("#total").textContent = "";
        get("#base-progress").textContent = "";
        get("#mode").textContent = tab !== initialTab ? incompatible : replacing ? "选择替换模型" : "";
        get("#added").hidden = single || tab !== initialTab;
        get("#extended").hidden = tab !== "loras";
        selectedKey = null;
        locate.hidden = true;
        if (!refresh) {
            search.value = "";
            extended.checked = false;
            scope.value = "current";
            onlyAdded.checked = false;
            state.favorites = false;
            favorites.setAttribute("aria-pressed", "false");
            order.value = prefs.order || "asc";
        }
        updateSearchHint();
        empty.textContent = "正在读取模型…";
        for (const button of root.querySelectorAll("[data-tab]")) {
            button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
        }
        try {
            const scoped = restricted && tab === initialTab;
            const query = scoped ? { tab, kind: allowed } : { tab };
            const [response] = await Promise.all([request("list", query, current.signal), loadSettings(refresh)]);
            if (closed || controller !== current) return;
            items = scoped ? response.items.filter(item => item.kind === allowed) : response.items;
            state.windowsOrder = response.windowsOrder;
            if (tab === initialTab && response.caseInsensitive && state.added.size) {
                const catalog = new Map(items.map(({ path }) => [path.toLowerCase(), path]));
                state.added = new Map([...state.added.values()].map(path =>
                    [catalog.get(path.toLowerCase()) ?? path, path]));
            }
            state.index = new Map(items.map(item => [keyOf(item), item]));
            if (single && tab === initialTab && state.added.size) {
                selectedKey = allowed + "/" + state.added.keys().next().value;
                locate.hidden = !state.index.has(selectedKey);
            }
            base.reset(refresh ? base.value : settings.rememberBase ? prefs.base : null);
            get(".base-filter").hidden = false;
            treeRoot = directoryTree(items, tab, response.folderNames);
            if (scoped) treeRoot = treeRoot.children.get(allowed);
            directory = prefs.directory && items.some(item => keyOf(item).startsWith(prefs.directory))
                ? prefs.directory : treeRoot.path;
            expanded = new Set(prefs.expanded || [treeRoot.path]);
            state.busy = false;
            drawTree();
            tree.scrollTop = prefs.treeTop || 0;
            apply(prefs.anchor);
        } catch (error) {
            if (!closed && controller === current) empty.textContent = error.message + " · 请点击刷新重试";
        }
    }

    function close() {
        if (closed) return;
        closed = true;
        lifetime.abort();
        save();
        base.close();
        base.stop();
        indexing?.abort();
        controller?.abort();
        state.modal?.();
        clearTimeout(searchTimer);
        clearTimeout(toastTimer);
        grid.dispose();
        dialog.close();
        host.remove();
        onClose?.();
    }
    get("[data-action=close]").onclick = close;
    get("[data-action=refresh]").onclick = () => load(tab, true);
    locate.onclick = () => {
        if (state.busy || !selectedKey || !state.index.has(selectedKey)) return;
        search.value = "";
        scope.value = "current";
        state.favorites = false;
        favorites.setAttribute("aria-pressed", "false");
        base.reset(null);
        directory = selectedKey.slice(0, selectedKey.lastIndexOf("/") + 1);
        for (let i = directory.indexOf("/"); i >= 0; i = directory.indexOf("/", i + 1)) {
            expanded.add(directory.slice(0, i + 1));
        }
        drawTree();
        tree.querySelector(".current")?.scrollIntoView({ block: "nearest" });
        apply({ locate: selectedKey });
    };
    favorites.onclick = () => {
        state.favorites = !state.favorites;
        favorites.setAttribute("aria-pressed", String(state.favorites));
        apply();
    };
    get("#settings").onclick = () => {
        dismissConfirmation();
        grid.stopHover();
        state.modal = openSettings(modalClosed, () => load(tab, true));
    };
    for (const button of root.querySelectorAll("[data-tab]")) {
        button.onclick = () => { if (button.dataset.tab !== tab) load(button.dataset.tab); };
    }
    galleryEvents.addEventListener("settings", () => {
        for (const item of items || []) item.searched = false;
        apply(grid.captureAnchor());
    }, { signal: lifetime.signal });
    search.oninput = () => {
        indexing?.abort();
        state.pending = null;
        grid.updateCards();
        clearTimeout(searchTimer);
        // A card may already be clicked while the final keystroke is debouncing.
        searchTimer = setTimeout(() => apply(undefined, true), 100);
    };
    extended.onchange = () => {
        updateSearchHint();
        apply();
    };
    for (const control of [onlyAdded, order, scope]) control.onchange = () => apply();
    dialog.oncancel = event => {
        event.preventDefault();
        if (base.close()) return;
        if (state.pending) dismissConfirmation();
        else close();
    };
    dialog.addEventListener("keydown", event => event.stopPropagation());
    dialog.addEventListener("wheel", event => event.stopPropagation());
    // Shadow DOM stylesheets do not block paint. Keep the dialog closed until
    // gallery.css and its imported theme have sized and colored the SVG icons.
    const css = get("link");
    const { signal } = lifetime;
    function cancelPending(event) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
    }
    // Until showModal takes focus the picker still stops bubbling key events.
    document.addEventListener("keydown", cancelPending, { capture: true, signal });
    css.addEventListener("load", () => {
        document.removeEventListener("keydown", cancelPending, true);
        dialog.hidden = false;
        dialog.showModal();
        load(initialTab);
    }, { signal });
    css.addEventListener("error", () => {
        close();
        app.extensionManager.toast.add({
            severity: "error", summary: "模型库样式加载失败", detail: "请刷新页面后重试", life: 4000,
        });
    }, { signal });
    document.body.append(host);
    return close;
}
