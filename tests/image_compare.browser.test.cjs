// Use a disposable CPU ComfyUI with two distinct input files sample-a.jpg and sample-b.jpg.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const url = process.env.FUNCODE_TEST_IMAGE_COMPARE_URL;
const type = "ImageCompareFunCodeNode";

for (const palette of ["dark", "light"]) for (const vue of [false, true]) {
    test("Compare Images FunCode · " + palette + " · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1420, height: 920 } });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(9000);
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.ColorPalette": palette, "Comfy.VueNodes.Enabled": vue } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(id => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && window.LiteGraph?.registered_node_types?.[id], type);
        await page.keyboard.press("Escape");
        await page.evaluate(id => {
            window.ed = window.comfyAPI.app.app;
            ed.graph.clear();
            ed.canvas.ds.scale = 1;
            ed.canvas.ds.offset = [0, 0];
            window.add = (name, x, y) => {
                const n = LiteGraph.createNode(name);
                n.pos = [x, y];
                ed.graph.add(n);
                return n;
            };
            window.target = () => ed.graph._nodes.find(n => n.comfyClass === id);
            add(id, 700, 160);
        }, type);
        const host = page.locator(".funcode-image-compare");
        const view = host.locator(".view"), slider = host.getByRole("slider");
        const image = side => host.locator("img." + side + ":visible");
        const run = () => page.evaluate(() => ed.queuePrompt(0, 1));
        await host.getByText("接入图像后运行").waitFor();
        assert.deepEqual(await page.evaluate(() => target().inputs.filter(i => i.type === "IMAGE").map(i => i.name)), ["image_a", "image_b"]);
        assert.equal(await page.evaluate(() => target().outputs.length), 1);
        await page.evaluate(() => {
            window.loader = add("LoadImage", 80, 160);
            loader.connect(0, target(), 0);
        });
        await image("a").waitFor();
        assert.equal(await slider.count(), 0);
        await page.evaluate(() => {
            const file = loader.widgets.find(w => w.name === "image");
            file.value = "sample-b.jpg";
            file.callback(file.value);
        });
        await host.locator('img.a[src*="sample-b.jpg"]:visible').waitFor();
        await page.evaluate(() => {
            const invert = add("ImageInvert", 80, 620);
            loader.connect(0, invert, 0);
            invert.connect(0, target(), 1);
        });
        await run();
        await slider.waitFor();
        assert.match(await image("b").getAttribute("src"), /type=temp/);
        const box = await view.boundingBox();
        for (const ratio of [.25, .75]) {
            await page.mouse.move(box.x + box.width * ratio, box.y + box.height / 2);
            assert.ok(Math.abs(Number(await slider.getAttribute("aria-valuenow")) - ratio * 100) < 1);
        }
        await slider.press("Home");
        assert.equal(await slider.getAttribute("aria-valuenow"), "0");
        await slider.press("End");
        assert.equal(await slider.getAttribute("aria-valuenow"), "100");
        const menu = host.getByRole("combobox", { name: "IMAGE 拼接方式" });
        assert.deepEqual(await menu.locator("option").allTextContents(),
            ["输出横向AB", "输出横向BA", "输出竖向AB", "输出竖向BA", "锁定当前分割"]);
        const tools = host.locator(".more");
        const badge = host.locator(".badge");
        const layout = () => page.evaluate(async () => (await ed.graphToPrompt()).output[target().id].inputs.layout);
        const point = (x, y) => page.mouse.move(box.x + box.width * x, box.y + box.height * y);
        const original = await page.evaluate(() => Array.from(target().size));
        assert.equal(box.width, original[0]);
        const menuBox = await menu.boundingBox();
        assert.ok(menuBox.y < box.y && menuBox.x + menuBox.width < box.x + box.width - 50);
        await point(.3, .85);
        const mark = await badge.boundingBox();
        assert.equal(mark.width, 32);
        assert.ok(Math.abs(mark.y + 16 - box.y - .85 * box.height) < 1);
        assert.deepEqual(await badge.locator("b").allTextContents(), ["A", "B"]);
        await point(.01, .01);
        const edge = await badge.boundingBox();
        assert.equal(await slider.getAttribute("aria-valuenow"), "1");
        assert.ok(edge.x >= box.x && edge.y >= box.y);
        await slider.focus();
        for (const key of ["a", "b"]) {
            await page.keyboard.down(key);
            assert.ok(await host.locator(".handle").isHidden());
            assert.ok(await host.locator(key === "a" ? ".second" : ".first").isHidden());
            await page.keyboard.up(key);
            await slider.waitFor();
        }
        await point(.5, .4);
        await host.locator(".quick.axis").click();
        await point(.3, .65);
        assert.equal(await slider.getAttribute("aria-valuenow"), "65");
        assert.equal(await badge.evaluate(b => getComputedStyle(b).flexDirection), "column");
        await slider.press("ArrowDown");
        assert.equal(await slider.getAttribute("aria-valuenow"), "66");
        await host.locator(".quick.background").click();
        assert.match(await view.evaluate(v => getComputedStyle(v).backgroundImage), /gradient/);
        await host.locator(".quick.fullscreen").click();
        await page.waitForFunction(() => !!document.fullscreenElement);
        assert.equal(await slider.getAttribute("aria-valuenow"), "66");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.fullscreenElement);
        assert.deepEqual(await page.evaluate(() => Array.from(target().size)), original);
        await host.locator(".quick.axis").click();
        await point(.5, .5);
        await page.keyboard.down("Alt");
        await page.mouse.wheel(0, -120);
        await page.waitForFunction(() => document.querySelector(".funcode-image-compare").shadowRoot
            .querySelector(".view").style.getPropertyValue("--transform").includes("scale(1.25)"));
        assert.equal(await page.evaluate(() => ed.canvas.ds.scale), 1);
        const before = await view.getAttribute("style");
        await page.mouse.down();
        await point(.57, .54);
        await page.mouse.up();
        await page.keyboard.up("Alt");
        assert.notEqual(await view.getAttribute("style"), before);
        assert.equal(await slider.getAttribute("aria-valuenow"), "50");
        await view.dblclick();
        assert.match(await view.getAttribute("style"), /scale\(1\)/);
        await tools.click();
        await host.locator(".diff").selectOption("5");
        await host.locator(".difference").waitFor();
        await host.locator(".lens").selectOption("4");
        assert.equal(await host.locator(".difference").evaluate(c => c.width), 0);
        await tools.click();
        await point(.2, .3);
        await host.locator(".loupe").waitFor();
        await tools.click();
        await host.locator(".lens").selectOption("");
        await tools.click();
        assert.equal(await layout(), "横向 AB");
        await view.focus();
        await point(.5, .5);
        await page.keyboard.press("l");
        assert.equal(await layout(), "分割 左右 5000");
        await point(.25, .4);
        assert.equal(await layout(), "分割 左右 5000");
        for (const choice of ["横向 BA", "竖向 AB", "竖向 BA", "横向 AB"]) {
            await menu.selectOption(choice);
            assert.equal(await layout(), choice);
            assert.equal(await page.evaluate(() => target().serialize().widgets_values[0]), choice);
        }
        await menu.selectOption("竖向 BA");
        const size = await image("a").evaluate(img => [img.naturalWidth, img.naturalHeight]);
        await page.evaluate(() => {
            window.preview = add("PreviewImage", 1130, 160);
            target().connect(0, preview, 0);
        });
        await run();
        await page.waitForFunction(() => preview.imgs?.[0]?.naturalWidth > 0);
        assert.deepEqual(await page.evaluate(() => [preview.imgs[0].naturalWidth, preview.imgs[0].naturalHeight]),
            [size[0], 2 * size[1]]);
        await page.evaluate(() => ed.graph.remove(preview));
        await menu.selectOption("横向 AB");
        // Transparent synthetic preview with a solid marker at each extreme corner.
        await page.evaluate(() => {
            const root = document.querySelector(".funcode-image-compare").shadowRoot;
            const view = root.querySelector(".view");
            const tile = document.createElement("canvas");
            tile.width = view.clientWidth;
            tile.height = view.clientHeight;
            const ctx = tile.getContext("2d");
            for (const [x, y, color] of [[0, 0, "red"], [tile.width - 12, 0, "lime"],
                [0, tile.height - 12, "blue"], [tile.width - 12, tile.height - 12, "yellow"]]) {
                ctx.fillStyle = color;
                ctx.fillRect(x, y, 12, 12);
            }
            ctx.fillStyle = "#fedcba7f";
            ctx.fillRect(80, 90, 5, 50);
            root.querySelector(".a").src = tile.toDataURL();
            ctx.fillStyle = "rgb(10,20,30)";
            ctx.fillRect(100, 200, 6, 6);
            root.querySelector(".b").src = tile.toDataURL();
        });
        await page.waitForFunction(() => [...document.querySelector(".funcode-image-compare").shadowRoot
            .querySelectorAll("img")].every(img => img.complete && img.src.startsWith("data:")));
        await point(.5, .5);
        const shot = await view.screenshot();
        const corners = await page.evaluate(async data => {
            const img = new Image();
            img.src = "data:image/png;base64," + data;
            await img.decode();
            const tile = document.createElement("canvas");
            const w = tile.width = img.naturalWidth, h = tile.height = img.naturalHeight;
            const ctx = tile.getContext("2d");
            ctx.drawImage(img, 0, 0);
            return [[0,0], [w-1,0], [0,h-1], [w-1,h-1]].map(([x,y]) =>
                [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
        }, shot.toString("base64"));
        // The Nodes 2.0 compositor may round a channel by one level.
        assert.deepEqual(corners.map(rgb => rgb.map(n => n >= 254 ? 255 : n <= 1 ? 0 : n)), [[255,0,0], [0,255,0], [0,0,255], [255,255,0]]);
        await tools.click();
        for (const mode of ["1", "5", "10", "heat"]) {
            await host.locator(".diff").selectOption(mode);
            const pixels = await host.locator(".difference").evaluate(c => {
                const ctx = c.getContext("2d");
                return [0, 201].map(y => [...ctx.getImageData(102, y, 1, 1).data].slice(0, 3));
            });
            assert.deepEqual(pixels[0], [0,0,0]);
            assert.deepEqual(pixels[1], mode === "heat" ? [90,0,0] :
                [10,20,30].map(n => Math.min(255, n * Number(mode))));
        }
        await host.locator(".diff").selectOption("");
        await tools.click();
        await view.focus();
        await point(.35, .5);
        await page.keyboard.press("l");
        assert.equal(await layout(), "分割 左右 3500");
        const locked = await page.evaluate(() => structuredClone(ed.graph.serialize()));
        await page.evaluate(data => ed.loadGraphData(data), locked);
        await host.waitFor();
        assert.equal(await layout(), "分割 左右 3500");
        await run();
        await slider.waitFor();
        await point(.75, .4);
        assert.equal(await layout(), "分割 左右 3500");
        const legacy = locked.nodes.find(n => n.type === type);
        legacy.outputs = [];
        legacy.widgets_values = [];
        delete legacy.widgets_values_named;
        legacy.inputs = legacy.inputs.filter(input => input.type === "IMAGE");
        await page.evaluate(data => ed.loadGraphData(data), locked);
        await host.waitFor();
        assert.equal(await layout(), "横向 AB");
        assert.ok(await page.evaluate(() => target().inputs.slice(0, 2).every(i => i.link != null)));
        assert.equal(await page.evaluate(() => target().outputs[0].type), "IMAGE");
        await run();
        await slider.waitFor();
        await page.evaluate(() => { window.loader = ed.graph._nodes.find(n => n.comfyClass === "LoadImage"); });
        await page.evaluate(() => target().disconnectInput(0));
        await image("a").waitFor({ state: "detached" });
        await image("b").waitFor();
        assert.equal(await slider.count(), 0);
        await run();
        await page.waitForFunction(() => {
            const output = ed.nodeOutputs[target().id];
            return output?.a_images?.length === 0 && output.b_images.length === 1;
        });
        assert.equal(await image("b").evaluate(el => getComputedStyle(el).clipPath), "none");
        await page.evaluate(() => {
            const repeat = add("RepeatImageBatch", 385, 150);
            repeat.widgets.find(w => w.name === "amount").value = 3;
            loader.connect(0, repeat, 0);
            repeat.connect(0, target(), 0);
            const batch = add("ImageBatch", 385, 390);
            loader.connect(0, batch, 0);
            ed.graph._nodes.find(n => n.comfyClass === "ImageInvert").connect(0, batch, 1);
            batch.connect(0, target(), 1);
        });
        await run();
        await host.getByText("1 / 3").waitFor();
        await host.getByText("1 / 2").waitFor();
        await slider.waitFor();
        assert.ok(await page.evaluate(() => {
            const { a_images, b_images } = ed.nodeOutputs[target().id];
            return [...a_images, ...b_images].every(item => item.type === "temp");
        }));
        const b = await image("b").getAttribute("src");
        await host.getByRole("button", { name: "A 下一张" }).click();
        await host.getByText("2 / 3").waitFor();
        assert.equal(await image("b").getAttribute("src"), b);
        await host.getByRole("button", { name: "B 下一张" }).click();
        await host.getByText("2 / 2").waitFor();
        assert.notEqual(await image("b").getAttribute("src"), b);
        assert.ok(await host.getByRole("button", { name: "B 下一张" }).isDisabled());
        await host.getByRole("button", { name: "A 上一张" }).click();
        await host.getByText("1 / 3").waitFor();
        await host.getByText("2 / 2").waitFor();
        const saved = await page.evaluate(() => structuredClone(ed.graph.serialize()));
        const record = saved.nodes.find(n => n.type === type);
        assert.deepEqual(record.widgets_values || [], ["横向 AB"]);
        assert.ok(!JSON.stringify(record).includes("funcode.compare."));
        await page.evaluate(data => ed.loadGraphData(data), saved);
        await host.waitFor();
        await run();
        await slider.waitFor();
        await host.getByText("1 / 3").waitFor();
        await page.evaluate(() => {
            window.copy = target().clone();
            copy.pos = [700, 560];
            ed.graph.add(copy);
        });
        await host.nth(1).waitFor();
        await host.first().locator(".tools select").selectOption("竖向 BA");
        assert.equal(await page.evaluate(() => copy.widgets[0].value), "横向 AB");
        await page.evaluate(() => ed.graph.remove(copy));
        await host.nth(1).waitFor({ state: "detached" });
        assert.ok(await page.evaluate(() => !!LiteGraph.registered_node_types.ImageCompare));
        const bounds = await view.boundingBox();
        await page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height - 3);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width + 35, bounds.y + bounds.height + 35, { steps: 5 });
        await page.mouse.up();
        await page.waitForFunction(w => target().size[0] > w, original[0]);
        await view.hover();
        await page.mouse.wheel(0, -120);
        await page.waitForFunction(() => ed.canvas.ds.scale > 1);
        const scaled = await view.boundingBox();
        await page.mouse.move(scaled.x + scaled.width * .4, scaled.y + scaled.height * .7);
        assert.equal(await slider.getAttribute("aria-valuenow"), "40");
        const start = await page.evaluate(() => ed.canvas.ds.offset[0]);
        await page.mouse.down({ button: "middle" });
        await page.mouse.move(scaled.x + scaled.width * .5, scaled.y + scaled.height * .7);
        await page.mouse.up({ button: "middle" });
        assert.notEqual(await page.evaluate(() => ed.canvas.ds.offset[0]), start);
        await page.evaluate(() => ed.graph.remove(target()));
        await host.waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
    });
}
