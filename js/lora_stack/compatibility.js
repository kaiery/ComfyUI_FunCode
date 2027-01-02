// Compare only explicit base fields. Never pass the directory fallback used in previews.
const families = [
    ["sd1", "sd14", "sd15", "sdv1", "sdv15", "stablediffusionv1", "stablediffusionv15"],
    ["sd2", "sd20", "sd21", "sdv2", "sdv21", "stablediffusionv2", "stablediffusionv21"],
    ["sdxl", "sdxl10", "sdxlbase10", "sdxlv10", "stablediffusionxlv1base"],
    ["sd3", "sd3medium", "sd35", "sd35medium", "sd35large", "sd35largeturbo"],
    ["flux1", "flux1d", "flux1s", "flux1dev", "flux1schnell"],
    ["flux2", "flux2dev", "flux2klein", "flux2klein4b", "flux2klein9b"],
    ["qwenimage", "qwenimageedit", "qwenimage2512"],
    ["wan21", "wan22", "wan21t2v", "wan21i2v", "wan22t2v", "wan22i2v"],
];

function family(base) {
    if (typeof base !== "string") return;
    const key = base.trim().toLowerCase().replace(/\/lora$/, "").replace(/[ ._-]/g, "");
    return families.find(group => group.includes(key));
}

export function baseWarning(modelBase, loraBase) {
    const source = family(modelBase);
    const target = family(loraBase);
    return source && target && source !== target
        ? `请核对基础模型 · 主模型 ${modelBase} / LoRA ${loraBase}` : "";
}
