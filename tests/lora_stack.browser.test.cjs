// Run only against an isolated ComfyUI with tests/lora_stack_fixture.py installed.
// The included example uses a tiny CPU MODEL source in place of its UNETLoader for execution.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const example = require("../workflows/LoRA_Stack_Model_Only_FunCode.json");
const url = process.env.FUNCODE_TEST_LORA_URL;
const type = "LoraStackModelOnlyFunCodeNode";
const blue = "A/Blue.safetensors", clip = "B/Clip.safetensors", sunset = "A/子目录/晚霞 v1.1.safetensors";

test("model endpoints accept only registered models and their associated previews", { skip: !url }, async () => {
    const get = (action, path, kind = "loras") =>
        fetch(url + "/api/funcode/models/" + action + "?" + new URLSearchParams({ path, kind }));
    for (const path of ["../test.pt", "C:/models/outside.pt", "A/Blue.jpg", "A/Blue.safetensors:stream"]) {
        assert.equal((await get("info", path)).status, 400);
    }
    assert.equal((await get("info", blue, "input")).status, 400);
    assert.equal((await get("info", "missing.pt")).status, 404);
    assert.equal((await get("video", blue)).status, 404);
    assert.equal((await get("thumbnail", "B/No preview.safetensors")).status, 204);
    const info = await (await get("info", clip)).json();
    assert.deepEqual(Object.keys(info).sort(), ["base", "modified", "size", "triggers", "video"]);
    assert.equal(info.video, true);
    assert.equal((await get("thumbnail", clip)).headers.get("content-type"), "image/jpeg");
});

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    const initialPalette = vue ? "dark" : "light";
    test("LoRA Stack · " + mode, { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1540, height: 1000 } });
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": initialPalette } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[type],
            type, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(async ({ example, type }) => {
            if (!LiteGraph.registered_node_types.FunCodeTinySource) throw new Error("Missing isolated test fixture");
            window.editor = window.comfyAPI.app.app;
            window.stackNode = () => editor.graph._nodes.find(n => n.comfyClass === type);
            window.reopen = async data => {
                await editor.loadGraphData(data);
                editor.canvas.ds.scale = 1;
                editor.canvas.ds.offset = [30, 0];
            };
            window.copies = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async text => window.copies.push(text),
            } });
            await reopen(example);
        }, { example, type });
        const host = page.locator(".funcode-lora-stack");
        const rows = host.locator(".row"), gallery = page.locator(".funcode-model-gallery");
        const preview = page.locator(".funcode-lora-preview");
        const read = () => page.evaluate(async () => {
            const n = stackNode();
            const { output, workflow } = await editor.graphToPrompt();
            const saved = workflow.nodes.find(o => o.type === n.comfyClass);
            return { width: n.size[0], height: n.size[1], saved: JSON.parse(saved.widgets_values[0]),
                config: JSON.parse(output[n.id].inputs.stack_config), auto: saved.properties.funcode_auto_height };
        });
        const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const switchPalette = async palette => {
            await page.evaluate(p => editor.extensionManager.setting.set("Comfy.ColorPalette", p), palette);
            await frame();
        };
        const checkPalette = async (locator, token) => {
            const [actual, expected] = await locator.evaluate((el, token) => {
                const reference = document.createElement("div");
                reference.style.backgroundColor = "var(" + token + ")";
                reference.style.color = "var(--fg-color)";
                document.body.append(reference);
                const colors = element => {
                    const css = getComputedStyle(element);
                    return [css.backgroundColor, css.color, css.colorScheme];
                };
                const result = [colors(el), colors(reference)];
                reference.remove();
                return result;
            }, token);
            assert.deepEqual(actual, expected);
            return actual;
        };
        const screenshot = async (suffix, clip) => {
            if (process.env.FUNCODE_SCREENSHOTS) {
                await page.screenshot({ path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-" + suffix + ".png", clip });
            }
        };
        const open = () => host.locator(".open").click();
        const close = () => gallery.locator('[data-action=close]').click();
        const card = path => gallery.locator('[data-filename="loras/' + path + '"]');
        const folder = name => gallery.locator('.folder[title="loras/' + name + '"]').click();
        const add = async path => {
            await card(path).click();
            await card(path).locator("[data-action=use]").click();
        };
        const copied = () => page.evaluate(() => copies.at(-1));
        const drag = async (x, y, dx, dy) => {
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + dx, y + dy, { steps: 8 });
            await page.mouse.up();
            await frame();
        };
        await host.waitFor();

        await t.test("empty stack follows the initial ComfyUI palette", async () => {
            await host.locator(".empty").waitFor();
            const [, , scheme] = await checkPalette(host.locator("section"), "--component-node-background");
            assert.equal(scheme, initialPalette);
            await checkPalette(host.locator("header"), "--node-header");
        });

        await t.test("example wiring, only model and stack sockets and no prompt field", async () => {
            assert.equal(await host.locator("textarea, input[type=text]").count(), 0);
            const meta = await page.evaluate(async () => {
                const n = stackNode();
                const { output } = await editor.graphToPrompt();
                return { ports: n.inputs.filter(i => !i.widget).map(i => i.name), outputs: n.outputs.map(o => o.name),
                    model: output[n.id].inputs.model, trigger: output[3].inputs.source, tags: output[4].inputs.source };
            });
            assert.deepEqual(meta, { ports: ["model", "lora_stack"], outputs: ["model", "trigger_word", "loaded_loras"],
                model: ["1", 0], trigger: ["2", 1], tags: ["2", 2] });
            assert.equal((await read()).config.rows.length, 0);
            assert.equal((await read()).width, 560);
            await page.evaluate(() => {
                editor.graph.remove(editor.graph.getNodeById(1));
                const source = LiteGraph.createNode("FunCodeTinySource");
                source.pos = [90, 150];
                editor.graph.add(source);
                source.connect(0, stackNode(), 0);
            });
        });

        await t.test("virtual gallery, nested counts, directory and global filtering, refresh and remember", async () => {
            await open();
            await card(blue).waitFor();
            assert.ok((await gallery.locator(".funcode-gallery-card").count()) < 60);
            assert.equal(await gallery.locator("#total").textContent(), "125 个模型");
            assert.equal(await gallery.locator("#settings").isDisabled(), true);
            await gallery.locator('.folder[title="loras/A/"]').click();
            assert.equal(await gallery.locator("#total").textContent(), "2 个模型");
            await gallery.locator('.folder[title="loras/A/子目录/"]').click();
            assert.equal(await gallery.locator("#total").textContent(), "1 个模型");
            const search = gallery.locator("input[type=search]");
            await search.fill("BLUE");
            await gallery.getByText("没有匹配的模型", { exact: true }).waitFor();
            await gallery.locator("#scope").selectOption("all");
            await card(blue).waitFor();
            assert.equal(await gallery.locator(".funcode-gallery-card").count(), 2);
            await search.fill("");
            await card(sunset).waitFor();
            await close();
            await open();
            await card(sunset).waitFor();
            assert.match(await gallery.locator("#location").textContent(), /子目录/);
            await gallery.locator('.folder[title="loras/"]').click();
            await gallery.locator('[data-action=refresh]').click();
            await card(blue).waitFor();
        });

        await t.test("full viewport, proportional slider, saved size and visible scroll anchor", async () => {
            const dialog = gallery.locator("dialog");
            const size = gallery.locator("#size"), reset = gallery.locator("#reset-size");
            const viewport = gallery.locator("#viewport");
            assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width: 1540, height: 1000 });
            assert.ok((await size.boundingBox()).x < (await gallery.locator("#added").boundingBox()).x);
            assert.equal(await size.inputValue(), "100");
            const base = await card(blue).boundingBox();
            assert.equal(base.height, 268);
            await size.press("Home");
            await frame();
            const small = await card(blue).boundingBox();
            assert.equal(await reset.textContent(), "75%");
            assert.ok(Math.abs(small.width - base.width * 0.75) < 0.05);
            assert.equal(small.height, base.height * 0.75);
            await viewport.evaluate(el => { el.scrollTop = 850; });
            await frame();
            const anchor = await viewport.evaluate(el => Array.from(el.querySelectorAll("[data-filename]"))
                .find(card => card.getBoundingClientRect().bottom > el.getBoundingClientRect().top).dataset.filename);
            await size.press("End");
            await frame();
            const retained = gallery.locator('[data-filename="' + anchor + '"]');
            const large = await retained.boundingBox();
            assert.equal(await reset.textContent(), "175%");
            assert.ok(Math.abs(large.width - base.width * 1.75) < 0.05);
            assert.equal(large.height, base.height * 1.75);
            assert.ok(large.y + large.height > (await viewport.boundingBox()).y);
            assert.equal(await viewport.evaluate(el => el.scrollWidth - el.clientWidth), 0);
            await close();
            await open();
            await retained.waitFor();
            assert.equal(await size.inputValue(), "175");
            await reset.click();
            assert.equal(await size.inputValue(), "100");
            await frame();
            await viewport.evaluate(el => { el.scrollTop = 2250; });
            await frame();
            const bar = await size.boundingBox();
            const x = bar.x + 8 + (bar.width - 16) / 4, y = bar.y + bar.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(bar.x + bar.width - 1, y, { steps: 14 });
            await page.mouse.move(bar.x + 1, y, { steps: 16 });
            await page.mouse.move(x, y, { steps: 5 });
            await page.mouse.up();
            await frame();
            assert.equal(await size.inputValue(), "100");
            assert.ok(Math.abs(await viewport.evaluate(el => el.scrollTop) - 2250) < 2);
            await folder("");
            await card(blue).waitFor();
            for (const [width, height] of [[780, 650], [1920, 1080], [1540, 1000]]) {
                await page.setViewportSize({ width, height });
                await frame();
                assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width, height });
                assert.equal(await viewport.evaluate(el => el.scrollWidth - el.clientWidth), 0);
                const box = await card(blue).boundingBox();
                assert.ok(box.width < box.height);
            }
        });

        await t.test("checkpoint and embedding tabs preview and copy but never add", async () => {
            await gallery.locator('[data-tab="checkpoints"]').click();
            for (const kind of ["checkpoints", "diffusion_models"]) {
                const entry = gallery.locator('[data-filename="' + kind + '/Base/Scene.safetensors"]');
                await entry.click();
                assert.equal(await entry.locator(".confirm").isVisible(), false);
                await entry.locator("[data-action=copy]").click();
                assert.equal(await copied(), "Scene");
            }
            await gallery.locator('[data-tab="embeddings"]').click();
            const embedding = gallery.locator('[data-filename="embeddings/Test/Token.safetensors"]');
            await embedding.locator("[data-action=copy]").click();
            assert.equal(await copied(), "embedding:Test/Token");
            assert.equal(await rows.count(), 0);
            await gallery.locator('[data-tab="loras"]').click();
        });

        await t.test("video first frame and hover playback, fallback picture, confirmation and duplicate guard", async () => {
            await card(clip).locator("img").waitFor();
            await card(clip).hover();
            await card(clip).locator("video:visible").waitFor();
            assert.ok(await card(clip).locator("video").evaluate(v => v.loop && v.muted && !v.paused &&
                getComputedStyle(v).objectFit === "cover" && v.offsetHeight === v.closest("[data-filename]").clientHeight));
            await card("B/Blue.safetensors").locator("img").waitFor();
            await gallery.locator("#order").selectOption("desc");
            await card(sunset).waitFor();
            assert.equal(await gallery.locator(".funcode-gallery-card").first().getAttribute("data-filename"), "loras/" + sunset);
            await card(sunset).locator("[data-action=copy]").click();
            assert.equal(await copied(), "<lora:A/子目录/晚霞 v1.1:1>");
            assert.equal(await gallery.locator("video").count(), 0);
            await gallery.locator("#order").selectOption("asc");
            await card(blue).click();
            await card(blue).locator("[data-action=cancel]").click();
            assert.equal(await rows.count(), 0);
            await add(blue);
            await card(blue).click();
            assert.equal(await card(blue).locator(".confirm").isVisible(), false);
            assert.equal(await rows.count(), 1);
            await add(clip);
            assert.ok(await card(blue).locator(".added").isVisible());
            assert.ok(await card(blue).evaluate(el => {
                const q = selector => el.querySelector(selector);
                const tag = q(".added"), caption = q(".filename"), img = q(".art img");
                const glass = [...el.querySelectorAll(".filename,.tools b,.tools button")];
                return img.offsetWidth === el.clientWidth && img.offsetHeight === el.clientHeight &&
                    getComputedStyle(img).objectFit === "cover" && caption.offsetHeight === 39 &&
                    caption.offsetTop + caption.offsetHeight === el.clientHeight &&
                    glass.length === 5 && glass.every(part => getComputedStyle(part).backdropFilter.includes("blur(")) &&
                    tag.offsetTop + tag.offsetHeight < caption.offsetTop && getComputedStyle(tag).fontWeight === "700";
            }));
            await card("B/Blue.safetensors").click();
            if (process.env.FUNCODE_SCREENSHOTS) await gallery.locator("output").waitFor({ state: "hidden" });
            await screenshot("gallery");
            await card("B/Blue.safetensors").locator("[data-action=cancel]").click();
            await folder("A/");
            await add(sunset);
            await folder("");
            await gallery.locator("#added input").check();
            await frame();
            assert.equal(await gallery.locator(".funcode-gallery-card").count(), 3);
            await close();
            await frame();
            assert.equal(await rows.count(), 3);
            assert.deepEqual(await rows.first().evaluate(el => [
                el.offsetHeight, el.querySelector(".thumb").offsetWidth, el.querySelector(".thumb").offsetHeight,
                el.querySelector(".weight").offsetHeight, el.querySelector("[type=checkbox]").offsetHeight,
                el.querySelector(".actions button").offsetHeight, el.querySelector("[data-action=drag]").offsetHeight,
            ]), [46, 42, 42, 23, 13, 20, 30]);
            assert.equal(await host.locator("header").evaluate(el => el.offsetHeight), 31);
            assert.equal(await host.locator(".content").evaluate(el => el.clientHeight), 3 * 46 + 6);
            assert.deepEqual((await read()).config.rows.map(r => r.path), [blue, clip, sunset]);
        });

        await t.test("live palette changes reach rows, controls, open preview and gallery without changing the stack", async () => {
            const before = await read();
            const row = rows.first();
            const originalRow = await row.elementHandle();
            await row.hover();
            await preview.locator("img:visible").waitFor();
            const backgrounds = new Set();
            for (const palette of ["light", "dark", "nord", "solarized"]) {
                await switchPalette(palette);
                await checkPalette(host.locator("section"), "--component-node-background");
                await checkPalette(row.locator(".weight"), "--component-node-widget-background");
                await checkPalette(preview.locator(".popover"), "--comfy-menu-bg");
                backgrounds.add(await row.evaluate(el => getComputedStyle(el).backgroundColor));
            }
            assert.equal(backgrounds.size, 4);
            assert.ok(await originalRow.evaluate(el => el.isConnected));
            await open();
            await card(blue).waitFor();
            const checkGlass = async (locator, count, opacity) => {
                const layers = await locator.evaluateAll(elements => {
                    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
                    return elements.map(el => {
                        const css = getComputedStyle(el);
                        const icon = el.querySelector("svg");
                        ctx.clearRect(0, 0, 1, 1);
                        ctx.fillStyle = css.backgroundColor;
                        ctx.fillRect(0, 0, 1, 1);
                        return {
                            rgba: [...ctx.getImageData(0, 0, 1, 1).data],
                            color: getComputedStyle(icon || el).color,
                            shadow: icon ? getComputedStyle(icon).filter : css.textShadow,
                        };
                    });
                });
                assert.equal(layers.length, count);
                for (const { rgba, color, shadow } of layers) {
                    // Allow for canvas rounding when reading a translucent pixel.
                    assert.ok([23, 23, 24, opacity * 255].every((v, i) => Math.abs(rgba[i] - v) <= 2));
                    assert.equal(color, "rgb(255, 255, 255)");
                    assert.ok(shadow.includes("rgb(23, 23, 24)"));
                }
            };
            const copy = card(blue).locator("[data-action=copy]");
            for (const palette of ["light", "dark", "nord", "solarized", initialPalette]) {
                await switchPalette(palette);
                await checkPalette(gallery.locator("dialog"), "--comfy-menu-bg");
                await gallery.locator("#location").hover();
                await checkGlass(card(blue).locator(".filename,.tools b,.tools button"), 5, 0.30);
                await checkGlass(card(clip).locator(".movie"), 1, 0.30);
                await copy.hover();
                await checkGlass(copy, 1, 0.48);
            }
            await close();
            assert.deepEqual(await read(), before);
        });

        await t.test("toggle, Solo restoration, steps, typed weight, copy current value", async () => {
            const all = host.locator("header input");
            const toggle = index => rows.nth(index).locator("input[type=checkbox]");
            await toggle(0).click();
            assert.equal(await all.evaluate(el => el.indeterminate), true);
            await toggle(0).click({ modifiers: ["Alt"] });
            assert.equal((await read()).config.solo, blue);
            assert.equal(await toggle(0).isChecked(), true);
            assert.equal(await toggle(1).isChecked(), false);
            await host.locator(".solo").click();
            assert.equal(await toggle(0).isChecked(), false);
            assert.equal(await toggle(1).isChecked(), true);
            await all.click();
            assert.ok((await read()).config.rows.every(row => row.enabled));
            await all.click();
            assert.ok((await read()).config.rows.every(row => !row.enabled));
            await all.click();
            const first = rows.first();
            await first.locator("[data-action=minus]").click();
            await first.locator("[data-action=plus]").click({ modifiers: ["Shift"] });
            await first.locator("[data-action=minus]").click({ modifiers: ["Control"] });
            assert.equal((await read()).config.rows[0].weight, 0.59);
            const weight = first.locator("input[type=number]");
            await weight.dblclick();
            assert.equal((await read()).config.rows[0].weight, 1);
            await weight.fill("-0.35");
            await weight.press("Enter");
            await first.locator("[data-action=copy]").click();
            assert.equal(await copied(), "<lora:A/Blue:-0.35>");
            assert.deepEqual((await read()).config, (await read()).saved);
        });

        await t.test("hover preview keeps 325px, stops on leave, and dragging reorders saved data", async () => {
            await rows.nth(1).hover();
            await preview.locator("video:visible").waitFor();
            assert.equal(Math.round((await preview.locator("video").boundingBox()).height), 325);
            assert.match(await preview.locator(".words").textContent(), /light, Clip/);
            assert.ok(await rows.evaluateAll(list => list.every(row => row.querySelector("img").naturalWidth > 0)));
            const b = await host.boundingBox(), pop = await preview.boundingBox();
            await screenshot("stack", { x: b.x - 25, y: Math.max(0, pop.y - 10),
                width: pop.x + pop.width - b.x + 35, height: pop.height + 20 });
            const handle = await rows.first().locator("[data-action=drag]").boundingBox();
            await drag(handle.x + 7, handle.y + 8, 0, 103);
            assert.equal(await preview.count(), 0);
            assert.deepEqual((await read()).config.rows.map(r => r.path), [clip, sunset, blue]);
        });

        await t.test("real native CPU queue, model weights and external overrides reach PreviewAny", async () => {
            await page.evaluate(() => {
                const source = editor.graph._nodes.find(n => n.comfyClass === "FunCodeTinySource");
                source.connect(1, stackNode(), 1);
            });
            const run = async tags => {
                await page.evaluate(async () => {
                    window.outputs = {};
                    for (const i of [3, 4]) {
                        const node = editor.graph.getNodeById(i);
                        const executed = node.onExecuted;
                        node.onExecuted = function (data) {
                            window.outputs[i] = data.text[0];
                            return executed?.apply(this, arguments);
                        };
                    }
                    await editor.queuePrompt(0, 1);
                });
                await page.waitForFunction(tags => window.outputs[4] === tags, tags);
            };
            await run("<lora:B/Clip:1> <lora:A/子目录/晚霞 v1.1:1> <lora:A/Blue:-0.35>");
            assert.equal(await page.evaluate(() => outputs[3]), "light, Clip, 晚霞 v1.1, Blue");
            await host.locator(".external").waitFor();
            assert.match(await host.locator(".external").textContent(), /内部覆盖/);
            await rows.first().locator("[data-action=remove]").click();
            await run("<lora:B/Clip:-0.25> <lora:A/子目录/晚霞 v1.1:1> <lora:A/Blue:-0.35>");
            await page.evaluate(() => stackNode().disconnectInput(1));
            assert.equal(await host.locator(".external").isVisible(), false);
        });

        await t.test("manual resize, workflow reopen, duplicate a node with independent switch state", async () => {
            const [x, y] = await page.evaluate(() => {
                const n = stackNode();
                const box = document.querySelector('[data-node-type="LoraStackModelOnlyFunCodeNode"]')?.getBoundingClientRect();
                const origin = editor.canvas.canvas.getBoundingClientRect();
                return [box?.right ?? origin.x + 30 + n.pos[0] + n.size[0], box?.bottom ?? origin.y + n.pos[1] + n.size[1]];
            });
            const old = await read();
            await drag(x - 6, y - 6, 55, 135);
            const resized = await read();
            assert.ok(resized.height > old.height + 90 && resized.width > old.width + 35);
            await rows.first().locator("[data-action=minus]").click();
            await rows.first().locator("input[type=checkbox]").click({ modifiers: ["Alt"] });
            const before = await read();
            assert.equal(before.height, resized.height);
            assert.equal(before.auto, false);
            assert.equal(before.config.solo, sunset);
            await page.evaluate(() => reopen(structuredClone(editor.graph.serialize())));
            await host.waitFor();
            assert.deepEqual(await read(), before);
            const clone = await page.evaluate(() => {
                const copy = stackNode().clone();
                copy.pos = [160, 600];
                editor.graph.add(copy);
                window.duplicate = copy;
                return JSON.parse(copy.widgets[0].value);
            });
            assert.deepEqual(clone, before.config);
            await page.evaluate(() => {
                duplicate.widgets[0].value = "{}";
                editor.graph.remove(duplicate);
            });
            await frame();
            assert.deepEqual(await read(), before);
        });

        await t.test("missing model can be relocated without losing weight or order", async () => {
            await page.evaluate(() => {
                const w = stackNode().widgets[0];
                const data = JSON.parse(w.value);
                data.solo = null;
                data.rows[0].path = "lost.safetensors";
                w.value = JSON.stringify(data);
            });
            await rows.first().locator("[data-action=replace]").click();
            await add(clip);
            assert.equal(await gallery.count(), 0);
            assert.equal((await read()).config.rows[0].weight, 0.5);
            assert.equal((await read()).config.rows[0].path, clip);
            await rows.first().hover();
            await preview.waitFor();
            await page.evaluate(() => editor.graph.remove(stackNode()));
            await frame();
            assert.equal(await preview.count(), 0);
            assert.equal(await host.count(), 0);
        });

        await t.test("six compact rows before scrolling, saved auto-height and fixed preview at 80% zoom", async () => {
            await page.evaluate(type => {
                editor.graph.clear();
                const n = LiteGraph.createNode(type);
                n.pos = [280, 180];
                editor.graph.add(n);
            }, type);
            await open();
            await gallery.locator('.folder[title="loras/Set/"]').click();
            const heights = [];
            for (let i = 0; i < 7; i++) {
                await add("Set/Style 00" + i + ".safetensors");
                await frame();
                heights.push(await page.evaluate(() => stackNode().size[1]));
            }
            await close();
            assert.deepEqual(heights.map(h => h - heights[0]), [0, 46, 92, 138, 184, 230, 230]);
            const overflow = await host.locator(".content").evaluate(el => el.scrollHeight - el.clientHeight);
            assert.equal(overflow, 46);
            await page.evaluate(async () => {
                await reopen(structuredClone(editor.graph.serialize()));
                editor.canvas.ds.scale = 0.8;
            });
            await rows.first().waitFor();
            await frame();
            assert.equal((await read()).height, heights[6]);
            await rows.first().hover();
            await preview.locator("img:visible").waitFor();
            assert.equal(Math.round((await preview.locator("img").boundingBox()).height), 325);
            await host.locator(".content").evaluate(el => { el.scrollTop = 40; });
            await preview.waitFor({ state: "detached" });
        });
        assert.deepEqual(errors, []);
    });
}
