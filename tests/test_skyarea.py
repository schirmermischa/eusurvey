import json
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))
from eusurvey import skyarea as sa                                             # noqa: E402
from eusurvey.outlines import simplify                                         # noqa: E402


def box(ra, dec, w, h):
    k = math.cos(dec * sa.D)
    return np.array([[ra - w / 2 / k, dec - h / 2], [ra + w / 2 / k, dec - h / 2], [ra + w / 2 / k, dec + h / 2], [ra - w / 2 / k, dec + h / 2]])


def test_area_counts_overlaps_once():
    a = sa.area(sa.cover([box(10, 0, 1, 1), box(10.5, 0, 1, 1), box(10, 0, 1, 1)]))
    assert abs(a - 1.5) < 2e-3


def test_area_at_ra_zero_and_high_declination():
    assert abs(sa.area(sa.cover([box(0, 0, 1, 1)])) - 1) < 2e-3
    assert abs(sa.area(sa.cover([box(359.9, 80, 1, 1)])) - 1) < 5e-3


def test_circle_keeps_its_area():
    assert abs(sa.area(sa.cover([sa.shape([200, -30, 0.25])])) - math.pi / 16) < 1e-3


def test_cover_files_and_incremental_update(tmp_path):
    d = str(tmp_path / 'jwst')
    os.makedirs(d)
    def row(t, ra):
        return {'t_min': t, 'target_name': 'x', 's_region': 'POLYGON ' + ' '.join('%.6f %.6f' % tuple(v) for v in box(ra, 5, .1, .1))}
    rows = [row(59800, 10), row(59840, 10), row(60300, 20)]
    sa.write_cover(d, rows[:2])
    sa.write_cover(d, rows[2:], since=60299)
    inc = sa.series(sa.read_cover(d), 60310)
    sa.write_cover(d, rows)
    assert inc == sa.series(sa.read_cover(d), 60310)
    assert abs(inc[-1][1] - 0.02) < 1e-4 and inc[-1][0] == 60310 and abs(inc[1][1] - 0.01) < 1e-4


def test_simplify_stays_close():
    t = np.linspace(0, 2 * np.pi, 400, endpoint=False)
    q = simplify(np.c_[900 * np.cos(t), 900 * np.sin(t)], 6)
    assert 8 < len(q) < 60 and np.hypot(*q.T).min() > 899


def test_committed_area_file():
    j = json.load(open(os.path.join(os.path.dirname(__file__), '..', 'web', 'data', 'area.json')))
    for m in j['missions'].values():
        if 't' in m:
            assert len(m['t']) == len(m['deg2']) and all(np.diff(m['t']) > 0) and all(np.diff(m['deg2']) >= 0)
