"""Roman survey pointings and coverage for the widget's "Other missions" row.

Source: the simulated survey pointing tables of the STScI roman_notebooks repository (BSD 3-Clause,
https://github.com/spacetelescope/roman_notebooks, notebooks/footprint_visualization/aux_data/roman_*.sim.ecsv):
one row per exposure with RA, DEC (WFI centre), PA, band, plan / pass / segment / observation / visit / exposure numbers,
exposure time and target name. There are no dates and no field IDs beyond the target names.

  roman_hlwas.sim.ecsv   High Latitude Wide Area Survey; tiers from TARGET_NAME: HLWAS-wide-field*, HLWAS-medium-field*,
                         deep: COSMOS, XMM-LSS
  roman_hltds.sim.ecsv   High Latitude Time Domain Survey (no target names)
  roman_gps.sim.ecsv     Galactic Plane Survey (41 named fields)
  roman_gbtds.sim.ecsv   Galactic Bulge Time Domain Survey

`eusurvey roman` downloads them (cached in data/raw/roman/), keeps the distinct pointings (RA, Dec, PA) of each survey
and tier, writes them to data/roman/roman_pointings.fits (not in git), and builds web/data/missions/roman/:
  outlines.json  {survey key: [[ra, dec, ra, dec, ...], ...]}: the outer envelope of each survey. The WFI rectangles are
                 painted on a local plate carree grid (0.02 degree for the small surveys, 0.04 for the wide ones), gaps
                 up to 0.25 degree bridged (closing), holes filled, regions under 0.05 deg2 dropped, and the outlines
                 simplified to 1.5 grid cells; the surveys run in parallel, one per core
  manifest.json  {mission, name, source, footprint, surveys: [{key, name, color, n, area_deg2, rings, vertices}],
                  fields: [[survey key, name, ra, dec], ...]}  (mean position of each named field, for the tooltip)

Each pointing is drawn as the envelope of the Wide Field Instrument's 18 detectors, a WFI_X x WFI_Y degree rectangle with
its Y axis at PA_Y east of north; for the .sim.ecsv tables PA_Y = PA + 90. Checked against the STScI exposure maps
(healsparse, same repository, F158 / F129 / F146) at 20,000 positions within ~0.5 degree of the pointings per survey:
HLWAS wide 99.6 %, medium 98.8 %, deep 96 %, HLTDS 94 %, GBTDS 91 %, GPS 86 % agreement (with PA instead of PA + 90:
97 / 99 / 96 / 81 / 82 / 86 %). The rest is the gaps between detectors, which the envelope fills, and band differences.
Older pointing lists (FITS with RA, DEC and PA_Y or FIELD) can be used instead with --fits. Needs astropy and scipy."""
import json
import os
import urllib.request

import numpy as np

WFI_X, WFI_Y = 0.80, 0.42                     # degrees: approximate outer extent of the WFI focal plane
PA_OFFSET = 90.0                              # PA_Y = PA + 90 for the .sim.ecsv tables (their PA is not the Y-axis angle; see build check)
BASE = 'https://raw.githubusercontent.com/spacetelescope/roman_notebooks/main/notebooks/footprint_visualization/aux_data/'
# key, label, colour, source table, tier test on TARGET_NAME
# one orange for all; the viewer tells overlapping surveys apart by fill opacity (ROMAN_SV in eusurvey.js)
SURVEYS = [('hlwas_wide', 'Roman HLWAS wide', '#ff8a5c', 'hlwas', lambda n: n.startswith('HLWAS-wide')),
           ('hlwas_medium', 'Roman HLWAS medium', '#ff8a5c', 'hlwas', lambda n: n.startswith('HLWAS-medium')),
           ('hlwas_deep', 'Roman HLWAS deep', '#ff8a5c', 'hlwas', lambda n: not n.startswith('HLWAS-')),
           ('hltds', 'Roman HLTDS', '#ff8a5c', 'hltds', None),
           ('gps', 'Roman Galactic Plane', '#ff8a5c', 'gps', None),
           ('gbtds', 'Roman Galactic Bulge TDS', '#ff8a5c', 'gbtds', None)]


def fetch(raw_dir, log=print):
    """Download the four tables (about 60 MB) unless cached; -> {survey: astropy Table}."""
    from astropy.table import Table
    os.makedirs(raw_dir, exist_ok=True)
    out = {}
    for s in ('hlwas', 'hltds', 'gps', 'gbtds'):
        fn = os.path.join(raw_dir, 'roman_%s.sim.ecsv' % s)
        if not os.path.exists(fn):
            log('  downloading roman_%s.sim.ecsv' % s)
            with urllib.request.urlopen(urllib.request.Request(BASE + 'roman_%s.sim.ecsv' % s, headers={'User-Agent': 'eusurvey'}), timeout=600) as r:
                open(fn + '.part', 'wb').write(r.read())
            os.replace(fn + '.part', fn)
        t = Table.read(fn, format='ascii.ecsv')
        for c in ('RA', 'DEC', 'PA', 'TARGET_NAME', 'EXPOSURE_TIME'):
            if c not in t.colnames:
                raise RuntimeError('roman_%s.sim.ecsv: column %s missing (format changed?)' % (s, c))
        out[s] = t
    return out


def pointings(tables):
    """-> {key: dict(ra, dec, pa, name, nexp, texp)} with one entry per distinct (RA, Dec, PA)."""
    out = {}
    for key, label, col, src, tier in SURVEYS:
        t = tables[src]
        names = np.array([str(n) for n in t['TARGET_NAME']])
        sel = np.array([tier(n) for n in names]) if tier else np.ones(len(t), bool)
        ra, dec, pa = np.asarray(t['RA'], float)[sel], np.asarray(t['DEC'], float)[sel], np.asarray(t['PA'], float)[sel]
        k = np.round(ra * 1e4).astype(np.int64) * 10 ** 10 + np.round((dec + 90) * 1e4).astype(np.int64) * 10 ** 4 + np.round(pa * 10).astype(np.int64)
        u, first, inv, cnt = np.unique(k, return_index=True, return_inverse=True, return_counts=True)
        texp = np.bincount(inv, weights=np.asarray(t['EXPOSURE_TIME'], float)[sel])
        out[key] = {'ra': ra[first], 'dec': dec[first], 'pa': pa[first], 'pa_y': (pa[first] + PA_OFFSET) % 360, 'name': names[sel][first], 'nexp': cnt, 'texp': texp}
    return out


def read_fits(folder):
    """The older pointing lists in data/ (hlwas_pointings.fits: all tiers; hlwas_medium_pointings.fits; hltds_pointings.fits)."""
    from astropy.io import fits
    out = {}
    for key, fn in (('hlwas_wide', 'hlwas_pointings'), ('hlwas_medium', 'hlwas_medium_pointings'), ('hltds', 'hltds_pointings')):
        p = os.path.join(folder, fn + '.fits')
        if not os.path.exists(p):
            continue
        d = fits.open(p)[1].data
        cols = [c.upper() for c in d.columns.names]
        n = len(d)
        out[key] = {'ra': np.asarray(d['RA'], float), 'dec': np.asarray(d['DEC'], float),
                    'pa': np.asarray(d['PA_Y'], float) if 'PA_Y' in cols else np.zeros(n),
                    'pa_y': np.asarray(d['PA_Y'], float) if 'PA_Y' in cols else np.zeros(n),
                    'name': np.array([str(f).strip() for f in d['FIELD']]) if 'FIELD' in cols else np.array([''] * n),
                    'nexp': np.ones(n, int), 'texp': np.zeros(n)}
    return out


def write_pointings(path, pts):
    from astropy.table import Table, vstack
    parts = []
    for key, p in pts.items():
        parts.append(Table({'SURVEY': [key] * len(p['ra']), 'RA': p['ra'], 'DEC': p['dec'], 'PA': p['pa'], 'PA_Y': p['pa_y'], 'FIELD': p['name'],
                            'NEXP': p['nexp'], 'EXPTIME': p['texp']}))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    vstack(parts).write(path, overwrite=True)


# ---------------------------------------------------------------------------------------------- outer envelopes
def _local_grid(ra, dec, res, pad):
    """A plate carree grid around the pointings, RA shifted so that the survey does not straddle the cut."""
    r = np.sort(ra % 360)
    gaps = np.diff(np.concatenate([r, [r[0] + 360]]))
    ra0 = (r[np.argmax(gaps)] + gaps.max() / 2) % 360                      # middle of the widest empty RA range: the cut
    x = (ra - ra0) % 360
    x0, x1 = x.min() - pad, x.max() + pad
    y0, y1 = max(-90.0, dec.min() - pad), min(90.0, dec.max() + pad)
    kmin = max(0.05, np.cos(np.radians(min(80.0, max(abs(y0), abs(y1))))))
    x0, x1 = x.min() - pad / kmin, x.max() + pad / kmin
    W, H = int(np.ceil((x1 - x0) / res)), int(np.ceil((y1 - y0) / res))
    return ra0, x0, y0, W, H


def _mask(ra, dec, pa, ra0, x0, y0, W, H, res, chunk=4000):
    """Boolean H x W mask (row 0 at y0) of the rotated WFI envelopes on the local grid."""
    m = np.zeros((H, W), bool)
    hx, hy = WFI_X / 2, WFI_Y / 2
    for a in range(0, len(ra), chunk):
        R, D, A = ra[a:a + chunk], dec[a:a + chunk], np.radians(pa[a:a + chunk])
        kc = np.maximum(0.05, np.cos(np.radians(D)))
        nx = int(np.ceil(np.hypot(hx, hy) / kc.min() / res)) + 1
        ny = int(np.ceil(np.hypot(hx, hy) / res)) + 1
        oy, ox = np.mgrid[-ny:ny + 1, -nx:nx + 1]
        cx = np.floor((((R - ra0) % 360) - x0) / res).astype(int)
        cy = np.floor((D - y0) / res).astype(int)
        X = cx[:, None, None] + ox[None]
        Y = cy[:, None, None] + oy[None]
        dx = ((x0 + (X + 0.5) * res + ra0 - R[:, None, None] + 180) % 360 - 180) * kc[:, None, None]
        dy = y0 + (Y + 0.5) * res - D[:, None, None]
        s, c = np.sin(A)[:, None, None], np.cos(A)[:, None, None]
        u = dx * c - dy * s
        v = dx * s + dy * c
        ins = (np.abs(u) <= hx) & (np.abs(v) <= hy) & (Y >= 0) & (Y < H) & (X >= 0) & (X < W)
        m[Y[ins], X[ins]] = True
    return m


def _rings(m):
    """Outer boundaries of a filled mask -> rings of grid corners (x, y), counter-clockwise, one per region."""
    H, W = m.shape
    p = np.pad(m, 1)
    ys, xs = np.nonzero(m)
    nxt = {}
    # directed edges with the inside on the left: bottom, right, top, left of each pixel whose neighbour is outside
    for dy, dx, a, b in ((-1, 0, (0, 0), (1, 0)), (0, 1, (1, 0), (1, 1)), (1, 0, (1, 1), (0, 1)), (0, -1, (0, 1), (0, 0))):
        out = ~p[ys + 1 + dy, xs + 1 + dx]
        for x, y in zip(xs[out], ys[out]):
            nxt.setdefault((x + a[0], y + a[1]), []).append((x + b[0], y + b[1]))
    rings = []
    while nxt:
        start = next(iter(nxt))
        ring, cur = [start], start
        while True:
            outs = nxt.get(cur)
            if not outs:
                break
            nb = outs.pop() if len(outs) == 1 else outs.pop(0)
            if not outs:
                del nxt[cur]
            if nb == start:
                break
            ring.append(nb); cur = nb
        if len(ring) >= 4:
            rings.append(ring)
    return rings


def _dp(pts, tol):
    """Douglas-Peucker for a closed ring of (x, y)."""
    P = np.asarray(pts, float)
    n = len(P)
    if n < 6:
        return P
    keep = np.zeros(n, bool)
    far = int(np.argmax(((P - P[0]) ** 2).sum(1)))
    keep[0] = keep[far] = True
    stack = [(0, far), (far, n)]
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        a, b = P[i], P[j % n]
        idx = np.arange(i + 1, j)
        d = b - a
        L = np.hypot(*d)
        dist = np.abs(d[0] * (P[idx % n, 1] - a[1]) - d[1] * (P[idx % n, 0] - a[0])) / L if L > 0 else np.hypot(*(P[idx % n] - a).T)
        k = int(np.argmax(dist))
        if dist[k] > tol:
            keep[idx[k] % n] = True
            stack += [(i, idx[k]), (idx[k], j)]
    return P[keep]


def envelope(p, res=None, close=0.25, min_area=0.05):
    """Outer envelope of one survey's pointings: union of the WFI rectangles, gaps up to `close` degrees bridged, holes
    filled, outlines simplified to a pixel -> (rings [[ra, dec, ...], ...], area_deg2)."""
    from scipy import ndimage
    ra, dec, pa = p['ra'], p['dec'], p['pa_y']
    if res is None:
        res = 0.02 if len(ra) < 2000 else 0.04
    pad = close + 1.0
    ra0, x0, y0, W, H = _local_grid(ra, dec, res, pad)
    m = _mask(ra, dec, pa, ra0, x0, y0, W, H, res)
    r = max(1, int(round(close / 2 / res)))
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    disk = xx ** 2 + yy ** 2 <= r * r
    m = ndimage.binary_closing(m, structure=disk)
    m = ndimage.binary_fill_holes(m)
    lab, n = ndimage.label(m)
    dA = res * res * np.cos(np.radians(y0 + (np.arange(H) + 0.5) * res))[:, None]
    areas = ndimage.sum(np.broadcast_to(dA, m.shape), lab, np.arange(1, n + 1))
    m = np.isin(lab, 1 + np.nonzero(areas >= min_area)[0])
    out = []
    for ring in _rings(m):
        q = _dp(ring, 1.5)
        if len(q) < 3:
            continue
        flat = []
        for x, y in q:
            flat += [round(float((x0 + x * res + ra0) % 360), 4), round(float(y0 + y * res), 4)]
        out.append(flat)
    out.sort(key=len, reverse=True)
    return out, round(float((m * dA).sum()), 1)


def _env_job(args):
    key, p, close = args
    return key, envelope(p, close=close)


def build_outlines(out_dir, pts, source='', procs=None, close=0.25):
    """web/data/missions/roman/: outlines.json (outer envelope of each survey) and manifest.json (surveys, fields)."""
    from multiprocessing import Pool
    man = {'mission': 'roman', 'name': 'Roman', 'source': source,
           'footprint': {'x': WFI_X, 'y': WFI_Y, 'note': 'envelope of the 18 WFI detectors, Y axis at PA; gaps under %g deg bridged, holes filled' % close},
           'surveys': [], 'fields': []}
    jobs = [(key, pts[key], close) for key, *_ in SURVEYS if key in pts]
    with Pool(procs or min(len(jobs), 24, os.cpu_count() or 1)) as pool:      # one survey per core
        env = dict(pool.map(_env_job, jobs))
    outl = {}
    for key, label, col, src, tier in SURVEYS:
        if key not in pts:
            continue
        p = pts[key]
        rings, area = env[key]
        outl[key] = rings
        man['surveys'].append({'key': key, 'name': label, 'color': col, 'n': int(len(p['ra'])), 'area_deg2': area, 'rings': len(rings),
                               'vertices': sum(len(r) // 2 for r in rings)})
        for nm in sorted(set(p['name'])):
            if not nm or nm == 'NONAME':
                continue
            s = p['name'] == nm
            x, y, z = (np.cos(np.radians(p['dec'][s])) * np.cos(np.radians(p['ra'][s]))).mean(), (np.cos(np.radians(p['dec'][s])) * np.sin(np.radians(p['ra'][s]))).mean(), np.sin(np.radians(p['dec'][s])).mean()
            man['fields'].append([key, nm, round(float(np.degrees(np.arctan2(y, x)) % 360), 4), round(float(np.degrees(np.arctan2(z, np.hypot(x, y)))), 4)])
    os.makedirs(out_dir, exist_ok=True)
    js = json.dumps(outl, separators=(',', ':'))
    open(os.path.join(out_dir, 'outlines.json'), 'w').write(js)
    man['version'] = abs(hash(js)) % 1000003
    json.dump(man, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
    return man, len(js)
