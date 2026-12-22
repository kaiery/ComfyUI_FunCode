import { createView, icon } from "./view.js";
import { Viewport } from "./viewport.js";
import { Track } from "./track.js";
import { Inspection } from "./inspection.js";
import { clamp, clock, frameAt, frameTime, timeline } from "./timeline.js";

export class ComparePlayer {
    constructor() {
        this.view = createView();
        const { ui, host, panel, settings } = this.view;
        this.ui = ui;
        this.tracks = ["a", "b"].map(side => new Track(ui, side, () => this.refresh()));
        this.viewport = new Viewport(this.view, this.tracks);
        this.inspection = new Inspection(this);
        this.time = 0;
        this.playId = 0;
        this.audio = "";
        this.loop = false;
        this.playing = false;
        this.marks = {};
        this.focus = () => panel.focus({ preventScroll: true });

        ui.play.onclick = () => this.toggle();
        ui.previous.onclick = () => this.step(-1);
        ui.next.onclick = () => this.step(1);
        ui.first.onclick = () => this.seek(this.line.start);
        ui.last.onclick = () => this.seek(this.line.last);
        ui.progress.oninput = () => this.seek(Number(ui.progress.value), false);
        ui.progress.onchange = () => { this.precise(); this.focus(); };
        ui.speed.onchange = () => this.setRates();
        ui.audio.onclick = () => {
            const choices = ["", ...this.ready.map(t => t.side)];
            this.audio = choices[(choices.indexOf(this.audio) + 1) % choices.length];
            this.applyAudio();
        };
        ui.loop.onclick = () => this.toggleLoop();
        ui.in.onclick = () => this.mark("in");
        ui.out.onclick = () => this.mark("out");
        ui.clear.onclick = () => { this.marks = {}; this.loop = false; this.updateLoop(); };
        ui.sync.onchange = () => this.refresh(true);
        const changeOffset = value => {
            ui.offset.value = Math.trunc(Number(value) || 0);
            this.refresh(true);
        };
        ui.minus.onclick = () => changeOffset(Number(ui.offset.value) - 1);
        ui.plus.onclick = () => changeOffset(Number(ui.offset.value) + 1);
        ui.reset.onclick = () => changeOffset(0);
        ui.offset.onchange = () => changeOffset(ui.offset.value);
        ui.settings.onclick = () => this.showSettings(settings.hidden);
        ui.close.onclick = () => this.showSettings(false);
        ui.full.onclick = () => this.fullscreen();
        host.onfullscreenchange = () => {
            const full = document.fullscreenElement === host;
            ui.full.innerHTML = icon(full ? "exit" : "full");
            ui.full.title = full ? "退出全屏 (Esc)" : "全屏 (F)";
            this.focus();
        };
        for (const track of this.tracks) {
            track.field.onchange = () => {
                const n = clamp(Math.trunc(Number(track.field.value)), 0, track.info.frames - 1);
                const t = this.line;
                if (!t?.valid) return;
                const target = t.toTimeline(track.side, frameTime(track.info, n));
                this.focus();
                this.seek(target);
            };
        }
        this.bindEvents();
        this.refresh();
    }

    bindEvents() {
        const { panel, ui, settings } = this.view;
        // Keep traffic inside this widget. Do not register global graph shortcuts.
        for (const name of ["pointerdown", "mousedown", "click", "dblclick", "wheel", "pointerup"]) {
            panel.addEventListener(name, e => e.stopPropagation());
        }
        panel.addEventListener("pointerdown", e => {
            if (!settings.contains(e.target) && !ui.settings.contains(e.target)) this.showSettings(false);
            if (!ui.exports.contains(e.target) && !ui.capture.contains(e.target)) this.inspection.close();
            if (!e.target.closest("select,input,button")) this.focus();
        });
        panel.addEventListener("click", e => {
            if (e.target.closest("button")) this.focus();
        });
        panel.addEventListener("change", e => {
            if (e.target.matches("select")) this.focus();
        });
        panel.addEventListener("keydown", e => {
            e.stopPropagation();
            if (!ui.exports.hidden && e.key === "Escape") {
                this.inspection.close();
                this.focus();
                return;
            }
            if (e.target.matches("input[type=number],select")) {
                if (e.key === "Enter" && e.target.matches("input")) this.focus();
                return;
            }
            if (e.altKey || e.ctrlKey || e.metaKey) return;
            const key = e.key.toLowerCase();
            if (key === "escape" && !settings.hidden) return this.showSettings(false);
            if (key === "f") {
                e.preventDefault();
                if (!e.repeat) this.fullscreen();
                return;
            }
            if (!this.line?.valid) return;
            if (key === "tab" && this.line.pair && ui.exports.hidden && !e.shiftKey && e.target === panel) {
                e.preventDefault();
                this.viewport.peek = true;
                this.viewport.draw();
                return;
            }
            if (![" ", "arrowleft", "arrowright", "i", "o", "l"].includes(key)) return;
            e.preventDefault();
            if (key.startsWith("arrow")) this.step((key === "arrowleft" ? -1 : 1) * (e.shiftKey ? 10 : 1));
            else if (!e.repeat) {
                if (key === " ") this.toggle();
                if (key === "l") this.toggleLoop();
                if (key === "i" || key === "o") this.mark(key === "i" ? "in" : "out");
            }
        });
        const release = () => {
            if (this.viewport.peek) {
                this.viewport.peek = false;
                this.viewport.draw();
            }
        };
        panel.addEventListener("keyup", e => {
            e.stopPropagation();
            if (e.key === "Tab") release();
        });
        panel.addEventListener("focusout", release);
        this.release = release;
        window.addEventListener("blur", release);
    }

    showSettings(open) {
        if (open) this.inspection.close();
        this.view.settings.hidden = !open;
        this.ui.settings.setAttribute("aria-pressed", String(open));
    }

    async fullscreen() {
        const host = this.view.host;
        try {
            if (document.fullscreenElement === host) await document.exitFullscreen();
            else await host.requestFullscreen();
        } catch {
            this.notice("当前窗口不允许全屏，请放大节点。");
        }
    }

    setSource(side, media, connected = false) {
        this.stop();
        this.viewport.stopBlink();
        this.viewport.preset("fit");
        this.time = 0;
        this.ui.offset.value = 0;
        this.marks = {};
        const track = this.tracks.find(t => t.side === side);
        if (media) track.load(media);
        else track.clear(connected);
        this.refresh();
    }

    get ready() {
        return this.tracks.filter(t => t.info);
    }

    refresh(resetLoop = false) {
        this.stop();
        const { ui, tracks } = this;
        if (resetLoop) this.marks = {};
        const [a, b] = tracks.map(t => t.info);
        const hadPair = this.line?.pair;
        const line = this.line = timeline(a, b, ui.sync.value, Number(ui.offset.value));
        const enabled = !!line?.valid;
        ui.stage.classList.toggle("no-overlap", !!line && !enabled);
        const unsupported = this.ready.some(t => t.unplayable);
        for (const id of ["first", "previous", "play", "next", "last", "in", "out", "progress", "loop", "audio"]) {
            ui[id].disabled = !enabled;
        }
        for (const track of tracks) track.field.disabled = !enabled;
        for (const id of ["sync", "offset", "minus", "plus", "reset"]) ui[id].disabled = !line?.pair;
        ui.play.disabled = !enabled || unsupported;
        ui.capture.disabled = !enabled;
        ui.heat.disabled = !enabled || !line.pair;
        this.viewport.draw();
        this.applyAudio();
        this.updateLoop();
        if (!enabled) {
            ui.now.textContent = ui.total.textContent = clock(0);
            ui.track.style.setProperty("--played", "0%");
            ui.progress.value = ui.progress.min;
            ui.empty.querySelector("span").textContent = tracks.some(t => t.media)
                ? "请查看下方视频状态" : "连接 VIDEO 或打开图库选片";
            this.notice(line ? "两路无重叠区间，请复位 B 偏移" : "");
            return;
        }
        if (unsupported) {
            this.notice("浏览器无法播放此编码，可逐帧检查");
        } else if (!hadPair && a && b && Math.abs(a.width / a.height - b.width / b.height) > 0.001) {
            this.notice("宽高比不同，已按原比例居中", 3000);
        } else {
            this.notice();
        }
        ui.progress.min = line.start;
        ui.progress.max = line.last;
        ui.total.textContent = clock(line.end);
        this.seek(this.time);
    }

    notice(text = "", duration = 0) {
        // Playback and sync changes leave the current hint's deadline alone.
        // A replacement message or unloading either source cancels it immediately.
        if (!text && this.noticeTimer != null && this.line?.pair) return;
        clearTimeout(this.noticeTimer);
        this.ui.notice.textContent = text;
        this.ui.notice.hidden = !text;
        this.noticeTimer = duration ? setTimeout(() => {
            this.noticeTimer = null;
            this.notice();
        }, duration) : null;
    }

    applyAudio() {
        const ready = this.ready;
        const audible = ready.find(t => t.side === this.audio);
        if (!audible) this.audio = "";
        this.leader = audible ?? ready[0];
        // Restore the nominal rate before a previously muted follower becomes audible.
        this.setRates();
        for (const t of this.tracks) t.video.muted = t.side !== this.audio;
        this.ui.audio.innerHTML = icon(this.audio ? "sound" : "mute") + this.audio.toUpperCase();
    }

    playbackTime() {
        return this.line.toTimeline(this.leader.side, this.leader.video.currentTime);
    }

    setRates() {
        if (!this.line?.valid) return;
        for (const t of this.ready) {
            t.setRate(Number(this.ui.speed.value) * this.line.rate(t.side));
        }
    }

    mark(key) {
        if (!this.line?.valid) return;
        const { master, end } = this.line;
        if (key === "in") {
            this.marks.in = this.time;
            if (this.marks.out <= this.time) delete this.marks.out;
        } else {
            this.marks.out = Math.min(end, frameTime(master, frameAt(master, this.time) + 1));
            if (this.marks.in >= this.marks.out) delete this.marks.in;
        }
        this.loop = true;
        this.updateLoop();
    }

    toggleLoop() {
        this.loop = !this.loop;
        this.updateLoop();
    }

    updateLoop() {
        const { line, marks, ui } = this;
        ui.loop.setAttribute("aria-pressed", String(this.loop));
        ui.marks.hidden = !line?.valid || (marks.in == null && marks.out == null);
        ui.bounds.textContent = "";
        if (!line?.valid) return;
        this.from = marks.in ?? line.start;
        this.to = marks.out ?? line.end;
        ui.bounds.textContent = clock(this.from) + " – " + clock(this.to) + (this.loop ? " · 循环中" : "");
        ui.marks.style.left = (this.from - line.start) / (line.end - line.start) * 100 + "%";
        ui.marks.style.width = (this.to - this.from) / (line.end - line.start) * 100 + "%";
    }

    step(delta) {
        this.seek(this.line.jump(frameAt(this.line.master, this.time) + delta));
    }

    display(time) {
        this.time = time;
        this.ui.now.textContent = clock(time);
        this.ui.progress.value = time;
        const fraction = (time - this.line.start) / (this.line.end - this.line.start);
        this.ui.track.style.setProperty("--played", fraction * 100 + "%");
    }

    seek(time, precise = true) {
        if (!this.line?.valid) return;
        this.stop();
        const { line } = this;
        this.display(clamp(time, line.start, line.last));
        for (const t of this.ready) {
            t.seek(line.time(t.side, this.time));
            t.status("播放");
        }
        this.inspection.update();
        if (precise) this.precise();
    }

    precise() {
        clearTimeout(this.pending);
        for (const t of this.ready) t.status("定位中");
        const id = this.playId;
        this.pending = setTimeout(() => {
            for (const t of this.ready) {
                t.exact(this.line.time(t.side, this.time)).then(() => {
                    if (this.playId === id) this.inspection.update();
                });
            }
        }, 55);
    }

    stop() {
        clearTimeout(this.pending);
        cancelAnimationFrame(this.animation);
        this.playId++;
        this.playing = false;
        this.inspection.close();
        for (const t of this.tracks) {
            t.pause();
            t.cancelFrame();
        }
        this.ui.play.innerHTML = icon("play");
        this.ui.play.setAttribute("aria-pressed", "false");
    }

    toggle() {
        if (this.ui.play.disabled) return;
        if (this.playing) {
            this.seek(this.playbackTime());
            return;
        }
        const outside = this.time < this.from || this.time >= this.to - 1e-6;
        this.play(this.loop && outside ? this.from : this.time >= this.line.last ? this.line.start : this.time);
    }

    async play(start) {
        this.seek(start, false);
        const id = this.playId;
        const tracks = this.ready;
        this.playing = true;
        this.inspection.update();
        this.ui.play.innerHTML = icon("pause");
        this.ui.play.setAttribute("aria-pressed", "true");
        this.setRates();
        this.notice();
        try {
            await Promise.all(tracks.map(t => t.play()));
        } catch (error) {
            if (this.playId !== id) return;
            this.seek(start);
            this.notice("播放失败 · " + error.message);
            return;
        }
        const tick = (now = performance.now()) => {
            if (this.playId !== id) return;
            const time = this.playbackTime();
            if (time >= (this.loop ? this.to : this.line.end) || this.leader.video.ended) {
                if (this.loop) this.play(this.from);
                else this.seek(this.line.last);
                return;
            }
            this.display(time);
            for (const t of tracks) {
                if (t.frameCallback == null) t.showTime(t.video.currentTime);
                if (t !== this.leader) t.follow(this.line.time(t.side, time), now);
            }
            this.inspection.tick(now);
            this.animation = requestAnimationFrame(tick);
        };
        tick();
    }

    dispose() {
        this.stop();
        clearTimeout(this.noticeTimer);
        this.inspection.clearHeat();
        this.viewport.dispose();
        window.removeEventListener("blur", this.release);
        for (const t of this.tracks) t.clear();
    }
}
