import { saveTransformFile, readTransform, snapshotTransform } from "./transforms.js";

export const policyNames = {
    reset: "原尺寸居中", preserve_visual_size: "保持显示尺寸", preserve_transform: "沿用缩放值",
};

const policyHints = {
    reset: "按原图大小居中，清除旋转、翻转和四角变形。",
    preserve_visual_size: "保持原来的显示宽高，宽高比不同时会拉伸。",
    preserve_transform: "保留缩放倍数。新图宽度翻倍，显示宽度也翻倍。",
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
    add: "新建图层", newInk: "新建空层", inkSize: "绘画层尺寸", inkLink: "更改跟随对象",
    paths: "选区工具", selection: "选区操作", outline: "描边设置",
    policy: "换图后如何摆放叠加图", size: "画布设置", file: "画布菜单", layers: "图层",
    layer: "图层操作", context: "图层操作", transform: "复制与重置图层参数", center: "居中",
    flip: "翻转", textBg: "文字底色", help: "操作提示",
};

export class CanvasMenus {
    constructor(editor, panel) {
        this.editor = editor;
        this.panel = panel;
        this.dialogs = new Set();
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
        if (["add","newInk","inkSize","inkLink","paths","selection","outline"].includes(key)) {
            editor.paint.panel.menu(key,menu,run,section,anchor);
        } else if (key === "help") {
            this.help(menu);
        } else if (key === "layers") {
            this.panel.renderList(menu);
        } else if (key === "policy") {
            section(headings[key]);
            const note = document.createElement("small");
            note.textContent = "仅同一上游接口换图时生效。选择后不会立即载入。";
            menu.append(note);
            for (const [id, label] of Object.entries(policyNames)) {
                const option = run(label, () => {
                    editor.replacementPolicy = id;
                    editor.syncMetadata();
                    editor.scheduleExport();
                    this.panel.sync();
                });
                option.setAttribute("aria-pressed", String(id === editor.replacementPolicy));
                option.setAttribute("aria-label", label);
                option.setAttribute("aria-description", policyHints[id]);
                const hint = document.createElement("small");
                hint.textContent = policyHints[id];
                option.append(hint);
                menu.append(option);
            }
            const footer = document.createElement("small");
            footer.textContent = "后两项都保留位置、旋转、翻转和四角变形。";
            menu.append(footer);
        } else if (key === "size") {
            section(headings[key]);
            this.size(menu);
        } else if (key === "file") {
            menu.append(
                command("画布尺寸和背景…", () => this.open("size", anchor.getBoundingClientRect())),
                run("保存合成图 PNG", () => editor.saveCanvas()),
                run("打开合成图库…", () => this.gallery()),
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
                if (obj.ink) {
                    section("绘画层");
                    const paint = editor.paint;
                    menu.append(
                        run(paint.current ? "完成绘制" : "继续绘制", () => paint.current ? paint.stop() : paint.begin(obj)),
                        run("调整尺寸…", () => this.open("inkSize",anchor)),
                        run("更改跟随…", () => this.open("inkLink",anchor)),
                        run("取消跟随", () => paint.link(obj,null),!paint.owner(obj)),
                        run("编辑上次路径", () => {
                            if (!paint.current) paint.begin(obj);
                            paint.editLastPath();
                        }, !obj.ink.commands.some(c => c.selection && ["fill","outline","clear"].includes(c.type))),
                        run("清空本层", () => paint.clear(), !obj.ink.commands.length),
                    );
                } else {
                    section("位置与形状");
                    flip();
                    center();
                    if (obj.type === "image") menu.append(run(editor.warpEditingObject ? "完成变形" : "四角变形", () => editor.toggleWarp()));
                    if (obj.type === "i-text") menu.append(run("编辑文字", () => editor.editText(obj)));
                    menu.append(command("复制 / 重置参数…", () => this.open("transform", menu.getBoundingClientRect())));
                    menu.append(run("还原位置与形状", () => editor.resetTransform("all")));
                }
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
                <dt>移动与框选</dt><dd>拖动图层，从空白处拖动可框选<small>拖到边缘时会留出可拖回的区域</small></dd>
                <dt>调整大小</dt><dd>拖四角圆点缩放，拖边上矩形调宽高</dd>
                <dt>旋转图层</dt><dd>拖动选框旁的圆形箭头</dd>
                <dt>编辑文字</dt><dd>双击文字</dd>
                <dt>图层菜单</dt><dd>右键点击图层</dd>
            </dl>
            <h3>空层与绘制</h3>
            <dl>
                <dt>新建空层</dt><dd>先点底图或叠加图，再点「＋ → 空层」<small>绘画层随原图移动、缩放和旋转，可单独调层级</small></dd>
                <dt>继续绘制</dt><dd>预览时点击会穿透绘画层。请从图层列表选择绘画层，点「继续绘制」<small>绘制时暂隐上方图层，完成后恢复。保存和运行仍输出完整合成图</small></dd>
                <dt>画笔 / 橡皮</dt><dd>B / E　方括号 [ ] 调笔径<small>Shift 单击连直线，Alt 单击取色。按住空格拖动可平移</small></dd>
                <dt>钢笔路径 P</dt><dd>单击画直线，按住拖出曲线。点起点或按 Enter 闭合<small>拖锚点或手柄修形，点击边线插点，退格删除锚点</small></dd>
                <dt>套索与形状</dt><dd>点钢笔旁的箭头，选择多边形、自由套索、矩形或椭圆。用「选区」添加、减去或反选</dd>
                <dt>填充与描边</dt><dd>选区闭合后可填色或描边，图层菜单可编辑上次路径。选区也能限制画笔和油漆桶</dd>
                <dt>油漆桶 G</dt><dd>默认从跟随图层取样，只向当前绘画层写入颜色</dd>
                <dt>取消操作</dt><dd>Esc 依次取消笔画、选区和绘制。Ctrl + D 取消选区</dd>
            </dl>
            <h3>载入与保存</h3>
            <dl>
                <dt>载入</dt><dd>读取上游图像<small>旁边的箭头可设置换图后的摆放方式</small></dd>
                <dt>保存</dt><dd>将当前画面合成一张 PNG<small>保存在 input/FunCodeCanvas</small></dd>
                <dt>保留绘画层</dt><dd>保存 ComfyUI 工作流，保留已确认的笔画与路径<small>请保留上游原图或图库文件。重开后如提示等待上游，点「载入」</small></dd>
                <dt>图库</dt><dd>预览合成图，可用作新背景<small>无法恢复分层。窄屏可从「…」打开</small></dd>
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
            this.dialogs.delete(dialog);
        };
        document.body.append(dialog);
        this.dialogs.add(dialog);
        return dialog;
    }

    confirm(title, accept) {
        if (this.editor.isCanvasEmpty()) return accept();
        const dialog = this.dialog(title);
        const description = document.createElement("p");
        description.textContent = title === "清空画布" ? "即将移除背景图和所有图层，保留当前尺寸和底色。" :
            "将移除当前背景和所有图层，使用这张合成图的尺寸和内容作为新画布。可撤销。";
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

    async gallery(preferredFile) {
        const editor = this.editor;
        // The save notification hides its own button. Give the native dialog
        // a stable focus target so Ctrl+Z stays in the editor after it closes.
        editor.focus();
        const dialog = this.dialog("合成图库");
        dialog.classList.add("ce-gallery");
        const header = document.createElement("div");
        header.className = "ce-gallery-head";
        const folder = document.createElement("span");
        folder.textContent = "input/FunCodeCanvas";
        const count = document.createElement("span");
        header.append(dialog.firstElementChild, count, folder, command("关闭", () => dialog.close()));
        const status = document.createElement("div");
        status.className = "ce-gallery-status";
        status.setAttribute("role", "status");
        status.textContent = "正在读取图库…";
        const body = document.createElement("div");
        body.className = "ce-gallery-body";
        body.hidden = true;
        body.innerHTML = `
            <div class="ce-gallery-list" role="group" aria-label="合成图缩略图"></div>
            <div class="ce-gallery-preview">
                <div class="ce-gallery-image"></div>
                <div class="ce-gallery-meta" aria-live="polite"><span></span><small></small></div>
                <small>合成图不保留可编辑图层。用作新背景时会替换当前画布。</small>
                <button type="button" class="ce-primary" disabled>用作新背景</button>
            </div>`;
        dialog.append(header, status, body);
        dialog.showModal();

        const list = body.querySelector(".ce-gallery-list");
        const preview = body.querySelector(".ce-gallery-image");
        const [name, size] = body.querySelector(".ce-gallery-meta").children;
        const apply = body.querySelector(".ce-primary");
        let selected;
        const show = (item, src, filename) => {
            if (selected === item && preview.firstElementChild) return;
            selected?.setAttribute("aria-pressed", "false");
            selected = item;
            item.setAttribute("aria-pressed", "true");
            name.textContent = name.title = filename;
            size.textContent = "正在读取…";
            apply.disabled = true;
            const image = new Image();
            image.alt = filename;
            image.onload = () => {
                if (preview.firstChild !== image) return;
                size.textContent = image.naturalWidth + " × " + image.naturalHeight;
                const thumbnail = item.querySelector("img");
                if (thumbnail.complete && !thumbnail.naturalWidth) thumbnail.src = src;
                apply.disabled = false;
            };
            image.onerror = () => {
                if (preview.firstChild !== image) return;
                preview.textContent = "图片读取失败，点缩略图可重试";
                size.textContent = "";
            };
            preview.replaceChildren(image);
            image.src = src;
            apply.onclick = () => this.confirm("替换画布", () => {
                dialog.close();
                editor.importImage(src, "FunCodeCanvas/" + filename);
            });
        };

        try {
            const res = await editor.api.fetchApi("/funcode/canvas_list");
            if (!res.ok) throw new Error();
            const { files } = await res.json();
            if (!dialog.open) return;
            if (!files.length) {
                status.textContent = "图库还是空的。点击画布顶部的「保存」，合成图就会显示在这里。";
                return;
            }
            const savedAt = file => Number(file.match(/(?:^|\/)canvas_(\d{13})\.png$/)?.[1] ?? 0);
            files.sort((a, b) => savedAt(b) - savedAt(a));
            count.textContent = files.length + " 张";
            for (const file of files) {
                const parts = file.split("/");
                const filename = parts.pop();
                const query = new URLSearchParams({ filename, type: "input", subfolder: parts.join("/") });
                const src = editor.api.apiURL("/view?" + query);
                const time = savedAt(file);
                const caption = time ? new Date(time).toLocaleString("zh-CN", { hour12: false }) : filename;
                const item = command(caption, () => show(item, src, filename));
                item.title = filename;
                item.setAttribute("aria-label", "预览 " + filename);
                item.setAttribute("aria-pressed", "false");
                const image = new Image();
                image.alt = "";
                image.loading = "lazy";
                image.src = src;
                item.prepend(image);
                list.append(item);
            }
            status.hidden = true;
            body.hidden = false;
            const current = list.children[Math.max(0, files.indexOf(preferredFile))];
            current.click();
            current.scrollIntoView({ block: "nearest" });
        } catch {
            status.textContent = "图库读取失败，请检查 ComfyUI 连接。";
        }
    }

    dispose() {
        this.close();
        for (const dialog of this.dialogs) dialog.close();
    }
}
