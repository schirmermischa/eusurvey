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
  coverage.png   plate carree grid in equatorial coordinates (RA 0 at the left edge, increasing to the right; Dec +90 at
                 the top), 0.1 degree; the red channel holds one bit per survey (manifest 'bit'), 0 elsewhere
  manifest.json  {mission, name, source, grid, footprint, surveys: [{key, name, bit, color, n, area_deg2}],
                  fields: [[survey key, name, ra, dec], ...]}  (mean position of each named field, for the tooltip)

Each pointing is drawn as the envelope of the Wide Field Instrument's 18 detectors, a WFI_X x WFI_Y degree rectangle with
its Y axis at PA_Y east of north; for the .sim.ecsv tables PA_Y = PA + 90. Checked against the STScI exposure maps
(healsparse, same repository, F158 / F129 / F146) at 20,000 positions within ~0.5 degree of the pointings per survey:
HLWAS wide 99.6 %, medium 98.8 %, deep 96 %, HLTDS 94 %, GBTDS 91 %, GPS 86 % agreement (with PA instead of PA + 90:
97 / 99 / 96 / 81 / 82 / 86 %). The rest is the gaps between detectors, which the envelope fills, and band differences.
Older pointing lists (FITS with RA, DEC and PA_Y or FIELD) can be used instead with --fits. Needs astropy and Pillow."""
import json
import os
import urllib.request

import numpy as np

WFI_X, WFI_Y = 0.80, 0.42                     # degrees: approximate outer extent of the WFI focal plane
PA_OFFSET = 90.0                              # PA_Y = PA + 90 for the .sim.ecsv tables (their PA is not the Y-axis angle; see build check)
BASE = 'https://raw.githubusercontent.com/spacetelescope/roman_notebooks/main/notebooks/footprint_visualization/aux_data/'
# key, label, colour, source table, tier test on TARGET_NAME
SURVEYS = [('hlwas_wide', 'Roman HLWAS wide', '#ff8a5c', 'hlwas', lambda n: n.startswith('HLWAS-wide')),
           ('hlwas_medium', 'Roman HLWAS medium', '#c792ea', 'hlwas', lambda n: n.startswith('HLWAS-medium')),
           ('hlwas_deep', 'Roman HLWAS deep', '#ffd166', 'hlwas', lambda n: not n.startswith('HLWAS-')),
           ('hltds', 'Roman HLTDS', '#ff5fa2', 'hltds', None),
           ('gps', 'Roman Galactic Plane', '#9be564', 'gps', None),
           ('gbtds', 'Roman Galactic Bulge TDS', '#f25f5c', 'gbtds', None)]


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


def rasterise(ra, dec, pa, res, W, H, chunk=4000):
    """Boolean H x W mask of the rotated WFI envelopes."""
    m = np.zeros((H, W), bool)
    hx, hy = WFI_X / 2, WFI_Y / 2
    n = int(np.ceil(np.hypot(hx, hy) / res)) + 1
    oy, ox = np.mgrid[-n:n + 1, -n:n + 1]                                       # cell offsets around the centre cell
    for a in range(0, len(ra), chunk):
        R, D, A = ra[a:a + chunk], dec[a:a + chunk], np.radians(pa[a:a + chunk])
        cx = np.floor(R / res).astype(int)
        cy = np.floor((90 - D) / res).astype(int)
        kc = np.maximum(0.02, np.cos(np.radians(D)))[:, None, None]
        X = cx[:, None, None] + ox[None]
        Y = cy[:, None, None] + oy[None]
        cra = (X + 0.5) * res
        cde = 90 - (Y + 0.5) * res
        dx = ((cra - R[:, None, None] + 180) % 360 - 180) * kc                 # tangent-plane offsets, east positive
        dy = cde - D[:, None, None]
        s, c = np.sin(A)[:, None, None], np.cos(A)[:, None, None]
        u = dx * c - dy * s                                                     # along the detector X axis
        v = dx * s + dy * c                                                     # along Y (PA east of north)
        ins = (np.abs(u) <= hx) & (np.abs(v) <= hy) & (Y >= 0) & (Y < H)
        m[Y[ins], X[ins] % W] = True
    return m


def write_pointings(path, pts):
    from astropy.table import Table, vstack
    parts = []
    for key, p in pts.items():
        parts.append(Table({'SURVEY': [key] * len(p['ra']), 'RA': p['ra'], 'DEC': p['dec'], 'PA': p['pa'], 'PA_Y': p['pa_y'], 'FIELD': p['name'],
                            'NEXP': p['nexp'], 'EXPTIME': p['texp']}))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    vstack(parts).write(path, overwrite=True)


def build(out_dir, pts, res=0.1, source=''):
    from PIL import Image
    W, H = int(round(360 / res)), int(round(180 / res))
    bits = np.zeros((H, W), np.uint8)
    dA = (res ** 2) * np.cos(np.radians(90 - (np.arange(H) + 0.5) * res))[:, None]
    man = {'mission': 'roman', 'name': 'Roman', 'source': source, 'grid': {'w': W, 'h': H, 'res': res},
           'footprint': {'x': WFI_X, 'y': WFI_Y, 'note': 'envelope of the 18 WFI detectors, Y axis at PA'},
           'surveys': [], 'fields': []}
    for b, (key, label, col, src, tier) in enumerate(SURVEYS):
        if key not in pts:
            continue
        p = pts[key]
        m = rasterise(p['ra'], p['dec'], p['pa_y'], res, W, H)
        bits |= (m * (1 << b)).astype(np.uint8)
        man['surveys'].append({'key': key, 'name': label, 'bit': b, 'color': col, 'n': int(len(p['ra'])), 'area_deg2': round(float((m * dA).sum()), 1)})
        for nm in sorted(set(p['name'])):
            if not nm or nm == 'NONAME':
                continue
            s = p['name'] == nm
            x, y, z = (np.cos(np.radians(p['dec'][s])) * np.cos(np.radians(p['ra'][s]))).mean(), (np.cos(np.radians(p['dec'][s])) * np.sin(np.radians(p['ra'][s]))).mean(), np.sin(np.radians(p['dec'][s])).mean()
            man['fields'].append([key, nm, round(float(np.degrees(np.arctan2(y, x)) % 360), 4), round(float(np.degrees(np.arctan2(z, np.hypot(x, y)))), 4)])
    os.makedirs(out_dir, exist_ok=True)
    img = np.zeros((H, W, 3), np.uint8)
    img[:, :, 0] = bits
    Image.fromarray(img).save(os.path.join(out_dir, 'coverage.png'), optimize=True)
    man['version'] = int(bits.sum() % 1000003)
    json.dump(man, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
    return man, os.path.getsize(os.path.join(out_dir, 'coverage.png'))
