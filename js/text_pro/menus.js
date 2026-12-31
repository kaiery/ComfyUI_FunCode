import { draftName } from "./drafts.js";

const paths = {
    add: "M5 12h14M12 5v14",
    copy: "M9 9h11v12H9zM15 5V3H4v12h1",
    switch: "M3 8h17l-4-4M21 16H4l4 4",
    left: "m15 6-6 6 6 6", right: "m9 6 6 6-6 6", all: "m6 9 6 6 6-6",
    more: "M5 12h.1M12 12h.1M19 12h.1",
    rename: "m4 16 12-12 4 4-12 12H4zM14 6l4 4",
    close: "M6 6l12 12M18 6 6 18",
    pin: "M7 3h10M9 3v7l-4 5h14l-4-5V3M12 15v6",
    restore: "M4 10a8 8 0 1 1 1 7M4 4v6h6M12 8v5l3 1",
};

export function button(action, label, caption = "") {
    const el = document.createElement("button");
    el.type = "button";
    el.dataset.action = action;
    el.title = label;
    el.setAttribute("aria-label", label);
    // Only these constant icon paths go into markup. Draft names and text stay literal.
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[action] + '"/></svg>';
    if (caption) el.append(caption);
    return el;
}

function place(panel, anchor, beside = false) {
    const rect = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = panel;
    let x = rect.left, y = rect.bottom + 5;
    if (beside) {
        x = rect.right + 6;
        if (x + w > innerWidth - 6) x = rect.left - w - 6;
        y = rect.top;
    } else if (y + h > innerHeight - 6 && rect.top > h + 6) {
        y = rect.top - h - 6;
    }
    panel.style.left = Math.max(6, Math.min(x, innerWidth - w - 6)) + "px";
    panel.style.top = Math.max(6, Math.min(y, innerHeight - h - 6)) + "px";
}

export function draftMenus(bar, run) {
    let tip, timer, menu, events;

    function hideTip() {
        clearTimeout(timer);
        tip?.remove();
        tip = null;
    }

    function preview(anchor, draft, beside = false) {
        hideTip();
        if (menu && !beside) return;
        timer = setTimeout(() => {
            if (!anchor.isConnected || !anchor.matches(":hover")) return;
            tip = document.createElement("div");
            tip.className = "fc-draft-tip";
            tip.setAttribute("role", "tooltip");
            const name = document.createElement("strong"), text = document.createElement("div");
            name.textContent = draft.id + " · " + draftName(draft);
            text.textContent = draft.text.trim().slice(0, 400) || "空白草稿";
            const stats = document.createElement("small");
            stats.textContent = [...draft.text].length + " 字符 · " + draft.text.split("\n").length + " 行";
            tip.append(name, text, stats);
            document.body.append(tip);
            place(tip, anchor, beside);
        }, 340);
    }

    function close() {
        hideTip();
        events?.abort();
        menu?.remove();
        menu = events = null;
        bar.querySelector('[data-action="all"]').setAttribute("aria-expanded", "false");
    }

    function open(anchor, kind, book, draft) {
        close();
        events = new AbortController();
        const { signal } = events;
        const panel = menu = document.createElement("div");
        panel.className = "fc-draft-menu " + kind;
        panel.tabIndex = -1;
        panel.setAttribute("role", "dialog");
        const heading = kind === "all" ? "全部草稿" : kind === "rename" ? "重命名草稿" : "管理草稿";
        panel.setAttribute("aria-label", heading);
        const cancel = () => {
            close();
            if (anchor.isConnected) anchor.focus({ preventScroll: true });
        };
        function command(action, target, name) {
            close();
            run(action, target, name);
        }
        function option(action, label, target, disabled = false) {
            const el = button(action, label, label);
            el.disabled = disabled;
            el.onclick = () => command(action, target);
            return el;
        }
        let enter;
        if (kind === "rename") {
            const input = document.createElement("input");
            input.type = "text";
            input.value = draft.name || draftName(draft);
            input.placeholder = "留空恢复自动命名";
            input.setAttribute("aria-label", heading);
            const label = document.createElement("label");
            label.append("重命名草稿 " + draft.id, input);
            enter = () => command("name", draft, input.value.trim());
            const submit = document.createElement("button");
            submit.type = "button";
            submit.textContent = "确定";
            submit.onclick = enter;
            panel.append(label, submit);
        } else if (kind === "actions") {
            const rename = option("rename", "重命名", draft);
            rename.onclick = () => open(anchor, "rename", book, draft);
            panel.append(rename, option("copy", "复制草稿", draft),
                option("pin", draft.pinned ? "取消固定" : "固定草稿", draft),
                option("close", "关闭草稿", draft, draft.pinned || book.drafts.length === 1));
        } else {
            anchor.setAttribute("aria-expanded", "true");
            const search = document.createElement("input");
            search.type = "search";
            search.placeholder = "搜索编号、名称或提示词";
            search.setAttribute("aria-label", "搜索草稿");
            const list = document.createElement("div");
            list.className = "fc-draft-list";
            list.onscroll = hideTip;
            const render = () => {
                hideTip();
                const query = search.value.trim().toLowerCase();
                list.replaceChildren();
                for (const item of book.drafts) {
                    const name = draftName(item);
                    if (query && !String(item.id).includes(query) && !name.toLowerCase().includes(query) &&
                        !item.text.toLowerCase().includes(query)) continue;
                    const row = document.createElement("div");
                    const pick = document.createElement("button");
                    pick.type = "button";
                    pick.dataset.id = item.id;
                    pick.setAttribute("aria-current", String(item === book.current));
                    const id = document.createElement("b"), title = document.createElement("span");
                    id.textContent = item.id;
                    title.textContent = name;
                    pick.append(id, title);
                    if (item.pinned) pick.dataset.pinned = "true";
                    pick.onclick = () => command("select", item);
                    const more = button("more", "管理草稿 " + item.id);
                    more.onclick = () => open(anchor, "actions", book, item);
                    row.oncontextmenu = e => { e.preventDefault(); more.click(); };
                    row.onpointerenter = () => preview(row, item, true);
                    row.onpointerleave = hideTip;
                    row.append(pick, more);
                    list.append(row);
                }
                if (!list.childElementCount) list.textContent = "没有匹配的草稿";
                list.scrollTop = 0;
            };
            render();
            search.oninput = render;
            enter = () => list.querySelector("button[data-id]")?.click();
            const footer = document.createElement("div");
            footer.className = "fc-draft-commands";
            footer.append(option("add", "新建"), option("copy", "复制", book.current),
                option("switch", "切换", book.previous, !book.previous),
                option("restore", "恢复", null, !book.closed.length));
            footer.querySelector('[data-action="switch"]').title = "切换到上次使用的草稿";
            footer.querySelector('[data-action="restore"]').title = "恢复最近关闭的草稿";
            panel.append(search, list, footer);
        }

        for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu", "wheel"]) {
            panel.addEventListener(type, e => e.stopPropagation());
        }
        panel.onkeydown = e => {
            e.stopPropagation();
            if (e.isComposing) return;
            if (e.key === "Escape") {
                e.preventDefault();
                cancel();
            } else if (e.key === "Enter" && e.target.matches("input")) {
                e.preventDefault();
                if (!e.ctrlKey && !e.metaKey && !e.altKey) enter?.();
            }
        };
        document.body.append(panel);
        place(panel, anchor);
        const input = panel.querySelector("input");
        (input ?? panel).focus({ preventScroll: true });
        if (kind === "rename") input.select();
        panel.querySelector('[aria-current=true]')?.scrollIntoView({ block: "nearest" });
        document.addEventListener("pointerdown", e => {
            if (!panel.contains(e.target) && !(kind === "all" && anchor.contains(e.target))) close();
        }, { signal, capture: true });
        document.addEventListener("wheel", e => {
            if (!panel.contains(e.target)) close();
        }, { signal, capture: true, passive: true });
        window.addEventListener("resize", close, { signal });
        window.addEventListener("blur", close, { signal });
    }

    return {
        preview, hideTip, close,
        show(anchor, type, book, draft) {
            if (type === "all" && menu?.classList.contains("all")) close();
            else open(anchor, type, book, draft);
        },
    };
}
