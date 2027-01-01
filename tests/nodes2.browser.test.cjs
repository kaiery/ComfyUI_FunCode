// Run against an isolated local ComfyUI with this checkout installed, e.g.
// FUNCODE_TEST_COMFY_URL=http://127.0.0.1:8281 node --test tests/nodes2.browser.test.cjs
// Only the browser graph is edited. No model jobs are submitted.
const assert = require("node:assert/strict");
const { test } = require("node:test");

const url = process.env.FUNCODE_TEST_COMFY_URL;
const promptType = "PromptGroupsFunCodeNode";
const canvasType = "CanvasEditorFunCodeNode";
const videoType = "PreviewVideoFunCodeNode";

for (const vue of [false, true]) {
  test(vue ? "Nodes 2.0" : "Classic", { skip: !url }, async t => {
    const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || "playwright-core");
    const browser = await chromium.launch({
      headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1610, height: 1180 } });
    const errors = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "GET") return route.fulfill({ json: {} });
      const settings = await (await route.fetch()).json();
      await route.fulfill({ json: { ...settings, "Comfy.VueNodes.Enabled": vue } });
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(type => window.app?.extensionManager?.workflow?.tabsRestored &&
      !window.app.extensionManager.spinner && !!window.LiteGraph?.registered_node_types?.[type],
      canvasType, { timeout: 45000 });
    await page.keyboard.press("Escape");

    const create = async type => {
      await page.evaluate(type => {
        const app = window.comfyAPI.app.app;
        app.graph.clear();
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
        const node = LiteGraph.createNode(type);
        node.pos = [440, 150];
        app.graph.add(node);
      }, type);
    };

    await t.test("reopened group text and connected slots survive edits and moves", async () => {
      await create(promptType);
      const root = page.locator(".funcode-prompt-groups");
      const areas = root.locator("textarea");
      const add = root.getByText("+ Group", { exact: true });
      const reopen = () => page.evaluate(async () => {
        const app = window.comfyAPI.app.app;
        const workflow = structuredClone(app.graph.serialize());
        await app.loadGraphData(workflow);
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
      });
      const state = () => page.evaluate(async type => {
        const app = window.comfyAPI.app.app;
        const node = app.graph._nodes.find(n => n.comfyClass === type);
        const { output, workflow } = await app.graphToPrompt();
        const saved = workflow.nodes.find(n => n.type === type);
        const inputs = output[node.id].inputs;
        return {
          saved: JSON.parse(saved.properties.prompt_groups_payload).groups.map(g => g.text),
          queued: JSON.parse(inputs.groups_json).groups.map(g => g.text),
          links: node.inputs.map((slot, i) => [slot.name, node.getInputLink(i)?.id]).filter(x => x[1] != null),
          upstream: [inputs.group_1_text, inputs.group_2_text],
        };
      }, promptType);
      await areas.first().fill("first");
      await reopen();
      await areas.first().fill("edited after reload");
      const edit = await state();
      assert.deepEqual(edit.saved, ["edited after reload"]);
      assert.deepEqual(edit.queued, edit.saved);
      await add.click();
      await areas.nth(1).fill("second");
      await page.evaluate(type => {
        const app = window.comfyAPI.app.app;
        const node = app.graph._nodes.find(n => n.comfyClass === type);
        for (const i of [1, 2]) {
          const source = LiteGraph.createNode("PrimitiveString");
          source.pos = [100, i * 185];
          app.graph.add(source);
          source.connect(0, node, node.findInputSlot("group_" + i + "_text"));
        }
      }, promptType);
      const before = await state();
      assert.equal(before.links.length, 2);
      await root.getByRole("button", { name: "Up", exact: true }).nth(1).click();
      const moved = await state();
      assert.deepEqual(moved.queued, ["second", "edited after reload"]);
      assert.deepEqual(moved.upstream, before.upstream);
      assert.deepEqual(moved.links, before.links.slice().reverse());
      await reopen();
      assert.deepEqual(await state(), moved);
      await root.getByRole("button", { name: "Remove", exact: true }).first().click();
      const remaining = await state();
      assert.deepEqual(remaining.links, [before.links[0]]);
      assert.deepEqual(remaining.queued, ["edited after reload"]);

      for (let i = 1; i < 10; i++) await add.click();
      assert.equal(await areas.count(), 10);
      await areas.nth(9).fill("tenth");
      await reopen();
      await areas.nth(9).waitFor({ state: "attached" });
      assert.equal(await areas.count(), 10);
      assert.equal((await state()).queued.at(-1), "tenth");
    });

    await t.test("the wired video toggle works before running and survives old workflow migration", async () => {
      assert.equal(await page.evaluate(() => !!LiteGraph.registered_node_types.PreviewVideoV2FunCodeNode), false);
      await create(videoType);
      const embed = page.locator('[data-node-type="PreviewVideoFunCodeNode"] [data-widget-name="include_workflow_metadata"]');
      const toggle = page.getByRole("button", { name: "自动保存视频" });
      const state = () => page.evaluate(async type => {
        const app = window.comfyAPI.app.app;
        const n = app.graph._nodes.find(node => node.comfyClass === type);
        const options = [];
        n.getExtraMenuOptions(app.canvas, options);
        const { output } = await app.graphToPrompt();
        return {
          visible: n.widgets.filter(w => !w.hidden).map(w => w.name),
          height: n.size[1], minimum: n.computeSize()[1], inputs: output[n.id].inputs,
          menu: options.filter(Boolean).map(o => o.content),
        };
      }, videoType);
      await page.waitForFunction(() => window.comfyAPI.app.app.graph._nodes[0].widgets
        .find(w => w.name === "include_workflow_metadata").hidden);
      const local = await state();
      assert.equal(local.inputs.auto_save, false);
      assert.equal(local.inputs.include_workflow_metadata, true);
      assert.equal(local.height, local.minimum);
      assert.equal(await toggle.count(), 0);
      assert.equal(await embed.count(), 0);
      assert.deepEqual(local.visible, ["format", "codec", "filename", "file", "Open Gallery"]);
      await page.evaluate(() => {
        const app = window.comfyAPI.app.app;
        const n = app.graph._nodes[0];
        const source = LiteGraph.createNode("LoadVideo");
        source.pos = [100, 150];
        app.graph.add(source);
        source.connect(0, n, n.findInputSlot("video"));
        n.widgets.find(w => w.name === "filename").value = "项目 A/组1/Take_01";
      });
      await toggle.waitFor();
      const connected = await state();
      assert.deepEqual(connected.visible, ["include_workflow_metadata", "format", "codec", "filename", "video_info"]);
      assert.equal(connected.height, connected.minimum);
      assert.equal(connected.inputs.filename, "项目 A/组1/Take_01");
      assert.ok(connected.inputs.video);
      assert.ok(![...local.menu, ...connected.menu].some(item => /Auto Save Video|Save Current Video|^Save video$/i.test(item)));
      if (vue) {
        const root = page.locator('[data-node-type="PreviewVideoFunCodeNode"]');
        await embed.waitFor();
        await root.locator('[data-widget-name="filename"]').waitFor();
        assert.equal(await root.locator('[data-widget-name="file"],[data-widget-name="Open Gallery"],[data-widget-name="auto_save"]').count(), 0);
      }
      assert.equal(await toggle.getAttribute("aria-pressed"), "false");
      await toggle.click();
      assert.equal((await state()).inputs.auto_save, true);
      await page.evaluate(async type => {
        const app = window.comfyAPI.app.app;
        app.graph._nodes[0].widgets.find(w => w.name === "include_workflow_metadata").value = false;
        const workflow = structuredClone(app.graph.serialize());
        const n = workflow.nodes.find(node => node.type === type);
        n.type = n.properties["Node name for S&R"] = "PreviewVideoV2FunCodeNode";
        await app.loadGraphData(workflow);
      }, videoType);
      await toggle.waitFor();
      const reopened = await state();
      assert.equal(reopened.inputs.auto_save, true);
      assert.equal(reopened.inputs.include_workflow_metadata, false);
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
      assert.equal(reopened.inputs.filename, connected.inputs.filename);
      assert.deepEqual(reopened.visible, connected.visible);
      assert.equal(reopened.height, connected.height);
      await page.evaluate(type => {
        const n = window.comfyAPI.app.app.graph._nodes.find(node => node.comfyClass === type);
        n.disconnectInput(n.findInputSlot("video"));
      }, videoType);
      await toggle.waitFor({ state: "detached" });
      const unlinked = await state();
      assert.equal(unlinked.inputs.auto_save, false);
      assert.equal(unlinked.inputs.include_workflow_metadata, false);
      assert.equal(unlinked.height, local.height);
      assert.equal(await embed.count(), 0);
      assert.deepEqual(unlinked.visible, local.visible);

      // A separate Boolean connection still needs a row for its socket.
      await page.evaluate(() => {
        const graph = window.comfyAPI.app.app.graph;
        const node = graph._nodes[0];
        const flag = LiteGraph.createNode("PrimitiveBoolean");
        graph.add(flag);
        flag.connect(0, node, node.findInputSlot("include_workflow_metadata"));
      });
      const wiredFlag = await state();
      assert.ok(Array.isArray(wiredFlag.inputs.include_workflow_metadata));
      assert.ok(wiredFlag.minimum > local.minimum);
      if (vue) await embed.waitFor();
      await page.evaluate(() => {
        const node = window.comfyAPI.app.app.graph._nodes[0];
        node.disconnectInput(node.findInputSlot("include_workflow_metadata"));
      });
      const detachedFlag = await state();
      assert.equal(detachedFlag.height, local.height);
      assert.deepEqual(detachedFlag.visible, local.visible);
    });

    await t.test("video footer leaves the native resize corner usable in both directions", async () => {
      await create(videoType);
      await page.evaluate(type => {
        const app = window.comfyAPI.app.app;
        const n = app.graph._nodes[0];
        const source = LiteGraph.createNode(type);
        source.pos = [70, 150];
        app.graph.add(source);
        source.connect(0, n, n.findInputSlot("video"));
      }, videoType);
      const toggle = page.getByRole("button", { name: "自动保存视频" });
      await toggle.click();
      // Supply a tiny portrait video to the actual ComfyUI player without a job or input file.
      const webm = await page.evaluate(async () => {
        const c = document.createElement("canvas");
        c.width = 64;
        c.height = 120;
        const ctx = c.getContext("2d");
        const stream = c.captureStream(30);
        const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
        const blob = new Promise(resolve => { recorder.ondataavailable = e => resolve(e.data); });
        recorder.start();
        for (let i = 0; i < 12; i++) {
          ctx.fillStyle = i % 2 ? "#4ad" : "#49a";
          ctx.fillRect(0, 0, c.width, c.height);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        recorder.stop();
        stream.getTracks().forEach(track => track.stop());
        return [...new Uint8Array(await (await blob).arrayBuffer())];
      });
      await page.route("**/view?*resize.webm*", route => route.fulfill({
        contentType: "video/webm", body: Buffer.from(webm),
      }));
      await page.evaluate(() => {
        const app = window.comfyAPI.app.app;
        const n = app.graph._nodes[0];
        const output = {
          images: [{ type: "output", subfolder: "", filename: "resize.webm" }], animated: [true],
          video_info: [{ width: 64, height: 120, fps: 30, frames: 433, duration: 14.43 }],
        };
        app.nodeOutputs[n.id] = output;
        n.onExecuted(output);
      });
      await page.waitForFunction(() => [...document.querySelectorAll("video")].some(
        v => v.currentSrc.includes("resize.webm") && v.videoWidth === 64
      ) && document.querySelector(".funcode-video-info")?.clientHeight === 22);
      assert.equal(await toggle.getAttribute("data-saved"), "true");
      assert.equal(await toggle.locator(".save-check").isVisible(), true);
      const corner = () => page.evaluate(async type => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { graph, canvas } = window.comfyAPI.app.app;
        const n = graph._nodes[0];
        const bounds = document.querySelector('[data-node-type="' + type + '"]')?.getBoundingClientRect();
        const origin = canvas.canvas.getBoundingClientRect();
        return {
          x: bounds?.right ?? origin.x + n.pos[0] + n.size[0],
          y: bounds?.bottom ?? origin.y + n.pos[1] + n.size[1],
          size: [...n.size],
        };
      }, videoType);
      const drag = async ({ x, y }, dx, dy) => {
        await page.mouse.move(x - 6, y - 6);
        await page.mouse.down();
        await page.mouse.move(x - 6 + dx, y - 6 + dy, { steps: 12 });
        await page.mouse.up();
        return corner();
      };
      const initial = await corner();
      const wider = await drag(initial, 25, 0);
      assert.ok(wider.x > initial.x + 20);
      const saved = await page.evaluate(() => window.comfyAPI.app.app.graph.serialize().nodes[0].size);
      assert.deepEqual(saved, wider.size);
      const larger = await drag(wider, 37, 95);
      assert.ok(larger.x > initial.x + 50 && larger.y > initial.y + 80);
      const smaller = await drag(larger, -150, -165);
      assert.ok(smaller.x < initial.x - 60 && smaller.y < larger.y - 80);
      if (!vue) assert.ok(smaller.y < initial.y - 55);
      assert.equal(await page.locator(".funcode-video-info").evaluate(el => el.clientHeight), 22);
      await page.evaluate(async () => {
        const app = window.comfyAPI.app.app;
        await app.loadGraphData(structuredClone(app.graph.serialize()));
      });
      assert.deepEqual((await corner()).size, smaller.size);
      assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    });

    await t.test("canvas fits both orientations and text controls stay inside the node", async () => {
      await create(canvasType);
      const add = page.getByRole("button", { name: "新建文字或空层", exact: true });
      const addText = async () => {
        await add.click();
        await page.getByRole("button", { name: "＋ 文字", exact: true }).click();
      };
      await add.waitFor();
      assert.equal(await page.locator('.lg-node[data-node-type="CanvasEditorFunCodeNode"]').count(), vue ? 1 : 0);
      for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
        await page.evaluate(([w, h]) => {
          window.comfyAPI.app.app.graph._nodes[0].canvasInstance.setCanvasSize(w, h);
        }, [w, h]);
        await page.waitForFunction(([w, h]) => {
          const editor = window.comfyAPI.app.app.graph._nodes[0].canvasInstance;
          const bounds = editor.displayWrapper.getBoundingClientRect();
          const image = editor.canvas.upperCanvasEl.getBoundingClientRect();
          return editor.canvas.width === w && editor.canvas.height === h &&
            image.width > 0 && image.height > 0 && image.left >= bounds.left &&
            image.right <= bounds.right && image.top >= bounds.top && image.bottom <= bounds.bottom;
        }, [w, h]);
        const before = await page.locator(".ce-stage").boundingBox();
        await addText();
        await page.keyboard.insertText("画布测试");
        await page.keyboard.press("Escape");
        assert.deepEqual(await page.locator(".ce-stage").boundingBox(), before);
        const clickable = await page.evaluate(() => {
          const panel = window.comfyAPI.app.app.graph._nodes[0].canvasInstance.textPanel;
          return [...panel.querySelectorAll("button,input,select")].every(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          });
        });
        assert.ok(clickable);
        await page.getByRole("button", { name: "文字的位置、缩放和旋转" }).click();
        assert.equal(await page.locator(".ce-transform").isVisible(), true);
        assert.deepEqual(await page.locator(".ce-stage").boundingBox(), before);
      }
      await page.evaluate(() => window.comfyAPI.app.app.graph._nodes[0].setSize([344, 458]));
      await addText();
      assert.ok(await page.locator(".ce-text").isVisible());
      assert.ok(await page.locator(".ce-panel").evaluate(el => el.scrollWidth <= el.clientWidth));
    });
    assert.deepEqual(errors, []);
  });
}
