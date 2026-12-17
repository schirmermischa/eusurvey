"""Release coverage map from the survey plan (RSD XML): the DR3 definition, made consistent with the survey XML.

The DR3 map (DR3_healpix.fits, written by ECTILE) is a time-tagged footprint: HEALPix NSIDE 4096, RING, equatorial,
one float32 column 'coef' in a table HDU 'TAG' = start of the first observation covering the pixel in days since
2000-01-01 (UTC), -1 where nothing is planned. `eusurvey relmap` writes the same kind of map from the RSD
(web/data/rsd.bin, made from the XML by `eusurvey rsd`): every observation of the wide and deep surveys paints its
footprint (dx x dy of the RSD header, along its position angle, centred on its mean attitude) with its start time;
the earliest wins. Options: --until DATE keeps only observations that start before DATE (a release cut).

Then `eusurvey relmap --tiles` flags the tiles of the tile list (releases.csv: tileId, RA, Dec, DR2, DR3) whose centre
falls on a covered pixel, as scripts/filter_releases.py does, writes a new csv, prints what changed, and puts the
"releases" entry into skyextra.json. DR2 tiles stay in DR3. Needs numpy, astropy, astropy-healpix."""
import csv
import os
import sys
from datetime import datetime, timezone

import numpy as np

NSIDE = 4096
DAY0 = datetime(2000, 1, 1, tzinfo=timezone.utc)
SURVEYS = ('WIDE_SURVEY', 'DEEP_SURVEY_N', 'DEEP_SURVEY_FORNAX', 'DEEP_SURVEY_S')
EPS = np.radians(23.4392911)                                             # J2000 mean obliquity: ecliptic -> equatorial


def _vec(lon, lat):
    lon, lat = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1)


def _ecl2eq(v):
    c, s = np.cos(EPS), np.sin(EPS)
    return np.stack([v[..., 0], c * v[..., 1] - s * v[..., 2], s * v[..., 1] + c * v[..., 2]], -1)


def _eq2ecl(v):
    c, s = np.cos(EPS), np.sin(EPS)
    return np.stack([v[..., 0], c * v[..., 1] + s * v[..., 2], -s * v[..., 1] + c * v[..., 2]], -1)


def build_map(rsd_path, until=None, log=print):
    """-> (float32 map of NSIDE**2 * 12 pixels, number of observations used)"""
    from astropy_healpix import HEALPix
    import astropy.units as u
    from .rsd import load_rsd, not_executed, T0
    h, T = load_rsd(rsd_path)
    F, P = T['fields'], T['pointings']
    names = np.array(h['codes']['survey'])
    use = np.isin(names[F['survey']], SURVEYS) & (F['npoint'] > 0) & ~not_executed(h, T)
    t0 = (T0 - DAY0).total_seconds() / 86400.0
    start = P['t'][F['first'].astype(np.int64)] / 86400.0 + t0                       # days since 2000-01-01
    if until:
        cut = (datetime.strptime(until, '%Y-%m-%d').replace(tzinfo=timezone.utc) - DAY0).total_seconds() / 86400.0
        use &= start < cut
    idx = np.where(use)[0]
    idx = idx[np.argsort(-start[idx])]                                               # latest first: the earliest is painted last
    hx, hy = h['footprint']['dx'] / 2, h['footprint']['dy'] / 2
    hp = HEALPix(NSIDE, 'ring')
    out = np.full(12 * NSIDE * NSIDE, -1.0, np.float32)
    rad = np.hypot(hx, hy) + 0.02
    for k, i in enumerate(idx):
        c = _vec(F['lon'][i], F['lat'][i])
        ce = _ecl2eq(c)
        ra, dec = np.degrees(np.arctan2(ce[1], ce[0])) % 360, np.degrees(np.arcsin(ce[2]))
        pix = hp.cone_search_lonlat(ra * u.deg, dec * u.deg, rad * u.deg)
        lo, la = hp.healpix_to_lonlat(pix)
        v = _eq2ecl(_vec(lo.deg, la.deg))
        # gnomonic offsets about the field centre in the ecliptic frame: east (x) and north (y), degrees
        l0, b0 = np.radians(F['lon'][i]), np.radians(F['lat'][i])
        east = np.array([-np.sin(l0), np.cos(l0), 0.0])
        north = np.array([-np.sin(b0) * np.cos(l0), -np.sin(b0) * np.sin(l0), np.cos(b0)])
        w = v @ c
        x, y = np.degrees(v @ east / w), np.degrees(v @ north / w)
        pa = np.radians(float(F['pa'][i]))
        a = x * np.sin(pa) + y * np.cos(pa)                                          # along dx (PA east of ecliptic north)
        b = x * np.cos(pa) - y * np.sin(pa)
        ins = (np.abs(a) <= hx) & (np.abs(b) <= hy) & (w > 0)
        out[pix[ins]] = start[i]
        if log and k % 5000 == 0:
            log('  %d / %d observations' % (k, len(idx)))
    return out, len(idx)


def write_map(path, m, source):
    from astropy.io import fits
    col = fits.Column(name='coef', format='1E', array=m)
    hdu = fits.BinTableHDU.from_columns([col], name='TAG')
    hh = hdu.header
    hh['PIXTYPE'] = ('HEALPIX', 'HEALPIX Pixelisation')
    hh['ORDERING'] = ('RING', 'Pixel ordering scheme, either RING or NESTED')
    hh['NSIDE'] = (NSIDE, 'Resolution parameter for HEALPIX')
    hh['FIRSTPIX'] = (0, 'First pixel index (0-based)')
    hh['LASTPIX'] = (len(m) - 1, 'Last pixel index (0-based)')
    hh['COORDSYS'] = ('C', 'Pixelisation coordinate system')
    hh['OBJECT'] = 'FULLSKY'
    hh['INDXSCHM'] = ('IMPLICIT', 'Indexing: IMPLICIT or EXPLICIT')
    hh['CREATOR'] = ('eusurvey', 'eusurvey relmap')
    hh['SOURCE'] = (os.path.basename(source)[:60], 'survey plan')
    hh['COMMENT'] = 'coef = start of the first observation over the pixel, days since 2000-01-01 UTC; -1: none'
    fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(path, overwrite=True)


def retile(map_path, overview_fits, old_csv, out_csv, rel='DR3', special=False):
    """Tiles of the overview table whose centre falls on a covered pixel -> column `rel`; DR2 (from old_csv) stays in.
    'SPECIAL' tiles (flavour column of the overview) are left out of DR2 and `rel` unless special=True (not produced so far).
    Writes out_csv (tileId, RA, Dec, DR2, DR3; only tiles in a release) -> dict of counts and the id sets."""
    from astropy.io import fits
    from astropy_healpix import HEALPix
    import astropy.units as u
    d = fits.open(overview_fits)[1].data
    ids = np.asarray(d['tileId']).astype(np.int64); ra = np.asarray(d['RA'], float); dec = np.asarray(d['Dec'], float)
    _, first = np.unique(ids, return_index=True); first.sort()
    ids, ra, dec = ids[first], ra[first], dec[first]
    spec = np.array([str(s).strip().upper() == 'SPECIAL' for s in np.asarray(d['flavour'])[first]]) if 'flavour' in d.columns.names else np.zeros(len(ids), bool)
    old = {int(r['tileId']): r for r in csv.DictReader(open(old_csv))}
    dr2 = np.array([old.get(int(i), {}).get('DR2') == '1' for i in ids])
    was = np.array([old.get(int(i), {}).get(rel) == '1' for i in ids])
    m = fits.open(map_path, memmap=True)[1].data['coef']
    pix = HEALPix(NSIDE, 'ring').lonlat_to_healpix(ra * u.deg, dec * u.deg)
    o = np.argsort(pix)
    val = np.empty(len(pix), np.float32); val[o] = np.asarray(m[pix[o]])
    plan = val > 0
    dr2_spec = int((dr2 & spec).sum())
    if not special:
        dr2 = dr2 & ~spec                                                           # special tiles: not produced so far, in no release
    now = (plan & (special | ~spec)) | dr2
    with open(out_csv, 'w', newline='') as f:
        w = csv.writer(f); w.writerow(['tileId', 'RA', 'Dec', 'DR2', rel])
        for k in np.where(now | dr2)[0]:
            w.writerow([int(ids[k]), '%.6f' % ra[k], '%.6f' % dec[k], int(dr2[k]), int(now[k])])
    return {'before': int(was.sum()), 'after': int(now.sum()), 'kept': int((was & now).sum()),
            'added': int((now & ~was).sum()), 'removed': int((was & ~now).sum()), 'dr2_kept_outside_plan': int((dr2 & ~plan).sum()),
            'special_before': int((was & spec).sum()), 'special_dropped': int((plan & spec & ~dr2).sum()), 'special_in_dr2': dr2_spec, 'dr2_after': int(dr2.sum()),
            'removed_not_in_plan': int((was & ~plan & ~dr2).sum()), 'removed_special': int((was & plan & spec & ~dr2).sum()),
            'added_ids': ids[now & ~was], 'removed_ids': ids[was & ~now], 'missing_in_overview': len(set(old) - set(ids.tolist()))}
