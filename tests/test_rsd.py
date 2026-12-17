from eusurvey.rsd import read_rsd, write_rsd, load_rsd

XML = """<?xml version="1.0" encoding="UTF-8"?>
<ns2:ReferenceSurvey xmlns:ns2="http://ecdm.euclid-ec.org/schema/interfaces/sys/pla" id="0">
  <Header><FileName>RSD_test.xml</FileName><StartDate>2024-02-14T00:00:00Z</StartDate><EndDate>2024-02-15T00:00:00Z</EndDate>
    <ParameterSet><Parameter><Key>TILE_SIZE_DX</Key><DoubleValue>0.708156</DoubleValue><Unit>deg</Unit></Parameter></ParameterSet></Header>
  <Patch id="1"><SphericalSegment><LowerLatitude>-5</LowerLatitude><UpperLatitude>-1</UpperLatitude><LowerLongitude>159</LowerLongitude><UpperLongitude>167</UpperLongitude></SphericalSegment></Patch>
  <ObservationRequest id="1" patchId="1" targetId="7">
    <MeanAttitude><Longitude>51.77</Longitude><Latitude>-56.80</Latitude><PositionAngle>267.5</PositionAngle></MeanAttitude>
    <ObservationType>CALBLOCK-F-006</ObservationType><SurveyId>WIDE_SURVEY</SurveyId><Priority>0.9</Priority>
    <PointingRequest id="1" fieldId="0" ditherId="0"><StartTime>2024-02-14T00:30:05Z</StartTime>
      <Attitude><Longitude>51.74</Longitude><Latitude>-56.85</Latitude><PositionAngle>267.53</PositionAngle></Attitude><Duration>996</Duration><SlewDuration>1805</SlewDuration></PointingRequest>
    <PointingRequest id="2" fieldId="0" ditherId="1"><StartTime>2024-02-14T00:47:51Z</StartTime>
      <Attitude><Longitude>51.75</Longitude><Latitude>-56.82</Latitude><PositionAngle>267.52</PositionAngle></Attitude><Duration>1006</Duration><SlewDuration>70</SlewDuration>
      <ParameterSet><Parameter><Key>GRISM_TYPE</Key><StringValue>BLUE</StringValue></Parameter></ParameterSet></PointingRequest>
    <ParameterSet><Parameter><Key>GRISM_TYPE</Key><StringValue>RED</StringValue></Parameter></ParameterSet>
  </ObservationRequest>
</ns2:ReferenceSurvey>
"""


def test_roundtrip(tmp_path):
    x = tmp_path / 'rsd.xml'; x.write_text(XML)
    h, f, p = read_rsd(str(x))
    assert h['parameters']['TILE_SIZE_DX'] == 0.708156 and h['patches'][0][0] == 1
    assert list(f['npoint']) == [2] and list(f['first']) == [0]
    assert [h['codes']['grism'][g] for g in p['grism']] == ['RED', 'BLUE']       # observation default, pointing override
    out = tmp_path / 'rsd.bin'; write_rsd(str(out), h, f, p)
    hd, d = load_rsd(str(out))
    assert hd['npointings'] == 2 and hd['codes']['survey'] == ['WIDE_SURVEY']
    assert list(d['pointings']['t']) == [3803405, 3804471]                        # seconds since 2024-01-01 UTC
    assert abs(float(d['pointings']['lat'][0]) + 56.85) < 1e-5 and list(d['pointings']['dur']) == [996, 1006]


def test_depth(tmp_path):
    """two dithers offset by ~0.03 deg: the tile at their centre is covered twice almost everywhere"""
    import json
    import numpy as np
    from eusurvey.depth import compute, MAGIC
    from eusurvey.rsd import load_rsd
    x = tmp_path / 'rsd.xml'; x.write_text(XML)
    h, f, p = read_rsd(str(x)); write_rsd(str(tmp_path / 'rsd.bin'), h, f, p)
    # a 0.2 deg tile at the first pointing, in equatorial coordinates
    from eusurvey.depth import _vec, EPS
    v = _vec(np.array([51.745]), np.array([-56.84]))[0]
    c, s = np.cos(EPS), np.sin(EPS)
    eq = np.array([v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c])
    ra, dec = np.degrees(np.arctan2(eq[1], eq[0])) % 360, np.degrees(np.arcsin(eq[2]))
    k = 100 / np.cos(np.radians(dec))
    sky = {'tileSize': 0.2, 'tiles': {'EWS': [[1, ra, dec, [-k, -100, k, -100, k, 100, -k, 100]]]}}
    (tmp_path / 'sky.json').write_text(json.dumps(sky))
    hd, tf, ff = compute(str(tmp_path / 'rsd.bin'), str(tmp_path / 'sky.json'), str(tmp_path / 'depth.bin'), samples=10, workers=1, log=lambda *a: None)
    assert tf.shape == (1, 16) and tf[0, 0] == 250 and tf[0, 1] == 250 and tf[0, 2] == 0     # 100 % at >= 1 and >= 2, nothing at >= 3
    h2, d = load_rsd(str(tmp_path / 'depth.bin'), MAGIC)
    assert list(d['tiles']['id']) == [1] and d['tiles']['nmax'][0] == 2


def test_ice_age(tmp_path):
    """observations between the two decontaminations are flagged, and so are those that were not executed after it"""
    from eusurvey.rsd import ice_age, not_executed
    for start, want in (('2024-03-21T05:30', (False, False)), ('2024-03-21T06:33', (True, False)), ('2024-06-06T10:33', (True, False)),
                        ('2024-06-06T11:47', (False, True)), ('2024-06-12T00:07', (False, True)), ('2024-06-12T01:23', (False, False))):
        x = tmp_path / 'rsd.xml'; x.write_text(XML.replace('<StartTime>2024-02-14T00:30', '<StartTime>' + start))
        h, f, p = read_rsd(str(x)); write_rsd(str(tmp_path / 'rsd.bin'), h, f, p)
        t = load_rsd(str(tmp_path / 'rsd.bin'))
        assert (ice_age(*t)[0], not_executed(*t)[0]) == want


def test_closed(tmp_path):
    """calibration blocks with the shutter closed are flagged by their type"""
    from eusurvey.rsd import closed
    for n, want in ((6, False), (7, True), (8, False), (18, True)):
        x = tmp_path / 'rsd.xml'; x.write_text(XML.replace('CALBLOCK-F-006', 'CALBLOCK-F-%03d' % n))
        h, f, p = read_rsd(str(x)); write_rsd(str(tmp_path / 'rsd.bin'), h, f, p)
        assert list(closed(*load_rsd(str(tmp_path / 'rsd.bin')))) == [want]
