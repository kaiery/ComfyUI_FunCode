import { clamp, validSize } from "./paint-geometry.js";
import { pathTools } from "./paint-paths.js";

const icons = {
    brush: "M9 13C12 8 16 4 20 3c0 4-4 9-9 12M9 13l2 2c0 5-5 6-9 5 4-2 1-6 7-7Z",
    erase: "M3 13 13 3a2 2 0 0 1 3 0l5 5-12 13H7l-4-4a3 3 0 0 1 0-4Zm4-4 8 7M9 21h12",
    pen: "m3 21 4-14 9-3 4 4-3 9-14 4Zm0 0 7-7m4-9 3-3 5 5-3 3M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
    polygon: "M4 5h4v4H4zM17 3h4v4h-4zM12 17h4v4h-4zM8 6l9-1m2 2-4 10m-3 1L6 9",
    ellipse: "M22 12a10 8 0 1 1-20 0 10 8 0 1 1 20 0Z",
    rect: "M3 5h18v14H3z",
    free: "M6 16C-2 10 5 2 13 4c11 2 12 14 0 14H9m0-1a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM7 19l-2 3",
    bucket: "M3 12 13 2l8 8-10 10H9l-6-6ZM4 3l8 8m-8 2h13m3 2q-5 7 0 7t0-7Z",
    picker: "M13 7 17 3q2-2 4 0t0 4l-4 4M11 6l7 7m-5-5L4 17l-1 4 4-1 9-9",
    undo: "M9 5 3 11l6 6M4 11h10a5 5 0 0 1 0 10h-3",
    redo: "m15 5 6 6-6 6m5-6H10a5 5 0 0 0 0 10h3",
    arrow: "m6 9 6 6 6-6",
    done: "m4 12 5 5L20 6",
    cancel: "M5 5l14 14M19 5 5 19",
    link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
};
const svg = k => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[k] + '"/></svg>';
const button = (key, title, body = svg(key)) =>
    '<button type="button" data-ink="' + key + '" title="' + title + '" aria-label="' + title + '">' + body + "</button>";
const meter = (id, label, min, max, unit = "%", range = false) => {
    const limits = ' min="' + min + '" max="' + max + '"';
    return (
        '<div class="ce-meter" data-meter="' +
        id +
        '"><span>' +
        label +
        "</span>" +
        (range ? '<input type="range" data-setting="' + id + '" aria-label="' + label + '滑块"' + limits + ">" : "") +
        '<input type="number" data-setting="' +
        id +
        '" aria-label="' +
        label +
        '"' +
        limits +
        "><small>" +
        unit +
        "</small></div>"
    );
};
const nameOf = obj =>
    !obj
        ? "不跟随"
        : obj.isBackground
          ? "底图"
          : obj.type === "i-text"
            ? "文字 · " + obj.text.slice(0, 16)
            : "overlay" + obj.layerId;
const sizeOf = obj => obj.width + " × " + obj.height;
const swatch =
    '<label class="ce-ink-color" title="前景色 · Alt 单击画面取色"><input type="color" data-setting="color" aria-label="前景色"></label>';
const labeled = (key, label, title) => button(key, title, svg(key) + "<span>" + label + "</span>");
const arrow = '<span class="ce-ink-caret">' + svg("arrow") + "</span>";

function markup() {
    return (
        '<div class="ce-ink-idle" hidden><div class="ce-row">' +
        button("resume", "继续绘制", svg("brush") + "<span>继续绘制</span>") +
        button("inkLink", "更改跟随对象", svg("link") + "<span></span>" + arrow) +
        button("inkSizeIdle", "绘画层尺寸", "<span></span>" + arrow) +
        "</div><small>预览时可点透本层，直接拖动下方图片</small></div>" +
        '<div class="ce-ink-tools" hidden><div class="ce-row ce-pens">' +
        labeled("brush", "画笔", "画笔 (B)") +
        labeled("erase", "橡皮", "橡皮 (E)") +
        '<div class="ce-path-choice">' +
        labeled("pen", "钢笔", "钢笔路径 (P)") +
        button("paths", "选择路径或选区工具", svg("arrow")) +
        "</div>" +
        labeled("bucket", "油漆桶", "油漆桶 (G)") +
        button("picker", "取色 (I)") +
        swatch +
        '<div class="ce-ink-colors">' +
        button("white", "白色", "") +
        button("black", "黑色", "") +
        "</div>" +
        '<div class="ce-ink-history">' +
        button("undo", "撤销笔画") +
        button("redo", "重做笔画") +
        "</div>" +
        labeled("done", "完成", "完成绘制 (Esc)") +
        "</div>" +
        '<div class="ce-row ce-ink-options" data-options="brush">' +
        meter("size", "笔径", 1, 1024, "px", true) +
        meter("alpha", "笔触不透明度", 1, 100, "%", true) +
        meter("hardness", "硬度", 0, 100, "%", true) +
        button("inkSize", "绘画层尺寸", "尺寸" + arrow) +
        "</div>" +
        '<div class="ce-row ce-ink-options" data-options="bucket">' +
        meter("tolerance", "容差", 0, 255, "") +
        '<select data-setting="source" aria-label="取样范围" title="取样范围"></select>' +
        button("continuous", "仅填充连续区域", "连续") +
        button("smooth", "抗锯齿", "抗锯齿") +
        meter("alpha", "不透明度", 1, 100) +
        "</div>" +
        '<div class="ce-row ce-ink-options" data-options="path">' +
        button("selection", "选区操作", "<span>选区</span>" + arrow) +
        meter("feather", "羽化", 0, 128, "px") +
        meter("alpha", "不透明度", 1, 100) +
        button("fill", "填充选区", "填充") +
        button("outline", "描边设置", "描边" + arrow) +
        button("cancel", "取消选区 (Ctrl+D)") +
        "</div>" +
        '<div class="ce-row ce-picker-hint" data-options="picker">点击画面取色，或按住 Alt 临时取色</div></div>'
    );
}

export class PaintPanel {
    constructor(paint) {
        this.paint = paint;
        const panel = (this.panel = paint.ed.panel);
        const root = (this.root = document.createElement("div"));
        root.className = "ce-paint";
        root.innerHTML = markup();
        panel.controls.append(root);
        this.tools = root.querySelector(".ce-ink-tools");
        this.idle = root.querySelector(".ce-ink-idle");
        this.buttons = Object.fromEntries([...root.querySelectorAll("[data-ink]")].map(b => [b.dataset.ink, b]));
        this.buttons.resume.classList.add("ce-primary");
        this.buttons.done.classList.add("ce-primary");
        const source = root.querySelector("select");
        source.add(new Option("跟随层", "owner"));
        source.add(new Option("当前层", "self"));
        source.add(new Option("所有可见层", "all"));
        this.inputs = [...root.querySelectorAll("[data-setting]")];
        this.bindInputs(this.inputs);
        const actions = {
            resume: () => paint.begin(paint.picked),
            done: () => paint.stop(),
            white: () => paint.change("color", "#ffffff"),
            black: () => paint.change("color", "#000000"),
            pen: () => paint.setTool(paint.pathTool),
            undo: () => paint.ed.history.move(-1),
            redo: () => paint.ed.history.move(1),
            continuous: () => paint.change("continuous", !paint.settings.continuous),
            smooth: () => paint.change("smooth", !paint.settings.smooth),
            fill: () => (paint.paths.open ? paint.changePath(paths => paths.close()) : paint.pathAction("fill")),
            cancel: () => paint.cancelPath(),
        };
        for (const [key, b] of Object.entries(this.buttons)) {
            if (actions[key]) b.onclick = actions[key];
            else if (["brush", "erase", "bucket", "picker"].includes(key)) b.onclick = () => paint.setTool(key);
            else {
                b.setAttribute("aria-haspopup", "dialog");
                b.onclick = () => panel.menus.open(key === "inkSizeIdle" ? "inkSize" : key, b);
            }
        }
    }

    bindInputs(inputs) {
        for (const input of inputs) {
            const key = input.dataset.setting;
            input.value = this.paint.settings[key];
            const change = () => {
                const numeric = input.type === "number" || input.type === "range";
                const value = numeric ? clamp(Math.round(input.valueAsNumber), +input.min, +input.max) : input.value;
                if (numeric && !Number.isFinite(value)) input.value = this.paint.settings[key];
                else {
                    this.paint.change(key, value);
                    input.value = value;
                }
            };
            if (input.type !== "number") input.oninput = change;
            input.onchange = () => {
                change();
                if (this.root.contains(input)) this.paint.ed.focus();
            };
            input.onfocus = () => {
                if (input.type === "number") input.select();
            };
        }
    }

    sync() {
        const { paint: p, buttons: b } = this;
        const obj = p.picked;
        this.tools.hidden = !p.current;
        this.idle.hidden = !obj || !!p.current;
        this.panel.root.classList.toggle("ce-drawing", !!p.current);
        if (p.ed.viewport.expanded) this.panel.buttons.expand.textContent = p.current ? "收起" : "完成";
        this.panel.buttons.add.disabled = !!p.ed.pendingPainting;
        if (!obj) return;
        const owner = p.owner(obj);
        b.inkLink.querySelector("span").textContent = owner ? "跟随 " + nameOf(owner) : "不跟随";
        b.inkSizeIdle.querySelector("span").textContent = sizeOf(obj);
        if (!p.current) return;
        const mode = p.editingPath ? "path" : ["bucket", "picker"].includes(p.tool) ? p.tool : "brush";
        for (const row of this.tools.querySelectorAll("[data-options]")) row.hidden = row.dataset.options !== mode;
        for (const k of ["brush", "erase", "picker", "bucket", "pen"])
            b[k].setAttribute("aria-pressed", String(k === "pen" ? p.editingPath : p.tool === k));
        const label = pathTools[p.pathTool];
        b.pen.querySelector("span").textContent = label === "钢笔路径" ? "钢笔" : label;
        b.pen.querySelector("path").setAttribute("d", icons[p.pathTool]);
        b.pen.title = label;
        b.pen.setAttribute("aria-label", label);
        b.undo.disabled = this.panel.buttons.undo.disabled = !p.ed.history.canUndo && !(p.editingPath && p.pathUndo.length);
        b.redo.disabled = this.panel.buttons.redo.disabled = !p.ed.history.canRedo && !(p.editingPath && p.pathRedo.length);
        b.outline.disabled = !p.paths.ready;
        b.fill.disabled = !(p.paths.ready || (p.paths.open && p.paths.shapes.at(-1).points.length >= 3));
        b.fill.textContent = p.paths.open ? "闭合" : "填充";
        b.fill.title = p.paths.open ? "闭合路径 (Enter)" : "填充选区";
        b.fill.setAttribute("aria-label", b.fill.title);
        b.cancel.disabled = !p.paths.shapes.length;
        b.selection.querySelector("span").textContent =
            p.paths.op === "add" ? "添加" : p.paths.op === "subtract" ? "减去" : "选区";
        b.selection.setAttribute("aria-pressed", String(p.paths.invert || p.paths.op !== "replace"));
        b.inkSize.title = "绘画层尺寸 · " + sizeOf(obj);
        for (const k of ["smooth", "continuous"]) b[k].setAttribute("aria-pressed", String(p.settings[k]));
        for (const input of this.inputs) {
            if (input.dataset.setting === "source") input.options[0].disabled = !owner;
            if (input.type !== "number" || input !== document.activeElement)
                input.value = p.settings[input.dataset.setting];
        }
    }

    menu(key, menu, run, section, anchor) {
        const p = this.paint,
            ed = p.ed,
            obj = p.picked;
        if (key === "add") {
            const text = run("＋ 文字", () => ed.addTextLayer());
            const empty = run("＋ 空层", () => this.panel.menus.open("newInk", anchor));
            const hint = document.createElement("small");
            hint.textContent = p.target ? "跟随 " + nameOf(p.target) : "透明绘画层";
            empty.setAttribute("aria-label", "＋ 空层");
            empty.append(hint);
            menu.append(text, empty);
        } else if (key === "paths") {
            for (const [tool, label] of Object.entries(pathTools)) {
                const b = run(label, () => p.setTool(tool));
                b.setAttribute("aria-pressed", String(p.tool === tool));
                menu.append(b);
            }
        } else if (key === "selection") {
            for (const [op, name] of [
                ["replace", "新建选区"],
                ["add", "添加到选区"],
                ["subtract", "从选区减去"],
            ]) {
                const b = run(
                    name,
                    () => {
                        p.paths.op = op;
                        p.refresh();
                    },
                    p.paths.open || (op !== "replace" && !p.paths.ready)
                );
                b.setAttribute("aria-pressed", String(p.paths.op === op));
                menu.append(b);
            }
            menu.append(
                run(
                    "闭合路径",
                    () => p.changePath(paths => paths.close()),
                    !p.paths.open || p.paths.shapes.at(-1).points.length < 3
                ),
                run("全选本层", () => p.changePath(paths => paths.selectAll(obj.ink.bounds))),
                run(
                    "反向选择",
                    () =>
                        p.changePath(paths => {
                            paths.invert = !paths.invert;
                        }),
                    !p.paths.ready
                ),
                run("清除选区内容", () => p.pathAction("clear"), !p.paths.ready),
                run("取消选区", () => p.cancelPath(), !p.paths.shapes.length)
            );
        } else if (key === "outline") {
            section("沿选区描边");
            menu.insertAdjacentHTML(
                "beforeend",
                '<label>颜色<input data-setting="color" type="color" aria-label="描边颜色"></label>' +
                    meter("outline", "粗细", 1, 256, "px", true) +
                    meter("alpha", "不透明度", 1, 100, "%", true) +
                    '<label>对齐<select data-setting="align" aria-label="描边对齐"><option value="outside">外侧</option>' +
                    '<option value="center">居中</option><option value="inside">内侧</option></select></label>'
            );
            this.bindInputs(menu.querySelectorAll("[data-setting]"));
            menu.append(run("应用描边", () => p.pathAction("outline")));
            menu.lastChild.className = "ce-primary";
        } else {
            const creating = key === "newInk",
                linking = key === "inkLink";
            section(creating ? "新建空层" : linking ? "更改跟随对象" : "绘画层尺寸");
            const owner = creating ? p.target : p.owner(obj);
            const owners = [ed.backgroundImage, ...ed.canvas.getObjects()].filter(o => o && !o.ink);
            owners.push(null);
            const row = document.createElement("label");
            row.textContent = "跟随图层";
            const target = document.createElement("select");
            target.setAttribute("aria-label", "跟随图层");
            owners.forEach((o, i) => target.add(new Option(nameOf(o), i)));
            target.value = String(owners.indexOf(owner ?? null));
            row.append(target);
            if (creating || linking) menu.append(row);
            const getTarget = () => owners[+target.value];
            if (linking) {
                menu.insertAdjacentHTML("beforeend", "<small>保留当前位置、大小和层级。</small>");
                menu.append(run("应用", () => p.link(obj, getTarget())));
                menu.lastChild.className = "ce-primary";
                return;
            }
            menu.insertAdjacentHTML(
                "beforeend",
                '<label>图层尺寸<select aria-label="图层尺寸">' +
                    '<option value="owner">与跟随层同大</option><option value="canvas">与画布同大</option>' +
                    '<option value="custom">自定义</option></select></label>' +
                    '<div class="ce-row ce-ink-dims"><label>宽<input type="number" aria-label="图层宽度" min="1" max="8192"></label>' +
                    '<label>高<input type="number" aria-label="图层高度" min="1" max="8192"></label></div>'
            );
            const mode = menu.querySelector('[aria-label="图层尺寸"]');
            const [w, h] = menu.querySelectorAll("input");
            let index = 4;
            if (!creating) {
                const anchorRow = document.createElement("div");
                anchorRow.className = "ce-row ce-anchors";
                anchorRow.textContent = "固定位置";
                const grid = document.createElement("div");
                for (const [i, title] of ["左上", "上", "右上", "左", "居中", "右", "左下", "下", "右下"].entries()) {
                    const b = document.createElement("button");
                    b.type = "button";
                    b.title = title;
                    b.setAttribute("aria-label", "固定" + title);
                    b.setAttribute("aria-pressed", String(i === index));
                    b.onclick = () => {
                        grid.children[index].setAttribute("aria-pressed", "false");
                        index = i;
                        b.setAttribute("aria-pressed", "true");
                    };
                    grid.append(b);
                }
                anchorRow.append(grid);
                menu.append(anchorRow);
                w.value = obj.width;
                h.value = obj.height;
            }
            const note = document.createElement("small");
            const ok = run(creating ? "创建并绘制" : "应用尺寸", () => {
                if (creating) p.create(getTarget(), +w.value, +h.value);
                else p.resize(obj, +w.value, +h.value, index);
            });
            ok.className = "ce-primary";
            menu.append(
                note,
                run("取消", () => {}),
                ok
            );
            function update() {
                const owner = getTarget();
                mode.options[0].disabled = !owner;
                if (!owner && mode.value === "owner") mode.value = "canvas";
                if (mode.value !== "custom") {
                    w.value = mode.value === "canvas" ? ed.canvasWidth : Math.ceil(owner.width);
                    h.value = mode.value === "canvas" ? ed.canvasHeight : Math.ceil(owner.height);
                }
                ok.disabled = !validSize(+w.value, +h.value);
                note.textContent = ok.disabled
                    ? "每边 1 至 8192 像素，总面积最多 1677 万像素。"
                    : !creating
                      ? "只调整边界，扩大后可以找回原笔画。"
                      : owner
                        ? "新层放在跟随层正上方，之后可以单独调序。"
                        : "新层居中置顶，可在图层菜单设置跟随。";
            }
            mode.value = !creating ? "custom" : owner ? "owner" : "canvas";
            target.onchange = () => {
                if (mode.value !== "custom") mode.value = getTarget() ? "owner" : "canvas";
                update();
            };
            mode.onchange = update;
            w.oninput = h.oninput = () => {
                mode.value = "custom";
                update();
            };
            w.onkeydown = h.onkeydown = e => {
                if (e.key === "Enter") ok.click();
            };
            update();
        }
    }
}
