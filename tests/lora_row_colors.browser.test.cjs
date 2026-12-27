// Run against a disposable CPU server with the current lora_stack_fixture.py installed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { palettes } = require("../js/node_colors/palette.js");
const url = process.env.FUNCODE_TEST_LORA_URL;
const type = "LoraStackModelOnlyFunCodeNode";
const paths = ["A/Blue", "B/Blue", "B/Clip", "A/子目录/晚霞 v1.1"].map(p => p + ".safetensors");

// Measure the browser's resolved theme and gamut mapping, including custom colors at RGB extremes.
async function checkContrast(row) {
    const colors = palettes.flatMap(p => p.colors).concat(
        "#000000", "#FFFFFF", "#FF0000", "#FFFF00", "#00FF00", "#00FFFF", "#0000FF", "#FF00FF");
    const worst = await row.evaluate((row, colors) => {
        const ctx = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
        function luminance(color) {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(v => v / 255)
                .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            return .2126 * r + .7152 * g + .0722 * b;
        }
        const probe = row.cloneNode(true);
        row.getRootNode().append(probe);
        let worst = { ratio: Infinity };
        for (const state of ["normal", "off", "missing", "muted"]) {
            probe.className = "row colored " + state;
            const text = probe.querySelector(state === "muted" ? ".zero" : ".name span");
            for (const hex of colors) {
                probe.style.setProperty("--row-color", hex);
                const a = luminance(getComputedStyle(probe).backgroundColor);
                const b = luminance(getComputedStyle(text).color);
                const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
                if (ratio < worst.ratio) worst = { ratio, state, hex };
            }
        }
        probe.remove();
        return worst;
    }, colors);
    assert.ok(worst.ratio >= 4.5, JSON.stringify(worst));
}

async function queue({ output, workflow }) {
    const response = await fetch(url + "/api/prompt", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: output, extra_data: { extra_pnginfo: { workflow } } }),
    });
    const data = await response.json();
    assert.ok(data.prompt_id, JSON.stringify(data));
    for (let n = 0; n < 100; n++) {
        const result = await (await fetch(url + "/api/history/" + data.prompt_id)).json();
        const job = result[data.prompt_id];
        if (job) {
            assert.equal(job.status.status_str, "success", JSON.stringify(job.status));
            const cached = job.status.messages.find(([event]) => event === "execution_cached");
            return { cached: cached?.[1].nodes, result: job.outputs[3] };
        }
        await delay(100);
    }
    assert.fail("No result for " + data.prompt_id);
}

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("LoRA row colors · " + mode, { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1450, height: 930 } });
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": "light" } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && window.LiteGraph?.registered_node_types?.[type],
            type, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(({ type, paths }) => {
            if (!LiteGraph.registered_node_types.FunCodeTinyResult) throw Error("Missing test fixture");
            window.editor = window.comfyAPI.app.app;
            editor.graph.clear();
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [0, 0];
            const add = (type, id, pos) => {
                const n = LiteGraph.createNode(type);
                n.id = id;
                n.pos = pos;
                editor.graph.add(n);
                return n;
            };
            const source = add("FunCodeTinySource", 1, [90, 160]);
            const stack = add(type, 2, [360, 220]);
            const sink = add("FunCodeTinyResult", 3, [1060, 210]);
            source.connect(0, stack, 0);
            for (let i = 0; i < 3; i++) stack.connect(i, sink, i);
            const panel = stack.widgets[0].stackPanel;
            panel.value = { rows: paths.map(path => ({ path })) };
            panel.commit();
            const group = new LiteGraph.LGraphGroup("Group");
            group.pos = [100, 600];
            editor.graph.add(group);
            editor.canvas.selectItems([stack, source, group]);
            window.stack = () => editor.graph.getNodeById(2);
            window.tracker = editor.extensionManager.workflow.activeWorkflow.changeTracker;
            tracker.captureCanvasState();
        }, { type, paths });
        const host = page.locator(".funcode-lora-stack").first();
        const rows = host.locator(".row");
        const panel = page.locator(".fc-colors");
        const button = i => rows.nth(i).locator("[data-action=color]");
        const swatches = panel.locator(".fc-presets button");
        const escape = async () => {
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "detached" });
        };
        const colors = () => page.evaluate(() => stack().serialize().properties.funcode_lora_colors ?? {});
        const rendered = () => rows.evaluateAll(els => els.map(el => el.style.getPropertyValue("--row-color")));
        const snapshot = () => page.evaluate(() => {
            const { nodes, groups } = editor.graph.serialize();
            return [...nodes, ...groups].map(item => [item.color, item.bgcolor]);
        });
        const prompt = () => page.evaluate(async () => {
            const { output, workflow } = await editor.graphToPrompt();
            return { output, workflow };
        });
        await rows.nth(3).waitFor();
        const initial = await prompt(), base = await snapshot();
        const before = await queue(initial);
        assert.deepEqual(before.result.weights, [[10, 10], [10, 10]]);
        assert.ok(before.result.words[0] && before.result.tags[0]);
        await rows.first().hover();
        await page.locator(".funcode-lora-preview").waitFor();
        await button(0).click();
        assert.equal(await page.locator(".funcode-lora-preview").count(), 0);
        assert.equal(await button(0).getAttribute("aria-expanded"), "true");
        await button(0).click();
        assert.equal(await panel.count(), 0);
        await button(0).click();
        await panel.locator(".fc-tabs button").nth(1).click();
        const blue = await swatches.nth(25).getAttribute("data-hex");
        const history = await page.evaluate(() => tracker.undoQueue.length);
        await swatches.nth(25).hover();
        assert.deepEqual(await rendered(), [blue, "", "", ""]);
        assert.deepEqual(await colors(), {});
        assert.deepEqual(await snapshot(), base);
        await panel.locator("header").hover();
        assert.deepEqual(await rendered(), ["", "", "", ""]);
        await swatches.nth(25).hover();
        await escape();
        assert.deepEqual(await rendered(), ["", "", "", ""]);
        assert.equal(await page.evaluate(() => tracker.undoQueue.length), history);
        await button(0).click();
        await swatches.nth(25).click();
        await escape();
        assert.deepEqual(await colors(), { [paths[0]]: blue });
        assert.equal(await page.evaluate(() => tracker.undoQueue.length), history + 1);
        await page.keyboard.press("Control+z");
        await page.waitForFunction(() => window.stack()?.widgets[0].stackPanel?.colors.size === 0);
        await page.keyboard.press("Control+y");
        await page.waitForFunction(() => window.stack()?.widgets[0].stackPanel?.colors.size === 1);
        assert.deepEqual(await rendered(), [blue, "", "", ""]);

        await button(1).click();
        await panel.locator(".fc-recent button").first().click();
        await button(2).click();
        const purple = await swatches.nth(26).getAttribute("data-hex");
        await swatches.nth(26).click();
        await button(3).click();
        await panel.locator(".fc-hex").fill("#f08728");
        await panel.locator(".fc-apply").click();
        await swatches.first().hover();
        await page.mouse.click(1300, 790);
        await panel.waitFor({ state: "detached" });
        const all = [blue, blue, purple, "#F08728"];
        const saved = Object.fromEntries(paths.map((p, i) => [p, all[i]]));
        assert.deepEqual(await colors(), saved);
        assert.deepEqual(await rendered(), all);
        assert.deepEqual(await snapshot(), base);
        const colored = await prompt();
        assert.deepEqual(colored.output, initial.output);
        const after = await queue(colored);
        assert.ok(after.cached.includes("2"), JSON.stringify(after.cached));
        assert.deepEqual(after.result, before.result);

        // Only the history entry is removed, even if it is the current color and also a favorite.
        await button(3).click();
        const recent = panel.locator(".fc-recent button");
        const recentColors = () => recent.evaluateAll(buttons => buttons.map(b => b.dataset.hex));
        await panel.locator(".fc-star").click();
        await panel.locator(".fc-name").fill("细节");
        await panel.locator(".fc-save").click();
        await recent.first().click({ button: "right" });
        // Wait for the replacement swatch to move under the stationary pointer.
        const painted = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        await painted();
        assert.deepEqual(await recentColors(), [purple, blue]);
        assert.deepEqual(await rendered(), all);
        assert.equal(await panel.locator(".fc-hex").inputValue(), "#F08728");
        await recent.first().hover();
        assert.equal((await rendered())[3], purple);
        await recent.first().click({ button: "right" });
        await painted();
        assert.deepEqual(await rendered(), all);
        await panel.locator(".fc-hex").fill("#abcdef");
        await panel.locator(".fc-clear-recent").click();
        assert.deepEqual(await recentColors(), []);
        assert.equal((await rendered())[3], "#ABCDEF");
        assert.deepEqual(await colors(), saved);
        await escape();
        assert.deepEqual(await rendered(), all);
        await button(3).click();
        assert.deepEqual(await recentColors(), []);
        await panel.locator(".fc-favorites button").click();
        assert.deepEqual(await recentColors(), ["#F08728"]);
        assert.deepEqual(await colors(), saved);
        await escape();

        await rows.nth(2).locator("[data-action=drag]").press("ArrowUp");
        await rows.nth(2).locator("input[type=checkbox]").click();
        await rows.nth(2).locator("[data-action=minus]").click();
        await rows.first().locator("input[type=checkbox]").click({ modifiers: ["Alt"] });
        assert.deepEqual(await rendered(), [blue, purple, blue, "#F08728"]);
        assert.deepEqual(await colors(), saved);
        await host.locator(".solo").click();
        const backgrounds = new Set();
        for (const theme of ["light", "dark"]) {
            await page.evaluate(p => editor.extensionManager.setting.set("Comfy.ColorPalette", p), theme);
            await host.locator("header").hover();
            const fills = await rows.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
            assert.equal(fills[0], fills[2]);
            assert.equal(new Set(fills).size, 3);
            backgrounds.add(fills[0]);
            await checkContrast(rows.first());
            if (process.env.FUNCODE_SCREENSHOTS) {
                const dir = process.env.FUNCODE_SCREENSHOTS;
                await host.screenshot({ path: dir + "/" + mode + "-rows-" + theme + ".png" });
                await button(1).click();
                await panel.locator("header").hover();
                const box = await host.boundingBox(), pop = await panel.boundingBox();
                const x = Math.min(box.x, pop.x), y = Math.min(box.y - 140, pop.y);
                await page.screenshot({ path: dir + "/" + mode + "-color-panel-" + theme + ".png",
                    clip: { x: x - 20, y: y - 15, width: Math.max(box.x + box.width, pop.x + pop.width) - x + 40,
                        height: Math.max(box.y + box.height, pop.y + pop.height) - y + 30 } });
                const row = await rows.nth(1).boundingBox();
                assert.ok(pop.x >= row.x + row.width || pop.x + pop.width <= row.x ||
                    pop.y >= row.y + row.height || pop.y + pop.height <= row.y, JSON.stringify({ pop, row }));
                await escape();
            }
        }
        assert.equal(backgrounds.size, 2);
        await page.setViewportSize({ width: 740, height: 580 });
        await page.evaluate(() => {
            editor.canvas.ds.offset = [40 - stack().pos[0], 100 - stack().pos[1]];
            editor.canvas.setDirty(true, true);
        });
        await button(2).click();
        await panel.locator(".fc-reset").scrollIntoViewIfNeeded();
        const narrow = await panel.boundingBox(), target = await rows.nth(2).boundingBox();
        assert.ok(narrow.x >= 0 && narrow.y >= 0 && narrow.x + narrow.width <= 740 &&
            narrow.y + narrow.height <= 580, JSON.stringify(narrow));
        assert.ok(narrow.y >= target.y + target.height || narrow.y + narrow.height <= target.y,
            JSON.stringify({ narrow, target }));
        await panel.locator(".fc-hex").fill("#eee");
        await rows.nth(2).hover();
        await page.mouse.wheel(0, -100);
        await panel.waitFor({ state: "detached" });
        assert.deepEqual(await rendered(), [blue, purple, blue, "#F08728"]);
        await page.mouse.wheel(0, 100);
        await page.setViewportSize({ width: 1450, height: 930 });
        await page.evaluate(() => { editor.canvas.ds.offset = [0, 0]; });
        await page.evaluate(async () => editor.loadGraphData(structuredClone(editor.graph.serialize())));
        await rows.nth(3).waitFor();
        assert.deepEqual(await colors(), saved);
        assert.deepEqual(await rendered(), [blue, purple, blue, "#F08728"]);
        const clone = await page.evaluate(() => {
            window.copy = stack().clone();
            copy.pos = [300, 615];
            editor.graph.add(copy);
            return copy.serialize().properties.funcode_lora_colors;
        });
        assert.deepEqual(clone, saved);
        await page.locator(".funcode-lora-stack").last().locator("[data-action=color]").first().click();
        await panel.locator(".fc-reset").click();
        await escape();
        assert.deepEqual(await colors(), saved);
        const copyColors = await page.evaluate(() => copy.serialize().properties.funcode_lora_colors);
        assert.equal(copyColors[paths[0]], undefined);
        assert.equal(copyColors[paths[1]], blue);
        await page.evaluate(() => editor.graph.remove(copy));
        await rows.first().locator("[data-action=remove]").click();
        assert.equal((await colors())[paths[0]], undefined);
        await button(0).click();
        await swatches.first().hover();
        await page.evaluate(async paths => {
            const workflow = structuredClone(editor.graph.serialize());
            workflow.nodes.find(n => n.id === 2).properties.funcode_lora_colors = {
                [paths[1]]: "url(bad)", [paths[2].replace("/", "\\")]: "#abc", [paths[0]]: "#555555",
            };
            await editor.loadGraphData(workflow);
        }, paths);
        await panel.waitFor({ state: "detached" });
        assert.deepEqual(await colors(), { [paths[2]]: "#AABBCC" });
        assert.deepEqual(await rendered(), ["#AABBCC", "", ""]);
        assert.deepEqual(errors, []);
    });
}
