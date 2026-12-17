import json
import os
import shutil

from eusurvey.stamp import stamp

ROOT = os.path.join(os.path.dirname(__file__), '..')


def test_stamp(tmp_path):
    d = tmp_path / 'data'
    (d / 'missions' / '.tmp-x').mkdir(parents=True)
    for n, t in (('a.json', '1'), ('rsd.bin', '2'), ('missions/m.json', '3'), ('missions/.tmp-x/m.json', '4')):
        (d / n).write_text(t)
    (tmp_path / 'eusurvey.js').write_text('x')
    (tmp_path / 'index.html').write_text('<script src="eusurvey.js"></script>')
    assert len(stamp(str(tmp_path))) == 2
    v = json.loads((d / 'versions.json').read_text())['files']
    assert sorted(v) == ['a.json', 'missions/m.json']
    page = (tmp_path / 'index.html').read_text()
    assert 'eusurvey.js?v=' in page and stamp(str(tmp_path)) == []
    (d / 'a.json').write_text('changed')
    assert len(stamp(str(tmp_path))) == 1
    w = json.loads((d / 'versions.json').read_text())['files']
    assert w['a.json'] != v['a.json'] and w['missions/m.json'] == v['missions/m.json']
    (tmp_path / 'eusurvey.js').write_text('y')
    assert len(stamp(str(tmp_path))) == 1 and (tmp_path / 'index.html').read_text() != page


def test_stamps_in_repository_are_current(tmp_path):
    """Fails when eusurvey.js or a data file was changed without 'eusurvey stamp'"""
    shutil.copytree(os.path.join(ROOT, 'web'), tmp_path / 'web')
    assert stamp(str(tmp_path / 'web')) == []
