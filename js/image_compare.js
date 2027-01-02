import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

function previewUrl({ filename, subfolder = "", type }) {
    return api.apiURL("/view?" + new URLSearchParams({ filename, subfolder, type }));
}

function createComparison(node) {
    const host = document.createElement("div");
    host.className = "funcode-image-compare";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./image_compare.css", import.meta.url).href}">
        <section>
            <header hidden></header>
            <div class="view">
                <img class="b" alt="图像 B" draggable="false" hidden>
                <img class="a" alt="图像 A" draggable="false" hidden>
                <div class="handle" role="slider" tabindex="0" aria-label="对比分界线" aria-valuenow="50" hidden>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 8-4 4 4 4m6-8 4 4-4 4"/></svg>
                </div>
                <span role="status">接入图像后运行</span>
            </div>
        </section>`;
    const get = selector => root.querySelector(selector);
    const header = get("header"), view = get(".view"), handle = get(".handle"), status = get("[role=status]");
    let position = 50;
    function move(percent) {
        position = Math.min(100, Math.max(0, percent));
        view.style.setProperty("--split", position + "%");
        handle.setAttribute("aria-valuenow", Math.round(position));
    }
    function follow(event) {
        if (handle.hidden || event.buttons & 4) return;
        const rect = view.getBoundingClientRect();
        if (rect.width) move(100 * (event.clientX - rect.left) / rect.width);
    }
    view.onpointermove = follow;
    view.onpointerdown = event => {
        if (event.button !== 0 || handle.hidden) return;
        view.setPointerCapture(event.pointerId);
        follow(event);
        event.stopPropagation();
    };
    // Nodes 2.0 already forwards wheel input to the canvas during capture.
    if (!app.extensionManager.setting.get("Comfy.VueNodes.Enabled")) {
        host.addEventListener("wheel", event => {
            event.preventDefault();
            event.stopPropagation();
            app.canvas.canvas.dispatchEvent(new WheelEvent("wheel", event));
        }, { passive: false });
        host.addEventListener("pointerdown", event => {
            if (event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            app.canvas.canvas.dispatchEvent(new PointerEvent("pointerdown", event));
        }, true);
    }
    handle.onkeydown = event => {
        const targets = { ArrowLeft: position - 1, ArrowRight: position + 1, Home: 0, End: 100 };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(targets[event.key]);
    };

    function reflect() {
        const ready = sides.filter(side => !side.image.hidden);
        header.hidden = sides.every(side => side.urls.length < 2);
        handle.hidden = ready.length !== 2;
        view.classList.toggle("paired", !handle.hidden);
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
    const widget = node.addDOMWidget("compare", "funcode_image_compare", host, {
        serialize: false, hideOnZoom: false, margin: 0,
        getMinHeight: () => 150,
        onDraw(w) {
            // Leave the bottom-right resize handle to the Classic canvas.
            w.width = Math.max(1, node.size[0] - 16);
            if (!host.style.width) host.style.width = "calc(100% + 16px)";
        },
    });
    widget.serialize = false;
    widget.computeLayoutSize = () => ({ minWidth: 280, minHeight: 150 });
    node.setSize([400, 350]);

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
        visibility.disconnect();
        clearTimeout(timer);
        for (const { image } of sides) {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
        }
        return removed?.apply(this, arguments);
    };
}

app.registerExtension({
    name: "FunCode.ImageCompareFunCodeNode",
    nodeCreated(node) {
        if (node.comfyClass === "ImageCompareFunCodeNode") createComparison(node);
    },
});
