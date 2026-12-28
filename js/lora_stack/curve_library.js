import { request, post } from "../model_gallery/media.js";

export const libraryMarkup = `
    <details id="curve-library">
        <summary>个人曲线预设</summary>
        <div class="curve-tools">
            <select id="personal" aria-label="选择个人曲线预设"></select>
            <button id="adopt">使用</button>
            <button id="frequent"></button>
            <button id="rename">改名</button>
            <button id="erase" class="danger">删除</button>
        </div>
        <div class="curve-tools">
            <input id="curve-name" disabled maxlength="80" placeholder="预设名称" aria-label="曲线预设名称">
            <button id="store" disabled>保存草稿为预设</button>
            <button id="update">覆盖所选</button>
        </div>
        <div class="curve-tools" id="curve-confirm" hidden>
            <span></span><button id="back">取消</button><button id="confirm" class="primary">确认</button>
        </div>
        <p>保存、改名和删除会立即更新个人预设。已应用的工作流不受影响。</p>
    </details>`;

export function bindLibrary(ui, path, readPoints, adopt) {
    const { signal, get } = ui;
    const details = get("#curve-library"), select = get("#personal"), name = get("#curve-name");
    const confirm = get("#curve-confirm");
    let items = [], insensitive, loaded = false, pending;
    const key = path => insensitive ? path.toLowerCase() : path;
    const linked = item => item.models.some(p => key(p) === key(path));
    const selected = () => items.find(item => item.revision === select.value);

    function cancel() {
        pending = null;
        confirm.hidden = true;
        for (const block of details.querySelectorAll(".curve-tools")) block.inert = false;
    }
    function update() {
        cancel();
        const item = selected();
        name.value = item?.name || "";
        for (const id of ["adopt", "frequent", "rename", "erase", "update"]) get("#" + id).disabled = !item;
        get("#frequent").textContent = item && linked(item) ? "取消常用" : "此模型常用";
    }
    function draw(current) {
        items.sort((a, b) => Number(linked(b)) - Number(linked(a)) || a.name.localeCompare(b.name, "zh-CN"));
        select.replaceChildren();
        if (!items.length) select.add(new Option("暂无个人预设", ""));
        for (const item of items) select.add(new Option((linked(item) ? "常用 · " : "") + item.name, item.revision));
        if (current) select.value = current.revision;
        update();
    }
    const reload = () => ui.save(async () => {
        const data = await request("curves", {}, signal);
        if (signal.aborted) return;
        items = data.curves;
        insensitive = data.caseInsensitive;
        loaded = true;
        name.disabled = get("#store").disabled = false;
        draw();
    }, reload);
    details.ontoggle = () => {
        cancel();
        if (details.open && !loaded) reload();
    };
    function ask(message, action) {
        pending = action;
        confirm.hidden = false;
        get("#curve-confirm span").textContent = message;
        for (const block of details.querySelectorAll(".curve-tools")) block.inert = block !== confirm;
        get("#back").focus();
    }
    get("#back").onclick = cancel;
    get("#confirm").onclick = () => {
        const op = pending;
        cancel();
        op?.();
    };
    ui.dialog.addEventListener("cancel", event => {
        if (pending) {
            event.preventDefault();
            event.stopImmediatePropagation();
            cancel();
        }
    }, true);
    function write(item, remove = false) {
        ui.save(async () => {
            const { curve } = await post(remove ? "delete-curve" : "curve", item, signal);
            if (signal.aborted) return;
            items = items.filter(old => old.revision !== item.revision);
            if (curve) items.push(curve);
            draw(curve);
            ui.status(remove ? "个人曲线预设已删除。" : "个人曲线预设已保存。");
        }, reload);
    }
    select.onchange = update;
    get("#adopt").onclick = () => adopt(selected().points);
    get("#store").onclick = () => {
        const title = name.value.trim(), points = readPoints();
        if (!points) return;
        if (!title) return ui.status("请输入预设名称。", true);
        const item = items.find(it => it.name.toLowerCase() === title.toLowerCase());
        if (item) ask("覆盖「" + item.name + "」的曲线？", () => write({ ...item, points }));
        else write({ name: title, revision: "", points, models: [] });
    };
    get("#update").onclick = () => {
        const item = selected(), points = readPoints();
        if (points) ask("覆盖「" + item.name + "」的曲线？", () => write({ ...item, points }));
    };
    get("#rename").onclick = () => {
        const item = selected(), title = name.value.trim();
        if (!title || title === item.name) {
            name.select();
            return ui.status("在名称框输入新名称，再点「改名」。", true);
        }
        write({ ...item, previous: item.name, name: title });
    };
    get("#frequent").onclick = () => {
        const item = selected();
        const models = linked(item) ? item.models.filter(p => key(p) !== key(path)) : [...item.models, path];
        write({ ...item, models });
    };
    get("#erase").onclick = () => {
        const item = selected();
        ask("删除「" + item.name + "」及其常用关联？", () => write(item, true));
    };
    draw();
}
