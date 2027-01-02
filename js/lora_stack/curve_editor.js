import { modal } from "../model_gallery/modal.js";
import { copyText } from "../model_gallery/media.js";
import { label } from "../model_gallery/catalog.js";
import { enabled } from "./state.js";
import { weightControl, bindWeight } from "./weight.js";
import { checkPoints, curveError, effectivePoints, presetPoints, shapes } from "./curve.js";
import { curvePlot, dash, decimal, ink } from "./curve_plot.js";
import { bindLibrary, libraryMarkup } from "./curve_library.js";

const markup = `
    <link rel="stylesheet" href="${new URL("./curve.css", import.meta.url).href}">
    <div class="curve-tools" id="curve-head">
        <label><input id="enable" type="checkbox">启用强度曲线</label>
        <span id="baseline"></span><span class="spacer"></span>
        <button id="compare" aria-pressed="false">多行对比</button>
    </div>
    <p id="curve-path"></p>
    <div id="repair" hidden><p></p><button id="remove-curve">移除损坏的曲线</button></div>
    <div class="curve-tools" id="toolbar">
        <select id="shape" aria-label="内置曲线预设"></select>
        <div id="target-wrap" hidden><label for="target">目标强度</label>${weightControl("目标强度", "target")}</div>
        <span class="spacer"></span>
        <button id="copy">复制曲线</button><button id="paste">粘贴曲线</button>
        <button id="reset">重置曲线</button>
    </div>
    <div id="plot-box">
        <svg id="curve-plot" tabindex="0" aria-label="模型强度随采样进度变化，方向键调整选中点"></svg>
        <output id="cursor"></output>
    </div>
    <div id="point-tools" class="curve-tools">
        <select id="point" aria-label="选择控制点"></select>
        <label>位置 %<input id="position" type="number" min="0" max="100" step="any"></label>
        <div class="point-weight"><label for="strength">强度</label>${weightControl("控制点强度", "strength")}</div>
        <button id="delete-point" class="danger">删除点</button>
    </div>
    <p id="gesture">拖动调节，双击空白处加点，右键或 Delete 删除内点。强度按钮 ±0.05，滚轮 ±0.01。</p>
    <div id="legend" hidden></div>
    <p id="sampling-note">按模型噪声水平取值，少步采样可能跳过较短区间。</p>
    ${libraryMarkup}`;

let localCopy;
const round = (v, precision) => Number(v.toFixed(precision));

export function openCurve(state, row, title, apply, onClose) {
    const ui = modal("curve", "LoRA 强度曲线", markup, `
        <span class="spacer" id="summary"></span>
        <button data-action="cancel">取消</button>
        <button class="primary" id="apply">应用</button>`, onClose);
    const { dialog, signal, get, status } = ui;
    const enable = get("#enable"), shape = get("#shape"), plot = get("#curve-plot");
    const position = get("#position"), strength = get("#strength"), select = get("#point");
    const target = get("#target"), compare = get("#compare"), legend = get("#legend");
    let problem = curveError(row), removed = false, selected = 0, comparing = false, inputError = false;
    const flat = () => presetPoints("flat", row.weight);
    let points = !problem && row.curve ? structuredClone(row.curve.points) : flat();
    enable.checked = !problem && !!row.curve?.enabled;
    get("#heading").textContent += " · " + title;
    get("#curve-path").textContent = row.path;
    get("#baseline").textContent = "静态权重 " + row.weight;
    get("#repair p").textContent = problem;
    for (const [key, [name]] of Object.entries(shapes)) shape.add(new Option(name, key));
    shape.add(new Option("自定义", "custom"));
    shape.value = Object.keys(shapes).find(key => (row.weight !== 0 || key === "flat") &&
        JSON.stringify(presetPoints(key, row.weight)) === JSON.stringify(points)) || "custom";
    get("#target-wrap").hidden = row.weight !== 0;
    const hidden = new Set();
    const outputs = new Map();
    const paint = curvePlot(plot, signal, {
        read(t, series) {
            let info = decimal(t * 100) + "%";
            for (const item of series) {
                const value = decimal(item.fn(t));
                if (comparing) outputs.get(item.index).textContent = value;
                else info += "  ·  " + value;
            }
            get("#cursor").textContent = info;
        },
        select: index => { selected = index; render(); },
        change: (i, x, y) => change(i, round(x, 3), round(y, 2)),
        add(t, value) {
            const x = round(t, 3), y = round(value, 2);
            if (points.length >= 32) return status("最多允许 32 个控制点。", true);
            if (x <= 0 || x >= 1 || points.some(p => p[0] === x)) return status("请在两个不同位置之间添加点。", true);
            const i = points.findIndex(p => p[0] > x);
            const next = points.slice();
            next.splice(i, 0, [x, y]);
            edit(next, i);
        },
        remove,
    });

    function plotSeries() {
        legend.replaceChildren();
        outputs.clear();
        const lines = [];
        state.rows.forEach((item, index) => {
            const current = item === row;
            const invalid = current ? problem : curveError(item);
            const dynamic = current ? enable.checked : item.curve?.enabled;
            const line = document.createElement("label");
            line.innerHTML = `<input type="checkbox"><svg aria-hidden="true"><line x1="0" x2="30" y1="8" y2="8"
                stroke-width="2" stroke="${ink(index)}" stroke-dasharray="${dash(index)}"/></svg>
                <span></span><small></small><output>—</output>`;
            line.title = invalid || item.path;
            line.querySelector("span").textContent = (index + 1) + " · " + label(item.path);
            const active = enabled(state, item);
            const mode = dynamic ? (current ? "曲线草稿" : "曲线") : "静态";
            line.querySelector("small").textContent = invalid ? "曲线无效" :
                mode + (active ? "" : state.solo ? " · Solo 排除" : " · 已禁用");
            const input = line.querySelector("input");
            input.disabled = !!invalid;
            input.checked = !invalid && !hidden.has(item);
            input.onchange = () => {
                if (input.checked) hidden.delete(item);
                else hidden.add(item);
                const top = legend.scrollTop;
                paint(plotSeries());
                legend.scrollTop = top;
                legend.children[index].querySelector("input").focus({ preventScroll: true });
            };
            outputs.set(index, line.querySelector("output"));
            if (input.checked) lines.push({ index, points: current ? (dynamic ? points : flat()) : effectivePoints(item) });
            legend.append(line);
        });
        return lines;
    }

    function render() {
        const editable = enable.checked && !problem;
        get("#repair").hidden = !problem;
        get("#apply").disabled = !!problem || inputError;
        enable.disabled = !!problem || comparing;
        compare.disabled = !!problem || inputError;
        compare.textContent = comparing ? "返回编辑" : "多行对比";
        compare.setAttribute("aria-pressed", String(comparing));
        legend.hidden = !comparing;
        for (const id of ["toolbar", "point-tools", "gesture", "curve-library"]) get("#" + id).hidden = comparing;
        get("#summary").textContent = problem ? "需修复" : removed ? "将移除曲线" :
            !editable ? "使用静态权重 " + row.weight : "强度范围 " +
            [Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1]))].map(decimal).join(" ～ ");
        get("#plot-box").classList.toggle("inactive", !editable && !comparing);
        if (comparing) return paint(plotSeries());
        const end = selected === 0 || selected === points.length - 1;
        select.replaceChildren(...points.map((_, i) => new Option("点 " + (i + 1) + " / " + points.length, i)));
        select.value = selected;
        position.value = round(points[selected][0] * 100, 10);
        strength.value = points[selected][1];
        position.disabled = get("#delete-point").disabled = !editable || end;
        strength.disabled = select.disabled = !editable;
        for (const button of strength.parentElement.querySelectorAll("button")) button.disabled = !editable;
        get("#copy").disabled = !!problem;
        paint([{ index: 0, points: editable ? points : flat() }], editable ? selected : -1);
    }

    function edit(next, index, key = "custom") {
        try {
            points = checkPoints(next);
        } catch (error) {
            status(error.message, true);
            return false;
        }
        status();
        problem = "";
        inputError = removed = false;
        selected = index;
        enable.checked = true;
        shape.value = key;
        render();
        return true;
    }
    function change(i, x, y) {
        if (!(x >= 0 && x <= 1 && Math.abs(y) <= 100) ||
            (i > 0 && x <= points[i - 1][0]) || (i < points.length - 1 && x >= points[i + 1][0])) {
            status("位置须在相邻点之间，强度须在 -100 至 100 内。", true);
            return false;
        }
        return edit(points.map((p, j) => i === j ? [x, y] : p), i);
    }
    function remove(i) {
        if (i <= 0 || i >= points.length - 1) return status("首尾点必须保留。", true);
        edit(points.filter((_, j) => j !== i), i - 1);
        plot.focus();
    }
    function readPoints() {
        if (problem || inputError) {
            status(problem || "请先修正控制点。", true);
            return null;
        }
        return structuredClone(points);
    }
    function adopt(next) {
        if (!signal.aborted) edit(structuredClone(next), 0);
    }
    bindLibrary(ui, row.path, readPoints, adopt);

    function preset() {
        const key = shape.value;
        if (key === "custom") {
            inputError = false;
            status();
            render();
            return;
        }
        try {
            const weight = row.weight || (key === "flat" ? 0 : target.valueAsNumber);
            if (!Number.isFinite(weight)) throw new Error("静态权重为零，请填写非零目标强度。");
            edit(presetPoints(key, weight), 0, key);
        } catch (error) {
            inputError = true;
            compare.disabled = get("#apply").disabled = true;
            status(error.message, true);
            target.focus();
        }
    }
    shape.onchange = preset;
    target.onchange = () => { if (shape.value !== "flat") preset(); };
    enable.onchange = () => {
        inputError = removed = false;
        status();
        render();
    };
    select.onchange = () => {
        selected = Number(select.value);
        inputError = false;
        status();
        render();
    };
    for (const field of [strength, target]) {
        bindWeight(field, () => field.valueAsNumber || 0, value => {
            field.value = value;
            field.onchange();
        });
    }
    for (const field of [position, strength]) {
        field.onchange = () => {
            const [x, y] = points[selected];
            const value = field.valueAsNumber;
            const ok = field === position ? change(selected, value / 100, y) : change(selected, x, value);
            if (!ok) {
                inputError = true;
                compare.disabled = get("#apply").disabled = true;
            }
        };
    }
    position.onkeydown = event => {
        if (event.key === "Enter") position.blur();
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const direction = event.key === "ArrowUp" ? 1 : -1;
        position.value = round(position.valueAsNumber + direction * .1, 8);
        position.onchange();
    };
    get("#reset").onclick = () => edit(flat(), 0, "flat");
    get("#remove-curve").onclick = () => {
        edit(flat(), 0, "flat");
        enable.checked = false;
        removed = true;
        render();
    };
    compare.onclick = () => {
        comparing = !comparing;
        status();
        render();
    };
    get("#copy").onclick = async () => {
        const copy = readPoints();
        if (!copy) return;
        localCopy = JSON.stringify({ version: 1, points: copy });
        const written = await copyText(localCopy, dialog);
        if (!signal.aborted) status(written ? "已复制曲线。" : "已复制到本页，可在其他行粘贴。");
    };
    get("#paste").onclick = async () => {
        let raw;
        try {
            raw = await navigator.clipboard.readText();
        } catch {
            raw = localCopy;
        }
        if (signal.aborted) return;
        try {
            const value = JSON.parse(raw);
            if (value?.version !== 1) throw new Error();
            adopt(value.points);
        } catch {
            status("剪贴板中没有可用的版本 1 曲线，请先复制曲线。", true);
        }
    };
    get("#apply").onclick = () => {
        if (problem || inputError) return;
        const curve = removed || (!enable.checked && !row.curve && shape.value === "flat") ?
            undefined : { version: 1, enabled: enable.checked, points: structuredClone(points) };
        ui.close();
        apply(curve);
    };
    dialog.addEventListener("pointerdown", event => {
        if (event.target !== dialog || dialog.hasAttribute("aria-busy")) return;
        const r = dialog.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) {
            event.preventDefault();
            ui.close();
        }
    });
    dialog.addEventListener("keydown", event => {
        if (event.key === "Delete" && enable.checked && !problem && !comparing && !event.defaultPrevented &&
            !event.target.matches("input, textarea, select")) remove(selected);
    });
    ui.load(async () => render());
    return ui.close;
}
