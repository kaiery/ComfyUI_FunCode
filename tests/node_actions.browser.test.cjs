// Use a disposable ComfyUI. No installed weights or queued jobs required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { url, openTextNode } = require("./text_browser.cjs");

async function actionStyle(button) {
    return button.evaluate(el => {
        const css = getComputedStyle(el);
        const svg = getComputedStyle(el.querySelector("svg"));
        return {
            fill: css.backgroundColor, shadow: css.boxShadow, color: css.color,
            font: css.fontSize, weight: css.fontWeight, gap: css.gap,
            icon: svg.width, stroke: svg.stroke,
        };
    });
}

async function checkTabs(page) {
    const colors = await page.evaluate(() => {
        const tabs = document.querySelector(".fc-draft-tabs");
        const frame = tabs.closest('[data-part="node-frame"]');
        const ctx = new OffscreenCanvas(1, 1).getContext("2d");
        function rgb(value) {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);
            return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
        }
        const active = getComputedStyle(tabs.querySelector("[aria-selected=true]"));
        const other = getComputedStyle(tabs.querySelector("[aria-selected=false]"));
        return {
            title: rgb(frame ? getComputedStyle(frame).backgroundColor : source().renderingColor),
            panel: rgb(frame ? getComputedStyle(frame).getPropertyValue("--node") : source().renderingBgColor),
            active: rgb(active.backgroundColor), other: rgb(other.backgroundColor),
            weights: [active.fontWeight, other.fontWeight],
        };
    });
    assert.deepEqual(colors.weights, ["400", "400"]);
    assert.deepEqual(colors.active, colors.title);
    assert.ok(colors.other.every((v, i) => Math.abs(v - colors.panel[i] * 0.95) <= 1), JSON.stringify(colors));
    return colors;
}

for (const vue of [false, true]) {
    test("Flat model buttons and node-coloured tabs · " + (vue ? "Nodes2" : "Classic"), { skip: !url }, async t => {
        const { page, frame, errors } = await openTextNode(t, "TextProFunCodeNode", vue, "light");
        await page.route("**/funcode/models/info?*", r => r.fulfill({ json: { path: "Example.pt" } }));
        await page.evaluate(() => {
            for (const [type, y] of [["DiffusionModelLoaderFunCodeNode", 455], ["LoraStackModelOnlyFunCodeNode", 660]]) {
                const node = LiteGraph.createNode(type);
                node.pos = [360, y];
                editor.graph.add(node);
                node.setSize([520, node.size[1]]);
                if (type === "DiffusionModelLoaderFunCodeNode") {
                    node.widgets.find(w => w.name === "unet_name").value = "Example.pt";
                }
            }
        });
        const buttons = [".funcode-lora-stack .presets", ".funcode-model-picker .open",
            ".funcode-lora-stack .open"].map(selector => page.locator(selector));
        for (const button of buttons) await button.waitFor();
        assert.equal(await buttons[1].innerText(), "更换");
        assert.equal(await buttons[2].innerText(), "选择");
        assert.equal(await buttons[2].getAttribute("aria-label"), "选择 LoRA");
        await page.locator(".fc-drafts [data-action=add]").click();
        const first = page.locator('.fc-draft-tabs [data-id="1"]');
        await first.click();
        await frame();
        await checkTabs(page);

        for (const palette of ["light", "dark", "nord", "solarized"]) {
            await page.mouse.move(10, 10);
            await page.evaluate(p => editor.extensionManager.setting.set("Comfy.ColorPalette", p), palette);
            await page.evaluate(() => {
                source().setColorOption(LGraphCanvas.node_colors.green);
                editor.canvas.setDirty(true, true);
            });
            await frame();
            const expected = await actionStyle(buttons[0]);
            assert.equal(expected.weight, "400");
            assert.equal(expected.fill, "rgba(0, 0, 0, 0)");
            assert.equal(expected.shadow, "none");
            assert.equal(expected.stroke, expected.color);
            for (const button of buttons.slice(1)) assert.deepEqual(await actionStyle(button), expected);
            const green = await checkTabs(page);
            assert.notDeepEqual(green.active, green.other);

            const hovered = [];
            for (const button of buttons) {
                await button.hover();
                hovered.push(await actionStyle(button));
            }
            assert.notEqual(hovered[0].fill, expected.fill);
            for (const style of hovered.slice(1)) assert.deepEqual(style, hovered[0]);
        }

        await page.locator('.fc-draft-tabs [data-id="2"]').click();
        await page.evaluate(async () => {
            const { previewColors } = await import("/extensions/ComfyUI_FunCode/node_colors/selection.js");
            window.restorePreview = previewColors(editor.canvas, [source()], LGraphCanvas.node_colors.blue);
        });
        await frame();
        const preview = await checkTabs(page);
        await page.evaluate(() => restorePreview());
        await frame();
        assert.notDeepEqual((await checkTabs(page)).active, preview.active);
        await page.evaluate(() => { source().setColorOption(null); editor.canvas.setDirty(true, true); });
        await frame();
        await checkTabs(page);
        assert.deepEqual(errors, []);
    });
}
