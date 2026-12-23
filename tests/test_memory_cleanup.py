"""CPU-only tests. Exercise the real scheduler with tiny in-memory stand-ins for model nodes."""
from copy import deepcopy
import math
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from test_preview_video import make_clip, package, torch
import execution
import nodes
from comfy_execution.graph_utils import ExecutionBlocker
from comfy.model_patcher import ModelPatcher

mem = package.memory.cleanup
node = mem.MemoryCleanupFunCodeNode


class ManagedModelTests(unittest.TestCase):
    def test_small_cpu_model_can_unload_and_reload_with_same_result(self):
        if not mem.mm.cpu_mode() or mem.mm.loaded_models():
            self.skipTest("Only run this test in a fresh CPU test process.")
        device = torch.device("cpu")
        layer = torch.nn.Linear(16, 16)
        patcher = ModelPatcher(layer, device, device)
        self.addCleanup(mem.mm.unload_all_models)
        with torch.inference_mode():
            sample = torch.ones(1, 16)
            expected = layer(sample)
            for _ in range(2):
                mem.mm.load_model_gpu(patcher)
                mem._cleanup(mem.COLLECT, None)
                self.assertIn(patcher, mem.mm.loaded_models())
                self.assertTrue(torch.equal(layer(sample), expected))
                mem._cleanup(mem.UNLOAD, None)
                self.assertEqual(mem.mm.loaded_models(), [])


class Fixtures:
    def setUp(self):
        self.trace = []
        self.queue = SimpleNamespace(get_current_queue_volatile=Mock(return_value=([1], [])), set_flag=Mock())
        self.server = SimpleNamespace(prompt_queue=self.queue, send_sync=Mock(), client_id=None)
        self.enterContext(patch.object(mem.PromptServer, "instance", self.server, create=True))
        self.unload = Mock(side_effect=lambda: self.trace.append("unload"))
        self.interrupt = Mock()
        self.enterContext(patch.object(mem, "mm", SimpleNamespace(
            throw_exception_if_processing_interrupted=self.interrupt,
            unload_all_models=self.unload, soft_empty_cache=lambda: self.trace.append("empty"),
        )))
        self.enterContext(patch.object(mem, "gc", SimpleNamespace(collect=lambda: self.trace.append("collect"))))


class CleanupTests(Fixtures, unittest.TestCase):
    def test_manual_panel_has_native_metadata_and_no_execution_side_effects(self):
        name = "MemoryManagerFunCodeNode"
        panel = package.NODE_CLASS_MAPPINGS[name]
        self.assertEqual(package.NODE_DISPLAY_NAME_MAPPINGS[name], "Memory Manager FunCode")
        self.assertEqual(panel.CATEGORY, "FunCode/Utils")
        self.assertEqual(panel.INPUT_TYPES(), {"required": {}})
        self.assertFalse(panel.OUTPUT_NODE)
        self.assertEqual(panel.RETURN_TYPES, ())
        self.assertEqual(panel().execute(), ())
        self.assertEqual(self.trace, [])
        self.queue.set_flag.assert_not_called()

    def test_registration_and_socket_contract(self):
        self.assertIs(package.NODE_CLASS_MAPPINGS[node.__name__], node)
        info = node.GET_NODE_INFO_V1()
        self.assertEqual(info["category"], "FunCode/Utils")
        self.assertFalse(info["output_node"])
        self.assertTrue(info["is_input_list"])
        self.assertEqual(info["output_is_list"], [True])
        required, optional = info["input"]["required"], info["input"]["optional"]
        self.assertEqual(list(required), ["data"])
        self.assertEqual(list(optional), ["mode"])
        self.assertTrue(optional["mode"][1]["socketless"])
        self.assertEqual(optional["mode"][1]["default"], mem.UNLOAD)
        self.assertFalse(required["data"][1].get("lazy", False))
        self.assertEqual(required["data"][1]["template"], {"template_id": "data", "allowed_types": "*"})
        self.assertEqual(info["output_matchtypes"], ["data"])

    def test_fingerprinting_has_no_effects_and_does_not_cache_cleanup(self):
        for mode in [mem.UNLOAD, mem.COLLECT, mem.FULL]:
            self.assertTrue(math.isnan(node.fingerprint_inputs(mode=[mode])))
        self.assertIs(node.fingerprint_inputs(mode=[mem.PASS]), False)
        with self.assertRaises(ValueError):
            node.fingerprint_inputs(mode=["broken"])
        self.assertEqual(self.trace, [])

    def test_each_execution_cleans_once_for_whole_list(self):
        data = [object(), object()]
        for count in [1, 2]:
            result = node.execute(data=data)
            self.assertEqual(len(result.result), 1)
            self.assertIs(result.result[0], data)
            self.assertEqual(self.trace, ["unload", "collect", "empty"] * count)
        self.queue.set_flag.assert_not_called()

    def test_full_defers_executor_cache_only(self):
        result = node.execute(data=[], mode=[mem.FULL])
        self.assertEqual(result.result[0], [])
        self.assertIn("空闲", result.ui["memory_status"][0])
        self.assertEqual(self.trace, ["unload", "collect", "empty"])
        self.queue.set_flag.assert_called_once_with("free_memory", True)

    def test_mixed_video_image_latent_and_audio_are_not_copied_or_flattened(self):
        video = make_clip()
        parts = video.get_components()
        latent = {"samples": torch.ones(2, 4, 8, 8)}
        for expected in [video, parts.images, latent, parts.audio, None, 0, False, "text"]:
            wrapped, = node.execute(data=[expected], mode=[mem.PASS]).result
            self.assertEqual(len(wrapped), 1)
            self.assertIs(wrapped[0], expected)
        self.assertEqual(self.trace, [])

    def test_cache_only_and_pass_through(self):
        mem._cleanup(mem.PASS, self.queue)
        self.queue.get_current_queue_volatile.assert_not_called()
        self.assertEqual(self.trace, [])
        mem._cleanup(mem.COLLECT, self.queue)
        self.assertEqual(self.trace, ["collect", "empty"])
        self.queue.set_flag.assert_not_called()

    def test_concurrent_queue_or_missing_full_reset_support_fail_before_cleanup(self):
        self.queue.get_current_queue_volatile.return_value = ([1, 2], [])
        with self.assertRaisesRegex(RuntimeError, "多个工作流"):
            node.execute(data=[1], mode=[mem.UNLOAD])
        with self.assertRaisesRegex(RuntimeError, "任务队列"):
            mem._cleanup(mem.FULL, None)
        self.assertEqual(self.trace, [])
        self.queue.set_flag.assert_not_called()

    def test_interrupts_and_errors_propagate_without_recording_success(self):
        self.interrupt.side_effect = [InterruptedError, None, InterruptedError]
        for _ in range(2):
            with self.assertRaises(InterruptedError):
                node.execute(data=[1], mode=[mem.FULL])
        self.assertEqual(self.trace, ["unload", "collect", "empty"])
        self.queue.set_flag.assert_not_called()
        self.interrupt.side_effect = None
        self.unload.side_effect = RuntimeError("unload failed")
        with self.assertRaisesRegex(RuntimeError, "unload failed"):
            node.execute(data=[1], mode=[mem.FULL])
        self.queue.set_flag.assert_not_called()


def make_graph(mode=mem.UNLOAD):
    return {
        "A": {"class_type": "ProbeSource", "inputs": {"label": "A"}},
        "clean": {"class_type": node.__name__, "inputs": {"mode": mode, "data": ["A", 0]}},
        "sink": {"class_type": "ProbeSink", "inputs": {"data": ["clean", 0]}},
    }


class SchedulerTests(Fixtures, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        super().setUp()
        trace = self.trace
        payload = self.payload = [object(), object(), object()]
        outputs = self.outputs = []

        class Source:
            FUNCTION = "get"
            RETURN_TYPES = ("IMAGE",)
            OUTPUT_IS_LIST = (True,)

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"label": ("STRING",)}}

            def get(self, label):
                trace.append(label)
                return ([ExecutionBlocker(None)] if label == "blocked" else payload,)

        class Sink:
            FUNCTION = "save"
            OUTPUT_NODE = True
            INPUT_IS_LIST = True
            RETURN_TYPES = ()

            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"data": ("IMAGE",)}, "optional": {"label": ("STRING",)}}

            def save(self, data, label=None):
                trace.append("sink")
                outputs.append(data)
                return ()

        self.enterContext(patch.dict(nodes.NODE_CLASS_MAPPINGS, {
            node.__name__: node, "ProbeSource": Source, "ProbeSink": Sink,
        }))

    def executor(self, cache=execution.CacheType.CLASSIC):
        return execution.PromptExecutor(self.server, cache_type=cache,
                                        cache_args={"ram": 0.1, "ram_inactive": 0.1, "lru": 16})

    async def submit(self, executor, graph, target="sink", expect_success=True):
        run = await executor.execute_async(deepcopy(graph), str(id(graph)), execute_outputs=[target])
        self.assertEqual(run.success, expect_success, str(run.status_messages)[-1000:])
        return run

    async def test_real_execution_order_lists_and_repeated_prompts(self):
        for cache in execution.CacheType:
            with self.subTest(cache=cache.name):
                self.trace.clear()
                engine = self.executor(cache)
                graph = make_graph()
                await self.submit(engine, graph)
                self.assertEqual(self.trace, ["A", "unload", "collect", "empty", "sink"])
                self.assertEqual(self.outputs[-1], self.payload)
                self.trace.clear()
                await self.submit(engine, graph)
                self.assertEqual(self.trace.count("unload"), 1)
                self.assertEqual(self.trace[-1], "sink")

    async def test_multiple_serial_cleanup_nodes(self):
        graph = make_graph()
        graph["clean2"] = {"class_type": node.__name__, "inputs": {"data": ["clean", 0], "mode": mem.COLLECT}}
        graph["sink"]["inputs"] = {"data": ["clean2", 0]}
        await self.submit(self.executor(), graph)
        self.assertEqual(self.trace, ["A", "unload", "collect", "empty", "collect", "empty", "sink"])
        self.assertEqual(self.outputs, [self.payload])

    async def test_two_consumers_share_one_cleanup(self):
        graph = make_graph()
        graph["other"] = deepcopy(graph["sink"])
        # Distinct consumers must not collapse to one cached node.
        graph["other"]["inputs"]["label"] = "second"
        del graph["clean"]["inputs"]["mode"]
        run = await self.executor().execute_async(graph, "fork", execute_outputs=["sink", "other"])
        self.assertTrue(run.success)
        self.assertEqual(self.trace, ["A", "unload", "collect", "empty", "sink", "sink"])
        self.assertEqual(self.outputs, [self.payload, self.payload])

    async def test_unused_path_does_not_clean(self):
        graph = make_graph()
        graph["sink"]["inputs"] = {"data": ["A", 0]}
        await self.submit(self.executor(), graph)
        self.assertEqual(self.trace, ["A", "sink"])

    async def test_blocked_input_does_not_trigger_cleanup_or_consumer(self):
        graph = make_graph()
        graph["A"]["inputs"]["label"] = "blocked"
        await self.submit(self.executor(), graph)
        self.assertEqual(self.trace, ["blocked"])

    async def test_cleanup_failure_prevents_consumer(self):
        self.unload.side_effect = RuntimeError("unload failed")
        with self.assertLogs(level="ERROR"):
            run = await self.submit(self.executor(), make_graph(mem.FULL), expect_success=False)
        self.assertIn("unload failed", str(run.status_messages))
        self.assertEqual(self.trace, ["A"])
        self.queue.set_flag.assert_not_called()

    async def test_pass_through_skips_cleanup(self):
        await self.submit(self.executor(), make_graph(mem.PASS))
        self.assertEqual(self.trace, ["A", "sink"])
        self.assertEqual(self.outputs, [self.payload])
        self.queue.set_flag.assert_not_called()
