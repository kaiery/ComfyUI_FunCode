import { app } from "../../scripts/app.js";
import { registerNodeParameterHelp, showNodeInfo } from "./node_info_dialog.js";

const NODE_TYPE = "SmartTilePlannerFunCodeNode";

app.registerExtension({
    name: `FunCode.${NODE_TYPE}`,
    nodeCreated(node) {
        if (node.comfyClass !== NODE_TYPE) return;

        let latestPlan;
        const details = node.addWidget("button", "分块详情", null, () => {
            const text = document.createElement("div");
            text.style.whiteSpace = "pre-line";
            text.textContent = latestPlan?.details ?? "运行工作流后可查看分块详情。";
            showNodeInfo("智能分块详情", text);
        }, { serialize: false });
        details.serialize = false;

        // Graph widgets remain visible without DOM widget overlays.
        const fields = [
            ["输出图片尺寸", "image_size"], ["最终分块尺寸", "tile_size"], ["行列数", "layout"],
        ].map(([label, key]) => {
            const widget = node.addWidget("text", label, "待执行", null, { serialize: false, read_only: true });
            widget.serialize = false;
            widget.onClick = () => {};
            return [key, widget];
        });

        const originalOnExecuted = node.onExecuted;
        node.onExecuted = function (output) {
            originalOnExecuted?.apply(this, arguments);
            const plan = output?.tile_plan?.at(-1);
            if (!plan) return;
            latestPlan = plan;
            for (const [key, widget] of fields) widget.value = plan[key];
            this.setDirtyCanvas(true, true);
        };
    },
});

registerNodeParameterHelp(NODE_TYPE, "智能分块规划 · 参数说明", {
    image: "待分块图像",
    candidate_size: "候选分块尺寸",
    overlap: "预设重叠",
    steps: "单块采样步数（可选）",
});
