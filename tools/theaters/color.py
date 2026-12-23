"""Sentinel-2 surface reflectance -> natural-looking display RGB.

Input is the WorldCover RGBNIR composite (uint16, reflectance = DN * 1e-4,
bands red / green / blue / nir, 0 = nodata). The pipeline is

  1. sea treatment, on the source grid, in reflectance (treat_sea):
       * open sea beyond the product's coastal buffer has no data: it is filled
         with a smooth extrapolation of the measured deep-sea reflectance
       * measured deep, dark water (which in an annual median composite is
         mostly compositing noise: hard-edged blotches) is pulled towards the
         same smooth field; everything near the shore and every bright
         shallow / turbid water structure is left untouched
       * real sea fades into the fill over a short distance before a nodata
         edge, so the straight edges of the product's blocks do not show
  2. tone curve with highlight compression (bright sand, snow and bare rock
     are compressed smoothly instead of clipped), a gamma that opens up dark
     vegetation and keeps deep water dark blue instead of black, and a mild
     saturation increase (tone_curve) - still on the source grid
  3. after reprojection: mild local contrast (large-radius unsharp mask on
     luminance) and a light sharpening (finish)

All spatial parameters are in metres, so every decimation / zoom level gets
the same look.
"""
from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np
from scipy import ndimage

import resample
import wcsource

REFL_SCALE = 1.0e-4


# --------------------------------------------------------------------------
# parameters
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class Look:
    # tone curve: the formula of Sentinel Hub's custom script "Sentinel-2 L2A True Color Optimized"
    # (https://github.com/sentinel-hub/custom-scripts/tree/main/sentinel-2/l2a_optimized),
    # CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), rewritten in Python with
    # other settings. `_curve` and `tone_curve` below stay under that licence.
    # Reflectance `mid_refl` maps to mid-grey in linear light, `max_refl` to 1
    mid_refl: float = 0.11
    max_refl: float = 3.0
    gamma: float = 1.9
    g_off: float = 0.01
    # per-band gains applied to reflectance (red, green, blue)
    gain: tuple = (1.0, 1.0, 1.0)
    # black point subtracted from reflectance (red, green, blue)
    black: tuple = (0.0, 0.0, 0.0)
    saturation: float = 1.3
    # local contrast: unsharp mask on luminance over land, radius in metres
    local_radius_m: float = 400.0
    local_amount: float = 0.25
    # sharpening: unsharp mask on luminance, radius in metres (skipped where
    # that is below a third of a pixel, i.e. on the coarser zoom levels)
    sharp_radius_m: float = 8.0
    sharp_amount: float = 0.35


@dataclass(frozen=True)
class SeaParams:
    nir_max: float = 0.06          # water: NIR reflectance below this ...
    ndwi_min: float = -0.1         # ... and (green - nir) / (green + nir) above this ...
    red_max: float = 0.8           # ... and red below this x max(green, blue): dark lava,
                                   # bare rock and brown shadow are grey or reddish
    nir_sure: float = 0.025        # or simply NIR below this (also catches brown, tannin-stained water)
    min_sea_km2: float = 3.0       # smaller water bodies are not "sea"
    shore_sigma_m: float = 120.0   # width of the untouched strip along the shore
    edge_sigma_m: float = 150.0    # fade to the fill before a nodata edge
    smooth_sigma_m: float = 60.0   # pre-smoothing for the brightness tests
    strength: float = 0.9          # how far deep water is pulled to the smooth field
    rel_lo: float = 1.2            # brighter than lo x field: start protecting ...
    rel_hi: float = 1.6            # ... fully protected above hi x field
    abs_lo: float = 1.6            # same against the theater's deep-sea reference
    abs_hi: float = 2.5
    far_sigma_m: float = 500.0     # beyond roughly 1.5 km from land the four protection
    far_factor: float = 2.0        # thresholds above are multiplied by this
    # soft lower bound for the reflectance of sea pixels (red, green, blue):
    # keeps very dark water dark blue instead of black
    floor: tuple = (0.0, 0.016, 0.028)
    floor_soft: float = 0.004
    field_sigmas_m: tuple = (800.0, 3000.0, 12000.0, 48000.0)
    field_weights: tuple = (1.0, 1e-2, 1e-4, 1e-6)


DEFAULT_LOOK = Look()
DEFAULT_SEA = SeaParams()


def with_overrides(obj, **kw):
    kw = {k: (tuple(v) if isinstance(v, list) else v) for k, v in kw.items()}
    return replace(obj, **kw)


# --------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------
def to_reflectance(dn: np.ndarray) -> np.ndarray:
    return dn.astype(np.float32) * REFL_SCALE


def valid_mask(dn: np.ndarray) -> np.ndarray:
    """Nodata is 0 in all four bands (single bands do reach 0 over dark water)."""
    return (dn != 0).any(axis=0)


def pixel_size_m(decim: int, lat: float):
    """(dy, dx) metres of one source pixel at decimation `decim`."""
    deg = 1.0 / (wcsource.PX_PER_DEG // decim)
    return deg * 110950.0, deg * 111320.0 * float(np.cos(np.radians(lat)))


def smoothstep(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    t = np.clip((x - lo) / (hi - lo), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _block_reduce(a: np.ndarray, f: int) -> np.ndarray:
    """Block mean by factor f (edge-padded to a multiple of f)."""
    if f == 1:
        return a
    h, w = a.shape
    ph, pw = (-h) % f, (-w) % f
    if ph or pw:
        a = np.pad(a, ((0, ph), (0, pw)), mode="edge")
    return a.reshape(a.shape[0] // f, f, a.shape[1] // f, f).mean(axis=(1, 3), dtype=np.float32)


def _expand(a: np.ndarray, f: int, shape) -> np.ndarray:
    """Inverse of _block_reduce by bilinear interpolation, exactly aligned."""
    if f == 1:
        return a
    rows = (np.arange(shape[0]) + 0.5) / f - 0.5
    cols = (np.arange(shape[1]) + 0.5) / f - 0.5
    return resample.resample_2d(a, rows, cols, "linear")


def blur_m(a: np.ndarray, sigma_m: float, px_m) -> np.ndarray:
    """Gaussian blur with sigma in metres on a grid with pixel size px_m
    (dy, dx). Large sigmas are computed on a block-reduced copy."""
    sy, sx = sigma_m / px_m[0], sigma_m / px_m[1]
    if max(sy, sx) < 0.35:
        return a.astype(np.float32, copy=True)
    f = int(max(1, min(sy, sx) // 3))
    small = _block_reduce(a.astype(np.float32, copy=False), f)
    small = ndimage.gaussian_filter(small, (sy / f, sx / f), mode="nearest", truncate=3.0)
    return _expand(small, f, a.shape)


# --------------------------------------------------------------------------
# sea model: smooth deep-sea reflectance field + where the sea is
# --------------------------------------------------------------------------
class SeaModel:
    """Built once per theater from the coarsest overview over a wide context
    area; sampled for every window that is rendered."""

    DECIM = 16

    def __init__(self, src: wcsource.Source, bounds, focus_bounds=None, params: SeaParams = DEFAULT_SEA, log=print):
        self.params = p = params
        w, s, e, n = bounds
        dn, self.x0, self.y0 = src.read(w, s, e, n, self.DECIM)
        self.ppd = wcsource.PX_PER_DEG // self.DECIM
        lat_mid = 0.5 * (s + n)
        self.px_m = px_m = pixel_size_m(self.DECIM, lat_mid)
        refl = to_reflectance(dn)
        valid = valid_mask(dn)
        water = valid & _water_test(refl, p)
        # sea = large connected regions of (water or nodata)
        cand = water | ~valid
        lab, nlab = ndimage.label(cand)
        min_px = p.min_sea_km2 * 1e6 / (px_m[0] * px_m[1])
        if nlab:
            sizes = np.bincount(lab.ravel(), minlength=nlab + 1)
            keep = sizes >= min_px
            keep[0] = False
            sea = keep[lab]
        else:
            sea = np.zeros_like(cand)
        self.sea = sea
        land = ~sea
        land_blur = blur_m(land.astype(np.float32), 400.0, px_m)
        deep = sea & valid & (land_blur < 0.02)
        g = refl[1]
        # deep-sea reference: dark end of the offshore water near the theater
        focus = deep
        if focus_bounds is not None:
            fw, fs, fe, fn = focus_bounds
            c0 = int((fw + 180.0) * self.ppd) - self.x0
            c1 = int((fe + 180.0) * self.ppd) - self.x0
            r0 = int((90.0 - fn) * self.ppd) - self.y0
            r1 = int((90.0 - fs) * self.ppd) - self.y0
            fmask = np.zeros_like(deep)
            fmask[max(r0, 0):max(r1, 0), max(c0, 0):max(c1, 0)] = True
            if (deep & fmask).sum() > 500:
                focus = deep & fmask
        if focus.sum() < 50:
            focus = sea & valid
        if focus.sum() < 50:
            self.g_ref = 0.03
            med = np.array([0.012, 0.03, 0.045, 0.004], dtype=np.float32)
        else:
            self.g_ref = float(np.percentile(g[focus], 20))
            dark_focus = focus & (g < 1.5 * self.g_ref)
            med = np.array([np.median(refl[c][dark_focus]) for c in range(4)], dtype=np.float32)
        self.median = med
        dark = deep & (g < p.abs_hi * self.g_ref)
        f0 = self._field(refl, dark, med)
        dark2 = dark & (g < 1.3 * f0[1]) & (g > 0.5 * f0[1])
        self.field = self._field(refl, dark2 if dark2.sum() > 100 else dark, med)
        self.n_deep = int(dark2.sum())
        log(f"  [sea] context {refl.shape[2]}x{refl.shape[1]} px, sea share {sea.mean():.2f}, "
            f"deep samples {self.n_deep}, deep-sea reference green {self.g_ref:.4f}, "
            f"median deep reflectance R/G/B/NIR {med[0]:.4f}/{med[1]:.4f}/{med[2]:.4f}/{med[3]:.4f}")

    def _field(self, refl, mask, med):
        p = self.params
        m = mask.astype(np.float32)
        num = np.zeros_like(refl)
        den = np.zeros(refl.shape[1:], dtype=np.float32)
        for sigma, wgt in zip(p.field_sigmas_m, p.field_weights):
            den += wgt * blur_m(m, sigma, self.px_m)
            for c in range(refl.shape[0]):
                num[c] += wgt * blur_m(refl[c] * m, sigma, self.px_m)
        eps = 1e-9
        out = np.empty_like(refl)
        for c in range(refl.shape[0]):
            out[c] = (num[c] + eps * med[c]) / (den + eps)
        return out

    def sample(self, x0: int, y0: int, shape, decim: int):
        """Field [4, H, W] and sea-region weight [H, W] (0..1) for a window on
        the global grid at decimation `decim` with origin (x0, y0)."""
        f = self.DECIM / decim
        rows = (y0 + np.arange(shape[0]) + 0.5) / f - 0.5 - self.y0
        cols = (x0 + np.arange(shape[1]) + 0.5) / f - 0.5 - self.x0
        field = np.stack([resample.resample_2d(self.field[c], rows, cols, "linear") for c in range(4)])
        sea = resample.resample_2d(self.sea.astype(np.float32), rows, cols, "linear")
        return field, sea


def _water_test(refl: np.ndarray, p: SeaParams) -> np.ndarray:
    """Spectral water test followed by a small majority filter, so single
    noisy pixels neither punch holes into the sea nor speckle the land."""
    r, g, b, nir = refl[0], refl[1], refl[2], refl[3]
    raw = (nir < p.nir_max) & ((g - nir) > p.ndwi_min * (g + nir)) & (r < p.red_max * np.maximum(g, b))
    raw |= nir < p.nir_sure
    return ndimage.gaussian_filter(raw.astype(np.float32), 1.5, mode="nearest") > 0.5


def treat_sea(refl: np.ndarray, valid: np.ndarray, x0: int, y0: int, decim: int, lat: float,
              model: SeaModel, params: SeaParams = DEFAULT_SEA, stats: dict | None = None):
    """refl [4, H, W] on the global grid (origin x0, y0, decimation decim).
    Returns (treated red / green / blue reflectance [3, H, W], sea mask
    [H, W] float32: 1 where the pixel is sea or filled open sea)."""
    p = params
    px_m = pixel_size_m(decim, lat)
    field, sea_w = model.sample(x0, y0, valid.shape, decim)
    nodata = ~valid
    # sea = every water body of this window that touches the model's sea region
    water = valid & _water_test(refl, p)
    lab, nlab = ndimage.label(water)
    keep = np.zeros(nlab + 1, dtype=bool)
    keep[np.unique(lab[water & (sea_w > 0.5)])] = True
    keep[0] = False
    sea = keep[lab]
    del lab, water
    out = refl[:3].copy()

    # 1. holes in the land: fill from the valid neighbours
    hole = nodata & (sea_w < 0.5)
    if hole.any():
        v = valid.astype(np.float32)
        todo = hole.copy()
        for sigma_px in (1.5, 4.0, 12.0, 40.0):
            den = ndimage.gaussian_filter(v, sigma_px, mode="nearest")
            ok = todo & (den > 0.05)
            if ok.any():
                for c in range(3):
                    num = ndimage.gaussian_filter(refl[c] * v, sigma_px, mode="nearest")
                    out[c][ok] = num[ok] / den[ok]
                todo &= ~ok
            if not todo.any():
                break
        for c in range(3):
            out[c][todo] = field[c][todo]

    # 2. weights
    open_nodata = nodata & ~hole
    landf = (valid & ~sea).astype(np.float32)
    w_shore = 1.0 - smoothstep(blur_m(landf, p.shore_sigma_m, px_m), 0.01, 0.08)
    seaf = sea.astype(np.float32)
    den = blur_m(seaf, p.smooth_sigma_m, px_m)
    g_s = blur_m(refl[1] * seaf, p.smooth_sigma_m, px_m) / np.maximum(den, 1e-3)
    # far from land only strong brightness anomalies count as real structure
    far = 1.0 - smoothstep(blur_m(landf, p.far_sigma_m, px_m), 0.002, 0.05)
    mult = 1.0 + (p.far_factor - 1.0) * far
    rel = g_s / np.maximum(field[1], 1e-4) / mult
    w_rel = 1.0 - smoothstep(rel, p.rel_lo, p.rel_hi)
    w_abs = 1.0 - smoothstep(g_s / mult, p.abs_lo * model.g_ref, p.abs_hi * model.g_ref)
    w = p.strength * w_shore * w_rel * w_abs
    if open_nodata.any():
        w_edge = smoothstep(blur_m(open_nodata.astype(np.float32), p.edge_sigma_m, px_m), 0.02, 0.5)
        w = np.maximum(w, w_edge)
    w = np.where(sea, w, 0.0).astype(np.float32)
    w[open_nodata] = 1.0
    sea_all = sea | open_nodata
    for c in range(3):
        out[c] = out[c] * (1.0 - w) + field[c] * w
        if p.floor[c] > 0:
            k = p.floor_soft
            v = out[c][sea_all]
            out[c][sea_all] = p.floor[c] + k * np.logaddexp(0.0, (v - p.floor[c]) / k)
    if stats is not None:
        stats["nodata_px"] = int(nodata.sum())
        stats["sea_px"] = int(sea.sum())
        stats["regularised_px"] = int((w > 0.4).sum() - open_nodata.sum())
    return out, sea_all.astype(np.float32)


# --------------------------------------------------------------------------
# tone
# --------------------------------------------------------------------------
def _curve(a: np.ndarray, look: Look) -> np.ndarray:
    """Rational contrast curve with highlight compression, then gamma. Input
    reflectance, output linear display value 0..1."""
    t = look.mid_refl / look.max_refl
    ar = np.clip(a / look.max_refl, 0.0, 1.0)
    lin = ar * (ar * t - 1.0) / (ar * (2.0 * t - 1.0) - t)
    g0 = look.g_off ** look.gamma
    return ((lin + look.g_off) ** look.gamma - g0) / ((1.0 + look.g_off) ** look.gamma - g0)


def _srgb_encode(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(c, 1.0 / 2.4) - 0.055)


def tone_curve(refl_rgb: np.ndarray, look: Look = DEFAULT_LOOK) -> np.ndarray:
    """Pointwise part: reflectance [3, H, W] -> sRGB-encoded float32 0..1."""
    out = np.empty(refl_rgb.shape, dtype=np.float32)
    for i in range(3):
        out[i] = _curve((refl_rgb[i] - look.black[i]) * look.gain[i], look)
    if look.saturation != 1.0:  # in linear light around the mean, as Sentinel Hub does
        avg = out.mean(axis=0) * (1.0 - look.saturation)
        out = np.clip(avg[None] + out * look.saturation, 0.0, 1.0)
    return _srgb_encode(out).astype(np.float32)


def finish(enc: np.ndarray, px_m: float, look: Look = DEFAULT_LOOK, sea_w: np.ndarray | None = None) -> np.ndarray:
    """Spatial part on the final grid: encoded float [3, H, W] -> uint8
    [H, W, 3]. px_m is the ground size of one pixel; sea_w (0..1) switches the
    local contrast off over water and keeps the sea out of the land's local
    mean, so there is no halo along the coast."""
    do_local = look.local_amount > 0
    do_sharp = look.sharp_amount > 0 and look.sharp_radius_m / px_m >= 0.35
    if do_local or do_sharp:
        luma = 0.2126 * enc[0] + 0.7152 * enc[1] + 0.0722 * enc[2]
        new = luma.copy()
        if do_local:
            if sea_w is None:
                new += look.local_amount * (luma - blur_m(luma, look.local_radius_m, (px_m, px_m)))
            else:
                land_w = 1.0 - np.clip(sea_w, 0.0, 1.0)
                den = blur_m(land_w, look.local_radius_m, (px_m, px_m))
                base = blur_m(luma * land_w, look.local_radius_m, (px_m, px_m)) / np.maximum(den, 1e-3)
                new += look.local_amount * (luma - base) * land_w * smoothstep(den, 0.0, 0.05)
        if do_sharp:
            new += look.sharp_amount * (luma - ndimage.gaussian_filter(luma, look.sharp_radius_m / px_m, mode="nearest"))
        # scale the three channels together so hue and saturation are preserved
        ratio = np.clip((new + 0.02) / (luma + 0.02), 0.6, 1.6)
        enc = enc * ratio[None]
    return (np.clip(enc, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8).transpose(1, 2, 0)
