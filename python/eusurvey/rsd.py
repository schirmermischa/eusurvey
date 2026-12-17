"""Reference Survey Definition (RSD) XML -> compact binary file for the web widget (and later the PyQt app).

The RSD (ECTILE output, ~200 MB) lists observations (fields) and their pointings (dithers). We keep only what the
globe needs, as column arrays:

  fields     one row per <ObservationRequest>: mean attitude (ecliptic lon, lat, position angle), survey,
             observation type, patch, number of pointings, index of its first pointing
  pointings  one row per <PointingRequest>: start time (UTC, seconds since T0), duration and slew (s),
             attitude (ecliptic lon, lat, PA), field index, dither and field ids, grism

File layout (little endian):  b'EUSRSD01' | uint32 header length | header JSON (UTF-8, padded to 8 bytes) | columns.
The header names every column with its dtype, length and byte offset, the code tables (survey, observation type,
grism), T0 and the survey parameters (tile size, FOV offset, ...). Coordinates are kept in the ecliptic frame of
the RSD (BARYCENTER, J2000 mean ecliptic); the clients rotate them to equatorial.
"""
import gzip
import json
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

import numpy as np

MAGIC = b'EUSRSD01'
T0 = datetime(2024, 1, 1, tzinfo=timezone.utc)
def _t(*d):
    return (datetime(*d, tzinfo=timezone.utc) - T0).total_seconds()


# "Ice age": what was observed between the two decontaminations of 2024 (observations 524 to 1927 of the plan). These do not count
# for the exposure depth, and the viewer shows them only on request. The header of rsd.bin carries the limits: [from, to) in s
# since T0, for the start of an observation
ICE_AGE = [_t(2024, 3, 21, 6, 33), _t(2024, 6, 6, 11, 47)]
# Planned, but never executed because of the second decontamination (observations 1928 to 2035): they are shown and counted nowhere
NOT_EXECUTED = [_t(2024, 6, 6, 11, 47), _t(2024, 6, 12, 1, 20)]
# Calibration blocks with the shutter closed: nothing of the sky is seen. The viewer does not show them, and they count nowhere
# (depth, sky area, GRBs). The header of rsd.bin carries the list
CLOSED = ['CALBLOCK-F-%03d' % n for n in (7, 9, 12, 15, 16, 17, 18)]

# The blocks that count for the sky area: self-calibration, deep fields, auxiliary fields, wide survey
AREA_BLOCKS = ['CALBLOCK-F-%03d' % n for n in range(1, 7)]


def _local(tag):
    return tag.rsplit('}', 1)[-1]


def _utc_seconds(s):
    return (datetime.strptime(s, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc) - T0).total_seconds()


def _params(elem):
    """<ParameterSet> directly below elem -> {key: value}"""
    out = {}
    ps = elem.find('ParameterSet')
    if ps is None:
        return out
    for p in ps.findall('Parameter'):
        k = p.findtext('Key')
        for vt, conv in (('DoubleValue', float), ('LongValue', int), ('StringValue', str)):
            v = p.findtext(vt)
            if v is not None:
                out[k] = conv(v.strip()) if v.strip() or conv is str else None
                break
    return out


class _Codes:
    def __init__(self):
        self.names, self.index = [], {}

    def __call__(self, name):
        name = name or ''
        if name not in self.index:
            self.index[name] = len(self.names)
            self.names.append(name)
        return self.index[name]


FOOTPRINT = (0.709, 0.787)      # deg: DX along the position angle, DY across (VIS field, plain rectangle)


def read_rsd(path, footprint=FOOTPRINT):
    """Parse the RSD XML (streaming) -> (header dict, fields dict of arrays, pointings dict of arrays)."""
    survey, otype, grism = _Codes(), _Codes(), _Codes()
    F = {k: [] for k in ('id', 'patch', 'target', 'survey', 'otype', 'npoint', 'first', 'lon', 'lat', 'pa', 'priority', 'grism')}
    Pt = {k: [] for k in ('t', 'dur', 'slew', 'lon', 'lat', 'pa', 'field', 'dither', 'fieldid', 'grism')}
    head, patches = {}, []
    src = gzip.open(path, 'rb') if str(path).endswith('.gz') else path
    for ev, e in ET.iterparse(src, events=('end',)):
        tag = _local(e.tag)
        if tag == 'Header':
            head = {c.tag: (c.text or '').strip() for c in e if len(c) == 0}
            head['parameters'] = _params(e)
            e.clear()
        elif tag == 'Patch':
            s = e.find('SphericalSegment')
            patches.append([int(e.get('id'))] + [float(s.findtext(k)) for k in ('LowerLongitude', 'UpperLongitude', 'LowerLatitude', 'UpperLatitude')])
            e.clear()
        elif tag == 'ObservationRequest':
            fi = len(F['id'])
            ma = e.find('MeanAttitude')
            F['id'].append(int(e.get('id'))); F['patch'].append(int(e.get('patchId') or -1)); F['target'].append(int(e.get('targetId') or -1))
            F['survey'].append(survey(e.findtext('SurveyId'))); F['otype'].append(otype(e.findtext('ObservationType')))
            F['priority'].append(float(e.findtext('Priority') or 'nan'))
            if ma is not None:
                F['lon'].append(float(ma.findtext('Longitude'))); F['lat'].append(float(ma.findtext('Latitude'))); F['pa'].append(float(ma.findtext('PositionAngle')))
            else:
                F['lon'].append(np.nan); F['lat'].append(np.nan); F['pa'].append(np.nan)
            F['first'].append(len(Pt['t']))
            og = _params(e).get('GRISM_TYPE')                  # the observation's grism; a pointing may override it
            F['grism'].append(grism(og))
            n = 0
            for pr in e.findall('PointingRequest'):
                a = pr.find('Attitude')
                Pt['t'].append(_utc_seconds(pr.findtext('StartTime')))
                Pt['dur'].append(int(float(pr.findtext('Duration') or 0))); Pt['slew'].append(int(float(pr.findtext('SlewDuration') or 0)))
                Pt['lon'].append(float(a.findtext('Longitude'))); Pt['lat'].append(float(a.findtext('Latitude'))); Pt['pa'].append(float(a.findtext('PositionAngle')))
                Pt['field'].append(fi); Pt['dither'].append(int(pr.get('ditherId') or 0)); Pt['fieldid'].append(int(pr.get('fieldId') or 0))
                Pt['grism'].append(grism(_params(pr).get('GRISM_TYPE') or og))
                n += 1
            F['npoint'].append(n)
            e.clear()
    if not F['id']:
        raise ValueError('%s: no <ObservationRequest> found; is this an RSD file?' % path)
    # observations without <MeanAttitude> (e.g. single-pointing calibrations): use their first pointing
    for i in range(len(F['id'])):
        if not np.isfinite(F['lon'][i]) and F['npoint'][i]:
            j = F['first'][i]
            F['lon'][i], F['lat'][i], F['pa'][i] = Pt['lon'][j], Pt['lat'][j], Pt['pa'][j]
    fields = {
        'id': np.array(F['id'], '<u4'), 'patch': np.array(F['patch'], '<i4'), 'target': np.array(F['target'], '<i4'),
        'survey': np.array(F['survey'], 'u1'), 'otype': np.array(F['otype'], 'u1'), 'npoint': np.array(F['npoint'], '<u2'),
        'first': np.array(F['first'], '<u4'), 'grism': np.array(F['grism'], 'u1'), 'priority': np.array(F['priority'], '<f4'),
        'lon': np.array(F['lon'], '<f8'), 'lat': np.array(F['lat'], '<f8'), 'pa': np.array(F['pa'], '<f4'),
    }
    pointings = {
        't': np.array(Pt['t'], '<f8'), 'dur': np.array(Pt['dur'], '<u4'), 'slew': np.array(Pt['slew'], '<u4'),
        'lon': np.array(Pt['lon'], '<f8'), 'lat': np.array(Pt['lat'], '<f8'), 'pa': np.array(Pt['pa'], '<f4'),
        'field': np.array(Pt['field'], '<u4'), 'dither': np.array(Pt['dither'], 'u1'), 'fieldid': np.array(Pt['fieldid'], 'u1'),
        'grism': np.array(Pt['grism'], 'u1'),
    }
    header = {
        'format': 'eusurvey-rsd', 'version': 1, 't0': T0.strftime('%Y-%m-%dT%H:%M:%SZ'), 'time_unit': 's (UTC)',
        'frame': 'ecliptic (RSD default frame)', 'source': head.get('FileName', ''), 'start': head.get('StartDate', ''),
        'end': head.get('EndDate', ''), 'software': (head.get('SoftwareName', '') + ' ' + head.get('SoftwareVersion', '')).strip(),
        'parameters': head.get('parameters', {}),
        'codes': {'survey': survey.names, 'otype': otype.names, 'grism': grism.names},
        'patches': patches,
        'footprint': {'dx': footprint[0], 'dy': footprint[1], 'centre': 'attitude', 'pa': 'deg east of ecliptic north, along dx'},
        'ice_age': ICE_AGE, 'not_executed': NOT_EXECUTED, 'closed': CLOSED,
    }
    return header, fields, pointings


def _shrink(fields, pointings):
    """Storage precision: angles as float32 except where float64 matters (~1e-5 arcsec is not needed; float32
    keeps ~0.03 arcsec at 360 deg); times as uint32 seconds since T0 (good until 2160)."""
    f = dict(fields); p = dict(pointings)
    for d in (f, p):
        d['lon'] = d['lon'].astype('<f4'); d['lat'] = d['lat'].astype('<f4')
    p['t'] = np.round(p['t']).astype('<u4')
    return f, p


def write_columns(path, header, tables, magic=MAGIC):
    """header dict + {table: {column: array}} -> magic | uint32 header length | header JSON | 8-byte aligned columns"""
    cols, blobs, off = [], [], 0
    for table, d in tables.items():
        for name, a in d.items():
            a = np.ascontiguousarray(a)
            pad = (-off) % 8
            blobs.append(b'\0' * pad); off += pad
            cols.append({'table': table, 'name': name, 'dtype': a.dtype.str, 'length': int(a.size), 'offset': off})
            b = a.tobytes(); blobs.append(b); off += len(b)
    hd = dict(header, columns=cols)
    js = json.dumps(hd, separators=(',', ':')).encode()
    js += b' ' * ((-(len(magic) + 4 + len(js))) % 8)
    with open(path, 'wb') as fh:
        fh.write(magic); fh.write(np.uint32(len(js)).astype('<u4').tobytes()); fh.write(js)
        for b in blobs:
            fh.write(b)
    return hd


def write_rsd(path, header, fields, pointings):
    f, p = _shrink(fields, pointings)
    return write_columns(path, dict(header, nfields=int(f['id'].size), npointings=int(p['t'].size)), {'fields': f, 'pointings': p})


def ice_age(header, tables):
    """-> bool per field (observation): started in the ice age. An observation counts as a whole"""
    return _started(tables, header.get('ice_age', ICE_AGE))


def not_executed(header, tables):
    """-> bool per field (observation): in the plan, but it was never executed"""
    return _started(tables, header.get('not_executed', NOT_EXECUTED))


def _started(tables, limits):
    a, b = limits
    t = tables['pointings']['t'][tables['fields']['first']]
    return (t >= a) & (t < b)


def closed(header, tables):
    """-> bool per field (observation): the shutter is closed"""
    names = header.get('closed', CLOSED)
    return np.isin(tables['fields']['otype'], [i for i, n in enumerate(header['codes']['otype']) if n in names])


def load_rsd(path, magic=MAGIC):
    """Read a file written by write_columns -> (header, {table: {column: array}})"""
    raw = open(path, 'rb').read()
    if raw[:8] != magic:
        raise ValueError('%s is not an eusurvey RSD file' % path)
    n = int(np.frombuffer(raw[8:12], '<u4')[0])
    hd = json.loads(raw[12:12 + n])
    base = 12 + n
    out = {}
    for c in hd['columns']:
        out.setdefault(c['table'], {})[c['name']] = np.frombuffer(raw, c['dtype'], c['length'], base + c['offset'])
    return hd, out
