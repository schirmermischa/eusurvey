# eusurvey

An embeddable sky globe for the Euclid survey: survey tiles on the sky, target selection,
search and catalogue layers, and (planned) the Euclid reference survey, i.e. what Euclid observes when.

Status: early. The first milestone (0.1) extracts the sky map ("globe") of
[EuZoom](https://github.com/schirmermischa/euzoom) into a standalone, dependency-free JavaScript file.

## Layout

    web/eusurvey.js   the widget: one file, no dependencies, no build step
    web/index.html    demo page (serve web/ with any static server: python -m http.server -d web)
    web/data/         skymap.json (tiling, constellations, stars), skyextra.json (deep-sky objects, loaded on demand)
    python/eusurvey/  data pipeline: tiling, catalogues, reference survey -> compact data files
    data/             source tables
    tests/            pytest (pipeline) and Playwright (widget)
    docs/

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

A PyQt desktop version follows once the web tool is complete; it will read the same data files.

## License

MIT
