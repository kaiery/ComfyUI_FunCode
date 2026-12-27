import { colorOption, normalizeHex, palettes, readColors, rememberColor, rgbHex, rgbValues, saveColors } from "./palette.js";
import { applyColors, isGroup, matches, previewColors, selection } from "./selection.js";

const state = readColors();
const allColors = palettes.flatMap(p => p.colors);
let closeActive;

// Load the shared styles even if the canvas toolbar extension is disabled.
const css = document.createElement("link");
css.rel = "stylesheet";
css.href = new URL("./panel.css", import.meta.url).href;
document.head.append(css);

const markup = `
    <header>
        <i class="pi pi-palette" aria-hidden="true"></i><strong></strong>
        <span class="fc-count"></span>
        <button class="fc-close" aria-label="关闭" title="关闭 (Esc)"><i class="pi pi-times"></i></button>
    </header>
    <div class="fc-tabs" role="group" aria-label="预设色系"></div>
    <div class="fc-grid fc-presets" role="group" aria-label="预设颜色"></div>
    <section>
        <div class="fc-row">最近使用
            <span class="fc-empty">暂无记录</span>
            <button class="fc-clear-recent" type="button" aria-label="清空最近使用" title="清空最近使用，不影响收藏">
                <i class="pi pi-trash" aria-hidden="true"></i>清空
            </button>
        </div>
        <div class="fc-grid fc-recent" role="group" aria-label="最近使用"></div>
        <div class="fc-row">我的收藏
            <button class="fc-star" type="button"></button>
        </div>
        <div class="fc-grid fc-favorites" role="group" aria-label="我的收藏"></div>
        <div class="fc-editor" hidden>
            <i class="fc-sample"></i>
            <input class="fc-name" maxlength="32" aria-label="收藏名称" placeholder="收藏名称（可选）">
            <button class="fc-remove" aria-label="删除收藏" title="删除收藏"><i class="pi pi-trash"></i></button>
            <button class="fc-cancel" aria-label="取消编辑" title="取消"><i class="pi pi-times"></i></button>
            <button class="fc-save" aria-label="保存收藏" title="保存"><i class="pi pi-check"></i></button>
        </div>
    </section>
    <section>
        <div class="fc-row">自定义颜色
            <div class="fc-space" role="group" aria-label="颜色格式">
                <button aria-pressed="true">HEX</button><button aria-pressed="false">RGB</button>
            </div>
        </div>
        <div class="fc-fields">
            <input type="color" aria-label="选取基准色" title="选取基准色">
            <input class="fc-hex" aria-label="HEX" spellcheck="false" autocomplete="off" placeholder="#68AFA5">
            <div class="fc-rgb" hidden>
                <input aria-label="R" placeholder="R" inputmode="numeric">
                <input aria-label="G" placeholder="G" inputmode="numeric">
                <input aria-label="B" placeholder="B" inputmode="numeric">
            </div>
            <button class="fc-apply">应用</button>
        </div>
        <div class="fc-warning" role="status"></div>
    </section>
    <footer>
        <button class="fc-reset"><i class="pi pi-undo"></i>恢复默认</button>
        <span>悬停预览 · 点击应用</span>
    </footer>
`;

function selectionBounds(canvas, items) {
    const rect = canvas.canvas.getBoundingClientRect();
    let left = innerWidth, right = 0, top = innerHeight;
    for (const item of items) {
        const [x, y] = canvas.ds.convertOffsetToCanvas(item.pos);
        left = Math.min(left, rect.left + x);
        right = Math.max(right, rect.left + x + item.size[0] * canvas.ds.scale);
        top = Math.min(top, rect.top + y);
    }
    return { left, right, top };
}

function position(panel, { left, right, top, bottom }, anchor) {
    const button = anchor?.getBoundingClientRect();
    const gap = 12;
    const width = panel.offsetWidth;
    const edge = innerWidth - width - gap;
    // Place to the side of the selection so a live preview remains visible.
    let x = (button?.right ?? right) + gap, y = button?.top ?? top;
    let maxHeight = "";
    if (right + gap <= edge) x = right + gap;
    else if (left >= width + 2 * gap) x = left - width - gap;
    else if (bottom != null) {
        // For a full-width row, scroll the picker instead of covering the live preview.
        x = right - width;
        const above = top - 2 * gap, below = innerHeight - bottom - 2 * gap;
        const room = Math.max(above, below);
        if (room >= 120) {
            maxHeight = room + "px";
            y = below >= above ? bottom + gap : top - gap - Math.min(panel.offsetHeight, room);
        }
    }
    panel.style.maxHeight = maxHeight;
    panel.style.left = Math.max(gap, Math.min(edge, x)) + "px";
    panel.style.top = Math.max(gap, Math.min(innerHeight - panel.offsetHeight - gap, y)) + "px";
}

function fillGrid(grid, colors, current, hint = "") {
    const focused = grid.contains(document.activeElement) && document.activeElement.dataset.hex;
    const cells = colors.map(hex => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.hex = hex;
        button.style.setProperty("--swatch", hex);
        const name = state.favorites.get(hex);
        button.title = (name ? name + " · " + hex : hex) + hint;
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-pressed", String(current === hex));
        button.tabIndex = -1;
        return button;
    });
    if (cells.length) (cells.find(b => b.dataset.hex === current) ?? cells[0]).tabIndex = 0;
    grid.replaceChildren(...cells);
    if (focused) cells.find(b => b.dataset.hex === focused)?.focus({ preventScroll: true });
}

// Recover a known base without adding metadata to the workflow. A group and
// a node can share the same base even though they store different shades.
export function matchingBase(items) {
    for (const hex of [...state.recent, ...state.favorites.keys(), ...allColors]) {
        const option = colorOption(hex);
        if (items.every(item => matches(item, option))) return hex;
    }
}

export function openPanel(canvas, items, anchor) {
    const graph = canvas.graph;
    const selected = new Set(selection(canvas));
    const groups = items.filter(isGroup).length;
    const nodes = items.length - groups;
    return openColorPanel({
        title: "节点配色", anchor, current: matchingBase(items),
        caption: [nodes && nodes + " 个节点", groups && groups + " 个分组"].filter(Boolean).join(" · "),
        bounds: () => selectionBounds(canvas, items),
        isValid() {
            if (canvas.graph !== graph || canvas.read_only || canvas.selectOnly) return false;
            const now = selection(canvas);
            return now.length === selected.size && now.every(item => selected.has(item)) &&
                items.every(item => item.graph === graph);
        },
        onPreview: hex => previewColors(canvas, items, colorOption(hex)),
        onApply: hex => applyColors(canvas, items, hex ? colorOption(hex) : null),
    });
}

// Preview callbacks return a cleanup function. Only onApply may change saved state.
export function openColorPanel({
    title, anchor, current, caption, bounds, isValid, onPreview, onApply, onClose, toggleOnAnchor = false,
}) {
    closeActive?.();
    const controller = new AbortController();
    const { signal } = controller;
    const panel = document.createElement("div");
    panel.className = "fc-colors";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "FunCode " + title);
    panel.tabIndex = -1;
    panel.innerHTML = markup;
    const $ = selector => panel.querySelector(selector);
    $("header strong").textContent = title;
    const picker = $('input[type="color"]');
    const hexInput = $(".fc-hex");
    const channels = [...panel.querySelectorAll(".fc-rgb input")];
    const name = $(".fc-name");
    const editor = $(".fc-editor");
    const recent = $(".fc-recent");
    const clearRecent = $(".fc-clear-recent");
    let draft = current ?? state.recent[0] ?? "#68AFA5";
    let editing;
    let restore;
    let customPreview = false;

    function clearPreview() {
        restore?.();
        restore = null;
    }

    function preview(hex) {
        clearPreview();
        if (!isValid()) return close();
        if (hex && hex !== current) restore = onPreview(hex);
    }

    function close() {
        if (signal.aborted) return;
        controller.abort();
        clearPreview();
        panel.remove();
        closeActive = null;
        onClose?.();
    }

    function persist() {
        if (!saveColors(state)) $(".fc-warning").textContent = "浏览器存储不可用，偏好仅在本页保留";
    }

    function updateStar() {
        const saved = state.favorites.has(draft);
        const icon = document.createElement("i");
        icon.className = saved ? "pi pi-star-fill" : "pi pi-star";
        $(".fc-star").replaceChildren(icon, saved ? "编辑收藏" : "收藏当前色");
        $(".fc-star").disabled = !draft;
    }

    function setDraft(hex, source) {
        draft = hex;
        $(".fc-apply").disabled = !hex;
        $(".fc-warning").textContent = hex ? "" : source === "rgb" ? "RGB 请输入 0 到 255 的整数" : "请输入 3 位或 6 位十六进制颜色";
        updateStar();
        if (!hex) return;
        picker.value = hex;
        if (source !== "hex") hexInput.value = hex;
        if (source !== "rgb") rgbValues(hex).forEach((v, i) => channels[i].value = v);
    }

    function renderRecent() {
        fillGrid(recent, state.recent, current, " · 左键应用 · 右键移除");
        $(".fc-empty").hidden = !!state.recent.length;
        clearRecent.hidden = !state.recent.length;
    }

    function removeRecent(hex) {
        state.recent = hex ? state.recent.filter(color => color !== hex) : [];
        renderRecent();
        preview(customPreview ? draft : null);
        persist();
    }

    function renderGrids() {
        $(".fc-count").textContent = caption ?? ("当前 · " + (current || "主题默认"));
        for (const [i, button] of [...$(".fc-tabs").children].entries()) {
            button.setAttribute("aria-pressed", String(i === state.page));
        }
        fillGrid($(".fc-presets"), palettes[state.page].colors, current);
        renderRecent();
        fillGrid($(".fc-favorites"), [...state.favorites.keys()], current);
    }

    function commit(hex) {
        if (!isValid()) return close();
        customPreview = false;
        clearPreview();
        editor.hidden = true;
        onApply(hex);
        current = hex;
        if (hex) rememberColor(state, hex);
        setDraft(hex ?? state.recent[0] ?? "#68AFA5");
        renderGrids();
        persist();
    }

    function editFavorite(hex) {
        if (!hex) return;
        editing = hex;
        $(".fc-sample").style.background = hex;
        name.value = state.favorites.get(hex) ?? "";
        $(".fc-remove").hidden = !state.favorites.has(hex);
        editor.hidden = false;
        name.focus();
        name.select();
    }

    function saveFavorite(remove = false) {
        if (remove) state.favorites.delete(editing);
        else state.favorites.set(editing, name.value.trim());
        editor.hidden = true;
        updateStar();
        renderGrids();
        persist();
        $(".fc-star").focus();
    }

    palettes.forEach(({ name }, i) => {
        const tab = document.createElement("button");
        tab.textContent = name;
        tab.onclick = () => {
            state.page = i;
            renderGrids();
            persist();
        };
        $(".fc-tabs").append(tab);
    });

    for (const grid of panel.querySelectorAll(".fc-grid")) {
        // Removing a recent swatch can fire pointerover on its replacement even
        // with a stationary mouse. Preview only when the pointer actually moves.
        let hovered;
        grid.onpointermove = event => {
            const { hex } = event.target.dataset;
            if (event.pointerType === "touch" || !hex || hovered === event.target) return;
            hovered = event.target;
            preview(hex);
        };
        grid.onpointerout = event => {
            hovered = null;
            if (event.target.dataset.hex) preview(customPreview ? draft : null);
        };
        grid.onclick = event => {
            const { hex } = event.target.dataset;
            if (hex) commit(hex);
        };
        grid.oncontextmenu = event => {
            const { hex } = event.target.dataset;
            if (!hex) return;
            event.preventDefault();
            if (grid === recent) removeRecent(hex);
            else editFavorite(hex);
        };
        grid.onkeydown = event => {
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 }[event.key];
            if (!step) return;
            event.preventDefault();
            const cells = [...grid.children];
            const next = cells[cells.indexOf(event.target) + step];
            if (next) {
                event.target.tabIndex = -1;
                next.tabIndex = 0;
                next.focus();
                preview(next.dataset.hex);
            }
        };
        grid.onfocusout = () => preview(customPreview ? draft : null);
    }

    clearRecent.onclick = () => removeRecent();
    $(".fc-star").onclick = () => editFavorite(draft);
    $(".fc-save").onclick = () => saveFavorite();
    $(".fc-remove").onclick = () => saveFavorite(true);
    $(".fc-cancel").onclick = () => { editor.hidden = true; };
    $(".fc-apply").onclick = () => { if (draft) commit(draft); };
    $(".fc-reset").onclick = () => commit(null);
    $(".fc-close").onclick = close;

    $(".fc-fields").oninput = ({ target }) => {
        editor.hidden = true;
        const rgb = channels.includes(target);
        const hex = rgb ? rgbHex(channels.map(c => c.value.trim())) : normalizeHex(target.value);
        setDraft(hex, rgb ? "rgb" : target === picker ? "picker" : "hex");
        customPreview = !!hex;
        preview(hex);
    };
    for (const button of $(".fc-space").children) {
        button.onclick = () => {
            const rgb = button.textContent === "RGB";
            hexInput.hidden = rgb;
            $(".fc-rgb").hidden = !rgb;
            for (const b of $(".fc-space").children) b.setAttribute("aria-pressed", String(b === button));
            setDraft(draft ?? normalizeHex(picker.value));
        };
    }

    panel.addEventListener("keydown", event => {
        if (event.target instanceof HTMLInputElement) {
            event.stopPropagation();
            if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                if (event.target === name) saveFavorite();
                else if (draft && event.target !== picker) commit(draft);
            }
        }
    });
    document.addEventListener("pointerdown", event => {
        if (toggleOnAnchor && event.composedPath().includes(anchor)) return;
        if (!panel.contains(event.target)) close();
    }, { capture: true, signal });
    // A canvas zoom changes the anchor's screen position without a window resize.
    document.addEventListener("wheel", event => {
        if (!panel.contains(event.target)) close();
    }, { capture: true, passive: true, signal });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            if (anchor?.isConnected) anchor.focus({ preventScroll: true });
        } else if ((event.ctrlKey || event.metaKey) && !(event.target instanceof HTMLInputElement)) {
            if (["z", "y"].includes(event.key.toLowerCase())) close();
        }
    }, { capture: true, signal });
    window.addEventListener("pagehide", close, { signal });
    document.addEventListener("visibilitychange", () => { if (document.hidden) close(); }, { signal });

    setDraft(draft);
    renderGrids();
    document.body.append(panel);
    const reposition = () => position(panel, bounds(), anchor);
    reposition();
    panel.focus({ preventScroll: true });
    const observer = new ResizeObserver(reposition);
    observer.observe(panel);
    window.addEventListener("resize", reposition, { signal });
    // Selection can also change without a click (keyboard, undo, workflow switch).
    const watch = setInterval(() => { if (!isValid()) close(); }, 180);
    signal.addEventListener("abort", () => {
        clearInterval(watch);
        observer.disconnect();
    });
    closeActive = close;
    return close;
}
