import { app } from "../../scripts/app.js";

export function showNodeInfo(title, content) {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", title);
    Object.assign(dialog.style, {
        position: "fixed", inset: "0", margin: "auto", boxSizing: "border-box",
        width: "min(540px, calc(100vw - 32px))", height: "fit-content", maxHeight: "82vh",
        overflow: "auto", padding: "20px", borderRadius: "8px", font: "14px/1.6 system-ui, sans-serif",
        border: "1px solid var(--border-color, #777)", color: "var(--input-text, #ddd)",
        background: "var(--comfy-menu-bg, #252525)",
    });

    const header = document.createElement("header");
    Object.assign(header.style, {
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "14px",
    });
    const heading = document.createElement("h2");
    heading.textContent = title;
    Object.assign(heading.style, { margin: "0", fontSize: "18px", fontWeight: "600" });
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    Object.assign(close.style, {
        border: "1px solid var(--border-color, #777)", borderRadius: "5px",
        padding: "4px 9px", whiteSpace: "nowrap", cursor: "pointer",
    });
    close.addEventListener("click", () => dialog.close());
    header.append(heading, close);
    dialog.append(header, content);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
}

// labels maps input IDs to display labels in the desired order. Omit it to show
// every documented input. descriptions overrides individual schema tooltips.
export function registerNodeParameterHelp(nodeType, title, labels = null, descriptions = {}) {
    let parameters;
    app.registerExtension({
        name: `FunCode.${nodeType}.ParameterHelp`,
        beforeRegisterNodeDef(_nodeType, nodeData) {
            if (nodeData.name !== nodeType) return;

            const specs = { ...nodeData.input?.required, ...nodeData.input?.optional };
            const fields = labels ? Object.entries(labels) : Object.keys(specs).map(name => [name, name]);
            parameters = fields.map(([name, label]) => ({
                title: label === name ? label : `${label} · ${name}`,
                description: descriptions[name] ?? specs[name]?.[1]?.tooltip,
            })).filter(parameter => parameter.description);
        },
        nodeCreated(node) {
            if (node.comfyClass !== nodeType || !parameters?.length) return;

            const help = node.addWidget("button", "参数说明", null, () => {
                const list = document.createElement("dl");
                list.style.margin = "0";
                for (const { title, description } of parameters) {
                    const term = document.createElement("dt");
                    term.textContent = title;
                    term.style.fontWeight = "600";
                    const definition = document.createElement("dd");
                    definition.textContent = description;
                    Object.assign(definition.style, { margin: "2px 0 12px", whiteSpace: "pre-line" });
                    list.append(term, definition);
                }
                showNodeInfo(title, list);
            }, { serialize: false });
            help.serialize = false;
        },
    });
}
