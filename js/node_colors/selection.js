// Never set color/bgcolor during a preview. Comfy serializes those properties
// even when a save, auto-queue or history snapshot happens during a hover.
export const isGroup = item => item instanceof LiteGraph.LGraphGroup;
export const canColor = item => typeof item?.setColorOption === "function" &&
    (isGroup(item) || item instanceof LiteGraph.LGraphNode);

export function selection(canvas, clicked) {
    if (!canvas?.graph || canvas.read_only || canvas.selectOnly) return [];
    const items = Array.from(canvas.selectedItems ?? []).filter(canColor);
    return canColor(clicked) && !items.includes(clicked) ? [clicked] : items;
}

export function matches(item, option) {
    if (isGroup(item)) return item.color === option?.groupcolor;
    return item.color === option?.color && item.bgcolor === option?.bgcolor;
}

// Shadow only the rendering members of the selected instances. On cleanup
// restore even a third-party own descriptor without touching class prototypes.
function override(item, key, value, undo) {
    const own = Object.getOwnPropertyDescriptor(item, key);
    if (own ? !own.configurable : !Object.isExtensible(item)) return;
    Object.defineProperty(item, key, { configurable: true, writable: true, value });
    undo.push(() => {
        if (Object.getOwnPropertyDescriptor(item, key)?.value !== value) return;
        if (own) Object.defineProperty(item, key, own);
        else delete item[key];
    });
}

export function previewColors(canvas, items, option) {
    const undo = [];
    const styles = [];
    const restore = () => {
        for (const reset of undo.splice(0)) reset();
        canvas.setDirty(true, true);
    };
    try {
        for (const item of items) {
            if (isGroup(item)) {
                const view = Object.create(item, { color: { value: option.groupcolor } });
                override(item, "draw", item.draw.bind(view), undo);
                continue;
            }
            // Use the native rendering getters for the current theme's lightness
            // and opacity, without assigning to any tracked node state.
            const view = Object.create(item, {
                color: { value: option.color }, bgcolor: { value: option.bgcolor },
            });
            const title = view.renderingColor ?? option.color;
            const body = view.renderingBgColor ?? option.bgcolor;
            if (LiteGraph.vueNodesMode) {
                const id = CSS.escape(String(item.id));
                styles.push(`[data-node-id="${id}"][data-node-type] [data-part="node-frame"] {
                    background-color: ${title} !important; --node: ${body} !important;
                    --fc-preview-title: ${title};
                }`);
            } else {
                override(item, "renderingColor", title, undo);
                override(item, "renderingBgColor", body, undo);
            }
        }
        if (styles.length) {
            const sheet = document.createElement("style");
            sheet.textContent = styles.join("\n");
            document.head.append(sheet);
            undo.push(() => sheet.remove());
        }
        canvas.setDirty(true, true);
        return restore;
    } catch (error) {
        restore();
        throw error;
    }
}

export function applyColors(canvas, items, option) {
    const changed = items.filter(item => !matches(item, option));
    if (!changed.length) return;
    changeCanvas(canvas, () => {
        for (const item of changed) item.setColorOption(option);
    });
}

export function changeCanvas(canvas, update) {
    if (canvas.read_only || canvas.selectOnly) return;
    // The canvas events drive Comfy's undo tracker. One pair covers the
    // entire selection. Older LiteGraph builds use graph callbacks.
    const events = canvas.emitBeforeChange && canvas.emitAfterChange;
    if (events) canvas.emitBeforeChange();
    else canvas.graph.beforeChange();
    try {
        update();
    } finally {
        if (events) canvas.emitAfterChange();
        else canvas.graph.afterChange();
        canvas.setDirty(true, true);
    }
}

export { changeCanvas as changeColors };
