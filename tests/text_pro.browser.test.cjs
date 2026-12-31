// Opt in with an isolated ComfyUI. Only queues the bundled text → Preview Any graph.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const demo = require("../workflows/Text_Pro_FunCode.json");
const { url, openTextNode, queueText, checkCommentShortcut } = require("./text_browser.cjs");
const type = "TextProFunCodeNode";

async function queueAndRead(page, area) {
    const { prompt, outputs } = await queueText(page, () => area.press("Control+Enter"));
    assert.deepEqual(prompt["1"].inputs, { value: await area.inputValue() });
    return outputs["2"].text[0];
}

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("Text Pro · " + mode, { skip: !url }, async t => {
        const { page, area, frame, errors } = await openTextNode(t, type, vue, vue ? "dark" : "light");
        const bar = page.locator(".fc-drafts");
        const tab = id => bar.locator('[data-id="' + id + '"]');
        const action = name => bar.locator('[data-action="' + name + '"]');
        const menu = page.locator(".fc-draft-menu");
        const command = name => menu.locator('[data-action="' + name + '"]');
        const load = async workflow => {
            await page.evaluate(async data => { await editor.loadGraphData(data); resetView(); }, workflow);
            await bar.waitFor();
            await frame();
        };

        await bar.waitFor();
        assert.equal(await page.evaluate(() => source().title), "Text Pro FunCode");
        assert.equal(await tab(1).getAttribute("aria-selected"), "true");
        assert.ok(await action("switch").isDisabled());
        await checkCommentShortcut(page, area);

        const first = "// @title 南山\n" + "山景\n".repeat(90);
        await page.evaluate(value => { source().widgets[0].value = value; }, first);
        assert.match(await tab(1).getAttribute("aria-label"), /南山/);
        await area.evaluate(el => { el.setSelectionRange(98, 105, "backward"); el.scrollTop = 610; });
        await action("add").click();
        assert.equal(await area.inputValue(), "");
        assert.ok(await area.evaluate(el => el === document.activeElement));
        await area.fill("// @title 海边\n蓝色的海");
        assert.match(await tab(2).getAttribute("aria-label"), /海边/);
        await action("switch").click();
        assert.equal(await area.inputValue(), first);
        assert.deepEqual(await area.evaluate(el =>
            [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop]), [98, 105, "backward", 610]);
        await action("switch").click();
        await action("copy").click();
        assert.equal(await area.inputValue(), "// @title 海边\n蓝色的海");
        assert.match(await tab(3).getAttribute("aria-label"), /海边 - 副本/);
        await area.fill("夜景");
        await tab(3).dblclick();
        await menu.locator("input").fill("夜晚 <b>");
        await menu.locator("input").press("Enter");
        assert.match(await tab(3).getAttribute("aria-label"), /夜晚 <b>/);
        await tab(2).click({ button: "middle" });
        assert.equal(await tab(2).count(), 0);
        await action("all").click();
        await command("restore").click();
        assert.equal(await area.inputValue(), "// @title 海边\n蓝色的海");
        await tab(2).click({ button: "right" });
        await command("pin").click();
        await tab(2).click({ button: "middle" });
        await tab(1).dragTo(tab(3), { targetPosition: { x: 22, y: 10 } });
        assert.deepEqual(await bar.locator("[role=tab]").allTextContents(), ["2", "3", "1"]);
        await tab(3).hover();
        const tip = page.locator(".fc-draft-tip");
        await tip.waitFor();
        assert.match(await tip.textContent(), /夜晚 <b>/);
        assert.equal(await tip.locator("b").count(), 0);
        await action("all").click();
        await menu.locator("input").fill("山景");
        assert.deepEqual(await menu.locator("[data-id]").allTextContents(), ["1南山"]);
        await menu.locator("input").press("Enter");
        assert.equal(await area.inputValue(), first);

        const saved = await page.evaluate(() => structuredClone(editor.graph.serialize()));
        assert.deepEqual(saved.nodes[0].widgets_values, [first]);
        const drafts = saved.nodes[0].properties.funcode_text_drafts;
        assert.deepEqual(drafts.drafts, [
            { id: 2, pinned: true, text: "// @title 海边\n蓝色的海" },
            { id: 3, name: "夜晚 <b>", text: "夜景" }, { id: 1 },
        ]);
        await load(saved);
        assert.equal(await area.inputValue(), first);
        await action("switch").click();
        assert.equal(await area.inputValue(), "// @title 海边\n蓝色的海");
        await tab(3).click();
        assert.equal(await area.inputValue(), "夜景");
        await action("all").click();
        assert.ok(await command("restore").isDisabled());
        await page.keyboard.press("Escape");

        // Verify the last active tab remains fully visible across narrow panel sizes.
        await page.evaluate(() => {
            const node = source(), data = node.serialize();
            data.properties.funcode_text_drafts = { version: 1, next: 102, current: 101, previous: 1,
                drafts: Array.from({ length: 101 }, (_, i) => ({ id: i + 1 })) };
            node.configure(data);
        });
        for (const width of [400, 250, 210]) {
            await page.evaluate(width => source().setSize([width, 165]), width);
            await frame();
            assert.ok(await bar.evaluate(b => {
                const list = b.querySelector(".fc-draft-tabs");
                const current = list.querySelector("[aria-selected=true]");
                const x = current.offsetLeft - list.scrollLeft;
                return b.scrollWidth === b.clientWidth && current.dataset.id === "101" &&
                    x >= 0 && x + current.offsetWidth <= list.clientWidth;
            }));
        }
        await action("all").click();
        await menu.locator("input").fill("74");
        await menu.locator("input").press("Enter");
        assert.equal(await tab(74).getAttribute("aria-selected"), "true");

        await load(demo);
        assert.equal(await area.inputValue(), demo.nodes[0].widgets_values[0]);
        assert.equal(await queueAndRead(page, area), "雨后的站台，一位身穿红风衣的旅客在等车。\n" +
            "平视远景，铁轨从画面左下方延伸到远处。\n夕阳穿过站台顶棚，在积水中映出金色倒影。");
        await tab(2).click();
        await area.fill("第二版 // 备注\n只在编辑器显示");
        await area.press("Control+End");
        await area.press("Control+/");
        assert.equal(await area.inputValue(), "第二版 // 备注\n// 只在编辑器显示");
        assert.ok(await area.evaluate(el => document.activeElement === el));
        assert.equal(await queueAndRead(page, area), "第二版");
        await action("all").click();
        await page.evaluate(() => editor.graph.clear());
        await page.locator(".fc-drafts,.fc-draft-menu,.fc-draft-tip").first().waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
    });
}
