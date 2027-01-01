// Set FUNCODE_TEST_CANVAS_URL to a disposable ComfyUI. Queues only EmptyImage
// inputs, Canvas Data, Canvas Editor and Preview Image. Saves a test PNG in input.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const url = process.env.FUNCODE_TEST_CANVAS_URL;

async function open(t, vue) {
    const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
    const browser = await chromium.launch({
        headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1520, height: 1040 } });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/api/settings", async route => {
        if (route.request().method() !== "GET") return route.fulfill({ json: {} });
        const settings = await (await route.fetch()).json();
        return route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": vue ? "light" : "dark" } });
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.app?.extensionManager?.workflow?.tabsRestored &&
        !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.CanvasEditorFunCodeNode,
    null, { timeout: 45000 });
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
        window.appTest = window.comfyAPI.app.app;
        window.addNode = (type, x, y) => {
            const node = LiteGraph.createNode(type);
            node.pos = [x, y];
            appTest.graph.add(node);
            return node;
        };
        window.image = (w, h, color) => {
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            const ctx = c.getContext("2d");
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, w, h);
            return c.toDataURL();
        };
        window.data = () => ({
            canvasSize: { width: 1024, height: 1024 },
            background: { id: 0, image: image(1024, 1024, "#204060") },
            layers: [
                { id: 1, image: image(192, 192, "#ff7700"), transform: { left: 200, top: 280 } },
                { id: 2, image: image(240, 224, "#226633"), transform: { left: 640, top: 450, angle: 1.2345 } },
            ],
        });
    });
    const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    async function reset(load = true) {
        await page.evaluate(async load => {
            appTest.graph.clear();
            appTest.canvas.ds.scale = 1;
            appTest.canvas.ds.offset = [0, 0];
            // Backend canvas slots are keyed by node id, even across browser sessions.
            appTest.graph.last_node_id = 10000 + Math.floor(Math.random() * 1000000);
            window.node = addNode("CanvasEditorFunCodeNode", 325, 135);
            window.ed = node.canvasInstance;
            if (load) await ed.applyCanvasData(data());
        }, load);
        await page.locator(".ce-root").first().waitFor();
        await frame();
    }
    const button = key => page.locator('.ce-root [data-action="' + key + '"]').first();
    const field = key => page.locator('[data-field="' + key + '"] input').first();
    const pick = async name => {
        await button("layers").click();
        await page.locator(".ce-menu-layers").getByText(name, { exact: true }).click();
    };
    const command = name => page.locator(".ce-menu").getByRole("button", { name, exact: true }).click();
    async function drag(x, y, dx, dy) {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 5 });
        await page.mouse.up();
        await frame();
    }
    return { page, errors, reset, button, field, pick, command, frame, drag };
}

async function queue(page, submit, expectFailure = false) {
    const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/api/prompt") && r.request().method() === "POST"), submit(),
    ]);
    assert.equal(response.ok(), true);
    const { prompt_id: id } = await response.json();
    const endpoint = new URL("/api/history/" + id, url).href;
    for (let i = 0; i < 160; i++) {
        const job = (await (await page.request.get(endpoint)).json())[id];
        if (job) {
            if (expectFailure) {
                assert.equal(job.status.status_str, "error");
                return job.status.messages.find(([name]) => name === "execution_error")[1];
            }
            assert.equal(job.status.status_str, "success");
            return { outputs: job.outputs, prompt: response.request().postDataJSON().prompt };
        }
        await page.waitForTimeout(150);
    }
    assert.fail("Canvas job did not complete");
}

for (const vue of [false, true]) {
    test("Canvas Editor · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { page, errors, reset, button, field, pick, command, frame, drag } = await open(t, vue);

        await t.test("number drafts, precision, keyboard, label drag and resize", async () => {
            await reset();
            async function type(key, value, end = "Enter") {
                await field(key).click();
                await page.keyboard.type(value);
                assert.equal(await field(key).inputValue(), value);
                await page.keyboard.press(end);
            }
            const transform = () => page.evaluate(() => {
                const { left, top, scaleX, scaleY, angle } = ed.selected;
                return [left, top, scaleX, scaleY, angle];
            });
            await type("left", "123");
            await type("top", "-45.5", "Escape");
            await type("scaleX", "0.75");
            assert.deepEqual(await transform(), [123, 450, 0.75, 0.75, 1.2345]);
            await button("ratio").click();
            await type("scaleY", "1.25");
            await field("left").press("Shift+ArrowUp");
            await field("left").press("Alt+ArrowDown");
            await field("left").press("Enter");
            assert.equal((await transform())[0], 132.9);
            const label = page.locator('[data-field="left"] span');
            const r = await label.boundingBox();
            await drag(r.x + 3, r.y + 3, 30, 0);
            assert.equal((await transform())[0], 142.9);
            await label.dblclick();
            assert.equal((await transform())[0], 512);
            await button("size").click();
            await page.locator(".ce-menu-size input").first().fill("1280");
            await command("应用尺寸");
            assert.equal(await field("left").inputValue(), "640.00");
            await type("angle", "30");
            assert.deepEqual(await transform(), [640, 450, 0.75, 1.25, 30]);
            await button("undo").click();
            assert.equal((await transform())[4], 1.2345);
            await button("redo").click();
            assert.equal((await transform())[4], 30);
            const bitmap = await page.locator(".upper-canvas").boundingBox();
            await page.mouse.click(bitmap.x + 15, bitmap.y + 15);
            assert.equal(await field("left").isDisabled(), true);
            assert.equal(await page.evaluate(() => ed.selected), null);
        });

        await t.test("X/Y scroll by one pixel even without focus, keeping fractions and a single undo per burst", async () => {
            await reset();
            await field("left").fill("363.08");
            await field("left").press("Enter");
            await field("top").fill("406.34");
            await field("top").press("Enter");
            const coords = () => page.evaluate(() => [ed.selected.left, ed.selected.top, ed.selected.angle,
                appTest.canvas.ds.scale, ...appTest.canvas.ds.offset]);
            await field("left").hover();
            await page.mouse.wheel(0, -100);
            await page.mouse.wheel(0, -100);
            await page.waitForFunction(() => ed.selected.left === 365.08);
            assert.deepEqual(await coords(), [365.08, 406.34, 1.2345, 1, 0, 0]);
            await page.keyboard.press("Control+z");
            assert.deepEqual(await coords(), [363.08, 406.34, 1.2345, 1, 0, 0]);
            await field("top").focus();
            await field("top").hover();
            await page.mouse.wheel(0, 120);
            await page.waitForFunction(() => ed.selected.top === 405.34);
            await page.keyboard.down("Shift");
            await page.mouse.wheel(0, -120);
            await page.keyboard.up("Shift");
            await page.waitForFunction(() => ed.selected.top === 415.34);
            await page.keyboard.down("Alt");
            await page.mouse.wheel(0, 120);
            await page.keyboard.up("Alt");
            await page.waitForFunction(() => ed.selected.top === 415.24);
            assert.equal(await field("top").inputValue(), "415.24");
            assert.deepEqual(await coords(), [363.08, 415.24, 1.2345, 1, 0, 0]);
            await button("expand").click();
            await page.locator('[data-field="left"] span').hover();
            await page.mouse.wheel(0, 120);
            await page.waitForFunction(() => ed.selected.left === 362.08);
            assert.deepEqual(await coords(), [362.08, 415.24, 1.2345, 1, 0, 0]);
            await button("expand").click();
        });

        async function middleDrag(x, y, dx, dy) {
            await page.mouse.move(x, y);
            await page.mouse.down({ button: "middle" });
            await page.mouse.move(x + dx, y + dy, { steps: 5 });
            await page.mouse.up({ button: "middle" });
            await frame();
        }

        await t.test("inline wheel anchors the preview, space pans it, middle pans only the graph", async () => {
            await reset();
            await page.evaluate(() => { appTest.canvas.ds.scale = 0.8; });
            await frame();
            const surface = page.locator(".upper-canvas");
            const original = await surface.boundingBox();
            const x = Math.round(original.x + original.width * 0.6);
            const y = Math.round(original.y + original.height * 0.42);
            const png = () => page.evaluate(() => ed.canvas.toDataURL({ format: "png" }));
            const before = await png();
            await page.mouse.move(x, y);
            await page.mouse.wheel(0, -100);
            await button("inlineFit").waitFor();
            const zoom = await surface.boundingBox();
            assert.ok(Math.abs(zoom.width / original.width - 1.15) < 0.001);
            assert.ok(Math.abs(zoom.x + (x - original.x) * 1.15 - x) < 0.5);
            assert.ok(Math.abs(zoom.y + (y - original.y) * 1.15 - y) < 0.5);
            await page.keyboard.down("Space");
            await drag(x, y, 13, 12);
            await page.keyboard.up("Space");
            const moved = await surface.boundingBox();
            assert.ok(Math.abs(moved.x - zoom.x - 13) < 1);
            assert.ok(Math.abs(moved.y - zoom.y - 12) < 1);
            const camera = () => page.evaluate(() => [appTest.canvas.ds.scale, ...appTest.canvas.ds.offset]);
            assert.deepEqual(await camera(), [0.8, 0, 0]);
            const view = () => page.evaluate(() => [ed.viewport.scale, ed.viewport.x, ed.viewport.y, ed.selected.layerId,
                ed.selected.left, ed.selected.top, ed.history.index, ...node.pos]);
            const initial = await view();
            await middleDrag(x, y, 40, 24);
            const [scale, dx, dy] = await camera();
            assert.ok(scale === 0.8 && Math.abs(dx - 50) < 0.1 && Math.abs(dy - 30) < 0.1);
            assert.deepEqual(await view(), initial);
            assert.ok(before === await png());
            await field("left").hover();
            await page.mouse.wheel(0, -100);
            await page.waitForFunction(() => ed.selected.left === 641);
            await page.keyboard.press("Control+z");
            await frame();
            assert.deepEqual(await view(), initial);
            await button("expand").click();
            await button("expand").click();
            await frame();
            assert.deepEqual(await view(), initial);
            await button("inlineFit").click();
            assert.equal(await button("inlineFit").isVisible(), false);
            assert.ok(Math.abs((await surface.boundingBox()).width - original.width) < 0.5);
            await button("expand").click();
            await button("actual").click();
            await middleDrag(480, 400, 18, 20);
            assert.deepEqual(await camera(), [scale, dx, dy]);
            assert.deepEqual(await page.evaluate(() => [ed.viewport.x, ed.viewport.y]), [18, 20]);
            assert.ok(before === await png());
            await button("expand").click();
        });

        await t.test("selection hit areas, corner resize, side stretch, rotation and pixel-clean export", async () => {
            await reset();
            const marker = key => page.locator('.ce-selection [data-handle="' + key + '"]');
            const point = async key => {
                const r = await marker(key).boundingBox();
                return [r.x + r.width / 2, r.y + r.height / 2];
            };
            const png = () => page.evaluate(() => ed.canvas.toDataURL({ format: "png" }));
            const original = await png();
            const selection = page.locator(".ce-selection");
            assert.deepEqual(await selection.evaluate(el => {
                const line = getComputedStyle(el.querySelector(".ce-outline"));
                const base = getComputedStyle(el.querySelector(".ce-halo"));
                return [line.stroke, line.strokeDasharray, base.stroke, base.strokeDasharray];
            }), ["rgb(17, 24, 32)", "5px, 5px", "rgb(255, 255, 255)", "none"]);
            for (const handle of ["ml", "mr", "mt", "mb"]) {
                assert.deepEqual(await marker(handle).locator("rect").evaluateAll(rects =>
                    rects.map(r => [r.rx.baseVal.value, getComputedStyle(r).strokeLinejoin])),
                [[0, "miter"], [0, "miter"]]);
            }
            assert.equal(await marker("tr").locator("rect").last().getAttribute("rx"), "5");
            for (const scale of [1, 0.65, 1.2, 1]) {
                await page.evaluate(v => appTest.canvas.ds.scale = v, scale);
                await frame();
                // The DOM rect excludes the outline, while Chromium's protocol
                // bounding box also includes the stroke on the rotated handle.
                const width = await marker("br").evaluate(el => el.getBoundingClientRect().width);
                assert.ok(width >= 9.9 && width < 11);
                const hit = await page.evaluate(() => {
                    const r = ed.canvas.upperCanvasEl.getBoundingClientRect();
                    return ed.selected.controls.br.sizeX * r.width / ed.canvasWidth;
                });
                assert.ok(Math.abs(hit - 18) < 0.2);
            }
            const [x, y] = await point("br");
            // Start outside the visible 10px circle, but inside its 18px hit area.
            await page.mouse.move(x + 7, y + 3);
            await page.waitForFunction(() => !!document.querySelector('[data-handle=br][data-hot]'));
            await page.mouse.down();
            await page.mouse.move(x + 42, y + 34, { steps: 5 });
            assert.match(await page.locator(".ce-readout").innerText(), /×.*px/);
            await page.mouse.up();
            await frame();
            const scales = () => page.evaluate(() => [ed.selected.scaleX, ed.selected.scaleY]);
            const [sx, sy] = await scales();
            assert.ok(sx > 1.1 && sx === sy);
            await drag(...await point("mr"), 19, 0);
            const [wide, tall] = await scales();
            assert.ok(wide > sx && tall === sy);
            await drag(...await point("mtr"), 59, 26);
            assert.ok(await page.evaluate(() => ed.selected.angle > 10));
            assert.ok(await page.locator(".ce-readout").isHidden());
            for (let n = 0; n < 3; n++) await button("undo").click();
            await frame();
            assert.ok(original === await png());
            await button("warp").click();
            assert.equal(await page.locator(".ce-selection [data-handle]:visible").count(), 4);
            assert.ok(await marker("warp0").isVisible());
            assert.ok(original === await png());
            await button("warp").click();
            await page.evaluate(() => ed.pick(null));
            await frame();
            assert.ok(await page.locator(".ce-selection").isHidden());
            assert.ok(original === await png());
        });

        await t.test("dragging across each canvas edge preserves a grab strip and one-step undo", async () => {
            await reset();
            await page.evaluate(() => {
                ed.selected.set({ left: 512, top: 512, angle: 0 });
                ed.commit(ed.selected);
                ed.history.reset();
            });
            await frame();
            const r = await page.locator(".upper-canvas").boundingBox();
            const scale = r.width / 1024;
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            const state = () => page.evaluate(() => [ed.selected?.left, ed.selected?.top, ed.history.index]);
            const png = () => page.evaluate(() => ed.canvas.toDataURL({ format: "png" }));
            const original = await png();
            for (const [sx, sy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1]]) {
                await drag(x, y, sx * (r.width / 2 + 145), sy * (r.height / 2 + 140));
                const [left, top, step] = await state();
                assert.equal(step, 1);
                assert.ok(Math.abs(left - 512 - sx * (512 + 120 - 32 / scale)) < .01);
                assert.ok(Math.abs(top - 512 - sy * (512 + 112 - 32 / scale)) < .01);
                assert.ok(Math.abs(Number(await field("left").inputValue()) - left) < .01);
                assert.ok(Math.abs(Number(await field("top").inputValue()) - top) < .01);
                await drag(x + sx * (r.width / 2 - 8), y + sy * (r.height / 2 - 8), -sx * 50, -sy * 50);
                const [backX, backY, next] = await state();
                assert.equal(next, 2);
                assert.ok(Math.abs((backX - left) * scale + sx * 50) < 1);
                assert.ok(Math.abs((backY - top) * scale + sy * 50) < 1);
                await page.keyboard.press("Control+z");
                assert.deepEqual(await state(), [left, top, 1]);
                await page.keyboard.press("Control+z");
                assert.deepEqual(await state(), [512, 512, 0]);
            }
            assert.ok(original === await png());
            await field("left").fill("-999");
            await field("left").press("Enter");
            assert.equal((await state())[0], -999, "manual positions are not drag constrained");
        });

        await t.test("at 2.01× the visible corner stays draggable, even after deselection under Fit", async () => {
            await reset();
            await page.evaluate(() => {
                appTest.canvas.ds.scale = .85;
                ed.selected.set({ left: 512, top: 512, angle: 0 });
                ed.commit(ed.selected);
                ed.viewport.zoomBy(2.01, 40, -25);
            });
            await frame();
            const r = await page.locator(".upper-canvas").boundingBox();
            const stage = await page.locator(".ce-stage").boundingBox();
            const right = stage.x + stage.width, bottom = stage.y + stage.height;
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            const fit = button("inlineFit");
            const original = await fit.boundingBox();
            await drag(x, y, right - x + 210, bottom - y + 180);
            const [left, top] = await page.evaluate(() => [ed.selected.left, ed.selected.top]);
            assert.ok(Math.abs(right - r.x - (left - 120) * r.width / 1024 - 32) < .2);
            assert.ok(Math.abs(bottom - r.y - (top - 112) * r.height / 1024 - 32) < .2);
            await page.evaluate(() => ed.pick(null));
            await frame();
            const moved = await fit.boundingBox();
            assert.ok(moved.y + moved.height <= bottom - 32);
            await drag(right - 12, bottom - 12, -90, -110);
            const result = await page.evaluate(() => [ed.selected.left, ed.selected.top, ed.viewport.scale / ed.viewport.fitScale]);
            assert.ok(Math.abs((left - result[0]) * r.width / 1024 - 90) < 1);
            assert.ok(Math.abs((top - result[1]) * r.height / 1024 - 110) < 1);
            assert.ok(Math.abs(result[2] - 2.01) < .001);
            assert.equal((await fit.boundingBox()).y, original.y);
        });

        await t.test("tiny and rotated overlays can be dragged back without grabbing a handle", async () => {
            await reset();
            const r = await page.locator(".upper-canvas").boundingBox();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            for (const [pixels, angle] of [[12, 0], [64, 0], [128, 45]]) {
                await page.evaluate(([size, angle]) => {
                    const o = ed.selected;
                    o.set({ left: 512, top: 512, angle, scaleX: size / o.width, scaleY: size / o.height });
                    ed.commit(o);
                }, [pixels * 1024 / r.width, angle]);
                await frame();
                await drag(x, y, r.x - x - 175, angle ? r.y - y - 125 : 0);
                const state = () => page.evaluate(() => {
                    const o = ed.selected;
                    return [o.left, o.top, o.angle, o.scaleX, o.scaleY];
                });
                const before = await state();
                await drag(r.x + 6, angle ? r.y + 6 : y, 42, 35);
                const after = await state();
                assert.ok(Math.abs((after[0] - before[0]) * r.width / 1024 - 42) < 1);
                assert.ok(Math.abs((after[1] - before[1]) * r.height / 1024 - 35) < 1);
                assert.deepEqual(after.slice(2), before.slice(2));
            }
        });

        await t.test("copy and reset menu states the scope and keeps display precision separate", async () => {
            await reset();
            const menu = page.locator(".ce-menu-transform");
            const params = () => page.evaluate(() => {
                const o = ed.selected;
                return [o.left, o.top, o.angle, o.opacity, o.flipX, !!o.warpCorners];
            });
            assert.match(await button("transform").innerText(), /复制.*重置/);
            await button("transform").click();
            assert.ok(await menu.getByRole("button", { name: "粘贴到本层" }).isDisabled());
            await menu.getByLabel("数值显示").selectOption("3");
            await command("复制本层参数");
            assert.equal(await field("angle").inputValue(), "1.234");
            await pick("overlay1");
            await page.evaluate(() => {
                ed.selected.set({ opacity: 0.65, flipX: true, warpCorners: [
                    { x:-0.4, y:-0.5 }, { x:0.5, y:-0.5 }, { x:0.5, y:0.5 }, { x:-0.5, y:0.5 },
                ] });
                ed.commit(ed.selected);
            });
            await button("transform").click();
            await menu.getByLabel("粘贴和导入范围").selectOption("sr");
            assert.doesNotMatch(await menu.locator("small").innerText(), /位置|四角/);
            await command("粘贴到本层");
            assert.deepEqual(await params(), [200, 280, 1.2345, 0.65, false, true]);
            await button("transform").click();
            await menu.getByLabel("粘贴和导入范围").selectOption("all");
            assert.match(await menu.locator("small").innerText(), /位置.*四角/);
            await command("粘贴到本层");
            assert.deepEqual(await params(), [640, 450, 1.2345, 0.65, false, false]);
            await button("transform").click();
            await command("重置以上全部参数");
            assert.deepEqual(await params(), [512, 512, 0, 0.65, false, false]);
        });

        await t.test("middle pan then space pan never moves the layer, normal drag still moves it", async () => {
            await reset();
            const surface = page.locator(".upper-canvas");
            const r = await surface.boundingBox();
            const x = Math.round(r.x + r.width * 640 / 1024);
            const y = Math.round(r.y + r.height * 450 / 1024);
            await page.mouse.move(x, y);
            await page.mouse.wheel(0, -100);
            await button("inlineFit").waitFor();
            await middleDrag(x, y, 40, 40);
            const view = () => page.evaluate(() => [ed.viewport.x, ed.viewport.y, ed.selected.left, ed.selected.top,
                ...appTest.canvas.ds.offset]);
            const before = await view();
            await page.keyboard.down("Space");
            await drag(x + 40, y + 40, 9, 10);
            await page.keyboard.up("Space");
            const after = await view();
            assert.ok(Math.abs((after[0] - before[0]) - 9) < 0.1);
            assert.ok(Math.abs((after[1] - before[1]) - 10) < 0.1);
            assert.deepEqual(after.slice(2), [640, 450, 40, 40]);
            await drag(x + 49, y + 50, 12, 10);
            const moved = await view();
            assert.ok(moved[2] > 640 && moved[3] > 450);
            assert.deepEqual(moved.slice(0, 2), after.slice(0, 2));
            assert.deepEqual(moved.slice(4), after.slice(4));
        });

        await t.test("help opens on demand and the first space-drag pans even over a selected layer", async () => {
            await reset();
            const trigger = page.getByRole("button", { name: "操作提示", exact: true });
            const guide = page.getByRole("dialog", { name: "操作提示", exact: true });
            const state = () => page.evaluate(() => [ed.viewport.x, ed.viewport.y, ed.viewport.scale, ed.selected.layerId,
                ed.selected.left, ed.selected.top, ed.history.index, appTest.canvas.ds.scale, ...appTest.canvas.ds.offset]);
            for (const expanded of [false, true]) {
                if (expanded) await button("expand").click();
                await frame();
                const r = await page.locator(".upper-canvas").boundingBox();
                const x = Math.round(r.x + r.width * 640 / 1024);
                const y = Math.round(r.y + r.height * 450 / 1024);
                await page.mouse.move(x, y);
                await page.mouse.wheel(0, -100);
                await page.waitForFunction(() => ed.viewport.manual);
                const before = await state();
                assert.equal(await guide.count(), 0);
                await trigger.click();
                assert.equal(await trigger.getAttribute("aria-expanded"), "true");
                const text = await guide.innerText();
                assert.match(text, /空格\s*\+\s*左键拖动/);
                assert.match(text, expanded ? /左下角「适应」/ : /右下角「适应」/);
                const middle = await guide.locator("dt", { hasText: "中键拖动" }).evaluate(el => el.nextElementSibling.textContent);
                assert.equal(middle, expanded ? "平移预览" : "移动 ComfyUI 工作流");
                const preview = await page.locator(".ce-stage").boundingBox();
                assert.ok((await guide.boundingBox()).x >= preview.x + preview.width);
                await page.keyboard.press("Escape");
                assert.equal(await guide.count(), 0);
                assert.equal(await trigger.getAttribute("aria-expanded"), "false");
                assert.equal(await page.evaluate(() => ed.viewport.expanded), expanded);
                await trigger.click();
                await trigger.click();
                assert.equal(await guide.count(), 0);
                assert.deepEqual(await state(), before);
                await trigger.click();
                await page.mouse.move(x, y);
                await page.keyboard.down("Space");
                await drag(x, y, 10, 12);
                await page.keyboard.up("Space");
                assert.equal(await guide.count(), 0);
                const after = await state();
                assert.ok(Math.abs(after[0] - before[0] - 10) < 0.1);
                assert.ok(Math.abs(after[1] - before[1] - 12) < 0.1);
                assert.deepEqual(after.slice(2), before.slice(2));
                assert.ok(await page.evaluate(() => document.activeElement === ed.panel.focusTarget));
                await page.mouse.click(x + 10, y + 12, { button: "right" });
                await page.locator(".ce-menu-context").waitFor();
                await page.keyboard.press("Escape");
            }
            await button("expand").click();
        });

        await t.test("help fits narrow toolbars, switches sides and scrolls inside a short window", async () => {
            await reset(false);
            const guide = page.locator(".ce-menu-help");
            for (const width of [620, 540, 350, 318, 290, 259, 190, 164]) {
                await page.evaluate(w => node.setSize([w, 458]), width + (vue ? 24 : 20));
                await frame();
                assert.ok(await page.locator(".ce-top").evaluate(bar => {
                    const size = bar.querySelector("[data-action=size] span");
                    const help = bar.querySelector("[data-action=help]");
                    const r = help.getBoundingClientRect();
                    return bar.scrollWidth <= bar.clientWidth && size.scrollWidth <= size.clientWidth &&
                        help.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                }), "toolbar width " + width);
            }
            await page.evaluate(() => { node.pos = [740, 170]; node.setSize([650, 620]); });
            await frame();
            await button("help").click();
            const left = await guide.boundingBox();
            assert.ok(left.x >= 8 && left.x + left.width <= (await page.locator(".ce-root").boundingBox()).x);
            await page.keyboard.press("Escape");
            const original = page.viewportSize();
            try {
                await page.evaluate(() => { node.pos = [235, 120]; node.setSize([454, 460]); });
                await page.setViewportSize({ width: 890, height: 443 });
                await frame();
                await button("help").click();
                const box = await guide.boundingBox();
                const trigger = await button("help").boundingBox();
                assert.ok(box.y > trigger.y + trigger.height && box.y + box.height <= 443);
                await guide.hover();
                await page.mouse.wheel(0, 450);
                await page.waitForFunction(() => document.querySelector(".ce-menu-help")?.scrollTop > 0);
                assert.equal(await page.evaluate(() => appTest.canvas.ds.scale), 1);
                await guide.getByRole("button", { name: "关闭操作提示" }).click();
                assert.equal(await guide.count(), 0);
            } finally {
                await page.setViewportSize(original);
            }
        });

        await t.test("at 3.52× the last corner limits a left drag and the remaining tip is draggable", async () => {
            await reset();
            await page.evaluate(() => ed.viewport.zoomBy(3.52));
            await frame();
            const r = await page.locator(".ce-stage").boundingBox();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            for (const angle of [344, 16]) {
                await page.evaluate(angle => {
                    const o = ed.layers.get(2);
                    o.set({ left: 512, top: 512, angle, scaleX: .75, scaleY: .75 });
                    ed.pick(o);
                    ed.commit(o);
                    ed.history.reset();
                }, angle);
                await frame();
                await drag(x, y, -r.width / 2 - 200, 0);
                const edge = await page.evaluate(() => {
                    const o = ed.selected;
                    const rect = ed.viewport.bitmap.getBoundingClientRect();
                    const scale = rect.width / ed.canvasWidth;
                    const [a, b] = o.getCoords(true, true).slice(1, 3).map(p =>
                        ({ x: rect.left + p.x * scale, y: rect.top + p.y * scale }));
                    return { left: o.left, scale, a, b };
                });
                // A is the top right corner, B is the bottom right. Rotation swaps
                // which one trails the drag. Check against the zoomed preview edge.
                const [first, last] = angle === 344 ? [edge.a, edge.b] : [edge.b, edge.a];
                assert.ok(first.x < r.x);
                assert.ok(Math.abs(last.x - r.x - 32) < .2);
                // Even the strip between the inset selection and the real
                // image edge must remain draggable outside the handle itself.
                await drag(r.x + 6, last.y, 78, 0);
                const [left, ...rest] = await page.evaluate(() => {
                    const o = ed.selected;
                    return [o.left, o.top, o.angle, o.scaleX, o.scaleY, ed.history.index];
                });
                assert.ok(Math.abs((left - edge.left) * edge.scale - 78) < 1);
                assert.deepEqual(rest, [512, angle, .75, .75, 2]);
            }
        });

        await t.test("narrow gallery shortcut, empty and unavailable states do not affect the scene", async () => {
            await reset();
            await page.evaluate(() => node.setSize([340, 620]));
            await frame();
            const gallery = page.getByRole("dialog", { name: "合成图库" });
            const endpoint = "**/funcode/canvas_list";
            const responses = [{ json: { files: [] } }, { status: 503 }];
            await page.route(endpoint, route => route.fulfill(responses.shift()));
            try {
                assert.ok(await button("gallery").isHidden());
                for (const message of ["图库还是空的", "图库读取失败"]) {
                    await button("file").click();
                    await command("打开合成图库…");
                    await gallery.getByText(message, { exact: false }).waitFor();
                    assert.ok(await gallery.locator(".ce-gallery-body").isHidden());
                    await page.keyboard.press("Escape");
                    await gallery.waitFor({ state: "hidden" });
                    assert.equal(await page.evaluate(() => ed.layers.size), 2);
                }
            } finally {
                await page.unroute(endpoint);
            }
        });

        await t.test("undo from the save shortcut restores the layers, not the outer workflow", async () => {
            await reset();
            const original = await page.evaluate(() => ed.canvas.toDataURL({ format: "png" }));
            await button("save").click();
            await page.locator(".ce-message button").click();
            await page.locator(".ce-gallery-preview button").click();
            await page.locator(".ce-dialog .ce-danger").click();
            await page.waitForFunction(() => ed.layers.size === 0 && ed.backgroundImage);
            await frame();
            assert.equal(await page.evaluate(() => document.activeElement === ed.panel.focusTarget), true);
            await page.keyboard.press("Control+z");
            await frame();
            assert.equal(await page.evaluate(() => !!node.graph && !ed.disposed && ed.layers.size === 2), true);
            assert.ok(original === await page.evaluate(() => ed.canvas.toDataURL({ format: "png" })));
        });

        await t.test("gallery switching and failed preview leave the canvas untouched", async () => {
            await reset();
            const endpoint = "**/funcode/canvas_list";
            const imageURL = /\/view\?filename=canvas_\d+\.png.*subfolder=FunCodeCanvas/;
            const files = ["canvas_1700000000000.png", "canvas_1750000000000.png"];
            const img = await page.evaluate(() => image(800, 400, "#114488"));
            let available = false;
            await page.route(endpoint, route => route.fulfill({ json: { files: files.map(f => "FunCodeCanvas/" + f) } }));
            await page.route(imageURL, route => {
                if (!available && route.request().url().includes(files[0])) return route.fulfill({ status: 404 });
                return route.fulfill({ contentType: "image/png", body: Buffer.from(img.split(",")[1], "base64") });
            });
            try {
                await button("gallery").click();
                const gallery = page.locator(".ce-gallery");
                await gallery.locator(".ce-gallery-preview button:enabled").waitFor();
                assert.equal(await gallery.locator(".ce-gallery-meta span").innerText(), files[1]);
                const other = gallery.getByRole("button", { name: "预览 " + files[0] });
                await other.click();
                await gallery.getByText("图片读取失败", { exact: false }).waitFor();
                assert.ok(await gallery.locator(".ce-gallery-preview button").isDisabled());
                available = true;
                await other.click();
                await gallery.locator(".ce-gallery-preview button:enabled").waitFor();
                assert.equal(await gallery.locator(".ce-gallery-meta span").innerText(), files[0]);
                assert.equal(await gallery.locator(".ce-gallery-meta small").innerText(), "800 × 400");
                await other.locator("img").evaluate(img => img.decode());
                await page.keyboard.press("Escape");
                await gallery.waitFor({ state: "hidden" });
                assert.deepEqual(await page.evaluate(() => [ed.layers.size, ed.canvas.width, ed.history.index]), [2, 1024, 0]);
            } finally {
                await page.unroute(endpoint);
                await page.unroute(imageURL);
            }
        });

        await t.test("text edits, layer order, hide, lock, opacity and blend", async () => {
            await reset();
            const bounds = () => page.locator(".ce-stage").boundingBox();
            const before = await bounds();
            await button("add").click();
            await command("＋ 文字");
            await page.keyboard.insertText("暮色");
            await page.keyboard.press("Escape");
            await button("bold").click();
            await page.locator(".ce-size").selectOption("48");
            assert.deepEqual(await page.evaluate(() => [ed.selected.text, ed.selected.fontWeight,
                ed.selected.fontSize, ed.selected.isEditing]), ["暮色", "bold", 48, false]);
            assert.deepEqual(await bounds(), before);
            await button("down").click();
            await button("layers").click();
            const list = page.locator(".ce-menu-layers");
            assert.deepEqual(await list.locator(".ce-item button:first-child span").allTextContents(),
                ["overlay2", "暮色", "overlay1", "背景图"]);
            await list.getByText("overlay2", { exact: true }).click();
            await page.locator(".ce-percent input").fill("45");
            await page.locator(".ce-percent input").press("Enter");
            await page.locator(".ce-layer select").selectOption("multiply");
            await button("layer").click();
            await command("锁定图层");
            assert.deepEqual(await page.evaluate(() => {
                const o = ed.layers.get(2);
                return [o.opacity, o.globalCompositeOperation, o.locked, o.selectable, !!ed.selected];
            }), [0.45, "multiply", true, false, false]);
            await button("layers").click();
            await list.getByRole("button", { name: "解锁图层" }).click();
            await list.getByRole("button", { name: "隐藏图层" }).first().click();
            assert.equal(await page.evaluate(() => ed.layers.get(2).visible), false);
            await list.getByRole("button", { name: "显示图层" }).click();
            await list.getByText("overlay2", { exact: true }).click();
            assert.equal(await page.evaluate(() => ed.selected.layerId), 2);
            await button("file").click();
            await command("清空画布…");
            await page.getByRole("button", { name: "取消", exact: true }).click();
            assert.equal(await page.evaluate(() => ed.layers.size), 3);
            await button("file").click();
            await command("清空画布…");
            await page.locator(".ce-dialog .ce-danger").click();
            assert.equal(await page.evaluate(() => ed.isCanvasEmpty()), true);
            await button("undo").click();
            assert.deepEqual(await page.evaluate(() => ed.canvas.getObjects().map(x => x.layerId)), [1, 3, 2]);
        });

        await t.test("Delete and undo target only the focused editor, never the workflow", async () => {
            await reset();
            await page.evaluate(async () => {
                node.setSize([475, 555]);
                window.second = addNode("CanvasEditorFunCodeNode", 840, 135).canvasInstance;
                second.node.setSize([475, 555]);
                await second.applyCanvasData(data());
            });
            await frame();
            const point = await page.evaluate(() => {
                const r = second.canvas.upperCanvasEl.getBoundingClientRect();
                return [r.left + r.width * 640 / 1024, r.top + r.height * 450 / 1024];
            });
            await drag(...point, 13, 15);
            const counts = () => page.evaluate(() => [ed.layers.size, second.layers.size, appTest.graph._nodes.length,
                node.graph === appTest.graph, second.node.graph === appTest.graph]);
            await page.keyboard.press("Delete");
            assert.deepEqual(await counts(), [2, 1, 2, true, true]);
            await page.keyboard.press("Control+z");
            await frame();
            assert.deepEqual(await counts(), [2, 2, 2, true, true]);
            await page.keyboard.press("Control+Shift+z");
            await frame();
            assert.deepEqual(await counts(), [2, 1, 2, true, true]);
            await page.locator(".ce-root").first().locator("[data-action=add]").click();
            await command("＋ 文字");
            await page.keyboard.insertText("保留A");
            await page.keyboard.press("Backspace");
            assert.equal(await page.evaluate(() => ed.selected?.text), "保留");
            await page.keyboard.press("Escape");
            await page.keyboard.press("Backspace");
            assert.deepEqual(await counts(), [2, 1, 2, true, true]);
        });

        await t.test("multi-selection moves, deletes and undoes without using a stale single-layer target", async () => {
            await reset();
            const r = await page.locator(".upper-canvas").boundingBox();
            await drag(r.x + 5, r.y + 5, r.width - 15, r.height - 15);
            assert.equal(await page.evaluate(() => ed.canvas.getActiveObjects().length), 2);
            assert.ok(await field("left").isDisabled());
            await drag(r.x + r.width * 0.45, r.y + r.height * 0.45, 44, 32);
            await page.keyboard.press("Delete");
            assert.equal(await page.evaluate(() => ed.layers.size), 0);
            await page.keyboard.press("Control+z");
            const positions = () => page.evaluate(() => [...ed.layers.values()].map(o => [o.left, o.top]));
            const moved = await positions();
            assert.equal(moved.length, 2);
            assert.ok(Math.abs(moved[0][0] - (200 + 44 * 1024 / r.width)) < 2);
            assert.ok(Math.abs(moved[1][1] - (450 + 32 * 1024 / r.height)) < 2);
            await page.keyboard.press("Control+z");
            assert.deepEqual(await positions(), [[200, 280], [640, 450]]);
        });

        await t.test("warp on a full-size overlay, clipboard and JSON, graph zoom", async () => {
            await reset(false);
            await page.evaluate(async () => {
                await ed.applyCanvasData({
                    canvasSize: { width: 2048, height: 2048 }, background: null,
                    layers: [{ id: 1, image: image(512, 512, "red") }, { id: 2, image: image(2048, 2048, "#5495a0") }],
                });
            });
            await frame();
            await button("warp").click();
            const r = await page.locator(".upper-canvas").boundingBox();
            await drag(r.x + 7, r.y + 7, 44, 22);
            const corners = await page.evaluate(() => ed.selected.warpCorners);
            assert.ok(corners[0].x > -0.49 && corners[0].y > -0.49);
            assert.deepEqual(corners.slice(1), [{ x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }]);
            await page.keyboard.press("Escape");
            assert.ok(!await page.evaluate(() => !!ed.warpEditingObject));
            await button("transform").click();
            await command("复制本层参数");
            await pick("overlay1");
            await button("transform").click();
            await command("粘贴到本层");
            assert.deepEqual(await page.evaluate(() => ed.selected.warpCorners), corners);
            await button("transform").click();
            const [chooser] = await Promise.all([page.waitForEvent("filechooser"), command("导入参数文件")]);
            await chooser.setFiles({ name: "transform.json", mimeType: "application/json",
                buffer: Buffer.from(JSON.stringify({ type: "funcode-transform", version: 1, transform: { left: 111, angle: 33 } })) });
            await page.waitForFunction(() => ed.selected.left === 111);
            assert.equal(await page.evaluate(() => ed.selected.angle), 33);
            await button("transform").click();
            await command("还原四角");
            assert.ok(!await page.evaluate(() => !!ed.selected.warpCorners));
            for (const scale of [0.55, 1.3, 1]) {
                await page.evaluate(scale => appTest.canvas.ds.scale = scale, scale);
                await page.waitForFunction(() => {
                    const r = ed.canvas.upperCanvasEl.getBoundingClientRect();
                    return Math.abs(ed.selected.cornerSize * r.width / ed.canvasWidth - 10) < 0.1;
                });
            }
        });

        await t.test("expanded editing shares the original bitmap, wheel and pan only change the view", async () => {
            await reset();
            const png = () => page.evaluate(() => ed.canvas.toDataURL({ format: "png" }));
            const before = await png();
            await button("expand").click();
            await button("actual").click();
            await page.mouse.move(500, 500);
            await page.mouse.wheel(0, -200);
            await page.waitForFunction(() => ed.viewport.scale > 1);
            await page.keyboard.down("Space");
            await drag(530, 485, 41, 40);
            await page.keyboard.up("Space");
            assert.ok(await page.evaluate(() => ed.viewport.x > 30 && ed.viewport.y > 30));
            assert.ok(before === await png(), "view change must not modify export");
            await button("fit").click();
            await button("add").click();
            await command("＋ 文字");
            await page.keyboard.insertText("展开编辑");
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
            assert.equal(await page.locator(".ce-expanded").count(), 0);
            assert.equal(await page.evaluate(() => ed.selected.text), "展开编辑");
            assert.ok(before !== await png());
            await page.evaluate(() => node.setSize([235, 360]));
            await button("details").click();
            assert.equal(await page.locator(".ce-expanded .ce-text").isVisible(), true);
            await page.evaluate(() => appTest.graph.clear());
            await frame();
            assert.equal(await page.locator(".fc-ce").count(), 0);
        });

        await t.test("one click switches sidebar layers after typing text or a coordinate", async () => {
            await reset();
            await button("expand").click();
            await button("add").click();
            await command("＋ 文字");
            await page.keyboard.insertText("直接切层");
            const list = page.locator(".ce-list");
            await list.getByText("overlay1", { exact: true }).click();
            assert.equal(await page.evaluate(() => ed.selected.layerId), 1);
            await field("left").fill("123.5");
            await list.getByText("overlay2", { exact: true }).click();
            assert.deepEqual(await page.evaluate(() => [ed.selected.layerId, ed.layers.get(1).left]), [2, 123.5]);
            await button("expand").click();
        });

        async function connect(withBackground = true, width = 512, height = 384) {
            await reset(false);
            await page.evaluate(({ withBackground, width, height }) => {
                function source(w, h, color) {
                    const n = addNode("EmptyImage", 0, 30);
                    for (const [key, v] of Object.entries({ width: w, height: h, color })) {
                        n.widgets.find(w => w.name === key).value = v;
                    }
                    return n;
                }
                const data = addNode("CanvasDataFunCodeNode", 10, 450);
                if (withBackground) {
                    window.backdrop = source(width, height, 0x204060);
                    backdrop.connect(0, data, "bg_image");
                }
                window.overlay = source(128, 128, 0xff7700);
                overlay.connect(0, data, "overlay1");
                data.connect(0, node, "canvas_data");
                node.connect(0, addNode("PreviewImage", 1020, 80), 0);
            }, { withBackground, width, height });
            return queue(page, () => button("load").click());
        }

        await t.test("Load paints the visible portrait before any click, including on a second load", async () => {
            await connect(true, 941, 1672);
            // Read the displayed surface directly. toDataURL() uses a different canvas.
            const screen = () => page.evaluate(() => {
                const ctx = ed.canvas.lowerCanvasEl.getContext("2d");
                const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
                return [pixel(10, 10), pixel(470, 836)];
            });
            assert.deepEqual(await screen(), [[32, 64, 96, 255], [255, 119, 0, 255]]);
            await page.evaluate(() => backdrop.widgets.find(w => w.name === "color").value = 0x779933);
            await queue(page, () => button("load").click());
            assert.deepEqual(await screen(), [[119, 153, 51, 255], [255, 119, 0, 255]]);
        });

        await t.test("running keeps the final overlay deleted until an explicit reload", async () => {
            await connect(false);
            assert.equal(await page.evaluate(() => ed.layers.size), 1);
            await pick("overlay1");
            const sent = page.waitForResponse(r => r.url().endsWith("/funcode/canvas_export"));
            await page.keyboard.press("Delete");
            assert.ok((await sent).ok());
            await queue(page, () => page.evaluate(() => appTest.queuePrompt()));
            assert.equal(await page.evaluate(() => ed.isCanvasEmpty()), true);
            await queue(page, () => button("load").click());
            assert.equal(await page.evaluate(() => ed.layers.size), 1);
        });

        await t.test("partial queue, full queue output pixels, delayed sync, save and gallery", async () => {
            const partial = await connect();
            assert.ok(!Object.values(partial.prompt).some(n => n.class_type === "PreviewImage"));
            assert.deepEqual(await page.evaluate(() => [ed.canvas.width, ed.canvas.height, ed.layers.size]), [512, 384, 1]);
            let writes = 0;
            page.on("request", req => { if (req.url().endsWith("/funcode/canvas_export")) writes++; });
            await field("left").click();
            await page.keyboard.type("120", { delay: 70 });
            assert.equal(writes, 0);
            const sent = page.waitForResponse(r => r.url().endsWith("/funcode/canvas_export"));
            await page.keyboard.press("Enter");
            assert.ok((await sent).ok());
            assert.equal(writes, 1);
            await button("add").click();
            await command("＋ 文字");
            await page.keyboard.insertText("文字");
            await page.keyboard.press("Escape");
            await button("expand").click();
            await button("larger").click();
            const full = await queue(page, () => page.evaluate(() => appTest.queuePrompt()));
            const output = Object.values(full.outputs).find(o => o.images).images[0];
            const pixels = await page.evaluate(async info => {
                const img = new Image();
                img.src = "/api/view?" + new URLSearchParams({ filename: info.filename, type: info.type, subfolder: info.subfolder });
                await img.decode();
                const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
                ctx.drawImage(img, 0, 0);
                const rgba = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
                return [img.width, img.height, rgba(1, 1), rgba(120, 192), ed.layers.size];
            }, output);
            assert.deepEqual(pixels, [512, 384, [32, 64, 96, 255], [255, 119, 0, 255], 2]);
            const saved = page.waitForResponse(r => r.url().endsWith("/funcode/canvas_save"));
            await button("save").click();
            const path = (await (await saved).json()).path;
            assert.match(path, /^FunCodeCanvas\/canvas_\d+\.png$/);
            const filename = path.split("/").pop();
            const gallery = page.getByRole("dialog", { name: "合成图库" });
            const use = gallery.getByRole("button", { name: "用作新背景" });
            const preview = gallery.getByRole("button", { name: "预览 " + filename, exact: true });
            await page.locator(".ce-message").getByRole("button", { name: "查看图库" }).click();
            await gallery.locator(".ce-gallery-preview button:enabled").waitFor();
            assert.equal(await gallery.locator(".ce-gallery-meta span").innerText(), filename);
            assert.equal(await gallery.locator(".ce-gallery-meta small").innerText(), "512 × 384");
            assert.equal(await preview.getAttribute("aria-pressed"), "true");
            assert.deepEqual(await gallery.locator(".ce-gallery-image img").evaluate(img =>
                [img.naturalWidth, img.naturalHeight]), [512, 384]);
            assert.ok(await preview.evaluate(el => el.clientHeight >= el.scrollHeight));
            await use.click();
            await page.getByRole("dialog", { name: "替换画布" }).getByRole("button", { name: "取消" }).click();
            assert.ok(await gallery.isVisible());
            assert.equal(await page.evaluate(() => ed.layers.size), 2);
            await gallery.getByRole("button", { name: "关闭" }).click();
            await button("gallery").click();
            await preview.click();
            await use.click();
            const replaced = page.waitForResponse(r => r.url().endsWith("/funcode/canvas_export"));
            await page.locator(".ce-dialog .ce-danger").click();
            await page.waitForFunction(() => ed.layers.size === 0 && ed.backgroundImage);
            assert.ok((await replaced).ok());
            await queue(page, () => page.evaluate(() => appTest.queuePrompt()));
            assert.equal(await page.evaluate(() => ed.layers.size), 0);
            await button("undo").click();
            assert.equal(await page.evaluate(() => ed.layers.size), 2);
            await button("expand").click();
        });

        await t.test("load immediately after a policy change and restore workflow metadata", async () => {
            await connect();
            await field("left").fill("120");
            await page.keyboard.press("Enter");
            const values = () => page.evaluate(() => {
                const obj = ed.layers.get(1);
                return [obj.left, obj.width, obj.scaleX, ed.replacementPolicy];
            });
            for (const [policy, width, expected] of [
                ["保持显示尺寸", 256, [120, 256, 0.5, "preserve_visual_size"]],
                ["沿用缩放值", 192, [120, 192, 0.5, "preserve_transform"]],
                ["原尺寸居中", 128, [256, 128, 1, "reset"]],
            ]) {
                await page.evaluate(w => overlay.widgets.find(t => t.name === "width").value = w, width);
                const before = await values();
                await button("policy").click();
                const menu = page.locator(".ce-menu-policy");
                assert.match(await menu.innerText(), /同一上游.*不会立即载入/);
                assert.equal(await menu.locator("button small").count(), 3);
                assert.equal(await menu.locator('[aria-pressed="true"]').count(), 1);
                await command(policy);
                assert.deepEqual(await values(), [...before.slice(0, 3), expected[3]]);
                await queue(page, () => button("load").click());
                assert.deepEqual(await values(), expected);
            }
            const sent = page.waitForResponse(r => r.url().endsWith("/funcode/canvas_export"));
            await page.evaluate(() => ed.setCanvasSize(640, 480));
            assert.ok((await sent).ok());
            await page.evaluate(async () => {
                const workflow = structuredClone(appTest.graph.serialize());
                await appTest.loadGraphData(workflow);
                window.node = appTest.graph._nodes.find(n => n.type === "CanvasEditorFunCodeNode");
                window.ed = node.canvasInstance;
            });
            await page.waitForFunction(() => ed.layers.has(1));
            assert.deepEqual(await page.evaluate(() => [ed.canvasWidth, ed.canvasHeight,
                node.properties.overlayReplacementPolicy, node.properties.canvasBackgroundColor]),
                [640, 480, "reset", "#000000"]);
        });
        await t.test("a matching editor receipt reuses only the confirmed image and lost notifications recover", async () => {
            await connect();
            await field("left").fill("112");
            await page.keyboard.press("Enter");
            await page.waitForFunction(() => !!ed.confirmedRevision());
            const receipt = await page.evaluate(() => {
                window.requestsForCanvas = [];
                const fetch = ed.fetchRequest.bind(ed);
                ed.fetchRequest = (ticket, ...args) => {
                    requestsForCanvas.push(ticket ? "notification" : "poll");
                    // Drop the socket notification but keep HTTP available.
                    if (!ticket) return fetch(ticket, ...args);
                };
                return ed.confirmedRevision();
            });
            const run = () => queue(page, () => page.evaluate(() => appTest.queuePrompt()));
            const a = await run();
            const input = Object.values(a.prompt).find(n => n.class_type === "CanvasEditorFunCodeNode").inputs;
            assert.equal(input.canvas_revision, receipt);
            assert.ok(!await page.evaluate(() => requestsForCanvas.includes("notification")));
            const sample = outputs => page.evaluate(async info => {
                const img = new Image();
                img.src = "/api/view?" + new URLSearchParams(info);
                await img.decode();
                const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
                ctx.drawImage(img, 0, 0);
                return [...ctx.getImageData(112, 192, 1, 1).data];
            }, Object.values(outputs).find(o => o.images).images[0]);
            assert.deepEqual(await sample(a.outputs), [255, 119, 0, 255]);
            await page.evaluate(() => {
                ed.replacementPolicy = "preserve_transform";
                overlay.widgets.find(w => w.name === "color").value = 0x22de80;
                ed.scheduleExport();
            });
            await page.waitForFunction(() => !!ed.confirmedRevision());
            const b = await run();
            assert.deepEqual(await sample(b.outputs), [34, 222, 128, 255]);
            const seen = await page.evaluate(() => requestsForCanvas);
            assert.ok(seen.includes("notification") && seen.includes("poll"));
        });

        await t.test("a render failure reports the editor error and permits an immediate retry", async () => {
            await connect();
            await page.evaluate(() => {
                const exportImage = ed.paint.exportPNG.bind(ed.paint);
                ed.paint.exportPNG = () => {
                    ed.paint.exportPNG = exportImage;
                    throw new Error("模拟画布导出失败");
                };
                overlay.widgets.find(w => w.name === "color").value = 0x225588;
            });
            const run = () => page.evaluate(() => appTest.queuePrompt());
            const error = await queue(page, run, true);
            assert.equal(error.node_type, "CanvasEditorFunCodeNode");
            assert.equal(error.exception_type, "RuntimeError");
            assert.match(error.exception_message, /模拟画布导出失败/);
            await page.keyboard.press("Escape");
            await queue(page, run);
            assert.deepEqual(await page.evaluate(() => [
                ...ed.canvas.lowerCanvasEl.getContext("2d").getImageData(256, 192, 1, 1).data,
            ]), [34, 85, 136, 255]);
        });

        await require("./canvas_paint.cjs")(t,{ page, reset, frame, drag, button, command, pick, connect, queue });
        assert.deepEqual(errors, []);
    });
}
