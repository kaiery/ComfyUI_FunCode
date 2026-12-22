// Opt-in only. Use a disposable ComfyUI with A.mp4 (144 frames @24), B.mp4 (300 @60),
// C.mp4 (portrait @24), and D.mkv (FFV1) in input. See video/Video_Compare_FunCode.md.
// This test runs LoadVideo and Video Compare on that instance. No models or output files.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const url = process.env.FUNCODE_TEST_COMPARE_URL;
const type = "VideoCompareFunCodeNode";
const hostSelector = ".funcode-video-compare";

for (const vue of [false, true]) {
    test("Video Compare · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1510, height: 1060 } });
        const errors = [];
        const prompts = [];
        page.setDefaultTimeout(12000);
        page.on("pageerror", error => errors.push(error.message));
        page.on("request", request => {
            if (request.method() === "POST" && request.url().endsWith("/prompt")) prompts.push(request.postDataJSON());
        });
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[type],
            type, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(type => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            app.canvas.ds.scale = 1;
            app.canvas.ds.offset = [0, 0];
            const n = LiteGraph.createNode(type);
            n.pos = [490, 170];
            app.graph.add(n);
            window.compareNode = () => app.graph._nodes.find(node => node.comfyClass === type);
        }, type);
        const host = page.locator(hostSelector);
        const inside = selector => host.locator(selector);
        const click = id => inside("#" + id).click();
        const key = name => page.keyboard.press(name);
        const state = () => host.evaluate(el => {
            const root = el.shadowRoot;
            const fields = [...root.querySelectorAll(".summary input")];
            const videos = [...root.querySelectorAll("video")];
            return {
                frames: fields.map(f => Number(f.value)), times: videos.map(v => v.currentTime),
                muted: videos.map(v => v.muted), paused: videos.map(v => v.paused),
                rates: videos.map(v => v.playbackRate), sources: videos.map(v => v.currentSrc),
                visible: [...root.querySelectorAll(".pane")].map(p => !p.hidden),
                divider: Number(root.querySelector("#handle").getAttribute("aria-valuenow")),
                zoom: root.querySelector("#zoom").value,
                size: [...compareNode().size], pos: [...compareNode().pos],
                flags: compareNode().widgets.filter(w => w.hidden).map(w => w.name),
            };
        });
        const exact = async (a, b) => {
            await page.waitForFunction(([a, b]) => {
                const root = document.querySelector(".funcode-video-compare")?.shadowRoot;
                return root && ["a", "b"].every((s, i) => {
                    const row = root.querySelector("#info-" + s);
                    const number = [a, b][i];
                    return (number == null || Number(row.querySelector("input").value) === number)
                        && row.querySelector(".quality").textContent === "源视频帧";
                });
            }, [a, b]);
        };
        const select = (side, value) => page.evaluate(([side, value]) => {
            const file = compareNode().widgets.find(w => w.name === "file_" + side);
            file.value = value;
            file.callback(value);
        }, [side, value]);
        const setFrame = async (side, number) => {
            const field = inside("#info-" + side + " input");
            await field.fill(String(number));
            await field.press("Enter");
        };
        const reopen = async () => {
            await page.evaluate(async () => {
                const app = window.comfyAPI.app.app;
                await app.loadGraphData(structuredClone(app.graph.serialize()));
                app.canvas.ds.scale = 1;
                app.canvas.ds.offset = [0, 0];
            });
            await host.waitFor();
        };
        const saveButton = kind => inside('[data-save="' + kind + '"]');
        const download = async (kind, points = [[0.5, 0.5]]) => {
            if (await inside("#exports").isHidden()) await click("capture");
            const pending = page.waitForEvent("download");
            await saveButton(kind).click();
            const file = await pending;
            const bytes = await readFile(await file.path());
            assert.equal(bytes.toString("ascii", 1, 4), "PNG");
            const details = await page.evaluate(async ([data, points]) => {
                const img = new Image();
                img.src = "data:image/png;base64," + data;
                await img.decode();
                const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
                const pixels = points.map(([x, y]) => {
                    ctx.drawImage(img, Math.floor(x * img.width), Math.floor(y * img.height), 1, 1, 0, 0, 1, 1);
                    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
                });
                return { pixels, size: [img.width, img.height] };
            }, [bytes.toString("base64"), points]);
            return { ...details, name: file.suggestedFilename(), bytes };
        };
        const checkSingle = async side => {
            const file = await download(side);
            const original = await inside("#pane-" + side + " img").evaluate(async img => {
                const response = await fetch(img.src);
                return Array.from(new Uint8Array(await response.arrayBuffer()));
            });
            assert.ok(file.bytes.equals(Buffer.from(original)), "Keep the precise PNG byte-for-byte");
            return file;
        };
        const drag = async (from, to) => {
            await page.mouse.move(...from);
            await page.mouse.down();
            await page.mouse.move(...to, { steps: 6 });
            await page.mouse.up();
        };
        const waitPlaying = () => page.waitForFunction(() => {
            const videos = document.querySelector(".funcode-video-compare").shadowRoot.querySelectorAll("video");
            return [...videos].every(v => !v.paused && v.currentTime > 0.05);
        });
        const checkAlignment = async () => {
            const [left, right] = await host.evaluate(el => {
                const stage = el.shadowRoot.querySelector("#stage").getBoundingClientRect();
                const box = el.closest("[data-node-type]")?.getBoundingClientRect();
                const { canvas, ds } = window.comfyAPI.app.app.canvas;
                const n = compareNode();
                const start = box?.left ?? canvas.getBoundingClientRect().left + (n.pos[0] + ds.offset[0]) * ds.scale;
                const end = box?.right ?? start + n.size[0] * ds.scale;
                return [stage.left - start, end - stage.right];
            });
            assert.ok(left >= -1 && right >= -1 && Math.abs(left - right) <= 1, "Player margins " + [left, right]);
            if (!vue) assert.ok(left <= 1 && right <= 1, "Classic preview should fill the node");
        };
        await host.waitFor();
        assert.equal(await page.locator('[data-node-type="' + type + '"]').count() > 0, vue);
        await t.test("gallery, single source and workflow reopen", async () => {
            await page.evaluate(() => compareNode().widgets.find(w => w.name === "Open Gallery A").callback());
            await page.locator('.funcode-video-gallery [data-source="recent"][aria-pressed="true"]').waitFor();
            await page.locator('.funcode-video-gallery [data-source="input"]').click();
            await page.locator('.funcode-gallery-card[data-filename="A.mp4"]').click();
            await inside("#info-a .quality").getByText("源视频帧", { exact: true }).waitFor();
            assert.deepEqual((await state()).visible, [true, false]);
            assert.ok(await inside("#heat").isDisabled());
            await click("capture");
            for (const kind of ["b", "split", "wipe", "heat"]) assert.ok(await saveButton(kind).isDisabled());
            assert.deepEqual((await checkSingle("a")).size, [640, 360]);
            await select("b", "B.mp4");
            await exact(0, 0);
            const initial = await state();
            await reopen();
            await exact(0, 0);
            assert.deepEqual((await state()).size, initial.size);
            assert.equal(await host.count(), 1);
            assert.equal(prompts.length, 0);
        });

        await t.test("resize handle remains usable, without clipping the player", async () => {
            const corner = () => page.evaluate(async () => {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const n = compareNode();
                const box = document.querySelector('[data-node-type="VideoCompareFunCodeNode"]')?.getBoundingClientRect();
                const origin = window.comfyAPI.app.app.canvas.canvas.getBoundingClientRect();
                return [box?.right ?? origin.x + n.pos[0] + n.size[0], box?.bottom ?? origin.y + n.pos[1] + n.size[1]];
            });
            const [x, y] = await corner();
            await checkAlignment();
            await drag([x - 6, y - 6], [x + 56, y + 74]);
            const [w, h] = await corner();
            assert.ok(w > x + 40 && h > y + 50);
            await checkAlignment();
            await drag([w - 6, h - 6], [w - 203, h - 202]);
            const [sx, sy] = await corner();
            assert.ok(sx < x && sy < y);
            await checkAlignment();
            assert.ok(await host.evaluate(el => {
                const root = el.shadowRoot;
                return ["header", "#transport", "footer"].every(name => {
                    const row = root.querySelector(name);
                    return row.scrollWidth <= row.clientWidth + 1;
                }) && root.querySelector("#stage").clientHeight >= 65;
            }));
            await drag([sx - 6, sy - 6], [x - 6, y - 6]);
        });

        await t.test("gallery changes update both references and stale frame responses are discarded", async () => {
            // Stub mutations only. Neither file is changed on disk.
            const route = "**/funcode/input_video/{rename,delete,restore}";
            await page.route(route, request => request.fulfill({ json: { filename: "C.mp4", token: "test", mtime: 20 } }));
            const selected = () => page.evaluate(() => compareNode().widgets
                .filter(w => w.name.startsWith("file_")).map(w => w.value));
            await select("b", "A.mp4");
            await exact(0, 0);
            await page.evaluate(() => compareNode().widgets.find(w => w.name === "Open Gallery B").callback());
            const card = name => page.locator('.funcode-gallery-card[data-filename="' + name + '"]');
            await card("A.mp4").hover();
            page.once("dialog", d => d.accept("C"));
            await card("A.mp4").locator('[data-action="rename"]').click();
            await card("A.mp4").waitFor({ state: "detached" });
            assert.deepEqual(await selected(), ["C.mp4", "C.mp4"]);
            await card("C.mp4").first().hover();
            page.once("dialog", d => d.accept());
            await card("C.mp4").first().locator('[data-action="delete"]').click();
            await page.locator('.funcode-video-gallery [data-action="restore"]').waitFor();
            assert.deepEqual(await selected(), ["", ""]);
            await page.locator('.funcode-video-gallery [data-action="restore"]').click();
            await page.locator('.funcode-video-gallery [data-action="restore"]').waitFor({ state: "hidden" });
            await page.locator('.funcode-video-gallery [data-action="close"]').click();
            await page.unroute(route);
            await select("a", "C.mp4");
            await select("a", "A.mp4");
            await select("b", "B.mp4");
            await exact(0, 0);
            assert.match((await state()).sources[0], /A.mp4/);
            assert.equal(prompts.length, 0);
        });

        await t.test("time, frame, offset, scrub and frame entry", async () => {
            await setFrame("a", 24);
            await exact(24, 60);
            await key("ArrowRight");
            await exact(25, 62);
            await key("Shift+ArrowLeft");
            await exact(15, 37);
            await setFrame("b", 90);
            await exact(36, 90);
            await click("settings");
            await inside("#sync").selectOption("frame");
            await exact(36, 36);
            await click("plus");
            await exact(36, 37);
            await inside("#offset").fill("-4");
            await key("Enter");
            await exact(36, 32);
            await click("close");
            await click("first");
            await exact(4, 0);
            await click("play");
            await waitPlaying();
            assert.deepEqual((await state()).rates, [1, 0.4]);
            await click("audio");
            await click("audio");
            assert.equal((await state()).rates[1], 0.4);
            await key("Space");
            await exact(null, null);
            const { frames } = await state();
            assert.equal(frames[0], frames[1] + 4);
            await click("audio");
            await click("settings");
            await inside("#offset").fill("500");
            await key("Enter");
            assert.ok(await inside("#play").isDisabled());
            assert.ok(await inside("#heat").isDisabled());
            assert.ok(await inside("#capture").isDisabled());
            await click("reset");
            await inside("#sync").selectOption("time");
            await click("close");
            await click("last");
            await exact(119, 299);
            const bar = await inside("#progress").boundingBox();
            await drag([bar.x + bar.width - 6, bar.y + 8], [bar.x + bar.width * 0.4, bar.y + 8]);
            await exact(null, null);
            assert.ok(Math.abs((await state()).frames[0] - 48) < 2);
        });

        await t.test("precise PNGs follow source frames, visible wipe, zoom, axis and swap", async () => {
            await setFrame("a", 12);
            await exact(12, 30);
            const a = await checkSingle("a"), b = await checkSingle("b");
            assert.match(a.name, /A000012\.png$/);
            assert.match(b.name, /B000030\.png$/);
            const [left, right] = [a.pixels[0], b.pixels[0]];
            assert.notDeepEqual(left, right);
            const split = await download("split", [[0.25, 0.5], [0.75, 0.5]]);
            assert.deepEqual(split.size, [1920, 540]);
            assert.deepEqual(split.pixels, [left, right]);
            assert.match(split.name, /A000012_B000030_split_AB_lr/);
            const area = await inside("#stage").boundingBox();
            const x = area.x + area.width / 2, y = area.y + area.height / 2;
            await drag([x, y], [x - area.width * 0.2, y]);
            const wipe = await download("wipe", [[0.1, 0.5], [0.4, 0.5], [0.9, 0.5]]);
            assert.deepEqual(wipe.size, [960, 540]);
            assert.deepEqual(wipe.pixels, [left, right, right]);
            await inside("#handle").dblclick();
            await click("axis");
            await click("swap");
            const points = [[0.5, 0.25], [0.5, 0.75]];
            const vertical = await download("split", points);
            assert.deepEqual(vertical.size, [960, 1080]);
            assert.deepEqual(vertical.pixels, [right, left]);
            assert.deepEqual((await download("wipe", points)).pixels, [right, left]);
            await click("axis");
            await click("swap");
            await inside("#zoom").selectOption("4");
            const crop = await download("wipe");
            assert.ok(crop.size[0] < 960 && crop.size[1] < 540);
            assert.deepEqual((await checkSingle("b")).size, [960, 540]);
            await inside("#zoom").selectOption("fit");
            assert.equal(prompts.length, 0);
        });

        await t.test("high-gain heat is pixel-exact against the exported upscaled pair", async () => {
            assert.ok(await host.evaluate(async el => {
                const base = el.shadowRoot.querySelector("link").href;
                const { layout, plan, colorDifference } = await import(new URL("composite.js", base));
                const { Raster } = await import(new URL("raster.js", base));
                // A low-contrast grid exercises channel rounding when one lane is upscaled.
                const images = [1, 2].map(scale => {
                    const c = document.createElement("canvas");
                    c.width = 320 * scale;
                    c.height = 180 * scale;
                    const ctx = c.getContext("2d");
                    ctx.fillStyle = "#182630";
                    ctx.fillRect(0, 0, c.width, c.height);
                    // A 30-level green step puts 2x bilinear samples on half levels.
                    ctx.fillStyle = "#33444a";
                    for (let x = 0; x < c.width; x += 16 * scale) ctx.fillRect(x, 0, scale, c.height);
                    return c;
                });
                const frame = layout(images, 530, 264, 1, 0, 0);
                const raster = new Raster();
                const pixels = async mode => {
                    const spec = plan(frame, mode, false, false, 0.5);
                    const blob = await raster.run(spec, images, true, 8, true);
                    const bitmap = await createImageBitmap(blob);
                    const ctx = new OffscreenCanvas(spec.width, spec.height).getContext("2d");
                    ctx.drawImage(bitmap, 0, 0);
                    bitmap.close();
                    return ctx;
                };
                try {
                    const split = await pixels("split");
                    const a = split.getImageData(0, 0, 640, 360).data;
                    const b = split.getImageData(640, 0, 640, 360).data;
                    colorDifference(a, b, 8);
                    const heat = (await pixels("heat")).getImageData(0, 0, 640, 360).data;
                    return a.every((channel, i) => channel === heat[i]);
                } finally {
                    raster.dispose();
                }
            }));
        });

        await t.test("heat uses both precise frames, gain and Tab, and pauses live video for export", async () => {
            await setFrame("a", 12);
            await exact(12, 30);
            await click("heat");
            const canvas = inside("#thermal");
            const center = () => canvas.evaluate(el => [...el.getContext("2d")
                .getImageData(el.width / 2, el.height / 2, 1, 1).data].slice(0, 3));
            await canvas.waitFor();
            assert.deepEqual(await center(), [255, 47, 25]);
            await page.keyboard.down("Tab");
            assert.ok(await canvas.isHidden());
            assert.deepEqual((await state()).visible, [false, true]);
            await page.keyboard.up("Tab");
            await inside("#gain").selectOption("1");
            await canvas.waitFor();
            const weak = await center();
            assert.notDeepEqual(weak, [255, 47, 25]);
            const png = await download("heat");
            assert.deepEqual(png.size, [960, 540]);
            assert.deepEqual(png.pixels, [weak]);
            assert.match(png.name, /A000012_B000030_heat_1x/);
            await inside("#gain").selectOption("4");
            await click("play");
            await waitPlaying();
            await canvas.waitFor();
            await click("capture");
            await exact(null, null);
            const paused = await state();
            assert.deepEqual(paused.paused, [true, true]);
            const exported = await download("heat");
            const labels = paused.frames.map(n => String(n).padStart(6, "0"));
            assert.ok(exported.name.includes("A" + labels[0] + "_B" + labels[1]));
            await click("first");
            await exact(0, 0);
            await click("wipe");
            assert.ok(await canvas.isHidden());
            assert.equal(prompts.length, 0);
        });

        await t.test("switching audio keeps the audible clock continuous when the other video drifts", async () => {
            await click("first");
            await click("play");
            await waitPlaying();
            for (const audible of [0, 1]) {
                await click("audio");
                const sample = await host.evaluate(async (el, audible) => {
                    const videos = [...el.shadowRoot.querySelectorAll("video")];
                    const leader = videos[audible], follower = videos[1 - audible];
                    const start = leader.currentTime;
                    let seeks = 0;
                    const onSeek = () => seeks++;
                    leader.addEventListener("seeking", onSeek);
                    try {
                        // Only disturb the silent picture. It should come back to the audible clock.
                        follower.currentTime = start + 0.35;
                        const limit = performance.now() + 2000;
                        while (performance.now() < limit && (leader.currentTime < start + 0.4 ||
                            follower.seeking || Math.abs(leader.currentTime - follower.currentTime) > 0.08)) {
                            await new Promise(requestAnimationFrame);
                        }
                        return {
                            seeks, muted: videos.map(v => v.muted), rate: leader.playbackRate,
                            pitch: leader.preservesPitch, elapsed: leader.currentTime - start,
                            drift: Math.abs(leader.currentTime - follower.currentTime),
                        };
                    } finally {
                        leader.removeEventListener("seeking", onSeek);
                    }
                }, audible);
                assert.deepEqual(sample.muted, audible === 0 ? [false, true] : [true, false]);
                assert.equal(sample.seeks, 0);
                assert.equal(sample.rate, 1);
                assert.equal(sample.pitch, true);
                assert.ok(sample.elapsed >= 0.4 && sample.drift <= 0.08, JSON.stringify(sample));
            }
            await click("audio");
            await key("Space");
            await exact(null, null);
        });

        await t.test("divider during playback, orientation, pan, zoom and fullscreen", async () => {
            await click("first");
            const before = await state();
            await click("play");
            await waitPlaying();
            const area = await inside("#stage").boundingBox();
            const x = area.x + area.width / 2, y = area.y + area.height / 2;
            await drag([x, y], [x + area.width / 4, y]);
            const during = await state();
            assert.ok(Math.abs(during.divider - 75) < 1.1);
            assert.deepEqual(during.paused, [false, false]);
            assert.ok(Math.abs(during.times[0] - during.times[1]) < 0.12);
            await key("Space");
            await exact(null, null);
            await inside("#handle").dblclick();
            assert.equal((await state()).divider, 50);
            await click("axis");
            await drag([x, y], [x, y - area.height / 4]);
            assert.ok(Math.abs((await state()).divider - 25) < 1.1);
            await click("swap");
            await click("split");
            const a = await inside("#pane-a").boundingBox(), b = await inside("#pane-b").boundingBox();
            assert.ok(a.y > b.y && a.height === b.height);
            await click("axis");
            await click("wipe");
            await inside("#zoom").selectOption("4");
            const transform = () => inside("#pane-a .picture").evaluate(p => p.style.transform);
            const initial = await transform();
            await drag([x, y], [x + 30, y + 25]);
            assert.notEqual(await transform(), initial);
            assert.equal(await transform(), await inside("#pane-b .picture").evaluate(p => p.style.transform));
            assert.deepEqual((await state()).pos, before.pos);
            await page.mouse.wheel(0, -100);
            await page.waitForFunction(() => document.querySelector(".funcode-video-compare").shadowRoot.querySelector("#zoom").value === "custom");
            assert.equal(await page.evaluate(() => window.comfyAPI.app.app.canvas.ds.scale), 1);
            const prior = await state();
            await click("full");
            await page.waitForFunction(() => !!document.fullscreenElement);
            await page.waitForFunction(() => document.fullscreenElement?.clientWidth === innerWidth);
            assert.deepEqual((await state()).frames, prior.frames);
            await key("f");
            await page.waitForFunction(() => !document.fullscreenElement);
            assert.equal((await state()).zoom, prior.zoom);
            assert.equal((await state()).divider, prior.divider);
            await inside("#stage").dblclick({ position: { x: 45, y: 30 } });
            assert.equal((await state()).zoom, "fit");
        });

        await t.test("A/B, hold Tab, loop, sound and rate do not submit prompts", async () => {
            await click("flip");
            await click("a");
            assert.deepEqual((await state()).visible, [true, false]);
            await page.keyboard.down("Tab");
            assert.deepEqual((await state()).visible, [false, true]);
            await page.keyboard.up("Tab");
            assert.deepEqual((await state()).visible, [true, false]);
            await click("blink");
            await inside("#pane-b").waitFor();
            await click("blink");
            await click("wipe");
            await click("audio");
            assert.deepEqual((await state()).muted, [false, true]);
            await click("audio");
            assert.deepEqual((await state()).muted, [true, false]);
            await click("audio");
            await inside("#speed").selectOption("0.5");
            await setFrame("a", 12);
            await key("i");
            await setFrame("a", 18);
            await key("o");
            await click("play");
            await waitPlaying();
            assert.deepEqual((await state()).rates, [0.5, 0.5]);
            await page.waitForFunction(() => {
                const video = document.querySelector(".funcode-video-compare").shadowRoot.querySelector("video");
                return video.currentTime >= 0.52 && video.currentTime < 0.7;
            });
            await key("Space");
            await exact(null, null);
            assert.equal(await inside("#loop").getAttribute("aria-pressed"), "true");
            await key("l");
            assert.equal(await inside("#loop").getAttribute("aria-pressed"), "false");
            await click("settings");
            await click("clear");
            await inside("#sampling").selectOption("pixelated");
            await click("close");
            assert.equal(await inside("#pane-a img").evaluate(img => getComputedStyle(img).imageRendering), "pixelated");
            assert.equal(prompts.length, 0);
        });

        await t.test("1:1 stays at native scale when the canvas zoom changes", async () => {
            const canvasScale = scale => page.evaluate(async scale => {
                const { canvas } = window.comfyAPI.app.app;
                canvas.ds.scale = scale;
                canvas.setDirty(true, true);
                for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
            }, scale);
            const nativeWidth = () => inside("#pane-b .picture").evaluate(p =>
                p.getBoundingClientRect().width * devicePixelRatio / p.querySelector("img").naturalWidth);
            await inside("#zoom").selectOption("b");
            try {
                assert.ok(Math.abs(await nativeWidth() - 1) < 0.005);
                await canvasScale(0.8);
                await checkAlignment();
                const ratio = await nativeWidth();
                assert.ok(Math.abs(ratio - 1) < 0.005, "Pixel ratio " + ratio);
            } finally {
                await canvasScale(1);
                await inside("#zoom").selectOption("fit");
            }
        });

        await t.test("precise frame failure is visible, next frame recovers", async () => {
            const url = "**/funcode/video_compare/frame?*";
            await page.route(url, route => route.fulfill({ status: 422, json: { error: "frame unavailable" } }));
            await setFrame("a", 97);
            await inside("#info-a .quality").getByText("浏览器近似帧", { exact: true }).waitFor();
            assert.equal(await inside("#pane-a img").isVisible(), false);
            await click("heat");
            assert.ok(await inside("#thermal").isHidden());
            assert.match(await inside("#heatStatus").textContent(), /无法比较/);
            await click("capture");
            assert.ok(await saveButton("a").isDisabled());
            assert.ok(await saveButton("heat").isDisabled());
            await key("Escape");
            assert.ok(await inside("#exports").isHidden());
            await page.unroute(url);
            await key("ArrowRight");
            await exact(98, 245);
            await inside("#thermal").waitFor();
            await click("wipe");
        });

        await t.test("aspect hint expires once per pair, even across playback loops", async () => {
            const notice = inside("#notice");
            assert.ok(await notice.isHidden());
            await select("b", "C.mp4");
            await notice.waitFor();
            assert.match(await notice.textContent(), /宽高比不同/);
            await inside("#speed").selectOption("2");
            await click("loop");
            await click("play");
            await waitPlaying();
            assert.ok(await notice.isVisible());
            // C is three seconds long, so 2x playback restarts before the hint expires.
            await notice.waitFor({ state: "hidden", timeout: 4500 });
            await click("loop");
            await click("first");
            await click("play");
            await waitPlaying();
            assert.ok(await notice.isHidden());
            await key("Space");
            await click("settings");
            await click("plus");
            assert.ok(await notice.isHidden());
            await click("reset");
            await click("close");
            await inside("#speed").selectOption("1");
            await select("b", "B.mp4");
            await exact(0, 0);
            assert.ok(await notice.isHidden());
        });

        await t.test("replacing an aspect hint with an error cancels its timeout", async () => {
            const notice = inside("#notice");
            await select("b", "C.mp4");
            await notice.waitFor();
            assert.match(await notice.textContent(), /宽高比不同/);
            await click("settings");
            await inside("#offset").fill("500");
            await key("Enter");
            await page.waitForTimeout(3200);
            assert.ok(await notice.isVisible());
            assert.match(await notice.textContent(), /无重叠区间/);
            await click("reset");
            await click("close");
            await exact(0, 0);
            assert.ok(await notice.isHidden());
        });

        await t.test("heat excludes padding, respects B offset and is black for identical inputs", async () => {
            await select("b", "C.mp4");
            await exact(0, 0);
            await click("settings");
            await inside("#offset").fill("12");
            await key("Enter");
            await click("close");
            await exact(0, 12);
            await click("heat");
            await inside("#thermal").waitFor();
            const portrait = await download("heat", [[0.03, 0.5], [0.5, 0.5], [0.97, 0.5]]);
            assert.deepEqual(portrait.pixels, [[0, 0, 0], [255, 47, 25], [0, 0, 0]]);
            assert.match(portrait.name, /A000000_B000012/);
            await select("b", "A.mp4");
            await exact(0, 0);
            await inside("#thermal").waitFor();
            const same = await download("heat", [[0.1, 0.5], [0.5, 0.5], [0.99, 0.01]]);
            assert.deepEqual(same.pixels, [[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
            await select("b", "B.mp4");
            await exact(0, 0);
            await click("wipe");
        });

        await t.test("late exports are discarded when seeking, fallback also supports precise frames", async () => {
            // Force the DOM canvas path and delay the PNG encoder without slowing other canvas users.
            await page.evaluate(() => {
                const worker = window.Worker;
                const native = HTMLCanvasElement.prototype.toBlob;
                window.Worker = class extends worker {
                    constructor(url, ...args) {
                        if (String(url).endsWith("/video_compare/raster.js")) throw new Error("worker blocked");
                        super(url, ...args);
                    }
                };
                HTMLCanvasElement.prototype.toBlob = function (done, ...args) {
                    if (this.width !== 1920 || this.height !== 540) return native.call(this, done, ...args);
                    native.call(this, data => { window.releasePNG = () => done(data); }, ...args);
                };
                window.restorePNG = () => {
                    window.Worker = worker;
                    HTMLCanvasElement.prototype.toBlob = native;
                    delete window.releasePNG;
                };
            });
            const files = [];
            const record = download => files.push(download.suggestedFilename());
            page.on("download", record);
            try {
                await click("capture");
                await saveButton("split").click();
                await page.waitForFunction(() => !!window.releasePNG);
                await key("ArrowRight");
                await exact(1, 2);
                await page.evaluate(() => window.releasePNG());
                assert.ok(await inside("#exports").isHidden());
                const current = await download("heat");
                assert.match(current.name, /A000001_B000002/);
                assert.deepEqual(files, [current.name]);
            } finally {
                page.off("download", record);
                await page.evaluate(() => window.restorePNG());
            }
        });

        await t.test("mixed and wired execution, disconnect and dispose", async () => {
            await select("b", "C.mp4");
            await exact(0, 0);
            const connect = async side => {
                await page.evaluate(side => {
                    const graph = window.comfyAPI.app.app.graph;
                    const source = LiteGraph.createNode("LoadVideo");
                    source.pos = [85, side === "a" ? 135 : 510];
                    graph.add(source);
                    const file = source.widgets.find(w => w.name === "file");
                    file.value = side.toUpperCase() + ".mp4";
                    source.connect(0, compareNode(), compareNode().findInputSlot("video_" + side));
                }, side);
            };
            const queue = async () => {
                await page.evaluate(async () => { await window.comfyAPI.app.app.queuePrompt(0, 1); });
                await exact(0, 0);
            };
            await connect("b");
            await inside("#info-b .meta").getByText("等待运行", { exact: false }).waitFor();
            assert.deepEqual((await state()).flags, ["file_b", "Open Gallery B"]);
            await queue();
            assert.match((await state()).sources[1], /type=temp/);
            await connect("a");
            await queue();
            assert.ok((await state()).sources.every(s => s.includes("type=temp")));
            assert.equal(prompts.length, 2);
            // The FFV1 source needs a browser proxy, but the pause image comes from the original.
            await page.evaluate(() => {
                const n = compareNode();
                n.getInputNode(n.findInputSlot("video_b")).widgets.find(w => w.name === "file").value = "D.mkv";
            });
            const sourceFrame = page.waitForRequest(request => {
                const u = new URL(request.url());
                return u.pathname.endsWith("/video_compare/frame") && u.searchParams.get("filename") === "D.mkv";
            });
            await page.evaluate(async () => { await window.comfyAPI.app.app.queuePrompt(0, 1); });
            await sourceFrame;
            await exact(0, 0);
            assert.match((await state()).sources[1], /type=temp/);
            assert.deepEqual((await checkSingle("b")).size, [320, 180]);
            assert.deepEqual((await download("heat")).size, [640, 360]);
            await click("play");
            await waitPlaying();
            assert.equal(await inside("#info-b .quality").textContent(), "编码预览");
            await key("Space");
            await exact(null, null);
            await page.evaluate(() => compareNode().disconnectInput(compareNode().findInputSlot("video_b")));
            await exact(0, 0);
            assert.match((await state()).sources[1], /C.mp4/);
            assert.match((await state()).sources[0], /type=temp/);
            await page.evaluate(() => {
                window.oldCompareVideos = Array.from(document.querySelector(".funcode-video-compare").shadowRoot.querySelectorAll("video"));
                const graph = window.comfyAPI.app.app.graph;
                graph.remove(compareNode());
            });
            await host.waitFor({ state: "detached" });
            assert.ok(await page.evaluate(() => oldCompareVideos.every(v => v.paused && !v.getAttribute("src"))));
        });
        assert.deepEqual(errors, []);
    });
}
