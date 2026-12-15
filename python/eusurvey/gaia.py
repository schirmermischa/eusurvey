"""All-sky background image for the widget: a plate-carree RGB map in galactic coordinates (l = 0 in the middle,
l increasing to the left, b = +90 at the top), written as a JPEG of the chosen width.

The source can be plate carree (2:1, e.g. Gaia-dr4-rgb-cartesian-8000x4000.png) or Hammer-Aitoff (2:1 ellipse,
e.g. gaia_dr4_rgb_hammer_16000x8000.png, same orientation); Hammer sources are resampled (bilinear). Needs Pillow
and, for Hammer sources, scipy."""
import os

import numpy as np


def _open(src):
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(src)
    meta = {k: im.info.get(k) for k in ('Title', 'Author', 'Copyright', 'Source') if im.info.get(k)}
    return im, meta


def detect_projection(src, meta=None):
    t = ((meta or {}).get('Title') or '') + ' ' + os.path.basename(src)
    return 'hammer' if 'hammer' in t.lower() else 'carree'


def hammer_to_carree(rgb, width, rows=256):
    """rgb: (H, W, 3) uint8 Hammer image (2:1) -> (width/2, width, 3) uint8 plate carree."""
    from scipy.ndimage import map_coordinates
    H, W = rgb.shape[:2]
    out_w, out_h = width, width // 2
    out = np.zeros((out_h, out_w, 3), np.uint8)
    lon = (0.5 - (np.arange(out_w) + 0.5) / out_w) * 2 * np.pi            # l = 0 in the middle, increasing to the left
    for r0 in range(0, out_h, rows):
        lat = (0.5 - (np.arange(r0, min(out_h, r0 + rows)) + 0.5) / out_h) * np.pi
        L, B = np.meshgrid(lon, lat)
        D = np.sqrt(1 + np.cos(B) * np.cos(L / 2))
        x = 2 * np.sqrt(2) * np.cos(B) * np.sin(L / 2) / D                  # in [-2 sqrt2, 2 sqrt2], positive to the east (left)
        y = np.sqrt(2) * np.sin(B) / D
        col = (0.5 - x / (4 * np.sqrt(2))) * W - 0.5
        row = (0.5 - y / (2 * np.sqrt(2))) * H - 0.5
        for c in range(3):
            out[r0:r0 + len(lat), :, c] = map_coordinates(rgb[:, :, c], [row, col], order=1, mode='nearest')
    return out


def make_background(src, out, width=4096, quality=85, projection=None):
    from PIL import Image
    im, meta = _open(src)
    projection = projection or detect_projection(src, meta)
    if im.width != 2 * im.height:
        raise ValueError('expected a 2:1 all-sky image, got %d x %d' % im.size)
    if projection == 'hammer':                         # resample at twice the width, then filter down (no aliasing)
        big = min(2 * width, 2 * im.width)
        im = Image.fromarray(hammer_to_carree(np.asarray(im.convert('RGB')), big))
        if big > width:
            im = im.resize((width, width // 2), Image.LANCZOS)
    else:
        im = im.convert('RGB')
        if width and width < im.width:
            im = im.resize((width, width // 2), Image.LANCZOS)
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    im.save(out, quality=quality, optimize=True, progressive=True)
    meta['projection'] = projection
    return im.size, meta
