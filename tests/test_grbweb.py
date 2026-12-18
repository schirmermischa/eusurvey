"""GRBweb's Summary table -> grb_web.json rows: the known bursts left out, the errors as 90 % radii, the detectors."""
import os
import sqlite3
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))

from eusurvey.transients import SIG90, parse_grbweb, web_det  # noqa: E402

COLS = ['GRB_name', 'GRB_name_Fermi', 'ra', 'decl', 'pos_error', 'pos_error_source', 'ra_source', 'T90', 'redshift', 'GBM_located', 'mjd']


def _db(path, rows):
    c = sqlite3.connect(path)
    c.execute('CREATE TABLE Summary (id integer PRIMARY KEY, %s)' % ', '.join(COLS))
    c.executemany('INSERT INTO Summary (%s) VALUES (%s)' % (', '.join(COLS), ', '.join('?' * len(COLS))), rows)
    c.commit()
    c.close()


def test_web_det():
    assert web_det('GCN_circulars,SVOM/ECLAIRs Det') == ('svom', 'SVOM/ECLAIRs')
    assert web_det('GCN_circulars,EP-WXT Det')[0] == 'ep'
    assert web_det('IPN') == ('ipn', 'IPN / Greiner list')
    assert web_det('BATSE')[0] == 'hist'
    assert web_det('Fermi_GBM')[0] is None
    assert web_det('GCN_circulars,MAXI Det') == ('other', 'MAXI (GCN)')


def test_parse(tmp_path):
    p = str(tmp_path / 'g.sqlite')
    _db(p, [
        ('GRB260402A', None, 10.0, -5.0, 0.02, 'GCN_circulars,SVOM/ECLAIRs Det', 'GCN_circulars,SVOM/ECLAIRs Det', 12.5, None, 0, 61132.1),
        ('GRB250416C', None, 20.0, 5.0, 0.005, 'IPN', 'IPN', None, 1.5, 0, 60781.2),
        ('GRB250101A', None, 30.0, 0.0, 0.01, 'Swift', 'Swift', None, None, 0, 60676.5),          # known by name
        ('GRB250102A', None, 31.0, 0.0, 0.01, 'GCN_circulars,MAXI Det', None, None, None, 0, 60677.5 + 1 / 1440),   # known by time
        ('GRB250103A', None, 32.0, 0.0, None, 'GCN_circulars,Optical', None, None, None, 0, 60678.5),   # no error
        ('GRB250104A*', 'GRB250104123', 33.0, 0.0, 3.0, 'Fermi_GBM', 'Fermi_GBM', None, None, 1, 60679.123),  # GBM
        ('GRB910421A*', 'GRB910421385', 270.7, 24.8, 0.53, 'BATSE', 'BATSE', 5.2, None, 0, 48367.385),
    ])
    g = parse_grbweb(p, {'GRB250101A'}, [60677.5], log=lambda *a: None)
    by = {x['name']: x for x in g}
    assert set(by) == {'GRB 260402A', 'GRB 250416C', 'GRB 910421385'}
    assert by['GRB 260402A']['det'] == 'svom' and abs(by['GRB 260402A']['err'] - 0.02 * 3600 * SIG90) < 0.01
    assert by['GRB 250416C']['det'] == 'ipn' and by['GRB 250416C']['err'] == 18.0 and by['GRB 250416C']['z'] == '1.5'
    assert by['GRB 910421385']['det'] == 'hist' and by['GRB 910421385']['t90'] == 5.2
