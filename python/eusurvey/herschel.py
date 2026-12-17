"""Herschel (2009-2013, finished): all pointed observations with their field outlines -> web/data/missions/herschel/YYYY.json.

Source: the Herschel tables of ESASky (TAP, https://sky.esa.int/esasky-tap/tap), copies of the Herschel Science Archive: one row per
observation and instrument (the parallel mode has one for PACS and one for SPIRE). Outlines (stc_s) follow the jagged edges of the
scan maps; they are simplified to 5% of their size, at most 30 arcsec. The tables have no proposal numbers or investigators."""
import csv
import datetime
import io
import json
import math
import os
import re
import time

import numpy as np

from .outlines import _query, simplify

TAP = 'https://sky.esa.int/esasky-tap/tap/sync'
TABLES = {'spectra': 'observations.mv_v_v_hsa_esasky_spectra_fdw_fdw', 'photo': 'observations.mv_v_v_hsa_esasky_photo_fdw_fdw'}


def _mjd(iso):
    return (datetime.datetime.fromisoformat(iso) - datetime.datetime(1858, 11, 17)).total_seconds() / 86400


def _outline(p):
    k = max(0.02, math.cos(math.radians(p[0, 1])))
    x = np.c_[((p[:, 0] - p[0, 0] + 180) % 360 - 180) * k, p[:, 1] - p[0, 1]] * 3600
    q = simplify(x, min(30.0, 0.05 * max(np.ptp(x[:, 0]), np.ptp(x[:, 1]))))
    if len(q) < 3:
        return None
    out = []
    for a, b in q:
        out += [round((p[0, 0] + a / 3600 / k) % 360, 4), round(p[0, 1] + b / 3600, 4)]
    return out


def rows(text):
    """CSV of one table -> chunk rows [t, dur, prog, obs, inst, target, status, outline], one per polygon"""
    csv.field_size_limit(1 << 27)
    out = []
    for r in csv.DictReader(io.StringIO(text)):
        for part in re.split('POLYGON', r['stc_s'].upper())[1:]:
            v = [float(x) for x in re.findall(r'(?<![A-Z\d])[-+]?\d+\.?\d*(?:E[-+]?\d+)?', part)]
            p = _outline(np.array(v[:len(v) // 2 * 2]).reshape(-1, 2)) if len(v) >= 6 else None
            if p and len(p) == 6:                                              # 3 corners would pass, 5 numbers would not
                p += p[:2]
            if p:
                mode = re.sub(r'^(Pacs|Spire|Hifi)(?=[A-Z])', '', r['observing_mode_name'])
                mode = 'Parallel' if mode == 'PacsParallel' else re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', mode)
                out.append([round(_mjd(r['start_time']), 5), int(round(float(r['duration'] or 0))), 0, r['observation_id'], r['instrument'] + ' ' + mode, r['target_name'].strip(), 0, p])
    return out


def build(out_dir, raw_dir=None, log=print):
    from .missions import _write_chunk
    all_rows = []
    for k, table in TABLES.items():
        fn = raw_dir and os.path.join(raw_dir, 'herschel_%s.csv' % k)
        if fn and os.path.exists(fn):
            text = open(fn).read()
        else:
            text = _query(TAP, 'SELECT observation_id, target_name, instrument, observing_mode_name, start_time, duration, stc_s FROM ' + table, 'csv').decode()
            if not text.startswith('observation_id,'):
                raise RuntimeError('ESASky: unexpected answer: ' + text[:200])
            if fn:
                os.makedirs(raw_dir, exist_ok=True)
                open(fn, 'w').write(text)
        rs = rows(text)
        log('  herschel %s: %d outlines' % (k, len(rs)))
        all_rows += rs
    by = {}
    for r in sorted(all_rows, key=lambda r: (r[0], r[4])):
        by.setdefault(time.gmtime((r[0] - 40587) * 86400).tm_year, []).append(r)
    os.makedirs(out_dir, exist_ok=True)
    chunks = []
    for y, rs in by.items():
        h, _ = _write_chunk(os.path.join(out_dir, '%d.json' % y), rs)
        chunks.append({'file': '%d.json' % y, 'n': len(rs), 't0': rs[0][0], 't1': rs[-1][0], 'hash': h})
    last = max(r[0] + r[1] / 86400 for r in all_rows)
    man = {'mission': 'herschel', 'name': 'Herschel', 'color': '#ff9ecb', 'updated': time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime()), 'end': round(last, 5),
           'sources': ['Herschel Science Archive (ESA), by way of ESASky, https://sky.esa.int'], 'labels': {'prog': 'proposal', 'obs': 'obs'}, 'chunks': chunks, 'fields': []}
    json.dump(man, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
    return len(all_rows), len({r[3] for r in all_rows})
