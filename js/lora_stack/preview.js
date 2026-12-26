import { mediaUrl, playPreview } from "../model_gallery/media.js";
import { label, modelSize } from "../model_gallery/catalog.js";
import { canPlay, originLabel, settings } from "../model_gallery/settings.js";

export class FloatingPreview {
    schedule(row, item, info, version) {
        this.hide();
        this.row = row;
        this.timer = setTimeout(() => {
            if (!row.isConnected || info.error) return;
            const host = document.createElement("div");
            host.className = "funcode-lora-preview";
            this.host = host;
            const root = host.attachShadow({ mode: "open" });
            root.innerHTML = `<link rel="stylesheet" href="${new URL("./style.css", import.meta.url).href}">
                <div class="popover"><div class="preview"><img alt="暂无预览"></div>
                <div class="details">
                    <div class="path"><span></span><strong></strong></div>
                    <div class="meta"><strong></strong><span></span></div>
                    <div class="words"></div>
                </div></div>`;
            const get = selector => root.querySelector(selector);
            const path = label(item.path, info.embedding);
            const start = path.lastIndexOf("/") + 1;
            get(".path span").textContent = path.slice(0, start);
            get(".path strong").textContent = path.slice(start);
            get(".meta strong").textContent = info.base;
            get(".meta span").textContent = (info.base ? " · " : "") + modelSize(info.size);
            const words = get(".words");
            words.hidden = item.kind !== "loras";
            words.textContent = info.triggers.join(", ") || (info.triggerStatus === "empty" ? "无需触发词" : "暂无触发词");
            const note = [item.kind === "loras" && info.triggerOrigin && originLabel(info.triggerOrigin),
                ...(info.warnings || [])].filter(Boolean).join(" · ");
            if (note) {
                const source = document.createElement("small");
                source.textContent = note;
                get(".details").append(source);
            }
            words.classList.toggle("no-words", !info.triggers.length);
            const rect = row.getBoundingClientRect();
            const position = () => {
                if (this.host !== host) return;
                const width = host.offsetWidth;
                const x = rect.right + 12 + width <= innerWidth ? rect.right + 12 : rect.left - 12 - width;
                host.style.left = Math.max(6, Math.min(innerWidth - width - 6, x)) + "px";
                host.style.top = Math.max(6, Math.min(innerHeight - host.offsetHeight - 6,
                    rect.top + (rect.height - host.offsetHeight) / 2)) + "px";
            };
            host.style.cssText = "position:fixed;z-index:100000;pointer-events:none;visibility:hidden";
            get("link").onload = () => {
                position();
                host.style.visibility = "visible";
            };
            document.body.append(host);
            this.observer = new ResizeObserver(position);
            this.observer.observe(host);
            const img = get("img");
            const media = { ...item, cover: info.cover, coverVideo: info.coverVideo };
            img.src = mediaUrl(media, "hover", version);
            img.onerror = () => { img.hidden = true; };
            if (info.video && canPlay("rows")) this.stop = playPreview(get(".preview"), media, version);
        }, settings.delay);
    }

    hide() {
        clearTimeout(this.timer);
        this.observer?.disconnect();
        this.stop?.();
        this.host?.remove();
        this.row = this.stop = this.host = this.observer = null;
    }
}
