import { colorOption, normalizeHex, palettes, readColors, rememberColor, rgbHex, rgbValues, saveColors } from "./palette.js";
import { applyColors, isGroup, matches, previewColors, selection } from "./selection.js";

const state = readColors();
const allColors = palettes.flatMap(p => p.colors);
const markup = `
    <header>
        <i class="pi pi-palette" aria-hidden="true"></i><strong>节点配色</strong>
        <span class="fc-count"></span>
        <button class="fc-close" aria-label="关闭" title="关闭 (Esc)"><i class="pi pi-times"></i></button>
    </header>
    <div class="fc-tabs" role="group" aria-label="预设色系"></div>
    <div class="fc-grid fc-presets" role="group" aria-label="预设颜色"></div>
    <section>
        <div class="fc-row">最近使用<span class="fc-empty">暂无记录</span></div>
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

function position(panel, canvas, items, anchor) {
    const rect = canvas.canvas.getBoundingClientRect();
    const button = anchor?.getBoundingClientRect();
    const gap = 12;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const edge = innerWidth - width - gap;
    let left = innerWidth, right = 0, top = innerHeight;
    for (const item of items) {
        const [x, y] = canvas.ds.convertOffsetToCanvas(item.pos);
        left = Math.min(left, rect.left + x);
        right = Math.max(right, rect.left + x + item.size[0] * canvas.ds.scale);
        top = Math.min(top, rect.top + y);
    }
    // Place to the side of the selection so a live preview remains visible.
    const x = right + gap <= edge ? right + gap : left >= width + 2 * gap
        ? left - width - gap : (button?.right ?? right) + gap;
    panel.style.left = Math.max(gap, Math.min(edge, x)) + "px";
    panel.style.top = Math.max(gap, Math.min(innerHeight - height - gap, button?.top ?? top)) + "px";
}

function fillGrid(grid, colors, current) {
    const focused = grid.contains(document.activeElement) && document.activeElement.dataset.hex;
    const cells = colors.map(hex => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.hex = hex;
        button.style.setProperty("--swatch", hex);
        const name = state.favorites.get(hex);
        button.title = name ? name + " · " + hex : hex;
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

export function openPanel(canvas, items, anchor, onClose) {
    const graph = canvas.graph;
    const selected = new Set(selection(canvas));
    const controller = new AbortController();
    const { signal } = controller;
    const panel = document.createElement("div");
    panel.className = "fc-colors";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "FunCode 节点配色");
    panel.tabIndex = -1;
    panel.innerHTML = markup;
    const $ = selector => panel.querySelector(selector);
    const groups = items.filter(isGroup).length;
    const nodes = items.length - groups;
    $(".fc-count").textContent = [nodes && nodes + " 个节点", groups && groups + " 个分组"].filter(Boolean).join(" · ");
    const picker = $('input[type="color"]');
    const hexInput = $(".fc-hex");
    const channels = [...panel.querySelectorAll(".fc-rgb input")];
    const name = $(".fc-name");
    const editor = $(".fc-editor");
    let current = matchingBase(items);
    let draft = current ?? state.recent[0] ?? "#68AFA5";
    let editing;
    let restore;
    let customPreview = false;

    function validSelection() {
        if (canvas.graph !== graph || canvas.read_only || canvas.selectOnly) return false;
        const now = selection(canvas);
        return now.length === selected.size && now.every(item => selected.has(item)) &&
            items.every(item => item.graph === graph);
    }

    function clearPreview() {
        restore?.();
        restore = null;
    }

    function preview(hex) {
        clearPreview();
        if (!validSelection()) return close();
        if (hex && hex !== current) restore = previewColors(canvas, items, colorOption(hex));
    }

    function close() {
        if (signal.aborted) return;
        controller.abort();
        clearPreview();
        panel.remove();
        onClose();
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

    function renderGrids() {
        for (const [i, button] of [...$(".fc-tabs").children].entries()) {
            button.setAttribute("aria-pressed", String(i === state.page));
        }
        fillGrid($(".fc-presets"), palettes[state.page].colors, current);
        fillGrid($(".fc-recent"), state.recent, current);
        $(".fc-empty").hidden = !!state.recent.length;
        fillGrid($(".fc-favorites"), [...state.favorites.keys()], current);
    }

    function commit(hex) {
        if (!validSelection()) return close();
        customPreview = false;
        clearPreview();
        editor.hidden = true;
        applyColors(canvas, items, hex ? colorOption(hex) : null);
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
        grid.onpointerover = event => {
            if (event.pointerType !== "touch" && event.target.dataset.hex) preview(event.target.dataset.hex);
        };
        grid.onpointerout = event => {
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
            editFavorite(hex);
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
        if (!panel.contains(event.target)) close();
    }, { capture: true, signal });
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
    const reposition = () => position(panel, canvas, items, anchor);
    reposition();
    panel.focus({ preventScroll: true });
    const observer = new ResizeObserver(reposition);
    observer.observe(panel);
    window.addEventListener("resize", reposition, { signal });
    // Selection can also change without a click (keyboard, undo, workflow switch).
    const watch = setInterval(() => { if (!validSelection()) close(); }, 180);
    signal.addEventListener("abort", () => {
        clearInterval(watch);
        observer.disconnect();
    });
    return close;
}
