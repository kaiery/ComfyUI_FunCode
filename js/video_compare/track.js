import { api } from "../../../scripts/api.js";
import { clamp, frameAt } from "./timeline.js";

async function request(route, params, signal) {
    const response = await api.fetchApi("/funcode/video_compare/" + route + "?" + new URLSearchParams(params),
        { signal, cache: "no-store" });
    if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || "读取失败 (" + response.status + ")");
    }
    return response;
}

export class Track {
    constructor(ui, side, update) {
        this.side = side;
        this.pane = ui["pane-" + side];
        this.video = this.pane.querySelector("video");
        this.video.muted = true;
        this.video.preservesPitch = true;
        this.picture = this.pane.querySelector(".picture");
        this.image = this.pane.querySelector("img");
        this.row = ui["info-" + side];
        this.field = this.row.querySelector("input");
        this.meta = this.row.querySelector(".meta");
        this.quality = this.row.querySelector(".quality");
        this.cache = new Map();
        this.update = update;
        this.video.onerror = () => {
            if (!this.media || !this.video.error) return;
            this.unplayable = true;
            update();
        };
        this.clear();
    }

    clear(connected = false) {
        this.controller?.abort();
        this.cancelFrame();
        this.pause();
        this.media = this.info = null;
        this.unplayable = false;
        this.video.removeAttribute("src");
        this.video.load();
        this.image.removeAttribute("src");
        for (const entry of this.cache.values()) URL.revokeObjectURL(entry.url);
        this.cache.clear();
        this.meta.textContent = connected ? "已接线，等待运行" : "未选择视频";
        this.meta.title = this.quality.textContent = this.quality.title = "";
        this.field.parentElement.hidden = true;
    }

    async load(media) {
        this.clear();
        if (!media) return;
        this.media = media;
        this.controller = new AbortController();
        const { signal } = this.controller;
        const { type, subfolder, filename } = media;
        const path = type !== "temp" && subfolder ? subfolder + "/" + filename : filename;
        const label = type === "temp" ? filename : type + " / " + path;
        this.meta.textContent = "正在读取 " + filename;
        this.meta.title = label;
        try {
            // Keep the browser on its playable proxy. A complete, unedited gallery file can
            // still supply original frames if its stat stamp matches the execution result.
            let params = { type, filename: path };
            let info;
            if (media.frame_source) {
                const original = { type: media.frame_source.type ?? "input", filename: media.frame_source.filename };
                const index = await request("index", original, signal).then(r => r.json()).catch(() => null);
                if (signal.aborted) return;
                if (index && index.version === media.frame_source.version) {
                    params = original;
                    info = index;
                }
            }
            info ??= await request("index", params, signal).then(r => r.json());
            if (signal.aborted) return;
            this.params = params;
            this.info = info;
            this.onVersion?.(info.version);
            this.video.src = api.apiURL("/view?" + new URLSearchParams({
                type, subfolder: subfolder || "", filename, v: info.version,
            }));
            this.meta.textContent = `${info.width} × ${info.height} · ${Number(info.fps.toFixed(3))} fps`;
            this.meta.title = [label, this.meta.textContent, info.frames + " 帧", info.duration.toFixed(3) + " 秒",
                media.encoded ? "播放使用编码预览" : "播放使用源视频流"].join(" · ");
            this.field.parentElement.hidden = false;
            this.field.max = info.frames - 1;
            this.row.querySelector(".count").textContent = "/ " + info.frames;
            this.status("播放");
        } catch (error) {
            if (signal.aborted) return;
            this.onVersion?.(null);
            this.meta.title = this.meta.textContent = label + " · " + error.message;
        }
        this.update();
    }

    status(what, details = "") {
        if (what === "播放") {
            what = this.media?.encoded ? "编码预览" : "源视频";
            details = "动态显示的帧号受刷新率影响，暂停后可精确定位。";
        }
        this.quality.textContent = what;
        this.quality.title = details || what;
    }

    cancelFrame() {
        this.decoding?.abort();
        clearTimeout(this.prefetch);
        this.frame = null;
        this.frameFailed = false;
        this.image.hidden = true;
        this.video.style.visibility = "";
    }

    seek(seconds) {
        if (!this.info) return;
        if (!this.unplayable) this.video.currentTime = seconds;
        this.showTime(seconds);
    }

    setRate(rate) {
        this.baseRate = clamp(rate, 0.0625, 16);
        this.nextSeek = 0;
        if (this.video.playbackRate !== this.baseRate) this.video.playbackRate = this.baseRate;
    }

    follow(target, now) {
        const video = this.video;
        if (!video.muted || video.seeking) return;
        const drift = target - video.currentTime;
        const gap = Math.abs(drift);
        // Seeking flushes the decoder. Nudge only the silent picture for small errors,
        // and give a large correction time to settle before attempting another one.
        if (gap > Math.max(0.12, 3 / this.info.fps) && now >= this.nextSeek) {
            this.nextSeek = now + 300;
            video.currentTime = target;
            if (video.paused) video.play().catch(() => {});
            return;
        }
        // Use a smaller release threshold so clock jitter doesn't toggle the speed every frame.
        const tolerance = Math.max(0.012, 0.5 / this.info.fps);
        const catchingUp = (video.playbackRate - this.baseRate) * drift > 0;
        const adjust = gap > (catchingUp ? tolerance / 3 : tolerance) ? Math.sign(drift) * 0.05 : 0;
        const rate = clamp(this.baseRate * (1 + adjust), 0.0625, 16);
        if (video.playbackRate !== rate) video.playbackRate = rate;
    }

    showTime(seconds) {
        if (!this.field.matches(":focus")) {
            const number = String(frameAt(this.info, seconds));
            if (this.field.value !== number) this.field.value = number;
        }
    }

    play() {
        // Video composition and requestAnimationFrame are different clocks. Use the actual
        // presentation time for the frame readout when the browser exposes it.
        const presented = (_, { mediaTime }) => {
            if (this.video.paused || !this.info) return;
            this.showTime(mediaTime + 1e-6); // browser timestamps may be rounded to microseconds
            this.frameCallback = this.video.requestVideoFrameCallback(presented);
        };
        const playback = this.video.play();
        this.frameCallback = this.video.requestVideoFrameCallback?.(presented);
        return playback;
    }

    pause() {
        if (this.frameCallback != null) this.video.cancelVideoFrameCallback(this.frameCallback);
        this.frameCallback = null;
        this.video.pause();
    }

    async fetchFrame(number, signal) {
        const cached = this.cache.get(number);
        if (cached) {
            this.cache.delete(number);
            this.cache.set(number, cached);
            return cached;
        }
        const response = await request("frame", { ...this.params, frame: number, version: this.info.version }, signal);
        const blob = await response.blob();
        if (signal.aborted) return;
        const entry = {
            url: URL.createObjectURL(blob), blob,
            tensor: response.headers.get("X-Frame-Source") === "tensor",
        };
        this.cache.set(number, entry);
        // Cap both retained PNG count and bytes. Decoded frames are never kept as a full sequence.
        let bytes = 0;
        for (const item of this.cache.values()) bytes += item.blob.size;
        while (this.cache.size > 1 && (this.cache.size > 5 || bytes > 40 * 1024 * 1024)) {
            const [key, oldest] = this.cache.entries().next().value;
            URL.revokeObjectURL(oldest.url);
            this.cache.delete(key);
            bytes -= oldest.blob.size;
        }
        return entry;
    }

    async exact(seconds) {
        this.cancelFrame();
        this.decoding = new AbortController();
        const { signal } = this.decoding;
        const number = frameAt(this.info, seconds);
        this.status("定位中");
        try {
            const entry = await this.fetchFrame(number, signal);
            if (signal.aborted) return;
            this.image.src = entry.url;
            await this.image.decode();
            if (signal.aborted) return;
            this.image.hidden = false;
            this.video.style.visibility = "hidden";
            const proxy = this.media.encoded && this.params.type === "temp";
            const origin = entry.tensor ? "原张量帧" : proxy ? "编码预览帧" : "源视频帧";
            this.frame = { number, blob: entry.blob, origin };
            this.status(origin, "已定位第 " + number + " 帧 · " + origin + " · RGB PNG");
            // Only prefetch after the user has settled, never during a drag or a run of key repeats.
            if (this.info.width * this.info.height <= 2500000 && number + 1 < this.info.frames) {
                this.prefetch = setTimeout(() => this.fetchFrame(number + 1, signal).catch(() => {}), 450);
            }
        } catch (error) {
            if (signal.aborted) return;
            this.frameFailed = true;
            this.status(this.unplayable ? "无法取帧" : "浏览器近似帧", error.message);
        }
    }
}
