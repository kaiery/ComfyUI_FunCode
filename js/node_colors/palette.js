// All persisted choices are base colours. Only ordinary LiteGraph colours go
// into a workflow, so the workflow can also be opened without this extension.
export function normalizeHex(value) {
    if (typeof value !== "string") return null;
    const hex = value.trim().replace(/^#/, "").toUpperCase();
    if (/^[0-9A-F]{3}$/.test(hex)) return "#" + [...hex].map(c => c + c).join("");
    return /^[0-9A-F]{6}$/.test(hex) ? "#" + hex : null;
}

export function rgbHex(channels) {
    if (channels.length !== 3 || !channels.every(v => /^\d{1,3}$/.test(v) && Number(v) <= 255)) return null;
    return "#" + channels.map(v => Number(v).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export const rgbValues = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

function hsl(hex) {
    const [r, g, b] = rgbValues(hex).map(x => x / 255);
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    const d = hi - lo;
    const l = (hi + lo) / 2;
    if (!d) return [0, 0, l];
    const h = hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d;
    return [(h * 60 + 360) % 360, d / (1 - Math.abs(2 * l - 1)), l];
}

function channels(h, s, l) {
    const a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map(offset => {
        const k = (offset + h / 30) % 12;
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    });
}

const fromHsl = (h, s, l) => rgbHex(channels(h, s, l).map(v => Math.round(255 * v)));

// Comfy adds 0.5 to HSL lightness on a light canvas. Keep the stored pair
// in the dark half. Scale by perceived brightness so a saturated yellow or
// green doesn't wash out grey labels. Below L=0.5 RGB scales linearly with L.
export function colorOption(hex) {
    const [h, s, l] = hsl(hex);
    const [r, g, b] = channels(h, s * 0.76, 0.5);
    const brightness = Math.sqrt(0.2126 * r * r + 0.7152 * g * g + 0.0722 * b * b);
    const body = Math.max(0.09, Math.min(0.36, 0.5 * (0.09 + 0.16 * l) / brightness));
    return {
        color: fromHsl(h, s * 0.86, body * 0.78),
        bgcolor: fromHsl(h, s * 0.76, body),
        groupcolor: fromHsl(h, s * 0.88, 0.26 + l * 0.34),
    };
}

// Morandi shades, light to dark. Each column keeps its own undertone as it
// deepens: rose, clay, wheat, sage, eucalyptus, blue, lilac, mauve, taupe, grey.
const morandi = [
    "#E5D9D8", "#E7DBD2", "#E5DFCD", "#D7DBCE", "#D1DED8", "#D1DAE0", "#DAD6E0", "#E0D5DC", "#DEDAD3", "#D9DCDE",
    "#D2B9B6", "#D4BFAF", "#D4C9AB", "#B7C4AB", "#A9C6BD", "#B0C1CF", "#BDB4CA", "#CAAFBD", "#CBC0B4", "#BCC2C7",
    "#BD8F90", "#C29A84", "#C1AB81", "#A0AB87", "#7EA99F", "#8A9FB7", "#A095B7", "#B3899C", "#AE9989", "#939CA9",
    "#966972", "#A26F5D", "#A18559", "#6E825E", "#5C8480", "#647696", "#716B8E", "#896780", "#806B60", "#68757D",
];

function shades(saturation, levels, slate) {
    const columns = [2, 27, 46, 112, 170, 209, 259, 328, 22, 216];
    return levels.flatMap(light => columns.map((hue, col) => {
        const s = col === 9 ? slate : col === 8 ? saturation * 0.47 : saturation;
        return fromHsl(hue, s, light);
    }));
}

export const palettes = [
    { name: "柔和", colors: morandi },
    { name: "标准", colors: shades(0.60, [0.73, 0.62, 0.51, 0.40], 0) },
    { name: "鲜艳", colors: shades(0.90, [0.72, 0.61, 0.50, 0.41], 0.26) },
    { name: "深色", colors: shades(0.50, [0.46, 0.37, 0.28, 0.19], 0.08) },
];

const storageKey = "FunCode.NodeColors.v1";
export function readColors() {
    let data;
    try { data = JSON.parse(localStorage.getItem(storageKey)); } catch { /* Private browsing. */ }
    const recent = Array.isArray(data?.recent) ? data.recent : [];
    const favorites = new Map();
    if (Array.isArray(data?.favorites)) {
        for (const entry of data.favorites) {
            const hex = normalizeHex(entry?.hex);
            if (hex) favorites.set(hex, typeof entry.name === "string" ? entry.name.slice(0, 32) : "");
        }
    }
    return {
        page: Number.isInteger(data?.page) && palettes[data.page] ? data.page : 0,
        recent: [...new Set(recent.map(normalizeHex).filter(Boolean))].slice(0, 10),
        favorites,
    };
}

export function saveColors(state) {
    const favorites = Array.from(state.favorites, ([hex, name]) => ({ hex, name }));
    try {
        localStorage.setItem(storageKey, JSON.stringify({ page: state.page, recent: state.recent, favorites }));
        return true;
    } catch {
        return false;
    }
}

export function rememberColor(state, hex) {
    state.recent = [hex, ...state.recent.filter(item => item !== hex)].slice(0, 10);
}
