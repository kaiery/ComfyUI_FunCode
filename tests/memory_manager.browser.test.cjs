// Opt in only on a disposable ComfyUI. The final test queues real model unloading.
// No models, input files, Manager or GPU are needed. Manual /free calls are intercepted.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const workflow = require("../workflows/Memory_Cleanup_FunCode.json");
const url = process.env.FUNCODE_TEST_MEMORY_URL;
const GiB = 1024 ** 3;
const memory = "MemoryManagerFunCodeNode";
const cleanup = "MemoryCleanupFunCodeNode";

for (const vue of [false, true]) {
    test("Memory nodes · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1560, height: 1020 } });
        const errors = [], actions = [], prompts = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("request", request => {
            if (request.method() === "POST" && request.url().endsWith("/prompt")) prompts.push(request.postDataJSON());
        });
        page.setDefaultTimeout(9000);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue,
                "Comfy.ColorPalette": vue ? "dark" : "light", "Comfy.Locale": "zh" } });
        });
        let free = 5, failure = false, samples = 0;
        await page.route("**/api/system_stats", route => {
            samples++;
            return route.fulfill({ json: {
                system: { ram_total: 32 * GiB, ram_free: 16 * GiB },
                devices: [{ type: "cuda", name: "cuda:0 First", index: 0, vram_free: 4 * GiB, vram_total: 16 * GiB },
                    { type: "cuda", name: "cuda:1 Second", index: 1, vram_free: free * GiB, vram_total: 20 * GiB }],
            } });
        });
        await page.route("**/api/free", route => {
            actions.push(route.request().postDataJSON());
            if (failure) return route.fulfill({ status: 503 });
            free++;
            return route.fulfill({ status: 200 });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(([a, b]) => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[a] &&
            !!window.LiteGraph.registered_node_types[b], [memory, cleanup], { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(() => {
            const ap = window.ap = window.comfyAPI.app.app;
            ap.graph.clear();
            ap.canvas.ds.scale = 1;
            ap.canvas.ds.offset = [0, 0];
            window.add = (name, x, y) => {
                const node = LiteGraph.createNode(name);
                node.pos = [x, y];
                ap.graph.add(node);
                return node;
            };
            window.byType = type => ap.graph._nodes.find(n => n.type === type);
        });
        const cards = page.locator("funcode-memory-panel");
        const card = cards.first();
        const status = page.locator(".funcode-cleanup-status");
        const output = card.locator("output");
        const waitForReady = () => page.waitForFunction(() =>
            !document.querySelector("funcode-memory-panel").shadowRoot.getElementById("unload").disabled);

        await t.test("native discovery and insert by display name survive a node definition refresh", async () => {
            const meta = await page.evaluate(async name => {
                await ap.refreshComboInNodes();
                return (await (await fetch("/api/object_info/" + name)).json())[name];
            }, memory);
            assert.equal(meta.display_name, "Memory Manager FunCode");
            assert.equal(meta.category, "FunCode/Utils");
            assert.equal(meta.python_module, "custom_nodes.ComfyUI_FunCode");
            await page.waitForFunction(() => !window.app.extensionManager.spinner &&
                !document.querySelector('[data-testid="dialog-overlay"]') &&
                document.elementFromPoint(660, 380)?.tagName === "CANVAS");
            await page.mouse.move(660, 380);
            await page.mouse.dblclick(660, 380, { delay: 55 });
            // Comfy can open either the current or legacy search overlay.
            const field = page.locator('input[aria-controls="results-list"], .litesearchbox input.value').first();
            await field.pressSequentially(meta.display_name, { delay: 20 });
            const result = page.locator("#results-list").getByText(meta.display_name, { exact: true })
                .or(page.locator('.litesearchbox [data-type="MemoryManagerFunCodeNode"]').filter({ hasText: meta.display_name }));
            await result.click();
            await page.waitForFunction(type => byType(type)?.isVirtualNode, memory);
            await card.getByText("卸载模型并清除缓存", { exact: true }).waitFor();
            assert.deepEqual(await page.evaluate(async () => (await ap.graphToPrompt()).output), {});
            assert.equal(actions.length, 0);
            await page.evaluate(() => ap.graph.clear());
            await card.waitFor({ state: "detached" });
        });

        await t.test("virtual panel has two independent device views and persists choices", async () => {
            const registered = await page.evaluate(async type => {
                const n = add(type, 220, 210);
                return [n.title, n.constructor.nodeData.category, n.isVirtualNode, (await ap.graphToPrompt()).output];
            }, memory);
            assert.deepEqual(registered, ["Memory Manager FunCode", "FunCode/Utils", true, {}]);
            await card.getByText("75%", { exact: true }).waitFor();
            await card.locator("select").selectOption("cuda:1");
            await card.locator("input").uncheck();
            await page.evaluate(async () => ap.loadGraphData(ap.graph.serialize()));
            await card.getByText("15.0 / 20.0 GiB", { exact: true }).waitFor();
            assert.equal(await card.locator("select").inputValue(), "cuda:1");
            assert.equal(await card.locator("input").isChecked(), false);
            const last = samples;
            await card.locator("#refresh").click();
            await page.waitForTimeout(250);
            assert.ok(samples > last);
            await page.evaluate(type => { add(type, 670, 210); }, memory);
            await cards.nth(1).getByText("12.0 / 16.0 GiB", { exact: true }).waitFor();
            assert.equal(await cards.count(), 2);
            assert.equal(await cards.nth(1).locator("input").isChecked(), true);
            assert.equal(actions.length, 0);
        });

        await t.test("buttons share busy state and recover from failures without queueing a workflow", async () => {
            await card.locator("#unload").click();
            assert.equal(await cards.nth(1).locator("#full").isDisabled(), true);
            await waitForReady();
            assert.match(await output.innerText(), /可用显存增加 1.00 GiB/);
            await card.locator("#full").click();
            await waitForReady();
            failure = true;
            await card.locator("#unload").click();
            await card.getByText("未确认请求，请检查连接").waitFor();
            assert.equal(await cards.nth(1).locator("#unload").isDisabled(), false);
            assert.deepEqual(actions, [{ unload_models: true }, { unload_models: true, free_memory: true },
                { unload_models: true }]);
            assert.deepEqual(prompts, []);
            await page.evaluate(() => ap.graph.clear());
            await cards.first().waitFor({ state: "detached" });
        });

        await t.test("cleanup stays resizable before and after the first status and keeps saved widths", async () => {
            const mode = "卸载模型并清除缓存";
            const message = "已卸载模型 · 执行缓存待空闲清理";
            await page.evaluate(([type, mode]) => {
                const n = add(type, 400, 230);
                n.widgets.find(w => w.name === "mode").value = mode;
                ap.canvas.deselectAll();
            }, [cleanup, mode]);
            const measure = async () => {
                await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
                return page.evaluate(type => {
                    const n = byType(type);
                    const box = document.querySelector('[data-node-type="' + type + '"]')?.getBoundingClientRect();
                    const origin = ap.canvas.canvas.getBoundingClientRect();
                    const [x, y] = ap.canvas.ds.convertOffsetToCanvas(n.pos);
                    return {
                        width: box?.width ?? n.size[0], min: n.computeSize()[0],
                        right: box?.right ?? origin.x + x + n.size[0],
                        bottom: box?.bottom ?? origin.y + y + n.size[1],
                    };
                }, cleanup);
            };
            const resize = async dx => {
                const { right, bottom } = await measure();
                await page.mouse.move(right - 5, bottom - 5);
                await page.mouse.down();
                await page.mouse.move(right - 5 + dx, bottom - 5, { steps: 12 });
                await page.mouse.up();
                return measure();
            };
            const reopen = async width => {
                await page.evaluate(async () => ap.loadGraphData(structuredClone(ap.graph.serialize())));
                assert.ok(Math.abs((await measure()).width - width) < 1);
                assert.equal(await page.evaluate(type => byType(type).widgets.find(w => w.name === "mode").value,
                    cleanup), mode);
            };
            const initial = await measure();
            assert.equal(initial.width, 248);
            const small = await resize(-120);
            assert.ok(small.width < initial.width && Math.abs(small.width - initial.min) < 1);
            await page.evaluate(([type, text]) => byType(type).onExecuted({ memory_status: [text] }), [cleanup, message]);
            await status.waitFor();
            const executed = await measure();
            assert.equal(executed.min, initial.min);
            assert.equal(executed.width, small.width);
            assert.equal(await status.getAttribute("title"), "上次 · " + message);
            const large = await resize(170);
            assert.ok(large.width > 349);
            assert.equal((await resize(-240)).width, small.width);
            await reopen(small.width);
            await reopen((await resize(175)).width);
            await page.evaluate(() => ap.graph.clear());
        });

        await t.test("one serial port follows its source, survives reopening and bypasses in place", async () => {
            await page.evaluate(async type => {
                const b = add(type, 650, 222);
                const src = add("EmptyImage", 218, 220);
                const preview = add("PreviewImage", 1020, 220);
                src.connect(0, b, b.findInputSlot("data"));
                b.connect(0, preview, preview.findInputSlot("images"));
                b.widgets.find(w => w.name === "mode").value = "仅回收空闲缓存";
                await ap.loadGraphData(ap.graph.serialize());
                window.b = byType(type);
            }, cleanup);
            await page.waitForFunction(() => b.outputs[0].type === "IMAGE");
            assert.equal(await page.evaluate(() => b.widgets.some(w => w.name === "memory_status")), false);
            assert.equal(await status.count(), 0);
            const wiring = await page.evaluate(async () => {
                const preview = byType("PreviewImage");
                const regular = (await ap.graphToPrompt()).output;
                b.mode = 4;
                const bypass = (await ap.graphToPrompt()).output;
                b.mode = 0;
                return {
                    slots: b.inputs.filter(i => !i.widget).map(i => i.name),
                    types: b.outputs.map(o => o.type), regular: regular[preview.id].inputs.images,
                    values: regular[b.id].inputs, bypass: bypass[preview.id].inputs.images,
                    id: String(b.id), src: String(byType("EmptyImage").id),
                };
            });
            assert.deepEqual(wiring.slots, ["data"]);
            assert.deepEqual(wiring.types, ["IMAGE"]);
            assert.deepEqual(wiring.values, { data: [wiring.src, 0], mode: "仅回收空闲缓存" });
            assert.deepEqual(wiring.regular, [wiring.id, 0]);
            assert.deepEqual(wiring.bypass, [wiring.src, 0]);
        });

        await t.test("changing the input updates the output and removes incompatible wires", async () => {
            const changes = await page.evaluate(() => {
                const types = [];
                for (const name of ["CreateVideo", "EmptyLatentImage", "CheckpointLoaderSimple"]) {
                    b.disconnectInput(b.findInputSlot("data"));
                    add(name, 220, 560).connect(0, b, b.findInputSlot("data"));
                    types.push(b.outputs[0].type);
                }
                return [types, byType("PreviewImage").inputs.find(i => i.name === "images").link];
            });
            assert.deepEqual(changes, [["VIDEO", "LATENT", "MODEL"], null]);
        });

        await t.test("packaged workflow runs image → cleanup → preview → VAE encode and decode", async () => {
            await page.evaluate(async s => ap.loadGraphData(s), workflow);
            await page.waitForFunction(type => byType(type).outputs[0].type === "IMAGE", cleanup);
            const initialWidth = await page.evaluate(type => byType(type).size[0], cleanup);
            assert.equal(initialWidth, 248);
            assert.ok(await page.evaluate(type => {
                const node = byType(type);
                return node.size[1] === node.computeSize()[1] && !node.widgets.some(w => w.name === "memory_status");
            }, cleanup));
            for (const mode of ["卸载模型", "卸载模型", "仅回收空闲缓存", "仅透传", "卸载模型并清除缓存"]) {
                const submitted = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/prompt"));
                await page.evaluate(async ([type, mode]) => {
                    byType(type).widgets.find(w => w.name === "mode").value = mode;
                    await ap.queuePrompt(0, 1);
                }, [cleanup, mode]);
                const response = await submitted;
                assert.ok(response.ok(), String(response.status()));
                const id = (await response.json()).prompt_id;
                assert.ok(id);
                const { outputs, status: run } = await page.evaluate(async id => {
                    for (let i = 0; i < 100; i++) {
                        const data = await (await fetch("/api/history/" + id, { cache: "no-store" })).json();
                        if (data[id]) return data[id];
                        await new Promise(resolve => setTimeout(resolve, 180));
                    }
                    throw Error("No history for " + id);
                }, id);
                assert.equal(run.status_str, "success");
                assert.equal(outputs["6"].images.length, 1);
                assert.equal(outputs["3"].images.length, 1);
                const label = outputs["2"].memory_status[0];
                if (mode.includes("清除缓存")) assert.match(label, /执行缓存待空闲清理/);
                await page.getByText("上次 · " + label, { exact: true }).waitFor();
                assert.equal(await status.count(), 1);
                assert.ok(await status.evaluate(element =>
                    element.offsetHeight >= 20 && element.scrollWidth <= element.clientWidth));
                assert.equal(await page.evaluate(type => byType(type).size[0], cleanup), initialWidth);
                const prompt = prompts.at(-1).prompt;
                assert.ok(!Object.values(prompt).some(n => n.class_type === memory));
                assert.deepEqual(prompt["2"].inputs, { data: ["1", 0], mode });
                assert.deepEqual(prompt["3"].inputs.images, ["2", 0]);
                assert.deepEqual(prompt["4"].inputs.pixels, ["3", 0]);
            }
            const colors = await page.evaluate(async () => {
                const canvas = document.createElement("canvas");
                const ctx = canvas.getContext("2d");
                const pixels = [];
                for (const id of [3, 6]) {
                    const img = ap.graph.getNodeById(id).imgs[0];
                    await img.decode();
                    ctx.drawImage(img, 0, 0);
                    pixels.push(Array.from(ctx.getImageData(100, 80, 1, 1).data).slice(0, 3));
                }
                return pixels;
            });
            assert.deepEqual(colors[0], [64, 110, 120]);
            assert.ok(colors[1].every((v, i) => Math.abs(v - colors[0][i]) <= 1));
            assert.equal(actions.length, 3);
        });
        assert.deepEqual(errors, []);
    });
}
