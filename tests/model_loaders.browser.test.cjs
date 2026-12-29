// Use a dedicated CPU instance created by model_loader_fixture.py, sequentially with the LoRA suites.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const checkpointExample = require("../workflows/Checkpoint_Embedding_FunCode.json");
const diffusionExample = require("../workflows/Diffusion_Model_Loader_FunCode.json");

const url = process.env.FUNCODE_TEST_LORA_URL;
const shots = process.env.FUNCODE_SCREENSHOTS;
const kinds = ["checkpoints", "diffusion_models", "embeddings"];
const types = ["CheckpointLoaderFunCodeNode", "DiffusionModelLoaderFunCodeNode", "EmbeddingSelectorFunCodeNode"];
const fields = ["ckpt_name", "unet_name", "embedding_name"];
const shared = "Base/Scene.safetensors";
const paths = [shared, shared, "Test/Token.safetensors"];
const models = ["示例/Harbor.v1.ckpt", "示例/Harbor.v1.pt", "示例/Harbor.v1.safetensors"];
const entry = { kind: kinds[0], path: shared };
const get = async path => (await fetch(url + "/api/" + path)).json();
async function post(path, data, expected = 200) {
    const response = await fetch(url + "/api/" + path, {
        method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" },
    });
    const result = await response.json();
    assert.equal(response.status, expected, path + " " + JSON.stringify(result));
    return result;
}
async function fixture() {
    assert.ok((await get("object_info/FunCodeTinySource")).FunCodeTinySource, "Requires the isolated CPU fixtures");
    for (const [i, kind] of kinds.entries()) {
        const tab = i === 1 ? "checkpoints" : kind;
        const { items } = await get("funcode/models/list?tab=" + tab + "&kind=" + kind);
        assert.ok(items.some(item => item.path === models[i] && item.size < 1024 * 1024));
        assert.ok(items.every(item => item.kind === kind));
    }
}
async function clearAlias() {
    const detail = await get("funcode/models/details?" + new URLSearchParams(entry));
    if (detail.revision) await post("funcode/models/edit", { ...entry, revision: detail.revision });
}
async function queue(prompt) {
    const { prompt_id, node_errors } = await post("prompt", { prompt });
    assert.deepEqual(node_errors, {});
    for (let attempt = 0; attempt < 150; attempt++) {
        const job = (await get("history/" + prompt_id))[prompt_id];
        if (job) {
            assert.equal(job.status.status_str, "success", JSON.stringify(job.status.messages.at(-1)));
            return job.outputs;
        }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.fail("Timed out waiting for the CPU queue");
}

test("reject absent selections, traversal, cross-category paths and invalid precision at queue time", { skip: !url }, async () => {
    await fixture();
    for (const [i, type] of types.entries()) {
        for (const name of ["", "../loras/A/Blue.safetensors", models[(i + 1) % 3], "Z/missing.pt"]) {
            const inputs = { [fields[i]]: name };
            if (i === 1) inputs.weight_dtype = "default";
            const { node_errors } = await post("prompt", { prompt: {
                1: { class_type: type, inputs },
                2: { class_type: "PreviewAny", inputs: { source: ["1", 0] } },
            } }, 400);
            assert.ok(node_errors["1"].errors.some(e => e.type === "custom_validation_failed"));
        }
    }
    await post("prompt", { prompt: {
        1: { class_type: types[1], inputs: { unet_name: models[1], weight_dtype: "fp99" } },
        2: { class_type: "PreviewAny", inputs: { source: ["1", 0] } },
    } }, 400);
});

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("Gallery pickers · " + mode, { skip: !url }, async t => {
        await fixture();
        await clearAlias();
        t.after(clearAlias);
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(6000);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": vue ? "dark" : "light" } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(types => window.app?.extensionManager?.workflow?.tabsRestored &&
            !app.extensionManager.spinner && types.every(type => window.LiteGraph?.registered_node_types?.[type]),
            types, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(types => {
            window.editor = window.comfyAPI.app.app;
            window.picker = i => editor.graph._nodes.find(n => n.comfyClass === types[i]);
            window.copies = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async text => window.copies.push(text),
            } });
            editor.graph.clear();
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [0, 0];
            types.forEach((type, i) => {
                const node = LiteGraph.createNode(type);
                node.pos = [148, 175 + i * 207];
                editor.graph.add(node);
            });
        }, types);

        const gallery = page.locator(".funcode-model-gallery");
        const modal = page.locator(".funcode-model-modal");
        const preview = page.locator(".funcode-lora-preview");
        const panel = i => page.locator('.funcode-model-picker[data-kind="' + kinds[i] + '"]').first();
        const card = (i, path = paths[i]) => gallery.locator('[data-filename="' + kinds[i] + "/" + path + '"]');
        const open = i => panel(i).locator(".open").click();
        const closed = () => gallery.waitFor({ state: "detached" });
        const escape = async () => { await page.keyboard.press("Escape"); await closed(); };
        const choose = async (i, path = paths[i]) => {
            const item = card(i, path);
            await item.click();
            await item.locator("[data-action=use]").click();
            await closed();
            await panel(i).locator(".selection").waitFor();
        };
        const current = i => page.evaluate(i => picker(i).widgets[0].value, i);
        const prompt = () => page.evaluate(() => editor.graphToPrompt());
        const load = async (example, scale) => {
            await page.evaluate(async ({ example, scale }) => {
                await editor.loadGraphData(example);
                editor.canvas.ds.scale = scale || example.extra.ds.scale;
                editor.canvas.ds.offset = scale ? [0, 0] : [...example.extra.ds.offset];
            }, { example, scale });
        };
        const screenshot = async (suffix, clip) => {
            if (shots) await page.screenshot({ path: shots + "/" + mode + "-loaders-" + suffix + ".png", clip });
        };
        const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const steps = [];
        const step = (name, fn) => steps.push([name, fn]);

        step("gallery waits for its stylesheet, supports early Escape and recovers from a failed load", async () => {
            const css = "**/model_gallery/gallery.css*";
            const icon = gallery.locator(".search svg");
            for (const action of ["cancel", "error", "open"]) {
                let release;
                const gate = new Promise(resolve => { release = resolve; });
                await page.route(css, async route => {
                    await gate;
                    return action === "error" ? route.abort() : route.continue();
                }, { times: 1 });
                const pending = page.waitForRequest(css);
                await open(1);
                await pending;
                try {
                    await frame();
                    assert.equal(await icon.count(), 1);
                    assert.equal(await icon.isVisible(), false);
                    assert.equal(await gallery.locator("dialog:modal").count(), 0);
                    if (action === "cancel") await escape();
                } finally {
                    release();
                }
                if (action === "open") {
                    await icon.waitFor();
                    assert.equal((await icon.boundingBox()).width, 17);
                    await card(1).waitFor();
                    await escape();
                } else {
                    await closed();
                }
            }
        });

        step("empty socketless pickers, correct initial tab, only matching models, cancel and Escape", async () => {
            await page.waitForFunction(() => {
                const hosts = [...document.querySelectorAll(".funcode-model-picker")];
                return hosts.length === 3 && hosts.every(host => {
                    const button = host.shadowRoot.querySelector(".open");
                    return getComputedStyle(button).display === "flex" && button.getBoundingClientRect().width > 250;
                });
            });
            await frame();
            for (const i of [0, 1, 2]) {
                assert.equal(await current(i), "");
            }
            await screenshot("empty", { x: 106, y: 106, width: 492, height: 630 });
            for (const i of [0, 1, 2]) {
                await open(i);
                const item = card(i);
                await item.waitFor();
                const tab = gallery.locator("nav [aria-pressed=true]");
                assert.equal(await tab.textContent(), ["Checkpoint", "扩散模型", "Embedding"][i]);
                assert.ok(await gallery.locator("#added").isHidden());
                assert.ok(await gallery.locator("#locate").isHidden());
                assert.equal(await card(i === 0 ? 1 : 0).count(), 0);
                await item.click();
                await item.locator("[data-action=cancel]").click();
                assert.equal(await current(i), "");
                await gallery.locator('.folder[title="' + kinds[i] + '/"]').click();
                await escape();
                assert.equal(await current(i), "");
            }
        });

        step("other tabs are browse-only, use closes immediately and both copy buttons agree", async () => {
            const expected = ["Scene", "Scene", "embedding:Test/Token"];
            for (const i of [0, 1, 2]) {
                await open(i);
                await gallery.locator("[data-tab=loras]").click();
                const lora = gallery.locator('[data-filename="loras/A/Blue.safetensors"]');
                await lora.click();
                assert.ok(await lora.locator(".confirm").isHidden());
                assert.match(await gallery.locator("#mode").textContent(), /仅可选择/);
                await gallery.locator(i === 2 ? "[data-tab=embeddings]" : "[data-tab=checkpoints]").click();
                await card(i).locator("[data-action=copy]").click();
                assert.equal(await page.evaluate(() => copies.at(-1)), expected[i]);
                await choose(i);
                assert.equal(await current(i), paths[i]);
                const selection = panel(i).locator(".selection");
                assert.equal(await selection.getAttribute("title"), paths[i]);
                assert.equal(await selection.locator("strong").textContent(), i === 2 ? "Token" : "Scene");
                await panel(i).locator("[data-action=copy]").click();
                assert.deepEqual(await page.evaluate(() => copies.slice(-2)), [expected[i], expected[i]]);
            }
            await page.mouse.click(850, 700);
            await frame();
            if (shots) {
                await panel(2).locator('[data-action=copy][title="复制嵌入语法"]').waitFor();
                await screenshot("chosen", { x: 106, y: 106, width: 492, height: 630 });
            }
        });

        step("locate clears filters, focuses the selected folder and preserves the single selection", async () => {
            for (const i of [0, 1, 2]) {
                await panel(i).locator(".selection").click();
                const item = card(i);
                await item.locator(".added").waitFor();
                assert.equal((await item.locator(".added").textContent()).trim(), "已选中");
                await gallery.locator("#favorites").click();
                await gallery.locator("input[type=search]").fill("not-a-match");
                await gallery.locator("#locate").click();
                assert.equal(await gallery.locator("input[type=search]").inputValue(), "");
                assert.equal(await gallery.locator("#favorites").getAttribute("aria-pressed"), "false");
                assert.equal(await gallery.locator(".current .folder").getAttribute("title"),
                    kinds[i] + "/" + paths[i].split("/")[0] + "/");
                await item.locator(".added").waitFor();
                if (i === 0) await screenshot("locate");
                await item.click();
                assert.equal(await item.locator(".primary").textContent(), "使用");
                await page.keyboard.press("Escape");
                await item.locator(".confirm").waitFor({ state: "hidden" });
                await escape();
                assert.equal(await current(i), paths[i]);
            }
        });

        step("edit alias updates the matching panel and hover retains the actual model path", async () => {
            await open(0);
            await card(0).locator("[data-action=edit]").click();
            await modal.locator("[name=alias]").fill("海港 · 完整模型");
            await modal.locator("#save").click();
            await modal.waitFor({ state: "detached" });
            await escape();
            await panel(0).getByText("海港 · 完整模型", { exact: true }).waitFor();
            assert.equal(await panel(1).locator("strong").textContent(), "Scene");
            assert.equal(await current(0), shared);
            for (const i of [0, 1, 2]) {
                await panel(i).locator(".selection").hover();
                await preview.locator(".path").waitFor();
                assert.equal(await preview.locator(".path").textContent(), paths[i].replace(".safetensors", ""));
                assert.ok(await preview.locator(".words").isHidden());
                assert.match(await preview.locator(".meta span").textContent(), /\d+ B$/);
                await preview.locator("img").evaluate(img => img.decode());
                await frame();
                const controls = await panel(i).locator("section").boundingBox();
                assert.ok((await preview.boundingBox()).x >= controls.x + controls.width);
                if (i === 0) await screenshot("hover", { x: 110, y: 52, width: 860, height: 657 });
                await page.mouse.move(990, 663);
                await preview.waitFor({ state: "detached" });
            }
            await panel(0).locator("[data-action=copy]").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "Scene");
        });

        step("import from another picker refreshes a saved alias only on the matching category", async () => {
            const backup = await get("funcode/models/backup");
            const model = backup.models.find(m => m.path.toLowerCase() === "checkpoints/" + shared.toLowerCase());
            assert.equal(model.fields.alias, "海港 · 完整模型");
            await clearAlias();
            await open(2);
            await gallery.locator("[data-action=refresh]").click();
            await panel(0).getByText("Scene", { exact: true }).waitFor({ state: "attached" });
            await gallery.locator("#settings").click();
            await modal.locator("#backup-file").setInputFiles({
                name: "alias.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
            });
            await modal.locator("#import-apply").click();
            await modal.getByText(/已导入 1 条/).waitFor();
            await page.keyboard.press("Escape");
            await modal.waitFor({ state: "detached" });
            await escape();
            await panel(0).getByText("海港 · 完整模型", { exact: true }).waitFor();
            assert.equal(await panel(1).locator("strong").textContent(), "Scene");
            assert.equal(await current(0), shared);
        });

        step("wheel zoom and middle drag start on the picker without changing its value", async () => {
            const target = panel(1).locator(".selection");
            await target.hover();
            const before = await page.evaluate(() => editor.canvas.ds.scale);
            await page.mouse.wheel(0, -100);
            await page.waitForFunction(s => editor.canvas.ds.scale > s, before);
            const [scale, speed] = await page.evaluate(() => [editor.canvas.ds.scale, editor.canvas.zoom_speed]);
            assert.ok(Math.abs(scale - before * speed) < 1e-5);
            await page.mouse.wheel(0, 100);
            await page.waitForFunction(s => Math.abs(editor.canvas.ds.scale - s) < 1e-5, before);
            await frame();
            const snapshot = () => page.evaluate(() => [[...editor.canvas.ds.offset], [...picker(1).pos]]);
            const [offset, pos] = await snapshot();
            const rect = await target.boundingBox();
            await target.hover();
            await page.mouse.down({ button: "middle" });
            await page.mouse.move(rect.x + rect.width / 2 + 46, rect.y + rect.height / 2 + 35, { steps: 6 });
            await page.mouse.up({ button: "middle" });
            await frame();
            const [after, moved] = await snapshot();
            assert.deepEqual(moved, pos);
            assert.deepEqual(after.map((v, i) => Math.round(v - offset[i])), [46, 35]);
            assert.equal(await current(1), shared);
            assert.equal(await gallery.count(), 0);
        });

        step("save, API graph, reload and clone preserve real filenames and weight precision", async () => {
            await page.evaluate(() => { picker(1).widgets[1].value = "fp8_e4m3fn"; });
            const { workflow, output } = await prompt();
            for (const [i, type] of types.entries()) {
                const node = workflow.nodes.find(n => n.type === type);
                assert.deepEqual(node.widgets_values, i === 1 ? [shared, "fp8_e4m3fn"] : [paths[i]]);
                if (node.widgets_values_named) assert.equal(node.widgets_values_named[fields[i]], paths[i]);
                assert.equal(output[node.id].inputs[fields[i]], paths[i]);
                assert.ok(!JSON.stringify(node).includes("海港"));
                if (i === 1) assert.equal(output[node.id].inputs.weight_dtype, "fp8_e4m3fn");
            }
            await load(workflow, 1);
            await panel(0).getByText("海港 · 完整模型", { exact: true }).waitFor();
            for (const i of [0, 1, 2]) assert.equal(await current(i), paths[i]);
            assert.equal(await page.evaluate(() => picker(1).widgets[1].value), "fp8_e4m3fn");
            const cloneValues = await page.evaluate(path => {
                const twin = picker(0).clone();
                twin.pos = [825, 200];
                editor.graph.add(twin);
                const original = twin.widgets[0].value;
                twin.widgets[0].value = path;
                const values = [original, twin.widgets[0].value, picker(0).widgets[0].value];
                editor.graph.remove(twin);
                return values;
            }, models[0]);
            assert.deepEqual(cloneValues, [shared, models[0], shared]);
        });

        step("locate reaches an offscreen model in a nested virtual folder", async () => {
            const far = "示例/批次/Z-150.pt";
            await open(1);
            await gallery.locator("#scope").selectOption("all");
            await gallery.locator("input[type=search]").fill("Z-150.pt");
            await choose(1, far);
            await open(1);
            await gallery.locator('.folder[title="diffusion_models/"]').click();
            await card(1).waitFor();
            assert.equal(await card(1, far).count(), 0);
            await gallery.locator("#locate").click();
            await card(1, far).locator(".added").waitFor();
            assert.equal(await gallery.locator(".current .folder").getAttribute("title"), "diffusion_models/示例/批次/");
            assert.ok(await card(1, far).evaluate(item => {
                const view = item.closest("#viewport");
                const box = item.getBoundingClientRect(), rect = view.getBoundingClientRect();
                return view.scrollTop > 1000 && box.top >= rect.top - 1 && box.bottom <= rect.bottom + 1;
            }));
            await screenshot("locate-many");
            await escape();
        });

        step("embedding suffix collision and tokenizer warnings survive selection without rewriting paths", async () => {
            const alternate = "示例/Harbor.v1.pt";
            await open(2);
            await gallery.locator('.folder[title="embeddings/"]').click();
            await card(2, alternate).waitFor();
            assert.equal(await card(2, models[2]).locator(".filename").textContent(), "Harbor.v1");
            assert.equal(await card(2, alternate).locator(".filename").textContent(), "Harbor.v1.pt");
            await card(2, alternate).locator("[data-action=copy]").click();
            await choose(2, alternate);
            await panel(2).getByText("Harbor.v1.pt", { exact: true }).waitFor();
            await panel(2).locator("[data-action=copy]").click();
            assert.deepEqual(await page.evaluate(() => copies.slice(-2)), Array(2).fill("embedding:" + alternate));
            await open(2);
            await choose(2, "示例/With space.safetensors");
            await panel(2).getByText(/CLIP 可能截断/).waitFor();
            assert.equal(await current(2), "示例/With space.safetensors");
        });

        step("reopen with a missing model, replace via the gallery and remove a node during selection", async () => {
            const { workflow } = await prompt();
            const node = workflow.nodes.find(n => n.type === types[1]);
            // Also cover older workflow files with only positional values.
            delete node.widgets_values_named;
            node.widgets_values[0] = "other\\gone.pt";
            await load(workflow, 1);
            await panel(1).getByText("文件缺失，请重新选择").waitFor();
            assert.equal(await current(1), "other/gone.pt");
            await open(1);
            await gallery.locator('.folder[title="diffusion_models/"]').click();
            assert.ok(await gallery.locator("#locate").isHidden());
            await choose(1, models[1]);
            assert.equal(await current(1), models[1]);
            assert.ok(await panel(1).locator("small").isHidden());
            await open(1);
            await card(1, models[1]).locator(".added").waitFor();
            await page.evaluate(() => editor.graph.remove(picker(1)));
            await closed();
            assert.equal(await current(0), shared);
        });

        step("open both examples, select supplied files, queue previews and sample with both models", async () => {
            async function pickExample(i) {
                assert.equal(await current(i), "");
                await open(i);
                await gallery.locator('.folder[title="' + kinds[i] + '/"]').click();
                await choose(i, models[i]);
                assert.equal(await current(i), models[i]);
            }
            await load(checkpointExample);
            await pickExample(0);
            await pickExample(2);
            await frame();
            await screenshot("checkpoint");
            const { output } = await prompt();
            assert.deepEqual(output[3].inputs.string_b, ["2", 0]);
            assert.deepEqual(output[4].inputs.text, ["3", 0]);
            assert.deepEqual(output[7].inputs.model, ["1", 0]);
            output[6].inputs.width = output[6].inputs.height = 64;
            output[7].inputs.steps = 1;
            async function verifyPreview(graph) {
                const result = await queue(graph);
                const expected = output[3].inputs.string_a + " embedding:示例/Harbor.v1";
                assert.deepEqual(result[10].text, [expected]);
                const [image] = result[9].images;
                assert.equal(image.type, "temp");
                const response = await fetch(url + "/api/view?" + new URLSearchParams(image));
                assert.ok(response.ok);
                const png = Buffer.from(await response.arrayBuffer());
                assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64, 64]);
            }
            await verifyPreview(output);
            await load(diffusionExample);
            await pickExample(1);
            await frame();
            await screenshot("diffusion");
            const diffusion = (await prompt()).output;
            assert.deepEqual(diffusion[2].inputs.model, ["1", 0]);
            assert.equal(diffusion[1].inputs.weight_dtype, "default");
            const texts = await queue(diffusion);
            assert.ok(texts[3] && texts[4]);
            output[11] = diffusion[1];
            output[12] = diffusion[2];
            output[12].inputs.model = ["11", 0];
            output[7].inputs.model = ["12", 0];
            await verifyPreview(output);
        });

        for (const [name, run] of steps) {
            let passed = false;
            await t.test(name, async () => {
                try {
                    await run();
                    assert.deepEqual(errors, []);
                    passed = true;
                } finally {
                    if (!passed) await screenshot("failure");
                }
            });
            if (!passed) break;
        }
    });
}
