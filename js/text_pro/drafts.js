const TITLE = /^[^\S\r\n]*\/\/ @title[ \t　]+([^\r\n]+)/m;
const validId = id => Number.isSafeInteger(id) && id > 0 && id < Number.MAX_SAFE_INTEGER;

export function draftName(draft) {
    return draft.name || TITLE.exec(draft.text)?.[1].trim() || "草稿 " + draft.id;
}

function copyName(source, drafts) {
    const base = draftName(source).replace(/ - 副本(?: \d+)?$/, "") + " - 副本";
    const names = new Set(drafts.map(draftName));
    if (!names.has(base)) return base;
    let n = 2;
    while (names.has(base + " " + n)) n++;
    return base + " " + n;
}

export class DraftBook {
    constructor(value = "", saved) {
        this.drafts = [];
        this.closed = [];
        this.next = 1;
        if (saved?.version === 1 && Array.isArray(saved.drafts)) {
            const ids = new Set();
            for (const item of saved.drafts) {
                if (!validId(item?.id) || ids.has(item.id)) continue;
                ids.add(item.id);
                this.drafts.push({
                    id: item.id,
                    text: typeof item.text === "string" ? item.text : "",
                    name: typeof item.name === "string" ? item.name.trim() : "",
                    pinned: item.pinned === true,
                });
                this.next = Math.max(this.next, item.id + 1);
            }
            if (validId(saved.next)) this.next = Math.max(saved.next, this.next);
            this.current = this.drafts.find(d => d.id === saved.current);
            this.previous = this.drafts.find(d => d.id === saved.previous && d !== this.current);
        }
        if (!this.current) this.add();
        this.current.text = value;
    }

    // The active text has a single source of truth in the native STRING widget.
    // Selection, scroll offsets and closed drafts stay local to the live editor.
    serialize() {
        return {
            version: 1, next: this.next, current: this.current.id, previous: this.previous?.id ?? null,
            drafts: this.drafts.map(d => ({
                id: d.id,
                ...(d.pinned && { pinned: true }),
                ...(d.name && { name: d.name }),
                ...(d !== this.current && { text: d.text }),
            })),
        };
    }

    select(draft) {
        if (!draft || draft === this.current) return;
        this.previous = this.current;
        this.current = draft;
    }

    add(source) {
        const draft = {
            id: this.next++, text: source?.text ?? "", pinned: false,
            name: source ? copyName(source, this.drafts) : "",
        };
        this.drafts.push(draft);
        this.select(draft);
    }

    close(draft) {
        const index = this.drafts.indexOf(draft);
        if (index < 0 || this.drafts.length === 1 || draft.pinned) return;
        this.closed.push({ draft, index });
        if (this.closed.length > 10) this.closed.shift();
        this.drafts.splice(index, 1);
        const neighbor = this.drafts[index] ?? this.drafts[index - 1];
        if (draft === this.current) this.current = this.previous ?? neighbor;
        if (this.previous === draft || this.previous === this.current) {
            this.previous = this.drafts.find(d => d !== this.current);
        }
    }

    restore() {
        const last = this.closed.pop();
        if (!last) return;
        this.drafts.splice(Math.max(last.index, this.pinnedCount()), 0, last.draft);
        this.select(last.draft);
    }

    pinnedCount() {
        return this.drafts.filter(d => d.pinned).length;
    }

    pin(draft) {
        this.drafts.splice(this.drafts.indexOf(draft), 1);
        draft.pinned = !draft.pinned;
        this.drafts.splice(this.pinnedCount(), 0, draft);
    }

    // "at" is a gap in the original list. Dragging cannot silently change pin state.
    move(draft, at) {
        const from = this.drafts.indexOf(draft);
        const boundary = this.pinnedCount();
        const gap = draft.pinned ? Math.min(at, boundary) : Math.max(at, boundary);
        this.drafts.splice(from, 1);
        this.drafts.splice(gap > from ? gap - 1 : gap, 0, draft);
    }
}
