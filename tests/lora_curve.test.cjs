const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkPoints, curveError, effectivePoints, interpolate, presetPoints, shapes } = require("../js/lora_stack/curve.js");
const { parseConfig, withPreset, choose } = require("../js/lora_stack/state.js");
const cases = require("./lora_curve_cases.json");

test("shared curve samples and exact controls", () => {
    for (const { points, values } of cases) {
        const fn = interpolate(checkPoints(points));
        for (const [x, y] of points) assert.equal(fn(x), y);
        for (const [x, y] of values) assert.ok(Math.abs(fn(x) - y) < 1e-6);
    }
    const points = Array.from({ length: 32 }, (_, i) => [i / 31, [0, 80, 81, -3][i % 4]]);
    const fn = interpolate(checkPoints(points));
    for (let i = 1; i < points.length; i++) {
        const [x, a] = points[i - 1], [end, b] = points[i];
        for (let j = 0; j < 20; j++) {
            const value = fn(x + (end - x) * j / 20);
            assert.ok(value >= Math.min(a, b) && value <= Math.max(a, b));
        }
    }
});

test("six signed presets and explicit zero handling", () => {
    assert.equal(Object.keys(shapes).length, 6);
    for (const key of Object.keys(shapes)) {
        const points = checkPoints(presetPoints(key, -2));
        assert.equal(Math.min(...points.map(p => p[1])), -2);
        if (key !== "flat") assert.throws(() => presetPoints(key, 0), /非零/);
    }
    assert.deepEqual(presetPoints("middle", 2), [[0, 0], [.35, 2], [.65, 2], [1, 0]]);
    assert.deepEqual(presetPoints("flat", 0), [[0, 0], [1, 0]]);
});

test("invalid workflow data is retained for repair", () => {
    for (const points of [null, [], [[0, 0]], [[0, 0], [1, 0], [1, 0]], [[0, 0], [-1, 0]],
        [[0, NaN], [1, 2]], [[0, 0], [1, Infinity]], [[0, false], [1, 1]], [[.1, 1], [1, 1]],
        [[0, 1], [.9, 1]], [[0, "0"], [1, 1]], Array.from({ length: 33 }, (_, i) => [i / 32, 0])]) {
        assert.throws(() => checkPoints(points));
    }
    for (const curve of [null, true, { enabled: 1, version: 1, points: [] },
        { version: 5, enabled: true, points: [[0, 1], [1, 1]] }]) {
        const saved = parseConfig({ rows: [{ path: "x.pt", curve }] }).rows[0];
        assert.deepEqual(saved.curve, curve);
        assert.match(curveError(saved), /x.pt/);
    }
});

test("workflow, relocation and preset copies are independent of static weight and source", () => {
    const row = { path: "a.pt", enabled: true, weight: .8, curve: { version: 1, enabled: true, points: cases[0].points } };
    const state = parseConfig({ rows: [row], solo: row.path });
    assert.equal(interpolate(effectivePoints(state.rows[0]))(.5), .5);
    state.rows[0].curve.enabled = false;
    assert.equal(interpolate(effectivePoints(state.rows[0]))(.5), .8);
    assert.ok(choose(state, "b.pt", "a.pt"));
    const next = withPreset(state, [row, { path: "b.pt" }], true, false);
    assert.equal(next.solo, "b.pt");
    assert.equal(next.rows.length, 2);
    next.rows[0].curve.points[0][1] = 4;
    assert.equal(state.rows[0].curve.points[0][1], .2);
    assert.equal(next.rows[1].curve.points[0][1], .2);
    assert.equal(withPreset(next, [{ path: "a.pt" }], false, false).rows[0].curve, undefined);
});
