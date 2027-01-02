// Run with the disposable CPU instance populated by tests/model_loader_fixture.py.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { baseWarning } = require("../js/lora_stack/compatibility.js");
const examples = [require("../workflows/Diffusion_LoRA_Stack_FunCode.json"),
    require("../workflows/Checkpoint_LoRA_Stack_FunCode.json")];
const types = ["DiffusionLoraStackFunCodeNode", "CheckpointLoraStackFunCodeNode"];
const fields = ["unet_name", "ckpt_name"];
const kinds = ["diffusion_models", "checkpoints"];
const paths = ["示例/Harbor.v1.pt", "示例/Harbor.v1.ckpt"];
const rows = ["Set/Style 118.safetensors", "Set/Style 119.safetensors"];
const url = process.env.FUNCODE_TEST_LORA_URL;
const shots = process.env.FUNCODE_SCREENSHOTS;
const get = async path => (await fetch(url + "/api/" + path)).json();

async function queue(prompt, expected = 200) {
    const response = await fetch(url + "/api/prompt", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }) });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    if (expected === 400) return data.node_errors;
    assert.deepEqual(data.node_errors, {});
    for (let i = 0; i < 200; i++) {
        const job = (await get("history/" + data.prompt_id))[data.prompt_id];
        if (job) {
            assert.equal(job.status.status_str, "success", JSON.stringify(job.status.messages.at(-1)));
            return job.outputs;
        }
        await delay(100);
    }
    assert.fail("CPU job timed out");
}

test("only explicit, different known base families can generate advice", () => {
    for (const value of [null, "", "?", "custom", "SDXL/base.safetensors", "Moss-Style", "unknown SDXL"]) {
        assert.equal(baseWarning(value, "SD 1.5"), "");
        assert.equal(baseWarning("SD 1.5", value), "");
    }
    assert.equal(baseWarning("SDXL 1.0", "stable-diffusion-xl-v1-base/lora"), "");
    assert.equal(baseWarning("Flux.1 D", "flux-1-schnell"), "");
    assert.match(baseWarning("SD 1.5", "Flux.1 D"), /主模型 SD 1.5 .*LoRA Flux.1 D/);
});

test("both loader nodes support optional sources, overlay precedence and pre-stack branches", { skip: !url }, async () => {
    assert.ok((await get("object_info/FunCodeTinyResult")).FunCodeTinyResult);
    for (const [i, type] of types.entries()) {
        const port = i ? 3 : 1;
        const graph = {
            1: { class_type: "FunCodeTinySource", inputs: {} },
            2: { class_type: type, inputs: {} },
            3: { class_type: "FunCodeTinyResult", inputs: { model: ["2", 0], words: ["2", port], tags: ["2", port + 1] } },
            4: { class_type: "FunCodeTinyResult", inputs: { model: ["2", port + 2], words: ["2", port], tags: ["2", port + 1] } },
        };
        const input = graph[2].inputs;
        assert.match((await queue(graph, 400))[2].errors[0].details, /选择/);
        input[fields[i]] = "missing.pt";
        assert.match((await queue(graph, 400))[2].errors[0].details, /找不到/);
        input.model = ["1", 0];
        input.lora_stack = ["1", 1];
        input.stack_config = JSON.stringify({ rows: [{ path: "B/Clip.safetensors", weight: .25 }] });
        const result = await queue(graph);
        assert.deepEqual(result[4].weights, [[0, 0], [0, 0]]);
        assert.deepEqual(result[3].weights, [[1.25, 1.25], [1.25, 1.25]]);
        assert.deepEqual(result[3].words, ["light, Blue, Clip"]);
        assert.deepEqual(result[3].tags, ["<lora:A/Blue:0.5> <lora:B/Clip:0.25>"]);
        assert.equal(result[2].external_loras[1].reason, "内部覆盖");
        input.stack_config = JSON.stringify({ rows: [{ path: "A/Blue.safetensors",
            curve: { version: 1, enabled: true, points: [[0, 0], [1, 1]] } }] });
        delete input.lora_stack;
        const live = await queue(graph);
        assert.deepEqual(live[3].steps.map(step => step[0][0]), [0, .5, 1]);
        assert.deepEqual(live[3].tags, [""]);
        assert.deepEqual(live[4].weights, [[0, 0], [0, 0]]);
    }
});

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("integrated galleries, presets, links, workflow restore and CPU sampling · " + mode, { skip: !url }, async t => {
        assert.ok((await get("object_info/FunCodeTinySource")).FunCodeTinySource);
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1500, height: 980 } });
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        page.setDefaultTimeout(8500);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": vue ? "dark" : "light" } });
        });
        // Exercise the real gallery and its asynchronous detail requests. Only the
        // declared base field is replaced, and has no effect on the actual files.
        await page.route("**/funcode/models/info?*", async route => {
            const params = new URL(route.request().url()).searchParams;
            const path = params.get("path");
            const base = paths.includes(path) ? "SDXL 1.0" : path === rows[0] ? "Flux.1 D" : "";
            if (!base) return route.continue();
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), base } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(types => window.app?.extensionManager?.workflow?.tabsRestored &&
            !app.extensionManager.spinner && types.every(k => window.LiteGraph?.registered_node_types?.[k]),
            types, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(() => {
            window.editor = window.comfyAPI.app.app;
            window.sourceNode = () => editor.graph.getNodeById(1);
            window.widget = name => sourceNode().widgets.find(w => w.name === name);
            window.stackPanel = () => widget("stack_config").stackPanel;
        });
        const picker = page.locator(".funcode-model-picker").first();
        const host = page.locator(".funcode-lora-stack").first();
        const gallery = page.locator(".funcode-model-gallery");
        const warning = host.locator(".base-warning:not([hidden])");
        const presets = page.locator("dialog.presets");
        const read = () => page.evaluate(() => editor.graphToPrompt());
        const load = async workflow => {
            await page.evaluate(async w => {
                await editor.loadGraphData(w);
                editor.canvas.ds.scale = w.extra.ds.scale;
                editor.canvas.ds.offset = [...w.extra.ds.offset];
            }, workflow);
            await host.locator(".open").waitFor();
        };
        const card = async (kind, path) => {
            const target = gallery.locator('[data-filename="' + kind + "/" + path + '"]');
            await target.click();
            await target.locator("[data-action=use]").click();
        };
        const choose = async i => {
            await picker.locator(".open").click();
            await gallery.locator('.folder[title="' + kinds[i] + '/"]').click();
            await card(kinds[i], paths[i]);
            await gallery.waitFor({ state: "detached" });
        };
        const screenshot = async name => {
            if (shots) await page.screenshot({ path: shots + "/" + mode + "-loader-stack-" + name + ".png" });
        };
        const groupName = "paired-" + Date.now();
        const selectGroup = async () => {
            await host.locator(".presets").click();
            await presets.locator("#saved button").filter({ hasText: groupName }).click();
        };
        let diffusion, expected;
        try {
            await load(examples[0]);
            await choose(0);
            await host.locator(".open").click();
            await gallery.locator('.folder[title="loras/"]').click();
            await gallery.locator("input[type=search]").first().fill("Style 11");
            for (const path of rows) await card("loras", path);
            await page.keyboard.press("Escape");
            await gallery.waitFor({ state: "detached" });
            await warning.waitFor();
            assert.match(await warning.innerText(), /SDXL 1\.0 .*LoRA Flux.1 D/);
            assert.equal(await host.locator(".row").count(), 2);
            const [first, second] = [host.locator(".row").first(), host.locator(".row").nth(1)];
            const input = first.locator(".weight input");
            await input.fill("0.55");
            await input.dblclick();
            assert.equal(await input.inputValue(), "0.55");
            await first.locator('[data-action="plus"]').click({ modifiers: ["Control"] });
            assert.equal(Number(await input.inputValue()), .6);
            await input.hover();
            await page.mouse.wheel(0, -120);
            await page.waitForFunction(() => stackPanel().state.rows[0].weight === .61);
            await second.locator('[data-action="curve"]').click();
            const dialog = page.locator("dialog.curve");
            await dialog.locator("#shape").selectOption("in");
            await dialog.locator("#apply").click();
            await page.evaluate(path => {
                stackPanel().restoreColors({ [path]: "#2299AA" });
            }, rows[0]);
            diffusion = (await read()).output;
            expected = diffusion[1].inputs.stack_config;
            assert.ok(JSON.parse(expected).rows[1].curve.enabled);
            assert.equal(diffusion[1].inputs[fields[0]], paths[0]);
            assert.equal(diffusion[1].inputs.weight_dtype, "default");
            const job = await queue(diffusion);
            assert.deepEqual(job[3].text, ["Style 118, Style 119"]);
            assert.deepEqual(job[4].text, ["<lora:Set/Style 118:0.61>"]);
            await page.evaluate(output => sourceNode().onExecuted(output), job[1]);
            await host.locator(".run-toggle").click();
            assert.match(await host.locator("#run-details").innerText(), /已挂载 · 动态/);
            await host.locator(".run-toggle").click();
            await page.mouse.move(20, 20);
            await screenshot("diffusion");
            await host.locator(".presets").click();
            await presets.locator("#new").click();
            await presets.locator('input[name="name"]').fill(groupName);
            await presets.locator("#save").click();
            await presets.getByText("预设已保存").waitFor();
            await page.keyboard.press("Escape");

            // Changing the local source preserves the list and resets old feedback.
            await page.evaluate(() => {
                widget("unet_name").value = "SDXL/missing.pt";
                widget("weight_dtype").value = widget("weight_dtype").options.values[1];
            });
            await picker.locator("small").filter({ hasText: "文件缺失" }).waitFor();
            assert.ok(await warning.count() === 0);
            assert.ok(await host.locator(".run-toggle").isHidden());
            assert.equal((await read()).output[1].inputs.stack_config, expected);
            await choose(0);
            await warning.waitFor();
            const precision = await page.evaluate(() => widget("weight_dtype").value);
            assert.notEqual(precision, "default");
            for (const i of [0, 1]) {
                if (i === 1) {
                    await load(examples[1]);
                    await choose(1);
                    await selectGroup();
                    await presets.locator("#replace").click();
                    await presets.waitFor({ state: "detached" });
                    assert.equal((await read()).output[1].inputs[fields[i]], paths[i]);
                    assert.deepEqual(JSON.parse((await read()).output[1].inputs.stack_config), JSON.parse(expected));
                    await selectGroup();
                    await presets.locator("#delete").click();
                    await presets.locator("#confirm").click();
                    await presets.locator("#saved button").filter({ hasText: groupName }).waitFor({ state: "detached" });
                    await page.keyboard.press("Escape");
                }
                await warning.waitFor();
                assert.ok(await page.evaluate(() => stackPanel().content.scrollHeight <= stackPanel().content.clientHeight));
                const local = await read();
                await page.evaluate(i => {
                    const n = LiteGraph.createNode("CheckpointLoaderFunCodeNode");
                    n.pos = [-850, 200];
                    editor.graph.add(n);
                    n.widgets[0].value = "示例/Harbor.v1.ckpt";
                    n.connect(0, sourceNode(), 0);
                    if (i) {
                        n.connect(1, sourceNode(), 2);
                        n.connect(2, sourceNode(), 3);
                    }
                }, i);
                const upstream = picker.locator(".upstream");
                await upstream.waitFor();
                assert.ok(await picker.locator(".selection").isHidden());
                assert.equal(await warning.count(), 0);
                if (i) assert.match(await upstream.innerText(), /CLIP 已接 · VAE 已接/);
                else assert.ok(await page.evaluate(() => widget("weight_dtype").hidden));
                const external = await read();
                assert.ok(external.output[1].inputs.model);
                const current = w => w.nodes.find(n => n.id === 1);
                assert.deepEqual(current(external.workflow).widgets_values, current(local.workflow).widgets_values);
                await load(external.workflow);
                await upstream.waitFor();
                if (i) {
                    const graph = (await read()).output;
                    graph[1].inputs.ckpt_name = "missing.ckpt";
                    assert.deepEqual(graph[1].inputs.clip, [graph[1].inputs.model[0], 1]);
                    assert.deepEqual(graph[1].inputs.vae, [graph[1].inputs.model[0], 2]);
                    graph[6].inputs.width = graph[6].inputs.height = 64;
                    graph[7].inputs.steps = 2;
                    assert.equal((await queue(graph))[9].images[0].type, "temp");
                }
                await page.evaluate(() => sourceNode().disconnectInput(0));
                if (i) {
                    await picker.locator(".kind.orphan").waitFor();
                    await page.evaluate(() => {
                        sourceNode().disconnectInput(2);
                        sourceNode().disconnectInput(3);
                    });
                    await picker.locator(".kind.orphan").waitFor({ state: "detached" });
                }
                await warning.waitFor();
                const restored = await read();
                assert.equal(restored.output[1].inputs[fields[i]], paths[i]);
                assert.deepEqual(JSON.parse(restored.output[1].inputs.stack_config), JSON.parse(expected));
                if (!i) {
                    assert.equal(restored.output[1].inputs.weight_dtype, precision);
                    assert.ok(!await page.evaluate(() => widget("weight_dtype").hidden));
                    assert.deepEqual(current(restored.workflow).properties.funcode_lora_colors, { [rows[0]]: "#2299AA" });
                }
                assert.ok(await page.evaluate(() => {
                    const copy = sourceNode().clone();
                    editor.graph.add(copy);
                    const cloned = copy.widgets.find(w => w.stackPanel).stackPanel;
                    const original = stackPanel().state.rows[1].curve.points[1][1];
                    cloned.state.rows[1].curve.points[1][1] = 9;
                    cloned.commit();
                    editor.graph.remove(copy);
                    return original !== 9 && stackPanel().state.rows[1].curve.points[1][1] === original;
                }));
            }
            await screenshot("checkpoint");
            const graph = (await read()).output;
            assert.deepEqual(graph[7].inputs.model, ["1", 0]);
            assert.deepEqual(graph[4].inputs.clip, ["1", 1]);
            assert.deepEqual(graph[8].inputs.vae, ["1", 2]);
            graph[6].inputs.width = graph[6].inputs.height = 64;
            graph[7].inputs.steps = 2;
            for (const standalone of [false, true]) {
                if (standalone) {
                    graph[20] = diffusion[1];
                    graph[7].inputs.model = ["20", 0];
                }
                const result = await queue(graph);
                assert.ok(result[1].lora_rows.every(r => r.status === "已挂载"));
                assert.deepEqual(result[12].text, ["<lora:Set/Style 118:0.61>"]);
                assert.match(result[10].text[0], /Style 118, Style 119/);
                const [image] = result[9].images;
                assert.equal(image.type, "temp");
                const response = await fetch(url + "/api/view?" + new URLSearchParams(image));
                const png = Buffer.from(await response.arrayBuffer());
                assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64, 64]);
            }
            assert.deepEqual(errors, []);
        } catch (error) {
            await screenshot("failure");
            throw error;
        }
    });
}
