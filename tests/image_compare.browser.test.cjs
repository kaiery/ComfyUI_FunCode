// Use a disposable CPU ComfyUI with two distinct input files sample-a.jpg and sample-b.jpg.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const url = process.env.FUNCODE_TEST_IMAGE_COMPARE_URL;
const type = "ImageCompareFunCodeNode";

for (const vue of [false, true]) {
    test("Compare Images FunCode · " + (vue ? "Nodes 2.0" : "Classic"), { skip: !url }, async t => {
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
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue } });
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
        assert.deepEqual(await page.evaluate(() => target().inputs.map(i => i.name)), ["image_a", "image_b"]);
        assert.equal(await page.evaluate(() => target().outputs.length), 0);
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
        assert.deepEqual(record.widgets_values || [], []);
        assert.ok(!JSON.stringify(record).includes("funcode.compare."));
        await page.evaluate(data => ed.loadGraphData(data), saved);
        await host.waitFor();
        await run();
        await slider.waitFor();
        await host.getByText("1 / 3").waitFor();
        await page.evaluate(() => ed.graph.remove(target()));
        await host.waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
    });
}
