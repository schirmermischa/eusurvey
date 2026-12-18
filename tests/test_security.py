"""Checks on what the pipeline accepts from remote servers: URLs, event ids, the downloaded SQLite file."""
import os
import sqlite3
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))

from eusurvey import transients as T  # noqa: E402


@pytest.mark.parametrize('url', [
    'file:///etc/passwd', 'ftp://gracedb.ligo.org/x', 'http://gracedb.ligo.org/api/', 'https://evil.example/x',
    'https://gracedb.ligo.org.evil.example/x', 'https://user:pw@gracedb.ligo.org/x', 'https://gracedb.ligo.org:8443/x', 'gopher://gwosc.org/',
])
def test_urls_refused(url):
    with pytest.raises(ValueError):
        T._check_url(url)
    with pytest.raises(ValueError):
        T._get(url, tries=1)


@pytest.mark.parametrize('url', [T.GWOSC, T.GWTC1 % 'GW150914', T.GRACEDB, T.GRBWEB,
                                 'https://gracedb.ligo.org/api/superevents/S250101k/files/?format=json'])
def test_urls_allowed(url):
    assert T._check_url(url) == url


@pytest.mark.parametrize('ident', ['S190425z', 'S251117dq', 'GW150914', 'GW170817', 'GW230529_181500'])
def test_ids_allowed(ident, tmp_path):
    assert T._check_id(ident) == ident
    assert T._event_path(str(tmp_path), ident) == os.path.join(str(tmp_path), ident + '.bin')


@pytest.mark.parametrize('ident', ['../rsd', '../../web/data/rsd', 'S1/../x', 'S190425z/..', '', 'S190425', 'GW150914.bin', 'S190425z\n', None, 12, 'S190425z?x=1'])
def test_ids_refused(ident, tmp_path):
    with pytest.raises(ValueError):
        T._event_path(str(tmp_path), ident)


def test_significant_skips_bad_ids():
    ok = {'superevent_id': 'S250101k', 'labels': ['ADVOK']}
    assert T._significant(ok)
    assert not T._significant(dict(ok, superevent_id='S../../x'))


def test_grbweb_not_a_database(tmp_path):
    p = tmp_path / 'x.sqlite'
    p.write_bytes(b'this is not a database' * 100)
    with pytest.raises(ValueError):
        T.parse_grbweb(str(p), set(), [], log=lambda *_: None)


def test_grbweb_summary_is_a_view(tmp_path):
    p = tmp_path / 'x.sqlite'
    c = sqlite3.connect(p)
    c.execute('CREATE TABLE T (a)')
    c.execute('CREATE VIEW Summary AS SELECT a FROM T')
    c.commit()
    c.close()
    with pytest.raises(ValueError):
        T.parse_grbweb(str(p), set(), [], log=lambda *_: None)
