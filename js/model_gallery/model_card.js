import { VirtualImageGrid } from "../preview_image_grid.js";
import { basename, kinds } from "./catalog.js";
import { button, icon, playPreview } from "./media.js";

export class ModelGrid extends VirtualImageGrid {
    layout(availableWidth) {
        // Start with the original full-width layout. Scale both dimensions
        // together, including when the viewport fits fewer cards per row.
        const base = super.layout(availableWidth, 10);
        // Don't stretch a single remaining column into a landscape card.
        const baseWidth = Math.min(base.cardWidth, base.cardHeight * 0.8);
        const scale = Math.min(this.getState().scale, availableWidth / baseWidth);
        const cardWidth = baseWidth * scale;
        const cardHeight = base.cardHeight * scale;
        const gap = Math.max(8, Math.round(base.gap * scale));
        const columns = Math.max(1, Math.floor((availableWidth + gap) / (cardWidth + gap) + 1e-8));
        return { gap, columns, cardWidth, cardHeight };
    }

    createCard(key) {
        const state = this.getState();
        const model = state.index.get(key);
        const item = document.createElement("div");
        item.className = "funcode-gallery-card";
        item.tabIndex = 0;
        item.dataset.filename = key;
        item.setAttribute("role", "group");
        item.setAttribute("aria-label", model.path);
        item.title = model.path;
        item.innerHTML = `
            <div class="art">${icon("image")}<img alt="" decoding="async"></div>
            <div class="tools">
                <b class="${model.kind}">${kinds[model.kind]}</b>
                ${button("star", "star", "收藏 · 暂未开放", true)}
                ${button("edit", "edit", "编辑 · 暂未开放", true)}
                ${button("copy", "copy", "复制模型信息")}
            </div>
            <span class="added">${icon("tick")}已添加</span>
            ${model.video ? `<span class="movie">${icon("play")}</span>` : ""}
            <div class="confirm" hidden>
                <button class="primary"></button>
                <button data-action="cancel">取消</button>
            </div>
            <div class="filename"></div>`;
        item.querySelector(".filename").textContent = basename(model.path);
        const img = item.querySelector("img");
        img.onerror = () => { img.hidden = true; };
        img.onload = () => { img.hidden = false; };
        if (model.video) {
            item.onpointerenter = event => {
                if (event.pointerType === "touch") return;
                this.stopHover();
                this.hoverTimer = setTimeout(() => {
                    if (item.isConnected && !this.disposed && !state.busy) {
                        this.stopPlayer = playPreview(item.querySelector(".art"), model, state.version);
                    }
                }, 300);
            };
            item.onpointerleave = () => this.stopHover();
        }
        return { item, img, buttons: [], confirm: item.querySelector(".confirm") };
    }

    stopHover() {
        clearTimeout(this.hoverTimer);
        this.stopPlayer?.();
        this.stopPlayer = null;
    }

    updateCards() {
        const { added, index, pending } = this.getState();
        for (const [key, card] of this.cards) {
            const model = index.get(key);
            const chosen = model.kind === "loras" && added.has(model.path);
            card.item.classList.toggle("chosen", chosen);
            card.confirm.hidden = key !== pending;
            if (key === pending) {
                const primary = card.confirm.querySelector(".primary");
                primary.dataset.action = chosen ? "remove" : "use";
                primary.textContent = chosen ? "移除" : "使用";
            }
        }
    }

    render() {
        super.render();
        this.updateCards();
    }

    dispose() {
        this.stopHover();
        super.dispose();
    }
}
