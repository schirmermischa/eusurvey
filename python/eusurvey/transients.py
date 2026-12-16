"""Gamma-ray bursts and gravitational-wave events for the "Transients" layer, and the GRBs that Euclid observed.

  grb.json          GRBs with an accurate position (error radius <= 10 arcsec): Swift XRT, UVOT (HEASARC table
                    swiftgrbba, the Swift GRB table of the burst advocates). Coarse positions (BAT, Fermi GBM) are left out.
  gw.json           significant, not retracted LIGO/Virgo/KAGRA superevents (public GraceDB): time, false-alarm rate,
                    classification, luminosity distance and redshift (flat LambdaCDM, Planck 2018), and the outlines of
                    the 50 % and 90 % credible regions of the sky map.
  euclid_grb.json   GRBs inside a Euclid pointing of the reference survey (web/data/rsd.bin) that ends after the burst
                    (during it or up to a year later; earlier pointings are of no interest);
                    the survey follows the plan to the second, so a pointing before now counts as observed. The log
                    accumulates: entries stay when a later survey plan no longer has them.

All sources are public, without an account. A run is self-healing: GRBs are all fetched again (the table is small),
GW events of the last 60 days and new ones are fetched again (refined sky maps, retractions), older ones are kept.
"""
import base64
import io
import json
import math
import os
import time
import urllib.request

import numpy as np

GRB_ERR = 10.0                                                   # arcsec: largest error radius kept
GWOSC = 'https://gwosc.org/eventapi/json/allevents/'
GRACEDB = 'https://gracedb.ligo.org/api/superevents/?format=json&count=200&start=0'
MATCH_DAYS = 365                                                 # the log keeps matches within a year of the burst
UA = {'User-Agent': 'eusurvey (sky viewer; weekly update)'}


def _get(url, tries=5, timeout=120):
    for k in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()
        except Exception as e:                                   # noqa: BLE001 (network: retry, then give up)
            if k == tries - 1:
                raise
            time.sleep(5 * (k + 1))


def _mjd(gps):
    return 44244 + (gps - 18) / 86400                               # GPS seconds (GraceDB t_0) -> MJD (UTC, 18 leap seconds since 2017)


# ---------------------------------------------------------------------------------------------- GRBs
def fetch_grbs(log=print):
    from .archives import tap, _f, _s
    t = tap("SELECT name, time, xrt_ra, xrt_dec, xrt_error_radius, uvot_ra, uvot_dec, uvot_error_radius, redshift, "
            "error_radius, bat_t90, target_id FROM swiftgrbba")
    out = []
    for r in t:
        best = None
        for src in ('uvot', 'xrt'):
            ra, de, er = _f(r[src + '_ra']), _f(r[src + '_dec']), _f(r[src + '_error_radius'])
            if ra is None or de is None:
                continue
            if er is not None and er > GRB_ERR:
                continue
            best = (src.upper(), ra, de, er)
            break
        tm = _f(r['time'])
        if not best or tm is None:
            continue
        z = _s(r['redshift']).strip()
        t90 = _f(r['bat_t90'])
        sid = _f(r['target_id'])                                  # Swift target ID: its page in the XRT catalogue; none for bursts found by other satellites
        out.append({'name': _s(r['name']).strip(), 't': round(tm, 5), 'ra': round(best[1], 5), 'dec': round(best[2], 5),
                    'err': round(best[3], 2) if best[3] is not None else None, 'src': best[0],
                    'z': z or None, 't90': round(t90, 2) if t90 else None, 'sid': int(sid) if sid else None})
    out.sort(key=lambda g: g['t'])
    log('  GRBs: %d of %d with a position to %g" (XRT, UVOT)' % (len(out), len(t), GRB_ERR))
    if len(out) < 100:
        from .archives import FetchError
        raise FetchError('GRBs: only %d with an accurate position' % len(out))
    return out


# ---------------------------------------------------------------------------------------------- GW events
def _significant(s):
    L = s.get('labels') or []
    return s['superevent_id'][:1] == 'S' and ('ADVOK' in L or 'SIGNIF_LOCKED' in L or 'GCN_PRELIM_SENT' in L) and 'ADVNO' not in L


def _list_superevents(log=print):
    out, url = [], GRACEDB
    while url:
        d = json.loads(_get(url))
        out += d['superevents']
        url = d['links'].get('next')
    log('  GraceDB: %d public superevents' % len(out))
    return out


def _pick(files, kinds):
    """Newest file of the first kind present (GraceDB names the newest version without ',N')."""
    for k in kinds:
        if k in files:
            return k
    return None


def _skymap_name(files):
    names = [f for f in files if ',' not in f]
    for f in names:                                                       # the catalogue (GWTC) sky map, where there is one
        if 'PublicationSamples' in f and f.endswith('.multiorder.fits'):
            return f
    for pre in ('Bilby', 'LALInference', 'olib', 'cwb', 'mly', 'amplfi', 'bayestar'):
        for f in names:
            if f.startswith(pre) and f.endswith('.multiorder.fits'):
                return f
    for pre in ('Bilby', 'LALInference', 'cwb', 'olib', 'bayestar'):
        for f in names:
            if f.startswith(pre) and f.endswith('.fits.gz') and 'offaxis' not in f:
                return f
    return None


def _read_skymap(raw):
    """multi-order or flat HEALPix FITS -> (order per pixel, nested index, probability, header)"""
    from astropy.io import fits
    import gzip
    if raw[:2] == b'\x1f\x8b':
        raw = gzip.decompress(raw)
    with fits.open(io.BytesIO(raw)) as hl:
        h = hl[1].header
        d = hl[1].data
        if 'UNIQ' in d.columns.names:
            uniq = np.asarray(d['UNIQ'], np.int64)
            order = (np.log2(uniq // 4) // 2).astype(np.int64)
            ipix = uniq - 4 * 4 ** order
            area = 4 * math.pi / (12 * 4.0 ** order)
            prob = np.asarray(d['PROBDENSITY'], float) * area
        else:
            col = 'PROB' if 'PROB' in d.columns.names else d.columns.names[0]
            prob = np.asarray(d[col], float).ravel()
            nside = int(h.get('NSIDE') or math.isqrt(prob.size // 12))
            order = np.full(prob.size, int(round(math.log2(nside))), np.int64)
            ipix = np.arange(prob.size, dtype=np.int64)
            if str(h.get('ORDERING', 'NESTED')).upper().startswith('RING'):
                import healpy
                ipix = healpy.ring2nest(nside, ipix)
        return order, ipix, prob, dict(h)


def _region(order, ipix, prob, level, K):
    """Nested pixels at order K inside the smallest set holding `level` of the probability (by density)."""
    dens = prob / (4.0 ** -order)
    s = np.argsort(-dens)
    keep = s[:np.searchsorted(np.cumsum(prob[s]), level) + 1]
    out = []
    for o in np.unique(order[keep]):
        p = ipix[keep][order[keep] == o]
        if o >= K:
            out.append(p >> (2 * (o - K)))
        else:
            f = 4 ** (K - o)
            out.append((p[:, None] * f + np.arange(f)[None, :]).ravel())
    return np.unique(np.concatenate(out)) if out else np.zeros(0, np.int64)


def _outline(pix, K, tol_deg):
    """Boundary of a set of nested pixels at order K -> list of rings [ra, dec, ra, dec, ...] (simplified)."""
    import healpy
    nside = 2 ** K
    if not len(pix):
        return []
    b = healpy.boundaries(nside, pix, step=1, nest=True)               # (n, 3, 4): corners
    b = np.moveaxis(np.atleast_3d(b), 1, 2).reshape(-1, 4, 3)
    key = np.round(b * 2e6).astype(np.int64)
    edges = {}
    for i in range(len(pix)):
        for k in range(4):
            a, c = tuple(key[i, k]), tuple(key[i, (k + 1) % 4])
            e = (a, c) if a < c else (c, a)
            edges[e] = edges.get(e, 0) + 1
    nxt = {}
    vec = {}
    for (a, c), n in edges.items():
        if n == 1:
            nxt.setdefault(a, []).append(c); nxt.setdefault(c, []).append(a)
    for i in range(len(pix)):
        for k in range(4):
            vec[tuple(key[i, k])] = b[i, k]
    rings, used = [], set()
    for start in list(nxt):
        if start in used:
            continue
        ring, prev, cur = [start], None, start
        used.add(start)
        while True:
            cand = [c for c in nxt[cur] if c != prev and (c not in used or (c == start and len(ring) > 2))]
            if not cand:
                break
            c = cand[0]
            if c == start:
                break
            ring.append(c); used.add(c); prev, cur = cur, c
        if len(ring) >= 3:
            rings.append(_simplify([vec[k] for k in ring], tol_deg))
    rings.sort(key=len, reverse=True)
    out = []
    for r in rings[:12]:                                                  # the largest pieces
        if len(r) < 3:
            continue
        flat = []
        for v in r:
            flat += [round(math.degrees(math.atan2(v[1], v[0])) % 360, 3), round(math.degrees(math.asin(max(-1, min(1, v[2])))), 3)]
        out.append(flat)
    return out


def _simplify(pts, tol_deg):
    """Douglas-Peucker on the sphere (angle to the great circle through the segment end points), closed ring."""
    P = np.array(pts)
    tol = math.radians(tol_deg)
    n = len(P)
    if n < 8:
        return list(P)
    def dp(i, j, keep):
        a, b = P[i], P[j % n]
        nrm = np.cross(a, b); l = np.linalg.norm(nrm)
        idx = np.arange(i + 1, j) % n
        if not len(idx):
            return
        d = np.abs(P[idx] @ (nrm / l)) if l > 1e-12 else np.arccos(np.clip(P[idx] @ a, -1, 1))
        k = int(np.argmax(d))
        if d[k] > tol:
            m = i + 1 + k
            keep.add(m % n); dp(i, m, keep); dp(m, j, keep)
    far = int(np.argmax(np.arccos(np.clip(P @ P[0], -1, 1))))
    keep = {0, far}
    dp(0, far, keep); dp(far, n, keep)
    return [P[k] for k in sorted(keep)]


def _redshift(d_mpc):
    from astropy.cosmology import Planck18, z_at_value
    import astropy.units as u
    if not d_mpc or d_mpc <= 0:
        return None
    return float(z_at_value(Planck18.luminosity_distance, d_mpc * u.Mpc, zmax=20))


def gw_event(s, log=print):
    sid = s['superevent_id']
    files = json.loads(_get(s['links']['files']))
    ev = {'id': sid, 't': round(_mjd(s['t_0']), 5), 'far': s.get('far'), 'group': (s.get('preferred_event_data') or {}).get('group'),
          'url': 'https://gracedb.ligo.org/superevents/%s/view/' % sid}
    an = _pick(files, ['%s-update.json' % sid, '%s-initial.json' % sid, '%s-preliminary.json' % sid])
    if an:
        a = json.loads(_get(files[an])).get('event') or {}
        if a.get('classification'):
            ev['cls'] = {k: round(v, 3) for k, v in a['classification'].items()}
        if a.get('properties'):
            ev['props'] = {k: round(v, 3) for k, v in a['properties'].items()}
        ev['instruments'] = a.get('instruments')
    elif _pick(files, ['p_astro.json']) or any(f.endswith('p_astro.json') for f in files):
        pa = _pick(files, ['p_astro.json']) or sorted(f for f in files if f.endswith('p_astro.json') and ',' not in f)[0]
        ev['cls'] = {k: round(v, 3) for k, v in json.loads(_get(files[pa])).items()}
    sm = _skymap_name(files)
    if not sm:
        log('  %s: no sky map' % sid)
        return ev
    order, ipix, prob, h = _read_skymap(_get(files[sm], timeout=300))
    ev['skymap'] = sm
    dm, ds = h.get('DISTMEAN'), h.get('DISTSTD')
    if dm and ds and dm > 0:
        ev['dist'] = [round(dm, 1), round(ds, 1)]
        z = [_redshift(dm), _redshift(max(dm - ds, 1.0)), _redshift(dm + ds)]
        ev['z'] = [round(v, 4) if v else None for v in z]
    for lev, key in ((0.9, 'c90'), (0.5, 'c50')):
        pix9 = _region(order, ipix, prob, lev, 6)
        area = len(pix9) * 41252.96 / (12 * 4 ** 6)
        K = 8 if area < 100 else 7 if area < 1500 else 6                 # finer pixels for small regions
        pix = _region(order, ipix, prob, lev, K)
        ev['a' + key[1:]] = round(len(pix) * 41252.96 / (12 * 4 ** K), 1)
        ev[key] = _outline(pix, K, tol_deg={8: 0.1, 7: 0.2, 6: 0.4}[K])
    return ev


def fetch_gws(old, log=print):
    """old: {id: event} of the previous run -> {id: event}"""
    from .archives import FetchError
    allev = _list_superevents(log)
    if not allev:
        raise FetchError('GraceDB returned no superevents')
    now = time.time() / 86400 + 40587
    out = {}
    from concurrent.futures import ThreadPoolExecutor
    todo = []
    for s in allev:
        if not _significant(s):
            continue
        sid = s['superevent_id']
        if sid in old and old[sid].get('c90') is not None and _mjd(s['t_0']) < now - 60:
            out[sid] = old[sid]
        else:
            todo.append(s)
    log('  GW: %d significant events, %d to fetch' % (len(out) + len(todo), len(todo)))
    def one(s):
        try:
            return gw_event(s, log)
        except Exception as e:                                           # noqa: BLE001 (keep the old one; next run again)
            log('  %s: %s' % (s['superevent_id'], e))
            return old.get(s['superevent_id'])
    with ThreadPoolExecutor(max_workers=4) as ex:                           # a few requests at a time: GraceDB is shared
        for ev in ex.map(one, todo):
            if ev:
                out[ev['id']] = ev
    return out


def gwtc_names(events, log=print):
    """Set ev['gwtc'], the name in the published catalogues (GWTC), from the GWOSC event list: same time within 1.5 s.
    Without GWOSC the names of the previous run stay."""
    try:
        cat = json.loads(_get(GWOSC))['events'].values()
    except Exception as e:                                       # noqa: BLE001 (only the names are missing)
        log('  GWOSC: %s (catalogue names not updated)' % e)
        return
    cat = sorted((_mjd(c['GPS']), c.get('version') or 0, c['commonName']) for c in cat if c.get('GPS') and c['commonName'].startswith('GW'))
    t = np.array([c[0] for c in cat])
    n = 0
    for ev in events:
        near = [cat[i] for i in np.where(np.abs(t - ev['t']) * 86400 <= 1.5)[0]]
        if near:
            ev['gwtc'] = max(near, key=lambda c: c[1])[2]; n += 1         # the newest version
    log('  GWOSC: %d of %d events are in the published catalogues' % (n, len(events)))


# ---------------------------------------------------------------------------------------------- GRBs in Euclid pointings
EPS = math.radians(23.4392911)


def _ecl(ra, dec):
    a, d = np.radians(ra), np.radians(dec)
    x, y, z = np.cos(d) * np.cos(a), np.cos(d) * np.sin(a), np.sin(d)
    ye, ze = y * math.cos(EPS) + z * math.sin(EPS), -y * math.sin(EPS) + z * math.cos(EPS)
    return np.degrees(np.arctan2(ye, x)) % 360, np.degrees(np.arcsin(np.clip(ze, -1, 1)))


def _tiles(web_dir):
    """All tile centres (DR1 from skymap.json, DR2 / DR3 from skyextra.json) -> (ids, ra, dec, release)"""
    ids, ra, de, rel = [], [], [], []
    sk = json.load(open(os.path.join(web_dir, 'skymap.json')))
    for k, v in sk['tiles'].items():
        for t in v:
            ids.append(t[0]); ra.append(t[1]); de.append(t[2]); rel.append('DR1')
    try:
        R = json.load(open(os.path.join(web_dir, 'skyextra.json')))['releases']
        for name in R['order']:
            b = base64.b64decode(R[name]['b'])
            a = np.frombuffer(b, dtype=[('id', '<u4'), ('ra', '<u2'), ('de', '<u2')], count=R[name]['n'])
            ids += a['id'].tolist(); ra += (a['ra'] / 100).tolist(); de += (a['de'] / 100 - 90).tolist(); rel += [name] * len(a)
    except (OSError, KeyError):
        pass
    return np.array(ids), np.array(ra), np.array(de), np.array(rel), sk.get('tileSize', 0.5333)


def euclid_matches(grbs, web_dir, log=print):
    from .rsd import load_rsd
    hd, t = load_rsd(os.path.join(web_dir, 'rsd.bin'))
    f, p = t['fields'], t['pointings']
    t0 = (time.mktime(time.strptime(hd['t0'][:19], '%Y-%m-%dT%H:%M:%S')) - time.timezone) / 86400 + 40587
    fp = hd.get('footprint') or {}
    DX, DY = fp.get('dx', 0.709), fp.get('dy', 0.787)
    pt = t0 + p['t'] / 86400.0
    pe = pt + p['dur'] / 86400.0
    lon, lat, pa = p['lon'].astype(float), p['lat'].astype(float), np.radians(p['pa'].astype(float))
    sv = hd['codes']['survey']
    tid, tra, tde, trel, ts = _tiles(web_dir)
    now = time.time() / 86400 + 40587
    out = []
    for g in grbs:
        sel = np.where((pe >= g['t']) & (pt - g['t'] <= MATCH_DAYS))[0]           # the pointing ends after the burst
        if not len(sel):
            continue
        L, B = _ecl(g['ra'], g['dec'])
        l0, b0 = np.radians(lon[sel]), np.radians(lat[sel])
        l1, b1 = math.radians(float(L)), math.radians(float(B))
        cc = np.sin(b0) * math.sin(b1) + np.cos(b0) * math.cos(b1) * np.cos(l1 - l0)
        ok = cc > 0.99
        xi = math.cos(b1) * np.sin(l1 - l0) / cc                         # gnomonic, east / north in the ecliptic frame
        eta = (np.cos(b0) * math.sin(b1) - np.sin(b0) * math.cos(b1) * np.cos(l1 - l0)) / cc
        xi, eta = np.degrees(xi), np.degrees(eta)
        u = xi * np.sin(pa[sel]) + eta * np.cos(pa[sel])
        v = xi * np.cos(pa[sel]) - eta * np.sin(pa[sel])
        ins = sel[ok & (np.abs(u) <= DX / 2) & (np.abs(v) <= DY / 2)]
        best = {}
        for i in ins:                                                    # per field: the dither nearest in time
            fi = int(p['field'][i])
            if fi not in best or abs(pt[i] - g['t']) < abs(pt[best[fi]] - g['t']):
                best[fi] = i
        if not best:
            continue
        k = np.cos(np.radians(g['dec']))
        dd = np.hypot(((tra - g['ra'] + 180) % 360 - 180) * k, tde - g['dec'])
        near = np.where((np.abs(((tra - g['ra'] + 180) % 360 - 180) * k) <= ts / 2 + 0.02) & (np.abs(tde - g['dec']) <= ts / 2 + 0.02))[0]
        tiles, seen = [], set()
        for j in near[np.argsort(dd[near])]:                              # nearest first, each tile once (lowest release)
            if int(tid[j]) not in seen:
                seen.add(int(tid[j])); tiles.append((int(tid[j]), str(trel[j])))
        for fi, i in best.items():
            out.append({'grb': g['name'], 't_grb': g['t'], 'ra': g['ra'], 'dec': g['dec'], 'err': g['err'], 'src': g['src'],
                        'field': int(f['id'][fi]), 'dither': int(p['dither'][i]), 'survey': sv[int(f['survey'][fi])],
                        't_obs': round(float(pt[i]), 5), 'dur': int(p['dur'][i]), 'dt': round(float(pt[i] - g['t']), 3), 'during': bool(pt[i] <= g['t']),
                        'observed': bool(pt[i] <= now), 'tiles': [x[0] for x in tiles], 'tile_rel': [x[1] for x in tiles]})
    out.sort(key=lambda m: abs(m['dt']))
    log('  Euclid: %d GRB / pointing matches within %d days (%d within 30)' % (len(out), MATCH_DAYS, sum(abs(m['dt']) <= 30 for m in out)))
    return out, hd.get('source')


# ---------------------------------------------------------------------------------------------- update
def _stamp():
    return time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime())


def _dump(path, obj):
    tmp = path + '.part'
    with open(tmp, 'w') as fh:
        json.dump(obj, fh, separators=(',', ':'))
    os.replace(tmp, path)


def update_transients(out_dir, web_dir, log=print):
    """Write grb.json, gw.json, euclid_grb.json and manifest.json into out_dir (a scratch copy: swapped in by the caller)."""
    os.makedirs(out_dir, exist_ok=True)
    grbs = fetch_grbs(log)
    _dump(os.path.join(out_dir, 'grb.json'), {'updated': _stamp(), 'max_err': GRB_ERR, 'source': 'HEASARC swiftgrbba',
                                              'cols': ['name', 't', 'ra', 'dec', 'err', 'src', 'z', 't90', 'sid'],
                                              'rows': [[g[k] for k in ('name', 't', 'ra', 'dec', 'err', 'src', 'z', 't90', 'sid')] for g in grbs]})
    gp = os.path.join(out_dir, 'gw.json')
    old = {e['id']: e for e in json.load(open(gp))['events']} if os.path.exists(gp) else {}
    gws = fetch_gws(old, log)
    gwtc_names(gws.values(), log)
    _dump(gp, {'updated': _stamp(), 'source': 'GraceDB (public)', 'cosmology': 'flat LambdaCDM, Planck 2018 (H0 = 67.66, Om0 = 0.30966)',
               'events': sorted(gws.values(), key=lambda e: e['t'])})
    mp = os.path.join(out_dir, 'euclid_grb.json')
    oldm = json.load(open(mp))['matches'] if os.path.exists(mp) else []
    new, plan = euclid_matches(grbs, web_dir, log)
    keys = {(m['grb'], m['field']) for m in new}
    merged = new + [m for m in oldm if (m['grb'], m['field']) not in keys and m['t_obs'] + m.get('dur', 0) / 86400 >= m['t_grb']]
    merged.sort(key=lambda m: abs(m['dt']))
    _dump(mp, {'updated': _stamp(), 'plan': plan, 'days': MATCH_DAYS, 'matches': merged})
    _dump(os.path.join(out_dir, 'manifest.json'), {'updated': _stamp(), 'grb': len(grbs), 'gw': len(gws), 'matches': len(merged)})
    return len(grbs), len(gws), len(merged)
