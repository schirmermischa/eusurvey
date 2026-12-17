"""Sky area that each spacecraft has observed, overlaps counted once, month by month -> web/data/area.json.

Method: the sky is cut into rows of constant declination (ROW arcsec high); on the middle line of each row every outline
covers exact intervals of right ascension, which are merged. The sum of the merged intervals times the row height is the area.
Nothing is rounded to pixels, so that small fields (COS: 2.5" across) keep their area on average.

Outlines used:
  HST, JWST           every footprint of MAST (science, calibration level 3), not the simplified ones of the viewer. Their merged
                      intervals per month are kept in cover-YYYY.npz in the mission's folder, so that the weekly update needs
                      only the new observations.
  Chandra, XMM-Newton outlines-YYYY.json (outlines.py); where the archive has none, the circle of the viewer
  NuSTAR              the 12' square at its roll angle
  Herschel            the outlines of its archive, as in the viewer (herschel.py)
  SPHEREx             the field of all six detectors (spherex.py, on evenly spread points)
  Euclid              the pointings of the survey plan (rsd.bin, not in git: `eusurvey area` on a computer that has it; elsewhere
                      the numbers stay as they are); the dates after today are the plan
  Roman               planned: the outer envelopes of its surveys
Every observation counts once it has started, whatever its instrument, filter or exposure time."""
import glob
import json
import math
import os
import re
import time

import numpy as np

SKY = 4 * 180.0 ** 2 / math.pi
D = math.pi / 180
ROW = 10.0                                                                     # arcsec
UNIT = 0.05                                                                    # arcsec: of the intervals in cover-*.npz
START = {'hst': 48988.0}                                                       # 1993-01-01: as in the viewer (archives.T_MIN reaches back further)
MISSIONS = ('jwst', 'hst', 'xmm', 'chandra', 'nustar', 'herschel', 'spherex')


# ---------------------------------------------------------------------------------------------- intervals
def intervals(polys, row=ROW):
    """Outlines [(n, 2) ra, dec in degrees] -> (row number, RA from, RA to) of every row that they cover (even-odd rule)"""
    if not len(polys):
        return np.zeros(0, np.int64), np.zeros(0), np.zeros(0)
    h = row / 3600
    n = np.array([len(p) for p in polys])
    v = np.concatenate(polys).astype(float)
    st = np.r_[0, np.cumsum(n)[:-1]]
    pid = np.repeat(np.arange(len(polys)), n)
    v[:, 0] = (v[:, 0] - v[st[pid], 0] + 180) % 360 - 180 + v[st[pid], 0]
    nx = np.arange(len(v)) + 1
    nx[st + n - 1] = st
    x0, y0 = v[:, 0], (v[:, 1] + 90) / h - 0.5
    x1, y1 = x0[nx], y0[nx]
    a, b = np.ceil(np.minimum(y0, y1)).astype(np.int64), np.ceil(np.maximum(y0, y1)).astype(np.int64)
    m = b - a
    e = np.repeat(np.arange(len(v)), m)
    r = np.arange(len(e)) - np.repeat(np.cumsum(m) - m, m) + a[e]
    x = x0[e] + (r - y0[e]) / (y1[e] - y0[e]) * (x1[e] - x0[e])
    o = np.lexsort((x, r, pid[e]))
    x, r = x[o], r[o]
    lo, hi, r = x[0::2], x[1::2], r[0::2]
    k = np.floor(lo / 360) * 360
    lo, hi = lo - k, hi - k
    w = hi > 360
    return np.r_[r, r[w]], np.r_[lo, np.zeros(w.sum())], np.r_[np.minimum(hi, 360), hi[w] - 360]


def merge(*sets):
    """Sets of intervals -> one, without overlaps, sorted"""
    r, lo, hi = (np.concatenate([s[i] for s in sets]) for i in range(3))
    if not len(r):
        return r, lo, hi
    o = np.argsort(r * 400.0 + lo, kind='stable')
    r, lo, hi = r[o], lo[o], hi[o]
    a, b = r * 400.0 + lo, np.maximum.accumulate(r * 400.0 + hi)
    i = np.flatnonzero(np.r_[True, a[1:] > b[:-1]])
    return r[i], lo[i], b[np.r_[i[1:] - 1, len(a) - 1]] - r[i] * 400.0


def area(s, row=ROW):
    """deg2"""
    h = row / 3600
    return float(((s[2] - s[1]) * np.cos(((s[0] + 0.5) * h - 90) * D)).sum() * h)


def cover(polys, row=ROW, chunk=100000):
    out = None
    for i in range(0, len(polys), chunk):
        s = intervals(polys[i:i + chunk], row)
        out = merge(*([out, s] if out else [s]))
    return out or intervals([], row)


# ---------------------------------------------------------------------------------------------- outlines
def regions(s_region, maxext=2.0, nc=48):
    """CAOM s_region -> outlines as they are (no hull); parts larger than maxext degrees are not pointings"""
    out = []
    for part in re.split(r'(?=POLYGON|CIRCLE)', (s_region or '').upper()):
        n = [float(v) for v in re.findall(r'[-+]?\d+\.?\d*(?:E[-+]?\d+)?', part)]
        if part.startswith('CIRCLE') and len(n) >= 3:
            p = _circle(n[0], n[1], n[2], nc)
        elif part.startswith('POLYGON') and len(n) >= 6:
            p = np.array(n[:len(n) // 2 * 2]).reshape(-1, 2)
        else:
            continue
        x = (p[:, 0] - p[0, 0] + 180) % 360 - 180
        if np.ptp(p[:, 1]) <= maxext and np.ptp(x) * math.cos(p[0, 1] * D) <= maxext:
            out.append(p)
    return out


def _at(ra, dec, x, y):
    """Offsets in degrees east and north -> outline, as the viewer places them"""
    return np.c_[ra + x / max(0.02, math.cos(dec * D)), dec + y]


def _circle(ra, dec, r, n=64):
    a = np.arange(n) * 2 * np.pi / n
    f = math.sqrt(2 * np.pi / n / math.sin(2 * np.pi / n))                     # same area as the circle
    return _at(ra, dec, f * r * np.cos(a), f * r * np.sin(a))


def shape(s):
    """Shape of a chunk row -> outline"""
    if len(s) == 3:
        return _circle(*s)
    if len(s) == 5:
        w, h, c, n = s[2] / 2, s[3] / 2, math.cos(s[4] * D), math.sin(s[4] * D)
        x, y = np.array([-w, w, w, -w]), np.array([-h, -h, h, h])
        return _at(s[0], s[1], x * c + y * n, -x * n + y * c)
    return np.array(s, float).reshape(-1, 2)


# ---------------------------------------------------------------------------------------------- months
def month(t):
    """MJD -> months since 1990-01"""
    d = np.asarray(t, float).astype(np.int64).astype('timedelta64[D]') + np.datetime64('1858-11-17')
    return (d.astype('datetime64[M]') - np.datetime64('1990-01')).astype(int)


def month_end(m):
    return float(((np.datetime64('1990-01') + np.asarray(m) + 1).astype('datetime64[D]') - np.datetime64('1858-11-17')).astype(int))


def write_cover(out_dir, raw, since=None, internal=()):
    """MAST rows -> cover-YYYY.npz: the merged intervals of each month. since (MJD): the months before it stay as they are."""
    start, now = START.get(os.path.basename(out_dir).replace('.tmp-', ''), 0), time.time() / 86400 + 40587
    by, seen = {}, set()
    for r in raw:
        t = r.get('t_min')
        if not t or t < start or t > now or (r.get('target_name') or '').strip().upper() in internal:
            continue
        k = int(month(t))
        if (k, r['s_region']) not in seen:
            seen.add((k, r['s_region']))
            by.setdefault(k, []).extend(regions(r['s_region']))
    sets = {k: cover(p) for k, p in by.items()}
    if since is not None:
        first = int(month(since))
        sets = {k: s for k, s in sets.items() if k >= first}
        sets.update({k: s for k, s in read_cover(out_dir).items() if k < first})
    years = {}
    for k in sorted(sets):
        years.setdefault(1990 + k // 12, []).append(k)
    for f in glob.glob(os.path.join(out_dir, 'cover-*.npz')):
        if int(os.path.basename(f)[6:10]) not in years:
            os.remove(f)
    u = 3600 / UNIT
    for y, ks in years.items():
        s = [sets[k] for k in ks]
        lo = np.concatenate([np.rint(v[1] * u) for v in s]).astype(np.int64)
        hi = np.concatenate([np.rint(v[2] * u) for v in s]).astype(np.int64)
        r = np.concatenate([v[0] for v in s])
        np.savez_compressed(os.path.join(out_dir, 'cover-%d.npz' % y), row=np.diff(r, prepend=0).astype('<i4'), lo=lo.astype('<u4'), n=(hi - lo).astype('<u4'),
                            months=np.array(ks, '<i4'), count=np.array([len(v[0]) for v in s], '<i4'))


def read_cover(out_dir):
    """-> {month: intervals}"""
    out, u = {}, 3600 / UNIT
    for f in sorted(glob.glob(os.path.join(out_dir, 'cover-*.npz'))):
        z = np.load(f)
        r, lo = np.cumsum(z['row'].astype(np.int64)), z['lo'] / u
        hi = lo + z['n'] / u
        e = np.r_[0, np.cumsum(z['count'])]
        for i, k in enumerate(z['months']):
            out[int(k)] = (r[e[i]:e[i + 1]], lo[e[i]:e[i + 1]], hi[e[i]:e[i + 1]])
    return out


def series(sets, end, row=ROW):
    """{month: intervals} -> [[t, deg2], ...] at the end of each month with observations; the last one at `end` (MJD)"""
    out, s = [], None
    for k in sorted(sets):
        s = merge(*([s, sets[k]] if s else [sets[k]]))
        if not out:
            out.append([month_end(k - 1), 0.0])
        out.append([min(month_end(k), end), area(s, row)])
    return out


# ---------------------------------------------------------------------------------------------- missions
def _updated(man):
    import calendar
    return calendar.timegm(time.strptime(man['updated'], '%Y-%m-%dT%H:%MZ')) / 86400 + 40587


def mission(m, folder):
    """-> [[t, deg2], ...]"""
    man = json.load(open(os.path.join(folder, 'manifest.json')))
    end = man.get('end') or _updated(man)                                       # end: a finished mission
    if m == 'spherex':
        from .spherex import area as sph
        return sph(folder)
    if m in ('hst', 'jwst'):
        return series(read_cover(folder), end)
    by = {}
    for f in sorted(glob.glob(os.path.join(folder, '[12][0-9][0-9][0-9].json'))):
        o = os.path.join(folder, 'outlines-' + os.path.basename(f))
        real = json.load(open(o)) if os.path.exists(o) else {}
        for r in json.load(open(f))['rows']:
            if not r[0] or r[6] != 0 or r[0] > end:
                continue
            rings = real.get(str(r[3]))
            s = r[7]
            by.setdefault(int(month(r[0])), []).extend(
                [_at(s[0], s[1], np.array(q[0::2]) / 3600, np.array(q[1::2]) / 3600) for q in rings] if rings else [shape(s)])
    return series({k: cover(p) for k, p in by.items()}, end)


def euclid(rsd):
    """Survey plan -> [[t, deg2], ...], every 10 days; of CALBLOCK-F-001 to F-006 (rsd.AREA_BLOCKS); overlaps count once"""
    from .rsd import AREA_BLOCKS, load_rsd, not_executed
    hd, t = load_rsd(rsd)
    p = {k: np.asarray(v) for k, v in t['pointings'].items()}
    pa, l, b = (p[k].astype(float) * D for k in ('pa', 'lon', 'lat'))
    c = np.stack([np.cos(b) * np.cos(l), np.cos(b) * np.sin(l), np.sin(b)], -1)
    n = np.stack([-np.sin(b) * np.cos(l), -np.sin(b) * np.sin(l), np.cos(b)], -1)
    e = np.stack([-np.sin(l), np.cos(l), 0 * l], -1)
    cp, sp = np.cos(pa)[:, None], np.sin(pa)[:, None]
    ux, uy = n * cp + e * sp, -n * sp + e * cp                                 # dx along PA, dy across it
    eps = 23.4392911 * D                                                       # ecliptic -> equatorial: no field lies on that pole
    rot = np.array([[1, 0, 0], [0, math.cos(eps), math.sin(eps)], [0, -math.sin(eps), math.cos(eps)]])
    hx, hy = math.tan(hd['footprint']['dx'] / 2 * D), math.tan(hd['footprint']['dy'] / 2 * D)
    q = []
    for x, y in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)):
        v = (c + x * ux + y * uy) @ rot
        q.append(np.c_[np.degrees(np.arctan2(v[:, 1], v[:, 0])), np.degrees(np.arctan2(v[:, 2], np.hypot(v[:, 0], v[:, 1])))])
    q = np.stack(q, 1)
    ok = np.isin(np.asarray(t['fields']['otype']), [i for i, n in enumerate(hd['codes']['otype']) if n in AREA_BLOCKS])[p['field']]
    ok &= ~not_executed(hd, t)[p['field']]
    t0 = time.strptime(hd['t0'], '%Y-%m-%dT%H:%M:%SZ')
    mjd = p['t'] / 86400.0 + (np.datetime64('%04d-%02d-%02d' % t0[:3]) - np.datetime64('1858-11-17')).astype(int)
    q, mjd = q[ok], mjd[ok]
    step = np.floor((mjd - mjd.min()) / 10).astype(int)
    out, s = [[float(mjd.min()), 0.0]], None
    for k in range(step.max() + 1):
        i = step == k
        if i.any():
            new = cover(list(q[i]), 20.0)
            s = merge(*([s, new] if s else [new]))
        out.append([min(float(mjd.min()) + 10 * (k + 1), float(mjd.max())), area(s, 20.0)])
    return out


def roman(folder):
    rings = [np.array(r, float).reshape(-1, 2) for rs in json.load(open(os.path.join(folder, 'outlines.json'))).values() for r in rs]
    return area(cover(rings, 20.0), 20.0)


def update(data='web/data', only=None, log=print):
    """Recompute area.json. A mission that cannot be computed keeps its numbers. -> {mission: deg2 now}"""
    out = os.path.join(data, 'area.json')
    old = json.load(open(out)) if os.path.exists(out) else {}
    res, now = dict(old.get('missions', {})), {}
    for m in only or MISSIONS + ('euclid', 'roman'):
        t = time.time()
        folder, rsd = os.path.join(data, 'missions', m), os.path.join(data, 'rsd.bin')
        if m == 'euclid' and not os.path.exists(rsd):
            log('  euclid: no survey plan here, its numbers stay')
            continue
        if m == 'roman':
            res[m] = {'planned': round(roman(folder), 1)}
            now[m] = res[m]['planned']
            continue
        s = euclid(rsd) if m == 'euclid' else mission(m, folder)
        if not s:
            log('  %s: no outlines' % m)
            continue
        res[m] = {'t': [round(v[0], 2) for v in s], 'deg2': [float('%.5g' % v[1]) for v in s]}
        if m == 'euclid':
            res[m]['plan'] = True
        now[m] = s[-1][1]
        log('  %-8s %10.3f deg2 = %.4f %% of the sky (%.0f s)' % (m, now[m], now[m] / SKY * 100, time.time() - t))
    txt = json.dumps({'sky': round(SKY, 2), 'note': 'observed sky area in deg2, overlaps counted once, at MJD t (python/eusurvey/skyarea.py)',
                      'missions': {k: res[k] for k in sorted(res)}}, separators=(',', ':'))
    with open(out + '.part', 'w') as f:
        f.write(txt.replace('"missions":{', '"missions":{\n').replace('},"', '},\n"') + '\n')
    os.replace(out + '.part', out)
    return now
