// Only opt in on a disposable ComfyUI running tests/test_gallery_sources.py's fixtures.
// These tests queue model-free gallery and preview nodes. No mutations reach real media.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const url = process.env.FUNCODE_TEST_GALLERY_URL;
const folder = "项目 A/镜头 03";
const image = folder + "/角色 #1.png";
const video = folder + "/影片 #1.mp4";
const second = folder + "/版本 二.mp4";
const output = path => path + " [output]";

for (const vue of [false, true]) {
    test("Open Gallery · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1540, height: 1040 } });
        const errors = [], prompts = [], requests = [];
        page.setDefaultTimeout(10000);
        page.on("pageerror", e => errors.push(e.message));
        page.on("request", request => {
            const target = new URL(request.url());
            if (target.pathname.endsWith("/prompt") && request.method() === "POST") prompts.push(request.postDataJSON());
            if (target.pathname.includes("/funcode/") || target.pathname.endsWith("/view")) requests.push(target);
        });
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.VideoCompareFunCodeNode,
            null, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(() => {
            const app = window.comfyAPI.app.app;
            app.graph.clear();
            app.canvas.ds.scale = 1;
            app.canvas.ds.offset = [0, 0];
            for (const [i, type] of ["LoadImage", "PreviewVideo", "VideoCompare"].entries()) {
                const n = LiteGraph.createNode(type + "FunCodeNode");
                n.pos = [75 + i * 390, 160];
                app.graph.add(n);
            }
            window.galleryNode = type => app.graph._nodes.find(n => n.comfyClass === type + "FunCodeNode");
        });
        const host = page.locator(".funcode-video-compare");
        const panel = page.locator(".funcode-image-gallery, .funcode-video-gallery");
        const tab = name => panel.locator('[data-source="' + name + '"]');
        const file = path => panel.locator('.funcode-gallery-card[data-filename="' + path + '"]');
        const active = name => tab(name).evaluate(el => el.getAttribute("aria-pressed") === "true");
        const filter = panel.getByPlaceholder("Filter");
        const open = async (type, side = "") => {
            await page.evaluate(([type, side]) => {
                galleryNode(type).widgets.find(w => w.name.endsWith("Open Gallery" + side)).callback();
            }, [type, side ? " " + side : ""]);
            await panel.waitFor();
        };
        const close = async () => {
            await page.keyboard.press("Escape");
            await panel.waitFor({ state: "detached" });
        };
        const choose = async path => {
            await file(path).click();
            await panel.waitFor({ state: "detached" });
        };
        const enter = async () => {
            await file("项目 A/").click();
            await file(folder + "/").click();
        };
        const readOnly = async () => {
            assert.equal(await panel.locator("button[data-action=rename],button[data-action=delete]").count(), 0);
            for (const text of ["Upload Video", "Undo Delete"]) {
                assert.equal(await panel.getByRole("button", { name: text }).count(), 0);
            }
        };
        const waitExact = async (a, b) => page.waitForFunction(([a, b]) => {
            const root = document.querySelector(".funcode-video-compare")?.shadowRoot;
            return root && ["a", "b"].every((side, i) => {
                const img = root.querySelector("#pane-" + side + " img");
                return !img.hidden && img.naturalWidth === [a, b][i] &&
                    root.querySelector("#info-" + side + " .quality").textContent === "源视频帧";
            });
        }, [a, b]);
        const queue = async () => {
            const response = page.waitForResponse(r => r.url().endsWith("/prompt") && r.request().method() === "POST");
            await page.evaluate(() => window.comfyAPI.app.app.queuePrompt(0, 1));
            const submitted = await response;
            assert.ok(submitted.ok(), await submitted.text());
        };
        const compareOutput = () => page.evaluate(() =>
            window.comfyAPI.app.app.nodeOutputs[galleryNode("VideoCompare").id]?.compare_videos);
        const values = () => page.evaluate(() => ["LoadImage", "PreviewVideo", "VideoCompare"].flatMap(type =>
            galleryNode(type).widgets.filter(w => ["image", "file", "file_a", "file_b"].includes(w.name))
                .map(w => [w.value, w.options.values.includes(w.value)])));
        await host.waitFor();
        assert.equal(await page.locator('[data-node-type="VideoCompareFunCodeNode"]').count() > 0, vue);

        await t.test("Input defaults, source memory and late answers on rapid switching", async () => {
            assert.deepEqual(await values(), Array(4).fill(["", true]));
            await open("LoadImage");
            await file("input.png").waitFor();
            assert.ok(await active("input"));
            await enter();
            await file(image).waitFor();
            await tab("output").click();
            await file("cover.png").waitFor();
            await readOnly();
            await close();
            await open("LoadImage");
            await file("cover.png").waitFor();
            assert.ok(await active("output"));
            await tab("input").click();
            await file(image).waitFor();
            assert.ok(await active("input"));
            const delay = "**/funcode/input_images?*type=recent*";
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            await page.route(delay, async route => {
                const response = await route.fetch();
                await gate;
                await route.fulfill({ response }).catch(() => {});
            });
            const pending = page.waitForRequest(delay);
            await tab("recent").click();
            await pending;
            await tab("output").click();
            await file("cover.png").waitFor();
            release();
            await page.unroute(delay);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.ok(await active("output"));
            assert.equal(await file(image).count(), 0);
            await close();
        });

        await t.test("recent pages, full search, sort and image source priority", async () => {
            await open("LoadImage");
            await tab("recent").click();
            await file(image).waitFor();
            const count = panel.locator(".funcode-gallery-origin");
            const more = panel.locator('[data-action="more"]');
            assert.match(await count.textContent(), /100 \/ 116/);
            assert.ok(await panel.locator(".funcode-gallery-card").count() < 35);
            assert.match(await file(image).innerText(), /项目 A\/镜头 03/);
            assert.equal(await file(image).locator(".funcode-gallery-detail").count(), 2);
            await readOnly();
            await more.click();
            await more.waitFor({ state: "hidden" });
            assert.match(await count.textContent(), /116 \/ 116/);
            await panel.getByRole("button", { name: "Refresh", exact: true }).click();
            await more.waitFor();
            await filter.fill("旧镜头/历史 000");
            await file("旧镜头/历史 000.png").waitFor();
            assert.match(await count.textContent(), /1 \/ 1$/);
            await filter.fill("");
            await more.waitFor();
            await panel.locator("select").selectOption("mtime_asc");
            await file("旧镜头/历史 000.png").waitFor();
            await panel.locator("select").selectOption("mtime_desc");
            await file(image).waitFor();
            await choose(image);
            await page.waitForFunction(() => galleryNode("LoadImage").imgs?.[0]?.naturalWidth === 320);
            await open("LoadImage");
            await file(image).waitFor();
            assert.ok(await active("output"));
            assert.match(await file(image).getAttribute("class"), /is-selected/);
            await tab("input").click();
            await file(image).waitFor();
            assert.doesNotMatch(await file(image).getAttribute("class"), /is-selected/);
            assert.equal(await file(image).locator("button[data-action=rename]").count(), 1);
            await close();
        });

        await t.test("video hover, independent A/B defaults and Input / Output namesakes", async () => {
            await open("PreviewVideo");
            await file("A.mp4").waitFor();
            assert.ok(await active("input"));
            await tab("output").click();
            await enter();
            await file(video).waitFor();
            await readOnly();
            await file(video).hover();
            await page.waitForFunction(() => {
                const v = document.querySelector(".funcode-gallery-card video");
                return v && !v.paused && v.videoWidth === 360 && new URL(v.currentSrc).searchParams.get("type") === "output";
            });
            await choose(video);
            await page.locator(".funcode-video-info").getByText("360 × 640 px", { exact: true }).waitFor();
            assert.equal(await page.locator(".funcode-video-save").count(), 0);

            await open("VideoCompare", "A");
            await file(video).waitFor();
            assert.ok(await active("recent"));
            await readOnly();
            await choose(video);
            await open("VideoCompare", "B");
            await file(video).waitFor();
            assert.ok(await active("recent"));
            await tab("input").click();
            await enter();
            await choose(video);
            await waitExact(360, 640);
            await host.locator("#play").click();
            await page.waitForFunction(() => {
                const root = document.querySelector(".funcode-video-compare").shadowRoot;
                return ["a", "b"].every(side => {
                    const video = root.querySelector("#pane-" + side + " video");
                    return !video.paused && video.currentTime > 0 && video.videoWidth === (side === "a" ? 360 : 640);
                });
            });
            await host.locator("#play").click();
            await waitExact(360, 640);
            await host.locator("#first").click();
            await waitExact(360, 640);
            await host.locator("#next").click();
            await waitExact(360, 640);
            for (const type of ["input", "output"]) {
                assert.ok(requests.some(u => u.pathname.endsWith("/video_compare/frame") &&
                    u.searchParams.get("filename") === video && u.searchParams.get("type") === type &&
                    u.searchParams.get("frame") === "1"));
            }
            assert.equal(prompts.length, 0);
        });

        await t.test("workflow reload, global refresh, mask-preserving image and real execution", async () => {
            const selected = [output(image), output(video), output(video), video].map(value => [value, true]);
            assert.deepEqual(await values(), selected);
            await page.evaluate(async () => {
                const app = window.comfyAPI.app.app;
                await app.loadGraphData(structuredClone(app.graph.serialize()));
                app.canvas.ds.scale = 1;
                app.canvas.ds.offset = [0, 0];
            });
            await waitExact(360, 640);
            assert.deepEqual(await values(), selected);
            await page.evaluate(() => window.comfyAPI.app.app.refreshComboInNodes());
            assert.deepEqual(await values(), selected);
            await open("VideoCompare", "A");
            await file(video).waitFor();
            assert.ok(await active("output"));
            assert.match(await file(video).getAttribute("class"), /is-selected/);
            await close();
            await page.evaluate(() => {
                const graph = window.comfyAPI.app.app.graph;
                const out = LiteGraph.createNode("PreviewImage");
                out.pos = [1390, 660];
                graph.add(out);
                galleryNode("LoadImage").connect(0, out, 0);
            });
            await queue();
            await page.waitForFunction(() => window.comfyAPI.app.app.graph._nodes.find(n =>
                n.comfyClass === "PreviewImage")?.imgs?.[0]?.naturalWidth === 320);
            // The preview and compare nodes finish independently. A local
            // frame can be ready before the queued comparison sends its result.
            await page.waitForFunction(() => Array.isArray(
                window.comfyAPI.app.app.nodeOutputs[galleryNode("VideoCompare").id]?.compare_videos));
            await waitExact(360, 640);
            assert.deepEqual((await compareOutput()).map(item => item.type), ["output", "input"]);
            const sent = Object.values(prompts[0].prompt);
            assert.equal(sent.find(n => n.class_type === "LoadImageFunCodeNode").inputs.image, output(image));
            assert.equal(sent.find(n => n.class_type === "PreviewVideoFunCodeNode").inputs.file, output(video));
        });

        await t.test("two Output videos and local B restored after an upstream VIDEO", async () => {
            await open("VideoCompare", "B");
            await file(video).waitFor();
            assert.ok(await active("input"));
            await tab("recent").click();
            await choose(second);
            await waitExact(360, 960);
            const waitB = type => page.waitForFunction(type =>
                window.comfyAPI.app.app.nodeOutputs[galleryNode("VideoCompare").id]?.compare_videos?.[1]?.type === type,
                type);
            await queue();
            await waitB("output");
            assert.deepEqual((await compareOutput()).map(item => item.type), ["output", "output"]);
            await page.evaluate(() => {
                const node = galleryNode("VideoCompare");
                galleryNode("PreviewVideo").connect(0, node, node.findInputSlot("video_b"));
            });
            const localHidden = () => page.evaluate(() => galleryNode("VideoCompare").widgets
                .filter(w => w.name === "file_b" || w.name === "Open Gallery B").map(w => w.hidden));
            assert.deepEqual(await localHidden(), [true, true]);
            await queue();
            await waitB("temp");
            await waitExact(360, 360);
            assert.deepEqual((await compareOutput()).map(item => item.type), ["output", "temp"]);
            await page.evaluate(() => {
                const node = galleryNode("VideoCompare");
                node.disconnectInput(node.findInputSlot("video_b"));
            });
            await waitExact(360, 960);
            assert.deepEqual(await localHidden(), [false, false]);
            assert.deepEqual((await values()).slice(-2), [[output(video), true], [output(second), true]]);
        });

        await t.test("missing source stays marked and allows a new choice", async () => {
            const missing = "不存在/遗失.mp4";
            await page.evaluate(value => {
                const file = galleryNode("VideoCompare").widgets.find(w => w.name === "file_a");
                file.value = value;
                file.callback(value);
            }, output(missing));
            await host.locator("#info-a").getByText("output / " + missing, { exact: false }).waitFor();
            await open("VideoCompare", "A");
            await panel.getByText("找不到 Output / " + missing, { exact: false }).waitFor();
            assert.ok(await active("output"));
            await enter();
            await choose(video);
            await waitExact(360, 960);
            assert.deepEqual((await values()).slice(-2), [[output(video), true], [output(second), true]]);
        });
        await t.test("native image upload and video gallery upload return to Input", async () => {
            const upload = async (trigger, name, mimeType) => {
                // Re-submit the synthetic sample verbatim. ComfyUI recognizes the existing file.
                const sample = await page.request.get(new URL("/api/view?type=input&filename=" + name, url).href);
                assert.ok(sample.ok());
                const chooser = page.waitForEvent("filechooser");
                await trigger();
                const response = page.waitForResponse(r => r.url().endsWith("/upload/image") &&
                    r.request().method() === "POST");
                await (await chooser).setFiles({ name, mimeType, buffer: await sample.body() });
                assert.deepEqual(await (await response).json(), { type: "input", name, subfolder: "" });
            };
            await upload(() => page.evaluate(() =>
                galleryNode("LoadImage").widgets.find(w => w.name === "upload").callback()), "input.png", "image/png");
            await page.waitForFunction(() => galleryNode("LoadImage").imgs?.[0]?.naturalWidth === 120);
            await open("PreviewVideo");
            await file(video).waitFor();
            await tab("input").click();
            await file("A.mp4").waitFor();
            await upload(() => panel.getByRole("button", { name: "Upload Video" }).click(), "A.mp4", "video/mp4");
            await panel.waitFor({ state: "detached" });
            await page.locator(".funcode-video-info").getByText("640 × 360 px", { exact: true }).waitFor();
            assert.deepEqual((await values()).slice(0, 2), [["input.png", true], ["A.mp4", true]]);
            await page.evaluate(() => {
                const field = galleryNode("LoadImage").widgets.find(w => w.name === "image");
                field.value = "";
                field.callback("");
            });
            await page.waitForFunction(() => !galleryNode("LoadImage").imgs?.length);
        });
        assert.deepEqual(errors, []);
    });
}
