import { post, request } from "./media.js";

const groups = { models: "模型资料", favorites: "我的收藏", presets: "组合预设", curves: "曲线预设及常用关联", settings: "模型库设置" };

export const backupControls = `
    <section class="backup">
        <div><h3>备份与恢复</h3><p>共享模型资料和设置，以及我的收藏和预设。<br>仅包含已保存的数据，不含模型文件和预览素材。</p></div>
        <div class="backup-actions">
            <button type="button" id="export-backup">导出备份</button>
            <button type="button" id="import-backup">导入备份</button>
            <input type="file" accept=".json,application/json" id="backup-file" hidden>
        </div>
    </section>`;

export const importPreview = `
    <section id="import-preview" hidden>
        <h3>确认导入</h3>
        <p id="backup-name"></p>
        <table>
            <thead><tr><th>内容</th><th>新增</th><th>冲突</th><th>相同</th></tr></thead>
            <tbody>${Object.entries(groups).map(([id, label]) =>
                `<tr id="count-${id}"><th scope="row">${label}</th><td></td><td></td><td></td></tr>`).join("")}</tbody>
        </table>
        <label class="check"><input type="checkbox" id="overwrite">用备份整条覆盖冲突记录</label>
        <p id="import-summary" aria-live="polite"></p>
        <p>按模型相对路径和预设目录、名称匹配。模型资料和设置由本实例共享。导入立即生效，保留备份以外的记录。</p>
        <div class="backup-actions">
            <button id="import-back">返回设置</button>
            <button id="import-apply" class="primary">确认导入</button>
        </div>
    </section>`;

export function bindBackup(ui, hasDraft, onImported) {
    const { get, signal } = ui;
    const file = get("#backup-file"), preview = get("#import-preview");
    const overwrite = get("#overwrite"), apply = get("#import-apply");
    const choose = get("#import-backup");
    let pending;

    get("#export-backup").onclick = () => ui.save(async () => {
        const data = await request("backup", {}, signal);
        if (signal.aborted) return;
        if (data.format !== "FunCode.ModelGallery") throw new Error("无法读取备份，请检查后端版本。");
        const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "FunCode-ModelGallery-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        ui.status("已生成 JSON 备份，请在浏览器下载记录中查看。");
    });

    function back() {
        pending = null;
        preview.hidden = true;
        get("form").hidden = get("footer").hidden = false;
        ui.status();
        choose.focus();
    }
    choose.onclick = () => {
        if (hasDraft()) return ui.status("设置有未保存的更改，请先保存或取消修改后再导入。", true);
        file.click();
    };
    file.onchange = () => ui.save(async () => {
        const selected = file.files[0];
        file.value = "";
        if (!selected) return;
        if (selected.size > 16 * 1024 * 1024) throw new Error("备份文件不能超过 16 MiB。");
        let backup;
        try {
            backup = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer()));
        } catch {
            throw new Error("无法读取 JSON，请选择由模型库导出的备份文件。");
        }
        ui.status("正在核对备份…");
        const { counts, token } = await post("preview-import", { backup }, signal);
        if (signal.aborted) return;
        pending = { backup, token };
        let added = 0, changed = 0;
        for (const id of Object.keys(groups)) {
            const row = counts[id] || { added: 0, changed: 0, same: 0 }, cells = get("#count-" + id).cells;
            cells[1].textContent = row.added;
            cells[2].textContent = row.changed;
            cells[3].textContent = row.same;
            added += row.added;
            changed += row.changed;
        }
        get("#backup-name").textContent = selected.name;
        overwrite.checked = false;
        overwrite.closest("label").hidden = !changed;
        overwrite.onchange = () => {
            const replace = overwrite.checked ? changed : 0;
            apply.disabled = !added && !replace;
            get("#import-summary").textContent = !added && !changed ? "没有需要导入的新内容。" :
                `将新增 ${added} 条，覆盖 ${replace} 条，保留本地冲突记录 ${changed - replace} 条。`;
        };
        overwrite.onchange();
        ui.status();
        get("form").hidden = get("footer").hidden = true;
        preview.hidden = false;
        get("#import-back").focus();
    });
    get("#import-back").onclick = back;
    apply.onclick = () => ui.save(async () => {
        if (!pending) return;
        ui.status("正在导入…");
        const result = await post("import", { ...pending, overwrite: overwrite.checked }, signal);
        if (signal.aborted) return;
        back();
        onImported(result);
        ui.status(`已导入 ${result.imported} 条记录，模型库已更新。`);
    });
}
