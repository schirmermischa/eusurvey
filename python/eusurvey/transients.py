"""Gamma-ray bursts and gravitational-wave events for the "Transients" layer, and the GRBs that Euclid observed.

  grb.json          GRBs with a position (HEASARC table swiftgrbba, the Swift GRB table of the burst advocates): the best
                    of UVOT, XRT and BAT, with its 90 % error radius in arcsec (BAT: given in arcmin). The viewer chooses the
                    largest error it shows (1.1" ~ UVOT, 20" ~ XRT, 8' ~ BAT, or all). Bursts with a position but no radius
                    are left out unless UVOT or XRT gave it.
  grb_gbm.json      Fermi GBM bursts (HEASARC fermigbrst): err is the statistical 1-sigma radius (in arcsec); the circle
                    drawn adds GBM_SYS (Connaughton et al. 2015: systematic 3.7 deg, 68 %) in quadrature: about a 68 % region.
                    Bursts with error 0 (positioned by another instrument) or 50 (not determined) are left out.
  grb_web.json      the other bursts of GRBweb (P. Coppin, IceCube; https://user-web.icecube.wisc.edu/~grbweb_public/), those not in
                    grb.json, grb_gbm.json or grb_lat.json, with a position and an error: SVOM, Einstein Probe, the IPN / Greiner list,
                    others from GCN Circulars, BATSE and BeppoSAX. err: about 90 % (GRBweb's 1-sigma x 2.15; IPN / Greiner list: as given)
  grb_lat.json      Fermi LAT bursts (HEASARC fermilgrb, the second LAT GRB catalogue, Ajello et al. 2019; to 2022):
                    err: the localisation error of the LAT transient factory, confidence not stated by the table.
  gw.json           significant, not retracted LIGO/Virgo/KAGRA superevents (public GraceDB, since 2019), and the events of
                    2015 to 2017 (GWTC-1, see gw_first): time, false-alarm rate,
                    classification, luminosity distance and redshift (flat LambdaCDM, Planck 2018), and the outlines of
                    the 50 % and 90 % credible regions of the sky map.
  gw/<id>.bin       the sky map of each event for the heat map: probability, and distance with its standard deviation (see
                    heat_bytes)
  euclid_grb.json   Swift GRBs whose error circle (or, without a radius, position) touches a Euclid pointing of the reference survey (web/data/rsd.bin) that ends after the burst
                    (during it or up to a year later; earlier pointings are of no interest);
                    the survey follows the plan to the second, so a pointing before now counts as observed. The log
                    accumulates: entries stay when a later survey plan no longer has them.

All sources are public, without an account. A run is self-healing: GRBs are all fetched again (the table is small),
GW events of the last 60 days and new ones are fetched again (refined sky maps, retractions), older ones are kept.
"""
import base64
import gzip
import io
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import numpy as np

GRB_MATCH_ERR = None                                             # arcsec: largest error matched with Euclid pointings (None: all Swift bursts, BAT too)
GRB_ERR = None                                                   # arcsec: largest error radius kept (None: all; the viewer has a menu)
GWOSC = 'https://gwosc.org/eventapi/json/allevents/'
GWTC1 = 'https://dcc.ligo.org/public/0157/P1800381/007/%s_skymap.fits.gz'   # sky maps of O1 and O2 (2015 to 2017), which GraceDB does not have
GRACEDB = 'https://gracedb.ligo.org/api/superevents/?format=json&count=200&start=0'
MATCH_DAYS = 365                                                 # the log keeps matches within a year of the burst
UA = {'User-Agent': 'eusurvey (sky viewer; weekly update)'}


# Everything this module downloads comes from these hosts, over https. URLs that GraceDB hands out in its JSON (file lists, next page) are
# checked against this list before they are opened, so a changed or spoofed response cannot make the job read file:// or ftp:// addresses
# or contact other hosts. A redirect has to stay on https.
ALLOWED_HOSTS = {'gracedb.ligo.org', 'gwosc.org', 'dcc.ligo.org', 'user-web.icecube.wisc.edu'}
MAX_BYTES = 256 * 2 ** 20
EVENT_ID = re.compile(r'(S\d{6}[a-z]{1,3}|GW\d{6}(_\d{6})?)\Z')       # GraceDB superevents, GWTC names: used in URLs and file names


def _check_url(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme != 'https' or u.hostname not in ALLOWED_HOSTS or u.username or u.password or u.port not in (None, 443):
        raise ValueError('refusing to fetch %r (https from %s only)' % (url[:120], ', '.join(sorted(ALLOWED_HOSTS))))
    return url


def _check_id(ident):
    if not isinstance(ident, str) or not EVENT_ID.match(ident):
        raise ValueError('unexpected event id %r' % (ident if not isinstance(ident, str) else ident[:40]))
    return ident


def _event_path(folder, ident):
    """folder/<ident>.bin, for a checked id, and certain to be inside folder."""
    p = os.path.join(folder, _check_id(ident) + '.bin')
    if os.path.dirname(os.path.realpath(p)) != os.path.realpath(folder):
        raise ValueError('path outside %s: %r' % (folder, ident))
    return p


class _HttpsRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != 'https':
            raise urllib.error.HTTPError(req.full_url, code, 'redirect to a non-https address refused', headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_HttpsRedirect)


def _get(url, tries=5, timeout=120, max_bytes=MAX_BYTES):
    _check_url(url)
    for k in range(tries):
        try:
            with _OPENER.open(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                b = r.read(max_bytes + 1)
            if len(b) > max_bytes:
                raise ValueError('%s: more than %d MB' % (url[:80], max_bytes >> 20))
            return b
        except ValueError:
            raise
        except Exception as e:                                   # noqa: BLE001 (network: retry, then give up)
            if k == tries - 1:
                raise
            time.sleep(5 * (k + 1))


def _mjd(gps):
    leap = 18 if gps >= 1167264018 else 17 if gps >= 1119744017 else 16     # since 2017, July 2015, July 2012
    return 44244 + (gps - leap) / 86400                             # GPS seconds (GraceDB t_0) -> MJD (UTC)


# ---------------------------------------------------------------------------------------------- GRBs
def fetch_grbs(log=print):
    from .archives import tap, _f, _s
    t = tap("SELECT name, time, ra, dec, xrt_ra, xrt_dec, xrt_error_radius, uvot_ra, uvot_dec, uvot_error_radius, redshift, "
            "error_radius, bat_t90, target_id FROM swiftgrbba")
    out = []
    for r in t:
        best = None
        for src in ('uvot', 'xrt'):
            ra, de, er = _f(r[src + '_ra']), _f(r[src + '_dec']), _f(r[src + '_error_radius'])
            if ra is None or de is None:
                continue
            if er is not None and GRB_ERR is not None and er > GRB_ERR:
                continue
            best = (src.upper(), ra, de, er)
            break
        if not best:                                                  # BAT (or, for bursts it did not trigger on, another satellite): radius in arcmin
            ra, de, er = _f(r['ra']), _f(r['dec']), _f(r['error_radius'])
            if ra is not None and de is not None and er is not None and (GRB_ERR is None or er * 60 <= GRB_ERR):
                best = ('BAT', ra, de, er * 60)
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
    log('  GRBs: %d of %d with a position%s (UVOT, XRT, BAT)' % (len(out), len(t), '' if GRB_ERR is None else ' to %g"' % GRB_ERR))
    if len(out) < 100:
        from .archives import FetchError
        raise FetchError('GRBs: only %d with an accurate position' % len(out))
    return out


GBM_SYS = 3.7                                                    # deg: GBM systematic error, 68 % (Connaughton et al. 2015, ApJS 216, 32)
GRB_COLS = ['name', 't', 'ra', 'dec', 'err', 'src', 'z', 't90', 'sid']


def fetch_gbm(log=print):
    from .archives import tap, _f, _s
    t = tap("SELECT name, trigger_time, ra, dec, error_radius, t90 FROM fermigbrst")
    out = []
    for r in t:
        ra, de, er, tm = _f(r['ra']), _f(r['dec']), _f(r['error_radius']), _f(r['trigger_time'])
        if ra is None or de is None or er is None or tm is None or er <= 0 or er >= 50:
            continue
        t90 = _f(r['t90'])
        out.append({'name': _s(r['name']).strip(), 't': round(tm, 5), 'ra': round(ra, 4), 'dec': round(de, 4), 'err': round(er * 3600, 1),
                    'src': 'GBM', 'z': None, 't90': round(t90, 3) if t90 else None, 'sid': None})
    out.sort(key=lambda g: g['t'])
    log('  Fermi GBM: %d of %d bursts with a GBM position' % (len(out), len(t)))
    return out


def fetch_lat(log=print):
    from .archives import tap, _f, _s
    t = tap('SELECT name, "time", ra, dec, error_radius, gcn_name, redshift, gbm_cat_t90 FROM fermilgrb')
    out = []
    for r in t:
        ra, de, er, tm = _f(r['ra']), _f(r['dec']), _f(r['error_radius']), _f(r['time'])
        if ra is None or de is None or er is None or tm is None or er <= 0:
            continue
        gn = _s(r['gcn_name']).strip()
        z = _f(r['redshift']); t90 = _f(r['gbm_cat_t90'])
        out.append({'name': ('GRB ' + gn[3:]) if gn.startswith('GRB') and gn[3:4] != ' ' else gn or _s(r['name']).strip(), 't': round(tm, 5),
                    'ra': round(ra, 4), 'dec': round(de, 4), 'err': round(er * 3600, 1), 'src': 'LAT', 'z': ('%g' % z) if z else None,
                    't90': round(t90, 3) if t90 else None, 'sid': None})
    out.sort(key=lambda g: g['t'])
    log('  Fermi LAT: %d of %d bursts' % (len(out), len(t)))
    return out


def grb_extra(out_dir, log=print):
    """grb_<detector>.json of the detectors with a HEASARC table; a detector that fails keeps its old file."""
    n = {}
    for det, fn, src, note in (('gbm', fetch_gbm, 'HEASARC fermigbrst (Fermi GBM Burst Catalog)', 'err: statistical 1-sigma radius; systematic %g deg (68 %%, Connaughton et al. 2015) to be added in quadrature' % GBM_SYS),
                               ('lat', fetch_lat, 'HEASARC fermilgrb (Fermi LAT Second Gamma-Ray Burst Catalog, Ajello et al. 2019)', 'err: localisation error of the LAT transient factory (confidence not stated)')):
        try:
            g = fn(log)
        except Exception as e:                                           # noqa: BLE001 (network: keep the old file)
            log('  %s: %s' % (det, e))
            continue
        d = {'updated': _stamp(), 'source': src, 'note': note, 'cols': GRB_COLS, 'rows': [[x[k] for k in GRB_COLS] for x in g]}
        if det == 'gbm':
            d['sys_deg'] = GBM_SYS
        _dump(os.path.join(out_dir, 'grb_%s.json' % det), d)
        n[det] = len(g)
    return n


# ---------------------------------------------------------------------------------------------- GRBweb
GRBWEB = 'https://user-web.icecube.wisc.edu/~grbweb_public/GRBweb2.sqlite'
GRBWEB_COLS = {'GRB_name', 'GRB_name_Fermi', 'ra', 'decl', 'pos_error', 'pos_error_source', 'ra_source', 'T90', 'redshift', 'GBM_located', 'mjd'}
SIG90 = 2.146                                                    # 90 % radius / 1-sigma of a 2-d Gaussian
WEB_MATCH = 480.0                                                # arcsec: GRBweb bursts matched with Euclid pointings up to this 90 % radius


def web_det(src):
    """GRBweb's source of a position -> (detector of the viewer, short source text)."""
    s = (src or '').replace('GCN_circulars,', '').strip()
    if s.startswith('SVOM'):
        return 'svom', s.replace(' Det', '')
    if s.startswith('EP-') or s.startswith('Einstein'):
        return 'ep', s.replace(' Det', '')
    if s == 'IPN':
        return 'ipn', 'IPN / Greiner list'
    if s in ('BATSE', 'BeppoSAX'):
        return 'hist', s
    if s == 'Fermi_GBM' or 'GBM' in s:
        return None, s                                           # GBM: grb_gbm.json (with the systematic error)
    return 'other', (s.replace('_', ' ').replace(' Det', '').replace(' Other', '') or 'GCN') + (' (GCN)' if src and src.startswith('GCN') else '')


def parse_grbweb(path, known_names, known_t, log=print):
    """Rows of GRBweb's Summary table that are not known yet (name, or time within 5 minutes), with a position and an error."""
    import bisect
    import sqlite3
    c = sqlite3.connect('file:%s?mode=ro' % urllib.parse.quote(str(path)), uri=True)
    try:                                                                 # the file is downloaded: do not trust it more than needed
        c.execute('PRAGMA trusted_schema=OFF')
        c.execute('PRAGMA cell_size_check=ON')
        c.execute('PRAGMA query_only=ON')
        if c.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('GRBweb: database file is damaged')
        if c.execute("SELECT type FROM sqlite_master WHERE name='Summary'").fetchone() != ('table',):
            raise ValueError('GRBweb: no table Summary')
    except sqlite3.Error as e:
        c.close()
        raise ValueError('GRBweb: not a usable database (%s)' % e)
    cols = [x[1] for x in c.execute('pragma table_info(Summary)')]
    miss = GRBWEB_COLS - set(cols)
    if miss:
        raise ValueError('GRBweb: columns missing: %s' % ', '.join(sorted(miss)))
    kt = sorted(known_t)
    out, skip = [], {'known': 0, 'no error': 0, 'GBM': 0}
    for x in c.execute('SELECT %s FROM Summary' % ', '.join(sorted(GRBWEB_COLS))):
        r = dict(zip(sorted(GRBWEB_COLS), x))
        nm = (r['GRB_name'] or '').rstrip('*')
        if (r['GRB_name'] or '').endswith('*') and r['GRB_name_Fermi']:
            nm = r['GRB_name_Fermi']
        t = r['mjd']
        if r['ra'] is None or r['decl'] is None or t is None:
            continue
        i = bisect.bisect_left(kt, t - 5 / 1440.0)
        if nm.replace(' ', '') in known_names or (r['GRB_name_Fermi'] or '-') in known_names or i < len(kt) and kt[i] <= t + 5 / 1440.0:
            skip['known'] += 1
            continue
        if not r['pos_error'] or r['pos_error'] <= 0:
            skip['no error'] += 1
            continue
        det, src = web_det(r['pos_error_source'] or r['ra_source'])
        if det is None or r['GBM_located']:
            skip['GBM'] += 1
            continue
        err = r['pos_error'] * 3600 * (1 if det == 'ipn' else SIG90)
        z = r['redshift']
        out.append({'name': nm if nm.startswith('GRB ') else 'GRB ' + nm[3:] if nm.startswith('GRB') else nm, 't': round(t, 5),
                    'ra': round(r['ra'], 5), 'dec': round(r['decl'], 5), 'err': round(err, 2), 'src': src, 'det': det,
                    'z': ('%g' % z) if z and z > 0 else None, 't90': round(r['T90'], 3) if r['T90'] and r['T90'] > 0 else None, 'sid': None})
    c.close()
    out.sort(key=lambda g: g['t'])
    log('  GRBweb: %d more bursts (%s); left out: %s' % (len(out), ', '.join('%s %d' % (k, sum(g['det'] == k for g in out)) for k in ('svom', 'ep', 'ipn', 'other', 'hist')),
                                                         ', '.join('%s %d' % kv for kv in skip.items())))
    return out


def web_bursts(out_dir):
    """The GRBweb bursts for the Euclid match: 90 % radius up to WEB_MATCH."""
    fp = os.path.join(out_dir, 'grb_web.json')
    if not os.path.exists(fp):
        return []
    d = json.load(open(fp))
    return [g for g in (dict(zip(d['cols'], r)) for r in d['rows']) if g['err'] is not None and g['err'] <= WEB_MATCH]


def grb_web(out_dir, log=print, path=None):
    """grb_web.json: GRBweb's bursts that the other files do not have (path: a copy of GRBweb2.sqlite already here).
    A failure (network, a changed table) keeps the old file."""
    import tempfile
    known_names, known_t = set(), []
    for fn in ('grb.json', 'grb_gbm.json', 'grb_lat.json'):
        fp = os.path.join(out_dir, fn)
        if not os.path.exists(fp):
            continue
        d = json.load(open(fp))
        ix = d['cols'].index('name'), d['cols'].index('t')
        for r in d['rows']:
            known_names.add(r[ix[0]].replace(' ', ''))
            known_t.append(r[ix[1]])
    fd, tmp = tempfile.mkstemp(suffix='.sqlite')
    try:
        if path is None:
            os.write(fd, _get(GRBWEB, timeout=600))
        os.close(fd)
        g = parse_grbweb(path or tmp, known_names, known_t, log)
    except Exception as e:                                           # noqa: BLE001 (keep the old file)
        log('  GRBweb: %s' % e)
        return None
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    cols = GRB_COLS + ['det']
    _dump(os.path.join(out_dir, 'grb_web.json'), {
        'updated': _stamp(), 'source': 'GRBweb (P. Coppin, IceCube), ' + GRBWEB,
        'credit': 'GRBweb, P. Coppin (IceCube), https://user-web.icecube.wisc.edu/~grbweb_public/, a catalogue compiled from GCN Circulars, Swift, Fermi GBM/LAT, '
                  "IPN (J. Greiner's list, https://www.mpe.mpg.de/~jcg/grbgen.html), BATSE and BeppoSAX",
        'note': 'err: about 90 %% (GRBweb 1-sigma x %g); IPN / Greiner list: the radius as given (1-sigma or 90 %% not stated)' % SIG90,
        'cols': cols, 'rows': [[x[k] for k in cols] for x in g]})
    return len(g)


# ---------------------------------------------------------------------------------------------- GW events
def _significant(s):
    L = s.get('labels') or []
    return EVENT_ID.match(str(s.get('superevent_id'))) is not None and s['superevent_id'][:1] == 'S' and ('ADVOK' in L or 'SIGNIF_LOCKED' in L or 'GCN_PRELIM_SENT' in L) and 'ADVNO' not in L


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
                try:
                    import healpy
                    ipix = healpy.ring2nest(nside, ipix)
                except ImportError:
                    import astropy_healpix
                    ipix = np.asarray(astropy_healpix.ring_to_nested(ipix, nside))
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


def _corners(nside, pix):
    """Corners of nested pixels, (n, 4, 3), in order around each pixel."""
    try:
        import healpy
        b = healpy.boundaries(nside, pix, step=1, nest=True)               # (n, 3, 4)
        return np.moveaxis(np.atleast_3d(b), 1, 2).reshape(-1, 4, 3)
    except ImportError:
        import astropy_healpix
        lon, lat = astropy_healpix.boundaries_lonlat(pix, 1, nside, order='nested')
        lon, lat = lon.to_value('rad'), lat.to_value('rad')
        return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1).reshape(-1, 4, 3)


def _outline(pix, K, tol_deg):
    """Boundary of a set of nested pixels at order K -> list of rings [ra, dec, ra, dec, ...] (simplified)."""
    nside = 2 ** K
    if not len(pix):
        return []
    b = _corners(nside, pix)
    key = np.round(b * 2e6).astype(np.int64)
    vec, edges = {}, set()
    for i in range(len(pix)):
        for k in range(4):
            vec[tuple(key[i, k])] = b[i, k]
            edges.add((tuple(key[i, k]), tuple(key[i, (k + 1) % 4])))
    nxt = {}                                                              # directed edges without a pixel on the other side: every corner has as many going in as out, so all rings close
    for a, c in edges:
        if (c, a) not in edges:
            nxt.setdefault(a, []).append(c)
    rings = []
    for start in sorted(nxt):
        while nxt[start]:
            ring, cur = [start], nxt[start].pop()
            while cur != start:
                ring.append(cur)
                cur = nxt[cur].pop()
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
    sid = _check_id(s['superevent_id'])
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
    return _add_map(ev, _get(files[sm], timeout=300), sm)


def _add_map(ev, raw, name):
    order, ipix, prob, h = _read_skymap(raw)
    ev['skymap'] = name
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


def gw_first(old, log=print):
    """The 11 events of the first two observing runs (GWTC-1; September 2015 to August 2017), with GWOSC's parameters and the published
    sky maps. GraceDB is public only since 2019. They never change, so a run fetches only what is missing. The class follows from the
    masses (below 3 solar masses: neutron star), its probability is p_astro of GWTC-1."""
    out = {k: e for k, e in old.items() if k.startswith('GW') and e.get('c90')}
    if len(out) >= 11:
        return out
    cat = [c for c in json.loads(_get(GWOSC))['events'].values() if c['catalog.shortName'] == 'GWTC-1-confident']
    for c in cat:
        k = c['commonName']
        if not EVENT_ID.match(str(k)):
            log('  GWOSC: skipping unexpected name %r' % str(k)[:40])
            continue
        if k in out:
            continue
        try:
            ns = sum(c['mass_%d_source' % i] < 3 for i in (1, 2))
            p = c.get('p_astro') if c.get('p_astro') is not None else 1.0
            far = c.get('far')
            ev = {'id': k, 't': round(_mjd(c['GPS']), 5), 'far': far / 31557600 if far else None, 'group': 'CBC', 'gwtc': k,
                  'url': 'https://gwosc.org/eventapi/html/event/%s/' % k,
                  'cls': {('BBH', 'NSBH', 'BNS')[ns]: p, 'Terrestrial': round(1 - p, 3)}}
            out[k] = _add_map(ev, _get(GWTC1 % k, timeout=300), k + '_skymap.fits.gz')
        except Exception as e:                                           # noqa: BLE001 (next run again)
            log('  %s: %s' % (k, e))
    log('  GW: %d events of 2015 to 2017 (GWTC-1)' % len(out))
    return out


# ---- heat maps
HEAT = 0.99                                                      # the pixels that hold this much of the probability are kept


def _moments(mu, sigma):
    """Mean and standard deviation of the distance along a line of sight: p(r) ~ r^2 exp(-(r - mu)^2 / 2 sigma^2), r > 0 (Singer et al. 2016)."""
    x = np.linspace(0, 1, 201)[1:]
    top = np.maximum(mu, 0) + 5 * sigma
    r = top[:, None] * x[None, :]
    lp = 2 * np.log(r) - 0.5 * ((r - mu[:, None]) / sigma[:, None]) ** 2
    p = np.exp(lp - lp.max(1)[:, None])
    n = p.sum(1)
    m = (p * r).sum(1) / n
    return m, np.sqrt(np.maximum((p * r * r).sum(1) / n - m * m, 0))


def _degrade(order, ipix, val, K):
    """Sums of val per nested pixel of order K (values of larger pixels are spread evenly)."""
    out = np.zeros(12 * 4 ** K)
    for o in np.unique(order):
        m = order == o
        if o >= K:
            np.add.at(out, ipix[m] >> (2 * (o - K)), val[m])
        else:
            f = 4 ** (K - o)
            np.add.at(out, (ipix[m][:, None] * f + np.arange(f)).ravel(), np.repeat(val[m] / f, f))
    return out


def heat_bytes(raw, a90):
    """The sky map (FITS) as a small gzipped file, all little-endian:
    u8 version, u8 K, u8 Kd, u8 0 | f32 largest probability per deg2, f32 smallest, f32 largest mean distance [Mpc] | u32 n, u32 m |
    u32[n] steps between the nested HEALPix pixels of order K | u32[m] the same, order Kd | u8[n] 255 sqrt(probability / largest) |
    u8[m] mean distance: 0 unknown, else 1..255 logarithmic from smallest to largest | u8[m] 255 (standard deviation / mean)."""
    from astropy.io import fits
    order, ipix, prob, _ = _read_skymap(raw)
    with fits.open(io.BytesIO(gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw)) as hl:
        d = hl[1].data
        dist = [np.asarray(d[c], float).ravel() for c in ('DISTMU', 'DISTSIGMA')] if 'DISTMU' in d.columns.names else None
    K = 9 if a90 < 30 else 8 if a90 < 100 else 7 if a90 < 1500 else 6
    p = _degrade(order, ipix, prob, K)
    s = np.argsort(-p, kind='stable')
    k = np.sort(s[:np.searchsorted(np.cumsum(p[s]), HEAT * p.sum()) + 1])
    q = np.maximum(1, np.round(255 * np.sqrt(p[k] / p.max()))).astype('u1')
    Kd, kd, mean, rel, lo, hi = K - 1, np.zeros(0, np.int64), np.zeros(0, 'u1'), np.zeros(0, 'u1'), 0.0, 0.0
    if dist:
        ok = np.isfinite(dist[0]) & np.isfinite(dist[1]) & (dist[1] > 0) & (prob > prob.max() * 1e-8)
        m, sd = _moments(dist[0][ok], dist[1][ok])
        P, M1, M2 = (_degrade(order[ok], ipix[ok], prob[ok] * x, Kd) for x in (1.0, m, sd ** 2 + m ** 2))
        kd = np.unique(k >> 2)
        kd = kd[P[kd] > 0]
        if len(kd):
            mm = M1[kd] / P[kd]
            ss = np.sqrt(np.maximum(M2[kd] / P[kd] - mm ** 2, 0))
            lo, hi = float(mm.min()), float(max(mm.max(), mm.min() * 1.0001))
            mean = (1 + np.round(254 * np.log(mm / lo) / math.log(hi / lo))).clip(1, 255).astype('u1')
            rel = np.round(255 * np.minimum(1, ss / mm)).astype('u1')
    peak = p.max() / (41252.96 / (12 * 4 ** K))
    body = (bytes([1, K, Kd, 0]) + np.array([peak, lo, hi], '<f4').tobytes() + np.array([len(k), len(kd)], '<u4').tobytes() +
            np.diff(k, prepend=0).astype('<u4').tobytes() + np.diff(kd, prepend=0).astype('<u4').tobytes() + q.tobytes() + mean.tobytes() + rel.tobytes())
    return gzip.compress(body, 9, mtime=0)


def heat_maps(events, out_dir, log=print):
    """gw/<id>.bin for every event with a sky map: the missing ones, changed ones and those of the last 60 days. Events get heat = name of the map used."""
    from concurrent.futures import ThreadPoolExecutor
    folder = os.path.join(out_dir, 'gw')
    os.makedirs(folder, exist_ok=True)
    now = time.time() / 86400 + 40587
    todo = [e for e in events if e.get('skymap') and (e.get('heat') != e['skymap'] or e['t'] > now - 60 or not os.path.exists(os.path.join(folder, e['id'] + '.bin')))]
    log('  GW heat maps: %d to make' % len(todo))

    def one(e):
        try:
            _check_id(e['id'])
            url = GWTC1 % e['id'] if e['id'].startswith('GW') else json.loads(_get('https://gracedb.ligo.org/api/superevents/%s/files/?format=json' % e['id']))[e['skymap']]
            b = heat_bytes(_get(url, timeout=300), e.get('a90') or 1e9)
            with open(_event_path(folder, e['id']), 'wb') as fh:
                fh.write(b)
            e['heat'] = e['skymap']
        except Exception as x:                                           # noqa: BLE001 (outlines only; next run again)
            log('  %s: no heat map: %s' % (e['id'], x))
    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(one, todo))
    ids = {e['id'] + '.bin' for e in events}
    for fn in os.listdir(folder):
        if fn not in ids:                                                # retracted
            os.remove(os.path.join(folder, fn))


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


_DISC = [(x, y) for x in np.linspace(-1, 1, 41) for y in np.linspace(-1, 1, 41) if x * x + y * y <= 1]


def _inside(uv, dx, dy):
    return bool(abs(uv[0]) <= dx / 2 and abs(uv[1]) <= dy / 2)


def _overlap(uv, r, dx, dy):
    """Fraction of the error circle (radius r, deg) inside the footprint, centred at uv in its frame (grid of about 1300 points)."""
    if r <= 0:
        return 1.0 if _inside(uv, dx, dy) else 0.0
    n = sum(1 for a, b in _DISC if abs(uv[0] + a * r) <= dx / 2 and abs(uv[1] + b * r) <= dy / 2)
    return round(n / len(_DISC), 3)


def euclid_matches(grbs, web_dir, log=print):
    from .rsd import closed, load_rsd, not_executed
    hd, t = load_rsd(os.path.join(web_dir, 'rsd.bin'))
    f, p = t['fields'], t['pointings']
    t0 = (time.mktime(time.strptime(hd['t0'][:19], '%Y-%m-%dT%H:%M:%S')) - time.timezone) / 86400 + 40587
    fp = hd.get('footprint') or {}
    DX, DY = fp.get('dx', 0.709), fp.get('dy', 0.787)
    pt = t0 + p['t'] / 86400.0
    pe = pt + p['dur'] / 86400.0
    lon, lat, pa = p['lon'].astype(float), p['lat'].astype(float), np.radians(p['pa'].astype(float))
    sv = hd['codes']['survey']
    lit = ~(closed(hd, t) | not_executed(hd, t))[p['field']]               # executed, with the shutter open
    tid, tra, tde, trel, ts = _tiles(web_dir)
    now = time.time() / 86400 + 40587
    out = []
    for g in grbs:
        sel = np.where(lit & (pe >= g['t']) & (pt - g['t'] <= MATCH_DAYS))[0]           # the pointing ends after the burst
        if not len(sel):
            continue
        L, B = _ecl(g['ra'], g['dec'])
        l0, b0 = np.radians(lon[sel]), np.radians(lat[sel])
        l1, b1 = math.radians(float(L)), math.radians(float(B))
        cc = np.sin(b0) * math.sin(b1) + np.cos(b0) * math.cos(b1) * np.cos(l1 - l0)
        ok = cc > 0.99
        r = (g['err'] or 0) / 3600.0                                     # the error circle (deg; 90 %): it touches the footprint, or the centre is inside
        xi = math.cos(b1) * np.sin(l1 - l0) / cc                         # gnomonic, east / north in the ecliptic frame
        eta = (np.cos(b0) * math.sin(b1) - np.sin(b0) * math.cos(b1) * np.cos(l1 - l0)) / cc
        xi, eta = np.degrees(xi), np.degrees(eta)
        u = xi * np.sin(pa[sel]) + eta * np.cos(pa[sel])
        v = xi * np.cos(pa[sel]) - eta * np.sin(pa[sel])
        ou, ov = np.maximum(np.abs(u) - DX / 2, 0), np.maximum(np.abs(v) - DY / 2, 0)
        ins = sel[ok & (np.hypot(ou, ov) <= r)]
        uv = {int(i): (float(a), float(b)) for i, a, b in zip(sel[ok], u[ok], v[ok])}
        best = {}
        for i in ins:                                                    # per field: the dither nearest in time
            fi = int(p['field'][i])
            if fi not in best or abs(pt[i] - g['t']) < abs(pt[best[fi]] - g['t']):
                best[fi] = i
        if not best:
            continue
        k = np.cos(np.radians(g['dec']))
        dd = np.hypot(((tra - g['ra'] + 180) % 360 - 180) * k, tde - g['dec'])
        near = np.where((np.abs(((tra - g['ra'] + 180) % 360 - 180) * k) <= ts / 2 + 0.02 + r) & (np.abs(tde - g['dec']) <= ts / 2 + 0.02 + r))[0]   # tiles the circle reaches
        tiles, seen = [], set()
        for j in near[np.argsort(dd[near])]:                              # nearest first, each tile once (lowest release)
            if int(tid[j]) not in seen:
                seen.add(int(tid[j])); tiles.append((int(tid[j]), str(trel[j])))
        for fi, i in best.items():
            out.append({'grb': g['name'], 't_grb': g['t'], 'ra': g['ra'], 'dec': g['dec'], 'err': g['err'], 'src': g['src'], 'det': g.get('det', 'swift'),
                        'field': int(f['id'][fi]), 'dither': int(p['dither'][i]), 'survey': sv[int(f['survey'][fi])],
                        't_obs': round(float(pt[i]), 5), 'dur': int(p['dur'][i]), 'dt': round(float(pt[i] - g['t']), 3), 'during': bool(pt[i] <= g['t']),
                        'observed': bool(pt[i] <= now), 'tiles': [x[0] for x in tiles], 'tile_rel': [x[1] for x in tiles],
                        'inside': _inside(uv[int(i)], DX, DY), 'overlap': _overlap(uv[int(i)], r, DX, DY)})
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
    try:
        gws.update(gw_first(old, log))
    except Exception as e:                                               # noqa: BLE001 (next run again)
        log('  GWTC-1: %s' % e)
        gws.update({k: v for k, v in old.items() if k.startswith('GW')})
    for k, e in gws.items():                                             # an event that was fetched again keeps the name of its heat map
        if 'heat' not in e and old.get(k, {}).get('heat'):
            e['heat'] = old[k]['heat']
    gwtc_names(gws.values(), log)
    heat_maps(gws.values(), out_dir, log)
    _dump(gp, {'updated': _stamp(), 'source': 'GraceDB (public); 2015 to 2017: GWTC-1 (GWOSC, LIGO-P1800381)', 'cosmology': 'flat LambdaCDM, Planck 2018 (H0 = 67.66, Om0 = 0.30966)',
               'events': sorted(gws.values(), key=lambda e: e['t'])})
    mp = os.path.join(out_dir, 'euclid_grb.json')
    oldm = json.load(open(mp))['matches'] if os.path.exists(mp) else []
    extra = grb_extra(out_dir, log)
    nweb = grb_web(out_dir, log)
    if nweb is not None:
        extra['web'] = nweb
    new, plan = euclid_matches([g for g in grbs if GRB_MATCH_ERR is None or g['err'] is not None and g['err'] <= GRB_MATCH_ERR] + web_bursts(out_dir), web_dir, log)
    keys = {(m['grb'], m['field']) for m in new}
    merged = new + [m for m in oldm if (m['grb'], m['field']) not in keys and m['t_obs'] + m.get('dur', 0) / 86400 >= m['t_grb']]
    merged.sort(key=lambda m: abs(m['dt']))
    _dump(mp, {'updated': _stamp(), 'plan': plan, 'days': MATCH_DAYS, 'matches': merged})
    _dump(os.path.join(out_dir, 'manifest.json'), dict({'updated': _stamp(), 'grb': len(grbs), 'gw': len(gws), 'matches': len(merged)}, **{'grb_' + k: v for k, v in extra.items()}))
    return len(grbs), len(gws), len(merged)
