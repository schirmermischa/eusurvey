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
