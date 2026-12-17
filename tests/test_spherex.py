import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))
from eusurvey import spherex                                                   # noqa: E402

ROW = ('obs_id,t_min,s_region\n2026W38_1A_0583_1,61300.000213,POLYGON ICRS 292.2632273372889 -60.82350618275045 299.1369206411496 -60.10428430970446 '
       '301.188166986532 -63.45082156821026 293.4781556489825 -64.26185476175824 292.2632273372889 -60.82350618275045\n')


def test_row():
    (t, ra, dec, pa, per, big, small), = spherex._rows(ROW)
    assert (per, big, small) == ('2026W38_1A', 583, 1) and abs(t - 61300.000213) < 1e-6
    assert abs(ra - 296.51) < 0.02 and abs(dec + 62.195) < 0.02 and 60 < pa < 90


def test_write_load_area(tmp_path, monkeypatch=None):
    rows = spherex._rows(ROW)
    old, spherex.fetch = spherex.fetch, lambda *a, **k: rows
    try:
        assert spherex.update(str(tmp_path), full=True) == 1
    finally:
        spherex.fetch = old
    t, c, pa = spherex.load(str(tmp_path))
    assert abs(t[0] - 61300.000213) < 1e-5 and abs(np.linalg.norm(c[0]) - 1) < 1e-9 and abs(np.degrees(pa[0]) - rows[0][3]) < 0.01
    assert abs(spherex.area(str(tmp_path))[-1][1] - 11.3 * 3.5) < 1
