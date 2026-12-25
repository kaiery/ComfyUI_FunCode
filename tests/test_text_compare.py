"""The two STRING inputs and outputs can be tested without ComfyUI or models."""
import json
from pathlib import Path
import unittest

from prompt import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS


NAME = "TextCompareFunCodeNode"
Node = NODE_CLASS_MAPPINGS[NAME]


class TextCompareTests(unittest.TestCase):
    def test_registration_and_ports(self):
        self.assertEqual(NODE_DISPLAY_NAME_MAPPINGS[NAME], "Text Compare FunCode")
        self.assertEqual(Node.CATEGORY, "FunCode/Prompt")
        self.assertTrue(Node.OUTPUT_NODE)
        self.assertIn("文本对比", Node.SEARCH_ALIASES)
        inputs = Node.INPUT_TYPES()["required"]
        self.assertEqual(list(inputs), ["text_a", "text_b"])
        for kind, options in inputs.values():
            self.assertEqual(kind, "STRING")
            self.assertTrue(options["forceInput"])
        self.assertEqual(Node.RETURN_NAMES, tuple(inputs))
        self.assertEqual(Node.RETURN_TYPES, ("STRING", "STRING"))

    def test_originals_and_mapped_results_are_lossless(self):
        results = []
        for a, b in [("", "\t\r\n"), (" 甲\r\n\n😀 ", "<b>乙</b>\n"), ("一致", "一致")]:
            result = getattr(Node(), Node.FUNCTION)(text_a=a, text_b=b)
            self.assertEqual(result["result"], (a, b))
            self.assertEqual(result["ui"]["text_pairs"], [{"a": a, "b": b}])
            results.extend(result["ui"]["text_pairs"])
        self.assertEqual(len(results), 3)

    def test_example_has_no_model_or_downstream_dependency(self):
        path = Path(__file__).resolve().parents[1] / "workflows" / "Text_Compare_FunCode.json"
        workflow = json.loads(path.read_text(encoding="utf-8"))
        a, b, target = workflow["nodes"]
        self.assertEqual([a["type"], b["type"]], ["PrimitiveStringMultiline"] * 2)
        self.assertEqual(target["type"], NAME)
        for i, source in enumerate((a, b)):
            self.assertEqual(workflow["links"][i], [
                target["inputs"][i]["link"], source["id"], 0, target["id"], i, "STRING"
            ])
            self.assertFalse(target["outputs"][i]["links"])
