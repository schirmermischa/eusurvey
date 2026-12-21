# Space survey viewer

An embeddable sky globe (package and file name: `eusurvey`) for the Euclid survey: survey tiles on the sky, target selection,
search and catalogue layers, and (planned) the Euclid reference survey, i.e. what Euclid observes when.

Status: early. The first milestone (0.1) extracts the sky map ("globe") of
[EuZoom](https://github.com/schirmermischa/euzoom) into a standalone, dependency-free JavaScript file.

## Layout

    web/eusurvey.js   the widget: one file, no dependencies, no build step
    web/index.html    demo page (serve web/ with any static server: python -m http.server -b 127.0.0.1 -d web)
    web/data/         skymap.json (tiling, constellations, stars), skyextra.json (deep-sky objects, loaded on demand)
    python/eusurvey/  data pipeline: tiling, catalogues, reference survey -> compact data files
    data/             source tables
    tests/            pytest (pipeline) and Playwright (widget)
    docs/

## Hosting and caches

Any static host will do. `web/data/versions.json` lists a hash of every data file; the viewer reads it first and adds the hash to each address
(`?v=...`), so a changed file is downloaded at once and an unchanged one comes from the browser cache, however long the host lets it be kept.
`versions.json` itself is never taken from the cache unchecked. `index.html` loads `eusurvey.js` with its hash in the same way. `rsd.bin` and `depth.bin`
are not listed; the browser asks the host whether they changed. All `eusurvey` commands and the GitHub update jobs renew the hashes; after
editing `eusurvey.js` or a data file by hand run

    eusurvey stamp

A copy on another host shows new data once it has the new files: copy the data files first, `versions.json` and `index.html` last.

## Security notes

- `web/index.html` carries a Content-Security-Policy (`<meta>`): scripts only from the same origin (the demo's own code is in `web/demo.js`, there is no inline script),
  connections to the same origin and to https addresses (CDS Sesame and NED for the name search; Sesame redirects to its mirrors, so a list of hosts
  would break the search). A page that embeds the viewer needs `connect-src https:` (or at least those hosts and the Sesame mirrors) and `img-src data: blob:`.
- The weekly job is split: `build` (read-only token, no credentials left in `.git/config`) downloads and parses the catalogues; `commit` (write token) runs none of that
  code, it only checks that the build produced plain files below `web/data/missions`, `web/data/transients`, `area.json`, `versions.json` and the version stamp in `index.html`,
  and commits them. Actions are pinned to commit hashes; the Python packages to hashes in `ci/requirements.txt` (renew: the `uv pip compile` command in that file).
- Downloads in `python/eusurvey/transients.py` accept https from a short list of hosts only (`ALLOWED_HOSTS`), event ids must look like `S250101k` or `GW150914`, and the GRBweb SQLite file is opened read-only with `trusted_schema=OFF` after an integrity check.

## Embedding

    <div data-eusurvey data-skymap="data/skymap.json" style="height:640px"></div>
    <script src="eusurvey.js"></script>

Optional attributes: `data-center="RA Dec"`, `data-fov` (degrees), `data-tile` or `data-tiles` (highlighted in orange),
`data-skyextra`, `data-proxy` (same-origin proxy for the NED name resolver).

From a script:

    var s = EuSurvey.create(element, { skymap: 'data/skymap.json', center: [150.1, 2.2], fov: 10 });
    s.on('tileclick', function (e) { console.log(e.tile, e.survey); });   // also: 'selection' (lasso), 'ready', 'error'
    s.goTo(ra, dec, fov); s.search('M 51'); s.home();
    s.highlight({ tiles: [102021495] });       // or { tile }, { footprint: [[ra, dec], ...] }, null
    s.setLayer('pn', true); s.layers(); s.selection();
    s.tilesWith('cl').then(function (rows) { ... });

The same events are dispatched on the element as DOM events `eusurvey:tileclick` etc.

The search field takes tile numbers (`102140334`), names (`M 51`, `NGC 1300`, `Abell 2744`, `Fornax`) and RA/Dec pairs:
decimal degrees (`202.47 47.195`, `202.47, -47.195`, `202.47d 47.195d`) or sexagesimal with RA in hours
(`13:29:52.7 +47:11:43`, `13 29 52.7 47 11 43`, `13h29m52.7s -47d11m43s`); without a sign the Dec starts halfway.

A PyQt desktop version follows once the web tool is complete; it will read the same data files.

## Reference survey

The reference survey XML (`RSD_*.xml`, replaced regularly) goes into `data/` (git-ignored). Two commands turn it into
the files the widget reads; run them from the repository after each new RSD:

    pip install -e .                 # once (numpy; scipy for the depth step)
    eusurvey rsd                     # newest data/RSD_*.xml -> web/data/rsd.bin (fields and pointings, ~6 MB, 2.4 MB gzipped)
    eusurvey depth -j 24             # -> web/data/depth.bin: per DR1 tile and field, the area with >= N exposures (N = 1..16), without the ice age and closed-shutter blocks

Footprints are 0.709 x 0.787 deg rectangles centred on the commanded attitude, the 0.709 deg side along the position
angle (east of ecliptic north); `--fov` changes the size. In the widget the "Reference survey" part of the "Euclid" container (its title gives the date shown, or "now";
"EDS" is EDF-N, EDF-S and EDF-F together) shows the fields
(EWS below, EDS on it, Calibration on top; observed at the chosen date; with "Planned", off by default, also the later ones; "Ice age", off by default: the observations between the two decontaminations, from 2024-03-21 to 2024-06-06, which are otherwise not shown; the 108 planned until 2024-06-12 that were never executed, `NOT_EXECUTED`, and calibration blocks with the shutter closed, `CLOSED` in `python/eusurvey/rsd.py`, are never shown or counted), the number of pointings at each position up to the date ("# pointings", all surveys whatever boxes are ticked, with the sources other than streams and GW on top of it in brighter colours; never with those of the ice age, `ICE_AGE` in `python/eusurvey/rsd.py`), a date slider with playback, and "Now":
the pointing Euclid is executing at this moment. "Observations with" (below the
spacecraft) lists the observations of every ticked telescope that contain an object of a class (planetary nebulae, galaxy clusters, GRBs, ...), as they
are shown at the date: Euclid's tiles of the ticked sub-surveys and releases, by sub-survey (EWS, EDF-N, EDF-S, EDF-F, then the others) and tile
number; then Roman (planned areas, a line per object), JWST, HST, XMM-Newton, Chandra, NuSTAR and Herschel, by proposal and observation (HST: by
proposal, target and instrument), and the SPHEREx fields of the planning period. An open list follows the ticks and the date. A click on a line flies
there; "Copy" and "CSV" give a line per object. Its entry "Minimum number of exposures" lists DR1 tiles with at least N exposures
over a chosen fraction of their area. `rsd.bin` and `depth.bin` are not in git.
The widget loads `rsd.bin` (next to `skymap.json`, or `opts.rsd`) when it opens and follows the clock: the current pointing is updated every 10 s.
Pass `rsd: false` to leave the reference survey out.

## License

MIT

## Acknowledgements and data credits

The code is under the MIT licence; the data files keep their own licences. `web/data/CREDITS.md` lists every source with its
credit line, licence, reference and the changes made, and the viewer shows a short version of it under the "i" (About) button in
its header. In short:

- Gaia DR4 image: ESA/Gaia/DPAC, Sandro Moreira, Andre Moitinho, CC BY-SA 4.0 IGO; SPHEREx all-sky image: NASA/JPL-Caltech, CC BY 4.0;
  E(B-V): ESA/Planck, Planck Collaboration 2014, A&A 571, A11.
- Sky map overlays: constellations, stars and the Milky Way from d3-celestial (Olaf Frohn, BSD 3-Clause); NGC/IC/Messier from
  OpenNGC (Mattia Verga, CC BY-SA 4.0); planetary and galactic nebulae from OpenNGC and the Stellarium deep-sky catalogue;
  Hickson groups and Arp galaxies from Stellarium; PGC galaxies from SIMBAD (CDS); Euclid DR1 tiles from the ESA Euclid archive.
- Mission pointings and schedules: MAST (JWST, Hubble), HEASARC (XMM-Newton, Chandra, NuSTAR), ESASky (Herschel), IRSA (SPHEREx),
  STScI roman_notebooks (Roman, BSD 3-Clause); schedules from STScI, ESA, the CXC and the NuSTAR SOC.
- Transients: Swift and Fermi GBM/LAT catalogues at HEASARC, GRBweb (IceCube), GraceDB and GWOSC (LIGO, Virgo, KAGRA).
- Nearby objects and catalogues: galstreams (BSD 3-Clause), the Local Volume Database (CC0), NED; galaxy clusters from VizieR (CDS)
  and HEASARC (SPT-SZ, SPT-ECS, PSZ2, ACT DR5, eRASS1, MCXC, redMaPPer, WHL) and Stellarium and SIMBAD (Abell/ACO); standard stars from CALSPEC
  and the lists of Narayan et al., Suzuki & Fukugita and Cooke et al.

Acknowledgements: this uses data and metadata from MAST at the Space Telescope Science Institute; data from HEASARC, a service of
the Astrophysics Science Division at NASA/GSFC; data from GraceDB, a service of the LIGO Scientific Collaboration, the Virgo
Collaboration and KAGRA; data from the NASA/IPAC Infrared Science Archive;
the SIMBAD database and the VizieR catalogue access tool, CDS, Strasbourg.

## Gaia DR4 and SPHEREx backgrounds

"Gaia" under Overlays puts the Gaia DR4 all-sky image behind the map, in place of the shaded Milky Way and
Magellanic Clouds: `web/data/gaia_dr4.jpg` (4096 × 2048, 1.2 MB) when switched on, and `gaia_dr4_8k.jpg`
(8192 × 4096, 4.9 MB) once the view is zoomed in further than the first one resolves (`gaiaHi: false` never loads it).
Credit: ESA/Gaia/DPAC, Sandro Moreira, Andre Moitinho, CC BY-SA 4.0 IGO (see `web/data/CREDITS.md`).
To rebuild it from a newer or larger source image (needs Pillow: `pip install -e .[image]`):

    eusurvey gaia -o web/data/gaia_dr4.jpg --width 4096                 # default source: data/gaia*hammer*.png
    eusurvey gaia -o web/data/gaia_dr4_8k.jpg --width 8192 --quality 82

Plate-carrée and Hammer sources are both accepted (detected from the image title or file name, or `--projection`).

"SPHEREx IR" puts the infrared all-sky image of SPHEREx (2025; five of its 102 colours, 0.83 to 4.8 µm) there instead. Gaia, SPHEREx IR and E(B-V) have round
boxes: one of these maps at a time, a click on the chosen one switches it off. Credit: NASA/JPL-Caltech, CC BY 4.0. Source: the 10,000 x 5,000 TIFF at https://noirlab.edu/public/images/IR-SPHEREx-2025-10K/
(plate carrée, Galactic coordinates). To rebuild `spherex_ir.jpg` (1.5 MB) and `spherex_ir_8k.jpg` (3.8 MB):

    eusurvey gaia data/IR-SPHEREx-2025-10K.tif --projection carree -o web/data/spherex_ir.jpg --width 4096
    eusurvey gaia data/IR-SPHEREx-2025-10K.tif --projection carree -o web/data/spherex_ir_8k.jpg --width 8192 --quality 82

## Views and frames

The "View" row switches between the globe, two globes side by side (front and back; "Linked globes" keeps the right one on
the far side of the left one, otherwise each turns on its own), and a Hammer
equal-area all-sky map (drag turns it in longitude and latitude, the wheel zooms). "Slew to" sets a polar or an
equatorial view in every mode (front + back: north left and south right, or opposite sides of the equator). "Frame" puts the
graticule, the view centre and "north up" in equatorial, ecliptic or galactic coordinates; every overlay keeps its place
on the sky; the sky turns there in half a second, around the same centre. In code: `survey.view({mode: 'globe' | 'twin' | 'hammer', frame: 'eq' | 'ecl' | 'gal'})`, or the
`view` / `frame` options. With the globes unlinked, the wheel zooms only the globe under the pointer.

The "Euclid now" line under the map counts up through the current observation (e.g. 51 s / 996 s); click it to
centre the view on the current pointing, which the map marks with a small Euclid spacecraft.

## Other missions

**Mouse.** Left: drag turns the globe, a click selects. Right, dragged: a ruler, the great circle between two points with its length (until the
next left click); right click copies the coordinates (RA, Dec in decimal degrees) of the symbol under the pointer, or of the position; the browser's own menu is switched off over the map. Middle: a lasso, freehand when
dragged or a polygon by clicks. It collects the identifiers of everything drawn inside: Euclid tiles and observations, proposals and
observations of the other missions (JWST as program:observation; HST has proposals only), the planned Roman surveys, GRBs, GW events, streams and the
deep-sky sources, not the stars. Filters, the date and the checkboxes count. Tiles, observations and sources are in if their centre is, regions
(Roman, GW, streams) if they overlap. All of it goes to the clipboard, one line per kind (only tiles: the bare numbers); the panel copies
single kinds and saves a table (CSV). The `selection` event carries the same groups.

The menu has one container per survey below the global settings, sources and the date ("From" and "Until", for all surveys): Euclid,
Roman, JWST, HST, XMM-Newton, Chandra, NuSTAR, Herschel and SPHEREx. A click on the name unfolds it; several can be open, and the
browser remembers which. The checkbox in the header switches all of the survey off and back on as it was; folded, the
header shows how many parts are on. Nothing of a mission is drawn or listed while it is off, also not its current pointing and its "now" line. With the menu docked at the top or bottom, the containers unfold sideways, each into a
column of its own to the right of the list (from 620 pixels of width on). The list is `SECTIONS` in `web/eusurvey.js`: order, names, colours, and the
missions in each container.
In the Euclid container, "Data release tiles from" chooses the releases (each contains the earlier ones, so all DR1 tiles are also in DR2 and DR3) and, indented
below, the sub-surveys. A release ticked while no sub-survey is ticked switches all of them on. SXDS and VVDS appear with DR2; no tiles are
known for them yet, so their reference-survey fields are drawn.
Deep tiles (numbers 101..., 17') lie on top of the wide ones (102..., 32'), when drawn, highlighted, hovered and clicked.
"Until" is the date shown: observed up to it, planned after it. "From" is where the slider and the animation start (they end four years
from today; the Euclid reference survey ends on 2030-01-02); it hides nothing. Its default, 1993-12-18, is the first HST observation in our files, five days after the servicing mission
that corrected the optics. Played from "now", the animation starts at "From"; paused, it goes on from the date shown. Its speed (1 hour to 3 years per second, default
1 year) is chosen next to the play button and remembered.

JWST, HST, XMM-Newton, Chandra and NuSTAR show their observations, Roman its planned coverage. Unfolding a container (or ticking it) loads its data; choosing a survey or a proposal switches its mission on. A checkbox's tooltip gives the date of its data; it turns amber
when the data are more than two weeks old.

**JWST** (`web/data/missions/jwst/`): footprints of every executed observation since 2022 and of the approved, not yet
executed ones (from MAST), merged per observation and instrument, about 18,000 footprints in monthly files
(3 MB, 1 MB compressed). Pointings up to the date of the time slider are filled; later and planned ones appear, as outlines,
only for a chosen survey or proposal. The "Survey" menu picks named surveys (NEXUS, NEP Time-Domain Field, COSMOS-Web, PRIMER, JADES, ...; listed
in `python/eusurvey/jwst_fields.py`; a survey spread over several areas gets one entry per area); the field below it takes any proposal numbers in the data and names of principal investigators (every mission container has this field; `1727, Casey` or `Casey, Caitlin`), and names those it does not have;
only their observations of the container's missions are then drawn, until the field is emptied (a named survey is highlighted among the others),
each place marked by a ring of fixed size (dashed: still to be observed) as long as the footprint is smaller than the ring;
a name is looked for as a whole word first, else anywhere in the names, without regard to case and accents (`pis.json` in each mission's folder; Chandra's table has last names only);
hovering a survey in the open menu highlights it in the current view while JWST is ticked. In the same way the parts of Euclid and Roman are
highlighted when the pointer moves onto them, if they are ticked (whole surveys and missions never are);
"Observations with: Other-mission footprints" lists the Euclid tiles they overlap. The line under the map says where JWST
observes at the date ("JWST now: ..."), from the STScI weekly observing schedules, and the map marks it; a click centres
on it. The page fetches only the manifests and the files whose hash changed since the last visit (browser cache).

**Herschel** (`web/data/missions/herschel/`, `python/eusurvey/herschel.py`, `eusurvey herschel`): all 43,451 observations of 2009 to 2013 with the outlines
of their archive, taken from the Herschel tables of ESASky. The mission is over, so this is built once and not by the weekly job. The tables have no proposal
numbers or investigators.

**SPHEREx** (`web/data/missions/spherex/`, `python/eusurvey/spherex.py`): all exposures published at IRSA (about 600 a day since April 2025, some weeks
behind), each with its planning period, the plan of about 3.5 days sent to the spacecraft. "Planning period" shows the fields (11 x 3.5 degrees) of the
period at the date, "Go to" lists the periods. No future plan is published; "Scan circle" draws the great circle 90 degrees from the Sun at
the date, near which SPHEREx observes (its fields are 82 to 128 degrees from the Sun). The whole sky is covered every half year.

**Sky area** (`web/data/area.json`, `python/eusurvey/skyarea.py`, `eusurvey area`): each container shows the area that the spacecraft has
observed by the date, in square degrees and percent of the sky, overlaps counted once (Euclid: CALBLOCK-F-001 to F-006; Roman: planned). The sky is cut into rows of
declination 10" high, in which the right ascensions covered by the footprints are merged exactly; no pixels, so small fields keep their area.
The numbers are monthly (Euclid: every 10 days), in between they are interpolated. HST and JWST use all MAST footprints as they are, not the
simplified ones of the map; what they cover per month is kept in `cover-YYYY.npz`, so that the weekly job only adds new observations.
XMM-Newton and Chandra use the outlines of their archives (below). Euclid is the survey plan, also after today; its numbers are renewed by
`eusurvey rsd` on a computer that has the plan, not by the weekly job.

**HST, XMM-Newton, Chandra, NuSTAR** (`web/data/missions/<hst|xmm|chandra|nustar>/`, one file per year): thin
instrument shapes instead of footprint polygons. XMM-Newton (HEASARC xmmmaster): 30' EPIC circle. Chandra (chanmaster):
a circle around the main field, since the table has no roll angle. The real outlines of both, with roll angle and chips, come from the archives (Chandra Data Archive,
XMM-Newton Science Archive; `outlines-YYYY.json`, `python/eusurvey/outlines.py`); the map fetches them when zoomed in to about 9 degrees and draws them in place of the circles.
Where an archive has none, the circle stays. NuSTAR (numaster): 12' square at its roll angle.
Hubble (MAST, calibration level 3, science): one entry per proposal, instrument and position (footprints within 0.02
degrees chained), drawn as the smallest rectangle around them (the grouping runs on all cores). Scheduled and
planned observations are included where the archive lists them (Chandra); they show for a chosen proposal.
As for JWST, a line under the map says where each of them observes at the date, and its icon marks the place (our own
drawings). That comes from the published schedules (`python/eusurvey/schedules.py`), not from telemetry: STScI's weekly
timelines for Hubble (target positions from the public phase 2 files; none for moving targets and internal
calibrations), ESA's short-term schedule for XMM-Newton, the CXC's for Chandra and the SOC's for NuSTAR.
The field of view there is outlined in white, with the icon beside it when zoomed in: the archive's footprint where there is one, else
the nominal field (`FOV` in `web/eusurvey.js`): XMM-Newton and Chandra as circles, NuSTAR and HST as squares turned by the direction to the
Sun, which fixes their roll (NuSTAR to 0.5 degrees; HST within about 7 degrees for two visits in three). If an HST visit uses several
instruments, the largest field is drawn, centred on the target.

While the globe turns or zooms with more than 20 degrees in view, footprints smaller than a few pixels are drawn as
dots or small ellipses (never those of Euclid and Roman, nor chosen or elongated ones); the exact outlines are back as soon as it rests.

The data are updated by the GitHub Action `.github/workflows/missions.yml`, the observing schedules every day, everything weekly on Fridays: STScI posts each week's
JWST schedule a few days ahead, so the committed schedule reaches 7-10 days past the current moment. It is self-healing:
each mission fetches from its newest committed data on, so a missed or failed run is caught up by the next one; a
mission is built in a scratch folder and swapped in only when complete, so a failing mission keeps its old data, does
not stop the others, and nothing partial is committed. A failed run e-mails the owner (GitHub) and opens one issue, or
comments on it while it is open. By hand:

    eusurvey missions update                      # all missions, from their newest data on
    eusurvey missions update --only xmm,chandra   # some of them (also: transients; needs healpy)
    eusurvey missions schedules                   # only the observing schedules
    eusurvey missions update --full               # everything again (Hubble: about an hour, MAST is slow)

A click on a footprint opens a popup with the programs that observed there (the five newest) and a link to each
proposal: Hubble and JWST to the STScI program page, Chandra to the abstract at the Chandra Data Archive, XMM-Newton to
the observation in ESA's archive, and NuSTAR, which has no page per proposal, to the observation in the HEASARC
catalogue with PI, title and abstract. Hubble mosaics combined from several visits have no single program.

**Streams and Local Group dwarfs** (under Sources; `web/data/nearby/`, 90 kB; `eusurvey nearby` fetches both again):
"Streams" draws 141 stellar streams of the Milky Way from galstreams (Mateu 2023): their tracks, as bands of the typical
width. A stream chosen in the menu is the only one shown; one that is clicked, or chosen, is blue along its whole length. In the menus of the streams, dwarfs and GW events the arrow keys
show each entry on the sky at once; Enter keeps it, Esc goes back. The lock at the top right of "Sources", when closed, keeps the view
where it is when an entry is chosen in these menus (turning and zooming by hand work as always). The library has no outlines, its widths come from different papers and definitions (or by eye), and eight streams have none: these are lines.
"Local Group dwarfs" draws 125 dwarf galaxies from the Local Volume Database (Pace 2025) as half-light ellipses, so the
galaxies reach further out; dashed: not confirmed as a galaxy. Isolated dwarfs are included to 1.3 Mpc from the centre of the Local Group.
The menus below turn the globe to one of them; a click gives distance, size and links to the paper and to NED.

**GRB and GW** (under Sources; `web/data/transients/`, 6.4 MB, updated with the missions every Friday):
"GRB" marks the gamma-ray bursts with a position to 10 arcsec or better (Swift XRT or UVOT, from the HEASARC table
`swiftgrbba`; about 1,700 since 2004; coarse BAT and Fermi GBM positions are left out). "GW" draws the
significant, not retracted LIGO/Virgo/KAGRA events from the public GraceDB (about 300 since 2019, when it became public) and the
11 events of 2015 to 2017 (GWTC-1, sky maps from LIGO-P1800381); 2018 had no observing run. Drawn are the 90 % credible
region outlined, the 50 % region filled, from the catalogue sky map where there is one, else the latest alert's.
The tooltip gives time, most likely class, and the ranges of distance and redshift (mean plus and minus one standard
deviation); the popup adds the other classes, the detectors and the areas of the 90 % and 50 % regions. Where a footprint or a tile lies in a GW region, the tooltip shows that
and adds the event's name (what is small goes first). For one event chosen in the menu, the probability is drawn as shading (the
opacity follows the square root of the probability per area; 99 % of it is shown) with the 90 % region as a thin and the 50 % region as a thick line, and the tooltip, the line
under the map and the popup give the distance at the cursor. The maps are `gw/<event>.bin`, 3.4 MB for all, loaded one by one (format:
`heat_bytes` in `python/eusurvey/transients.py`). The menus below the sources: the last
12 months or all years (both to the date of the slider) or one year (all of it), and all events of that time or one of them. For one event the view shows its whole 90 % region and is at least 70 degrees wide; a region that reaches around the sky is centred on
its most likely part. "GW" starts with the latest event (to the date of the slider).
A click opens a popup with links to the official pages: for a GRB its GCN Circulars (NASA) and, if Swift has a target ID
for it, its page in the Swift XRT catalogue (UKSSDC, Leicester); for a GW region GraceDB and, if the event is in a
published catalogue (GWTC), its GWOSC page. Where regions overlap, the popup lists the five newest events.

**Euclid x GRB**: `euclid_grb.json` lists every GRB that lies inside a Euclid pointing of the survey plan
(`web/data/rsd.bin`; Euclid follows the plan to the second, so a pointing before now counts as observed) during the
burst or up to a year after it (earlier pointings are left out), with field, dither, survey, time offset and the tiles there. The log accumulates: entries stay
when a later plan drops them. When the page loads it reads the log in the background and notes the GRBs that Euclid
observed during the burst or within the window after it (default 30 days; the "Euclid x GRB within" box, shown when GRB is ticked) - a click
centres on the burst and flashes it; "Don't show these again" remembers those GRBs (browser storage).

**Roman** (`web/data/missions/roman/outlines.json`, 75 kB): the outer envelopes of the planned HLWAS wide,
medium and deep tiers, the High Latitude Time Domain Survey, the Galactic Plane Survey and the Galactic Bulge TDS, drawn
as vector outlines with a light fill, like the reference survey. `eusurvey roman` downloads the STScI simulated pointing
tables (roman_notebooks, footprint_visualization/aux_data, BSD 3-Clause; ~60 MB, cached in `data/raw/roman/`), keeps
the distinct pointings of each survey and tier (`data/roman/roman_pointings.fits`, 11 MB, not in git), paints each as
the outer rectangle of the Wide Field Instrument (0.80 x 0.42 degrees, Y axis at PA + 90) on a fine grid, bridges gaps
up to 0.25 degree (`--close`), fills the holes and keeps the outlines (one survey per core, a few seconds). Against the
STScI exposure maps the pointings agree to 86-99.6 % (the rest is mostly detector gaps). `eusurvey roman --fits` uses
older pointing lists in data/ instead. The tooltip names the nearest field; "Observations with" lists the observations that
overlap each survey.

**Galaxy clusters** (Sources): one checkbox; the menu below picks the catalogue: all, Abell (1-2712), ACO (2713-4076 and
the supplement S), or one of the SZ and X-ray catalogues. The redshift and M500 filters apply to them.

**Standard stars** (Sources; the menu picks the list, the magnitude filter applies to them): CALSPEC, Narayan et al. faint white dwarfs, and the Suzuki & Fukugita / Cooke
blackbody-like standards, merged into `skyextra.json` by `eusurvey stdstars` (needs astropy).

The mission structure is generic: a mission folder with a `manifest.json` and data files; CSST can be added the
same way when pointings are published.
