"""SZ and X-ray galaxy clusters for the sky map: the "sz" group of web/data/skyextra.json, rebuilt from a table of the catalogues.

    eusurvey clusters                              # data/raw/clusters.csv + MCXC from HEASARC -> web/data/skyextra.json (group sz)

Input: data/raw/clusters.csv (cat, name, ra, dec, z, m500 [1e14 Msun]) as written by EuZoom's scripts/fetch_clusters.py from VizieR:
SPT-SZ (Bleem et al. 2015), SPT-ECS (Bleem et al. 2020), PSZ2 (Planck Collaboration 2016), ACT DR5 (Hilton et al. 2021), eRASS1
(Bulbul et al. 2024). Its MCXC and MACS rows are not used: that script took VizieR's "Simbad" link column for the MCXC name, so all MCXC
clusters were called "Simbad" and the merge kept one of them. MCXC (Piffaretti et al. 2011) comes from HEASARC instead (table mcxc), with
its names, its alternative designation (RXC, BVH2007, WARP, MACS, ...) and its list of other names (Abell, ACO, Zwicky, ...); the MACS
clusters among them make the MACS catalogue, as before.

The catalogues are merged as in EuZoom: the same cluster within 2 arcmin (friends of friends); name, position, redshift and mass from the
first catalogue in the order SPT-SZ, SPT-ECS, ACT, PSZ2, MCXC, eRASS1, MACS that has them; the other names are kept as search aliases at
the cluster's position (group "sz"). Abell numbers in MCXC ("A2744", "S0405") are written as the optical layer has them ("ACO 2744",
"ACO S 405"), so the viewer finds the optical cluster by name.

Optical cluster catalogues give more names (not more clusters): redMaPPer SDSS DR8 (Rykoff et al. 2014, 2016; VizieR J/ApJS/224/1) and
WHL (Wen, Han & Liu 2012; VizieR J/ApJS/199/34), from a VizieR site (the CfA mirror first: the CDS site itself was down in December 2026).
Each of our clusters (SZ / X-ray and Abell / ACO) takes the name of the nearest one within 1.5 arcmin when both redshifts agree
(5 % of 1 + z), within 1 arcmin when one is unknown; by chance (positions shifted by 0.5 deg) about 1 % and 2 % of the matches.
The tables are kept in data/raw/ (redmapper_dr8.tsv, whl12.tsv) and fetched only when missing.

redMaPPer is also a layer of its own: web/data/redmapper.json, loaded by the viewer when the layer is ticked. One row per cluster:
[name without "RMJ", RA, Dec (deg, 5 decimals, the most likely central galaxy), z_lambda, its error, richness lambda, its error,
spectroscopic z of the central galaxy or null, its WHL name without "WHL J" (matched as above) or null], and the credit.
"""
import csv
import json
import math
import os
import re

CATS = ['ACO', 'SPT-SZ', 'SPT-ECS', 'PSZ2', 'ACT', 'MCXC', 'MACS', 'eRASS1']     # bit i of a cluster's catalogue mask = CATS[i] (as the viewer expects)
PRIORITY = ['SPT-SZ', 'SPT-ECS', 'ACT', 'PSZ2', 'MCXC', 'eRASS1', 'MACS']
MERGE_ARCSEC = 120
VIZIER = ['https://vizier.cfa.harvard.edu', 'http://vizieridia.saao.ac.za', 'http://vizier.idia.ac.za', 'https://vizier.cds.unistra.fr']
RM_COLS = ['Name', 'RAJ2000', 'DEJ2000', 'zlambda', 'zspec', 'e_zlambda', 'lambda', 'e_lambda']
OPTICAL = [('redMaPPer', 'J/ApJS/224/1/cat_dr8', 'redmapper_dr8.tsv', RM_COLS, lambda n: 'RM J' + n[3:] if n.startswith('RMJ') else n),
           ('WHL', 'J/ApJS/199/34/table1', 'whl12.tsv', ['WHL', 'RAJ2000', 'DEJ2000', 'zph', 'zsp'], lambda n: 'WHL ' + n)]
OPT_PREFIX = ('RM J', 'WHL J')
OPT_R, OPT_R_NOZ, OPT_DZ = 1.5, 1.0, 0.05
CREDIT_OPT = ('names from redMaPPer SDSS DR8 (Rykoff et al. 2014, ApJ 785, 104; 2016, ApJS 224, 1) and WHL (Wen, Han & Liu 2012, ApJS 199, 34), from VizieR (CDS)')
CREDIT_RM = ('redMaPPer SDSS DR8 clusters: Rykoff et al. 2014, ApJ 785, 104; Rykoff et al. 2016, ApJS 224, 1 (VizieR J/ApJS/224/1, CDS); '
             'their WHL names: Wen, Han & Liu 2012, ApJS 199, 34 (VizieR J/ApJS/199/34)')
CREDIT = ('SZ and X-ray clusters: SPT-SZ (Bleem et al. 2015, ApJS 216, 27), SPT-ECS (Bleem et al. 2020, ApJS 247, 25), PSZ2 (Planck Collaboration '
          '2016, A&A 594, A27), ACT DR5 (Hilton et al. 2021, ApJS 253, 3), eRASS1 (Bulbul et al. 2024, A&A 685, A106), from VizieR (CDS); '
          'MCXC (Piffaretti et al. 2011, A&A 534, A109) and its MACS clusters, from HEASARC')


def aco_name(t):
    """'A2744' -> 'ACO 2744', 'S0405' / 'AS0405' -> 'ACO S 405'; anything else unchanged."""
    t = re.sub(r'\s+', ' ', t).strip()
    m = re.match(r'(?:A|Abell ?)(\d{1,4})$', t)
    if m:
        return 'ACO %d' % int(m.group(1))
    m = re.match(r'(?:A?S|Abell ?S) ?(\d{1,4})$', t)
    if m:
        return 'ACO S %d' % int(m.group(1))
    return t


def mcxc_rows(table):
    """HEASARC mcxc rows (dicts) -> (rows [(cat, name, ra, dec, z, m500)], {name: [other names]})"""
    rows, alias = [], {}
    for r in table:
        try:
            ra, dec = float(r['ra']) % 360, float(r['dec'])
        except (TypeError, ValueError):
            continue
        name = re.sub(r'\s+', ' ', str(r['name'] or '')).strip()
        if not name.startswith('MCXC'):
            continue
        z = _num(r.get('redshift'))
        m = _num(r.get('mass_500'))
        m = m / 1e14 if m and m > 1e6 else m                     # HEASARC gives solar masses
        rows.append(('MCXC', name, ra, dec, z, m))
        al = [str(r.get('alt_name') or '').strip()] + [aco_name(t) for t in re.split(r'[,;]', str(r.get('other_names') or ''))]
        al = [re.sub(r'\s+', ' ', a).strip() for a in al if a and a.strip()]
        alias[name] = list(dict.fromkeys(a for a in al if a != name))
        mm = re.search(r'MACS\s*-?\s*J?\s*(\d{4}\.?\d?[+-]\d{4})', ' '.join(al), re.I)
        if mm:
            rows.append(('MACS', 'MACS J' + mm.group(1), ra, dec, z, m))
    return rows, alias


def _num(v):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(x) else x


def read_csv(path):
    """clusters.csv -> rows [(cat, name, ra, dec, z, m500)] without MCXC, MACS and BCG (see the module notes)"""
    out = []
    for r in csv.DictReader(open(path)):
        if r.get('cat') in ('MCXC', 'MACS', 'BCG') or r.get('cat') not in CATS:
            continue
        try:
            ra, dec = float(r['ra']) % 360, float(r['dec'])
        except (TypeError, ValueError, KeyError):
            continue
        out.append((r['cat'], re.sub(r'\s+', ' ', r['name']).strip(), ra, dec, _num(r.get('z')), _num(r.get('m500'))))
    return out


def merge(rows, alias=None):
    """-> (objects [[name, ra, dec, None]], attr {name: [z, M500, mask]}, aliases [[name, ra, dec, 'sz']])"""
    import numpy as np
    from scipy.spatial import cKDTree
    alias = alias or {}
    rows = [(c, n, ra, dec, z if z is not None and 0 < z < 5 else None, m if m is not None and m > 0 else None) for c, n, ra, dec, z, m in rows]
    rows.sort(key=lambda r: PRIORITY.index(r[0]))
    if not rows:
        return [], {}, []
    a, d = np.radians([r[2] for r in rows]), np.radians([r[3] for r in rows])
    v = np.c_[np.cos(d) * np.cos(a), np.cos(d) * np.sin(a), np.sin(d)]
    parent = list(range(len(rows)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for i, j in cKDTree(v).query_pairs(2 * math.sin(math.radians(MERGE_ARCSEC / 3600) / 2)):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[max(ri, rj)] = min(ri, rj)
    comp = {}
    for k in range(len(rows)):
        comp.setdefault(find(k), []).append(k)
    objs, attr, names = [], {}, []
    for k in sorted(comp):
        m = [rows[x] for x in comp[k]]
        first = m[0]
        if first[1] in attr:                                     # one name for two clusters: keep the first
            continue
        ra, dec = round(first[2], 5), round(first[3], 5)
        objs.append([first[1], ra, dec, None])
        attr[first[1]] = [round(next((x[4] for x in m if x[4]), 0), 5) or None, round(next((x[5] for x in m if x[5]), 0), 3) or None,
                          sum(1 << CATS.index(c) for c in {x[0] for x in m})]
        seen = {first[1]}
        for n in [x[1] for x in m[1:]] + [y for x in m for y in alias.get(x[1], [])]:
            if n not in seen:
                seen.add(n)
                names.append([n, ra, dec, 'sz'])
    return objs, attr, names


def fetch_mcxc(log=print):
    from .archives import tap
    t = tap('SELECT name, alt_name, other_names, ra, dec, redshift, mass_500 FROM mcxc')
    rows, alias = mcxc_rows(dict(r) for r in t)
    log('  MCXC (HEASARC): %d clusters, %d of them MACS, %d with other names' % (sum(r[0] == 'MCXC' for r in rows), sum(r[0] == 'MACS' for r in rows),
                                                                                 sum(1 for v in alias.values() if v)))
    return rows, alias


def fetch_vizier(source, cols, path, log=print):
    """A VizieR table as tab-separated text (the first site that answers); kept at path, fetched only when it is missing."""
    import urllib.parse
    import urllib.request
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        t = open(path).read()
        head = next((l for l in t.splitlines() if l.strip() and not l.startswith('#')), '').split('\t')
        if all(c in head for c in cols):
            return t
        log('  %s: columns missing, fetching again' % path)
    q = '/viz-bin/asu-tsv?' + urllib.parse.urlencode({'-source': source, '-out': ','.join(cols), '-out.max': 'unlimited', '-oc.form': 'd'})
    last = None
    for base in VIZIER:
        try:
            t = urllib.request.urlopen(urllib.request.Request(base + q, headers={'User-Agent': 'eusurvey (sky viewer)'}), timeout=300).read().decode('utf-8', 'replace')
            if '\t' not in t[:5000] or 'Page unavailable' in t[:5000]:
                raise ValueError('not a table')
            log('  %s from %s' % (source, base))
            os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
            open(path, 'w').write(t)
            return t
        except Exception as e:                                   # noqa: BLE001 (network: the next site)
            last = e
            log('  %s: %s' % (base, str(e)[:100]))
    raise RuntimeError('no VizieR site answered for %s: %s' % (source, last))


def read_tsv(text, cols):
    """VizieR asu-tsv -> rows of the given columns (strings); the header line, units and dashes skipped"""
    L = [l.rstrip('\n').split('\t') for l in text.splitlines() if l.strip() and not l.startswith('#')]
    if not L:
        return []
    ix = [L[0].index(c) for c in cols]
    return [[x[i].strip() if i < len(x) else '' for i in ix] for x in L[1:] if not set(x[0]) <= set('- ') and x[ix[1]].strip()[:1] not in ('d', '')]


def optical_names(ours, cat, rename):
    """ours: [(group, name, ra, dec, z)], cat: [(name, ra, dec, z)] -> [[new name, ra, dec, group]]: per cluster of ours the nearest of cat
    within OPT_R arcmin with redshifts agreeing, within OPT_R_NOZ when one is unknown."""
    import numpy as np
    from scipy.spatial import cKDTree
    if not ours or not cat:
        return []
    vec = lambda ra, de: np.c_[np.cos(np.radians(de)) * np.cos(np.radians(ra)), np.cos(np.radians(de)) * np.sin(np.radians(ra)), np.sin(np.radians(de))]
    T = cKDTree(vec(np.array([c[1] for c in cat], float), np.array([c[2] for c in cat], float)))
    ch = 2 * math.sin(math.radians(OPT_R / 60) / 2)
    out = []
    for (grp, _, ra, dec, z), nb in zip(ours, T.query_ball_point(vec(np.array([o[2] for o in ours], float), np.array([o[3] for o in ours], float)), ch)):
        best, bd = None, 9.0
        for j in nb:
            c = cat[j]
            d = math.degrees(math.acos(max(-1.0, min(1.0, math.sin(math.radians(dec)) * math.sin(math.radians(c[2])) + math.cos(math.radians(dec)) * math.cos(math.radians(c[2])) * math.cos(math.radians(ra - c[1])))))) * 60
            if z and c[3]:
                if abs(z - c[3]) > OPT_DZ * (1 + z):
                    continue
            elif d > OPT_R_NOZ:
                continue
            if d < bd:
                best, bd = c, d
        if best:
            out.append([rename(best[0]), ra, dec, grp])
    return out


def redmapper_rows(rows):
    """read_tsv rows of RM_COLS -> rows of redmapper.json (see the module text); clusters without a position left out"""
    out = []
    for r in rows:
        ra, dec = _num(r[1]), _num(r[2])
        if ra is None or dec is None or not r[0]:
            continue
        q = lambda v, n: None if _num(v) is None else round(_num(v), n)
        out.append([r[0][3:] if r[0].startswith('RMJ') else r[0], round(ra, 5), round(dec, 5), q(r[3], 4), q(r[5], 4), q(r[6], 1), q(r[7], 1), q(r[4], 5)])
    return out


def write_redmapper(path, rows, names, log=print):
    """web/data/redmapper.json: {"cols": [...], "rows": [[..., WHL name without "WHL J" or null], ...], "credit": ...}, compact"""
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        whl = {(n[1], n[2]): n[0][5:] for n in names}                                             # 'WHL J...' -> a column, without the prefix
        rows = [r + [whl.get((r[1], r[2]))] for r in rows]
        json.dump({'cols': ['name', 'ra', 'dec', 'z_lambda', 'e_z_lambda', 'lambda', 'e_lambda', 'z_spec', 'whl'], 'rows': rows,
                   'credit': CREDIT_RM + '.'}, f, separators=(',', ':'))
    os.replace(tmp, path)
    log('  %s: %d redMaPPer clusters, %d WHL names, %.2f MB' % (path, len(rows), len(names), os.path.getsize(path) / 1e6))


def update(skyextra, table, log=print):
    """Replace the sz group of skyextra.json (objects, attributes, aliases) by the merge of `table` and MCXC; everything else stays."""
    rows = read_csv(table)
    mrows, alias = fetch_mcxc(log)
    objs, attr, names = merge(rows + mrows, alias)
    d = json.load(open(skyextra))
    old = len(d['dso'].get('sz', []))
    az = lambda grp, n: ((attr if grp == 'sz' else d.get('attr', {}).get('cl', {})).get(n) or [None])[0]
    ours = [('sz', o[0], o[1], o[2], az('sz', o[0])) for o in objs] + [('cl', o[0], o[1], o[2], az('cl', o[0])) for o in d['dso'].get('cl', [])]
    raw = os.path.dirname(os.path.abspath(table))
    opt, rm_rows, whl = [], None, None
    for key, src, fn, cols, rename in OPTICAL:
        try:
            rows_ = read_tsv(fetch_vizier(src, cols, os.path.join(raw, fn), log), cols)
        except Exception as e:                                       # noqa: BLE001 (keep going without these names)
            log('  %s: %s' % (key, e))
            continue
        cat = [(r[0], float(r[1]), float(r[2]), _num(r[4]) or _num(r[3])) for r in rows_ if r[0]]
        if key == 'redMaPPer':
            rm_rows = redmapper_rows(rows_)
        else:
            whl = (cat, rename)
        n = optical_names(ours, cat, rename)
        log('  %s: %d clusters, names for %d of ours (%d SZ / X-ray, %d Abell / ACO)' % (key, len(cat), len(n), sum(x[3] == 'sz' for x in n), sum(x[3] == 'cl' for x in n)))
        opt += n
    names = names + opt
    if rm_rows is not None:
        own = [('rm', 'RMJ' + r[0], r[1], r[2], r[7] or r[3]) for r in rm_rows]
        write_redmapper(os.path.join(os.path.dirname(os.path.abspath(skyextra)), 'redmapper.json'), rm_rows, optical_names(own, *whl) if whl else [], log)
    d['dso']['sz'] = objs
    d.setdefault('attr', {})['sz'] = attr
    d['names'] = [n for n in d.get('names', []) if not (len(n) > 3 and (n[3] == 'sz' or n[3] == 'cl' and n[0].startswith(OPT_PREFIX)))] + names
    d['cats'] = CATS
    for c in (CREDIT, CREDIT_OPT):
        c = c[0].upper() + c[1:] + '.'
        d['credit'] = d.get('credit', '').replace(' ' + c, '').replace(c, '').strip()                # once, at the end
        if c.startswith('SZ') or opt:
            d['credit'] = (d['credit'] + ' ' + c).strip()
    tmp = skyextra + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(d, f, separators=(',', ':'))
    os.replace(tmp, skyextra)
    log('  %s: %d SZ / X-ray clusters (were %d), %d aliases' % (skyextra, len(objs), old, len(names)))
    return len(objs), len(names)
