// /system_stats includes process arguments. Keep only the resource counters.
function counter(total, free) {
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) return null;
    const available = Math.max(0, Math.min(total, free));
    return { total, free: available, used: total - available, percent: Math.round((1 - available / total) * 100) };
}

export function stats(raw) {
    const ram = counter(raw?.system?.ram_total, raw?.system?.ram_free);
    if (!ram) throw new Error("无法读取内存用量");
    const devices = [];
    for (const d of raw.devices ?? []) {
        // CPU and Metal report the same pool as system RAM.
        if (d.type === "cpu" || d.type === "mps") continue;
        const index = d.index ?? devices.length;
        const name = String(d.name || d.type).replace(/^[\w]+:\d+\s*/, "").split(" : ")[0];
        devices.push({ id: d.type + ":" + index, name: "GPU " + index + " · " + name,
            memory: counter(d.vram_total, d.vram_free) });
    }
    return { ram, devices };
}

export function change(before, after, id) {
    if (!before || !after) return "已提交请求，请查看最新用量";
    const gpu = sample => sample.devices.find(d => d.id === id)?.memory;
    const showGPU = gpu(before) && gpu(after);
    const bytes = showGPU ? gpu(after).free - gpu(before).free : after.ram.free - before.ram.free;
    const label = showGPU ? "可用显存" : "可用内存";
    if (Math.abs(bytes) < 1024 ** 2) return label + "无明显变化";
    const large = Math.abs(bytes) >= 1024 ** 3;
    return label + (bytes > 0 ? "增加 " : "减少 ") + (Math.abs(bytes) / 1024 ** (large ? 3 : 2))
        .toFixed(large ? 2 : 0) + (large ? " GiB" : " MiB");
}

export function freeOptions(full) {
    return {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(full ? { unload_models: true, free_memory: true } : { unload_models: true }),
    };
}

// Share polling and the busy guard across all instances on this page.
export class MemoryMonitor {
    constructor(request) {
        this.request = request;
        this.views = new Set();
        this.visibility = () => this.schedule(true);
    }

    add(view) {
        if (!this.views.size) document.addEventListener("visibilitychange", this.visibility);
        this.views.add(view);
        view.update(this);
        if (!this.busy) this.refresh();
    }

    remove(view) {
        this.views.delete(view);
        if (!this.views.size) {
            document.removeEventListener("visibilitychange", this.visibility);
            clearTimeout(this.poll);
        }
    }

    notify() {
        for (const view of this.views) view.update(this);
    }

    get auto() {
        return !document.hidden && [...this.views].some(view => view.auto);
    }

    schedule(immediate = false) {
        clearTimeout(this.poll);
        if (this.busy || !this.auto) return;
        this.poll = setTimeout(() => this.refresh(), immediate ? 0 : 2000);
    }

    refresh() {
        if (this.pending) return this.pending;
        this.pending = this.request("/system_stats").then(stats).then(value => {
            this.value = value;
            this.error = "";
            return value;
        }).catch(() => {
            this.value = null;
            this.error = "用量读取失败，请刷新";
            return null;
        }).finally(() => {
            this.pending = null;
            this.notify();
            this.schedule();
        });
        return this.pending;
    }

    async free(full) {
        if (this.busy) return;
        this.busy = true;
        clearTimeout(this.poll);
        clearTimeout(this.fade);
        this.delta = null;
        this.message = "正在提交…";
        this.notify();
        let accepted = false;
        try {
            const before = await this.refresh();
            await this.request("/free", freeOptions(full));
            accepted = true;
            // The API acknowledges a flag, not completion. Never claim that
            // a specific number of bytes was freed by this request alone.
            while (this.views.size) {
                const queue = await this.request("/prompt");
                const remaining = queue?.exec_info?.queue_remaining;
                if (!Number.isFinite(remaining)) throw new Error("队列状态不可用");
                this.message = remaining ? "已提交，等待队列空闲" : "已提交，正在更新用量…";
                this.notify();
                await new Promise(resolve => setTimeout(resolve, remaining ? 2000 : 1200));
                if (!this.views.size) break;
                if (remaining) {
                    if (this.auto) await this.refresh();
                    continue;
                }
                const after = await this.refresh();
                this.message = "";
                if (after) this.delta = { before, after };
                break;
            }
        } catch {
            this.message = accepted ? "已提交，无法确认队列状态" : "未确认请求，请检查连接";
        } finally {
            this.busy = false;
            this.notify();
            this.schedule();
            this.fade = setTimeout(() => {
                this.message = "";
                this.delta = null;
                this.notify();
            }, 3000);
        }
    }
}
