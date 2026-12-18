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
"""
import csv
import json
import math
import os
import re

CATS = ['ACO', 'SPT-SZ', 'SPT-ECS', 'PSZ2', 'ACT', 'MCXC', 'MACS', 'eRASS1']     # bit i of a cluster's catalogue mask = CATS[i] (as the viewer expects)
PRIORITY = ['SPT-SZ', 'SPT-ECS', 'ACT', 'PSZ2', 'MCXC', 'eRASS1', 'MACS']
MERGE_ARCSEC = 120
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


def update(skyextra, table, log=print):
    """Replace the sz group of skyextra.json (objects, attributes, aliases) by the merge of `table` and MCXC; everything else stays."""
    rows = read_csv(table)
    mrows, alias = fetch_mcxc(log)
    objs, attr, names = merge(rows + mrows, alias)
    d = json.load(open(skyextra))
    old = len(d['dso'].get('sz', []))
    d['dso']['sz'] = objs
    d.setdefault('attr', {})['sz'] = attr
    d['names'] = [n for n in d.get('names', []) if not (len(n) > 3 and n[3] == 'sz')] + names
    d['cats'] = CATS
    if CREDIT not in d.get('credit', ''):
        d['credit'] = re.sub(r'\s*$', ' ', d.get('credit', '')) + CREDIT + '.'
    tmp = skyextra + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(d, f, separators=(',', ':'))
    os.replace(tmp, skyextra)
    log('  %s: %d SZ / X-ray clusters (were %d), %d aliases' % (skyextra, len(objs), old, len(names)))
    return len(objs), len(names)
