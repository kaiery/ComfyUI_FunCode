// Attach only to paired widgets. The standalone nodes retain their own hooks.
export function bindLoader(node, panel, widget, dtype, reset) {
    const picker = widget.modelPicker;
    // Leave enough room for a second line, and give all extra height to the LoRA list.
    const { minWidth, minHeight } = widget.computeLayoutSize();
    const height = Math.max(48, minHeight);
    widget.computeLayoutSize = () => ({ minWidth, minHeight: height, maxHeight: height });
    const linked = name => node.inputs.find(input => input.name === name)?.link != null;
    const component = name => name.toUpperCase() + (linked(name) ? " 已接" : " 未接");
    panel.root.querySelector(".open").append(" LoRA");
    picker.bindStack(base => panel.setModelBase(base), reset);
    if (dtype) {
        const changed = dtype.callback;
        dtype.callback = function (...args) {
            const result = changed?.apply(this, args);
            reset();
            return result;
        };
    }
    return () => {
        const external = linked("model");
        const message = dtype ? "断开后恢复原模型和精度" : component("clip") + " · " + component("vae");
        picker.setExternal(external, message, !external && (linked("clip") || linked("vae")));
        if (dtype) dtype.hidden = external;
    };
}
