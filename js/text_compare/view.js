import { compareText } from "./diff.js";

const icons = {
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/>',
    done: '<path d="m4 12 5 5L20 6"/>',
    error: '<path d="M6 6l12 12M6 18 18 6"/>',
    prev: '<path d="m6 15 6-6 6 6"/>',
    next: '<path d="m6 9 6 6 6-6"/>',
    link: '<path d="m10 14 4-4M7 12l-2 2a4 4 0 0 0 6 6l3-3M17 12l2-2a4 4 0 0 0-6-6l-3 3"/>',
};

function icon(name) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none"
        stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

function column(side, title) {
    const label = side.toUpperCase();
    return `<section class="${side}">
        <header><b>${label}</b>${title}<span class="count" title="字符数，含空格和换行"></span>
            <button class="copy" title="复制 ${label} 全文" aria-label="复制 ${label} 全文" disabled>${icon("copy")}</button>
        </header>
        <div class="pane" tabindex="0" role="region" aria-label="${title}"></div>
    </section>`;
}

async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch { /* A local HTTP installation may only support the legacy copy command. */ }
    }
    const field = document.createElement("textarea");
    field.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    field.value = text;
    document.body.append(field);
    try {
        field.select();
        return document.execCommand("copy");
    } catch {
        return false;
    } finally {
        field.remove();
    }
}

export function createPanel() {
    const host = document.createElement("div");
    host.className = "funcode-text-compare";
    host.dataset.captureWheel = "true";
    const root = host.attachShadow({ mode: "open" });
    // The template is static. Untrusted upstream text is always a DOM text node.
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./style.css", import.meta.url).href}">
        <main>
            ${column("a", "原始文本")}${column("b", "对比文本")}
            <div id="empty">接入两路文本后运行</div>
            <footer>
                <div id="stats" role="status"></div>
                <select id="batch" aria-label="选择对比组" hidden></select>
                <button id="prev" title="上一处差异" aria-label="上一处差异" disabled>${icon("prev")}</button>
                <span id="position" aria-live="polite"></span>
                <button id="next" title="下一处差异" aria-label="下一处差异" disabled>${icon("next")}</button>
                <button id="sync" title="同步滚动" aria-label="同步滚动" aria-pressed="true">${icon("link")}<span>同步滚动</span></button>
            </footer>
        </main>`;
    const get = selector => root.querySelector(selector);
    const main = get("main"), batch = get("#batch"), stats = get("#stats"), position = get("#position");
    const prev = get("#prev"), next = get("#next"), sync = get("#sync");
    const panes = [...root.querySelectorAll(".pane")];
    const buttons = [...root.querySelectorAll(".copy")];
    const counts = [...root.querySelectorAll(".count")];
    const sides = ["a", "b"];
    let pairs = [], pair, changes = [], active = 0, linked = true, lastSide = 0;
    const timers = [];

    for (const name of ["pointerdown", "mousedown", "pointerup", "click", "dblclick", "wheel", "keydown"]) {
        main.addEventListener(name, event => event.stopPropagation());
    }

    function resetCopy(i) {
        clearTimeout(timers[i]);
        const button = buttons[i];
        button.innerHTML = icon("copy");
        button.title = button.getAttribute("aria-label");
        button.removeAttribute("data-result");
    }

    panes.forEach((pane, i) => {
        const button = buttons[i];
        button.onclick = async () => {
            const source = pair;
            const ok = await copyText(source[sides[i]]);
            if (pair !== source) return;
            resetCopy(i);
            button.dataset.result = ok ? "done" : "error";
            button.innerHTML = icon(button.dataset.result);
            button.title = ok ? "已复制" : "复制失败，请选中文字后手动复制";
            timers[i] = setTimeout(() => resetCopy(i), ok ? 1300 : 3200);
        };
        pane.onscroll = () => {
            const other = panes[1 - i];
            if (linked && other.scrollTop === pane.scrollTop) return;
            lastSide = i;
            if (linked) other.scrollTop = pane.scrollTop;
        };
        // Copy the underlying line breaks, excluding block layout and alignment gaps.
        pane.oncopy = event => {
            const selection = root.getSelection?.() ?? document.getSelection();
            if (!selection?.rangeCount || selection.isCollapsed || !event.clipboardData) return;
            const range = selection.getRangeAt(0);
            if (!pane.contains(range.commonAncestorContainer)) return;
            event.preventDefault();
            event.stopPropagation();
            event.clipboardData.setData("text/plain", range.cloneContents().textContent);
        };
        pane.onkeydown = event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
                event.preventDefault();
                (root.getSelection?.() ?? document.getSelection()).selectAllChildren(pane);
            }
        };
    });

    sync.onclick = () => {
        linked = !linked;
        sync.setAttribute("aria-pressed", String(linked));
        if (linked) panes[1 - lastSide].scrollTop = panes[lastSide].scrollTop;
    };

    // Equalize each row after wrapping. Batch DOM writes and reads so resizing
    // the node needs only one measurement pass, independent of the canvas zoom.
    function align() {
        const [left, right] = panes.map(pane => pane.children);
        for (const pane of panes) for (const row of pane.children) row.style.minHeight = "";
        const heights = Array.from(left, (row, i) => Math.max(row.offsetHeight, right[i].offsetHeight));
        heights.forEach((height, i) => {
            left[i].style.minHeight = right[i].style.minHeight = height + "px";
        });
        if (linked) panes[1].scrollTop = panes[0].scrollTop;
    }
    const observer = new ResizeObserver(align);
    observer.observe(panes[0]);
    get("link").onload = align;

    function navigate(step) {
        if (!changes.length) return;
        if (active) for (const el of changes[active - 1]) el.classList.remove("active");
        active = active ? (active - 1 + step + changes.length) % changes.length + 1
            : step > 0 ? 1 : changes.length;
        position.textContent = `${active} / ${changes.length}`;
        const marks = changes[active - 1];
        for (const el of marks) el.classList.add("active");
        // Use the actual inline mark, even halfway down a wrapped paragraph.
        const targets = panes.map(pane => marks.find(mark => pane.contains(mark))?.offsetTop);
        const common = targets[0] ?? targets[1];
        panes.forEach((pane, i) => {
            pane.scrollTop = (linked ? common : targets[i] ?? common) - pane.clientHeight * 0.36;
        });
    }
    prev.onclick = () => navigate(-1);
    next.onclick = () => navigate(1);

    function renderSide(side, i, diff) {
        const pane = panes[i];
        resetCopy(i);
        buttons[i].disabled = !pair?.[side];
        counts[i].textContent = diff ? diff.counts[i].toLocaleString() + " 字" : "";
        const fragment = document.createDocumentFragment();
        for (const parts of diff?.rows ?? []) {
            const row = document.createElement("div");
            row.className = "line";
            for (const part of parts) {
                const text = part[side];
                if (!text) continue;
                if (!part.change) {
                    row.append(text);
                    continue;
                }
                const mark = document.createElement("mark");
                if (/^[\r\n]+$/.test(text)) {
                    mark.className = "newline";
                    mark.title = text === "\r\n" ? "CRLF" : text === "\r" ? "CR" : "换行";
                }
                mark.textContent = text;
                changes[part.change - 1].push(mark);
                row.append(mark);
            }
            if (!row.childNodes.length) row.classList.add("gap");
            fragment.append(row);
        }
        pane.replaceChildren(fragment);
        pane.scrollTop = 0;
    }

    function render() {
        pair = pairs[batch.selectedIndex] ?? pairs[0];
        const diff = pair && compareText(pair.a, pair.b);
        active = 0;
        changes = Array.from({ length: diff?.changes ?? 0 }, () => []);
        sides.forEach((side, i) => renderSide(side, i, diff));
        get("#empty").hidden = !!pair;
        prev.disabled = next.disabled = !changes.length;
        position.textContent = changes.length ? `共 ${changes.length} 处` : "—";
        stats.textContent = pair && !changes.length ? "两段文本相同" : "";
        if (changes.length) {
            const del = document.createElement("span"), add = document.createElement("span");
            del.className = "a";
            add.className = "b";
            del.textContent = `− ${diff.removed} 删除`;
            add.textContent = `+ ${diff.added} 新增`;
            stats.append(del, add);
        }
        align();
    }
    batch.onchange = render;
    return {
        host,
        show(data) {
            pairs = data ?? [];
            batch.hidden = pairs.length < 2;
            batch.replaceChildren();
            if (!batch.hidden) pairs.forEach((_, i) => batch.add(new Option(`第 ${i + 1} 组`)));
            render();
        },
        dispose() {
            pair = null;
            observer.disconnect();
            timers.forEach(clearTimeout);
        },
    };
}
