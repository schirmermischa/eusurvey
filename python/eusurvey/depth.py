"""Exposure depth: for every DR1 tile and every reference-survey field, the fraction of its area covered by at
least N exposures (pointings), N = 1 .. 16, for the whole survey plan without the observations of the ice age (rsd.ICE_AGE),
those that were never executed (rsd.NOT_EXECUTED) and those with the shutter closed (rsd.CLOSED).

Each pointing covers a DX x DY rectangle (gnomonic, centred on the attitude, DX along the position angle east of
ecliptic north; see rsd.py). Each tile / field is sampled on an S x S grid; a sample counts the pointings whose
rectangle contains it. Runs in parallel (multiprocessing).

Output depth.bin (same container as rsd.bin, magic EUSDEP01):
  tiles   id (uint32), parent (uint8, index into header 'parents'), frac (uint8 [n, 16]: 0..250 = 0..100 %), nmax (uint8)
  fields  frac, nmax (same order as the fields of rsd.bin)
"""
import json
import os
from multiprocessing import Pool

import numpy as np

from .rsd import closed, ice_age, load_rsd, not_executed, write_columns

MAGIC = b'EUSDEP01'
NLEV = 16
EPS = np.radians(23.4392911)


def _vec(lon, lat):
    lon, lat = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1)


def eq_to_ecl(v):
    c, s = np.cos(EPS), np.sin(EPS)
    return np.stack([v[..., 0], v[..., 1] * c + v[..., 2] * s, -v[..., 1] * s + v[..., 2] * c], -1)


def pointing_frames(lon, lat, pa):
    """ecliptic unit vectors: centre, X axis (along PA, east of north), Y axis"""
    c = _vec(lon, lat)
    L, B, A = np.radians(lon), np.radians(lat), np.radians(pa)
    east = np.stack([-np.sin(L), np.cos(L), np.zeros_like(L)], -1)
    north = np.stack([-np.sin(B) * np.cos(L), -np.sin(B) * np.sin(L), np.cos(B)], -1)
    sa, ca = np.sin(A)[:, None], np.cos(A)[:, None]
    ux = east * sa + north * ca
    uy = east * ca - north * sa
    return c, ux, uy


# worker state (set once per process)
_W = {}


def _init(c, ux, uy, hx, hy):
    from scipy.spatial import cKDTree
    _W.update(c=c, ux=ux, uy=uy, tx=np.tan(hx), ty=np.tan(hy), tree=cKDTree(c))


def _depth_of(samples, centre, radius):
    """samples (M, 3) ecliptic unit vectors -> counts (M,)"""
    idx = _W['tree'].query_ball_point(centre, 2 * np.sin(radius / 2))
    if not idx:
        return np.zeros(len(samples), np.int32)
    idx = np.asarray(idx)
    c, ux, uy = _W['c'][idx], _W['ux'][idx], _W['uy'][idx]
    z = samples @ c.T                                             # (M, K)
    with np.errstate(divide='ignore', invalid='ignore'):
        x = (samples @ ux.T) / z
        y = (samples @ uy.T) / z
    inside = (z > 0) & (np.abs(x) <= _W['tx']) & (np.abs(y) <= _W['ty'])
    return inside.sum(1)


def _job(task):
    """task: (kind, list of polygons as (4, 3) ecliptic corner vectors, S, radius) -> (frac uint8 [n, 16], nmax uint8 [n])"""
    polys, S, radius = task
    u = (np.arange(S) + 0.5) / S
    a, b = np.meshgrid(u, u)
    a, b = a.ravel()[:, None], b.ravel()[:, None]
    frac = np.zeros((len(polys), NLEV), np.uint8); nmax = np.zeros(len(polys), np.uint8)
    for k, P in enumerate(polys):
        if not np.isfinite(P).all():
            continue
        s = (1 - a) * (1 - b) * P[0] + a * (1 - b) * P[1] + a * b * P[2] + (1 - a) * b * P[3]   # bilinear on the sphere, then normalised
        s /= np.linalg.norm(s, axis=1)[:, None]
        cen = P.mean(0); cen /= np.linalg.norm(cen)
        n = _depth_of(s, cen, radius)
        frac[k] = np.round(250 * (n[:, None] >= np.arange(1, NLEV + 1)[None, :]).mean(0)).astype(np.uint8)
        nmax[k] = min(255, int(n.max()))
    return frac, nmax


def tile_polygons(skymap):
    """DR1 tiles from skymap.json -> ids, parent index, parent names, corner vectors (n, 4, 3) in ecliptic"""
    ids, par, polys, names = [], [], [], []
    seen = set()
    for pi, (k, tiles) in enumerate(skymap['tiles'].items()):
        names.append(k)
        for t in tiles:
            if (t[0], k) in seen or len(t) < 4:
                continue
            seen.add((t[0], k))
            c = np.asarray(t[3], float) / 1000.0
            ra = t[1] + c[0::2]; dec = t[2] + c[1::2]
            ids.append(t[0]); par.append(pi); polys.append(eq_to_ecl(_vec(ra, dec)))
    return np.array(ids, '<u4'), np.array(par, 'u1'), names, np.array(polys)


def field_polygons(lon, lat, pa, dx, dy):
    """rectangle corners (n, 4, 3), ecliptic, in the order of the sampling (0,0) (1,0) (1,1) (0,1)"""
    c, ux, uy = pointing_frames(lon, lat, pa)
    tx, ty = np.tan(np.radians(dx / 2)), np.tan(np.radians(dy / 2))
    out = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        v = c + sx * tx * ux + sy * ty * uy
        out.append(v / np.linalg.norm(v, axis=1)[:, None])
    return np.stack(out, 1)


def compute(rsd_path, skymap_path, out_path, samples=20, workers=None, chunk=200, log=print):
    hd, d = load_rsd(rsd_path)
    p, f = d['pointings'], d['fields']
    fp = hd.get('footprint', {}); dx, dy = fp.get('dx', 0.709), fp.get('dy', 0.787)
    use = ~(ice_age(hd, d) | not_executed(hd, d) | closed(hd, d))[p['field']]
    c, ux, uy = pointing_frames(*(p[k][use].astype(float) for k in ('lon', 'lat', 'pa')))
    hx, hy = np.radians(dx / 2), np.radians(dy / 2)
    sky = json.load(open(skymap_path))
    tid, tpar, tnames, tpoly = tile_polygons(sky)
    fpoly = field_polygons(f['lon'].astype(float), f['lat'].astype(float), f['pa'].astype(float), dx, dy)
    rad_f = np.hypot(hx, hy)                                         # half diagonal of a pointing
    r_tile = rad_f + np.radians(0.6)                                  # DR1 tiles: up to ~0.5 deg half diagonal
    r_field = 2 * rad_f + np.radians(0.05)
    workers = workers or min(24, os.cpu_count() or 1)
    tasks = [(tpoly[i:i + chunk], samples, r_tile) for i in range(0, len(tpoly), chunk)]
    ntile = len(tasks)
    tasks += [(fpoly[i:i + chunk], samples, r_field) for i in range(0, len(fpoly), chunk)]
    log('%d tiles, %d fields, %d pointings (%d left out: ice age, not executed, shutter closed), %d x %d samples each, %d workers' % (len(tid), len(fpoly), len(c), int((~use).sum()), samples, samples, workers))
    with Pool(workers, _init, (c, ux, uy, hx, hy)) as pool:
        res = pool.map(_job, tasks, chunksize=1)
    tf = np.concatenate([r[0] for r in res[:ntile]]); tm = np.concatenate([r[1] for r in res[:ntile]])
    ff = np.concatenate([r[0] for r in res[ntile:]]); fm = np.concatenate([r[1] for r in res[ntile:]])
    header = {'format': 'eusurvey-depth', 'version': 1, 'levels': NLEV, 'samples': samples, 'frac_scale': 250,
              'rsd': hd.get('source', ''), 'footprint': {'dx': dx, 'dy': dy}, 'left_out': int((~use).sum()), 'parents': tnames,
              'ntiles': int(len(tid)), 'nfields': int(len(fpoly))}
    write_columns(out_path, header, {'tiles': {'id': tid, 'parent': tpar, 'frac': tf.ravel(), 'nmax': tm},
                                     'fields': {'frac': ff.ravel(), 'nmax': fm}}, MAGIC)
    return header, tf, ff
