import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { MemoryMonitor, change } from "./memory_manager/monitor.js";
import { upgradeSerialNodes } from "./memory_manager/workflow.js";

const manager = "MemoryManagerFunCodeNode";
const cleanup = "MemoryCleanupFunCodeNode";
const monitor = new MemoryMonitor(async (path, options = {}) => {
    const response = await api.fetchApi(path, { cache: "no-store", signal: AbortSignal.timeout(8000), ...options });
    if (!response.ok) throw new Error(String(response.status));
    if (path !== "/free") return response.json();
});

function gauge(id, label) {
    return `<div class="gauge" id="${id}">
        <div class="line"><strong>${label}</strong><span>—</span><b>—</b></div>
        <meter min="0" max="100" value="0" aria-label="${label}"></meter>
    </div>`;
}

function paint(row, memory) {
    const gib = n => (n / 1024 ** 3).toFixed(1);
    row.querySelector("span").textContent = memory ? gib(memory.used) + " / " + gib(memory.total) + " GiB" : "—";
    row.querySelector("b").textContent = memory ? memory.percent + "%" : "—";
    const meter = row.querySelector("meter");
    meter.value = memory?.percent ?? 0;
    meter.style.setProperty("--fill", meter.value >= 90 ? "#df6565" : meter.value >= 75 ? "#d89635" : "#3bad89");
}

const tag = "funcode-memory-panel";
class MemoryPanel extends HTMLElement {
    constructor() {
        super();
        const root = this.attachShadow({ mode: "open" });
        root.innerHTML = `
            <link rel="stylesheet" href="${new URL("./memory_manager/panel.css", import.meta.url).href}">
            <section>
                <div class="line">
                    <select aria-label="查看设备" title="切换显示设备，清理操作对整个服务生效"></select>
                    <button id="refresh" type="button" title="刷新用量" aria-label="刷新用量">
                        <svg viewBox="0 0 24 24"><path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/></svg>
                    </button>
                </div>
                ${gauge("gpu", "显存")}${gauge("ram", "内存")}
                <button id="unload" type="button" title="卸载本服务各设备上的模型，保留节点执行缓存">
                    <svg viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5"/></svg>
                    卸载模型
                </button>
                <button id="full" type="button" title="卸载模型并重置执行缓存，下次运行可能需要重新计算">
                    <svg viewBox="0 0 24 24"><path d="m3 7 9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"/></svg>
                    卸载模型并清除缓存
                </button>
                <div class="line bottom"><output aria-live="polite"></output>
                    <label title="每 2 秒更新一次"><input type="checkbox">自动刷新</label>
                </div>
            </section>`;
        const $ = s => root.querySelector(s);
        this.select = $("select");
        this.toggle = $("input");
        this.status = $("output");
        this.select.onchange = () => {
            this.node.properties.device = this.select.value;
            this.update(monitor);
        };
        this.toggle.onchange = () => {
            this.node.properties.auto_refresh = this.toggle.checked;
            monitor.schedule(true);
        };
        $("#refresh").onclick = () => monitor.refresh();
        $("#unload").onclick = () => monitor.free(false);
        $("#full").onclick = () => monitor.free(true);
        for (const name of ["pointerdown", "mousedown", "click", "dblclick", "keydown", "keyup"]) {
            root.addEventListener(name, e => e.stopPropagation());
        }
    }

    get auto() { return this.node.properties.auto_refresh !== false; }
    connectedCallback() { monitor.add(this); }
    disconnectedCallback() { monitor.remove(this); }

    update({ value, busy, message, error, delta }) {
        const devices = value?.devices ?? [];
        const ids = value ? JSON.stringify(devices.map(d => [d.id, d.name])) : "";
        if (ids !== this.ids) {
            this.ids = ids;
            this.select.replaceChildren(...(devices.length ? devices.map(d => new Option(d.name, d.id))
                : [new Option(value ? "系统内存 · 无独立显存" : "系统资源", "")]));
        }
        this.select.disabled = devices.length < 2;
        const device = devices.find(d => d.id === this.node.properties.device) ?? devices[0];
        this.select.value = device?.id ?? "";
        this.toggle.checked = this.auto;
        const root = this.shadowRoot;
        paint(root.getElementById("gpu"), device?.memory);
        paint(root.getElementById("ram"), value?.ram);
        for (const button of root.querySelectorAll("button")) button.disabled = busy;
        const text = delta ? change(delta.before, delta.after, device?.id) : message || error || (value ? "就绪" : "读取中…");
        this.status.textContent = this.status.title = text;
        this.status.dataset.state = busy ? "busy" : error || message ? "warn" : "ready";
    }
}
if (!customElements.get(tag)) customElements.define(tag, MemoryPanel);

function addPanel(node, name, element, { height, margin = 0, minWidth = 0 }) {
    const widget = node.addDOMWidget(name, "funcode_" + name, element, {
        serialize: false, hideOnZoom: false, margin, getMinHeight: () => height, getMaxHeight: () => height,
    });
    widget.serialize = false;
    widget.computeLayoutSize = () => ({ minWidth, minHeight: height, maxHeight: height });
}

app.registerExtension({
    name: "FunCode.Memory",
    beforeConfigureGraph(workflow) {
        let changed = false;
        for (const graph of [workflow, ...(workflow.definitions?.subgraphs ?? [])]) {
            if (upgradeSerialNodes(graph)) changed = true;
        }
        if (changed) app.extensionManager?.toast?.add({
            severity: "warn", summary: "Memory Cleanup FunCode",
            detail: "已切换到单路串联。原加载支路改为直连，等待依赖已移除，请核对连线后另存。",
            life: 8000,
        });
    },
    loadedGraphNode(node) {
        // 84 was the default height with the status row. Keep custom sizes.
        if (node.comfyClass === cleanup && node.size[1] === 84) {
            node.setSize([node.size[0], node.computeSize()[1]]);
        }
    },
    nodeCreated(node) {
        if (node.comfyClass === manager) {
            node.isVirtualNode = true;
            node.addProperty("auto_refresh", true, "boolean");
            node.addProperty("device", "", "string");
            const panel = document.createElement(tag);
            panel.node = node;
            addPanel(node, "memory_manager", panel, { height: 232, margin: 8, minWidth: 245 });
            node.setSize([340, 242]);
            return;
        }
        if (node.comfyClass !== cleanup) return;
        let status;
        const executed = node.onExecuted;
        node.onExecuted = function (output) {
            const result = executed?.apply(this, arguments);
            const message = output?.memory_status?.[0];
            if (!message) return result;
            if (!status) {
                status = document.createElement("div");
                status.className = "funcode-cleanup-status";
                status.style.cssText = "box-sizing:border-box;min-width:0;font:12px/22px system-ui;color:var(--fg-color,#ddd);opacity:.84;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                // Nodes 2.0 already insets the DOM widget on both sides.
                if (!globalThis.LiteGraph?.vueNodesMode) status.style.paddingInline = "12px";
                // LiteGraph adds widget padding to minWidth. Let the title and mode set the width.
                addPanel(this, "memory_status", status, { height: 22 });
                this.setSize([this.size[0], Math.max(this.size[1], this.computeSize()[1])]);
            }
            status.title = status.textContent = "上次 · " + message;
            return result;
        };
        const [minWidth, height] = node.computeSize();
        node.setSize([Math.max(248, minWidth), height]);
    },
});
