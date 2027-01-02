import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { setupViewer } from "./image_compare/viewer.js";

function previewUrl({ filename, subfolder = "", type }) {
    return api.apiURL("/view?" + new URLSearchParams({ filename, subfolder, type }));
}

function createComparison(node, name) {
    const host = document.createElement("div");
    host.className = "funcode-image-compare";
    host.dataset.captureWheel = "true";
    host.toggleAttribute("data-vue", !!app.extensionManager.setting.get("Comfy.VueNodes.Enabled"));
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./image_compare.css", import.meta.url).href}">
        <section>
            <div class="tools">
                <button class="background quick" aria-label="检查背景"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="3"/><path fill="currentColor" stroke="none" d="M3 3h9v9H3zm9 9h9v9h-9z"/></svg></button>
                <button class="axis quick" title="切换分割方向" aria-label="切换分割方向"><svg viewBox="0 0 24 24"><path d="M12 2v20M8 4H4v16h4M16 4h4v16h-4"/></svg></button>
                <button class="fullscreen quick" title="全屏对比" aria-label="全屏对比"><svg viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/></svg></button>
                <button class="more" title="更多查看工具" aria-label="更多查看工具" popovertarget="options"><svg viewBox="0 0 24 24"><path d="M4 12h.5m7.25 0h.5m7.25 0h.5" stroke-width="3.5"/></svg></button>
                <select aria-label="IMAGE 拼接方式" title="IMAGE 输出布局，预览顺序保持不变">
                    <option value="横向 AB">输出横向AB</option><option value="横向 BA">输出横向BA</option>
                    <option value="竖向 AB">输出竖向AB</option><option value="竖向 BA">输出竖向BA</option>
                    <option value="lock">锁定当前分割</option>
                </select>
            </div>
            <div id="options" popover>
                <div class="shortcuts"><button class="background">检查背景</button><button class="axis">切换方向</button><button class="fullscreen">全屏</button></div>
                <label>自定义背景<input type="color" value="#468e81"></label>
                <label>圆标常显<input type="checkbox"></label>
                <label>预览差异<select class="diff">
                    <option value="">关闭</option><option value="1">×1</option><option value="5">×5</option><option value="10">×10</option>
                    <option value="heat">热力图</option></select></label>
                <label>局部放大镜<select class="lens">
                    <option value="">关闭</option><option value="2">×2</option><option value="4">×4</option><option value="8">×8</option></select></label>
                <button class="lock">锁定当前分割 (L)</button>
                <small>Alt + 滚轮缩放，Alt + 拖动平移<br>双击复位，按住 A 或 B 单独查看</small>
            </div>
            <header hidden></header>
            <div class="view" tabindex="0" aria-label="图像对比">
                <div class="layer second"><img class="b" alt="图像 B" draggable="false" hidden></div>
                <div class="layer first"><img class="a" alt="图像 A" draggable="false" hidden></div>
                <canvas class="difference" hidden></canvas>
                <div class="handle" role="slider" tabindex="0" aria-label="对比分界线" aria-valuenow="50" hidden>
                    <div class="badge"><b>A</b><b>B</b></div>
                </div>
                <canvas class="loupe" hidden></canvas>
                <span role="status">接入图像后运行</span>
                <span class="hint" hidden></span>
                <div class="hit"></div>
            </div>
        </section>`;
    const get = selector => root.querySelector(selector);
    const header = get("header"), status = get("[role=status]");
    const viewer = setupViewer(host, get, value => {
        widget.value = value;
        widget.callback?.(value);
        node.graph?.change();
        node.setDirtyCanvas(true, true);
    });

    function reflect() {
        const ready = sides.filter(side => !side.image.hidden);
        header.hidden = sides.every(side => side.urls.length < 2);
        viewer.refresh(ready.length === 2);
        const failed = sides.filter(side => side.failed).map(side => side.label);
        status.hidden = !!ready.length && !failed.length;
        status.textContent = failed.length ? failed.join(" / ") + " 预览失效，请重新运行" : "接入图像后运行";
    }

    const sides = ["a", "b"].map(id => {
        const label = id.toUpperCase();
        const nav = document.createElement("div");
        nav.hidden = true;
        nav.innerHTML = `<b>${label}</b><button aria-label="${label} 上一张">‹</button>
            <span></span><button aria-label="${label} 下一张">›</button>`;
        header.append(nav);
        const [prev, next] = nav.querySelectorAll("button");
        const image = get("." + id);
        const side = { id, label, image, urls: [], index: 0 };
        function show(index) {
            side.index = index;
            const count = side.urls.length;
            nav.hidden = count < 2;
            prev.disabled = index === 0;
            next.disabled = index + 1 >= count;
            nav.querySelector("span").textContent = `${index + 1} / ${count}`;
            const url = side.urls[index];
            if (url !== side.url) {
                side.url = url;
                side.failed = false;
                image.hidden = true;
                if (url) image.src = url;
                else image.removeAttribute("src");
            }
            reflect();
        }
        image.onload = () => { image.hidden = !side.url; reflect(); };
        image.onerror = () => {
            side.failed = !!side.url;
            image.hidden = true;
            reflect();
        };
        prev.onclick = () => show(side.index - 1);
        next.onclick = () => show(side.index + 1);
        nav.onpointerdown = event => event.stopPropagation();
        side.set = urls => {
            side.urls = urls;
            show(side.index < urls.length ? side.index : 0);
        };
        return side;
    });

    // Direct image loaders already own a preview. Other operations can change
    // the pixels, so use the actual batch delivered to this node on execution.
    let timer, visible = false;
    function sync(output) {
        if (!node.graph) return;
        let watchLoaders = false;
        for (const side of sides) {
            const slot = node.findInputSlot("image_" + side.id);
            const source = node.getInputNode(slot);
            const direct = source?.comfyClass === "LoadImage" || source?.comfyClass === "LoadImageFunCodeNode";
            watchLoaders ||= direct;
            const live = direct && source.imgs?.length === 1 ? source.imgs[0]?.src : null;
            if (output) {
                side.set((output[side.id + "_images"] ?? []).map(previewUrl));
            } else if (live !== side.live) {
                side.set(live ? [live] : []);
            }
            side.live = live;
        }
        clearTimeout(timer);
        if (visible && watchLoaders) timer = setTimeout(sync, 250);
    }
    // Nodes 2.0 does not call the Classic draw hook when a loader changes files.
    const visibility = new IntersectionObserver(entries => {
        visible = entries.at(-1).isIntersecting;
        sync();
    });
    visibility.observe(host);
    const widget = node.addDOMWidget(name, "funcode_image_compare", host, {
        hideOnZoom: false, hideInPanel: true, margin: 0,
        getMinHeight: () => 150,
        getValue: () => viewer.layout,
        setValue: value => { viewer.layout = value; },
        onDraw(w) {
            w.width = Math.max(1, node.size[0] - 16);
            if (!host.style.width) host.style.width = "calc(100% + 16px)";
        },
    });
    widget.serializeValue = () => viewer.layout;
    widget.computeLayoutSize = () => ({ minWidth: 280, minHeight: 150 });

    const executed = node.onExecuted;
    node.onExecuted = function (output) {
        const result = executed?.apply(this, arguments);
        sync(output);
        return result;
    };
    const changed = node.onConnectionsChange;
    node.onConnectionsChange = function (type, slot, ...args) {
        const result = changed?.call(this, type, slot, ...args);
        if (type === 1) {
            const side = sides.find(item => node.inputs[slot]?.name === "image_" + item.id);
            if (side) {
                side.set([]);
                side.live = null;
            }
            queueMicrotask(sync);
        }
        return result;
    };
    const removed = node.onRemoved;
    node.onRemoved = function () {
        viewer.dispose();
        visibility.disconnect();
        clearTimeout(timer);
        for (const { image } of sides) {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
        }
        return removed?.apply(this, arguments);
    };
    return { widget };
}

app.registerExtension({
    name: "FunCode.ImageCompareFunCodeNode",
    getCustomWidgets() {
        return { FUNCODE_IMAGE_LAYOUT: createComparison };
    },
    nodeCreated(node) {
        if (node.comfyClass === "ImageCompareFunCodeNode") node.setSize([400, 350]);
    },
});
