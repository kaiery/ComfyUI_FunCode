// Keep original strings (including their line endings) in the result. Empty
// strings on one side are alignment gaps, never padding added to the text.
const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function tokens(text) {
    // The common Chinese / ASCII path avoids segmenter overhead on long prompts.
    if (!segmenter || !/[\p{M}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d]/u.test(text)) {
        return text.match(/\r\n|[a-zA-Z]+|\d+|[^]/gu) ?? [];
    }
    const result = [];
    for (const { segment } of segmenter.segment(text)) {
        const last = result.at(-1);
        if (last && ((/^[a-zA-Z]$/.test(segment) && /^[a-zA-Z]/.test(last)) ||
                     (/^\d$/.test(segment) && /^\d/.test(last)))) {
            result[result.length - 1] += segment;
        } else {
            result.push(segment);
        }
    }
    return result;
}

// Myers' shortest edit path. At depth d, index j denotes j insertions
// and d-j deletions. Backtrack only the equal runs, not individual edits.
function middleMatches(a, b, start, endA, endB, budget) {
    const trace = [];
    const n = endA - start, m = endB - start;
    if (!n || !m) return [];
    // Bound both the trace and total work across all lines. Unresolved
    // spans remain a single replacement, with common ends still intact.
    for (let d = 0; d <= 900; d++) {
        if ((budget.left -= d + 1) < 0) break;
        const prev = trace[d - 1];
        const row = new Int32Array(d + 1);
        trace.push(row);
        for (let j = 0; j <= d; j++) {
            const deletion = j < d && (!j || prev[j] >= prev[j - 1]);
            let x = d === 0 ? 0 : deletion ? prev[j] + 1 : prev[j - 1];
            let y = x - d + 2 * j;
            while (x < n && y < m && a[start + x] === b[start + y]) {
                x++;
                y++;
                if (--budget.left < 0) return [];
            }
            row[j] = x;
            if (x !== n || y !== m) continue;
            const runs = [];
            for (let k = d; k > 0; k--) {
                const before = trace[k - 1];
                const del = j < k && (!j || before[j] >= before[j - 1]);
                if (!del) j--;
                const size = x - before[j] - Number(del);
                if (size) runs.push([start + x - size, start + y - size, size]);
                x = before[j];
                y = x - (k - 1) + 2 * j;
            }
            return runs.reverse();
        }
    }
    return [];
}

function compareRuns(a, b, budget, same, different) {
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start] === b[start]) start++;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    if (start) same(a.slice(0, start).join(""));
    let i = start, j = start;
    for (const [x, y, size] of middleMatches(a, b, start, endA, endB, budget)) {
        different(a.slice(i, x), b.slice(j, y));
        same(a.slice(x, x + size).join(""));
        i = x + size;
        j = y + size;
    }
    if (i !== endA || j !== endB) different(a.slice(i, endA), b.slice(j, endB));
    if (endA < a.length) same(a.slice(endA).join(""));
}

// When insertions and edits touch, prefer pairing similar lines over
// blindly comparing the first edited line against the inserted paragraph.
function pairLines(a, b, emit) {
    const n = a.length, m = b.length;
    if (!n || !m || n * m > 4096 || n === m) {
        const paired = Math.min(n, m);
        for (let i = 0; i < paired; i++) emit(a[i], b[i]);
        if (n !== m) emit(a.slice(paired).join(""), b.slice(paired).join(""));
        return;
    }
    const sample = line => new Set(tokens(line.slice(0, 160).trim()));
    const left = a.map(sample), right = b.map(sample);
    const scores = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            let shared = 0;
            for (const t of left[i]) if (right[j].has(t)) shared++;
            const similarity = 2 * shared / (left[i].size + right[j].size || 1);
            scores[i][j] = Math.max(scores[i + 1][j], scores[i][j + 1], scores[i + 1][j + 1] + 0.1 + similarity);
        }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (scores[i][j] === scores[i + 1][j]) emit(a[i++], "");
        else if (scores[i][j] === scores[i][j + 1]) emit("", b[j++]);
        else emit(a[i++], b[j++]);
    }
    if (i < n || j < m) emit(a.slice(i).join(""), b.slice(j).join(""));
}

function length(text) {
    // Count code points, treating CRLF as one logical line ending.
    let count = 0, last = "";
    for (const c of text) {
        if (c !== "\n" || last !== "\r") count++;
        last = c;
    }
    return count;
}

export function compareText(a, b) {
    const rows = [];
    const result = { rows, counts: [length(a), length(b)], removed: 0, added: 0, changes: 0 };
    const budget = { left: 1500000 };
    let editing = false;
    function equal(text) {
        editing = false;
        return { a: text, b: text };
    }
    function edit(left, right) {
        if (!editing) result.changes++;
        editing = true;
        result.removed += length(left);
        result.added += length(right);
        return { a: left, b: right, change: result.changes };
    }
    function inline(row, left, right) {
        if (!left && !right) return;
        if (!left || !right) row.push(edit(left, right));
        else compareRuns(tokens(left), tokens(right), budget,
            text => row.push(equal(text)), (x, y) => row.push(edit(x.join(""), y.join(""))));
    }
    function line(left, right) {
        const row = [];
        inline(row, left, right);
        rows.push(row);
    }
    function block(x, y) {
        if (!x.length || !y.length || x.length + y.length === 2) return pairLines(x, y, line);
        const left = x.join(""), right = y.join("");
        if (left.replace(/[\r\n]/g, "") !== right.replace(/[\r\n]/g, "")) return pairLines(x, y, line);

        // Only line breaks changed. Anchor on the shared characters, so even
        // a short word split across two lines never counts as a replacement.
        const row = [];
        let i = 0, j = 0;
        while (i < left.length || j < right.length) {
            const start = i;
            while (i < left.length && left[i] === right[j] && left[i] !== "\n" && left[i] !== "\r") {
                i++;
                j++;
            }
            if (i > start) row.push(equal(left.slice(start, i)));
            const p = i, q = j;
            while (left[i] === "\n" || left[i] === "\r") i++;
            while (right[j] === "\n" || right[j] === "\r") j++;
            inline(row, left.slice(p, i), right.slice(q, j));
        }
        rows.push(row);
    }
    const lines = text => text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
    if (a === b) rows.push([equal(a)]);
    else compareRuns(lines(a), lines(b), budget, text => rows.push([equal(text)]), block);
    return result;
}
