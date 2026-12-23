"""Separable resampling from the plate-carree source grid to web mercator.

Both grids are axis-aligned and the transformation between them is separable:
longitude is linear in the mercator x pixel, latitude is a smooth monotonic
function of the mercator y pixel. So an exact reprojection is two 1-D
resampling passes with per-output-sample source coordinates - no approximate
warp grid involved.

Kernel: Catmull-Rom cubic (interpolating, sharp, little ringing). When the
output is coarser than the input along an axis the kernel is widened by the
scale factor, so it also acts as the anti-aliasing filter.
"""
from __future__ import annotations

import numpy as np


def _catmull_rom(t: np.ndarray) -> np.ndarray:
    t = np.abs(t)
    out = np.zeros_like(t)
    m1 = t <= 1.0
    m2 = (t > 1.0) & (t < 2.0)
    out[m1] = (1.5 * t[m1] - 2.5) * t[m1] * t[m1] + 1.0
    out[m2] = ((-0.5 * t[m2] + 2.5) * t[m2] - 4.0) * t[m2] + 2.0
    return out


def _linear(t: np.ndarray) -> np.ndarray:
    return np.clip(1.0 - np.abs(t), 0.0, None)


KERNELS = {"cubic": (_catmull_rom, 2.0), "linear": (_linear, 1.0)}


def axis_weights(coords: np.ndarray, n_src: int, kernel: str = "cubic"):
    """coords: source position (index of pixel centres, float) for every
    output sample. Returns (idx [n_out, K] int32, w [n_out, K] float32)."""
    fn, support = KERNELS[kernel]
    coords = np.asarray(coords, dtype=np.float64)
    if coords.size > 1:
        scale = max(1.0, float(np.max(np.abs(np.diff(coords)))))
    else:
        scale = 1.0
    half = support * scale
    k = int(np.ceil(2.0 * half)) + 1
    first = np.floor(coords - half).astype(np.int64) + 1
    idx = first[:, None] + np.arange(k)[None, :]
    w = fn((idx - coords[:, None]) / scale)
    w /= w.sum(axis=1, keepdims=True)
    idx = np.clip(idx, 0, n_src - 1)
    return idx.astype(np.int32), w.astype(np.float32)


def resample_rows(src: np.ndarray, coords: np.ndarray, kernel: str = "cubic") -> np.ndarray:
    """src [H, W] -> [len(coords), W]."""
    idx, w = axis_weights(coords, src.shape[0], kernel)
    out = np.zeros((idx.shape[0], src.shape[1]), dtype=np.float32)
    for k in range(idx.shape[1]):
        out += src[idx[:, k], :] * w[:, k, None]
    return out


def resample_cols(src: np.ndarray, coords: np.ndarray, kernel: str = "cubic") -> np.ndarray:
    """src [H, W] -> [H, len(coords)]."""
    idx, w = axis_weights(coords, src.shape[1], kernel)
    out = np.zeros((src.shape[0], idx.shape[0]), dtype=np.float32)
    for k in range(idx.shape[1]):
        out += src[:, idx[:, k]] * w[None, :, k]
    return out


def resample_2d(src: np.ndarray, row_coords: np.ndarray, col_coords: np.ndarray, kernel: str = "cubic") -> np.ndarray:
    """src [H, W] float32 -> [len(row_coords), len(col_coords)]. The pass that
    shrinks the data most runs first."""
    if len(row_coords) * src.shape[1] <= src.shape[0] * len(col_coords):
        return resample_cols(resample_rows(src, row_coords, kernel), col_coords, kernel)
    return resample_rows(resample_cols(src, col_coords, kernel), row_coords, kernel)
