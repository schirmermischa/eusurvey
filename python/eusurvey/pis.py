"""Principal investigators per proposal, for the proposal field of the "Other missions" layer.

pis.json in each mission's folder: {"rows": [[name, [proposal, ...], [observation, ...]], ...]}. The observations are only
given for proposal number 0 (NuSTAR's own programmes and other observations without a number). Names are
"Last, First"; Chandra's table has last names only.

Sources: JWST and Hubble: MAST CAOM (TAP, https://mast.stsci.edu/vo-tap/api/v0.1/caom); XMM-Newton, Chandra and NuSTAR:
the HEASARC master tables.
"""
import csv
import hashlib
import io
import json
import os
import time
import urllib.parse
import urllib.request

MAST_TAP = 'https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync'
HEASARC = {'xmm': "SELECT pno AS p, pi_lname AS l, pi_fname AS f, obsid AS o FROM xmmmaster",
           'chandra': "SELECT proposal AS p, pi AS l, obsid AS o FROM chanmaster",
           'nustar': "SELECT prnb AS p, pi_lname AS l, pi_fname AS f, obsid AS o FROM numaster"}


def _mast(collection, timeout=900):
    q = ("SELECT proposal_id, proposal_pi, COUNT(*) AS n FROM dbo.obspointing WHERE obs_collection='%s' "
         "GROUP BY proposal_id, proposal_pi" % collection)
    u = MAST_TAP + '?' + urllib.parse.urlencode({'REQUEST': 'doQuery', 'LANG': 'ADQL', 'FORMAT': 'csv', 'MAXREC': '200000', 'QUERY': q})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'eusurvey'}), timeout=timeout) as r:
                txt = r.read().decode('utf-8', 'replace')
            break
        except Exception:
            if attempt == 2:
                raise
            time.sleep(10 * (attempt + 1))
    rows = list(csv.DictReader(io.StringIO(txt)))
    if not rows or 'proposal_pi' not in rows[0]:
        raise RuntimeError('MAST TAP: unexpected answer: %s' % txt[:300])
    return [(r['proposal_id'], r['proposal_pi'], '') for r in rows]


def _heasarc(m):
    from .archives import tap, _f
    t = tap(HEASARC[m])
    def s(v):
        v = '' if v is None or str(v) == '--' else v.decode('utf-8', 'replace') if isinstance(v, bytes) else str(v)
        return ' '.join(v.split())
    out = []
    for r in t:
        la, fi = s(r['l']), s(r['f']) if 'f' in t.colnames else ''
        out.append((int(_f(r['p']) or 0), la + (', ' + fi if la and fi else ''), s(r['o'])))
    return out


def update_pis(m, out_dir, log=print):
    """Write pis.json into out_dir -> manifest entry {file, hash, n}."""
    by = {}
    for p, name, obs in (_mast({'jwst': 'JWST', 'hst': 'HST'}[m]) if m in ('jwst', 'hst') else _heasarc(m)):
        try:
            p = int(p)
        except (TypeError, ValueError):
            continue
        name = ' '.join((name or '').split())
        if not name:
            continue
        e = by.setdefault(name, (set(), set()))
        if p:
            e[0].add(p)
        elif obs:
            e[1].add(obs)
    rows = [[k] + [sorted(v[0])] + ([sorted(v[1])] if v[1] else []) for k, v in sorted(by.items()) if v[0] or v[1]]
    if not rows:
        raise RuntimeError('%s: no PI names returned' % m)
    txt = json.dumps({'rows': rows}, separators=(',', ':'), ensure_ascii=False)
    with open(os.path.join(out_dir, 'pis.json'), 'w', encoding='utf-8') as f:
        f.write(txt)
    log('  %s: %d PIs' % (m, len(rows)))
    return {'file': 'pis.json', 'hash': hashlib.sha1(txt.encode()).hexdigest()[:12], 'n': len(rows)}


def pis_entry(m, out_dir, man_old, log=print):
    """update_pis, but a failure keeps the previous list (the names are an extra: they must not stop the pointings)."""
    try:
        return update_pis(m, out_dir, log=log)
    except Exception as e:
        log('  %s: PI names not updated: %s' % (m, e))
        return (man_old or {}).get('pis')
