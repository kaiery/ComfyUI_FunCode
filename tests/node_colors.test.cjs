const assert = require("node:assert/strict");
const { test } = require("node:test");
const palette = require("../js/node_colors/palette.js");
const { selection, previewColors, applyColors } = require("../js/node_colors/selection.js");

test("four ordered sets of 40 unique presets keep separate title, body and group shades", () => {
    assert.deepEqual(palette.palettes.map(p => p.colors.length), [40, 40, 40, 40]);
    const bases = palette.palettes.flatMap(p => p.colors);
    assert.equal(new Set(bases).size, 160);
    const options = bases.map(palette.colorOption);
    for (const key of ["color", "bgcolor", "groupcolor"]) {
        assert.equal(new Set(options.map(opt => opt[key])).size, 160);
    }
    const lightness = hex => {
        const rgb = palette.rgbValues(hex);
        return (Math.min(...rgb) + Math.max(...rgb)) / 510;
    };
    for (const { color, bgcolor } of [...options, ...["#FFFFFF", "#000000", "#68AFA5"].map(palette.colorOption)]) {
        assert.ok(lightness(color) < lightness(bgcolor));
        assert.ok(lightness(bgcolor) + 0.5 < 1, "avoid clipping in Comfy light");
    }
});

test("all preset backgrounds have contrast against a grey dark-theme label", () => {
    function luminance(hex) {
        return palette.rgbValues(hex).reduce((total, byte, i) => {
            const v = byte / 255;
            const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            return total + linear * [0.2126, 0.7152, 0.0722][i];
        }, 0);
    }
    const text = luminance("#A5A5A5");
    for (const base of palette.palettes.flatMap(p => p.colors)) {
        const { color, bgcolor } = palette.colorOption(base);
        for (const fill of [color, bgcolor]) assert.ok((text + 0.05) / (luminance(fill) + 0.05) >= 4.5, base);
    }
});

test("HEX and decimal RGB normalize without accepting partial, invalid or alpha inputs", () => {
    assert.equal(palette.normalizeHex(" #a5b "), "#AA55BB");
    assert.equal(palette.normalizeHex("68afA5"), "#68AFA5");
    assert.equal(palette.rgbHex(["104", "175", "165"]), "#68AFA5");
    for (const text of ["", "#12345", "##abc", "ffffff00", "blue", null, 123]) {
        assert.equal(palette.normalizeHex(text), null);
    }
    for (const invalid of ["", "-1", "256", "1.3", "1e2", "a"]) {
        assert.equal(palette.rgbHex([invalid, "0", "255"]), null);
    }
});

test("recent colours deduplicate, cap at 10 and round-trip separately from named favourites", () => {
    let stored = "bad JSON";
    global.localStorage = { getItem: () => stored, setItem: (_, value) => { stored = value; } };
    const state = palette.readColors();
    const colors = palette.palettes[0].colors;
    for (const hex of colors) palette.rememberColor(state, hex);
    palette.rememberColor(state, colors[32]);
    state.page = 2;
    state.favorites.set(colors[0], "模型加载");
    assert.ok(palette.saveColors(state));
    assert.deepEqual(palette.readColors(), state);
    assert.equal(new Set(state.recent).size, 10);
    assert.equal(state.recent[0], colors[32]);
    assert.ok(!state.recent.includes(colors[0]));
    stored = JSON.stringify({ page: -1, recent: [null, "red", "#fff", "ffffff"], favorites: [{}] });
    assert.deepEqual(palette.readColors(), { page: 0, recent: ["#FFFFFF"], favorites: new Map() });
    global.localStorage = { setItem() { throw Error("Quota"); } };
    assert.equal(palette.saveColors(state), false);
    delete global.localStorage;
});

test("transient drawing overrides preserve native data and pre-existing renderers", () => {
    class Node {
        get renderingColor() { return this.color; }
        get renderingBgColor() { return this.bgcolor; }
        setColorOption(opt) { this.color = opt?.color; this.bgcolor = opt?.bgcolor; }
    }
    class Group {
        draw() { return this.color; }
        setColorOption(opt) { this.color = opt?.groupcolor; }
    }
    global.LiteGraph = { LGraphNode: Node, LGraphGroup: Group };
    const a = new Node(), b = new Node(), g = new Group();
    a.color = "initial";
    g.color = "original";
    Object.defineProperty(g, "draw", { value: g.draw, configurable: true });
    const descriptor = Object.getOwnPropertyDescriptor(g, "draw");
    const changes = [];
    const canvas = {
        graph: {}, selectedItems: new Set([a, g, {}]), setDirty() {},
        emitBeforeChange() { changes.push("before"); }, emitAfterChange() { changes.push("after"); },
    };
    const items = selection(canvas);
    assert.deepEqual(items, [a, g]);
    assert.deepEqual(selection(canvas, b), [b]);
    const option = palette.colorOption("#68AFA5");
    const restore = previewColors(canvas, items, option);
    assert.equal(a.renderingColor, option.color);
    assert.equal(a.renderingBgColor, option.bgcolor);
    assert.equal(g.draw(), option.groupcolor);
    assert.equal(a.color, "initial");
    assert.equal(g.color, "original");
    assert.deepEqual(changes, []);
    restore();
    assert.equal(a.renderingColor, "initial");
    assert.equal(g.draw(), "original");
    assert.deepEqual(Object.getOwnPropertyDescriptor(g, "draw"), descriptor);
    applyColors(canvas, items, option);
    applyColors(canvas, items, option);
    assert.deepEqual(changes, ["before", "after"]);
    assert.equal(a.bgcolor, option.bgcolor);
    assert.equal(g.color, option.groupcolor);
    canvas.read_only = true;
    assert.deepEqual(selection(canvas), []);
    applyColors(canvas, items, null);
    assert.equal(a.color, option.color);
    delete global.LiteGraph;
});
