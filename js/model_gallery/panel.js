import { app } from "../../../scripts/app.js";

const CORNER = 16;

// Both gallery controls use the same canvas insets and serialization rules.
export function addGalleryWidget(node, name, panel, type, height, minWidth) {
    const minHeight = () => height - (app.extensionManager.setting.get("Comfy.VueNodes.Enabled") === false ? 12 : 0);
    const widget = node.addDOMWidget(name, type, panel.host, {
        hideOnZoom: false, hideInPanel: true, margin: 0,
        getMinHeight: minHeight,
        getValue: () => panel.value,
        setValue: value => { panel.value = value; },
        onDraw(w) {
            // Reserve the Classic canvas handle; Nodes 2.0 manages its own geometry.
            w.width = Math.max(1, node.size[0] - CORNER);
            if (!panel.host.style.width) panel.host.style.width = `calc(100% + ${CORNER}px)`;
        },
    });
    widget.computeLayoutSize = () => ({ minWidth, minHeight: minHeight() });
    widget.serializeValue = () => panel.value;
    return widget;
}

export function bindPanelNavigation(section, preview, content, rows) {
    section.addEventListener("wheel", event => {
        preview.hide();
        event.stopPropagation();
        // The focused weight input handles its own wheel events first.
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (event.shiftKey && content && content.scrollHeight > content.clientHeight) {
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? content.clientHeight
                : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? rows.firstElementChild?.offsetHeight || 16 : 1;
            content.scrollTop += (event.deltaY || event.deltaX) * unit;
            return;
        }
        // Use the canvas's own zoom anchor, speed and navigation settings.
        app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", event));
    }, { passive: false });
    section.addEventListener("keydown", event => {
        // Let ComfyUI handle its queue shortcuts, including Shift for queue front.
        // Keep editing and row navigation keys inside the widget.
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey &&
            !event.isComposing && !event.defaultPrevented) return;
        event.stopPropagation();
    });
    for (const name of ["pointerdown", "mousedown", "pointerup", "click", "dblclick"]) {
        section.addEventListener(name, event => {
            if (name === "pointerdown") preview.hide();
            event.stopPropagation();
            if (name !== "pointerdown" || event.button !== 1 || event.defaultPrevented) return;
            // Nodes 2.0 may already own this pointer. Otherwise let LiteGraph
            // capture it and handle the whole pan, including release off the panel.
            const canvas = app.canvas?.canvas;
            if (!canvas || canvas.hasPointerCapture(event.pointerId)) return;
            event.preventDefault();
            canvas.dispatchEvent(new PointerEvent("pointerdown", event));
        });
    }
}
