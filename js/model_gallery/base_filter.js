import { baseNameFor } from "./catalog.js";
import { post } from "./media.js";

// Restrict header reads to the current search result. A cold disk can take
// seconds per hundred models, so present choices while later batches arrive.
export function baseFilter(dialog, apply, draw) {
    const get = selector => dialog.querySelector(selector);
    const panel = get("#bases"), toggle = get("#base-toggle"), choices = get("#base-list");
    const status = get("#base-status"), clear = get("[data-action=clear-base]");
    const resolved = item => item.base || item.detectedBase != null;
    let items = [], selected = null, work, restore;
    const layout = new ResizeObserver(place);

    function place() {
        if (panel.hidden) return;
        const rect = toggle.getBoundingClientRect();
        const below = innerHeight - rect.bottom - 12;
        const above = below < 185 && rect.top > below;
        panel.style.left = Math.max(6, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + "px";
        panel.style.top = above ? "auto" : rect.bottom + 4 + "px";
        panel.style.bottom = above ? innerHeight - rect.top + 4 + "px" : "auto";
        panel.style.maxHeight = Math.max(85, above ? rect.top - 12 : below) + "px";
    }
    function stop() {
        work?.abort();
        work = null;
    }
    function close() {
        if (panel.hidden) return false;
        layout.disconnect();
        if (panel.contains(dialog.getRootNode().activeElement)) toggle.focus({ preventScroll: true });
        panel.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
        if (selected === null) stop();
        return true;
    }
    function reflect() {
        toggle.querySelector("span").textContent = selected === null ? "基础模型" : selected || "未识别";
        toggle.classList.toggle("active", selected !== null);
        clear.hidden = selected === null;
    }
    function select(value) {
        toggle.focus({ preventScroll: true });
        selected = value;
        reflect();
        close();
        apply();
    }
    function showChoices() {
        const counts = new Map();
        for (const model of items) {
            if (!resolved(model)) continue;
            const name = baseNameFor(model);
            const key = name.toLowerCase();
            if (!counts.has(key)) counts.set(key, { name, count: 0 });
            counts.get(key).count++;
        }
        const sorted = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
        const entries = [{ name: null, count: items.length }, ...sorted];
        const existing = new Map([...choices.children].map(button => [button.value, button]));
        let next = choices.firstElementChild;
        for (const { name, count } of entries) {
            const key = name === null ? "" : "#" + name.toLowerCase();
            const button = existing.get(key) || document.createElement("button");
            if (!existing.has(key)) {
                button.value = key;
                button.innerHTML = "<span></span><small></small>";
                button.firstChild.textContent = name === null ? "全部基础模型" : name || "未识别";
                button.title = button.firstChild.textContent;
                button.onclick = () => select(name);
            }
            existing.delete(key);
            button.lastChild.textContent = count;
            button.setAttribute("aria-pressed", String(name?.toLowerCase() === selected?.toLowerCase()));
            if (button !== next) choices.insertBefore(button, next);
            next = button.nextElementSibling;
        }
        for (const button of existing.values()) button.remove();
    }
    function render(progress = "", initial = false) {
        status.textContent = progress || "优先手动值与元数据，缺失时参考一级目录";
        if (!panel.hidden) showChoices();
        if (selected === null) {
            if (initial) draw(items, "", restore);
            return;
        }
        const matches = items.filter(model => resolved(model) &&
            baseNameFor(model).toLowerCase() === selected.toLowerCase());
        draw(matches, progress, restore, !initial);
        if (matches.length || !progress) restore = null;
    }
    async function scan(initial = false) {
        if (work) return showChoices();
        const missing = panel.hidden && selected === null ? [] : items.filter(item => !resolved(item));
        const progress = n => n < missing.length ? `读取中 ${n} / ${missing.length}` : "";
        render(progress(0), initial);
        if (!missing.length) return;
        const current = work = new AbortController();
        const { signal } = current;
        try {
            let i = 0;
            while (i < missing.length) {
                const batch = missing.slice(i, i + (i ? 80 : 12));
                const { bases } = await post("bases", { models: batch.map(({ kind, path }) => ({ kind, path })) }, signal);
                if (signal.aborted) return;
                batch.forEach((item, index) => { item.detectedBase = bases[index]; });
                i += batch.length;
                render(progress(i));
            }
        } catch (error) {
            if (!signal.aborted) render(error.message + " · 重新打开筛选可重试");
        } finally {
            if (current === work) work = null;
        }
    }
    toggle.onclick = () => {
        if (!panel.hidden) return close();
        panel.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        layout.observe(dialog);
        layout.observe(get(".summary"));
        place();
        scan();
    };
    clear.onclick = () => select(null);
    dialog.addEventListener("pointerdown", e => { if (!e.target.closest(".base-filter")) close(); });
    dialog.addEventListener("focusin", e => { if (!e.target.closest(".base-filter")) close(); });
    return {
        close, stop,
        get value() { return selected; },
        reset(value) {
            selected = typeof value === "string" ? value : null;
            reflect();
        },
        filter(models, anchor) {
            stop();
            items = models;
            restore = anchor;
            scan(true);
        },
    };
}
