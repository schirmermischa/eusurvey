"""MCXC rows from HEASARC and the merge of the cluster catalogues: names, aliases (Abell numbers as ACO), MACS, priorities."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))

from eusurvey.clusters import CATS, aco_name, mcxc_rows, merge  # noqa: E402


def test_aco_name():
    assert aco_name('A2744') == 'ACO 2744'
    assert aco_name('S0405') == 'ACO S 405'
    assert aco_name('AS1063') == 'ACO S 1063'
    assert aco_name(' ZwCl 1234.0+5678 ') == 'ZwCl 1234.0+5678'
    assert aco_name('A3667a') == 'A3667a'


def test_mcxc_rows():
    rows, alias = mcxc_rows([
        {'name': 'MCXC J0014.3-3023', 'alt_name': 'RXC J0014.3-3023', 'other_names': 'A2744, AC118', 'ra': 3.58, 'dec': -30.38, 'redshift': 0.3066, 'mass_500': 9.56e14},
        {'name': 'MCXC J0011.7-1523', 'alt_name': 'MACS J0011.7-1523', 'other_names': '', 'ra': 2.93, 'dec': -15.39, 'redshift': 0.378, 'mass_500': None},
        {'name': 'Simbad', 'alt_name': '', 'other_names': '', 'ra': 1, 'dec': 1, 'redshift': None, 'mass_500': None},
    ])
    assert [r[:2] for r in rows] == [('MCXC', 'MCXC J0014.3-3023'), ('MCXC', 'MCXC J0011.7-1523'), ('MACS', 'MACS J0011.7-1523')]
    assert abs(rows[0][5] - 9.56) < 1e-9
    assert alias['MCXC J0014.3-3023'] == ['RXC J0014.3-3023', 'ACO 2744', 'AC118']


def test_merge():
    rows = [('eRASS1', '1eRASS J001418.9-302250', 3.5788, -30.3806, 0.31, 7.0),
            ('MCXC', 'MCXC J0014.3-3023', 3.58, -30.38, 0.3066, 9.56),
            ('SPT-ECS', 'J0014-3022', 3.5727, -30.3831, None, 10.0),
            ('PSZ2', 'PSZ2 G999.00+00.00', 50.0, 10.0, 0.1, None)]
    objs, attr, names = merge(rows, {'MCXC J0014.3-3023': ['RXC J0014.3-3023', 'ACO 2744']})
    assert [o[0] for o in objs] == ['J0014-3022', 'PSZ2 G999.00+00.00']          # SPT first; the far one alone
    z, m, mask = attr['J0014-3022']
    assert z == 0.3066 and m == 10.0
    assert mask == sum(1 << CATS.index(c) for c in ('SPT-ECS', 'MCXC', 'eRASS1'))
    al = [n[0] for n in names if n[1] == 3.5727]
    assert set(al) == {'1eRASS J001418.9-302250', 'MCXC J0014.3-3023', 'RXC J0014.3-3023', 'ACO 2744'}
    assert all(n[3] == 'sz' for n in names)


def test_read_tsv_and_optical_names():
    from eusurvey.clusters import optical_names, read_tsv
    text = ('#comment\nName\tRAJ2000\tDEJ2000\tzlambda\tzspec\n \tdeg\tdeg\t \t \n----\t----\t----\t----\t----\n'
            'RMJ001418.0-302300.0\t3.575\t-30.3833\t0.30\t\nRMJ100000.0+100000.0\t150.0\t10.0\t0.5\t0.52\n')
    rows = read_tsv(text, ['Name', 'RAJ2000', 'DEJ2000', 'zlambda', 'zspec'])
    assert [r[0] for r in rows] == ['RMJ001418.0-302300.0', 'RMJ100000.0+100000.0']
    cat = [(r[0], float(r[1]), float(r[2]), float(r[4] or r[3])) for r in rows]
    ren = lambda n: 'RM J' + n[3:]
    ours = [('sz', 'J0014-3022', 3.5727, -30.3831, 0.307),          # 0.15' away, z agrees
            ('cl', 'ACO 1', 150.02, 10.0, 0.2),                       # 1.2' away, z disagrees
            ('cl', 'ACO 2', 150.0, 10.02, None)]                      # 1.2' away, no z: more than 1'
    assert optical_names(ours, cat, ren) == [['RM J001418.0-302300.0', 3.5727, -30.3831, 'sz']]


def test_redmapper_file(tmp_path):
    import json
    from eusurvey.clusters import redmapper_rows, write_redmapper
    rows = redmapper_rows([['RMJ155820.0+271400.3', '239.5833291', '+27.2334129', ' 0.0948', ' 0.09081', ' 0.0046', '169.84', ' 4.19'],
                           ['RMJ164019.8+464241.5', '250.0825484', '+46.7115314', ' 0.2328', '', ' 0.0062', '199.54', ' 5.30'],
                           ['RMJ000000.0+000000.0', '', '', '0.1', '', '', '', '']])                 # no position: left out
    assert rows == [['155820.0+271400.3', 239.58333, 27.23341, 0.0948, 0.0046, 169.8, 4.2, 0.09081],
                    ['164019.8+464241.5', 250.08255, 46.71153, 0.2328, 0.0062, 199.5, 5.3, None]]
    p = str(tmp_path / 'redmapper.json')
    write_redmapper(p, rows, [['WHL J155820.0+271400', 239.58333, 27.23341, 'rm']], log=lambda *a: None)
    d = json.load(open(p))
    assert d['cols'][-1] == 'whl' and [r[-1] for r in d['rows']] == ['155820.0+271400', None]
    assert 'Rykoff et al. 2014' in d['credit']
