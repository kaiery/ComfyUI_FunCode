import { app } from "../../../scripts/app.js";
import { difference, magnify } from "./inspection.js";

const clamp = (n, min = 0, max = 1) => Math.min(max, Math.max(min, n));
const backgrounds = [
    ["默认", ""],
    ["棋盘格", "repeating-conic-gradient(#999 0 25%, #ddd 0 50%) 0 0 / 20px 20px"],
    ["黑色", "#000"], ["白色", "#fff"], ["灰色", "#808080"], ["自定义", null],
];

export function setupViewer(host, get, change) {
    const section = get("section"), view = get(".view"), handle = get(".handle");
    const a = get(".a"), b = get(".b"), layers = [get(".first"), get(".second")];
    const options = get("#options"), menu = get(".tools select"), hint = get(".hint");
    const diff = get(".diff"), canvas = get(".difference"), lens = get(".lens"), loupe = get(".loupe");
    const color = get("[type=color]"), pin = get("[type=checkbox]");
    const buttons = (selector, fn) => host.shadowRoot.querySelectorAll(selector).forEach(fn);
    let paired = false, vertical = false, position = .5, cross = .5, solo = "";
    let zoom = 1, dx = 0, dy = 0, pan, background = 0, idleTimer, noticeTimer;
    let layout = menu.value;

    function wake() {
        section.classList.remove("idle");
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => section.classList.add("idle"), 1100);
    }
    function notify(message) {
        clearTimeout(noticeTimer);
        hint.textContent = message;
        hint.hidden = !message;
        if (message) noticeTimer = setTimeout(() => notify(""), 2400);
    }
    function move(p, c = cross) {
        position = clamp(p);
        cross = clamp(c);
        view.style.setProperty("--split", position * 100 + "%");
        view.style.setProperty("--cross", cross * 100 + "%");
        handle.setAttribute("aria-valuenow", Math.round(position * 100));
        wake();
    }
    function show() {
        const comparing = paired && !solo && canvas.hidden;
        handle.hidden = !comparing;
        view.classList.toggle("paired", comparing);
        view.classList.toggle("vertical", vertical);
        handle.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
        layers[0].hidden = solo ? solo === "b" : !canvas.hidden;
        layers[1].hidden = solo ? solo === "a" : !canvas.hidden;
        canvas.style.visibility = solo ? "hidden" : "";
        hideLens();
        wake();
    }
    function inspect() {
        canvas.hidden = true;
        if (canvas.width) canvas.width = canvas.height = 0;
        notify("");
        if (paired && diff.value) {
            try {
                difference(canvas, a, b, diff.value);
                canvas.hidden = false;
                notify("预览差异 · " + diff.selectedOptions[0].text);
            } catch (error) {
                canvas.width = canvas.height = 0;
                diff.value = "";
                notify(error.message);
            }
        }
        get(".more").setAttribute("aria-pressed", !!(diff.value || lens.value));
        show();
    }
    diff.onchange = () => { lens.value = ""; inspect(); };
    lens.onchange = () => { diff.value = ""; inspect(); };
    function hideLens() {
        view.classList.remove("magnifying");
        loupe.hidden = true;
    }
    function transform() {
        dx = clamp(dx, 1 - zoom, 0);
        dy = clamp(dy, 1 - zoom, 0);
        view.style.setProperty("--transform", `translate(${dx * 100}%, ${dy * 100}%) scale(${zoom})`);
        hideLens();
    }
    // All interaction coordinates are normalized to the visible viewport. Only
    // an explicit lock maps the divider back into the unscaled image.
    function lock() {
        options.hidePopover();
        if (handle.hidden) return notify("请先在分割模式下查看两张图片");
        if (a.naturalWidth * b.naturalHeight !== b.naturalWidth * a.naturalHeight)
            return notify("锁定分割需要两图宽高比相同，请先对齐图片");
        const { width, height } = view.getBoundingClientRect();
        const fit = Math.min(width / a.naturalWidth, height / a.naturalHeight);
        const span = fit * (vertical ? a.naturalHeight / height : a.naturalWidth / width);
        const fraction = ((position - (vertical ? dy : dx)) / zoom - .5) / span + .5;
        const parts = Math.round(clamp(fraction) * 10000);
        change("分割 " + (vertical ? "上下 " : "左右 ") + parts);
        notify(menu.title);
    }
    get(".lock").onclick = lock;
    menu.onchange = () => {
        if (menu.value !== "lock") return change(menu.value);
        menu.value = layout.startsWith("分割") ? "lock" : layout;
        lock();
    };
    function setLayout(value) {
        const match = /^分割 (左右|上下) (\d{1,5})$/.exec(value);
        const last = menu.lastElementChild;
        if (match && +match[2] <= 10000) {
            layout = value;
            menu.value = "lock";
            last.textContent = match[1] + " " + match[2] / 100 + "%";
            menu.title = "已锁定 " + last.textContent + " · 在预览区按 L 重新锁定";
        } else {
            last.textContent = "锁定当前分割";
            menu.title = "IMAGE 输出布局，预览顺序保持不变";
            menu.value = value;
            if (!menu.value || menu.value === "lock") menu.selectedIndex = 0;
            layout = menu.value;
        }
    }

    function follow(event) {
        if (event.buttons & 4) return;
        const rect = view.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
        if (pan) {
            dx = x - pan.x;
            dy = y - pan.y;
            transform();
        } else if (!handle.hidden && !event.altKey) {
            if (vertical) move(y, x);
            else move(x, y);
            if (lens.value) {
                magnify(loupe, a, b, { x, y, zoom, dx, dy, vertical, factor: +lens.value });
                loupe.hidden = false;
                view.classList.add("magnifying");
            }
        }
    }
    section.onpointermove = event => {
        if (host.matches(":fullscreen") && (handle.hidden || !view.contains(event.target))) wake();
    };
    view.onpointermove = follow;
    view.onpointerleave = hideLens;
    view.onpointerdown = event => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        view.focus({ preventScroll: true });
        view.setPointerCapture(event.pointerId);
        if (event.altKey) {
            const rect = view.getBoundingClientRect();
            pan = { x: (event.clientX - rect.left) / rect.width - dx, y: (event.clientY - rect.top) / rect.height - dy };
        } else follow(event);
    };
    view.onlostpointercapture = () => { pan = null; };
    view.ondblclick = event => {
        event.stopPropagation();
        zoom = 1;
        dx = dy = 0;
        transform();
    };
    host.addEventListener("wheel", event => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.altKey || !event.composedPath().includes(view)) {
            if (!host.matches(":fullscreen")) app.canvas.canvas.dispatchEvent(new WheelEvent("wheel", event));
            return;
        }
        const rect = view.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
        const next = clamp(zoom * 1.25 ** -Math.sign(event.deltaY), 1, 32);
        dx = x - (x - dx) * next / zoom;
        dy = y - (y - dy) * next / zoom;
        zoom = next;
        transform();
        wake();
    }, { passive: false });
    host.addEventListener("pointerdown", event => {
        if (event.button !== 1 || host.matches(":fullscreen")) return;
        event.preventDefault();
        event.stopPropagation();
        const canvas = app.canvas.canvas;
        if (!canvas.hasPointerCapture(event.pointerId)) canvas.dispatchEvent(new PointerEvent("pointerdown", event));
    }, true);
    for (const event of ["pointerdown", "mousedown", "click", "dblclick"]) {
        section.addEventListener(event, e => e.stopPropagation());
    }

    function release() {
        if (solo) { solo = ""; show(); }
    }
    view.onkeydown = event => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing || !paired) return;
        const key = event.key.toLowerCase();
        const targets = { home: 0, end: 1, [vertical ? "arrowup" : "arrowleft"]: position - .01,
            [vertical ? "arrowdown" : "arrowright"]: position + .01 };
        if (key === "a" || key === "b") {
            if (!event.repeat) {
                // Keep keyup targeted at the view while its slider is hidden.
                view.focus({ preventScroll: true });
                solo = key;
                show();
            }
        } else if (key === "l") {
            if (!event.repeat) lock();
        } else if (!handle.hidden && Object.hasOwn(targets, key)) move(targets[key]);
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
    view.onkeyup = event => { if (event.key.toLowerCase() === solo) release(); };
    view.onfocusout = release;
    window.addEventListener("blur", release);
    buttons(".axis", button => button.onclick = () => {
        vertical = !vertical;
        buttons(".axis svg", icon => icon.style.transform = vertical ? "rotate(90deg)" : "");
        diff.value = "";
        inspect();
        options.hidePopover();
    });
    function setBackground(index) {
        background = index;
        const [name, value] = backgrounds[index];
        view.style.setProperty("--check", value ?? color.value);
        buttons(".background", button => button.title = "检查背景 · " + name);
    }
    setBackground(0);
    buttons(".background", button => button.onclick = () => setBackground((background + 1) % backgrounds.length));
    color.oninput = () => setBackground(backgrounds.length - 1);
    pin.onchange = () => get(".badge").classList.toggle("pinned", pin.checked);
    buttons(".fullscreen", button => button.onclick = async () => {
        options.hidePopover();
        try {
            if (host.matches(":fullscreen")) await document.exitFullscreen();
            else await host.requestFullscreen();
        } catch {
            notify("浏览器未允许全屏，请检查网站权限");
        }
    });
    host.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        if (options.matches(":popover-open")) options.hidePopover();
        else if (host.matches(":fullscreen")) document.exitFullscreen().catch(() => {});
        else return;
        event.stopPropagation();
        event.preventDefault();
    }, true);
    host.onfullscreenchange = () => {
        release();
        wake();
        const fullscreen = host.matches(":fullscreen");
        get(".quick.fullscreen").title = fullscreen ? "退出全屏 (Esc)" : "全屏对比";
        view.focus({ preventScroll: true });
    };
    options.ontoggle = () => {
        if (!options.matches(":popover-open")) return;
        const rect = get(".more").getBoundingClientRect();
        options.style.left = clamp(rect.right - options.offsetWidth, 4, innerWidth - options.offsetWidth - 4) + "px";
        options.style.top = clamp(rect.bottom + 4, 4, innerHeight - options.offsetHeight - 4) + "px";
    };
    return {
        get layout() { return layout; },
        set layout(value) { setLayout(value); },
        refresh(ready) {
            paired = ready;
            solo = "";
            inspect();
        },
        dispose() {
            window.removeEventListener("blur", release);
            clearTimeout(idleTimer);
            clearTimeout(noticeTimer);
            canvas.width = loupe.width = 0;
        },
    };
}
