import { app } from "../../scripts/app.js";
import { StackPanel } from "./lora_stack/view.js";

const TYPE = "LoraStackModelOnlyFunCodeNode";
const ROW_HEIGHT = 36;
const PANEL_INSET = 5;
const MIN_PANEL = 2 * PANEL_INSET + 31 + 6 + ROW_HEIGHT;
const CORNER = 16;
// Classic gives the DOM widget the 12px bottom padding reserved by Nodes 2.0.
const minHeight = () => MIN_PANEL - (app.extensionManager.setting.get("Comfy.VueNodes.Enabled") === false ? 12 : 0);

function addStackWidget(node, name) {
    const panel = new StackPanel();
    panel.host.style.setProperty("--row-height", ROW_HEIGHT + "px");
    panel.host.style.setProperty("--panel-inset", PANEL_INSET + "px");
    const widget = node.addDOMWidget(name, "funcode_lora_list", panel.host, {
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
    // The canvas adds the output-label width to the widget's minimum.
    widget.computeLayoutSize = () => ({ minWidth: 316, minHeight: minHeight() });
    widget.serializeValue = () => panel.value;
    widget.stackPanel = panel;
    return { widget };
}

app.registerExtension({
    name: "FunCode." + TYPE,
    getCustomWidgets() {
        return { FUNCODE_LORA_LIST: addStackWidget };
    },
    nodeCreated(node) {
        if (node.comfyClass !== TYPE) return;
        const widget = node.widgets.find(w => w.name === "stack_config");
        const panel = widget.stackPanel;
        const minimum = () => node.computeSize()[1];
        // Both renderers may call onResize after writing node.size. Compare to
        // our own last height instead of relying on event ordering.
        let autoHeight;
        const automatic = () => Math.abs(node.size[1] - autoHeight) < 2;
        const fit = (force = false) => {
            if (!force && !automatic()) return;
            const count = panel.state.rows.length;
            const content = count * ROW_HEIGHT + (panel.external.hidden ? 0 : panel.external.scrollHeight);
            const height = minimum() + Math.min(5 * ROW_HEIGHT, Math.max(0, content - ROW_HEIGHT));
            node.setSize([Math.max(420, node.size[0]), height]);
            autoHeight = node.size[1];
        };
        panel.changed = value => {
            widget.value = value;
            widget.callback?.(value);
            fit();
            node.graph?.change();
            node.setDirtyCanvas(true, true);
        };
        const configured = node.onConfigure;
        node.onConfigure = function (data) {
            const result = configured?.apply(this, arguments);
            autoHeight = undefined;
            if (data.properties?.funcode_auto_height ?? !data.size) fit(true);
            return result;
        };
        const serialize = node.onSerialize;
        node.onSerialize = function (data) {
            const result = serialize?.apply(this, arguments);
            data.properties ??= {};
            data.properties.funcode_auto_height = automatic();
            return result;
        };
        const executed = node.onExecuted;
        node.onExecuted = function (output) {
            const result = executed?.apply(this, arguments);
            panel.showExternal(output?.external_loras, output?.unmatched_loras);
            fit();
            return result;
        };
        const connections = node.onConnectionsChange;
        node.onConnectionsChange = function (type, index) {
            const result = connections?.apply(this, arguments);
            if (type === 1 && this.inputs[index]?.name === "lora_stack" && !panel.external.hidden) {
                panel.showExternal(null);
                fit();
            }
            return result;
        };
        const removed = node.onRemoved;
        node.onRemoved = function () {
            panel.dispose();
            return removed?.apply(this, arguments);
        };
        node.setSize([560, minimum()]);
        autoHeight = node.size[1];
    },
});
