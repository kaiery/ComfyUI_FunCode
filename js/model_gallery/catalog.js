export const kinds = { loras: "LoRA", checkpoints: "CKPT", diffusion_models: "DM", embeddings: "EMB" };
export const label = path => path.replace(/\.[^./]+$/, "");
export const basename = path => label(path).split("/").at(-1);
export const keyOf = item => item.kind + "/" + item.path;

export function modelText(item, weight = 1) {
    if (item.kind === "loras") return "<lora:" + label(item.path) + ":" + weight + ">";
    if (item.kind === "embeddings") return "embedding:" + label(item.path);
    return basename(item.path);
}

// Non-Windows servers and older list endpoints use a natural, Latin-first fallback.
const compare = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function directoryTree(items, tab, folderNames = []) {
    const ranks = new Map(folderNames.map((name, index) => [name, index]));
    const root = { name: "全部", path: "", children: new Map(), count: items.length };
    const add = (parent, name) => {
        const path = parent.path + name + "/";
        if (!parent.children.has(name)) {
            parent.children.set(name, { name, path, rank: ranks.get(name), children: new Map(), count: 0 });
        }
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
    return [...parent.children.values()].sort((a, b) => a.rank - b.rank || compare.compare(a.name, b.name));
}

export function baseNameFor(item) {
    const folder = item.path.includes("/") ? item.path.split("/")[0] : "";
    const base = item.base || item.detectedBase;
    return !base || base.toLowerCase() === folder.toLowerCase() ? folder : base;
}

export function filterModels(items, { directory, query, global, order, onlyAdded, added, windowsOrder, favorites, base }) {
    const words = query.trim().replaceAll("\\", "/").toLowerCase().split(/\s+/);
    const matches = items.filter(item => {
        if (!(global && query.trim()) && !keyOf(item).startsWith(directory)) return false;
        if (onlyAdded && !added.has(item.path)) return false;
        if (favorites && !item.favorite) return false;
        if (base != null && baseNameFor(item).toLowerCase() !== base.toLowerCase()) return false;
        const path = (item.path + " " + (item.alias || "")).toLowerCase();
        return words.every(word => path.includes(word));
    });
    if (!windowsOrder) {
        matches.sort((a, b) => compare.compare(a.path.split("/").at(-1), b.path.split("/").at(-1))
            || compare.compare(keyOf(a), keyOf(b)));
    }
    if (order === "new") return matches.sort((a, b) => b.modified - a.modified);
    if (order === "old") return matches.sort((a, b) => a.modified - b.modified);
    return order === "desc" ? matches.reverse() : matches;
}
