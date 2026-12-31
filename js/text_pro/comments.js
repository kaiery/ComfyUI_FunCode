const MARK = "// ";

// Offsets are UTF-16 positions in a textarea, whose line endings are always LF.
export function commentEdit(value, start, end) {
    const from = start ? value.lastIndexOf("\n", start - 1) + 1 : 0;
    const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
    const newline = value.indexOf("\n", last);
    const to = newline < 0 ? value.length : newline;
    const lines = value.slice(from, to).split("\n");
    const nonempty = lines.filter(line => line.trim());
    const remove = nonempty.length > 0 && nonempty.every(line => line.trimStart().startsWith(MARK));
    let offset = from, anchor = start, focus = end;
    const replacement = lines.map(line => {
        const indent = line.length - line.trimStart().length;
        const at = offset + indent;
        offset += line.length + 1;
        if (indent === line.length && nonempty.length) return line;
        const shift = pos => pos < at ? 0 : remove ? -Math.min(MARK.length, pos - at) : MARK.length;
        anchor += shift(start);
        focus += shift(end);
        return line.slice(0, indent) + (remove ? line.slice(indent + MARK.length) : MARK + line.slice(indent));
    }).join("\n");
    return { from, to, replacement, start: anchor, end: focus };
}

export function commentShortcut(area, event) {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
        !(event.key === "/" || event.code === "Slash" || event.code === "NumpadDivide") ||
        event.defaultPrevented || event.isComposing || area.readOnly || area.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = area;
    const edit = commentEdit(area.value, selectionStart, selectionEnd);
    area.setSelectionRange(edit.from, edit.to);
    // Let the native editor record one undo step, including a multi-line change.
    if (!document.execCommand?.("insertText", false, edit.replacement)) {
        area.setRangeText(edit.replacement, edit.from, edit.to);
        area.dispatchEvent(new Event("input", { bubbles: true }));
    }
    area.setSelectionRange(edit.start, edit.end, selectionDirection);
    area.scrollTop = scrollTop;
    area.scrollLeft = scrollLeft;
}
