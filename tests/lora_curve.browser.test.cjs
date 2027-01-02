// Only run on a disposable --base-directory with FunCode_Lora_Test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const url = process.env.FUNCODE_TEST_LORA_URL;
const type = "LoraStackModelOnlyFunCodeNode";
const paths = ["A/Blue", "B/Blue", "B/Clip"].map(p => p + ".safetensors");

async function execute(output) {
    const response = await fetch(url + "/api/prompt", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: output }) });
    const data = await response.json();
    assert.ok(data.prompt_id, JSON.stringify(data));
    return waitForJob(data.prompt_id);
}

async function waitForJob(id) {
    for (let i = 0; i < 200; i++) {
        const job = (await (await fetch(url + "/api/history/" + id)).json())[id];
        if (job) {
            assert.equal(job.status.status_str, "success", JSON.stringify(job.status));
            return { result: job.outputs[3], rows: job.outputs[2], outputs: job.outputs, cached: job.status.messages.find(([event]) =>
                event === "execution_cached")?.[1].nodes };
        }
        await delay(100);
    }
    assert.fail("Queue timeout");
}

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("LoRA strength curves · " + mode, { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", e => { errors.push(e.message); console.log("Page error", e.message); });
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": vue ? "dark" : "light" } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && window.LiteGraph?.registered_node_types?.[type],
            type, { timeout: 60000 });
        await page.keyboard.press("Escape");
        await page.evaluate(({ paths, type }) => {
            if (!LiteGraph.registered_node_types.FunCodeTinyResult) throw Error("Missing isolated fixture");
            window.editor = window.comfyAPI.app.app;
            editor.graph.clear();
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [0, 0];
            function add(type, id, x) {
                const node = LiteGraph.createNode(type);
                node.id = id;
                node.pos = [x, 200];
                editor.graph.add(node);
                return node;
            }
            const source = add("FunCodeTinySource", 1, 30);
            const stack = add(type, 2, 370);
            const sink = add("FunCodeTinyResult", 3, 1000);
            source.connect(0, stack, 0);
            for (let i = 0; i < 3; i++) stack.connect(i, sink, i);
            const panel = stack.widgets[0].stackPanel;
            panel.value = { rows: paths.map((path, i) => ({ path, enabled: i !== 1, weight: [.8, 1, 0][i] })) };
            panel.restoreColors({ [paths[0]]: "#036699", [paths[1]]: "#036699" });
            panel.commit();
            window.stack = () => editor.graph.getNodeById(2);
            window.panel = () => window.stack().widgets[0].stackPanel;
            window.tracker = editor.extensionManager.workflow.activeWorkflow.changeTracker;
            tracker.captureCanvasState();
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async text => { window.clip = text; }, readText: async () => window.clip,
            } });
        }, { paths, type });
        const host = page.locator(".funcode-lora-stack").first(), rows = host.locator(".row");
        const edit = i => rows.nth(i).locator("[data-action=curve]").click();
        const dialog = page.locator("dialog.curve");
        const field = id => dialog.locator("#" + id);
        const click = id => field(id).click();
        const apply = () => click("apply");
        const read = () => page.evaluate(async () => {
            const { workflow, output } = await editor.graphToPrompt();
            const saved = workflow.nodes.find(n => n.id === 2);
            return { config: JSON.parse(output[2].inputs.stack_config), output, workflow,
                saved: JSON.parse(saved.widgets_values[0]), colors: saved.properties.funcode_lora_colors };
        });
        const shot = async (name, locator = dialog) => {
            if (process.env.FUNCODE_SCREENSHOTS) await locator.screenshot({
                path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-curve-" + name + ".png" });
        };
        const escape = () => page.keyboard.press("Escape");
        await rows.first().waitFor();
        const old = await read();
        const history = await page.evaluate(() => tracker.undoQueue.length);
        await edit(0);
        assert.equal(await field("enable").isChecked(), false);
        assert.doesNotMatch(await field("sampling-note").textContent(), /保存工作流/);
        await click("enable");
        assert.equal(await field("strength").inputValue(), "0.8");
        const checkWeight = async (id, start) => {
            const input = field(id), controls = input.locator("..");
            await input.dblclick();
            assert.equal(Number(await input.inputValue()), start);
            await controls.locator("[data-action=minus]").click({ modifiers: ["Control"] });
            assert.equal(Number(await input.inputValue()), +(start - .05).toFixed(2));
            await controls.locator("[data-action=plus]").click({ modifiers: ["Shift"] });
            assert.equal(Number(await input.inputValue()), start);
            await input.hover();
            await page.mouse.wheel(0, -120);
            await page.waitForFunction(({ id, expected }) => document.querySelector(".funcode-model-modal")
                .shadowRoot.getElementById(id).valueAsNumber === expected, { id, expected: +(start + .01).toFixed(2) });
            await input.press("ArrowDown");
            assert.equal(Number(await input.inputValue()), start);
        };
        await checkWeight("strength", 0.8);
        await field("shape").selectOption("middle");
        assert.equal(await field("curve-plot").locator("circle").count(), 4);
        await shot("edit");
        assert.deepEqual((await read()).config, old.config);
        await escape();
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual((await read()).config, old.config);
        await edit(0);
        await field("shape").selectOption("in");
        await click("copy");
        await apply();
        const saved = await read();
        assert.deepEqual(saved.config, saved.saved);
        assert.deepEqual(saved.config.rows[0].curve, { version: 1, enabled: true, points: [[0, 0], [1, .8]] });
        assert.equal(await rows.first().locator(".weight").isVisible(), false);
        assert.equal(await rows.first().evaluate(r => r.offsetHeight), 36);
        assert.equal(await page.evaluate(() => tracker.undoQueue.length), history + 1);
        await page.keyboard.press("Control+z");
        await page.waitForFunction(() => !window.panel()?.state.rows[0]?.curve);
        await page.keyboard.press("Control+y");
        await page.waitForFunction(() => window.panel()?.state.rows[0]?.curve?.enabled);
        assert.deepEqual((await read()).colors, old.colors);
        const job = await execute(saved.output);
        assert.deepEqual(job.result.tags, [""]);
        assert.ok(job.result.words[0].includes("Blue"));
        assert.ok(Math.abs(job.result.steps[1][0][0] - .4) < 1e-6);
        assert.match(job.rows.lora_rows[0].status, /已挂载/);
        const feedback = host.locator(".external");
        const toggle = host.locator("header .run-toggle");
        const details = host.locator("#run-details");
        const layout = () => page.evaluate(() => {
            const root = panel().root;
            return [stack().size[1], root.querySelector(".row").offsetTop, root.querySelector("header").offsetHeight];
        });
        const originalLayout = await layout();
        await page.evaluate(out => stack().onExecuted(out), job.rows);
        assert.equal(await toggle.getAttribute("title"), "上次运行 · 1 条 LoRA 强度曲线已生效");
        assert.equal(await toggle.innerText(), "1 条曲线已生效");
        assert.equal(await details.isVisible(), false);
        assert.equal(await feedback.isVisible(), false);
        assert.deepEqual(await layout(), originalLayout);
        assert.equal(await feedback.locator(".warning").count(), 0);
        assert.doesNotMatch(await details.textContent(), /标签|保存工作流/);
        await shot("stack", host);
        await t.test("run details only take space on request, including repeated executions", async () => {
            await toggle.click();
            assert.equal(await toggle.getAttribute("aria-expanded"), "true");
            assert.equal(await details.isVisible(), true);
            assert.equal(await details.locator("div").count(), job.rows.lora_rows.length);
            assert.match(await details.innerText(), /已挂载 · 动态 · 0 ～ 0.8/);
            await toggle.click();
            assert.deepEqual(await layout(), originalLayout);
            await page.evaluate(() => {
                panel().content.style.maxHeight = "42px";
                panel().content.scrollTop = 36;
            });
            await toggle.click();
            assert.equal(await page.evaluate(() => panel().content.scrollTop), 0);
            await page.evaluate(out => stack().onExecuted(out), job.rows);
            assert.equal(await toggle.getAttribute("aria-expanded"), "false");
            assert.equal(await details.isVisible(), false);
            assert.equal(await page.evaluate(() => panel().content.scrollTop), 36);
            await page.evaluate(() => panel().content.style.removeProperty("max-height"));
            assert.deepEqual(await layout(), originalLayout);
        });
        await t.test("early results refresh only this workflow and never render twice", async () => {
            const checks = await page.evaluate(async output => {
                const { api } = await import("/scripts/api.js");
                const id = editor.graph.id;
                const host = panel().runDetails;
                const emit = async (workflow_id, node, output) => {
                    api.dispatchCustomEvent("executed", { workflow_id, node, output, prompt_id: crypto.randomUUID() });
                    await Promise.resolve();
                };
                const empty = { lora_rows: [] };
                const first = host.firstElementChild;
                await emit(crypto.randomUUID(), "2", empty);
                await emit(undefined, "2", empty);
                await emit(id, "3", empty);
                const isolated = host.firstElementChild === first;
                await emit(id, "2", empty);
                const cleared = panel().runToggle.hidden && !host.firstElementChild;
                await emit(id, "2", output);
                const restored = !panel().runToggle.hidden && host.hidden && !!host.firstElementChild;
                const next = { ...output };
                stack().onExecuted(next);
                const rendered = host.firstElementChild;
                await emit(id, "2", next);
                return { isolated, cleared, restored, once: host.firstElementChild === rendered };
            }, job.rows);
            assert.deepEqual(checks, { isolated: true, cleared: true, restored: true, once: true });
        });
        await t.test("focused stack controls pass queue shortcuts to ComfyUI once, dialogs keep their keys", async () => {
            const isPrompt = r => r.method() === "POST" && r.url().endsWith("/api/prompt");
            const submissions = [];
            const track = r => { if (isPrompt(r)) submissions.push(r.postDataJSON()); };
            page.on("request", track);
            let expected = 0;
            async function queue(front = false) {
                const [response] = await Promise.all([
                    page.waitForResponse(r => isPrompt(r.request())),
                    page.keyboard.press(front ? "Control+Shift+Enter" : "Control+Enter"),
                ]);
                const { prompt_id } = await response.json();
                assert.ok(prompt_id);
                const queued = await waitForJob(prompt_id);
                assert.deepEqual(queued.result.steps, job.result.steps);
                assert.equal(submissions.length, ++expected);
                const body = submissions.at(-1);
                assert.equal(!!body.front, front);
                assert.deepEqual(JSON.parse(body.prompt[2].inputs.stack_config), saved.config);
            }
            try {
                await page.evaluate(() => panel().showExternal(null));
                await rows.first().locator(".name").click();
                await queue();
                await toggle.waitFor();
                await toggle.click();
                await queue();
                await rows.first().locator("input[type=checkbox]").focus();
                await queue(true);
                await rows.nth(1).locator(".weight input").click();
                await queue();
                await edit(0);
                await field("strength").focus();
                await page.keyboard.press("Control+Enter");
                await escape();
                await dialog.waitFor({ state: "detached" });
                await rows.first().locator("[data-action=curve]").focus();
                await queue();
                assert.equal(await dialog.count(), 0);
                assert.deepEqual((await read()).config, saved.config);
            } finally {
                page.off("request", track);
            }
        });
        await edit(1);
        await page.evaluate(() => {
            window.validClip = window.clip;
            window.clip = '{"version":1,"points":[[0,0],[0,2],[1,1]]}';
        });
        await click("paste");
        await dialog.locator(".message.error").waitFor();
        assert.equal(await field("enable").isChecked(), false);
        await page.evaluate(() => { window.clip = window.validClip; });
        await click("paste");
        assert.equal(await field("enable").isChecked(), true);
        await field("point").selectOption("1");
        await field("strength").fill("-0.4");
        await field("strength").press("Enter");
        await click("compare");
        assert.equal(await field("legend").locator("label").count(), 3);
        assert.match(await field("legend").textContent(), /已禁用/);
        await field("curve-plot").hover();
        const values = await field("legend").locator("output").allTextContents();
        assert.ok(Number(values[0]) > 0 && Number(values[1]) < 0 && Number(values[2]) === 0);
        await shot("compare");
        await field("legend").locator("input").first().click();
        assert.equal(await field("curve-plot").locator("path").count(), 2);
        await click("compare");
        await apply();
        const after = (await read()).config;
        assert.equal(after.rows[1].enabled, false);
        assert.equal(after.rows[1].curve.points[1][1], -.4);
        assert.equal(after.rows[0].curve.points[1][1], .8);
        await t.test("the pencil opens the exact model without changing curves or stack settings", async () => {
            const model = page.locator("dialog.editor");
            const pencil = i => rows.nth(i).locator("[data-action=edit]");
            const alias = model.locator("[name=alias]");
            const openModel = async i => {
                await pencil(i).click();
                await model.locator("#file-name").waitFor();
                assert.equal(await model.locator(".file").getAttribute("title"), paths[i]);
                assert.equal(await page.locator(".funcode-model-gallery, .funcode-lora-preview, dialog.curve").count(), 0);
            };
            for (const i of [0, 1]) {
                const graph = rows.nth(i).locator("[data-action=curve]");
                assert.equal((await graph.textContent()).trim(), "");
                assert.match(await graph.getAttribute("aria-label"), /编辑强度曲线/);
                const left = await pencil(i).boundingBox(), right = await graph.boundingBox();
                assert.ok(left.x + left.width <= right.x && right.x + right.width - left.x <= 80);
            }
            await shot("row-tools", host);
            await openModel(1); // Disabled, same filename as row 0 in another directory.
            await escape();
            await model.waitFor({ state: "detached" });
            await openModel(0);
            assert.equal(await model.locator("#position").textContent(), "1 / 4");
            await model.locator("[data-action=next]").click();
            assert.equal(await model.locator("#position").textContent(), "2 / 4");
            const original = await alias.inputValue();
            const saveName = async name => {
                await alias.fill(name);
                await model.locator("#save").click();
                await model.waitFor({ state: "detached" });
                await rows.first().getByText("A/" + (name || "Blue"), { exact: true }).waitFor();
            };
            await saveName("行内测试");
            await openModel(0);
            assert.equal(await alias.inputValue(), "行内测试");
            await saveName(original);
            assert.deepEqual((await read()).config, after);
            assert.deepEqual((await read()).colors, old.colors);
        });
        await edit(2);
        await field("shape").selectOption("out");
        assert.ok(await field("apply").isDisabled());
        await field("shape").selectOption("custom");
        assert.ok(await field("apply").isEnabled());
        await field("shape").selectOption("out");
        await field("target").fill("0.6");
        await field("target").press("Tab");
        await checkWeight("target", 0.6);
        assert.ok(await field("apply").isEnabled());
        await apply();
        assert.equal(await rows.nth(2).locator(".zero").isVisible(), false);
        const second = await read();
        const queued = await execute(second.output);
        assert.ok(!queued.cached?.includes("2"));
        assert.ok(Math.abs(queued.result.steps[1][0][0] - 1.3) < 1e-6);
        await t.test("the summary counts only mounted dynamic rows and keeps real warnings", async () => {
            const show = data => page.evaluate(out => stack().onExecuted(out), data);
            await show(queued.rows);
            assert.equal(await toggle.getAttribute("title"), "上次运行 · 2 条 LoRA 强度曲线已生效");
            const [active, disabled] = queued.rows.lora_rows;
            const skipped = { ...disabled, status: "Solo 排除" };
            const flat = { ...active, mode: "水平线", low: .8, high: .8 };
            const miss = { ...disabled, status: "未匹配" };
            const mixed = { lora_rows: [active, skipped, flat, miss], unmatched_loras: [miss.path] };
            await show(mixed);
            assert.equal(await toggle.getAttribute("title"), "上次运行 · 1 条 LoRA 强度曲线已生效");
            assert.equal(await feedback.isVisible(), true);
            assert.equal(await details.isVisible(), false);
            assert.match(await feedback.locator(".warning").textContent(), /未匹配到权重/);
            await show({ ...mixed, lora_rows: [skipped, flat, miss] });
            assert.equal(await toggle.innerText(), "运行详情");
            assert.equal(await host.locator(".curve-active").count(), 0);
            await page.evaluate(() => panel().showFailure("测试失败"));
            assert.equal(await toggle.isVisible(), false);
            assert.match(await feedback.innerText(), /上次加载失败/);
            await show(queued.rows);
        });
        const cached = await execute((await read()).output);
        assert.ok(cached.cached.includes("2"));
        await edit(0);
        const plot = field("curve-plot");
        assert.equal(await field("shape").inputValue(), "in");
        const box = await plot.boundingBox();
        await plot.dblclick({ position: { x: box.width / 2, y: box.height / 3 } });
        assert.equal(await plot.locator("circle").count(), 3);
        await field("position").fill("50");
        await field("position").press("Enter");
        await field("position").fill("100");
        await field("position").press("Enter");
        assert.equal(await field("apply").isDisabled(), true);
        await field("position").fill("50");
        await field("position").press("Enter");
        await field("strength").fill("0.5");
        await field("strength").press("ArrowUp");
        assert.equal(await field("strength").inputValue(), "0.51");
        const dot = await plot.locator("circle").nth(1).boundingBox();
        await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
        await page.mouse.down();
        await page.mouse.move(dot.x + 38, dot.y + 24, { steps: 4 });
        await page.mouse.up();
        assert.ok(Number(await field("position").inputValue()) > 50);
        await plot.press("Delete");
        assert.equal(await plot.locator("circle").count(), 2);
        await field("shape").selectOption("easeOut");
        await plot.locator("circle").nth(1).click({ button: "right" });
        assert.equal(await plot.locator("circle").count(), 3);
        await page.mouse.click(8, 8);
        assert.deepEqual((await read()).config, second.config);
        await edit(0);
        await page.route("**/api/funcode/models/curves*", async route => {
            await delay(350);
            await route.continue();
        });
        await dialog.locator("summary").click();
        assert.ok(await field("curve-name").isDisabled());
        await page.waitForFunction(() => document.querySelector(".funcode-model-modal").shadowRoot
            .querySelector("#curve-name").disabled === false);
        const name = "sample-" + mode + "-" + Date.now();
        await field("curve-name").fill(name);
        await click("store");
        await page.waitForFunction(name => document.querySelector(".funcode-model-modal").shadowRoot
            .querySelector("#personal").selectedOptions[0]?.textContent === name, name);
        await click("frequent");
        await dialog.getByText("取消常用", { exact: true }).waitFor();
        await field("curve-name").fill(name + "-new");
        await click("rename");
        await field("personal").locator("option", { hasText: name + "-new" }).waitFor({ state: "attached" });
        await field("shape").selectOption("middle");
        await click("update");
        await click("confirm");
        await dialog.locator("text=个人曲线预设已保存。").waitFor();
        await click("reset");
        await click("adopt");
        assert.equal(await plot.locator("circle").count(), 4);
        await shot("library");
        await page.setViewportSize({ width: 390, height: 660 });
        const size = await dialog.boundingBox();
        assert.ok(size.x >= 0 && size.y >= 0 && size.width <= 390 && size.height <= 660);
        assert.equal(await dialog.locator(".body").evaluate(r => r.scrollWidth <= r.clientWidth + 1), true);
        await shot("mobile");
        await page.setViewportSize({ width: 1440, height: 960 });
        await click("erase");
        await click("confirm");
        await dialog.locator("text=个人曲线预设已删除。").waitFor();
        await escape();
        await page.evaluate(async workflow => {
            await editor.loadGraphData(workflow);
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [0, 0];
            stack().setSize([420, stack().size[1]]);
        }, second.workflow);
        assert.deepEqual((await read()).config, second.config);
        await shot("narrow", host);
        await edit(0);
        await click("enable");
        await apply();
        assert.equal(await rows.first().locator(".weight input").inputValue(), "0.8");
        assert.equal((await read()).config.rows[0].curve.enabled, false);
        await edit(0);
        await click("enable");
        await apply();
        assert.deepEqual((await read()).config, second.config);
        // Preserve each point, including disabled rows, through the real
        // combination-preset routes. An appended duplicate must keep its edits.
        const presets = page.locator("dialog.presets");
        const group = "curves-" + Date.now();
        const openGroup = async () => {
            await host.locator(".presets").click();
            await presets.locator("#saved button").filter({ hasText: group }).click();
        };
        await host.locator(".presets").click();
        await presets.locator("#new").click();
        await presets.locator('input[name="name"]').fill(group);
        await presets.locator("#save").click();
        await presets.getByText("预设已保存").waitFor();
        assert.match(await presets.locator("#rows").textContent(), /∿/);
        await escape();
        await page.evaluate(() => {
            const config = JSON.parse(panel().value);
            config.rows.length = 1;
            config.rows[0].curve.points[1][1] = -.25;
            panel().value = config;
            panel().commit();
        });
        await openGroup();
        await presets.locator("#append").click();
        const appended = (await read()).config;
        assert.equal(appended.rows[0].curve.points[1][1], -.25);
        assert.deepEqual(appended.rows.slice(1), second.config.rows.slice(1));
        await openGroup();
        await presets.locator("#replace").click();
        await presets.locator("#confirm").click();
        assert.deepEqual((await read()).config, second.config);
        await openGroup();
        await presets.locator("#delete").click();
        await presets.locator("#confirm").click();
        await presets.locator("#saved button").filter({ hasText: group }).waitFor({ state: "detached" });
        await escape();
        // The node must not share the mutable control-point array with a clone.
        const originalValue = await page.evaluate(() => {
            const other = stack().clone();
            editor.graph.add(other);
            const copy = other.widgets[0].stackPanel;
            copy.state.rows[0].curve.points[1][1] = 9;
            copy.commit();
            editor.graph.remove(other);
            return window.panel().state.rows[0].curve.points[1][1];
        });
        assert.equal(originalValue, .8);
        await page.evaluate(() => {
            const config = JSON.parse(panel().value);
            config.rows[0].curve.version = 99;
            panel().value = config;
            panel().commit();
        });
        await edit(0);
        assert.ok(await field("apply").isDisabled());
        await click("remove-curve");
        await apply();
        assert.equal((await read()).config.rows[0].curve, undefined);
        await edit(1);
        await page.evaluate(() => panel().remove(panel().state.rows[1].path));
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual((await read()).config.rows[1], second.config.rows[2]);
        // The user-facing examples must reach the native sampler and VAE,
        // not just serialize a disconnected MODEL socket.
        for (const variant of ["Single", "Multi"]) {
            const example = structuredClone(require("../workflows/LoRA_Curve_" + variant + "_FunCode.json"));
            const find = id => example.nodes.find(n => n.id === id);
            find(1).widgets_values[0] = "示例/Harbor.v1.ckpt";
            const entries = JSON.parse(find(2).widgets_values[0]);
            entries.rows.forEach((entry, index) => { entry.path = "Set/Style " + (118 + index) + ".safetensors"; });
            find(2).widgets_values[0] = JSON.stringify(entries);
            await page.evaluate(async workflow => {
                await editor.loadGraphData(workflow);
                editor.canvas.ds.scale = workflow.extra.ds.scale;
                editor.canvas.ds.offset = workflow.extra.ds.offset;
            }, example);
            const graph = (await read()).output;
            assert.deepEqual(graph[7].inputs.model, ["2", 0]);
            graph[6].inputs.width = graph[6].inputs.height = 64;
            graph[7].inputs.steps = 2;
            const result = await execute(graph);
            assert.equal(result.rows.lora_rows.length, entries.rows.length);
            assert.ok(result.rows.lora_rows.every(r => r.status === "已挂载"));
            assert.equal(result.outputs[9].images[0].type, "temp");
        }
        assert.deepEqual(errors, []);
    });
}
