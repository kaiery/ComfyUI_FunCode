import { saveTransformFile, readTransform, snapshotTransform } from "./transforms.js";

export const policyNames = {
    reset: "重置变换", preserve_visual_size: "保持显示尺寸", preserve_transform: "保持变换参数",
};

function command(name, run, disabled = false) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = name;
    el.disabled = disabled;
    el.onclick = run;
    return el;
}

function select(label, options, value, change) {
    const row = document.createElement("label");
    const input = document.createElement("select");
    for (const [id, name] of Object.entries(options)) input.add(new Option(name, id));
    input.value = value;
    input.onchange = () => change(input.value);
    row.append(label, input);
    return row;
}

function swatch(label, value, change) {
    const row = document.createElement("label");
    const input = document.createElement("input");
    input.type = "color";
    input.value = value || "#000000";
    input.oninput = () => change(input.value, true);
    input.onchange = () => change(input.value, false);
    row.append(label, input);
    return row;
}

function place(menu, anchor) {
    const rect = anchor.getBoundingClientRect?.() ?? anchor;
    const { width, height } = menu.getBoundingClientRect();
    const x = Math.min(rect.left, innerWidth - width - 8);
    let y = rect.bottom + 5;
    if (y + height > innerHeight - 8) y = rect.top - height - 5;
    menu.style.left = Math.max(8, x) + "px";
    menu.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + "px";
}

// Keep the guide beside the preview whenever the workspace has room.
function placeHelp(menu, anchor, root) {
    const host = root.getBoundingClientRect();
    const button = anchor.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const right = host.right + 8;
    const left = host.left - width - 8;
    if (right + width <= innerWidth - 8 || left >= 8) {
        menu.style.left = (right + width <= innerWidth - 8 ? right : left) + "px";
        menu.style.top = Math.max(8, Math.min(button.top, innerHeight - height - 8)) + "px";
        return;
    }
    // In the expanded editor, align with the inspector. On short screens
    // scroll the guide on the roomier side without covering the help button.
    const below = innerHeight - button.bottom - 14;
    const above = button.top - 14;
    const up = height > below && above > below;
    menu.style.left = Math.max(8, Math.min(host.right, innerWidth) - width - 8) + "px";
    menu.style.maxHeight = (up ? above : below) + "px";
    menu.style.top = (up ? Math.max(8, button.top - height - 6) : button.bottom + 6) + "px";
}

const headings = {
    policy: "更换叠加图时", size: "画布设置", file: "画布菜单", layers: "图层",
    layer: "图层操作", context: "图层操作", transform: "复制与重置图层参数", center: "居中",
    flip: "翻转", textBg: "文字底色", help: "操作提示",
};

export class CanvasMenus {
    constructor(editor, panel) {
        this.editor = editor;
        this.panel = panel;
    }

    close(returnFocus = false) {
        if (!this.menu) return;
        this.events.abort();
        this.menu.remove();
        this.menu = null;
        this.anchor?.setAttribute?.("aria-expanded", "false");
        this.anchor = null;
        if (returnFocus) this.editor.focus();
    }

    open(key, anchor) {
        if (this.anchor === anchor) return this.close(true);
        this.close();
        const editor = this.editor;
        const obj = editor.selected;
        const menu = this.menu = document.createElement("div");
        menu.className = "fc-ce ce-menu ce-menu-" + key;
        menu.tabIndex = -1;
        menu.setAttribute("role", "dialog");
        menu.setAttribute("aria-label", headings[key]);
        this.anchor = anchor;
        anchor.setAttribute?.("aria-expanded", "true");
        const run = (label, fn, disabled) => command(label, () => { this.close(true); fn(); }, disabled);
        const section = label => {
            const title = document.createElement("strong");
            title.textContent = label;
            menu.append(title);
        };
        const center = () => menu.append(
            run("完全居中", () => editor.center("both")),
            run("水平居中", () => editor.center("x")),
            run("垂直居中", () => editor.center("y")),
        );
        const flip = () => menu.append(
            run("水平翻转", () => editor.flip("flipX")),
            run("垂直翻转", () => editor.flip("flipY")),
        );
        if (key === "help") {
            this.help(menu);
        } else if (key === "layers") {
            this.panel.renderList(menu);
        } else if (key === "policy") {
            section(headings[key]);
            for (const [id, label] of Object.entries(policyNames)) {
                const option = run(label, () => {
                    editor.replacementPolicy = id;
                    editor.syncMetadata();
                    editor.scheduleExport();
                    this.panel.sync();
                });
                option.setAttribute("aria-pressed", String(id === editor.replacementPolicy));
                menu.append(option);
            }
        } else if (key === "size") {
            section(headings[key]);
            this.size(menu);
        } else if (key === "file") {
            menu.append(
                command("画布尺寸和背景…", () => this.open("size", anchor.getBoundingClientRect())),
                run("保存合成图 PNG", () => editor.saveCanvas()),
                run("从图库替换画布…", () => this.gallery()),
                run("撤销", () => editor.history.move(-1), !editor.history.canUndo),
                run("重做", () => editor.history.move(1), !editor.history.canRedo),
                run("清空画布…", () => this.confirm("清空画布", () => editor.resetCanvas()), editor.isCanvasEmpty()),
            );
            menu.lastChild.className = "ce-danger";
        } else if (key === "textBg") {
            menu.append(swatch("底色", obj.backgroundColor,
                (v, live) => editor.setTextStyle("backgroundColor", v, live)),
                run("设为透明", () => editor.setTextStyle("backgroundColor", "")));
        } else if (key === "center") {
            center();
        } else if (key === "flip") {
            flip();
        } else if (key === "transform") {
            this.transform(menu, run, obj);
        } else {
            if (obj) {
                if (key === "context") {
                    const mix = document.createElement("div");
                    mix.className = "ce-row";
                    mix.innerHTML = '<input type="range" min="0" max="100" aria-label="不透明度滑块" class="ce-slider">' +
                        '<label class="ce-percent"><input aria-label="不透明度" type="number" min="0" max="100">%</label>' +
                        '<select aria-label="混合模式"></select>';
                    this.panel.bindAppearance(mix, obj);
                    menu.append(mix);
                }
                const objects = editor.canvas.getObjects();
                const first = objects[0] === obj, last = objects.at(-1) === obj;
                menu.append(
                    run("上移一层", () => editor.arrange("bringForward"), last),
                    run("下移一层", () => editor.arrange("sendBackwards"), first),
                    run("置于顶层", () => editor.arrange("bringToFront"), last),
                    run("置于底层", () => editor.arrange("sendToBack"), first),
                    run("隐藏图层", () => editor.toggleLayer(obj, "visible")),
                    run("锁定图层", () => editor.toggleLayer(obj, "locked")),
                );
                section("位置与形状");
                flip();
                center();
                if (obj.type === "image") menu.append(run(editor.warpEditingObject ? "完成变形" : "四角变形", () => editor.toggleWarp()));
                if (obj.type === "i-text") menu.append(run("编辑文字", () => editor.editText(obj)));
                menu.append(command("复制 / 重置参数…", () => this.open("transform", menu.getBoundingClientRect())));
                menu.append(run("还原位置与形状", () => editor.resetTransform("all")));
            }
            menu.append(run(obj ? "删除图层" : "删除所选图层", () => editor.removeSelection()));
            menu.lastChild.className = "ce-danger";
        }
        (editor.viewport.dialog ?? document.body).append(menu);
        if (key === "help") placeHelp(menu, anchor, this.panel.root);
        else place(menu, anchor);
        menu.focus({ preventScroll: true });
        this.events = new AbortController();
        const { signal } = this.events;
        document.addEventListener("pointerdown", e => {
            if (!menu.contains(e.target) && !anchor.contains?.(e.target)) {
                this.close(key === "help" && e.button === 0 && this.panel.stage.contains(e.target));
            }
        }, { capture: true, signal });
        document.addEventListener("wheel", e => {
            if (!menu.contains(e.target)) this.close();
        }, { capture: true, passive: true, signal });
        menu.addEventListener("keydown", e => {
            e.stopPropagation();
            if (e.key === "Escape") {
                e.preventDefault();
                this.close(true);
            } else if (key === "help" && e.target === menu && e.code === "Space") {
                // Space can precede the pointer-down that dismisses the guide.
                // Arm panning now so the first drag cannot move a layer instead.
                editor.viewport.hand(true);
                if (this.panel.stage.matches(":hover")) e.preventDefault();
            }
        }, { signal });
        window.addEventListener("resize", () => this.close(), { signal });
    }

    help(menu) {
        const expanded = this.editor.viewport.expanded;
        menu.innerHTML = `
            <div class="ce-help-head">
                <strong>操作提示</strong>
                <button type="button" aria-label="关闭操作提示" title="关闭操作提示">×</button>
            </div>
            <dl>
                <dt>平移预览</dt><dd>按住 <kbd>空格</kbd> + 左键拖动<small>保持当前倍率，图层位置不变</small></dd>
                <dt>缩放预览</dt><dd>指向目标位置，用滚轮缩放</dd>
                <dt>恢复全图</dt><dd>${expanded ? "点左下角" : "缩放后点右下角"}「适应」</dd>
                <dt>中键拖动</dt><dd>${expanded ? "平移预览" : "移动 ComfyUI 工作流"}</dd>
            </dl>
            <h3>图层与选框</h3>
            <dl>
                <dt>移动与框选</dt><dd>拖动图层移动，从空白处拖动框选</dd>
                <dt>调整大小</dt><dd>拖动方角缩放，拖动边上短条调宽高</dd>
                <dt>旋转图层</dt><dd>拖动选框上方的圆形箭头</dd>
                <dt>编辑文字</dt><dd>双击文字</dd>
                <dt>图层菜单</dt><dd>右键点击图层</dd>
            </dl>
            <h3>微调与快捷键</h3>
            <dl>
                <dt>位置 X / Y</dt><dd>在数值上滚动，每格 1 像素<small><kbd>Shift</kbd> 10 像素　<kbd>Alt</kbd> 0.1 像素</small></dd>
                <dt>数值标签</dt><dd>拖动调节，双击重置</dd>
                <dt>撤销 / 重做</dt><dd><kbd>Ctrl</kbd> + <kbd>Z</kbd>　/　<kbd>Ctrl</kbd> + <kbd>Y</kbd></dd>
                <dt>删除所选</dt><dd><kbd>Delete</kbd></dd>
            </dl>`;
        menu.querySelector("button").onclick = () => this.close(true);
    }

    size(menu) {
        const e = this.editor;
        const dims = document.createElement("div");
        dims.className = "ce-row";
        dims.innerHTML = '<label>宽<input type="number" min="16" required></label>×<label>高<input type="number" min="16" required></label>';
        const [width, height] = dims.querySelectorAll("input");
        width.value = e.canvasWidth;
        height.value = e.canvasHeight;
        const hint = document.createElement("small");
        hint.textContent = "调整尺寸会按比例移动图层并保持原大小。底色只在背景透明或未覆盖处可见。";
        const apply = () => {
            if (!width.reportValidity() || !height.reportValidity()) return;
            e.setCanvasSize(width.valueAsNumber, height.valueAsNumber);
            this.close(true);
        };
        dims.onkeydown = ev => { if (ev.key === "Enter") apply(); };
        const button = command("应用尺寸", apply);
        button.className = "ce-primary";
        menu.append(dims, hint, button, swatch("画布底色", e.backgroundColor, (value, live) => {
            e.canvas.backgroundColor = e.backgroundColor = value;
            e.canvas.requestRenderAll();
            if (!live) e.commit();
        }));
    }

    transform(menu, run, obj) {
        const editor = this.editor;
        const image = obj.type === "image";
        const name = this.panel.buttons.layers.querySelector(".ce-name span").textContent;
        const heading = document.createElement("strong");
        const layer = document.createElement("span");
        layer.textContent = name;
        heading.append("图层参数", layer);
        const snapshot = () => {
            const transform = snapshotTransform(obj);
            // Distinguish an unwarped image from a partial JSON with no corner data.
            if (image && !transform.warpCorners) transform.warpCorners = null;
            return { version: 1, type: "funcode-transform", transform };
        };
        const hint = document.createElement("small");
        const describe = () => {
            const all = image ? "位置、缩放、旋转、翻转和四角形状" : "位置、缩放、旋转和翻转";
            const range = editor.transformPasteMode === "sr" ? "缩放、旋转和翻转" : all;
            hint.textContent = "应用" + range + "。参数文件为 JSON，不含图像或文字内容。";
        };
        describe();
        const reset = document.createElement("strong");
        reset.textContent = "重置当前图层";
        menu.append(
            heading,
            run("复制本层参数", () => {
                editor.transformClipboard = snapshot();
                this.panel.notify("已复制参数，选中另一层后点「粘贴到本层」");
            }),
            run("粘贴到本层", () => {
                editor.paste(editor.transformClipboard);
                this.panel.notify("已粘贴图层参数");
            }, !editor.transformClipboard),
            run("导出参数文件", () => saveTransformFile(obj, snapshot())),
            run("导入参数文件", () => this.importTransform(obj)),
            select("粘贴和导入范围", { all: "全部参数", sr: "仅缩放、旋转和翻转" }, editor.transformPasteMode, v => {
                editor.transformPasteMode = v;
                describe();
            }),
            hint, reset,
            run("位置居中", () => editor.resetTransform("position")),
            run("缩放恢复 1×", () => editor.resetTransform("size")),
            run("清除旋转和翻转", () => editor.resetTransform("rotation")),
        );
        if (image) menu.append(run("还原四角", () => editor.resetTransform("warp")));
        const all = run("重置以上全部参数", () => editor.resetTransform("all"));
        if (image) all.className = "ce-reset-all";
        const precision = select("数值显示", { 0: "整数", 1: "1 位小数", 2: "2 位小数", 3: "3 位小数", 4: "4 位小数" },
            editor.transformPrecision, v => {
                editor.transformPrecision = Number(v);
                this.panel.syncNumbers();
            });
        precision.title = "只改变显示位数，不会修改实际数值。缩放至少显示两位小数。";
        menu.append(all, precision);
    }

    importTransform(obj) {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.onchange = async () => {
            if (!input.files.length) return;
            try {
                const transform = readTransform(JSON.parse(await input.files[0].text()));
                if (!transform) throw new Error();
                if (this.editor.selected !== obj || this.editor.disposed) return;
                this.editor.transformClipboard = { version: 1, type: "funcode-transform", transform };
                this.editor.paste(transform);
                this.panel.notify("已将文件中的参数应用到当前图层");
            } catch {
                this.panel.notify("无法读取图层参数，请选择导出的 JSON 文件", true);
            }
        };
        input.click();
    }

    dialog(title) {
        const dialog = document.createElement("dialog");
        dialog.className = "fc-ce ce-dialog";
        dialog.setAttribute("aria-label", title);
        const head = document.createElement("strong");
        head.textContent = title;
        dialog.append(head);
        dialog.onclose = () => {
            dialog.remove();
            if (this.dialogEl === dialog) this.dialogEl = null;
        };
        document.body.append(dialog);
        this.dialogEl = dialog;
        return dialog;
    }

    confirm(title, accept) {
        if (this.editor.isCanvasEmpty()) return accept();
        const dialog = this.dialog(title);
        const description = document.createElement("p");
        description.textContent = title === "清空画布" ? "即将移除背景图和所有图层，保留当前尺寸和底色。" :
            "将用选中的图片作为新背景，替换现有图层和画布尺寸。";
        const row = document.createElement("div");
        row.className = "ce-row";
        row.append(command("取消", () => dialog.close()), command(title, () => {
            dialog.close();
            accept();
        }));
        row.lastChild.className = "ce-danger";
        dialog.append(description, row);
        dialog.showModal();
    }

    async gallery() {
        const editor = this.editor;
        const dialog = this.dialog("从图库替换画布");
        dialog.classList.add("ce-gallery");
        const list = document.createElement("div");
        list.textContent = "正在读取图库…";
        dialog.append(command("关闭", () => dialog.close()), list);
        dialog.showModal();
        try {
            const res = await editor.api.fetchApi("/funcode/canvas_list");
            if (!res.ok) throw new Error();
            const { files } = await res.json();
            if (!dialog.open) return;
            list.textContent = files.length ? "" : "图库为空。保存合成图后可从这里载入。";
            for (const file of files.slice().reverse()) {
                const parts = file.split("/");
                const filename = parts.pop();
                const query = new URLSearchParams({ filename, type: "input", subfolder: parts.join("/") });
                const src = editor.api.apiURL("/view?" + query);
                const item = command(filename, () => {
                    dialog.close();
                    this.confirm("替换画布", () => editor.importImage(src));
                });
                item.title = filename;
                const image = document.createElement("img");
                image.src = src;
                image.alt = "";
                image.loading = "lazy";
                item.prepend(image);
                list.append(item);
            }
        } catch {
            list.textContent = "图库读取失败，请检查 ComfyUI 连接。";
        }
    }

    dispose() {
        this.close();
        this.dialogEl?.close();
    }
}
