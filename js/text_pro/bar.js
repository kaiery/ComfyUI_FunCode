import { draftName } from "./drafts.js";
import { button, draftMenus } from "./menus.js";

// Nodes 2.0 captures middle pointers for canvas panning before a tab receives
// them. Keep the browser's native auxclick on these buttons only.
window.addEventListener("pointerdown", event => {
    if (event.button === 1 && event.target.closest?.(".fc-draft-tabs [role=tab]")) {
        event.stopPropagation();
    }
}, true);

export function createBar(run) {
    const bar = document.createElement("div");
    bar.className = "fc-drafts";
    const tabs = document.createElement("div");
    tabs.className = "fc-draft-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "提示词草稿");
    const left = button("left", "向左滚动"), right = button("right", "向右滚动");
    const add = button("add", "新建空白草稿"), copy = button("copy", "复制当前草稿");
    const swap = button("switch", "切换到上次使用的草稿");
    const all = button("all", "全部草稿");
    const count = document.createElement("span");
    all.append(count);
    all.setAttribute("aria-haspopup", "dialog");
    all.setAttribute("aria-expanded", "false");
    bar.append(left, tabs, right, add, copy, swap, all);
    const menus = draftMenus(bar, run);
    const buttons = new Map();
    let book, drag, frame, suppressClick, step;

    function reveal(tab) {
        if (!tab) return;
        if (tab.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = tab.offsetLeft;
        else if (tab.offsetLeft + tab.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
            tabs.scrollLeft = tab.offsetLeft + tab.offsetWidth - tabs.clientWidth;
        }
    }

    function arrows() {
        left.disabled = tabs.scrollLeft <= 0;
        right.disabled = tabs.scrollLeft + tabs.clientWidth >= tabs.scrollWidth - 1;
    }

    function layout() {
        if (!bar.isConnected) return;
        // Measure without the arrows so they disappear when the last tab fits.
        tabs.style.maxWidth = "";
        left.hidden = right.hidden = true;
        if (tabs.scrollWidth > tabs.clientWidth) {
            left.hidden = right.hidden = false;
            if (tabs.clientWidth < step - 2) left.hidden = right.hidden = true;
        }
        // Fit whole numbers: a clipped "12" can look like a different page.
        const capacity = Math.max(1, Math.floor((tabs.clientWidth + 2) / step));
        tabs.style.maxWidth = capacity * step - 2 + "px";
        tabs.scrollLeft = Math.round(tabs.scrollLeft / step) * step;
        reveal(buttons.get(book.current));
        arrows();
    }

    tabs.onscroll = arrows;
    left.onclick = () => { tabs.scrollLeft -= tabs.clientWidth + 2; };
    right.onclick = () => { tabs.scrollLeft += tabs.clientWidth + 2; };
    add.onclick = () => run("add");
    copy.onclick = () => run("copy", book.current);
    swap.onclick = () => run("switch", book.previous);
    all.onclick = () => menus.show(all, "all", book);
    bar.onwheel = e => {
        e.stopPropagation();
        e.preventDefault();
        menus.hideTip();
        const delta = e.deltaX || e.deltaY;
        tabs.scrollLeft += Math.sign(delta) * step;
    };
    for (const type of ["pointerdown", "mousedown", "click", "dblclick", "auxclick", "contextmenu"]) {
        bar.addEventListener(type, e => {
            if (type === "contextmenu" || type === "mousedown") e.preventDefault();
            e.stopPropagation();
        });
    }
    bar.onkeydown = e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") return;
        e.stopPropagation();
    };

    function clearMarker() {
        if (drag?.marker) delete drag.marker.dataset.drop;
    }

    function markGap() {
        const { x, draft } = drag;
        const rect = tabs.getBoundingClientRect();
        const before = tabs.scrollLeft;
        if (x < rect.left + 9) tabs.scrollLeft -= 5;
        else if (x > rect.right - 9) tabs.scrollLeft += 5;
        const peers = book.drafts.filter(d => d.pinned === draft.pinned);
        let target = peers.find(d => {
            const box = buttons.get(d).getBoundingClientRect();
            return x < box.x + box.width / 2;
        });
        const end = !target;
        if (end) target = peers.at(-1);
        clearMarker();
        drag.marker = buttons.get(target);
        drag.marker.dataset.drop = end ? "after" : "before";
        drag.at = book.drafts.indexOf(target) + Number(end);
        if (tabs.scrollLeft !== before) frame = requestAnimationFrame(markGap);
    }

    function finish(apply) {
        if (!drag) return;
        clearMarker();
        cancelAnimationFrame(frame);
        const { draft, at } = drag;
        drag = null;
        if (apply && at !== undefined) run("move", draft, at);
    }

    function createTab(draft) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.setAttribute("role", "tab");
        tab.textContent = draft.id;
        tab.dataset.id = draft.id;
        tab.onpointerenter = e => {
            if (!drag && e.pointerType !== "touch") menus.preview(tab, draft);
        };
        tab.onpointerleave = menus.hideTip;
        tab.onpointerdown = e => {
            suppressClick = false;
            if (e.button !== 0) return;
            menus.hideTip();
            drag = { draft, x: e.clientX, start: e.clientX };
            tab.setPointerCapture(e.pointerId);
        };
        tab.onpointermove = e => {
            if (drag?.draft !== draft || !e.buttons) return;
            if (!suppressClick && Math.abs(e.clientX - drag.start) < 5) return;
            suppressClick = true;
            drag.x = e.clientX;
            cancelAnimationFrame(frame);
            markGap();
        };
        tab.onpointerup = () => finish(true);
        tab.onlostpointercapture = tab.onpointercancel = () => finish(false);
        tab.onclick = e => {
            if (suppressClick && e.detail) return;
            if (e.detail !== 2) run("select", draft);
        };
        tab.ondblclick = () => menus.show(tab, "rename", book, draft);
        tab.onauxclick = e => { if (e.button === 1) run("close", draft); };
        tab.oncontextmenu = () => menus.show(tab, "actions", book, draft);
        tab.onkeydown = e => {
            if (e.key === "F2") menus.show(tab, "rename", book, draft);
            else if (e.key === "Delete") run("close", draft);
            else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                const next = e.key === "ArrowLeft" ? tab.previousElementSibling : tab.nextElementSibling;
                next?.focus();
            } else return;
            e.preventDefault();
        };
        return tab;
    }

    function label(draft) {
        const tab = buttons.get(draft);
        if (!tab) return;
        const text = draft.id + " · " + draftName(draft) + (draft.pinned ? "（已固定）" : "");
        if (tab.getAttribute("aria-label") !== text) tab.setAttribute("aria-label", text);
    }

    function render(state) {
        book = state;
        const width = Math.max(25, String(book.next - 1).length * 7 + 9);
        step = width + 2;
        tabs.style.setProperty("--tab-width", width + "px");
        const kept = new Set(book.drafts);
        for (const [draft, tab] of buttons) {
            if (!kept.has(draft)) {
                tab.remove();
                buttons.delete(draft);
            }
        }
        let next = tabs.firstElementChild;
        for (const draft of book.drafts) {
            const tab = buttons.get(draft) ?? createTab(draft);
            buttons.set(draft, tab);
            const active = draft === book.current;
            tab.setAttribute("aria-selected", String(active));
            label(draft);
            tab.tabIndex = active ? 0 : -1;
            tab.toggleAttribute("data-pinned", draft.pinned);
            if (tab !== next) tabs.insertBefore(tab, next);
            next = tab.nextElementSibling;
        }
        swap.disabled = !book.previous;
        count.textContent = book.drafts.length;
        all.title = "全部草稿（" + book.drafts.length + "）";
        layout();
    }

    function detach() {
        finish(false);
        menus.close();
        bar.remove();
    }

    return { bar, render, label, layout, detach, close: menus.close };
}
