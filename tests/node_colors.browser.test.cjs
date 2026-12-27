// Run against a disposable ComfyUI instance with FunCode installed. No jobs are submitted.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { colorOption, palettes } = require("../js/node_colors/palette.js");
const url = process.env.FUNCODE_TEST_COMFY_URL;

for (const vue of [false, true]) {
    test("Node colors · " + (vue ? "Nodes 2.0 dark" : "Classic light"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1540, height: 940 } });
        const errors = [];
        page.on("pageerror", err => errors.push(err.message));
        page.setDefaultTimeout(6500);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue,
                "Comfy.ColorPalette": vue ? "dark" : "light", "Comfy.Locale": "zh" } });
        });
        const load = async () => {
            await page.goto(url, { waitUntil: "domcontentloaded" });
            await page.waitForFunction(() => window.app?.extensionManager?.workflow?.tabsRestored &&
                !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.PreviewVideoFunCodeNode,
                null, { timeout: 45000 });
            await page.keyboard.press("Escape");
            await page.evaluate(() => {
                const app = window.comfyAPI.app.app;
                window.ap = app;
                window.tracker = app.extensionManager.workflow.activeWorkflow.changeTracker;
                app.graph.clear();
                app.canvas.ds.scale = 1;
                app.canvas.ds.offset = [0, 0];
                const add = (type, pos) => {
                    const item = LiteGraph.createNode(type);
                    item.pos = pos;
                    app.graph.add(item);
                    return item;
                };
                const src = add("CreateVideo", [245, 345]);
                const dst = add("PreviewVideoFunCodeNode", [635, 345]);
                src.connect(0, dst, dst.inputs.findIndex(i => i.name === "video"));
                const group = new LiteGraph.LGraphGroup("镜头 A");
                group.pos = [180, 196];
                group.size = [850, 510];
                app.graph.add(group);
                window.select = which => {
                    const items = [...app.graph._nodes, ...app.graph._groups];
                    app.canvas.selectItems(which.map(i => items[i]));
                    app.canvas.setDirty(true, true);
                };
                window.colors = () => {
                    const s = app.graph.serialize();
                    return [s.nodes.map(n => [n.color ?? null, n.bgcolor ?? null]), s.groups.map(g => g.color ?? null)];
                };
                select([0]);
            });
            await page.getByTestId("color-picker-current-color").waitFor();
            await page.evaluate(() => tracker.captureCanvasState());
        };
        const panel = page.locator(".fc-colors");
        const native = page.getByTestId("color-picker-current-color");
        const more = page.locator(".fc-color-more");
        const presets = panel.locator(".fc-presets button");
        const open = async () => {
            await native.click();
            await more.click();
            await panel.waitFor();
            assert.equal(await presets.count(), 40);
        };
        const escape = async () => {
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "hidden" });
        };
        const snapshot = () => page.evaluate(() => colors());
        const render = () => page.evaluate(() => {
            const node = ap.graph._nodes[0];
            const frame = document.querySelector('[data-node-id="' + node.id + '"] [data-part="node-frame"]');
            return frame ? getComputedStyle(frame).backgroundColor : node.renderingColor;
        });
        await load();

        await t.test("native palette still applies, extra entry appears only once", async () => {
            await native.click();
            await more.waitFor();
            assert.equal(await more.count(), 1);
            const row = page.locator('[data-selection-toolbox] [role="group"]').filter({ has: more });
            assert.equal(await row.locator("button[value]").count(), 10);
            await row.locator('[value="blue"]').click();
            assert.equal((await snapshot())[0][0][0], "#223");
            await open();
            await escape();
        });

        await t.test("hover never enters workflow or history, mouse leave and Escape restore rendering", async () => {
            const before = await snapshot();
            const original = await render();
            await open();
            const history = await page.evaluate(() => tracker.undoQueue.length);
            await presets.nth(24).hover();
            assert.notEqual(await render(), original);
            assert.deepEqual(await snapshot(), before);
            assert.equal(await page.evaluate(() => { tracker.captureCanvasState(); return tracker.undoQueue.length; }), history);
            await panel.locator("header").hover();
            assert.equal(await render(), original);
            await presets.nth(10).hover();
            await escape();
            assert.equal(await render(), original);
            assert.deepEqual(await snapshot(), before);
        });

        await t.test("custom indicator follows selection and yields to the native palette", async () => {
            const indicator = () => native.evaluate(el => getComputedStyle(el).color);
            const blue = await indicator();
            await open();
            await presets.nth(14).click();
            await escape();
            await page.waitForFunction(() => document.querySelector('[data-testid=color-picker-current-color]')
                ?.parentElement.style.getPropertyValue("--fc-indicator"));
            const custom = await indicator();
            assert.notEqual(custom, blue);
            await page.evaluate(() => select([1]));
            await page.waitForFunction(() => !document.querySelector('[data-testid=color-picker-current-color]')
                ?.parentElement.style.getPropertyValue("--fc-indicator"));
            assert.notEqual(await indicator(), custom);
            await page.evaluate(() => select([0]));
            await page.waitForFunction(c => {
                const icon = document.querySelector('[data-testid=color-picker-current-color]');
                return icon && getComputedStyle(icon).color === c;
            }, custom);
            await native.click();
            await page.locator('[data-selection-toolbox] button[value="blue"]').click();
            assert.equal(await indicator(), blue);
        });

        await t.test("mixed selection applies as a single undo and redo, including a FunCode node", async () => {
            await page.evaluate(() => select([0, 1, 2]));
            const before = await snapshot();
            await open();
            assert.match(await panel.locator(".fc-count").textContent(), /2 个节点.*1 个分组/);
            const history = await page.evaluate(() => tracker.undoQueue.length);
            const hex = await presets.nth(34).getAttribute("data-hex");
            const { color, bgcolor, groupcolor } = colorOption(hex);
            const after = [[[color, bgcolor], [color, bgcolor]], [groupcolor]];
            await presets.nth(34).hover();
            const expected = await render();
            await presets.nth(34).click();
            assert.deepEqual(await snapshot(), after);
            assert.equal(await render(), expected);
            assert.equal(await page.evaluate(() => tracker.undoQueue.length), history + 1);
            await escape();
            await page.keyboard.press("Control+z");
            await page.waitForFunction(color => ap.graph._nodes[0]?.color === color, before[0][0][0]);
            assert.deepEqual(await snapshot(), before);
            await page.keyboard.press("Control+y");
            await page.waitForFunction(color => ap.graph._nodes[0]?.color === color, color);
            assert.deepEqual(await snapshot(), after);
            const workflow = await page.evaluate(() => ap.graph.serialize());
            await page.evaluate(async workflow => { await ap.loadGraphData(workflow); }, workflow);
            assert.deepEqual(await snapshot(), after);
            assert.equal(await page.evaluate(() => ap.graph.serialize().links.length), 1);
        });

        await t.test("custom HEX/RGB, invalid input and resetting only the selected group", async () => {
            await page.evaluate(() => select([2]));
            await open();
            const input = panel.locator(".fc-hex");
            const before = await snapshot();
            await input.fill("#ZZZ");
            assert.ok(await panel.locator(".fc-apply").isDisabled());
            assert.deepEqual(await snapshot(), before);
            await input.fill("#68afa5");
            assert.deepEqual(await snapshot(), before);
            await panel.getByText("RGB", { exact: true }).click();
            const rgb = panel.locator(".fc-rgb input");
            assert.deepEqual(await rgb.evaluateAll(items => items.map(e => e.value)), ["104", "175", "165"]);
            await rgb.nth(0).fill("256");
            assert.ok(await panel.locator(".fc-apply").isDisabled());
            await rgb.nth(0).fill("104");
            await panel.locator(".fc-apply").click();
            const [nodes, groups] = await snapshot();
            assert.deepEqual(nodes, before[0]);
            assert.deepEqual(groups, [colorOption("#68AFA5").groupcolor]);
            await panel.locator(".fc-reset").click();
            assert.deepEqual(await snapshot(), [before[0], [null]]);
            await escape();
        });

        await t.test("picker, favourites and recents survive reload, colour names remain plain text", async () => {
            await page.evaluate(() => select([0]));
            await open();
            await panel.locator(".fc-tabs button").nth(3).click();
            assert.equal(await presets.nth(1).getAttribute("data-hex"), palettes[3].colors[1]);
            await panel.locator('[type="color"]').fill("#a435df");
            await panel.locator(".fc-apply").click();
            await panel.locator(".fc-star").click();
            const title = "生成 <img> 视频";
            await panel.locator(".fc-name").fill(title);
            await panel.locator(".fc-save").click();
            await escape();
            await load();
            await open();
            assert.equal(await presets.first().getAttribute("data-hex"), palettes[3].colors[0]);
            const saved = panel.locator(".fc-favorites button").first();
            assert.equal(await saved.getAttribute("title"), title + " · #A435DF");
            assert.equal(await panel.locator(".fc-recent button").first().getAttribute("data-hex"), "#A435DF");
            await saved.click();
            assert.equal((await snapshot())[0][0][0], colorOption("#A435DF").color);
            await panel.locator(".fc-star").click();
            await panel.locator(".fc-name").fill("已重命名");
            await page.keyboard.press("Enter");
            assert.match(await saved.getAttribute("title"), /^已重命名/);
            await saved.click({ button: "right" });
            await panel.locator(".fc-remove").click();
            assert.equal(await panel.locator(".fc-favorites button").count(), 0);
            assert.equal(await panel.locator(".fc-recent button").first().getAttribute("data-hex"), "#A435DF");
            await escape();
        });

        await t.test("removing or clearing history leaves favorites, selected colors and undo intact", async () => {
            const recent = panel.locator(".fc-recent button");
            const list = () => recent.evaluateAll(buttons => buttons.map(b => b.dataset.hex));
            const clear = panel.getByRole("button", { name: "清空最近使用" });
            const favorite = panel.locator(".fc-favorites button").first();
            await page.evaluate(() => select([0, 1, 2]));
            await open();
            await clear.click();
            assert.deepEqual(await list(), []);
            assert.ok(await clear.isHidden());
            assert.ok(await panel.locator(".fc-empty").isVisible());
            await presets.nth(6).click({ button: "right" });
            await panel.locator(".fc-name").fill("人像");
            await panel.locator(".fc-save").click();
            assert.deepEqual(await list(), []);
            const hex = await favorite.getAttribute("data-hex");
            await presets.nth(7).click();
            const other = await presets.nth(7).getAttribute("data-hex");
            await favorite.click();
            assert.deepEqual(await list(), [hex, other]);
            assert.match(await recent.first().getAttribute("title"), /人像.*左键应用.*右键移除/);
            const saved = await snapshot(), applied = await render();
            const history = await page.evaluate(() => tracker.undoQueue.length);
            await recent.first().click({ button: "right" });
            await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
            assert.deepEqual(await list(), [other]);
            assert.equal(await favorite.getAttribute("data-hex"), hex);
            assert.ok(await panel.locator(".fc-editor").isHidden());
            assert.equal(await render(), applied);
            await recent.first().hover();
            assert.notEqual(await render(), applied);
            await recent.first().click({ button: "right" });
            assert.equal(await render(), applied);
            assert.deepEqual(await list(), []);
            assert.ok(await clear.isHidden());
            assert.deepEqual(await snapshot(), saved);
            assert.equal(await page.evaluate(() => tracker.undoQueue.length), history);
            await favorite.click();
            assert.deepEqual(await list(), [hex]);
            await clear.click();
            assert.deepEqual(await snapshot(), saved);
            await escape();
            await load();
            await open();
            assert.deepEqual(await list(), []);
            assert.equal(await favorite.getAttribute("title"), "人像 · " + hex);
            await favorite.click();
            await presets.nth(7).click();
            await recent.last().click({ button: "right" });
            await escape();
            await load();
            await open();
            assert.deepEqual(await list(), [other]);
            assert.equal(await favorite.getAttribute("data-hex"), hex);
            await escape();
        });

        await t.test("right-click, small viewport and selection change clean up temporary rendering", async () => {
            const pos = await page.evaluate(() => {
                const r = ap.canvas.canvas.getBoundingClientRect();
                const [x, y] = ap.canvas.ds.convertOffsetToCanvas(ap.graph._nodes[0].pos);
                return [r.left + x + 120, r.top + y - 14];
            });
            await page.mouse.click(...pos, { button: "right" });
            await page.getByText("FunCode 节点配色", { exact: true }).first().click();
            await panel.waitFor();
            await page.setViewportSize({ width: 760, height: 420 });
            await page.waitForFunction(() => {
                const rect = document.querySelector(".fc-colors")?.getBoundingClientRect();
                return rect && rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
            });
            const before = await snapshot();
            await presets.nth(9).hover();
            await page.evaluate(() => select([1]));
            await panel.waitFor({ state: "hidden" });
            assert.deepEqual(await snapshot(), before);
            assert.equal(await page.evaluate(() => Object.hasOwn(ap.graph._nodes[0], "renderingColor")), false);
        });
        await t.test("a top-edge palette stays clickable and keyboard selection retains focus", async () => {
            await page.setViewportSize({ width: 1540, height: 940 });
            await page.evaluate(() => {
                ap.graph._nodes[0].pos = [500, 135];
                select([0]);
            });
            await open();
            await presets.nth(2).focus();
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("Enter");
            assert.equal(await presets.nth(3).evaluate(el => document.activeElement === el), true);
            assert.equal((await snapshot())[0][0][0], colorOption(palettes[3].colors[3]).color);
            await escape();
        });
        await t.test("the toolbar command stays accessible without the native picker", async () => {
            await page.evaluate(() => {
                ap.graph._nodes[0].pos = [245, 345];
                select([0]);
            });
            await native.evaluate(el => el.removeAttribute("data-testid"));
            await page.locator('[data-selection-toolbox] button:has(.fc-color-command)').click();
            await panel.waitFor();
            await page.mouse.click(1160, 80);
            await panel.waitFor({ state: "hidden" });
        });
        assert.deepEqual(errors, []);
    });
}
