# eusurvey

An embeddable sky globe for the Euclid survey: survey tiles on the sky, target selection,
search and catalogue layers, and (planned) the Euclid reference survey, i.e. what Euclid observes when.

Status: early. The first milestone (0.1) extracts the sky map ("globe") of
[EuZoom](https://github.com/schirmermischa/euzoom) into a standalone, dependency-free JavaScript file.

## Layout

    web/src/          browser code (ES modules), built into one file
    web/dist/         eusurvey.js (single file, no dependencies) and a demo page
    python/eusurvey/  data pipeline: tiling, catalogues, reference survey -> compact data files
    data/             source tables
    tests/            pytest (pipeline) and Playwright (widget)
    docs/

## Embedding (planned API)

    <div data-eusurvey data-src="/eusurvey-data/" style="height:600px"></div>
    <script src="eusurvey.js"></script>

or from a script: `EuSurvey.create(element, {src, center, fov, layers})`.

A PyQt desktop version follows once the web tool is complete; it will read the same data files.

## License

MIT
