import { button } from "../model_gallery/media.js";
import { adjust } from "./state.js";

export function weightControl(label, id = "") {
    return `<span class="weight">
        ${button("minus", "left", "减小" + label + " 0.05")}
        <input ${id ? `id="${id}"` : ""} type="number" min="-100" max="100" step="any"
            aria-label="${label}" title="输入${label} · 滚轮 ±0.01">
        ${button("plus", "right", "增大" + label + " 0.05")}
    </span>`;
}

export function bindWeight(input, read, write) {
    function move(direction, event) {
        if (input.disabled) return;
        const value = read();
        const next = adjust(value, direction, event);
        if (next !== value) write(next);
    }
    input.previousElementSibling.onclick = event => move(-1, event);
    input.nextElementSibling.onclick = event => move(1, event);
    input.onwheel = event => {
        if (input.disabled || !event.deltaY || event.shiftKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        move(-Math.sign(event.deltaY), event);
    };
    input.onkeydown = event => {
        if (event.key === "Enter" || event.key === "Escape") input.blur();
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        move(event.key === "ArrowUp" ? 1 : -1, event);
    };
}
