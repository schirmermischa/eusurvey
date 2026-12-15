"""Roman survey coverage for the widget: the pointing lists (FITS tables in data/) rasterised into one coverage mask.

  data/hlwas_pointings.fits         High Latitude Wide Area Survey, all tiers (RA, DEC, PA_Y)
  data/hlwas_medium_pointings.fits  HLWAS medium tier (RA, DEC; no position angle: PA 0 assumed)
  data/hltds_pointings.fits         High Latitude Time Domain Survey (RA, DEC, FIELD; no position angle)

Output in web/data/missions/roman/:
  coverage.png   plate carree mask in equatorial coordinates (RA 0 at the left edge, increasing to the right;
                 Dec +90 at the top), one survey per colour channel (R: HLWAS, G: medium, B: HLTDS), 255 = covered
  manifest.json  {mission, name, surveys: [{key, name, channel, color, n, note}], grid: {w, h}, tds: [[ra, dec, field], ...]}

Checked against the STScI exposure maps (roman_notebooks, footprint_visualization/aux_data, F158): 99.0 % of positions
around the HLWAS pointings agree with map_HLWAS-all, 98.6 % for the medium tier; the PA_Y convention below matches best.
Each pointing is drawn as the outer rectangle of the Wide Field Instrument, WFI_X x WFI_Y degrees (the 18 detectors
without their gaps), its Y axis at PA_Y east of north. Needs astropy, numpy and Pillow."""
import json
import os

import numpy as np

WFI_X, WFI_Y = 0.80, 0.42                     # degrees: approximate outer extent of the WFI focal plane
SURVEYS = [('hlwas', 'Roman HLWAS (all tiers)', 'hlwas_pointings', 0, '#ff8a5c'),
           ('hlwas_medium', 'Roman HLWAS medium', 'hlwas_medium_pointings', 1, '#c792ea'),
           ('hltds', 'Roman HLTDS (time domain)', 'hltds_pointings', 2, '#ff5fa2')]


def _rasterise(ra, dec, pa, res, W, H, chunk=4000):
    """Boolean H x W mask of the rotated WFI rectangles."""
    m = np.zeros((H, W), bool)
    hx, hy = WFI_X / 2, WFI_Y / 2
    r = np.hypot(hx, hy)
    n = int(np.ceil(r / res)) + 1
    oy, ox = np.mgrid[-n:n + 1, -n:n + 1]                                       # cell offsets around the centre cell
    for a in range(0, len(ra), chunk):
        R, D, A = ra[a:a + chunk], dec[a:a + chunk], np.radians(pa[a:a + chunk])
        cx = np.floor(R / res).astype(int)
        cy = np.floor((90 - D) / res).astype(int)
        X = cx[:, None, None] + ox[None]                                        # cell indices
        Y = cy[:, None, None] + oy[None]
        cra = (X + 0.5) * res                                                   # cell centres
        cde = 90 - (Y + 0.5) * res
        kc = np.cos(np.radians(D))[:, None, None]
        dx = ((cra - R[:, None, None] + 180) % 360 - 180) * kc                 # tangent-plane offsets, east positive
        dy = cde - D[:, None, None]
        s, c = np.sin(A)[:, None, None], np.cos(A)[:, None, None]
        u = dx * c - dy * s                                                     # along the detector X axis
        v = dx * s + dy * c                                                     # along Y (PA_Y east of north)
        ins = (np.abs(u) <= hx) & (np.abs(v) <= hy) & (Y >= 0) & (Y < H)
        m[Y[ins], X[ins] % W] = True
    return m


def build(out_dir, folder='data', res=0.1):
    from astropy.io import fits
    from PIL import Image
    W, H = int(round(360 / res)), int(round(180 / res))
    img = np.zeros((H, W, 3), np.uint8)
    man = {'mission': 'roman', 'name': 'Roman', 'grid': {'w': W, 'h': H, 'res': res}, 'surveys': [], 'tds': [],
           'footprint': {'x': WFI_X, 'y': WFI_Y, 'note': 'outer rectangle of the WFI focal plane, Y axis at PA_Y'}}
    for key, name, fn, ch, col in SURVEYS:
        d = fits.open(os.path.join(folder, fn + '.fits'))[1].data
        names = [c.upper() for c in d.columns.names]
        ra, dec = np.asarray(d['RA'], float), np.asarray(d['DEC'], float)
        pa = np.asarray(d['PA_Y'], float) if 'PA_Y' in names else np.zeros_like(ra)
        img[:, :, ch] = _rasterise(ra, dec, pa, res, W, H) * 255
        man['surveys'].append({'key': key, 'name': name, 'channel': ch, 'color': col, 'n': int(len(ra)),
                               'note': '' if 'PA_Y' in names else 'no position angle in the pointing list: PA 0 assumed'})
        if 'FIELD' in names:
            man['tds'] = [[round(float(a), 4), round(float(b), 4), str(f).strip()] for a, b, f in zip(ra, dec, d['FIELD'])]
    os.makedirs(out_dir, exist_ok=True)
    Image.fromarray(img).save(os.path.join(out_dir, 'coverage.png'), optimize=True)
    json.dump(man, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
    area = [(img[:, :, s['channel']] > 0) for s in man['surveys']]
    dA = (res ** 2) * np.cos(np.radians(90 - (np.arange(H) + 0.5) * res))[:, None]
    for s, a in zip(man['surveys'], area):
        s['area_deg2'] = round(float((a * dA).sum()))
    json.dump(man, open(os.path.join(out_dir, 'manifest.json'), 'w'), indent=1)
    return man, os.path.getsize(os.path.join(out_dir, 'coverage.png'))
