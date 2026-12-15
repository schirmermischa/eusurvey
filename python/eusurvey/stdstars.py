"""Spectrophotometric standard stars -> skyextra.json group "std" (the widget's "Standard stars" layer).
Sources (FITS tables in data/): stsci_calspec.fits (HST CALSPEC), narayan.fits (Narayan et al. faint DA white dwarfs),
suzuki.fits and cooke.fits (blackbody-like standards; merged into one set). Needs astropy."""
import json

CATALOGUES = [('stsci_calspec', 'CALSPEC'), ('narayan', 'Narayan WD'), ('suzuki', 'Suzuki/Cooke BB'), ('cooke', 'Suzuki/Cooke BB')]


def read(folder='data'):
    from astropy.io import fits
    out = []
    for fn, cat in CATALOGUES:
        d = fits.open('%s/%s.fits' % (folder, fn))[1].data
        cols = [c.upper() for c in d.columns.names]
        ra = d.columns.names[cols.index('ALPHA_J2000' if 'ALPHA_J2000' in cols else 'RA')]
        de = d.columns.names[cols.index('DELTA_J2000' if 'DELTA_J2000' in cols else 'DEC')]
        mg = next((d.columns.names[cols.index(k)] for k in ('MAG', 'G_MAG') if k in cols), None)
        for r in d:
            m = float(r[mg]) if mg is not None else None
            out.append([str(r['NAME']).strip().replace('_', ' ') + ' (' + cat + ')', round(float(r[ra]), 5), round(float(r[de]), 5),
                        round(m, 2) if m is not None else None])
    out.sort(key=lambda o: (o[3] is None, o[3]))
    return out


def merge(skyextra, folder='data'):
    d = json.load(open(skyextra))
    d['dso']['std'] = read(folder)
    cr = d.get('credit', '')
    add = ('Standard stars: HST CALSPEC (Bohlin et al., STScI); Narayan et al. (2019) faint DA white dwarfs; '
           'Suzuki & Fukugita (2018) and Cooke et al. blackbody-like standards.')
    if 'Standard stars:' not in cr:
        d['credit'] = (cr + ' ' + add).strip()
    json.dump(d, open(skyextra, 'w'), separators=(',', ':'))
    return len(d['dso']['std'])
