export const kinds = { loras: "LoRA", checkpoints: "CKPT", diffusion_models: "DM", embeddings: "EMB" };
export const label = path => path.replace(/\.[^./]+$/, "");
export const basename = path => label(path).split("/").at(-1);
export const keyOf = item => item.kind + "/" + item.path;

export function modelText(item, weight = 1) {
    if (item.kind === "loras") return "<lora:" + label(item.path) + ":" + weight + ">";
    if (item.kind === "embeddings") return "embedding:" + label(item.path);
    return basename(item.path);
}

const compare = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function directoryTree(items, tab) {
    const root = { name: "全部", path: "", children: new Map(), count: items.length };
    const add = (parent, name) => {
        const path = parent.path + name + "/";
        if (!parent.children.has(name)) parent.children.set(name, { name, path, children: new Map(), count: 0 });
        return parent.children.get(name);
    };
    for (const kind of tab === "checkpoints" ? ["checkpoints", "diffusion_models"] : [tab]) {
        add(root, kind);
    }
    for (const item of items) {
        let branch = root;
        for (const name of keyOf(item).split("/").slice(0, -1)) {
            branch = add(branch, name);
            branch.count++;
        }
    }
    return tab === "checkpoints" ? root : root.children.get(tab);
}

export function branches(parent) {
    return [...parent.children.values()].sort((a, b) => compare.compare(a.name, b.name));
}

export function filterModels(items, { directory, query, global, order, onlyAdded, added }) {
    const words = query.trim().replaceAll("\\", "/").toLowerCase().split(/\s+/);
    return items.filter(item => {
        if (!(global && query.trim()) && !keyOf(item).startsWith(directory)) return false;
        if (onlyAdded && !added.has(item.path)) return false;
        const path = item.path.toLowerCase();
        return words.every(word => path.includes(word));
    }).sort((a, b) => {
        if (order === "new" || order === "old") {
            const diff = a.modified - b.modified;
            if (diff) return order === "new" ? -diff : diff;
        }
        const diff = compare.compare(basename(a.path), basename(b.path)) || compare.compare(keyOf(a), keyOf(b));
        return order === "desc" ? -diff : diff;
    });
}
