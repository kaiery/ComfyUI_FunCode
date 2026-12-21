const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

function environment() {
    const graph = {
        registered_node_types: {},
        registered_slot_in_types: {},
        slot_types_in: [],
        slot_types_default_out: {},
        slot_types_default_in: { VIDEO: ["CreateVideo"] },
    };
    let extension;
    const settings = new EventTarget();
    const renderLinks = [];
    const frames = [];
    const source = fs.readFileSync(path.join(__dirname, "../js/link_suggestions.js"), "utf8")
        .replace(/^import .*;\r?\n/gm, "");
    vm.runInNewContext(source, {
        app: {
            ui: { settings }, canvas: { linkConnector: { renderLinks } },
            registerExtension(value) { extension = value; },
        },
        LiteGraph: graph,
        requestAnimationFrame: callback => frames.push(callback),
    });
    const register = (name, input, overrides = {}) => {
        const node = {};
        extension.beforeRegisterNodeDef(node, { name, category: "FunCode/Test", input, ...overrides });
        graph.registered_node_types[name] = node;
        return node;
    };
    return { graph, extension, register, frames, settings, renderLinks };
}

test("only declared FunCode sockets enter the downstream menu and the legacy search index", () => {
    const { graph, extension, register, frames } = environment();
    register("Compare", { optional: { a: ["VIDEO"], b: ["VIDEO"] } });
    register("Groups", {
        required: { prompt: ["STRING"], size: ["INT"], upload: ["IMAGEUPLOAD"], combo: [["a", "b"]] },
        optional: { group: ["STRING", { forceInput: true }], hidden: ["IMAGE", { hidden: true }],
            flag: ["VIDEO", { socketless: true }], mode: ["COMFY_DYNAMICCOMBO_V3"] },
    });
    register("Foreign", { optional: { video: ["VIDEO"] } }, { category: "Other/Video" });
    register("Retired", { optional: { video: ["VIDEO"] } }, { deprecated: true });
    register("HiddenNode", { required: { video: ["VIDEO"] } }).skip_list = true;
    extension.setup();
    frames.shift()();
    extension.refreshComboInNodes();
    assert.deepEqual(Object.keys(graph.slot_types_default_out).sort(), ["STRING", "VIDEO"]);
    assert.deepEqual([...graph.slot_types_default_out.VIDEO], ["Compare"]);
    assert.deepEqual([...graph.slot_types_default_out.STRING], ["Groups"]);
    assert.deepEqual([...graph.registered_slot_in_types.video.nodes], ["Compare"]);
    assert.deepEqual([...graph.registered_slot_in_types.string.nodes], ["Groups"]);
    assert.deepEqual(graph.slot_types_in.sort(), ["string", "video"]);
    assert.deepEqual(graph.slot_types_default_in, { VIDEO: ["CreateVideo"] });
});

test("preserves native entries, plugin options and order across limits, refresh and late registrations", () => {
    const { graph, extension, register, frames, settings } = environment();
    const custom = { node: "Editor", title: "Custom preset", properties: { zoom: 2 } };
    graph.slot_types_default_out = { IMAGE: ["Reroute", "First", custom], VIDEO: "SaveVideo" };
    graph.registered_slot_in_types.image = { nodes: ["Editor", "First"] };
    register("Editor", { required: { image: ["IMAGE"] } });
    register("Data", { optional: { background: ["IMAGE"] } });
    register("Preview", { optional: { video: ["VIDEO"] } });
    extension.setup();
    frames.shift()();
    assert.deepEqual([...graph.slot_types_default_out.IMAGE], ["Reroute", "First", custom, "Data"]);
    assert.equal(graph.slot_types_default_out.IMAGE[2], custom);
    assert.deepEqual([...graph.slot_types_default_out.VIDEO], ["SaveVideo", "Preview"]);
    graph.slot_types_default_out = { IMAGE: ["Reroute"] };
    settings.dispatchEvent(new Event("Comfy.NodeSuggestions.number.change"));
    assert.deepEqual([...graph.slot_types_default_out.IMAGE], ["Reroute", "Editor", "Data"]);
    register("Subgraph", {}, { category: "Custom" });
    register("More", {}, { category: "Custom" });
    graph.slot_types_default_out = { IMAGE: ["Another", "Data"] };
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual([...graph.slot_types_default_out.IMAGE], ["Another", "Data", "Editor"]);
    assert.deepEqual(graph.registered_slot_in_types.image.nodes, ["Editor", "First", "Data"]);
});

test("optional-only types keep Reroute and other extensions can finish setup first", () => {
    const { graph, extension, register, frames } = environment();
    register("Reroute", {}, { category: "Utils" });
    register("CanvasEditor", { optional: { data: ["CANVAS_DATA", { forceInput: true }] } });
    register("Preview", { optional: { video: ["VIDEO"] } });
    extension.setup();
    graph.slot_types_default_out.VIDEO = ["CustomReroute", "SaveVideo"];
    frames.shift()();
    assert.deepEqual([...graph.slot_types_default_out.CANVAS_DATA], ["Reroute", "CanvasEditor"]);
    assert.deepEqual([...graph.slot_types_default_out.VIDEO], ["CustomReroute", "SaveVideo", "Preview"]);
});

test("only an empty, matching output drag can promote our Vue search entry after the built-in default", () => {
    const { extension, register, renderLinks } = environment();
    const score = weight => ([tier, ...rest]) => [tier, -weight, ...rest];
    const preview = register("Preview", { optional: { video: ["VIDEO"] } });
    preview.nodeData = { postProcessSearchScores: score(1) };
    const save = register("SaveVideo", { required: { video: ["VIDEO"] } }, { category: "video" });
    save.nodeData = { postProcessSearchScores: score(50) };
    const raw = { name: "Preview", display_name: "Preview Video FunCode" };
    const foreign = { name: "SaveVideo" };
    const defs = [raw, foreign];
    extension.beforeRegisterVueAppNodeDefs(defs);
    assert.equal(defs[1], foreign);
    assert.equal(raw.postProcessSearchScores, undefined);
    assert.equal(defs[0].display_name, raw.display_name);
    const search = scores => [...defs[0].postProcessSearchScores(scores)];
    const empty = [1, 0, 21, 0.2];
    const original = preview.nodeData.postProcessSearchScores(empty);
    assert.deepEqual(search(empty), original);
    renderLinks[0] = { toType: "output", fromSlot: { type: "VIDEO" } };
    assert.deepEqual(search(empty), original);
    renderLinks[0] = { toType: "input", fromSlot: { type: "IMAGE" } };
    assert.deepEqual(search(empty), original);
    renderLinks[0].fromSlot.type = "VIDEO";
    assert.deepEqual(search(empty), [1, -49.5, 0, 21, 0.2]);
    for (const query of [[1, 0, 21, 0.19], [0, 0, 0, 0], [1, 1, 21, 0.2], [1, 0, 21], [1, 0, 21, 0.2, 0]]) {
        assert.deepEqual(search(query), preview.nodeData.postProcessSearchScores(query));
    }
    assert.deepEqual(preview.nodeData.postProcessSearchScores(empty), original);
    save.nodeData.postProcessSearchScores = score(0);
    assert.deepEqual(search(empty), original);
    save.nodeData = undefined;
    assert.deepEqual(search(empty), original);
});

test("frontends without per-node search scoring keep their node definitions intact", () => {
    const { extension, register } = environment();
    register("Preview", { optional: { video: ["VIDEO"] } });
    const raw = { name: "Preview" };
    const defs = [raw];
    extension.beforeRegisterVueAppNodeDefs(defs);
    assert.equal(defs[0], raw);
});
