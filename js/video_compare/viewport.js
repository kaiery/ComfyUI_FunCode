import { clamp } from "./timeline.js";
import { layout, plan } from "./composite.js";

const modes = ["wipe", "split", "flip", "heat"];

export class Viewport {
    constructor(view, tracks) {
        this.view = view;
        this.tracks = tracks;
        this.mode = "wipe";
        this.chosen = "a";
        this.divider = 0.5;
        this.x = this.y = 0;
        this.scale = 1;
        const { ui, panel } = view;
        const { stage, handle } = ui;
        for (const name of modes) {
            ui[name].onclick = () => {
                this.mode = name;
                this.stopBlink();
                this.draw();
            };
        }
        for (const name of ["a", "b"]) ui[name].onclick = () => {
            this.stopBlink();
            this.chosen = name;
            this.draw();
        };
        ui.blink.onclick = () => {
            if (this.blink) this.stopBlink();
            else this.blink = setInterval(() => {
                this.chosen = this.chosen === "a" ? "b" : "a";
                this.draw();
            }, 500);
            this.draw();
        };
        ui.axis.onclick = () => {
            this.vertical = !this.vertical;
            panel.classList.toggle("vertical", this.vertical);
            this.draw();
        };
        ui.swap.onclick = () => {
            this.swapped = !this.swapped;
            if (this.mode === "flip") this.chosen = this.chosen === "a" ? "b" : "a";
            this.draw();
        };
        ui.sampling.onchange = () => {
            stage.style.setProperty("--sample", ui.sampling.value);
            this.draw();
        };
        ui.gain.onchange = () => this.draw();
        ui.zoom.onchange = () => this.preset(ui.zoom.value);
        stage.ondblclick = e => {
            if (handle.contains(e.target)) this.divider = 0.5;
            else if (!e.target.closest("button")) this.preset("fit");
            this.draw();
        };
        stage.onpointerdown = e => {
            if (e.button || e.target.closest("button")) return;
            const rect = stage.getBoundingClientRect();
            const line = handle.contains(e.target);
            // Capture on the handle itself so the subsequent dblclick still targets the divider.
            (line ? handle : stage).setPointerCapture(e.pointerId);
            stage.onpointermove = move => {
                if (move.pointerId !== e.pointerId) return;
                if (line) {
                    this.divider = clamp(this.vertical ? (move.clientY - rect.top) / rect.height
                        : (move.clientX - rect.left) / rect.width, 0, 1);
                } else {
                    const [w, h] = this.size(rect.width, rect.height);
                    const [pw, ph] = this.fitted(w, h);
                    this.x += (move.clientX - e.clientX) / (pw * this.scale);
                    this.y += (move.clientY - e.clientY) / (ph * this.scale);
                    e = move;
                }
                this.draw(!line);
            };
        };
        stage.onlostpointercapture = () => {
            stage.onpointermove = null;
            if (this.mode === "heat") this.draw();
        };
        stage.addEventListener("wheel", e => {
            if (!this.tracks.some(t => t.info)) return;
            e.preventDefault();
            e.stopPropagation();
            const rect = stage.getBoundingClientRect();
            const [w, h] = this.size(rect.width, rect.height);
            const [pw, ph] = this.fitted(w, h);
            const next = clamp(this.scale * Math.pow(1.2, -Math.sign(e.deltaY)), 0.1, 32);
            const delta = 1 / next - 1 / this.scale;
            this.x += ((e.clientX - rect.left) % w - w / 2) * delta / pw;
            this.y += ((e.clientY - rect.top) % h - h / 2) * delta / ph;
            this.scale = next;
            ui.zoom.value = next === 1 ? "fit" : "custom";
            this.draw(true);
        }, { passive: false });
        this.observer = new ResizeObserver(() => this.draw());
        this.observer.observe(stage);
        this.draw();
    }

    stopBlink() {
        clearInterval(this.blink);
        this.blink = null;
    }

    preset(value) {
        this.x = this.y = 0;
        this.view.ui.zoom.value = value;
        this.draw();
    }

    size(w, h, mode = this.peek ? "flip" : this.mode) {
        if (mode !== "split" || !this.tracks.every(t => t.info)) return [w, h];
        return this.vertical ? [w, h / 2] : [w / 2, h];
    }

    frame(mode) {
        const { stage, zoom } = this.view.ui;
        const [w, h] = this.size(stage.clientWidth, stage.clientHeight, mode);
        const infos = this.tracks.filter(t => t.info).map(t => t.info);
        if (!infos.length || !w || !h) return null;
        const base = this.tracks.find(t => t.side === zoom.value)?.info;
        let scale = zoom.value === "custom" ? this.scale : Number(zoom.value) || 1;
        if (base) {
            // Compensate for both Comfy's canvas zoom and device pixel ratio.
            this.nativeWidth = stage.getBoundingClientRect().width * window.devicePixelRatio;
            const fit = Math.min(w / base.width, h / base.height);
            scale = 1 / (fit * (this.nativeWidth / stage.clientWidth || 1));
        }
        return layout(infos, w, h, scale, this.x, this.y);
    }

    composition(mode) {
        const frame = this.frame(mode);
        if (frame?.pictures.length !== 2) return null;
        return plan(frame, mode, this.vertical, this.swapped, this.divider);
    }

    fitted(w, h) {
        const ref = this.tracks.find(t => t.info)?.info;
        if (!ref) return [w, h];
        const scale = Math.min(w / ref.width, h / ref.height);
        return [ref.width * scale, ref.height * scale];
    }

    // Both renderers scale ancestors via CSS transforms. ResizeObserver only sees layout
    // sizes, and Nodes 2.0 does not call the classic canvas widget's onDraw.
    watchNativeScale(enabled) {
        if (!enabled) {
            this.transforms?.disconnect();
            this.transforms = null;
            return;
        }
        if (this.transforms) return;
        this.transforms = new MutationObserver(() => {
            const width = this.view.ui.stage.getBoundingClientRect().width * window.devicePixelRatio;
            if (Math.abs(this.nativeWidth - width) > 0.01) this.draw();
        });
        for (let el = this.view.host; el && el !== document.body; el = el.parentElement) {
            this.transforms.observe(el, { attributes: true, attributeFilter: ["style"] });
        }
    }

    draw(constrainPan = false) {
        const { ui } = this.view;
        const { stage, handle, zoom } = ui;
        const pair = this.tracks.every(t => t.info);
        const mode = this.peek ? "flip" : this.mode;
        const heat = pair && mode === "heat" && !ui.heat.disabled;
        const choice = this.peek ? "b" : this.chosen;
        const percent = this.divider * 100 + "%";
        const other = (1 - this.divider) * 100 + "%";
        for (const name of modes) {
            ui[name].setAttribute("aria-pressed", String(this.mode === name));
            if (name !== "heat") ui[name].disabled = !pair;
        }
        ui.gainBox.hidden = !pair || this.mode !== "heat" || ui.heat.disabled;
        ui.gainBox.title = "黑色相同，蓝到红表示差异增大。单通道相差 " +
            Math.ceil(255 / Number(ui.gain.value)) + " 级时达到红色上限。";
        ui.swap.hidden = ui.axis.hidden = !ui.gainBox.hidden;
        ui.axis.disabled = !pair || mode === "flip";
        ui.swap.disabled = !pair;
        ui.swap.setAttribute("aria-pressed", String(!!this.swapped));
        ui.pick.hidden = !(pair && this.mode === "flip" && !this.peek);
        ui.blink.setAttribute("aria-pressed", String(!!this.blink));
        handle.hidden = !(pair && mode === "wipe");
        handle.style.left = this.vertical ? "0" : percent;
        handle.style.top = this.vertical ? percent : "0";
        handle.setAttribute("aria-valuenow", Math.round(this.divider * 100));
        handle.setAttribute("aria-orientation", this.vertical ? "vertical" : "horizontal");
        const ready = this.tracks.filter(t => t.info);
        ui.empty.hidden = !!ready.length;
        const base = this.tracks.find(t => t.side === zoom.value)?.info;
        this.watchNativeScale(!!base);
        for (const t of this.tracks) {
            ui[t.side].setAttribute("aria-pressed", String(t.side === choice));
            zoom.querySelector(`option[value="${t.side}"]`).disabled = !t.info;
            t.pane.hidden = !t.info || heat || (pair && mode === "flip" && t.side !== choice);
        }
        const frame = this.frame(mode);
        if (!frame) return this.onDraw?.(null);
        const { w, h, x, y, pictures } = frame;
        this.scale = frame.scale;
        zoom.querySelector('[value="custom"]').textContent = Math.round(this.scale * 100) + "%";
        // Store the focus point in source coordinates so temporary layout changes (Tab,
        // fullscreen, split) cannot displace it or permanently erase a constrained axis.
        if (constrainPan) {
            this.x = x;
            this.y = y;
        }
        this.onDraw?.(heat ? frame : null);
        stage.classList.toggle("zoom", this.scale > 1);
        for (const [index, track] of ready.entries()) {
            const { pane, picture, side } = track;
            const second = pair && side === (this.swapped ? "a" : "b");
            const after = second && mode === "split";
            let clip = "none";
            if (pair && mode === "wipe") {
                clip = this.vertical
                    ? (second ? `inset(${percent} 0 0 0)` : `inset(0 0 ${other} 0)`)
                    : (second ? `inset(0 0 0 ${percent})` : `inset(0 ${other} 0 0)`);
            }
            Object.assign(pane.style, {
                width: w + "px", height: h + "px", clipPath: clip,
                left: after && !this.vertical ? w + "px" : "0", top: after && this.vertical ? h + "px" : "0",
            });
            const corner = second && mode === "wipe";
            pane.querySelector(".badge").style.inset = corner
                ? (this.vertical ? "auto auto 8px 8px" : "8px 8px auto auto") : "8px auto auto 8px";
            Object.assign(picture.style, {
                width: pictures[index].w + "px", height: pictures[index].h + "px",
                transform: `translate(${(x - 0.5) * 100}%,${(y - 0.5) * 100}%)`,
            });
        }
    }

    dispose() {
        this.stopBlink();
        this.watchNativeScale(false);
        this.observer.disconnect();
    }
}
