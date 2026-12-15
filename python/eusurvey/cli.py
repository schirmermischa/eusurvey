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
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == '__main__':
    sys.exit(main())
