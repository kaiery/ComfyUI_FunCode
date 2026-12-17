const { test } = require("node:test");
const assert = require("node:assert/strict");
const { timeline, frameAt, frameTime, clock } = require("../js/video_compare/timeline.js");

const cfr = (frames, fps) => ({ frames, fps, interval: 1 / fps, duration: frames / fps });
const a = cfr(144, 24);
const b = cfr(300, 60);
const vfr = { frames: 5, fps: 10, times: [0, 0.03, 0.13, 0.2, 0.45], duration: 0.5 };
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + " != " + y);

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
