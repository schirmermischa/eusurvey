"""Observation histories of Hubble, XMM-Newton, Chandra and NuSTAR for the "Other missions" layer.

Same chunk format as JWST (missions.py), one file per year (YYYY.json) plus planned.json, but the shape column holds a
thin instrument shape instead of a polygon:
  [ra, dec, r]               circle of radius r (degrees)
  [ra, dec, w, h, pa]        rectangle w x h degrees, its h side at position angle pa (degrees east of north)
The widget turns them into outlines.

Sources:
  XMM-Newton, Chandra, NuSTAR   HEASARC master tables xmmmaster, chanmaster, numaster (TAP,
                                https://heasarc.gsfc.nasa.gov/xamin/vo/tap); one row per observation
  Hubble                        MAST CAOM (calibration level 3, science), footprints (s_region) and start times; thinned to
                                one entry per proposal, instrument and position (footprint centres within 0.02 degrees
                                chained), drawn as the smallest rectangle around the merged footprints
Shapes: XMM-Newton EPIC 30' circle; Chandra: the master table has no roll angle, so a circle around the main field
(ACIS-I and ACIS-S 8.4' radius, HRC-I 15', HRC-S 6'); NuSTAR 12' square at its roll angle.
"""
import io
import json
import math
import os
import time
import urllib.parse
import urllib.request

import numpy as np

TAP = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync'
T_MIN = {'hst': 47900.0, 'xmm': 51500.0, 'chandra': 51380.0, 'nustar': 56090.0}      # MJD: launches (HST 1990-04)
NAMES = {'hst': 'HST', 'xmm': 'XMM-Newton', 'chandra': 'Chandra', 'nustar': 'NuSTAR'}
COLORS = {'hst': '#6fa8ff', 'xmm': '#ff6b6b', 'chandra': '#b48cff', 'nustar': '#7ee081'}
LABELS = {'hst': ('proposal', ''), 'xmm': ('proposal', 'obs'), 'chandra': ('proposal', 'obs'), 'nustar': ('proposal', 'obs')}
CHANDRA = {'ACIS-I': 8.4, 'ACIS-S': 8.4, 'HRC-I': 15.0, 'HRC-S': 6.0}                        # arcmin: radius of the main field (no roll angle)
SOURCES = {
    'hst': 'MAST CAOM, https://mast.stsci.edu (HST, calibration level 3, science); thinned per proposal, instrument and position',
    'xmm': 'HEASARC xmmmaster, https://heasarc.gsfc.nasa.gov',
    'chandra': 'HEASARC chanmaster, https://heasarc.gsfc.nasa.gov',
    'nustar': 'HEASARC numaster, https://heasarc.gsfc.nasa.gov',
}


class FetchError(RuntimeError):
    pass


def _now_mjd():
    return time.time() / 86400 + 40587


def tap(query, timeout=900):
    """HEASARC TAP query -> astropy Table (binary VOTable)."""
    from astropy.io.votable import parse_single_table
    u = TAP + '?' + urllib.parse.urlencode({'REQUEST': 'doQuery', 'LANG': 'ADQL', 'QUERY': query, 'MAXREC': '5000000'})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'eusurvey'}), timeout=timeout) as r:
                raw = r.read()
            break
        except Exception as e:
            if attempt == 4:
                raise FetchError('HEASARC: %s' % e)
            time.sleep(10 * (attempt + 1))
    if b'QUERY_STATUS" value="ERROR' in raw[:3000]:
        raise FetchError('HEASARC: query failed: %s' % raw[:600].decode('utf-8', 'replace'))
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        return parse_single_table(io.BytesIO(raw)).to_table(use_names_over_ids=True)


def _f(v):
    try:
        if np.ma.is_masked(v):
            return None
        v = float(v)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def _s(v):
    s = '' if v is None or np.ma.is_masked(v) else str(v)
    return s.strip()[:28]


def _i(v):
    try:
        return 0 if np.ma.is_masked(v) else int(v)
    except (TypeError, ValueError):
        return 0


def heasarc_rows(m, since):
    """-> [t, dur, prog, obs, inst, target, status, shape] of XMM-Newton / Chandra / NuSTAR observations starting at or
    after `since` (MJD), plus the ones without a time (planned)."""
    now = _now_mjd()
    out = []
    if m == 'xmm':
        t = tap('SELECT obsid, pno, name, ra, dec, time, duration, scheduled_duration FROM xmmmaster WHERE time >= %.5f OR time IS NULL' % since)
        for r in t:
            ra, de, tt = _f(r['ra']), _f(r['dec']), _f(r['time'])
            if ra is None or de is None:
                continue
            st = 2 if tt is None else (0 if tt <= now else 1)
            out.append([round(tt, 5) if tt else None, _i(r['duration']) or _i(r['scheduled_duration']), _i(r['pno']), _s(r['obsid']), 'EPIC',
                        _s(r['name']), st, [round(ra, 4), round(de, 4), 0.25]])
    elif m == 'chandra':
        t = tap('SELECT obsid, proposal, name, ra, dec, time, exposure, detector, status FROM chanmaster WHERE time >= %.5f OR time IS NULL' % since)
        for r in t:
            ra, de, tt = _f(r['ra']), _f(r['dec']), _f(r['time'])
            stat = _s(r['status']).lower()
            if ra is None or de is None or stat in ('untriggered', 'canceled', 'cancelled', 'discarded'):
                continue
            det = _s(r['detector']).upper() or 'ACIS-S'
            rad = CHANDRA.get(det, CHANDRA['ACIS-S']) / 60
            st = 0 if stat in ('archived', 'observed') else (1 if tt is not None else 2)
            if st == 1 and tt is not None and tt <= now and stat == 'scheduled':
                st = 1
            out.append([round(tt, 5) if tt else None, int(round((_f(r['exposure']) or 0) * (1000 if (_f(r['exposure']) or 0) < 2000 else 1))), _i(r['proposal']),
                        _s(r['obsid']), det, _s(r['name']), st, [round(ra, 4), round(de, 4), round(rad, 4)]])
    elif m == 'nustar':
        t = tap('SELECT obsid, prnb, name, ra, dec, roll_angle, time, end_time, exposure_a, observation_mode FROM numaster WHERE time >= %.5f OR time IS NULL' % since)
        for r in t:
            ra, de, tt = _f(r['ra']), _f(r['dec']), _f(r['time'])
            if ra is None or de is None:
                continue
            st = 2 if tt is None else (0 if tt <= now else 1)
            te = _f(r['end_time'])
            dur = int(round((te - tt) * 86400)) if tt and te else int(_f(r['exposure_a']) or 0)
            out.append([round(tt, 5) if tt else None, dur, _i(r['prnb']), _s(r['obsid']), 'FPMA/B', _s(r['name']), st,
                        [round(ra, 4), round(de, 4), 0.2, 0.2, round(_f(r['roll_angle']) or 0, 1)]])
    return out


# ---------------------------------------------------------------------------------------------- Hubble
def _min_rect(pts):
    """Smallest rectangle around 2-D points (tangent plane, degrees) -> (cx, cy, w, h, pa) with pa the angle of the h side
    east of north; rotating calipers over the hull edges."""
    from .missions import _hull
    h = _hull([(round(x, 6), round(y, 6)) for x, y in pts])
    if len(h) < 3:
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        return (sum(xs) / len(xs), sum(ys) / len(ys), max(xs) - min(xs) or 1e-3, max(ys) - min(ys) or 1e-3, 0.0)
    best = None
    H = np.array(h)
    for i in range(len(h)):
        e = H[(i + 1) % len(h)] - H[i]
        a = math.atan2(e[1], e[0])
        c, s = math.cos(a), math.sin(a)
        u = H[:, 0] * c + H[:, 1] * s
        v = -H[:, 0] * s + H[:, 1] * c
        area = (u.max() - u.min()) * (v.max() - v.min())
        if best is None or area < best[0]:
            uc, vc = (u.max() + u.min()) / 2, (v.max() + v.min()) / 2
            best = (area, uc * c - vc * s, uc * s + vc * c, u.max() - u.min(), v.max() - v.min(), a)
    _, cx, cy, wu, hv, a = best
    # u axis at angle a from +x (east); the v axis (the "h" side) at a + 90 deg from east = PA (east of north) of -a
    pa = (-math.degrees(a)) % 180
    return cx, cy, wu, hv, pa


def _hst_group(args):
    """One (proposal, instrument) group of CAOM rows -> thinned rows."""
    from .missions import footprint
    rows, link = args
    items = []
    for r in rows:
        p = footprint(r.get('s_region'))
        if not p:
            continue
        xs, ys = p[0::2], p[1::2]
        ra0 = xs[0]
        xs = [((x - ra0 + 180) % 360 - 180 + ra0) for x in xs]
        items.append((sum(xs) / len(xs) % 360, sum(ys) / len(ys), list(zip(xs, ys)), r))
    if not items:
        return []
    order = sorted(range(len(items)), key=lambda i: items[i][1])
    lab = list(range(len(items)))
    def root(i):
        while lab[i] != i:
            lab[i] = lab[lab[i]]; i = lab[i]
        return i
    for a in range(len(order)):
        i = order[a]
        for b in range(a + 1, len(order)):
            k = order[b]
            if items[k][1] - items[i][1] > link:
                break
            if abs(((items[k][0] - items[i][0] + 180) % 360 - 180) * math.cos(math.radians(items[i][1]))) <= link:
                lab[root(k)] = root(i)
    cl = {}
    for i in range(len(items)):
        cl.setdefault(root(i), []).append(items[i])
    out = []
    for its in cl.values():
        ra0, de0 = its[0][0], its[0][1]
        k = math.cos(math.radians(de0))
        pts = [(((x - ra0 + 180) % 360 - 180) * k, y - de0) for it in its for x, y in it[2]]
        cx, cy, w, h, pa = _min_rect(pts)
        ra, de = (ra0 + cx / max(k, 1e-3)) % 360, de0 + cy
        rs = [it[3] for it in its]
        ts = [r['t_min'] for r in rs if r.get('t_min')]
        tg = sorted({(r.get('target_name') or '').strip() for r in rs} - {'', 'ANY'})        # ANY: pure parallel
        r0 = rs[0]
        try:
            prog = int(r0.get('proposal_id'))
        except (TypeError, ValueError):
            prog = 0
        shape = [round(ra, 4), round(de, 4), round(max(w, 0.001), 3), round(max(h, 0.001), 3), int(round(pa)) % 180]   # sizes to 4", PA to 1 deg
        out.append([round(min(ts), 5) if ts else None, int(round(sum(r.get('t_exptime') or 0 for r in rs))), prog, '',
                    (r0.get('instrument_name') or '?').split('/')[0].strip(), tg[0][:28] if tg else '', 0, shape])
    return out


HST_INTERNAL = {'CCDFLAT', 'INTFLAT', 'DARK', 'BIAS', 'KSPOTS', 'WAVE', 'TUNGSTEN', 'DEUTERIUM', 'NONE'}


def hst_rows(raw, link=0.02, procs=None):
    from multiprocessing import Pool
    groups = {}
    for r in raw:
        if (r.get('target_name') or '').strip().upper() in HST_INTERNAL:                      # lamp flats etc.: no sky position
            continue
        groups.setdefault((r.get('proposal_id'), (r.get('instrument_name') or '?').split('/')[0].strip()), []).append(r)
    jobs = [(g, link) for g in groups.values()]
    out = []
    with Pool(procs or min(24, os.cpu_count() or 1)) as pool:                    # many groups: spread over the cores
        for part in pool.imap_unordered(_hst_group, jobs, chunksize=64):
            out += part
    return out


def fetch_hst(raw_dir, since, log=print):
    from .missions import fetch_caom
    return fetch_caom(raw_dir, 'HST', 3, since=since, extra=[{'paramName': 'intentType', 'values': ['science']}], step=10, log=log)


# ---------------------------------------------------------------------------------------------- update (one mission)
def _year(t):
    return time.gmtime((t - 40587) * 86400).tm_year


def update_archive(m, out_dir, raw_dir, full=False, schedule=True, log=print):
    """Fetch the mission's observations (all, or from the start of the year of its newest chunk or of 60 days ago, whichever
    is earlier: a missed run is caught up by the next one) and write YYYY.json, planned.json, manifest.json into out_dir."""
    from .missions import _write_chunk, _chunk_rows
    os.makedirs(out_dir, exist_ok=True)
    years = sorted(f[:-5] for f in os.listdir(out_dir) if len(f) == 9 and f[:4].isdigit() and f.endswith('.json'))
    full = full or not years
    if full:
        since = T_MIN[m]
    else:
        base = min(years[-1], str(_year(_now_mjd() - 60)))                     # not the newest chunk alone: Chandra's schedule reaches into the next year, and archives lag
        since = (time.mktime(time.strptime(base + '-01-01', '%Y-%m-%d')) - time.timezone) / 86400 + 40587
    log('  %s: since MJD %.0f%s' % (NAMES[m], since, ' (full)' if full else ''))
    if m == 'hst':
        from .skyarea import write_cover
        raw = fetch_hst(raw_dir, since, log=log)
        rows = hst_rows(raw)
        write_cover(out_dir, raw, since=None if full else since, internal=HST_INTERNAL)
    else:
        rows = heasarc_rows(m, since)
    done = [r for r in rows if r[0] is not None and r[6] in (0, 1)]
    planned = [r for r in rows if r[0] is None or r[6] == 2]
    if full and not done:
        raise FetchError('%s: no observations returned' % NAMES[m])
    by = {}
    for r in done:
        by.setdefault(str(_year(r[0])), []).append(r)
    if not full:
        for y in years:
            if y not in by and y < base:
                by[y] = _chunk_rows(os.path.join(out_dir, y + '.json'))
            elif y not in by:
                by[y] = []
    chunks = []
    for y in sorted(by):
        rs = sorted(by[y], key=lambda r: r[0])
        if not rs:
            continue
        h, n = _write_chunk(os.path.join(out_dir, y + '.json'), rs)
        chunks.append({'file': y + '.json', 'n': len(rs), 't0': rs[0][0], 't1': rs[-1][0], 'hash': h})
    for f in os.listdir(out_dir):
        if len(f) == 9 and f[:4].isdigit() and f.endswith('.json') and f[:4] not in by:
            os.remove(os.path.join(out_dir, f))
    outl = []
    if m in ('chandra', 'xmm'):
        from .outlines import update as update_outlines
        outl = update_outlines(m, out_dir, by, log=log)
    h, n = _write_chunk(os.path.join(out_dir, 'planned.json'), planned)
    chunks.append({'file': 'planned.json', 'n': len(planned), 'planned': True, 'hash': h})
    man_path = os.path.join(out_dir, 'manifest.json')
    old = json.load(open(man_path)) if os.path.exists(man_path) else None
    man = {'mission': m, 'name': NAMES[m], 'color': COLORS[m], 'updated': time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime()),
           'sources': [SOURCES[m]], 'labels': {'prog': LABELS[m][0], 'obs': LABELS[m][1]}, 'chunks': chunks, 'fields': []}
    from .pis import pis_entry
    man['pis'] = pis_entry(m, out_dir, old, log=log)
    if schedule:                                                                # a failure keeps the previous one: the pointings matter more
        from .schedules import update_schedule
        try:
            man['schedule'] = update_schedule(m, out_dir, log=log)
        except Exception as e:
            log('  %s: schedule not updated: %s' % (m, e))
            man['schedule'] = (old or {}).get('schedule')
    elif old:
        man['schedule'] = old.get('schedule')
    if outl:
        from .outlines import SOURCE
        man['outlines'] = outl
        man['sources'].append(SOURCE[m])
    if m == 'chandra':
        man['note'] = 'no roll-angle info'
    json.dump(man, open(man_path, 'w'), indent=1)
    size = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir))
    return man, sum(c['n'] for c in chunks if not c.get('planned')), len(planned), size
