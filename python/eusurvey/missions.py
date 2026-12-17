"""Pointings of other missions (JWST now; Roman and CSST later) for the widget's "Other missions" layer.

Output, per mission, in web/data/missions/<mission>/:
  manifest.json   {mission, name, updated, sources, chunks: [{file, n, t0, t1, hash}], fields: [...]}
  YYYY-MM.json    the executed pointings that started in that month (immutable once the month is over)
  planned.json    approved but not yet executed pointings (no times; rewritten at each update)

A chunk is {"cols": [...], "inst": [...], "rows": [...]}: one row per distinct footprint,
  [t (MJD start, or null), dur (s), program, observation, inst index, target, status, polygon]
with status 0 executed, 1 scheduled, 2 planned, and the polygon as a flat [ra, dec, ra, dec, ...] list (degrees,
4 decimals, convex hull of the product's footprint, at most 16 vertices).

JWST source: the MAST CAOM service (https://mast.stsci.edu/api/v0/), calibration level 3 (combined products,
executed) and -1 (planned observations). Raw query results are cached in data/raw/missions/.
"""
import hashlib
import json
import math
import os
import re
import time
import urllib.parse
import urllib.request

import numpy as np

MAST = 'https://mast.stsci.edu/api/v0/invoke'
COLS = 'obs_id,proposal_id,target_name,instrument_name,t_min,t_exptime,s_region,calib_level'
STATUS = {'executed': 0, 'scheduled': 1, 'planned': 2}


def _mast(params, page, pagesize, timeout=600):
    req = {'service': 'Mast.Caom.Filtered', 'format': 'json', 'params': params, 'pagesize': pagesize, 'page': page}
    data = urllib.parse.urlencode({'request': json.dumps(req)}).encode()
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(MAST, data=data, headers={'User-Agent': 'eusurvey'}), timeout=timeout) as r:
                d = json.load(r)
            if d.get('status') != 'ERROR':
                return d
            raise RuntimeError('status ERROR %s' % str(d.get('msg') or '')[:200])
        except Exception as e:                                                   # MAST times out or fails now and then
            if attempt == 4:
                raise
            print('  MAST page %d: %s; retrying' % (page, e))
            time.sleep(10 * (attempt + 1))


def fetch_jwst(raw_dir, level, since=None, pagesize=50000, log=print):
    return fetch_caom(raw_dir, 'JWST', level, since=since, pagesize=pagesize, step=10, log=log)      # longer windows take MAST many minutes, or time out


def fetch_caom(raw_dir, collection, level, since=None, pagesize=50000, extra=(), step=60, log=print):
    """All JWST CAOM rows of one calibration level (optionally t_min >= since, MJD), cached in raw_dir.
    MAST pages are not stable (rows repeat across pages, others go missing), so every query must fit in one page:
    executed observations are fetched in windows of start time (halved when too full), planned ones (no times)
    in one go, or in RA slices if there are too many."""
    os.makedirs(raw_dir, exist_ok=True)
    base = [{'paramName': 'obs_collection', 'values': [collection]}, {'paramName': 'calib_level', 'values': [level]}] + list(extra)
    if level == -1:
        key, todo = 's_ra', [(0.0, 360.0)]
    else:
        t0 = since if since is not None else 59580.0                            # 2022-01-01
        t1 = time.time() / 86400 + 40587 + 1
        key, todo = 't_min', [(a, min(t1, a + step)) for a in np.arange(t0, t1, step)]
    def one(win):                                                               # -> rows of the window (split when too full)
        a, e = win
        fn = os.path.join(raw_dir, '%s_l%d_%s%.3f-%.3f.json' % (collection.lower(), level, key, a, e))
        if os.path.exists(fn):
            return json.load(open(fn))['data']
        flt = base + [{'paramName': key, 'values': [{'min': float(a), 'max': float(e) - 1e-7}]}]
        d = _mast({'columns': COLS, 'filters': flt}, 1, pagesize)
        if d.get('status') != 'COMPLETE' or 'data' not in d or 'paging' not in d:
            raise FormatError('MAST: unexpected answer (status %r)' % d.get('status'))
        if d['paging']['rowsFiltered'] > len(d['data']):
            m = (a + e) / 2
            return one((a, m)) + one((m, e))
        json.dump(d, open(fn, 'w'))
        log('  %s level %d: %s %.1f-%.1f, %d rows' % (collection, level, key, a, e, len(d['data'])))
        return d['data']
    from concurrent.futures import ThreadPoolExecutor
    rows = []
    with ThreadPoolExecutor(max_workers=8) as ex:                               # MAST answers slowly; a few queries at once
        for part in ex.map(one, todo):
            rows += part
    seen, out = set(), []
    for r in rows:
        if r['obs_id'] not in seen:
            seen.add(r['obs_id']); out.append(r)
    return out


# ---------------------------------------------------------------------------------------------- geometry
def _hull(pts):
    """Convex hull (monotone chain) of [(x, y)], counter-clockwise."""
    pts = sorted(set(pts))
    if len(pts) < 3:
        return pts
    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, hi = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(hi) >= 2 and cross(hi[-2], hi[-1], p) <= 0:
            hi.pop()
        hi.append(p)
    return lo[:-1] + hi[:-1]


def _simplify(h, nmax=16):
    """Drop the hull vertices that cut the least area until at most nmax are left."""
    h = list(h)
    while len(h) > nmax:
        best, bi = None, 0
        for i in range(len(h)):
            a, b, c = h[i - 1], h[i], h[(i + 1) % len(h)]
            ar = abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
            if best is None or ar < best:
                best, bi = ar, i
        h.pop(bi)
    return h


def footprint(s_region):
    """CAOM s_region (POLYGON ..., possibly several) -> flat [ra, dec, ...] hull, or None."""
    if not s_region:
        return None
    nums = [float(v) for v in re.findall(r'[-+]?\d+\.?\d*(?:[eE][-+]?\d+)?', s_region)]
    if 'CIRCLE' in s_region.upper() and len(nums) >= 3:
        ra, dec, r = nums[:3]
        c = max(0.05, math.cos(math.radians(dec)))
        pts = [(ra + r / c * math.cos(a), dec + r * math.sin(a)) for a in [i * math.pi / 4 for i in range(8)]]
    else:
        pts = list(zip(nums[0::2], nums[1::2]))
    if len(pts) < 3:
        return None
    ra0 = pts[0][0]                                                            # unwrap RA around the first vertex
    pts = [((x - ra0 + 180) % 360 - 180 + ra0, y) for x, y in pts]
    if max(x for x, _ in pts) - min(x for x, _ in pts) > 30 or max(y for _, y in pts) - min(y for _, y in pts) > 30:
        return None                                                            # not a pointing (bad or all-sky region)
    h = _simplify(_hull(pts))
    out = []
    for x, y in h:
        out += [round(x % 360, 4), round(y, 4)]
    return out


# ---------------------------------------------------------------------------------------------- JWST
_OBS = [re.compile(r'^jw(\d{5})-o(\d{3})'), re.compile(r'^jw(\d{5})(\d{3})(\d{3})')]


def _prog_obs(obs_id, proposal_id):
    for rx in _OBS:
        m = rx.match(obs_id or '')
        if m:
            return int(m.group(1)), int(m.group(2)), (int(m.group(3)) if m.lastindex >= 3 else None)
    try:
        return int(proposal_id), 0, None
    except (TypeError, ValueError):
        return 0, 0, None


def _inst(name):
    return (name or '?').replace('/', ' ').strip()


def _merge(group, link=0.1):
    """Footprints of one observation and instrument -> clusters (centres closer than `link` degrees, chained),
    each one convex hull."""
    cen = []
    for r in group:
        p = r[7]
        cen.append((sum(p[0::2]) / (len(p) / 2), sum(p[1::2]) / (len(p) / 2)))
    lab = list(range(len(group)))
    def root(i):
        while lab[i] != i:
            lab[i] = lab[lab[i]]; i = lab[i]
        return i
    order = sorted(range(len(group)), key=lambda i: cen[i][1])
    for a in range(len(order)):                                                 # sweep in declination
        i = order[a]
        for b in range(a + 1, len(order)):
            k = order[b]
            if cen[k][1] - cen[i][1] > link:
                break
            dra = ((cen[k][0] - cen[i][0] + 180) % 360 - 180) * math.cos(math.radians(cen[i][1]))
            if abs(dra) <= link:
                lab[root(k)] = root(i)
    cl = {}
    for i in range(len(group)):
        cl.setdefault(root(i), []).append(group[i])
    out = []
    for rs in cl.values():
        ra0 = rs[0][7][0]
        pts = [((x - ra0 + 180) % 360 - 180 + ra0, y) for r in rs for x, y in zip(r[7][0::2], r[7][1::2])]
        h = _simplify(_hull(pts))
        poly = []
        for x, y in h:
            poly += [round(x % 360, 4), round(y, 4)]
        ts = [r[0] for r in rs if r[0]]
        tg = sorted({r[5] for r in rs if r[5]})
        out.append([min(ts) if ts else None, max(r[1] for r in rs), rs[0][2], rs[0][3], rs[0][4], tg[0] if tg else '', rs[0][6], poly])
    return out


def jwst_rows(raw, status):
    """CAOM rows -> [t, dur, prog, obs, inst, target, status, poly]: the footprints of each observation and
    instrument, merged into convex hulls of nearby groups."""
    groups = {}
    for r in raw:
        poly = footprint(r.get('s_region'))
        if not poly:
            continue
        prog, obs, visit = _prog_obs(r.get('obs_id'), r.get('proposal_id'))
        t = r.get('t_min')
        inst = _inst(r.get('instrument_name'))
        groups.setdefault((prog, obs, inst), []).append(
            [round(t, 5) if t else None, round(r.get('t_exptime') or 0), prog, obs, inst, (r.get('target_name') or '').strip(), STATUS[status], poly])
    out = []
    for g in groups.values():
        out += _merge(g)
    return out


def _mjd_month(t):
    s = time.gmtime((t - 40587) * 86400)
    return '%04d-%02d' % (s.tm_year, s.tm_mon)


def _write_chunk(path, rows):
    inst = sorted({r[4] for r in rows})
    ix = {v: i for i, v in enumerate(inst)}
    body = {'cols': ['t', 'dur', 'prog', 'obs', 'inst', 'target', 'status', 'poly'], 'inst': inst,
            'rows': [r[:4] + [ix[r[4]]] + r[5:] for r in rows]}
    txt = json.dumps(body, separators=(',', ':'))
    open(path, 'w').write(txt)
    return hashlib.sha1(txt.encode()).hexdigest()[:12], len(txt)


# ---------------------------------------------------------------------------------------------- JWST schedule (STScI)
STSCI_PAGE = 'https://www.stsci.edu/jwst/science-execution/observing-schedules'
STSCI_HEAD = ['VISIT ID', 'PCS MODE', 'VISIT TYPE', 'SCHEDULED START TIME', 'DURATION', 'SCIENCE INSTRUMENT AND MODE', 'TARGET NAME']


class FormatError(RuntimeError):
    """An upstream page or file no longer looks the way the parser expects."""


def _get(url, timeout=120):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'eusurvey'}), timeout=timeout) as r:
        return r.read().decode('utf-8', 'replace')


def stsci_reports(n=4):
    """URLs of the newest n weekly schedule reports (newest first)."""
    html = _get(STSCI_PAGE)
    links = re.findall(r'href="([^"]*/(\d{8})_report_(\d{8})\.txt)"', html)
    if not links:
        raise FormatError('no schedule reports (YYYYMMDD_report_YYYYMMDD.txt) linked from ' + STSCI_PAGE)
    links = sorted(set(links), key=lambda l: (l[1], l[2]), reverse=True)[:n]
    return [urllib.parse.urljoin(STSCI_PAGE, l[0]) for l in links]


def parse_stsci_report(txt, name=''):
    """Fixed-width STScI report -> [(t MJD, dur s, prog, obs, visit, inst, target, visit type)] (prime visits with a time)."""
    lines = txt.splitlines()
    hi = next((i for i, l in enumerate(lines) if l.startswith('VISIT ID')), None)
    if hi is None or hi + 1 >= len(lines) or not lines[hi + 1].startswith('---'):
        raise FormatError('%s: no "VISIT ID" header with a dashed rule below' % name)
    spans = [(m.start(), m.end()) for m in re.finditer(r'-+', lines[hi + 1])]
    heads = [lines[hi][a:e].strip() for a, e in spans]
    if heads[:len(STSCI_HEAD)] != STSCI_HEAD:
        raise FormatError('%s: columns changed: %s' % (name, heads))
    out = []
    for l in lines[hi + 2:]:
        if not l.strip():
            continue
        f = [l[a:(spans[k + 1][0] if k + 1 < len(spans) else len(l))].strip() for k, (a, e) in enumerate(spans)]
        if not f[0]:
            continue                                                            # continuation line (coordinated parallel, more targets)
        m = re.match(r'^(\d+):(\d+):(\d+)$', f[0])
        tm = re.match(r'^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)Z$', f[3])
        if not m:
            raise FormatError('%s: unexpected visit id %r' % (name, f[0]))
        if not tm:
            continue                                                            # parallels: ^ATTACHED TO PRIME^
        dm = re.match(r'^(\d+)/(\d\d):(\d\d):(\d\d)$', f[4])
        if not dm:
            raise FormatError('%s: unexpected duration %r' % (name, f[4]))
        dur = int(dm.group(1)) * 86400 + int(dm.group(2)) * 3600 + int(dm.group(3)) * 60 + int(dm.group(4))
        t = time.mktime(time.strptime(tm.group(1), '%Y-%m-%dT%H:%M:%S')) - time.timezone
        out.append([round(t / 86400 + 40587, 6), dur, int(m.group(1)), int(m.group(2)), int(m.group(3)), f[5], f[6], f[2]])
    if not out:
        raise FormatError('%s: no scheduled visits' % name)
    return out


def update_schedule(path, keep_days=45, n=4, log=print):
    """Merge the newest STScI reports into schedule.json; a newer report replaces the time span it covers."""
    old = json.load(open(path))['rows'] if os.path.exists(path) else []
    reps = stsci_reports(n)
    for url in reversed(reps):                                                  # oldest first, newer ones win
        rows = parse_stsci_report(_get(url), os.path.basename(url))
        t0, t1 = rows[0][0], max(r[0] for r in rows)
        old = [r for r in old if not (t0 <= r[0] <= t1)] + rows
        log('  %s: %d visits, %s to %s' % (os.path.basename(url), len(rows), _mjd_iso(t0), _mjd_iso(t1)))
    now = time.time() / 86400 + 40587
    rows = sorted([r for r in old if r[0] >= now - keep_days], key=lambda r: r[0])
    body = {'cols': ['t', 'dur', 'prog', 'obs', 'visit', 'inst', 'target', 'type'], 'source': STSCI_PAGE, 'reports': [os.path.basename(u) for u in reps], 'rows': rows}
    txt = json.dumps(body, separators=(',', ':'))
    open(path, 'w').write(txt)
    return hashlib.sha1(txt.encode()).hexdigest()[:12], rows


def _mjd_iso(t):
    return time.strftime('%Y-%m-%d %H:%M', time.gmtime((t - 40587) * 86400))


# ---------------------------------------------------------------------------------------------- JWST update
JWST_FIELDS = []                                                              # filled in jwst_fields.py


def _chunk_rows(path):
    d = json.load(open(path))
    return [r[:4] + [d['inst'][r[4]]] + r[5:] for r in d['rows']]


def split_fields(fields, rows, link=2.0, minor=0.15, log=print):
    """Named fields -> menu entries, one per compact area. rows: chunk rows (prog at 2, polygon at 7).
    The footprint centres of a field's programs are grouped (friends of friends, `link` degrees); each group becomes an
    entry 'name (area)' with cone [ra, dec, radius]; a small group (< `minor` of the footprints) far from any named
    area is left out of the menu (reported)."""
    from .jwst_fields import AREAS
    cen = {}
    for r in rows:
        p = np.asarray(r[7], float).reshape(-1, 2)
        ra = p[0, 0] + ((p[:, 0] - p[0, 0] + 180) % 360 - 180).mean()
        cen.setdefault(r[2], []).append((ra % 360, p[:, 1].mean(), float(np.hypot(((p[:, 0] - ra + 180) % 360 - 180) * math.cos(math.radians(p[:, 1].mean())), p[:, 1] - p[:, 1].mean()).max())))
    def sep(a, b):
        return math.hypot(((a[0] - b[0] + 180) % 360 - 180) * math.cos(math.radians((a[1] + b[1]) / 2)), a[1] - b[1])
    out = []
    for f in fields:
        pts = [c for p in f['programs'] for c in cen.get(p, [])]
        if not pts:
            out.append(dict(f)); continue
        lab = [-1] * len(pts); groups = []
        for i in range(len(pts)):
            if lab[i] >= 0: continue
            lab[i] = len(groups); st, g = [i], [i]
            while st:
                j = st.pop()
                for k in range(len(pts)):
                    if lab[k] < 0 and sep(pts[j], pts[k]) < link:
                        lab[k] = lab[i]; st.append(k); g.append(k)
            groups.append(g)
        if len(groups) == 1:
            out.append(dict(f)); continue
        for g in sorted(groups, key=len, reverse=True):
            x = sum(math.cos(math.radians(pts[k][1])) * math.cos(math.radians(pts[k][0])) for k in g)
            y = sum(math.cos(math.radians(pts[k][1])) * math.sin(math.radians(pts[k][0])) for k in g)
            z = sum(math.sin(math.radians(pts[k][1])) for k in g)
            c = (math.degrees(math.atan2(y, x)) % 360, math.degrees(math.atan2(z, math.hypot(x, y))))
            rad = max(sep(c, pts[k]) + pts[k][2] for k in g) + 0.1
            area = min(AREAS, key=lambda a: sep(c, AREAS[a]))
            if sep(c, AREAS[area]) > 1.5:
                area = None
            if area is None and len(g) < minor * len(pts):
                log('  field %s: %d footprints at %.2f %+.2f left out of the menu' % (f['name'], len(g), c[0], c[1])); continue
            e = dict(f, name=f['name'] if area and area in f['name'] else '%s (%s)' % (f['name'], area or '%.1f %+.1f' % c), cone=[round(c[0], 4), round(c[1], 4), round(rad, 3)])
            out.append(e)
    return out


def refresh_fields(out_dir, log=print):
    """Rewrite only the field menu of manifest.json from the chunks already there (after editing jwst_fields.py)."""
    import importlib
    from . import jwst_fields
    importlib.reload(jwst_fields)
    man_path = os.path.join(out_dir, 'manifest.json'); man = json.load(open(man_path))
    rows = [r for c in man['chunks'] for r in _chunk_rows(os.path.join(out_dir, c['file']))]
    man['fields'] = split_fields(jwst_fields.FIELDS, rows, log=log)
    json.dump(man, open(man_path, 'w'), indent=1)
    return man['fields']


def update_jwst(out_dir, raw_dir, full=False, schedule=True, resume=False, log=print):
    """Executed pointings (all, or since the start of the previous month), planned pointings and the schedule
    -> monthly chunks, planned.json, schedule.json, manifest.json in out_dir."""
    from .jwst_fields import FIELDS
    os.makedirs(out_dir, exist_ok=True)
    man_path = os.path.join(out_dir, 'manifest.json')
    old_months = sorted(f[:-5] for f in os.listdir(out_dir) if re.match(r'^\d{4}-\d\d\.json$', f))
    full = full or not old_months
    if not resume:                                                              # the raw cache only serves --resume after a failed run
        for f in os.listdir(raw_dir) if os.path.isdir(raw_dir) else []:
            if f.startswith(('jwst_l', 'hst_l')):
                os.remove(os.path.join(raw_dir, f))
    if full:
        raw3 = fetch_jwst(raw_dir, 3, log=log)
        since = None
    else:                                                                       # incremental: from the month before the newest chunk on (catches up missed runs)
        y, m = (int(v) for v in old_months[-1].split('-'))
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
        since = '%04d-%02d' % (y, m)
        t0 = time.mktime(time.strptime(since + '-01', '%Y-%m-%d')) - time.timezone
        raw3 = fetch_jwst(raw_dir, 3, since=t0 / 86400 + 40587, log=log)
    executed = jwst_rows(raw3, 'executed')
    from .skyarea import write_cover
    write_cover(out_dir, raw3, since=t0 / 86400 + 40587 if since else None)
    planned = jwst_rows(fetch_jwst(raw_dir, -1, log=log), 'planned')
    months = {}
    for r in executed:
        if r[0]:
            months.setdefault(_mjd_month(r[0]), []).append(r)
    if since:                                                                   # keep the older months as they are
        for mo in old_months:
            if mo < since:
                months.setdefault(mo, _chunk_rows(os.path.join(out_dir, mo + '.json')))
    done = {(r[2], r[3]) for rows in months.values() for r in rows}
    planned = [r for r in planned if (r[2], r[3]) not in done]                 # observed since: drop the plan
    if len(executed) == 0 and full:
        raise FormatError('MAST returned no executed JWST observations')
    chunks = []
    for mo in sorted(months):
        rows = sorted(months[mo], key=lambda r: r[0])
        h, n = _write_chunk(os.path.join(out_dir, mo + '.json'), rows)
        chunks.append({'file': mo + '.json', 'n': len(rows), 't0': rows[0][0], 't1': rows[-1][0], 'hash': h})
    for f in os.listdir(out_dir):
        if re.match(r'^\d{4}-\d\d\.json$', f) and f[:-5] not in months:
            os.remove(os.path.join(out_dir, f))
    h, n = _write_chunk(os.path.join(out_dir, 'planned.json'), planned)
    chunks.append({'file': 'planned.json', 'n': len(planned), 'planned': True, 'hash': h})
    sched = None
    if schedule:
        hs, srows = update_schedule(os.path.join(out_dir, 'schedule.json'), log=log)
        end = max(r[0] + r[1] / 86400 for r in srows)
        sched = {'file': 'schedule.json', 'hash': hs, 'n': len(srows), 'end': round(end, 5), 'end_iso': _mjd_iso(end)}
    elif os.path.exists(man_path):
        sched = json.load(open(man_path)).get('schedule')
    man = {'mission': 'jwst', 'name': 'JWST', 'color': '#f2b84b', 'updated': time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime()),
           'sources': ['MAST CAOM, https://mast.stsci.edu (calibration level 3: executed; -1: planned)',
                       'STScI weekly observing schedules, ' + STSCI_PAGE],
           'chunks': chunks, 'schedule': sched,
           'fields': split_fields(FIELDS, [r for rows in months.values() for r in rows] + planned, log=log)}
    from .pis import pis_entry
    man['pis'] = pis_entry('jwst', out_dir, json.load(open(man_path)) if os.path.exists(man_path) else None, log=log)
    json.dump(man, open(man_path, 'w'), indent=1)
    size = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir))
    return man, sum(len(v) for v in months.values()), len(planned), size


def check_lookahead(out_dir, days=1.0):
    """Raise if the schedule in out_dir ends less than `days` from now (the page would not know where JWST is)."""
    man = json.load(open(os.path.join(out_dir, 'manifest.json')))
    s = man.get('schedule')
    now = time.time() / 86400 + 40587
    if not s or s['end'] < now + days:
        raise FormatError('JWST schedule ends %s, less than %g day(s) ahead' % (s and s['end_iso'], days))
    return s['end_iso'], s['end'] - now
