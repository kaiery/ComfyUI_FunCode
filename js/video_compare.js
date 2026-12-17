import { app } from "../../scripts/app.js";
import { openVideoGallery } from "./preview_video_gallery.js";
import { keepGalleryFiles, mediaFile as localMedia, rememberVersion } from "./gallery_sources.js";
import { ComparePlayer } from "./video_compare/player.js";

const TYPE = "VideoCompareFunCodeNode";
const sides = ["a", "b"];
const RESIZE_CORNER = 16;

app.registerExtension({
    name: "FunCode." + TYPE,
    nodeCreated(node) {
        if (node.comfyClass !== TYPE) return;
        const player = new ComparePlayer();
        const link = side => node.inputs?.find(input => input.name === "video_" + side)?.link ?? null;
        const slots = sides.map(side => {
            const file = node.widgets.find(w => w.name === "file_" + side);
            const track = player.tracks.find(t => t.side === side);
            track.onVersion = version => {
                if (link(side) == null) rememberVersion(file, version);
            };
            const gallery = node.addWidget("button", "Open Gallery " + side.toUpperCase(), null, () => {
                if (link(side) == null) openVideoGallery(node, file);
            }, { serialize: false });
            gallery.serialize = false;
            const callback = file.callback;
            file.callback = function (...args) {
                const result = callback?.apply(this, args);
                if (node.graph && link(side) == null) player.setSource(side, localMedia(file.value));
                return result;
            };
            return { side, file, gallery };
        });
        keepGalleryFiles(node, slots.map(slot => slot.file));
        const widget = node.addDOMWidget("compare", "funcode_video_compare", player.view.host, {
            serialize: false, hideOnZoom: false, margin: 0,
            getMinHeight: () => 265,
            onDraw(w) {
                // Classic checks widget hits before resizing. Keep its hit box short,
                // but paint the player across the full node. Nodes 2.0 owns its layout.
                w.width = Math.max(1, node.size[0] - RESIZE_CORNER);
                const { host } = player.view;
                if (!host.style.width) host.style.width = `calc(100% + ${RESIZE_CORNER}px)`;
            },
        });
        widget.serialize = false;
        widget.computeLayoutSize = () => ({ minWidth: 320, minHeight: 265 });
        node.setSize([Math.max(530, node.size[0]), Math.max(560, node.size[1])]);
        let removed = false;
        function sync() {
            if (removed || !node.graph) return;
            for (const slot of slots) {
                const { side, file, gallery } = slot;
                const current = link(side);
                if (slot.link === current) continue;
                const connected = current != null;
                const before = node.computeSize()[1];
                file.disabled = gallery.disabled = file.hidden = gallery.hidden = connected;
                const after = node.computeSize()[1];
                if (before !== after && slot.link !== undefined) {
                    node.setSize([node.size[0], Math.max(after, node.size[1] + after - before)]);
                }
                slot.link = current;
                player.setSource(side, connected ? null : localMedia(file.value), connected);
            }
            node.setDirtyCanvas(true, true);
        }
        const initial = requestAnimationFrame(sync);
        const onConnectionsChange = node.onConnectionsChange;
        node.onConnectionsChange = function (type, slot, ...args) {
            const result = onConnectionsChange?.call(this, type, slot, ...args);
            if (type === 1) queueMicrotask(sync);
            return result;
        };
        const onExecuted = node.onExecuted;
        node.onExecuted = function (output) {
            const result = onExecuted?.apply(this, arguments);
            sync();
            for (const { side, file } of slots) {
                const media = output?.compare_videos?.find(item => item.side === side);
                if (link(side) != null) {
                    player.setSource(side, media?.type === "temp" ? media : null, true);
                } else if (media?.type === "input" || media?.type === "output") {
                    player.setSource(side, localMedia(file.value));
                }
            }
            return result;
        };
        const onRemoved = node.onRemoved;
        node.onRemoved = function () {
            removed = true;
            cancelAnimationFrame(initial);
            player.dispose();
            return onRemoved?.apply(this, arguments);
        };
    },
});
