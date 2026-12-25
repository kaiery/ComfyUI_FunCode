import { app } from "../../scripts/app.js";
import { createPanel } from "./text_compare/view.js";

const TYPE = "TextCompareFunCodeNode";
const CORNER = 16;

app.registerExtension({
    name: "FunCode." + TYPE,
    nodeCreated(node) {
        if (node.comfyClass !== TYPE) return;
        const panel = createPanel();
        const widget = node.addDOMWidget("compare", "funcode_text_compare", panel.host, {
            serialize: false, hideOnZoom: false, margin: 0,
            getMinHeight: () => 168,
            onDraw(w) {
                // Leave the Classic canvas resize handle outside the widget hit box.
                w.width = Math.max(1, node.size[0] - CORNER);
                if (!panel.host.style.width) panel.host.style.width = `calc(100% + ${CORNER}px)`;
            },
        });
        widget.serialize = false;
        widget.computeLayoutSize = () => ({ minWidth: 390, minHeight: 168 });
        node.setSize([800, 450]);

        const executed = node.onExecuted;
        node.onExecuted = function (output) {
            const result = executed?.apply(this, arguments);
            panel.show(output?.text_pairs);
            return result;
        };

        const connections = node.onConnectionsChange;
        node.onConnectionsChange = function (type, ...args) {
            const result = connections?.call(this, type, ...args);
            if (type === 1) panel.show(null);
            return result;
        };

        const removed = node.onRemoved;
        node.onRemoved = function () {
            panel.dispose();
            return removed?.apply(this, arguments);
        };
    },
});
