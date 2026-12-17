"""Real field outlines of the X-ray observations, from the archives of the missions:
  Chandra      Chandra Data Archive, ObsCore table (TAP, https://cda.cfa.harvard.edu/cxctap): s_region, one polygon per chip
  XMM-Newton   XMM-Newton Science Archive (TAP, https://nxsa.esac.esa.int/tap-server/tap): footprint_fov, the EPIC field
-> outlines-YYYY.json in the mission's folder: {observation: [ring, ...]}, each ring [x, y, x, y, ...] in arcsec east and north
of the position that the observation has in YYYY.json (RA = ra + x / cos(dec)). An observation without an outline in the archive
is missing there; the circle of YYYY.json stands for it. NuSTAR needs none: its 12' square has the real roll angle."""
import csv
import io
import json
import math
import os
import re
import urllib.parse
import urllib.request

import numpy as np

TAP = {'chandra': 'https://cda.cfa.harvard.edu/cxctap/sync', 'xmm': 'https://nxsa.esac.esa.int/tap-server/tap/sync'}
SOURCE = {'chandra': 'Chandra Data Archive, https://cda.cfa.harvard.edu (outlines)', 'xmm': 'XMM-Newton Science Archive, https://nxsa.esac.esa.int (outlines)'}
TOL = {'chandra': 3.0, 'xmm': 6.0}                                             # arcsec: how far a simplified outline may be off
STEP = {'chandra': 90, 'xmm': 120}                                             # days per query


def _query(url, adql, fmt=None, timeout=600):
    d = {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'QUERY': adql}
    if fmt:
        d['FORMAT'] = fmt
    req = urllib.request.Request(url, urllib.parse.urlencode(d).encode(), {'User-Agent': 'eusurvey'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _iso(mjd):
    import datetime
    return (datetime.datetime(1858, 11, 17) + datetime.timedelta(days=mjd)).strftime('%Y-%m-%dT%H:%M:%S')


def simplify(p, tol):
    """Closed ring (n, 2) -> fewer points, none of the original ones farther than tol from the new ring (Douglas-Peucker)."""
    p = np.asarray(p, float)
    if len(p) > 1 and np.hypot(*(p[0] - p[-1])) < 1e-9:
        p = p[:-1]
    if len(p) < 5:
        return p
    i = int(np.argmax(((p - p.mean(0)) ** 2).sum(1)))
    p = np.roll(p, -i, axis=0)
    j = int(np.argmax(((p - p[0]) ** 2).sum(1)))
    q = np.vstack([p, p[:1]])
    keep, todo = {0, j, len(p)}, [(0, j), (j, len(p))]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        d = q[b] - q[a]
        n = math.hypot(*d)
        s = q[a + 1:b] - q[a]
        h = np.abs(s[:, 0] * d[1] - s[:, 1] * d[0]) / n if n else np.hypot(s[:, 0], s[:, 1])
        k = int(np.argmax(h))
        if h[k] > tol:
            k += a + 1
            keep.add(k)
            todo += [(a, k), (k, b)]
    return q[sorted(keep)[:-1]]


def _rings(m, text):
    """Archive text -> [(n, 2) array of ra, dec]"""
    parts = re.split('POLYGON', text.upper())[1:] if m == 'chandra' else re.findall(r'\(([^()]*)\)', text)
    out = []
    for s in parts:
        v = [float(x) for x in re.findall(r'[-+]?\d+\.?\d*(?:E[-+]?\d+)?', s if m == 'chandra' else s.upper())]
        if len(v) >= 6:
            out.append(np.array(v[:len(v) // 2 * 2]).reshape(-1, 2))
    return out


def _offsets(ring, ra, dec, tol):
    k = max(0.02, math.cos(math.radians(dec)))
    x = ((ring[:, 0] - ra + 180) % 360 - 180) * k * 3600
    y = (ring[:, 1] - dec) * 3600
    if max(np.ptp(x), np.ptp(y)) > 4 * 3600:
        return None                                                            # not a field of view
    q = simplify(np.c_[x, y], tol)
    if (q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1]).sum() < 0:
        q = q[::-1]                                                            # all rings the same way round, so that overlapping ones fill as one
    return [int(v) for v in np.rint(q).ravel()] if len(q) > 2 else None


def fetch(m, rows, since, until, log=print):
    """Outlines of the observations in rows (chunk rows: observation at 3, shape at 7) -> {obs: rings}"""
    at = {str(r[3]): r[7] for r in rows}
    out, t = {}, since
    while t < until:
        e = min(until, t + STEP[m])
        if m == 'chandra':
            from astropy.io.votable import parse_single_table
            b = _query(TAP[m], "SELECT obs_id, s_region FROM ivoa.ObsCore WHERE t_min >= %.4f AND t_min < %.4f AND calib_level = 2 AND dataproduct_type = 'image'" % (t, e))
            got = [(str(r['obs_id']), str(r['s_region'])) for r in parse_single_table(io.BytesIO(b), verify='ignore').to_table()]
        else:
            b = _query(TAP[m], "SELECT observation_id, footprint_fov FROM xsa.v_all_observations WHERE start_utc >= '%s' AND start_utc < '%s'" % (_iso(t), _iso(e)), 'csv')
            csv.field_size_limit(1 << 26)
            rd = csv.DictReader(io.StringIO(b.decode()))
            if rd.fieldnames != ['observation_id', 'footprint_fov']:
                raise RuntimeError('%s: unexpected answer of the archive: %r' % (m, b[:200]))
            got = [(r['observation_id'], r['footprint_fov'] or '') for r in rd]
        n = 0
        for obs, text in got:
            if obs not in at or obs in out:
                continue
            rs = [_offsets(p, at[obs][0], at[obs][1], TOL[m]) for p in _rings(m, text)]
            rs = [r for r in rs if r]
            if rs:
                out[obs] = rs; n += 1
        log('  %s outlines: MJD %.0f-%.0f, %d' % (m, t, e, n))
        t = e
    return out


def update(m, out_dir, rows_by_year, log=print):
    """Write outlines-YYYY.json: all years without a file, and the two newest (outlines follow some time after the observation).
    A failure keeps the files there are. -> [file names]"""
    years = sorted(rows_by_year)
    path = lambda y: os.path.join(out_dir, 'outlines-%s.json' % y)
    try:
        for y in years:
            if os.path.exists(path(y)) and y < years[-2 if len(years) > 1 else -1]:
                continue
            rows = [r for r in rows_by_year[y] if r[0] and r[6] == 0]
            got = fetch(m, rows, min(r[0] for r in rows) - 1, max(r[0] for r in rows) + 1, log=log) if rows else {}
            if os.path.exists(path(y)):                                        # never lose one
                old = json.load(open(path(y)))
                have = {str(r[3]) for r in rows}
                got = dict({k: v for k, v in old.items() if k in have}, **got)
            log('  %s %s: %d of %d observations with an outline' % (m, y, len(got), len(rows)))
            with open(path(y), 'w') as f:
                json.dump(dict(sorted(got.items())), f, separators=(',', ':'))
    except Exception as e:
        log('  %s: outlines not complete: %s' % (m, e))
    return [os.path.basename(path(y)) for y in years if os.path.exists(path(y))]
