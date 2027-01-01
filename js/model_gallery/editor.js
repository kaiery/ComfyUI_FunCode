import { basename, kinds, modelSize } from "./catalog.js";
import { button, copyText, icon, mediaUrl, playPreview, post, request } from "./media.js";
import { modal } from "./modal.js";
import { canPlay, galleryEvents, originLabel } from "./settings.js";
import { showExample, showProfile } from "./profile.js";

export function openEditor(model, onClose, onSaved) {
    const { kind, path } = model;
    const lora = kind === "loras";
    const ui = modal("editor", "编辑模型", `
        <div class="editor-grid">
            <div class="artwork">
                <div class="stage">
                    <div class="screen"></div><span class="unavailable"></span>
                    <span class="cover-mark" hidden>${icon("tick")}当前封面</span>
                    ${button("prev", "left", "上一个示例")}
                    ${button("next", "right", "下一个示例")}
                </div>
                <div class="media-line"><span id="media-name"></span><b id="position"></b></div>
                <div class="cover-actions">
                    <button id="set-cover">${icon("image")}设为封面</button>
                    <button class="flat" id="auto-cover">自动选择</button>
                    <button id="play" hidden>${icon("play")}播放视频</button>
                </div>
            </div>
            <div class="inspector">
                <div class="file">
                    <button type="button" class="copy-label"><span id="file-path"></span><b id="file-name"></b></button>
                    <small><span id="file-meta"></span><span id="copy-status" role="status"></span></small>
                </div>
                <nav class="sections">
                    <button data-panel="profile">模型资料</button>
                    <button data-panel="examples">示例提示词</button>
                    <button data-panel="edit">编辑</button>
                </nav>
                <div id="profile" class="readout" hidden></div>
                <div id="examples" class="readout" hidden></div>
                <div id="edit" class="fields">
                <label>显示名称<input name="alias" maxlength="150"></label>
                <label>基础模型<input name="base" maxlength="100"></label>
                <div class="trigger" ${lora ? "" : "hidden"}>
                    <label>自定义触发词<textarea name="triggers" rows="3" maxlength="4096"
                        placeholder="多个词用逗号或换行分隔，留空自动读取"></textarea></label>
                    <p id="detected"></p>
                    <label>个人推荐权重<input type="number" min="-100" max="100" step="any" name="weight"
                         placeholder="留空使用平台推荐或默认权重"></label>
                </div>
                <label>备注<textarea name="notes" rows="3" maxlength="4096" placeholder="适用场景、建议权重等"></textarea></label>
                </div>
            </div>
        </div>`, `
        <span class="spacer">资料在此实例共享，保留原文件</span>
        <button data-action="cancel">取消</button><button id="save" class="primary">保存修改</button>`, onClose);
    const { get, signal } = ui;
    const previous = get("[data-action=prev]"), next = get("[data-action=next]");
    const coverButton = get("#set-cover"), reset = get("#auto-cover"), play = get("#play");
    const screen = get(".screen"), unavailable = get(".unavailable");
    let data, index, cover, stop, version, ready;
    const field = key => get(`[name="${key}"]`);
    const copyStatus = get("#copy-status");
    let copyTimer;
    signal.addEventListener("abort", () => clearTimeout(copyTimer), { once: true });
    function bindCopy(target, label) {
        target.title = "点击复制" + label;
        target.setAttribute("aria-label", "复制" + label + " " + target.textContent);
        target.onclick = async () => {
            const ok = await copyText(target.textContent, ui.dialog);
            if (signal.aborted) return;
            clearTimeout(copyTimer);
            copyStatus.textContent = ok ? "已复制" + label : "复制失败";
            copyStatus.classList.toggle("error", !ok);
            copyTimer = setTimeout(() => { copyStatus.textContent = ""; }, 1600);
        };
    }

    const tabs = ui.dialog.querySelectorAll("[data-panel]");
    function switchPanel(id) {
        for (const tab of tabs) {
            const active = tab.dataset.panel === id;
            tab.setAttribute("aria-pressed", String(active));
            get("#" + tab.dataset.panel).hidden = !active;
        }
    }
    for (const tab of tabs) tab.onclick = () => switchPanel(tab.dataset.panel);

    function clear() {
        stop?.();
        screen.querySelector("img")?.removeAttribute("src");
        screen.replaceChildren();
    }
    signal.addEventListener("abort", clear, { once: true });
    function reflectCover() {
        const current = data.media[index];
        const selected = current && cover === current.id;
        get(".cover-mark").hidden = !selected;
        coverButton.disabled = !current || !ready || selected;
        reset.disabled = !cover;
        reset.title = cover ? "移除指定封面，恢复自动选择" : "当前由图库自动选择封面";
    }
    function show(n) {
        clear();
        const count = data.media.length;
        index = count ? (n + count) % count : 0;
        const current = data.media[index];
        showExample(ui, data, current);
        ready = false;
        next.hidden = previous.hidden = count < 2;
        get("#position").textContent = count ? `${index + 1} / ${count}` : "";
        get("#media-name").textContent = get("#media-name").title = current?.name || "暂无示例";
        play.hidden = !current?.video;
        unavailable.textContent = current ? "正在读取…" : "暂无预览";
        reflectCover();
        if (!current) return;
        const item = { kind, path, media: current.id };
        const image = new Image();
        image.alt = "";
        image.onload = () => {
            if (!image.isConnected) return;
            ready = true;
            unavailable.textContent = "";
            reflectCover();
        };
        image.onerror = () => {
            if (image.isConnected && !screen.querySelector("video")) unavailable.textContent = "预览不可用";
        };
        image.src = mediaUrl(item, "detail", version);
        screen.append(image);
        play.onclick = () => {
            stop = playPreview(screen, item, version);
            const video = screen.querySelector("video");
            video.addEventListener("playing", () => {
                if (video.isConnected) {
                    unavailable.textContent = "";
                    play.hidden = true;
                }
            });
            video.addEventListener("error", () => {
                if (!image.isConnected) return;
                if (!ready) unavailable.textContent = "预览不可用";
                play.hidden = false;
                play.title = "浏览器未能播放视频，点此重试";
            });
        };
        if (current.video && canPlay("cards")) play.click();
    }
    previous.onclick = () => show(index - 1);
    next.onclick = () => show(index + 1);
    ui.dialog.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.target.matches("input,textarea") || !data?.media.length) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            show(index + (event.key === "ArrowLeft" ? -1 : 1));
        }
    });
    coverButton.onclick = () => { cover = data.media[index].id; reflectCover(); };
    reset.onclick = () => { cover = ""; reflectCover(); };

    const load = () => ui.load(async () => {
        clear();
        data = await request("details", { kind, path }, signal);
        if (signal.aborted) return;
        version = Date.now();
        const { fields, automatic, media } = data;
        const offset = path.lastIndexOf("/") + 1;
        get("#file-path").textContent = path.slice(0, offset);
        get("#file-name").textContent = basename(path, data.embedding);
        get(".file").title = path;
        bindCopy(get(".file .copy-label"), "相对路径");
        get("#file-meta").textContent = [kinds[kind], path.split(".").at(-1), modelSize(data.size)].join(" · ");
        for (const key of ["alias", "base", "notes"]) field(key).value = fields[key] || "";
        field("alias").placeholder = basename(path, data.embedding);
        const folder = path.includes("/") ? path.split("/")[0] : "";
        field("base").placeholder = automatic.base || (folder ? folder + "（目录）" : "未识别");
        field("triggers").value = (fields.triggers || []).join(", ");
        get("#detected").textContent = automatic.source
            ? originLabel(automatic.source) + " · " + (automatic.triggers.join(", ") || "无需触发词") : "未检测到触发词";
        field("weight").value = fields.weight ?? "";
        showProfile(ui, data, value => {
            switchPanel("edit");
            field("weight").value = value;
            field("weight").focus();
            ui.status("已填入个人推荐权重，点击保存修改后生效。");
        });
        bindCopy(get("#profile .copy-label"), "模型名称");
        switchPanel(data.profile.v2 ? "profile" : "edit");
        cover = fields.cover || "";
        const position = media.findIndex(item => item.id === cover);
        show(Math.max(0, position));
        if (cover && position < 0) {
            get("#media-name").textContent = "原封面已失效，请重新选择或恢复自动";
        }
    });
    get("#save").onclick = () => ui.save(async () => {
        if (!field("weight").validity.valid) {
            switchPanel("edit");
            field("weight").reportValidity();
            throw new Error("推荐权重应在 -100 至 100 之间");
        }
        const values = Object.fromEntries(["alias", "base", "notes", "triggers"].map(key => [key, field(key).value]));
        values.weight = field("weight").value === "" ? null : field("weight").valueAsNumber;
        const result = await post("edit", { ...values, kind, path, cover, revision: data.revision }, signal);
        if (signal.aborted) return;
        ui.close();
        onSaved?.(result.fields, data.automatic);
        galleryEvents.dispatchEvent(new CustomEvent("model", { detail: { kind, path } }));
    }, load);
    load();
    return ui.close;
}
