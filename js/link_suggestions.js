import { app } from "../../scripts/app.js";

// Match the native connection menu's socket types, including optional sockets.
// A widget such as a file chooser or an ordinary prompt must not become a target.
const socketTypes = new Set(["VIDEO", "IMAGE", "CLIP", "VAE", "CANVAS_DATA"]);
// MatchType advertises "*" rather than a concrete type. Keep the shortcuts
// to common workflow cables without adding suggestions to every widget.
const cleanupTypes = new Set([...socketTypes, "MODEL", "LATENT", "CONDITIONING", "MASK", "AUDIO", "STRING"]);
// Keep common built-in choices ahead of FunCode in the link-release search.
const afterNode = {
    VIDEO: "SaveVideo", IMAGE: "PreviewImage", STRING: "CLIPTextEncode",
    CLIP: "CLIPTextEncode", VAE: "VAEDecode",
    MODEL: "KSampler", LATENT: "VAEDecode", CONDITIONING: "KSampler", MASK: "MaskToImage", AUDIO: "SaveAudio",
};
const targets = new Map();
let ready = false;
let pending = false;

function inputTypes(input) {
    const types = new Set();
    for (const group of [input?.required, input?.optional]) {
        for (const [type, options] of Object.values(group ?? {})) {
            if (typeof type !== "string" || options?.socketless || options?.hidden) continue;
            if (socketTypes.has(type) || options?.forceInput) types.add(type);
        }
    }
    return types;
}

function addSuggestions() {
    const graph = globalThis.LiteGraph;
    const menu = graph?.slot_types_default_out;
    if (!menu || !graph.registered_node_types) return;
    const index = graph.registered_slot_in_types;

    // Comfy.SlotDefaults skips optional inputs and truncates the menu before
    // plugins registered late in the list. Keep its choices and their order.
    for (const [id, types] of targets) {
        const node = graph.registered_node_types[id];
        if (!node || node.skip_list) continue;
        for (const type of types) {
            // A type with only optional inputs has no native list. Start it as
            // Comfy does so middle-click extensions keep their default reroute.
            const current = menu[type] ?? (graph.registered_node_types.Reroute ? ["Reroute"] : []);
            const entries = Array.isArray(current) ? current : [current];
            if (!entries.some(entry => (entry?.node ?? entry) === id)) {
                menu[type] = [...entries, id];
            }
            // LiteGraph's legacy filtered search uses a separate lower-case index.
            if (index) {
                const key = type.toLowerCase();
                const { nodes } = index[key] ??= { nodes: [] };
                if (!nodes.includes(id)) nodes.push(id);
                if (Array.isArray(graph.slot_types_in) && !graph.slot_types_in.includes(key)) {
                    graph.slot_types_in.push(key);
                }
            }
        }
    }
}

function scheduleSuggestions() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
        pending = false;
        addSuggestions();
    });
}

// The Vue search box doesn't use LiteGraph's menu. It ranks all definitions,
// then limits the matching results to 64. Only adjust our own search entries.
function addSearchSuggestions(defs) {
    const nodes = globalThis.LiteGraph?.registered_node_types;
    if (!nodes || !Array.isArray(defs)) return;
    for (const [i, def] of defs.entries()) {
        const types = targets.get(def.name);
        if (!types?.size) continue;
        const node = nodes[def.name];
        const data = node?.nodeData;
        if (node?.skip_list || def.postProcessSearchScores || typeof data?.postProcessSearchScores !== "function") continue;
        defs[i] = {
            ...def,
            postProcessSearchScores(scores) {
                const normal = data.postProcessSearchScores(scores);
                const link = app.canvas?.linkConnector?.renderLinks?.[0];
                const type = link?.fromSlot?.type;
                if (link?.toType !== "input" || !types.has(type) || !afterNode[type]) return normal;

                // RankedSearch gives only an empty query a prefix match with
                // the full length penalty. Leave typed queries and other score
                // formats alone. ComfyNodeDefImpl inserts -frequency at index 1.
                const empty = scores.length === 4 && scores[0] === 1 && scores[1] === 0 && scores[3] === 0.2;
                if (!empty || normal?.length !== 5) return normal;
                const anchor = nodes[afterNode[type]]?.nodeData;
                const reference = anchor?.postProcessSearchScores?.(scores);
                if (reference?.length !== 5 || reference[1] >= normal[1]) return normal;
                // Frequencies are integers. Sort just after the anchor, ahead
                // of the next lower frequency, without changing the first result.
                return [normal[0], reference[1] + 0.5, ...normal.slice(2)];
            },
        };
        if (types === cleanupTypes && Array.isArray(data.inputTypes) && data.inputTypes.includes("*")) {
            // The Vue filter appends wildcards only AFTER every exact match,
            // often past the cutoff. Extend the search copy's index only.
            // Leave native MatchType validation and the real sockets intact.
            defs[i] = Object.assign(Object.create(Object.getPrototypeOf(data)), data, {
                inputTypes: [...new Set([...data.inputTypes, ...types])],
                postProcessSearchScores: defs[i].postProcessSearchScores,
            });
        }
    }
}

// In "litegraph (legacy)" Comfy opens showSearchBox(event) without passing
// the dragged output. Supply its native options only for this canvas and mode.
function setupLegacySearch() {
    const canvas = app.canvas;
    const settings = app.ui?.settings;
    const key = "Comfy.NodeSearchBoxImpl";
    const legacy = () => settings?.getSettingValue?.(key) === "litegraph (legacy)";
    if (typeof canvas?.showSearchBox !== "function") return;
    let original;
    function open(event, options) {
        const connector = canvas.linkConnector;
        const link = connector?.renderLinks?.[0];
        const type = link?.fromSlot?.type;
        if (options || !legacy() || link?.toType !== "input" ||
            !Array.from(targets.values()).some(types => types.has(type))) {
            return original.apply(this, arguments);
        }
        const dialog = original.call(this, event, {
            node_from: link.node, slot_from: link.fromSlot, type_filter_in: type,
            show_general_after_typefiltered: !!globalThis.LiteGraph?.registered_slot_in_types?.["*"],
        });
        // Unlike the Vue popup, the old dialog doesn't clear the drag on close.
        const close = dialog?.close;
        if (typeof close === "function") {
            dialog.close = function (...args) {
                if (connector.renderLinks[0] === link) connector.reset?.();
                return close.apply(this, args);
            };
        }
        return dialog;
    }
    function sync() {
        if (legacy() && !original) {
            original = canvas.showSearchBox;
            canvas.showSearchBox = open;
        } else if (!legacy() && canvas.showSearchBox === open) {
            canvas.showSearchBox = original;
            original = undefined;
        }
    }
    sync();
    settings?.addEventListener?.(key + ".change", sync);
}

app.registerExtension({
    name: "FunCode.LinkSuggestions",
    beforeRegisterNodeDef(_node, def) {
        if (def.category?.startsWith("FunCode/") && !def.deprecated) {
            const cleanup = def.name === "MemoryCleanupFunCodeNode" &&
                def.input?.required?.data?.[0] === "COMFY_MATCHTYPE_V3";
            targets.set(def.name, cleanup ? cleanupTypes : inputTypes(def.input));
        }
        // Registering any late node (including a subgraph) can rebuild the whole
        // defaults table. Restore once per batch, after LiteGraph registers it.
        if (ready) scheduleSuggestions();
    },
    beforeRegisterVueAppNodeDefs: addSearchSuggestions,
    setup() {
        ready = true;
        // Let other extensions finish installing their default entries first.
        scheduleSuggestions();
        app.ui?.settings?.addEventListener?.("Comfy.NodeSuggestions.number.change", addSuggestions);
        setupLegacySearch();
    },
    refreshComboInNodes: addSuggestions,
});
