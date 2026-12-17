"""Observing schedules of Hubble, XMM-Newton, Chandra and NuSTAR: schedule.json, where each telescope points at a date.

Same file as for JWST (missions.update_schedule), with two more columns for the position:
  [t MJD, dur s, proposal, observation, visit, instrument, target, type, ra, dec]      (degrees; null: not published)

Sources (all public; none of them allows requests from other web pages, so they are read here and not in the browser):
  Hubble       STScI weekly timelines, posted about a week ahead. They hold every exposure with its target name but no
               positions: those come from the public phase 2 file of each proposal. Exposures of a visit on the same
               target are one row; internal calibrations (darks, biases, lamps) only where no target is observed.
  XMM-Newton   ESA short-term schedule, the past week to 2-4 weeks ahead, renewed every 8 hours
  Chandra      CXC short-term schedule, the current and last week; start and exposure time. Its positions are those of the
               aspect camera, a few arcminutes off; the widget uses the target position of the observation where it has it.
  NuSTAR       NuSTAR SOC short-range schedule, about a week
Targets of opportunity and anomalies change the schedules at short notice.
"""
import calendar
import hashlib
import html
import json
import os
import re
import time
import urllib.error
import xml.etree.ElementTree as ET

from .missions import FormatError, _get, _mjd_iso

HST_DIR = 'https://www.stsci.edu/ftp/observing/weekly_timeline/'
HST_APT = 'https://www.stsci.edu/hst/phase2-public/%d.apt'
XMM = 'https://xmm-tools.cosmos.esa.int/external/xmm_sched/short_term_schedule.php'
CHANDRA = 'https://cxc.harvard.edu/target_lists/stscheds/index.html'
NUSTAR = 'https://nustarsoc.caltech.edu/NuSTAR_Public/NuSTAROperationSite/Schedule.php'
PAGES = {'hst': HST_DIR, 'xmm': XMM, 'chandra': CHANDRA, 'nustar': NUSTAR}
INTERNAL = re.compile(r'^(DARK|BIAS|WAVE|TUNGSTEN|DEUTERIUM|NONE|CCDFLAT|INTFLAT|KSPOTS|DARK-EARTH-CALIB)|ANNEAL')


def _doy(year, doy, hms):
    h, m, s = hms.split(':')
    return calendar.timegm((int(year), 1, 1, 0, 0, 0)) / 86400 + 40587 + int(doy) - 1 + (int(h) * 3600 + int(m) * 60 + float(s)) / 86400


def _utc(s):
    return calendar.timegm(time.strptime(s, '%Y-%m-%d %H:%M:%S')) / 86400 + 40587


def _hexa(ra, dec):
    r = [float(v) for v in re.split(r'[:\s]+', ra.strip())]
    d = [float(v) for v in re.split(r'[:\s]+', dec.strip().lstrip('+-'))]
    a = 15 * (r[0] + r[1] / 60 + r[2] / 3600)
    b = d[0] + d[1] / 60 + d[2] / 3600
    return round(a, 5), round(-b if dec.strip().startswith('-') else b, 5)


def _cells(page):
    """Table rows of an HTML page -> lists of cell texts."""
    for tr in re.findall(r'(?is)<tr\b.*?(?=<tr\b|</table)', page):
        yield [' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', c)).split()) for c in re.findall(r'(?is)<td\b[^>]*>(.*?)(?=<td\b|</td|</tr|$)', tr)]


def parse_xmm(page):
    out = []
    for c in _cells(page):
        if len(c) < 9 or not re.match(r'^\d{10}$', c[1]):
            continue
        t0, t1 = _utc(c[6]), _utc(c[7])
        out.append([round(t0, 6), int(round((t1 - t0) * 86400)), int(c[1][:6]), c[1], '', c[8], c[2], ''] + list(_hexa(c[3], c[4])))
    return out


def parse_nustar(page):
    out = []
    for c in _cells(page.split('Long Range Observatory Schedule')[0]):
        if len(c) < 7 or not re.match(r'^\d{4}:\d{3}:\d\d:\d\d:\d\d$', c[0]) or not re.match(r'^\d{11}$', c[2]):
            continue
        t0, t1 = (_doy(*v.split(':', 2)) for v in c[:2])
        out.append([round(t0, 6), int(round((t1 - t0) * 86400)), 0, c[2], '', 'FPMA/B', c[3], '', round(float(c[4]), 5), round(float(c[5]), 5)])
    return out


def parse_chandra(page):
    out = []
    rx = re.compile(r'^\s*(?:----|\d+)(?:\s+P\d)?\s+(\d+)\s+(?:(\d+)\s+)?(.*?)\s+(\d{4}):(\d{3}):(\d\d:\d\d:[\d.]+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(.*)$')
    for pre in re.findall(r'(?is)<pre id="schedule">(.*?)</pre', page):
        n = len(out)
        for line in html.unescape(re.sub(r'<[^>]+>', '', pre)).splitlines():
            m = rx.match(line)
            if not m:
                continue
            pos = re.findall(r'-?\d+\.\d{4}\b', m.group(10))
            cal = m.group(3).startswith('CAL-ER')
            inst = 'engineering' if cal else m.group(8) + ('' if m.group(9) in ('NONE', '--') else ' ' + m.group(9))
            out.append([round(_doy(m.group(4), m.group(5), m.group(6)), 6), int(round(float(m.group(7)) * 1000)), 0, m.group(1), '', inst,
                        m.group(3).strip(), 'CAL' if cal else ''] + ([float(pos[0]), float(pos[1])] if len(pos) > 1 else [None, None]))
        if len(out) == n:
            raise FormatError('Chandra schedule: a table without observations')
    return out


def hst_visits(txt):
    """Weekly timeline -> rows without positions, one per visit and target; internal calibrations in the gaps between them."""
    rx = re.compile(r'^(\d{4})\.(\d{3}) (\d\d:\d\d:\d\d) (\d\d:\d\d:\d\d)  ([0-9]{5})(\w\w)  .{10} \S+ +(\S.{29}) (.{8}) ')
    vis = []
    for line in txt.splitlines():
        m = rx.match(line)
        if not m:
            continue
        a, b = _doy(m.group(1), m.group(2), m.group(3)), _doy(m.group(1), m.group(2), m.group(4))
        b += b < a                                                              # past midnight
        tg, ins = m.group(7).strip(), m.group(8).strip()
        if tg == 'ANY':                                                         # pure parallel: rides along with another visit
            continue
        key = (m.group(5), m.group(6), tg)
        e = next((v for v in reversed(vis[-12:]) if v[0] == key and a - v[2] < 0.15), None)
        if e:
            e[1], e[2] = min(e[1], a), max(e[2], b); e[3].add(ins)
        else:
            vis.append([key, a, b, {ins}])
    if not vis:
        raise FormatError('HST timeline: no exposures')
    ext = sorted((v for v in vis if not INTERNAL.match(v[0][2])), key=lambda v: v[1])
    busy = []
    for v in ext:
        if busy and v[1] <= busy[-1][1]:
            busy[-1][1] = max(busy[-1][1], v[2])
        else:
            busy.append([v[1], v[2]])
    cal = [v for v in vis if INTERNAL.match(v[0][2]) and not any(v[1] < b and v[2] > a for a, b in busy)]
    last = 0
    keep = []
    for v in sorted(cal, key=lambda v: v[1]):                                   # several at once: one
        if v[1] >= last:
            keep.append(v); last = v[2]
    return [[round(a, 6), int(round((b - a) * 86400)), int(k[0]), '', k[1], ', '.join(sorted(ins)), k[2], 'CAL' if INTERNAL.match(k[2]) else '', None, None]
            for k, a, b, ins in sorted(ext + keep, key=lambda v: v[1])]


def hst_targets(prog):
    """Fixed targets of a proposal (public phase 2 file) -> {name: (ra, dec)}; moving targets have no position."""
    try:
        root = ET.fromstring(_get(HST_APT % prog))
    except (urllib.error.HTTPError, ET.ParseError):
        return {}
    out = {}
    for t in root.iter('FixedTarget'):
        p = t.find('.//EquatorialPosition')
        v = p.get('Value', '').split() if p is not None else []
        if len(v) == 6:
            try:
                out[t.get('Name', '').strip()] = _hexa(' '.join(v[:3]), ' '.join(v[3:]))
            except ValueError:
                pass
    return out


def hst_rows(old, n=5, log=print):
    names = re.findall(r'href="(timeline_(\d\d)_(\d\d)_(\d\d))"', _get(HST_DIR))
    if not names:
        raise FormatError('no weekly timelines listed at ' + HST_DIR)
    names = sorted({(y, m, d, f) for f, m, d, y in names})[-n:]
    known = {(r[2], r[6]): (r[8], r[9]) for r in old if r[8] is not None}
    out = []
    for y, m, d, f in names:
        rows = hst_visits(_get(HST_DIR + f))
        t0, t1 = rows[0][0], rows[-1][0]
        out = [r for r in out if not t0 <= r[0] <= t1] + rows
        log('  %s: %d visits, %s to %s' % (f, len(rows), _mjd_iso(t0), _mjd_iso(t1)))
    from concurrent.futures import ThreadPoolExecutor
    need = sorted({r[2] for r in out if r[7] != 'CAL' and (r[2], r[6]) not in known})
    with ThreadPoolExecutor(max_workers=6) as ex:
        tg = dict(zip(need, ex.map(hst_targets, need)))
    log('  positions from %d phase 2 files' % len(need))
    for r in out:
        if r[7] == 'CAL':
            continue
        k = (r[2], r[6])
        if k not in known:
            T = tg[r[2]]
            known[k] = T.get(r[6]) or next((v for a, v in T.items() if len(r[6]) >= 30 and a.startswith(r[6])), None) or (None, None)
        r[8], r[9] = known[k]
    return out


def update_schedule(m, out_dir, keep_days=45, log=print):
    """Merge the newest schedule into schedule.json of out_dir -> manifest entry. What is fetched replaces everything from its
    first observation on; earlier ones stay for keep_days."""
    path = os.path.join(out_dir, 'schedule.json')
    old = json.load(open(path))['rows'] if os.path.exists(path) else []
    rows = hst_rows(old, log=log) if m == 'hst' else {'xmm': parse_xmm, 'chandra': parse_chandra, 'nustar': parse_nustar}[m](_get(PAGES[m]))
    if not rows:
        raise FormatError('%s schedule: no observations at %s' % (m, PAGES[m]))
    rows.sort(key=lambda r: r[0])
    now = time.time() / 86400 + 40587
    rows = [r for r in old if now - keep_days <= r[0] < rows[0][0]] + [r for r in rows if r[0] >= now - keep_days]
    body = {'cols': ['t', 'dur', 'prog', 'obs', 'visit', 'inst', 'target', 'type', 'ra', 'dec'], 'source': PAGES[m], 'rows': rows}
    txt = json.dumps(body, separators=(',', ':'), ensure_ascii=False)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(txt)
    end = max(r[0] + r[1] / 86400 for r in rows)
    log('  %s schedule: %d rows, to %s; %d without a position' % (m, len(rows), _mjd_iso(end), sum(r[8] is None for r in rows)))
    return {'file': 'schedule.json', 'hash': hashlib.sha1(txt.encode()).hexdigest()[:12], 'n': len(rows), 'end': round(end, 5), 'end_iso': _mjd_iso(end), 'source': PAGES[m]}


def update_schedules(missions, base, log=print):
    """Only the schedules, of the missions in folder base (JWST too), with their manifests -> names of those that failed."""
    from .missions import update_schedule as jwst
    failed = []
    for m in missions:
        d = os.path.join(base, m)
        mp = os.path.join(d, 'manifest.json')
        sp = os.path.join(d, 'schedule.json')
        before = open(sp).read() if os.path.exists(sp) else None
        try:
            man = json.load(open(mp))
            if m == 'jwst':
                h, rows = jwst(sp, log=log)
                end = max(r[0] + r[1] / 86400 for r in rows)
                man['schedule'] = {'file': 'schedule.json', 'hash': h, 'n': len(rows), 'end': round(end, 5), 'end_iso': _mjd_iso(end)}
            else:
                man['schedule'] = update_schedule(m, d, log=log)
            json.dump(man, open(mp, 'w'), indent=1)
        except Exception as e:
            log('error: %s schedule: %s' % (m, e))
            if before is not None:
                open(sp, 'w').write(before)
            failed.append(m + ' schedule')
    return failed
