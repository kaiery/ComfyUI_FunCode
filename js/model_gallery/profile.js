import { copyText } from "./media.js";
import { originLabel } from "./settings.js";

function append(parent, tag, text, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
}

function link(parent, text, target) {
    try {
        const url = new URL(target);
        if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
            const a = append(parent, "a", text);
            a.href = url.href;
            a.target = "_blank";
            a.rel = "noreferrer noopener";
            return;
        }
    } catch { /* Keep the label as text. */ }
    parent.append(text);
}

const entities = new Map(Object.entries({
    gt: ">", lt: "<", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0",
    ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
    bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", times: "×", rarr: "→",
}));

// Decode once, on text tokens only. Encoded HTML never becomes markup.
function decode(text) {
    return text.replace(/&([a-z]+|#\d{1,10}|#x[\da-f]{1,8});/gi, (original, name) => {
        if (!name.startsWith("#")) return entities.get(name.toLowerCase()) ?? original;
        const point = Number(name.slice(1).replace(/^x/i, "0x"));
        return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
            ? String.fromCodePoint(point) : original;
    });
}

// No HTML parser, iframe, or external image requests. Preserve literal code.
function inline(parent, text) {
    const tokens = /\\([!-/:-@\x5b-\x60{-~])|!?\[([^\]]{1,500})\]\((https?:\/\/[^\s)]{1,2048})\)|\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|<span style="([^"]{1,100})">([^<]*)<\/span>|\*([^*]+)\*/gi;
    let start = 0;
    for (const m of text.matchAll(tokens)) {
        parent.append(decode(text.slice(start, m.index)));
        if (m[1]) parent.append(m[1]);
        else if (m[2]) link(parent, decode(m[2]), decode(m[3]));
        else if (m[4]) append(parent, "code", m[4]);
        else if (m[5]) append(parent, "strong", decode(m[5]));
        else if (m[6]) {
            const span = append(parent, "span", decode(m[7]));
            for (const rule of m[6].split(";")) {
                const color = rule.trim().match(/^(color|background-color)\s*:\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)$/i);
                if (color) span.style.setProperty(color[1], color[2]);
            }
        } else append(parent, "em", decode(m[8]));
        start = m.index + m[0].length;
    }
    parent.append(decode(text.slice(start)));
}

function markdown(parent, text, versionName) {
    const lines = text.split(/\r?\n/);
    let code, table, quote;
    if (lines.length > 3000 || text.length > 100000) {
        append(parent, "pre", decode(text));
        return;
    }
    let versionSection = false;
    for (const line of lines) {
        // The Helper can export each quoted paragraph as a separate line
        // with blank lines and a standalone &gt; between paragraphs.
        if (!code && !line.trim()) {
            table = null;
            continue;
        }
        const marker = !code && /^ {0,3}(?:>|&(?:gt|#0*62|#x0*3e);)(?:[ \t]+|&nbsp;|$)/i.exec(line);
        if (!marker) quote = null;
        if (line.startsWith("\x60\x60\x60")) {
            table = null;
            code = code ? null : append(parent, "pre");
        } else if (code) code.append(line + "\n");
        else if (line.startsWith("|") && line.endsWith("|")) {
            if (/^[| :\-]+$/.test(line)) continue;
            table ||= append(parent, "table");
            const row = append(table, "tr");
            for (const part of line.slice(1, -1).split("|").slice(0, 32)) inline(append(row, "td"), part.trim());
        } else {
            table = null;
            if (line.startsWith("# ")) continue;
            const heading = /^#{2,6} /.test(line);
            // The Helper repeats the version title above the author's own text.
            if (heading) {
                versionSection = line === "## 关于此版本";
                if (versionSection) continue;
            }
            if (versionSection && versionName && line.replace(/[\s.-]/g, "") === versionName.replace(/[\s.-]/g, "")) continue;
            if (versionSection) {
                append(parent, "h3", "关于此版本");
                versionSection = false;
            }
            const content = marker ? line.slice(marker[0].length) : line.replace(/^#{2,6} /, "");
            if (marker) {
                if (!content.trim()) continue;
                quote ||= append(parent, "blockquote");
            }
            inline(append(quote || parent, heading ? "h3" : "p"), content.replace(/^\\?[-*] /, "• "));
        }
    }
}

function copyBlock(ui, parent, label, text) {
    const block = append(parent, "section", null, "copy-block");
    const heading = append(block, "div", null, "row-title");
    append(heading, "b", label);
    const copy = append(heading, "button", "复制");
    copy.setAttribute("aria-label", "复制" + label);
    copy.onclick = async () => {
        copy.textContent = await copyText(text, ui.dialog) ? "已复制" : "复制失败";
        setTimeout(() => { copy.textContent = "复制"; }, 1500);
    };
    append(block, "pre", text);
}

export function showExample(ui, data, current) {
    const panel = ui.get("#examples");
    panel.replaceChildren();
    panel.scrollTop = 0;
    const entry = current?.example;
    if (entry) {
        const { prompt, negativePrompt, imageId, generationStatus, type, ...params } = entry;
        const status = { available: "已读取参数", failed: "参数读取失败", absent: "无生成参数", unverified: "尚未核实" };
        append(panel, "small", [imageId && "ID " + imageId, status[generationStatus]].filter(Boolean).join(" · "));
        if (prompt) copyBlock(ui, panel, "正向提示词", prompt);
        if (negativePrompt) copyBlock(ui, panel, "负向提示词", negativePrompt);
        if (!prompt && !negativePrompt) append(panel, "p", "此示例未提供提示词");
        if (Object.keys(params).length) copyBlock(ui, panel, "生成参数", JSON.stringify(params, null, 2));
    } else append(panel, "p", "当前媒体没有可核实的示例参数");
    if (data.profile.unavailableCount) append(panel, "p", data.profile.unavailableCount + " 条记录缺少媒体或关联不明确");
    const legacy = data.profile.legacyExamples;
    if (legacy) {
        const groups = legacy.split(/\r?\n\s*\r?\n(?=\{)/);
        const records = groups.length <= 100 ? groups : [legacy];
        for (const [i, text] of records.entries()) {
            let prompt;
            try { prompt = JSON.parse(text)?.prompt; } catch { /* Liblib also saves plain text. */ }
            const section = append(panel, "details");
            append(section, "summary", "历史示例 " + (i + 1) + " · 未关联图片");
            if (typeof prompt === "string") copyBlock(ui, section, "正向提示词", prompt);
            copyBlock(ui, section, "原文", text);
        }
    }
}

export function showProfile(ui, data, adopt) {
    const panel = ui.get("#profile");
    panel.replaceChildren();
    const p = data.profile;
    const heading = append(panel, "h2");
    append(heading, "button", p.modelName || ui.get("#file-name").textContent, "copy-label").type = "button";
    const meta = append(panel, "div", null, "profile-meta");
    for (const text of [p.modelVersionName, data.base, p.publishedAt?.slice(0, 10)]) {
        if (text) append(meta, "span", text);
    }
    if (p.author) link(meta, p.author, p.authorUrl);
    const identity = [p.source, p.modelId && "ID " + p.modelId,
        p.modelVersionId && "版本 ID " + p.modelVersionId].filter(Boolean).join(" · ");
    if (identity) append(panel, "small", identity);
    if (p.modelUrl) link(meta, "打开来源 ↗", p.modelUrl);
    if (p.tags?.length) append(panel, "p", p.tags.join(" · "));
    for (const message of p.warnings) append(panel, "p", message, "warning");
    if (!ui.get(".trigger").hidden) {
        const trigger = data.triggers.join(", ") || (p.triggerStatus === "empty" ? "无需触发词" : "未检测到触发词");
        append(panel, "p", "触发词 · " + (data.triggerOrigin ? originLabel(data.triggerOrigin) + " · " : "") + trigger);
        if (p.triggerStatus === "unknown") append(panel, "small", "V2 未提供正式触发词，已检查备用来源");
        if (data.fields.weight != null) append(panel, "p", "个人推荐权重 · " + data.fields.weight);
        const suggest = (label, value) => {
            if (typeof value !== "number" || Math.abs(value) > 100) return;
            const row = append(panel, "div", null, "suggestion");
            append(row, "span", label + " · " + value);
            append(row, "button", "采用").onclick = () => adopt(value);
        };
        suggest("平台推荐权重", p.recommendedWeight);
        for (const item of p.weightCandidates || []) {
            const source = item.source === "versionDescription" ? "版本介绍" : "模型介绍";
            const label = source + (item.versionConfirmed ? " · 作者建议" : " · 版本未核实");
            if (typeof item.value === "number") suggest(label, item.value);
            else if (typeof item.min === "number" && typeof item.max === "number") {
                suggest(label + " · 下限", item.min);
                suggest(label + " · 上限", item.max);
            }
        }
    }
    if (p.markdown) markdown(append(panel, "article"), p.markdown, p.modelVersionName);
    else append(panel, "p", "暂无模型介绍");
}
