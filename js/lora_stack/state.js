export function parseConfig(value) {
    const data = typeof value === "string" ? JSON.parse(value || "{}") : value || {};
    const rows = (data.rows ?? []).map(row => ({
        path: row.path.replaceAll("\\", "/"),
        weight: Number(row.weight ?? 1),
        enabled: row.enabled !== false,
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

export function choose(state, path, replace = null) {
    if (state.rows.some(row => row.path === path)) return false;
    if (replace) {
        const row = state.rows.find(row => row.path === replace);
        if (!row) return false;
        if (state.solo === replace) state.solo = path;
        row.path = path;
    } else {
        state.rows.push({ path, enabled: true, weight: 1 });
    }
    return true;
}

export function moveRow(rows, from, to) {
    if (from === to || from < 0 || from >= rows.length || to < 0 || to >= rows.length) return false;
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    return true;
}

export function adjust(value, direction, event) {
    const step = event.type === "wheel" ? 0.05
        : event.ctrlKey || event.metaKey ? 0.01 : event.shiftKey ? 0.1 : 0.5;
    return Math.min(100, Math.max(-100, Number((value + step * direction).toFixed(10))));
}
