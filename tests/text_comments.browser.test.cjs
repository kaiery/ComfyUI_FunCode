// Opt in with an isolated ComfyUI instance. Executes a text-only workflow.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { url, openTextNode, queueText, checkCommentShortcut } = require("./text_browser.cjs");
const type = "TextCommentsFunCodeNode";
const sample = "照片写实风格的 Cosplay 人像，\n// 低机位低角度拍摄，摄影机位于人物大腿中部高度，镜头由下向上朝向腰腹部拍摄，双腿在画面下方充分延展，头部向画面上方自然收拢，形成明显的 foreshortening 与近大远小透视。\n远景全身人像摄影，人物位于画面正中央，从头顶发丝到双脚鞋底完整呈现。";

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("Multiline comments · " + mode, { skip: !url }, async t => {
        const { page, area, frame, errors } = await openTextNode(t, type, vue, "dark");
        const ink = page.locator(".funcode-comment-ink");
        assert.equal(await page.evaluate(() => source().title), "Text FunCode");
        await checkCommentShortcut(page, area);
        assert.equal(await page.locator(".fc-drafts").count(), 0);
        await area.fill(sample);
        await ink.waitFor();
        await area.blur();
        assert.deepEqual(await ink.locator("span").allTextContents(), [sample.split("\n")[1]]);
        const colors = new Set();
        for (const palette of ["dark", "light", "nord", "solarized"]) {
            await page.evaluate(p => editor.extensionManager.setting.set("Comfy.ColorPalette", p), palette);
            await frame();
            const [body, comment] = await ink.evaluate(el =>
                [getComputedStyle(el).color, getComputedStyle(el.querySelector("span")).color]);
            assert.notEqual(body, comment);
            colors.add(comment);
            if (process.env.FUNCODE_SCREENSHOTS) {
                const rect = await area.boundingBox();
                await page.screenshot({
                    path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-" + palette + ".png",
                    clip: { x: rect.x - 28, y: rect.y - 90, width: rect.width + 56, height: rect.height + 120 },
                });
            }
        }
        assert.ok(colors.size >= 2);

        const ordinary = "https://example.com\n//文字\n1234 //567\n1234//567\n//\t文字\n//　文字\n//\n#abc 正文\n{a|b}";
        await area.fill("1234 // 567");
        assert.deepEqual(await ink.locator("span").allTextContents(), ["// 567"]);
        assert.equal(await ink.textContent(), "1234 // 567");
        await area.fill(ordinary);
        await ink.waitFor({ state: "hidden" });
        await area.press("Control+Home");
        await area.pressSequentially("//");
        assert.equal(await ink.locator("span").count(), 0);
        await area.press("Space");
        assert.deepEqual(await ink.locator("span").allTextContents(), ["// https://example.com"]);
        await area.press("Backspace");
        await ink.waitFor({ state: "hidden" });
        await area.press("Control+z");
        await ink.waitFor();
        assert.equal(await area.inputValue(), "// " + ordinary);
        await area.press("Control+y");
        await ink.waitFor({ state: "hidden" });
        await area.fill((sample + "\n\t// <b>原文</b>\n\n").repeat(12));
        assert.equal(await ink.locator("b").count(), 0);
        assert.equal(await ink.locator("span").count(), 24);
        for (const width of [314, 500]) {
            await page.evaluate(w => source().setSize([w, 250]), width);
            await frame();
            await area.evaluate(el => { el.scrollTop = el.scrollHeight; });
            await frame();
            const metrics = await area.evaluate(el => [el, el.nextElementSibling].map(e =>
                [e.clientWidth, e.scrollHeight, e.scrollTop]));
            assert.ok(metrics[0][2] > 0);
            assert.deepEqual(metrics[0], metrics[1]);
        }

        const raw = "1234 // 567\n　// 备注\n人像// 去掉\nhttps://example.com/a//b // 网址\n\n" + ordinary;
        await area.fill(raw);
        await area.blur();
        const saved = await page.evaluate(() => structuredClone(editor.graph.serialize()));
        assert.deepEqual(saved.nodes[0].widgets_values, [raw]);
        await page.evaluate(async data => {
            await editor.loadGraphData(data);
            resetView();
        }, saved);
        await ink.waitFor();
        assert.equal(await area.inputValue(), raw);
        assert.deepEqual(await ink.locator("span").allTextContents(), ["// 567", "// 备注", "// 去掉", "// 网址"]);
        const destId = await page.evaluate(() => {
            const dest = LiteGraph.createNode("TextCompareFunCodeNode");
            dest.pos = [370, 520];
            editor.graph.add(dest);
            source().connect(0, dest, 0);
            source().connect(0, dest, 1);
            return dest.id;
        });
        await area.fill(raw + "\n临时隐藏这一行");
        await area.press("Control+End");
        await area.press("Control+/");
        assert.equal(await area.inputValue(), raw + "\n// 临时隐藏这一行");
        const { outputs } = await queueText(page, () => area.press("Control+Enter"));
        const expected = "1234\n人像\nhttps://example.com/a//b\n\n" + ordinary;
        assert.deepEqual(outputs[destId].text_pairs, [{ a: expected, b: expected }]);
        await page.evaluate(() => editor.graph.clear());
        await ink.waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
    });
}
