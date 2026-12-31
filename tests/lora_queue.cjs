// Fast jobs can emit PreviewAny output before ComfyUI routes onExecuted to the
// active workflow. Capture the browser event and check the exact queued job.
exports.queuePreviews = async function queuePreviews(page, nodeIds) {
    await page.evaluate(async () => {
        if (window.previewResults) return;
        const { api } = await import("/scripts/api.js");
        window.previewResults = new Map();
        api.addEventListener("executed", ({ detail }) => {
            if (!detail.output?.text) return;
            const key = detail.prompt_id;
            if (!window.previewResults.has(key)) window.previewResults.set(key, {});
            window.previewResults.get(key)[detail.node] = detail.output.text[0];
        });
    });
    const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/api/prompt")),
        page.evaluate(() => editor.queuePrompt(0, 1)),
    ]);
    const { prompt_id } = await response.json();
    await page.waitForFunction(({ id, nodeIds }) =>
        nodeIds.every(n => window.previewResults.get(id)?.[n] !== undefined),
    { id: prompt_id, nodeIds }, { timeout: 10000 });
    return page.evaluate(id => window.previewResults.get(id), prompt_id);
};
