"""eusurvey command line: eusurvey rsd RSD.xml -o web/data/rsd.bin"""
import argparse
import gzip
import os
import sys
import time


def cmd_rsd(a):
    from .rsd import read_rsd, write_rsd
    t = time.time()
    header, fields, pointings = read_rsd(a.xml)
    hd = write_rsd(a.output, header, fields, pointings)
    size = os.path.getsize(a.output)
    gz = len(gzip.compress(open(a.output, 'rb').read(), 6))
    print('%s: %d fields, %d pointings, %s to %s -> %s (%.1f MB, %.1f MB gzipped) in %.0f s' % (
        os.path.basename(a.xml), hd['nfields'], hd['npointings'], hd['start'], hd['end'], a.output, size / 1e6, gz / 1e6, time.time() - t))


def main(argv=None):
    ap = argparse.ArgumentParser(prog='eusurvey', description=__doc__)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('rsd', help='convert a Reference Survey Definition XML into the compact rsd.bin')
    p.add_argument('xml'); p.add_argument('-o', '--output', default='rsd.bin')
    p.set_defaults(fn=cmd_rsd)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == '__main__':
    sys.exit(main())
