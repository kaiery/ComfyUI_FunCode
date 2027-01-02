import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { StackPanel } from "./lora_stack/view.js";
import { bindLoader } from "./lora_stack/loader.js";
import { addGalleryWidget } from "./model_gallery/panel.js";

const TYPE = "LoraStackModelOnlyFunCodeNode";
const ROW_HEIGHT = 36;
const PANEL_INSET = 5;
const MIN_PANEL = 2 * PANEL_INSET + 31 + 6 + ROW_HEIGHT;

function addStackWidget(node, name) {
    const panel = new StackPanel();
    panel.host.style.setProperty("--row-height", ROW_HEIGHT + "px");
    panel.host.style.setProperty("--panel-inset", PANEL_INSET + "px");
    const widget = addGalleryWidget(node, name, panel, "funcode_lora_list", MIN_PANEL, 316);
    widget.stackPanel = panel;
    return { widget };
}

app.registerExtension({
    name: "FunCode." + TYPE,
    getCustomWidgets() {
        return { FUNCODE_LORA_LIST: addStackWidget };
    },
    nodeCreated(node) {
        const widget = node.widgets?.find(w => w.type === "funcode_lora_list" && w.stackPanel);
        if (!widget) return;
        const panel = widget.stackPanel;
        const picker = node.widgets.find(w => w.modelPicker);
        const dtype = node.widgets.find(w => w.name === "weight_dtype");
        // Nodes 2.0 adds a gap for the precision widget between both DOM panels.
        const minimum = () => node.computeSize()[1] +
            (dtype && !dtype.hidden && app.extensionManager.setting.get("Comfy.VueNodes.Enabled") ? 4 : 0);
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
        const reset = () => {
            if (!panel.external.hidden || !panel.runToggle.hidden) panel.showExternal(null);
            fit();
        };
        const updateSource = picker && bindLoader(node, panel, picker, dtype, reset);
        const configured = node.onConfigure;
        node.onConfigure = function (data) {
            const result = configured?.apply(this, arguments);
            updateSource?.();
            panel.restoreColors(data.properties?.funcode_lora_colors);
            autoHeight = undefined;
            if (data.properties?.funcode_auto_height ?? !data.size) fit(true);
            return result;
        };
        const serialize = node.onSerialize;
        node.onSerialize = function (data) {
            const result = serialize?.apply(this, arguments);
            data.properties ??= {};
            data.properties.funcode_auto_height = automatic();
            // Row colours belong to this workflow node, never to the execution widget.
            if (panel.colors.size) data.properties.funcode_lora_colors = Object.fromEntries(panel.colors);
            else delete data.properties.funcode_lora_colors;
            return result;
        };
        api.addEventListener("execution_error", ({ detail }) => {
            if (detail?.node_type !== node.comfyClass || String(detail.node_id) !== String(node.id) || !node.graph) return;
            panel.showFailure(detail.exception_message || "请检查 LoRA 路径及曲线配置");
            fit();
        }, { signal: panel.events.signal });
        let lastOutput;
        const showOutput = output => {
            lastOutput = output;
            panel.showExternal(output?.external_loras, output?.unmatched_loras, output?.lora_rows);
            fit();
        };
        const executed = node.onExecuted;
        node.onExecuted = function (output) {
            const result = executed?.apply(this, arguments);
            showOutput(output);
            return result;
        };
        // Fast jobs can emit "executed" before ComfyUI associates the queue
        // response with this workflow. Only fill in a missed node callback.
        api.addEventListener("executed", ({ detail }) => {
            if (!detail?.workflow_id || String(detail.node) !== String(node.id) ||
                !Array.isArray(detail.output?.lora_rows)) return;
            queueMicrotask(() => {
                const graph = app.rootGraph ?? app.graph;
                if (graph && node.graph === graph && graph.id === detail.workflow_id &&
                    detail.output !== lastOutput) showOutput(detail.output);
            });
        }, { signal: panel.events.signal });
        const connections = node.onConnectionsChange;
        node.onConnectionsChange = function (type, index) {
            const result = connections?.apply(this, arguments);
            if (type === 1) {
                const name = this.inputs[index]?.name;
                if (updateSource && ["model", "clip", "vae", "weight_dtype"].includes(name)) {
                    updateSource();
                    reset();
                } else if (name === "lora_stack") reset();
            }
            return result;
        };
        const removed = node.onRemoved;
        node.onRemoved = function () {
            panel.dispose();
            return removed?.apply(this, arguments);
        };
        updateSource?.();
        node.setSize([560, minimum()]);
        autoHeight = node.size[1];
    },
});
