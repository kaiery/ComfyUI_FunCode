import { branches, directoryTree, filterModels, keyOf, modelText } from "./catalog.js";
import { button, copyText, icon, mediaUrl, request } from "./media.js";
import { ModelGrid } from "./model_card.js";

const tabs = { loras: "LoRA", checkpoints: "Checkpoint", embeddings: "Embedding" };
const storageKey = tab => "FunCode.ModelGallery.v1." + tab;
const scaleKey = storageKey("cardScale");

function preferences(tab) {
    try {
        return JSON.parse(localStorage.getItem(storageKey(tab))) || {};
    } catch {
        return {};
    }
}

export function openModelGallery({ added, onUse, onRemove, onRefresh, replacing, allowed = "loras" }) {
    const host = document.createElement("div");
    host.className = "funcode-model-gallery";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./gallery.css", import.meta.url).href}">
        <dialog aria-label="模型库">
            <header>
                <strong>模型库</strong>
                <nav>${Object.entries(tabs).map(([key, name]) => `<button data-tab="${key}">${name}</button>`).join("")}</nav>
                <span class="spacer"></span>
                <button id="settings" title="设置 · 暂未开放" disabled>${icon("settings")}设置</button>
                ${button("close", "close", "关闭")}
            </header>
            <aside><h3>目录</h3><div id="tree"></div></aside>
            <main>
                <div class="filters">
                    <label class="search">${icon("search")}<input type="search" placeholder="搜索模型名称或路径" aria-label="搜索模型名称或路径"></label>
                    <select id="scope" aria-label="搜索范围">
                        <option value="current">当前目录</option><option value="all">全部目录</option>
                    </select>
                    <label class="size">卡片大小
                        <input id="size" type="range" min="75" max="175" step="5" value="100" aria-label="卡片大小">
                    </label>
                    <button id="reset-size" title="恢复默认卡片大小" aria-label="恢复默认卡片大小">100%</button>
                    <label id="added"><input type="checkbox">已添加</label>
                    <select id="order" aria-label="排序">
                        <option value="asc">名称 ↑</option><option value="desc">名称 ↓</option>
                        <option value="new">最近修改</option><option value="old">最早修改</option>
                    </select>
                    ${button("refresh", "refresh", "刷新模型列表")}
                </div>
                <div class="summary"><span id="location"></span><span id="total"></span><span id="mode"></span></div>
                <div class="results"><div id="viewport" tabindex="-1" aria-label="模型列表"></div><div id="empty" role="status"></div></div>
            </main>
            <output hidden></output>
        </dialog>`;
    const get = selector => root.querySelector(selector);
    const dialog = get("dialog"), tree = get("#tree"), viewport = get("#viewport");
    const search = get("input[type=search]"), scope = get("#scope"), order = get("#order");
    const onlyAdded = get("#added input"), empty = get("#empty"), toast = get("output");
    const size = get("#size"), resetSize = get("#reset-size");
    try { size.value = localStorage.getItem(scaleKey) || size.defaultValue; } catch { /* storage disabled */ }
    const state = {
        width: 168, height: 218, scale: size.valueAsNumber / 100,
        // Map catalog spelling to the exact path saved in the workflow.
        added: new Map(added.map(path => [path, path])), index: new Map(), busy: true,
    };
    let tab, directory, expanded, items, treeRoot, controller, closed = false;
    let toastTimer, searchTimer;
    function notice(message) {
        clearTimeout(toastTimer);
        toast.textContent = message;
        toast.hidden = false;
        toastTimer = setTimeout(() => { toast.hidden = true; }, 1800);
    }

    function select(key) {
        const item = state.index.get(key);
        if (item.kind !== allowed) return notice("此类别仅供浏览和复制");
        if (state.added.has(item.path) && (replacing || !onRemove)) return notice("已在列表中");
        state.pending = state.pending === key ? null : key;
        grid.updateCards();
    }

    function dismissConfirmation() {
        // Buttons hide and virtual cards can be recycled. Keep Escape in the dialog.
        viewport.focus({ preventScroll: true });
        state.pending = null;
        grid.updateCards();
    }

    async function act(action, key) {
        const item = state.index.get(key);
        if (!item) return;
        if (action === "copy") {
            const ok = await copyText(modelText(item), dialog);
            if (!closed) notice(ok ? "已复制模型信息" : "复制失败，请检查剪贴板权限");
            return;
        }
        if (key !== state.pending || item.kind !== allowed) return;
        if (action === "use" && !state.added.has(item.path)) {
            if (!onUse(item.path)) return notice("已在列表中");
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

    function drawTree() {
        const fragment = document.createDocumentFragment();
        function add(branch, depth) {
            const row = document.createElement("div");
            const open = expanded.has(branch.path);
            row.className = "branch";
            row.style.paddingLeft = depth * 14 + "px";
            row.classList.toggle("current", branch.path === directory);
            row.innerHTML = `<button class="fold" aria-label="展开或收起目录">${icon("right")}</button>
                <button class="folder">${icon("folder")}<span></span><small></small></button>`;
            const fold = row.firstElementChild, folder = row.lastElementChild;
            if (!branch.children.size) fold.style.visibility = "hidden";
            fold.setAttribute("aria-expanded", String(open));
            fold.onclick = () => {
                if (open) expanded.delete(branch.path);
                else expanded.add(branch.path);
                drawTree();
            };
            folder.title = branch.path || branch.name;
            folder.querySelector("span").textContent = depth ? branch.name : "全部 " + tabs[tab];
            folder.querySelector("small").textContent = branch.count;
            folder.onclick = () => {
                directory = branch.path;
                expanded.add(directory);
                scope.value = "current";
                drawTree();
                apply();
            };
            fragment.append(row);
            if (open) for (const child of branches(branch)) add(child, depth + 1);
        }
        add(treeRoot, 0);
        tree.replaceChildren(fragment);
    }

    function apply(restore) {
        if (state.busy || closed) return;
        state.pending = null;
        grid.stopHover();
        const global = scope.value === "all" && !!search.value.trim();
        const results = filterModels(items, {
            directory, query: search.value, global, order: order.value,
            onlyAdded: tab === allowed && onlyAdded.checked, added: state.added, windowsOrder: state.windowsOrder,
        });
        get("#location").textContent = global || directory === treeRoot.path ? "全部 " + tabs[tab]
            : directory.slice(0, -1).split("/").join("  /  ");
        get("#total").textContent = results.length.toLocaleString() + " 个模型";
        empty.textContent = results.length ? "" : items.length ? "没有匹配的模型" : "本类别暂无模型";
        grid.setFiles(results.map(keyOf), { preservePosition: false });
        if (restore?.filename && (restore.index || restore.offset)) grid.anchor = restore;
    }

    function save() {
        if (!tab || !items || state.busy) return;
        const prefs = { directory, expanded: [...expanded], order: order.value, treeTop: tree.scrollTop };
        if (!search.value && !onlyAdded.checked) prefs.anchor = grid.captureAnchor();
        try { localStorage.setItem(storageKey(tab), JSON.stringify(prefs)); } catch { /* storage disabled */ }
    }

    async function load(next, refresh = false) {
        save();
        controller?.abort();
        const current = controller = new AbortController();
        const prefs = preferences(next);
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
        get("#mode").textContent = tab !== allowed ? "仅浏览和复制" : replacing ? "选择替换模型" : "";
        get("#added").hidden = tab !== allowed;
        if (!refresh) {
            search.value = "";
            scope.value = "current";
            onlyAdded.checked = false;
            order.value = prefs.order || "asc";
        }
        empty.textContent = "正在读取模型…";
        for (const button of root.querySelectorAll("[data-tab]")) {
            button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
        }
        try {
            const response = await request("list", { tab }, current.signal);
            if (closed || controller !== current) return;
            items = response.items;
            state.windowsOrder = response.windowsOrder;
            if (tab === allowed && response.caseInsensitive && state.added.size) {
                const catalog = new Map(items.map(({ path }) => [path.toLowerCase(), path]));
                state.added = new Map([...state.added.values()].map(path =>
                    [catalog.get(path.toLowerCase()) ?? path, path]));
            }
            state.index = new Map(items.map(item => [keyOf(item), item]));
            treeRoot = directoryTree(items, tab, response.folderNames);
            directory = prefs.directory && items.some(item => keyOf(item).startsWith(prefs.directory))
                ? prefs.directory : treeRoot.path;
            expanded = new Set(prefs.expanded || [treeRoot.path]);
            state.busy = false;
            drawTree();
            tree.scrollTop = prefs.treeTop || 0;
            apply(prefs.anchor);
            if (refresh) onRefresh?.();
        } catch (error) {
            if (!closed && controller === current) empty.textContent = error.message + " · 请点击刷新重试";
        }
    }

    function close() {
        if (closed) return;
        closed = true;
        save();
        controller?.abort();
        clearTimeout(searchTimer);
        clearTimeout(toastTimer);
        grid.dispose();
        dialog.close();
        host.remove();
    }
    get("[data-action=close]").onclick = close;
    get("[data-action=refresh]").onclick = () => load(tab, true);
    for (const button of root.querySelectorAll("[data-tab]")) {
        button.onclick = () => { if (button.dataset.tab !== tab) load(button.dataset.tab); };
    }
    search.oninput = () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => apply(), 100);
    };
    for (const control of [onlyAdded, order, scope]) control.onchange = () => apply();
    dialog.oncancel = event => {
        event.preventDefault();
        if (state.pending) dismissConfirmation();
        else close();
    };
    dialog.addEventListener("keydown", event => event.stopPropagation());
    dialog.addEventListener("wheel", event => event.stopPropagation());
    document.body.append(host);
    dialog.showModal();
    load(allowed);
    return close;
}
