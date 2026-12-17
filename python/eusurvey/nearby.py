"""Stellar streams of the Milky Way and dwarf galaxies of the Local Group -> web/data/nearby/ (the widget's "Streams" and
"Local Group dwarfs" sources).

  streams.json  galstreams (Mateu 2023, MNRAS 520, 5225; https://github.com/cmateu/galstreams, BSD 3-Clause): the track of each
                stream that the library switches on, thinned to TOL degrees, and its width. The library has no outlines. Its widths
                come from the papers, from the scatter of the member stars, or by eye, so they are only indicative; where it has
                none (or only the zero of a track without stars), the width here is null and the widget draws a line.
  dwarfs.json   Local Volume Database (Pace 2025, OJAp 8, 142; https://github.com/apace7/local_volume_database, CC0): dwarf
                galaxies of the Milky Way and M31 (with those of LMC and M33) and isolated ones within LG_KPC of the centre of the
                Local Group; half-light ellipses. Systems the database doesn't list as real are left out.

No third-party packages needed."""
import csv
import datetime
import io
import json
import math
import os
import re
import tarfile
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

STREAMS_URL = 'https://codeload.github.com/cmateu/galstreams/tar.gz/refs/heads/main'
DWARFS_URL = 'https://raw.githubusercontent.com/apace7/local_volume_database/main/data/dwarf_all.csv'
TOL, STEP = 0.02, 2.0                                                      # degrees: largest deviation of the thinned track, largest distance between its points
WMIN = 0.02                                                                # degrees: smaller widths are tracks without stars
LG_KPC = 1300.0
NED_URL = 'https://ned.ipac.caltech.edu/srs/ObjectLookup?json='
NED_NAMES = {'Fornax': 'ESO 356- G 004', 'Sculptor': 'ESO 351- G 030', 'Pegasus dIrr': 'UGC 12613', 'Sagittarius dIrr': 'ESO 594- G 004'}      # the plain names lead elsewhere
BIB_EXTRA = {'Ibata2024': '2024ApJ...967...89I'}                           # cited by the library, missing in its bibliography


def _get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'eusurvey'}), timeout=300) as r:
        return r.read()


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%MZ')


def _ecsv(text):
    return list(csv.DictReader(io.StringIO('\n'.join(s for s in text.splitlines() if not s.startswith('#')))))


def _vec(ra, dec):
    a, d = math.radians(ra), math.radians(dec)
    return math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d)


def _sep(a, b):
    return math.degrees(2 * math.asin(min(1.0, math.dist(a, b) / 2)))


def thin(v, tol=TOL, step=STEP):
    """Indices of the points to keep: nothing is further than tol from the great circles between them, none of these longer than step."""
    keep, todo = {0, len(v) - 1}, [(0, len(v) - 1)]
    while todo:
        i, j = todo.pop()
        if j - i < 2:
            continue
        a, b = v[i], v[j]
        n = (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
        ln = math.sqrt(sum(x * x for x in n))
        far, k = -1.0, (i + j) // 2
        if ln > 1e-9:
            for m in range(i + 1, j):
                d = abs(sum(x * y for x, y in zip(n, v[m]))) / ln
                if d > far:
                    far, k = d, m
        if ln <= 1e-9 or math.degrees(math.asin(min(1.0, far))) > tol:
            pass
        elif _sep(a, b) > step:
            k = (i + j) // 2
        else:
            continue
        keep.add(k)
        todo += [(i, k), (k, j)]
    return sorted(keep)


def streams(tgz):
    """The rows of streams.json from the library's source archive (bytes)."""
    with tarfile.open(fileobj=io.BytesIO(tgz)) as t:
        F = {m.name.split('/', 1)[1]: m for m in t.getmembers() if m.isfile() and '/galstreams/' in m.name and m.name.endswith(('.txt', '.ecsv', '.bib'))}
        files = {k: t.extractfile(m).read().decode('utf-8') for k, m in F.items()}
    lib = 'galstreams/'
    bib = {}
    for e in re.split(r'\n(?=@)', files[lib + 'tracks/docs/gsrefs.bib']):
        k, u = re.match(r'\s*@\w+\{([^,]+),', e), re.search(r'adsurl\s*=\s*\{[^}]*/abs/([^}/]+)\}', e)
        doi = re.search(r'\bdoi\s*=\s*\{([^}]+)\}', e)
        if k and (u or doi):                                               # ADS bibcode, else the DOI
            bib[k.group(1).strip()] = u.group(1).replace('\\&', '&').replace('%26', '&') if u else doi.group(1).strip()
    out = []
    for line in files[lib + 'lib/master_log.txt'].splitlines():
        f = line.split()
        if not f or f[0].startswith('#') or f[1] != '1':                   # one track per stream is switched on
            continue
        imp, name, ref, refs, w = f[0], f[3], f[4], f[5].split(','), float(f[8])
        base = lib + 'tracks/track.%s.%s.%s' % (imp, name, ref)
        T, S = _ecsv(files[base + '.ecsv']), _ecsv(files[base + '.summary.ecsv'])[0]
        if w == -1:                                                        # from the member stars
            w = float(S['width_phi2'])
        P = [(float(p['ra']), float(p['dec'])) for p in T]
        D = [float(p['distance']) for p in T]
        v = [_vec(*p) for p in P]
        dist = None if max(abs(x - 1) for x in D) < 1e-6 else [round(D[0], 1), round(D[-1], 1)]      # 1 kpc throughout: no distance
        r = refs[0]
        out.append({'name': name.replace('_', ' '), 'w': round(w, 2) if w >= WMIN else None, 'len': round(sum(_sep(a, b) for a, b in zip(v, v[1:])), 1),
                    'd': dist, 'gc': S['InfoFlags'][0] == '0', 'ref': re.sub(r'([A-Za-z])(\d{4}).*$', r'\1 \2', r), 'bib': bib.get(r) or BIB_EXTRA.get(r),
                    'p': [x for i in thin(v) for x in (round(P[i][0] % 360, 3), round(P[i][1], 3))]})
    if len(out) < 100:
        raise ValueError('galstreams: only %d streams, the format has changed?' % len(out))
    return sorted(out, key=lambda s: [int(x) if x.isdigit() else x.lower() for x in re.split(r'(\d+)', s['name'])])


def dwarfs(text):
    """The rows of dwarfs.json from the table of all dwarf galaxies (text)."""
    out = []

    def num(r, k, n):
        return round(float(r[k]), n) if r.get(k) not in (None, '') else None
    for r in csv.DictReader(io.StringIO(text)):
        host = r['host']
        if r['confirmed_real'] != '1':
            continue
        if host not in ('mw', 'lmc', 'smc', 'm_031', 'm_033') and not (r['distance_lg'] and float(r['distance_lg']) <= LG_KPC):
            continue
        b = re.search(r'(\d{4}[A-Za-z&].*)$', r['ref_structure'] or '')
        out.append({'name': r['name'], 'ra': round(float(r['ra']), 5), 'dec': round(float(r['dec']), 5), 'host': host, 'a': num(r, 'rhalf', 3), 'e': num(r, 'ellipticity', 3),
                    'pa': num(r, 'position_angle', 1), 'd': num(r, 'distance', 1), 'V': num(r, 'apparent_magnitude_v', 2), 'MV': num(r, 'M_V', 2), 'gal': r['confirmed_galaxy'] == '1',
                    'bib': b.group(1) if b else None})
    if len(out) < 80:
        raise ValueError('Local Volume Database: only %d dwarf galaxies, the format has changed?' % len(out))
    return sorted(out, key=lambda x: (x['V'] is None, x['V']))


def ned_name(d):
    """A name under which NED has this galaxy (checked by its position), or None."""
    for n in [NED_NAMES[d['name']]] if d['name'] in NED_NAMES else [d['name'] + x for x in ('', ' Dwarf', ' dSph', ' Dwarf Galaxy')]:
        r = json.loads(_get(NED_URL + urllib.parse.quote(json.dumps({'name': {'v': n}}))))
        p = (r.get('Preferred') or {}).get('Position') or {}
        if r.get('ResultCode') == 3 and p.get('RA') is not None and _sep(_vec(p['RA'], p['Dec']), _vec(d['ra'], d['dec'])) < (1.5 if (d['a'] or 0) > 50 else 0.35):
            return n
    return None


def add_ned(D, old):
    """NED names; those in the previous file are kept, so only new galaxies are looked up."""
    have = {}
    if os.path.exists(old):
        with open(old, encoding='utf-8') as f:
            have = {d['name']: d.get('ned') for d in json.load(f)['dwarfs']}

    def one(d):
        d['ned'] = have.get(d['name'])
        if not d['ned']:
            try:
                d['ned'] = ned_name(d)
            except (OSError, ValueError) as e:
                print('NED, %s: %s' % (d['name'], e))
    with ThreadPoolExecutor(6) as ex:
        list(ex.map(one, D))


def update(output='web/data/nearby'):
    S, D = streams(_get(STREAMS_URL)), dwarfs(_get(DWARFS_URL).decode('utf-8'))
    add_ned(D, os.path.join(output, 'dwarfs.json'))
    os.makedirs(output, exist_ok=True)
    for fn, key, rows, src in (('streams.json', 'streams', S, 'galstreams (Mateu 2023, MNRAS 520, 5225)'), ('dwarfs.json', 'dwarfs', D, 'Local Volume Database (Pace 2025, OJAp 8, 142)')):
        tmp = os.path.join(output, fn + '.tmp')
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write('{"updated":"%s","source":"%s","%s":[\n' % (_now(), src, key) + ',\n'.join(json.dumps(x, ensure_ascii=False, separators=(',', ':')) for x in rows) + '\n]}\n')
        os.replace(tmp, os.path.join(output, fn))
    return len(S), len(D)
