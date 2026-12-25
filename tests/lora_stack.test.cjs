const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseConfig, toggle, enabled, choose, adjust, moveRow } = require("../js/lora_stack/state.js");
const { branches, directoryTree, filterModels, keyOf, modelText } = require("../js/model_gallery/catalog.js");

const sample = { kind: "loras", path: "Krea2/1-写实/074_ncKR2_b0900.safetensors", modified: 30 };
const items = [sample, { kind: "loras", path: "Krea2/Style 10.pt", modified: 20 },
    { kind: "loras", path: "Krea2/Style 2.pt", modified: 10 }, { ...sample, path: "Other/074_ncKR2_b0900.pt" }];

test("copy syntax keeps relative directories, dots and actual weight", () => {
    assert.equal(modelText(sample), "<lora:Krea2/1-写实/074_ncKR2_b0900:1>");
    assert.equal(modelText(sample, -0.35), "<lora:Krea2/1-写实/074_ncKR2_b0900:-0.35>");
    for (const kind of ["diffusion_models", "checkpoints"]) {
        assert.equal(modelText({ kind, path: "Group/model.v1.safetensors" }), "model.v1");
    }
    assert.equal(modelText({ kind: "embeddings", path: "pose/basic.pt" }), "embedding:pose/basic");
});

test("nested folder counts, combined checkpoint roots and duplicate names", () => {
    const root = directoryTree(items, "loras");
    assert.equal(root.count, 4);
    assert.equal(root.children.get("Krea2").count, 3);
    assert.equal(root.children.get("Krea2").children.get("1-写实").count, 1);
    const group = directoryTree(["checkpoints", "diffusion_models"].map(kind => ({ kind, path: "base.pt" })), "checkpoints");
    assert.equal(group.children.size, 2);
    assert.equal(group.children.get("diffusion_models").count, 1);
});

test("scope, search words, date sort, natural order and only-added filter", () => {
    const opts = { directory: "loras/Krea2/", query: "", order: "asc" };
    const result = extra => filterModels(items, { ...opts, ...extra });
    assert.deepEqual(result({ query: "STYLE" }), [items[2], items[1]]);
    assert.deepEqual(result({ order: "new" }), items.slice(0, 3));
    assert.equal(result({ query: "074" }).length, 1);
    assert.equal(result({ query: "074", global: true }).length, 2);
    assert.deepEqual(result({ query: "krea2\\1-写实 074", global: true }), [sample]);
    assert.deepEqual(result({ onlyAdded: true, added: new Set([items[2].path]) }).map(keyOf), ["loras/Krea2/Style 2.pt"]);
});

test("Windows name order survives search, reverse, added filtering and equal modification times", () => {
    const names = ["@Kook", "@krea2-Cc-丰盈", "@krea2-Cc风情万种", "@krea2-Cc-天魔", "@redbook", "@小红书经典款",
        "074_ncKR2", "2020sSci-FiRaw", "Style 2", "Style 10"];
    const entries = names.map(name => ({ kind: "loras", path: "Krea2/" + name + ".pt", modified: 10 }));
    const filter = extra => filterModels(entries, { directory: "loras/", query: "", windowsOrder: true, ...extra });
    assert.deepEqual(filter({ order: "asc", query: "Cc" }), entries.slice(1, 4));
    assert.deepEqual(filter({ order: "desc" }), [...entries].reverse());
    assert.deepEqual(filter({ order: "new" }), entries);
    const only = [entries[0], entries[3], entries[5]];
    assert.deepEqual(filter({ onlyAdded: true, added: new Set(only.map(item => item.path)) }), only);
    assert.equal(filter({})[0].path, "Krea2/@Kook.pt");
    const tree = directoryTree(items, "loras", ["Other", "Krea2"]);
    assert.deepEqual(branches(tree).map(b => b.name), ["Other", "Krea2"]);
    const mixed = [entries[0], ...entries.slice(4)];
    assert.deepEqual(filterModels([...mixed].reverse(), { directory: "loras/", query: "" }), mixed);
});

test("add only once, solo on a disabled row, reorder, replace missing and restore switches", () => {
    const state = parseConfig('{"rows":[{"path":"A\\\\old.pt","weight":0.85,"enabled":false}]}');
    assert.equal(choose(state, sample.path), true);
    assert.equal(choose(state, sample.path), false);
    assert.equal(choose(state, sample.path, "A/old.pt"), false);
    toggle(state, state.rows[0], true);
    assert.deepEqual(state.rows.map(row => enabled(state, row)), [true, false]);
    assert.equal(moveRow(state.rows, 0, 1), true);
    assert.equal(choose(state, "A/new.pt", "A/old.pt"), true);
    const saved = parseConfig(JSON.stringify(state));
    assert.equal(saved.solo, "A/new.pt");
    assert.equal(saved.rows[1].weight, .85);
    toggle(saved, saved.rows[1], true);
    assert.deepEqual(saved.rows.map(row => enabled(saved, row)), [true, false]);
    assert.equal(moveRow(saved.rows, 0, -1), false);
});

test("ordinary clicks during Solo toggle the visible checkbox and leave Solo", () => {
    const state = parseConfig({ rows: [{ path: "a.pt" }, { path: "b.pt", enabled: false }] });
    toggle(state, state.rows[1], true);
    toggle(state, state.rows[1], false);
    assert.equal(state.solo, null);
    assert.equal(state.rows[1].enabled, false);
    toggle(state, state.rows[1], true);
    toggle(state, state.rows[0], false);
    assert.equal(state.rows[0].enabled, true);
});

test("weight steps, bounds and decimals", () => {
    assert.equal(adjust(1, 1, {}), 1.5);
    assert.equal(adjust(0.7, 1, { shiftKey: true }), 0.8);
    assert.equal(adjust(0.7, -1, { ctrlKey: true }), 0.69);
    assert.equal(adjust(-1, 1, { metaKey: true }), -0.99);
    assert.equal(adjust(99.9, 1, {}), 100);
    assert.equal(adjust(-100, -1, {}), -100);
    const wheel = { type: "wheel" };
    assert.equal(adjust(0.6, 1, wheel), 0.65);
    assert.equal(adjust(0.03, -1, wheel), -0.02);
    assert.equal(adjust(99.99, 1, wheel), 100);
    assert.equal(adjust(-99.99, -1, wheel), -100);
});
