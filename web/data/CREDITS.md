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

## spherex_ir.jpg, spherex_ir_8k.jpg

- Credit: NASA/JPL-Caltech
- Original: "SPHEREx Infrared All Sky" (https://noirlab.edu/public/images/IR-SPHEREx-2025-10K/, 10000 x 5000 pixels, Galactic
  coordinates, plate carrée), published by NSF's NOIRLab; observations of May to December 2025
- Licence: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), as stated in the original file
- Changes: scaled to 4096 × 2048 and 8192 × 4096 pixels and saved as JPEG

## E(B-V) map (skyextra.json, "ebv")

- Credit: ESA/Planck, Planck Collaboration; Planck 2013 results XI, A&A 571, A11 (2014), https://doi.org/10.1051/0004-6361/201323195
- Original: E(B-V) of the Planck 2013 thermal dust model (`HFI_CompMap_ThermalDustModel_2048_R1.20.fits`), Planck Legacy Archive (ESA) / IRSA
- Changes: averaged to a 3600 × 1800 raster in Galactic coordinates, stored with a logarithmic 8-bit scale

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
Observing schedules (schedule.json): Hubble from the STScI weekly timelines
(https://www.stsci.edu/ftp/observing/weekly_timeline/) and phase 2 files, XMM-Newton from the ESA short-term schedule
(https://www.cosmos.esa.int/web/xmm-newton/short-term-schedule), Chandra from the CXC short-term schedule
(https://cxc.harvard.edu/target_lists/stscheds/), NuSTAR from the NuSTAR SOC at Caltech
(https://nustarsoc.caltech.edu/NuSTAR_Public/NuSTAROperationSite/Schedule.php).
Names of principal investigators (pis.json, also for JWST): MAST and HEASARC.
Acknowledgements: this uses data and metadata from MAST at the Space Telescope Science Institute, and data obtained
from the High Energy Astrophysics Science Archive Research Center (HEASARC), a service of the Astrophysics Science
Division at NASA/GSFC. XMM-Newton is an ESA science mission with instruments and contributions directly funded by ESA
Member States and NASA. Chandra observation data come from the Chandra X-ray Center (CXC). NuSTAR is a NASA mission led
by Caltech and managed by JPL.

## missions/herschel/

Observations of the Herschel Space Observatory from the tables of ESASky (https://sky.esa.int, ESA). Herschel was an ESA space observatory with
science instruments provided by European-led Principal Investigator consortia and with important participation from NASA. Built by `eusurvey herschel`.

## missions/spherex/

Times, positions and planning periods of the SPHEREx exposures from the NASA/IPAC Infrared Science Archive (IRSA,
https://irsa.ipac.caltech.edu). SPHEREx is a NASA mission led by Caltech and managed by JPL. Built by `eusurvey missions update`.

## transients/

Gamma-ray bursts with positions from the Swift GRB table of the burst advocates at HEASARC (swiftgrbba;
Swift is a NASA mission with participation of the UK Space Agency and the Italian Space Agency). Fermi GBM bursts
(`grb_gbm.json`) from the Fermi GBM Burst Catalog at HEASARC (fermigbrst; von Kienlin et al. 2020, Bhat et al. 2016,
von Kienlin et al. 2014, Paciesas et al. 2011, ApJS 199, 18, as cited by HEASARC), with the systematic error of the GBM positions
from Connaughton et al. 2015, ApJS 216, 32; Fermi LAT bursts (`grb_lat.json`) from the Fermi LAT Second Gamma-Ray Burst
Catalog at HEASARC (fermilgrb; Ajello et al. 2019, ApJ 878, 52). Fermi is a NASA mission with contributions from
France, Germany, Italy, Japan and Sweden. The other bursts (`grb_web.json`: SVOM, Einstein Probe, the IPN, others from
GCN Circulars, BATSE and BeppoSAX) from GRBweb, P. Coppin (IceCube), https://user-web.icecube.wisc.edu/~grbweb_public/, a catalogue
compiled from GCN Circulars, Swift, Fermi GBM/LAT, IPN (J. Greiner's list, https://www.mpe.mpg.de/~jcg/grbgen.html), BATSE and
BeppoSAX; its 1-sigma errors are shown as 90 % radii (x 2.15), those from J. Greiner's list as given (nominal: 1-sigma or 90 % is
not stated). Gravitational-wave
events and sky maps from the public Gravitational-Wave Candidate Event Database (GraceDB, https://gracedb.ligo.org)
of the LIGO Scientific Collaboration, the Virgo Collaboration and the KAGRA Collaboration; for the events of 2015 to 2017 the parameters
from GWOSC and the sky maps of GWTC-1 (https://dcc.ligo.org/LIGO-P1800381/public); `gw/` holds coarser
versions of these sky maps (probability and distance) for the heat maps. Redshifts computed with
astropy (Planck 2018 cosmology). Names in the published catalogues (GWTC) from the Gravitational Wave Open Science Center
(GWOSC, https://gwosc.org). Acknowledgement: this uses data obtained from HEASARC (NASA/GSFC) and from GraceDB,
a service of the LIGO Scientific Collaboration, the Virgo Collaboration and KAGRA.

## nearby/

streams.json: tracks and widths of the stellar streams from galstreams (Mateu 2023, MNRAS 520, 5225;
https://github.com/cmateu/galstreams), thinned out; Copyright (c) Cecilia Mateu, BSD 3-Clause License. Each stream names the
paper its track comes from.
dwarfs.json: positions, distances, magnitudes and half-light ellipses from the Local Volume Database (Pace 2025, OJAp 8, 142;
https://github.com/apace7/local_volume_database), CC0 1.0; each galaxy names the paper of its size and shape. NED names
from the NASA/IPAC Extragalactic Database. Built by `eusurvey nearby`.

## missions/roman/

Planned coverage of the Roman High Latitude Wide Area Survey (wide, medium and deep tiers), High Latitude Time Domain
Survey, Galactic Plane Survey and Galactic Bulge Time Domain Survey, outer envelopes of an approximate outline of the Wide
Field Instrument (`eusurvey roman`) from the simulated survey pointings of the STScI roman_notebooks repository
(https://github.com/spacetelescope/roman_notebooks, notebooks/footprint_visualization/aux_data/roman_*.sim.ecsv),
Copyright (c) 2023, Space Telescope Science Institute, BSD 3-Clause License. Field names in the tooltips come from
those tables. The tables themselves are not in this repository.

## Sky map overlays (skymap.json; skyextra.json, groups "gal", "gc", "pn", "nb", "hcg", "arp")

Constellation lines and names, stars, the Milky Way outline and the base deep-sky list in `skymap.json`: d3-celestial
(Olaf Frohn, BSD 3-Clause; https://github.com/ofrohn/d3-celestial). Euclid DR1 tiles: ESA Euclid archive (tile table).

NGC/IC/Messier objects with their common names: OpenNGC (Mattia Verga, CC BY-SA 4.0; https://github.com/mattiaverga/OpenNGC).
Planetary nebulae and galactic nebulae (HII regions, emission and reflection nebulae, supernova remnants): OpenNGC and the
Stellarium deep-sky catalogue (Stellarium project, https://stellarium.org; `nebulae/default/catalog.txt` in
https://github.com/Stellarium/stellarium; compiled from SIMBAD, NED and VizieR). Hickson compact groups and Arp galaxies: the
Stellarium catalogue alone. Abell/ACO clusters: the Stellarium catalogue and SIMBAD (positions and redshifts). PGC galaxies
brighter than B or V = 15: SIMBAD (CDS, Strasbourg). Positions of d3-celestial objects are replaced by the
OpenNGC or Stellarium ones where the object is in those catalogues.

## Galaxy clusters (skyextra.json, groups "cl" and "sz"; redmapper.json)

Abell and ACO clusters (group "cl") from the Stellarium deep-sky catalogue (compiled from SIMBAD, NED and VizieR) and SIMBAD. SZ and X-ray
clusters (group "sz", `eusurvey clusters`): SPT-SZ (Bleem et al. 2015, ApJS 216, 27), SPT-ECS (Bleem et al. 2020, ApJS 247, 25),
PSZ2 (Planck Collaboration 2016, A&A 594, A27), ACT DR5 (Hilton et al. 2021, ApJS 253, 3) and eRASS1 (Bulbul et al. 2024, A&A 685,
A106), from VizieR (CDS, Strasbourg); MCXC (Piffaretti et al. 2011, A&A 534, A109), with its alternative names and the MACS clusters
it contains (Ebeling et al. 2007, 2010), from HEASARC (table mcxc). Clusters within 2 arcmin of each other are merged; the viewer
links an SZ / X-ray cluster to an Abell / ACO cluster by MCXC's Abell names, else by position (within 3', redshifts agreeing).

More names for these clusters, and the redMaPPer layer (redmapper.json, `eusurvey clusters`): redMaPPer SDSS DR8 (Rykoff et al.
2014, ApJ 785, 104; Rykoff et al. 2016, ApJS 224, 1; VizieR J/ApJS/224/1) and WHL (Wen, Han & Liu 2012, ApJS 199, 34; VizieR
J/ApJS/199/34), from VizieR (CDS, Strasbourg; fetched from its mirror at the Harvard-Smithsonian CfA). A cluster takes the name of the
nearest redMaPPer or WHL cluster within 1.5 arcmin when the redshifts agree (5 % of 1 + z), within 1 arcmin when one is unknown.

## Standard stars (skyextra.json, group "std")

HST CALSPEC standards (Bohlin, Gordon & Tremblay 2014, PASP 126, 711; https://www.stsci.edu/hst/instrumentation/reference-data-for-calibration-and-tools/astronomical-catalogs/calspec),
faint DA white dwarfs of Narayan et al. (2019, ApJS 241, 20), and the blackbody-like standards of
Suzuki & Fukugita (2018, AJ 156, 219) and Cooke et al. (`eusurvey stdstars`).

## Spacecraft icons

JWST, Roman, Herschel, SPHEREx and the others except Euclid: simple drawings made for this widget (no artwork), embedded in `eusurvey.js`.
The Euclid current-pointing marker is a 96-pixel version of the Euclid spacecraft artwork (`data/Euclid_spacecraft_20170329.png`,
not in the repository), embedded in `eusurvey.js`. Credit: ESA/C. Carreau.
