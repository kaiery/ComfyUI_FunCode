import { app } from "../../../scripts/app.js";
import { changeCanvas } from "../node_colors/selection.js";
import { DraftBook } from "./drafts.js";
import { createBar } from "./bar.js";

const KEY = "funcode_text_drafts";
const style = document.createElement("link");
style.rel = "stylesheet";
style.href = new URL("./style.css", import.meta.url).href;
document.head.append(style);

// Classic paints the node on canvas. Nodes 2.0 puts its title colour on
// the frame and passes the body colour down as --component-node-background.
function followNodeColors(node, widget, bar) {
    let frame;
    const draw = widget.options.onDraw;
    function set(name, value) {
        if (bar.style.getPropertyValue(name) !== value) bar.style.setProperty(name, value);
    }
    function sync() {
        set("--draft-title", frame ? frame.style.backgroundColor : node.renderingColor || node.color || "");
        set("--draft-panel", frame ? "" : node.renderingBgColor || node.bgcolor || "");
    }
    widget.options.onDraw = function (...args) {
        if (!frame && bar.isConnected) sync();
        return draw?.apply(this, args);
    };
    const observer = new MutationObserver(sync);
    return {
        mount() {
            const next = bar.closest('[data-part="node-frame"]');
            if (frame !== next) {
                observer.disconnect();
                frame = next;
                if (frame) observer.observe(frame, { attributes: true, attributeFilter: ["style"] });
            }
            sync();
        },
        detach() {
            observer.disconnect();
            frame = null;
        },
    };
}

export function attachDrafts(node, widget, area, writable) {
    let book = new DraftBook(area.value);
    const controls = createBar(run);
    const { bar } = controls;
    const colors = followNodeColors(node, widget, bar);

    function sync() {
        if (book.current.text === area.value) return;
        book.current.text = area.value;
        controls.label(book.current);
    }

    function showCurrent() {
        const { text, view } = book.current;
        widget.value = text;
        if (area.value !== text) {
            area.value = text;
            area.dispatchEvent(new Event("input", { bubbles: true }));
        }
        area.focus({ preventScroll: true });
        area.setSelectionRange(view?.start ?? 0, view?.end ?? 0, view?.direction ?? "none");
        area.scrollTop = view?.scroll ?? 0;
    }

    function run(action, draft, arg) {
        controls.close();
        if (!writable()) return;
        sync();
        if (action === "select" && draft === book.current) {
            area.focus({ preventScroll: true });
            return;
        }
        if (action === "close" && (draft.pinned || book.drafts.length === 1)) return;
        const before = book.current;
        before.view = {
            start: area.selectionStart, end: area.selectionEnd,
            direction: area.selectionDirection, scroll: area.scrollTop,
        };
        changeCanvas(app.canvas, () => {
            switch (action) {
                case "add": book.add(); break;
                case "copy": book.add(draft); break;
                case "select":
                case "switch": book.select(draft); break;
                case "name": draft.name = arg; break;
                case "pin": book.pin(draft); break;
                case "close": book.close(draft); break;
                case "restore": book.restore(); break;
                case "move": book.move(draft, arg); break;
            }
            // Replace the snapshot; no editing session shares mutable data with a
            // serialized workflow, a cloned node, or the undo history.
            node.properties[KEY] = book.serialize();
            if (book.current !== before) showCurrent();
            controls.render(book);
            node.graph.change();
        });
    }

    const configured = node.onConfigure;
    node.onConfigure = function (data) {
        const result = configured?.apply(this, arguments);
        controls.close();
        book = new DraftBook(area.value, data.properties?.[KEY]);
        controls.render(book);
        return result;
    };

    const observer = new ResizeObserver(() => {
        if (!area.isConnected || !area.offsetWidth) {
            colors.detach();
            controls.detach();
            return;
        }
        // Both renderers leave the port row above the textarea. Stay clear of
        // the output label and keep the native widget's width and height.
        if (bar.nextSibling !== area) area.before(bar);
        colors.mount();
        bar.style.left = area.offsetLeft + "px";
        bar.style.top = area.offsetTop - (area.offsetParent === area.parentElement ? 32 : 25) + "px";
        bar.style.width = Math.max(0, area.offsetWidth - 66) + "px";
        controls.layout();
    });
    controls.render(book);
    observer.observe(area);
    const remove = widget.onRemove;
    widget.onRemove = function () {
        observer.disconnect();
        colors.detach();
        controls.detach();
        return remove?.apply(this, arguments);
    };
    return sync;
}
