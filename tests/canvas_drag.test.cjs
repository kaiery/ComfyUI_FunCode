const { test } = require("node:test");
const assert = require("node:assert/strict");
const { dragLimit, gripBehindFit } = require("../js/canvas/drag.js");

const canvas = { left: 0, top: 0, right: 1000, bottom: 1000 };
const zoom = { left: 300, top: 300, right: 700, bottom: 700 };
const square = (x, y, size, angle = 0) => ({
    width: size, height: size,
    calcTransformMatrix: () => [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), x, y],
});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, actual + " vs " + expected);

test("edges permit cropping, leave a grip and let the other axis slide", () => {
    const target = square(500, 500, 200);
    const limit = dragLimit(target, canvas, canvas, 32);
    assert.deepEqual(limit(-530, 42), { x: -530, y: 42 });
    assert.deepEqual(limit(-900, 19), { x: -568, y: 19 });
    assert.deepEqual(limit(900, 900), { x: 568, y: 568 });
    const preview = dragLimit(target, zoom, canvas, 16);
    assert.deepEqual(preview(800, -600), { x: 284, y: -284 });
});

test("rotated corners keep the image itself, even where a bounding box would be empty", () => {
    const limit = dragLimit(square(500, 500, 200, Math.PI / 4), canvas, canvas, 32);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const p = limit(sx * 2000, sy * 2000);
        near(sx * p.x, sy * p.y);
        // The diamond's nearest edge must still overlap the viewport corner
        // by 32 pixels, measured along that edge's normal.
        near((1000 - sx * p.x - sy * p.y) / Math.SQRT2 + 100, 32);
    }
});

test("moving left lets A leave and clamps the last corner B at the grip", () => {
    const target = square(500, 500, 300, -16 * Math.PI / 180);
    const [a, , c] = target.calcTransformMatrix();
    const A = 500 + 150 * (a - c);
    const B = 500 + 150 * (a + c);
    const limit = dragLimit(target, canvas, canvas, 32);
    const pastA = limit(-A - 10, 0);
    near(A + pastA.x, -10);
    assert.ok(B + pastA.x > 32);
    const stop = limit(-2000, 0);
    near(B + stop.x, 32);
    assert.ok(A + stop.x < 0);
    near(stop.y, 0);
});

test("each edge uses the last corner of a rotated layer at every zoom", () => {
    for (const degrees of [344, 16, 351.23, 8.77, 33, 77, 90, 123, 180, 224, 270, 310]) {
        const target = square(500, 500, 142, degrees * Math.PI / 180);
        target.height = 164;
        const [a, b, c, d, x, y] = target.calcTransformMatrix();
        const points = [[-71, -82], [71, -82], [71, 82], [-71, 82]]
            .map(([u, v]) => [x + a * u + c * v, y + b * u + d * v]);
        for (const [view, scale] of [[canvas, .6], [zoom, 2.01], [zoom, 3.52]]) {
            const limit = dragLimit(target, view, canvas, 32 / scale);
            for (const sign of [-1, 1]) {
                const dx = limit(2000 * sign, 0), dy = limit(0, 2000 * sign);
                near(dx.y, 0);
                near(dy.x, 0);
                const gap = (v, lo, hi) => scale * (sign < 0 ? v - lo : hi - v);
                near(Math.max(...points.map(([u]) => gap(u + dx.x, view.left, view.right))), 32);
                near(Math.max(...points.map(([, v]) => gap(v + dy.y, view.top, view.bottom))), 32);
            }
        }
    }
});

test("multi-select constrains each layer with one translation, including off-view members", () => {
    const group = { type: "activeSelection", getObjects: () => [square(80, 500, 80), square(550, 500, 80)] };
    const limit = dragLimit(group, zoom, canvas, 32);
    assert.deepEqual(limit(0, 0), { x: 0, y: 0 });
    assert.deepEqual(limit(-1000, 0), { x: -88, y: 0 });
    assert.deepEqual(limit(1000, 1000), { x: 158, y: 208 });
});

test("flipped non-uniform warp keeps both its rendered outline and pick rectangle accessible", () => {
    const target = {
        width: 200, height: 80, calcTransformMatrix: () => [-1.5, 0, 0, 2, 500, 500],
        warpCorners: [{ x: -.4, y: -.6 }, { x: .2, y: -.6 }, { x: .2, y: .5 }, { x: -.4, y: .5 }],
    };
    const limit = dragLimit(target, canvas, canvas, 32);
    assert.deepEqual(limit(-1500, 1500), { x: -588, y: 548 });
    assert.deepEqual(limit(1500, -1500), { x: 528, y: -548 });
});

test("tiny layers stay fully visible and an initially cropped layer never jumps", () => {
    const small = dragLimit(square(500, 500, 8), canvas, canvas, 32);
    assert.deepEqual(small(-900, 900), { x: -496, y: 496 });
    const cropped = dragLimit(square(-90, 500, 200), canvas, canvas, 32);
    assert.deepEqual(cropped(-100, 15), { x: 0, y: 15 });
    assert.deepEqual(cropped(1, 0), { x: 1, y: 0 });
});

test("Fit only yields when the visible grip is confined to its corner", () => {
    const covered = obj => gripBehindFit(obj, 1000, 1000, 890, 942);
    assert.ok(covered(square(1068, 1068, 200)));
    assert.ok(covered(square(1048, 1048, 200, Math.PI / 4)));
    assert.ok(!covered(square(750, 750, 600)));
    assert.ok(!covered(square(1420, 1420, 40)));
});
