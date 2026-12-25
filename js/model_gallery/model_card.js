import { VirtualImageGrid } from "../preview_image_grid.js";
import { basename, kinds } from "./catalog.js";
import { button, icon, playPreview } from "./media.js";

export class ModelGrid extends VirtualImageGrid {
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
                <button data-action="use" class="primary">使用</button>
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
            card.confirm.hidden = key !== pending || chosen;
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
