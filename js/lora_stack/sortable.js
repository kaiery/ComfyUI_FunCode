// Work in client coordinates so insertions track the pointer at any canvas zoom.
export function attachSort(list, onMove, hidePreview) {
    let drag;
    const index = element => [...list.children].indexOf(element);
    function target() {
        if (!drag) return;
        const rows = [...list.children];
        const slot = rows.findIndex(row => {
            const box = row.getBoundingClientRect();
            return drag.y < box.top + box.height / 2;
        });
        const before = slot < 0 ? rows.length : slot;
        drag.to = before > drag.from ? before - 1 : before;
        list.querySelector(".before,.after")?.classList.remove("before", "after");
        if (drag.to !== drag.from) {
            rows[drag.to].classList.add(drag.to < drag.from ? "before" : "after");
        }
    }
    function scroll() {
        if (!drag) return;
        const box = list.parentElement.getBoundingClientRect();
        const step = drag.y < box.top + 20 ? -8 : drag.y > box.bottom - 20 ? 8 : 0;
        if (step) {
            list.parentElement.scrollTop += step;
            target();
        }
        drag.frame = requestAnimationFrame(scroll);
    }
    function finish(event, apply) {
        if (!drag || (event && event.pointerId !== drag.pointer)) return;
        const { from, to, row, frame } = drag;
        drag = null;
        cancelAnimationFrame(frame);
        row.classList.remove("dragging");
        list.querySelector(".before,.after")?.classList.remove("before", "after");
        if (apply && from !== to) onMove(from, to);
    }
    list.addEventListener("pointerdown", event => {
        const handle = event.target.closest("[data-action=drag]");
        if (!handle || drag || event.button !== 0) return;
        event.preventDefault();
        hidePreview();
        list.setPointerCapture(event.pointerId);
        const row = handle.closest(".row");
        const from = index(row);
        drag = { row, from, to: from, pointer: event.pointerId, y: event.clientY };
        row.classList.add("dragging");
        scroll();
    });
    list.addEventListener("pointermove", event => {
        if (drag?.pointer === event.pointerId) {
            drag.y = event.clientY;
            target();
        }
    });
    list.addEventListener("pointerup", event => finish(event, true));
    list.addEventListener("lostpointercapture", event => finish(event, false));
    list.addEventListener("pointercancel", event => finish(event, false));
    list.addEventListener("keydown", event => {
        if (!event.target.closest("[data-action=drag]") || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const from = index(event.target.closest(".row"));
        onMove(from, from + (event.key === "ArrowUp" ? -1 : 1));
        event.target.focus();
    });
    return () => finish(null, false);
}
