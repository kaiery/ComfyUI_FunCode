"""Preview two independent IMAGE batches using ComfyUI's temporary image storage."""


class ImageCompareFunCodeNode:
    CATEGORY = "FunCode/Image"
    DESCRIPTION = "移动鼠标对比左侧 A 和右侧 B。两路可独立切换批次，单独接入一路时显示完整图像。"
    SEARCH_ALIASES = ["图像对比", "图片对比", "对比图像", "Image Compare", "A/B"]
    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "compare"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "optional": {"image_a": ("IMAGE",), "image_b": ("IMAGE",)}}

    def compare(self, image_a=None, image_b=None):
        from nodes import PreviewImage

        preview = PreviewImage()
        result = {}
        for side, batch in (("a", image_a), ("b", image_b)):
            images = []
            if batch is not None and len(batch):
                images = preview.save_images(batch, f"funcode.compare.{side}")["ui"]["images"]
            result[f"{side}_images"] = images
        return {"ui": result}
