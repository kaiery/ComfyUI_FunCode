const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DraftBook, draftName } = require("../js/text_pro/drafts.js");
const { commentEdit } = require("../js/text_pro/comments.js");

const ids = book => book.drafts.map(d => d.id);
const reload = book => new DraftBook(book.current.text, JSON.parse(JSON.stringify(book.serialize())));

test("titles use explicit names first, only the dedicated comment can supply an automatic title", () => {
    const book = new DraftBook("// 触发词\n// 风格\ncat // @title 错误\n//@title 不匹配\n// @titleOther ...");
    assert.equal(draftName(book.current), "草稿 1");
    book.current.text += "\r\n   // @title 带 空格的标题  \r\n// @title 备用";
    assert.equal(draftName(book.current), "带 空格的标题");
    book.current.name = "我的版本";
    assert.equal(draftName(reload(book).current), "我的版本");
    book.current.name = "";
    assert.equal(draftName(reload(book).current), "带 空格的标题");
});

test("copies preserve raw text, get distinct names and remain independent", () => {
    const book = new DraftBook("// @title 日光\n  cat // 白色\n");
    const first = book.current;
    book.add(first);
    assert.equal(draftName(book.current), "日光 - 副本");
    assert.equal(book.current.text, first.text);
    book.add(book.current);
    assert.equal(draftName(book.current), "日光 - 副本 2");
    book.current.text = "改写";
    assert.equal(first.text, "// @title 日光\n  cat // 白色\n");
    book.select(first);
    book.select(book.previous);
    assert.equal(book.current.text, "改写");
    book.select(book.previous);
    assert.equal(book.current, first);
});

test("workflow data stores inactive text once and keeps selection, order and next number", () => {
    const book = new DraftBook("甲");
    book.current.view = { scroll: 123 };
    book.add();
    book.current.text = "乙";
    book.add();
    book.current.text = "丙";
    book.close(book.current);
    const saved = book.serialize();
    assert.equal(JSON.stringify(saved).includes("乙"), false);
    assert.equal(JSON.stringify(saved).includes("丙"), false);
    assert.deepEqual(saved.drafts, [{ id: 1, text: "甲" }, { id: 2 }]);
    const clone = new DraftBook("重开后的当前正文", saved);
    assert.equal(clone.current.id, 2);
    assert.equal(clone.current.text, "重开后的当前正文");
    assert.equal(clone.previous.id, 1);
    clone.previous.text = "修改";
    assert.equal(saved.drafts[0].text, "甲");
    assert.equal(book.previous.text, "甲");
    clone.add();
    assert.deepEqual(ids(clone), [1, 2, 4]);
    assert.equal(clone.closed.length, 0);
});

test("a close never renumbers, pinned pages and the last page cannot be accidentally closed", () => {
    const book = new DraftBook("甲");
    book.close(book.current);
    assert.equal(book.drafts.length, 1);
    book.add();
    const second = book.current;
    second.text = "乙";
    book.add();
    book.pin(second);
    assert.deepEqual(ids(book), [2, 1, 3]);
    book.close(second);
    assert.deepEqual(ids(book), [2, 1, 3]);
    book.move(book.current, 0);
    assert.deepEqual(ids(book), [2, 3, 1]);
    book.move(second, 3);
    assert.deepEqual(ids(book), [2, 3, 1]);
    book.pin(second);
    book.close(second);
    book.add();
    assert.deepEqual(ids(book), [3, 1, 4]);
    book.restore();
    assert.equal(book.current.text, "乙");
    assert.deepEqual(ids(book), [2, 3, 1, 4]);
    book.close(book.current);
    assert.equal(book.current.id, 4);
    assert.ok(book.previous !== book.current);
});

test("closed drafts have a bounded session-only history, ids survive 100 drafts", () => {
    const book = new DraftBook();
    for (let i = 1; i < 100; i++) book.add();
    assert.deepEqual(ids(reload(book)), Array.from({ length: 100 }, (_, i) => i + 1));
    for (let i = 0; i < 14; i++) book.close(book.current);
    assert.equal(book.closed.length, 10);
    const last = book.closed.at(-1).draft;
    book.restore();
    assert.equal(book.current, last);
    book.add();
    assert.equal(book.current.id, 101);
});

test("bad or absent draft properties retain the native text and never duplicate tab ids", () => {
    for (const props of [null, {}, {version: 2}, {version: 1, drafts: "not a list"}]) {
        const book = new DraftBook("正文", props);
        assert.deepEqual(ids(book), [1]);
        assert.equal(book.current.text, "正文");
    }
    const book = new DraftBook("当前", {version: 1, next: 1, current: 2,
        drafts: [null, {id: -1}, {id: 1, text: "甲"}, {id: 1}, {id: 2, text: "旧值"}]});
    assert.equal(book.current.text, "当前");
    book.add();
    assert.deepEqual(ids(book), [1, 2, 3]);
});

function toggle(value, start, end = start) {
    const edit = commentEdit(value, start, end);
    return [value.slice(0, edit.from) + edit.replacement + value.slice(edit.to), edit.start, edit.end];
}

test("Ctrl+/ toggles one logical line, preserves indentation and literal comment syntax", () => {
    for (const [text, caret, edited] of [
        ["", 0, "// "], ["\n乙", 0, "// \n乙"], ["甲\n", 2, "甲\n// "],
        ["甲\n乙\n丙", 3, "甲\n// 乙\n丙"],
        ["\t　甲 // 尾注\n乙", 3, "\t　// 甲 // 尾注\n乙"],
        ["//文字", 0, "// //文字"], ["https://a/b", 8, "// https://a/b"],
        ["  👋 中文", 4, "  // 👋 中文"],
    ]) {
        const result = toggle(text, caret);
        assert.deepEqual(result, [edited, caret + 3, caret + 3]);
        assert.deepEqual(toggle(...result), [text, caret, caret]);
    }
    assert.deepEqual(toggle("  // demo", 3), ["  demo", 2, 2]);
});

test("range toggling excludes the next line at column zero and preserves existing comments", () => {
    const value = "甲\n  // 已经注释\n\n  乙\n不参与";
    const end = value.indexOf("不参与");
    const changed = toggle(value, 0, end);
    assert.equal(changed[0], "// 甲\n  // // 已经注释\n\n  // 乙\n不参与");
    assert.deepEqual(toggle(...changed), [value, 0, end]);
    assert.equal(toggle("甲\n乙", 0, 2)[0], "// 甲\n乙");
    assert.equal(toggle("\n一\n二\n", 0, 3)[0], "\n// 一\n二\n");
    assert.equal(toggle("   // 第一行\n\t// 第二行", 0, 17)[0], "   第一行\n\t第二行");
});
