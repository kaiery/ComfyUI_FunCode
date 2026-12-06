import { registerNodeParameterHelp } from "./node_info_dialog.js";

registerNodeParameterHelp("AutoImageRegistration", "自动图像配准 · 参数说明", {
    image_reference: "参考图",
    image_target: "目标图",
    enabled: "启用配准",
    method: "配准方式",
    registration_size: "配准工作分辨率",
    ecc_threshold: "最低 ECC 置信度",
    local_grid_size: "局部网格密度",
    max_global_shift: "最大整体位移",
    max_local_shift: "最大局部位移",
    strength: "校正强度",
});
