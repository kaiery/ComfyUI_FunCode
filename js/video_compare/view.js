const icons = {
    axis: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
    swap: '<path d="M3 7h17l-4-4M21 17H4l4 4"/>',
    settings: '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
    capture: '<path d="M3 6.5h4L9 4h6l2 2.5h4a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
    dismiss: '<path d="m6 6 12 12M18 6 6 18"/>',
    full: '<path d="M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5"/>',
    exit: '<path d="M8 3v6H2m20 0h-6V3M2 15h6v6m8 0v-6h6"/>',
    first: '<path d="M5 5v14M19 5 9 12l10 7Z"/>',
    previous: '<path d="m15 5-7 7 7 7"/>',
    play: '<path d="m7 4 12 8-12 8Z" fill="currentColor"/>',
    pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    last: '<path d="M19 5v14M5 5l10 7-10 7Z"/>',
    loop: '<path d="M3 11V9a4 4 0 0 1 4-4h12l-3-3m3 3-3 3m5 5v2a4 4 0 0 1-4 4H5l3 3m-3-3 3-3"/>',
    mute: '<path d="M3 9h4l5-5v16l-5-5H3Zm13 1 5 5m0-5-5 5"/>',
    sound: '<path d="M3 9h4l5-5v16l-5-5H3Zm13-1q4 4 0 8m3-11q7 7 0 14"/>',
    handle: '<path d="m8 9-3 3 3 3m8-6 3 3-3 3"/>',
    empty: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M12 2v20M6 10l-2 2 2 2m12-4 2 2-2 2"/>',
};

export function icon(name) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

function button(id, title, html = icon(id)) {
    return `<button type="button" id="${id}" title="${title}" aria-label="${title}">${html}</button>`;
}

function pane(side) {
    return `<div class="pane" id="pane-${side}" hidden>
        <div class="picture"><video playsinline muted preload="auto" disablepictureinpicture></video>
            <img alt="" draggable="false" hidden></div>
        <b class="badge ${side}">${side.toUpperCase()}</b>
    </div>`;
}

function summary(side) {
    const label = side.toUpperCase();
    return `<div class="summary" id="info-${side}">
        <b class="${side}">${label}</b><span class="meta"></span><span class="quality"></span>
        <label hidden><input type="number" min="0" step="1" aria-label="${label} 帧号" title="输入帧号并回车，从 0 开始">
            <span class="count"></span></label>
    </div>`;
}

export function createView() {
    const host = document.createElement("div");
    host.className = "funcode-video-compare";
    // Nodes 2.0 forwards wheel events to the graph during capture unless the focused host opts in.
    host.dataset.captureWheel = "true";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
    <link rel="stylesheet" href="${new URL("./player.css", import.meta.url).href}">
    <section tabindex="0" aria-label="视频对比播放器">
        <header>
            <div class="group">
                ${button("wipe", "滑动对比", "滑动")}${button("split", "并排对比", "并排")}${button("flip", "A/B 快速切换", "A/B")}
                ${button("heat", "差异热力图 · 蓝色差异小，红色差异大", "差异")}
            </div>
            ${button("axis", "切换左右或上下布局")}${button("swap", "交换显示位置")}
            <label id="gainBox" title="差异增益 · 黑色相同，蓝到红表示差异增大" hidden>
                <span>增益</span>
                <select id="gain" aria-label="差异增益">
                    ${[1, 2, 4, 8, 16].map(n => `<option ${n === 4 ? "selected" : ""} value="${n}">${n}×</option>`).join("")}
                </select>
            </label>
            <span class="space"></span>
            <select id="zoom" aria-label="缩放" title="联动缩放 · 双击画面恢复适应窗口">
                <option value="fit">适应</option><option value="a">A 1:1</option><option value="b">B 1:1</option>
                <option value="2">200%</option><option value="4">400%</option><option value="8">800%</option>
                <option value="custom" hidden></option>
            </select>
            ${button("capture", "导出 PNG 截图 · 播放中点击将暂停")}
            ${button("settings", "对齐、循环与采样")}${button("full", "全屏 (F)")}
        </header>
        <div id="stage">
            ${pane("a")}${pane("b")}
            <canvas id="thermal" aria-label="A 与 B 的差异热力图" width="0" height="0" hidden></canvas>
            <div id="heatStatus" role="status" hidden></div>
            <div id="handle" role="slider" aria-label="分割线" aria-valuemin="0" aria-valuemax="100"
                title="拖动分割线 · 双击居中" hidden>${icon("handle")}</div>
            <div id="empty">${icon("empty")}<span>连接 VIDEO 或打开图库选片</span></div>
            <div id="pick" class="group" hidden>
                ${button("a", "显示 A", "A")}${button("b", "显示 B", "B")}${button("blink", "每 0.5 秒交替显示", "自动")}
            </div>
            <div id="notice" role="status" hidden></div>
        </div>
        <div id="seek">
            <time id="now">00:00.000</time>
            <div id="track"><div id="marks" hidden></div>
                <input type="range" min="0" max="1" value="0" step="any" aria-label="播放进度" id="progress">
            </div>
            <time id="total">00:00.000</time>
        </div>
        <div id="transport">
            <div>${button("audio", "切换声音 · 静音 / A / B", icon("mute"))}${button("loop", "循环 (L)")}</div>
            <div>
                ${button("first", "首帧")}${button("previous", "上一帧 (←)")}${button("play", "播放或暂停 (空格)")}
                ${button("next", "下一帧 (→)")}${button("last", "末帧")}
            </div>
            <div><select id="speed" title="播放速度" aria-label="播放速度">
                ${[0.25, 0.5, 1, 1.5, 2].map(n => `<option ${n === 1 ? "selected" : ""} value="${n}">${n}×</option>`).join("")}
            </select></div>
        </div>
        <footer>${summary("a")}${summary("b")}</footer>
        <aside hidden>
            <div><strong>对比设置</strong>${button("close", "收起设置", "完成")}</div>
            <label>同步方式<select id="sync" aria-label="同步方式"><option value="time">按时间</option><option value="frame">按帧号</option></select></label>
            <div title="正值表示 B 取后面的帧"><span>B 偏移（帧）</span><div class="group">
                ${button("minus", "偏移减一帧", "−")}<input type="number" id="offset" value="0" step="1" aria-label="B 偏移帧数">
                ${button("plus", "偏移加一帧", "+")}${button("reset", "重新对齐", "复位")}</div>
            </div>
            <label>缩放采样<select id="sampling" aria-label="缩放采样"><option value="auto">平滑</option><option value="pixelated">最近邻</option></select></label>
            <div>循环区间<div class="group">
                ${button("in", "设置起点 (I)", "起点 I")}${button("out", "设置终点 (O)", "终点 O")}${button("clear", "清除区间", "清除")}
            </div></div>
            <output id="bounds"></output>
            <small>空格 播放 / 暂停　← → 逐帧　Shift 快进退 10 帧<br>Tab 按住看 B　L 循环　F 全屏　Esc 退出</small>
        </aside>
        <aside id="exports" aria-label="导出 PNG" hidden>
            <div><strong>导出 PNG</strong>${button("dismiss", "关闭导出面板")}</div>
            ${["a", "b", "split", "wipe", "heat"].map(kind => `
                <button type="button" data-save="${kind}"><span></span><small></small>${icon("download")}</button>
            `).join("")}
            <small id="exportStatus" role="status"></small>
        </aside>
    </section>`;
    const ui = Object.fromEntries([...root.querySelectorAll("[id]")].map(el => [el.id, el]));
    return { host, root, ui, panel: root.querySelector("section"), settings: root.querySelector("aside") };
}
