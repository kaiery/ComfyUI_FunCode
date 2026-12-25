const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compareText } = require("../js/text_compare/diff.js");

function check(a, b) {
    const result = compareText(a, b);
    const parts = result.rows.flat();
    for (const side of ["a", "b"]) {
        assert.equal(parts.map(p => p[side]).join(""), side === "a" ? a : b);
    }
    const ids = new Set();
    for (const part of parts) {
        if (part.change) {
            assert.notEqual(part.a, part.b);
            ids.add(part.change);
        } else assert.equal(part.a, part.b);
    }
    assert.deepEqual([...ids], Array.from({ length: result.changes }, (_, i) => i + 1));
    return result;
}

const edits = (a, b) => check(a, b).rows.flat().filter(p => p.change).map(p => [p.a, p.b]);

test("individual Han characters, English words, numbers and punctuation", () => {
    assert.deepEqual(edits("穿红色，warm light, 8K！", "穿白色，cool light, 4K。"),
        [["红", "白"], ["warm", "cool"], ["8", "4"], ["！", "。"]]);
    assert.deepEqual(edits("a red door, 123", "a reed door, 124"), [["red", "reed"], ["123", "124"]]);
});

test("empty, whitespace-only, trailing breaks and original CRLF survive", () => {
    for (const input of ["", "\t  \n", "\r\n\n", "✨"]) {
        const same = check(input, input);
        assert.equal(same.changes, 0);
        assert.equal(same.removed + same.added, 0);
    }
    const added = check("", "甲\n \r\n");
    assert.deepEqual(added.counts, [0, 4]);
    assert.equal(added.added, 4);
    assert.equal(added.removed, 0);
    assert.deepEqual(edits("甲\r\n乙\n", "甲\n乙"), [["\r\n", "\n"], ["\n", ""]]);
    assert.deepEqual(edits("甲\t 乙", "甲 乙"), [["\t", ""]]);
    assert.deepEqual(edits("甲\n乙", ""), [["甲\n乙", ""]]);
});

test("emoji families, skin tones, flags and accents are never split", () => {
    for (const [x, y] of [["👨‍👩‍👧", "👨‍👩‍👦"], ["🖐🏻", "🖐🏽"], ["🇫🇮", "🇫🇷"], ["e\u0301", "e\u0302"]]) {
        assert.deepEqual(edits("图" + x + "!", "图" + y + "!"), [[x, y]]);
    }
});

test("splitting or merging a paragraph only marks its line breaks", () => {
    const original = "她推开门。房间里没有人。";
    const split = "她推开门。\n房间里没有人。";
    assert.deepEqual(edits(original, split), [["", "\n"]]);
    assert.deepEqual(edits(split, original), [["\n", ""]]);
    assert.deepEqual(edits("标题\nabcdef\n结束", "标题\nabc\r\ndef\n结束"), [["", "\r\n"]]);
    assert.deepEqual(edits("你好\n世界", "你好世\n界"), [["\n", ""], ["", "\n"]]);
});

test("line alignment around insertions next to edits, and one navigation stop per block", () => {
    const diff = check("前\n红色外套\n后", "前\n新句子\n白色外套\n后");
    assert.deepEqual(diff.rows[1], [{ a: "", b: "新句子\n", change: 1 }]);
    assert.equal(diff.rows[2][0].a, "红");
    assert.equal(diff.rows[2][0].b, "白");
    assert.equal(check("甲", "甲\n乙\n丙").changes, 1);
    assert.equal(check("开头\n删掉\n这两行\n结尾", "开头\n结尾").changes, 1);
});

test("short repeated Chinese strings match an independent minimum edit distance", () => {
    const words = [""];
    for (let i = 0; i < 31; i++) words.push(words[i] + "甲", words[i] + "乙");
    for (const a of words) for (const b of words) {
        let d = Array.from({ length: b.length + 1 }, (_, k) => k);
        for (let i = 0; i < a.length; i++) {
            const next = [i + 1];
            for (let j = 0; j < b.length; j++) {
                next.push(a[i] === b[j] ? d[j] : Math.min(next[j], d[j + 1]) + 1);
            }
            d = next;
        }
        const result = check(a, b);
        assert.equal(result.removed + result.added, d.at(-1), JSON.stringify({ a, b }));
    }
});

test("large unrelated spans keep common ends and preserve the entire source", () => {
    const a = "甲".repeat(60000), b = "乙".repeat(70000);
    assert.deepEqual(edits("相同" + a + "结尾", "相同" + b + "结尾"), [[a, b]]);
    const prefix = "台词\n".repeat(12000);
    assert.deepEqual(edits(prefix + "第一集", prefix + "第二集"), [["一", "二"]]);
});
