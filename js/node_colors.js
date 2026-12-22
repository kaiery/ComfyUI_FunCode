import { app } from "../../scripts/app.js";
import { matchingBase, openPanel } from "./node_colors/panel.js";
import { canColor, isGroup, selection } from "./node_colors/selection.js";

const command = "FunCode.NodeColors";
const label = "FunCode 节点配色";
let closePanel;
let pendingIndicator;

// Native colours set an inline icon colour. Custom pairs are unrecognised
// by getColorOption(), so supply a fallback without editing the shared palette.
function syncIndicator() {
    if (pendingIndicator) return;
    pendingIndicator = requestAnimationFrame(() => {
        pendingIndicator = null;
        const icon = document.querySelector('[data-selection-toolbox] [data-testid="color-picker-current-color"]');
        if (!icon) return;
        const items = selection(app.canvas);
        const first = items.find(item => !isGroup(item)) ?? items[0];
        let color = "";
        if (first && !first.getColorOption?.()) {
            const mixed = !isGroup(first) && items.some(isGroup);
            const same = mixed ? matchingBase(items) : items.every(item =>
                item.color === first.color && item.bgcolor === first.bgcolor);
            if (same) color = isGroup(first) ? first.color : first.bgcolor && first.renderingBgColor;
        }
        icon.parentElement.style.setProperty("--fc-indicator", color || "");
    });
}

function open(anchor, clicked) {
    closePanel?.();
    const items = selection(app.canvas, clicked);
    if (!items.length) return;
    closePanel = openPanel(app.canvas, items, anchor, () => { closePanel = null; });
}

// The native picker is mounted on demand. Extend just its open row after Vue
// renders, without changing node_colors or watching the whole document.
function extendPicker(trigger) {
    const toolbox = trigger.closest("[data-selection-toolbox]");
    const row = toolbox?.querySelector('[data-testid="noColor"]')?.closest('[role="group"]');
    if (!toolbox || !selection(app.canvas).length) return;
    toolbox.toggleAttribute("data-fc-color-fallback", !row);
    if (!row || row.querySelector(".fc-color-more")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fc-color-more";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", event => {
        event.stopPropagation();
        trigger.click();
        open(trigger);
    });
    row.append(button);
    // A workflow tab bar may cover the row even when it fits in the viewport.
    const rect = row.getBoundingClientRect();
    const offset = Math.max(6 - rect.left, Math.min(0, innerWidth - rect.right - 6));
    if (offset) row.style.translate = `${offset}px`;
    const chip = button.getBoundingClientRect();
    if (rect.top < 4 || !button.contains(document.elementFromPoint(chip.x + chip.width / 2, chip.y + chip.height / 2))) {
        row.style.translate = `${offset}px ${toolbox.getBoundingClientRect().bottom + 6 - rect.top}px`;
        row.classList.add("fc-color-below");
    }
}

app.registerExtension({
    name: command,
    setup() {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = new URL("./node_colors/panel.css", import.meta.url).href;
        document.head.append(css);
        document.addEventListener("litegraph:canvas", event => {
            if (event.detail?.subType === "after-change") syncIndicator();
        });
        app.ui?.settings?.addEventListener?.("Comfy.ColorPalette.change", syncIndicator);
        document.addEventListener("click", event => {
            const trigger = event.target.closest?.("[data-selection-toolbox] button");
            if (!trigger) return;
            syncIndicator();
            if (trigger.querySelector('[data-testid="color-picker-current-color"]') &&
                !trigger.closest("[data-selection-toolbox]").querySelector(".fc-color-more")) {
                requestAnimationFrame(() => extendPicker(trigger));
            }
        }, true);
    },
    commands: [{
        id: command,
        label,
        icon: "pi pi-palette fc-color-command",
        function: () => open(document.querySelector(".fc-color-command")?.closest("button")),
    }],
    // CSS hides the fallback command when the native picker is available.
    getSelectionToolboxCommands(item) {
        if (!canColor(item)) return [];
        syncIndicator();
        return [command];
    },
    getNodeMenuItems(node) {
        if (!canColor(node) || app.canvas?.read_only || app.canvas?.selectOnly) return [];
        return [{ content: label, callback: () => open(null, node) }];
    },
});
