import { request, post } from "./media.js";
import { modal } from "./modal.js";
import { backupControls, bindBackup, importPreview } from "./backup.js";

// First paint and old workflows use the original values until the server responds.
export const settings = {
    weight: 1, step: 0.5, shiftStep: 0.1, ctrlStep: 0.01, wheelStep: 0.05,
    delay: 300, playback: "hover", triggerSource: "auto", rememberBase: false,
    nameMode: "file", useRecommendation: false,
};
export const galleryEvents = new EventTarget();
export const canPlay = target => settings.playback === "hover" || settings.playback === target;
let initial;

function update(values) {
    if (!Object.keys(values).some(k => values[k] !== settings[k])) return;
    Object.assign(settings, values);
    galleryEvents.dispatchEvent(new Event("settings"));
}

export function loadSettings(refresh = false) {
    if (refresh || !initial) {
        const current = request("settings", {}).then(result => {
            if (current === initial) update(result.settings);
        }).catch(() => {
            if (current === initial) initial = null;
        });
        initial = current;
    }
    return initial;
}

export const sources = {
    auto: "自动（优先 V2）", v2: "模型资料 V2", metadata: "旧版元数据（仅无 V2 时）", header: "Safetensors 文件头",
    examples: "素材目录 TXT", text: "同名 .trigger.txt",
};

export const originLabel = key => ({
    manual: "自定义", modelV2: "model.json", exampleV2: "example.json",
})[key] || sources[key] || "未检测到触发词";

export function openSettings(onClose, onRefresh) {
    const controls = [
        ["weight", "默认权重"], ["step", "箭头步幅"], ["wheelStep", "滚轮步幅"],
        ["shiftStep", "Shift 步幅"], ["ctrlStep", "Ctrl / ⌘ 步幅"],
    ];
    const ui = modal("settings", "模型库设置", `
        <form>
            <section>
                <h3>LoRA 权重</h3>
                <div class="numbers">${controls.map(([key, label]) =>
                    `<label>${label}<input type="number" name="${key}" required
                       min="${key === "weight" ? -100 : 0.0001}" max="100" step="any"></label>`).join("")}
                </div>
                <label class="check"><input name="useRecommendation" type="checkbox">新增 LoRA 时优先使用推荐权重</label>
                <p>依次采用个人推荐、平台明确值、默认权重。已添加的行保持原值。</p>
            </section>
            <section>
                <h3>预览与筛选</h3>
                <label>卡片与节点名称（自定义名称优先）<select name="nameMode">
                    <option value="file">文件名</option><option value="title">正式名称</option>
                    <option value="version">正式名称与版本</option>
                </select></label>
                <div class="pair">
                    <label>悬停延迟（毫秒）<input type="number" name="delay" min="0" max="3000" step="1" required></label>
                    <label>悬停播放视频<select name="playback">
                        <option value="hover">图库与列表</option><option value="cards">仅图库</option>
                        <option value="rows">仅列表</option><option value="off">关闭自动播放</option>
                    </select></label>
                </div>
                <label class="check"><input name="rememberBase" type="checkbox">记住每个页签的基础模型筛选</label>
            </section>
            <section>
                <label>优先读取触发词<select name="triggerSource">
                    ${Object.entries(sources).map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}
                </select></label>
                <p>手动触发词始终优先。V2 明确无需触发词时停止自动查找。</p>
            </section>
            <section class="cache">
                <div><h3>预览与索引缓存</h3><p></p></div>
                <button type="button" id="clear-cache" title="不影响原图、收藏、预设或模型资料">清空缓存</button>
            </section>
            ${backupControls}
        </form>${importPreview}`, `
        <button class="flat" id="defaults">恢复默认</button>
        <span class="spacer">此实例共享设置</span>
        <button data-action="cancel">取消</button>
        <button class="primary" id="save">保存设置</button>`, onClose);
    const { get, signal } = ui;
    const form = get("form");
    let defaults, revision;
    function fill(values) {
        for (const [key, value] of Object.entries(values)) {
            const el = form.elements.namedItem(key);
            if (el) el[el.type === "checkbox" ? "checked" : "value"] = value;
        }
    }
    function cacheText(cache) {
        get(".cache p").textContent = `缩略图 ${cache.thumbnail} · 模型头 ${cache.header} · 基础模型索引 ${cache.index} · 目录 ${cache.media}`;
    }
    function sync(data) {
        initial = Promise.resolve();
        update(data.settings);
        revision = data.revision;
        fill(data.settings);
    }
    const load = () => ui.load(async () => {
        const data = await request("settings", {}, signal);
        if (signal.aborted) return;
        sync(data);
        defaults = data.defaults;
        cacheText(data.cache);
    });
    get("#defaults").onclick = () => { fill(defaults); ui.status("点击保存设置后生效"); };
    get("#clear-cache").onclick = () => ui.save(async () => {
        const result = await post("clear-cache", {}, signal);
        cacheText(result.cache);
        ui.status("已清空预览和元数据缓存，模型文件与个人数据保持不变。");
        onRefresh();
    });
    function readForm() {
        const values = {};
        for (const el of form.elements) {
            if (!el.name) continue;
            values[el.name] = el.type === "checkbox" ? el.checked : el.type === "number" ? el.valueAsNumber : el.value;
        }
        return values;
    }
    bindBackup(ui, () => Object.entries(readForm()).some(([k, v]) => v !== settings[k]), data => {
        sync(data);
        onRefresh();
    });
    function save() {
        if (!form.reportValidity()) return;
        const values = readForm();
        ui.save(async () => {
            const data = await post("settings", { revision, settings: values }, signal);
            initial = Promise.resolve();
            update(data.settings);
            ui.close();
        }, load);
    }
    form.onsubmit = event => { event.preventDefault(); save(); };
    get("#save").onclick = save;
    load();
    return ui.close;
}
