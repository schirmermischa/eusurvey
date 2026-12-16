# Data credits

The code of eusurvey is under the MIT licence (see `LICENSE`). The data files below keep their own licences.

## gaia_dr4.jpg, gaia_dr4_8k.jpg

- Credit: ESA/Gaia/DPAC, Sandro Moreira, Andre Moitinho, CC BY-SA 4.0 IGO
- Original: "Gaia DR4 RGB, Hammer projection, Galactic coordinates (16000 x 8000)" (`gaia_dr4_rgb_hammer_16000x8000.png`),
  from Gaia DR4 (`gaiadr4.gaia_source`), created 2026-10-22
- Licence: CC BY-SA 4.0 IGO (https://creativecommons.org/licenses/by-sa/4.0/)
- Changes: resampled from the Hammer projection to plate carrée (galactic coordinates), alpha channel dropped,
  scaled to 4096 × 2048 and 8192 × 4096 pixels and saved as JPEG (`eusurvey gaia`). These files are shared under
  the same licence.
- The original was partially funded by SPACIOUS (Horizon Europe HORIZON-CL4-2023-SPACE-01-71, grant agreement
  no. 101135205) and by the Portuguese Space Agency (PRODEX contract PEA 4000153392, Development of the Gaia Archive
  Visualisation Service, GAVS).

The widget shows the credit line on the map while the image is the background. This file and its credit line
must stay with the image when it is redistributed; under CC BY-SA, a modified version of the image is shared under
the same licence.

## missions/jwst/

JWST pointings: footprints of the executed observations (calibration level 3) and of the planned observations
(level -1) from the Mikulski Archive for Space Telescopes (MAST, https://mast.stsci.edu), merged per observation and
instrument; times of the coming visits from the STScI weekly JWST observing schedules
(https://www.stsci.edu/jwst/science-execution/observing-schedules). Built by `eusurvey missions update`.
Acknowledgement: this uses data and metadata from MAST at the Space Telescope Science Institute.

## missions/hst/, missions/xmm/, missions/chandra/, missions/nustar/

Observation histories: Hubble from the Mikulski Archive for Space Telescopes (MAST, https://mast.stsci.edu), thinned
per proposal, instrument and position; XMM-Newton, Chandra and NuSTAR from the HEASARC master tables (xmmmaster,
chanmaster, numaster; https://heasarc.gsfc.nasa.gov). Built by `eusurvey missions update`.
Acknowledgements: this uses data and metadata from MAST at the Space Telescope Science Institute, and data obtained
from the High Energy Astrophysics Science Archive Research Center (HEASARC), a service of the Astrophysics Science
Division at NASA/GSFC. XMM-Newton is an ESA science mission with instruments and contributions directly funded by ESA
Member States and NASA. Chandra observation data come from the Chandra X-ray Center (CXC). NuSTAR is a NASA mission led
by Caltech and managed by JPL.

## transients/

Gamma-ray bursts with accurate positions from the Swift GRB table of the burst advocates at HEASARC (swiftgrbba;
Swift is a NASA mission with participation of the UK Space Agency and the Italian Space Agency). Gravitational-wave
events and sky maps from the public Gravitational-Wave Candidate Event Database (GraceDB, https://gracedb.ligo.org)
of the LIGO Scientific Collaboration, the Virgo Collaboration and the KAGRA Collaboration. Redshifts computed with
astropy (Planck 2018 cosmology). Names in the published catalogues (GWTC) from the Gravitational Wave Open Science Center
(GWOSC, https://gwosc.org). Acknowledgement: this uses data obtained from HEASARC (NASA/GSFC) and from GraceDB,
a service of the LIGO Scientific Collaboration, the Virgo Collaboration and KAGRA.

## missions/roman/

Planned coverage of the Roman High Latitude Wide Area Survey (wide, medium and deep tiers), High Latitude Time Domain
Survey, Galactic Plane Survey and Galactic Bulge Time Domain Survey, outer envelopes of an approximate outline of the Wide
Field Instrument (`eusurvey roman`) from the simulated survey pointings of the STScI roman_notebooks repository
(https://github.com/spacetelescope/roman_notebooks, notebooks/footprint_visualization/aux_data/roman_*.sim.ecsv),
Copyright (c) 2023, Space Telescope Science Institute, BSD 3-Clause License. Field names in the tooltips come from
those tables. The tables themselves are not in this repository.

## Standard stars (skyextra.json, group "std")

HST CALSPEC standards (Bohlin, Gordon & Tremblay 2014, PASP 126, 711; https://www.stsci.edu/hst/instrumentation/reference-data-for-calibration-and-tools/astronomical-catalogs/calspec),
faint DA white dwarfs of Narayan et al. (2019, ApJS 241, 20), and the blackbody-like standards of
Suzuki & Fukugita (2018, AJ 156, 219) and Cooke et al. (`eusurvey stdstars`).

## Spacecraft icons

JWST and Roman: simple drawings made for this widget (no artwork), embedded in `eusurvey.js`.
The Euclid current-pointing marker is a 96-pixel version of the Euclid spacecraft artwork (`data/Euclid_spacecraft_20170329.png`,
not in the repository), embedded in `eusurvey.js`. Credit: ESA/C. Carreau.
