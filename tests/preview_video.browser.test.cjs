// Run with Playwright Core installed (or set PLAYWRIGHT_CORE_PATH).
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core")); } catch {}

test("Preview Video FunCode: gallery, immediate preview and native output", { skip: !chromium }, async t => {
    const browser = await chromium.launch({
        headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    const unexpected = [];
    page.on("pageerror", error => errors.push(error.message));
    const samples = Array.from({ length: 10000 }, (_, i) => `sample-${i}.mp4`);
    const nested = "视频/片段 #1.mp4";
    const mediaInfo = { width: 1080, height: 1920, frames: 120, fps: 24, duration: 5 };
    const scripts = ["preview_video.js", "preview_video_gallery.js", "preview_image_grid.js", "gallery_sources.js"];
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        const script = body => route.fulfill({ contentType: "text/javascript", body });
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `
            <body style="width:320px">
            <script type="module">
            import { app } from "/scripts/app.js";
            await import("/extensions/funcode/preview_video.js");
            window.makeNode = (comfyClass, id) => {
                const file = { name:"file", value:"", options:{values:[]} };
                const node = {
                    id, graph:app.graph, comfyClass,
                    inputs:[{name:"video",link:null}], widgets:[file,{name:"filename",value:"shot_%date%"}],
                    size:[330, 200], setDirtyCanvas(){}, computeSize(){return [330,200]}, setSize(size){ this.size=size },
                    addWidget(type,name,value,callback,options) {
                        const w = {type,name,value,callback,options}; this.widgets.push(w); return w;
                    },
                    addDOMWidget(name,type,element,options) {
                        const w = {type,name,element,options}; this.widgets.push(w); document.body.append(element); return w;
                    },
                    removeWidget(w) { w.onRemove?.(); w.element?.remove(); this.widgets.splice(this.widgets.indexOf(w),1) }
                };
                if (comfyClass === "PreviewVideoFunCodeNode") node.widgets.push({ name:"auto_save", value:false });
                app.graph._nodes.push(node);
                window.extension.nodeCreated(node);
                return { app, node, file, open:node.widgets.find(w=>w.name==="Open Gallery").callback };
            };
            window.fixture = makeNode("PreviewVideoFunCodeNode", 1);
            window.extension.nodeCreated({ comfyClass:"LoadImageFunCodeNode" });
            <\/script></body>` });
        if (url.pathname === "/scripts/app.js") return script(
            "export const app = {graph:{_nodes:[]},nodeOutputs:{},registerExtension(ext){window.extension=ext}}");
        if (url.pathname === "/scripts/api.js") return script(
            "export const api = {apiURL:x=>x,fetchApi:(url,options)=>fetch(url,options)}");
        if (url.pathname === "/scripts/utils.js") return script(
            'export const applyTextReplacements=(app,s)=>s.replace("%date%", "2026");');
        for (const name of scripts) {
            if (url.pathname === "/extensions/funcode/" + name) {
                return route.fulfill({ path: path.join(__dirname, "../js", name), contentType: "text/javascript" });
            }
        }
        if (url.pathname === "/funcode/input_videos") {
            const directory = url.searchParams.get("directory");
            const files = directory ? [nested] : samples;
            return route.fulfill({ json: {
                directory, files, directories: directory ? [] : ["视频"], extensions: [".mp4", ".webm"],
                mtimes: Object.fromEntries(files.map((file, i) => [file, i])),
            } });
        }
        if (url.pathname === "/funcode/input_video/thumbnail") {
            return route.fulfill({
                contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"/>',
            });
        }
        if (url.pathname === "/funcode/input_video/info") return route.fulfill({ json: mediaInfo });
        if (url.pathname === "/view") {
            return route.fulfill({ contentType: "video/mp4", body: Buffer.from("test download") });
        }
        unexpected.push(url.pathname);
        return route.abort();
    });
    await page.goto("http://localhost/");
    await page.waitForFunction(() => !!window.fixture);
    const footer = page.locator(".funcode-video-info");
    assert.equal(await footer.count(), 0);
    assert.equal(await page.evaluate(() => fixture.node.widgets[1].serializeValue()), "shot_2026");
    await page.evaluate(() => fixture.open());
    const cards = page.locator(".funcode-gallery-card");
    await cards.first().waitFor();
    assert.ok((await cards.count()) < 40);
    assert.equal(await cards.first().getAttribute("data-directory"), "视频");
    assert.equal(await cards.nth(1).getAttribute("data-filename"), "sample-9999.mp4");
    assert.equal(await page.locator("video").count(), 0);
    await page.getByPlaceholder("Filter").fill("sample-9876");
    await page.waitForFunction(() => document.querySelectorAll(".funcode-gallery-card").length === 1);
    await page.getByPlaceholder("Filter").fill("");
    await page.locator('[data-directory="视频"]').click();
    await page.locator(`[data-filename="${nested}"]`).focus();
    await page.keyboard.press("Enter");
    await footer.waitFor();
    assert.equal(await page.locator(".funcode-video-gallery").count(), 0);
    assert.equal(await page.evaluate(() => fixture.file.value), nested);
    assert.deepEqual(await page.evaluate(() => fixture.app.nodeOutputs[1].images[0]),
        { filename: "片段 #1.mp4", subfolder: "视频", type: "input" });
    assert.equal(await footer.getAttribute("title"), "1080 × 1920 px · 24 fps · 120 帧 · 5.00 秒");
    await page.evaluate(() => {
        const { node } = fixture;
        node.addDOMWidget("video-preview", "video", document.createElement("div"), {});
        const images = [{ type:"temp", subfolder:"funcode_preview_video", filename:"下载 #1.mp4" }];
        const output = { images, video_info:[{width:1920,height:1080,fps:23.976,frames:120,duration:5.005}] };
        node.onExecuted(output);
        node.onExecuted(output);
        document.body.style.width="155px";
    });
    assert.equal(await footer.count(), 1);
    assert.equal(await page.evaluate(() => fixture.node.widgets.at(-1).name), "video_info");
    assert.equal(await footer.locator("span").first().textContent(), "1920 × 1080 px");
    assert.ok(await footer.evaluate(row => row.lastChild.getBoundingClientRect().top >= row.getBoundingClientRect().bottom));
    const waiting = page.waitForEvent("download");
    await page.evaluate(() => {
        const options = [];
        fixture.node.getExtraMenuOptions(null, options);
        options.find(o => o.content === "Download video").callback();
    });
    assert.equal((await waiting).suggestedFilename(), "下载 #1.mp4");
    await page.evaluate(() => {
        fixture.node.inputs[0].link=3;
        fixture.node.onConnectionsChange(1,0,true);
    });
    assert.ok(await page.evaluate(() => fixture.file.disabled && fixture.file.hidden));
    assert.equal(await footer.count(), 1);
    assert.equal(await page.locator(".funcode-video-save").count(), 1);
    assert.equal(await footer.getAttribute("title"), null);
    assert.equal(await page.evaluate(() => fixture.app.nodeOutputs[1]), undefined);
    await page.evaluate(() => fixture.open());
    assert.equal(await page.locator(".funcode-video-gallery").count(), 0);
    await page.evaluate(() => {
        fixture.node.inputs[0].link=null;
        fixture.node.onConnectionsChange(1,0,false);
    });
    await footer.waitFor();
    assert.equal(await page.evaluate(() => fixture.file.disabled), false);
    assert.equal(await page.locator(".funcode-video-save").count(), 0);
    assert.equal(await page.evaluate(() => fixture.app.nodeOutputs[1].images[0].type), "input");
    assert.equal(await footer.locator("span").first().textContent(), "1080 × 1920 px");
    // Nodes 2.0 puts the media region after the widget list and adds its own resolution.
    await page.evaluate(() => {
        const host = document.createElement("div");
        host.dataset.nodeType = "PreviewVideoFunCodeNode";
        host.style.cssText = "display:flex;flex-direction:column";
        host.innerHTML = `<div data-widget-type="funcode_video_info"></div>
            <div class="video-preview"><div role="region" style="height:96px"></div>
            <div class="text-center text-muted-foreground">1080 x 1920</div></div>`;
        document.body.append(host);
        host.firstChild.append(document.querySelector(".funcode-video-info"));
    });
    assert.equal(await page.locator(".video-preview .text-center").isVisible(), false);
    const region = await page.locator(".video-preview").boundingBox();
    assert.ok((await footer.boundingBox()).y >= region.y + region.height);
    await t.test("only wired inputs expose the toggle and a click never copies the current video", async () => {
        await page.evaluate(async () => {
            window.second = makeNode("PreviewVideoFunCodeNode", 2);
            await new Promise(resolve => requestAnimationFrame(resolve));
            window.menu = (node = second.node) => {
                const options = [];
                node.getExtraMenuOptions(null, options);
                return options.map(option => option.content);
            };
            window.connect = link => {
                second.node.inputs[0].link = link;
                second.node.onConnectionsChange(1, 0, link !== null);
            };
            window.toggle = second.node.widgets.find(w => w.name === "auto_save");
            second.file.value = "视频/片段 #1.mp4";
            second.file.callback();
        });
        const icon = page.getByRole("button", { name: "自动保存视频" });
        const fill = () => icon.locator("svg path").first().evaluate(p => getComputedStyle(p).fill);
        const check = icon.locator(".save-check");
        await footer.nth(1).waitFor();
        assert.equal(await icon.count(), 0);
        assert.deepEqual(await page.evaluate(() => menu()), ["Download original video"]);
        await page.evaluate(() => connect(12));
        await icon.waitFor();
        assert.equal(await icon.getAttribute("aria-pressed"), "false");
        assert.equal(await fill(), "none");
        assert.deepEqual(await page.evaluate(() => menu()), []);
        await icon.click();
        assert.equal(await icon.getAttribute("aria-pressed"), "true");
        assert.equal(await page.evaluate(() => toggle.serializeValue()), true);
        assert.notEqual(await fill(), "none");
        assert.equal(await check.isVisible(), false);
        assert.deepEqual(await page.evaluate(() => menu(fixture.node)), ["Download original video"]);
        await page.evaluate(() => {
            window.render = type => second.node.onExecuted({
                images: [{ filename: "成片_00001_.mp4", subfolder: "项目/分镜", type }],
                video_info: [{ width: 640, height: 360, fps: 24, frames: 48, duration: 2 }],
            });
            render("output");
        });
        assert.deepEqual(await page.evaluate(() => menu()), ["Download video"]);
        assert.equal(await check.isVisible(), true);
        assert.notEqual(await check.evaluate(p => getComputedStyle(p).stroke), await fill());
        assert.ok((await icon.getAttribute("title")).includes("output/项目/分镜/成片_00001_.mp4"));
        await icon.press("Enter");
        assert.equal(await page.evaluate(() => toggle.serializeValue()), false);
        assert.equal(await fill(), "none");
        assert.equal(await check.isVisible(), false);
        await page.evaluate(() => render("temp"));
        assert.equal(await icon.getAttribute("data-saved"), "false");
        await icon.press("Space");
        assert.equal(await page.evaluate(() => toggle.value), true);
        await page.evaluate(() => connect(null));
        await icon.waitFor({ state: "detached" });
        await footer.nth(1).waitFor();
        assert.equal(await page.evaluate(() => toggle.value), false);
        assert.equal(await page.evaluate(() => second.file.value), nested);
        assert.deepEqual(await page.evaluate(() => menu()), ["Download original video"]);
        assert.equal(await page.evaluate(() => { toggle.value = true; return toggle.serializeValue(); }), false);
    });
    await t.test("legacy nodes migrate in subgraphs without changing titles or widget order", async () => {
        const result = await page.evaluate(() => {
            const legacy = { type: "PreviewVideoV2FunCodeNode", title: "Preview Video V2 FunCode",
                widgets_values: [true, "auto", "h264", "re-encode", 18, "项目/成片", "", true] };
            const subgraph = { nodes: [{ ...legacy, title: "镜头 A" }] };
            const graph = { nodes: [legacy, { type: "LoadVideo" }], definitions: { subgraphs: [subgraph] } };
            extension.beforeConfigureGraph(graph);
            return [legacy, subgraph.nodes[0], graph.nodes[1]];
        });
        assert.equal(result[0].type, "PreviewVideoFunCodeNode");
        assert.equal(result[0].title, "Preview Video FunCode");
        assert.equal(result[1].title, "镜头 A");
        assert.equal(result[1].type, "PreviewVideoFunCodeNode");
        assert.deepEqual(result[1].widgets_values, [true, "auto", "h264", "re-encode", 18, "项目/成片", "", true]);
        assert.deepEqual(result[2], { type: "LoadVideo" });
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
});
