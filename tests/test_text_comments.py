import unittest

from prompt import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS


NAME = "TextCommentsFunCodeNode"
Node = NODE_CLASS_MAPPINGS[NAME]


class TextCommentsTests(unittest.TestCase):
    def test_multiline_string(self):
        self.assertIn("Multiline", NODE_DISPLAY_NAME_MAPPINGS[NAME])
        self.assertEqual(Node.CATEGORY, "FunCode/Prompt")
        self.assertEqual(Node.RETURN_TYPES, ("STRING",))
        kind, options = Node.INPUT_TYPES()["required"]["value"]
        self.assertEqual(kind, "STRING")
        self.assertTrue(options["multiline"])
        self.assertFalse(options["dynamicPrompts"])

    def test_whole_lines(self):
        run = getattr(Node(), Node.FUNCTION)
        for source, expected in [
            ("照片写实风格的 Cosplay 人像，\n// 低机位低角度拍摄，\n远景全身人像摄影。", "照片写实风格的 Cosplay 人像，\n远景全身人像摄影。"),
            ("// 首行\n\t// 说明\n甲\n　// 全角缩进\n乙\n  // 尾行", "甲\n乙"),
            ("// \n // 全部注释\n", ""),
            ("甲\r\n// 删除\r\n\r\n乙\r\n", "甲\r\n\r\n乙\r\n"),
            ("\r// 注释\r乙", "\r乙"),
            ("\n\n// 注释\n末尾  \n", "\n\n末尾  \n"),
        ]:
            with self.subTest(source=source):
                self.assertEqual(run(value=source), (expected,))

    def test_trailing_comments(self):
        for source, expected in [
            ("1234 // 567", "1234"),
            ("1234// 567", "1234"),
            ("//文字 // 备注", "//文字"),
            ("  甲\t // 备注 // 继续\r\n// 整行\r\n乙// 尾行", "  甲\r\n乙"),
            ("甲　// 注释\n\n乙  \n", "甲\n\n乙  \n"),
            ("参考 https://example.com/a//b // 备注", "参考 https://example.com/a//b"),
            ("风景// https://example.com", "风景"),
        ]:
            with self.subTest(source=source):
                self.assertEqual(Node().filter_comments(source), (expected,))

    def test_non_comments_round_trip(self):
        for source in ["", "  \n\t\n", "#标签\n#FFCC00\nhttps://example.com/a//b",
                       "//文字\n1234 //567\n1234//567", "//\n//\t文字\n//　文字\n//\u00a0文字",
                       "  文字 / 保留\n/斜杠\n{A|B} 👋\r\n", "甲\r乙\n丙\r\n丁"]:
            self.assertEqual(Node().filter_comments(source), (source,))
