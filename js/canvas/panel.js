import { bindNumber, fields } from "./transforms.js";
import { CanvasMenus, policyNames } from "./menus.js";

const icons = {
    add: "M12 4v16M4 12h16",
    undo: "M9 5 3 11l6 6M4 11h10a5 5 0 0 1 0 10h-3",
    redo: "m15 5 6 6-6 6m5-6H10a5 5 0 0 0 0 10h3",
    expand: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
    pictures: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm-1 13 5-5 4 4 4-5 5 6M14 8a1.25 1.25 0 1 1-2.5 0A1.25 1.25 0 1 1 14 8Z",
    help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 0 1 6 0c0 2.4-3 2.3-3 4.5M12 17h.01",
    up: "M12 20V4M5 11l7-7 7 7", down: "M12 4v16m-7-7 7 7 7-7",
    more: "M5 12h.1M12 12h.1M19 12h.1",
    arrow: "m6 9 6 6 6-6",
    visible: "M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    hidden: "M3 3l18 18M6 6Q3 8 2 12q6 9 14 7M10 5q7-2 12 7l-3 4",
    locked: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3",
    unlocked: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8-1",
};

function icon(key) {
    return '<svg class="ce-' + key + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[key] + '"/></svg>';
}

function action(key, title, content = icon(key)) {
    return '<button type="button" data-action="' + key + '" aria-label="' + title + '" title="' + title + '">' + content + '</button>';
}

const arrow = icon("arrow");
const more = icon("more");
const blends = [
    ["source-over", "正常"], ["multiply", "正片叠底"], ["screen", "滤色"], ["overlay", "叠加"],
    ["lighten", "变亮"], ["darken", "变暗"], ["hard-light", "强光"], ["soft-light", "柔光"],
    ["difference", "差值"], ["exclusion", "排除"],
];
const fonts = ["Arial", "Microsoft YaHei", "SimSun", "KaiTi", "Helvetica", "Times New Roman",
    "Courier New", "Verdana", "Georgia", "Impact", "Trebuchet MS"];

function number(key) {
    const { label, unit } = fields[key];
    return '<div class="ce-number" data-field="' + key + '"><span>' + label +
        '</span><input type="text" spellcheck="false" inputmode="decimal"><small>' + unit + '</small></div>';
}

function markup() {
    return `
    <div class="ce-top">
        <div class="ce-split">
            ${action("load", "从上游 Canvas Data 载入图像", "载入")}
            ${action("policy", "设置叠加图换图方式", arrow)}
        </div>
        ${action("add", "新建文字或空层")}
        ${action("undo", "撤销")}
        ${action("redo", "重做")}
        ${action("size", "画布尺寸和背景颜色", '<span></span>' + arrow)}
        ${action("help", "操作提示")}
        ${action("save", "保存合成 PNG 到 input/FunCodeCanvas，可在图库中查看", '保存<span class="ce-wide"> PNG</span>')}
        ${action("gallery", "打开合成图库", icon("pictures") + "<span>图库</span>")}
        ${action("file", "画布菜单", more)}
        ${action("expand", "展开编辑")}
    </div>
    <div class="ce-stage">
        <input type="button" class="ce-focus" aria-label="画布编辑区" value="">
        <div class="ce-bitmap"></div>
        ${action("inlineFit", "恢复全图 · 空格拖动预览，中键拖动工作流", '<span></span> 适应')}
        <div class="ce-message" role="status" hidden></div>
    </div>
    <div class="ce-view">
        ${action("fit", "适应窗口", "适应")}
        ${action("smaller", "缩小", "−")}<output></output>${action("larger", "放大", "＋")}
        ${action("actual", "原始比例", "100%")}
        <span>滚轮缩放　空格拖动</span><span class="ce-coords"></span>
    </div>
    <div class="ce-stack"><strong>图层</strong><div class="ce-list"></div></div>
    <div class="ce-panel">
        <div class="ce-row ce-layer">
            ${action("layers", "选择图层", '<span class="ce-name"></span>' + arrow)}
            ${action("up", "图层上移")}${action("down", "图层下移")}
            <span class="ce-spacer"></span>
            <span class="ce-wide">不透明度</span>
            <input class="ce-slider" aria-label="不透明度滑块" type="range" min="0" max="100">
            <label class="ce-percent"><input type="number" min="0" max="100" aria-label="不透明度">%</label>
            <select aria-label="混合模式" title="混合模式"></select>
            ${action("layer", "图层操作", more)}
        </div>
        <div class="ce-empty"></div>
        ${action("details", "展开编辑属性", "展开编辑属性")}
        <div class="ce-transform">
            <div class="ce-row">
                <span class="ce-caption">位置</span>
                ${number("left")}${number("top")}
                ${action("center", "居中选项", "居中" + arrow)}
                ${action("flip", "翻转选项", "翻转" + arrow)}
                ${action("warp", "四角变形", "四角变形")}
                ${action("resetWarp", "重置四角", "重置四角")}
                ${action("toStyle", "切换文字样式", "样式")}
            </div>
            <div class="ce-row">
                <span class="ce-caption">缩放</span>
                ${number("scaleX")}${action("ratio", "锁定缩放比例", "等比")}${number("scaleY")}
                ${number("angle")}${action("transform", "复制、导入或重置图层参数", "复制 / 重置" + arrow)}
            </div>
        </div>
        <div class="ce-text">
            <div class="ce-row">
                ${action("style", "文字样式 · 点击编辑文字", "样式")}${action("toTransform", "文字的位置、缩放和旋转", "位置与缩放")}
                <select class="ce-font" aria-label="字体"></select>
                <select class="ce-size" aria-label="字号"></select>
                <label class="ce-color" title="字色"><input type="color" aria-label="字色"><span>字色</span></label>
            </div>
            <div class="ce-row">
                ${action("bold", "加粗", "<b>B</b>")}${action("italic", "斜体", "<i>I</i>")}${action("underline", "下划线", "<u>U</u>")}
                <label>字距<input type="number" aria-label="字距" step="50"></label>
                <label>行高<input type="number" aria-label="行高" step="0.1" min="0.1"></label>
                ${action("textBg", "文字底色", '<span></span>底色' + arrow)}
            </div>
        </div>
    </div>`;
}

function layerName(obj) {
    if (obj.ink) return "绘画层 " + obj.ink.number;
    if (obj.isBackground) return "背景图";
    return obj.type === "i-text" ? (obj.text.trim().split("\n")[0] || "文字").slice(0, 32) : "overlay" + obj.layerId;
}

function thumbnail(obj) {
    if (obj.type === "i-text") {
        const t = document.createElement("strong");
        t.textContent = "T";
        return t;
    }
    const image = document.createElement("canvas");
    if (obj.ink) image.className = "ce-checker";
    image.width = image.height = 64;
    const scale = 64 / Math.max(obj.width, obj.height);
    const w = obj.width * scale, h = obj.height * scale;
    image.getContext("2d").drawImage(obj.getElement(), (64 - w) / 2, (64 - h) / 2, w, h);
    return image;
}

function bindAppearance(editor, root, obj) {
    const slider = root.querySelector(".ce-slider");
    const percent = root.querySelector(".ce-percent input");
    const blend = root.querySelector("select");
    if (!blend.options.length) {
        for (const [value, name] of blends) blend.add(new Option(name, value));
    }
    slider.disabled = percent.disabled = blend.disabled = !obj;
    slider.value = obj ? Math.round(obj.opacity * 100) : 100;
    percent.value = obj ? slider.value : "";
    blend.value = obj?.globalCompositeOperation ?? "source-over";
    if (!obj) return;
    blend.onchange = () => {
        obj.set("globalCompositeOperation", blend.value);
        editor.commit(obj);
    };
    slider.oninput = () => {
        percent.value = slider.value;
        obj.set("opacity", slider.valueAsNumber / 100);
        editor.canvas.requestRenderAll();
    };
    slider.onchange = () => editor.commit(obj);
    percent.onchange = () => {
        if (percent.value !== "") {
            slider.value = percent.value;
            slider.oninput();
            editor.commit(obj);
        } else percent.value = slider.value;
    };
}

export class CanvasPanel {
    constructor(editor) {
        this.editor = editor;
        const root = this.root = document.createElement("div");
        root.className = "fc-ce ce-root";
        root.innerHTML = markup();
        this.stage = root.querySelector(".ce-stage");
        this.focusTarget = root.querySelector(".ce-focus");
        this.controls = root.querySelector(".ce-panel");
        this.layer = root.querySelector(".ce-layer");
        this.sidebar = root.querySelector(".ce-list");
        this.text = root.querySelector(".ce-text");
        this.message = root.querySelector(".ce-message");
        this.buttons = Object.fromEntries([...root.querySelectorAll("[data-action]")].map(b => [b.dataset.action, b]));
        this.menus = new CanvasMenus(editor, this);
        this.numbers = [...root.querySelectorAll("[data-field]")].map(f => bindNumber(editor, f));
        this.bindText();
        this.buttons.style.setAttribute("aria-pressed", "true");
        const handlers = {
            load: () => editor.load(),
            undo: () => editor.history.move(-1),
            redo: () => editor.history.move(1),
            save: () => editor.saveCanvas(),
            gallery: () => this.menus.gallery(),
            expand: () => editor.viewport.toggle(),
            details: () => editor.viewport.toggle(),
            fit: () => editor.viewport.fit(),
            inlineFit: () => editor.viewport.fit(),
            actual: () => editor.viewport.zoomTo(1),
            smaller: () => editor.viewport.zoomBy(1 / 1.25),
            larger: () => editor.viewport.zoomBy(1.25),
            up: () => editor.arrange("bringForward"),
            down: () => editor.arrange("sendBackwards"),
            ratio: () => {
                editor.scaleLockEnabled = !editor.scaleLockEnabled;
                editor.canvas.uniformScaling = editor.scaleLockEnabled;
                this.sync();
            },
            warp: () => editor.toggleWarp(),
            resetWarp: () => editor.resetTransform("warp"),
            style: () => editor.editText(editor.selected),
            toStyle: () => { this.textTransform = false; this.sync(); },
            toTransform: () => { this.textTransform = true; this.sync(); },
        };
        for (const [key, button] of Object.entries(this.buttons)) {
            if (button.onclick) continue;
            if (!handlers[key] || key === "gallery") button.setAttribute("aria-haspopup", "dialog");
            button.onclick = () => {
                if (handlers[key]) handlers[key]();
                else this.menus.open(key, button);
            };
        }
        root.addEventListener("keydown", e => {
            if (e.target.type === "number" && e.key === "Enter") editor.focus();
        });
        root.addEventListener("click", e => {
            if (!e.target.closest("button") || this.menus.menu || editor.selected?.isEditing) return;
            if (e.detail || document.activeElement === document.body) editor.focus();
        });
    }

    bindAppearance(root, obj) {
        bindAppearance(this.editor, root, obj);
    }

    bindText() {
        const editor = this.editor;
        const [family, size] = this.text.querySelectorAll("select");
        for (const font of fonts) family.add(new Option(font, font));
        for (const n of [12, 16, 20, 24, 28, 32, 40, 48, 64, 72, 96, 120, 144, 192, 256]) size.add(new Option(n, n));
        const [color, spacing, line] = this.text.querySelectorAll("input");
        this.textInputs = { fontFamily: family, fontSize: size, fill: color, charSpacing: spacing, lineHeight: line };
        for (const [key, input] of Object.entries(this.textInputs)) {
            input.onchange = () => {
                if (input.value === "" || (key === "lineHeight" && input.valueAsNumber <= 0)) {
                    this.sync();
                    return;
                }
                const value = ["fill", "fontFamily"].includes(key) ? input.value : Number(input.value);
                editor.setTextStyle(key, value);
            };
        }
        color.oninput = () => editor.setTextStyle("fill", color.value, true);
        this.styles = { bold: ["fontWeight", "bold", "normal"], italic: ["fontStyle", "italic", "normal"], underline: ["underline", true, false] };
        for (const [name, [key, active, off]] of Object.entries(this.styles)) {
            this.buttons[name].onclick = () => editor.setTextStyle(key, editor.selected?.[key] === active ? off : active);
        }
    }

    syncNumbers() {
        for (const sync of this.numbers) sync(this.editor.selected, this.editor.transformPrecision);
    }

    syncTextName(obj) {
        const label = this.layer.querySelector(".ce-name span");
        if (label) label.textContent = layerName(obj);
        const row = this.root.querySelector(".ce-list [data-selected] button span");
        if (row) row.textContent = layerName(obj);
    }

    sync() {
        const editor = this.editor, obj = editor.selected;
        const b = this.buttons, count = editor.canvas.getActiveObjects().length;
        if (this.previous !== obj) this.textTransform = false;
        this.previous = obj;
        const text = obj?.type === "i-text";
        const warp = !!editor.warpEditingObject;
        this.text.hidden = !text || this.textTransform;
        this.root.querySelector(".ce-transform").hidden = !obj || !!obj.ink || !this.text.hidden;
        const empty = this.root.querySelector(".ce-empty");
        empty.hidden = !!obj;
        empty.textContent = editor.pendingPainting ? "已保留绘画数据，点「载入」恢复上游图像" :
            editor.backgroundSelected ? "已选底图 · 点「＋」新建跟随底图的空层" :
            count > 1 ? "拖动或缩放选区，单选后可编辑属性" :
            editor.layers.size ? "点选画面或从图层列表选择一层" :
                editor.backgroundImage ? "背景图已载入 · 可添加文字或调整画布尺寸" : "载入上游图像、添加文字，或从图库打开合成图";
        this.layer.classList.toggle("ce-idle", !obj);
        const name = b.layers.querySelector(".ce-name");
        const label = name.querySelector("span") ?? document.createElement("span");
        const shown = obj ?? (editor.backgroundSelected ? editor.backgroundImage : null);
        label.textContent = shown ? layerName(shown) : count ? "已选 " + count + " 层" : "图层 (" + editor.layers.size + ")";
        if (this.previewObject !== shown || !label.isConnected || shown?.ink) {
            name.replaceChildren(...(shown ? [thumbnail(shown), label] : [label]));
            this.previewObject = shown;
        }
        b.layers.disabled = !editor.layers.size && !editor.backgroundImage;
        const objects = editor.canvas.getObjects();
        b.up.disabled = !obj || objects.at(-1) === obj;
        b.down.disabled = !obj || objects[0] === obj;
        b.layer.disabled = !count && !obj;
        bindAppearance(editor, this.layer, obj);
        b.size.querySelector("span").textContent = editor.canvasWidth + " × " + editor.canvasHeight;
        b.policy.title = "同一输入换图后 · " + policyNames[editor.replacementPolicy];
        b.undo.disabled = !editor.history.canUndo;
        b.redo.disabled = !editor.history.canRedo;
        b.ratio.setAttribute("aria-pressed", String(editor.scaleLockEnabled));
        b.ratio.title = "数值和角点等比缩放 · 拖动角点时按 Shift 临时切换";
        b.warp.hidden = text;
        b.warp.setAttribute("aria-pressed", String(warp));
        b.warp.textContent = warp ? "完成变形" : "四角变形";
        b.resetWarp.hidden = !warp;
        b.toStyle.hidden = !text;
        if (text) {
            for (const [key, input] of Object.entries(this.textInputs)) input.value = obj[key];
            for (const [name, [key, active]] of Object.entries(this.styles)) {
                b[name].setAttribute("aria-pressed", String(obj[key] === active));
            }
            b.textBg.firstChild.style.background = obj.backgroundColor || "";
        }
        this.syncNumbers();
        editor.paint.panel.sync();
        if (editor.viewport.expanded) this.renderList(this.sidebar);
    }

    renderList(root) {
        const editor = this.editor;
        const active = editor.canvas.getActiveObjects();
        if (editor.paint.picked) active.push(editor.paint.picked);
        if (editor.backgroundSelected && editor.backgroundImage) active.push(editor.backgroundImage);
        const objects = editor.canvas.getObjects().reverse();
        const drawingIndex = objects.indexOf(editor.paint.current);
        if (editor.backgroundImage) objects.push(editor.backgroundImage);
        // A blur commits before the following click. Replacing the target row
        // during that commit eats the click, so keep stable rows in the sidebar.
        if (root === this.sidebar) {
            const rows = this.sidebarRows;
            if (this.sidebarDrawingIndex === drawingIndex && rows?.length === objects.length &&
                rows.every(({ obj, visible, locked, ink }, i) =>
                    obj === objects[i] && visible === obj.visible && locked === obj.locked && ink === obj.ink)) {
                rows.forEach(({ obj, row, title, name }) => {
                    row.toggleAttribute("data-selected", active.includes(obj));
                    if (obj.type === "i-text") name.title = title.textContent = layerName(obj);
                });
                return;
            }
            this.sidebarRows = [];
            this.sidebarDrawingIndex = drawingIndex;
        }
        root.replaceChildren();
        for (const [index, obj] of objects.entries()) {
            const row = document.createElement("div");
            row.className = "ce-item";
            row.toggleAttribute("data-selected", active.includes(obj));
            const name = document.createElement("button");
            const title = document.createElement("span");
            title.textContent = obj.isBackground ? "背景图" : layerName(obj);
            name.title = title.textContent;
            name.append(thumbnail(obj), title);
            if (obj.ink && obj.ink.owner !== null) {
                const owner = editor.paint.owner(obj);
                const link = document.createElement("small");
                link.textContent = "跟随 " + (owner ? layerName(owner) : "画布");
                link.title = link.textContent;
                name.append(link);
            }
            if (obj.type === "i-text") {
                const id = document.createElement("small");
                id.textContent = "T" + obj.layerId;
                name.append(id);
            }
            row.append(name);
            if (index < drawingIndex && obj.visible) {
                const note = document.createElement("small");
                note.className = "ce-paint-hidden";
                note.textContent = "暂隐";
                note.title = "绘制期间暂时隐藏，退出绘制后恢复显示";
                row.append(note);
            }
            name.disabled = !!obj.locked || !obj.visible;
            name.onclick = () => {
                this.menus.close();
                editor.pick(obj);
            };
            if (!obj.isBackground) {
                for (const [key, state, label] of [
                    ["visible", obj.visible ? "visible" : "hidden", obj.visible ? "隐藏" : "显示"],
                    ["locked", obj.locked ? "locked" : "unlocked", obj.locked ? "解锁" : "锁定"],
                ]) {
                    const button = document.createElement("button");
                    button.title = label + "图层";
                    button.setAttribute("aria-label", button.title);
                    button.innerHTML = icon(state);
                    button.onclick = () => {
                        editor.toggleLayer(obj, key);
                        if (root.isConnected) this.renderList(root);
                    };
                    row.append(button);
                }
            } else row.append("背景");
            root.append(row);
            if (root === this.sidebar) {
                this.sidebarRows.push({ obj, visible: obj.visible, locked: obj.locked, ink: obj.ink, row, title, name });
            }
        }
        if (!objects.length) root.textContent = "暂无图层";
    }

    notify(message, error = false, action) {
        clearTimeout(this.timer);
        this.message.textContent = message;
        this.message.hidden = false;
        this.message.classList.toggle("ce-error", error);
        if (action) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = action.label;
            button.title = action.title;
            button.onclick = () => {
                this.message.hidden = true;
                action.run();
            };
            this.message.append(button);
        }
        this.timer = setTimeout(() => this.message.hidden = true, action ? 5500 : error ? 5000 : 2600);
    }

    dispose() {
        clearTimeout(this.timer);
        this.menus.dispose();
    }
}

