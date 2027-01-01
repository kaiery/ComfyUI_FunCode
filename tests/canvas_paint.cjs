// Executed in both the Classic and Nodes 2.0 runs of canvas_editor.browser.test.cjs.
const assert = require("node:assert/strict");

module.exports = async function painting(t, { page, reset, frame, drag, button, command, pick, connect, queue }) {
    const on = (fn, arg) => page.evaluate(fn, arg);
    const tool = key => page.locator('.ce-root [data-ink="' + key + '"]:visible').first();
    const setting = key => page.locator('.ce-root [data-setting="' + key + '"]:visible:not([type=range])').first();
    const at = (x, y) =>
        on(
            ([x, y]) => {
                const b = ed.viewport.bitmap.getBoundingClientRect();
                return [b.left + (b.width * x) / ed.canvasWidth, b.top + (b.height * y) / ed.canvasHeight];
            },
            [x, y]
        );
    const click = async (x, y) => page.mouse.click(...(await at(x, y)));
    const stroke = async (x, y, u, v) => {
        const a = await at(x, y),
            b = await at(u, v);
        await drag(...a, b[0] - a[0], b[1] - a[1]);
    };
    const pixel = (x, y) =>
        on(
            ([x, y]) => {
                ed.canvas.renderAll();
                return [...ed.canvas.lowerCanvasEl.getContext("2d").getImageData(x, y, 1, 1).data];
            },
            [x, y]
        );
    const png = () => on(() => ed.paint.exportPNG());
    const order = () => on(() => ed.canvas.getObjects().map(o => o.layerId));
    const enter = async (input, n) => {
        await input.fill(String(n));
        await input.press("Enter");
    };
    const add = async (expected, w, h) => {
        await button("add").click();
        await command("＋ 空层");
        const menu = page.locator(".ce-menu-newInk");
        assert.equal(await menu.locator("select").first().locator("option:checked").innerText(), expected);
        if (w) {
            await menu.getByLabel("图层宽度").fill(String(w));
            await menu.getByLabel("图层高度").fill(String(h));
            assert.equal(await menu.getByLabel("图层尺寸").inputValue(), "custom");
        }
        await command("创建并绘制");
        await frame();
        assert.ok(await on(() => ed.paint.current === ed.selected && !!ed.selected?.ink));
    };
    const path = async points => {
        await tool("pen").click();
        for (const p of [...points, points[0]]) await click(...p);
        assert.ok(await on(() => ed.paint.paths.ready));
    };
    const white = [255, 255, 255, 255],
        blue = [32, 64, 96, 255];

    await t.test("paint · separate base, owner + 1, pass through opaque ink, unlink and restore order", async () => {
        await reset();
        await click(50, 50);
        assert.ok(await on(() => ed.backgroundSelected && !ed.backgroundImage.evented));
        await add("底图");
        assert.deepEqual(await order(), [3, 1, 2]);
        await stroke(65, 120, 365, 120);
        assert.deepEqual(await pixel(175, 120), white);
        await tool("done").click();
        await click(200, 280);
        await add("overlay1", 240, 256);
        assert.deepEqual(await order(), [3, 1, 4, 2]);
        await enter(setting("size"), 48);
        await click(200, 280);
        assert.deepEqual(await pixel(200, 280), white);
        await button("up").click();
        await tool("done").click();
        await stroke(200, 280, 420, 310);
        assert.deepEqual(await order(), [3, 1, 2, 4]);
        assert.deepEqual(await pixel(420, 310), white);
        assert.deepEqual(await pixel(175, 120), white);
        assert.equal(await on(() => ed.selected.layerId), 1);
        await on(() => {
            ed.selected.set({ scaleX: 2, scaleY: 1.5, angle: 35, flipX: true });
            ed.commit(ed.selected);
        });
        assert.ok(await on(() => ed.layers.get(4).getElement().width >= 480));
        const before = await png();
        await pick("绘画层 2");
        await tool("inkLink").click();
        await page.getByLabel("跟随图层", { exact: true }).selectOption({ label: "overlay2" });
        await command("应用");
        assert.equal(await on(() => ed.selected.ink.owner), 2);
        assert.deepEqual(await pixel(420, 310), white);
        await page.keyboard.press("Control+z");
        assert.ok(before === (await png()));
        await pick("overlay1");
        await page.keyboard.press("Delete");
        assert.equal(await on(() => ed.layers.get(4).ink.owner), null);
        assert.deepEqual(await pixel(420, 310), white);
        await page.keyboard.press("Control+z");
        assert.equal(await on(() => ed.layers.get(4).ink.owner), 1);
        assert.ok(before === (await png()));
    });

    await t.test("paint · upper layers disappear only in the painting preview and return on exit", async () => {
        await reset();
        const orange = [255, 119, 0, 255],
            green = [34, 102, 51, 255];
        // Read the actual display after a frame. Forcing renderAll() here would
        // conceal a missing refresh when entering or leaving drawing mode.
        const screen = async (x, y, zoomed = false) => {
            await frame();
            return on(
                ([x, y, zoomed]) => {
                    const fine = ed.paint.surface.fine;
                    const el = zoomed ? fine : ed.canvas.lowerCanvasEl;
                    if (zoomed) {
                        if (fine.hidden) throw Error("Missing magnified preview");
                        const src = ed.viewport.bitmap.getBoundingClientRect(),
                            view = fine.getBoundingClientRect();
                        x = ((src.left + (x * src.width) / ed.canvasWidth - view.left) * fine.width) / view.width;
                        y = ((src.top + (y * src.height) / ed.canvasHeight - view.top) * fine.height) / view.height;
                    }
                    return [...el.getContext("2d").getImageData(x, y, 1, 1).data];
                },
                [x, y, zoomed]
            );
        };
        await pick("背景图");
        await add("底图");
        assert.deepEqual(await screen(200, 280), blue);
        await click(488, 530);
        await tool("done").click();
        await stroke(200, 280, 512, 512);
        await pick("绘画层 1");
        assert.deepEqual(await screen(488, 530), orange);
        assert.deepEqual(await screen(560, 500), green);
        const composite = await png();
        const snapshot = () => on(() => [ed.history.index, JSON.stringify(node.properties.canvasPainting)]);
        const before = await snapshot();
        await tool("resume").click();
        assert.deepEqual(await screen(488, 530), white);
        assert.deepEqual(await screen(560, 500), blue);
        assert.deepEqual(await snapshot(), before);
        assert.ok(composite === (await png()), "saving uses the whole stack");
        await button("layers").click();
        assert.equal(await page.locator(".ce-menu-layers .ce-paint-hidden").count(), 2);
        await page.keyboard.press("Escape");
        await tool("picker").click();
        await click(560, 500);
        assert.equal(await on(() => ed.paint.settings.color), "#204060");
        await button("expand").click();
        await on(() => ed.viewport.zoomTo(2));
        assert.deepEqual(await screen(488, 530, true), white);
        assert.deepEqual(await screen(560, 500, true), blue);
        await tool("done").click();
        assert.deepEqual(await screen(488, 530, true), orange);
        assert.deepEqual(await screen(560, 500, true), green);
        assert.deepEqual(await snapshot(), before);
        assert.equal(await page.locator(".ce-list .ce-paint-hidden").count(), 0);
        await button("expand").click();
        await page.keyboard.press("b");
        assert.deepEqual(await screen(488, 530), white);
        await button("up").click();
        assert.deepEqual(await screen(455, 460), orange, "the new lower layer must now be visible");
        assert.deepEqual(await screen(610, 460), blue);
        await page.keyboard.press("Control+z");
        assert.deepEqual(await screen(455, 460), blue);
        await page.keyboard.press("Escape");
        assert.deepEqual(await screen(488, 530), orange);
        await on(() => ed.toggleLayer(ed.layers.get(2), "visible"));
        await tool("resume").click();
        assert.deepEqual(await screen(488, 530), white);
        await pick("overlay1");
        assert.deepEqual(await screen(488, 530), orange);
        assert.deepEqual(await screen(610, 460), blue, "a manually hidden layer stays hidden");
        assert.equal(await on(() => ed.layers.get(2).visible), false);
    });

    await t.test("paint · single stroke alpha, eraser, clipping, resize anchors, undo, zoom and pan", async () => {
        await reset();
        await pick("背景图");
        await add("底图");
        await enter(setting("alpha"), 50);
        const a = await at(100, 140),
            b = await at(350, 140);
        await page.mouse.move(...a);
        await page.mouse.down();
        await page.mouse.move(...b, { steps: 8 });
        await page.mouse.move(...a, { steps: 8 });
        await page.mouse.up();
        const half = await pixel(190, 140);
        assert.ok(Math.abs(half[0] - 144) <= 1);
        await page.keyboard.press("e");
        await enter(setting("alpha"), 100);
        await click(190, 140);
        assert.deepEqual(await pixel(190, 140), blue);
        await page.keyboard.press("Control+z");
        assert.deepEqual(await pixel(190, 140), half);
        await page.keyboard.press("Control+Shift+z");
        assert.deepEqual(await pixel(190, 140), blue);
        await tool("inkSize").click();
        await page.getByLabel("图层宽度").fill("320");
        await page.getByLabel("固定右上", { exact: true }).click();
        await command("应用尺寸");
        assert.deepEqual(await pixel(305, 140), blue);
        await tool("inkSize").click();
        await page.getByLabel("图层尺寸").selectOption("canvas");
        await page.getByLabel("固定右上", { exact: true }).click();
        await command("应用尺寸");
        assert.deepEqual(await pixel(305, 140), half);
        await page.keyboard.press("b");
        await on(() => ed.viewport.zoomTo(2));
        await frame();
        const before = await png();
        await page.keyboard.down("Space");
        await drag(...(await at(512, 512)), 35, 16);
        await page.keyboard.up("Space");
        assert.ok(await on(() => ed.viewport.x > 20 && !!ed.paint.current));
        assert.ok(before === (await png()));
        await click(440, 520);
        assert.deepEqual(await pixel(440, 520), white);
        await on(() => ed.viewport.fit());
        await button("expand").click();
        await tool("done").click();
        await tool("resume").click();
        assert.equal(await on(() => ed.paint.current.ink.owner), 0);
        await page.keyboard.press("Escape");
        assert.equal(await on(() => ed.viewport.expanded && !ed.paint.current), true);
        await button("expand").click();
    });

    await t.test("paint · editable cubic paths, selection subtraction, fill, outside stroke and re-edit", async () => {
        await reset();
        await pick("背景图");
        await add("底图");
        const original = await png();
        await tool("pen").click();
        await stroke(380, 680, 460, 650);
        await click(680, 680);
        await click(680, 930);
        await click(380, 930);
        await click(380, 680);
        assert.ok(original === (await png()), "unconfirmed paths must not be exported");
        assert.ok(await on(() => ed.paint.paths.shapes[0].points[0][4] > 75));
        await page.keyboard.press("Control+z");
        assert.ok(await on(() => ed.paint.paths.open && ed.layers.size === 3));
        await page.keyboard.press("Control+Shift+z");
        assert.ok(await on(() => ed.paint.paths.ready));
        await stroke(680, 680, 740, 680);
        await click(680 + 30, 805);
        assert.equal(await on(() => ed.paint.paths.shapes[0].points.length), 5);
        await page.keyboard.press("Backspace");
        assert.equal(await on(() => ed.paint.paths.shapes[0].points.length), 4);
        await tool("selection").click();
        await command("从选区减去");
        await tool("paths").click();
        await command("矩形选区");
        await stroke(470, 750, 610, 850);
        await tool("fill").click();
        assert.deepEqual(await pixel(540, 800), blue);
        assert.deepEqual(await pixel(435, 820), white);
        const filled = await png();
        await button("layer").click();
        await command("编辑上次路径");
        assert.deepEqual(await pixel(435, 820), blue, "reveal the source while correcting a fill");
        assert.ok(filled === (await png()), "a pending path edit cannot change the output");
        await tool("outline").click();
        const menu = page.locator(".ce-menu-outline");
        await menu.getByLabel("粗细", { exact: true }).fill("20");
        await menu.getByLabel("描边对齐").selectOption("outside");
        await command("应用描边");
        // The top-left tangent bends the left edge. Probe the straight bottom
        // edge, 14 pixels out, to distinguish the chosen width from the default.
        assert.deepEqual(await pixel(480, 944), white);
        assert.deepEqual(await pixel(480, 925), blue);
        assert.deepEqual(await pixel(435, 820), blue);
        assert.equal(await on(() => ed.selected.ink.commands.length), 1);
        await page.keyboard.press("Control+z");
        assert.deepEqual(await pixel(435, 820), white);
        await page.keyboard.press("Control+z");
        assert.ok(original === (await png()));
        await path([
            [370, 650],
            [620, 650],
            [620, 875],
            [370, 875],
        ]);
        await tool("selection").click();
        await command("反向选择");
        await tool("fill").click();
        assert.deepEqual(await pixel(440, 750), blue);
        assert.deepEqual(await pixel(230, 740), white);
    });

    await t.test("paint · bucket samples original owner and freezes its mask, never fills through a barrier", async () => {
        await reset(false);
        await on(async () => {
            const c = document.createElement("canvas");
            c.width = c.height = 256;
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#204060";
            ctx.fillRect(0, 0, 256, 256);
            ctx.fillStyle = "#ff0000";
            ctx.fillRect(116, 0, 22, 256);
            await ed.applyCanvasData({ background: { id: 0, image: c.toDataURL() }, layers: [] });
        });
        await click(45, 128);
        await add("底图");
        await tool("bucket").click();
        assert.equal(await setting("source").inputValue(), "owner");
        await click(45, 128);
        assert.deepEqual(await pixel(40, 128), white);
        assert.deepEqual(await pixel(128, 128), [255, 0, 0, 255]);
        assert.deepEqual(await pixel(222, 128), blue);
        await tool("continuous").click();
        await click(45, 128);
        assert.deepEqual(await pixel(222, 128), white);
        await page.keyboard.press("Control+z");
        assert.deepEqual(await pixel(222, 128), blue);
        await on(() => ed.applyCanvasData({ background: { id: 0, image: image(256, 256, "#222222") }, layers: [] }));
        assert.deepEqual(await pixel(45, 128), white);
        assert.deepEqual(await pixel(222, 128), [34, 34, 34, 255]);
    });

    await t.test("paint · resize layout, warp inverse, flips and text attachments", async () => {
        await reset();
        await pick("overlay1");
        await on(() => {
            ed.selected.set({
                left: 490,
                top: 480,
                scaleX: 2.3,
                scaleY: 1.7,
                angle: 40,
                flipY: true,
                warpCorners: [
                    { x: -0.35, y: -0.55 },
                    { x: 0.5, y: -0.4 },
                    { x: 0.75, y: 0.6 },
                    { x: -0.4, y: 0.6 },
                ],
            });
            ed.commit(ed.selected);
        });
        await add("overlay1");
        await enter(setting("size"), 40);
        await click(450, 456);
        assert.ok((await pixel(450, 456))[2] > 200);
        const before = await png();
        for (const width of [640, 510, 430, 372, 320]) {
            await on(width => node.setSize([width, 675]), width);
            await frame();
            for (const key of ["brush", "pen", "bucket"]) {
                await on(k => ed.paint.setTool(k), key);
                assert.ok(
                    await on(() => {
                        const r = ed.panel.controls;
                        return (
                            r.scrollWidth <= r.clientWidth + 1 &&
                            [...r.querySelectorAll(".ce-paint button")].every(
                                b => !b.offsetWidth || b.scrollWidth <= b.clientWidth + 2
                            )
                        );
                    }),
                    "tools overflowed " + width + " · " + key
                );
            }
        }
        assert.ok(before === (await png()));
        await button("add").click();
        await command("＋ 文字");
        await page.keyboard.insertText("标注");
        await page.keyboard.press("Escape");
        await add("文字 · 标注");
        assert.equal(await on(() => ed.paint.owner(ed.selected).text), "标注");
        await tool("done").click();
        await pick("标注");
        await on(() => {
            ed.selected.left += 32;
            ed.commit(ed.selected);
        });
        assert.ok(await on(() => Math.abs(ed.layers.get(5).left - ed.selected.left) < 0.01));
    });

    await t.test("paint · solid and translucent fills across warp mesh seams", async () => {
        await reset();
        await on(() => {
            ed.selected.set({
                left: 502,
                top: 506,
                scaleX: 2.65,
                scaleY: 2.65,
                warpCorners: [
                    { x: -0.47, y: -0.45 },
                    { x: 0.47, y: -0.38 },
                    { x: 0.38, y: 0.42 },
                    { x: -0.32, y: 0.47 },
                ],
            });
            ed.commit(ed.selected);
        });
        await add("overlay2");
        await tool("pen").click();
        await tool("selection").click();
        await command("全选本层");
        await tool("fill").click();
        for (const [opacity, expected] of [
            [100, 255],
            [50, 145],
        ]) {
            await enter(page.locator(".ce-layer .ce-percent input"), opacity);
            const maxError = await on(expected => {
                ed.canvas.renderAll();
                const rgba = ed.canvas.lowerCanvasEl.getContext("2d").getImageData(400, 400, 200, 200).data;
                let maximum = 0;
                for (let i = 0; i < rgba.length; i += 4) maximum = Math.max(maximum, Math.abs(rgba[i] - expected));
                return maximum;
            }, expected);
            assert.ok(maxError <= 8, "unwanted lines along triangles at " + opacity + "%");
        }
    });

    await t.test("paint · standalone empty layer, free lasso and editable workflow round trip", async () => {
        await reset(false);
        await add("不跟随");
        assert.deepEqual(await on(() => [ed.selected.getElement().width, ed.selected.getElement().height]), [1, 1]);
        const original = await png();
        await tool("paths").click();
        await command("自由套索");
        await page.mouse.move(...(await at(85, 90)));
        await page.mouse.down();
        for (const end of [
            [370, 65],
            [404, 230],
            [168, 385],
            [90, 258],
        ]) {
            await page.mouse.move(...(await at(...end)), { steps: 7 });
        }
        await page.mouse.up();
        const points = await on(() => ed.paint.paths.shapes[0].points);
        assert.ok(points.length > 10);
        assert.ok(original === (await png()));
        await tool("done").click();
        assert.ok(await on(() => ed.paint.current && ed.paint.paths.ready), "keep the unapplied selection");
        await tool("fill").click();
        await tool("done").click();
        const filled = await png();
        assert.ok(original !== filled);
        assert.deepEqual(await pixel(220, 220), white);
        await on(async () => {
            const flow = structuredClone(appTest.graph.serialize());
            await appTest.loadGraphData(flow);
            window.node = appTest.graph._nodes.find(n => n.type === "CanvasEditorFunCodeNode");
            window.ed = node.canvasInstance;
        });
        await page.waitForFunction(() => ed.layers.size === 1);
        assert.ok(filled === (await png()));
        await pick("绘画层 1");
        await tool("resume").click();
        assert.equal(await on(() => ed.paint.current.ink.owner), null);
        assert.deepEqual(await on(() => ed.paint.current.ink.commands[0].selection.shapes[0].points), points);
        await tool("done").click();
    });

    await t.test("paint · true queue, no uploads, editable workflow reload with and without server slot", async () => {
        const unexpected = [];
        const watch = req => {
            if (/upload\/(image|mask)|clipspace|canvas_save/.test(req.url())) unexpected.push(req.url());
        };
        page.on("request", watch);
        try {
            await connect();
            await click(50, 70);
            await add("底图");
            await stroke(40, 70, 170, 70);
            await tool("done").click();
            await click(256, 192);
            await add("overlay1");
            await path([
                [205, 145],
                [300, 145],
                [300, 236],
                [205, 236],
            ]);
            await tool("outline").click();
            await command("应用描边");
            await tool("done").click();
            const original = await png();
            // Queue while editing the base. Both the orange overlay and its
            // white outline should disappear on screen but reach the output.
            await pick("绘画层 1");
            await tool("resume").click();
            assert.deepEqual(await pixel(256, 192), blue);
            assert.deepEqual(await pixel(256, 140), blue);
            const run = await queue(page, () => on(() => appTest.queuePrompt()));
            const output = Object.values(run.outputs).find(o => o.images).images[0];
            const colors = await on(async info => {
                const img = new Image();
                img.src = "/api/view?" + new URLSearchParams(info);
                await img.decode();
                const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
                ctx.drawImage(img, 0, 0);
                return [
                    [70, 70],
                    [256, 140],
                    [256, 192],
                ].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
            }, output);
            assert.deepEqual(colors, [white, white, [255, 119, 0, 255]]);
            assert.deepEqual(await pixel(256, 192), blue);
            assert.ok(original === (await png()));
            assert.ok(await on(() => !JSON.stringify(node.properties.canvasPainting).includes("data:image")));
            for (const cold of [false, true]) {
                if (cold) await page.route("**/api/funcode/canvas_payload?*", r => r.fulfill({ json: { payload: null } }));
                await on(async () => {
                    const flow = structuredClone(appTest.graph.serialize());
                    await appTest.loadGraphData(flow);
                    window.node = appTest.graph._nodes.find(n => n.type === "CanvasEditorFunCodeNode");
                    window.ed = node.canvasInstance;
                });
                if (cold) {
                    await page.waitForFunction(() => !!ed.pendingPainting);
                    await queue(page, () => button("load").click());
                    await page.unroute("**/api/funcode/canvas_payload?*");
                }
                await page.waitForFunction(() => ed.layers.size === 3);
                assert.ok(original === (await png()));
                assert.deepEqual(await order(), [2, 1, 3]);
                await pick("绘画层 2");
                await tool("resume").click();
                assert.equal(await on(() => ed.paint.current.ink.owner), 1);
                await tool("done").click();
            }
            assert.deepEqual(unexpected, []);
        } finally {
            page.off("request", watch);
        }
    });
};
