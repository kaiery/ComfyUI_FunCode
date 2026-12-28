import { icon, post, request } from "../model_gallery/media.js";
import { label } from "../model_gallery/catalog.js";
import { modal } from "../model_gallery/modal.js";
import { withPreset } from "./state.js";
import { curveError } from "./curve.js";
import { decimal } from "./curve_plot.js";

const order = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const ALL = "/";  // Stored directories are relative; "" is the root directory.
const directory = value => value.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
const identifier = (folder, name) => (folder + "/" + name.trim()).toLowerCase();

export function openPresets(state, apply, onClose) {
    const ui = modal("presets", "LoRA 组合预设", `
        <div class="preset-grid">
            <div class="library">
                <button id="new">${icon("folder")}保存当前栈</button>
                <select id="folder" aria-label="筛选预设目录"></select>
                <div id="saved"></div>
            </div>
            <div class="selection">
                <form id="create">
                    <div class="pair">
                        <label>预设目录<input name="folder" list="directories" maxlength="256" placeholder="根目录，支持多级目录"></label>
                        <datalist id="directories"></datalist>
                        <label>预设名称<input name="name" required maxlength="80" placeholder="输入组合名称"></label>
                    </div>
                    <p>用 / 分隔目录。保存内部行、原始开关、权重及曲线，不包含外接栈与 Solo 状态。</p>
                </form>
                <div id="description">
                    <h3></h3><p></p>
                </div>
                <div class="row-title"><span id="size"></span><span>权重</span></div>
                <div id="rows"></div>
            </div>
        </div>`, `
        <button class="danger" id="delete">删除</button>
        <button id="overwrite" title="以当前节点的内部列表更新此预设">用当前栈更新</button>
        <span class="spacer"></span>
        <button id="back" hidden>取消</button>
        <button id="confirm" hidden></button>
        <button id="append" title="已有的行保留开关、权重和位置">追加</button>
        <button class="primary" id="replace">覆盖列表</button>
        <button class="primary" id="save">保存预设</button>`, onClose);
    const { get, signal } = ui;
    const form = get("#create"), filter = get("#folder"), list = get("#saved");
    const folder = form.elements.namedItem("folder"), name = form.elements.namedItem("name");
    const actions = ["delete", "overwrite", "append", "replace", "save"];
    let items = [], selected, insensitive, pending;

    function renderActions() {
        for (const action of actions) get("#" + action).hidden = !!pending || (action === "save" ? !!selected : !selected);
        get("#back").hidden = get("#confirm").hidden = !pending;
        form.inert = !!pending;
        get("#save").disabled = get("#overwrite").disabled = !state.rows.length;
    }
    function cancel() {
        if (pending) ui.dialog.focus({ preventScroll: true });
        pending = null;
        ui.status();
        renderActions();
    }
    function confirm(text, title, action, danger = false) {
        pending = action;
        renderActions();
        ui.status(text);
        const button = get("#confirm");
        button.textContent = title;
        button.className = danger ? "danger" : "primary";
        get("#back").focus();
    }
    get("#back").onclick = cancel;
    get("#confirm").onclick = () => pending?.();
    ui.dialog.addEventListener("cancel", event => {
        if (pending) {
            event.preventDefault();
            event.stopImmediatePropagation();
            cancel();
        }
    }, true);

    function renderRows(rows) {
        get("#size").textContent = `${rows.filter(r => r.enabled).length} / ${rows.length} 已启用`;
        const container = get("#rows");
        container.replaceChildren();
        if (!rows.length) container.textContent = "请先在节点中添加 LoRA";
        for (const row of rows) {
            const line = document.createElement("div");
            line.className = "entry";
            line.classList.toggle("off", !row.enabled);
            line.innerHTML = `<span>${row.enabled ? icon("tick") : "–"}</span><span></span><b></b>`;
            line.children[1].textContent = label(row.path);
            line.title = row.path;
            const bad = curveError(row);
            const range = !bad && row.curve?.enabled && row.curve.points.map(p => p[1]);
            line.lastElementChild.textContent = bad ? "曲线无效" : range ?
                "∿ " + decimal(Math.min(...range)) + "～" + decimal(Math.max(...range)) : row.weight;
            if (bad) line.title = bad;
            container.append(line);
        }
    }
    function select(item) {
        selected = item;
        cancel();
        form.hidden = !!item;
        get("#description").hidden = !item;
        get("#new").setAttribute("aria-pressed", String(!item));
        for (const button of list.querySelectorAll("button")) {
            button.setAttribute("aria-pressed", String(button.dataset.id === item?.revision));
        }
        if (item) {
            get("#description h3").textContent = item.name;
            const added = withPreset(state, item.rows, true, insensitive).rows.length - state.rows.length;
            get("#description p").textContent = (item.folder || "根目录") +
                ` · 可追加 ${added} 行，保留已有的 ${item.rows.length - added} 行` + (state.solo ? " · 追加保留 Solo" : "");
            get("#append").disabled = !added;
        }
        renderRows(item?.rows || state.rows);
    }
    function drawList(focus) {
        list.replaceChildren();
        const filtered = items.filter(item => filter.value === ALL || item.folder === filter.value);
        if (!filtered.length) list.textContent = "暂无预设";
        for (const item of filtered) {
            const button = document.createElement("button");
            button.dataset.id = item.revision;
            button.innerHTML = "<span></span><small></small>";
            button.firstChild.textContent = item.name;
            button.lastChild.textContent = (item.folder || "根目录") + " · " + item.rows.length + " 行";
            button.title = [item.folder, item.name].filter(Boolean).join("/");
            button.onclick = () => select(item);
            list.append(button);
        }
        select(focus || filtered[0]);
    }
    function draw(focus) {
        items.sort((a, b) => order.compare(a.folder, b.folder) || order.compare(a.name, b.name));
        const previous = filter.options.length ? filter.value : ALL;
        filter.replaceChildren(new Option("全部目录", ALL));
        const directories = [...new Set(items.map(item => item.folder))];
        for (const path of directories) filter.add(new Option(path || "根目录", path));
        get("#directories").replaceChildren(...directories.filter(Boolean).map(path => new Option(path, path)));
        if (directories.includes(previous) && (!focus || focus.folder === previous)) filter.value = previous;
        drawList(focus);
        list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    }
    const load = () => ui.load(async () => {
        const data = await request("presets", {}, signal);
        items = data.presets;
        insensitive = data.caseInsensitive;
        draw();
    });
    get("#new").onclick = () => {
        select(null);
        folder.value = filter.value === ALL ? "" : filter.value;
        name.value = "";
        name.focus();
    };
    filter.onchange = () => drawList();
    function write(target, remove = false) {
        ui.save(async () => {
            const { name, folder, revision } = target;
            const result = await post(remove ? "delete-preset" : "preset",
                { folder, name, revision, rows: remove ? undefined : state.rows }, signal);
            items = items.filter(i => i.revision !== revision);
            if (!remove) items.push(result.preset);
            draw(result.preset);
            (list.querySelector('[aria-pressed="true"]') || get("#new")).focus({ preventScroll: true });
            ui.status(remove ? "预设已删除" : "预设已保存");
        }, load);
    }
    function overwrite(item) {
        confirm(`用当前 ${state.rows.length} 行覆盖预设「${item.name}」？`, "确认更新", () => write(item));
    }
    get("#save").onclick = () => {
        if (!form.reportValidity()) return;
        const target = { folder: directory(folder.value), name: name.value.trim(), revision: "" };
        const known = items.find(i => identifier(i.folder, i.name) === identifier(target.folder, target.name));
        if (known) overwrite(known);
        else write(target);
    };
    form.onsubmit = event => { event.preventDefault(); get("#save").click(); };
    get("#overwrite").onclick = () => overwrite(selected);
    get("#delete").onclick = () => confirm(`删除预设「${selected.name}」？当前栈和模型文件将保留。`,
        "确认删除", () => write(selected, true), true);
    function use(append) {
        const next = withPreset(state, selected.rows, append, insensitive);
        ui.close();
        apply(next, append);
    }
    get("#append").onclick = () => use(true);
    get("#replace").onclick = () => {
        if (!state.rows.length) use(false);
        else confirm(`用「${selected.name}」替换当前 ${state.rows.length} 行并退出 Solo？`, "确认覆盖", () => use(false));
    };
    load();
    return ui.close;
}
