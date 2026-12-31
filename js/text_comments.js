import { app } from "../../scripts/app.js";
import { commentShortcut } from "./text_pro/comments.js";
import { attachDrafts } from "./text_pro/index.js";

const TYPE = "TextCommentsFunCodeNode";
const PRO = "TextProFunCodeNode";
const style = document.createElement("link");
style.rel = "stylesheet";
style.href = new URL("./text_comments.css", import.meta.url).href;
document.head.append(style);

const COMMENT = "// "; // The literal space must match text_comments_node.py.

function attachEditor(node, widget, area) {
    // Use the original multiline field in both renderers. It still owns editing,
    // selection, undo, IME, widget state and workflow serialization.
    delete widget.options.vueNodeRenderer;
    area.classList.add("funcode-comment-input");
    const writable = () => node.graph && !app.canvas.read_only && !app.canvas.selectOnly &&
        !area.disabled && !area.readOnly;
    const onText = node.comfyClass === PRO ? attachDrafts(node, widget, area, writable) : undefined;
    const shortcut = event => { if (writable()) commentShortcut(area, event); };
    const ink = document.createElement("div");
    ink.className = "comfy-multiline-input funcode-comment-ink";
    ink.setAttribute("aria-hidden", "true");

    function scroll() {
        ink.scrollTop = area.scrollTop;
        ink.scrollLeft = area.scrollLeft;
    }

    let previous;
    function paint() {
        const value = area.value;
        if (value === previous) return;
        previous = value;
        onText?.();
        const fragment = document.createDocumentFragment();
        if (value.includes(COMMENT)) {
            for (const [index, line] of value.split("\n").entries()) {
                if (index) fragment.append("\n");
                const start = line.indexOf(COMMENT);
                if (start >= 0) {
                    fragment.append(line.slice(0, start));
                    const comment = document.createElement("span");
                    comment.textContent = line.slice(start);
                    fragment.append(comment);
                } else {
                    fragment.append(line);
                }
            }
            if (value.endsWith("\n")) fragment.append("\u200b");
        }
        if (fragment.childElementCount) ink.replaceChildren(fragment);
        else ink.replaceChildren();
        scroll();
    }

    // The canvas mounts and re-mounts the field in its own container. Match
    // the editable width inside the scrollbar, including fractional sizes.
    const observer = new ResizeObserver(([{ contentRect }]) => {
        if (!area.isConnected || !contentRect.width) {
            ink.remove();
            return;
        }
        if (area.nextSibling !== ink) area.after(ink);
        Object.assign(ink.style, {
            left: area.offsetLeft + "px",
            top: area.offsetTop + "px",
            width: contentRect.width + "px",
            height: contentRect.height + "px",
        });
        paint();
        scroll();
    });
    observer.observe(area);
    area.addEventListener("keydown", shortcut, true);
    area.addEventListener("input", paint);
    area.addEventListener("scroll", scroll);

    const setValue = widget.options.setValue;
    widget.options.setValue = function (value) {
        setValue.call(this, value);
        paint();
    };
    const remove = widget.onRemove;
    widget.onRemove = function () {
        observer.disconnect();
        ink.remove();
        area.removeEventListener("keydown", shortcut, true);
        area.removeEventListener("input", paint);
        area.removeEventListener("scroll", scroll);
        return remove?.apply(this, arguments);
    };
}

app.registerExtension({
    name: "FunCode." + TYPE,
    nodeCreated(node) {
        if (node.comfyClass !== TYPE && node.comfyClass !== PRO) return;
        const widget = node.widgets?.find(w => w.name === "value");
        const area = widget?.element ?? widget?.inputEl;
        if (area instanceof HTMLTextAreaElement && widget.options?.setValue) {
            attachEditor(node, widget, area);
        }
    },
});
