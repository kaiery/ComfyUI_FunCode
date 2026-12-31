// Use a disposable ComfyUI instance. Both text suites queue real, model-free jobs.
const assert = require("node:assert/strict");
const url = process.env.FUNCODE_TEST_TEXT_COMMENTS_URL;

async function openTextNode(t, type, vue, palette) {
    const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
    const browser = await chromium.launch({
        headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.route("**/api/settings", async route => {
        if (route.request().method() !== "GET") return route.fulfill({ json: {} });
        const settings = await (await route.fetch()).json();
        await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": palette } });
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
        !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[type],
        type, { timeout: 45000 });
    await page.keyboard.press("Escape");
    await page.evaluate(type => {
        window.editor = window.comfyAPI.app.app;
        window.source = () => editor.graph._nodes.find(n => n.comfyClass === type);
        window.resetView = () => {
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [0, 0];
        };
        editor.graph.clear();
        resetView();
        const node = LiteGraph.createNode(type);
        node.pos = [360, 190];
        editor.graph.add(node);
    }, type);
    const area = page.locator("textarea.funcode-comment-input");
    const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    return { page, area, frame, errors };
}

async function queueText(page, submit) {
    const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/api/prompt") && r.request().method() === "POST"),
        submit(),
    ]);
    assert.ok(response.ok());
    const { prompt_id: id } = await response.json();
    assert.ok(id);
    // A text-only job can finish before the POST response. ComfyUI then
    // sometimes misses the downstream preview, even for its native text nodes.
    const handle = await page.waitForFunction(async id => {
        const data = await (await fetch("/api/history/" + id, { cache: "no-store" })).json();
        return data[id];
    }, id, { polling: 125 });
    const job = await handle.jsonValue();
    await handle.dispose();
    assert.equal(job.status.status_str, "success");
    return { prompt: response.request().postDataJSON().prompt, outputs: job.outputs };
}

async function checkCommentShortcut(page, area) {
    await area.fill("甲\n  乙\n丙");
    await area.evaluate(el => el.setSelectionRange(4, 4));
    await area.press("Control+/");
    assert.equal(await area.inputValue(), "甲\n  // 乙\n丙");
    assert.deepEqual(await page.locator(".funcode-comment-ink span").allTextContents(), ["// 乙"]);
    await area.press("Control+z");
    assert.equal(await area.inputValue(), "甲\n  乙\n丙");
    await area.press("Control+y");
    assert.equal(await area.inputValue(), "甲\n  // 乙\n丙");
    await area.press("Control+/");
    await area.evaluate(el => el.setSelectionRange(0, 6, "backward"));
    await area.press("Control+/");
    assert.equal(await area.inputValue(), "// 甲\n  // 乙\n丙");
    await area.press("Control+/");
    assert.equal(await area.inputValue(), "甲\n  乙\n丙");
    assert.equal(await area.evaluate(el => el.selectionDirection), "backward");
    await area.fill("// ");
    await area.press("Control+/");
    assert.equal(await area.inputValue(), "");
}

module.exports = { url, openTextNode, queueText, checkCommentShortcut };
