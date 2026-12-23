const assert = require("node:assert/strict");
const { test } = require("node:test");
const { MemoryMonitor, stats, change, freeOptions } = require("../js/memory_manager/monitor.js");
const { upgradeSerialNodes } = require("../js/memory_manager/workflow.js");

for (const modern of [false, true]) {
    test("old paired links become direct and the main channel survives · " + (modern ? "v1" : "v0.4"), () => {
        const node = {
            id: 4, type: "MemoryCleanupFunCodeNode", widgets_values: ["仅透传"],
            inputs: [{ name: "data", link: 1 }, { name: "after", link: 2 }, { name: "after_2", link: null },
                { name: "after_3", link: null }, { name: "wait_for", link: 3 }, { name: "mode", link: null }],
            outputs: [{ name: "主输出", links: [4] }, { links: [5, 6] }, { links: [7] }, {}],
        };
        const source = { id: 1, outputs: [{ links: [1] }, { links: [2, 8] }, { links: [3] }] };
        const sink = { id: 5, inputs: [4, 5, 6, 7, 8].map(link => ({ link })) };
        const links = [
            [1, 1, 0, 4, 0, "IMAGE"], [2, 1, 1, 4, 1, "MODEL"], [3, 1, 2, 4, 4, "MASK"],
            [4, 4, 0, 5, 0, "IMAGE"], [5, 4, 1, 5, 1, "MODEL"], [6, 4, 1, 5, 2, "MODEL"],
            [7, 4, 2, 5, 3, "CLIP"], [8, 1, 1, 5, 4, "MODEL"],
        ];
        const form = ([id, origin_id, origin_slot, target_id, target_slot, type]) => modern
            ? { id, origin_id, origin_slot, target_id, target_slot, type }
            : [id, origin_id, origin_slot, target_id, target_slot, type];
        const graph = { nodes: [source, node, sink], links: links.map(form) };
        assert.equal(upgradeSerialNodes(graph), true);
        assert.equal(upgradeSerialNodes(graph), false);
        assert.deepEqual(node.inputs.map(i => i.name), ["data", "mode"]);
        assert.deepEqual(node.widgets_values, ["仅透传"]);
        assert.equal(node.outputs.length, 1);
        assert.deepEqual(source.outputs.map(o => o.links), [[1], [5, 6, 8], []]);
        assert.deepEqual(sink.inputs.map(i => i.link), [4, 5, 6, null, 8]);
        assert.deepEqual(graph.links, [links[0], links[3], [5, 1, 1, 5, 1, "MODEL"],
            [6, 1, 1, 5, 2, "MODEL"], links[7]].map(form));
    });
}

const GiB = 1024 ** 3;
const sample = (free = 4) => ({
    system: { ram_total: 32 * GiB, ram_free: (free + 1) * GiB, argv: ["private"] },
    devices: [
        { type: "cuda", name: "cuda:0 Example Device : cudaMallocAsync", index: 0,
            vram_total: 16 * GiB, vram_free: free * GiB },
        { type: "cuda", name: "Second", index: 1, vram_total: 24 * GiB, vram_free: 12 * GiB },
    ],
});

test("memory stats expose only counters, clamp percentages and distinguish devices", () => {
    const result = stats(sample());
    assert.equal(result.ram.used, 27 * GiB);
    assert.equal(result.devices[0].name, "GPU 0 · Example Device");
    assert.equal(result.devices[0].memory.percent, 75);
    assert.equal(result.devices[1].id, "cuda:1");
    assert.equal(result.devices[1].memory.percent, 50);
    assert.ok(!JSON.stringify(result).includes("private"));
    assert.equal(stats(sample(-1)).devices[0].memory.percent, 100);
    assert.equal(stats(sample(40)).devices[0].memory.percent, 0);
    assert.throws(() => stats({ system: { ram_free: -1, ram_total: 0 } }));
    const raw = sample();
    raw.devices = [{ type: "cpu" }, { type: "mps" }];
    assert.deepEqual(stats(raw).devices, []);
});

test("usage feedback describes signed free space changes, including no change and CPU-only", () => {
    const before = stats(sample());
    assert.equal(change(before, stats(sample(6)), "cuda:0"), "可用显存增加 2.00 GiB");
    assert.equal(change(before, stats(sample(3.5)), "cuda:0"), "可用显存减少 512 MiB");
    assert.equal(change(before, stats(sample(6)), "cuda:1"), "可用显存无明显变化");
    assert.equal(change(before, stats(sample(5)), ""), "可用内存增加 1.00 GiB");
    assert.match(change(null, before), /已提交/);
});

test("manual buttons use only the two native /free flags", () => {
    for (const full of [false, true]) {
        const options = freeOptions(full);
        assert.equal(options.method, "POST");
        assert.equal(options.headers["Content-Type"], "application/json");
        assert.deepEqual(JSON.parse(options.body), full
            ? { unload_models: true, free_memory: true } : { unload_models: true });
    }
});

const turn = () => new Promise(resolve => setImmediate(resolve));

function createMonitor(t, request) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    global.document = Object.assign(new EventTarget(), { hidden: false });
    const monitor = new MemoryMonitor(request);
    t.after(() => {
        for (const view of monitor.views) monitor.remove(view);
        delete global.document;
    });
    const add = (auto = true) => {
        const view = { auto, update: () => {} };
        monitor.add(view);
        return view;
    };
    return { monitor, add, async tick(ms) { t.mock.timers.tick(ms); await turn(); } };
}

test("two panels share polling and stop on pause, hidden tab or last removal", async t => {
    let calls = 0;
    const { monitor, add, tick } = createMonitor(t, async () => { calls++; return sample(); });
    const a = add(), b = add(false);
    await monitor.pending;
    assert.equal(calls, 1);
    await tick(1999);
    assert.equal(calls, 1);
    await tick(1);
    assert.equal(calls, 2);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(6000);
    assert.equal(calls, 2);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(0);
    assert.equal(calls, 3);
    a.auto = false;
    monitor.schedule(true);
    await tick(6000);
    assert.equal(calls, 3);
    await monitor.refresh();
    assert.equal(calls, 4);
    monitor.remove(a);
    monitor.remove(b);
    await tick(6000);
    assert.equal(calls, 4);
});

test("one POST during overlapping clicks, live counters while queued, then short feedback", async t => {
    const calls = [];
    let queued = 1, free = 4;
    const { monitor, add, tick } = createMonitor(t, async path => {
        calls.push(path);
        if (path === "/system_stats") return sample(free);
        if (path === "/prompt") return { exec_info: { queue_remaining: queued } };
    });
    add();
    await monitor.pending;
    const job = monitor.free(false);
    await monitor.free(true);
    await turn();
    assert.equal(monitor.busy, true);
    assert.match(monitor.message, /等待队列空闲/);
    assert.equal(calls.filter(p => p === "/free").length, 1);
    free = 6;
    queued = 0;
    await tick(2000);
    assert.equal(monitor.value.devices[0].memory.free, 6 * GiB);
    assert.equal(monitor.busy, true);
    await tick(1200);
    await job;
    assert.equal(monitor.busy, false);
    assert.equal(monitor.delta.before.devices[0].memory.free, 4 * GiB);
    assert.equal(monitor.delta.after.devices[0].memory.free, 6 * GiB);
    await tick(3000);
    assert.equal(monitor.delta, null);
});

test("unavailable stats do not block cleanup, and failure never fabricates success", async t => {
    let fail = "/free";
    const { monitor, add } = createMonitor(t, async path => {
        if (path === fail || path === "/system_stats") throw Error("offline");
        if (path === "/prompt") return {};
    });
    add(false);
    await monitor.pending;
    assert.match(monitor.error, /读取失败/);
    await monitor.free(true);
    assert.equal(monitor.busy, false);
    assert.match(monitor.message, /未确认请求/);
    fail = "/prompt";
    await monitor.free(false);
    assert.equal(monitor.busy, false);
    assert.match(monitor.message, /已提交，无法确认/);
    assert.equal(monitor.delta, null);
});

test("removing the last panel ends a pending queue check", async t => {
    let checks = 0;
    const { monitor, add, tick } = createMonitor(t, async path => {
        if (path === "/system_stats") return sample();
        if (path === "/prompt") {
            checks++;
            return { exec_info: { queue_remaining: 1 } };
        }
    });
    const view = add();
    await monitor.pending;
    const job = monitor.free(true);
    await turn();
    monitor.remove(view);
    await tick(2000);
    await job;
    assert.equal(monitor.busy, false);
    assert.equal(checks, 1);
});
