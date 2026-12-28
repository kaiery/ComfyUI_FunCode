export function parseConfig(value) {
    const data = typeof value === "string" ? JSON.parse(value || "{}") : value || {};
    const rows = (data.rows ?? []).map(row => ({
        path: row.path.replaceAll("\\", "/"),
        weight: Number(row.weight ?? 1),
        enabled: row.enabled !== false,
        // Keep malformed input available for explicit repair in the editor.
        ...(Object.hasOwn(row, "curve") ? { curve: structuredClone(row.curve) } : {}),
    }));
    return { rows, solo: data.solo?.replaceAll("\\", "/") ?? null };
}

export function enabled(state, row) {
    return state.solo ? state.solo === row.path : row.enabled;
}

export function toggle(state, row, solo) {
    if (solo) {
        state.solo = state.solo === row.path ? null : row.path;
    } else {
        row.enabled = !enabled(state, row);
        state.solo = null;
    }
}

export function choose(state, path, replace = null, weight = 1) {
    if (state.rows.some(row => row.path === path)) return false;
    if (replace) {
        const row = state.rows.find(row => row.path === replace);
        if (!row) return false;
        if (state.solo === replace) state.solo = path;
        row.path = path;
    } else {
        state.rows.push({ path, enabled: true, weight });
    }
    return true;
}

export function moveRow(rows, from, to) {
    if (from === to || from < 0 || from >= rows.length || to < 0 || to >= rows.length) return false;
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    return true;
}

export function adjust(value, direction, event, settings = {}) {
    const step = event.type === "wheel" ? settings.wheelStep ?? 0.05
        : event.ctrlKey || event.metaKey ? settings.ctrlStep ?? 0.01
        : event.shiftKey ? settings.shiftStep ?? 0.1 : settings.step ?? 0.5;
    return Math.min(100, Math.max(-100, Number((value + step * direction).toFixed(10))));
}

export function withPreset(state, rows, append, caseInsensitive) {
    const key = path => caseInsensitive ? path.toLowerCase() : path;
    const next = parseConfig(append ? state : {});
    const seen = new Set(next.rows.map(row => key(row.path)));
    for (const row of parseConfig({ rows }).rows) {
        if (seen.has(key(row.path))) continue;
        seen.add(key(row.path));
        next.rows.push(row);
    }
    return next;
}
