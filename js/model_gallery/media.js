import { api } from "../../../scripts/api.js";

const icons = {
    gallery: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 17.5h7M17.5 14v7",
    close: "M6 6l12 12M18 6 6 18",
    drag: "M9 6h.1M15 6h.1M9 12h.1M15 12h.1M9 18h.1M15 18h.1",
    copy: "M9 9h11v12H9zM15 5V3H4v12h1",
    palette: "M12 22a10 10 0 1 1 10-10c0 3-2 4-4.5 4H15a2 2 0 0 0-1.5 3.3A1.6 1.6 0 0 1 12 22ZM7 11h.5M10 7h.5M15 7h.5M18 11h.5",
    edit: "m4 16 12-12 4 4-12 12H4zM14 6l4 4",
    star: "m12 3 3 6 6 .8-4.5 4.4 1.2 6.3-5.7-3-5.7 3 1.2-6.3L3 9.8 9 9Z",
    tick: "m4 12 5 5L20 6",
    right: "m9 6 6 6-6 6",
    left: "m15 6-6 6 6 6",
    refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
    folder: "M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2zM3 10h18",
    image: "M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 6M8 8h.1",
    play: "M7 4v16l12-8z",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    settings: "M4 7h7m4 0h5M4 17h3m4 0h9M13 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M9 15a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
};

export function icon(name) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="${name === "drag" ? 3.5 : 1.8}" stroke-linecap="round" stroke-linejoin="round">
        <path d="${icons[name]}"/></svg>`;
}

export function button(action, glyph, title, disabled = false) {
    return `<button type="button" data-action="${action}" title="${title}" aria-label="${title}"
        ${disabled ? "disabled" : ""}>${icon(glyph)}</button>`;
}

export function mediaUrl(item, size, version) {
    const params = new URLSearchParams({ kind: item.kind, path: item.path, size, v: version });
    if (item.media) params.set("media", item.media);
    else if (item.cover && size !== "video") params.set("cover", item.cover);
    else if (item.coverVideo && item.cover) params.set("media", item.cover);
    return api.apiURL("/funcode/models/" + (size === "video" ? "video" : "thumbnail") + "?" + params);
}

async function send(path, options) {
    const response = await api.fetchApi("/funcode/models/" + path, { cache: "no-store", ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || "无法读取模型"), { status: response.status });
    return data;
}

export const request = (action, query, signal) => send(action + "?" + new URLSearchParams(query), { signal });
export const post = (action, data, signal) => send(action, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal,
});

export async function copyText(text, parent) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // On non-HTTPS LAN hosts the fallback must live inside the active dialog.
        const field = document.createElement("textarea");
        field.style.cssText = "position:fixed;opacity:0;left:-9999px";
        field.value = text;
        parent.append(field);
        try {
            field.select();
            return document.execCommand("copy");
        } catch {
            return false;
        } finally {
            field.remove();
        }
    }
}

// Shared across galleries and floating previews. Only one decoder is active.
let active;
export function playPreview(container, item, version) {
    active?.();
    const video = document.createElement("video");
    video.muted = video.loop = video.playsInline = true;
    video.style.visibility = "hidden";
    container.append(video);
    function stop() {
        if (active !== stop) return;
        active = null;
        video.onerror = null;
        video.pause();
        video.removeAttribute("src");
        video.load();
        video.remove();
    }
    active = stop;
    video.onerror = stop;
    video.onplaying = () => { video.style.visibility = "visible"; };
    video.src = mediaUrl(item, "video", version);
    video.play().catch(stop);
    return stop;
}
