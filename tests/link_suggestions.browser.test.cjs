// Only use a disposable test instance. This clears the browser graph without queueing any jobs.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const url = process.env.FUNCODE_TEST_COMFY_URL;

// Source, output type, downstream node, first compatible socket.
const cases = [
    ["CreateVideo", "VIDEO", "PreviewVideoFunCodeNode", "video"],
    ["CreateVideo", "VIDEO", "VideoCompareFunCodeNode", "video_a"],
    ["LoadImage", "IMAGE", "CanvasDataFunCodeNode", "bg_image"],
    ["LoadImage", "IMAGE", "AnyLLMFunCodeNode", "image"],
    ["LoadImage", "IMAGE", "SmartTilePlannerFunCodeNode", "image"],
    ["LoadImage", "IMAGE", "AutoImageRegistration", "image_reference"],
    ["LoadImage", "IMAGE", "H3ImageReferenceConditioningFunCodeNode", "image_reference"],
    ["CanvasDataFunCodeNode", "CANVAS_DATA", "CanvasEditorFunCodeNode", "canvas_data"],
    ["PrimitiveString", "STRING", "PromptGroupsFunCodeNode", "group_1_text"],
    ["PrimitiveString", "STRING", "TextCompareFunCodeNode", "text_a"],
    ["CheckpointLoaderSimple", "CLIP", "H3ImageReferenceConditioningFunCodeNode", "clip"],
    ["CheckpointLoaderSimple", "VAE", "H3ImageReferenceConditioningFunCodeNode", "vae"],
    ["CreateVideo", "VIDEO", "MemoryCleanupFunCodeNode", "data"],
    ["EmptyImage", "IMAGE", "MemoryCleanupFunCodeNode", "data"],
    ["CheckpointLoaderSimple", "MODEL", "MemoryCleanupFunCodeNode", "data"],
    ["CheckpointLoaderSimple", "MODEL", "LoraStackModelOnlyFunCodeNode", "model"],
    ["EmptyLatentImage", "LATENT", "MemoryCleanupFunCodeNode", "data"],
];

for (const vue of [false, true]) {
    test("Drag from output · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1500, height: 1040 } });
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        page.setDefaultTimeout(8000);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: {
                ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.NodeSuggestions.number": 5,
                "Comfy.LinkRelease.Action": "context menu", "Comfy.LinkRelease.ActionShift": "search box",
                "Comfy.NodeSearchBoxImpl": "default", "Comfy.Locale": "en",
            } });
        });
        if (vue) {
            // Reproduce the 64-item search cutoff with only this package installed.
            await page.route(/\/api\/object_info(?:\?.*)?$/, async route => {
                const defs = await (await route.fetch()).json();
                for (let i = 0; i < 85; i++) {
                    const name = "V" + i;
                    defs[name] = { ...defs.SaveVideo, name, display_name: name, category: "Test/Video" };
                }
                await route.fulfill({ json: defs });
            });
        }
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.PreviewVideoFunCodeNode,
            null, { timeout: 45000 });
        await page.keyboard.press("Escape");
        if (vue) assert.ok(await page.evaluate(() => !!LiteGraph.registered_node_types.V84));

        const drag = async (source, type, shift = false) => {
            // The closing search overlay can still intercept the next mouse down.
            await page.waitForFunction(() => !document.querySelector('#results-list, [data-testid="dialog-overlay"]'));
            const [x, y] = await page.evaluate(async ([source, type]) => {
                const app = window.comfyAPI.app.app;
                app.graph.clear();
                app.canvas.ds.scale = 1;
                app.canvas.ds.offset = [0, 0];
                const node = LiteGraph.createNode(source);
                node.pos = [245, 195];
                app.graph.add(node);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const slot = node.outputs.findIndex(o => o.type === type);
                if (slot < 0) throw new Error("Missing output " + type);
                const position = node.getConnectionPos(false, slot);
                const point = app.canvas.ds.convertOffsetToCanvas(position);
                const rect = app.canvas.canvas.getBoundingClientRect();
                return [point[0] + rect.left, point[1] + rect.top];
            }, [source, type]);
            if (shift) await page.keyboard.down("Shift");
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 210, y + 150, { steps: 10 });
            await page.mouse.up();
            if (shift) await page.keyboard.up("Shift");
        };

        const assertLink = async ([source, type, target, name]) => {
            await page.waitForFunction(target => window.comfyAPI.app.app.graph._nodes.some(node =>
                node.comfyClass === target && node.inputs.some(i => i.link != null)), target);
            const links = await page.evaluate(target => {
                const graph = window.comfyAPI.app.app.graph;
                const node = graph._nodes.find(n => n.comfyClass === target);
                return node.inputs.flatMap((slot, index) => {
                    const link = node.getInputLink(index);
                    if (!link) return [];
                    const from = graph.getNodeById(link.origin_id);
                    // Independent MatchType inputs remain open to rewiring.
                    const resolved = node.comfyClass === "MemoryCleanupFunCodeNode" ? node.outputs[0].type : slot.type;
                    return [[from.comfyClass, from.outputs[link.origin_slot].type, slot.name, resolved]];
                });
            }, target);
            assert.deepEqual(links, [[source, type, name, type]]);
        };

        for (const entry of cases) {
            const [source, type, target, name] = entry;
            const label = type + " → " + target + "." + name;
            await t.test("menu · " + label, async () => {
                await drag(source, type);
                const menu = page.locator(".litecontextmenu");
                await menu.waitFor();
                const option = menu.locator('[data-value="' + target + '"]');
                assert.equal(await option.count(), 1);
                await option.click();
                await assertLink(entry);
            });

            await t.test("empty search · " + label, async () => {
                const title = await page.evaluate(id => LiteGraph.registered_node_types[id].nodeData.display_name, target);
                await drag(source, type, true);
                const list = page.locator("#results-list");
                const option = list.locator('[role="option"]').filter({ has: page.getByText(title, { exact: true }) });
                await option.waitFor();
                const rank = Number(await option.getAttribute("aria-posinset"));
                assert.ok(rank >= 1 && rank <= 8, title + " at position " + rank);
                if (type === "VIDEO") {
                    assert.match(await list.locator('[role="option"]').first().innerText(), /^Save Video/);
                }
                await option.click();
                await assertLink(entry);
            });
        }

        await t.test("the default search box still connects an optional VIDEO input", async () => {
            await drag("CreateVideo", "VIDEO", true);
            await page.locator('input[role=combobox][aria-controls="results-list"]').fill("Preview Video FunCode");
            await page.locator("#results-list").getByText("Preview Video FunCode", { exact: true }).first().waitFor();
            await page.keyboard.press("Enter");
            await assertLink(cases[0]);
        });

        await t.test("typing Save Video keeps the built-in choice and connection", async () => {
            await drag("CreateVideo", "VIDEO", true);
            await page.locator('input[role=combobox][aria-controls="results-list"]').fill("Save Video");
            await page.locator('#results-list [role=option]').first().getByText("Save Video", { exact: true }).waitFor();
            await page.keyboard.press("Enter");
            await assertLink(["CreateVideo", "VIDEO", "SaveVideo", "video"]);
        });

        await t.test("global refresh, lower limit and a late definition keep each suggestion once", async () => {
            const checkTables = () => page.evaluate(entries => entries.map(([, type, target]) => {
                const defaults = LiteGraph.slot_types_default_out[type] ?? [];
                const index = LiteGraph.registered_slot_in_types[type.toLowerCase()]?.nodes ?? [];
                return [defaults.filter(n => (n.node ?? n) === target).length, index.filter(n => n === target).length];
            }), cases);
            const expected = cases.map(() => [1, 1]);
            await page.evaluate(() => window.comfyAPI.app.app.ui.settings.setSettingValue("Comfy.NodeSuggestions.number", 2));
            assert.deepEqual(await checkTables(), expected);
            await page.evaluate(() => window.comfyAPI.app.app.refreshComboInNodes());
            assert.deepEqual(await checkTables(), expected);
            await drag("CreateVideo", "VIDEO", true);
            await page.locator("#results-list").getByText("Preview Video FunCode", { exact: true }).click();
            await assertLink(cases[0]);
            await page.evaluate(async () => {
                const app = window.comfyAPI.app.app;
                const def = (await (await fetch("/api/object_info/PreviewImage")).json()).PreviewImage;
                await app.registerNodeDef("PreviewImage", def);
                await new Promise(resolve => requestAnimationFrame(resolve));
            });
            assert.deepEqual(await checkTables(), expected);
        });

        const setSearch = mode => page.evaluate(mode =>
            window.comfyAPI.app.app.ui.settings.setSettingValue("Comfy.NodeSearchBoxImpl", mode), mode);
        await t.test("v1 search connects Preview Video", async () => {
            await setSearch("v1 (legacy)");
            await drag("CreateVideo", "VIDEO", true);
            await page.locator(".option-display-name").getByText("Preview Video FunCode", { exact: true }).click();
            await assertLink(cases[0]);
        });

        await t.test("LiteGraph search filters by input, connects and clears the pending wire on cancel", async () => {
            const original = await page.evaluateHandle(() => window.comfyAPI.app.app.canvas.showSearchBox);
            await setSearch("litegraph (legacy)");
            const box = page.locator(".litesearchbox");
            for (const entry of [cases[0], cases[1], cases[7], ["CreateVideo", "VIDEO", "SaveVideo", "video"]]) {
                const [source, type, id] = entry;
                await drag(source, type, true);
                assert.equal(await box.locator(".slot_in_type_filter").inputValue(), type.toLowerCase());
                await box.locator('[data-type="' + id + '"]').click();
                await assertLink(entry);
                assert.equal(await page.evaluate(() => window.comfyAPI.app.app.canvas.linkConnector.renderLinks.length), 0);
            }
            await drag("CreateVideo", "VIDEO", true);
            await box.locator("input").focus();
            await page.keyboard.press("Escape");
            await box.waitFor({ state: "hidden" });
            assert.deepEqual(await page.evaluate(() => {
                const app = window.comfyAPI.app.app;
                return [app.graph._nodes.length, app.canvas.linkConnector.renderLinks.length];
            }), [1, 0]);
            await setSearch("default");
            assert.ok(await page.evaluate(fn => window.comfyAPI.app.app.canvas.showSearchBox === fn, original));
            await original.dispose();
        });
        assert.deepEqual(errors, []);
    });
}
