"""Synchronous, dependency-ordered cleanup for ComfyUI workflows."""

import gc
import logging

import comfy.model_management as mm
from comfy_api.latest import io
from server import PromptServer


UNLOAD = "卸载模型"
FULL = "卸载模型并清除缓存"
COLLECT = "仅回收空闲缓存"
PASS = "仅透传"
MODES = [UNLOAD, FULL, COLLECT, PASS]


def _mode(value):
    # INPUT_IS_LIST also wraps the non-connectable dropdown in a list.
    if isinstance(value, (list, tuple)) and len(value) == 1:
        value = value[0]
    if value not in MODES:
        raise ValueError("未知的内存清理模式")
    return value


def _cleanup(mode, queue):
    if mode == PASS:
        return "仅透传 · 未清理"
    if queue is not None:
        current = getattr(queue, "get_current_queue_volatile", None) or queue.get_current_queue
        running, _ = current()
        if len(running) > 1:
            raise RuntimeError("有多个工作流同时执行，已阻止全局清理。请使用单工作流执行或选择「仅透传」。")
    if mode == FULL and queue is None:
        raise RuntimeError("当前环境没有 ComfyUI 任务队列，无法登记执行缓存清理。请改用「卸载模型」。")

    mm.throw_exception_if_processing_interrupted()
    if mode != COLLECT:
        mm.unload_all_models()
    gc.collect()
    mm.soft_empty_cache()
    mm.throw_exception_if_processing_interrupted()
    if mode == FULL:
        # PromptExecutor.reset() is illegal during an active run. The core
        # consumes free_memory (which also requests unloading) at queue idle.
        queue.set_flag("free_memory", True)
        return "已卸载模型 · 执行缓存待空闲清理"
    return "已回收空闲缓存" if mode == COLLECT else "已执行模型卸载"


class MemoryCleanupFunCodeNode(io.ComfyNode):
    DISPLAY_NAME = "Memory Cleanup FunCode"

    @classmethod
    def define_schema(cls):
        data = io.MatchType.Template("data")
        return io.Schema(
            node_id=cls.__name__, display_name=cls.DISPLAY_NAME, category="FunCode/Utils",
            search_aliases=["内存清理", "显存清理", "卸载模型", "释放显存", "unload models", "free vram"],
            description="串入工作流。收到上游数据后同步清理，再将数据原样交给下游。只约束这条连线。",
            inputs=[
                io.MatchType.Input("data", template=data, display_name="输入",
                                   tooltip="接入图像、潜空间、视频、模型或其他数据。"),
                io.Combo.Input("mode", options=MODES.copy(), default=UNLOAD, optional=True,
                               socketless=True, display_name="操作",
                               tooltip="卸载模型：下次用到时按需载入显存，可复用执行缓存。\n"
                                       "卸载模型并清除缓存：队列空闲后再次卸载并重置执行缓存。\n"
                                       "仅回收空闲缓存：不主动卸载模型。\n"
                                       "仅透传：不做清理，原样输出。"),
            ],
            outputs=[io.MatchType.Output(template=data, id="output", display_name="输出", is_output_list=True)],
            is_input_list=True, not_idempotent=True,
        )

    @classmethod
    def fingerprint_inputs(cls, mode=UNLOAD, **kwargs):
        # Pure cache key: never unload at validation / graph planning time.
        return False if _mode(mode) == PASS else float("nan")

    @classmethod
    def execute(cls, data, mode=UNLOAD):
        # INPUT_IS_LIST runs once for the whole input. The matching list output
        # preserves normal single values, tensor batches and Comfy lists alike.
        server = getattr(PromptServer, "instance", None)
        status = _cleanup(_mode(mode), getattr(server, "prompt_queue", None))
        logging.info("[Memory Cleanup FunCode] %s", status)
        return io.NodeOutput(data, ui={"memory_status": [status]})
