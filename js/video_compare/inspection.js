import { canRender, plan } from "./composite.js";
import { Raster } from "./raster.js";

function download(blob, filename) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    try {
        link.click();
    } finally {
        // Let the browser take ownership before revoking the temporary download URL.
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
}

export class Inspection {
    constructor(player) {
        this.player = player;
        this.ui = player.ui;
        this.tracks = player.tracks;
        this.revision = 0;
        const { capture, dismiss, exports } = this.ui;
        this.buttons = [...exports.querySelectorAll("[data-save]")];
        capture.setAttribute("aria-controls", "exports");
        capture.onclick = () => {
            if (!exports.hidden) return this.close();
            player.showSettings(false);
            if (player.playing) player.toggle();
            if (player.viewport.blink) {
                player.viewport.stopBlink();
                player.viewport.draw();
            }
            exports.hidden = false;
            capture.setAttribute("aria-expanded", "true");
            this.menu();
        };
        dismiss.onclick = () => this.close();
        for (const button of this.buttons) button.onclick = () => this.save(button.dataset.save);
        player.viewport.onDraw = frame => {
            this.heatFrame = frame;
            this.update();
        };
        this.close();
    }

    close() {
        this.job?.dispose();
        this.job = null;
        this.ui.exports.hidden = true;
        this.ui.capture.setAttribute("aria-expanded", "false");
    }

    clearHeat() {
        this.preview?.dispose();
        this.preview = null;
        this.heatFrame = null;
        const { thermal, heatStatus } = this.ui;
        thermal.hidden = heatStatus.hidden = true;
        if (thermal.width) thermal.width = thermal.height = 0;
    }

    // Only paint the latest view. In particular, never present a late video
    // bitmap after pausing, moving to a different frame or changing sources.
    update() {
        this.menu();
        this.revision++;
        if (!this.heatFrame) return this.clearHeat();
        const { thermal, heatStatus, gain } = this.ui;
        if (thermal.dataset.gain !== gain.value) thermal.hidden = true;
        heatStatus.hidden = true;
        this.nextPaint = 0;
        if (this.player.playing) return this.tick(performance.now());
        if (!this.tracks.every(t => t.frame)) {
            return this.message(this.tracks.some(t => t.frameFailed) ? "无法比较，请检查两路取帧状态" : "等待两路精确帧…");
        }
        if (!this.busy) this.paint(false);
    }

    message(text) {
        const { thermal, heatStatus } = this.ui;
        thermal.hidden = true;
        heatStatus.textContent = text;
        heatStatus.hidden = false;
    }

    tick(now) {
        if (!this.heatFrame || this.busy || now < this.nextPaint) return;
        if (this.tracks.some(t => t.video.seeking || t.video.readyState < 2)) return;
        this.nextPaint = now + 1000 / 18;
        this.paint(true);
    }

    async paint(live) {
        const revision = this.revision;
        const { thermal, gain, heatStatus, sampling } = this.ui;
        const moving = live || !!this.ui.stage.onpointermove;
        const spec = plan(this.heatFrame, "heat", false, false, 0.5, moving ? 512 * 1024 : 4096 * 2304);
        const pictures = this.tracks.map(t => live ? t.video : t.image);
        this.busy = true;
        let result;
        try {
            this.preview ??= new Raster();
            result = await this.preview.run(spec, pictures, sampling.value === "auto", Number(gain.value));
            if (!result || !this.heatFrame || this.revision !== revision) return;
            if (thermal.width !== spec.width) thermal.width = spec.width;
            if (thermal.height !== spec.height) thermal.height = spec.height;
            thermal.getContext("2d", { alpha: false }).drawImage(result, 0, 0);
            thermal.dataset.gain = gain.value;
            const { left, top, width, height } = spec.display;
            Object.assign(thermal.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
            thermal.hidden = false;
            heatStatus.hidden = true;
        } catch {
            if (revision !== this.revision) return;
            this.message(live ? "动态差异不可用，请暂停查看" : "差异计算失败，请重新定位");
            this.nextPaint = Infinity;
        } finally {
            result?.close?.();
            this.busy = false;
            if (revision !== this.revision && this.heatFrame) this.update();
        }
    }

    option(kind) {
        const { viewport, line } = this.player;
        const single = this.tracks.find(t => t.side === kind);
        if (single) {
            const frame = single.frame;
            return {
                label: single.side.toUpperCase() + " 当前帧" + (frame ? " · " + frame.number : ""),
                detail: !single.info ? "无视频" : single.frameFailed ? "取帧失败" : "定位中",
                ready: !!frame, single, width: single.image.naturalWidth, height: single.image.naturalHeight,
            };
        }
        const axis = viewport.vertical ? "上下" : "左右";
        const spec = line?.pair && line.valid ? viewport.composition(kind) : null;
        const labels = { split: axis + "拼图", wipe: axis + "分割", heat: "差异热力图 · " + this.ui.gain.value + "×" };
        let detail = "";
        if (!spec) detail = "需要双路";
        else if (!canRender(spec)) detail = "尺寸过大";
        else if (this.tracks.some(t => t.frameFailed)) detail = "取帧失败";
        else if (!this.tracks.every(t => t.frame)) detail = "定位中";
        let label = labels[kind];
        if (spec && kind === "wipe") {
            label += " · " + Math.round(100 * spec.cut / (spec.vertical ? spec.height : spec.width)) + "%";
        }
        return { label, spec, ready: !detail, width: spec?.width, height: spec?.height, detail };
    }

    menu() {
        if (this.ui.exports.hidden) return;
        for (const button of this.buttons) {
            const option = this.option(button.dataset.save);
            button.disabled = !!this.job || !option.ready;
            button.querySelector("span").textContent = option.label;
            button.querySelector("small").textContent = option.ready ? option.width + " × " + option.height : option.detail;
            button.title = option.single?.frame?.origin || (option.detail === "尺寸过大" ? "请放大局部或下载单帧" : option.label);
        }
        const zoomed = this.player.viewport.scale > 1;
        this.ui.exportStatus.textContent = this.job ? "正在生成 PNG…"
            : this.tracks.some(t => t.frameFailed) ? "取帧失败，请重新定位后再试。"
            : !this.player.line?.pair ? "按原尺寸下载已定位的单帧。"
            : zoomed ? "单帧保留原图，合成图截取放大区域。"
            : "单帧保留原图，合成图沿用画面布局。";
    }

    async save(kind) {
        if (this.job || this.ui.exports.hidden || !this.player.line?.valid) return;
        const { ready, single, spec } = this.option(kind);
        if (!ready) return;
        const frames = single ? [single] : this.tracks;
        const numbers = frames.map(t => t.side.toUpperCase() + String(t.frame.number).padStart(6, "0")).join("_");
        const gain = Number(this.ui.gain.value);
        const suffix = single ? "" : kind === "heat" ? "_heat_" + gain + "x"
            : "_" + kind + "_" + (spec.swapped ? "BA" : "AB") + (spec.vertical ? "_tb" : "_lr");
        const job = this.job = new Raster();
        this.menu();
        try {
            const blob = single ? single.frame.blob
                : await job.run(spec, frames.map(t => t.image), this.ui.sampling.value === "auto", gain, true);
            if (this.job !== job) return;
            download(blob, "FunCode_" + numbers + suffix + ".png");
            this.close();
        } catch (error) {
            if (this.job !== job) return;
            job.dispose();
            this.job = null;
            this.menu();
            this.ui.exportStatus.textContent = "导出失败 · " + error.message;
        }
    }
}
