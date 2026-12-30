"""python -m unittest discover -s tests   (from tools/avatar-build; needs no MakeHuman data)"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from selv_avatar import bottom_details as details  # noqa: E402
from selv_avatar.bottoms import SKIRT_V, Skin, cut_short, ladder, loops, tethers, turned  # noqa: E402
from selv_avatar.cloth import Cloth  # noqa: E402
from selv_avatar.drape import simulate  # noqa: E402


def tube(rows=10, cols=24, r=0.2, tall=0.5):
    a = np.linspace(-np.pi, np.pi, cols, endpoint=False)
    y = np.linspace(tall, 0, rows + 1)
    G, Y = np.meshgrid(a, y)
    V = np.stack([np.sin(G) * r, Y, np.cos(G) * r], axis=2).reshape(-1, 3)
    i = np.arange((rows + 1) * cols).reshape(rows + 1, cols)
    p, q, s, t = i[:-1], np.roll(i, -1, 1)[:-1], i[1:], np.roll(i, -1, 1)[1:]
    T = np.concatenate([np.stack([p, s, q], 2).reshape(-1, 3), np.stack([q, s, t], 2).reshape(-1, 3)])
    u = (G.ravel() + np.pi) / (2 * np.pi)
    u = np.where((np.ptp(u[T], axis=1) > 0.5)[:, None] & (u[T] < 0.5), u[T] + 1, u[T])
    return Cloth(V, T), Skin.corners(T, np.stack([u, 1 - V[:, 1][T] / tall], axis=2))


class Patterns(unittest.TestCase):
    def test_uv_seam_splits_vertices_but_not_the_cloth(self):
        c, s = tube()
        self.assertEqual(len(s.of), len(c.V) + 11)
        np.testing.assert_array_equal(s.of[s.tris], c.T)

    def test_open_edges_are_whole_loops(self):
        c, _ = tube()
        self.assertEqual(sorted(len(l) for l in loops(c.T)), [24, 24])

    def test_cutting_short_leaves_a_level_hem_and_matching_uvs(self):
        c, s = tube()
        c, s = cut_short(c, s, c.V[:, 1] - 0.23)
        self.assertAlmostEqual(c.V[:, 1].min(), 0.23, 6)
        self.assertEqual(len(loops(c.T)), 2)
        np.testing.assert_allclose(1 - c.V[s.of][:, 1] / 0.5, s.uv[:, 1], atol=1e-5)

    def test_turned_edges_add_thickness_inside(self):
        c, s = tube()
        n = len(c.V)
        t, ts = turned(c, s)
        self.assertEqual(len(t.V), n + 6 * 24)
        self.assertLessEqual(np.hypot(t.V[n:, 0], t.V[n:, 2]).max(), 0.2 + 1e-6)
        np.testing.assert_array_equal(ts.of[ts.tris], t.T)

    def test_skirt_sheet_keeps_waist_and_hem_to_scale_at_any_length(self):
        for length in (0.4, 0.9):
            down = np.linspace(0, length, 200)
            v = ladder(down, length - down, SKIRT_V)
            self.assertTrue((np.diff(v) > 0).all())
            self.assertAlmostEqual(float(ladder(0.1, length - 0.1, SKIRT_V)), 0.15, 6)
            self.assertAlmostEqual(float(ladder(length - 0.05, 0.05, SKIRT_V)), 0.9, 6)


class Hanging(unittest.TestCase):
    def test_tethered_cloth_does_not_stretch(self):
        class Air:
            def sample(self, X):
                return np.ones(len(X)), np.zeros_like(X)

        c, _ = tube(rows=30)
        held = c.V[:, 1] > 0.49
        X = simulate(c.V, c.T, c.V, Air(), gap=0.005, steps=150, inv_mass=np.where(held, 0.0, 1.0), tether=tethers(c.V, held))
        self.assertGreater(X[:, 1].min(), -0.01)
        np.testing.assert_array_equal(X[held], c.V[held])


class Marks(unittest.TestCase):
    def test_label_and_pocket_emblem_are_painted_out(self):
        k = details.SIZE / 1600
        img = np.full((details.SIZE, details.SIZE, 3), 0.5)
        x0, y0, x1, y1 = (int(v * details.SIZE) for v in details.LABEL[0])
        img[y0 + 5:y1 - 5, x0 + 5:x1 - 5] = 1.0
        for line, _, _ in details.PATCHES[:2]:
            for (ax, ay), (bx, by) in zip(line[:-1], line[1:]):
                for t in np.linspace(0, 1, 400):
                    img[int((ay + (by - ay) * t) * k), int((ax + (bx - ax) * t) * k)] = 1.0
        out = details.Denim.clean(img)
        self.assertLess(np.abs(out - 0.5).max(), 0.02)


if __name__ == "__main__":
    unittest.main()
