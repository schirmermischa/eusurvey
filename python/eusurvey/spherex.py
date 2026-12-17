"""SPHEREx: past exposures with their planning periods -> web/data/missions/spherex/.

Source: ObsCore table of the SPHEREx archive at IRSA (TAP, https://irsa.ipac.caltech.edu/TAP), published weekly, some weeks after the
observations. An observation ID such as 2025W18_2B_0001_1 holds the planning period (2025W18_2B: the plan sent to the spacecraft,
about 3.5 days), the large slew and the small slew. No future plan is published; the survey scans near the great circle 90 degrees from the Sun.

  YYYY-MM.bin     one record of 14 bytes per exposure, in order of time: t (uint32, seconds since 2025-01-01 UTC), RA and position angle
                  (uint16, 360 / 65536 degrees), Dec (int16, 90 / 32767 degrees), large slew (uint16), small slew (uint8), period (uint8,
                  position in the month's list of periods)
  manifest.json   months with their periods; periods: [name, start, end (MJD), exposures]; field: corners of the field of view in degrees
                  (along the position angle, across). All six detectors see this field, three side by side in each of two halves."""
import csv
import hashlib
import io
import json
import math
import os
import re
import time

import numpy as np

TAP = 'https://irsa.ipac.caltech.edu/TAP/sync'
T0 = 60676.0                                                                   # MJD of 2025-01-01
FIRST = 60785.0                                                                # the survey started on 2025-04-24
FIELD = [[-5.61, -1.70], [5.60, -1.70], [5.66, 1.80], [-5.66, 1.81]]
REC = np.dtype([('t', '<u4'), ('ra', '<u2'), ('dec', '<i2'), ('pa', '<u2'), ('big', '<u2'), ('small', 'u1'), ('period', 'u1')])
D = math.pi / 180


def _rows(text):
    """CSV -> [(t MJD, ra, dec, pa, period, large slew, small slew)]"""
    out = []
    for r in csv.DictReader(io.StringIO(text)):
        m = re.match(r'(\d{4}W\d+_\w+)_(\d+)_(\d+)$', r['obs_id'])
        v = [float(x) for x in re.findall(r'[-+]?\d+\.\d*(?:E[-+]?\d+)?', r['s_region'].upper())]
        if not m or len(v) < 8:
            continue
        p = [np.array([math.cos(v[2 * i + 1] * D) * math.cos(v[2 * i] * D), math.cos(v[2 * i + 1] * D) * math.sin(v[2 * i] * D), math.sin(v[2 * i + 1] * D)]) for i in range(4)]
        c = sum(p); c /= np.linalg.norm(c)
        a = p[1] - p[0] + p[2] - p[3]                                          # along the focal plane
        n = np.array([-c[0] * c[2], -c[1] * c[2], 1 - c[2] ** 2]); n /= np.linalg.norm(n)
        out.append((float(r['t_min']), math.degrees(math.atan2(c[1], c[0])) % 360, math.degrees(math.asin(c[2])),
                    math.degrees(math.atan2(a @ np.cross(n, c), a @ n)) % 360, m.group(1), int(m.group(2)), int(m.group(3))))
    return out


def fetch(since, until, raw_dir=None, step=5, log=print):
    from concurrent.futures import ThreadPoolExecutor
    from .outlines import _query
    def one(t):
        fn = raw_dir and os.path.join(raw_dir, 'spherex_%d.csv' % t)
        if fn and os.path.exists(fn):
            return _rows(open(fn).read())
        q = "SELECT obs_id, t_min, s_region FROM spherex.obscore WHERE t_min >= %.1f AND t_min < %.1f AND calib_level = 2 AND energy_bandpassname = 'SPHEREx-D2'" % (t, t + step)
        for k in range(4):
            try:
                b = _query(TAP, q, 'csv', 300).decode()
                if not b.startswith('obs_id'):
                    raise RuntimeError('unexpected answer: ' + b[:200])
                break
            except Exception as e:
                if k == 3:
                    raise
                log('  spherex MJD %d: %s; retrying' % (t, e))
                time.sleep(15 * (k + 1))
        if fn:
            os.makedirs(raw_dir, exist_ok=True)
            open(fn, 'w').write(b)
        r = _rows(b)
        log('  spherex MJD %d: %d exposures' % (t, len(r)))
        return r
    rows = []
    with ThreadPoolExecutor(4) as ex:
        for r in ex.map(one, np.arange(since, until, step)):
            rows += r
    return rows


def _month(t):
    return time.strftime('%Y-%m', time.gmtime((t - 40587) * 86400))


def update(out_dir, full=False, raw_dir=None, log=print):
    """All exposures, or those from the start of the month before the newest one -> number of exposures"""
    os.makedirs(out_dir, exist_ok=True)
    mp = os.path.join(out_dir, 'manifest.json')
    old = json.load(open(mp)) if os.path.exists(mp) and not full else None
    months = {c['file'][:7]: c for c in old['months']} if old else {}
    if months:
        y, m = (int(v) for v in sorted(months)[-1].split('-'))
        first = '%04d-%02d' % ((y, m - 1) if m > 1 else (y - 1, 12))
        since = (time.mktime(time.strptime(first + '-01', '%Y-%m-%d')) - time.timezone) / 86400 + 40587
    else:
        first, since = '', FIRST
    by, seen = {}, set()
    for r in fetch(since, time.time() / 86400 + 40588, raw_dir, log=log):
        k = r[4:]
        if k not in seen and r[0] >= since:                                    # an exposure can be in two data releases
            seen.add(k); by.setdefault(_month(r[0]), []).append(r)
    if not by and not months:
        raise RuntimeError('SPHEREx: no exposures returned')
    for mo, rs in by.items():
        rs.sort()
        per = sorted({r[4] for r in rs}, key=lambda p: next(r[0] for r in rs if r[4] == p))
        a = np.zeros(len(rs), REC)
        a['t'] = [round((r[0] - T0) * 86400) for r in rs]
        a['ra'] = [round(r[1] / 360 * 65536) % 65536 for r in rs]
        a['dec'] = [round(r[2] / 90 * 32767) for r in rs]
        a['pa'] = [round(r[3] / 360 * 65536) % 65536 for r in rs]
        a['big'] = [r[5] for r in rs]; a['small'] = [r[6] for r in rs]; a['period'] = [per.index(r[4]) for r in rs]
        b = a.tobytes()
        with open(os.path.join(out_dir, mo + '.bin'), 'wb') as f:
            f.write(b)
        months[mo] = {'file': mo + '.bin', 'n': len(rs), 'periods': per, 'hash': hashlib.sha1(b).hexdigest()[:12],
                      'span': {p: [round(min(r[0] for r in rs if r[4] == p), 4), round(max(r[0] for r in rs if r[4] == p), 4), sum(r[4] == p for r in rs)] for p in per}}
    per = {}
    for mo in sorted(months):
        for p, (a, e, n) in months[mo]['span'].items():
            q = per.setdefault(p, [p, a, e, 0]); q[1] = min(q[1], a); q[2] = max(q[2], e); q[3] += n
    n = sum(c['n'] for c in months.values())
    json.dump({'mission': 'spherex', 'name': 'SPHEREx', 'color': '#ffd84d', 'updated': time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime()), 't0': T0, 'field': FIELD,
               'sources': ['SPHEREx archive at IRSA, https://irsa.ipac.caltech.edu/Missions/spherex.html (doi 10.26131/IRSA629)'], 'n': n,
               'last': max(v[2] for v in per.values()), 'months': [months[k] for k in sorted(months)], 'periods': sorted(per.values(), key=lambda v: v[1])}, open(mp, 'w'), indent=1)
    return n


def load(out_dir):
    """-> MJD, unit vectors of the centres, position angles (radians)"""
    man = json.load(open(os.path.join(out_dir, 'manifest.json')))
    a = np.concatenate([np.fromfile(os.path.join(out_dir, c['file']), REC) for c in man['months']])
    ra, de = a['ra'] * (2 * np.pi / 65536), a['dec'] * (np.pi / 2 / 32767)
    return T0 + a['t'] / 86400.0, np.stack([np.cos(de) * np.cos(ra), np.cos(de) * np.sin(ra), np.sin(de)], -1), a['pa'] * (2 * np.pi / 65536)


def area(out_dir, npt=1000000, step=10.0):
    """Sky area seen so far, every `step` days -> [[t, deg2], ...]: of npt evenly spread points, how many lie in a field (fields of 11 x 3.5
    degrees are too large for the rows of skyarea.py, and some contain a pole)"""
    from scipy.spatial import cKDTree
    t, c, pa = load(out_dir)
    i = np.arange(npt)
    z, f = 1 - (2 * i + 1) / npt, i * math.pi * (3 - math.sqrt(5))
    left = np.stack([np.sqrt(1 - z * z) * np.cos(f), np.sqrt(1 - z * z) * np.sin(f), z], -1)
    n = np.stack([-c[:, 0] * c[:, 2], -c[:, 1] * c[:, 2], 1 - c[:, 2] ** 2], -1)
    n /= np.linalg.norm(n, axis=1)[:, None]
    e = np.cross(n, c)
    al, ac = n * np.cos(pa)[:, None] + e * np.sin(pa)[:, None], -n * np.sin(pa)[:, None] + e * np.cos(pa)[:, None]
    hx, hy = math.tan(5.63 * D), math.tan(1.755 * D)
    out, sky = [[float(t[0]), 0.0]], 4 * 180.0 ** 2 / math.pi
    k = np.floor((t - t[0]) / step).astype(int)
    for s in range(k.max() + 1):
        sel = np.flatnonzero(k == s)
        if len(left) and len(sel):
            tree, hit = cKDTree(left), np.zeros(len(left), bool)
            for a in range(0, len(sel), 500):
                j = sel[a:a + 500]
                near = tree.query_ball_point(c[j], 2 * math.sin(6.0 * D / 2))
                m = np.repeat(j, [len(v) for v in near])
                if len(m):
                    q = np.concatenate([np.asarray(v, int) for v in near])
                    p = left[q]
                    w = (p * c[m]).sum(1)
                    hit[q[(np.abs((p * al[m]).sum(1)) <= hx * w) & (np.abs((p * ac[m]).sum(1)) <= hy * w)]] = True
            left = left[~hit]
        out.append([min(float(t[0]) + step * (s + 1), float(t[-1])), (1 - len(left) / npt) * sky])
    return out
