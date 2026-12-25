import { button } from "./media.js";

// Each secondary dialog owns its requests, focus and media lifetime. It can
// also be opened directly from a stack without mounting the full gallery.
export function modal(type, title, content, footer, onClose) {
    const host = document.createElement("div");
    host.className = "funcode-model-modal";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
        <link rel="stylesheet" href="${new URL("./modal.css", import.meta.url).href}">
        <dialog class="${type}" aria-labelledby="heading">
            <header><h2 id="heading">${title}</h2>${button("close", "close", "关闭")}</header>
            <div class="body" hidden>${content}</div>
            <div class="message" role="status">正在读取…</div>
            <footer hidden>${footer}</footer>
        </dialog>`;
    const get = selector => root.querySelector(selector);
    const dialog = get("dialog"), message = get(".message"), body = get(".body");
    const controller = new AbortController();
    const { signal } = controller;
    let busy = false;
    function close() {
        if (signal.aborted) return;
        controller.abort();
        dialog.close();
        host.remove();
        onClose?.();
    }
    function cancel() {
        if (!busy) close();
    }
    function status(text = "", error = false, retry) {
        message.classList.toggle("error", error);
        message.hidden = !text;
        message.textContent = text;
        if (retry) {
            const button = document.createElement("button");
            button.textContent = "重新读取";
            button.onclick = retry;
            message.append(button);
        }
    }
    async function load(read) {
        status("正在读取…");
        body.hidden = get("footer").hidden = true;
        try {
            await read();
            if (signal.aborted) return;
            status();
            body.hidden = get("footer").hidden = false;
        } catch (error) {
            if (!signal.aborted) status(error.message, true, () => load(read));
        }
    }
    async function save(write, reload) {
        if (busy || signal.aborted) return;
        busy = true;
        dialog.setAttribute("aria-busy", "true");
        status();
        try {
            await write();
        } catch (error) {
            if (!signal.aborted) status(error.message, true, error.status === 409 && reload);
        } finally {
            dialog.removeAttribute("aria-busy");
            busy = false;
        }
    }
    get("[data-action=close]").onclick = cancel;
    const dismiss = get("[data-action=cancel]");
    if (dismiss) dismiss.onclick = cancel;
    dialog.oncancel = event => { event.preventDefault(); cancel(); };
    dialog.addEventListener("focusout", event => {
        // A mouse click can leave activeElement empty until the next control gets focus.
        if (event.relatedTarget) return;
        // Keep Escape in the dialog when a focused control is hidden or removed.
        queueMicrotask(() => {
            if (!signal.aborted && dialog.matches(":modal") && !root.activeElement) {
                dialog.focus({ preventScroll: true });
            }
        });
    });
    dialog.addEventListener("keydown", event => {
        if (busy && event.key !== "Tab") event.preventDefault();
        event.stopPropagation();
    });
    dialog.addEventListener("wheel", event => event.stopPropagation());
    document.body.append(host);
    dialog.showModal();
    return { get, dialog, signal, close, load, save, status };
}
