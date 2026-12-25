// Opt in only on an isolated ComfyUI. Submits the included text-only example.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const example = require("../workflows/Text_Compare_FunCode.json");
const url = process.env.FUNCODE_TEST_TEXT_COMPARE_URL;
const type = "TextCompareFunCodeNode";
const selector = ".funcode-text-compare";

for (const vue of [false, true]) {
    const mode = vue ? "Nodes 2.0" : "Classic";
    test("Text Compare · " + mode, { skip: !url }, async t => {
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1620, height: 1050 } });
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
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
        await page.evaluate(async ({ example, type }) => {
            window.editor = window.comfyAPI.app.app;
            window.compareNode = () => editor.graph._nodes.find(n => n.comfyClass === type);
            window.reopen = async data => {
                await editor.loadGraphData(data);
                editor.canvas.ds.scale = 1;
                editor.canvas.ds.offset = [0, 0];
            };
            await reopen(example);
            // Exercise the real buttons without overwriting the user's clipboard.
            window.copies = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async text => window.copies.push(text),
            } });
        }, { example, type });
        const host = page.locator(selector);
        const inside = s => host.locator(s);
        const left = inside(".a .pane"), right = inside(".b .pane");
        const run = () => page.evaluate(() => editor.queuePrompt(0, 1));
        const inject = (a, b) => page.evaluate(([a, b]) =>
            compareNode().onExecuted({ text_pairs: [{ a, b }] }), [a, b]);
        const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const screenshot = async name => {
            if (process.env.FUNCODE_SCREENSHOTS) {
                await page.screenshot({ path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-" + name + ".png" });
                if (name === "example") {
                    const box = await host.boundingBox();
                    await page.screenshot({
                        path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-node.png",
                        clip: { x: box.x - 20, y: box.y - 84, width: box.width + 40, height: box.height + 106 },
                    });
                }
            }
        };
        await host.waitFor();
        await t.test("execute the example with no downstream node and compare both strings", async () => {
            await inside("#empty").waitFor();
            await run();
            await inside("mark").first().waitFor();
            await frame();
            await screenshot("example");
            assert.equal(await left.textContent(), example.nodes[0].widgets_values[0]);
            assert.equal(await right.textContent(), example.nodes[1].widgets_values[0]);
            assert.ok((await left.locator("mark").allTextContents()).includes("红"));
            assert.ok((await right.locator("mark").allTextContents()).includes("白"));
            assert.equal(await inside(".gap").count(), 2);
            assert.equal(await inside("#batch").isVisible(), false);
            await inside(".a .copy").click();
            await inside(".b .copy").click();
            assert.deepEqual(await page.evaluate(() => window.copies), example.nodes.slice(0, 2).map(n => n.widgets_values[0]));
            assert.equal(await inside('[data-result="done"]').count(), 2);
        });

        await t.test("connect swapped outputs to a second Text Compare and run downstream", async () => {
            await page.evaluate(type => {
                const dest = LiteGraph.createNode(type);
                dest.pos = [1340, 260];
                editor.graph.add(dest);
                compareNode().connect(1, dest, 0);
                compareNode().connect(0, dest, 1);
                window.dest = dest;
                const executed = dest.onExecuted;
                dest.onExecuted = function (data) {
                    window.downstream = data.text_pairs[0];
                    return executed.apply(this, arguments);
                };
            }, type);
            await run();
            await page.waitForFunction(() => window.downstream);
            assert.deepEqual(await page.evaluate(() => window.downstream), {
                a: example.nodes[1].widgets_values[0], b: example.nodes[0].widgets_values[0],
            });
            await page.evaluate(() => editor.graph.remove(window.dest));
            await frame();
            assert.equal(await host.count(), 1);
        });

        await t.test("copy original whitespace and tags, switch batches and reset for equal or empty texts", async () => {
            const a = "  <img src=x onerror=alert(1)>\r\n台词\t👋\n";
            const b = "  <b>旁白</b>\n";
            await page.evaluate(([a, b]) => compareNode().onExecuted({
                text_pairs: [{ a, b }, { a: "", b: "" }, { a: "", b: "新增" }],
            }), [a, b]);
            assert.equal(await inside(".pane img, .pane b").count(), 0);
            await inside(".a .copy").click();
            await inside(".b .copy").click();
            assert.deepEqual(await page.evaluate(() => copies.slice(-2)), [a, b]);
            await inside("#batch").selectOption({ index: 1 });
            assert.equal(await inside("#stats").textContent(), "两段文本相同");
            assert.equal(await inside("mark").count(), 0);
            assert.equal(await inside("#next").isDisabled(), true);
            await inside("#batch").selectOption({ index: 2 });
            assert.equal(await inside(".a .copy").isDisabled(), true);
            assert.equal(await right.textContent(), "新增");
            assert.equal(await left.textContent(), "");
        });

        await t.test("unavailable clipboard uses plain text fallback, failures stay visible", async () => {
            await inject("原文\n结尾", "原文结尾");
            assert.equal(await inside("mark").count(), 1);
            assert.equal(await left.locator("mark.newline").textContent(), "\n");
            await page.evaluate(() => {
                window.savedClipboard = navigator.clipboard;
                Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
                document.execCommand = cmd => {
                    window.fallback = [cmd, document.activeElement.value];
                    return window.copied;
                };
                window.copied = true;
            });
            try {
                await inside(".a .copy").click();
                assert.deepEqual(await page.evaluate(() => window.fallback), ["copy", "原文\n结尾"]);
                assert.equal(await inside(".a .copy").getAttribute("data-result"), "done");
                await page.evaluate(() => { window.copied = false; });
                await inside(".b .copy").click();
                assert.equal(await inside(".b .copy").getAttribute("data-result"), "error");
            } finally {
                await page.evaluate(() => {
                    Object.defineProperty(navigator, "clipboard", { configurable: true, value: window.savedClipboard });
                    delete document.execCommand;
                });
            }
        });

        await t.test("mouse selection, Ctrl+A and copying across a gap produce only original text", async () => {
            const text = "片头\n红色风衣\n结束";
            await inject(text, "片头\n白色风衣\n新增部分\n结束");
            await frame();
            const b = await left.boundingBox();
            await page.mouse.move(b.x + 13, b.y + 23);
            await page.mouse.down();
            await page.mouse.move(b.x + 98, b.y + 44, { steps: 8 });
            await page.mouse.up();
            const copySelection = () => left.evaluate(pane => {
                const data = new DataTransfer();
                pane.dispatchEvent(new ClipboardEvent("copy", {
                    bubbles: true, composed: true, cancelable: true, clipboardData: data,
                }));
                return data.getData("text/plain");
            });
            assert.equal(await copySelection(), "片头\n红色风衣");
            await page.keyboard.press("Control+a");
            assert.equal(await copySelection(), text);
        });

        await t.test("locate a change within a long wrapped line at reduced canvas zoom", async () => {
            const prefix = "画面保持静止。".repeat(300);
            await page.evaluate(() => { editor.canvas.ds.scale = 0.8; });
            await inject(prefix + "雨", prefix + "雪");
            await frame();
            await inside("#next").click();
            const mark = await left.locator("mark.active").boundingBox();
            const pane = await left.boundingBox();
            assert.ok(mark.y > pane.y && mark.y + mark.height <= pane.y + pane.height);
            await page.evaluate(() => { editor.canvas.ds.scale = 1; });
            await frame();
        });

        await t.test("wrapped lines, insertions, scrolling and difference navigation", async () => {
            const prefix = "开篇\n".repeat(40);
            const suffix = "结尾\n".repeat(25);
            const a = prefix + "红色风衣\n下一幕\n最后一句\n" + suffix;
            const b = prefix + "白色风衣\n" + "很长的新增内容。".repeat(20) + "\n下一幕\n最后两句\n" + suffix;
            await inject(a, b);
            await frame();
            const tops = () => inside(".pane").evaluateAll(panes => panes.map(p => p.scrollTop));
            const checkRows = async () => {
                const heights = await inside(".pane").evaluateAll(panes => panes.map(p =>
                    [...p.children].map(row => row.offsetHeight)));
                assert.deepEqual(heights[0], heights[1]);
                assert.ok(heights[0].some(h => h > 100));
            };
            await checkRows();
            await inside("#next").click();
            assert.equal(await inside("#position").textContent(), "1 / 3");
            assert.equal(await left.locator(".active").textContent(), "红");
            await inside("#next").click();
            assert.equal(await right.locator(".active").count(), 1);
            assert.equal(await left.locator(".active").count(), 0);
            await inside("#next").click();
            await inside("#next").click();
            await inside("#prev").click();
            assert.equal(await inside("#position").textContent(), "3 / 3");
            let [x, y] = await tops();
            assert.ok(x > 500 && x === y);
            const scale = () => page.evaluate(() => editor.canvas.ds.scale);
            await left.click();
            await page.mouse.wheel(0, 165);
            await page.waitForFunction(([s, initialTop]) => {
                const [a, b] = document.querySelector(s).shadowRoot.querySelectorAll(".pane");
                return a.scrollTop === b.scrollTop && a.scrollTop > initialTop;
            }, [selector, x]);
            assert.equal(await scale(), 1);
            await inside("#sync").click();
            await right.evaluate(el => { el.scrollTop = 40; });
            await frame();
            [x, y] = await tops();
            assert.ok(x !== y && y === 40);
            await inside("#sync").click();
            assert.deepEqual(await tops(), [40, 40]);
            await page.evaluate(() => compareNode().setSize([540, 390]));
            await frame();
            await checkRows();
            await screenshot("narrow");
        });

        await t.test("resize by dragging the bottom corner with long text on screen", async () => {
            const corner = () => page.evaluate(() => {
                const n = compareNode();
                const box = document.querySelector('[data-node-type="TextCompareFunCodeNode"]')?.getBoundingClientRect();
                const origin = editor.canvas.canvas.getBoundingClientRect();
                return [box?.right ?? origin.x + n.pos[0] + n.size[0], box?.bottom ?? origin.y + n.pos[1] + n.size[1]];
            });
            const [x, y] = await corner();
            await page.mouse.move(x - 6, y - 6);
            await page.mouse.down();
            await page.mouse.move(x + 60, y + 70, { steps: 8 });
            await page.mouse.up();
            await frame();
            const [w, h] = await corner();
            assert.ok(w > x + 40 && h > y + 50, JSON.stringify({ x, y, w, h }));
            const panel = await host.boundingBox();
            assert.ok(panel.y + panel.height <= h + 1);
        });

        await t.test("saved workflow contains only the wires and layout, reopening and cached execution work", async () => {
            const workflow = await page.evaluate(() => structuredClone(editor.graph.serialize()));
            const saved = workflow.nodes.find(n => n.type === type);
            assert.ok(!JSON.stringify(saved).includes("新增内容"));
            assert.deepEqual(saved.inputs.map(i => i.link), [1, 2]);
            await page.evaluate(data => reopen(data), workflow);
            await host.waitFor();
            assert.deepEqual(await page.evaluate(() => [...compareNode().size]), saved.size);
            await run();
            await inside("mark").first().waitFor();
            assert.equal(await left.textContent(), example.nodes[0].widgets_values[0]);
            await page.evaluate(() => compareNode().disconnectInput(0));
            await inside("#empty").waitFor();
            assert.equal(await left.textContent(), "");
            assert.equal(await inside(".b .copy").isDisabled(), true);
        });
        assert.deepEqual(errors, []);
    });
}
