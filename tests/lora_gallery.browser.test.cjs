// Run sequentially with lora_stack.browser.test.cjs, only on a disposable CPU test instance.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { queuePreviews } = require("./lora_queue.cjs");
const example = require("../workflows/LoRA_Stack_Model_Only_FunCode.json");
const url = process.env.FUNCODE_TEST_LORA_URL;
const type = "LoraStackModelOnlyFunCodeNode";
const blue = "A/Blue.safetensors", clip = "B/Clip.safetensors";
const endpoint = url + "/api/funcode/models/";
const id = { kind: "loras", path: blue };
const get = async (action, query = {}) => (await fetch(endpoint + action + "?" + new URLSearchParams(query))).json();
async function write(action, data, status = 200) {
    const response = await fetch(endpoint + action, {
        method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" },
    });
    const result = await response.json();
    assert.equal(response.status, status, action + " " + JSON.stringify(result));
    return result;
}
async function fixture() {
    const info = await (await fetch(url + "/api/object_info/FunCodeTinySource")).json();
    assert.ok(info.FunCodeTinySource, "Requires the disposable CPU test fixture");
    assert.equal((await get("details", id)).media.length, 4);
}
async function reset() {
    const saved = await get("settings");
    if (saved.revision) await write("settings", { revision: saved.revision, settings: saved.defaults });
    const model = await get("details", id);
    if (model.revision) await write("edit", { ...id, revision: model.revision });
    await write("favorite", { ...id, favorite: false });
    for (const preset of (await get("presets")).presets) {
        if (preset.folder === "测试/风格") await write("delete-preset", preset);
    }
}
test("gallery write routes reject invalid requests, stale edits and arbitrary media selectors", { skip: !url }, async t => {
    await fixture();
    await reset();
    t.after(reset);
    assert.equal((await fetch(endpoint + "favorite", { method: "POST", body: "{}" })).status, 415);
    await write("favorite", { ...id, path: "../bad.pt", favorite: true }, 400);
    await write("favorite", { ...id, favorite: "yes" }, 400);
    await write("bases", { models: [{ ...id, path: "C:/outside.pt" }] }, 400);
    await write("edit", { ...id, cover: "../other.jpg", revision: "" }, 400);
    const first = await write("edit", { ...id, alias: "test", revision: "" });
    await write("edit", { ...id, alias: "overwrite", revision: "" }, 409);
    assert.equal((await get("details", id)).revision, first.revision);
    const media = (await get("details", id)).media[2].id;
    const wrong = new URLSearchParams({ ...id, path: clip, media });
    assert.equal((await fetch(endpoint + "thumbnail?" + wrong)).status, 404);
    assert.equal((await fetch(endpoint + "video?" + new URLSearchParams({ ...id, media }))).status, 404);
    const { revision, defaults } = await get("settings");
    await write("settings", { revision, settings: { ...defaults, delay: 3100 } }, 400);
    await write("settings", { revision, settings: defaults });
    await write("settings", { revision, settings: defaults }, 409);
});

for (const vue of [false, true]) {
    const mode = vue ? "Nodes2" : "Classic";
    test("Gallery management · " + mode, { skip: !url }, async t => {
        await fixture();
        await reset();
        t.after(reset);
        const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
        const browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, headless: true,
        });
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(5500);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.route("**/api/settings", async route => {
            if (route.request().method() !== "GET") return route.fulfill({ json: {} });
            const settings = await (await route.fetch()).json();
            await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue, "Comfy.ColorPalette": vue ? "dark" : "light" } });
        });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
            !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[type],
            type, { timeout: 45000 });
        await page.keyboard.press("Escape");
        await page.evaluate(async ({ example, type }) => {
            window.editor = window.comfyAPI.app.app;
            window.stackNode = () => editor.graph._nodes.find(n => n.comfyClass === type);
            window.copies = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async text => window.copies.push(text),
            } });
            await editor.loadGraphData(example);
            editor.canvas.ds.scale = 1;
            editor.canvas.ds.offset = [30, 0];
            editor.graph.remove(editor.graph.getNodeById(1));
            const source = LiteGraph.createNode("FunCodeTinySource");
            source.pos = [90, 150];
            editor.graph.add(source);
            source.connect(0, stackNode(), 0);
        }, { example, type });
        const host = page.locator(".funcode-lora-stack");
        const rows = host.locator(".row"), gallery = page.locator(".funcode-model-gallery");
        const preview = page.locator(".funcode-lora-preview"), modal = page.locator(".funcode-model-modal");
        const card = path => gallery.locator('[data-filename="loras/' + path + '"]');
        const blueCard = card(blue), clipCard = card(clip);
        const open = () => host.locator(".open").click();
        const esc = () => page.keyboard.press("Escape");
        const close = async () => { await esc(); await gallery.waitFor({ state: "detached" }); };
        const field = key => modal.locator('[name="' + key + '"]');
        const edit = async (item = blueCard) => {
            await item.locator("[data-action=edit]").click();
            await field("alias").waitFor();
        };
        const save = async () => {
            await modal.locator("#save").click();
            await modal.waitFor({ state: "detached" });
        };
        const read = () => page.evaluate(() => JSON.parse(stackNode().widgets[0].value));
        const run = async words => {
            assert.equal((await queuePreviews(page, [3]))[3], words);
        };
        const shot = async (suffix, target = modal.locator("dialog")) => {
            if (process.env.FUNCODE_SCREENSHOTS) {
                await target.screenshot({ path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-" + suffix + ".png" });
            }
        };
        const checkWidth = async (width, height) => {
            await page.setViewportSize({ width, height });
            assert.ok(await modal.locator("dialog").evaluate(el => {
                const box = el.getBoundingClientRect(), body = el.querySelector(".body");
                return box.x >= 0 && box.y >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 &&
                    el.scrollWidth <= el.clientWidth + 1 && body.scrollWidth <= body.clientWidth + 1;
            }));
        };
        const steps = [];
        const step = (name, fn) => steps.push([name, fn]);

        step("V2 identity, safe rendering, prompt binding, name modes and opt-in weight", async () => {
            const path = "Set/Style 007.safetensors";
            const item = card(path);
            await open();
            const search = gallery.locator("input[type=search]");
            const extended = gallery.locator("#extended input");
            await gallery.locator('.folder[title="loras/"]').click();
            await gallery.locator("#scope").selectOption("all");
            assert.equal(await extended.isChecked(), false);
            await search.fill("Studio Palette oceanmist");
            await gallery.getByText("0 个模型", { exact: true }).waitFor();
            await extended.check();
            await gallery.getByText("1 个模型", { exact: true }).waitFor();
            await extended.uncheck();
            await gallery.getByText("0 个模型", { exact: true }).waitFor();
            await extended.check();
            await item.locator("[data-action=edit]").click();
            await modal.locator("#profile h2").waitFor();
            assert.equal(await modal.locator("#profile h2").textContent(), "Studio Palette");
            await modal.locator("#file-path").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "Set/Style 007");
            assert.equal(await modal.locator("#copy-status").textContent(), "已复制相对路径");
            await modal.locator("#profile h2 button").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "Studio Palette");
            assert.equal(await modal.locator("#copy-status").textContent(), "已复制模型名称");
            assert.match(await modal.locator("#file-meta").textContent(), /^LoRA/);
            assert.equal(await modal.locator("#profile article a").getAttribute("href"), "https://example.org/");
            assert.equal(await modal.locator("#profile script, #profile img").count(), 0);
            const article = modal.locator("#profile article");
            const quotes = article.locator("blockquote");
            assert.equal(await quotes.count(), 2);
            assert.deepEqual(await quotes.first().locator("p").allTextContents(), ["mist", "Negative: haze"]);
            assert.deepEqual(await quotes.last().locator("p").allTextContents(), ["line one", "line two", "line three"]);
            const description = await article.textContent();
            assert.ok(description.includes("A > B & C < D \"x\" 'y'\u00a0★"));
            assert.ok(description.includes("<img src=x onerror=alert(1)> &gt;"));
            assert.equal(await article.locator("pre").textContent(), "&gt; literal\n");
            assert.equal(await modal.locator("#profile article span").evaluate(el => el.style.color), "rgb(170, 187, 204)");
            assert.equal(await modal.locator("#position").textContent(), "1 / 2");
            await shot("materials");
            await modal.locator("[data-panel=examples]").click();
            await modal.getByRole("button", { name: "复制正向提示词" }).click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "violet sky");
            assert.match(await modal.locator("#examples").textContent(), /18446744073709551615/);
            await shot("examples");
            await modal.locator("[data-action=next]").click();
            assert.doesNotMatch(await modal.locator("#examples").textContent(), /violet sky/);
            await modal.locator("[data-panel=profile]").click();
            await modal.getByText("采用", { exact: true }).click();
            assert.equal(await field("weight").inputValue(), "0.7");
            await esc();
            await gallery.locator("#settings").click();
            await field("nameMode").selectOption("version");
            await field("useRecommendation").check();
            await save();
            await item.getByText("Studio Palette · Violet", { exact: true }).waitFor();
            await item.click();
            await item.locator("[data-action=use]").click();
            await item.locator(".added").waitFor();
            await close();
            assert.equal((await read()).rows[0].weight, 0.7);
            await rows.getByText("Set/Studio Palette · Violet", { exact: true }).waitFor();
            await rows.first().locator("[data-action=edit]").click();
            await modal.locator("#profile h2").waitFor();
            assert.equal(await gallery.count(), 0);
            assert.equal(await modal.locator("#profile h2").textContent(), "Studio Palette");
            await modal.locator("#file-name").click();
            await modal.locator("#profile h2 button").press("Enter");
            assert.deepEqual(await page.evaluate(() => copies.slice(-2)), ["Set/Style 007", "Studio Palette"]);
            await modal.locator("[data-panel=examples]").click();
            assert.match(await modal.locator("#examples").textContent(), /violet sky/);
            await modal.locator("[data-panel=edit]").click();
            await field("alias").fill("取消本次编辑");
            await esc();
            await modal.waitFor({ state: "detached" });
            assert.equal(await rows.first().locator(".name span").textContent(), "Set/Studio Palette · Violet");
            await run("oceanmist");
            await open();
            await gallery.locator("input[type=search]").fill("Style 007");
            await item.click();
            await item.locator("[data-action=remove]").click();
            await gallery.locator("#settings").click();
            await modal.locator("#defaults").click();
            await save();
            await close();
        });

        step("favorites stay separate from stack membership and survive refresh", async () => {
            await open();
            const star = blueCard.locator("[data-action=star]");
            await star.click();
            await blueCard.locator('[data-action=star][aria-pressed=true]').waitFor();
            await gallery.locator("#favorites").click();
            assert.equal(await gallery.locator("#total").textContent(), "1 个模型");
            await gallery.locator("[data-action=refresh]").click();
            await blueCard.waitFor();
            assert.equal(await star.getAttribute("aria-pressed"), "true");
            assert.equal(await rows.count(), 0);
            await star.click();
            await blueCard.waitFor({ state: "detached" });
            await gallery.locator("#favorites").click();
            await blueCard.click();
            await blueCard.locator("[data-action=use]").click();
            await close();
            await run("light, Blue");
        });

        step("multi-image editor, keyboard navigation, alias search and stable custom cover", async () => {
            await open();
            await edit();
            await modal.locator("[data-panel=profile]").click();
            await modal.locator("#profile h2 button").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "Blue");
            await modal.locator("[data-panel=edit]").click();
            assert.equal(await modal.locator("#position").textContent(), "1 / 4");
            await modal.locator("[data-action=prev]").click();
            assert.equal(await modal.locator("#position").textContent(), "4 / 4");
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowRight");
            assert.equal(await modal.locator("#position").textContent(), "2 / 4");
            await modal.locator("#set-cover").click();
            await modal.locator(".cover-mark").waitFor();
            await field("alias").fill("海岸柔光");
            await field("base").fill("Studio");
            await field("triggers").fill("ocean light, waves，WAVES");
            await field("notes").fill("黄昏场景，建议权重 0.65。");
            await modal.locator(".screen img").evaluate(img => img.decode());
            await shot("editor");
            await checkWidth(375, 680);
            await checkWidth(1440, 900);
            await save();
            await blueCard.getByText("海岸柔光", { exact: true }).waitFor();
            assert.ok((await blueCard.locator("img").getAttribute("src")).includes("cover="));
            await gallery.locator("input[type=search]").fill("柔光");
            await gallery.getByText("1 个模型", { exact: true }).waitFor();
            await blueCard.locator("[data-action=copy]").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "<lora:A/Blue:1>");
            await close();
            await rows.first().getByText("A/海岸柔光", { exact: true }).waitFor();
            await rows.first().hover();
            await preview.getByText("ocean light, waves", { exact: true }).waitFor();
            assert.equal(await preview.locator(".path").textContent(), "A/Blue");
            assert.equal(await preview.locator(".meta strong").textContent(), "Studio");
            assert.ok((await preview.locator("img").getAttribute("src")).includes("cover="));
            await run("ocean light, waves");
        });

        step("stack names follow the alias on add and reset without changing the underlying path", async () => {
            const before = await read();
            assert.equal(before.rows[0].path, blue);
            await open();
            await blueCard.click();
            await blueCard.locator("[data-action=remove]").click();
            await blueCard.click();
            await blueCard.locator("[data-action=use]").click();
            await close();
            await rows.first().getByText("A/海岸柔光", { exact: true }).waitFor();
            await rows.first().locator("[data-action=color]").click();
            const swatch = page.locator(".fc-colors .fc-presets button").nth(16);
            const hex = await swatch.getAttribute("data-hex");
            await swatch.click();
            await esc();
            await open();
            await edit();
            await field("alias").fill("");
            await save();
            await rows.first().getByText("A/Blue", { exact: true }).waitFor({ state: "attached" });
            await edit();
            await field("alias").fill("海岸柔光");
            await save();
            await close();
            await rows.first().getByText("A/海岸柔光", { exact: true }).waitFor();
            assert.equal(await rows.first().evaluate(el => el.style.getPropertyValue("--row-color")), hex);
            assert.deepEqual(await page.evaluate(() => stackNode().serialize().properties.funcode_lora_colors),
                { [blue]: hex });
            assert.deepEqual(await read(), before);
        });

        step("clicking between text fields lets the keyboard edit saved triggers and notes", async () => {
            await open();
            await edit();
            assert.equal(await field("triggers").inputValue(), "ocean light, waves");
            assert.equal(await field("notes").inputValue(), "黄昏场景，建议权重 0.65。");
            // fill() sets focus programmatically and skips the native mouse focus transition.
            await field("triggers").click();
            await page.keyboard.press("Control+a");
            await page.keyboard.type("sunset");
            await page.keyboard.press("Enter");
            await page.keyboard.insertText("晚霞");
            assert.equal(await field("triggers").inputValue(), "sunset\n晚霞");
            await field("notes").click();
            await page.keyboard.press("Control+a");
            await page.keyboard.insertText("建议权重 ");
            await page.keyboard.type("0.75");
            assert.equal(await field("notes").inputValue(), "建议权重 0.75");
            await save();
            await edit();
            assert.equal(await field("triggers").inputValue(), "sunset, 晚霞");
            assert.equal(await field("notes").inputValue(), "建议权重 0.75");
            await esc();
            await modal.waitFor({ state: "detached" });
            await close();
            await run("sunset, 晚霞");
        });

        step("settings download a backup, preview conflicts and restore saved fields and favorites", async () => {
            await write("favorite", { ...id, favorite: true });
            await open();
            await gallery.locator("#settings").click();
            const file = modal.locator("#backup-file");
            const download = page.waitForEvent("download");
            await modal.locator("#export-backup").click();
            const artifact = await download;
            assert.match(artifact.suggestedFilename(), /^FunCode-ModelGallery-.*\.json$/);
            const path = await artifact.path();
            const buffer = require("node:fs").readFileSync(path);
            const contents = JSON.parse(buffer.toString("utf8"));
            assert.equal(contents.models[0].fields.notes, "建议权重 0.75");
            await write("favorite", { ...id, favorite: false });
            await write("edit", { ...id, notes: "local", revision: (await get("details", id)).revision });
            await file.setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{") });
            await modal.locator(".message.error").waitFor();
            const choose = async () => {
                const chooser = page.waitForEvent("filechooser");
                await modal.locator("#import-backup").click();
                await (await chooser).setFiles({ name: artifact.suggestedFilename(), mimeType: "application/json", buffer });
                await modal.locator("#import-preview").waitFor();
            };
            await choose();
            assert.equal(await modal.locator("#count-models td").nth(1).textContent(), "1");
            assert.equal(await modal.locator("#count-favorites td").first().textContent(), "1");
            assert.equal(await modal.locator("#overwrite").isChecked(), false);
            await shot("import");
            await checkWidth(375, 680);
            await checkWidth(1440, 900);
            await modal.locator("#import-back").click();
            assert.equal((await get("backup")).favorites.length, 0);
            await choose();
            await modal.locator("#import-apply").click();
            await modal.getByText(/已导入 1 条/).waitFor();
            assert.equal((await get("details", id)).fields.notes, "local");
            assert.equal((await get("backup")).favorites.length, 1);
            await rows.first().getByText("A/Blue", { exact: true }).waitFor({ state: "attached" });
            await choose();
            assert.ok(await modal.locator("#import-apply").isDisabled());
            await modal.locator("#overwrite").check();
            await modal.locator("#import-apply").click();
            await modal.getByText(/已导入 1 条/).waitFor();
            await esc();
            await blueCard.getByText("海岸柔光", { exact: true }).waitFor();
            await close();
            await rows.first().getByText("A/海岸柔光", { exact: true }).waitFor();
            await run("sunset, 晚霞");
        });

        step("conflicting edits keep the draft, re-read uses the saved version and Escape returns to gallery", async () => {
            await open();
            await edit();
            assert.equal(await modal.locator("#position").textContent(), "2 / 4");
            await field("notes").fill("本地草稿");
            const actual = await get("details", id);
            await write("edit", { ...id, alias: "其他窗口", revision: actual.revision, base: "Studio", triggers: "test" });
            await modal.locator("#save").click();
            await modal.locator(".message.error").waitFor();
            assert.equal(await field("notes").inputValue(), "本地草稿");
            await modal.getByText("重新读取").click();
            await field("alias").waitFor();
            assert.equal(await field("alias").inputValue(), "其他窗口");
            await field("triggers").fill("");
            await save();
            await edit(clipCard);
            await modal.locator("video:visible").waitFor();
            await esc();
            await modal.waitFor({ state: "detached" });
            assert.ok(await gallery.isVisible());
            assert.equal(await page.locator(".funcode-model-modal video").count(), 0);
            await close();
            await run("light, Blue");
        });

        step("settings clear caches and control defaults and sources without overriding fixed steps", async () => {
            await open();
            await gallery.locator("#settings").click();
            await field("weight").fill("0.8");
            for (const key of ["step", "shiftStep", "ctrlStep", "wheelStep"]) assert.equal(await field(key).count(), 0);
            await field("delay").fill("50");
            await field("playback").selectOption("off");
            await field("triggerSource").selectOption("text");
            await field("rememberBase").check();
            await shot("settings");
            await checkWidth(390, 690);
            await checkWidth(1440, 900);
            await modal.locator("#clear-cache").click();
            await modal.getByText(/已清空预览/).waitFor();
            await save();
            await blueCard.locator("[data-action=copy]").click();
            assert.equal(await page.evaluate(() => copies.at(-1)), "<lora:A/Blue:0.8>");
            await clipCard.hover();
            await page.waitForTimeout(450);
            assert.equal(await clipCard.locator("video").count(), 0);
            await edit(clipCard);
            assert.equal(await modal.locator("video").count(), 0);
            await modal.locator("#play").click();
            await modal.locator("video:visible").waitFor();
            await esc();
            await close();
            await run("sky, test");
            assert.equal((await read()).rows[0].weight, 1);
            const weight = rows.first().locator(".weight input");
            await weight.dblclick();
            assert.equal((await read()).rows[0].weight, 1);
            await rows.first().locator("[data-action=minus]").click();
            assert.equal((await read()).rows[0].weight, 0.95);
            await weight.click();
            await page.mouse.wheel(0, 120);
            await page.waitForFunction(() => stackNode().widgets[0].stackPanel.state.rows[0].weight === 0.94);
            await weight.press("Enter");
        });

        step("base lookup only scans the search scope and a slow second batch never blocks browsing", async () => {
            const api = "**/api/funcode/models/bases";
            const sizes = [];
            let release;
            const held = new Promise(resolve => { release = resolve; });
            await page.route(api, async route => {
                const { models } = route.request().postDataJSON();
                sizes.push(models.length);
                if (sizes.length === 3) await held;
                await route.continue().catch(() => {});
            });
            await open();
            const search = gallery.locator("input[type=search]");
            await search.fill("Clip");
            await gallery.getByText("1 个模型", { exact: true }).waitFor();
            await gallery.locator("#base-toggle").click();
            await gallery.locator('#base-list button[title="Tiny"]').waitFor();
            assert.deepEqual(sizes, [1]);
            await esc();
            await search.fill("");
            await gallery.getByText("125 个模型", { exact: true }).waitFor();
            const later = page.waitForRequest(req => req.url().endsWith("/models/bases") &&
                req.postDataJSON().models.length > 12);
            await gallery.locator("#base-toggle").click();
            await later;
            await gallery.locator('#base-list button[title="Tiny"]').waitFor();
            assert.equal(await gallery.locator("#base-status").textContent(), "读取中 12 / 123");
            await esc();
            release();
            await blueCard.locator("[data-action=copy]").click();
            assert.deepEqual(sizes, [1, 12, 80]);
            await page.unroute(api);
            await close();
        });

        step("metadata and manual base filter, remembered tab, other types, media fallback", async () => {
            await open();
            await gallery.locator("#base-toggle").click();
            await gallery.locator('#base-list button[title="Studio"]').waitFor();
            await gallery.getByText(/优先手动值与元数据/).waitFor();
            await shot("base-filter", gallery.locator("main"));
            await gallery.locator('#base-list button[title="Studio"]').click();
            await gallery.getByText("1 个模型", { exact: true }).waitFor();
            await close();
            await open();
            await blueCard.waitFor();
            assert.equal(await gallery.locator("#total").textContent(), "1 个模型");
            await gallery.locator("[data-action=clear-base]").click();
            await gallery.locator("#base-toggle").click();
            await esc();
            assert.equal(await gallery.locator("#bases").isVisible(), false);
            await gallery.locator('[data-tab="embeddings"]').click();
            await edit(gallery.locator('[data-filename="embeddings/Test/Token.safetensors"]'));
            assert.equal(await field("triggers").isVisible(), false);
            await esc();
            await gallery.locator('[data-tab="loras"]').click();
            await edit(card("B/No preview.safetensors"));
            assert.ok(await modal.locator("#set-cover").isDisabled());
            await esc();
            await clipCard.click();
            await clipCard.locator("[data-action=use]").click();
            await close();
            assert.equal((await read()).rows[1].weight, 0.8);
            await rows.last().hover();
            await preview.locator("img:visible").waitFor();
            assert.equal(await preview.locator("video").count(), 0);
        });

        step("nested presets, append skips duplicates, replace restores settings, update and delete confirmations", async () => {
            const presets = () => host.locator(".presets").click();
            const colors = () => page.evaluate(() => stackNode().serialize().properties.funcode_lora_colors);
            const originalColors = await colors();
            assert.ok(originalColors[blue]);
            await rows.last().locator("input[type=checkbox]").uncheck();
            const original = await read();
            await presets();
            await field("folder").fill("测试/风格");
            await field("name").fill("海岸组合");
            await modal.locator("#save").click();
            await modal.getByText("预设已保存").waitFor();
            const saved = (await get("presets")).presets.find(p => p.folder === "测试/风格" && p.name === "海岸组合");
            assert.deepEqual(saved.rows, original.rows);
            await esc();
            await modal.waitFor({ state: "detached" });
            await rows.last().locator("[data-action=remove]").click();
            await rows.first().locator("[data-action=plus]").click();
            await presets();
            await modal.locator("#folder").selectOption("测试/风格");
            assert.ok((await modal.locator("dialog").boundingBox()).height < 500);
            await shot("presets");
            await checkWidth(375, 670);
            await checkWidth(1440, 900);
            await modal.locator("#append").click();
            assert.deepEqual(await colors(), originalColors);
            assert.deepEqual((await read()).rows.map(row => row.weight), [0.99, 0.8]);
            assert.equal((await read()).rows[1].enabled, false);
            await rows.first().locator("input[type=checkbox]").click({ modifiers: ["Alt"] });
            await presets();
            await modal.locator("#replace").click();
            await modal.locator("#confirm").click();
            assert.deepEqual(await read(), original);
            assert.deepEqual(await colors(), originalColors);
            const serialized = await page.evaluate(async () => {
                const stack = stackNode();
                const { output, workflow } = await editor.graphToPrompt();
                return [JSON.parse(output[stack.id].inputs.stack_config),
                    JSON.parse(workflow.nodes.find(n => String(n.id) === String(stack.id)).widgets_values[0])];
            });
            assert.deepEqual(serialized, [original, original]);
            await presets();
            await modal.locator("#overwrite").click();
            await modal.locator("#confirm").click();
            await modal.getByText("预设已保存").waitFor();
            await modal.locator("#delete").click();
            await esc();
            await modal.locator("#delete").click();
            await modal.locator("#confirm").click();
            await modal.getByText("预设已删除").waitFor();
            assert.equal((await get("presets")).presets.length, 0);
            await esc();
            assert.deepEqual(await read(), original);
            await open();
            await gallery.locator("#settings").click();
            await modal.locator("#defaults").click();
            await save();
            await close();
            assert.deepEqual((await get("settings")).settings, (await get("settings")).defaults);
            assert.deepEqual(await read(), original);
        });

        step("long preset collections and long paths scroll inside the dialog", async () => {
            const entries = Array.from({ length: 24 }, (_, index) => ({
                path: "Set/Style " + String(index).padStart(3, "0") + ".safetensors",
                enabled: index % 2 === 0, weight: index / 10,
            }));
            entries[1].path = "A/" + "超长名称".repeat(35) + ".safetensors";
            for (let i = 0; i < 10; i++) {
                await write("preset", { folder: "测试/风格", name: "预设 " + i, rows: entries, revision: "" });
            }
            await host.locator(".presets").click();
            await modal.locator("#rows .entry").last().waitFor();
            for (const selector of ["#rows", "#saved"]) {
                assert.ok(await modal.locator(selector).evaluate(el =>
                    el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
            }
            await modal.locator("#saved button").last().click();
            await checkWidth(375, 680);
            await checkWidth(1440, 900);
            await esc();
        });

        step("external-only stack picks up edited triggers on the next queued prompt", async () => {
            await page.evaluate(() => {
                const panel = stackNode().widgets[0].stackPanel;
                panel.value = "{}";
                panel.commit();
                const source = editor.graph._nodes.find(node => node.comfyClass === "FunCodeTinySource");
                source.connect(1, stackNode(), 1);
            });
            await run("light, Blue, Clip");
            await open();
            await edit();
            await field("triggers").fill("custom external");
            await save();
            await close();
            await run("custom external, light, Clip");
            assert.equal((await read()).rows.length, 0);
        });

        for (const [name, fn] of steps) {
            let passed = false;
            await t.test(name, async () => {
                try {
                    await fn();
                    assert.deepEqual(errors, []);
                    passed = true;
                } finally {
                    if (!passed && process.env.FUNCODE_SCREENSHOTS) {
                        await page.screenshot({ path: process.env.FUNCODE_SCREENSHOTS + "/" + mode + "-failure.png" });
                        if (errors.length) console.error(errors);
                    }
                }
            });
            if (!passed) break;
        }
    });
}
