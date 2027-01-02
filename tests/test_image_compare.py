import importlib.util
from pathlib import Path
import unittest

import torch


spec = importlib.util.spec_from_file_location(
    "compare_image", Path(__file__).resolve().parents[1] / "image" / "image_compare_node.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
compose = module.compose


class ComparisonTests(unittest.TestCase):
    def test_order_and_seam(self):
        a = torch.rand((2, 4, 7, 3))
        b = torch.rand_like(a)
        for axis, dim in (("横向", 2), ("竖向", 1)):
            for order, pair in (("AB", (a, b)), ("BA", (b, a))):
                with self.subTest(axis=axis, order=order):
                    out = compose(a, b, axis + " " + order)
                    self.assertTrue(torch.equal(out, torch.cat(pair, dim=dim)))

    def test_different_sizes_keep_a(self):
        a = torch.rand((1, 8, 12, 3))
        b = torch.rand((1, 6, 6, 3))
        for mode, shape, dim in (("横向", (1, 8, 20, 3), 2), ("竖向", (1, 20, 12, 3), 1)):
            for order in ("AB", "BA"):
                out = compose(a, b, mode + " " + order)
                self.assertEqual(out.shape, shape)
                start = 0 if order == "AB" else shape[dim] - a.shape[dim]
                self.assertTrue(torch.equal(out.narrow(dim, start, a.shape[dim]), a))

    def test_batch_pairing_and_mixed_channels(self):
        for na, nb in ((1, 3), (3, 2), (2, 3), (3, 1)):
            a = torch.rand((na, 3, 4, 4))
            b = torch.rand((nb, 3, 4, 3))
            out = compose(a, b, "横向 BA")
            self.assertEqual(out.shape, (max(na, nb), 3, 8, 4))
            for i, row in enumerate(out):
                self.assertTrue(torch.equal(row[:, :4, :3], b[min(i, nb - 1)]))
                self.assertTrue((row[:, :4, 3] == 1).all())
                self.assertTrue(torch.equal(row[:, 4:], a[min(i, na - 1)]))

    def test_transparent_edges(self):
        a = torch.zeros(1, 1, 1, 3)
        b = torch.tensor([[[[1., 0., 0., 1.], [0., 1., 0., 0.]]]])
        expected = torch.tensor([1., 0., 0., .5])
        torch.testing.assert_close(compose(a, b, "竖向 AB")[0, 1, 0], expected)
        up = compose(a.expand(1, 4, 1, 3), b, "横向 AB")[0, 0, 1:]
        self.assertTrue((up[up[:, 3] > 0, :3] == torch.tensor([1, 0, 0])).all())
        self.assertTrue(torch.isfinite(up).all())

    def test_locked_split(self):
        a = torch.ones(1, 5, 1000, 3)
        b = torch.zeros(3, 5, 1000, 4)
        out = compose(a, b, "分割 左右 3500")
        self.assertEqual(out.shape, (3, 5, 1000, 4))
        self.assertTrue((out[:, :, :350] == 1).all())
        self.assertTrue((out[:, :, 350:] == 0).all())
        a = torch.ones(2, 6, 4, 3)
        b = torch.zeros(1, 3, 2, 3)
        out = compose(a, b, "分割 上下 5000")
        self.assertTrue((out[:, :3] == 1).all())
        self.assertTrue((out[:, 3:] == 0).all())
        self.assertTrue((compose(a, b, "分割 左右 0") == 0).all())
        self.assertTrue((compose(a, b, "分割 上下 10000") == 1).all())

    def test_invalid_layout(self):
        a = torch.ones(1, 2, 3, 3)
        b = torch.ones(1, 3, 3, 3)
        for mode in ("分割 左右 10100", "分割 上下 5000", "unknown"):
            with self.assertRaises(ValueError):
                compose(a, b, mode)

    def test_single_and_empty(self):
        batch = torch.rand((2, 4, 7, 3))
        self.assertIs(compose(None, batch, "横向 AB"), batch)
        self.assertIs(compose(batch, None, "横向 AB"), batch)
        self.assertIs(compose(batch[:0], batch, "横向 AB"), batch)
        self.assertIsNone(compose(None, None, "横向 AB"))


if __name__ == "__main__":
    unittest.main()
