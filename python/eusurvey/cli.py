"""eusurvey command line: eusurvey rsd RSD.xml -o web/data/rsd.bin"""
import argparse
import gzip
import os
import sys
import time


def _newest_rsd(folder='data'):
    import glob
    files = sorted(glob.glob(os.path.join(folder, 'RSD_*.xml')) + glob.glob(os.path.join(folder, 'RSD_*.xml.gz')))
    if not files:
        raise SystemExit('no RSD_*.xml in %s/; give the file name' % folder)
    return files[-1]                      # RSD_<version>_...: the highest version


def cmd_rsd(a):
    from .rsd import read_rsd, write_rsd
    t = time.time()
    a.xml = a.xml or _newest_rsd()
    dx, dy = (float(v) for v in a.fov.split(','))
    header, fields, pointings = read_rsd(a.xml, (dx, dy))
    hd = write_rsd(a.output, header, fields, pointings)
    size = os.path.getsize(a.output)
    gz = len(gzip.compress(open(a.output, 'rb').read(), 6))
    print('%s: %d fields, %d pointings, %s to %s -> %s (%.1f MB, %.1f MB gzipped) in %.0f s' % (
        os.path.basename(a.xml), hd['nfields'], hd['npointings'], hd['start'], hd['end'], a.output, size / 1e6, gz / 1e6, time.time() - t))
    if os.path.basename(a.output) == 'rsd.bin':
        from .skyarea import update
        update(os.path.dirname(a.output) or '.', ['euclid'])


def cmd_depth(a):
    from .depth import compute
    t = time.time()
    hd, tf, ff = compute(a.rsd, a.skymap, a.output, samples=a.samples, workers=a.workers)
    import numpy as np
    for name, fr in (('tiles', tf), ('fields', ff)):
        n = [int((fr[:, k] > 0).sum()) for k in range(fr.shape[1])]
        print('%s with some area at >= N exposures (N=1..16): %s' % (name, ' '.join(map(str, n))))
    print('-> %s (%.1f MB) in %.0f s' % (a.output, os.path.getsize(a.output) / 1e6, time.time() - t))


def cmd_gaia(a):
    from .gaia import make_background
    if not a.image:
        import glob
        files = sorted(glob.glob(os.path.join('data', '[Gg]aia*hammer*.png'))) or sorted(glob.glob(os.path.join('data', '[Gg]aia*.png')) + glob.glob(os.path.join('data', '[Gg]aia*.jpg')))
        if not files:
            raise SystemExit('no data/Gaia*.png; give the file name')
        a.image = files[-1]
    size, meta = make_background(a.image, a.output, a.width, a.quality, a.projection)
    print('%s -> %s (%d x %d, %.1f MB)' % (os.path.basename(a.image), a.output, size[0], size[1], os.path.getsize(a.output) / 1e6))
    for k, v in meta.items():
        print('  %s: %s' % (k, v))


def cmd_clusters(a):
    from .clusters import update
    update(a.skyextra, a.table)


def cmd_stdstars(a):
    from .stdstars import merge
    print('%d standard stars -> %s' % (merge(a.skyextra, a.folder), a.skyextra))


def cmd_nearby(a):
    from .nearby import update
    ns, nd = update(a.output)
    print('%d streams, %d dwarf galaxies -> %s' % (ns, nd, a.output))
    return 0


def cmd_roman(a):
    from . import roman
    if a.fits:
        pts, src = roman.read_fits(a.folder), 'pointing lists in ' + a.folder + '/'
    else:
        pts = roman.pointings(roman.fetch(os.path.join(a.folder, 'raw', 'roman')))
        src = 'STScI roman_notebooks, footprint_visualization/aux_data/roman_*.sim.ecsv (BSD 3-Clause)'
        roman.write_pointings(os.path.join(a.folder, 'roman', 'roman_pointings.fits'), pts)
    out = os.path.join(a.output, 'roman')
    man, size = roman.build_outlines(out, pts, src, close=a.close)
    if os.path.exists(os.path.join(out, 'coverage.png')):                          # the raster of earlier versions
        os.remove(os.path.join(out, 'coverage.png'))
    for s in man['surveys']:
        print('%-26s %7d pointings, %7.1f deg2, %d outline(s), %d vertices' % (s['name'], s['n'], s['area_deg2'], s['rings'], s['vertices']))
    print('-> %s/outlines.json (%.0f kB)%s' % (out, size / 1e3, '' if a.fits else '; pointings: data/roman/roman_pointings.fits'))


def cmd_relmap(a):
    from . import relmap
    if not a.tiles_only:
        m, n = relmap.build_map(a.rsd, a.until)
        relmap.write_map(a.map, m, a.rsd)
        print('%d observations -> %s (%.1f%% of the sky covered)' % (n, a.map, 100.0 * (m > 0).mean()))
    if a.overview and a.old_csv:
        r = relmap.retile(a.map, a.overview, a.old_csv, a.out_csv, special=a.special)
        print('DR3 tiles: %(before)d before, %(after)d now: %(kept)d kept, %(added)d added, %(removed)d removed '
              '(%(removed_not_in_plan)d not in the plan, %(removed_special)d special); %(special_dropped)d special tiles left out, '
              '%(special_in_dr2)d special tiles taken out of DR2 (now %(dr2_after)d); %(dr2_kept_outside_plan)d DR2 tiles outside the plan kept' % r)
        print('-> %s' % a.out_csv)


def cmd_missions(a):
    """Each mission is built in a scratch copy of its folder and swapped in only when complete: a mission that fails keeps
    its previous data and does not stop the others. Exit 2 when any failed (after the others are written)."""
    import shutil
    import traceback
    from .missions import update_jwst, check_lookahead
    from .archives import update_archive, NAMES
    todo = [m.strip() for m in a.only.split(',')] if a.only else ['jwst', 'xmm', 'chandra', 'nustar', 'hst', 'spherex', 'transients']
    raw = os.path.join('data', 'raw', 'missions')
    failed = []
    if a.action == 'schedules':                                                    # quick, for a daily run
        from .schedules import update_schedules
        failed = update_schedules([m for m in todo if m not in ('transients', 'spherex')], a.output)
    if a.action == 'update':
        for m in todo:
            base = os.path.dirname(os.path.normpath(a.output)) if m == 'transients' else a.output      # web/data/transients
            out = os.path.join(base, m)
            tmp = os.path.join(base, '.tmp-' + m)
            shutil.rmtree(tmp, ignore_errors=True)
            if os.path.isdir(out):
                shutil.copytree(out, tmp)
            t = time.time()
            try:
                if m == 'transients':
                    from .transients import update_transients
                    ng, nw, nm = update_transients(tmp, os.path.dirname(os.path.normpath(a.output)))
                    man = {'name': 'Transients'}; ne, npl, size = ng, 0, sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(tmp) for f in fs)
                    extra = ' (GRBs), %d GW events, %d GRB / Euclid matches' % (nw, nm)
                elif m == 'spherex':
                    from .spherex import update as update_spherex
                    ne, npl, man, extra = update_spherex(tmp, a.full, raw if a.resume else None), 0, {'name': 'SPHEREx'}, ''
                    size = sum(os.path.getsize(os.path.join(tmp, f)) for f in os.listdir(tmp))
                elif m == 'jwst':
                    man, ne, npl, size = update_jwst(tmp, raw, full=a.full, schedule=not a.no_schedule, resume=a.resume)
                    s = man.get('schedule') or {}
                    extra = ', schedule to %s' % s.get('end_iso')
                else:
                    man, ne, npl, size = update_archive(m, tmp, raw, full=a.full, schedule=not a.no_schedule)
                    extra = ', schedule to %s' % (man.get('schedule') or {}).get('end_iso')
                old = out + '.old'
                shutil.rmtree(old, ignore_errors=True)
                if os.path.isdir(out):
                    os.rename(out, old)
                os.rename(tmp, out)
                shutil.rmtree(old, ignore_errors=True)
                print('%s: %d observed / scheduled, %d planned%s -> %s (%.1f MB) in %.0f s' % (
                    man['name'], ne, npl, extra, out, size / 1e6, time.time() - t))
            except Exception as e:                                                 # keep the old data; go on with the next mission
                traceback.print_exc()
                print('error: %s: %s' % (m, e), file=sys.stderr)
                failed.append(m)
                shutil.rmtree(tmp, ignore_errors=True)
    if a.action == 'update':
        done = [m for m in todo if m not in failed and m != 'transients']
        try:                                                                       # the sky area observed so far
            from .skyarea import update as update_area
            update_area(os.path.dirname(os.path.normpath(a.output)), done)
        except Exception as e:
            traceback.print_exc()
            print('error: sky area: %s' % e, file=sys.stderr)
            failed.append('sky area')
    if 'jwst' in todo and 'jwst' not in failed:
        try:
            end, ahead = check_lookahead(os.path.join(a.output, 'jwst'), a.days)
            print('JWST schedule ends %s UTC (%.1f days ahead)' % (end, ahead))
        except Exception as e:
            print('error: %s' % e, file=sys.stderr)
            failed.append('jwst schedule')
    if failed:
        print('FAILED: %s' % ', '.join(failed), file=sys.stderr)
        return 2


def cmd_herschel(a):
    from .herschel import build
    from .skyarea import update
    n, m = build(os.path.join(a.output, 'missions', 'herschel'), os.path.join('data', 'raw', 'missions'))
    print('Herschel: %d observations, %d outlines -> %s' % (m, n, os.path.join(a.output, 'missions', 'herschel')))
    update(a.output, ['herschel'])


def cmd_area(a):
    from .skyarea import update
    update(a.data, a.only.split(',') if a.only else None)
    print('-> %s' % os.path.join(a.data, 'area.json'))


def main(argv=None):
    ap = argparse.ArgumentParser(prog='eusurvey', description=__doc__)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('rsd', help='convert a Reference Survey Definition XML into the compact rsd.bin')
    p.add_argument('xml', nargs='?', help='RSD XML (or .xml.gz); default: the newest data/RSD_*.xml')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'rsd.bin'))
    p.add_argument('--fov', default='0.709,0.787', help='footprint DX,DY in degrees (DX along the position angle); default %(default)s')
    p.set_defaults(fn=cmd_rsd)
    p = sub.add_parser('depth', help='exposure depth (>= N exposures, N = 1..16) for every DR1 tile and survey field')
    p.add_argument('--rsd', default=os.path.join('web', 'data', 'rsd.bin'))
    p.add_argument('--skymap', default=os.path.join('web', 'data', 'skymap.json'))
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'depth.bin'))
    p.add_argument('--samples', type=int, default=20, help='S x S samples per tile / field (default %(default)s)')
    p.add_argument('-j', '--workers', type=int, default=None, help='processes (default: min(24, CPUs))')
    p.set_defaults(fn=cmd_depth)
    p = sub.add_parser('gaia', help='all-sky background (galactic plate carree RGB image) -> web/data/gaia_dr4.jpg; needs Pillow')
    p.add_argument('image', nargs='?', help='source image; default: data/gaia*hammer*.png, else the newest data/Gaia*.png')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'gaia_dr4.jpg'))
    p.add_argument('--width', type=int, default=4096, help='output width in pixels (height = width / 2); default %(default)s')
    p.add_argument('--quality', type=int, default=85, help='JPEG quality; default %(default)s')
    p.add_argument('--projection', choices=['carree', 'hammer'], help='source projection; default: from the image title or file name')
    p.set_defaults(fn=cmd_gaia)
    p = sub.add_parser('clusters', help='SZ / X-ray galaxy clusters (a catalogue table + MCXC from HEASARC) -> skyextra.json group "sz"; needs scipy')
    p.add_argument('--table', default=os.path.join('data', 'raw', 'clusters.csv'), help="cat,name,ra,dec,z,m500 (EuZoom's scripts/fetch_clusters.py); default %(default)s")
    p.add_argument('--skyextra', default=os.path.join('web', 'data', 'skyextra.json'))
    p.set_defaults(fn=cmd_clusters)
    p = sub.add_parser('stdstars', help='spectrophotometric standard stars (FITS tables in data/) -> skyextra.json group "std"; needs astropy')
    p.add_argument('--folder', default='data')
    p.add_argument('--skyextra', default=os.path.join('web', 'data', 'skyextra.json'))
    p.set_defaults(fn=cmd_stdstars)
    p = sub.add_parser('nearby', help='stellar streams (galstreams) and Local Group dwarf galaxies (Local Volume Database) -> web/data/nearby/')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'nearby'))
    p.set_defaults(fn=cmd_nearby)
    p = sub.add_parser('roman', help='Roman survey pointings (STScI roman_notebooks tables) -> data/roman/, outer envelopes -> web/data/missions/roman/; needs astropy, scipy')
    p.add_argument('--fits', action='store_true', help='use the pointing lists data/hlwas_pointings.fits etc. instead')
    p.add_argument('--folder', default='data')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'missions'))
    p.add_argument('--close', type=float, default=0.25, help='bridge gaps between pointings up to this many degrees; default %(default)s')
    p.set_defaults(fn=cmd_roman)
    p = sub.add_parser('relmap', help='DR3 coverage map (time-tagged HEALPix, like DR3_healpix.fits) from the survey plan, and the DR3 tile flags')
    p.add_argument('--rsd', default='web/data/rsd.bin', help='RSD file written by "eusurvey rsd" (default web/data/rsd.bin)')
    p.add_argument('--map', default='data/DR3_healpix_rsd.fits', help='map to write (about 800 MB)')
    p.add_argument('--until', help='only observations starting before this date, YYYY-MM-DD')
    p.add_argument('--overview', help='tile table field_all_sky_overview.fits (tileId, RA, Dec)')
    p.add_argument('--old-csv', help='current releases.csv (tileId, RA, Dec, DR2, DR3)')
    p.add_argument('--out-csv', default='data/releases_rsd.csv')
    p.add_argument('--tiles-only', action='store_true', help='reuse the map, only re-flag the tiles')
    p.add_argument('--special', action='store_true', help='keep SPECIAL tiles in DR2 / DR3 (left out by default: not produced so far)')
    p.set_defaults(fn=cmd_relmap)
    p = sub.add_parser('missions', help='other missions (JWST, Hubble, XMM-Newton, Chandra, NuSTAR) -> web/data/missions/')
    p.add_argument('--only', help='comma-separated missions (default: jwst,xmm,chandra,nustar,hst,spherex,transients)')
    p.add_argument('action', choices=['update', 'schedules', 'check'], help='update: fetch and write; schedules: only the observing schedules; check: fail unless the schedule reaches --days ahead')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data', 'missions'))
    p.add_argument('--full', action='store_true', help='refetch everything (default: from the newest data on, so missed runs are caught up)')
    p.add_argument('--no-schedule', action='store_true', help='leave schedule.json as it is')
    p.add_argument('--resume', action='store_true', help='reuse the MAST answers cached in data/raw/missions/ (after a failed run)')
    p.add_argument('--days', type=float, default=1.0, help='look-ahead the check requires, in days; default %(default)s')
    p.set_defaults(fn=cmd_missions)
    p = sub.add_parser('herschel', help='all Herschel observations (ESASky) -> web/data/missions/herschel/; needed once, the mission is over')
    p.add_argument('-o', '--output', default=os.path.join('web', 'data'))
    p.set_defaults(fn=cmd_herschel)
    p = sub.add_parser('area', help='sky area observed by each spacecraft over time -> web/data/area.json (Euclid: needs rsd.bin)')
    p.add_argument('--only', help='comma-separated: jwst,hst,xmm,chandra,nustar,herschel,spherex,euclid,roman (default: all)')
    p.add_argument('--data', default=os.path.join('web', 'data'))
    p.set_defaults(fn=cmd_area)
    p = sub.add_parser('stamp', help='version stamps of the data files and of eusurvey.js (web/data/versions.json, web/index.html); the other commands do this at the end')
    p.set_defaults(fn=lambda a: None)
    a = ap.parse_args(argv)
    try:
        return a.fn(a)
    finally:                                                                        # also after a partly failed update: the parts that worked are in place
        if os.path.isfile(os.path.join('web', 'data', 'skymap.json')):
            from .stamp import stamp
            for f in stamp('web'):
                print('%s: versions updated' % f)


if __name__ == '__main__':
    sys.exit(main())
