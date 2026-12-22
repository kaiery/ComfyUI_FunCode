import { render } from "./composite.js";

// Comfy also imports nested .js files on the page. Only install the handler
// when this module is loaded as our dedicated worker.
if (typeof DedicatedWorkerGlobalScope !== "undefined" && self instanceof DedicatedWorkerGlobalScope) {
    self.onmessage = async ({ data: { spec, images, smooth, gain, png } }) => {
        const canvas = new OffscreenCanvas(spec.width, spec.height);
        try {
            render(canvas, spec, images, smooth, gain);
            if (png) self.postMessage(await canvas.convertToBlob({ type: "image/png" }));
            else {
                const bitmap = canvas.transferToImageBitmap();
                self.postMessage(bitmap, [bitmap]);
            }
        } catch (error) {
            self.postMessage({ error: error.message });
        } finally {
            for (const image of images) image.close();
            canvas.width = canvas.height = 0;
        }
    };
}

// One job in flight per renderer. The player skips live frames while busy,
// and explicit downloads have their own short-lived renderer.
export class Raster {
    async run(spec, images, smooth, gain, png = false) {
        if (!this.fallback && typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined"
            && typeof createImageBitmap !== "undefined") {
            const copies = await Promise.allSettled(images.map(image => createImageBitmap(image)));
            const bitmaps = copies.map(c => c.value);
            try {
                if (this.disposed) return null;
                if (bitmaps.some(image => !image)) throw new Error("无法复制画面");
                const worker = this.worker ??= new Worker(import.meta.url, { type: "module" });
                const result = await new Promise((resolve, reject) => {
                    this.cancel = () => resolve(null);
                    worker.onmessage = e => resolve(e.data);
                    worker.onmessageerror = reject;
                    worker.onerror = e => { e.preventDefault(); reject(e); };
                    worker.postMessage({ spec, images: bitmaps, smooth, gain, png }, bitmaps);
                });
                if (result?.error) throw new Error(result.error);
                return result;
            } catch {
                // Some browsers restrict module workers or video snapshots.
                this.worker?.terminate();
                this.worker = null;
                this.fallback = true;
            } finally {
                this.cancel = null;
                for (const bitmap of bitmaps) bitmap?.close();
            }
        }
        if (this.disposed) return null;
        const canvas = document.createElement("canvas");
        render(canvas, spec, images, smooth, gain);
        if (!png) return canvas;
        try {
            const result = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
            if (!result) throw new Error("PNG 编码失败，请缩小导出范围");
            return result;
        } finally {
            canvas.width = canvas.height = 0;
        }
    }

    dispose() {
        this.disposed = true;
        this.cancel?.();
        this.worker?.terminate();
    }
}
