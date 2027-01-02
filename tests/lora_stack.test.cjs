const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseConfig, toggle, enabled, choose, adjust, moveRow, withPreset } = require("../js/lora_stack/state.js");
const { baseNameFor, basename, branches, directoryTree, displayName, filterModels, keyOf, modelSize, modelText } =
    require("../js/model_gallery/catalog.js");

const sample = { kind: "loras", path: "Krea2/1-写实/074_ncKR2_b0900.safetensors", modified: 30 };
const items = [sample, { kind: "loras", path: "Krea2/Style 10.pt", modified: 20 },
    { kind: "loras", path: "Krea2/Style 2.pt", modified: 10 }, { ...sample, path: "Other/074_ncKR2_b0900.pt" }];

test("V2 names and triggers are searchable without changing model identities", () => {
    const item = { ...sample, modelName: "Foreshortening", modelVersionName: "Initial",
        detectedTriggers: ["blue sky"] };
    assert.equal(displayName(item, "file"), "074_ncKR2_b0900");
    assert.equal(displayName(item, "title"), item.modelName);
    assert.equal(displayName(item, "version"), "Foreshortening · Initial");
    item.alias = "透视";
    assert.equal(displayName(item, "version"), "透视");
    const find = query => filterModels([item], { query, directory: "loras/Krea2/", searchMode: "all" });
    assert.deepEqual(find("074 透视 foreshortening initial BLUE sky"), [item]);
    item.triggers = ["custom"];
    assert.deepEqual(find("blue sky"), []);
    assert.deepEqual(find("custom"), [item]);
    assert.equal(modelText(item), modelText(sample));
});

test("normal LoRA search stays on paths and displayed names even with cached triggers", () => {
    const direct = { ...sample, path: "Moss/LongLegs.safetensors" };
    const alias = { ...sample, alias: "Long Legs" };
    const hidden = { ...sample, modelName: "Legs", modelVersionName: "Violet", detectedTriggers: ["legs"] };
    const custom = { ...sample, triggers: ["legs"] };
    const find = (searchMode, query = "legs") => filterModels([direct, alias, hidden, custom],
        { directory: "loras/", query, searchMode, windowsOrder: true });
    assert.deepEqual(find(), [direct, alias]);
    assert.deepEqual(find("all"), [direct, alias, hidden, custom]);
    assert.deepEqual(find("file"), [direct, alias]);
    assert.deepEqual(find("title"), [direct, alias, hidden]);
    assert.deepEqual(find("title", "violet"), []);
    assert.deepEqual(find("version", "violet"), [hidden]);
});

test("copy syntax keeps relative directories, dots and actual weight", () => {
    assert.equal(modelText(sample), "<lora:Krea2/1-写实/074_ncKR2_b0900:1>");
    assert.equal(modelText(sample, -0.35), "<lora:Krea2/1-写实/074_ncKR2_b0900:-0.35>");
    for (const kind of ["diffusion_models", "checkpoints"]) {
        assert.equal(modelText({ kind, path: "Group/model.v1.safetensors" }), "model.v1");
    }
    assert.equal(modelText({ kind: "embeddings", path: "pose/basic.pt" }), "embedding:pose/basic");
});

test("embedding names and clipboard agree with the server on ambiguous extensions and escaped brackets", () => {
    const item = { kind: "embeddings", path: "pose/a(b).v1.pt", embedding: "embedding:pose/a\\(b\\).v1.pt" };
    assert.equal(modelText(item), item.embedding);
    assert.equal(basename(item.path, item.embedding), "a(b).v1.pt");
    assert.equal(basename(item.path, "embedding:pose/a\\(b\\).v1"), "a(b).v1");
});

test("model sizes cover small embeddings and large checkpoints without rounding to zero MB", () => {
    assert.equal(modelSize(280), "280 B");
    assert.equal(modelSize(3152), "3.1 KB");
    assert.equal(modelSize(218 * 1024 ** 2), "218.0 MB");
    assert.equal(modelSize(12.25 * 1024 ** 3), "12.25 GB");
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
    assert.equal(adjust(1, 1, {}), 1.05);
    assert.equal(adjust(0.7, 1, { shiftKey: true }), 0.75);
    assert.equal(adjust(0.7, -1, { ctrlKey: true }), 0.65);
    assert.equal(adjust(-1, 1, { metaKey: true }), -0.95);
    assert.equal(adjust(99.99, 1, {}), 100);
    assert.equal(adjust(-100, -1, {}), -100);
    const wheel = { type: "wheel" };
    assert.equal(adjust(0.6, 1, wheel), 0.61);
    assert.equal(adjust(0.003, -1, wheel), -0.007);
    assert.equal(adjust(99.99, 1, wheel), 100);
    assert.equal(adjust(-99.99, -1, wheel), -100);
});

test("aliases, favorites and base filters intersect without changing paths, order or copy syntax", () => {
    const records = items.map((item, i) => ({ ...item, favorite: i !== 1, alias: "风格 " + i }));
    records[0].detectedBase = "krea2";
    records[2].detectedBase = "Krea2";
    records[2].base = "Flux";
    const find = extra => filterModels(records, { query: "风格", directory: "loras/", favorites: true,
        windowsOrder: true, ...extra });
    assert.equal(baseNameFor(records[0]), "Krea2");
    assert.deepEqual(find({ base: "KREA2" }), [records[0]]);
    assert.deepEqual(find({ base: "flux" }), [records[2]]);
    assert.deepEqual(find({ base: "Other" }), [records[3]]);
    assert.deepEqual(find({ onlyAdded: true, added: new Set([sample.path]) }), [records[0]]);
    assert.equal(modelText(records[0]), modelText(sample));
});

test("preset append retains the stack and Solo, replace restores saved switches and exits Solo", () => {
    const state = parseConfig({ rows: [{ path: "A/Test.pt", enabled: false, weight: 0.1 }], solo: "A/Test.pt" });
    const preset = [{ path: "a\\test.pt", weight: -0.3 }, { path: "B/Test.pt", weight: 0, enabled: false }];
    const merged = withPreset(state, preset, true, true);
    assert.deepEqual(merged, { rows: [state.rows[0], preset[1]], solo: state.solo });
    assert.equal(withPreset(state, preset, true, false).rows.length, 3);
    assert.deepEqual(withPreset(state, preset, false, true), parseConfig({ rows: preset }));
    merged.rows[0].weight++;
    merged.rows[1].enabled = true;
    assert.equal(state.rows[0].weight, 0.1);
    assert.equal(preset[1].enabled, false);
});

test("legacy settings cannot override fixed steps or affect missing-file relocation", () => {
    const state = parseConfig();
    choose(state, "A.pt", null, -0.45);
    choose(state, "B.pt", "A.pt", 1.25);
    assert.equal(state.rows[0].weight, -0.45);
    const options = { wheelStep: 0.02, step: 0.2, ctrlStep: 0.002, shiftStep: 0.06 };
    assert.equal(adjust(0.1, 1, { type: "wheel" }, options), 0.11);
    assert.equal(adjust(0.1, -1, {}, options), 0.05);
    assert.equal(adjust(0, 1, { metaKey: true }, options), 0.05);
    assert.equal(adjust(0, 1, { shiftKey: true }, options), 0.05);
});
