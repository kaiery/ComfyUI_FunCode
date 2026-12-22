const { test } = require("node:test");
const assert = require("node:assert/strict");
const { timeline, frameAt, frameTime, clock } = require("../js/video_compare/timeline.js");
const { layout, plan, colorDifference, canRender } = require("../js/video_compare/composite.js");

const cfr = (frames, fps) => ({ frames, fps, interval: 1 / fps, duration: frames / fps });
const a = cfr(144, 24);
const b = cfr(300, 60);
const vfr = { frames: 5, fps: 10, times: [0, 0.03, 0.13, 0.2, 0.45], duration: 0.5 };
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + " != " + y);

test("heat scale is symmetric, detects every RGB channel and clamps at red", () => {
    const difference = (first, second, gain) => {
        const a = new Uint8ClampedArray([...first, 255]);
        colorDifference(a, [...second, 255], gain);
        return Array.from(a);
    };
    const zero = [0, 0, 0];
    for (const gain of [1, 2, 4, 8, 16]) {
        assert.deepEqual(difference([45, 71, 211], [45, 71, 211], gain), [0, 0, 0, 255]);
        assert.deepEqual(difference([255, 0, 0], zero, gain), [255, 47, 25, 255]);
    }
    for (const vector of [[16, 5, 2], [4, 16, 8], [1, 3, 16]]) {
        assert.deepEqual(difference(vector, zero, 4), [39, 77, 216, 255]);
        assert.deepEqual(difference(zero, vector, 4), difference(vector, zero, 4));
        assert.deepEqual(difference(zero, vector, 16), [255, 47, 25, 255]);
    }
});

const pair = [{ width: 1920, height: 1080 }, { width: 3840, height: 2160 }];
test("composites keep the denser raster and trim shared letterboxing at any node size", () => {
    for (const [w, h] of [[530, 264], [320, 128], [510, 710], [1827, 972], [160, 90]]) {
        const frame = layout(pair, w, h, 1, 0, 0);
        for (const vertical of [false, true]) {
            const split = plan(frame, "split", vertical, true, 0.5);
            assert.equal(split.width, vertical ? 3840 : 7680);
            assert.equal(split.height, vertical ? 4320 : 2160);
            assert.equal(split.cut, vertical ? 1080 : 1920);
            const wipe = plan(frame, "wipe", vertical, false, 0.5);
            assert.equal(wipe.width, 3840);
            assert.equal(wipe.height, 2160);
            assert.deepEqual(wipe.pictures, split.pictures);
            for (const picture of wipe.pictures) {
                close(picture.w, 3840);
                close(picture.h, 2160);
                close(picture.x, 0);
                close(picture.y, 0);
            }
        }
    }
});

test("wipe position follows the visible picture and zoom crops in source pixels", () => {
    const frame = layout(pair, 400, 180, 1, 0, 0);
    assert.equal(plan(frame, "wipe", false, false, 0.3).cut, 960);
    assert.equal(plan(frame, "wipe", false, false, 0.08).cut, 0);
    assert.equal(plan(frame, "wipe", false, false, 0.97).cut, 3840);
    const zoomed = layout(pair, 320, 180, 4, 0.25, -9);
    assert.equal(zoomed.x, 0.25);
    assert.equal(zoomed.y, -0.375);
    const heat = plan(zoomed, "heat", false, false, 0.5);
    assert.deepEqual([heat.width, heat.height], [960, 540]);
    assert.deepEqual(heat.pictures[1], { x: -480, y: -1620, w: 3840, h: 2160 });
});

test("portrait and landscape overlap is centered, preview is bounded and oversized output is caught", () => {
    const frame = layout([pair[0], { width: 1080, height: 1920 }], 360, 360, 1, 0, 0);
    const full = plan(frame, "heat", false, false, 0.5);
    assert.deepEqual(full.pictures, [
        { x: 0, y: 420, w: 1920, h: 1080 }, { x: 420, y: 0, w: 1080, h: 1920 },
    ]);
    const preview = plan(frame, "heat", false, false, 0.5, 640 * 640);
    assert.equal(preview.width, 640);
    assert.equal(preview.height, 640);
    assert.ok(canRender(full));
    assert.ok(!canRender({ width: 16385, height: 1 }));
    assert.ok(!canRender({ width: 8192, height: 8192 }));
    assert.ok(!canRender({ width: 0, height: 2160 }));
});

test("time lock uses visible frame and stops at shortest duration", () => {
    const line = timeline(a, b, "time", 0);
    assert.equal(line.start, 0);
    assert.equal(line.end, 5);
    assert.equal(frameAt(a, line.time("a", 1)), 24);
    assert.equal(frameAt(b, line.time("b", 1)), 60);
    assert.equal(frameAt(b, line.time("b", line.jump(1))), 2);
    assert.equal(frameAt(b, line.last), 299);
    assert.equal(frameAt(a, line.last), 119);
    assert.equal(line.jump(144), line.last);
    assert.equal(line.jump(-1), 0);
});

test("frame lock follows the primary rate, handling shorter and longer secondary sources", () => {
    const line = timeline(a, b, "frame", 0);
    assert.equal(line.rate("a"), 1);
    assert.equal(line.rate("b"), 0.4);
    assert.equal(line.end, 6);
    close(line.time("b", 1), 0.4);
    assert.equal(frameAt(b, line.time("b", line.last)), 143);
    const reverse = timeline(b, a, "frame", 0);
    close(reverse.end, 144 / 60);
    assert.equal(reverse.rate("b"), 2.5);
});

test("positive and negative offsets trim the joint time range, including no overlap", () => {
    for (const sync of ["time", "frame"]) {
        const plus = timeline(a, b, sync, 6);
        close(plus.time("b", 0), 0.1);
        const minus = timeline(a, b, sync, -6);
        close(minus.start, 6 / (sync === "frame" ? 24 : 60));
        close(minus.time("b", minus.start), 0);
        assert.equal(timeline(a, b, sync, 300).valid, false);
        assert.equal(timeline(a, b, sync, -9999).valid, false);
    }
    close(timeline(a, b, "time", 6).end, 4.9);
    assert.equal(timeline(a, b, "time", 299).valid, true);
});

test("VFR timestamps are used instead of dividing frame numbers by average rate", () => {
    for (let i = 0; i < vfr.frames; i++) {
        const start = vfr.times[i];
        assert.equal(frameTime(vfr, i), start);
        assert.equal(frameAt(vfr, start), i);
        assert.equal(frameAt(vfr, start + 0.01), i);
        if (i > 0) assert.equal(frameAt(vfr, start - 0.001), i - 1);
    }
    close(timeline(a, vfr, "time", 1).time("b", 0.13), 0.2);
    close(timeline(a, vfr, "frame", 1).time("b", 2 / 24), 0.2);
    close(timeline(vfr, b, "frame", 1).time("b", 0.45), 5 / 60);
    close(frameTime(vfr, 4.5), 0.475);
});

test("either audio clock maps back to the same timeline, including fractional frames and offsets", () => {
    for (const [left, right] of [[a, b], [b, a], [a, vfr], [vfr, b], [null, b], [a, null]]) {
        for (const mode of ["time", "frame"]) {
            for (const offset of [-2, 0, 1]) {
                const line = timeline(left, right, mode, offset);
                assert.ok(line.valid);
                for (const side of ["a", "b"]) {
                    if (!(side === "a" ? left : right)) continue;
                    for (const fraction of [0, 0.037, 0.5, 0.8, 0.99999, 1]) {
                        const t = line.start + (line.end - line.start) * fraction;
                        close(line.toTimeline(side, line.time(side, t)), t);
                    }
                }
            }
        }
    }
});

test("single-source, zero and fractional-rate boundaries", () => {
    assert.equal(timeline(null, null, "time", 5), null);
    const single = timeline(null, b, "frame", 99);
    assert.equal(single.master, b);
    assert.equal(single.time("b", 1), 1);
    assert.equal(single.rate("b"), 1);
    assert.equal(single.end, 5);
    for (const source of [cfr(1, 30), cfr(2346, 24000 / 1001), cfr(144, 24)]) {
        for (let n = 0; n < source.frames; n++) assert.equal(frameAt(source, frameTime(source, n)), n);
        assert.equal(frameAt(source, source.duration), source.frames - 1);
    }
    assert.equal(clock(59.9999), "01:00.000");
    assert.equal(clock(3.25), "00:03.250");
})
