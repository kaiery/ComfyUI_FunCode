// Earlier workflows stored three extra pairs of sockets and a wait-only
// input. LiteGraph otherwise restores them, including invalid output indices.
// Only the in-memory workflow is changed, before Comfy constructs the nodes.
export function upgradeSerialNodes(graph) {
    const old = graph.nodes?.filter(node => node.type === "MemoryCleanupFunCodeNode" &&
        node.inputs?.some(input => input.name === "after" || input.name === "wait_for"));
    if (!old?.length) return false;

    const removed = new Set();
    const bypass = new Map();
    for (const node of old) {
        const input = name => node.inputs.find(slot => slot.name === name);
        for (const [i, name] of ["after", "after_2", "after_3"].entries()) {
            const incoming = input(name)?.link;
            if (incoming != null) removed.add(incoming);
            for (const id of node.outputs?.[i + 1]?.links ?? []) bypass.set(id, incoming);
        }
        const wait = input("wait_for")?.link;
        if (wait != null) removed.add(wait);
        node.inputs = node.inputs.filter(slot => slot.name === "data" || slot.name === "mode");
        if (input("data")) input("data").localized_name = "输入";
        node.outputs = node.outputs?.slice(0, 1);
        if (node.outputs?.[0]) node.outputs[0].name = node.outputs[0].localized_name = "输出";
        if (node.size?.[1] === 164) node.size[1] = 84;
    }
    if (!removed.size && !bypass.size) return false;

    // v0.4 uses link tuples, v1 and subgraphs use named fields. Keep each
    // consumer's original link ID, including fan-out and chained old nodes.
    const links = new Map((graph.links ?? []).map(link => [link.id ?? link[0], link]));
    const replacements = new Map();
    for (const [id, incoming] of bypass) {
        if (removed.has(id)) continue;
        let source = incoming;
        const visited = new Set([id]);
        while (bypass.has(source) && !visited.has(source)) {
            visited.add(source);
            source = bypass.get(source);
        }
        const from = links.get(source), to = links.get(id);
        if (!from || !to || visited.has(source)) {
            removed.add(id);
            continue;
        }
        to[Array.isArray(to) ? 1 : "origin_id"] = from.origin_id ?? from[1];
        to[Array.isArray(to) ? 2 : "origin_slot"] = from.origin_slot ?? from[2];
        if (!replacements.has(source)) replacements.set(source, []);
        replacements.get(source).push(id);
    }
    graph.links = [...links].filter(([id]) => !removed.has(id)).map(([, link]) => link);
    const update = ids => ids.flatMap(id => removed.has(id) ? replacements.get(id) ?? [] : [id]);
    for (const node of graph.nodes) {
        for (const slot of node.outputs ?? []) {
            if (slot.links?.some(id => removed.has(id))) slot.links = update(slot.links);
        }
        for (const slot of node.inputs ?? []) {
            if (removed.has(slot.link)) slot.link = null;
        }
    }
    for (const slot of [...(graph.inputs ?? []), ...(graph.outputs ?? [])]) {
        if (slot.linkIds) slot.linkIds = update(slot.linkIds);
    }
    return true;
}
