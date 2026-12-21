/*!
 * eusurvey 0.1.0 - an embeddable sky globe for the Euclid survey: survey tiles on the sky, search,
 * deep-sky layers, "observations with", lasso selection. Dependency-free, one file. MIT license.
 * Extracted from the sky map of EuZoom (https://github.com/schirmermischa/euzoom).
 *
 *   <div data-eusurvey data-skymap="data/skymap.json" style="height:640px"></div>
 *   <script src="eusurvey.js"></script>
 *
 *   or: var s = EuSurvey.create(element, { skymap, skyextra, center: [ra, dec], fov, tile, tiles, footprint, proxy, height });
 *       s.on('tileclick', function (e) { ... }); s.goTo(ra, dec, fov); s.search('M 51'); s.highlight({ tiles: [...] });
 */
(function (root) {
  'use strict';
  var D2R = Math.PI / 180, R2D = 180 / Math.PI;
  var CSS_ID = 'eusurvey-css';
  var VERSION = '0.1.0';
  var NED_LOOKUP_URL = 'https://ned.ipac.caltech.edu/srs/ObjectLookup';
  function el(tag, cls, parent, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (parent) parent.appendChild(e); return e; }
  function centroid(pts) {                     // mean direction of [[ra, dec], ...] (degrees) -> [ra, dec]
    var x = 0, y = 0, z = 0;
    pts.forEach(function (p) { var a = p[0] * D2R, d = p[1] * D2R, c = Math.cos(d); x += c * Math.cos(a); y += c * Math.sin(a); z += Math.sin(d); });
    return [((Math.atan2(y, x) * R2D) + 360) % 360, Math.atan2(z, Math.hypot(x, y)) * R2D];
  }

  /* ---------------------------------------------------------------- widget */
  function Survey(box, opts) {
    var o = {}; Object.keys(opts || {}).forEach(function (k) { if (opts[k] !== undefined && opts[k] !== '') o[k] = opts[k]; });
    this.opts = Object.assign({ height: null }, o);
    this.box = box; box.classList.add('eus'); if (this.opts.height) box.style.height = this.opts.height;
    if (!box.style.height && box.clientHeight < 100) box.style.height = '640px';
    this._svc = {}; this._ev = {};
    this._globeOpen();
  }
  var P = Survey.prototype;
  P._emit = function (name, detail) {
    (this._ev[name] || []).forEach(function (f) { try { f(detail); } catch (e) { setTimeout(function () { throw e; }); } });
    try { this.box.dispatchEvent(new CustomEvent('eusurvey:' + name, { detail: detail })); } catch (e) { /* old browser */ }
  };

  function angSep(r1, d1, r2, d2) { // haversine, degrees
    var a = Math.sin((d2 - d1) * D2R / 2), b = Math.sin((r2 - r1) * D2R / 2);
    return 2 * R2D * Math.asin(Math.sqrt(a * a + Math.cos(d1 * D2R) * Math.cos(d2 * D2R) * b * b));
  }
  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }
  function fmtRA(deg, dp) {
    var s = Math.round(deg / 15 * 3600 * Math.pow(10, dp)) / Math.pow(10, dp), h = Math.floor(s / 3600) % 24;
    s -= Math.floor(s / 3600) * 3600; var m = Math.floor(s / 60); s -= m * 60;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + (s < 10 ? '0' : '') + s.toFixed(dp);
  }
  function fmtDec(deg, dp) {
    var sign = deg < 0 ? '−' : '+', s = Math.round(Math.abs(deg) * 3600 * Math.pow(10, dp)) / Math.pow(10, dp);
    var d = Math.floor(s / 3600); s -= d * 3600; var m = Math.floor(s / 60); s -= m * 60;
    return sign + pad(d, 2) + ':' + pad(m, 2) + ':' + (s < 10 ? '0' : '') + s.toFixed(dp);
  }
  function fmtFov(deg) {
    var as = deg * 3600;
    return as < 120 ? as.toFixed(1) + '″' : as < 7200 ? (as / 60).toFixed(1) + '′' : deg.toFixed(2) + '°';
  }

  // the sky map lives in a panel that fills the host element (header, controls, canvas); same API as EuZoom's dialogs
  P._dialog = function (cls, title) {
    var self = this, d = el('div', 'eus-dlg eus-panel ' + cls, this.box), hd = el('div', 'eus-dh', d), api = {};
    api.root = d; api.title = el('span', 'eus-dt', hd, title);
    var x = el('button', 'eus-dx', hd, '\u2715'); x.type = 'button'; x.title = 'Close'; x.setAttribute('aria-label', 'Close'); x.style.display = 'none';
    api.body = el('div', 'eus-db', d);
    api.close = function () { };
    api.show = function () { d.style.display = 'flex'; };
    api.visible = function () { return d.style.display !== 'none'; };
    ['wheel', 'dblclick'].forEach(function (ev) { d.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    return api;
  };

  function tidy(t) {   // server error text: strip markup; services echo the whole query first, so keep the end where the reason is
    t = t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > 420 ? t.slice(0, 110) + ' \u2026 ' + t.slice(-300) : t;
  }
  // POST `body` to one of `urls` (direct) or to the same-origin proxy (`service=pservice`); remembers per catalog which works.
  P._request = function (name, urls, body, abort, pservice) {
    var self = this, c = this._svc[name] || (this._svc[name] = { mode: 'direct' }), proxy = this.opts.proxy;
    function post(url) {
      return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body, signal: abort && abort.signal })
        .then(function (r) { return r.text().then(function (t) { if (!r.ok) { var e = new Error('HTTP ' + r.status + (t ? ': ' + tidy(t) : '')); e.http = r.status; e.body = t; throw e; } return t; }); });
    }
    function viaProxy() {
      return post(proxy + (proxy.indexOf('?') < 0 ? '?' : '&') + 'service=' + pservice).catch(function (e) {
        if (e.name !== 'AbortError' && (!e.http || e.http === 404 || e.http === 405)) e.message = 'no catalog proxy at ' + proxy + ' (check the proxy option)';
        throw e;
      });
    }
    function direct(i) {
      return post(urls[i]).catch(function (e) {
        if (e.name === 'AbortError' || e.http === 400) throw e;
        if (i + 1 < urls.length) return direct(i + 1);
        throw e;
      });
    }
    return (c.mode === 'proxy' && proxy) ? viaProxy() : direct(0).catch(function (e) {
      if (e.name === 'AbortError' || e.http === 400 || !proxy) {
        if (!(e.http) && e.name !== 'AbortError') e.message = 'server unreachable (CORS or network); set the proxy option';
        throw e;
      }
      c.mode = 'proxy'; return viaProxy();
    });
  };


  P._nedLookup = function (name) {
    var body = 'json=' + encodeURIComponent(JSON.stringify({ name: { v: name }, aliases: { v: true } }));
    return this._request('ned', [NED_LOOKUP_URL], body, null, 'nedlookup').then(function (t) {
      var d; try { d = JSON.parse(t); } catch (e) { throw new Error('NED sent an unreadable answer'); }
      if (d.ResultCode !== 3) throw new Error("NED does not know the name '" + name + "'");
      return d;
    });
  };

  // ---- sky globe: constellations + DR1 tiling (orthographic, east to the left, north up)
  var SKYMAP_URL = (function () { try { var s = document.currentScript && document.currentScript.src; return s ? s.replace(/[^\/]*$/, '') + 'skymap.json' : 'skymap.json'; } catch (e) { return 'skymap.json'; } })();
  // data files: versions.json beside skymap.json (eusurvey stamp; the update jobs rewrite it) lists a hash of each file, which goes into the address (?v=...). So a changed
  // file is fetched anew and an unchanged one comes from the browser cache. versions.json itself is always asked for again, with a new address every 10 minutes,
  // also past caches between server and browser. A file without an entry (rsd.bin, depth.bin; a copy without versions.json) is revalidated with the server.
  var VERS = {}, VSTEP = 600000;
  function dataDir(self) { return (self.opts.skymap || SKYMAP_URL).replace(/[?#].*$/, '').replace(/[^\/]*$/, ''); }
  function versions(dir) {
    var t = Math.floor(Date.now() / VSTEP), V = VERS[dir]; if (V && V.t === t) return V.p;
    var last = V ? V.p : Promise.resolve({});
    VERS[dir] = V = { t: t }; return (V.p = fetch(dir + 'versions.json?t=' + t, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) { return j.files || {}; }).catch(function () { return last; }));
  }
  function dataUrl(self, url) {                                                             // -> promise of [address, has a version]
    var dir = dataDir(self), bare = url.replace(/[?#].*$/, ''); if (bare.slice(0, dir.length) !== dir) return Promise.resolve([url, url !== bare]);
    return versions(dir).then(function (F) { var v = F[bare.slice(dir.length)]; return v ? [bare + '?v=' + v, true] : [url, url !== bare]; });
  }
  function dfetch(self, url) {                                                             // counted in PEND until the body is read (an offline frame waits for it)
    var done = false; PEND++; function fin() { if (!done) { done = true; PEND--; pendWake(); } }
    return dataUrl(self, url).then(function (u) { return u[1] ? fetch(u[0]) : fetch(u[0], { cache: 'no-cache' }); }).then(function (r) {
      if (!r.ok) { fin(); return r; }
      ['json', 'arrayBuffer', 'text', 'blob'].forEach(function (k) { var f = r[k]; r[k] = function () { var q = f.apply(r, arguments); q.then(fin, fin); return q; }; });
      var bd = Object.getOwnPropertyDescriptor(Response.prototype, 'body'); if (bd && bd.get) Object.defineProperty(r, 'body', { get: function () { fin(); return bd.get.call(r); } });      // a stream: whoever reads it counts it
      setTimeout(fin, 30000); return r;
    }, function (e) { fin(); throw e; });
  }
  // tile numbers of a mosaic (info.json "tiles", read from the TIFF metadata by the tiler): several -> the sky map outlines each of them, no single "this tile"; one -> that tile
  P._mosaicIds = function () { var t = this.opts.tiles; return t && t.length ? t : null; };
  P._tileId = function () {
    var t = this._mosaicIds(); if (t) return t.length === 1 ? +t[0] : null;
    return this.opts.tile != null ? +this.opts.tile : null;
  };
  // the catalogue entries of the mosaic's tiles (all releases), looked up once: {ids: {id: 1}, found: [t, ...], missing: n} or null when this is not a mosaic or none of its tiles is in the sky map
  P._mosaic = function (g) {
    var ids = this._mosaicIds(); if (!ids || ids.length < 2 || !g.sky) return null;
    if (g.mos === undefined || g.mosFor !== ids) {
      var want = {}, found = [], got = {}; ids.forEach(function (i) { want[i] = 1; });
      Object.keys(g.sky.tiles).forEach(function (k) { g.sky.tiles[k].forEach(function (t) { if (want[t[0]] && !got[t[0]]) { got[t[0]] = 1; found.push(t); } }); });
      g.mosFor = ids; g.mos = found.length ? { ids: got, found: found, missing: ids.length - found.length } : null;
    }
    return g.mos;
  };
  P._globeDlg = function () {
    if (this._gd) return this._gd;
    var self = this, g = this._dialog('eus-globe', 'Space survey viewer', 460, 660, 70, 40);
    g.cv = el('canvas', 'eus-gcv', g.body); g.info = el('div', 'eus-ginfo', g.body); g.ctx = g.cv.getContext('2d');
    g.st = { lam: 0, phi: 0, R: 100 }; g.rq = 0;
    g.par = el('div', 'eus-gpar', g.root); g.off = {};            // one checkbox per parent, filled when the data are loaded
    g.leg = el('div', 'eus-gleg', g.root);
    el('i', 'eus-gsw eus-go', el('span', '', g.leg), ''); g.leg.lastChild.appendChild(document.createTextNode(' this tile'));
    // layers: constellations, grid, stars, and the deep-sky groups (each can be switched on and off)
    g.layers = { con: true, grid: true, stars: true, mc: true, ecl: true, ebv: false, gaia: false, sphir: false, gal: false, gc: false, pn: false, cl: false, nb: false, hcg: false, arp: false, std: false, sz: false, rm: false };
    g.togLb = {};
    g.maps = el('div', 'eus-gpar eus-gov', g.root); g.root.insertBefore(g.maps, g.leg); el('b', 'eus-gmh', g.maps, 'Overlays');
    g.src = el('div', 'eus-gpar eus-gsrc', g.root); g.root.insertBefore(g.src, g.leg); el('b', 'eus-gmh', g.src, 'Sources'); this._lockUI(g);
    g.tog = el('div', 'eus-gtog', g.src); g.sub = el('div', 'eus-gsub', g.src);              // the sources; below them the menus of those that are ticked
    function mkToggle(parent, L) {
      var lb = el('label', 'eus-gp', parent), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.checked = g.layers[L[0]]; cb.dataset.layer = L[0];
      cb.style.setProperty('--c', L[2]); el('span', '', lb, L[1]); g.togLb[L[0]] = lb;
      cb.addEventListener('change', function () { g.layers[L[0]] = cb.checked; if (L[0] === 'cl') g.layers.sz = g.layers.rm = cb.checked; if (L[0] === 'stars') g.layers.con = cb.checked;      // the constellations go with the stars
        self._srcSub(g);
        if (cb.checked && MAPS.indexOf(L[0]) >= 0) MAPS.forEach(function (k) { if (k !== L[0] && g.layers[k]) { g.layers[k] = false; g.togLb[k].querySelector('input').checked = false; } });      // one map at a time
        if (BG[L[0]]) { if (cb.checked) self._bgLoad(g, L[0]); self._globeDraw(); return; }
        if (cb.checked && g.sky && ['grid', 'stars', 'mc', 'ecl'].indexOf(L[0]) < 0) self._globeExtra(g); if (L[0] === 'cl' && cb.checked && g.sky) self._rmLoad(g); self._globeDraw();
        if (L[0] === 'ebv' && cb.checked && g.sky) self._globeExtra(g).then(function () { if (!g.ebvHave) self._globeNoEbv(g); });      // data come with skyextra.json
      });
    }
    [['grid', 'Grid', '#8fa3b8'], ['stars', 'Stars', '#e6e6dc'], ['ecl', 'L2 Zodi', '#80a5e6'],
     ['gaia', 'Gaia', '#d9c9a3'], ['sphir', 'SPHEREx IR', '#e8703a'], ['ebv', 'E(B-V)', '#e0783a']].forEach(function (L) { mkToggle(g.maps, L); if (MAPS.indexOf(L[0]) >= 0) g.togLb[L[0]].querySelector('input').classList.add('eus-rb'); });       // then the maps: one or none of them (round boxes)
    g.togLb.stars.title = 'Bright stars and the constellations';
    [['gal', 'Galaxies', '#d08fd0'], ['gc', 'Globular clusters', '#3d8bff'], ['pn', 'Planetary nebulae', '#5fd0b0'], ['nb', 'Galactic nebulae', '#ffb347'], ['hcg', 'Hickson groups', '#ff8fb8'], ['arp', 'Arp galaxies', '#7bd88f'],
     ['cl', 'Galaxy clusters', '#ff4040'], ['std', 'Standard stars', '#e6e9ff']].forEach(function (L) { mkToggle(g.tog, L); });
    g.togLb.cl.title = 'Optical (Abell, ACO: diamonds; redMaPPer, SDSS: orange triangles), SZ and X-ray clusters (circles); in wide views only the most massive, and the richest redMaPPer clusters (all of them below 6\u00b0). ' +
      'A redMaPPer cluster that is also an SZ, X-ray or Abell cluster is drawn as that one, whose names include its redMaPPer name';
    // menus of the ticked sources: cluster catalogue, standard-star list (GRB and GW add theirs in _trUI)
    function srcMenu(name, aria) { var w = el('label', 'eus-gsr1', g.sub); el('span', '', w, name); var m = el('select', 'eus-gsel2', w); m.setAttribute('aria-label', aria); w.style.display = 'none'; m.addEventListener('change', function () { self._srcPick(g); }); return m; }
    g.clSel = srcMenu('Clusters', 'Cluster catalogue'); g.clSel.dataset.view = 'cluster-catalogue'; this._clMenu(g);
    g.stdSel = srcMenu('Standard stars', 'Standard-star list'); g.stdSel.dataset.view = 'standard-stars';
    STD_LISTS.forEach(function (c) { var o = el('option', '', g.stdSel, c[1]); o.value = c[0]; if (c[2]) o.title = c[2]; });
    g.togLb.ecl.title = 'Zodiacal background at Sun-Earth Lagrange Point 2'; g.togLb.ebv.title = 'Reddening by dust in the Milky Way, from the Planck thermal dust model of 2013. ' + EBV_CREDIT.credit + ', ' + EBV_CREDIT.lic[0];
    g.togLb.gaia.title = 'Gaia DR4 all-sky image as the background, in place of the shaded Milky Way and Magellanic Clouds. ' + BG.gaia.credit + ', ' + BG.gaia.lic[0];
    g.togLb.sphir.title = 'SPHEREx infrared all-sky image as the background: stars blue, green and white, hot hydrogen gas blue, dust (PAH emission near 3.4 \u00b5m) red; May to December 2025. ' + BG.sphir.credit + ', ' + BG.sphir.lic[0];
    MAPS.forEach(function (k) { g.togLb[k].title += (/\.$/.test(g.togLb[k].title) ? '' : '.') + ' One map at a time; click again to switch it off'; });
    g.rd = el('div', 'eus-grd', g.root); g.root.insertBefore(g.rd, g.leg.nextSibling); g.rd1 = el('div', '', g.rd); g.rd2 = el('div', '', g.rd); g.ptr = null;                                            // cursor readout (bottom)
    g.cv.addEventListener('pointermove', function (e) { var r = g.cv.getBoundingClientRect(); g.ptr = [e.clientX - r.left, e.clientY - r.top]; self._globeReadout(g); });
    g.cv.addEventListener('pointerleave', function () { g.ptr = null; self._globeReadout(g); });
    // search: object name or coordinates -> the globe moves there; the deep tile (else the wide tile) that covers it turns cyan
    g.sr = el('form', 'eus-gsr', g.root); g.root.insertBefore(g.sr, g.body); g.sr.setAttribute('role', 'search'); el('b', 'eus-gmh', g.sr, 'Find');
    var qw = el('span', 'eus-gqw', g.sr); g.q = el('input', 'eus-gq', qw); g.q.type = 'text'; g.q.placeholder = 'Tile number, M 51, NGC 1300, Abell 2744, Fornax, 202.47 47.19, 13:29:52.7 +47:11:43'; g.q.setAttribute('aria-label', 'Find an object or position');
    g.q.autocomplete = 'off'; g.q.spellcheck = false; g.qb = el('button', 'eus-gqb', g.sr, 'Go'); g.qb.type = 'submit';
    var qx = el('button', 'eus-gqx', qw, '\u2715'); qx.type = 'button'; qx.title = 'Clear'; qx.setAttribute('aria-label', 'Clear the search field'); qx.style.visibility = 'hidden';
    g.q.addEventListener('input', function () { qx.style.visibility = g.q.value ? '' : 'hidden'; });
    qx.addEventListener('click', function () { g.q.value = ''; qx.style.visibility = 'hidden'; g.q.focus(); });
    g.qx = qx;
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { g.q.addEventListener(ev, function (e) { e.stopPropagation(); }); });   // typing must not drive the viewer
    g.sr.addEventListener('submit', function (e) { e.preventDefault(); qx.style.visibility = g.q.value ? '' : 'hidden'; self._globeSearch(g, g.q.value); });
    // filters, below the menu of their source and shown with it: redshift and M500 of the galaxy clusters, magnitude of the standard stars; the drawn objects and the tile list follow them
    g.flt = null;
    function fltRow(after, title) { var w = el('div', 'eus-gfr'); g.sub.insertBefore(w, after.parentNode.nextSibling); el('span', 'eus-gfn', w, 'Filter'); w.title = title; return w; }
    function fltPair(row, label, aria, unit) {
      var w = el('span', 'eus-gfp', row), out = []; el('span', '', w, label);
      [['min', '\u2265'], ['max', '\u2264']].forEach(function (x, i) {
        if (i) el('span', '', w, '\u2013'); var b = el('input', 'eus-gfi', w); out.push(b);
        b.type = 'text'; b.placeholder = x[0]; b.setAttribute('aria-label', aria + ' ' + x[1]); b.autocomplete = 'off'; b.inputMode = 'decimal';
        ['keydown', 'keyup', 'keypress'].forEach(function (ev) { b.addEventListener(ev, function (e) { e.stopPropagation(); }); });
      });
      if (unit) el('span', 'eus-gfu', w, unit); return out;
    }
    g.fcl = fltRow(g.clSel, 'Clusters without a known redshift, mass or richness are left out when that filter is set (Abell, ACO and redMaPPer have no masses, only redMaPPer has a richness \u03bb); redMaPPer z: spectroscopic where known, else z\u03bb');
    var fz = fltPair(g.fcl, 'z', 'z'), fm = fltPair(g.fcl, 'M500', 'M500', '\u00d710\u00b9\u2074 M\u2609'), fl = fltPair(g.fcl, '\u03bb', 'Richness lambda', 'redMaPPer');
    g.clCnt = el('div', 'eus-gcln'); g.fcl.parentNode.insertBefore(g.clCnt, g.fcl.nextSibling); g.clCnt.style.display = 'none';
    g.fst = fltRow(g.stdSel, 'Magnitude as given in the star list'); var fs = fltPair(g.fst, 'mag', 'Magnitude'), fAll = fz.concat(fm, fs, fl);
    var fclr = [fz.concat(fm, fl), fs].map(function (set) {                                        // a clear button per source, shown when one of its boxes is filled
      var b = el('button', 'eus-gdesel', set[0].parentNode, 'Clear'); b.type = 'button'; b.title = 'Clear this filter';
      b.addEventListener('click', function () { set.forEach(function (i) { i.value = ''; }); readFlt(); }); b._set = set; b.style.visibility = 'hidden'; return b;
    });
    var fT = 0;
    function readFlt() {
      var n = fAll.map(function (i) { var t = i.value.trim().replace(',', '.').replace('\u2212', '-'), v = t === '' ? NaN : +t; i.classList.toggle('eus-gbad', t !== '' && !isFinite(v)); return isFinite(v) ? v : null; });
      g.flt = n.every(function (v) { return v === null; }) ? null : { zmin: n[0], zmax: n[1], mmin: n[2], mmax: n[3], smin: n[4], smax: n[5], lmin: n[6], lmax: n[7] };
      fclr.forEach(function (b) { b.style.visibility = b._set.some(function (i) { return i.value; }) ? '' : 'hidden'; }); self._srcPick(g);
    }
    fAll.forEach(function (i) { i.addEventListener('input', function () { clearTimeout(fT); fT = setTimeout(readFlt, 250); }); });
    this._srcSub(g);
    // observations of the ticked telescopes that contain a class of objects (planetary nebula, Abell cluster, globular cluster, ...): listed, outlined on the globe, copyable
    g.tw = el('div', 'eus-gtw', g.root); g.root.insertBefore(g.tw, g.body);
    el('b', 'eus-gmh', g.tw, 'Observations with:').title = 'Observations of every telescope that is ticked above, as they are shown on the sky at the date';
    g.twSel = el('select', 'eus-gtws', g.tw); g.twSel.setAttribute('aria-label', 'Class of objects');
    var grps = ['Sources', 'Roman surveys', 'Euclid tiles only'].map(function (n) { var G = el('optgroup', '', g.twSel); G.label = n; return G; });
    TW_CLASSES.forEach(function (c) { if (c[0] === 'cl' || c[0] === 'sz') return; var o = el('option', '', grps[/^r-/.test(c[0]) ? 1 : TW_EUCLID[c[0]] ? 2 : 0], c[1]); o.value = c[0]; });
    g.twExp = el('span', 'eus-gtwe', g.tw); g.twExp.style.display = 'none';                // exposure depth: at least N exposures over at least A % of the tile
    el('span', '', g.twExp, '\u2265'); g.twN = el('input', 'eus-gfi', g.twExp); el('span', '', g.twExp, 'exposures on \u2265'); g.twA = el('input', 'eus-gfi', g.twExp); el('span', '', g.twExp, '% of the tile');
    g.twN.type = g.twA.type = 'number'; g.twN.min = 1; g.twN.max = 16; g.twN.value = 4; g.twA.min = 0; g.twA.max = 100; g.twA.value = 50;
    g.twN.setAttribute('aria-label', 'Minimum number of exposures'); g.twA.setAttribute('aria-label', 'Minimum fraction of the tile area, percent');
    [g.twN, g.twA].forEach(function (x) { ['keydown', 'keyup', 'keypress'].forEach(function (ev) { x.addEventListener(ev, function (e) { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Enter') self._globeTilesList(g, 'exp'); }); }); });
    g.twGo = el('button', 'eus-gqb', g.tw, 'List'); g.twGo.type = 'button';
    g.twMsg = el('span', 'eus-gtwm', g.tw);
    g.twCopy = el('button', 'eus-gqb', g.tw, 'Copy'); g.twCsv = el('button', 'eus-gqb', g.tw, 'CSV'); g.twClr = el('button', 'eus-gqb', g.tw, '\u2715');
    [g.twCopy, g.twCsv, g.twClr].forEach(function (b) { b.type = 'button'; b.style.display = 'none'; });
    g.twCopy.title = 'Copy the list, one line per object, tab-separated'; g.twCsv.title = 'Download the list as CSV'; g.twClr.title = 'Clear the list and the outlines';
    g.twBox = el('div', 'eus-twb', g.root); g.twList = el('div', 'eus-gtl', g.twBox); g.twList.style.display = 'none';
    g.twGo.addEventListener('click', function () {
      var p = self._globeTilesList(g, g.twSel.value); if (p) p.then(function () { if (g.side || !g.ctl) return; g.ctl.scrollTop += g.tw.getBoundingClientRect().top - g.ctl.getBoundingClientRect().top; });      // the list is below: into view
    });
    g.twSel.addEventListener('change', function () { g.twExp.style.display = g.twSel.value === 'exp' ? '' : 'none'; if (g.twRes) self._globeTilesList(g, g.twSel.value); });
    g.twClr.addEventListener('click', function () { self._globeTilesClear(g); });
    g.twCopy.addEventListener('click', function () {
      var t = self._globeTilesCsv(g, '\t'); try { (g.win || root).navigator.clipboard.writeText(t).then(function () { g.twMsg.textContent = 'Copied ' + g.twRes.length + ' observations.'; }, function () { g.twMsg.textContent = 'Copy failed (use CSV).'; }); } catch (e) { g.twMsg.textContent = 'Copy failed (use CSV).'; }
    });
    g.twCsv.addEventListener('click', function () {
      var d = (g.win || root).document, a = d.createElement('a'), u = URL.createObjectURL(new Blob([self._globeTilesCsv(g, ',')], { type: 'text/csv' }));
      a.href = u; a.download = 'observations_with_' + g.twRes.cls + '.csv'; d.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 2000);
    });
    g.selTxt = el('span', 'eus-gsel', g.leg);
    var coarse = !!(root.matchMedia && root.matchMedia('(pointer: coarse)').matches);
    g.hint = el('span', 'eus-ghint', g.leg, coarse ? 'pinch: zoom · double-tap: reset viewpoint' : 'dbl-click: reset viewpoint · right-drag: ruler · right-click: copy coords · middle-drag: lasso'); g._hint0 = g.hint.textContent;
    g.cont = el('span', 'eus-gcont', g.leg); contact(g.cont, g.root);
    this._secUI(g);
    this._viewUI(g);
    this._rsdUI(g);
    this._misUI(g);
    this._nbUI(g); this._trUI(g); this._mvUI(g);
    var close0 = g.close;
    g.close = function () { (g.win || root).cancelAnimationFrame(g._raf); if (g.win) self._globeDock(g); close0(); };
    // pop-out: the sky map can live in a separate browser window (move it to another screen); the button docks it back
    var hd = g.root.firstChild, xb = hd.querySelector('.eus-dx'), bx = el('span', 'eus-dbtns', hd);       // pop-out and close side by side, right
    [['+', 'Zoom in', 1.4], ['\u2212', 'Zoom out', 1 / 1.4]].forEach(function (z) {
      var zb = el('button', 'eus-dx eus-dzoom', bx, z[0]); zb.type = 'button'; zb.title = z[1]; zb.setAttribute('aria-label', z[1]); zb.addEventListener('click', function () { g._zoomBy(z[2]); });
    });
    g.popBtn = el('button', 'eus-dx eus-dpop', bx, '\u2197'); g.popBtn.type = 'button'; g.popBtn.title = 'Open in a separate window';
    var pb = g.prBtn = el('button', 'eus-dx eus-dprint', bx); pb.type = 'button'; pb.title = 'PDF of the view: overlays as vectors, maps as images'; pb.setAttribute('aria-label', 'Save the view as PDF');
    pb.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 6V1.8h8V6"/><rect x="1.5" y="6" width="13" height="6" rx="1.2"/><path d="M4 10h8v4.2H4z" fill="#0e141b"/></svg>';
    var pm = g.prMenu = el('div', 'eus-prm', g.root); pm.style.display = 'none';
    [[false, 'PDF, screen colours'], [true, 'PDF, print colours (white background)']].forEach(function (o) {
      var b = el('button', 'eus-prmi', pm, o[1]); b.type = 'button'; b.addEventListener('click', function () { pm.style.display = 'none'; self._pdf(o[0]); });
    });
    pb.addEventListener('click', function (e) { e.stopPropagation(); var r = pb.getBoundingClientRect(), r0 = g.root.getBoundingClientRect(); pm.style.top = (r.bottom - r0.top + 2) + 'px'; pm.style.right = Math.max(4, r0.right - r.right) + 'px'; pm.style.display = pm.style.display === 'none' ? '' : 'none'; });
    g.root.addEventListener('pointerdown', function (e) { if (pm.style.display !== 'none' && !pm.contains(e.target) && e.target !== pb && !pb.contains(e.target)) pm.style.display = 'none'; });
    // About: code licence and data credits (ABOUT), a panel under the header like the PDF menu; inside the page, so it works in frames, embedded and popped out
    var ab = el('button', 'eus-dx eus-dabout', bx, 'About'); ab.type = 'button'; ab.title = 'About: licence, data credits and acknowledgements'; ab.setAttribute('aria-expanded', 'false');
    var ap = g.about = el('div', 'eus-about', g.root); ap.style.display = 'none'; ap.setAttribute('role', 'dialog'); ap.setAttribute('aria-label', 'About');
    var aph = el('div', 'eus-abh', ap); el('b', '', aph, 'About'); var apx = el('button', 'eus-dx', aph, '\u2715'); apx.type = 'button'; apx.title = 'Close'; apx.setAttribute('aria-label', 'Close');
    function aLink(p, t, u) { var a = el('a', '', p, t); a.href = u; a.target = '_blank'; a.rel = 'noopener'; return a; }
    function aParts(p, parts) { parts.forEach(function (x) { if (typeof x === 'string') p.appendChild(document.createTextNode(x)); else aLink(p, x[0], x[1]); }); }
    var ab0 = el('p', '', ap); aParts(ab0, ['Space survey viewer (eusurvey ' + VERSION + '), ', ['MIT licence', REPO + '/blob/main/LICENSE'], '. Source: ', ['github.com/schirmermischa/eusurvey', REPO], '.']);
    el('div', 'eus-abs', ap, 'Data credits');
    var adl = el('dl', 'eus-abl', ap); ABOUT.forEach(function (r) { el('dt', '', adl, r[0]); aParts(el('dd', '', adl), r[1]); });
    el('div', 'eus-abs', ap, 'Acknowledgements'); el('p', '', ap, ABOUT_ACK);
    aParts(el('p', 'eus-abf', ap), ['Data files keep their own licences. Details, references and changes: ', ['CREDITS.md', REPO + '/blob/main/web/data/CREDITS.md'], '.']);
    function aboutShow(on) { ap.style.display = on ? '' : 'none'; ab.setAttribute('aria-expanded', on ? 'true' : 'false'); if (on) { pm.style.display = 'none'; ap.scrollTop = 0; } }
    ab.addEventListener('click', function (e) { e.stopPropagation(); aboutShow(ap.style.display === 'none'); });
    apx.addEventListener('click', function () { aboutShow(false); ab.focus(); });
    g.root.addEventListener('pointerdown', function (e) { if (ap.style.display !== 'none' && !ap.contains(e.target) && e.target !== ab) aboutShow(false); });
    ap.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Escape') { aboutShow(false); ab.focus(); } });
    ['wheel', 'dblclick'].forEach(function (ev) { ap.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    bx.appendChild(xb);
    if (coarse) g.popBtn.style.display = 'none';
    g.popBtn.addEventListener('click', function () { if (g.win) self._globeDock(g); else self._globePop(g); });
    root.addEventListener('pagehide', function () { if (g.win) try { g.win.close(); } catch (e) {} });
    var ro = root.ResizeObserver ? new root.ResizeObserver(function () { self._globeDraw(); }) : null; if (ro) ro.observe(g.body);
    // interaction
    var drag = null, moved = 0, ptrs = new Map(), pinch = null, tapT = 0, tapP = null;
    function gsize() { return self._globeSize(g); }
    function zs() { return g.mode === 'twin' && g.link === false && g.focusBack && g.st2 ? g.st2 : g.st; }        // unlinked twins: the globe under the pointer zooms
    function setR(R) { var q = zs(), sz = gsize(), f = self._globeFitR(g), R0 = q.R; q.R = Math.max(f * 0.62, Math.min(sz / (2 * Math.sin(0.25 * D2R)), R)); if (q.hy) q.hy *= q.R / R0; soon(); }
    function soon() { if (!g._soon) g._soon = (g.win || root).requestAnimationFrame(function () { g._soon = 0; self._globeDraw(); }); }       // dragging and zooming: at most one drawing per screen refresh
    g._zoomBy = function (k) { (g.win || root).cancelAnimationFrame(g._raf); setR(zs().R * k); };
    function twoDist() { var a = Array.from(ptrs.values()); return Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]); }
    g.cv.addEventListener('pointerdown', function (e) {
      if (e.button === 1) { self._lassoDown(g, e); return; }          // middle button: lasso, never a rotation
      if (e.button === 2) { var q2 = self._lassoXY(g, e); g.ruD = { x: q2[0], y: q2[1], moved: false }; g.ruMoved = false; try { g.cv.setPointerCapture(e.pointerId); } catch (x) { /* inactive pointer */ } return; }      // right button: ruler
      (g.win || root).cancelAnimationFrame(g._raf); try { g.cv.setPointerCapture(e.pointerId); } catch (x) { /* inactive pointer */ } ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (ptrs.size === 1) { drag = [e.clientX, e.clientY]; moved = 0; g.cv.classList.add('eus-gdrag'); var rr = g.cv.getBoundingClientRect(); g.dragBack = g.focusBack = g.mode === 'twin' && e.clientX - rr.left >= rr.width / 2; }
      else if (ptrs.size === 2) { drag = null; moved += 10; g.tip.style.display = 'none'; pinch = { d: Math.max(1, twoDist()), R: zs().R }; }   // second finger: pinch instead of rotate
    });
    g.cred = el('div', 'eus-gcred', g.body); g.cred.style.display = 'none';
    g.tip = el('div', 'eus-gtip', g.body); g.tip.style.display = 'none'; g.pp = el('div', 'eus-gpop', g.body);
    g.cv.addEventListener('pointerleave', function () { g.tip.style.display = 'none'; });
    g.cv.addEventListener('pointermove', function (e) {
      if (g.ruD) { if (e.buttons & 2) { self._rulerMove(g, e); return; } g.ruD = null; }
      if (g.ls && (g.ls.down || (g.ls.mode === 'poly' && !g.ls.done))) { self._lassoMove(g, e); if (g.ls.down) return; }
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (!ptrs.size || ptrs.size === 1 && !drag) { var rf = g.cv.getBoundingClientRect(); g.focusBack = g.mode === 'twin' && e.clientX - rf.left >= rf.width / 2; }
      if (pinch && ptrs.size === 2) { setR(pinch.R * twoDist() / pinch.d); return; }
      if (!drag) { if (!ptrs.size) self._globeHover(g, e); return; }
      g.tip.style.display = 'none'; var s = g.st, dx = e.clientX - drag[0], dy = e.clientY - drag[1]; drag = [e.clientX, e.clientY]; moved += Math.abs(dx) + Math.abs(dy);
      if (g.mode === 'hammer') { s.lam = (s.lam + dx / (s.R * SQ2 * Math.max(0.2, Math.cos(s.phi)))) % (2 * Math.PI); s.phi = Math.max(-1.5708, Math.min(1.5708, s.phi + dy / (s.R * SQ2))); s.hy = 0; g.preset = ''; if (g.presetSel) g.presetSel.value = ''; }   // all-sky: turn in longitude and latitude
      else {
        var q = s; if (g.dragBack) { q = g.st2 = g.st2 || { lam: (s.lam + Math.PI) % (2 * Math.PI), phi: -s.phi, R: s.R }; if (g.link !== false) { q.lam = (s.lam + Math.PI) % (2 * Math.PI); q.phi = -s.phi; } }
        var qR = q.R || s.R; q.lam = (q.lam + dx / (qR * Math.max(0.05, Math.cos(q.phi)))) % (2 * Math.PI); if (q.lam < 0) q.lam += 2 * Math.PI; q.phi = Math.max(-1.5708, Math.min(1.5708, q.phi + dy / qR));
        if (g.dragBack && g.link !== false) { s.lam = (q.lam + Math.PI) % (2 * Math.PI); s.phi = -q.phi; }            // linked: the left globe shows the far side of the right one
      }
      if (g.presetSel && g.presetSel.value) g.presetSel.value = '';
      if (s.lam < 0) s.lam += 2 * Math.PI; soon();
    });
    function up(e) {
      if (e.button === 1) return; if (e.button === 2 || g.ruD) { g.ruMoved = !!(g.ruD && g.ruD.moved); g.ruD = null; return; }
      var wasDrag = !!drag, click = wasDrag && ptrs.size === 1 && moved < 4 && e.type === 'pointerup'; ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (ptrs.size === 1) { drag = Array.from(ptrs.values())[0]; moved += 10; }      // one finger left after a pinch: keep rotating from where it is, never a click
      else { drag = null; g.cv.classList.remove('eus-gdrag'); }
      if (click && e.pointerType === 'touch') {                    // double-tap = reset (iOS sends no dblclick for a canvas)
        var now = Date.now(), near = tapP && Math.hypot(e.clientX - tapP[0], e.clientY - tapP[1]) < 30;
        if (now - tapT < 350 && near) { tapT = 0; g._dtap = now; self._globeGoTo(g, true); } else { tapT = now; tapP = [e.clientX, e.clientY]; }
      }
      if (click && e.button === 0 && (g.ru || g.ls && g.ls.done)) { if (g.ls && g.ls.done) { g.ls = null; g.selTxt.textContent = ''; } g.ru = null; self._globeDraw(); }   // a left click clears the lasso and the ruler (and does nothing else)
      else if (click && e.button === 0) {                         // click: a star / deep-sky object (popup + status line with SIMBAD/NED links), the selected target (stays, popup), else a catalogue tile (cyan); elsewhere: clear
        var h = self._globeHit(g, e), tr = null, mis = null, nb = null;
        if (!h || h.t) {                                                                       // as in the tooltip: before the tile
          var rc = g.cv.getBoundingClientRect(), cx = e.clientX - rc.left, cy = e.clientY - rc.top, cp = self._globeUnproj(g, cx, cy);
          tr = self._trAt(g, cx, cy); mis = cp && self._misAt(g, cp[0], cp[1], 6 / g.P.R);        // small footprints are dots: the nearest within 6 px
          nb = cp && self._nbAt(g, cp[0], cp[1]); if (nb && !nb.length) nb = null;
        }
        if (tr && tr.grb) {
          g.selTxt.textContent = ''; g.sel = null; g.selObj = { name: tr.grb.name, kind: 'gamma-ray burst', grp: 'grb', ra: tr.grb.ra, dec: tr.grb.dec }; g.selObj.live = function () { return g.trOn.grb && tr.grb.t <= self._misDate(g); };
          g.selTxt.appendChild(document.createTextNode('Selected: ' + self._trGrbText(g, tr.grb) + ' \u00b7 ' + posTxt(tr.grb.ra, tr.grb.dec) + ' \u00b7 '));
          objLinks(g, g.selTxt, g.selObj); self._globeObjPopup(g);
        } else if (h && h.obj) {
          g.selTxt.textContent = ''; g.sel = null; g.selObj = h.obj; h.obj.ned = hasNed(h.obj.grp); if (!h.obj.live) self._objLive(g, h.obj);
          g.selTxt.appendChild(document.createTextNode('Selected: ' + self._globeObjText(h.obj) + ' \u00b7 ' + posTxt(h.obj.ra, h.obj.dec) + ' \u00b7 '));
          objLinks(g, g.selTxt, h.obj); self._globeObjPopup(g);
        } else if (symAt(e) === g.selObj && g.selObj) {      // the symbol of the target that was searched for: it stays, and offers its links
          self._globeObjPopup(g);
        } else {
          g.selTxt.textContent = ''; g.selObj = null; g.sel = h && h.t ? { t: h.t, k: h.k, click: true } : null;
          g.selTxt.textContent = g.sel ? 'Selected: tile ' + g.sel.t[0] + ' \u00b7 ' + g.sel.k : '';
          if (tr || mis || nb) { g.selObj = { kind: 'area', nb: nb || [], mis: mis || [], gws: tr ? tr.gws : [], ra: cp[0], dec: cp[1] }; self._areaLive(g, g.selObj); self._globeObjPopup(g); }      // the tile is selected, the popup lists the observations and GW events here
          self._emit('tileclick', g.sel ? { tile: g.sel.t[0], survey: g.sel.k, ra: g.sel.t[1], dec: g.sel.t[2] } : { tile: null });
        }
        self._globeDraw();
      }
    }
    // the star / deep-sky symbol under the pointer, or the selected target's marker (which is not in the catalogue lists when it was searched by position or name)
    function symAt(e) {
      var r = g.cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, ob = self._globeObj(g, x, y);
      if (ob) return ob;
      return g.selObj && g.selPos && g.selPos[2] && Math.hypot(x - g.selPos[0], y - g.selPos[1]) < 12 ? g.selObj : null;
    }
    // right-click: copy the decimal coordinates (RA, Dec) of the symbol under the pointer, else of the position. On mouseup, not in contextmenu: Firefox only allows clipboard writes inside click/mouseup/key handlers.
    g.cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });      // no browser menu: on Linux and macOS it would open at the press and stop the ruler
    g.cv.addEventListener('mouseup', function (e) {
      if (e.button !== 2 || g.ruMoved) return; var o = symAt(e), p = o ? [o.ra, o.dec] : (function (q) { return self._globeUnproj(g, q[0], q[1]); })(self._lassoXY(g, e)); if (!p) return; var txt = posTxt(p[0], p[1]);      // beside the sky: nothing
      clip(g.win, txt, function (ok) {
        g.hint.textContent = ok ? 'Copied ' + txt : 'Copy failed: select the coordinates in the status line';
        clearTimeout(g._hT); g._hT = setTimeout(function () { g.hint.textContent = g._hint0; }, 2200);
      });
    });
    g.cv.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); });   // no autoscroll / primary-selection paste
    g.cv.addEventListener('auxclick', function (e) { if (e.button === 1) e.preventDefault(); });
    g.cv.addEventListener('mouseup', function (e) { if (e.button === 1) self._lassoUp(g, e); });     // mouseup, not pointerup: Firefox allows the clipboard write here
    g.cv.addEventListener('pointerup', up); g.cv.addEventListener('pointercancel', up);
    g.cv.addEventListener('wheel', function (e) {
      e.preventDefault(); (g.win || root).cancelAnimationFrame(g._raf); var rw = g.cv.getBoundingClientRect(); g.focusBack = e.clientX - rw.left >= rw.width / 2; setR(zs().R * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    g.cv.addEventListener('dblclick', function () { if (Date.now() - (g._dtap || 0) > 600) self._globeGoTo(g, true); });   // not twice for a touch double-tap
    this._globeLayout(g);
    return (this._gd = g);
  };
  // Sky shading, sampled per screen pixel (3 px blocks) and composed bottom to top:
  //  ecliptic band   zodiacal light at the solar elongation Euclid observes at (~90 deg). The excess over the pole follows 1 / (1 + (beta / 22 deg)^2) in ecliptic latitude;
  //                  for visibility the drawn opacity is that profile to the power ECL_P = 1.5 (brighter centre, fainter wings: half opacity at ~17 deg instead of 22 deg), peak 0.19, bluish
  //                  (a fit to Leinert et al. 1998, A&AS 127, 1, Table 17, row 90 deg: 0.96, 0.83, 0.67, 0.53, 0.44, 0.36, 0.22, 0.13, 0.10 at beta = 5, 10, 15, 20, 25, 30, 45, 60, 75 deg)
  //  Milky Way       the galactic brightness raster of scripts/make_tiling.py
  //  Magellanic Clouds   LMC disc + bar, SMC: elliptical Gaussians
  var ECL_ALPHA = 0.19, ECL_B0 = 22, ECL_P = 1.5, CE = 0.9174820621, SE = 0.3977771559;
  var CLOUDS = [   // ra, dec, [sigma_major, sigma_minor (deg), position angle (deg, N through E), peak alpha] ...
    { ra: 80.894, dec: -69.756, c: [[2.9, 2.4, 170, 0.34], [1.5, 0.55, 120, 0.30]] },          // LMC: disc (extent ~ 10.8 x 9.2 deg) and bar
    { ra: 13.187, dec: -72.829, c: [[1.2, 0.7, 45, 0.42]] }                                    // SMC (extent ~ 5.3 x 3.2 deg)
  ];
  CLOUDS.forEach(function (m) { var a = m.ra * D2R, d = m.dec * D2R; m.sa = Math.sin(a); m.ca = Math.cos(a); m.sd = Math.sin(d); m.cd = Math.cos(d); m.v = [m.cd * m.ca, m.cd * m.sa, m.sd]; });
  // all-sky images as the background (python/eusurvey/gaia.py; sources and licences: data/CREDITS.md), one at a time. The 4096 x 2048 image first; the 8192 x 4096 one
  // (.._8k.jpg, opts.<name>Hi; false: never) once the view is zoomed in beyond the first one's pixels
  var BG = { gaia: { file: 'gaia_dr4.jpg', credit: 'Image: ESA/Gaia/DPAC, Sandro Moreira, Andre Moitinho', lic: ['CC BY-SA 4.0 IGO', 'https://creativecommons.org/licenses/by-sa/4.0/'] },
    sphir: { file: 'spherex_ir.jpg', credit: 'Image: NASA/JPL-Caltech', lic: ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'] } };
  var EBV_CREDIT = { credit: 'Map: ESA/Planck, Planck Collaboration', lic: ['A&A 571, A11 (2014)', 'https://doi.org/10.1051/0004-6361/201323195'] };
  // the About panel (button in the header): code licence and a short version of data/CREDITS.md, which has the details. Each entry: [what, parts];
  // a part is text or [text, url]
  var REPO = 'https://github.com/schirmermischa/eusurvey', CC_BYSA = 'https://creativecommons.org/licenses/by-sa/4.0/', CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
  var MAST = ['MAST', 'https://mast.stsci.edu'], HEASARC = ['HEASARC', 'https://heasarc.gsfc.nasa.gov'], VIZIER = ['VizieR', 'https://vizier.cds.unistra.fr'];
  var ABOUT = [
    ['Constellations, stars, Milky Way', [['d3-celestial', 'https://github.com/ofrohn/d3-celestial'], ' (Olaf Frohn), BSD 3-Clause.']],
    ['NGC/IC/Messier', [['OpenNGC', 'https://github.com/mattiaverga/OpenNGC'], ' (Mattia Verga), ', ['CC BY-SA 4.0', CC_BYSA], '.']],
    ['Nebulae, Hickson groups, Arp galaxies', ['OpenNGC and the ', ['Stellarium', 'https://stellarium.org'], ' deep-sky catalogue (compiled from SIMBAD, NED and VizieR); PGC galaxies from ', ['SIMBAD', 'https://simbad.cds.unistra.fr'], ' (CDS).']],
    ['Euclid DR1 tiles', [['ESA Euclid archive', 'https://eas.esac.esa.int'], '.']],
    ['Gaia DR4 image', ['ESA/Gaia/DPAC, Sandro Moreira, Andre Moitinho, ', ['CC BY-SA 4.0 IGO', CC_BYSA], '. Resampled to galactic plate carr\u00e9e and scaled; shared under the same licence.']],
    ['SPHEREx infrared image', ['NASA/JPL-Caltech, ', ['CC BY 4.0', CC_BY], '; ', ['NOIRLab', 'https://noirlab.edu/public/images/IR-SPHEREx-2025-10K/'], '. Scaled.']],
    ['E(B\u2212V) map', ['ESA/Planck, Planck Collaboration, ', ['A&A 571, A11 (2014)', 'https://doi.org/10.1051/0004-6361/201323195'], '. Averaged to a coarser raster.']],
    ['JWST, Hubble', [MAST, ' at STScI; schedules from ', ['STScI', 'https://www.stsci.edu/jwst/science-execution/observing-schedules'], '.']],
    ['XMM-Newton, Chandra, NuSTAR', [HEASARC, ' (NASA/GSFC); schedules from ESA, the ', ['CXC', 'https://cxc.harvard.edu/target_lists/stscheds/'], ' and the NuSTAR SOC (Caltech).']],
    ['Herschel', [['ESASky', 'https://sky.esa.int'], ' (ESA).']],
    ['SPHEREx exposures', [['IRSA', 'https://irsa.ipac.caltech.edu'], ' (NASA/IPAC).']],
    ['Roman (planned)', ['STScI ', ['roman_notebooks', 'https://github.com/spacetelescope/roman_notebooks'], ', BSD 3-Clause.']],
    ['Gamma-ray bursts', ['Swift and Fermi GBM/LAT tables at ', HEASARC, ' (GBM: von Kienlin et al. 2020 and earlier; positions: Connaughton et al. 2015; LAT: Ajello et al. 2019); ',
      ['GRBweb', 'https://user-web.icecube.wisc.edu/~grbweb_public/'], ' (P. Coppin, IceCube).']],
    ['Gravitational waves', [['GraceDB', 'https://gracedb.ligo.org'], ' and ', ['GWOSC', 'https://gwosc.org'], ' (LIGO, Virgo, KAGRA); GWTC-1 sky maps.']],
    ['Stellar streams', [['galstreams', 'https://github.com/cmateu/galstreams'], ' (Mateu 2023, MNRAS 520, 5225), BSD 3-Clause.']],
    ['Dwarf galaxies', [['Local Volume Database', 'https://github.com/apace7/local_volume_database'], ' (Pace 2025, OJAp 8, 142), CC0 1.0; names from ', ['NED', 'https://ned.ipac.caltech.edu'], '.']],
    ['Galaxy clusters', ['Abell/ACO from Stellarium and SIMBAD; SPT-SZ, SPT-ECS, PSZ2, ACT DR5, eRASS1, redMaPPer and WHL from ', VIZIER, ' (CDS); MCXC from ', HEASARC, '.']],
    ['Standard stars', ['CALSPEC (Bohlin et al. 2014), Narayan et al. 2019, Suzuki & Fukugita 2018, Cooke et al.']],
    ['Euclid spacecraft icon', ['ESA/C. Carreau.']]
  ];
  var ABOUT_ACK = 'This uses data and metadata from MAST at the Space Telescope Science Institute; data from HEASARC, a service of the Astrophysics Science Division at NASA/GSFC; ' +
    'data from GraceDB, a service of the LIGO Scientific Collaboration, the Virgo Collaboration and KAGRA; data from the NASA/IPAC Infrared Science Archive; the SIMBAD database and the VizieR catalogue access tool, CDS, Strasbourg.';
  var MAPS = ['gaia', 'sphir', 'ebv'];                                                     // the maps in the menu that exclude each other
  function bgUrl(self, k) { return self.opts[k] || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + BG[k].file; }
  function bgHiUrl(self, k) { return self.opts[k + 'Hi'] != null ? self.opts[k + 'Hi'] : bgUrl(self, k).replace(/(\.[a-z]+)$/i, '_8k$1'); }
  function bgOn(g) { return g.layers.gaia ? 'gaia' : g.layers.sphir ? 'sphir' : null; }
  function loadRGB(self, url0) {
    return track(dataUrl(self, url0).then(function (u) { var url = u[0]; return new Promise(function (ok, bad) { var im = new Image(); im.crossOrigin = 'anonymous'; im.onload = function () { ok(im); }; im.onerror = function () { bad(new Error('cannot load ' + url)); }; im.src = url; }); })
      .then(function (im) { var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; var x = c.getContext('2d'); x.drawImage(im, 0, 0); return { a: x.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height }; }));
  }
  P._bgHiLoad = function (g, k) {
    var self = this, B = g.bg[k], url = bgHiUrl(this, k); if (B.hiP || !url) return;
    B.hiP = loadRGB(this, url).then(function (I) { B.hi = I; self._globeDraw(); }).catch(function () { /* the 4k image stays */ });
  };
  P._bgLoad = function (g, k) {
    var self = this, B = (g.bg || (g.bg = {}))[k] || (g.bg[k] = {}); if (B.p) return B.p;
    B.p = loadRGB(self, bgUrl(self, k))
      .then(function (I) { B.img = I; self._globeDraw(); }).catch(function (e) {
        B.p = null; g.layers[k] = false; var cb = g.togLb[k].querySelector('input'); cb.checked = false;
        g.hint.textContent = e.message; clearTimeout(g._hT); g._hT = setTimeout(function () { g.hint.textContent = g._hint0; }, 5000); self._globeDraw();
      });
    return B.p;
  };
  P._globeMW = function (g, ctx, w, h, cx, cy, R) {
    var bk = bgOn(g), B = bk && g.bg && g.bg[bk], GI = B && (B.hi || B.img);
    var rk = g.ro ? g.ro.rk : 1; if (GI && !B.hi && 360 / GI.w * D2R * R * rk > 1.6) this._bgHiLoad(g, bk);
    var m = GI ? null : g.mwImg, E = g.ebvImg, useEcl = g.layers.ecl, useMc = g.layers.mc && !GI, useEbv = g.layers.ebv && E; if (!m && !useEcl && !useMc && !useEbv && !GI) return;
    var PJ = g.P, st = g.ro ? (GI ? Math.max(1, Math.min(2, 360 / GI.w * D2R * R * rk)) : 2) / rk : GI ? Math.max(g.fast ? 4 : 2, Math.min(4, Math.round(360 / GI.w * D2R * R))) : (g.fast ? 6 : 3), sw = Math.ceil(w / st), sh = Math.ceil(h / st);      // offline: a sample per pixel of the frame (smooth maps: per 2)
    var BC = g.ro && g.ro.bgc, CK = BC && JSON.stringify([g.st, g.st2, g.mode, g.frame, g.link, PJ.x0, w, h, st, bk, GI && GI.w, !!m, useEcl, useMc, !!useEbv]);   // movie: the same view in every frame
    if (BC && BC[CK]) { ctx.imageSmoothingEnabled = true; ctx.drawImage(BC[CK], 0, 0, sw * st, sh * st); return; }
    var GV = g.ro && g.ro.gpu ? mwGpu(g, PJ, st, sw, sh, GI, m, useEcl, useMc, useEbv ? E : null) : null;          // movie, drawn on the GPU (fails: on the CPU, below)
    if (GV) { if (g.ro) g.ro.gpuOn = true; if (BC) { var gc = document.createElement('canvas'); gc.width = sw; gc.height = sh; gc.getContext('2d').drawImage(GV, 0, 0); BC[CK] = gc; }
      ctx.imageSmoothingEnabled = true; ctx.drawImage(GV, 0, 0, sw * st, sh * st); GV.close(); return; }
    var cv = g.mwCv || (g.mwCv = document.createElement('canvas'));
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; g.mwId = cv.getContext('2d').createImageData(sw, sh); }
    var id = g.mwId, d = id.data; d.fill(0); var W = m ? m.w : 0, H = m ? m.h : 0, bmax = m ? m.bmax * D2R : 0;
    var br = 0, bg = 0, bb = 0, ba = 0;
    function lay(r, gg, b, a) { if (a <= 0.002) return; var na = a + ba * (1 - a); br = (r * a + br * ba * (1 - a)) / na; bg = (gg * a + bg * ba * (1 - a)) / na; bb = (b * a + bb * ba * (1 - a)) / na; ba = na; }
    for (var j = 0; j < sh; j++) for (var i = 0; i < sw; i++) {
      var px0 = (i + 0.5) * st, o = (j * sw + i) * 4, v = 0; if (px0 < PJ.x0 || px0 >= PJ.x1) { continue; }
      var uv = PJ.unvec(px0, (j + 0.5) * st);
      br = bg = bb = ba = 0;
      if (uv) {
        var x = uv[0], y = uv[1], z = uv[2], dec = Math.asin(Math.max(-1, Math.min(1, z))), ra = Math.atan2(y, x), cd = Math.cos(dec);
        if (useEbv || m || GI) { var gz = -0.8676661490 * x - 0.1980763734 * y + 0.4559837762 * z, b = Math.asin(Math.max(-1, Math.min(1, gz)));
          var l = Math.atan2(0.4941094279 * x - 0.4448296300 * y + 0.7469822445 * z, -0.0548755604 * x - 0.8734370902 * y - 0.4838350155 * z); if (l < 0) l += 6.283185307; }
        if (GI) {                                                                                      // Gaia or SPHEREx image: plate carree, l = 0 in the middle, l increasing to the left; bilinear
          var gu = (0.5 - l / 6.283185307) * GI.w - 0.5, gv = (1.5707963 - b) / 3.1415927 * GI.h - 0.5; gu = ((gu % GI.w) + GI.w) % GI.w;
          var gu0 = Math.floor(gu), gv0 = Math.floor(gv), gfu = gu - gu0, gfv = gv - gv0, gu1 = (gu0 + 1) % GI.w, gv1 = Math.min(GI.h - 1, gv0 + 1); gv0 = Math.max(0, gv0);
          var A = GI.a, i00 = (gv0 * GI.w + gu0) * 4, i01 = (gv0 * GI.w + gu1) * 4, i10 = (gv1 * GI.w + gu0) * 4, i11 = (gv1 * GI.w + gu1) * 4;
          var w00 = (1 - gfu) * (1 - gfv), w01 = gfu * (1 - gfv), w10 = (1 - gfu) * gfv, w11 = gfu * gfv;
          br = A[i00] * w00 + A[i01] * w01 + A[i10] * w10 + A[i11] * w11; bg = A[i00 + 1] * w00 + A[i01 + 1] * w01 + A[i10 + 1] * w10 + A[i11 + 1] * w11;
          bb = A[i00 + 2] * w00 + A[i01 + 2] * w01 + A[i10 + 2] * w10 + A[i11 + 2] * w11; ba = 1;
        }
        if (useEbv) {                                                                                  // Planck E(B-V): log-coded galactic raster -> colour ramp, bilinear in the code
          var eu = l / 6.283185307 * E.w - 0.5, ev = (1.5707963 - b) / 3.1415927 * E.h - 0.5, eu0 = Math.floor(eu), ev0 = Math.floor(ev), efu = eu - eu0, efv = ev - ev0;
          var eu1 = (eu0 + 1 + E.w) % E.w; eu0 = (eu0 + E.w) % E.w; var ev1 = Math.min(E.h - 1, Math.max(0, ev0 + 1)); ev0 = Math.max(0, Math.min(E.h - 1, ev0));
          var ec = (E.a[ev0 * E.w + eu0] * (1 - efu) + E.a[ev0 * E.w + eu1] * efu) * (1 - efv) + (E.a[ev1 * E.w + eu0] * (1 - efu) + E.a[ev1 * E.w + eu1] * efu) * efv, ei = Math.max(0, Math.min(255, Math.round(ec))) * 4;
          lay(E.lut[ei], E.lut[ei + 1], E.lut[ei + 2], E.lut[ei + 3] / 255);
        }
        if (useEcl) { var be = Math.asin(Math.max(-1, Math.min(1, z * CE - y * SE))) * R2D / ECL_B0; lay(128, 165, 230, ECL_ALPHA * Math.pow(1 + be * be, -ECL_P)); }
        if (m) {
          if (b > -bmax && b < bmax) {
            var u = l / 6.283185307 * W - 0.5, vv = (bmax - b) / (2 * bmax) * H - 0.5;
            var u0 = Math.floor(u), v0 = Math.floor(vv), fu = u - u0, fv = vv - v0, u1 = (u0 + 1 + W) % W; u0 = (u0 + W) % W;
            var v1 = Math.min(H - 1, v0 + 1); v0 = Math.max(0, v0);
            v = (m.a[v0 * W + u0] * (1 - fu) + m.a[v0 * W + u1] * fu) * (1 - fv) + (m.a[v1 * W + u0] * (1 - fu) + m.a[v1 * W + u1] * fu) * fv;
          }
          lay(165, 175, 190, v / 510);
        }
        if (useMc) for (var q = 0; q < 2; q++) {
          var M = CLOUDS[q]; if (x * M.v[0] + y * M.v[1] + z * M.v[2] < 0.9848) continue;               // within 10 degrees
          var dr = ra - M.ra * D2R, den = M.sd * Math.sin(dec) + M.cd * cd * Math.cos(dr);
          var xi = cd * Math.sin(dr) / den * R2D, et = (M.cd * Math.sin(dec) - M.sd * cd * Math.cos(dr)) / den * R2D, a = 0;
          for (var k = 0; k < M.c.length; k++) {
            var C = M.c[k], pa = C[2] * D2R, uu = xi * Math.sin(pa) + et * Math.cos(pa), vq = xi * Math.cos(pa) - et * Math.sin(pa);
            a += C[3] * Math.exp(-0.5 * (uu * uu / (C[0] * C[0]) + vq * vq / (C[1] * C[1])));
          }
          lay(216, 216, 232, Math.min(0.6, a));
        }
      }
      d[o] = br; d[o + 1] = bg; d[o + 2] = bb; d[o + 3] = Math.round(ba * 255);
    }
    cv.getContext('2d').putImageData(id, 0, 0);
    if (BC) { var cc = document.createElement('canvas'); cc.width = sw; cc.height = sh; cc.getContext('2d').drawImage(cv, 0, 0); BC[CK] = cc; }   // BC, not C: the loop of the Magellanic Clouds has a C of its own
    ctx.imageSmoothingEnabled = true; ctx.drawImage(cv, 0, 0, sw * st, sh * st);
  };
  // ---- GPU (WebGL2) drawing of the per-pixel sky maps for movies (option in the movie dialog): the same samples, layers and colours as the loop in _globeMW,
  // computed per pixel in a fragment shader; the result is drawn onto the frame like the CPU's raster, so everything else is drawn as before. Fails: null, the CPU draws
  var MWG = { cv: null, gl: null, err: null, tx: typeof WeakMap !== 'undefined' ? new WeakMap() : null };
  var MWG_FS = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D;\n' +
    'uniform vec2 uWH; uniform float uSt, uCx, uCy, uHy, uR, uX0, uX1, uBmax, uMwW, uMwH, uEw, uEh; uniform int uHam, uGi, uMw, uEbv, uEcl, uMc; uniform mat3 uB;\n' +
    'uniform sampler2D tGi, tMw, tE, tLut; uniform vec4 uCl[2]; uniform vec3 uClV[2]; uniform vec4 uCc[4];\n' +
    'out vec4 o; vec4 A; const float TP = 6.283185307, PI = 3.1415927;\n' +
    'void lay(vec3 c, float a) { if (a <= 0.002) return; float na = a + A.a * (1.0 - a); A.rgb = (c * a + A.rgb * A.a * (1.0 - a)) / na; A.a = na; }\n' +
    'float r8(sampler2D t, int u, int v) { return floor(texelFetch(t, ivec2(u, v), 0).r * 255.0 + 0.5); }\n' +
    'void main() {\n' +
    ' float px = gl_FragCoord.x * uSt, py = (uWH.y - gl_FragCoord.y) * uSt; o = vec4(0.0); A = vec4(0.0); if (px < uX0 || px >= uX1) return; vec3 v;\n' +
    ' if (uHam == 1) { float X = (uCx - px) / uR, Y = (uCy + uHy - py) / uR; if (X * X / 8.0 + Y * Y / 2.0 > 1.0) return;\n' +
    '  float z = sqrt(max(0.0, 1.0 - X * X / 16.0 - Y * Y / 4.0)), dl = 2.0 * atan(z * X, 2.0 * (2.0 * z * z - 1.0)), sb = clamp(z * Y, -1.0, 1.0), cb = sqrt(1.0 - sb * sb);\n' +
    '  v = uB * vec3(cb * cos(dl), cb * sin(dl), sb); }\n' +
    ' else { float xs = (uCx - px) / uR, ys = (uCy - py) / uR, r2 = xs * xs + ys * ys; if (r2 >= 1.0) return; v = uB * vec3(sqrt(1.0 - r2), xs, ys); }\n' +
    ' float x = v.x, y = v.y, z = v.z;\n' +
    ' float b = asin(clamp(-0.8676661490 * x - 0.1980763734 * y + 0.4559837762 * z, -1.0, 1.0)), l = atan(0.4941094279 * x - 0.4448296300 * y + 0.7469822445 * z, -0.0548755604 * x - 0.8734370902 * y - 0.4838350155 * z); if (l < 0.0) l += TP;\n' +
    ' if (uGi == 1) { A = vec4(texture(tGi, vec2(0.5 - l / TP, (1.5707963 - b) / PI)).rgb * 255.0, 1.0); }\n' +
    ' if (uEbv == 1) { int W = int(uEw), H = int(uEh); float eu = l / TP * uEw - 0.5, ev = (1.5707963 - b) / PI * uEh - 0.5, fu = eu - floor(eu), fv = ev - floor(ev); int u0 = int(floor(eu)), v0 = int(floor(ev));\n' +
    '  int u1 = (u0 + 1 + W) % W; u0 = (u0 + W) % W; int v1 = min(H - 1, max(0, v0 + 1)); v0 = max(0, min(H - 1, v0));\n' +
    '  float ec = (r8(tE, u0, v0) * (1.0 - fu) + r8(tE, u1, v0) * fu) * (1.0 - fv) + (r8(tE, u0, v1) * (1.0 - fu) + r8(tE, u1, v1) * fu) * fv; vec4 L = texelFetch(tLut, ivec2(int(clamp(floor(ec + 0.5), 0.0, 255.0)), 0), 0);\n' +
    '  lay(floor(L.rgb * 255.0 + 0.5), L.a); }\n' +
    ' if (uEcl == 1) { float be = degrees(asin(clamp(z * 0.9174820621 - y * 0.3977771559, -1.0, 1.0))) / ' + ECL_B0.toFixed(4) + '; lay(vec3(128.0, 165.0, 230.0), ' + ECL_ALPHA.toFixed(4) + ' * pow(1.0 + be * be, -' + ECL_P.toFixed(4) + ')); }\n' +
    ' if (uMw == 1) { float m = 0.0; if (b > -uBmax && b < uBmax) { int W = int(uMwW), H = int(uMwH); float u = l / TP * uMwW - 0.5, vv = (uBmax - b) / (2.0 * uBmax) * uMwH - 0.5, fu = u - floor(u), fv = vv - floor(vv);\n' +
    '  int u0 = int(floor(u)), v0 = int(floor(vv)), u1 = (u0 + 1 + W) % W; u0 = (u0 + W) % W; int v1 = min(H - 1, v0 + 1); v0 = max(0, v0);\n' +
    '  m = (r8(tMw, u0, v0) * (1.0 - fu) + r8(tMw, u1, v0) * fu) * (1.0 - fv) + (r8(tMw, u0, v1) * (1.0 - fu) + r8(tMw, u1, v1) * fu) * fv; } lay(vec3(165.0, 175.0, 190.0), m / 510.0); }\n' +
    ' if (uMc == 1) { float dec = asin(clamp(z, -1.0, 1.0)), ra = atan(y, x), cd = cos(dec); for (int q = 0; q < 2; q++) { if (dot(v, uClV[q]) < 0.9848) continue; vec4 M = uCl[q];\n' +
    '  float dr = ra - M.x, den = M.y * sin(dec) + M.z * cd * cos(dr), xi = degrees(cd * sin(dr) / den), et = degrees((M.z * sin(dec) - M.y * cd * cos(dr)) / den), a = 0.0;\n' +
    '  for (int k = 0; k < 2; k++) { if (float(k) >= M.w) break; vec4 C = uCc[q * 2 + k]; float pa = C.z, uu = xi * sin(pa) + et * cos(pa), vq = xi * cos(pa) - et * sin(pa); a += C.w * exp(-0.5 * (uu * uu / (C.x * C.x) + vq * vq / (C.y * C.y))); }\n' +
    '  lay(vec3(216.0, 216.0, 232.0), min(0.6, a)); } }\n' +
    ' o = vec4(A.rgb / 255.0 * A.a, A.a);\n' +                                                                          // premultiplied, as a canvas keeps it
    '}\n';
  function mwgInit() {
    if (MWG.gl || MWG.err) return MWG.gl;
    try {
      if (typeof OffscreenCanvas === 'undefined') throw new Error('this browser has no OffscreenCanvas');
      var cv = new OffscreenCanvas(16, 16), gl = cv.getContext('webgl2', { premultipliedAlpha: true, antialias: false, depth: false, alpha: true });     // each picture handed over as an ImageBitmap: a copy of its own
      if (!gl) throw new Error('WebGL2 is not available in this browser');
      var bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      var pr = mwgProg(gl, MWG_FS); MWG.pr = pr; MWG.gwPr = mwgProg(gl, GWG_FS); gl.useProgram(pr);
      var U = {}; ['uWH', 'uSt', 'uCx', 'uCy', 'uHy', 'uR', 'uX0', 'uX1', 'uBmax', 'uMwW', 'uMwH', 'uEw', 'uEh', 'uHam', 'uGi', 'uMw', 'uEbv', 'uEcl', 'uMc', 'uB', 'tGi', 'tMw', 'tE', 'tLut', 'uCl', 'uClV', 'uCc'].forEach(function (n) { U[n] = gl.getUniformLocation(pr, n); });
      gl.uniform1i(U.tGi, 0); gl.uniform1i(U.tMw, 1); gl.uniform1i(U.tE, 2); gl.uniform1i(U.tLut, 3);
      var cl = [], cv3 = [], cc = [];
      CLOUDS.forEach(function (M, q) { cl.push(M.ra * D2R, M.sd, M.cd, M.c.length); cv3.push(M.v[0], M.v[1], M.v[2]); for (var k = 0; k < 2; k++) { var C = M.c[k] || [1, 1, 0, 0]; cc.push(C[0], C[1], C[2] * D2R, C[3]); } });
      gl.uniform4fv(U.uCl, cl); gl.uniform3fv(U.uClV, cv3); gl.uniform4fv(U.uCc, cc);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      MWG.cv = cv; MWG.gl = gl; MWG.U = U; MWG.max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      MWG.renderer = (function () { var e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })();
      cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); MWG.gl = null; MWG.err = 'the GPU context was lost'; });
    } catch (e) { MWG.err = e.message || String(e); MWG.gl = null; }
    return MWG.gl;
  }
  function mwgProg(gl, fs) {                                                                // a program: one triangle over the canvas, the fragment shader fs
    function sh(t, src) { var s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s)); return s; }
    var pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nin vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(pr));
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); return pr;
  }
  // GW maps of several events (as _gwHeatMany): the order-6 maps in an atlas (64 x 768 each: 12 faces of 64 x 64), per pixel HEALPix face and position, the largest of the faded values
  var GWG_FS = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D;\n' +
    'uniform vec2 uWH; uniform float uSt, uCx, uCy, uHy, uR, uX0, uX1, uPeak; uniform int uHam, uN; uniform mat3 uB; uniform vec3 uCol; uniform sampler2D tA, tL;\n' +
    'out vec4 o; const float PI = 3.14159265;\n' +
    'float at(int s, int F, int x, int y) { return floor(texelFetch(tA, ivec2((s % 64) * 64 + x, (s / 64) * 768 + F * 64 + y), 0).r * 255.0 + 0.5); }\n' +
    'void main() {\n' +
    ' float px = gl_FragCoord.x * uSt, py = (uWH.y - gl_FragCoord.y) * uSt; o = vec4(0.0); if (px < uX0 || px >= uX1) return; vec3 v;\n' +
    ' if (uHam == 1) { float X = (uCx - px) / uR, Y = (uCy + uHy - py) / uR; if (X * X / 8.0 + Y * Y / 2.0 > 1.0) return;\n' +
    '  float z = sqrt(max(0.0, 1.0 - X * X / 16.0 - Y * Y / 4.0)), dl = 2.0 * atan(z * X, 2.0 * (2.0 * z * z - 1.0)), sb = clamp(z * Y, -1.0, 1.0), cb = sqrt(1.0 - sb * sb);\n' +
    '  v = uB * vec3(cb * cos(dl), cb * sin(dl), sb); }\n' +
    ' else { float xs = (uCx - px) / uR, ys = (uCy - py) / uR, r2 = xs * xs + ys * ys; if (r2 >= 1.0) return; v = uB * vec3(sqrt(1.0 - r2), xs, ys); }\n' +
    ' float t = atan(v.y, v.x) / (PI / 2.0), a = abs(v.z), hx, hy; int F; if (t < 0.0) t += 4.0; if (t >= 4.0) t = 0.0;\n' +
    ' if (a <= 2.0 / 3.0) { float p = 0.5 + t - 0.75 * v.z, m = 0.5 + t + 0.75 * v.z; int i = int(floor(p)), j = int(floor(m)); F = i == j ? (i & 3) + 4 : i < j ? i & 3 : (j & 3) + 8; hx = m - float(j); hy = 1.0 - (p - float(i)); }\n' +
    ' else { int i = min(3, int(floor(t))); t -= float(i); float s = sqrt(3.0 * (1.0 - a)), p = t * s, m = (1.0 - t) * s; if (v.z > 0.0) { F = i; hx = 1.0 - m; hy = 1.0 - p; } else { F = i + 8; hx = p; hy = m; } }\n' +
    ' float X = hx * 64.0 - 0.5, Y = hy * 64.0 - 0.5, fx = X - floor(X), fy = Y - floor(Y), top = 0.0; int x0 = int(floor(X)), y0 = int(floor(Y)), x1 = min(63, x0 + 1), y1 = min(63, y0 + 1); x0 = max(0, x0); y0 = max(0, y0);\n' +
    ' for (int k = 0; k < uN; k++) { vec4 e = texelFetch(tL, ivec2(k, 0), 0); int s = int(e.x);\n' +
    '  float q = ((at(s, F, x0, y0) * (1.0 - fx) + at(s, F, x1, y0) * fx) * (1.0 - fy) + (at(s, F, x0, y1) * (1.0 - fx) + at(s, F, x1, y1) * fx) * fy) * e.y; top = max(top, q); }\n' +
    ' if (top > 0.5) { float al = floor(min(255.0, uPeak * top) + 0.5) / 255.0; o = vec4(uCol * al, al); }\n' +
    '}\n';
  function gwGpu(g, PJ, st, sw, sh, L, peak, col) {
    var gl = mwgInit(); if (!gl) return null;
    try {
      var A = MWG.gwA || (MWG.gwA = { slot: {}, n: 0, cap: 0, tex: null, maps: [] }), k, need = 0;
      L.forEach(function (l) { if (A.slot[l[2]] == null) need++; });
      if (A.n + need > A.cap) {                                                                     // a bigger atlas: all maps again
        var cap = Math.max(64, Math.ceil((A.n + need) / 64) * 64 * 2); if (cap / 64 * 768 > MWG.max) return null;
        if (A.tex) gl.deleteTexture(A.tex); A.tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, A.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 4096, cap / 64 * 768, 0, gl.RED, gl.UNSIGNED_BYTE, null);
        [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(function (q) { gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST); });
        A.cap = cap; var old = A.maps; A.maps = []; A.slot = {}; A.n = 0; old.forEach(function (m) { put(m[0], m[1]); });
      }
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, A.tex);
      function put(id, a) { var s = A.n++; A.slot[id] = s; A.maps.push([id, a]); gl.texSubImage2D(gl.TEXTURE_2D, 0, (s % 64) * 64, Math.floor(s / 64) * 768, 64, 768, gl.RED, gl.UNSIGNED_BYTE, a); }
      L.forEach(function (l) { if (A.slot[l[2]] == null) put(l[2], l[0].a); });
      var E = new Float32Array(L.length * 4); for (k = 0; k < L.length; k++) { E[k * 4] = A.slot[L[k][2]]; E[k * 4 + 1] = L[k][1]; }
      var lt = MWG.gwL || (MWG.gwL = gl.createTexture()); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, lt);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, L.length), 1, 0, gl.RGBA, gl.FLOAT, L.length ? E : new Float32Array(4));
      [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(function (q) { gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST); });
      var pr = MWG.gwPr, U = MWG.gwU || (MWG.gwU = {}); gl.useProgram(pr);
      ['uWH', 'uSt', 'uCx', 'uCy', 'uHy', 'uR', 'uX0', 'uX1', 'uPeak', 'uHam', 'uN', 'uB', 'uCol', 'tA', 'tL'].forEach(function (n) { if (!(n in U)) U[n] = gl.getUniformLocation(pr, n); });
      var cv = MWG.cv; if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; } gl.viewport(0, 0, sw, sh);
      var B = PJ.basis; gl.uniformMatrix3fv(U.uB, false, [].concat(B[0], B[1], B[2]));
      gl.uniform2f(U.uWH, sw, sh); gl.uniform1f(U.uSt, st); gl.uniform1f(U.uCx, PJ.cx); gl.uniform1f(U.uCy, PJ.cy); gl.uniform1f(U.uHy, PJ.mode === 'hammer' ? (g.st.hy || 0) : 0); gl.uniform1f(U.uR, PJ.R);
      gl.uniform1f(U.uX0, PJ.x0); gl.uniform1f(U.uX1, PJ.x1); gl.uniform1f(U.uPeak, peak); gl.uniform1i(U.uHam, PJ.mode === 'hammer' ? 1 : 0); gl.uniform1i(U.uN, L.length);
      gl.uniform3f(U.uCol, col[0] / 255, col[1] / 255, col[2] / 255); gl.uniform1i(U.tA, 4); gl.uniform1i(U.tL, 5);
      gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3);
      var er = gl.getError(); gl.useProgram(MWG.pr); if (er) throw new Error('GL error ' + er);
      return cv.transferToImageBitmap();
    } catch (e) { MWG.err = e.message || String(e); try { gl.useProgram(MWG.pr); } catch (x) { /* lost */ } return null; }
  }
  function mwgTex(gl, unit, key, w, h, fmt, data, lin, rep) {            // a texture per data array, uploaded once
    var T = MWG.tx && MWG.tx.get(key); gl.activeTexture(gl.TEXTURE0 + unit);
    if (T) { gl.bindTexture(gl.TEXTURE_2D, T); return; }
    T = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, T);
    if (fmt === 'rgba') gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer, data.byteOffset, data.length));
    else { var a = data instanceof Uint8Array ? data : Uint8Array.from(data); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, a); }
    var f = lin ? gl.LINEAR : gl.NEAREST; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, rep ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (MWG.tx) MWG.tx.set(key, T);
  }
  // draws the maps of one globe (pass PJ) on the GPU (sw x sh, a sample every st px) and returns them as an ImageBitmap (to be closed); null: not possible, the CPU draws
  function mwGpu(g, PJ, st, sw, sh, GI, m, useEcl, useMc, E) {
    var gl = mwgInit(); if (!gl) return null;
    if (GI && GI.w > MWG.max) return null;
    try {
      gl.useProgram(MWG.pr); var cv = MWG.cv, U = MWG.U; if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; } gl.viewport(0, 0, sw, sh);
      if (GI) mwgTex(gl, 0, GI.a, GI.w, GI.h, 'rgba', GI.a, true, true);
      if (m) mwgTex(gl, 1, m.a, m.w, m.h, 'r', m.a, false, false);
      if (E) { mwgTex(gl, 2, E.a, E.w, E.h, 'r', E.a, false, false); mwgTex(gl, 3, E.lut, 256, 1, 'rgba', E.lut, false, false); }
      var B = PJ.basis; gl.uniformMatrix3fv(U.uB, false, [].concat(B[0], B[1], B[2]));                  // columns: view centre, east, north, already equatorial
      gl.uniform2f(U.uWH, sw, sh); gl.uniform1f(U.uSt, st); gl.uniform1f(U.uCx, PJ.cx); gl.uniform1f(U.uCy, PJ.cy); gl.uniform1f(U.uHy, PJ.mode === 'hammer' ? (g.st.hy || 0) : 0); gl.uniform1f(U.uR, PJ.R);
      gl.uniform1f(U.uX0, PJ.x0); gl.uniform1f(U.uX1, PJ.x1); gl.uniform1f(U.uBmax, m ? m.bmax * D2R : 0); gl.uniform1f(U.uMwW, m ? m.w : 1); gl.uniform1f(U.uMwH, m ? m.h : 1);
      gl.uniform1f(U.uEw, E ? E.w : 1); gl.uniform1f(U.uEh, E ? E.h : 1);
      gl.uniform1i(U.uHam, PJ.mode === 'hammer' ? 1 : 0); gl.uniform1i(U.uGi, GI ? 1 : 0); gl.uniform1i(U.uMw, m ? 1 : 0);
      gl.uniform1i(U.uEbv, E ? 1 : 0); gl.uniform1i(U.uEcl, useEcl ? 1 : 0); gl.uniform1i(U.uMc, useMc ? 1 : 0);
      gl.disable(gl.BLEND); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3);
      var er = gl.getError(); if (er) throw new Error('GL error ' + er);
      return cv.transferToImageBitmap();
    } catch (e) { MWG.err = e.message || String(e); return null; }
  }
  // later data releases (skyextra.json "releases", scripts/filter_releases.py): EWS tiles of DR2 / DR3 as extra tile layers g.sky.tiles.DR2 / DR3 (centres only, drawn as default squares)
  var REL = { DR2: ['#00bbee', 'rgba(0,187,238'], DR3: ['#a5ecff', 'rgba(165,236,255'] };               // name -> [checkbox colour, canvas colour]
  P._globeReleases = function (g, R) {
    g.rel = { order: [], added: {} }; g.relHave = true;
    (R.order || []).forEach(function (name) {
      var bin = atob(R[name].b), n = R[name].n, v = new DataView(new ArrayBuffer(bin.length)), out = [];
      for (var k = 0; k < bin.length; k++) v.setUint8(k, bin.charCodeAt(k));
      for (var i = 0; i < n; i++) out.push([v.getUint32(i * 8, true), v.getUint16(i * 8 + 4, true) / 100, v.getUint16(i * 8 + 6, true) / 100 - 90]);
      g.rel.order.push(name); g.rel.added[name] = out;
    });
    this._globeRelSync(g); this._globeDraw();
  };
  // a release shows its tiles that no lower layer shows: DR1 surveys that are on, then DR2, then DR3 (each release contains the earlier ones); off, it holds all its tiles
  P._globeRelSync = function (g) {
    if (!g.rel) return;
    var seen = {}, cum = [], cumId = {}, sel = g.ssel || {}, ps = g.relSub;
    if (!ps) { ps = g.relSub = {}; Object.keys(g.sky.tiles).forEach(function (k) { if (REL[k] || k === 'F-014') return; g.sky.tiles[k].forEach(function (t) { if (!ps[t[0]]) ps[t[0]] = k; }); }); }
    function inSub(t) { return sel[ps[t[0]] || 'EWS'] !== false; }                     // release tiles outside the DR1 tiling are wide-survey (EWS) tiles
    Object.keys(g.sky.tiles).forEach(function (k) { if (REL[k] || g.off[k]) return; g.sky.tiles[k].forEach(function (t) { seen[t[0]] = 1; }); });
    var whole = [], had = {}; g.relAll = {};                                              // all tiles of a release, with those of the earlier ones, in the surveys that are ticked: for its highlight
    function more(t) { if (!had[t[0]]) { had[t[0]] = 1; whole.push(t); } }
    Object.keys(g.sky.tiles).forEach(function (k) { if (!REL[k] && k !== 'F-014' && sel[k] !== false) g.sky.tiles[k].forEach(more); });
    function hold(t) { if (!cumId[t[0]]) { cumId[t[0]] = 1; cum.push(t); } }
    Object.keys(g.sky.tiles).forEach(function (k) { if (!REL[k] && k !== 'F-014') g.sky.tiles[k].forEach(hold); });      // all of DR1 is in the later releases; their lists leave out its deep fields and others
    g.rel.order.forEach(function (name) {
      g.rel.added[name].forEach(function (t) { if (inSub(t)) more(t); }); g.relAll[name] = whole.slice();
      g.rel.added[name].forEach(hold);
      g.sky.tiles[name] = g.off[name] ? cum.slice() : cum.filter(function (t) { return !seen[t[0]] && inSub(t); });
      if (!g.off[name]) cum.forEach(function (t) { if (inSub(t)) seen[t[0]] = 1; });
    });
  };
  // the tiles to highlight for g.hl: a release with all it contains, or a ticked sub-survey in the ticked releases (EWS: with the tiles the later releases add)
  P._hlTiles = function (g) {
    var k = g.hl, sel = g.ssel || {}, T = g.sky.tiles[k] || []; if (REL[k]) return g.off[k] ? [] : g.relAll && g.relAll[k] || T;
    var on = Object.keys(REL).filter(function (r) { return sel[r]; }), top = on[on.length - 1]; if (!sel[k] || !(sel.DR1 || top)) return [];
    return k === 'EWS' && top && g.relAll && g.relAll[top] ? T.concat(g.relAll[top].filter(function (t) { return !g.relSub[t[0]]; })) : T;
  };
  P._globeNoRel = function (g, n, cb) {
    g.off[n] = true; if (g.ssel) g.ssel[n] = false; cb.checked = false; if (g.ssel) this._globeSpecSync(g);
    g.hint.textContent = 'No ' + n + ' tile list in this build (scripts/filter_releases.py, then make_tiling.py)';
    clearTimeout(g._hT); g._hT = setTimeout(function () { g.hint.textContent = g._hint0; }, 5000); this._globeDraw();
  };
  // Planck E(B-V) raster (scripts/make_ebv.py): 8-bit PNG, code = 255 (log10 E - lo) / (hi - lo), galactic l to the right, b = +90 at the top -> g.ebvImg with a colour look-up table
  P._globeEbv = function (g, e) {
    var self = this, im = new Image(); g.ebvHave = true;
    im.onload = function () {
      var c = document.createElement('canvas'); c.width = e.w; c.height = e.h; var x = c.getContext('2d'); x.drawImage(im, 0, 0);
      var px = x.getImageData(0, 0, e.w, e.h).data, a = new Uint8Array(e.w * e.h), k;
      for (k = 0; k < a.length; k++) a[k] = px[k * 4];
      var stops = [[-1.7, 90, 50, 150], [-1.0, 200, 70, 110], [-0.4, 235, 120, 50], [0.5, 255, 215, 120]], lut = new Uint8Array(1024);      // E(B-V) 0.02 / 0.1 / 0.4 / 3 mag
      for (k = 0; k < 256; k++) {
        var le = e.lo + k / 255 * (e.hi - e.lo), s = 0; while (s < stops.length - 2 && le > stops[s + 1][0]) s++;
        var f = Math.max(0, Math.min(1, (le - stops[s][0]) / (stops[s + 1][0] - stops[s][0])));
        for (var q = 0; q < 3; q++) lut[k * 4 + q] = Math.round(stops[s][q + 1] + (stops[s + 1][q + 1] - stops[s][q + 1]) * f);
        lut[k * 4 + 3] = Math.round(255 * 0.8 * Math.max(0, Math.min(1, (le + 2) / 2.3)));                                                   // transparent below 0.01 mag, 0.8 at 2 mag
      }
      g.ebvImg = { a: a, w: e.w, h: e.h, lo: e.lo, hi: e.hi, lut: lut }; self._globeDraw();
    };
    im.src = 'data:image/png;base64,' + e.png;
  };
  P._globeNoEbv = function (g) {                                                              // the data file was built without scripts/make_ebv.py's raster
    g.layers.ebv = false; var lb = g.togLb && g.togLb.ebv; if (lb) lb.querySelector('input').checked = false;
    g.hint.textContent = 'No E(B-V) map in this build (scripts/make_ebv.py, then make_tiling.py --dso-extra)';
    clearTimeout(g._hT); g._hT = setTimeout(function () { g.hint.textContent = g._hint0; }, 5000); this._globeDraw();
  };
  // packed star blob (RA uint16 | Dec uint16 | HIP uint32 | mag uint8, sorted by magnitude) -> typed arrays with precomputed trig
  P._globeStars = function (b) {
    var bin = atob(b.b64), n = b.n, u = new Uint8Array(bin.length), i; for (i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    var ra = new Uint16Array(u.buffer.slice(0, 2 * n)), de = new Uint16Array(u.buffer.slice(2 * n, 4 * n)), S = { n: n, hip: new Uint32Array(u.buffer.slice(4 * n, 8 * n)), ra: new Float32Array(n), sd: new Float32Array(n), cd: new Float32Array(n), mag: new Float32Array(n) };
    for (i = 0; i < n; i++) {
      var d = (de[i] / 65535 * 180 - 90) * D2R; S.ra[i] = ra[i] / 65535 * 2 * Math.PI; S.sd[i] = Math.sin(d); S.cd[i] = Math.cos(d); S.mag[i] = u[8 * n + i] / 25 - 2;
    }
    return S;
  };
  // release boxes first (DR1, DR2, DR3: what is shown), then the sub-surveys (which of their tiles), which apply to every release.
  // g.ssel holds the boxes; g.off, which drawing and hit tests read, follows from it: a DR1 survey is drawn when both DR1 and the survey are ticked.
  var TOP = ['EWS', 'EDF-N', 'EDF-S', 'EDF-F'];
  P._globeSurvSync = function (g) {
    var sel = g.ssel; Object.keys(g.sky.tiles).forEach(function (k) { if (REL[k]) return; if (k === 'F-014' || !sel[k] || !sel.DR1) g.off[k] = true; else delete g.off[k]; });
    Object.keys(REL).forEach(function (k) { if (sel[k]) delete g.off[k]; else g.off[k] = true; });
    this._globeRelSync(g);
  };
  // the boxes of SXDS and VVDS follow the releases: there and ticked when a ticked release starts to hold the field, gone when none does any more; in between, a choice by hand stays
  P._globeSpecSync = function (g) {
    var self = this, ord = ['DR1'].concat(Object.keys(REL)), top = -1, on = false; ord.forEach(function (k, i) { if (g.ssel[k]) top = i; }); g.specIn = g.specIn || {};
    Object.keys(SPECIAL).forEach(function (k) {
      var now = top >= ord.indexOf(SPECIAL[k].rel), cb = g.par.querySelector('input[data-parent="' + k + '"]'); if (cb) cb.parentNode.style.display = now ? '' : 'none';
      if (now === !!g.specIn[k]) return;
      g.specIn[k] = g.ssel[k] = now; on = on || now; if (cb) cb.checked = now;
    });
    if (on) this._rsdLoad(g).then(function () { self._globeDraw(); });
  };
  P._globeParents = function (g) {
    var self = this, rels = Object.keys(REL), subs = this._subOrder(g);   // EWS and the deep fields first
    var spec = Object.keys(SPECIAL), names = ['DR1'].concat(rels, subs, spec);
    if (!g.ssel) { g.ssel = { DR1: true }; rels.forEach(function (k) { g.ssel[k] = g.off[k] === false; }); subs.forEach(function (k) { g.ssel[k] = !g.off[k]; }); spec.forEach(function (k) { g.ssel[k] = false; }); }
    g.par.textContent = ''; el('b', 'eus-gmh', g.par, 'Data release tiles from:'); var boxes = [], box2 = null;
    names.forEach(function (n, idx) {
      var rel = n === 'DR1' || !!REL[n];
      if (idx === 1 + rels.length) box2 = el('div', 'eus-gind', g.par);
      var lab = el('label', 'eus-gp' + (rel ? ' eus-gprel' : ''), box2 || g.par), cb = el('input', 'eus-cb', lab); cb.type = 'checkbox'; cb.checked = !!g.ssel[n]; cb.dataset.parent = n;
      cb.style.setProperty('--c', REL[n] ? REL[n][0] : n === 'DR1' ? '#00ccaa' : '#8fa3b8'); el('span', '', lab, n); boxes.push([n, cb]);
      lab.title = n === 'DR1' ? 'Tiles of data release 1, of the surveys ticked below'
        : REL[n] ? 'Tiles ' + n + ' adds to the earlier releases, of the surveys ticked below; each release contains the earlier ones'
        : SPECIAL[n] ? n + ': reference survey field' + (SPECIAL[n].ids.length > 1 ? 's ' : ' ') + SPECIAL[n].ids.join(', ') + ' (no tiles yet); ticked with ' + SPECIAL[n].rel + ' and later; double-click to go there'
        : n + ' tiles, in every release that is ticked';
      cb.addEventListener('change', function () {
        g.ssel[n] = cb.checked;
        var spc = rel; function tick(k) { g.ssel[k] = true; boxes.forEach(function (b) { if (b[0] === k) b[1].checked = true; }); }
        if (cb.checked && rel && !subs.some(function (k) { return g.ssel[k]; })) subs.forEach(tick);                     // a release with no survey ticked: all of it
        if (cb.checked && !rel && !names.some(function (k) { return (k === 'DR1' || REL[k]) && g.ssel[k]; })) { tick('DR1'); spc = true; }      // a survey with no release ticked: from DR1
        if (spc) self._globeSpecSync(g);
        if (SPECIAL[n] && cb.checked) self._rsdLoad(g).then(function () { self._globeDraw(); });
        self._globeSurvSync(g); self._globeDraw();
        if (REL[n] && cb.checked && !g.relHave) self._globeExtra(g).then(function () { if (!g.relHave) self._globeNoRel(g, n, cb); });             // the tile lists come with skyextra.json
      });
      if (n === 'DR1') return;
      self._hlHover(g, lab, cb, 'hl', n);                                                    // highlight this survey's tiles in the current view (no rotation)
      lab.addEventListener('dblclick', function () { var v = n === 'EWS' || n === 'OTHER' || REL[n] ? null : SPECIAL[n] ? { ra: SPECIAL[n].ra, dec: SPECIAL[n].dec, fov: 4 } : self._surveyView(g, n); if (v) { g.searched = true; self._globeGoTo(g, true, v); } });   // slew to the survey (not the all-sky EWS / OTHER)
    });
    var all = el('button', 'eus-gdesel', box2, 'Deselect all'); all.type = 'button'; all.title = 'Hide the tiles of every survey (click again to show them)';
    all.addEventListener('click', function () {
      var some = boxes.some(function (b) { return b[1].checked; });                      // any box on: switch all off; none on: DR1 and all its surveys on
      boxes.forEach(function (b) { if (!some && (REL[b[0]] || SPECIAL[b[0]])) return; b[1].checked = !some; g.ssel[b[0]] = !some; }); self._globeSpecSync(g);
      g.hl = null; self._globeSurvSync(g); all.textContent = some ? 'Select all' : 'Deselect all'; self._globeDraw();
    });
    g.par.addEventListener('change', function () { all.textContent = boxes.some(function (b) { return b[1].checked; }) ? 'Deselect all' : 'Select all'; });
    this._globeSpecSync(g); this._globeSurvSync(g);
  };
  P._surveyView = function (g, n) {
    var T = g.sky.tiles[n]; if (!T || !T.length) return null;
    var vx = 0, vy = 0, vz = 0, u = T.map(function (t) { var a = t[1] * D2R, d = t[2] * D2R; return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)]; });
    u.forEach(function (v) { vx += v[0]; vy += v[1]; vz += v[2]; });
    var r = Math.sqrt(vx * vx + vy * vy + vz * vz); if (r < 1e-9) return null; vx /= r; vy /= r; vz /= r;
    var c = 1; u.forEach(function (v) { c = Math.min(c, v[0] * vx + v[1] * vy + v[2] * vz); });
    var ext = Math.acos(Math.max(-1, Math.min(1, c))) * R2D + (g.sky.tileSize || 0.5333) / 2;
    return { ra: (Math.atan2(vy, vx) * R2D + 360) % 360, dec: Math.asin(Math.max(-1, Math.min(1, vz))) * R2D, fov: Math.min(150, Math.max(2, 2 * ext * 1.15)) };
  };
  // screen corners of a catalogue tile: t = [id, ra, dec, c] with c = 8 offsets (1e-3 deg) from the centre; square fallback without c
  function isDeep(t) { return +t[0] < 102000000; }                                          // deep tiles (EDF-N, EDF-S, EDF-F, COSMOS, AEGIS, CDFS) are numbered 101..., wide ones 102...
  P._tileCorners = function (g, t) {
    var c = t[3], pr = g.proj, h = (g.sky.tileSize || 0.5333) / 2, k = Math.max(0.05, Math.cos(t[2] * D2R)), o = [];
    for (var i = 0; i < 4; i++) {
      var dr = c ? c[2 * i] / 1000 : (i === 0 || i === 3 ? -h : h) / k, dd = c ? c[2 * i + 1] / 1000 : (i < 2 ? -h : h);
      o.push(pr(t[1] + dr, t[2] + dd));
    }
    return g.P && !g.P.quadOk(o) ? null : o;
  };
  // tile under the pointer: this tile (footprint polygon) first, then the nearest catalogue tile centre -> {here:true} | {t, k} | null
  var NOMAG = { cl: 1, sz: 1, rm: 1, hcg: 1, arp: 1, std: 1 };                                                    // groups without a useful magnitude: drawn whatever the zoom (clusters: the most massive in wide views)
  var DSO_LABEL = { clusters: 'galaxy cluster', gal: 'galaxy', gc: 'globular cluster', pn: 'planetary nebula', cl: 'galaxy cluster (ACO)', nb: 'galactic nebula', hcg: 'Hickson compact group', arp: 'Arp galaxy', std: 'spectrophotometric standard star', dw: 'dwarf galaxy', sz: 'SZ / X-ray cluster', rm: 'redMaPPer cluster (SDSS)' };
  // links to the object's pages: SIMBAD always, NED where NED has the kind of object (galaxies, galaxy clusters; not Galactic objects) or where the resolver found it there
  function nedHref(n) { return 'https://ned.ipac.caltech.edu/byname?objname=' + encodeURIComponent(String(n).replace(/^ACO\s*S\s*(\d)/i, 'Abell S$1').replace(/^ACO\s*/i, 'Abell ')) + '&hconst=67.8&omegam=0.308&omegav=0.692&wmap=4&corr_z=1'; }
  function addLinks(parent, name, ned) {
    var a = el('a', '', parent, 'SIMBAD \u2197'); a.href = 'https://simbad.cds.unistra.fr/simbad/sim-id?Ident=' + encodeURIComponent(name); a.target = '_blank'; a.rel = 'noopener noreferrer';
    if (ned) { parent.appendChild(document.createTextNode(' \u00b7 ')); var b = el('a', '', parent, 'NED \u2197'); b.href = nedHref(ned === true ? name : ned); b.target = '_blank'; b.rel = 'noopener noreferrer'; }
  }
  // official pages of the transients. GRB: GCN Circulars of the burst (NASA), and the Swift XRT catalogue (UKSSDC, Leicester) if Swift has a target ID for it.
  // GW: GraceDB, and GWOSC if the event is in a published catalogue (GWTC)
  function linkRow(parent, L) {
    L.forEach(function (l, i) { if (i) parent.appendChild(document.createTextNode(' \u00b7 ')); var a = el('a', '', parent, l[0] + ' \u2197'); a.href = l[1]; a.title = l[2]; a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  }
  function grbLinks(parent, x) {
    var L = [['GCN Circulars', 'https://gcn.nasa.gov/circulars/events/' + encodeURIComponent(x.name.toLowerCase().replace(/\s+/g, '-')), 'All circulars about this burst (NASA General Coordinates Network)']];
    if (x.sid) L.push(['Swift XRT', 'https://www.swift.ac.uk/xrt_live_cat/' + ('0000000' + x.sid).slice(-8) + '/', 'Swift XRT GRB catalogue (UK Swift Science Data Centre)']);
    linkRow(parent, L);
  }
  function gwLinks(parent, e) {
    var L = /^GW/.test(e.id) ? [] : [['GraceDB', /^https:\/\/(gracedb\.ligo\.org|gwosc\.org)\//.test(e.url || '') ? e.url : 'https://gracedb.ligo.org/superevents/' + encodeURIComponent(e.id) + '/view/', 'Alerts, sky maps and classification (LIGO / Virgo / KAGRA)']];
    if (e.gwtc) L.push(['GWOSC', 'https://gwosc.org/eventapi/html/event/' + encodeURIComponent(e.gwtc) + '/', e.gwtc + ' in the published catalogues: source parameters, strain data (Gravitational Wave Open Science Center)']);
    linkRow(parent, L);
  }
  // the proposal of an observation. HST, JWST: the STScI program page. Chandra: the abstract at the Chandra Data Archive. XMM-Newton: the observation in ESA's archive, with
  // the abstract. NuSTAR has no page per proposal: the observation in the HEASARC catalogue, with PI, title and abstract (empty for calibration and the like).
  function misLink(it) {
    var o = encodeURIComponent(it.obs);
    if (it.m === 'hst' || it.m === 'jwst') return it.prog ? ['Program page', 'https://www.stsci.edu/' + it.m + '-program-info/program/?program=' + it.prog, 'PI, title, abstract and status of the program (STScI)'] : null;
    if (!it.obs) return null;
    if (it.m === 'chandra') return ['Proposal abstract', 'https://cda.harvard.edu/srservices/propAbstract.do?obsid=' + o, 'PI, title and abstract of the proposal (Chandra Data Archive)'];
    if (it.m === 'xmm') return ['XMM-Newton Science Archive', 'https://nxsa.esac.esa.int/nxsa-web/#obsid=' + o, 'The observation with the abstract of its proposal (ESA)'];
    if (it.m === 'nustar') return ['HEASARC, with abstract', 'https://heasarc.gsfc.nasa.gov/db-perl/W3Browse/w3query.pl?tablehead=name%3Dheasarc_numaster&Action=Query&bparam_obsid=' + o +
      ['name', 'obsid', 'time', 'pi_lname', 'prnb', 'cycle', 'title', 'abstract'].map(function (v) { return '&varon=' + v; }).join('') + '&displaymode=Display', 'The observation with PI, title and abstract of its proposal (NASA)'];
    return null;
  }
  function objLinks(g, parent, o) {
    var x = o.grp === 'grb' && g.tr && g.tr.byName[o.name];
    if (o.dw) linkRow(parent, [o.dw.ned && ['NED', nedHref(o.dw.ned), 'NASA/IPAC Extragalactic Database'], (bibLink(o.dw.bib) || []).concat(['Paper with the size and shape used here'])].filter(function (l) { return l && l.length > 2; }));
    else if (x) grbLinks(parent, x);
    else if (o.grp === 'rm' && /^RM J/.test(o.name)) {                                       // a redMaPPer name alone: the databases around its position (1')
      var c = encodeURIComponent(o.ra.toFixed(5) + ' ' + (o.dec >= 0 ? '+' : '') + o.dec.toFixed(5));
      linkRow(parent, [['SIMBAD', 'https://simbad.cds.unistra.fr/simbad/sim-coo?Coord=' + c + '&Radius=1&Radius.unit=arcmin', 'SIMBAD objects within 1 arcmin'],
        ['NED', 'https://ned.ipac.caltech.edu/conesearch?search_type=Near%20Position%20Search&in_csys=Equatorial&in_equinox=J2000&ra=' + o.ra.toFixed(5) + '&dec=' + o.dec.toFixed(5) + '&radius=1', 'NED objects within 1 arcmin']]);
    } else addLinks(parent, o.name, o.ned !== undefined ? o.ned : hasNed(o.grp));
  }
  var FILT = { clusters: 1, cl: 1, sz: 1, rm: 1, std: 1 };                                              // groups with a catalogue menu and filters
  function within(v, lo, hi) { return (lo === null && hi === null) || (typeof v === 'number' && (lo === null || v >= lo) && (hi === null || v <= hi)); }      // unknown values fail a bound that is set
  var STD_LISTS = [['', 'All lists'], ['CALSPEC', 'CALSPEC', 'HST CALSPEC (STScI)'], ['Narayan WD', 'Narayan', 'Narayan et al. (2019), faint DA white dwarfs'], ['Suzuki/Cooke BB', 'Blackbody', 'Blackbody-like stars: Suzuki & Fukugita (2018), Cooke et al.']];      // value: as in the object's name
  var CL_KIND = { 'SPT-SZ': 'SZ', 'SPT-ECS': 'SZ', PSZ2: 'SZ', ACT: 'SZ', MCXC: 'X-ray', MACS: 'X-ray', eRASS1: 'X-ray' };
  // ---- the names of a galaxy cluster. skyextra.json has the optical clusters (group cl: 'ACO 2744', 'ACO S 1063') apart from the SZ / X-ray clusters (group sz: one
  // name per cluster, the others as aliases at the same position; SPT and ACT names without their prefix). An SZ / X-ray cluster and an Abell / ACO cluster are taken
  // to be the same within 3' when both redshifts agree (2 % of 1 + z), within 2' when one is unknown (by chance: about 3 % and 1.5 % of the pairs).
  // Shown first: Abell, ACO, then MACS, PSZ2, SPT, ACT, MCXC, RXC, eRASS1, redMaPPer, WHL.
  var CL_ORDER = [/^Abell /, /^ACO /, /^MACS/, /^PSZ2/, /^SPT/, /^ACT/, /^MCXC/, /^RXC/, /^1eRASS/, /^RM J/, /^WHL /];
  function clFull(n) {                                                                     // the designations of a name: Abell clusters under both names (Abell: the usual one; ACO: the catalogue's)
    var m = /^ACO (S )?(\d+)$/.exec(n);
    if (m) return m[1] ? ['Abell S' + m[2], 'ACO S' + m[2]] : ['Abell ' + m[2], 'ACO ' + m[2]];
    if (/^J\d{4}[+-]\d{4}$/.test(n)) return ['SPT-CL ' + n];
    if (/^J\d{4}\.\d[+-]\d{4}$/.test(n)) return ['ACT-CL ' + n];
    return n === 'Simbad' ? [] : [n];
  }
  // wide views: only the clusters that rank highest, up to a budget that grows as the view narrows (all of them below 6 degrees).
  // Rank: M500, largest first (an Abell / ACO cluster: the mass of its SZ / X-ray cluster); then by redshift, highest first; then the rest.
  // The filters (catalogue, z, M500) come first, so a strict filter shows everything that passes, at any width.
  function clBudget(fov) { return fov <= 6 ? Infinity : Math.round(Math.max(300, 2400 * 6 / fov)); }
  function clRanked(g, grp) {
    var R = g.clRk || (g.clRk = {}); if (R[grp]) return R[grp];
    if (grp === 'rm') return (R.rm = ((g.sky.dso || {}).rm || []).slice().sort(function (a, b) { return (b[13] || 0) - (a[13] || 0); }));      // redMaPPer: the richest first
    var I = grp === 'cl' ? clIndex(g) : null, mass = function (o) { var v = I ? (I.cl2sz[o[0]] || { o: [] }).o[11] : o[11]; return typeof v === 'number' ? v : -1; };
    var zz = function (o) { return typeof o[10] === 'number' ? o[10] : -1; };
    return (R[grp] = ((g.sky.dso || {})[grp] || []).slice().sort(function (a, b) { return mass(b) - mass(a) || zz(b) - zz(a); }));
  }
  function clRank(n) { for (var i = 0; i < CL_ORDER.length; i++) if (CL_ORDER[i].test(n)) return i; return CL_ORDER.length; }
  function clIndex(g) {                                                                    // aliases by position; the Abell / ACO cluster of each SZ / X-ray cluster and back
    if (g.clIx) return g.clIx;
    var D = (g.sky && g.sky.dso) || {}, al = {}, pk = function (gr, ra, dec) { return gr + ' ' + ra.toFixed(4) + ' ' + dec.toFixed(4); };
    (g.names || []).forEach(function (x) { if (x[3] === 'sz' || x[3] === 'cl') (al[pk(x[3], x[1], x[2])] = al[pk(x[3], x[1], x[2])] || []).push(x[0]); });
    var cl = D.cl || [], sz = D.sz || [], band = {}, sz2cl = {}, cl2sz = {}, byName = {};
    cl.forEach(function (o) { var b = Math.floor(o[2] * 10); (band[b] = band[b] || []).push(o); byName[o[0]] = o; });
    sz.forEach(function (o) {                                                              // the Abell / ACO name in the cluster's own aliases (MCXC lists them)
      (al[pk('sz', o[1], o[2])] || []).some(function (n) { var c = byName[n]; if (c && !cl2sz[n]) { sz2cl[o[0]] = { o: c, d: 0, name: 1 }; cl2sz[n] = { o: o, d: 0, name: 1 }; return true; } });
    });
    sz.forEach(function (o) {
      if (sz2cl[o[0]]) return;
      var best = null, bd = 1e9, cd = Math.cos(o[2] * D2R), b0 = Math.floor(o[2] * 10);
      for (var b = b0 - 1; b <= b0 + 1; b++) (band[b] || []).forEach(function (c) {
        var dx = ((c[1] - o[1] + 540) % 360 - 180) * cd, dy = c[2] - o[2], d = Math.sqrt(dx * dx + dy * dy) * 60; if (d > 3) return;
        var z1 = o[10], z2 = c[10], both = typeof z1 === 'number' && typeof z2 === 'number';
        if (both ? Math.abs(z1 - z2) > 0.02 * (1 + z2) : d > 2) return;
        if (d < bd) { bd = d; best = c; }
      });
      if (best && (!cl2sz[best[0]] || !cl2sz[best[0]].name && cl2sz[best[0]].d > bd)) { if (cl2sz[best[0]]) delete sz2cl[cl2sz[best[0]].o[0]]; sz2cl[o[0]] = { o: best, d: bd }; cl2sz[best[0]] = { o: o, d: bd }; }
    });
    return (g.clIx = { al: al, pk: pk, sz2cl: sz2cl, cl2sz: cl2sz });
  }
  // redMaPPer name -> { o, grp } of the SZ / X-ray or Abell / ACO cluster that has it as an alias (python/eusurvey/clusters.py: the nearest within 1.5', z agreeing)
  function rmLinks(g) {
    if (g.rmLk) return g.rmLk;
    var D = (g.sky && g.sky.dso) || {}, at = {}, L = {};
    ['sz', 'cl'].forEach(function (gr) { (D[gr] || []).forEach(function (o) { at[gr + ' ' + o[1].toFixed(4) + ' ' + o[2].toFixed(4)] = { o: o, grp: gr }; }); });
    (g.names || []).forEach(function (x) { if ((x[3] === 'sz' || x[3] === 'cl') && x[0].slice(0, 4) === 'RM J') { var t = at[x[3] + ' ' + x[1].toFixed(4) + ' ' + x[2].toFixed(4)]; if (t) L[x[0]] = t; } });
    return (g.rmLk = L);
  }
  function rmNames(g, o) {                                                                  // a redMaPPer cluster: its WHL name, and the names of the same SZ / X-ray or Abell cluster
    var k = 'rm ' + o.name, c = (g.clNm = g.clNm || {})[k]; if (c) return c;
    var own = [o.name].concat(o.rm && o.rm[5] ? ['WHL J' + o.rm[5]] : []), t = rmLinks(g)[o.name], by = [], d = null;
    if (t) {
      var cn = clNames(g, { grp: t.grp, name: t.o[0], ra: t.o[1], dec: t.o[2] }); by = [cn.name].concat(cn.aka).filter(function (n) { return own.indexOf(n) < 0; });
      var dx = ((t.o[1] - o.ra + 540) % 360 - 180) * Math.cos(o.dec * D2R), dy = t.o[2] - o.dec; d = Math.sqrt(dx * dx + dy * dy) * 60;
    }
    return (g.clNm[k] = { name: o.name, aka: by.concat(own.slice(1)), by: by, d: d });
  }
  // {name: the one to show, aka: [other names], by: the name that came by position, d: its distance (arcmin)} of a cluster object (o.grp sz, cl or rm)
  function clNames(g, o) {
    if (o.grp === 'rm') return rmNames(g, o);
    if (o.grp !== 'sz' && o.grp !== 'cl') return null;
    var I = clIndex(g), k = o.grp + ' ' + o.name, c = (g.clNm = g.clNm || {})[k]; if (c) return c;
    var all = [o.name].concat(I.al[I.pk(o.grp, o.ra, o.dec)] || []), m = o.grp === 'sz' ? I.sz2cl[o.name] : I.cl2sz[o.name], by = [];
    if (m) { by = [m.o[0]].concat(I.al[I.pk(o.grp === 'sz' ? 'cl' : 'sz', m.o[1], m.o[2])] || []); all = all.concat(by); }
    var seen = {}, L = [], own = {};
    all.forEach(function (n) { clFull(n).forEach(function (f) { if (!seen[f]) { seen[f] = 1; L.push(f); } }); });
    [o.name].concat(I.al[I.pk(o.grp, o.ra, o.dec)] || []).forEach(function (n) { clFull(n).forEach(function (f) { own[f] = 1; }); });
    by = m && !m.name ? L.filter(function (f) { return !own[f]; }) : [];                        // names that came by position only
    L.sort(function (a, b) { return clRank(a) - clRank(b); });
    return (g.clNm[k] = { name: L[0] || (o.name === 'Simbad' ? 'MCXC cluster (no name in the data)' : o.name), aka: L.slice(1), by: by, d: m ? m.d : null });
  }
  // is the object shown? cluster catalogue / star list chosen under Sources, and the filters; noCat: filters only
  P._srcKeep = function (g, grp, o, noCat) {
    var f = g.flt;
    if (!g.layers[grp === 'sz' || grp === 'rm' ? 'cl' : grp]) return true;                                     // source not ticked: its menu and filters are hidden and off
    if (grp === 'std') { var v = noCat ? '' : g.stdSel.value; return (!v || o[0].slice(-v.length - 2) === '(' + v + ')') && (!f || within(o[3], f.smin, f.smax)); }
    if (grp !== 'cl' && grp !== 'sz' && grp !== 'rm') return true;
    if (f && !(within(o[10], f.zmin, f.zmax) && within(o[11], f.mmin, f.mmax) && within(grp === 'rm' ? o[13] : null, f.lmin, f.lmax))) return false;
    var c = noCat ? '' : g.clSel.value; if (!c) return true;
    if (c === 'rm' || grp === 'rm') return c === 'rm' && grp === 'rm';
    if (c === 'opt') return grp === 'cl';
    if (c === 'abell' || c === 'aco') return grp === 'cl' && (parseInt(o[0].slice(4), 10) <= 2712) === (c === 'abell');      // Abell (1958): 1-2712; ACO (1989) adds 2713-4076 and the supplement S
    var i = (g.cats || []).indexOf(c); return i >= 0 && !!((o[12] >> i) & 1);
  };
  P._clMenu = function (g) {                                                               // cluster catalogues, by kind; the SZ and X-ray ones as listed in the data file
    var S = g.clSel, cur = S.value, G = {}; S.textContent = ''; var o0 = el('option', '', S, 'All catalogues'); o0.value = '';
    function add(kind, val, name, title) { var p = G[kind]; if (!p) { p = G[kind] = el('optgroup', '', S); p.label = kind; } var o = el('option', '', p, name); o.value = val; if (title) o.title = title; }
    add('Optical', 'opt', 'Abell + ACO'); add('Optical', 'abell', 'Abell', 'Abell (1958), numbers 1 to 2712'); add('Optical', 'aco', 'ACO', 'Abell, Corwin & Olowin (1989): southern clusters 2713 to 4076 and the supplement S'); add('Optical', 'rm', 'redMaPPer (SDSS)', 'redMaPPer, SDSS DR8 (Rykoff et al. 2014, 2016): 26,111 clusters with richness \u03bb');
    (g.cats && g.cats.length ? g.cats : Object.keys(CL_KIND)).forEach(function (c) { if (c !== 'ACO') add(CL_KIND[c] || 'Other', c, c); });
    S.value = cur; if (S.selectedIndex < 0) S.value = '';
  };
  P._srcSub = function (g) {                                                               // menus and filters of the ticked sources; without the tick neither has an effect (tile list)
    if (g.clSel) g.clSel.parentNode.style.display = g.layers.cl ? '' : 'none'; if (g.stdSel) g.stdSel.parentNode.style.display = g.layers.std ? '' : 'none';
    if (g.fcl) { g.fcl.style.display = g.layers.cl ? '' : 'none'; g.fst.style.display = g.layers.std ? '' : 'none'; if (!g.layers.cl) g.clCnt.style.display = 'none'; }
    if (g.twRes && FILT[g.twRes.cls]) this._globeTilesList(g, g.twRes.cls);
  };
  // the lock of the sources: closed, a choice in their menus (a stream, a dwarf, a GW event) does not turn or zoom the globe; by hand it moves as always
  P._lockUI = function (g) {
    var self = this, b = g.lockBt = el('button', 'eus-lock', g.src), NS = 'http://www.w3.org/2000/svg', d = g.src.ownerDocument, sv = d.createElementNS(NS, 'svg'), sh = d.createElementNS(NS, 'path'), bd = d.createElementNS(NS, 'rect');
    b.type = 'button'; sv.setAttribute('viewBox', '0 0 12 14'); sv.setAttribute('width', '11'); sv.setAttribute('height', '13');
    bd.setAttribute('x', 1); bd.setAttribute('y', 6); bd.setAttribute('width', 10); bd.setAttribute('height', 7.5); bd.setAttribute('rx', 1.5); bd.setAttribute('fill', 'currentColor');
    sh.setAttribute('fill', 'none'); sh.setAttribute('stroke', 'currentColor'); sh.setAttribute('stroke-width', '1.6'); sv.appendChild(sh); sv.appendChild(bd); b.appendChild(sv);
    function set(on) {
      g.lock = on; lsSet('eus-src-lock', on); b.classList.toggle('eus-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      sh.setAttribute('d', on ? 'M3.2 6V4.2a2.8 2.8 0 0 1 5.6 0V6' : 'M3.2 6V4.2a2.8 2.8 0 0 1 5.6 0V3.6');
      sh.setAttribute('transform', on ? '' : 'translate(4.6 -1.2)');
      b.title = on ? 'Locked: choosing a stream, dwarf or GW event in the menus leaves the view as it is. Click to unlock' : 'Unlocked: choosing a stream, dwarf or GW event in the menus turns the globe to it. Click to lock the view';
      b.setAttribute('aria-label', on ? 'View locked for the source menus' : 'View follows the source menus');
    }
    b.addEventListener('click', function (e) { e.preventDefault(); set(!g.lock); });
    set(!!lsGet('eus-src-lock', false));
  };
  P._srcPick = function (g) { this._globeDraw(); if (g.twRes && FILT[g.twRes.cls]) this._globeTilesList(g, g.twRes.cls); };
  function propsTxt(g, o) {                                                                                // ' · z 0.52 · M500 6.0e14 Msun · SPT-SZ, PSZ2'
    var p = []; if (o.dw) p.push(dwText(o.dw));
    if (o.rm) {                                                                              // redMaPPer: z_lambda, the spectroscopic z of the central galaxy, richness
      if (typeof o.rm[2] === 'number') p.push('z\u03bb ' + o.rm[2] + (typeof o.rm[3] === 'number' ? ' \u00b1 ' + o.rm[3] : ''));
      if (typeof o.rm[4] === 'number') p.push('spec. z ' + o.rm[4] + ' (central galaxy)');
      if (typeof o.rm[0] === 'number') p.push('richness \u03bb ' + o.rm[0] + (typeof o.rm[1] === 'number' ? ' \u00b1 ' + o.rm[1] : ''));
    } else if (typeof o.z === 'number') p.push('z ' + o.z);
    if (typeof o.M === 'number') p.push('M500 ' + o.M.toFixed(o.M < 10 ? 2 : 1) + '\u00d710\u00b9\u2074 M\u2609');
    if (o.cats && g && g.cats) { var n = g.cats.filter(function (c, i) { return (o.cats >> i) & 1; }); if (n.length) p.push(n.join(', ')); }
    return p.length ? ' \u00b7 ' + p.join(' \u00b7 ') : '';
  }
  function deg5(v) { return String(+v.toFixed(5)); }                                                   // decimal degrees: the digits the catalogue has, at most 5 (0.04 arcsec)
  function posTxt(ra, dec) { return deg5(ra) + ', ' + (dec >= 0 ? '+' : '') + deg5(dec); }                  // ASCII minus
  // copy text to the clipboard (async API, else a hidden textarea); callback(ok)
  function clip(win, txt, done) {
    var d = (win || root).document;
    function old() {
      var ta = d.createElement('textarea'), ok = false; ta.value = txt; ta.style.cssText = 'position:fixed;left:-999px;top:0'; d.body.appendChild(ta); ta.select();
      try { ok = d.execCommand('copy'); } catch (e) { ok = false; } ta.remove(); done(ok);
    }
    try { if ((win || root).navigator.clipboard) return (win || root).navigator.clipboard.writeText(txt).then(function () { done(true); }, old); } catch (e) { /* fall through */ }
    old();
  }
  function copyIcon(parent) {
    var NS = 'http://www.w3.org/2000/svg', s = parent.ownerDocument.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 12 12'); s.setAttribute('width', '12'); s.setAttribute('height', '12');
    [[4, 1, 7, 8], [1, 3.5, 7, 7.5]].forEach(function (r) { var e = parent.ownerDocument.createElementNS(NS, 'rect'); e.setAttribute('x', r[0]); e.setAttribute('y', r[1]); e.setAttribute('width', r[2]); e.setAttribute('height', r[3]); e.setAttribute('rx', 1); e.setAttribute('fill', '#0e141b'); e.setAttribute('stroke', 'currentColor'); parent.appendChild(s); s.appendChild(e); });
    return s;
  }
  function hasNed(grp) { return grp === 'gal' || grp === 'cl' || grp === 'sz' || grp === 'rm' || grp === 'hcg' || grp === 'arp'; }
  // nearest drawn star / deep-sky object within 7 px -> { name, kind, ra, dec, mag }
  P._globeObj = function (g, x, y) {
    var best = 49, hit = null, S = g.stars;
    (g.objs || []).forEach(function (o) { var d = (o[0] - x) * (o[0] - x) + (o[1] - y) * (o[1] - y); if (d < best) { best = d; hit = o; } });
    if (!hit) return null;
    if (hit[2] === 0) return { name: 'HIP ' + S.hip[hit[3]], kind: 'star', ra: S.ra[hit[3]] * R2D, dec: Math.asin(S.sd[hit[3]]) * R2D, mag: S.mag[hit[3]], src: 0 };
    return { name: hit[3][0], kind: DSO_LABEL[hit[4]], grp: hit[4], ra: hit[3][1], dec: hit[3][2], mag: hit[3][3], z: hit[3][10], M: hit[3][11], cats: hit[3][12], dw: hit[3].dw, rm: hit[4] === 'rm' ? hit[3].slice(13, 19) : undefined, src: hit[3] };
  };
  // popup at the selected object's symbol: name, coordinates (selectable), links to SIMBAD / NED. Closes when the selection goes (a click elsewhere).
  P._globeObjPopup = function (g) {
    var self = this, o = g.selObj, pp = g.pp; if (!o) return; pp.textContent = '';
    g.ppObj = o;
    if (o.kind === 'area') {                                                                 // observations of other missions and gravitational-wave regions at the click, the newest first
      var P = this._misProgs(g, o.mis), np = Math.min(P.length, 5), nw = Math.min(o.gws.length, Math.max(1, 5 - np));
      P.slice(0, np).forEach(function (x) { el('b', '', pp, x.name); el('div', '', pp, x.txt); if (x.link) linkRow(el('div', '', pp), [x.link]); });
      if (P.length > np) el('div', '', pp, '\u2026 and ' + (P.length - np) + ' more here: zoom in, or switch missions off');
      o.gws.slice(0, nw).forEach(function (e) {
        el('b', '', pp, e.gwtc || e.id); gwDetails(e).forEach(function (t) { el('div', '', pp, t); }); var he = self._gwHeatAt(g, e, o.ra, o.dec); if (he) el('div', '', pp, 'At this position: ' + (he.r ? he.r + ', ' : '') + gwProb(he.p)); gwLinks(el('div', '', pp), e);
      });
      if (o.gws.length > nw) el('div', '', pp, '\u2026 and ' + (o.gws.length - nw) + ' more GW events here: choose one in the GW menu');
      (o.nb || []).slice(0, 4).forEach(function (h) {                                       // streams and dwarfs
        var x = h.s || h.d, L = bibLink(x.bib), K = []; el('b', '', pp, x.name + (h.s ? ' (stellar stream)' : ' (dwarf galaxy)')); el('div', '', pp, nbText(h));
        if (h.d && x.ned) K.push(['NED', nedHref(x.ned), 'NASA/IPAC Extragalactic Database']); if (L) K.push(L.concat([h.s ? 'Paper with this track (' + x.ref + ')' : 'Paper with the size and shape used here'])); linkRow(el('div', '', pp), K);
      });
      if ((o.nb || []).length > 4) el('div', '', pp, '\u2026 and ' + (o.nb.length - 4) + ' more streams here: ' + o.nb.slice(4).map(function (h) { return (h.s || h.d).name; }).join(', '));
      return;
    }
    var cn = !o.coords && clNames(g, o);
    if (!o.coords) el('b', '', pp, cn ? cn.name + (cn.by.indexOf(cn.name) >= 0 ? '\u2020' : '') : o.name);
    if (cn && cn.by.length && !cn.aka.length) el('div', '', pp, '\u2020 the same cluster by position, ' + cn.d.toFixed(1) + "' apart");
    if (cn && cn.aka.length) {                                                               // all its names; those from the cluster at (nearly) the same position marked
      var ak = el('div', '', pp); el('span', '', ak, 'Also known as: ');
      cn.aka.forEach(function (n, i) { if (i) ak.appendChild(document.createTextNode(', ')); var s = el('span', '', ak, n + (cn.by.indexOf(n) >= 0 ? '\u2020' : '')); });
      if (cn.by.length) el('small', '', ak, ' (\u2020 the same cluster by position, ' + cn.d.toFixed(1) + "' apart)");
    }
    if (o.kind && o.kind !== 'target' && !o.coords) el('div', '', pp, o.kind + (o.mag === null || o.mag === undefined ? '' : ' \u00b7 mag ' + (+o.mag).toFixed(1)));
    var pr = propsTxt(g, o); if (pr && !o.coords) el('div', '', pp, pr.slice(3));
    el('span', 'eus-gpc', pp, posTxt(o.ra, o.dec));
    if (!o.noLinks && !o.coords) objLinks(g, el('div', '', pp), cn ? Object.assign({}, o, { name: cn.name }) : o);
  };
  // What was clicked is marked (ring, popup) only while it is shown: live() says whether it still is, checked before every drawing. It ends when the layer is switched off,
  // another event, catalogue or proposal is chosen, or the date goes back before it. Targets of a search have no live(): they stay until the next click.
  P._objLive = function (g, o) {
    var self = this, mark = g.twMark, t = o.src; delete o.src;
    o.live = function () {
      if (t === 0) return g.layers.stars; if (o.dw) return !!g.nbOn.dwarfs; if (mark && g.twMark === mark && mark.objs.some(function (m) { return m[0] === o.name; })) return true;
      return !!g.layers[o.grp] && self._srcKeep(g, o.grp, t);
    };
  };
  P._areaLive = function (g, o) {                                                            // every observation, region and stream in the popup
    var self = this;
    o.live = function () {
      var d = self._misDate(g), S = g.misSel, G = o.gws.length ? self._trGws(g) : [];
      return o.gws.every(function (e) { return G.indexOf(e) >= 0; }) && o.nb.every(function (h) { return g.nbOn[h.s ? 'streams' : 'dwarfs']; }) &&
        o.mis.every(function (it) { var sel = S && self._misInSel(S, it); return g.misOn[it.m] && (S && S.only && S.only[it.m] ? sel : it.t <= d || !!sel); });
    };
  };
  P._selDrop = function (g) { g.selObj = null; g.sel = null; g.selTxt.textContent = ''; };
  P._globePopPlace = function (g) {
    var pp = g.pp; if (!pp) return;
    if (!g.selObj || g.ppObj !== g.selObj || !g.selPos || !g.selPos[2]) { pp.style.display = 'none'; return; }
    pp.style.display = 'block'; pp.style.left = pp.style.top = '0'; var W = g.body.clientWidth, H = g.body.clientHeight, w = pp.offsetWidth, h = pp.offsetHeight, x = g.selPos[0] + 14, y = g.selPos[1] - h / 2;
    if (x + w > W - 4) x = g.selPos[0] - 14 - w;
    pp.style.left = Math.max(2, x) + 'px'; pp.style.top = Math.max(2, Math.min(H - h - 2, y)) + 'px';
  };
  P._globeObjText = function (o) { var cn = clNames(this._gd, o); return (cn ? cn.name + (cn.aka.length ? ' (+' + cn.aka.length + ' more name' + (cn.aka.length > 1 ? 's' : '') + ')' : '') : o.name) + ' \u00b7 ' + o.kind + (o.mag === null || o.mag === undefined ? '' : ' \u00b7 mag ' + (+o.mag).toFixed(1)) + propsTxt(this._gd, o); };
  // ---- lasso (middle button): drag = freehand closed line, clicks = polygon (close by clicking the first vertex, or double-click). The tiles whose centres lie inside
  // are highlighted, listed in the status line and copied blank-separated. Vertices are kept in sky coordinates, so the lasso follows the globe when it is rotated.
  function vec(ra, dec) { var a = ra * D2R, d = dec * D2R, c = Math.cos(d); return [c * Math.cos(a), c * Math.sin(a), Math.sin(d)]; }
  // ---- views and frames. g.mode: 'globe' (orthographic), 'twin' (front and back side by side), 'hammer' (equal-area all-sky);
  // g.frame: 'eq', 'ecl' or 'gal'. g.st.lam / phi are the view centre in that frame; north of the frame is up, east to the left.
  // Everything is drawn through the projector g.P built for each frame: proj(ra, dec) -> [x, y, visible, side], unvec(x, y) -> unit vector (equatorial) or null.
  var FRAMES = {
    eq: { name: 'Equatorial', lon: 'RA', lat: 'Dec', M: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    ecl: { name: 'Ecliptic', lon: '\u03bb', lat: '\u03b2', M: [[1, 0, 0], [0, CE, SE], [0, -SE, CE]] },
    gal: { name: 'Galactic', lon: 'l', lat: 'b', M: [[-0.0548755604, -0.8734370902, -0.4838350155], [0.4941094279, -0.4448296300, 0.7469822445], [-0.8676661490, -0.1980763734, 0.4559837762]] }
  };
  var MODES = { globe: 'Globe', twin: 'Front + back', hammer: 'All sky' }, SQ2 = Math.SQRT2;
  function mulT(M, v) { return [M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2], M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]]; }
  function mul(M, v) { return [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]]; }
  function lonlat(v) { return [((Math.atan2(v[1], v[0]) * R2D) % 360 + 360) % 360, Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D]; }
  // eq (deg) -> frame (deg) and back
  function toFrame(fr, ra, dec) { return lonlat(mul(FRAMES[fr].M, vec(ra, dec))); }
  function fromFrame(fr, lon, lat) { return lonlat(mulT(FRAMES[fr].M, vec(lon, lat))); }
  // the rotation that takes the view basis B (rows: centre, east, north) to A: { k: axis, a: angle }, and a vector turned by it
  function turnOf(B, A) {
    var M = [0, 1, 2].map(function (i) { return [0, 1, 2].map(function (j) { return A[0][i] * B[0][j] + A[1][i] * B[1][j] + A[2][i] * B[2][j]; }); });
    var w = [M[2][1] - M[1][2], M[0][2] - M[2][0], M[1][0] - M[0][1]], c = (M[0][0] + M[1][1] + M[2][2] - 1) / 2, sn = Math.hypot(w[0], w[1], w[2]) / 2, a = Math.atan2(sn, c), k = w;
    if (a < 1e-6) return null;
    if (sn < 1e-3 && c < 0) {                                                              // half a turn: the axis from the symmetric part
      var i = [0, 1, 2].reduce(function (p, q) { return M[q][q] > M[p][p] ? q : p; }); k = [0, 1, 2].map(function (j) { return (M[i][j] + M[j][i]) / 2 + (i === j ? 1 : 0); });
      if (k[0] * w[0] + k[1] * w[1] + k[2] * w[2] < 0) k = k.map(function (x) { return -x; });
    }
    var n = Math.hypot(k[0], k[1], k[2]); return { k: [k[0] / n, k[1] / n, k[2] / n], a: a };
  }
  function turned(v, k, a) {
    var c = Math.cos(a), sn = Math.sin(a), d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - c);
    return [v[0] * c + (k[1] * v[2] - k[2] * v[1]) * sn + k[0] * d, v[1] * c + (k[2] * v[0] - k[0] * v[2]) * sn + k[1] * d, v[2] * c + (k[0] * v[1] - k[1] * v[0]) * sn + k[2] * d];
  }
  // radius that shows the whole sky in a w x h canvas
  function fitR(mode, w, h) { return mode === 'hammer' ? 0.97 * Math.min(w / (4 * SQ2), h / (2 * SQ2)) : mode === 'twin' ? Math.min(w / 4.12, h / 2.06) : 0.48 * Math.min(w, h); }
  // ---- survey containers, in this order, folded except those with open: true (remembered per browser). ms: missions of MISSIONS shown in it; a container with
  // one mission has that mission's checkbox in its header, the others a checkbox for all they contain. A new survey needs an entry here and its checkboxes in g.sec[key].body.
  var SECTIONS = [{ key: 'euclid', name: 'Euclid', col: '#33b89f', open: true }, { key: 'roman', name: 'Roman', col: '#ff8a5c' }, { key: 'jwst', name: 'JWST', col: '#f2b84b', ms: ['jwst'] }, { key: 'hst', name: 'HST', col: '#6fa8ff', ms: ['hst'] },
    { key: 'xmm', name: 'XMM-Newton', col: '#ff6b6b', ms: ['xmm'] }, { key: 'chandra', name: 'Chandra', col: '#b48cff', ms: ['chandra'] }, { key: 'nustar', name: 'NuSTAR', col: '#7ee081', ms: ['nustar'] },
    { key: 'herschel', name: 'Herschel', col: '#ff9ecb', ms: ['herschel'] }, { key: 'spherex', name: 'SPHEREx', col: '#ffd84d' }];
  P._secUI = function (g) {
    var self = this, st = lsGet('eusurvey.sections', {}); g.sec = {};
    SECTIONS.forEach(function (D) {
      if (D.key !== 'euclid' && self.opts.missions === false) return;
      var S = g.sec[D.key] = { def: D, root: el('div', 'eus-sec', g.root), open: st[D.key] !== undefined ? !!st[D.key] : !!D.open }; g.root.insertBefore(S.root, g.leg); S.root.dataset.section = D.key;
      S.head = el('div', 'eus-sech', S.root); S.arrow = el('span', 'eus-seca', S.head); S.arrow.setAttribute('aria-hidden', 'true');
      S.cb = el('input', 'eus-cb', S.head); S.cb.type = 'checkbox'; S.cb.style.setProperty('--c', D.col); S.cb.setAttribute('aria-label', D.name);
      S.btn = el('button', 'eus-sect', S.head, D.name); S.btn.type = 'button'; S.note = el('span', 'eus-secn', S.head); S.body = el('div', 'eus-secb', S.root); el('div', 'eus-sech2', S.body, D.name).style.color = D.col;      // the title is only shown when the body stands apart from its header (see _globeLayout)
      S.area = el('div', 'eus-gpar eus-secar', S.body); S.area.style.display = 'none';
      S.body.dataset.section = D.key; S.single = !!(D.ms && D.ms.length === 1);
      function fold() { S.root.classList.toggle('eus-open', S.open); S.body.classList.toggle('eus-open', S.open); S.arrow.textContent = S.open ? g.side ? '\u25c2' : '\u25be' : '\u25b8'; S.btn.setAttribute('aria-expanded', String(S.open)); }
      S.setOpen = function (o) { S.open = o; fold(); var m = lsGet('eusurvey.sections', {}); m[D.key] = o; lsSet('eusurvey.sections', m); if (o) self._secLoad(g, S); self._secSync(g); if (g.secSide) g.secSide(o ? S : null); }; S.fold = fold;
      S.head.addEventListener('click', function (e) { if (e.target !== S.cb) S.setOpen(!S.open); }); fold(); self._areaLoad(g);
      if (S.single) return;
      S.cb.title = 'Switch everything in ' + D.name + ' off, and back on as it was';
      S.cb.addEventListener('change', function () {                                          // anything on: all off, remembered; else what was on before (or all)
        var all = self._secBoxes(S), on = all.filter(function (b) { return b.checked; }), want = on.length ? [] : S.last && S.last.length ? S.last : all; if (on.length) S.last = on;
        g.hold = true; try { all.forEach(function (b) { if (b.checked !== (want.indexOf(b) >= 0)) b.click(); }); } finally { g.hold = false; }
        self._secSync(g); self._globeDraw();
      });
    });
  };
  // the sky area that each spacecraft has observed by the date (data/area.json, python/eusurvey/skyarea.py), as a line in its container
  P._areaLoad = function (g) {
    var self = this; if (g.areaP) return;
    g.areaP = dfetch(this, dataDir(this) + 'area.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) { g.area = j; self._areaText(g); }).catch(function () { /* no line then */ });
  };
  P._areaText = function (g) {
    var A = g.area; if (!A || !g.sec) return; var d = this._misDate(g), real = Date.now();
    function num(a) { return a >= 1000 ? Math.round(a).toLocaleString('en-US') : a >= 100 ? a.toFixed(0) : a >= 10 ? a.toFixed(1) : a.toFixed(2); }
    function pct(a) { var p = 100 * a / A.sky; return (p >= 10 ? p.toFixed(1) : p >= 1 ? p.toFixed(2) : p >= 0.1 ? p.toFixed(3) : p.toFixed(4)) + '% of the sky'; }
    for (var k in g.sec) {
      var S = g.sec[k], M = A.missions[k], txt = '', tip = ''; if (!S.open || !M) continue;
      if (M.planned) { txt = 'Planned area: ' + num(M.planned) + ' deg\u00b2, ' + pct(M.planned); tip = 'Area inside the outer envelopes of the planned surveys'; }
      else {
        var T = M.t, n = T.length, t = d / 86400000 + 40587, a, i = 0, j = n - 1;
        if (t <= T[0]) a = 0; else if (t >= T[j]) a = M.deg2[j]; else { while (j - i > 1) { var h = i + j >> 1; if (T[h] <= t) i = h; else j = h; } a = M.deg2[i] + (M.deg2[j] - M.deg2[i]) * (t - T[i]) / (T[j] - T[i]); }
        var iso = new Date(mjdMs(Math.min(t, T[n - 1]))).toISOString().slice(0, 10), fut = M.plan && d > real + 86400000;
        txt = (fut ? 'Planned by ' : 'Observed by ') + iso + ': ' + (a < 0.005 ? 'nothing yet' : num(a) + ' deg\u00b2, ' + pct(a));
        tip = 'Sky area with at least one ' + (M.plan ? 'pointing of the reference survey' : 'observation, with any instrument') + '; overlaps are counted once';
      }
      if (S.area.textContent !== txt) { S.area.textContent = txt; S.area.title = tip; } S.area.style.display = '';
    }
  };
  P._euclidOn = function (g) {                                                              // the header checkbox of Euclid: any of its parts on
    var S = g.sec && g.sec.euclid; return !S || this._secBoxes(S).some(function (b) { return b.checked && !/^DR\d/.test(b.dataset.parent || ''); });
  };
  P._secBoxes = function (S) { return [].filter.call(S.body.querySelectorAll('input.eus-cb'), function (b) { return !/^rsd-planned/.test(b.dataset.layer || ''); }); };      // without the boxes that only change how the others are drawn
  P._secLoad = function (g, S) {                                                           // an unfolded container loads its data (a second call does nothing); nothing is switched on
    var self = this; if (!g.mis) return;
    if (S.def.key === 'roman') this._romanLoad(g); if (S.def.key === 'spherex') this._sphLoad(g); (S.def.ms || []).forEach(function (m) { self._misLoad(g, m); });
  };
  P._secSync = function (g) {                                                              // header checkboxes and counts; called with every redraw
    this._areaText(g);
    for (var k in g.sec || {}) {
      var S = g.sec[k], txt = '';
      if (!S.single) {
        var all = this._secBoxes(S).filter(function (b) { return !/^DR\d/.test(b.dataset.parent || ''); }), n = all.filter(function (b) { return b.checked; }).length;      // the releases are not counted: they choose among the surveys' tiles
        S.cb.checked = n > 0;
        if (k === 'euclid' && g.euWas !== n > 0) { g.euWas = n > 0; if (!n && g.sel) { g.sel = null; g.selTxt.textContent = ''; } if (g.rsd) this._rsdNowText(g); }      // off: no 'Euclid now' line, icon or selected tile
        if (n && !S.open) txt = n + ' on';
      }
      if ((S.def.ms || []).some(function (m) { return g.mis && g.mis[m] && !g.mis[m].ok; })) txt = 'loading \u2026'; else if (S.err) txt = 'not available';
      if (S.note.textContent !== txt) S.note.textContent = txt;
    }
  };
  P._viewUI = function (g) {
    var self = this, row = g.viewRow = el('div', 'eus-gpar eus-gview', g.root); g.root.insertBefore(row, g.par);
    function fld(name) { var w = el('label', 'eus-gvf', row); el('b', 'eus-gmh', w, name); return el('select', 'eus-gsel2', w); }
    g.mode = MODES[this.opts.view] ? this.opts.view : 'globe'; g.frame = FRAMES[this.opts.frame] ? this.opts.frame : 'eq';
    var sm = g.modeSel = fld('View'); Object.keys(MODES).forEach(function (k) { var o = el('option', '', sm, MODES[k]); o.value = k; }); sm.value = g.mode; sm.dataset.view = 'mode';
    var sf = g.frameSel = fld('Frame'); Object.keys(FRAMES).forEach(function (k) { var o = el('option', '', sf, FRAMES[k].name); o.value = k; }); sf.value = g.frame; sf.dataset.view = 'frame';
    var sp = el('div', 'eus-gvf', row), sr = el('span', 'eus-gslew', sp), rb = {}; sp.insertBefore(el('b', 'eus-gmh', null, 'Slew to'), sr);
    sp.title = 'Pole: centred on the nearer pole of the frame (front + back: north left, south right). Equator: centred on the equator at the current meridian (front + back: opposite sides)';
    sr.setAttribute('role', 'radiogroup'); sr.setAttribute('aria-label', 'Slew to'); var nm = 'eus-slew-' + Math.random().toString(36).slice(2);
    [['polar', 'Pole'], ['equatorial', 'Equator']].forEach(function (P2) {
      var lb = el('label', 'eus-gp', sr), b = rb[P2[0]] = el('input', 'eus-cb eus-rb', lb); b.type = 'radio'; b.name = nm; b.value = P2[0]; b.dataset.view = 'slew-' + P2[0]; b.style.setProperty('--c', '#8fa3b8'); el('span', '', lb, P2[1]);
      b.addEventListener('change', function () { if (b.checked) self.preset(b.value); });
    });
    g.presetSel = { get value() { return rb.polar.checked ? 'polar' : rb.equatorial.checked ? 'equatorial' : ''; }, set value(v) { rb.polar.checked = v === 'polar'; rb.equatorial.checked = v === 'equatorial'; } };      // neither once the sky is turned by hand
    var tw = g.twinCtl = el('span', 'eus-gtwin', row);
    var ll = el('label', 'eus-gp', tw), lc = el('input', 'eus-cb', ll); lc.type = 'checkbox'; lc.checked = true; lc.dataset.view = 'link'; lc.style.setProperty('--c', '#8fa3b8'); el('span', '', ll, 'Linked globes');
    ll.title = 'Linked globes: the right globe always shows the far side of the left one, and both turn together';
    lc.addEventListener('change', function () { g.link = lc.checked; if (!lc.checked) g.st2 = { lam: (g.st.lam + Math.PI) % (2 * Math.PI), phi: -g.st.phi, R: g.st.R }; self._globeDraw(); });
    tw.style.display = g.mode === 'twin' ? '' : 'none';
    sm.addEventListener('change', function () { self.view({ mode: sm.value }); });
    sf.addEventListener('change', function () { self.view({ frame: sf.value }); });
  };
  P._globeFitR = function (g) { return fitR(g.mode || 'globe', g.cv.clientWidth || 400, g.cv.clientHeight || 400); };
  // the globes to draw: one, or two side by side (twin: left = g.st, right = g.st2, or the far side of the left one while they are linked)
  P._globePasses = function (g, w, h) {
    if (g.mode !== 'twin') return [this._globeProj(g, w, h)];
    var s = g.st, s2 = g.link !== false ? { lam: (s.lam + Math.PI) % (2 * Math.PI), phi: -s.phi, R: s.R, turn: s.turn } : (g.st2 = g.st2 || { lam: (s.lam + Math.PI) % (2 * Math.PI), phi: -s.phi, R: s.R });
    if (!s2.R) s2.R = s.R;
    return [this._globeProj(g, w, h, { st: s, cx: w / 4, x0: 0, x1: w / 2 }), this._globeProj(g, w, h, { st: s2, cx: 3 * w / 4, x0: w / 2, x1: w, back: true })];
  };
  P._passAt = function (g, x) { var P0 = g.Ps; if (!P0) return g.P; for (var i = 0; i < P0.length; i++) if (x >= P0[i].x0 && x < P0[i].x1) return P0[i]; return P0[P0.length - 1]; };
  P._globeProj = function (g, w, h, pass) {
    pass = pass || {};
    var s = pass.st || g.st, R = s.R || g.st.R, mode = g.mode || 'globe', fr = g.frame || 'eq', M = FRAMES[fr].M, cx = pass.cx != null ? pass.cx : w / 2, cy = h / 2;
    var cl0 = Math.cos(s.lam), sl0 = Math.sin(s.lam), sp = Math.sin(s.phi), cp = Math.cos(s.phi);
    var C = [cp * cl0, cp * sl0, sp], E = [-sl0, cl0, 0], N = [-sp * cl0, -sp * sl0, cp], T = s.turn;           // view centre, east, north (frame)
    if (T) { C = turned(C, T.k, T.a); E = turned(E, T.k, T.a); N = turned(N, T.k, T.a); }             // on the way to a new frame (P.view)
    var hy = mode === 'hammer' ? (g.st.hy || 0) : 0;
    function pv(v) {                                                                    // frame unit vector -> [x, y, visible, side]
      var X = v[0], Y = v[1], Z = v[2];
      if (mode === 'hammer') {
        var zn = Math.max(-1, Math.min(1, X * N[0] + Y * N[1] + Z * N[2])), dl = Math.atan2(X * E[0] + Y * E[1] + Z * E[2], X * C[0] + Y * C[1] + Z * C[2]), cb = Math.sqrt(1 - zn * zn), D = Math.sqrt(1 + cb * Math.cos(dl / 2));
        return [cx - R * 2 * SQ2 * cb * Math.sin(dl / 2) / D, cy + hy - R * SQ2 * zn / D, true, dl, zn];      // oblique Hammer: the view centre (lam, phi) in the middle
      }
      var ve = X * E[0] + Y * E[1] + Z * E[2], vn = X * N[0] + Y * N[1] + Z * N[2], vc = X * C[0] + Y * C[1] + Z * C[2];
      return [cx - R * ve, cy - R * vn, vc > 0, 0];
    }
    function proj(ra, dec) { var v = vec(ra, dec); return pv(fr === 'eq' ? v : mul(M, v)); }
    function projF(lon, lat) { return pv(vec(lon, lat)); }
    function pve(x, y, z) { var v = [x, y, z]; return pv(fr === 'eq' ? v : mul(M, v)); }           // equatorial unit vector
    function unvec(x, y) {                                                              // screen -> equatorial unit vector, or null off the sky
      var v;
      if (mode === 'hammer') {
        var X = (cx - x) / R, Y = (cy + hy - y) / R; if (X * X / 8 + Y * Y / 2 > 1) return null;
        var z = Math.sqrt(Math.max(0, 1 - X * X / 16 - Y * Y / 4)), dl = 2 * Math.atan2(z * X, 2 * (2 * z * z - 1)), sb = Math.max(-1, Math.min(1, z * Y)), cb = Math.sqrt(1 - sb * sb);
        var a = cb * Math.cos(dl), e = cb * Math.sin(dl); v = [a * C[0] + e * E[0] + sb * N[0], a * C[1] + e * E[1] + sb * N[1], a * C[2] + e * E[2] + sb * N[2]];
      } else {
        var xs = (cx - x) / R, ys = (cy - y) / R, r2 = xs * xs + ys * ys; if (r2 >= 1) return null;
        var zc = Math.sqrt(1 - r2); v = [xs * E[0] + ys * N[0] + zc * C[0], xs * E[1] + ys * N[1] + zc * C[1], xs * E[2] + ys * N[2] + zc * C[2]];
      }
      return fr === 'eq' ? v : mulT(M, v);
    }
    // a quad (or segment) is drawn only when it does not straddle the seam of the all-sky map
    function quadOk(f) {
      for (var i = 0; i < f.length; i++) if (!f[i]) return false;
      if (mode === 'hammer') { for (i = 1; i < f.length; i++) if (Math.abs(f[i][3] - f[0][3]) > 1.5) return false; }
      return true;
    }
    function jump(a, b) { return mode === 'hammer' && Math.abs(a[3] - b[3]) > 1.5; }
    function ham(dl, lat) { var cb = Math.cos(lat), D = Math.sqrt(1 + cb * Math.cos(dl / 2)); return [cx - R * 2 * SQ2 * cb * Math.sin(dl / 2) / D, cy + hy - R * SQ2 * Math.sin(lat) / D]; }   // all-sky map: view longitude and latitude (rad) -> screen
    function limb(ctx) {
      ctx.beginPath();
      if (mode === 'hammer') ctx.ellipse(cx, cy + hy, 2 * SQ2 * R, SQ2 * R, 0, 0, 6.2832);
      else ctx.arc(cx, cy, R, 0, 6.2832);
    }
    var vw = mode === 'twin' ? w / 2 : w, fit = fitR(mode, w, h);
    var fov = mode === 'hammer' ? Math.min(360, 180 * fit / R) : (2 * Math.asin(Math.min(1, (Math.min(vw, h) / 2) / R))) * R2D;
    var cull = mode === 'hammer' ? { v: [0, 0, 1], cos: -2 } : { v: fr === 'eq' ? C : mulT(M, C), cos: Math.cos(Math.asin(Math.min(1, Math.hypot(vw, h) / 2 / R))) - 0.002 };
    var cen = fromFrame(fr, s.lam * R2D, s.phi * R2D);
    var wide = mode === 'hammer' ? (w / 2 >= 2 * SQ2 * R ? 360 : 8 * Math.asin(w / 8 / R) * R2D) : fov;      // degrees across, as written above the map (all-sky map: across its whole width)
    return { wide: wide, proj: proj, projF: projF, pve: pve, unvec: unvec, quadOk: quadOk, jump: jump, ham: ham, pole: lonlat(fr === 'eq' ? N : mulT(M, N)), limb: limb, fov: fov, fit: fit, cull: cull, mode: mode, frame: fr, fast: mode === 'globe' && fr === 'eq' && !T, basis: [C, E, N].map(function (v) { return fr === 'eq' ? v : mulT(M, v); }),
      cx: cx, cy: cy, R: R, w: w, h: h, cen: cen, st: s, x0: pass.x0 || 0, x1: pass.x1 != null ? pass.x1 : w, back: !!pass.back, ortho: mode !== 'hammer' };
  };
  P._globeUnproj = function (g, x, y) {                  // screen -> [ra, dec] (degrees), else null
    var P0 = this._passAt(g, x), v = P0 && P0.unvec(x, y); return v ? lonlat(v) : null;
  };
  // ---- ruler (right button, dragged): the great circle between two points and its length. Kept in sky coordinates until the next click
  function angTxt(a) { a *= R2D; return a >= 10 ? a.toFixed(2) + '\u00b0' : a >= 1 ? a.toFixed(3) + '\u00b0' : a * 60 >= 1 ? (a * 60).toFixed(2) + '\u2032' : (a * 3600).toFixed(1) + '\u2033'; }
  P._rulerMove = function (g, e) {
    var p = this._lassoXY(g, e), d = g.ruD; if (!d.moved && Math.hypot(p[0] - d.x, p[1] - d.y) <= 4) return;
    if (!d.moved) { d.moved = true; g.ru = null; d.a = this._globeUnproj(g, d.x, d.y); g.tip.style.display = 'none'; } if (!d.a) return;
    var q = this._globeUnproj(g, p[0], p[1]); if (q) g.ru = { a: d.a, b: q }; this._globeDraw();              // beside the sky: the last point on it
  };
  P._rulerDraw = function (g, ctx, w, h) {
    var r = g.ru; if (!r) return; var a = vec(r.a[0], r.a[1]), b = vec(r.b[0], r.b[1]), c = cross(a, b), s = Math.hypot(c[0], c[1], c[2]), l = Math.atan2(s, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]), PJ = g.P, pr = null, n = Math.max(1, Math.ceil(l * R2D));
    function end(v) { var q = PJ.pve(v[0], v[1], v[2]); if (q[2]) { ctx.moveTo(q[0] + 3, q[1]); ctx.arc(q[0], q[1], 3, 0, 6.2832); } return q; }
    ctx.save(); ctx.setLineDash([]); ctx.beginPath();
    for (var i = 0; i <= n && s > 1e-12; i++) {
      var t = i / n * l, A = Math.sin(l - t) / s, B = Math.sin(t) / s, q = PJ.pve(A * a[0] + B * b[0], A * a[1] + B * b[1], A * a[2] + B * b[2]);
      if (q[2]) { if (pr && pr[2] && !PJ.jump(pr, q)) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); } pr = q;
    }
    end(a); var e = end(b); ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 4; ctx.stroke(); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6; ctx.stroke();
    if (e[2]) {
      var tx = angTxt(l), x, y; ctx.font = '600 13px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; var tw = ctx.measureText(tx).width + 12; x = e[0] + 14; y = e[1] - 18; if (x + tw > PJ.x1 - 4) x = e[0] - 14 - tw; y = Math.max(14, y);
      ctx.fillStyle = 'rgba(11,17,24,.92)'; ctx.strokeStyle = '#ffffff60'; ctx.lineWidth = 1; ctx.fillRect(x, y - 10, tw, 20); ctx.strokeRect(x, y - 10, tw, 20); ctx.fillStyle = '#ffffff'; ctx.fillText(tx, x + 6, y + 0.5);
    }
    ctx.restore();
  };
  P._lassoXY = function (g, e) { var r = g.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  P._lassoDown = function (g, e) {
    var p = this._lassoXY(g, e); if (!g.ls) g.ls = { pts: [], mode: null, done: false };
    try { g.cv.setPointerCapture(e.pointerId); } catch (x) { /* inactive pointer */ }
    g.ls.down = { x: p[0], y: p[1], moved: false, id: e.pointerId }; g.tip.style.display = 'none';
  };
  P._lassoMove = function (g, e) {
    var ls = g.ls, p = this._lassoXY(g, e), d = ls.down;
    if (d && !d.moved && Math.hypot(p[0] - d.x, p[1] - d.y) > 4) {                   // dragging: freehand, from the press position
      d.moved = true; ls.mode = 'free'; ls.done = false; ls.pts = []; ls.tiles = null; ls.last = null;
      var q0 = this._globeUnproj(g, d.x, d.y); if (q0) { ls.pts.push(q0); ls.last = [d.x, d.y]; }
    }
    if (d && d.moved) { if (!ls.last || Math.hypot(p[0] - ls.last[0], p[1] - ls.last[1]) >= 3) { var q = this._globeUnproj(g, p[0], p[1]); if (q) { ls.pts.push(q); ls.last = p; } } }
    else ls.cur = this._globeUnproj(g, p[0], p[1]);                                    // rubber band of the polygon
    this._globeDraw();
  };
  P._lassoUp = function (g, e) {
    var ls = g.ls; if (!ls || !ls.down) return; var d = ls.down, p = this._lassoXY(g, e); ls.down = null;
    try { g.cv.releasePointerCapture(d.id); } catch (x) { /* not captured */ }
    if (d.moved) { if (ls.pts.length >= 3) return this._lassoFinish(g); g.ls = null; return this._globeDraw(); }
    var q = this._globeUnproj(g, p[0], p[1]); if (!q) return;
    if (ls.done || ls.mode !== 'poly') { ls.pts = []; ls.tiles = null; ls.done = false; ls.mode = 'poly'; }
    if (ls.pts.length >= 3) {                                                        // closing: click on the first vertex, or double-click on the last one
      var f = g.proj(ls.pts[0][0], ls.pts[0][1]), l = g.proj(ls.pts[ls.pts.length - 1][0], ls.pts[ls.pts.length - 1][1]);
      if ((f[2] && Math.hypot(p[0] - f[0], p[1] - f[1]) < 10) || (l[2] && Math.hypot(p[0] - l[0], p[1] - l[1]) < 5)) return this._lassoFinish(g);
    }
    ls.pts.push(q); ls.cur = q; g.selTxt.textContent = 'Lasso: ' + ls.pts.length + ' vertices · click the first vertex (or double-click) to close'; this._globeDraw();
  };
  // is a unit vector inside the closed line? -> test function; null: the line is too large (half the sky or more). Tested in a gnomonic projection about its centre
  P._lassoTest = function (pts) {
    var V = pts.map(function (q) { return vec(q[0], q[1]); }), m = [0, 0, 0];
    V.forEach(function (v) { m[0] += v[0]; m[1] += v[1]; m[2] += v[2]; }); var n = Math.hypot(m[0], m[1], m[2]); if (n < 1e-6) return null;
    m = m.map(function (c) { return c / n; });
    var ex = [-m[1], m[0], 0], ne = Math.hypot(ex[0], ex[1]); ex = ne < 1e-9 ? [1, 0, 0] : [ex[0] / ne, ex[1] / ne, 0];
    var ey = [m[1] * ex[2] - m[2] * ex[1], m[2] * ex[0] - m[0] * ex[2], m[0] * ex[1] - m[1] * ex[0]], cm = 1;
    function gn(v) { var c = v[0] * m[0] + v[1] * m[1] + v[2] * m[2]; cm = Math.min(cm, c); return c > 1e-6 ? [(v[0] * ex[0] + v[1] * ex[1] + v[2] * ex[2]) / c, (v[0] * ey[0] + v[1] * ey[1] + v[2] * ey[2]) / c] : null; }
    var poly = V.map(gn), c0 = cm - 1e-9; if (poly.some(function (q) { return !q; })) return null;
    return function (v) {
      if (v[0] * m[0] + v[1] * m[1] + v[2] * m[2] < c0) return false; var q = gn(v), ins = false;
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > q[1]) !== (poly[j][1] > q[1]) && q[0] < (poly[j][0] - poly[i][0]) * (q[1] - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) ins = !ins;
      return ins;
    };
  };
  P._lassoTiles = function (g, inside) {                                                     // tiles (all enabled surveys) whose centre is inside
    var sky = g.sky, seen = {}, out = []; if (!sky) return out;
    Object.keys(sky.tiles).forEach(function (k) {
      if (!g.off[k]) sky.tiles[k].forEach(function (t) { if (!seen[t[0]] && inside(vec(t[1], t[2]))) { seen[t[0]] = 1; out.push({ id: String(t[0]), t: t, k: k }); } });
    });
    out.sort(function (a, b) { return (+a.id - +b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    return out;
  };
  // everything else that is drawn and lies inside (centres; regions: where they overlap), as groups { label, ids } of identifiers, and one row per item for the table
  P._lassoAll = function (g, pts, inside, tiles) {
    var self = this, G = [], T = [], R = g.rsd, d = this._misDate(g);
    function add(label, ids, what) { var s = {}, u = ids.filter(function (x) { x = String(x); return x !== '' && !s[x] && (s[x] = 1); }); if (u.length) G.push({ label: label, ids: u.map(String), what: what }); }
    function num(a, b) { return a - b || (a < b ? -1 : a > b ? 1 : 0); }
    function day(t) { return isNaN(t) || t == null ? '' : new Date(t).toISOString().slice(0, 19); }
    add('Euclid tiles', tiles.map(function (r) { T.push(['Euclid', 'tile', '', r.id, '', r.k, '', '', r.t[1], r.t[2]]); return r.id; }), 'tile');
    if (R && g.rsdOn.fields) {
      var f = []; for (var i = 0; i < R.f.id.length; i++) if (R.son[R.fsv[i]] && (R.ft[i] <= g.rsdT || g.rsdOn.planned)) {
        var ra = R.fg.cen[2 * i], de = R.fg.cen[2 * i + 1]; if (!inside(vec(ra, de))) continue;
        f.push(R.f.id[i]); T.push(['Euclid', 'observation', '', R.f.id[i], '', (RSD_LABELS[R.surveys[R.f.survey[i]]] || '') + (R.fsv[i] === R.ice ? ' (ice age)' : ''), day(R.t0 + R.ft[i] * 1000), R.ft[i] <= g.rsdT ? 'observed' : 'planned', ra, de]);
      }
      add('Euclid observations', f.sort(num), 'observation');
    }
    var on = this._romanOn(g); if (on) add('Roman planned surveys', g.roman.man.surveys.filter(function (s) {
      if (!(on & (1 << s.bit))) return false; var hit = pts.some(function (p) { return self._romanAt(g, p[0], p[1]) & (1 << s.bit); }) || s.rings.some(function (r) { for (var k = 0; k < r.p.length; k += 2) if (inside(vec(r.p[k], r.p[k + 1]))) return true; return false; });
      if (hit) T.push(['Roman', 'survey', '', s.name, '', '', '', 'planned', '', '']); return hit; }).map(function (s) { return s.name; }), 'survey');
    var by = {}, marks = [], I = g.mis ? this._misShown(g).its : []; I.forEach(function (it) { if (inside(it.c)) (by[it.m] = by[it.m] || []).push(it); });
    Object.keys(by).forEach(function (m) {
      var M = g.mis[m].man, L = by[m].sort(function (a, b) { return num(a.prog, b.prog) || num(a.obs, b.obs) || a.t - b.t; }), seen = {};
      add(M.name + (m === 'jwst' ? ' programs' : ' proposals'), L.map(function (it) { return it.prog || ''; }), 'proposal');
      add(M.name + ' observations', L.map(function (it) { return it.obs === '' ? '' : m === 'jwst' ? it.prog + ':' + it.obs : it.obs; }), 'observation');
      L.forEach(function (it) {
        marks.push(it.c); var p = lonlat(it.c), r = [M.name, 'observation', it.prog || '', it.obs, it.inst, it.tgt, day(it.t), isNaN(it.t) ? 'planned' : it.t <= d ? 'observed' : 'scheduled', p[0].toFixed(5), p[1].toFixed(5)], k = r.join(); if (!seen[k]) { seen[k] = 1; T.push(r); } });
    });
    function src(label, type, list) { add(label, list.map(function (o) { T.push(['', type, '', o[0], '', '', o[3] || '', '', o[1], o[2]]); return o[0]; }), 'source'); }
    src('GRBs', 'GRB', (g.trPts || []).map(function (p) { return p[2]; }).filter(function (x) { return inside(vec(x.ra, x.dec)); }).map(function (x) { return [x.name, x.ra, x.dec]; }));
    src('GW events (region overlaps)', 'GW event', this._trGws(g).filter(function (e) {
      return e.c90 && (pts.some(function (p) { return gwIn(e, p[0], p[1]); }) || e.c90.some(function (r) { for (var k = 0; k < r.length; k += 2) if (inside(vec(r[k], r[k + 1]))) return true; return false; })); }).map(function (e) { return [e.id, '', '', day(e.tm)]; }));
    src('Streams', 'stream', this._nbShown(g, 'streams').filter(function (x) { return x.v.some(inside) || pts.some(function (p) { return self._nbAt(g, p[0], p[1]).some(function (o) { return o.s === x; }); }); }).map(function (x) { return [x.name, '', '']; }));
    var kinds = {}, had = {}; (g.objs || []).forEach(function (o) {                              // deep-sky objects and dwarfs; the stars are background
      if (!o[2] || had[o[4] + o[3][0]] || !inside(vec(o[3][1], o[3][2]))) return; had[o[4] + o[3][0]] = 1; var k = DSO_LABEL[o[4]] || 'object'; (kinds[k] = kinds[k] || []).push(o[3].slice(0, 3)); });
    Object.keys(kinds).forEach(function (k) { src(k.charAt(0).toUpperCase() + k.slice(1).replace(/y( \(|$)/, 'ies$1').replace(/(nebula)( \(|$)/, 'nebulae$2').replace(/(star|cluster|group)( \(|$)/, '$1s$2'), k, kinds[k]); });
    return { groups: G, rows: T, marks: marks };
  };
  P._lassoText = function (A) { return A.groups.length === 1 && A.groups[0].what === 'tile' ? A.groups[0].ids.join(' ') : A.groups.map(function (x) { return x.label + ': ' + x.ids.join(x.what === 'source' || x.what === 'survey' ? ', ' : ' '); }).join('\n'); };      // only tiles: the bare numbers
  P._lassoFinish = function (g) {
    var self = this, ls = g.ls, inside = this._lassoTest(ls.pts); ls.done = true; ls.cur = null; ls.tiles = inside ? this._lassoTiles(g, inside) : []; ls.ids = ls.tiles.map(function (r) { return r.id; });
    var A = ls.all = inside ? this._lassoAll(g, ls.pts, inside, ls.tiles) : { groups: [], rows: [], marks: [] };
    g.sel = null; g.selObj = null; g.selTxt.textContent = inside ? A.groups.length ? '' : 'Lasso: nothing inside' : 'Lasso: too large, at most half of the sky'; this._lassoPanel(g, A);
    this._globeDraw();
    this._emit('selection', { tiles: ls.ids.slice(), groups: A.groups.map(function (x) { return { label: x.label, ids: x.ids.slice() }; }) });
    if (A.groups.length) clip(g.win, this._lassoText(A), function (ok) { self._lassoSay(g, ok ? 'all copied to the clipboard' : 'copying failed: use the buttons'); });
  };
  P._lassoSay = function (g, t) { if (g.lsMsg) g.lsMsg.textContent = t; };
  // the result: one line per kind of identifier with a button that copies only those (separated by blanks), everything at once, or a table (CSV)
  P._lassoPanel = function (g, A) {
    var self = this, p = g.lsPan || (g.lsPan = el('div', 'eus-lsp', g.body)); p.textContent = ''; p.style.display = A.groups.length ? '' : 'none'; if (!A.groups.length) return;
    var h = el('div', 'eus-lsh', p); el('b', '', h, 'Inside the lasso'); g.lsMsg = el('span', 'eus-lsm', h); g.lsMsg.setAttribute('role', 'status');
    var x = el('button', 'eus-lsx', h, '\u00d7'); x.type = 'button'; x.title = 'Close and remove the lasso'; x.setAttribute('aria-label', x.title); x.addEventListener('click', function () { g.ls = null; g.selTxt.textContent = ''; self._globeDraw(); });
    function btn(par, t, title, f) { var b = el('button', 'eus-gqb', par, t); b.type = 'button'; b.title = title; b.addEventListener('click', f); return b; }
    var l = el('div', 'eus-lsl', p); A.groups.forEach(function (G) {
      var r = el('div', 'eus-lsr', l), n = G.ids.length, sep = G.what === 'source' || G.what === 'survey' ? ', ' : ' '; el('span', 'eus-lsk', r, G.label); el('span', 'eus-lsn', r, String(n));
      el('span', 'eus-lsi', r, G.ids.slice(0, 40).join(sep) + (n > 40 ? ' \u2026' : '')); btn(r, 'Copy', 'Copy these ' + n, function () { clip(g.win, G.ids.join(sep), function (ok) { self._lassoSay(g, ok ? G.label + ' copied' : 'copying failed'); }); });
    });
    var b = el('div', 'eus-lsb', p); btn(b, 'Copy all', 'One line per kind', function () { clip(g.win, self._lassoText(A), function (ok) { self._lassoSay(g, ok ? 'all copied to the clipboard' : 'copying failed'); }); });
    btn(b, 'Save table (CSV)', 'One row per tile, observation and source, with target, instrument, date and position', function () {
      var q = [['mission', 'type', 'proposal', 'id', 'instrument', 'target_or_survey', 'date_utc', 'status', 'ra_deg', 'dec_deg']].concat(A.rows).map(function (r) { return r.map(function (v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n') + '\n';
      var D = g.root.ownerDocument, a = D.createElement('a'), u = URL.createObjectURL(new Blob([q], { type: 'text/csv' })); a.href = u; a.download = 'lasso.csv'; D.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 5000); self._lassoSay(g, A.rows.length + ' rows saved');
    });
  };
  P._lassoDraw = function (g, ctx, edge, w, h) {
    var ls = g.ls; if (!ls || !ls.pts.length) return; var self = this;
    if (ls.done && ls.tiles && ls.tiles.length) {
      ctx.beginPath();
      ls.tiles.forEach(function (r) {
        var q = g.proj(r.t[1], r.t[2]); if (!q[2] || q[0] < -90 || q[0] > w + 90 || q[1] < -90 || q[1] > h + 90) return;
        if (edge < 3) { ctx.moveTo(q[0] + 3.5, q[1]); ctx.arc(q[0], q[1], 3.5, 0, 6.2832); return; }
        var f = self._tileCorners(g, r.t); if (!f) return;
        ctx.moveTo(f[0][0], f[0][1]); ctx.lineTo(f[1][0], f[1][1]); ctx.lineTo(f[2][0], f[2][1]); ctx.lineTo(f[3][0], f[3][1]); ctx.lineTo(f[0][0], f[0][1]);
      });
      ctx.fillStyle = 'rgba(182,255,74,.32)'; ctx.strokeStyle = '#b6ff4a'; ctx.lineWidth = 1.5; ctx.fill(); ctx.stroke();
    }
    if (ls.done && ls.all && ls.all.marks.length && ls.all.marks.length < 20000) {                  // observations that were picked up: a dot each
      ctx.fillStyle = '#b6ff4a'; ls.all.marks.forEach(function (c) { var q = g.P.pve(c[0], c[1], c[2]); if (q[2] && q[0] > 0 && q[1] > 0 && q[0] < w && q[1] < h) ctx.fillRect(q[0] - 1.5, q[1] - 1.5, 3, 3); });
    }
    var pts = ls.pts.slice(); if (!ls.done && ls.mode === 'poly' && ls.cur) pts.push(ls.cur);
    ctx.beginPath(); var pen = false, closed = ls.done || ls.mode === 'free';
    for (var i = 0; i < pts.length + (closed ? 1 : 0); i++) {                           // great-circle edges, so that the outline is the polygon that is tested
      var a = pts[i % pts.length], b = i ? pts[(i - 1) % pts.length] : null, qa = g.proj(a[0], a[1]);
      if (!b) { if (qa[2]) ctx.moveTo(qa[0], qa[1]); pen = qa[2]; continue; }
      var va = vec(a[0], a[1]), vb = vec(b[0], b[1]), ang = Math.acos(Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]))), nn = Math.max(1, Math.min(60, Math.ceil(ang * R2D / 2)));
      for (var j = 1; j <= nn; j++) {
        var t = j / nn, sa = ang < 1e-9 ? 1 : Math.sin((1 - t) * ang) / Math.sin(ang), sb = ang < 1e-9 ? 0 : Math.sin(t * ang) / Math.sin(ang);
        var v = [sb * va[0] + sa * vb[0], sb * va[1] + sa * vb[1], sb * va[2] + sa * vb[2]], dd = Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D, rr = Math.atan2(v[1], v[0]) * R2D;
        var q = g.proj(rr, dd); if (q[2]) { if (pen) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); pen = true; } else pen = false;
      }
    }
    ctx.strokeStyle = '#b6ff4a'; ctx.lineWidth = 2; ctx.setLineDash(ls.done ? [] : [6, 4]); ctx.stroke(); ctx.setLineDash([]);
    if (ls.mode === 'poly' && !ls.done) ls.pts.forEach(function (p, i) { var q = g.proj(p[0], p[1]); if (!q[2]) return; ctx.beginPath(); ctx.arc(q[0], q[1], i ? 3 : 5, 0, 6.2832); ctx.fillStyle = i ? '#b6ff4a' : '#05070a'; ctx.fill(); ctx.stroke(); });
  };
  P._globeHit = function (g, e) {
    var sky = g.sky; if (!sky || !g.proj) return null;
    var r = g.cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, id = this._tileId();
    if (g.Ps && g.Ps.length > 1) { g.P = this._passAt(g, x); g.proj = g.P.proj; }
    var ob = this._globeObj(g, x, y); if (ob) return { obj: ob, x: x, y: y, r: r };     // stars and deep-sky objects first
    if (g.fp && g.fp.every(function (p) { return p[2]; })) {
      var ins = false, f = g.fp;
      for (var i = 0, j = f.length - 1; i < f.length; j = i++) if ((f[i][1] > y) !== (f[j][1] > y) && x < (f[j][0] - f[i][0]) * (y - f[i][1]) / (f[j][1] - f[i][1]) + f[i][0]) ins = !ins;
      if (ins) return { here: true, id: id, x: x, y: y, r: r };
    }
    var self = this, tol = Math.max(g.edge / 2, 3), best = 1e9, hit = null, hv = null;
    function inside(f) {
      var ins = false;
      for (var i = 0, j = f.length - 1; i < f.length; j = i++) if ((f[i][1] > y) !== (f[j][1] > y) && x < (f[j][0] - f[i][0]) * (y - f[i][1]) / (f[j][1] - f[i][1]) + f[i][0]) ins = !ins;
      return ins;
    }
    Object.keys(sky.tiles).forEach(function (k) {
      if (g.off[k]) return;
      sky.tiles[k].forEach(function (t) {
        if (t === g.skip || t[0] === id) return;
        var q = g.proj(t[1], t[2]); if (!q[2]) return;
        var dx = q[0] - x, dy = q[1] - y;
        if (Math.abs(dx) > g.edge + tol || Math.abs(dy) > g.edge + tol) return;
        var f = self._tileCorners(g, t);
        if (!f || !f.every(function (p) { return p[2]; })) return;
        // overlapping tiles: a deep one is on top; among equals the one whose centre is closest wins
        if ((g.edge >= 3 ? inside(f) : (Math.abs(dx) <= tol && Math.abs(dy) <= tol)) && (isDeep(t) === !!(hit && isDeep(hit)) ? dx * dx + dy * dy < best : isDeep(t))) { best = dx * dx + dy * dy; hit = t; hv = k; }
      });
    });
    return hit ? { t: hit, k: hv, x: x, y: y, r: r } : null;
  };
  // the telescopes whose current field or icon is under the pointer -> their lines from under the map, one per row; null: none
  P._nowHit = function (g, x, y) {
    var out = []; (g.nowAt || []).forEach(function (o) {
      var b = o.box, on = b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] || o.polys.some(function (P) {
        var c = false; for (var i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < (P[j][0] - P[i][0]) * (y - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; });
      if (!on) return; if (o.m === 'euclid') { if (g.rsdTxt) out.push(g.rsdTxt.textContent); return; }
      [].forEach.call(g.misNowTxt ? g.misNowTxt.children : [], function (l) { if (l.dataset.mis === o.m) out.push(l.textContent); });
    });
    return out.length ? out.join('\n').replace(/ \u00b7 started /g, '\nstarted ') : null;
  };
  P._globeHover = function (g, e) {
    var h = this._globeHit(g, e);
    var tr = g.tr && (!h || h.t) ? this._trAt(g, e.clientX - g.cv.getBoundingClientRect().left, e.clientY - g.cv.getBoundingClientRect().top) : null, gw = tr && tr.gws ? tr : null;      // what is small goes first: symbols and GRBs, footprints, tiles and fields, streams; a GW region, the largest, only adds its name to them
    if (tr && tr.grb) { var r1 = g.cv.getBoundingClientRect(); h = { txt: this._trGrbText(g, tr.grb), x: e.clientX - r1.left, y: e.clientY - r1.top, r: r1 }; }
    if (g.mis && (!h || h.t)) {                                       // a JWST footprint under the pointer: before the tile
      var r0 = g.cv.getBoundingClientRect(), x0 = e.clientX - r0.left, y0 = e.clientY - r0.top, p0 = this._globeUnproj(g, x0, y0), mt = p0 && this._misHit(g, p0[0], p0[1]);
      if (mt) h = { txt: mt, x: x0, y: y0, r: r0 };
    }
    if (!h && (g.rsd || g.mis)) {                                               // no tile or object: the reference-survey field under the pointer
      var r = g.cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, p = this._globeUnproj(g, x, y), ft = p && (this._misHit(g, p[0], p[1]) || this._romanHit(g, p[0], p[1]) || this._sphHit(g, p[0], p[1]) || this._rsdHit(g, p[0], p[1]) || this._specHit(g, p[0], p[1]));
      if (ft) h = { txt: ft, x: x, y: y, r: r };
    }
    var rn = g.cv.getBoundingClientRect(), xn = e.clientX - rn.left, yn = e.clientY - rn.top, pn = this._globeUnproj(g, xn, yn), nt = pn && this._nbHit(g, pn[0], pn[1], !!h);
    if (nt && !h) { h = { txt: nt, x: xn, y: yn, r: rn }; nt = null; } if (h && h.obj && h.obj.dw) nt = null;
    var now = this._nowHit(g, xn, yn); if (now && !(h && (h.obj || tr && tr.grb))) { h = { txt: now, x: xn, y: yn, r: rn }; nt = null; }      // symbols first, then what is observed now
    if (gw && !h) { h = { txt: this._gwText(gw.gws, this._gwHeatAt(g, gw.gws[0], pn[0], pn[1])), x: xn, y: yn, r: rn }; gw = null; }
    if (!h) { g.tip.style.display = 'none'; return; }
    g.tip.textContent = h.txt ? h.txt : h.obj ? this._globeObjText(h.obj) : h.here ? (h.id != null ? 'Tile ' + h.id + ' (this tile)' : 'This tile') : 'Tile ' + h.t[0] + ' \u00b7 ' + h.k;
    if (h.t && !h.txt && g.rsd) { var c = this._rsdCountText(this._rsdCountAt(g, h.t[1], h.t[2])); if (c) g.tip.textContent += ' \u00b7 ' + c + ' (tile centre)'; }
    if (h.t && !h.txt && g.roman) { var rp = this._globeUnproj(g, h.x, h.y), rh = rp && this._romanHit(g, rp[0], rp[1]); if (rh) g.tip.textContent += ' \u00b7 ' + rh.replace(/ \u00b7 planned coverage.*$/, ''); }
    if (nt) g.tip.textContent += ' \u00b7 ' + nt;
    if (gw) g.tip.textContent += ' \u00b7 inside ' + gw.gws[0].id + (gw.gws.length > 1 ? ' and ' + (gw.gws.length - 1) + ' more GW region' + (gw.gws.length > 2 ? 's' : '') : ' (GW region)');
    g.tip.style.display = 'block';
    g.tip.style.left = Math.min(h.x + 12, h.r.width - g.tip.offsetWidth - 4) + 'px'; g.tip.style.top = Math.min(h.y + 14, h.r.height - g.tip.offsetHeight - 4) + 'px';
  };
  // cursor readout at the bottom: RA / Dec (sexagesimal and decimal, like the image viewer) and the value of each switched-on map under the cursor
  var NGP_X = -0.8676661490, NGP_Y = -0.1980763734, NGP_Z = 0.4559837762;                                    // galactic pole (J2000) and the l = 0 axes of the draw code
  P._ebvAt = function (g, ra, dec) {                                                                         // E(B-V) [mag] from the raster, bilinear in its log code; null: no data / below the range
    var E = g.ebvImg; if (!E) return null;
    var a = ra * D2R, d = dec * D2R, cd = Math.cos(d), x = cd * Math.cos(a), y = cd * Math.sin(a), z = Math.sin(d);
    var b = Math.asin(Math.max(-1, Math.min(1, NGP_X * x + NGP_Y * y + NGP_Z * z)));
    var l = Math.atan2(0.4941094279 * x - 0.4448296300 * y + 0.7469822445 * z, -0.0548755604 * x - 0.8734370902 * y - 0.4838350155 * z); if (l < 0) l += 6.283185307;
    var u = l / 6.283185307 * E.w - 0.5, v = (1.5707963 - b) / 3.1415927 * E.h - 0.5, u0 = Math.floor(u), v0 = Math.floor(v), fu = u - u0, fv = v - v0;
    var u1 = (u0 + 1 + E.w) % E.w; u0 = (u0 + E.w) % E.w; var v1 = Math.min(E.h - 1, Math.max(0, v0 + 1)); v0 = Math.max(0, Math.min(E.h - 1, v0));
    var c = (E.a[v0 * E.w + u0] * (1 - fu) + E.a[v0 * E.w + u1] * fu) * (1 - fv) + (E.a[v1 * E.w + u0] * (1 - fu) + E.a[v1 * E.w + u1] * fu) * fv;
    return c < 0.5 ? null : Math.pow(10, E.lo + c / 255 * (E.hi - E.lo));
  };
  P._globeReadout = function (g) {
    if (!g.rd || !g.view) return;
    var p = g.ptr && this._globeUnproj(g, g.ptr[0], g.ptr[1]), parts = [], maps = [];
    if (!p) { g.rd1.textContent = 'RA: \u2013   |   Dec: \u2013'; g.rd2.textContent = ''; return; }
    parts.push('RA: ' + fmtRA(p[0], 2) + ' ' + p[0].toFixed(5), 'Dec: ' + fmtDec(p[1], 1) + ' ' + (p[1] >= 0 ? '+' : '\u2212') + Math.abs(p[1]).toFixed(5));
    if (g.frame && g.frame !== 'eq') { var pf = toFrame(g.frame, p[0], p[1]), FF = FRAMES[g.frame]; parts.push(FF.lon + ': ' + pf[0].toFixed(4) + '   ' + FF.lat + ': ' + (pf[1] >= 0 ? '+' : '\u2212') + Math.abs(pf[1]).toFixed(4)); }
    if (g.layers.ebv && g.ebvImg) {
      var e = this._ebvAt(g, p[0], p[1]);
      maps.push('E(B-V)=' + (e === null ? '<' + Math.pow(10, g.ebvImg.lo).toFixed(3) : e < 0.1 ? e.toFixed(4) : e < 10 ? e.toFixed(3) : e.toFixed(1)));
    }
    if (g.layers.ecl) {                                                                                      // ecliptic latitude and the zodiacal excess relative to the ecliptic (the band's profile)
      var a = p[0] * D2R, d = p[1] * D2R, be = Math.asin(Math.max(-1, Math.min(1, Math.sin(d) * CE - Math.cos(d) * Math.sin(a) * SE))) * R2D;
      maps.push('Zodi=' + Math.round(100 / (1 + (be / ECL_B0) * (be / ECL_B0))) + '% of ecliptic (\u03b2=' + (be >= 0 ? '+' : '\u2212') + Math.abs(be).toFixed(1) + '\u00b0)');
    }
    var ge = this._gwOne(g), gh = ge && this._gwHeatAt(g, ge, p[0], p[1]); if (gh) maps.push(ge.id + ' here: ' + (gh.r ? gh.r + ', ' : '') + gwProb(gh.p));
    var nd = this._rsdDepthAt(g, p[0], p[1]); if (nd !== null) maps.unshift('Euclid pointings=' + nd);
    g.rd1.textContent = parts.join('   |   '); g.rd2.textContent = maps.join('   |   ');
  };
  P._globeSize = function (g) { return Math.min(g.cv.clientWidth, g.cv.clientHeight) || 400; };
  P._legHere = function (g) { g.leg.firstChild.style.display = g.footprint || this._mosaicIds() || this._tileId() != null ? '' : 'none'; };   // legend entry 'this tile' only when something is highlighted
  // layout: the globe takes all the room; the controls go to a column on the right (wide panel) or a scrolling strip below (narrow),
  // and the header button hides them altogether. Cursor readout and the 'now' line stay under the globe.
  P._globeLayout = function (g) {
    var self = this, hd = g.root.firstChild, main = el('div', 'eus-main'), left = el('div', 'eus-left', main), ctl = el('div', 'eus-ctl', main), under = el('div', 'eus-under');
    Array.prototype.slice.call(g.root.children).forEach(function (c) {
      if (c === hd || c === g.about) return;                                              // the About panel floats over everything
      if (c === g.body) left.appendChild(c); else if (c === g.rd || c === g.rsdTxt || c === g.misNowTxt) under.appendChild(c); else ctl.appendChild(c);
    });
    [g.viewRow, g.maps, g.sr, g.src, g.rsdTime].reverse().forEach(function (c) { if (c) ctl.insertBefore(c, ctl.firstChild); });       // global settings first, then the surveys
    [g.par, g.rsdRow].forEach(function (c) { if (c) g.sec.euclid.body.appendChild(c); });
    // menu groups: side by side when the controls are above or below the globe (see fit), transparent to the layout otherwise
    var cols = el('div', 'eus-cols'), gSet = el('div', 'eus-mcol', cols), gSrc = el('div', 'eus-mcol', cols), gSec = el('div', 'eus-msec', cols), gOpen = el('div', 'eus-mopen', cols);      // settings | sources | the list of surveys | what is unfolded, one column each
    ctl.insertBefore(cols, ctl.firstChild);
    [g.viewRow, g.maps, g.rsdTime].forEach(function (c) { if (c) gSet.appendChild(c); });
    [g.sr, g.src].forEach(function (c) { if (c) gSrc.appendChild(c); });
    SECTIONS.forEach(function (D) { var S = g.sec[D.key]; if (S) gSec.appendChild(S.root); }); gSec.appendChild(g.tw); gSec.appendChild(g.twBox);
    g.secSide = function (S) {                                                               // anything unfolded: the column for it is there; S: just unfolded, scrolled into view
      var any = Object.keys(g.sec).some(function (k) { return g.sec[k].open; }); cols.classList.toggle('eus-some', !!(g.side && any));
      if (S && g.side) { var a = S.body.getBoundingClientRect(), b = gOpen.getBoundingClientRect(); if (a.right > b.right) gOpen.scrollLeft += a.right - b.right; else if (a.left < b.left) gOpen.scrollLeft -= b.left - a.left; }
    };
    left.appendChild(under); g.root.appendChild(main); g.main = main; g.ctl = ctl;
    var tb = el('button', 'eus-dx eus-dctl', hd.querySelector('.eus-dbtns') || hd, '\u2630'); tb.type = 'button'; tb.title = 'Show or hide the controls'; tb.setAttribute('aria-label', 'Show or hide the controls');
    var bx = hd.querySelector('.eus-dbtns'); if (bx) bx.insertBefore(tb, bx.firstChild);
    tb.addEventListener('click', function () { g.root.classList.toggle('eus-noctl'); self._globeDraw(); });
    // dock: drag the grip and drop near an edge of the viewer (top, bottom, left, right); 'auto' = right when the viewer is wide, else below. A side chosen by
    // hand holds (also on the next visit: localStorage) until the viewer changes between wide and tall; then it is automatic again
    var DOCKS = ['top', 'bottom', 'left', 'right'], store = (g.win || root).localStorage, dock = 'auto';
    function shape() { var r = g.root.getBoundingClientRect(); return r.width >= 760 && r.width >= 1.25 * r.height ? 'wide' : 'tall'; }
    var held = null; try { var st0 = (store.getItem('eusurvey.dock') || '').split(':'); if (st0[1]) { dock = st0[0]; held = st0[1]; } } catch (e) { /* no storage */ }
    var grip = el('div', 'eus-grip', null, '\u2807 Controls'); ctl.insertBefore(grip, ctl.firstChild);
    grip.title = 'Drag to the top, bottom, left or right edge to move the controls; double-click: back to automatic';
    var ghost = el('div', 'eus-dockghost', main);
    function setDock(d, keep) {
      dock = DOCKS.indexOf(d) >= 0 ? d : 'auto'; if (!keep) held = dock === 'auto' ? null : shape();
      DOCKS.forEach(function (k) { g.root.classList.toggle('eus-dock-' + k, dock === k); });
      g.root.classList.toggle('eus-dockv', dock === 'left' || dock === 'right'); g.root.classList.toggle('eus-dockh', dock === 'top' || dock === 'bottom');
      try { store.setItem('eusurvey.dock', held ? dock + ':' + held : dock); } catch (e) { /* no storage */ }
      fit(); self._globeDraw();
    }
    g.setDock = setDock; g.getDock = function () { return dock; };
    function edgeAt(x, y) {
      var r = main.getBoundingClientRect(), fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
      var d = [[fy, 'top'], [1 - fy, 'bottom'], [fx, 'left'], [1 - fx, 'right']].sort(function (a, c) { return a[0] - c[0]; });
      return d[0][1];
    }
    var drag = null;
    grip.addEventListener('pointerdown', function (e) { if (e.button) return; drag = { x: e.clientX, y: e.clientY, moved: false }; grip.setPointerCapture(e.pointerId); e.preventDefault(); });
    grip.addEventListener('pointermove', function (e) {
      if (!drag) return; if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.moved = true; var ed = edgeAt(e.clientX, e.clientY); ghost.className = 'eus-dockghost eus-dg-' + ed; drag.edge = ed;
    });
    function end(e) { if (!drag) return; var d = drag; drag = null; ghost.className = 'eus-dockghost'; if (d.moved && d.edge) setDock(d.edge); }
    grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', function () { drag = null; ghost.className = 'eus-dockghost'; });
    grip.addEventListener('dblclick', function () { setDock('auto'); });
    function fit() {
      var r = g.root.getBoundingClientRect(); if (!r.width || !r.height) return;
      if (held && shape() !== held) { setDock('auto'); return; }
      var wide = dock === 'auto' ? shape() === 'wide' : dock === 'left' || dock === 'right';
      var n = wide || r.width < 620 ? 1 : r.width < 900 ? 2 : 3;        // controls above or below: 2 = settings and sources in one column, 3 = in two; then the surveys, which unfold sideways
      g.root.classList.toggle('eus-wide', wide); g.root.classList.toggle('eus-mc', n > 1); [2, 3].forEach(function (k) { g.root.classList.toggle('eus-mc' + k, n === k); });
      if (g.side !== n > 1) { g.side = n > 1; SECTIONS.forEach(function (D) { var S = g.sec[D.key]; if (S) { (g.side ? gOpen : S.root).appendChild(S.body); S.fold(); } }); (g.side ? gOpen : gSec).appendChild(g.twBox); }
      // the contact at the right end of a row that is there anyway: the mouse hints, or with the controls at the side (too narrow for it) the cursor read-out
      var row = wide && left.getBoundingClientRect().width >= 900 ? g.rd : g.leg; if (g.cont.parentNode !== row) row.insertBefore(g.cont, row === g.rd ? g.rd1 : null);
      g.secSide(null);
    }
    var RO = (g.win || root).ResizeObserver; if (RO) new RO(fit).observe(g.root);
    setDock(dock, true);
  };
  P._globeOpen = function () {
    var self = this, o = this.opts, g = this._globeDlg(); if (g.win && !g.win.closed) g.win.focus(); else g.show();
    var c = o.center ? [+o.center[0], +o.center[1]] : null;
    g.footprint = o.footprint && o.footprint.length > 2 ? o.footprint : null;
    if (!c && g.footprint) c = centroid(g.footprint);
    this._legHere(g);
    g.here = { ra: c ? c[0] : 0, dec: c ? c[1] : 0 };
    g.start = { ra: g.here.ra, dec: g.here.dec, fov: o.fov ? +o.fov : (c || this._mosaicIds() || this._tileId() != null ? 15 : 180) };
    var c0 = toFrame(g.frame || 'eq', g.here.ra, g.here.dec); g.st.lam = c0[0] * D2R; g.st.phi = c0[1] * D2R; g.st.R = this._globeFitR(g); g.st.hy = 0;     // whole sphere first ...
    if (g.sky) { this._globeDraw(); this._globeGoTo(g, true); return; }
    g.info.textContent = 'Loading sky map \u2026'; this._globeDraw();
    var url = this.opts.skymap || SKYMAP_URL;
    dfetch(this, url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      g.sky = j; g.info.textContent = ''; self._globeIndex(j.dso); self._globeParents(g); g.stars = j.stars ? self._globeStars(j.stars) : null;
      if (j.mw && j.mw.png) {
        var im = new Image(); im.onload = function () {
          var c = document.createElement('canvas'); c.width = j.mw.w; c.height = j.mw.h; var x = c.getContext('2d'); x.drawImage(im, 0, 0);
          var px = x.getImageData(0, 0, c.width, c.height).data, a = new Float32Array(c.width * c.height);
          for (var k = 0; k < a.length; k++) a[k] = px[k * 4];
          g.mwImg = { a: a, w: c.width, h: c.height, bmax: j.mw.bmax, px: 360 / c.width }; self._globeDraw();
        };
        im.src = 'data:image/png;base64,' + j.mw.png;
      }
      if ((self._mosaicIds() || self._tileId() != null) && !o.center && !g.footprint) {       // centre on the highlighted tile(s)
        var m = self._mosaic(g), p = null;
        if (m) p = centroid(m.found.map(function (t) { return [t[1], t[2]]; }));
        else try { var r = self._tileById(g, String(self._tileId())); p = [r.ra, r.dec]; } catch (e) { /* not in the tiling */ }
        if (p) { g.here = { ra: p[0], dec: p[1] }; g.start.ra = p[0]; g.start.dec = p[1]; }
      }
      self._globeDraw(); setTimeout(function () { if (!g.searched) self._globeGoTo(g, true); }, 250);       // not over a search made in the meantime
      self._emit('ready', {});
    }).catch(function (e) { g.info.textContent = 'Sky map data not available (' + url + '): ' + e.message; self._emit('error', { error: e }); });
  };

  // ... then zoom in to a 15 x 15 degree field centred on the tile
  // the largest scale, between R0 and R1, at which every point of the rings is in view with some margin, for a view centred on c (degrees, in the frame); R0 if there is none
  P._ringsR = function (g, rings, c, R0, R1) {
    var self = this, w = g.cv.clientWidth, h = g.cv.clientHeight, tw = g.mode === 'twin', W = tw ? w / 2 : w, m = 0.04 * Math.min(W, h) + 10;
    function ok(R) {
      var st = { lam: c[0] * D2R, phi: c[1] * D2R, R: R }, P = self._globeProj(g, w, h, tw ? { st: st, cx: w / 4, x0: 0, x1: w / 2 } : { st: st });
      return rings.every(function (r) { for (var k = 0; k < r.length; k += 2) { var q = P.proj(r[k], r[k + 1]); if (!q[2] || q[0] < m || q[0] > W - m || q[1] < m || q[1] > h - m) return false; } return true; });
    }
    if (R1 <= R0 || ok(R1)) return R1;
    for (var k = 0, a = Math.log(R0), b = Math.log(R1); k < 14; k++) { var x = (a + b) / 2; if (ok(Math.exp(x))) a = x; else b = x; }
    return Math.exp(a);
  };
  P._globeGoTo = function (g, animate, to) {                // to = { ra, dec, fov } (degrees); default: this tile, 15 degrees wide
    var self = this, s = g.st, sz = this._globeSize(g), t0 = performance.now(), dur = animate ? 1500 : 0;
    to = to || g.start;
    var mode = g.mode || 'globe', fit = this._globeFitR(g), c1 = toFrame(g.frame || 'eq', to.ra, to.dec), Rmax = sz / (2 * Math.sin(0.25 * D2R));
    var R1 = mode === 'globe' ? Math.min(Rmax, sz / (2 * Math.sin(to.fov / 2 * D2R))) : Math.max(fit, Math.min(Rmax, fit * 180 / Math.max(0.5, to.fov)));
    if (to.level) c1[1] = 0;                                                                // the all-sky map stays upright
    if (to.R) R1 = to.R;
    if (!isFinite(s.lam)) s.lam = 0; if (!(Math.abs(s.phi) <= 1.5708)) s.phi = 0; if (!(s.R > 1)) s.R = fit;      // never from a view that cannot be
    var l0 = s.lam % (2 * Math.PI), p0 = s.phi, R0 = s.R, l1 = c1[0] * D2R, p1 = c1[1] * D2R, h0 = s.hy || 0, h1 = 0;
    var dl = ((l1 - l0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    (g.win || root).cancelAnimationFrame(g._raf);
    (function step() {                                                                       // performance.now(), not the time the browser hands over: a pop-out window counts that from its own opening
      var u = dur ? Math.min(1, Math.max(0, (performance.now() - t0) / dur)) : 1, e = 1 - Math.pow(1 - u, 3);
      s.lam = l0 + dl * e; s.phi = p0 + (p1 - p0) * e; s.R = R0 * Math.pow(R1 / R0, e); s.hy = h0 + (h1 - h0) * e; self._globeDraw();
      if (u < 1) g._raf = (g.win || root).requestAnimationFrame(step);
    })(t0);
  };

  // ---- search: names and coordinates -> position -> covering tile
  // trig of every deep-sky object is stored once (o[4] = ra [rad], o[5] = cos dec, o[6] = sin dec, o[7..9] = unit vector for the quick visibility test): drawing 100,000 objects stays cheap
  P._globeIndex = function (dso) {
    for (var k in dso) dso[k].forEach(function (o) { var d = o[2] * D2R; o[4] = o[1] * D2R; o[5] = Math.cos(d); o[6] = Math.sin(d); o[7] = o[5] * Math.cos(o[4]); o[8] = o[5] * Math.sin(o[4]); o[9] = o[6]; });
  };
  function skyExtraUrl(self) { return self.opts.skyextra || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'skyextra.json'; }
  // NGC/IC/Messier, PGC galaxies, Abell/ACO clusters and the alias names: one optional file (skyextra.json), fetched when first needed
  P._globeExtra = function (g) {
    if (g.extraP) return g.extraP;
    var self = this;
    return (g.extraP = dfetch(this, skyExtraUrl(this)).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      self._globeMerge(g, j); g.extraOk = true; self._globeDraw();
    }).catch(function () { g.extraOk = false; g.names = []; }));       // missing file: the d3-celestial objects of skymap.json still work
  };
  // redMaPPer (web/data/redmapper.json, python/eusurvey/clusters.py), fetched when the layer is first ticked, after skyextra.json (the names of the same clusters).
  // Row: [name without 'RMJ', ra, dec, z_lambda, error, lambda, error, spec. z | null, WHL name without 'WHL J' | null] -> o[10] z (spec. where known), o[13..18] the rest
  P._rmLoad = function (g) {
    if (g.rmP) return g.rmP;
    var self = this, url = this.opts.redmapper || skyExtraUrl(this).replace(/[^\/]*$/, '') + 'redmapper.json';
    return (g.rmP = this._globeExtra(g).then(function () { return dfetch(self, url); }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      var nm = [], objs = (j.rows || []).map(function (r) {
        var o = ['RM J' + r[0], r[1], r[2], null]; o[10] = typeof r[7] === 'number' ? r[7] : r[3]; o[11] = null; o[12] = 0;
        o[13] = r[5]; o[14] = r[6]; o[15] = r[3]; o[16] = r[4]; o[17] = r[7]; o[18] = r[8]; if (r[8]) nm.push(['WHL J' + r[8], r[1], r[2], 'rm']); return o;
      });
      self._globeMerge(g, { dso: { rm: objs }, names: nm }); g.rmOk = true; self._globeDraw();
    }).catch(function () { g.rmOk = false; self._globeDraw(); }));
  };
  // skyextra.json -> the globe: objects per group, the optional PGC blob, alias names, and per-object attributes (redshift, M500 [1e14 Msun], catalogue mask) at o[10..12]
  P._globeMerge = function (g, j) {
    var D = g.sky.dso, add = {}, k;
    for (k in j.dso) add[k] = j.dso[k].slice();
    if (j.pgc) {                                           // RA u16 | Dec u16 | PGC u32 | mag u8 (x10, 255 = unknown), 9 bytes each
      var bin = atob(j.pgc.b), n = j.pgc.n, u = new Uint8Array(bin.length), a = add.gal || (add.gal = []);
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      var dv = new DataView(u.buffer);
      for (i = 0; i < n; i++) { var q = i * 9, mg = dv.getUint8(q + 8); a.push(['PGC ' + dv.getUint32(q + 4, true), dv.getUint16(q, true) / 65535 * 360, dv.getUint16(q + 2, true) / 65535 * 180 - 90, mg === 255 ? null : mg / 10]); }
    }
    for (k in add) { this._globeIndex({ x: add[k] }); D[k] = (D[k] || []).concat(add[k]); D[k].sort(function (p, q) { return (p[3] === null ? 99 : p[3]) - (q[3] === null ? 99 : q[3]); }); }
    g.cats = j.cats || g.cats || []; this._clMenu(g);
    for (var ag in (j.attr || {})) {
      var am = j.attr[ag];
      (D[ag] || []).forEach(function (o) { var at = am[o[0]]; if (at) { o[10] = at[0]; o[11] = at[1]; o[12] = at[2]; } });
    }
    g.names = (g.names || []).concat(j.names || []); g.nameIdx = null; g.clIx = g.clNm = g.clRk = g.rmLk = null;
    if (j.releases) this._globeReleases(g, j.releases);
    if (j.ebv && j.ebv.png) this._globeEbv(g, j.ebv);;
    if (g.twSel) [].forEach.call(g.twSel.options, function (op) { if (DSO_LABEL[op.value] && op.value !== 'clusters') op.hidden = !(D[op.value] && D[op.value].length); });        // groups the data file does not have
  };
  var CONST_LATIN = 'And Andromeda;Ant Antlia;Aps Apus;Aqr Aquarius;Aql Aquila;Ara Ara;Ari Aries;Aur Auriga;Boo Bootes;Cae Caelum;Cam Camelopardalis;Cnc Cancer;CVn Canes Venatici;CMa Canis Major;CMi Canis Minor;Cap Capricornus;Car Carina;Cas Cassiopeia;Cen Centaurus;Cep Cepheus;Cet Cetus;Cha Chamaeleon;Cir Circinus;Col Columba;Com Coma Berenices;CrA Corona Australis;CrB Corona Borealis;Crv Corvus;Crt Crater;Cru Crux;Cyg Cygnus;Del Delphinus;Dor Dorado;Dra Draco;Equ Equuleus;Eri Eridanus;For Fornax;Gem Gemini;Gru Grus;Her Hercules;Hor Horologium;Hya Hydra;Hyi Hydrus;Ind Indus;Lac Lacerta;Leo Leo;LMi Leo Minor;Lep Lepus;Lib Libra;Lup Lupus;Lyn Lynx;Lyr Lyra;Men Mensa;Mic Microscopium;Mon Monoceros;Mus Musca;Nor Norma;Oct Octans;Oph Ophiuchus;Ori Orion;Pav Pavo;Peg Pegasus;Per Perseus;Phe Phoenix;Pic Pictor;Psc Pisces;PsA Piscis Austrinus;Pup Puppis;Pyx Pyxis;Ret Reticulum;Sge Sagitta;Sgr Sagittarius;Sco Scorpius;Scl Sculptor;Sct Scutum;Ser Serpens;Sex Sextans;Tau Taurus;Tel Telescopium;Tri Triangulum;TrA Triangulum Australe;Tuc Tucana;UMa Ursa Major;UMi Ursa Minor;Vel Vela;Vir Virgo;Vol Volans;Vul Vulpecula';
  // normalised designation: 'ngc 0224', 'NGC224' -> 'NGC224'; 'Abell 2744' -> 'ACO2744'; 'Messier 51' -> 'M51'
  function nkey(t) { return t.toUpperCase().replace(/[\s_]+/g, '').replace(/^ABELL/, 'ACO').replace(/^MESSIER/, 'M').replace(/^([A-Z]+)0+(?=\d)/, '$1'); }
  // '187.5 12.3', '12 34 56.7 +12 34 56', '12h34m56s -12d34m56s', '12:34:56 +12:34:56' -> { ra, dec } in degrees, else null
  // "187.5 12.3", "187.5d, -12.3d", "12 34 56.7 -12 34 56", "12:34:56 12:34:56", "12h34m56s -12d34m56s", "187d30m +12d18m" -> { ra, dec } (degrees) or null.
  // Sexagesimal RA is in hours, unless no 'h' is given and the RA carries a degree mark (d, °). Without a sign, the Dec starts halfway (2+2 or 3+3 parts).
  function parseCoord(t) {
    t = t.trim().replace(/[\u2212\u2013\u2014]/g, '-');
    var m = t.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:d|deg|\u00b0)?[\s,;]+([+-]?\d+(?:\.\d+)?)\s*(?:d|deg|\u00b0)?$/i);
    if (m) { var r = +m[1], d = +m[2]; return r >= 0 && r <= 360 && Math.abs(d) <= 90 ? { ra: r % 360, dec: d } : null; }
    var hours = /\d\s*h/i.test(t) || !/^[+-]?\d+(?:\.\d+)?\s*(?:d|\u00b0)/i.test(t);
    var p = t.replace(/[hdms\u00b0'"\u2032\u2033:,;]/gi, ' ').trim().split(/\s+/);
    if (p.length < 4 || p.length > 6 || !p.every(function (x) { return /^[+-]?\d+(\.\d+)?$/.test(x); })) return null;
    var k = -1; for (var i = 1; i < p.length; i++) if (/^[+-]/.test(p[i])) { k = i; break; }
    if (k < 0 && p.length % 2 === 0) k = p.length / 2;
    if (k < 1 || k > 3 || p.length - k > 3) return null;
    function sx(a) { var v = 0, f = 1, ok = true; a.forEach(function (x, j) { var y = Math.abs(+x); if (j && y >= 60) ok = false; v += y / f; f *= 60; }); return ok ? v : NaN; }
    var ra = sx(p.slice(0, k)) * (hours ? 15 : 1), dec = (p[k][0] === '-' ? -1 : 1) * sx(p.slice(k));
    return ra >= 0 && ra < 360 && Math.abs(dec) <= 90 ? { ra: ra, dec: dec } : null;
  }

  // local index: every drawn deep-sky object + the aliases (Messier numbers, common names, NGC/IC duplicates) + constellations + HIP numbers
  P._globeLookup = function (g, text) {
    var sky = g.sky, key = nkey(text), hip = key.match(/^HIP(\d+)$/);
    if (SPECIAL[key]) { var S0 = SPECIAL[key]; if (g.ssel && !g.ssel[key] && (g.specIn || {})[key]) { g.ssel[key] = true; var cb0 = g.par.querySelector('input[data-parent="' + key + '"]'); if (cb0) cb0.checked = true; }
      var self0 = this; this._rsdLoad(g).then(function () { self0._globeDraw(); }); return { ra: S0.ra, dec: S0.dec, name: key + ' (no tiles yet)', fov: 4 }; }
    if (hip && g.stars) { var S = g.stars; for (var i = 0; i < S.n; i++) if (S.hip[i] === +hip[1]) return { ra: S.ra[i] * R2D, dec: Math.asin(S.sd[i]) * R2D, name: 'HIP ' + hip[1], fov: 3 }; }
    if (!g.nameIdx) {
      var ix = g.nameIdx = new Map();
      function put(n, ra, dec, fov, grp, ref) { var k = nkey(n); if (k && !ix.has(k)) ix.set(k, { ra: ra, dec: dec, name: n, fov: fov, grp: grp, ref: ref }); }
      (g.names || []).forEach(function (a) { put(a[0], a[1], a[2], 3, a[3]); });
      for (var gr in sky.dso) sky.dso[gr].forEach(function (o) { put(o[0], o[1], o[2], gr === 'cl' || gr === 'sz' || gr === 'rm' ? 4 : 3, gr, o); });
      (sky.names || []).forEach(function (n) { put(n[1].replace(/\s/g, ' '), n[2], n[3], 40); });            // English names (d3-celestial) ...
      var pos = {}; (sky.names || []).forEach(function (n) { pos[n[0]] = n; });
      CONST_LATIN.split(';').forEach(function (e) { var n = pos[e.slice(0, e.indexOf(' '))]; if (n) put(e.slice(e.indexOf(' ') + 1), n[2], n[3], 40); });   // ... Latin names ('Fornax', 'Ursa Major') ...
      (sky.names || []).forEach(function (n) { put(n[0], n[2], n[3], 40); });                                  // ... and IAU abbreviations ('For'), last: designations win
    }
    var hit = g.nameIdx.get(key); if (hit) return hit;
    if (key.length >= 4 && !/\d$/.test(key)) { var best = null; g.nameIdx.forEach(function (v, k) { if (k.indexOf(key) === 0 && !/\d$/.test(k) && (!best || k.length < best[0].length)) best = [k, v]; }); if (best) return best[1]; }   // 'whirlpool' -> Whirlpool Galaxy
    return null;
  };
  // anything else: CDS Sesame (SIMBAD, NED, VizieR); where the browser may not reach it, NED's name resolver (also available through the proxy)
  P._globeOnline = function (text) {
    var self = this;
    return fetch('https://cds.unistra.fr/cgi-bin/nph-sesame/-oI/SNV?' + encodeURIComponent(text)).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }).then(function (t) {
      var m = t.match(/^%J\s+([\d.]+)\s+([+-]?[\d.]+)/m);
      if (!m) { var e = new Error("'" + text + "' is not known to SIMBAD, NED or VizieR"); e.notFound = true; throw e; }
      var parts = t.split(/^#=([SNV])=.*$/m), ned = false;           // [preamble, 'S', body, 'N', body, ...]
      for (var q = 1; q < parts.length; q += 2) if (parts[q] === 'N' && /^%J\s/m.test(parts[q + 1])) { var nm = parts[q + 1].match(/^%I\.0\s+(.+)$/m); ned = nm ? nm[1].trim() : true; }
      return { ra: +m[1], dec: +m[2], name: text, fov: 3, online: true, ned: ned };
    }).catch(function (e) {
      if (e.notFound) throw e;
      return self._nedLookup(text).then(function (d) {
        var p = d.Preferred && d.Preferred.Position; if (!p) throw new Error("NED has no position for '" + text + "'");
        return { ra: +p.RA, dec: +p.Dec, name: text, fov: 3, online: true, ned: (d.Preferred && d.Preferred.Name) || true };
      }, function (e2) { throw new Error(/does not know/.test(e2.message) ? "'" + text + "' not found (local list, Sesame unreachable, " + e2.message + ')' : "Cannot resolve '" + text + "' online: " + e2.message); });
    });
  };
  // the tile that covers a position: a deep tile (17') if there is one, else a wide tile (32'); parents switched off only as a last resort
  P._tileAt = function (g, ra, dec) {
    var sky = g.sky, hs = (sky.tileSize || 0.5333) / 2, cand = [];
    Object.keys(sky.tiles).forEach(function (k) {
      sky.tiles[k].forEach(function (t) {
        var dd = dec - t[2]; if (Math.abs(dd) > 0.4) return;
        var kc = Math.max(0.05, Math.cos(t[2] * D2R)), dr = ((ra - t[1] + 540) % 360) - 180; if (Math.abs(dr) * kc > 0.4) return;
        var c = t[3], poly = [], ext = 0, lo = 1e9, hi = -1e9;
        for (var i = 0; i < 4; i++) {
          var px = c ? c[2 * i] / 1000 : (i === 0 || i === 3 ? -hs : hs) / kc, py = c ? c[2 * i + 1] / 1000 : (i < 2 ? -hs : hs);
          poly.push([px, py]); lo = Math.min(lo, py); hi = Math.max(hi, py);
        }
        var ins = false, j;
        for (i = 0, j = 3; i < 4; j = i++) if ((poly[i][1] > dd) !== (poly[j][1] > dd) && dr < (poly[j][0] - poly[i][0]) * (dd - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) ins = !ins;
        if (ins) cand.push({ t: t, k: k, deep: !!(c && hi - lo < 0.4), off: !!g.off[k], d: Math.hypot(dr * kc, dd) });
      });
    });
    cand.sort(function (a, b) { return (a.off - b.off) || (b.deep - a.deep) || (a.d - b.d); });
    return { best: cand[0] || null, n: cand.length };
  };
  // ---- tiles that contain objects of one class
  var TW_EUCLID = { exp: 1, mis: 1 };                                                        // classes that only make sense for Euclid's tiles
  var TW_CLASSES = [['pn', 'Planetary nebulae', 'planetary nebula'], ['clusters', 'Galaxy clusters', 'galaxy cluster'], ['cl', 'Galaxy clusters (Abell/ACO)', 'galaxy cluster'], ['gc', 'Globular clusters', 'globular cluster'], ['nb', 'Galactic nebulae', 'galactic nebula'], ['gal', 'Galaxies (to mag 14)', 'galaxy'], ['hcg', 'Hickson compact groups', 'Hickson compact group'], ['arp', 'Arp galaxies', 'Arp galaxy'], ['sz', 'SZ / X-ray clusters', 'SZ / X-ray cluster'], ['std', 'Standard stars', 'standard star'], ['r-hlwas_wide', 'Roman HLWAS wide', 'Roman HLWAS wide pointing'], ['r-hlwas_medium', 'Roman HLWAS medium', 'Roman HLWAS medium pointing'], ['r-hlwas_deep', 'Roman HLWAS deep', 'Roman HLWAS deep pointing'], ['r-hltds', 'Roman HLTDS', 'Roman HLTDS pointing'], ['r-gps', 'Roman Galactic Plane', 'Roman Galactic Plane pointing'], ['r-gbtds', 'Roman Galactic Bulge TDS', 'Roman bulge pointing'], ['exp', 'Minimum number of exposures', 'exposure depth'], ['mis', 'Other-mission footprints (those ticked)', 'footprint of another mission'], ['grb', 'GRBs', 'gamma-ray burst']];
  // -> [{ id, parents: [survey, ...], n, names: [first objects], ra, dec, t, k }] sorted as in _relFilter; the footprint polygons are tested, with a declination-band index
  // releases the list covers: up to the highest ticked one (DR2 contains DR1, ...); DR1 when none is ticked
  P._relRange = function (g) {
    var order = ['DR1'].concat(g.rel ? g.rel.order : []), top = 0, sel = g.ssel || { DR1: true };
    order.forEach(function (r, i) { if (sel[r]) top = i; });
    return order.slice(0, top + 1);
  };
  // the sub-surveys in the order of their boxes: EWS and the deep fields, then the others by their number of tiles
  P._subOrder = function (g) {
    return Object.keys(g.sky.tiles).filter(function (k) { return !REL[k] && k !== 'F-014'; }).sort(function (a, b) { var ia = TOP.indexOf(a), ib = TOP.indexOf(b); return ((ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)) || (g.sky.tiles[b].length - g.sky.tiles[a].length); });
  };
  // tile lists: one row per tile number, in the releases of _relRange and the sub-surveys that are ticked; by sub-survey (a tile of several: the first one that is ticked), then by tile number
  P._relFilter = function (g, rows) {
    var rels = this._relRange(g), sel = g.ssel || {}, ord = this._subOrder(g);
    function on(k) { return sel[k] !== false; }
    rows = rows.filter(function (r) { return rels.indexOf(r.rel) >= 0 && r.parents.some(on); });
    rows.forEach(function (r) { r.parents.sort(function (a, b) { return (on(b) - on(a)) || (ord.indexOf(a) - ord.indexOf(b)); }); });
    return rows.sort(function (a, b) { return (ord.indexOf(a.parents[0]) - ord.indexOf(b.parents[0])) || (+a.id - +b.id); });
  };
  // the objects of a class, with the catalogue and the filters chosen under Sources
  P._twObjs = function (g, grp, maglim) {
    var self = this, D = g.sky.dso, isSz = grp === 'clusters' ? new Map() : null;
    if (isSz) ['cl', 'sz', 'rm'].forEach(function (k) { (D[k] || []).forEach(function (o) { isSz.set(o, k); }); });
    return (isSz ? Array.from(isSz.keys()) : grp === 'mis' ? this._misObjs(g) : grp === 'grb' ? this._trObjs(g) : /^r-/.test(grp) ? [] : D[grp] || []).filter(function (o) {
      if (grp === 'gal' && (o[3] === null || o[3] > maglim)) return false;
      return !FILT[grp] || self._srcKeep(g, isSz ? isSz.get(o) : grp, o, grp === 'cl' || grp === 'sz');
    });
  };
  P._tilesWith = function (g, grp, maglim) {
    if (grp === 'exp') return this._expTiles(g);
    var sky = g.sky, hs = (sky.tileSize || 0.5333) / 2, bands = {}, recs = [], cand = [], dr1 = {};
    Object.keys(sky.tiles).forEach(function (k) { if (REL[k] || k === 'F-014') return; sky.tiles[k].forEach(function (t) { dr1[t[0]] = 1; cand.push([t, k, 'DR1', k]); }); });
    if (g.rel) { var seenR = {}; g.rel.order.forEach(function (rn) { g.rel.added[rn].forEach(function (t) { if (dr1[t[0]] || seenR[t[0]]) return; seenR[t[0]] = 1; cand.push([t, rn, rn, 'EWS']); }); }); }   // tiles outside DR1: wide survey
    cand.forEach(function (cd) {
      var t = cd[0], k = cd[1];
      (function () {
        var c = t[3], kc = Math.max(0.05, Math.cos(t[2] * D2R)), poly = [], ylo = 1e9, yhi = -1e9, xlo = 1e9, xhi = -1e9;
        for (var i = 0; i < 4; i++) {
          var px = c ? c[2 * i] / 1000 : (i === 0 || i === 3 ? -hs : hs) / kc, py = c ? c[2 * i + 1] / 1000 : (i < 2 ? -hs : hs);
          poly.push([px, py]); ylo = Math.min(ylo, py); yhi = Math.max(yhi, py); xlo = Math.min(xlo, px); xhi = Math.max(xhi, px);
        }
        var r = { t: t, k: k, rel: cd[2], sub: cd[3], poly: poly, ylo: ylo, yhi: yhi, xlo: xlo, xhi: xhi, n: 0, names: [], objs: [] }; recs.push(r);
        for (var b = Math.floor((t[2] + ylo) / 2); b <= Math.floor((t[2] + yhi) / 2); b++) (bands[b] || (bands[b] = [])).push(r);
      })();
    });
    if (/^r-/.test(grp) && g.roman) {                                                   // Roman coverage: 5 x 5 samples over each tile
      var sv = g.roman.man.surveys.filter(function (s) { return 'r-' + s.key === grp; })[0], self2 = this;
      if (sv) recs.forEach(function (r) {
        var rc = vec(r.t[1], r.t[2]), Rn = sv.rings.filter(function (q) { return q.c[0] * rc[0] + q.c[1] * rc[1] + q.c[2] * rc[2] >= Math.cos(Math.min(Math.PI, q.rad + D2R)); }); if (!Rn.length) return;      // only the areas near the tile
        for (var a = 0; a < 5 && !r.n; a++) for (var c = 0; c < 5 && !r.n; c++) {
          var ra = r.t[1] + r.xlo + (r.xhi - r.xlo) * (a + 0.5) / 5, dec = r.t[2] + r.ylo + (r.yhi - r.ylo) * (c + 0.5) / 5;
          if (Rn.some(function (q) { return romanIn(q, ra, dec); })) { r.n = 1; r.objs.push([sv.name, r.t[1], r.t[2], null, null]); r.names.push(sv.name); }
        }
      });
    }
    this._twObjs(g, grp, maglim).forEach(function (o) {
      var list = bands[Math.floor(o[2] / 2)]; if (!list) return;
      for (var q = 0; q < list.length; q++) {
        var r = list[q], dd = o[2] - r.t[2]; if (dd < r.ylo || dd > r.yhi) continue;
        var dr = ((o[1] - r.t[1] + 540) % 360) - 180; if (dr < r.xlo || dr > r.xhi) continue;
        var P4 = r.poly, ins = false, j = 3;
        for (var i = 0; i < 4; j = i++) if ((P4[i][1] > dd) !== (P4[j][1] > dd) && dr < (P4[j][0] - P4[i][0]) * (dd - P4[i][1]) / (P4[j][1] - P4[i][1]) + P4[i][0]) ins = !ins;
        if (ins && grp === 'mis' && r.names[r.names.length - 1] === o[0]) continue;            // corners of the same footprint: once
        if (ins) { r.n++; r.objs.push([o[0], o[1], o[2], typeof o[10] === 'number' ? o[10] : null, typeof o[11] === 'number' ? o[11] : null]); if (r.names.length < 3) r.names.push(o[0]); }
      }
    });
    var by = new Map();                                                                  // one row per tile number (the same tile is listed under several surveys)
    recs.forEach(function (r) {
      if (!r.n) return; var id = String(r.t[0]), e = by.get(id);
      if (!e) by.set(id, { id: id, rel: r.rel, parents: [r.sub], n: r.n, names: r.names, objs: r.objs, ra: r.t[1], dec: r.t[2], t: r.t, k: r.k });
      else if (e.parents.indexOf(r.sub) < 0) e.parents.push(r.sub);
    });
    return this._relFilter(g, Array.from(by.values()));
  };
  // for scripts: tiles that contain objects of a class ('pn', 'cl', 'gc', 'nb', 'gal'; galaxies to maglim, default 14) -> Promise of [{ id, parents, n, names, objs: [[name, ra, dec, z|null, M500|null], ...], ra, dec }], by sub-survey and tile number. Opens the sky map data if needed.
  P.tilesWith = function (grp, maglim) {
    var self = this;
    if (!TW_CLASSES.some(function (c) { return c[0] === grp; })) return Promise.reject(new Error("Unknown class '" + grp + "' (" + TW_CLASSES.map(function (c) { return c[0]; }).join(', ') + ')'));
    return new Promise(function (resolve, reject) {
      if (!self._gd) self._globeOpen();
      var t0 = Date.now();
      (function wait() {
        var g = self._gd;
        if (g && g.sky) return (grp === 'exp' ? self._depthLoad(g) : /^r-/.test(grp) ? self._romanLoad(g) : grp === 'clusters' ? self._rmLoad(g) : self._globeExtra(g)).then(function () {
          resolve(self._tilesWith(g, grp, maglim === undefined ? 14 : maglim).map(function (r) { return { id: r.id, parents: r.parents, n: r.n, names: r.names, objs: r.objs, ra: r.ra, dec: r.dec }; }));
        });
        if (Date.now() - t0 > 15000) return reject(new Error('Sky map data not available'));
        setTimeout(wait, 100);
      })();
    });
  };
  P._globeTilesCsv = function (g, sep) {
    var q = function (v) { v = String(v); return sep === ',' && /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var rows = [];
    g.twRes.forEach(function (r) { r.objs.forEach(function (o) { rows.push([r.tel, r.id, r.by, r.what, r.when, o[0], deg5(o[1]), deg5(o[2]), o[3] == null ? '' : o[3], o[4] == null ? '' : o[4]].map(q).join(sep)); }); });
    return ['telescope', 'observation', 'release_or_proposal', 'survey_or_instrument', 'start', 'object', 'ra_deg', 'dec_deg', 'z', 'm500_1e14msun'].join(sep) + '\n' + rows.join('\n') + '\n';        // one line per object
  };
  P._twShow = function (g, on) { g.twList.style.display = on ? 'block' : 'none'; g.twBox.classList.toggle('eus-open', !!on); };
  P._globeTilesClear = function (g) {
    g.twRes = null; g.twSet = null; g.twMark = null; this._twShow(g, false); g.twList.textContent = ''; g.twMsg.textContent = '';
    [g.twCopy, g.twCsv, g.twClr].forEach(function (b) { b.style.display = 'none'; }); this._globeDraw();
  };
  // ---- observations with objects of one class, for every telescope that is ticked: what is shown of it on the sky at the date
  var TW_TEL = ['roman', 'jwst', 'hst', 'xmm', 'chandra', 'nustar', 'herschel', 'spherex'];      // after Euclid, in the order of the menu
  P._twOn = function (g) {
    var self = this, on = g.misOn || {}; return (this._euclidOn(g) ? ['euclid'] : []).concat(TW_TEL.filter(function (m) { return m === 'roman' ? ROMAN_SV.some(function (L) { return on['roman-' + L[0]]; }) : m === 'spherex' ? on['spherex-period'] : on[m]; }));
  };
  // what the list depends on: when it changes, an open list is made anew (_twFollow, after every drawing)
  P._twKey = function (g) {
    var on = this._twOn(g), k = [on.join()], s = g.ssel || {}; if (on[0] === 'euclid') k.push(Object.keys(s).filter(function (x) { return s[x]; }).join(), g.rel ? 1 : 0);
    if (on.indexOf('roman') >= 0) k.push(g.roman ? this._romanOn(g) : 'r');
    on.forEach(function (m) { var M = g.mis && g.mis[m]; if (MIS_COL[m]) k.push(M && M.ok ? m + M.items.length : m); });
    if (on.some(function (m) { return m !== 'euclid' && m !== 'roman'; })) k.push(Math.floor(this._misDate(g) / 864e5), g.misSel ? g.misSel.id || (g.misSel.id = Math.random()) : '');
    if (on.indexOf('spherex') >= 0) { var n = this._sphNow(g); k.push(n ? n.p : '-'); }
    return k.join('|');
  };
  P._twFollow = function (g) {
    var self = this; if (!g.twRes || g.twBusy) return; var k = this._twKey(g); if (k === g.twKey) { clearTimeout(g.twT); g.twT = 0; g.twNew = null; return; }
    if (g.twNew === k) return; g.twNew = k; clearTimeout(g.twT); g.twT = setTimeout(function () { g.twT = 0; g.twNew = null; if (g.twRes) self._globeTilesList(g, g.twRes.cls); }, 400);      // not while the date is playing
  };
  P._twLoad = function (g, grp) {                                                            // the data of the ticked telescopes and of the class; a telescope that fails is left out
    var self = this, on = this._twOn(g), W = [grp === 'exp' ? this._depthLoad(g) : grp === 'clusters' ? this._rmLoad(g) : this._globeExtra(g)]; if (/^r-/.test(grp) || on.indexOf('roman') >= 0) W.push(this._romanLoad(g)); if (grp === 'grb') W.push(this._trLoad(g));
    on.forEach(function (m) { if (m === 'spherex') { self._sphLoad(g); W.push(g.sphP); } else if (MIS_COL[m]) W.push(Promise.resolve(self._misLoad(g, m)).then(function () { return self._misOutl(g, m); })); });
    return Promise.all(W);
  };
  // objects by declination (bands of 1 degree) and right ascension; near(c, rad, f): f(object) for those within rad of the unit vector c
  function skyIndex(list) {
    var B = {}; list.forEach(function (o) { var b = Math.floor(o[2]); (B[b] || (B[b] = [])).push({ o: o, a: ((o[1] % 360) + 360) % 360, v: vec(o[1], o[2]) }); });
    Object.keys(B).forEach(function (b) { B[b].sort(function (p, q) { return p.a - q.a; }); });
    return function (c, rad, f) {
      var q = lonlat(c), s = rad * R2D + 1e-4, cm = Math.cos(rad) - 1e-9, top = Math.abs(q[1]) + s, da = top >= 89 ? 180 : Math.min(180, s / Math.cos(top * D2R) * 1.02);
      for (var b = Math.floor(q[1] - s); b <= Math.floor(q[1] + s); b++) {
        var L = B[b]; if (!L) continue;
        for (var t = -360; t <= 360; t += 360) {
          var lo = q[0] - da + t, hi = q[0] + da + t; if (hi < 0 || lo >= 360 || da >= 180 && t) continue; if (da >= 180) { lo = -1; hi = 361; }
          var i = 0, j = L.length; while (i < j) { var m = (i + j) >> 1; if (L[m].a < lo) i = m + 1; else j = m; }
          for (; i < L.length && L[i].a <= hi; i++) { var v = L[i].v; if (v[0] * c[0] + v[1] * c[1] + v[2] * c[2] >= cm) f(L[i].o, v); }
        }
      }
    };
  }
  P._obsWith = function (g, grp, maglim) {                                                   // -> rows { m, tel, id, by, what, when, objs, ra, dec, t, k (tile) | V, c, rad (outlines) }
    var self = this, on = this._twOn(g), out = [], d = this._misDate(g), num = function (a, b) { return a - b || (a < b ? -1 : a > b ? 1 : 0); }; out.n = {};
    function iso(t) { return isNaN(t) ? 'planned' : new Date(t).toISOString().slice(0, 10) + (t > d ? ' (planned)' : ''); }
    function add(m, L) { out.n[m] = L.length; L.forEach(function (x) { x.m = m; out.push(x); }); }
    if (on[0] === 'euclid') { var T = this._tilesWith(g, grp, maglim); out.exp = T.exp; add('euclid', T.map(function (x) { return { tel: 'Euclid', id: x.id, by: x.rel, what: x.parents.join('/'), when: '', objs: x.objs, ra: x.ra, dec: x.dec, t: x.t, k: x.k }; })); on = on.slice(1); }
    if (TW_EUCLID[grp]) { out.only = true; return out; }
    var rs = /^r-/.test(grp) && g.roman ? g.roman.man.surveys.filter(function (s) { return 'r-' + s.key === grp; })[0] : null, obs = this._twObjs(g, grp, maglim), near = skyIndex(obs);
    function prop(o) { return [o[0], o[1], o[2], typeof o[10] === 'number' ? o[10] : null, typeof o[11] === 'number' ? o[11] : null]; }
    function inRoman(c, Vs, rad) {                                                           // centre or a corner in the Roman survey -> [its name, position]
      var p = lonlat(c), R = rs.rings.filter(function (q) { return q.c[0] * c[0] + q.c[1] * c[1] + q.c[2] * c[2] >= Math.cos(Math.min(Math.PI, q.rad + rad)) - 1e-9; }); if (!R.length) return null;
      function at(ra, dec) { return R.some(function (q) { return romanIn(q, ra, dec); }); }
      var ok = at(p[0], p[1]); for (var a = 0; !ok && a < Vs.length; a++) for (var i = 0; !ok && i < Vs[a].length; i += 3) { var q = lonlat([Vs[a][i], Vs[a][i + 1], Vs[a][i + 2]]); ok = at(q[0], q[1]); }
      return ok ? [rs.name, p[0], p[1], null, null] : null;
    }
    on.forEach(function (m) {
      var L = [];
      if (m === 'roman') {                                                                   // planned areas, no single observations yet: a row per object
        if (!g.roman) return; var sv = g.roman.man.surveys.filter(function (s) { return g.misOn['roman-' + s.key]; });
        obs.forEach(function (o) { var b = self._romanAt(g, o[1], o[2]); if (b) sv.forEach(function (s, i) { if (b & (1 << s.bit)) L.push({ tel: 'Roman', id: s.name.replace(/^Roman /, ''), by: '', what: 'WFI', when: 'planned', objs: [prop(o)], ra: o[1], dec: o[2], i: i }); }); });
        L.sort(function (a, b) { return a.i - b.i || a.ra - b.ra; });
      } else if (m === 'spherex') {                                                          // the fields of the planning period, up to the date
        var X = g.sph, now = X && self._sphNow(g); if (!now) { out.n[m] = 0; return; }
        var F = X.man.field, hx = Math.tan(F[2][0] * D2R), hy = Math.tan(F[2][1] * D2R), name = X.man.periods[now.p][0];
        for (var i = X.at[now.p][0]; i <= now.i; i++) {
          if (X.per[i] !== now.p) continue; var a = X.ra[i] * D2R, e = X.dec[i] * D2R, q = X.pa[i] * D2R, ca = Math.cos(a), sa = Math.sin(a), cd = Math.cos(e), sd = Math.sin(e), c = [cd * ca, cd * sa, sd], cq = Math.cos(q), sq = Math.sin(q), hit = [];
          near(c, 6 * D2R, function (o, p) { var w = p[0] * c[0] + p[1] * c[1] + p[2] * c[2], u = -p[0] * sd * ca - p[1] * sd * sa + p[2] * cd, v = -p[0] * sa + p[1] * ca; if (Math.abs(u * cq + v * sq) <= hx * w && Math.abs(-u * sq + v * cq) <= hy * w) hit.push(prop(o)); });
          var V = null; if (rs) { V = [flat(sphField(X, i))]; var z = inRoman(c, V, 6 * D2R); if (z) hit.push(z); } if (!hit.length) continue;
          L.push({ tel: 'SPHEREx', id: name + '_' + ('000' + X.big[i]).slice(-4) + '_' + X.small[i], by: '', what: 'all detectors', when: iso(X.t[i]), objs: hit, ra: X.ra[i], dec: X.dec[i], V: V || [flat(sphField(X, i))], c: c, rad: 6 * D2R });
        }
      } else {
        var M = g.mis[m]; if (!M || !M.ok) return; var by = new Map(), nm = M.man.name;
        self._misItems(g, false).forEach(function (it) {
          if (it.m !== m) return; var hit = [], rl = it.real || null;
          near(it.c, rl ? rl.rad : it.off ? REAL_MAX : it.rad, function (o) { if (it.off) rl = realOf(it); if (rl ? rl.R.some(function (q) { return inRing(q, o[1], o[2]); }) : inRing(it.poly, o[1], o[2])) hit.push(prop(o)); });
          if (rs) { var z = inRoman(it.c, [it.V], it.rad); if (z) hit.push(z); } if (!hit.length) return;
          var key = it.prog + ':' + (it.obs !== '' ? it.obs : it.prog ? it.tgt + '|' + it.inst : it.key), x = by.get(key), p = lonlat(it.c);      // one row per observation; Hubble, without observation numbers: per proposal, target and instrument
          if (!x) { by.set(key, x = { tel: nm, id: it.obs === '' ? it.prog ? 'prop. ' + it.prog : 'mosaic' : m === 'jwst' ? it.prog + ':' + it.obs : String(it.obs), by: it.prog ? String(it.prog) : '', inst: [], t0: it.t, objs: [], had: {}, its: [], ra: p[0], dec: p[1], prog: it.prog || 0, obs: it.obs }); L.push(x); }
          if (x.inst.indexOf(it.inst) < 0) x.inst.push(it.inst); if (it.t < x.t0) x.t0 = it.t; x.its.push(it);
          hit.forEach(function (o) { if (rs) { if (!x.objs.length) x.objs.push(o); return; } var h = o[0] + o[1]; if (!x.had[h]) { x.had[h] = 1; x.objs.push(o); } });
        });
        L.forEach(function (x) {
          var C = self._misCentre(x.its); x.what = x.inst.join(' + '); x.when = iso(x.t0); x.V = []; x.its.forEach(function (it) { if (it.real) x.V = x.V.concat(it.real.V); else x.V.push(it.V); }); x.c = vec(C[0], C[1]); x.rad = C[2] * D2R; x.ra = C[0]; x.dec = C[1]; x.had = x.its = null;
        });
        L.sort(function (a, b) { return num(a.prog, b.prog) || num(a.obs, b.obs) || num(a.t0, b.t0); });
      }
      add(m, L);
    });
    return out;
  };
  function flat(Q) { var V = new Float32Array(3 * Q.length); Q.forEach(function (v, i) { V[3 * i] = v[0]; V[3 * i + 1] = v[1]; V[3 * i + 2] = v[2]; }); return V; }
  P._globeTilesList = function (g, grp) {
    var self = this, label = (TW_CLASSES.filter(function (c) { return c[0] === grp; })[0] || [0, grp, grp])[2], run = g.twRun = (g.twRun || 0) + 1;
    if (!g.sky) { g.twMsg.textContent = 'The sky map data are still loading.'; return; }
    g.twMsg.textContent = 'Searching …'; g.twBusy = true;
    return this._twLoad(g, grp).then(function () { return new Promise(function (ok) { setTimeout(ok, 20); }); }).then(function () {      // the line above is painted first
      if (g.twRun !== run) return;
      g.twKey = self._twKey(g); var on = self._twOn(g), res = self._obsWith(g, grp, 14); res.cls = grp; g.twRes = res; g.twSet = res; g.twMark = null; g.twBusy = false;
      g.twList.textContent = ''; g.twList.scrollTop = 0;
      var tb = el('table', 'eus-gtt', g.twList), hr = el('tr', 'eus-gth', el('thead', '', tb));
      var hasZ = res.some(function (r) { return r.objs.some(function (o) { return o[3] != null || o[4] != null; }); });
      ['Telescope', 'Observation', 'Target', 'RA, Dec (deg)'].concat(hasZ ? ['z · M500'] : [], ['', 'Survey, instrument', 'Release, proposal', 'Start']).forEach(function (h) { el('th', '', hr, h); });
      tb = el('tbody', '', tb);
      function add(r) {
        var row = el('tr', 'eus-gtr', tb), shown = r.objs.slice(0, 3);
        el('td', '', row, r.tel).style.color = r.m === 'spherex' ? SPH : MIS_COL[r.m] || (r.m === 'roman' ? '#ff8a5c' : '#33b89f'); el('td', 'eus-gtid', row, r.id);
        var tn = el('td', 'eus-gtn', row), tc = el('td', 'eus-gtp', row), tz = hasZ ? el('td', 'eus-gtz', row) : null, tk = el('td', 'eus-gtk', row);       // targets | coordinates (selectable text) | copy icons, one line per target
        shown.forEach(function (o) {
          el('div', '', tn, o[0]); var txt = posTxt(o[1], o[2]); el('div', '', tc, txt);
          if (tz) el('div', '', tz, [o[3] == null ? '' : o[3], o[4] == null ? '' : o[4]].join(' · ').replace(/^ · $/, ''));
          var cb = el('button', 'eus-gcp', el('div', '', tk)); cb.type = 'button'; cb.title = 'Copy ' + txt; cb.setAttribute('aria-label', 'Copy coordinates of ' + o[0]); copyIcon(cb);
          cb.addEventListener('click', function (e) {
            e.stopPropagation(); clip(g.win, txt, function (ok) { cb.classList.add(ok ? 'eus-gok' : 'eus-gno'); setTimeout(function () { cb.classList.remove('eus-gok', 'eus-gno'); }, 1200); g.twMsg.textContent = ok ? 'Copied ' + txt : 'Copy failed: select the coordinates and copy by hand.'; });
          });
        });
        if (r.objs.length > shown.length) { el('div', '', tn, '… ' + (r.objs.length - shown.length) + ' more'); el('div', '', tc); if (tz) el('div', '', tz); el('div', '', tk); }
        el('td', 'eus-gtsub', row, r.what); el('td', 'eus-gtrel', row, r.by); el('td', 'eus-gtsub', row, r.when);
        row.addEventListener('click', function () {
          var sl = (g.win || root).getSelection && (g.win || root).getSelection(); if (sl && String(sl).length) return;       // selecting coordinates must not fly away
          g.sel = r.t ? { t: r.t, k: r.k } : null; g.selObj = null; g.twMark = { objs: r.objs, grp: grp, row: r.V ? r : null }; g.searched = true;
          g.selTxt.textContent = 'Selected: ' + (r.t ? 'tile' : r.tel) + ' ' + r.id + ' · ' + [r.t ? r.by : '', r.what, r.when].filter(Boolean).join(' · ');
          self._globeGoTo(g, true, { ra: r.ra, dec: r.dec, fov: r.V ? Math.max(0.4, Math.min(60, r.rad * R2D * 6)) : r.t ? 2.5 : 5 });
        });
      }
      var n = 0; function more() { for (var e = Math.min(res.length, n + 300); n < e; n++) add(res[n]); }
      more(); g.twList.onscroll = function () { if (n < res.length && g.twList.scrollTop + g.twList.clientHeight > g.twList.scrollHeight - 600) more(); };      // long lists: further rows when they are needed
      self._twShow(g, res.length); g.twList.scrollTop = 0;
      if (!on.length) g.twMsg.textContent = 'Tick a telescope above.'; else if (TW_EUCLID[grp] && on[0] !== 'euclid') g.twMsg.textContent = 'This is only for Euclid tiles: tick Euclid above.';
      else if (grp === 'exp') g.twMsg.textContent = res.length + ' Euclid tile' + (res.length === 1 ? '' : 's') + ' with ≥ ' + res.exp.n + ' exposures on ≥ ' + res.exp.a + ' % of the area (whole survey plan without the ice age' + (g.depth ? ', ' + g.depth.hd.rsd : '') + ')'; else
      g.twMsg.textContent = res.length.toLocaleString('en-US') + (res.only ? ' Euclid tile' : ' observation') + (res.length === 1 ? '' : 's') + ' with a ' + label + (grp === 'gal' ? ' (mag ≤ 14)' : '') + (res.only ? ' (' + self._relRange(g).join(' + ') + ')' : ': ') + (res.only ? [] : on).map(function (m) {
        var k = res.n[m], nm = m === 'euclid' ? 'Euclid' : m === 'spherex' ? 'SPHEREx' : m === 'roman' ? 'Roman' : g.mis[m] && g.mis[m].man ? g.mis[m].man.name : m;
        return nm + ' ' + (k === undefined ? 'not available' : k.toLocaleString('en-US')) + (m === 'euclid' ? ' (' + self._relRange(g).join(' + ') + ')' : ''); }).join(', ') + (g.extraOk === false ? ' (skyextra.json not loaded: partial list)' : '');
      [g.twCopy, g.twCsv, g.twClr].forEach(function (b) { b.style.display = res.length ? '' : 'none'; }); g.twClr.style.display = '';
      self._globeDraw();
    }).catch(function (e) { if (g.twRun === run) g.twBusy = false; if (!/^(Exposure|This)/.test(g.twMsg.textContent)) g.twMsg.textContent = 'The list failed: ' + e.message; });
  };
  // a tile by its number: the entry that is shown (a survey that is switched on, a deep tile before a wide one), the other surveys that list it, and its centre
  P._tileById = function (g, id) {
    var sky = g.sky, hits = [];
    Object.keys(sky.tiles).forEach(function (k) { sky.tiles[k].forEach(function (t) { if (String(t[0]) === String(id)) hits.push({ t: t, k: k }); }); });
    if (!hits.length) throw new Error('Tile ' + id + ' is not in the DR1 tiling.');
    function deep(h) { var c = h.t[3]; return c ? (Math.max(c[1], c[3], c[5], c[7]) - Math.min(c[1], c[3], c[5], c[7])) / 1000 < 0.4 : false; }
    hits.sort(function (a, b) { return (!!g.off[a.k] - !!g.off[b.k]) || (deep(b) - deep(a)) || (sky.tiles[b.k].length - sky.tiles[a.k].length); });
    var h = hits[0], c = h.t[3], dr = 0, dd = 0;
    if (c) for (var i = 0; i < 4; i++) { dr += c[2 * i] / 4000; dd += c[2 * i + 1] / 4000; }       // centre of the footprint (the table's RA/Dec is the mean of the detected objects)
    return { ra: ((h.t[1] + dr) % 360 + 360) % 360, dec: h.t[2] + dd, name: 'Tile ' + id, fov: 2.5, tile: { t: h.t, k: h.k, others: hits.slice(1).map(function (o) { return o.k; }) } };
  };
  P._globeSearch = function (g, text) {
    var self = this; text = (text || '').trim(); if (!text) return;
    function say(msg) { g.selTxt.textContent = ''; g.selTxt.appendChild(document.createTextNode(msg)); }
    if (!g.sky) { say('The sky map data are still loading.'); return; }
    say('Searching …');
    var rq = ++g.rq;
    this._globeExtra(g).then(function () {
      var tm = text.match(/^(?:tile[\s_-]*)?(\d{9})$/i);                              // nine digits = a Euclid tile number ('102140334', 'TILE102140334')
      if (tm) return self._tileById(g, tm[1]);
      var c = parseCoord(text), r = c ? Object.assign(c, { name: c.ra.toFixed(4) + ', ' + (c.dec >= 0 ? '+' : '') + c.dec.toFixed(4), fov: 3, coords: true }) : self._globeLookup(g, text);
      return r || self._globeOnline(text);
    }).then(function (r) {
      if (rq !== g.rq) return;
      if (g.twRes) self._globeTilesClear(g);                                         // a new search closes the tile list and its outlines
      if (r.tile) {                                                                   // a tile number: rotate to it and highlight it, nothing else to resolve
        g.selObj = null; g.sel = { t: r.tile.t, k: r.tile.k }; g.selTxt.textContent = '';
        g.selTxt.appendChild(document.createTextNode('Tile ' + r.tile.t[0] + ' \u00b7 ' + r.tile.k + (r.tile.others.length ? ' (also ' + r.tile.others.join(', ') + ')' : '') + ' \u00b7 ' + r.ra.toFixed(3) + ', ' + (r.dec >= 0 ? '+' : '') + r.dec.toFixed(3)));
        g.searched = true; self._globeGoTo(g, true, { ra: r.ra, dec: r.dec, fov: r.fov }); return;
      }
      var tl = self._tileAt(g, r.ra, r.dec), b = tl.best, pos = r.ra.toFixed(3) + ', ' + (r.dec >= 0 ? '+' : '') + r.dec.toFixed(3);
      g.selObj = { name: r.name, kind: 'target', ra: r.ra, dec: r.dec, z: r.ref && r.ref[10], M: r.ref && r.ref[11], cats: r.ref && r.ref[12], rm: r.grp === 'rm' && r.ref ? r.ref.slice(13, 19) : undefined, grp: r.grp, coords: !!r.coords, noLinks: !!r.coords || r.fov >= 40, ned: r.ned !== undefined ? r.ned : hasNed(r.grp) }; g.sel = b ? { t: b.t, k: b.k } : null;
      g.selTxt.textContent = '';
      g.selTxt.appendChild(document.createTextNode((r.coords ? pos : r.name + ' (' + pos + ')') + propsTxt(g, g.selObj) + ' · ' + (b ? (b.deep ? 'deep' : 'wide') + ' tile ' + b.t[0] + ' · ' + b.k + (tl.n > 1 ? ' (+' + (tl.n - 1) + ' more)' : '') : 'no DR1 tile here') + (r.coords ? '' : ' · ')));
      if (!r.coords && r.fov < 40) addLinks(g.selTxt, r.name, r.ned !== undefined ? r.ned : hasNed(r.grp));         // not for constellations
      g.searched = true;
      self._globeGoTo(g, true, { ra: r.ra, dec: r.dec, fov: b ? Math.min(r.fov, 2.5) : r.fov });
    }, function (e) { if (rq === g.rq) say(e.message); });
  };
  P._globePop = function (g) {
    var self = this; if (g.win && !g.win.closed) { g.win.focus(); return; }
    var w = root.open('', 'eusurvey-skymap', 'popup=yes,location=no,toolbar=no,menubar=no,status=no,scrollbars=no,resizable=yes,width=' + Math.max(440, g.root.offsetWidth) + ',height=' + (g.root.offsetHeight + 30));
    if (!w) { g.info.textContent = 'Pop-up blocked: allow pop-ups for this site to use a separate window'; return; }
    var d = w.document; d.title = 'Space survey viewer'; d.body.style.cssText = 'margin:0;background:#05070a';
    var st = d.createElement('style'); st.textContent = CSS + '.eus-pop{position:fixed;left:0;top:0;right:0;bottom:0;border-radius:0}.eus-pop .eus-dlg{resize:none;border:1px solid #ffffff20;box-sizing:border-box;border-radius:0;max-width:none;max-height:none}.eus-pop .eus-dh{cursor:default}'; d.head.appendChild(st);
    var wrap = d.createElement('div'); wrap.className = 'euz eus-pop'; d.body.appendChild(wrap); var cs = root.getComputedStyle(g.root.parentNode); wrap.style.fontFamily = cs.fontFamily; wrap.style.lineHeight = cs.lineHeight;      // the page's text style does not reach the new window
    g.saved = g.root.style.cssText; g.home = g.root.parentNode; wrap.appendChild(g.root);
    g.root.style.cssText = 'position:static;display:flex;width:100%;height:100%';
    g.win = w; g.popBtn.textContent = '\u2199'; g.popBtn.title = 'Dock back into the page';
    var redraw = function () { self._globeDraw(); };
    w.addEventListener('resize', redraw); if (w.ResizeObserver) { g.ro2 = new w.ResizeObserver(redraw); g.ro2.observe(g.body); }
    w.addEventListener('pagehide', function () { self._globeDock(g, true); });
    this._globeDraw();
  };
  P._globeDock = function (g, closed) {
    var w = g.win; if (!w) return; g.win = null; g.st.turn = null; if (g.st2) g.st2.turn = null;
    if (g.ro2) { g.ro2.disconnect(); g.ro2 = null; }
    g.home.appendChild(g.root); g.root.style.cssText = g.saved; g.popBtn.textContent = '\u2197'; g.popBtn.title = 'Open in a separate window';
    if (!closed) try { w.close(); } catch (e) {}
    this._globeDraw();
  };
  // the contact line. Its address is in no file in plain text: it is put together in the page once somebody moves the pointer, touches or types there, and the mail link
  // when the pointer is on it. That keeps it from programs that only read the files or load the page.
  function contact(box, area) {
    var C = [303, 301, 140, 294, 319, 341, 333, 199, 350, 312, 337, 353, 327, 325, 311, 360], a = el('a', '', box), done = false;
    box.insertBefore(document.createTextNode('Contact: Mischa Schirmer (MPIA), '), a); a.textContent = 'e-mail'; a.tabIndex = 0;
    function adr() { return C.map(function (c, i) { return String.fromCharCode((c - i) / 3); }).reverse().join(''); }
    function show() { if (done) return; done = true; a.textContent = adr(); }
    function link() { show(); a.href = 'mail' + 'to:' + adr(); }
    ['pointermove', 'pointerdown', 'keydown'].forEach(function (t) { area.addEventListener(t, function (e) { if (e.isTrusted) show(); }, { passive: true }); });
    ['pointerenter', 'pointerdown', 'focus'].forEach(function (t) { a.addEventListener(t, function (e) { if (e.isTrusted) link(); }); });
  }
  P._globeDraw = function () { var g = this._gd; this._globePaint(); if (g) { (g.lives || []).forEach(function (f) { f(); }); g.lastDraw = performance.now(); this._twFollow(g); } };
  P._globePaint = function () {
    var g = this._gd; if (!g || g.hold || !g.visible()) return; this._secSync(g); if (!g.ro && (g.selObj && g.selObj.live && !g.selObj.live() || g.sel && g.sel.click && g.off[g.sel.k])) this._selDrop(g);
    // while the view changes quickly (drag, zoom, slew, playback) the raster layers are drawn coarser and small footprints of the other missions simpler; one full-quality frame follows when it stops
    var O = g.ro, self0 = this, tnow = performance.now(); g.fast = !O && tnow - (g.lastDraw || 0) < 90;        // O: offline (movie frame, PDF): always full quality
    clearTimeout(g.refT); if (g.fast) g.refT = setTimeout(function () { g.lastDraw = 0; self0._globeDraw(); }, 140);
    var cv = g.cv, dpr = O ? O.k : (g.win || root).devicePixelRatio || 1, w = O ? O.w : cv.clientWidth, h = O ? O.h : cv.clientHeight; if (!w || !h) return; g.nowAt = [];        // nowAt: the current fields and icons on the canvas, for the tooltip
    if (!O && (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr))) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    var ctx = O ? O.ctx : g.ctx, s = g.st, cx = w / 2, cy = h / 2, R = s.R, sp = Math.sin(s.phi), cp = Math.cos(s.phi), sky = g.sky;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#05070a'; ctx.fillRect(0, 0, w, h);
    var passes = g.Ps = this._globePasses(g, w, h);
    g.view = { w: w, h: h }; g.objs = []; if (g.lsPan && !(g.ls && g.ls.done)) g.lsPan.style.display = 'none';
    for (var pi = 0; pi < passes.length; pi++) {                                           // twin: each globe in its half of the canvas
    var PJ = g.P = passes[pi], proj = PJ.proj, projF = PJ.projF, s = PJ.st, sp = Math.sin(s.phi), cp = Math.cos(s.phi), cx = PJ.cx; R = PJ.R;
    g.proj = proj; var clip = passes.length > 1;
    if (clip) { ctx.save(); ctx.beginPath(); ctx.rect(PJ.x0, 0, PJ.x1 - PJ.x0, h); ctx.clip(); }
    var fov = PJ.fov;                                                                      // degrees across the shorter side (all-sky views: 180 at full size)
    // sphere limb + graticule
    if (PJ.mode !== 'globe' || R * 1.0 < Math.max(w, h)) { PJ.limb(ctx); ctx.fillStyle = '#0a0f15'; ctx.fill(); ctx.strokeStyle = '#ffffff30'; ctx.lineWidth = 1; ctx.stroke(); }
    var step = !g.layers.grid ? 0 : fov > 120 ? 30 : fov > 50 ? 15 : fov > 20 ? 5 : fov > 6 ? 1 : 0.5;
    var GP = path2d(), gp = GP;                                                           // the grid: built here, drawn over the background maps (Gaia, SPHEREx are opaque)
    if (!step) step = 1e9;
    function path(pts) { var P2 = gp || ctx, on = false, pq = null; pts.forEach(function (q) { if (q[2]) { if (on && !PJ.jump(pq, q)) P2.lineTo(q[0], q[1]); else P2.moveTo(q[0], q[1]); on = true; pq = q; } else on = false; }); }      // the grid, then (gp null) the canvas
    var d, r2, pts;
    if (g.layers.grid) {                                                         // only the part of the graticule that can be on screen
      var vr = PJ.mode !== 'globe' ? 180 : Math.asin(Math.min(1, Math.hypot(w, h) / 2 / R)) * R2D + step, dc = s.phi * R2D, dlo = Math.max(-90, dc - vr), dhi = Math.min(90, dc + vr);
      var full = PJ.mode !== 'globe' || dlo <= -89.9 || dhi >= 89.9 || vr >= 89, rw = full ? 180 : Math.min(180, vr / Math.max(0.01, Math.cos(Math.max(Math.abs(dlo), Math.abs(dhi)) * D2R)));
      var lc = s.lam * R2D, rlo = full ? 0 : lc - rw, rhi = full ? 360 : lc + rw, ds = Math.max(0.02, Math.min(step / 4, vr / 60));
      if (PJ.mode !== 'globe') ds = Math.max(ds, 1);
      for (d = Math.ceil(dlo / step) * step; d <= dhi; d += step) { if (d <= -90 || d >= 90) continue; pts = []; for (r2 = rlo; r2 <= rhi + 1e-9; r2 += ds / Math.max(0.05, Math.cos(d * D2R))) pts.push(projF(r2, d)); pts.push(projF(rhi, d)); path(pts); }
      // meridians thin out towards the poles: those of a step (1, 5, 15, 30 deg ...) end at the parallel beyond which they would be closer than 60 px; every 90 deg one reaches the pole
      var cuts = [0.5, 1, 5, 15, 30, 90].filter(function (S) { return S >= step; }).map(function (S) {
        var cut = S === 90 ? 90 : Math.ceil(Math.acos(Math.min(1, 60 / (S * D2R * R))) * R2D / step) * step; return [S, cut >= 90 && S < 90 && step < 30 ? 90 - step : cut]; });
      for (r2 = Math.ceil(rlo / step) * step; r2 < (full ? 360 : rhi + 1e-9); r2 += step) {
        var cut = 0; cuts.forEach(function (c) { if (r2 % c[0] === 0) cut = Math.max(cut, c[1]); });
        var m0 = Math.max(dlo, -cut), m1 = Math.min(dhi, cut); if (m0 >= m1) continue;
        pts = []; for (d = m0; d < m1; d += ds) pts.push(projF(r2, d)); pts.push(projF(r2, m1)); path(pts);
      }
    }
    gp = null;
    function gridDraw() { if (!g.layers.grid) return; ctx.save(); ctx.strokeStyle = bgOn(g) ? '#ffffff38' : '#ffffff1c'; ctx.lineWidth = 1; ctx.stroke(GP); ctx.restore(); }   // over a map: a little brighter
    if (!sky) { gridDraw(); if (clip) ctx.restore(); continue; }
    // Milky Way: galactic brightness raster (see scripts/make_tiling.py), sampled per screen pixel
    this._globeMW(g, ctx, w, h, cx, cy, R); gridDraw();
    // g.objs: what is drawn (screen x, y, kind, ref): for hover and click
    // stars (brightest first; the magnitude limit follows the field of view)
    if (g.layers.stars && g.stars) {
      var S = g.stars, lim = fov > 140 ? 4 : fov > 80 ? 5 : fov > 40 ? 6 : fov > 20 ? 7 : 8.4, lo = 0, hi = S.n;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (S.mag[mid] <= lim) lo = mid + 1; else hi = mid; }
      ctx.fillStyle = 'rgba(232,232,222,.85)';
      for (var i = 0; i < lo; i++) {
        if (PJ.fast) { var dl = S.ra[i] - s.lam, cl = Math.cos(dl), c = sp * S.sd[i] + cp * S.cd[i] * cl; if (c <= 0) continue;
          var x = cx - R * S.cd[i] * Math.sin(dl), y = cy - R * (cp * S.sd[i] - sp * S.cd[i] * cl); }
        else { var qs = proj(S.ra[i] * R2D, Math.asin(S.sd[i]) * R2D); if (!qs[2]) continue; x = qs[0]; y = qs[1]; }
        if (x < -3 || x > w + 3 || y < -3 || y > h + 3) continue;
        g.objs.push([x, y, 0, i]);
        var rr = Math.max(0.55, 0.42 * (8.8 - S.mag[i])) * (fov < 20 ? 1.25 : 1);
        if (rr < 1) ctx.fillRect(x - rr, y - rr, 2 * rr, 2 * rr); else { ctx.beginPath(); ctx.arc(x, y, rr, 0, 6.2832); ctx.fill(); }
      }
    }
    // deep-sky objects: galaxies, globular clusters, planetary nebulae, galaxy clusters, galactic nebulae, standard stars. Drawn after the tiles and the
    // fields of the surveys and missions, opaque, so that nothing covers them (drawDso below); on the depth map in brighter colours
    var overD = onDepth(g);
    function drawDso() {
      if (!sky.dso) return;
      var clCount = {}, clDrawn = new Set(), trackCl = !!g.layers.cl;
      var host = self0, mlim = fov > 100 ? 9 : fov > 50 ? 11 : fov > 25 ? 12.5 : 99, lab = fov < 10;
      var v0 = PJ.cull.v[0], v1 = PJ.cull.v[1], v2 = PJ.cull.v[2], vmin = PJ.cull.cos;     // view centre (equatorial); cosine of the angular radius of the canvas
      ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.lineWidth = 1;
      [['gal', '#d08fd0', function (x, y) { ctx.moveTo(x + 4.5, y); ctx.ellipse(x, y, 4.5, 2.4, 0, 0, 6.2832); }],
       ['gc', '#3d8bff', function (x, y) { ctx.moveTo(x + 3.6, y); ctx.arc(x, y, 3.6, 0, 6.2832); ctx.moveTo(x - 3.6, y); ctx.lineTo(x + 3.6, y); ctx.moveTo(x, y - 3.6); ctx.lineTo(x, y + 3.6); }],
       ['pn', '#5fd0b0', function (x, y) { ctx.moveTo(x + 2.6, y); ctx.arc(x, y, 2.6, 0, 6.2832); ctx.moveTo(x - 6, y); ctx.lineTo(x - 3.4, y); ctx.moveTo(x + 3.4, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y - 3.4); ctx.moveTo(x, y + 3.4); ctx.lineTo(x, y + 6); }],
       ['cl', '#ff4040', function (x, y) { ctx.moveTo(x, y - 5); ctx.lineTo(x + 5, y); ctx.lineTo(x, y + 5); ctx.lineTo(x - 5, y); ctx.lineTo(x, y - 5); }],
       ['nb', '#ffb347', function (x, y) { ctx.rect(x - 3.5, y - 3.5, 7, 7); }],
       ['hcg', '#ff8fb8', function (x, y) { [[-3, -3], [3, -3], [-3, 3], [3, 3]].forEach(function (d) { ctx.moveTo(x + d[0] + 1.7, y + d[1]); ctx.arc(x + d[0], y + d[1], 1.7, 0, 6.2832); }); }],
       ['arp', '#7bd88f', function (x, y) { ctx.moveTo(x - 0.5, y); ctx.ellipse(x - 2.5, y, 3, 2, 0.5, 0, 6.2832); ctx.moveTo(x + 5.5, y); ctx.ellipse(x + 2.5, y, 3, 2, -0.5, 0, 6.2832); }],
       ['std', '#e6e9ff', function (x, y) { ctx.moveTo(x + 4.5, y); ctx.arc(x, y, 4.5, 0, 6.2832); ctx.moveTo(x - 7, y); ctx.lineTo(x - 2, y); ctx.moveTo(x + 2, y); ctx.lineTo(x + 7, y); ctx.moveTo(x, y - 7); ctx.lineTo(x, y - 2); ctx.moveTo(x, y + 2); ctx.lineTo(x, y + 7); }],
       ['sz', '#ff4040', function (x, y) { ctx.moveTo(x + 5, y); ctx.arc(x, y, 5, 0, 6.2832); ctx.moveTo(x + 2, y); ctx.arc(x, y, 2, 0, 6.2832); }],
       ['rm', '#ff9a3c', function (x, y) { ctx.moveTo(x, y - 5.5); ctx.lineTo(x + 5, y + 3.5); ctx.lineTo(x - 5, y + 3.5); ctx.lineTo(x, y - 5.5); }]].forEach(function (G) {
        if (G[0] === 'rm' && g.layers.rm && !g.rmP && g.sky) host._rmLoad(g);
        if (!g.layers[G[0]] || !sky.dso[G[0]]) return;
        var lk = G[0] === 'rm' ? rmLinks(g) : null;                                              // a redMaPPer cluster that is also an SZ / Abell cluster: drawn as that one
        var nomag = !!NOMAG[G[0]], flt = !!FILT[G[0]];
        var isCl = G[0] === 'cl' || G[0] === 'sz' || G[0] === 'rm', bud = isCl ? clBudget(fov) * (G[0] === 'cl' ? 0.5 : 1) : Infinity, nd = 0, nv = 0;   // clusters: the most massive (richest) first, up to a budget
        var gc = overD ? bright(G[1]) : G[1]; ctx.strokeStyle = gc; ctx.fillStyle = gc; ctx.beginPath(); var names = [], arr = bud < Infinity ? clRanked(g, G[0]) : sky.dso[G[0]];
        for (var k = 0, nk = arr.length; k < nk; k++) {                      // sorted by magnitude (unknown last): stop at the limit
          var o = arr[k], m = o[3];
          if (!nomag && ((m !== null && m > mlim) || (m === null && mlim < 13))) break;
          if (flt && !host._srcKeep(g, G[0], o)) continue;
          if (lk) { var t0 = lk[o[0]]; if (t0 && clDrawn.has(t0.o)) continue; }
          if (o[7] * v0 + o[8] * v1 + o[9] * v2 < vmin) continue;                                         // outside the field of view (no trig needed)
          if (PJ.fast) { var dl = o[4] - s.lam, cl = Math.cos(dl), c = sp * o[6] + cp * o[5] * cl; if (c <= 0) continue;
            var x = cx - R * o[5] * Math.sin(dl), y = cy - R * (cp * o[6] - sp * o[5] * cl); }
          else { var qo = proj(o[1], o[2]); if (!qo[2]) continue; x = qo[0]; y = qo[1]; }
          if (x < -8 || x > w + 8 || y < -8 || y > h + 8) continue;
          nv++; if (nd >= bud) continue; nd++;                                                        // over the budget: only counted
          G[2](x, y); g.objs.push([x, y, 1, o, G[0]]); if (lab) names.push([o[0], x, y]); if (trackCl && (G[0] === 'sz' || G[0] === 'cl')) clDrawn.add(o);
        }
        if (isCl) clCount[G[0]] = [nd, nv];
        if (overD) { ctx.strokeStyle = HALO; ctx.lineWidth = 3.5; ctx.stroke(); ctx.strokeStyle = gc; ctx.lineWidth = 1.5; }
        ctx.stroke(); ctx.lineWidth = 1; names.forEach(function (n) { if (overD) { ctx.strokeStyle = HALO; ctx.lineWidth = 2.5; ctx.strokeText(n[0], n[1] + 7, n[2] + 3); ctx.lineWidth = 1; } ctx.fillText(n[0], n[1] + 7, n[2] + 3); }); ctx.globalAlpha = 1;
      });
      if (!g.ro && g.clCnt) {                                                                  // on screen: how many clusters are left out
        var a = (clCount.sz || [0, 0])[0] + (clCount.cl || [0, 0])[0], b = (clCount.sz || [0, 0])[1] + (clCount.cl || [0, 0])[1];
        var rc = clCount.rm || [0, 0], T = [], fm = function (v) { return v.toLocaleString('en'); };
        if (a < b) T.push('the ' + fm(a) + ' most massive of ' + fm(b) + ' clusters'); if (rc[0] < rc[1]) T.push('the ' + fm(rc[0]) + ' richest of ' + fm(rc[1]) + ' redMaPPer clusters');
        g.clCnt.textContent = T.length ? 'Showing ' + T.join(' and ') + ' in view; zoom in or filter for more' : g.rmOk === false ? 'redmapper.json could not be loaded' : '';
        g.clCnt.style.display = g.clCnt.textContent && g.layers.cl ? '' : 'none';
      }
    }
    // constellations
    if (g.layers.con) {
      ctx.strokeStyle = '#5b7da3'; ctx.lineWidth = 1; ctx.beginPath();
      sky.lines.forEach(function (seg) { path(seg.map(function (p) { return proj(p[0], p[1]); })); });
      ctx.stroke();
      ctx.fillStyle = '#7f98b5'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
      sky.names.forEach(function (n) { var q = proj(n[2], n[3]); if (q[2] && q[0] > 0 && q[0] < w && q[1] > 0 && q[1] < h) ctx.fillText(n[0], q[0], q[1]); });
    }
    // DR1 tiles: exact footprints from the ESA tile table (muted yellow); overlaps show as doubled outlines
    var id = this._tileId(), skip = null, best = 0.35, self = this, mos = this._mosaic(g), mid = mos ? mos.ids : {};
    if (id == null && !mos && g.footprint) { var hh = g.here; Object.keys(sky.tiles).forEach(function (k) { if (g.off[k]) return; sky.tiles[k].forEach(function (t) { var dd = Math.hypot((t[1] - hh.ra) * Math.cos(hh.dec * D2R), t[2] - hh.dec); if (dd < best) { best = dd; skip = t; } }); }); }
    var edge = g.edge = (sky.tileSize || 0.5333) * D2R * R, big = edge > 5; g.skip = skip;
    // wide tiles first, DR1 and then what the later releases add, each in its colour; the deep tiles (17') on top: nothing of the wide ones shows through
    var lay = [], deepP = null;
    ['DR1'].concat(Object.keys(REL)).forEach(function (r) {
      var L = []; Object.keys(sky.tiles).forEach(function (k) { if (!g.off[k] && (REL[k] ? k : 'DR1') === r) L.push(sky.tiles[k]); }); if (!L.length) return;
      var c = REL[r] ? REL[r][1] : 'rgba(0,204,170', W = tilePath(L, false), D = tilePath(L, true);
      if (W) lay.unshift([W, c, big ? ',.22)' : ',.6)']); if (D) { lay.push([D, c, big ? ',.32)' : ',.8)']); (deepP = deepP || path2d()).addPath(D); D.deep = true; }
    });
    function skipT(t) { return t === skip || t[0] === id || mid[t[0]]; }
    function tilePath(lists, deep, all) {                                                    // deep: true, false or null (both) -> Path2D, null when nothing is in view
      var P = path2d(), n = 0;
      lists.forEach(function (L) { L.forEach(function (t) {
        if (deep !== null && isDeep(t) !== deep || !all && skipT(t)) return;
        var q = proj(t[1], t[2]); if (!q[2] || q[0] < -90 || q[0] > w + 90 || q[1] < -90 || q[1] > h + 90) return;
        if (!big && edge < 2) { P.rect(q[0] - 1, q[1] - 1, 2, 2); n++; return; }
        var f = self._tileCorners(g, t); if (!f) return; n++;
        P.moveTo(f[0][0], f[0][1]); P.lineTo(f[1][0], f[1][1]); P.lineTo(f[2][0], f[2][1]); P.lineTo(f[3][0], f[3][1]); P.lineTo(f[0][0], f[0][1]);
      }); });
      return n ? P : null;
    }
    function onLayer(cut, draw) {                                                            // cut: draw on a canvas of its own first, where parts can be erased
      if (!cut) { draw(ctx); return; }
      if (ctx.vec) { ctx.beginLayer(); draw(ctx); ctx.endLayer(); return; }
      var c = g.tileCv || (g.tileCv = document.createElement('canvas')); if (c.width !== ctx.canvas.width || c.height !== ctx.canvas.height) { c.width = ctx.canvas.width; c.height = ctx.canvas.height; }
      var T = c.getContext('2d'), k = c.width / w; T.setTransform(k, 0, 0, k, 0, 0); T.clearRect(0, 0, w, h); T.lineWidth = 1; draw(T); ctx.drawImage(c, 0, 0, w, h);
    }
    function erase(T, P) { T.globalCompositeOperation = 'destination-out'; T.fillStyle = '#000'; T.fill(P); T.globalCompositeOperation = 'source-over'; }
    ctx.lineWidth = 1;
    onLayer(deepP && lay.some(function (l) { return !l[0].deep; }), function (T) {
      var cut = T === ctx && !T.layer; lay.forEach(function (l) {
        if (l[0].deep && !cut) { erase(T, deepP); cut = true; }
        T.fillStyle = l[1] + l[2]; T.strokeStyle = l[1] + ',.85)'; T.fill(l[0]); if (big) T.stroke(l[0]);
      });
    });
    function drawHl() {                                                                      // highlighted from the list: on top of the survey's fields; wide tiles leave out the deep ones
      if (!g.hl || !sky.tiles[g.hl]) return; var T0 = self._hlTiles(g), W = T0.length && tilePath([T0], false, true), D = T0.length && tilePath([T0], true, true); if (!W && !D) return;
      onLayer(W && deepP, function (T) {
        [W, D].forEach(function (P) {
          if (P === D && (T !== ctx || T.layer)) erase(T, deepP); if (!P) return;
          T.lineWidth = 1; T.fillStyle = big ? 'rgba(40,220,255,.35)' : '#28dcff'; T.strokeStyle = '#28dcff'; T.fill(P); if (big) T.stroke(P);
        });
      });
    }
    var sf = g.sel && this._tileCorners(g, g.sel.t);
    if (sf) {
      ctx.beginPath(); ctx.moveTo(sf[0][0], sf[0][1]); ctx.lineTo(sf[1][0], sf[1][1]); ctx.lineTo(sf[2][0], sf[2][1]); ctx.lineTo(sf[3][0], sf[3][1]); ctx.closePath();
      ctx.fillStyle = 'rgba(40,220,255,.4)'; ctx.strokeStyle = '#28dcff'; ctx.lineWidth = 1.5; ctx.fill(); ctx.stroke();
      if (edge < 4) { ctx.beginPath(); ctx.arc((sf[0][0] + sf[2][0]) / 2, (sf[0][1] + sf[2][1]) / 2, 6, 0, 6.2832); ctx.stroke(); }
    }
    this._rsdDraw(g, ctx, proj, w, h, R, fov);
    this._specDraw(g, ctx, proj, fov);
    drawHl();
    this._romanDraw(g, ctx, w, h);
    this._sphDraw(g, ctx, w, h);
    this._misDraw(g, ctx, proj, w, h, fov);
    // everything below is drawn on top of the tiles and fields: streams and dwarfs, the objects, the selection, the transients (their GW regions translucent)
    this._nbDraw(g, ctx, w, h, fov);
    drawDso();
    if (g.selObj) {
      var so = proj(g.selObj.ra, g.selObj.dec); g.selPos = so;
      if (so[2]) { ctx.beginPath(); ctx.arc(so[0], so[1], 9, 0, 6.2832); ctx.strokeStyle = '#28dcff'; ctx.lineWidth = 1.5; ctx.stroke(); }
    } else g.selPos = null;
    if (!O) this._globePopPlace(g);
    if (g.twSet && g.twSet.length) {                                                // the observations listed under 'Observations with:'
      var tp = path2d(), dots = new Set(), PT = g.P, tc = PT.cull;
      var dot = function (x, y) { var dk = Math.round(x / 2) * 65536 + Math.round(y / 2); if (dots.has(dk)) return; dots.add(dk); if (g.fast) { tp.rect(x - 3, y - 3, 6, 6); return; } tp.moveTo(x + 3.5, y); tp.arc(x, y, 3.5, 0, 6.2832); };      // once per place
      g.twSet.forEach(function (r) {
        if (r.V) {
          if (r.c[0] * tc.v[0] + r.c[1] * tc.v[1] + r.c[2] * tc.v[2] < tc.cos - r.rad) return;
          var q = PT.pve(r.c[0], r.c[1], r.c[2]), pr = r.rad * PT.R * (PT.mode === 'hammer' ? 2 : 1); if (q[0] < -pr - 4 || q[0] > w + pr + 4 || q[1] < -pr - 4 || q[1] > h + pr + 4) return;
          if (pr < 4 || g.fast && pr < 12) { if (q[2]) dot(q[0], q[1]); } else r.V.forEach(function (V) { outline(tp, V); }); return;
        }
        if (!r.t || g.off[r.k]) return;
        q = proj(r.t[1], r.t[2]); if (!q[2] || q[0] < -90 || q[0] > w + 90 || q[1] < -90 || q[1] > h + 90) return;
        if (edge < 3) { dot(q[0], q[1]); return; }
        var f = self._tileCorners(g, r.t); if (!f) return;
        tp.moveTo(f[0][0], f[0][1]); tp.lineTo(f[1][0], f[1][1]); tp.lineTo(f[2][0], f[2][1]); tp.lineTo(f[3][0], f[3][1]); tp.lineTo(f[0][0], f[0][1]);
      });
      ctx.fillStyle = 'rgba(255,122,217,.30)'; ctx.strokeStyle = '#ff7ad9'; ctx.lineWidth = 1.5; if (!g.twMark) ctx.fill(tp); ctx.stroke(tp);                                       // one of them chosen: the others as outlines
    }
    function outline(P2, V) {
      var pts = []; for (var i = 0; i < V.length; i += 3) { var a = g.P.pve(V[i], V[i + 1], V[i + 2]); if (!a[2]) return; pts.push(a); }
      if (!g.P.quadOk(pts)) return; P2.moveTo(pts[0][0], pts[0][1]); for (i = 1; i < pts.length; i++) P2.lineTo(pts[i][0], pts[i][1]); P2.closePath();
    }
    if (g.twMark && g.twMark.row) {                                                 // the one that was clicked in the list
      var mp = path2d(); g.twMark.row.V.forEach(function (V) { outline(mp, V); }); ctx.fillStyle = 'rgba(40,220,255,.25)'; ctx.strokeStyle = '#28dcff'; ctx.lineWidth = 1.5; ctx.fill(mp); ctx.stroke(mp);
    }
    if (g.twMark) {                                                                 // the targets of the tile that was clicked in the list: ringed and named, whatever layers are on; hover and click work on them
      ctx.strokeStyle = '#ff7ad9'; ctx.fillStyle = '#ff7ad9'; ctx.lineWidth = 1.5; ctx.font = '11px sans-serif'; ctx.textAlign = 'left';
      g.twMark.objs.forEach(function (o) {
        var q = proj(o[1], o[2]); if (!q[2] || q[0] < -20 || q[0] > w + 20 || q[1] < -20 || q[1] > h + 20) return;
        ctx.beginPath(); ctx.arc(q[0], q[1], 7, 0, 6.2832); ctx.stroke(); ctx.fillText(o[0], q[0] + 10, q[1] + 4); g.objs.push([q[0], q[1], 1, [o[0], o[1], o[2], null], g.twMark.grp]);
      });
    }
    this._trDraw(g, ctx, proj, w, h);
    this._lassoDraw(g, ctx, edge, w, h); this._rulerDraw(g, ctx, w, h);
    // this tile (exact footprint from the image WCS) in orange; dark and dashed while it is on the far side of the globe
    g.fp = null;
    if (mos) {                                                                                      // a mosaic: each of its tiles in orange (hovering still names the tile), dark and dashed on the far side
      mos.found.forEach(function (t) {
        var q = proj(t[1], t[2]); if (q[0] < -90 || q[0] > w + 90 || q[1] < -90 || q[1] > h + 90) return;
        var bk = !q[2];
        ctx.fillStyle = bk ? 'rgba(110,55,10,.35)' : 'rgba(255,140,20,.55)'; ctx.strokeStyle = bk ? '#8a5a2a' : '#ff8c14'; ctx.lineWidth = 1.5; ctx.setLineDash(bk ? [4, 3] : []);
        ctx.beginPath();
        if (edge < 3) { if (!bk) ctx.rect(q[0] - 2, q[1] - 2, 4, 4); }
        else { var f = self._tileCorners(g, t); if (!f || !f.every(function (p) { return p[2]; })) { ctx.setLineDash([]); return; } f.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.closePath(); }
        ctx.fill(); if (edge >= 3) ctx.stroke(); ctx.setLineDash([]);
      });
    } else if (g.footprint) {
      var f = g.fp = g.footprint.map(function (p) { return proj(p[0], p[1]); });
      ctx.beginPath(); f.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.closePath();
      var back = !proj(g.here.ra, g.here.dec)[2];                                   // centre on the far side: dark and dashed, so it reads as "hidden behind the globe"
      ctx.fillStyle = back ? 'rgba(110,55,10,.35)' : 'rgba(255,140,20,.55)'; ctx.strokeStyle = back ? '#8a5a2a' : '#ff8c14'; ctx.lineWidth = 1.5;
      if (back) ctx.setLineDash([4, 3]);
      ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
      if (edge * 1 < 3) { var hq = proj(g.here.ra, g.here.dec); ctx.beginPath(); ctx.arc(hq[0], hq[1], 5, 0, 6.2832); ctx.stroke(); }
    }
    if (clip) ctx.restore();
    }
    if (passes.length > 1 && Math.max(passes[0].R, passes[1].R) >= w / 4 - 2) {             // front + back, so large that the globes meet: a line between them
      ctx.fillStyle = '#8a96a3'; ctx.fillRect(Math.round(w / 2) - 1, 0, 2, h);
    }
    g.P = passes[0]; g.proj = g.P.proj; PJ = g.P; s = g.st;
    var FR = FRAMES[PJ.frame], ra0 = (s.lam * R2D + 360) % 360, de0 = s.phi * R2D;
    if (O ? O.date : g.rsd && !g.rsdLive) this._dateDraw(g, ctx, w, h, O);                   // the date: in the movie, and on the screen while it is not now
    if (O) { this._credDraw(g, ctx, w, h); return; }
    this._globeReadout(g);
    var bk = bgOn(g), BI = bk ? g.bg && g.bg[bk] && g.bg[bk].img && bk : g.layers.ebv && g.ebvImg && 'ebv'; g.cred.style.display = BI ? '' : 'none';      // the credit of the map shown
    if (BI && g.cred.dataset.of !== BI) { var cr = BG[BI] || EBV_CREDIT, lic; g.cred.dataset.of = BI; g.cred.textContent = cr.credit + ', '; lic = el('a', '', g.cred, cr.lic[0]); lic.href = cr.lic[1]; lic.target = '_blank'; lic.rel = 'noopener'; }
    g.info.textContent = PJ.wide.toFixed(PJ.wide < 10 ? 1 : 0) + '° wide · ' + 'centre ' + (PJ.frame === 'eq' ? '' : FR.lon + ', ' + FR.lat + ' ') + ra0.toFixed(2) + ', ' + (de0 >= 0 ? '+' : '−') + Math.abs(de0).toFixed(2);
  };

  // exposure depth per DR1 tile (depth.bin, `eusurvey depth`): fraction of the tile area with >= N exposures, N = 1..16, whole plan
  P._depthLoad = function (g) {
    if (g.depthP) return g.depthP;
    var url = this.opts.depth || (this.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'depth.bin';
    g.depthP = dfetch(this, url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(function (buf) {
      var u8 = new Uint8Array(buf); if (String.fromCharCode.apply(null, u8.subarray(0, 8)) !== 'EUSDEP01') throw new Error('not an eusurvey depth file');
      var n = new DataView(buf).getUint32(8, true), hd = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + n))), base = 12 + n, T = {};
      var C = { '<u4': Uint32Array, '|u1': Uint8Array, '<u1': Uint8Array };
      hd.columns.forEach(function (c) { (T[c.table] = T[c.table] || {})[c.name] = new C[c.dtype](buf, base + c.offset, c.length); });
      g.depth = { hd: hd, tiles: T.tiles, fields: T.fields };
    }).catch(function (e) { g.depthP = null; g.twMsg.textContent = 'Exposure depth not available (' + url + '): ' + e.message; throw e; });
    return g.depthP;
  };
  P._expTiles = function (g) {
    var D = g.depth, out = []; if (!D || !g.sky) { out.exp = { n: 0, a: 0 }; return out; }
    var N = Math.max(1, Math.min(D.hd.levels, Math.round(+g.twN.value) || 4)), A = Math.max(0, Math.min(100, +g.twA.value || 0)), L = D.hd.levels, sc = D.hd.frac_scale || 250;
    g.twN.value = N; g.twA.value = A;
    if (!g.tileMap) { g.tileMap = {}; Object.keys(g.sky.tiles).forEach(function (k) { g.sky.tiles[k].forEach(function (t) { g.tileMap[k + ':' + t[0]] = t; }); }); }
    var by = new Map(), T = D.tiles, names = D.hd.parents;
    for (var i = 0; i < T.id.length; i++) {
      var f = T.frac[i * L + N - 1] / sc * 100; if (f < A || (A === 0 && f === 0)) continue;
      var k = names[T.parent[i]]; if (REL[k] || k === 'F-014') continue;
      var t = g.tileMap[k + ':' + T.id[i]]; if (!t) continue;
      var id = String(T.id[i]), e = by.get(id), txt = '≥' + N + ' exp.: ' + f.toFixed(0) + ' % (max ' + T.nmax[i] + ')';
      if (!e) by.set(id, { id: id, rel: 'DR1', parents: [k], n: f, names: [txt], objs: [[txt, t[1], t[2], null, null]], ra: t[1], dec: t[2], t: t, k: k });
      else if (e.parents.indexOf(k) < 0) e.parents.push(k);
    }
    out = this._relFilter(g, Array.from(by.values())); out.exp = { n: N, a: A };
    return out;
  };

  /* ------------------------------------------------- reference survey (RSD) */
  // rsd.bin (written by `eusurvey rsd`): fields (observations) and pointings (dithers) of the reference survey, ecliptic
  // attitude + position angle. Each footprint is a DX x DY rectangle centred on the attitude, DX along the position
  // angle (east of ecliptic north); corners by gnomonic deprojection, then rotated to equatorial J2000.
  var EUCLID_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABsCAMAAACihEdxAAABgFBMVEWfp+OXZghbX5xzm+mUkqtaV1vX1+FfXGJcb9klIyjd2eRgXWZiX2Xa1t+5w93Z09ugnageHSHCvMZwVCEmIiJkY6icjGOemqWZlZ8bGiCrrPeusNuzkBvdrwmKd104OV59gpscHGc8RJSBfLBHOyNkaI1ycI6aaJs+QFGCfYrXsdf2zQDYzrc4OUN/Kn9jY/+zr9HDvb8AAP92jaSie3GFfYeAfMb/AP/GtpE4PXM5PoM/f78/YsxFNRpEPTVCOkZBP0t/fwBufcFVqv9///+/fwCcYgKq///QsGbAvMTGvdP//wD/zGb//78AAACJh5BpaHFKSFIpJzCop6/q5uuamqR6eYRueNCQltb4+PmUk5tZWGM6OUQXFBqGitDIxsxzc3u6usQ0Mzv+/v53hda2tLtUUlvi3eMMCg6LmOSueAHNlwAbGyNCO0eTpuciHCV+fn7Z1duDfIhjW2dXZsxOWLS3hQF0d7Wjm6Zxh+VjbMhlabKop9bEiwHWpgGqqaoy7w/2AAAAgHRSTlP6/vr+8w727/4ZUp5hoP4eGZf8/uIJ/JxdYQSW////4/0K9/j3Wp8R/KQI//5qAwJQ/gEQFXX/AWuQ+wT/MJlBhAKZAwIEbwP/QZQBBQQA/v7+/v7+/v7+/v7+/v7+/v3+/v4F/v7+/f7+///+/v7+A/z9/v7+//3+//7+/f//BcHXdFMAABKGSURBVHjatVqHYttWsgXBKlFdskrcS5y62X3bX+/9Pdx7AaIIAAEQJCFC7E2skn59z4ByiS0nVuJcW7Sj2HPuzJw5MwNYUj7luVaUbHFjLfvWt6RPaL56T6keZ9xwd+2XAcD1t5+zvthVqr8EQPVvler9idO321987/ufCuAzRVmXFnm7L9q7vwAARf9+bSzn+7Y4WPv0AMn1zWdjmfWj4jv/T/o019+0CuPxOO/beRD1EwPQ9fe8AgHAgY137P9sgCT61vNxYfxsLvu2qFY/bYiuKfqetzAL8qTGzuBA71MCVJ8i+t7cm4xG8qKWOPDen5F+9vXHNU82JxNzPjgb/uE9B34GQPU7pXo0mRfMeDGxMouR7E+j6p+qnwwA5PlNRh6b89iceOZ4bAZnw/cz8JMBiDz/Iz+WzdFM8qzCaGHKfzUV28qnygFxP7N4nJ+PTEnyRiNzPjLOhsVbHPhJANV/Bfef4/6yaVrWH825SQ5ow9sc+CkAXxN55mNZfmZ6E++PpgkE70MO3B2g+hmuPxuPF7i/tVh4njQyPQsZiLY/CUAinLPCeC4vTHMxlqzYNL3MxDiDjH6n/GyA6q9RuktzNIIyeAu5UOjULM8zTbmuietbHbgbQJWuby0Ko7H53JqPR4VYkixvPp9zysCqVfaq1WrvpwEkwunFExP2PcsczwuzjiTNRnMJDrR3EgfWXt/k7gCJ8pg1bz6SJ1YtLsijgiR1ZoWCZHLKwE0f2NjcXN9+C0K6y/U7o3kMYXteM2NvPE53pE66MJsVZE0Lv0guv3ailU5PT0ub2dcJkT6ePIMJ7KO0PLNmdcYyPtLpeAap4P0hdeK13QNVOy3ROd18zVnpo69PdZuOJ3FtYc465iLzvAYXZjNPMjQNs9DabrnbHZyelUpnOKe5r296m/SRwinJj02zIFlWYW7GMwsCuiD7xKOAHDhpwH67D/PkARA2lZ2PBCDu38/IfwMHOkurAGVId6zaYlRLp9O1zpIcEBsH5XKrqw5gudS3bZ9+XV8lWvoY7kMSEKCatfRmsB/HkifPzTRw6HB/KBrlRrncbe/h/lq50SgHFKftJEg/AlD9YjWyyfIofuJ53qxgWsuMN5fNWVrqWF4tnsABlQC6Kse99xrJiUq50qby4wCJ8hTGo4WMzr4g4fHIfs00R3R/z/Q6gnEBi3BAZXBAJPbLDQ6ERL6lHxvZliMcGTktSHFc82AVVTwya3T9mmXJbhcOwL4aulqp5K/sl8uNaWnlgvQj17dGcACcQd3GnuVZNQsZgEAjz7AfT4RwHZUC1BZDv1RijXJiv9xQ+8gCEKQfmnnue9YEIyEMk7DFUgzh7EgWrt+JTSuu1WLDyQvRAoVUwQ0ADMvd8uo0BuTCzgcBSHmWZq02Hy0sIj+aO4QH9regn8slghWTB/lUnuP+LdUVfAB2hmX1FYLaL/XhwgcAeph5KBJjcwJ6WuMRONOBLFhbuaW1RDY8r2ZJ3uGDw8q03CqrqhBDBotqFz9Ust9t2CXUwo70Afu/MWSMVBPECAGRxxDmdHoWm50cirmD6CBCFnvwcLqnueVuS22vAPxuWW23u3ACXyJJ860A95Qd+UuzhmvGGHw687HnpUnYalYuF3vxsuNNrDjzoPlA93W11VJhHzmeAgBXbztqNzmqX+p/fXsOstVnj+VCDdEeLaAIk8zETEsxlEjKSYiMNQNVH101U7rPyLzqAsARg7OST9FpD0MEqquWWQmlIN3qwOfP5JEJJo5McxZnzMU83UmbcUfKbc1g37LMwcXVZV73AwjQ6v4AAE39tookC06JUMtDSsJrgOrONX321nrVp9vys1GNmrk5n8WWJ5OwQYkkOIDQL+PM4dVVKq/tOQ1VDUO6P1LAOZIcqi6M8xVC2EcSpDe0fPX5VPnrZzJ2ihoUobb0vDEJG1VZp7KVhlRYh82HzdSwUhcNFQEK2+0IDrhsWCmdCVUMo6465EK0u22/lHvFoqpSXf9v+jwu7ij35MVElqEIUJ6Mh7ltBuFBH5P8dE2S2INvvmmmgooWNlpqN3RdQfFxxdCAVEyZNh0iARFnwy5DlrcJINu7VtZzlWANn05LbLy0JihfRAjySU2+kCZdM6XlliXpj1IXD79JDfbsLnUAFJgQDvRCcE4Amr5nU3y6YtBWWb10tn7jwXrO1yNlW9NYKJwM7CNAgPBiEjZUVA3lJlU61uF56gLxZ6APqivhD8LviohzNiUa6dqUiwQgdBkQAVDtff750Vm/Hxwom0yI8IU8GSOtllWbm52ON8fvkAsUbmUrk7pq4uxnbuijum4kRDQUUcQHNnUyfzAFAGI0HDTEgBRVUnrbRcE0faruHotQFfl8bTz+u5nUAUc7W5bpLTuYJGqmJy0fpS6vmg/P93Wf4/ohBBrh4dzBj4BphtZHSx4MprwNAedTdFB7BaAcM82ui3JZhDxYK04mpAzxrFCztqBsSVkBQmKp1MXl+SXoWY/IfpvsRwCgY081ZudyZyWbT4ftthoyrV0eMgKoKuu+5tuG2gij6Oh3yr/UZDnp5zMIzxJFlQZ/vE4mlWo+vEydn+crWrsbrrIrnIAbPMD9mcY0TauXSntcDxtlOKENG+0EoFfNaciZ2lB5/lj5/eemLE8mAJiZVm4LmZW8hRd7fP8cwYcPQWWaBD8UkXAchxmMBYwzptcHdb+fQ8thbpsJlU15Q00AlE2NMdgPg2JW+awI65MF7BNrcjSWzBD9wQNc//ziPAX6M7WMTKG6+NDgDv4qMwCi6/pQM+poOXU+mLa7+Db6hI4eKm1rTmCEZD8RoVpmMUbhQumkXKfWIYJmUs2LZvP8vJnaZ5Wg0UV6QXw4wG2QE+EJONPtvs1shlo+Gxjt8mAgy8NyAzTNSeuBw8OyG2wo2ezT7QlW3zkS4EkdaSsdW1BlVNb5RTPVvIL9vWEj4Q/qysFPgwWGbnCDnOCartkDDC51qBznQxqW/CTJxaOTtYhvoH3eU14+X5D9DkoYvRH6ZhkpZBb3vzxP7eugWkLPUAgeOIaB+3NDt1lAUXYG+NRocmkPiQDtRhv/sbmq5I0NamO9HcRfpomnBv3fqsVS5tH5ReqieXWV0BPNizQS+uly8AcRYtwIeMWGBxwigFxDHEo+qXe7HaJn5lDJ1/d6tDr0dq7/TXnpTcaoYRKGTqUTdx4h+ghP86p5fpFf6isNVvH3I+J+AMOcGbZd1wyb6MQGTOsDoe7iT7UbYTI/rjzIZnsZli9aGZpAiffxcivOgPXnlFycc16B+oQIjwgjwSNQE9llT5ht6wi+jsuTSjBm09y7J1Yd86x09rW0UST7yrHN+BNrgc2dZK62zEmPLig6TXwhC0RPio5o8QjCA4CkAgxoQEXT7Qqb2rY2AICoE8LZdGD36TdoOEP+K3IhAycl3VtKWI9q4KidQlqbzcuLi6uL1P6gwttJdp12xKh0QRz8CKgAUMJJFU/hC2N7p3Tv0mpJoBleWjt5nC9mf5dHsiqJMGDB6ywPQZ4HTWjPefPqHPR3QtEldkZc2AZxh0JOX3TqdV2rA4ZN/WRDO3t1ECEaW9aK4sXfr+0+gTBAo00yf4WyPQd3HlwgB/s6BnRB6tMGOznTAiAMyLJuc8DprMIGANCTBRAArxFOk8EL2+E/7L9Yq+YsU5JirBfsAdXtRRMpSFH5YodsuQBA/SaVi2Daxur2+uoXrtkO0/s35ksQ1ZUDm9fXSdNfU3ZfHGSkgkUxkg6vHj64gPCnUtCey/NIo/SKNo0PQ5AHybQRHQgDok9ZsA0t4NDL05KPCJVKfX/PX+1qfVo1E5r+s7Kb30pD+uMnGEiI9og8zKeuoM68jMJyMI6ELqhp63XbhkDAD1xfI/uDiAX15PbQ/X7fr2t1gvDZDk0pCUCv959LGtkQnYfNSwQI8QE5kWhe4Y1WG9oPgXYxKuDyzB6wiFJgEwpEiPN6aa+fRMdHZ5zC/t5evZL5x2QKklarxn0Jymkd4u5k//IK9IEL+4Y2RHrRWFyVhhMjsDVGIm27BlGVBQFzAsptSUMNIzoVjYptOp0Ojj9bPR0hgF9Xd5YdBB/XR0sBOREgpPdyn2kORV/lQ2pgLtSTA4FzYXAXndgwDIffcKdUZ8TVemXPR4wyxzvKzaovJfPckRRn1NQ359R1m5fUWs4vL1L6FMF3hkLFT8EhkXzFGQ7zaGf41QF1SuiUiE5uzx4YA6ZPdcaOEJvr6utHCdfKsSRFjYNDNK0reAAUpDd1SPTBlOQKl9P4wIZixf7AwSDnoN87RiXJLSrZ9yv1OmqBcvSy92oSXQH8tleVMvsH+5nKZapJEOeU4Ee6xhPhd0SIaZmuC4QhBIIuTh0twk5WqZSS3DLcfVqvVwBxtE0Ppd5+XvR75c+PUvuHFT93iNJ6iOJCdaFcu+XV2By5XLQIYMBcERjJHDREgHy6fMWu93O4Pq4+YAOD5Xe+b54A/vf/UqlDP4ep6dsUyRv4/0hjbrI54mB0C9xWiNGT2xFSAgQ0WfT3SpJcnyoOuaXUTnUIZ/adJ3fSvyv/8fDb1VOeUuoSEpR6lNEiFG+r3MLkjHgjQmWVDwJjYAtSCxpTyLReQWr7Poh7IxzA3qi+9/7g/5U/rxQEn/9F3Le1gMZ+lZavkKZbRKhFDLINO4A7KNucRtnNQSuQ2b2tClqCrgcu2Jt99w2LIm1fr5++Ot9icMB8rd6c1QBNDmAPXs0OiD0qoXSq2Vu4fp2+Zeto+1A7qhP51seax68BShmmRzQzgz8JAA0RDgcQBjlUsGPAk9xpHZsAYo8mA9roUAt0Q6ReOMbxLS8o1l9mcq8RTjMvEA1BEAgP3VwNuSi3buZo13Hd0EBZoaLrGnUc6JFhawb6BPCDfPWW9wc7G8ffvgHIvaChluxDPrGTuq6LsZgGLTvgQ5dOaEDYfIgEcsudCMKKNk3k4sGtLyiqR8WjNzEyYAsyIFwwKFQpRBEHjKP7vkb1JRKRsFEDfTQDEMqw9YDigxZk3OYAAJ6ubbyKkUa0cTDzC0zPcKEFqhqYtriPWgLT7cDBzIIN0jH0Sj9HHNXRM3mQT9R749YXFFmlKDKrdiEaydquHkB+qAGArS1hHLRcza9Utra2fH9Le4Jthucj/AFabBwakRAozF9GXa7e+nh/Tdl4fEjR52UQXzhktawiDSJhEnfKLuaNm+OTG4YRBOQKGIUJDx/gP3XS994yvvJgQ+RPT+1yAyHH/KlH+B0oGgoaAF2GVswqbx0SnmQlMJw8ADDPuEBBgDK3vWBJ6qBXfAxhxtggbFSkRjoUGnaofokdkvODlhOBlFv+KwBEqwL+Y6YOMPnmwTqedIr1tzT6ncf7G8WTtV1Bq6auZzIEgS8t+FJwg2ouL/LYAey6768A6okuB5RsWtOSPTAobii/VX7wBcVJnvYg8oAO/Yp9NwIzaY4LkEcj0OuJdRzdyOPqjMZemn3r+lH19vcfNy1z9Q8hdvkqRBq8yGgsUsVBAzQBAFwB15/Q0wJEp24/IdlggNuqEH39zW3l1gR/z4MszZCAoOtnkOqIg0/QCsfWDYcaMA1cgNIzBs9jmqhXVt74/v2dD5v/3nNTzJAnBwE5YXNVhexEJKdllCsAaBVGcoRL0v8ESV+RFgVOrzt6yscAJGdX2DbdPRQG+YFiRlGtPPC1igFGISVYO+wkWZh+f6Xs9H7o6fR7j9Qwa1MX4HrCKYOIAi118gY1FyPZmSq03SMpVGsiW/3hx+u3PLM7cWFet/XVMdwGlAmtQNuiHQARKvX7dWZzA5NL5BSVtTsCrCn/dNAKgzcIdoRugy+9Tt0FaxOSG0TYwbFLOflsT7kbQO9PWaHsnuwKlrkBgBwHnIZr5lOTYbyuVbhq2xS3jR9/PyO998y6aBSLCZ/sBCJwVZbjyfohNGqQWl9DJmgU2niq3BngnpI1jMEOApU9+RKVyjgaG+6t81YYojGAPv16PYJunJbkH6L/hwB6VXnjq69WspWFPqE9RHwlgYLWTI7W5p/Wbcx1pY1s9q4eVJWd4leff7VT7b2qO3qyV2HOlCCw/0W0p/l9+/HuAeSnp9wVAHO2nv3D0Y3uPsUUdYJdxlEjLZFB5CQQ6peOkwf82ke+o3wbIKvcw4hffON5VjkeYGDjU01bEUrTOTW7pHdV7w6g9LIvDfZW6/5Oycq0yGDqJwSMb5C/1urfiPV+ggd0jnfeKc1sdv0rHrYiSHngNsrl3Y+Nze0At/m92ZeF2mgJGrnJfPbnAGCjfecb273NSiZ31MIo0NjNKsodHfiYd5k56lqZ/MHJXW1/HEBPWT8+OjrKZO+S2bfOXwBs+HrIW57ldQAAAABJRU5ErkJggg==';   // Euclid spacecraft, 96 px (from data/Euclid_spacecraft_*.png)
  var ICONS = { euclid: EUCLID_ICON,                                                  // the others: simple drawings (SVG) of our own, no mission artwork
    jwst: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj4KPHBvbHlnb24gcG9pbnRzPSI1MCw2MiA5Niw3OCA1MCw5NiA0LDc4IiBmaWxsPSIjN2E1ZmIwIiBzdHJva2U9IiNkOWNkZjIiIHN0cm9rZS13aWR0aD0iMS41Ii8+Cjxwb2x5Z29uIHBvaW50cz0iNTAsNjcgODYsNzkgNTAsOTEgMTQsNzkiIGZpbGw9IiNhNThiZDYiIG9wYWNpdHk9Ii43Ii8+CjxsaW5lIHgxPSI1MCIgeTE9IjY0IiB4Mj0iNTAiIHkyPSI1OCIgc3Ryb2tlPSIjY2NjIiBzdHJva2Utd2lkdGg9IjMiLz4KPGcgZmlsbD0iI2Y0YzU0MiIgc3Ryb2tlPSIjOGE2NDEwIiBzdHJva2Utd2lkdGg9Ii44Ij48cG9seWdvbiBwb2ludHM9IjM1Ljk3LDQ0LjMwIDMxLjk5LDQ2LjYwIDI4LjAwLDQ0LjMwIDI4LjAwLDM5LjcwIDMxLjk5LDM3LjQwIDM1Ljk3LDM5LjcwIi8+PHBvbHlnb24gcG9pbnRzPSI0MC40Nyw1Mi4xMCAzNi40OSw1NC40MCAzMi41MSw1Mi4xMCAzMi41MSw0Ny41MCAzNi40OSw0NS4yMCA0MC40Nyw0Ny41MCIvPjxwb2x5Z29uIHBvaW50cz0iNDQuOTgsNTkuOTAgNDAuOTksNjIuMjAgMzcuMDEsNTkuOTAgMzcuMDEsNTUuMzAgNDAuOTksNTMuMDAgNDQuOTgsNTUuMzAiLz48cG9seWdvbiBwb2ludHM9IjQwLjQ3LDM2LjUwIDM2LjQ5LDM4LjgwIDMyLjUxLDM2LjUwIDMyLjUxLDMxLjkwIDM2LjQ5LDI5LjYwIDQwLjQ3LDMxLjkwIi8+PHBvbHlnb24gcG9pbnRzPSI0NC45OCw0NC4zMCA0MC45OSw0Ni42MCAzNy4wMSw0NC4zMCAzNy4wMSwzOS43MCA0MC45OSwzNy40MCA0NC45OCwzOS43MCIvPjxwb2x5Z29uIHBvaW50cz0iNDkuNDgsNTIuMTAgNDUuNTAsNTQuNDAgNDEuNTEsNTIuMTAgNDEuNTEsNDcuNTAgNDUuNTAsNDUuMjAgNDkuNDgsNDcuNTAiLz48cG9seWdvbiBwb2ludHM9IjUzLjk4LDU5LjkwIDUwLjAwLDYyLjIwIDQ2LjAyLDU5LjkwIDQ2LjAyLDU1LjMwIDUwLjAwLDUzLjAwIDUzLjk4LDU1LjMwIi8+PHBvbHlnb24gcG9pbnRzPSI0NC45OCwyOC43MCA0MC45OSwzMS4wMCAzNy4wMSwyOC43MCAzNy4wMSwyNC4xMCA0MC45OSwyMS44MCA0NC45OCwyNC4xMCIvPjxwb2x5Z29uIHBvaW50cz0iNDkuNDgsMzYuNTAgNDUuNTAsMzguODAgNDEuNTEsMzYuNTAgNDEuNTEsMzEuOTAgNDUuNTAsMjkuNjAgNDkuNDgsMzEuOTAiLz48cG9seWdvbiBwb2ludHM9IjU4LjQ5LDUyLjEwIDU0LjUwLDU0LjQwIDUwLjUyLDUyLjEwIDUwLjUyLDQ3LjUwIDU0LjUwLDQ1LjIwIDU4LjQ5LDQ3LjUwIi8+PHBvbHlnb24gcG9pbnRzPSI2Mi45OSw1OS45MCA1OS4wMSw2Mi4yMCA1NS4wMiw1OS45MCA1NS4wMiw1NS4zMCA1OS4wMSw1My4wMCA2Mi45OSw1NS4zMCIvPjxwb2x5Z29uIHBvaW50cz0iNTMuOTgsMjguNzAgNTAuMDAsMzEuMDAgNDYuMDIsMjguNzAgNDYuMDIsMjQuMTAgNTAuMDAsMjEuODAgNTMuOTgsMjQuMTAiLz48cG9seWdvbiBwb2ludHM9IjU4LjQ5LDM2LjUwIDU0LjUwLDM4LjgwIDUwLjUyLDM2LjUwIDUwLjUyLDMxLjkwIDU0LjUwLDI5LjYwIDU4LjQ5LDMxLjkwIi8+PHBvbHlnb24gcG9pbnRzPSI2Mi45OSw0NC4zMCA1OS4wMSw0Ni42MCA1NS4wMiw0NC4zMCA1NS4wMiwzOS43MCA1OS4wMSwzNy40MCA2Mi45OSwzOS43MCIvPjxwb2x5Z29uIHBvaW50cz0iNjcuNDksNTIuMTAgNjMuNTEsNTQuNDAgNTkuNTMsNTIuMTAgNTkuNTMsNDcuNTAgNjMuNTEsNDUuMjAgNjcuNDksNDcuNTAiLz48cG9seWdvbiBwb2ludHM9IjYyLjk5LDI4LjcwIDU5LjAxLDMxLjAwIDU1LjAyLDI4LjcwIDU1LjAyLDI0LjEwIDU5LjAxLDIxLjgwIDYyLjk5LDI0LjEwIi8+PHBvbHlnb24gcG9pbnRzPSI2Ny40OSwzNi41MCA2My41MSwzOC44MCA1OS41MywzNi41MCA1OS41MywzMS45MCA2My41MSwyOS42MCA2Ny40OSwzMS45MCIvPjxwb2x5Z29uIHBvaW50cz0iNzIuMDAsNDQuMzAgNjguMDEsNDYuNjAgNjQuMDMsNDQuMzAgNjQuMDMsMzkuNzAgNjguMDEsMzcuNDAgNzIuMDAsMzkuNzAiLz48L2c+CjxnIHN0cm9rZT0iI2RkZCIgc3Ryb2tlLXdpZHRoPSIxLjYiIGZpbGw9Im5vbmUiPjxsaW5lIHgxPSIzNCIgeTE9IjU4IiB4Mj0iNTAiIHkyPSIxNCIvPjxsaW5lIHgxPSI2NiIgeTE9IjU4IiB4Mj0iNTAiIHkyPSIxNCIvPjxsaW5lIHgxPSI1MCIgeTE9IjI0IiB4Mj0iNTAiIHkyPSIxNCIvPjwvZz4KPGNpcmNsZSBjeD0iNTAiIGN5PSIxMyIgcj0iMyIgZmlsbD0iI2VlZSIvPjwvc3ZnPg==',
    roman: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj4KPHBvbHlnb24gcG9pbnRzPSI4LDMwIDM0LDE4IDM0LDgyIDgsOTIiIGZpbGw9IiMyZjRmYTgiIHN0cm9rZT0iI2I5YzhmMCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz4KPGcgc3Ryb2tlPSIjOWZiM2VhIiBzdHJva2Utd2lkdGg9Ii44Ij48bGluZSB4MT0iOCIgeTE9IjUwIiB4Mj0iMzQiIHkyPSI0MiIvPjxsaW5lIHgxPSI4IiB5MT0iNzEiIHgyPSIzNCIgeTI9IjYyIi8+PGxpbmUgeDE9IjIxIiB5MT0iMjQiIHgyPSIyMSIgeTI9Ijg3Ii8+PC9nPgo8cmVjdCB4PSIzNiIgeT0iMjAiIHdpZHRoPSI0MCIgaGVpZ2h0PSI1NiIgcng9IjMiIGZpbGw9IiNlOWVjZjIiIHN0cm9rZT0iIzg4OTBhMCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz4KPHJlY3QgeD0iMzYiIHk9IjM0IiB3aWR0aD0iNDAiIGhlaWdodD0iMyIgZmlsbD0iI2MzYzhkMyIvPjxyZWN0IHg9IjM2IiB5PSI1NiIgd2lkdGg9IjQwIiBoZWlnaHQ9IjMiIGZpbGw9IiNjM2M4ZDMiLz4KPGVsbGlwc2UgY3g9IjU2IiBjeT0iMjAiIHJ4PSIyMCIgcnk9IjciIGZpbGw9IiMxYjIyMzMiIHN0cm9rZT0iIzg4OTBhMCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz4KPGVsbGlwc2UgY3g9IjU2IiBjeT0iMjEiIHJ4PSI5IiByeT0iMyIgZmlsbD0iIzRhNWE4MCIvPgo8cG9seWdvbiBwb2ludHM9IjM0LDc2IDgwLDc2IDg2LDkwIDMwLDkwIiBmaWxsPSIjYzlhMjRhIiBzdHJva2U9IiM3YTYwMjAiIHN0cm9rZS13aWR0aD0iMS4yIi8+CjxyZWN0IHg9Ijc4IiB5PSI4MCIgd2lkdGg9IjEyIiBoZWlnaHQ9IjQiIGZpbGw9IiNkZGQiLz48L3N2Zz4=',
    hst: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii0yIC0yIDEwNCAxMDQiPjxnIHRyYW5zZm9ybT0icm90YXRlKDM1IDUwIDUwKSI+PGcgZmlsbD0iIzJmNWZiOCIgc3Ryb2tlPSIjY2ZlMGZmIiBzdHJva2Utd2lkdGg9IjEuNSI+PHJlY3QgeD0iMiIgeT0iMzQiIHdpZHRoPSIyNyIgaGVpZ2h0PSIzNiIvPjxyZWN0IHg9IjcxIiB5PSIzNCIgd2lkdGg9IjI3IiBoZWlnaHQ9IjM2Ii8+PC9nPgo8ZyBzdHJva2U9IiM4ZmIyZjIiIHN0cm9rZS13aWR0aD0iMSI+PHBhdGggZD0iTTIgNDNoMjdNMiA1MmgyN00yIDYxaDI3TTE1LjUwMCAzNHYzNk03MSA0M2gyN003MSA1MmgyN003MSA2MWgyN004NC41MDAgMzR2MzYiLz48L2c+PHBhdGggZD0iTTI5IDUyaDhNNjMgNTJoOCIgc3Ryb2tlPSIjZDhkY2U0IiBzdHJva2Utd2lkdGg9IjMiLz4KPHBhdGggZD0iTTM5IDE0IEw1OCAzIEw2MSA4IEw2MSAxNFoiIGZpbGw9IiNhZWI2YzQiIHN0cm9rZT0iIzZiNzM4NSIgc3Ryb2tlLXdpZHRoPSIxLjIiLz48cmVjdCB4PSIzOC41IiB5PSIxNCIgd2lkdGg9IjIzIiBoZWlnaHQ9IjQyIiBmaWxsPSIjZTNlN2VlIiBzdHJva2U9IiM3ODgwOGYiIHN0cm9rZS13aWR0aD0iMS41Ii8+PHJlY3QgeD0iMzUiIHk9IjU2IiB3aWR0aD0iMzAiIGhlaWdodD0iMzYiIHJ4PSIyIiBmaWxsPSIjYzRjYWQ2IiBzdHJva2U9IiM3ODgwOGYiIHN0cm9rZS13aWR0aD0iMS41Ii8+CjxwYXRoIGQ9Ik0zOC41MDAgMjRoMjNNMzguNTAwIDM0aDIzTTM4LjUwMCA0NGgyM00zNSA2NmgzME0zNSA3OGgzMCIgc3Ryb2tlPSIjOTQ5Y2FiIiBzdHJva2Utd2lkdGg9IjEuMyIvPjxyZWN0IHg9IjQxIiB5PSIxNCIgd2lkdGg9IjUiIGhlaWdodD0iNzgiIGZpbGw9IiNmZmYiIG9wYWNpdHk9Ii41NSIvPjwvZz48L3N2Zz4=',
    chandra: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii02IC02IDExMiAxMTIiPjxnIHRyYW5zZm9ybT0icm90YXRlKC0zNSA1MCA1MCkiPjxnIGZpbGw9IiMzYzNmOWMiIHN0cm9rZT0iI2Q2Y2NmZiIgc3Ryb2tlLXdpZHRoPSIxLjQiPjxyZWN0IHg9IjAiIHk9IjU4IiB3aWR0aD0iMTEiIGhlaWdodD0iMTciLz48cmVjdCB4PSIxMS41IiB5PSI1OCIgd2lkdGg9IjExIiBoZWlnaHQ9IjE3Ii8+PHJlY3QgeD0iMjMiIHk9IjU4IiB3aWR0aD0iMTEiIGhlaWdodD0iMTciLz48cmVjdCB4PSI2NiIgeT0iNTgiIHdpZHRoPSIxMSIgaGVpZ2h0PSIxNyIvPjxyZWN0IHg9Ijc3LjUiIHk9IjU4IiB3aWR0aD0iMTEiIGhlaWdodD0iMTciLz48cmVjdCB4PSI4OSIgeT0iNTgiIHdpZHRoPSIxMSIgaGVpZ2h0PSIxNyIvPjwvZz4KPHBhdGggZD0iTTQ0IDEyIEw1NiAxMiBMNjAgNTggTDQwIDU4WiIgZmlsbD0iI2Q5YjI1YSIgc3Ryb2tlPSIjN2E1ZDFjIiBzdHJva2Utd2lkdGg9IjEuNSIvPjxwYXRoIGQ9Ik00Ni41MDAgMTIgTDQ5IDEyIEw0Ny41MDAgNTggTDQzLjUwMCA1OFoiIGZpbGw9IiNmZmYiIG9wYWNpdHk9Ii40NSIvPjxyZWN0IHg9IjQwIiB5PSIzIiB3aWR0aD0iMjAiIGhlaWdodD0iMTAiIHJ4PSIxLjUiIGZpbGw9IiNjOWNjZDYiIHN0cm9rZT0iIzZkNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjQiLz4KPHBhdGggZD0iTTM2IDU2IEw2NCA1NiBMNjYgODAgTDM0IDgwWiIgZmlsbD0iI2U0ZTZlYyIgc3Ryb2tlPSIjNmQ3MjgwIiBzdHJva2Utd2lkdGg9IjEuNSIvPjxwYXRoIGQ9Ik0zNS41MDAgNjRoMjlNMzQuNzAwIDcyaDMwLjUiIHN0cm9rZT0iIzlhYTBhZSIgc3Ryb2tlLXdpZHRoPSIxLjIiLz48cGF0aCBkPSJNMzQgODAgTDY2IDgwIEw3MiA5NCBMNjYgOTdaIiBmaWxsPSIjYTk4YmU2IiBzdHJva2U9IiM1YzQ1OTEiIHN0cm9rZS13aWR0aD0iMS4zIi8+PC9nPjwvc3ZnPg==',
    xmm: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii01IC01IDExMCAxMTAiPjxnIHRyYW5zZm9ybT0icm90YXRlKDM1IDUwIDUwKSI+PGcgZmlsbD0iIzhjMmYzYSIgc3Ryb2tlPSIjZmZjMmMyIiBzdHJva2Utd2lkdGg9IjEuNSI+PHJlY3QgeD0iMSIgeT0iNjAiIHdpZHRoPSIzMCIgaGVpZ2h0PSIxNSIvPjxyZWN0IHg9IjY5IiB5PSI2MCIgd2lkdGg9IjMwIiBoZWlnaHQ9IjE1Ii8+PC9nPjxwYXRoIGQ9Ik0xMSA2MHYxNU0yMSA2MHYxNU03OSA2MHYxNU04OSA2MHYxNSIgc3Ryb2tlPSIjZmY5YTlhIiBzdHJva2Utd2lkdGg9IjEuMSIvPgo8cmVjdCB4PSIzOCIgeT0iNCIgd2lkdGg9IjI0IiBoZWlnaHQ9IjE3IiByeD0iMiIgZmlsbD0iI2Q4YWQ0NSIgc3Ryb2tlPSIjN2E1ZDFjIiBzdHJva2Utd2lkdGg9IjEuNSIvPjxwYXRoIGQ9Ik00MSAyMSBMNTkgMjEgTDYyIDU4IEwzOCA1OFoiIGZpbGw9IiMzYTNmNGIiIHN0cm9rZT0iI2E5YjBiZiIgc3Ryb2tlLXdpZHRoPSIxLjUiLz48cGF0aCBkPSJNNDQgMjEgTDQ3IDIxIEw0NS41MDAgNTggTDQxLjUwMCA1OFoiIGZpbGw9IiNmZmYiIG9wYWNpdHk9Ii4zIi8+CjxyZWN0IHg9IjMyIiB5PSI1NyIgd2lkdGg9IjM2IiBoZWlnaHQ9IjIyIiByeD0iMiIgZmlsbD0iI2Q4YWQ0NSIgc3Ryb2tlPSIjN2E1ZDFjIiBzdHJva2Utd2lkdGg9IjEuNSIvPjxwYXRoIGQ9Ik0zMSA3OSBoMzggbC0zIDE1IGgtMzJaIiBmaWxsPSIjYzljY2Q2IiBzdHJva2U9IiM2ZDcyODAiIHN0cm9rZS13aWR0aD0iMS40Ii8+PGcgZmlsbD0iIzExMTUxZCIgc3Ryb2tlPSIjZjNmNWZhIiBzdHJva2Utd2lkdGg9IjEuMyI+PGNpcmNsZSBjeD0iNDEiIGN5PSI4NiIgcj0iNC4zIi8+PGNpcmNsZSBjeD0iNTAiIGN5PSI4NiIgcj0iNC4zIi8+PGNpcmNsZSBjeD0iNTkiIGN5PSI4NiIgcj0iNC4zIi8+PC9nPjwvZz48L3N2Zz4=',
    herschel: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii00IC00IDEwOCAxMDgiPjxnIHRyYW5zZm9ybT0icm90YXRlKDMwIDUwIDUwKSI+PGcgc3Ryb2tlPSIjZjRkM2UyIiBzdHJva2Utd2lkdGg9IjEuNSIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBvbHlnb24gcG9pbnRzPSI3Niw4IDg4LDE0IDg4LDgyIDc2LDg4IiBmaWxsPSIjMmY0ZmE4Ii8+PHBhdGggZD0iTTc2IDI1SDg4TTc2IDQySDg4TTc2IDU5SDg4TTc2IDc0SDg4IiBzdHJva2Utd2lkdGg9Ii44Ii8+PHBhdGggZD0iTTY4IDQ0SDc3TTY4IDY2SDc3IiBzdHJva2Utd2lkdGg9IjIiLz48cmVjdCB4PSIyNiIgeT0iNDAiIHdpZHRoPSI0MiIgaGVpZ2h0PSIzNCIgcng9IjciIGZpbGw9IiNjOWEyM2MiLz48cGF0aCBkPSJNMjcgNTFINjdNMjcgNjNINjciIHN0cm9rZT0iIzhhNmExYyIgc3Ryb2tlLXdpZHRoPSIxIi8+PHBvbHlnb24gcG9pbnRzPSIyNCw3NCA3MCw3NCA2NCw5MiAzMCw5MiIgZmlsbD0iIzhkOTRhMyIvPjxwYXRoIGQ9Ik0xMiAyMlE0NyA1MCA4MiAyMlE0NyAzNCAxMiAyMloiIGZpbGw9IiNlOWVkZjQiLz48cGF0aCBkPSJNMTQgMjJMNDcgM0w4MCAyMk00NyAzVjI5IiBmaWxsPSJub25lIiBzdHJva2Utd2lkdGg9IjEuOCIvPjxjaXJjbGUgY3g9IjQ3IiBjeT0iNCIgcj0iMy42IiBmaWxsPSIjZTllZGY0Ii8+PC9nPjwvZz48L3N2Zz4=',
    spherex: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9Ii02IC00IDExMiAxMTIiPjxnIHRyYW5zZm9ybT0icm90YXRlKDI4IDUwIDUyKSIgc3Ryb2tlPSIjZmZmMGI4IiBzdHJva2Utd2lkdGg9IjEuNiIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBvbHlnb24gcG9pbnRzPSI0LDE0IDk2LDE0IDY2LDY2IDM0LDY2IiBmaWxsPSIjYjU4YTFjIi8+PHBvbHlnb24gcG9pbnRzPSIxNiwyMCA4NCwyMCA2Miw2MiAzOCw2MiIgZmlsbD0iIzhhNjcxMCIvPjxwb2x5Z29uIHBvaW50cz0iMjgsMjYgNzIsMjYgNTgsNTggNDIsNTgiIGZpbGw9IiM1ZjQ3MGEiLz48cmVjdCB4PSI0MyIgeT0iMjIiIHdpZHRoPSIxNCIgaGVpZ2h0PSIzNiIgZmlsbD0iI2U5ZWVmNSIvPjxyZWN0IHg9IjM0IiB5PSI2NiIgd2lkdGg9IjMyIiBoZWlnaHQ9IjE4IiBmaWxsPSIjYzdhNTQ0Ii8+PHJlY3QgeD0iMjYiIHk9Ijg2IiB3aWR0aD0iNDgiIGhlaWdodD0iNiIgZmlsbD0iIzJmNGZhOCIvPjwvZz48L3N2Zz4=',
    nustar: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgLTYgMTE0IDExNCI+PGcgdHJhbnNmb3JtPSJyb3RhdGUoLTQwIDUwIDUwKSI+PGcgc3Ryb2tlPSIjZThlYmYyIiBzdHJva2Utd2lkdGg9IjEuNyIgZmlsbD0ibm9uZSI+PHBhdGggZD0iTTQ1IDI2Vjc0TTU1IDI2Vjc0Ii8+PHBhdGggZD0iTTQ1IDI2TDU1IDM2TDQ1IDQ2TDU1IDU2TDQ1IDY2TDU1IDc0TTU1IDI2TDQ1IDM2TDU1IDQ2TDQ1IDU2TDU1IDY2TDQ1IDc0IiBzdHJva2Utd2lkdGg9IjEuMiIgc3Ryb2tlPSIjYjljMGNkIi8+PC9nPgo8cmVjdCB4PSIyOCIgeT0iMTMiIHdpZHRoPSI0NCIgaGVpZ2h0PSIxNCIgcng9IjIiIGZpbGw9IiNkZmUzZWEiIHN0cm9rZT0iIzZkNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjUiLz48ZyBmaWxsPSIjZDhhZDQ1IiBzdHJva2U9IiM3YTVkMWMiIHN0cm9rZS13aWR0aD0iMS40Ij48cmVjdCB4PSIzMSIgeT0iMyIgd2lkdGg9IjE0IiBoZWlnaHQ9IjE4IiByeD0iMyIvPjxyZWN0IHg9IjU1IiB5PSIzIiB3aWR0aD0iMTQiIGhlaWdodD0iMTgiIHJ4PSIzIi8+PC9nPjxnIGZpbGw9IiMyYTJmM2EiPjxlbGxpcHNlIGN4PSIzOCIgY3k9IjUuNSIgcng9IjUiIHJ5PSIyIi8+PGVsbGlwc2UgY3g9IjYyIiBjeT0iNS41IiByeD0iNSIgcnk9IjIiLz48L2c+CjxyZWN0IHg9IjM4IiB5PSI3MyIgd2lkdGg9IjI0IiBoZWlnaHQ9IjIwIiByeD0iMiIgZmlsbD0iI2Q4YWQ0NSIgc3Ryb2tlPSIjN2E1ZDFjIiBzdHJva2Utd2lkdGg9IjEuNSIvPjxnIGZpbGw9IiMxZjdhNGEiIHN0cm9rZT0iI2JmZjVjZiIgc3Ryb2tlLXdpZHRoPSIxLjQiPjxyZWN0IHg9IjY0IiB5PSI3MiIgd2lkdGg9IjM0IiBoZWlnaHQ9IjIxIi8+PC9nPjxwYXRoIGQ9Ik03NS4zMDAgNzJ2MjFNODYuNjAwIDcydjIxTTY0IDgyLjUwMGgzNCIgc3Ryb2tlPSIjN2VlMGEwIiBzdHJva2Utd2lkdGg9IjEuMSIvPjxyZWN0IHg9IjI2IiB5PSI3OCIgd2lkdGg9IjEwIiBoZWlnaHQ9IjkiIGZpbGw9IiNjOWNjZDYiIHN0cm9rZT0iIzZkNzI4MCIgc3Ryb2tlLXdpZHRoPSIxLjIiLz48L2c+PC9zdmc+' }, iconImg = {};
  function icon(name, onload) { var im = iconImg[name]; if (!im && ICONS[name] && typeof Image !== 'undefined') { im = iconImg[name] = new Image(); track(new Promise(function (ok, bad) { im.onload = function () { ok(); onload(); }; im.onerror = bad; })); im.src = ICONS[name]; } return im && im.complete && im.naturalWidth ? im : null; }
  function euclidIcon(onload) { return icon('euclid', onload); }
  var RSD_COLORS = { WIDE_SURVEY: '#5fa8ff', DEEP_SURVEY_N: '#ff7a5c', DEEP_SURVEY_S: '#ff7a5c', DEEP_SURVEY_FORNAX: '#ff7a5c', CALIBRATION: '#7bd88f', NONE: '#9aa4ae', ICE: '#dff3ff' };
  var RSD_LABELS = { WIDE_SURVEY: 'EWS', DEEP_SURVEY_N: 'EDF-N', DEEP_SURVEY_S: 'EDF-S', DEEP_SURVEY_FORNAX: 'EDF-F', CALIBRATION: 'Calibration', NONE: 'Other', ICE: 'Ice age' };
  var RSD_ORDER = ['WIDE_SURVEY', 'DEEP_SURVEY_N', 'DEEP_SURVEY_S', 'DEEP_SURVEY_FORNAX', 'CALIBRATION', 'ICE', 'NONE'];   // EWS, then the deep fields as a group
  // special fields without DR tiles yet: reference-survey field ids (ObservationRequest), and a fallback centre (deg) for search before the survey is loaded
  // rel: the first release taken to hold the field, from its date in the reference survey (2026-07-21, 2027-01-23); the tile lists have no tiles there
  var SPECIAL = { SXDS: { rel: 'DR2', ids: [15233, 15234, 15235, 15236], ra: 34.454, dec: -5.006, col: '#33b89f' }, VVDS: { rel: 'DR2', ids: [18488], ra: 36.536, dec: -4.479, col: '#33b89f' } };
  var EPS = 23.4392911 * D2R, CEPS = Math.cos(EPS), SEPS = Math.sin(EPS), DAY = 86400;
  // depth colour scale for 1 .. 16 (and more) exposures
  // sources on the depth map ('# pointings'): brighter, with a dark edge
  var HALO = 'rgba(0,0,0,.75)';
  function onDepth(g) { return !!(g.rsd && g.rsdOn && g.rsdOn.depth); }
  function bright(hex) { return '#' + [1, 3, 5].map(function (i) { var v = parseInt(hex.substr(i, 2), 16); return ('0' + Math.round(v + (255 - v) * 0.38).toString(16)).slice(-2); }).join(''); }
  var DEPTH_RGB = [[40, 52, 120], [45, 90, 170], [40, 130, 200], [35, 165, 200], [40, 190, 170], [70, 205, 130], [120, 215, 90], [165, 220, 60], [205, 215, 50], [235, 200, 50], [250, 175, 50], [255, 145, 55], [255, 115, 70], [250, 90, 100], [240, 80, 150], [235, 110, 210]];
  function rsdUrl(self) { return self.opts.rsd || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'rsd.bin'; }
  function todayIso() { return new Date().toISOString().slice(0, 10); }
  // a typed date completed to YYYY-MM-DD: the first day of the year or month given, or with end the last; 'now' / 'today': today; else null
  function smartDay(t, end) {
    t = String(t || '').trim().toLowerCase(); if (t === 'now' || t === 'today') return todayIso();
    var m = t.match(/^(\d{4})(?:[-\/.](\d{1,2}))?(?:[-\/.](\d{1,2}))?$/); if (!m) return null;
    var y = +m[1], mo = m[2] ? +m[2] : end ? 12 : 1, last = new Date(Date.UTC(y, mo, 0)).getUTCDate(), d = m[3] ? +m[3] : end ? last : 1;
    if (mo < 1 || mo > 12 || d < 1 || d > last) return null;
    return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
  }
  function isoDay(t0, s) { return new Date(t0 + s * 1000).toISOString().slice(0, 10); }
  function isoMin(t0, s) { return new Date(t0 + s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; }
  function parseRsd(buf) {
    var u8 = new Uint8Array(buf), magic = String.fromCharCode.apply(null, u8.subarray(0, 8));
    if (magic !== 'EUSRSD01') throw new Error('not an eusurvey RSD file');
    var n = new DataView(buf).getUint32(8, true), hd = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + n))), base = 12 + n;
    var T = { '<f8': Float64Array, '<f4': Float32Array, '<u4': Uint32Array, '<i4': Int32Array, '<u2': Uint16Array, '|u1': Uint8Array, '<u1': Uint8Array };
    var d = { fields: {}, pointings: {} };
    hd.columns.forEach(function (c) { var C = T[c.dtype]; if (!C) throw new Error('dtype ' + c.dtype); d[c.table][c.name] = new C(buf, base + c.offset, c.length); });
    return { hd: hd, f: d.fields, p: d.pointings };
  }
  // footprints: per item centre (ra, dec), unit vector, and 4 corners (ra, dec) in equatorial degrees
  function rsdGeom(lon, lat, pa, DX, DY) {
    var n = lon.length, cen = new Float32Array(2 * n), vec = new Float32Array(3 * n), cor = new Float32Array(8 * n), cvec = new Float32Array(12 * n);      // cvec: the corners as unit vectors, for drawing
    var hx = DX / 2 * D2R, hy = DY / 2 * D2R, S = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    function toEq(L, B, out, k) {
      var cb = Math.cos(B), x = cb * Math.cos(L), y = cb * Math.sin(L), z = Math.sin(B);
      var ye = y * CEPS - z * SEPS, ze = y * SEPS + z * CEPS, ra = Math.atan2(ye, x) * R2D; if (ra < 0) ra += 360;
      out[k] = ra; out[k + 1] = Math.asin(Math.max(-1, Math.min(1, ze))) * R2D; return [x, ye, ze];
    }
    for (var i = 0; i < n; i++) {
      var l0 = lon[i] * D2R, b0 = lat[i] * D2R, a = pa[i] * D2R, sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b0), cb = Math.cos(b0);
      var v = toEq(l0, b0, cen, 2 * i); vec[3 * i] = v[0]; vec[3 * i + 1] = v[1]; vec[3 * i + 2] = v[2];
      for (var k = 0; k < 4; k++) {
        var e = S[k][0] * hx * sa + S[k][1] * hy * ca, nn = S[k][0] * hx * ca - S[k][1] * hy * sa;      // offsets east, north (radians)
        var xi = Math.tan(e), eta = Math.tan(nn), den = cb - eta * sb;
        v = toEq(l0 + Math.atan2(xi, den), Math.atan2(sb + eta * cb, Math.hypot(xi, den)), cor, 8 * i + 2 * k); cvec[12 * i + 3 * k] = v[0]; cvec[12 * i + 3 * k + 1] = v[1]; cvec[12 * i + 3 * k + 2] = v[2];
      }
    }
    return { cen: cen, vec: vec, cor: cor, cvec: cvec, rad: Math.hypot(DX, DY) / 2 };
  }
  // 2 x 2 degree buckets of item centres (equatorial) for point queries
  function rsdIndex(cen) {
    var m = new Map(), n = cen.length / 2;
    for (var i = 0; i < n; i++) { var k = Math.floor((cen[2 * i + 1] + 90) / 2) * 1000 + Math.floor(cen[2 * i] / 2); var a = m.get(k); if (a) a.push(i); else m.set(k, [i]); }
    return m;
  }
  // items whose footprint contains (ra, dec): bucket search, then the point in the corner polygon (tangent plane at the point)
  function rsdAt(G, idx, ra, dec, keep) {
    var out = [], bd = Math.floor((dec + 90) / 2), a0 = ra * D2R, d0 = dec * D2R, sd0 = Math.sin(d0), cd0 = Math.cos(d0);
    for (var db = bd - 1; db <= bd + 1; db++) {
      var dc = Math.min(89, Math.abs(db * 2 - 90) + 2), span = Math.min(180, Math.ceil(2 / Math.max(0.02, Math.cos(dc * D2R))) + 1);
      for (var dr = -span; dr <= span; dr++) {
        var c = ((Math.floor(ra / 2) + dr) % 180 + 180) % 180, list = idx.get(db * 1000 + c); if (!list) continue;
        for (var j = 0; j < list.length; j++) {
          var i = list[j]; if (keep && !keep(i)) continue;
          var px = [], py = [], ok = true;
          for (var k = 0; k < 4; k++) {
            var r = G.cor[8 * i + 2 * k] * D2R, d = G.cor[8 * i + 2 * k + 1] * D2R, cc = sd0 * Math.sin(d) + cd0 * Math.cos(d) * Math.cos(r - a0);
            if (cc <= 0.9) { ok = false; break; }
            px.push(Math.cos(d) * Math.sin(r - a0) / cc); py.push((cd0 * Math.sin(d) - sd0 * Math.cos(d) * Math.cos(r - a0)) / cc);
          }
          if (!ok) continue;
          var ins = false;
          for (var p = 0, q = 3; p < 4; q = p++) if ((py[p] > 0) !== (py[q] > 0) && 0 < (px[q] - px[p]) * (0 - py[p]) / (py[q] - py[p]) + px[p]) ins = !ins;
          if (ins) out.push(i);
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- other missions (JWST; Roman and CSST later)
  // data/missions/<mission>/manifest.json lists monthly chunks of executed pointings and planned.json (built by 'eusurvey missions update').
  // Chunks are fetched with their hash in the URL, so the browser cache keeps them and only changed ones travel. The weeks after the last update
  // come from the mission's published schedule (JWST: the DAWN JWST Archive tables), matched to the planned footprints by program and observation.
  var MISSIONS = [['jwst', 'JWST', '#f2b84b'], ['hst', 'HST', '#6fa8ff'], ['xmm', 'XMM', '#ff6b6b'], ['chandra', 'Chandra', '#b48cff'], ['nustar', 'NuSTAR', '#7ee081'], ['herschel', 'Herschel', '#ff9ecb']];
  var MIS_COL = {}; MISSIONS.forEach(function (m) { MIS_COL[m[0]] = m[2]; });
  var HL_FILL = 'rgba(40,220,255,.35)', HL_LINE = '#28dcff';                              // survey part or field under the pointer in the menu, as for the Euclid tiles
  // hovering a part of a survey highlights its area in the current view (never whole surveys, missions or sources): only when the pointer comes in from outside and
  // the part is ticked. A click, which ticks or unticks it, ends the highlight until the pointer comes in again.
  P._hlHover = function (g, lb, cb, slot, key) {
    var self = this; function off() { if (g[slot] === key) { g[slot] = null; self._globeDraw(); } }
    lb.addEventListener('mouseenter', function () { if (cb.checked) { g[slot] = key; self._globeDraw(); } }); lb.addEventListener('mouseleave', off); cb.addEventListener('change', off);
  };
  function rgba(hex, a) { return 'rgba(' + parseInt(hex.substr(1, 2), 16) + ',' + parseInt(hex.substr(3, 2), 16) + ',' + parseInt(hex.substr(5, 2), 16) + ',' + a + ')'; }
  var MIS_STATUS = ['observed', 'scheduled', 'planned'];
  function misBase(self) { return self.opts.missions || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'missions/'; }
  function mjdMs(t) { return (t - 40587) * 86400000; }
  // one orange for the Roman surveys, the time domain more yellow and the bulge more red (same colours in roman.py); last entry: fill opacity, rising with depth: wide < medium < deep; where they overlap,
  // the higher one masks the lower (_romanDraw), also the time-domain surveys on the medium tier and the Galactic plane
  var ROMAN_SV = [['hlwas_wide', 'Wide', '#ff8a5c', 'High Latitude Wide Area Survey, wide tier', 0.16], ['hlwas_medium', 'Medium', '#ff8a5c', 'High Latitude Wide Area Survey, medium tier', 0.30],
    ['hlwas_deep', 'Deep', '#ff8a5c', 'High Latitude Wide Area Survey, deep tier (COSMOS, XMM-LSS)', 0.50], ['hltds', 'Time domain', '#ffa84a', 'High Latitude Time Domain Survey', 0.50],
    ['gps', 'Galactic plane', '#ff8a5c', 'Galactic Plane Survey', 0.16], ['gbtds', 'Bulge', '#ff5f3c', 'Galactic Bulge Time Domain Survey', 0.50]];
  var ROMAN_FILL = {}; ROMAN_SV.forEach(function (L) { ROMAN_FILL[L[0]] = L[4]; });
  P._misUI = function (g) {
    var self = this; if (this.opts.missions === false) return;
    g.mis = {}; g.misOn = {}; g.misCb = {}; g.misSel = null; g.misLab = {}; g.misSay = {}; g.misPick = [];
    SECTIONS.forEach(function (D) { if (D.ms) self._misSec(g, g.sec[D.key]); });
    var rrow = el('div', 'eus-gpar eus-gtog eus-mis', g.sec.roman.body);
    ROMAN_SV.forEach(function (L) {
      var lb = el('label', 'eus-gp', rrow), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.dataset.layer = 'roman-' + L[0]; cb.style.setProperty('--c', L[2]); cb.style.setProperty('--cf', rgba(L[2], 2 * L[4]));   // ticked: filled as strongly as on the sky (deepest = solid)
      el('span', '', lb, L[1]); lb.title = 'Planned coverage of the Roman ' + L[3] + ' (outer envelope, outline and light fill, from the STScI simulated pointings)';
      g.misOn['roman-' + L[0]] = false; self._hlHover(g, lb, cb, 'hlx', 'roman-' + L[0]);
      cb.addEventListener('change', function () { g.misOn['roman-' + L[0]] = cb.checked; if (cb.checked) self._romanLoad(g); self._globeDraw(); });
    });
    this._sphUI(g, g.sec.spherex);
    g.misNowTxt = el('div', 'eus-rsdn eus-misnow', g.root); g.root.insertBefore(g.misNowTxt, g.leg); g.misNowTxt.style.display = 'none';
    g.misNowTxt.addEventListener('click', function (e) { var b = e.target.closest('[data-mis]'), n = b && (b.dataset.mis === 'spherex' ? self._sphNow(g) : self._misNow(g, b.dataset.mis)); if (n && n.ra != null) { g.searched = true; self._globeGoTo(g, true, { ra: n.ra, dec: n.dec, fov: 6 }); } });
    SECTIONS.forEach(function (D) { var S = g.sec[D.key]; if (S && S.open) self._secLoad(g, S); });       // left unfolded on the last visit
    if (!g.misTick) g.misTick = setInterval(function () { if (g.misNowTxt.style.display !== 'none') { self._misNowText(g); } }, 1000);
  };
  // the missions of one container: checkboxes (a single one: in the header), Planned, and the choice of a field or of program numbers once the data are there
  function misSelOf(name, ms, progs, cone) { return { name: name, ms: ms, progs: progs.reduce(function (o, p) { o[p] = 1; return o; }, {}), cone: cone ? [vec(cone[0], cone[1]), Math.cos(cone[2] * D2R)] : null }; }
  // the field menu: an own list in place of the browser's select menu, which reports no hovering; the hidden select keeps the choice
  // A menu that shows its entries on the sky while one moves through them with the arrow keys (the browser's own menus don't tell the page). It stands in for `sel`,
  // which keeps the options, the value and the 'change' event. Enter, a click, or leaving it keeps what is shown, Escape brings back what was there; keep() -> function that does that
  P._liveMenu = function (g, sel, keep, hov) {
    var self = this, host = sel.parentNode, bt = el('button', sel.className + ' eus-lm', host), ls = el('div', 'eus-misfl eus-lml'), it = [], at = -1, isOpen = false, back = null, tm = 0, typed = '', tt = 0;
    host.insertBefore(bt, sel); host.parentNode.insertBefore(ls, host.nextSibling); sel.style.display = 'none'; ls.style.display = 'none'; ls.setAttribute('role', 'listbox');
    bt.type = 'button'; bt.title = sel.title; bt.setAttribute('aria-label', sel.getAttribute('aria-label') || ''); bt.setAttribute('aria-haspopup', 'listbox');
    function label() { var o = sel.options[sel.selectedIndex], t = (o ? o.textContent : '') + ' \u25be'; if (bt.textContent !== t) bt.textContent = t; }
    function fill() {
      ls.textContent = ''; it = []; var grp = null;
      [].forEach.call(sel.options, function (o, i) {
        var p = o.parentNode; if (p !== sel && p !== grp) { grp = p; el('div', 'eus-lmg', ls, p.label); }
        var b = el('div', 'eus-lmo', ls, o.textContent); b.setAttribute('role', 'option'); it.push(b);
        b.addEventListener('click', function (e) { e.stopPropagation(); e.preventDefault(); mark(i); show(true); close(); });
        if (hov) { b.addEventListener('mouseenter', function () { hov(o.value); }); b.addEventListener('mouseleave', function () { hov(''); }); }
      });
      ls.first = sel.options[0]; mark(sel.selectedIndex);
    }
    function mark(i) {
      if (it[at]) it[at].classList.remove('eus-on'); at = i; var b = it[i]; if (!b) return; b.classList.add('eus-on');
      var t = b.offsetTop - ls.offsetTop; if (b.offsetParent === ls) t = b.offsetTop; if (t < ls.scrollTop) ls.scrollTop = t; else if (t + b.offsetHeight > ls.scrollTop + ls.clientHeight) ls.scrollTop = t + b.offsetHeight - ls.clientHeight;
    }
    function show(force) { clearTimeout(tm); tm = 0; var o = sel.options[at]; if (!o || !force && sel.selectedIndex === at) return; sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); label(); }
    function go(i) { i = Math.max(0, Math.min(it.length - 1, i)); if (i === at) return; mark(i); clearTimeout(tm); tm = setTimeout(show, 70); }      // a key that is held down: not every entry
    function open() {
      var st = g.st, V = { lam: st.lam, phi: st.phi, R: st.R, hy: st.hy }, so = g.selObj, se = g.sel, tx = g.selTxt.textContent, k = keep();
      back = function () { (g.win || root).cancelAnimationFrame(g._raf); k(); st.lam = V.lam; st.phi = V.phi; st.R = V.R; st.hy = V.hy; g.selObj = so; g.sel = se; g.selTxt.textContent = tx; label(); self._globeDraw(); };
      isOpen = true; ls.style.display = ''; bt.setAttribute('aria-expanded', 'true'); fill(); bt.focus();
    }
    function close() { if (!isOpen) return; isOpen = false; clearTimeout(tm); tm = 0; back = null; ls.style.display = 'none'; bt.setAttribute('aria-expanded', 'false'); if (hov) hov(''); label(); }
    bt.addEventListener('click', function (e) { e.preventDefault(); if (isOpen) { if (tm) show(); close(); } else open(); });
    bt.addEventListener('blur', function () { if (isOpen) { if (tm) show(); close(); } });
    ls.addEventListener('mousedown', function (e) { e.preventDefault(); });                  // the button keeps the keys
    ['keyup', 'keypress'].forEach(function (ev) { bt.addEventListener(ev, function (e) { e.stopPropagation(); if (e.key === ' ') e.preventDefault(); }); });
    bt.addEventListener('keydown', function (e) {
      var k = e.key, step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -1e6, End: 1e6 }[k]; e.stopPropagation(); if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (step) { e.preventDefault(); if (!isOpen) open(); go(at + step); }
      else if (k === 'Enter' || k === ' ' && !typed) { e.preventDefault(); if (isOpen) { if (tm) show(); close(); } else open(); }
      else if (k === 'Escape' && isOpen) { e.preventDefault(); var b = back; close(); b(); }
      else if (k.length === 1 && isOpen) {                                                   // typing finds an entry by the start of its name
        e.preventDefault(); typed += k.toLowerCase(); clearTimeout(tt); tt = setTimeout(function () { typed = ''; }, 800);
        for (var i = 0; i < it.length; i++) if (it[i].textContent.toLowerCase().indexOf(typed) === 0) { go(i); break; }
      }
    });
    (g.lives = g.lives || []).push(function () {                                             // with every drawing: the options and the value may have changed
      if (isOpen && host.style.display === 'none') close(); if (!isOpen) { label(); return; }
      if (ls.first !== sel.options[0] || it.length !== sel.options.length) { var v = at, n = it.length; fill(); if (tm && it.length === n) mark(v); } label();
    });
    label();
  };
  P._misFieldMenu = function (g, fr, sel) {
    var self = this, bt = el('button', 'eus-gsel2 eus-misfb', fr), ls = el('div', 'eus-misfl', fr); bt.type = 'button'; bt.setAttribute('aria-label', 'Survey'); ls.style.display = 'none';
    function hov(f) { var h = f && g.misOn.jwst ? misSelOf(f.name, { jwst: 1 }, f.programs, f.cone) : null; if (h || g.hlSel) { g.hlSel = h; self._globeDraw(); } }
    function open(o) { ls.style.display = o ? '' : 'none'; bt.setAttribute('aria-expanded', String(o)); if (!o) hov(null); }
    g.misFShow = function () { var o = sel.options[sel.selectedIndex]; bt.textContent = (o ? o.textContent : 'All surveys') + ' \u25be'; [].forEach.call(ls.children, function (b, i) { b.classList.toggle('eus-on', i === sel.selectedIndex); }); };
    g.misFFill = function () {
      var F = self._misFields(g); ls.textContent = ''; hov(null);
      [].forEach.call(sel.options, function (o, i) {
        var b = el('button', '', ls, o.textContent), f = F[i - 1]; b.type = 'button'; if (o.title) b.title = o.title;
        b.addEventListener('click', function () { open(false); bt.focus(); sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
        ['mouseenter', 'focus'].forEach(function (e) { b.addEventListener(e, function () { hov(f); }); }); ['mouseleave', 'blur'].forEach(function (e) { b.addEventListener(e, function () { hov(null); }); });
      });
      g.misFShow();
    };
    bt.addEventListener('click', function () { open(ls.style.display === 'none'); });
    fr.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ls.style.display !== 'none') { e.stopPropagation(); open(false); bt.focus(); } });
    open(false); g.misFShow();
  };
  P._misSec = function (g, S) {
    var self = this, ms = S.def.ms, row = el('div', 'eus-gpar eus-gtog eus-mis', S.body), box = {};
    ms.forEach(function (m) {
      var M0 = MISSIONS.filter(function (x) { return x[0] === m; })[0], lb = S.single ? S.head : el('label', 'eus-gp', row), cb = S.single ? S.cb : el('input', 'eus-cb', lb);
      cb.type = 'checkbox'; cb.dataset.layer = 'mis-' + m; cb.style.setProperty('--c', M0[2]); if (!S.single) el('span', '', lb, M0[1]);
      lb.title = 'Observations of ' + M0[1] + ' up to the date' + (m === 'herschel' ? '' : '; a survey or proposal chosen below also shows what is still to be observed, as outlines'); g.misLab[m] = lb;
      g.misOn[m] = false; g.misCb[m] = cb;
      cb.addEventListener('change', function () { g.misOn[m] = cb.checked; if (cb.checked) self._misLoad(g, m); self._misNowText(g); self._globeDraw(); });
    });
    if (S.single) row.remove();                                                              // its checkbox is in the header
    var fr = el('div', 'eus-gpar eus-misf', S.body), sel = null, prog; fr.style.display = 'none';
    if (ms.indexOf('jwst') >= 0) { el('span', '', fr, 'Survey'); sel = g.misFSel = el('select', '', fr); sel.dataset.view = 'mis-field'; sel.style.display = 'none'; this._misFieldMenu(g, fr, sel); }      // named surveys: so far only JWST has them
    prog = el('input', 'eus-gfi eus-misp', fr); prog.placeholder = 'PI(s), proposal ID(s)'; prog.setAttribute('aria-label', 'PI names, proposal IDs');
    prog.title = 'Proposal numbers or names of principal investigators (last name, or "Last, First"), several with commas; Enter shows only their observations, with what is still to be observed as outlines; empty the field to see all again' + (ms.indexOf('chandra') >= 0 ? '. For Chandra only last names are known.' : '');
    var msg = el('span', 'eus-gtwm', fr), say = ms.map(function (m) { return (g.misSay[m] = el('div', 'eus-gpar eus-missay', S.body)); });
    ms.forEach(function (m) { box[m] = 1; g.misSay[m].row = fr; });
    g.misPick.push(function () { prog.value = ''; if (sel) { sel.value = ''; g.misFShow(); } msg.textContent = ''; });
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { prog.addEventListener(ev, function (e) { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Enter') pick(); }); });
    prog.addEventListener('input', function () { if (!prog.value.trim() && g.misSel && g.misSel.only && g.misSel.ms === box) pick(); });      // field emptied: everything is back
    var reset = g.misPick[g.misPick.length - 1];
    function pick(field) {                                                                   // one choice at a time: a new one clears the other containers' boxes
      var progs = null, name = '', cone = null, t = prog.value.trim(), by = null, pis = [], noPi = [];
      if (field && sel.value !== '') { var F = self._misFields(g)[+sel.value]; progs = F.programs; name = F.name; cone = F.cone || null; prog.value = ''; }
      else if (!field && t) {
        var Q = self._misQuery(g, ms, t); progs = Q.progs; by = Q.by; pis = Q.pis; noPi = Q.none; if (sel) sel.value = '';
        name = (progs.length ? 'proposal' + (progs.length > 1 ? 's ' : ' ') + progs.join(', ') : '') + (pis.length ? (progs.length ? ' and ' : '') + (pis.length > 1 ? pis.length + ' PIs' : 'PI ' + pis[0]) : '');
      }
      if (sel) g.misFShow();
      g.misPick.forEach(function (f) { if (f !== reset) f(); });
      g.misSel = progs && (progs.length || pis.length) ? misSelOf(name, box, progs, cone) : null; if (g.misSel) g.misSel.by = by;
      if (g.misSel && !field) {                                                              // typed proposals or PIs: nothing else of these missions is shown, unless nothing matches
        var only = {}, any = false; ms.forEach(function (m) { var M = g.mis[m]; if (M && M.ok) { only[m] = 1; any = any || M.items.some(function (x) { return self._misInSel(g.misSel, x); }); } }); if (any) g.misSel.only = only;
      }
      var wait = ms.some(function (m) { return g.mis[m] && !g.mis[m].ok; }); if (g.misSel) ms.forEach(function (m) {                              // a choice switches its mission on
        var M = g.mis[m]; if (!M || !M.ok) return; if (!g.misOn[m] && M.items.some(function (x) { return self._misInSel(g.misSel, x); })) g.misCb[m].click();
      });
      var it = self._misItems(g, true), now = self._misDate(g), later = it.filter(function (x) { return !(x.t <= now); }).length, have = {}, miss = [];
      if (g.misSel && !field) { ms.forEach(function (m) { if (g.mis[m] && g.mis[m].ok) g.mis[m].items.forEach(function (x) { have[x.prog] = 1; }); }); miss = progs.filter(function (p) { return !have[p]; }); }
      var who = pis.length ? (pis.length > 1 ? pis.length + ' PIs: ' : 'PI ') + pis.slice(0, 5).join('; ') + (pis.length > 5 ? '; \u2026' : '') + ' \u00b7 ' : '';
      if (pis.length) { var np = {}; it.forEach(function (x) { if (x.prog) np[x.m + x.prog] = 1; }); np = Object.keys(np).length; who += np ? np + (np > 1 ? ' proposals' : ' proposal') + ' \u00b7 ' : ''; }
      var none = noPi.length ? wait ? 'still loading, try again in a moment' : 'no PI found for: ' + noPi.join(', ') : '';
      msg.title = pis.length > 5 ? pis.join('; ') : '';
      msg.textContent = !g.misSel ? none : who + it.length + (it.length === 1 ? ' footprint' : ' footprints') + (later ? ', ' + later + ' still to be observed' : '') + (miss.length ? wait ? ' \u00b7 still loading, try again in a moment' : ' \u00b7 not in the data: ' + miss.join(', ') : '') + (none ? ' \u00b7 ' + none : '');
      if (g.misSel && it.length) { var c = self._misCentre(it); g.searched = true; self._globeGoTo(g, true, { ra: c[0], dec: c[1], fov: Math.max(1.5, Math.min(60, c[2] * 2.6)) }); }
      self._globeDraw();
    }
    if (sel) sel.addEventListener('change', function () { pick(true); });
  };
  // what is typed in the proposal field: numbers, and names of PIs (pis.json of the missions). "Last, First" as a whole first, else each part between commas. A name
  // is looked for as a whole word, and if there is none, anywhere in the names; case and accents don't matter. by: mission -> proposals, and observations without a number.
  P._misQuery = function (g, ms, t) {
    var out = { progs: [], by: {}, pis: [], none: [] }, seen = {};
    function norm(x) { return x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9,]+/g, ' ').replace(/ *, */g, ', ').trim(); }
    function find(q) {
      var hits = [[], []], k = norm(q), last = k.split(', ')[0], full = k.indexOf(', ') > 0, words = k.replace(',', '').split(' '); if (!k || k === ',') return false;
      ms.forEach(function (m) {
        ((g.mis[m] && g.mis[m].pis) || []).forEach(function (r) {
          var n = r.n || (r.n = norm(r[0])), c = n.indexOf(', '), v = c > 0 ? n.slice(c + 2) + ' ' + n.slice(0, c) : n;      // "last, first" and "first last"
          if (c < 0 && full ? n === last : words.every(function (w) { return (' ' + n.replace(',', '') + ' ').indexOf(' ' + w + ' ') >= 0; })) hits[0].push([m, r]);      // in any order
          else if (n.indexOf(k) >= 0 || v.indexOf(k) >= 0) hits[1].push([m, r]);
        });
      });
      var H = hits[0].length ? hits[0] : hits[1]; if (full && !H.some(function (h) { return h[1].n.indexOf(', ') > 0; })) return false;
      H.forEach(function (h) {
        var b = out.by[h[0]] || (out.by[h[0]] = { p: {}, o: {} }); h[1][1].forEach(function (p) { b.p[p] = 1; }); (h[1][2] || []).forEach(function (o) { b.o[o] = 1; });
        if (!seen[h[1].n]) { seen[h[1].n] = 1; out.pis.push(h[1][0]); }
      });
      return H.length > 0;
    }
    if (!/[0-9]/.test(t) && /,/.test(t) && find(t)) return out;
    t.split(/[,;]+/).forEach(function (q) {
      q = q.trim(); if (!q) return;
      if (/[^\s0-9.:\/-]/.test(q)) { if (!find(q)) out.none.push(q); } else q.split(/[^0-9]+/).filter(Boolean).forEach(function (p) { out.progs.push(+p); });
    });
    return out;
  };
  P._misFields = function (g) { var out = []; Object.keys(g.mis).forEach(function (m) { var M = g.mis[m]; if (M && M.ok) (M.man.fields || []).forEach(function (f) { out.push(Object.assign({ mission: m }, f)); }); }); return out; };
  P._misFieldsUI = function (g) {
    var s = g.misFSel, cur = s.value; s.textContent = ''; var o = el('option', '', s, 'All surveys'); o.value = '';
    this._misFields(g).forEach(function (f, i) { var e = el('option', '', s, f.name); e.value = String(i); if (f.note) e.title = f.note; });
    s.value = cur; g.misFFill();
  };
  P._misLoad = function (g, m) {
    var self = this, M = g.mis[m]; if (M) return M.p;
    var base = misBase(this) + m + '/'; M = g.mis[m] = { items: [], ok: false };
    function get(u) { return dfetch(self, u).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + u); return r.json(); }); }
    var say = g.misSay[m], sec = null, name = MISSIONS.filter(function (x) { return x[0] === m; })[0][1]; for (var sk in g.sec) if ((g.sec[sk].def.ms || []).indexOf(m) >= 0) sec = g.sec[sk];
    say.textContent = 'Loading ' + name + ' …'; if (sec) sec.err = false; this._secSync(g);
    M.p = get(base + 'manifest.json').then(function (man) {
      M.man = man; M.key = m;
      var age = man.end ? 0 : (Date.now() - Date.parse(man.updated.replace('Z', ':00Z'))) / 86400000, lb = g.misLab && g.misLab[m];
      if (lb) { lb.title = lb.title.replace(/ · data as of.*$/, '') + ' · data as of ' + man.updated.replace('T', ' ') + (age > 14 ? ' (not updated for ' + Math.floor(age) + ' days)' : ''); lb.classList.toggle('eus-stale', age > 14); }
      var names = man.pis ? get(base + man.pis.file + '?v=' + man.pis.hash).then(function (p) { M.pis = p.rows; }, function () { /* the field then takes numbers only */ }) : null;
      return Promise.all([names].concat(man.chunks.map(function (c) { return get(base + c.file + '?v=' + c.hash); }))).then(function (chunks) {
        chunks.shift();
        chunks.forEach(function (ch) { self._misAdd(M, ch); });
        M.ok = true; M.last = 0; M.items.forEach(function (it) { if (it.st === 0 && it.t > M.last) M.last = it.t; });
        self._misFieldsUI(g); say.row.style.display = man.pis || man.fields.length ? '' : 'none'; say.textContent = M.items.length + ' ' + man.name + ' footprints (' + (man.end ? 'mission ended ' : 'archive to ') + new Date(M.last).toISOString().slice(0, 10) + (man.schedule ? ', schedule to ' + man.schedule.end_iso.slice(0, 10) : '') + ')';
        self._globeDraw(); self._emit('missions', { mission: m, footprints: M.items.length, until: new Date(M.last).toISOString() });
        if (man.end) {                                                                       // a finished mission: its observations are the schedule
          var by = {}; M.sched = []; M.items.forEach(function (it) { var s = by[it.obs]; if (s) { s.its.push(it); s.inst += ' + ' + it.inst; return; } M.sched.push(by[it.obs] = { t: it.t, dur: it.dur, prog: it.prog, obs: it.obs, visit: '', inst: it.inst, tgt: it.tgt, its: [it] }); });
          M.sched.sort(function (a, b) { return a.t - b.t; }); M.schedEnd = mjdMs(man.end); self._misNowText(g); self._globeDraw();
        }
        if (man.schedule) return get(base + man.schedule.file + '?v=' + man.schedule.hash).then(function (S) { self._misSchedule(g, m, S.rows); self._misNowText(g); self._globeDraw(); });
      });
    }).catch(function (e) { say.textContent = name + ' not available: ' + e.message; g.mis[m] = null; if (sec) sec.err = true; self._secSync(g); });
    return M.p;
  };
  // thin shapes: [ra, dec, r] circle, [ra, dec, w, h, pa] rectangle (h side at pa east of north) -> outline
  function shapePoly(s, fine) {                                                              // fine: for drawing a single one large
    var ra = s[0], dec = s[1], k = Math.max(0.02, Math.cos(dec * D2R)), pts = [], out = [], dg = fine ? 1e7 : 1e4;
    if (s.length === 3) { for (var i = 0, n = fine ? 64 : 16; i < n; i++) { var a = i * 2 * Math.PI / n; pts.push([s[2] * Math.cos(a), s[2] * Math.sin(a)]); } }
    else { var hw = s[2] / 2, hh = s[3] / 2, pa = s[4] * D2R, c = Math.cos(pa), sn = Math.sin(pa);
      [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].forEach(function (q) { pts.push([q[0] * c + q[1] * sn, -q[0] * sn + q[1] * c]); }); }   // x east, y north
    pts.forEach(function (q) { out.push(Math.round(((ra + q[0] / k) % 360 + 360) % 360 * dg) / dg, Math.round((dec + q[1]) * dg) / dg); });
    return out;
  }
  // per footprint also, for drawing: req, the radius of a circle of the same area (radians), V, the unit vectors of its corners (equatorial, so the projection needs no trigonometry), and key: the same for footprints of
  // the same shape at the same place; circles (ring: their radius) look the same wherever they are. N: how many corners a circle has.
  P._misAdd = function (M, ch) {
    var inst = ch.inst, keys = M.keys || (M.keys = new Map());
    ch.rows.forEach(function (r) {
      var poly = r[7].length === 3 || r[7].length === 5 ? shapePoly(r[7]) : r[7], n = poly.length / 2, x = 0, y = 0, z = 0, vs = [];
      for (var i = 0; i < n; i++) { var v = vec(poly[2 * i], poly[2 * i + 1]); vs.push(v); x += v[0]; y += v[1]; z += v[2]; }
      var V = new Float32Array(3 * n); for (i = 0; i < n; i++) { V[3 * i] = vs[i][0]; V[3 * i + 1] = vs[i][1]; V[3 * i + 2] = vs[i][2]; }
      var ks = r[7].join(), key = keys.get(ks); if (key === undefined) keys.set(ks, key = keys.size);
      var l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
      var ar = 0, kd = Math.cos(poly[1] * D2R); for (i = 1; i < n - 1; i++) ar += (((poly[2 * i] - poly[0] + 540) % 360 - 180) * (poly[2 * i + 3] - poly[1]) - ((poly[2 * i + 2] - poly[0] + 540) % 360 - 180) * (poly[2 * i + 1] - poly[1])) * kd / 2;
      var cmin = 1; vs.forEach(function (v) { cmin = Math.min(cmin, v[0] * x + v[1] * y + v[2] * z); });
      M.items.push({ m: M.key, t: r[0] ? mjdMs(r[0]) : NaN, dur: r[1], prog: r[2], obs: r[3], inst: inst[r[4]], tgt: r[5], st: r[6], pos: r[7].length === 3 ? r[7] : null, poly: poly, V: V, key: key, ring: r[7].length === 3 ? r[7][2] : 0, req: Math.sqrt(Math.abs(ar) / Math.PI) * D2R, c: [x, y, z], cos: cmin, rad: Math.acos(Math.max(-1, Math.min(1, cmin))) });
    });
  };
  // the observing schedule (schedule.json, from the published schedules: missions.py for JWST, schedules.py for the others): times for planned footprints, and where the
  // telescope points at the date. Footprints belong to an observation number; Hubble's have none, its schedule brings the positions of the targets.
  P._misSchedule = function (g, m, rows) {
    var M = g.mis[m], fp = {}; function key(p, o) { return m === 'jwst' ? p + ':' + o : String(o); }
    if (m !== 'hst') M.items.forEach(function (it) { var k = key(it.prog, it.obs); (fp[k] = fp[k] || []).push(it); });
    M.sched = rows.map(function (r) {
      var its = m !== 'hst' && fp[key(r[2], r[3])] || null;
      return { t: mjdMs(r[0]), dur: r[1], prog: r[2] || (its && its[0].prog) || 0, obs: r[3], visit: r[4], inst: r[5], tgt: r[6], cal: r[7] === 'CAL', ra: r[8], dec: r[9], its: its };
    });
    M.sched.forEach(function (s) { if (s.its) s.its.forEach(function (it) { if (it.st === 2 && (isNaN(it.t) || s.t < it.t)) { it.t = s.t; it.st = 1; it.sched = true; } }); });
    M.schedEnd = M.sched.reduce(function (a, s) { return Math.max(a, s.t + s.dur * 1000); }, 0);
  };
  // SPHEREx (data/missions/spherex, python/eusurvey/spherex.py): 600 fields of 11 x 3.5 degrees a day, the whole sky twice a year. So only the planning period at the date is
  // shown (the plan sent to the spacecraft, about 3.5 days): what it has observed by the date filled, the rest as outlines. No plan of the future is published; the scan circle,
  // 90 degrees from the Sun, tells where it observes, roughly (the fields are 82 to 128 degrees from the Sun).
  var SPH = '#ffd84d';
  P._sphUI = function (g, S) {
    var self = this, row = el('div', 'eus-gpar eus-gtog eus-mis', S.body);
    [['period', 'Planning period', 'The fields observed in the planning period at the date (about 3.5 days): filled up to the date, the later ones as outlines'],
      ['circle', 'Scan circle', 'The great circle 90\u00b0 from the Sun at the date, near which SPHEREx observes; also for dates without data']].forEach(function (L) {
      var lb = el('label', 'eus-gp', row), cb = el('input', 'eus-cb', lb), k = 'spherex-' + L[0]; cb.type = 'checkbox'; cb.dataset.layer = k; cb.style.setProperty('--c', SPH); el('span', '', lb, L[1]); lb.title = L[2]; g.misOn[k] = false;
      cb.addEventListener('change', function () { g.misOn[k] = cb.checked; if (cb.checked) self._sphLoad(g); self._misNowText(g); self._globeDraw(); });
    });
    var pr = el('label', 'eus-gpar eus-misf', S.body); el('span', '', pr, 'Go to'); g.sphSel = el('select', 'eus-gsel2', pr); g.sphSel.dataset.view = 'spherex-period'; g.sphSel.setAttribute('aria-label', 'SPHEREx planning period'); pr.title = 'Planning period: the date goes to its end'; pr.style.display = 'none';
    g.sphSel.addEventListener('change', function () {
      var X = g.sph, q = X && X.man.periods[+g.sphSel.value]; if (!q || g.sphSel.value === '') return; var cb = row.querySelector('[data-layer=spherex-period]');
      if (g.rsd) { self._rsdLive(g, false); self._rsdSetT(g, (mjdMs(q[2]) + 120000 - g.rsd.t0) / 1000); } else g.sphPick = mjdMs(q[2]) + 120000;
      if (!cb.checked) cb.click(); else { self._misNowText(g); self._globeDraw(); }
    });
    g.sphSay = el('div', 'eus-gpar eus-missay', S.body);
  };
  P._sphDate = function (g) { return g.rsd || !g.sphPick ? this._misDate(g) : g.sphPick; };
  P._sphLoad = function (g) {
    var self = this; if (g.sphP) return; var base = misBase(this) + 'spherex/'; g.sphSay.textContent = 'Loading SPHEREx \u2026';
    function get(f, bin) { return dfetch(self, base + f).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return bin ? r.arrayBuffer() : r.json(); }); }
    g.sphP = get('manifest.json').then(function (man) {
      return Promise.all(man.months.map(function (m) { return get(m.file, true); })).then(function (B) {
        var n = B.reduce(function (a, b) { return a + b.byteLength / 14; }, 0), X = { man: man, n: n, t: new Float64Array(n), ra: new Float32Array(n), dec: new Float32Array(n), pa: new Float32Array(n), big: new Uint16Array(n), small: new Uint8Array(n), per: new Uint16Array(n), at: [], V: new Map() }, i = 0, ix = {}, t0 = mjdMs(man.t0);
        man.periods.forEach(function (p, k) { ix[p[0]] = k; X.at.push([Infinity, -1]); });
        B.forEach(function (b, k) { var v = new DataView(b), P = man.months[k].periods; for (var o = 0; o < b.byteLength; o += 14, i++) { X.t[i] = t0 + v.getUint32(o, true) * 1000; X.ra[i] = v.getUint16(o + 4, true) * 360 / 65536; X.dec[i] = v.getInt16(o + 6, true) * 90 / 32767; X.pa[i] = v.getUint16(o + 8, true) * 360 / 65536; X.big[i] = v.getUint16(o + 10, true); X.small[i] = v.getUint8(o + 12); var q = X.per[i] = ix[P[v.getUint8(o + 13)]], a = X.at[q]; if (i < a[0]) a[0] = i; if (i > a[1]) a[1] = i; } });
        g.sph = X; var s = g.sphSel; el('option', '', s, '\u2013').value = '';
        man.periods.slice().reverse().forEach(function (p, k) { el('option', '', s, p[0] + ' (' + new Date(mjdMs(p[1])).toISOString().slice(0, 10) + ')').value = String(man.periods.length - 1 - k); }); s.parentNode.style.display = '';
        g.sphSay.textContent = n.toLocaleString('en-US') + ' SPHEREx exposures in ' + man.periods.length + ' planning periods (archive to ' + new Date(mjdMs(man.last)).toISOString().slice(0, 10) + ')';
        self._misNowText(g); self._globeDraw();
      });
    }).catch(function (e) { g.sphSay.textContent = 'SPHEREx not available: ' + e.message; g.sphP = null; });
  };
  // the newest exposure at the date, and its planning period; null: before the first or long after the last one
  P._sphNow = function (g) {
    var X = g.sph; if (!X) return null; var d = this._sphDate(g), T = X.t, a = 0, b = X.n - 1; if (d < T[0] || d > T[b] + 43200000) return null;
    while (a < b) { var m = a + b + 1 >> 1; if (T[m] <= d) a = m; else b = m - 1; }
    return { i: a, p: X.per[a], ra: X.ra[a], dec: X.dec[a], during: d < T[a] + 114000 };
  };
  P._sphNowText = function (g) {
    var X = g.sph; if (!X || !(g.misOn['spherex-period'] || g.misOn['spherex-circle']) || !misAlive('spherex', this._sphDate(g))) return null; var d = this._sphDate(g), n = this._sphNow(g), real = Math.abs(d - Date.now()) < 120000;
    var v = g.sphSel, w = n ? String(n.p) : ''; if (v.value !== w && document.activeElement !== v) v.value = w;
    var head = 'SPHEREx' + (real ? ' now: ' : ' at ' + new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC: ');
    if (!n) return head + (d < X.t[0] ? 'before the start of the survey' : 'no exposures published yet (archive to ' + new Date(X.t[X.n - 1]).toISOString().slice(0, 10) + '); it scans near the great circle 90\u00b0 from the Sun');
    return head + (n.during ? '' : 'slewing after ') + 'planning period ' + X.man.periods[n.p][0] + ' \u00b7 pointing ' + X.big[n.i] + '-' + X.small[n.i] + ' \u00b7 ' + n.ra.toFixed(2) + ', ' + (n.dec >= 0 ? '+' : '') + n.dec.toFixed(2) + ' \u00b7 started ' + new Date(X.t[n.i]).toISOString().slice(0, 16).replace('T', ' ') + ' UTC, 114 s';
  };
  function sphField(X, i) {                                                                 // -> unit vectors around the field, with points along the long sides
    var q = X.V.get(i); if (q) return q; var a = X.ra[i] * D2R, d = X.dec[i] * D2R, p = X.pa[i] * D2R, F = X.man.field, cp = Math.cos(p), sp = Math.sin(p);
    var c = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)], n = [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)], e = [-Math.sin(a), Math.cos(a), 0]; q = [];
    for (var k = 0; k < 4; k++) { var A = F[k], B = F[(k + 1) % 4], m = k % 2 ? 1 : 4; for (var j = 0; j < m; j++) { var x = Math.tan((A[0] + (B[0] - A[0]) * j / m) * D2R), y = Math.tan((A[1] + (B[1] - A[1]) * j / m) * D2R), u = x * cp - y * sp, v = x * sp + y * cp; q.push(unit([c[0] + u * n[0] + v * e[0], c[1] + u * n[1] + v * e[1], c[2] + u * n[2] + v * e[2]])); } }
    if (X.V.size > 6000) X.V.clear(); X.V.set(i, q); return q;
  }
  P._sphDraw = function (g, ctx, w, h) {
    var X = g.sph; if (!X) return; var self = this, PJ = g.P, ham = PJ.mode === 'hammer', d = this._sphDate(g), C = PJ.basis[0];
    function trace(q, P2) {                                                                  // behind the globe: onto the limb; across the edge of the all-sky map: left out
      var pts = [], vis = false; for (var k = 0; k < q.length; k++) { var a = PJ.pve(q[k][0], q[k][1], q[k][2]); if (a[2]) vis = true; else if (!ham) { var dx = a[0] - PJ.cx, dy = a[1] - PJ.cy, l = Math.hypot(dx, dy) || 1; a = [PJ.cx + dx / l * PJ.R, PJ.cy + dy / l * PJ.R, false]; } pts.push(a); }
      if (!vis || ham && !PJ.quadOk(pts)) return null; P2.moveTo(pts[0][0], pts[0][1]); for (k = 1; k < pts.length; k++) P2.lineTo(pts[k][0], pts[k][1]); P2.closePath(); return pts;
    }
    ctx.save(); ctx.lineJoin = 'round';
    if (g.misOn['spherex-circle']) {
      var n = d / 86400000 - 10957.5, m = (357.528 + 0.9856003 * n) * D2R, l = (280.46 + 0.9856474 * n + 1.915 * Math.sin(m) + 0.02 * Math.sin(2 * m)) * D2R, e1 = [-Math.sin(l), Math.cos(l) * CEPS, Math.cos(l) * SEPS], e2 = [0, -SEPS, CEPS], path = path2d(), last = null;
      for (var k = 0; k <= 180; k++) { var t = k * 2 * D2R, c = Math.cos(t), s = Math.sin(t), q = PJ.pve(e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s); if (q[2] && last && last[2] && Math.hypot(q[0] - last[0], q[1] - last[1]) < PJ.R * 0.7) path.lineTo(q[0], q[1]); else if (q[2]) path.moveTo(q[0], q[1]); last = q; }
      ctx.setLineDash([8, 5]); ctx.lineWidth = 2; ctx.strokeStyle = rgba(SPH, 0.9); ctx.stroke(path); ctx.setLineDash([]);
    }
    var now = this._sphNow(g);
    if (now && g.misOn['spherex-period']) {
      var A = X.at[now.p], F = path2d(), L = path2d(), lim = ham ? -2 : Math.cos(Math.min(Math.PI, Math.acos(Math.max(-1, PJ.cull.cos)) + 6 * D2R)), cv = PJ.cull.v;
      for (var i = A[0]; i <= A[1]; i++) {
        if (X.per[i] !== now.p) continue; var a = X.ra[i] * D2R, b = X.dec[i] * D2R, cb = Math.cos(b); if (cb * Math.cos(a) * cv[0] + cb * Math.sin(a) * cv[1] + Math.sin(b) * cv[2] < lim) continue;
        trace(sphField(X, i), i <= now.i ? F : L);
      }
      ctx.lineWidth = 0.7; ctx.strokeStyle = rgba(SPH, 0.22); ctx.stroke(L); ctx.fillStyle = rgba(SPH, 0.22); ctx.fill(F); ctx.strokeStyle = rgba(SPH, 0.4); ctx.stroke(F);
      var one = path2d(), fld = trace(sphField(X, now.i), one); ctx.lineWidth = 1.6; ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.strokeStyle = '#ffffff'; ctx.fill(one); ctx.stroke(one);
      var z = PJ.proj(now.ra, now.dec);
      if (z[2]) { var ic = icon('spherex', function () { self._globeDraw(); }), iw = Math.max(26, Math.min(60, 2 * D2R * PJ.R)); g.nowAt.push({ m: 'spherex', box: ic && besideField(ctx, ic, z, null, iw, iw, w, h), polys: fld ? [fld] : [] }); }
    }
    ctx.restore();
  };
  P._sphHit = function (g, ra, dec) {
    var X = g.sph, now = X && g.misOn['spherex-period'] && this._sphNow(g); if (!now) return null; var p = vec(ra, dec), A = X.at[now.p], F = X.man.field, hx = Math.tan(F[2][0] * D2R), hy = Math.tan(F[2][1] * D2R), n = 0, best = null;
    for (var i = A[0]; i <= now.i; i++) {
      if (X.per[i] !== now.p) continue; var a = X.ra[i] * D2R, d = X.dec[i] * D2R, q = X.pa[i] * D2R, ca = Math.cos(a), sa = Math.sin(a), cd = Math.cos(d), sd = Math.sin(d), w = p[0] * cd * ca + p[1] * cd * sa + p[2] * sd; if (w < 0.99) continue;
      var u = -p[0] * sd * ca - p[1] * sd * sa + p[2] * cd, v = -p[0] * sa + p[1] * ca, x = (u * Math.cos(q) + v * Math.sin(q)) / w, y = (-u * Math.sin(q) + v * Math.cos(q)) / w; if (Math.abs(x) <= hx && Math.abs(y) <= hy) { n++; best = i; }
    }
    return n ? 'SPHEREx \u00b7 planning period ' + X.man.periods[now.p][0] + ' \u00b7 ' + n + ' exposure' + (n > 1 ? 's' : '') + ' here, the latest on ' + new Date(X.t[best]).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null;
  };
  // real outlines of the X-ray observations (outlines-YYYY.json, python/eusurvey/outlines.py): fetched when zoomed in so far that the circle that stands for the field is larger than
  // REAL_PX pixels in radius, and drawn and clicked in its place. it.real: { R: rings [ra, dec, ...], V: their corners as unit vectors, rad, cos }
  var REAL_PX = 22, REAL_RAD = 0.25 * D2R, REAL_MAX = 1.2 * D2R;                             // field radius; how far an outline can reach from the position (HRC-S: 0.9 degrees)
  P._misReal = function (g) {                                                              // -> { mission: true } of those to draw with real outlines now
    var self = this, out = null; if (!g.P || g.P.R * REAL_RAD < REAL_PX) return out;
    Object.keys(g.mis || {}).forEach(function (m) {
      var M = g.mis[m]; if (!M || !M.ok || !g.misOn[m] || !M.man.outlines) return;
      if (M.real) { out = out || {}; out[m] = true; } else self._misOutl(g, m);
    });
    return out;
  };
  P._misOutl = function (g, m) {                                                             // loads them: a promise, also when they cannot be had
    var self = this, M = g.mis[m]; if (!M || !M.ok || !M.man.outlines) return null; if (M.realP) return M.realP;
    var base = misBase(this) + m + '/', got = {};
    return (M.realP = Promise.all(M.man.outlines.map(function (f) { return dfetch(self, base + f).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) { for (var k in j) got[k] = j[k]; }); })).then(function () {
      M.items.forEach(function (it) { if (it.st === 0 && got[it.obs]) it.off = got[it.obs]; }); M.real = true; self._globeDraw();
    }).catch(function () { setTimeout(function () { M.realP = null; }, 60000); }));            // the circles stay; tried again later
  };
  function realOf(it) {                                                                      // offsets in arcsec -> outline, when first needed
    if (it.real || !it.off) return it.real || null;
    var ra = Math.atan2(it.c[1], it.c[0]) / D2R, dec = Math.asin(Math.max(-1, Math.min(1, it.c[2]))) / D2R; if (it.pos) { ra = it.pos[0]; dec = it.pos[1]; }
    var k = Math.max(0.02, Math.cos(dec * D2R)), cm = 1, R = [], V = [];
    it.off.forEach(function (o) {
      var p = [], v = new Float32Array(o.length / 2 * 3); for (var i = 0, j = 0; i < o.length; i += 2, j += 3) { var a = ra + o[i] / 3600 / k, b = dec + o[i + 1] / 3600, q = vec(a, b); p.push(a, b); v[j] = q[0]; v[j + 1] = q[1]; v[j + 2] = q[2]; cm = Math.min(cm, q[0] * it.c[0] + q[1] * it.c[1] + q[2] * it.c[2]); }
      R.push(p); V.push(v);
    });
    it.off = null; return (it.real = { R: R, V: V, cos: cm, rad: Math.acos(Math.max(-1, cm)) });
  }
  // the visit under way at the date (null: none, or outside the schedule)
  P._misNow = function (g, m) {
    var M = g.mis[m]; if (!M || !M.sched) return null; var d = this._misDate(g), S = M.sched, cur = null;
    if (M.man.end && d > M.schedEnd) return null;                                            // the mission is over
    for (var a = 0, b = S.length; a < b;) { var k = a + b >> 1; if (S[k].t <= d) { cur = S[k]; a = k + 1; } else b = k; }
    if (!cur) return null;
    var c = cur.its ? this._misCentre(cur.its) : cur.ra != null ? [cur.ra, cur.dec] : null;
    return { s: cur, during: d < cur.t + cur.dur * 1000, ra: c && c[0], dec: c && c[1], d: d };
  };
  // the nominal field of view at the position in the schedule, for the visits without footprints in the archive yet. Squares are turned by the direction to the Sun,
  // which fixes the roll of these telescopes: NuSTAR to 0.5 degrees (checked against its archive since 2019), Hubble within about 7 degrees for two visits in three, seldom
  // more than 20 (its offsets: the archive's footprints per instrument). Sizes in arcminutes: [w, h, position angle minus that of the Sun] or [radius].
  var FOV = { xmm: [['', [15]]], nustar: [['', [12, 12, 64.4]]], chandra: [['HRC-I', [15]], ['HRC-S', [6]], ['ACIS', [8.4]]],
    hst: [['ACS/WFC', [3.37, 3.37, 88.4]], ['WFC3/UVI', [2.7, 2.7, 45.6]], ['WFC3/IR', [2.27, 2.05, 45.6]], ['STIS/CCD', [0.87, 0.87, 44.7]], ['ACS/SBC', [0.58, 0.51, 88.4]], ['STIS/MA', [0.42, 0.42, 44.7]], ['COS', [0.0208]]] };
  function sunPa(ms, ra, dec) {                                                              // position angle of the direction to the Sun (degrees)
    var n = ms / 86400000 - 10957.5, m = (357.528 + 0.9856003 * n) * D2R, l = (280.46 + 0.9856474 * n + 1.915 * Math.sin(m) + 0.02 * Math.sin(2 * m)) * D2R;
    var a = Math.atan2(CEPS * Math.sin(l), Math.cos(l)) - ra * D2R, d = Math.asin(SEPS * Math.sin(l)), e = dec * D2R;
    return Math.atan2(Math.sin(a) * Math.cos(d), Math.sin(d) * Math.cos(e) - Math.cos(d) * Math.sin(e) * Math.cos(a)) * R2D;
  }
  function nominal(m, s) {                                                                   // -> outlines (the largest field of the visit's instruments), kept with the visit
    if (s.nom) return s.nom; s.nom = []; if (s.ra == null || s.cal) return s.nom;
    var f = (FOV[m] || []).filter(function (x) { return s.inst.indexOf(x[0]) >= 0; })[0]; if (!f) return s.nom; f = f[1];
    return (s.nom = [shapePoly(f.length === 1 ? [s.ra, s.dec, f[0] / 60] : [s.ra, s.dec, f[0] / 60, f[1] / 60, f[2] + sunPa(s.t + s.dur * 500, s.ra, s.dec)], true)]);
  }
  // the icon of a telescope: at its position, and beside the field (box: its extent on the canvas) as soon as that can be seen; never off the canvas while the position is on it
  function besideField(ctx, ic, q, box, iw, ih, w, h) {
    var x = q[0], y = q[1], s = box ? Math.max(box[2] - box[0], box[3] - box[1]) : 0, k = Math.max(0, Math.min(1, (s - 3) / 5));
    if (k) { x += k * (box[2] + iw / 2 + 5 - x); if (q[0] > 0 && q[1] > 0 && q[0] < w && q[1] < h) { x = Math.min(x, w - iw / 2 - 4); if (box[2] + iw + 9 > w && box[0] - iw - 9 > 0) x = box[0] - iw / 2 - 5; } }
    ctx.drawImage(ic, x - iw / 2, y - ih / 2, iw, ih); return [x - iw / 2, y - ih / 2, x + iw / 2, y + ih / 2];
  }
  // a line 'Euclid now: ...' or 'HST at 2020-01-01 00:00 UTC: ...': the label bolder and as wide in all lines, so that the texts line up
  // when each spacecraft was active (launch, end of science operations; null: still operating), for the 'now' lines: none outside these dates
  var MIS_LIFE = { euclid: ['2023-07-01T15:12Z', null], hst: ['1990-04-24T12:33Z', null], jwst: ['2021-12-25T12:20Z', null], chandra: ['1999-07-23T04:31Z', null], xmm: ['1999-12-10T14:32Z', null],
    nustar: ['2012-06-13T16:00Z', null], herschel: ['2009-05-14T13:12Z', '2013-04-29T15:20Z'], spherex: ['2025-03-12T03:10Z', null] };
  function misAlive(m, d) { var L = MIS_LIFE[m]; return !L || d >= Date.parse(L[0]) && (!L[1] || d <= Date.parse(L[1])); }
  function nowLine(e, t) {
    if (e.textContent === t) return; var i = t.indexOf(': ') + 2, a = e.firstElementChild, b = e.lastElementChild; if (!a || a === b) { e.textContent = ''; a = el('span', 'eus-nowl', e); b = el('span', '', e); }
    a.textContent = t.substr(0, i); b.textContent = t.substr(i); a.classList.toggle('eus-nowat', / UTC: $/.test(a.textContent));
  }
  P._misNowText = function (g) {
    var self = this; if (!g.misNowTxt) return;
    var n0 = 0; function put(m, t) { var b = g.misNowTxt.children[n0++] || el('div', '', g.misNowTxt); if (b.dataset.mis !== m) { b.dataset.mis = m; b.title = 'Center on the current observation of ' + (m === 'spherex' ? 'SPHEREx' : g.mis[m].man.name); } nowLine(b, t); }
    Object.keys(g.mis || {}).forEach(function (m) {
      var M = g.mis[m]; if (!M || !M.ok || !g.misOn[m] || !M.sched || !misAlive(m, self._misDate(g))) return;
      var n = self._misNow(g, m), d = self._misDate(g), real = Math.abs(d - Date.now()) < 120000, head = (m === 'jwst' ? 'JWST' : M.man.name) + (real ? ' now: ' : ' at ' + new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC: ');
      if (M.man.end && d > M.schedEnd) { put(m, head + 'the mission ended on ' + new Date(M.schedEnd).toISOString().slice(0, 10)); return; }
      if (d > M.schedEnd) { put(m, head + 'the published schedule ends ' + new Date(M.schedEnd).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'); return; }
      if (!n && M.man.end) { put(m, head + 'before the first observation'); return; }
      if (!n) { put(m, head + 'no schedule for this date (the schedule kept here starts ' + new Date(M.sched[0].t).toISOString().slice(0, 10) + ')'); return; }
      var s = n.s, jw = m === 'jwst'; put(m, head + (n.during ? '' : jw ? 'slewing after ' : 'between observations, after ') + (s.cal ? (m === 'hst' ? 'internal calibration' : 'calibration') : (s.prog ? (jw ? 'program ' : 'proposal ') + s.prog : '') +
        (s.obs !== '' ? (s.prog ? ', ' : '') + 'observation ' + s.obs : s.visit ? ', visit ' + s.visit : '')) + ' · ' + s.inst + ' · ' + s.tgt +
        (n.ra != null ? ' · ' + n.ra.toFixed(3) + ', ' + (n.dec >= 0 ? '+' : '') + n.dec.toFixed(3) : s.cal ? '' : jw ? ' · position not published yet' : ' · no fixed position') +
        ' · started ' + new Date(s.t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC, ' + (n.during ? Math.floor((d - s.t) / 1000) + ' s / ' : '') + s.dur + ' s');
    });
    var sx = self._sphNowText(g); if (sx) put('spherex', sx);
    while (g.misNowTxt.children.length > n0) g.misNowTxt.lastChild.remove(); g.misNowTxt.style.display = n0 ? '' : 'none';
  };
  P._misDate = function (g) { return g.rsd && g.rsdT != null ? g.rsd.t0 + g.rsdT * 1000 : Date.now(); };
  // footprints that are switched on: drawn filled (observed by the date) or as outlines (later or planned); sel: only the chosen field
  P._misInSel = function (s, it) {                                                 // in the selected programs and, for a field split by area, inside its cone
    if (!s.ms[it.m]) return false; var b = s.by && s.by[it.m];
    if (!s.progs[it.prog] && !(b && (it.prog ? b.p[it.prog] : b.o[it.obs]))) return false; if (!s.cone) return true; var a = s.cone[0];
    return it.c[0] * a[0] + it.c[1] * a[1] + it.c[2] * a[2] >= s.cone[1];
  };
  P._misItems = function (g, sel) {
    var self = this, out = [], d = this._misDate(g);
    Object.keys(g.mis || {}).forEach(function (m) {
      var M = g.mis[m]; if (!M || !M.ok || !g.misOn[m]) return;
      var only = g.misSel && g.misSel.only && g.misSel.only[m];
      M.items.forEach(function (it) {
        if ((sel || only) && !(g.misSel && self._misInSel(g.misSel, it))) return;
        if (!(it.t <= d) && !(g.misSel && (sel || self._misInSel(g.misSel, it)))) return;        // later or planned: only of the chosen survey or proposals
        out.push(it);
      });
    });
    return out;
  };
  P._misCentre = function (its) {
    var x = 0, y = 0, z = 0; its.forEach(function (it) { x += it.c[0]; y += it.c[1]; z += it.c[2]; });
    var l = Math.hypot(x, y, z) || 1, c = [x / l, y / l, z / l], r = 0;
    its.forEach(function (it) { r = Math.max(r, Math.acos(Math.max(-1, Math.min(1, it.c[0] * c[0] + it.c[1] * c[1] + it.c[2] * c[2]))) + it.rad); });
    return [(Math.atan2(c[1], c[0]) * R2D + 360) % 360, Math.asin(c[2]) * R2D, r * R2D];
  };
  // what is switched on at the date, in drawing order, kept until something changes it (turning and zooming does not): the footprints, their centres and radii in one
  // array, and per footprint its missions, state and group
  P._misShown = function (g) {
    var sel = g.misSel, hs = g.hlSel, d = this._misDate(g), on = Object.keys(g.mis).filter(function (m) { var M = g.mis[m]; return M && M.ok && g.misOn[m]; }), L = g.misL;
    var key = on.map(function (m) { return m + g.mis[m].items.length + (g.mis[m].sched ? 's' : ''); }).join();
    if (L && L.key === key && L.sel === sel && L.hs === hs && d >= L.d0 && d < L.d1) return L;
    L = g.misL = { key: key, sel: sel, hs: hs, d0: -Infinity, d1: Infinity, ms: on, its: this._misItems(g, false) };
    on.forEach(function (m) { g.mis[m].items.forEach(function (it) { if (it.t <= d) { if (it.t > L.d0) L.d0 = it.t; } else if (it.t < L.d1) L.d1 = it.t; }); });      // the next change of the date that matters
    var its = L.its, n = its.length, C = L.C = new Float32Array(4 * n), F = L.F = new Uint8Array(n), B = L.B = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var it = its[i], c = it.c; C[4 * i] = c[0]; C[4 * i + 1] = c[1]; C[4 * i + 2] = c[2]; C[4 * i + 3] = it.rad;
      F[i] = (hs && this._misInSel(hs, it) ? 4 : sel && this._misInSel(sel, it) ? 2 : 0) + (it.t <= d ? 1 : 0); B[i] = on.indexOf(it.m);        // 4: hovered in the menu, 2: chosen, 1: observed
    }
    return L;
  };
  // many dots of one colour: painted as 2.2 px squares one over the other, like fillRect does, but in an image of our own that goes onto the canvas at once.
  // a: x, y, observed (1 or 0), ...; alphas of observed and other ones
  // rg, while the view moves: small footprints as ellipses, below the dots: x, y and the projected radii along two directions (x1, y1, x2, y2), ...; filled and outlined like
  // the exact shapes (opacity 0.3 and 0.9 times ga), overlaps adding up in the same way
  P._misDots = function (g, ctx, a, hex, a1, a0, rg, ga, keep) {                              // keep: collect only, the next call or _misFlush puts all of it onto the canvas
    var n = a.length, nr = rg ? rg.length : 0, cv = ctx.canvas, W = cv.width, H = cv.height, k = W / g.view.w, i; if (!n && !nr) return;
    if (ctx.vec) { [1, 0].forEach(function (ob) { ctx.beginPath(); for (var j = 0; j < n; j += 3) if (!a[j + 2] === !ob) ctx.rect(a[j] - 1, a[j + 1] - 1, 2.2, 2.2); ctx.fillStyle = rgba(hex, ob ? a1 : a0); ctx.fill(); }); return; }
    if (n < 3 * 1500 && !nr && !keep) { var f1 = rgba(hex, a1), f0 = rgba(hex, a0), lf = null; for (i = 0; i < n; i += 3) { var f = a[i + 2] ? f1 : f0; if (f !== lf) ctx.fillStyle = lf = f; ctx.fillRect(a[i] - 1, a[i + 1] - 1, 2.2, 2.2); } return; }
    var oc = g.misCv || (g.misCv = document.createElement('canvas')), o = g.misCx || (g.misCx = oc.getContext('2d'));
    if (oc.width !== W || oc.height !== H || !g.misId) { oc.width = W; oc.height = H; g.misId = o.createImageData(W, H); g.misU = new Uint32Array(g.misId.data.buffer); g.misA = new Float32Array(W * H); g.misT = new Int32Array(W * H); g.misS = new Float32Array(W * H); g.misB = null; g.misQ = new Int32Array(W * H); g.misN = 0; }
    var A = g.misA, U = g.misU, T = g.misT, S = g.misS, nt = 0, r = parseInt(hex.substr(1, 2), 16), gr = parseInt(hex.substr(3, 2), 16), b = parseInt(hex.substr(5, 2), 16), x0 = W, x1 = 0, y0 = H, y1 = 0;                                     // T: the pixels touched; only these are written, and wiped afterwards
    for (i = 0; i < nr; i += 6) {                                                              // per pixel: distance to the ellipse -> share of the pixel in its area (A) and in its 1 px line (S)
      var ex = rg[i] * k, ey = rg[i + 1] * k, ja = rg[i + 2] * k, jb = rg[i + 4] * k, jc = rg[i + 3] * k, jd = rg[i + 5] * k, D = ja * jd - jb * jc; if (Math.abs(D) < 0.3) D = D < 0 ? -0.3 : 0.3;
      var bx = Math.hypot(ja, jb) + k / 2 + 1, bh = Math.hypot(jc, jd) + k / 2 + 1, hw = k / 2 + 0.5;
      var ea = Math.max(0, Math.floor(ex - bx)), eb = Math.min(W, Math.ceil(ex + bx)), fa = Math.max(0, Math.floor(ey - bh)), fb = Math.min(H, Math.ceil(ey + bh)); if (ea >= eb || fa >= fb) continue;
      if (ea < x0) x0 = ea; if (eb > x1) x1 = eb; if (fa < y0) y0 = fa; if (fb > y1) y1 = fb;
      var ia = jd / D, ib = -jb / D, ic = -jc / D, idd = ja / D;
      for (var yy = fa; yy < fb; yy++) for (var xx = ea, pp = yy * W + ea; xx < eb; xx++, pp++) {
        var px = xx + 0.5 - ex, py = yy + 0.5 - ey, u1 = ia * px + ib * py, u2 = ic * px + idd * py, rr = Math.sqrt(u1 * u1 + u2 * u2), sd = -9;
        if (rr > 1e-3) { var g1 = ia * u1 + ic * u2, g2 = ib * u1 + idd * u2; sd = (rr - 1) * rr / Math.sqrt(g1 * g1 + g2 * g2); }
        var fc = 0.5 - sd, sc = hw - (sd < 0 ? -sd : sd); if (fc <= 0 && sc <= 0) continue;
        if (A[pp] === 0 && S[pp] === 0) T[nt++] = pp; if (fc > 0) A[pp] += fc > 1 ? 1 : fc; if (sc > 0) S[pp] += sc > 1 ? 1 : sc;
      }
    }
    for (i = 0; i < nt; i++) { pp = T[i]; var fl = 0.3 * ga * Math.min(1, A[pp]), sl = 0.9 * ga * Math.min(1, S[pp]); A[pp] = fl + sl * (1 - fl); S[pp] = 0; }
    for (i = 0; i < n; i += 3) {
      var l = (a[i] - 1) * k, t = (a[i + 1] - 1) * k, e = l + 2.2 * k, m = t + 2.2 * k, al = a[i + 2] ? a1 : a0;
      var xa = Math.max(0, Math.floor(l)), xb = Math.min(W, Math.ceil(e)), ya = Math.max(0, Math.floor(t)), yb = Math.min(H, Math.ceil(m)); if (xa >= xb || ya >= yb) continue;
      if (xa < x0) x0 = xa; if (xb > x1) x1 = xb; if (ya < y0) y0 = ya; if (yb > y1) y1 = yb;
      for (var y = ya; y < yb; y++) {
        var cy = (m < y + 1 ? m : y + 1) - (t > y ? t : y), w = y * W;
        for (var x = xa; x < xb; x++) { var q = al * cy * ((e < x + 1 ? e : x + 1) - (l > x ? l : x)), p = w + x, v = A[p]; if (v === 0) { if (q <= 0) continue; T[nt++] = p; } A[p] = v + q * (1 - v); }
      }
    }
    if (x1 <= x0) return;
    var rgb = LITTLE ? (b << 16 | gr << 8 | r) : (r << 24 | gr << 16 | b << 8), D8 = g.misId.data, Qq = g.misQ, Z = g.misB || (g.misB = [W, H, 0, 0]);
    Z[0] = Math.min(Z[0], x0); Z[1] = Math.min(Z[1], y0); Z[2] = Math.max(Z[2], x1); Z[3] = Math.max(Z[3], y1);
    for (i = 0; i < nt; i++) {                                                                 // over what an earlier mission left there
      p = T[i]; q = A[p]; A[p] = 0; var o4 = 4 * p, old = D8[o4 + 3];
      if (old) { var af = old / 255 * (1 - q), an = q + af; D8[o4] = (r * q + D8[o4] * af) / an; D8[o4 + 1] = (gr * q + D8[o4 + 1] * af) / an; D8[o4 + 2] = (b * q + D8[o4 + 2] * af) / an; D8[o4 + 3] = an * 255; }
      else { Qq[g.misN++] = p; q = q * 255 + 0.5; if (q < 1) q = 1; U[p] = LITTLE ? (q << 24 | rgb) >>> 0 : (rgb | q) >>> 0; }
    }
    if (!keep) this._misFlush(g, ctx);
  };
  P._misFlush = function (g, ctx) {
    var Z = g.misB, U = g.misU, Q = g.misQ; if (!Z) return; g.misB = null; var x = Z[0], y = Z[1], w = Z[2] - x, h = Z[3] - y;
    g.misCx.putImageData(g.misId, 0, 0, x, y, w, h);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = false; ctx.drawImage(g.misCv, x, y, w, h, x, y, w, h); ctx.restore();
    for (var i = 0; i < g.misN; i++) U[Q[i]] = 0; g.misN = 0;
  };
  var SAME = 16;
  var LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  var RING = 7;                                                                             // pixels: radius of the rings that mark the observations of typed proposals or PIs while their footprints are smaller
  P._misDraw = function (g, ctx, proj, w, h, fov) {
    if (!g.mis) return; var L = this._misShown(g), its = L.its, C = L.C, F = L.F, B = L.B;
    var PJ = g.P, R = PJ.R, v = PJ.cull.v, vmin = PJ.mode === 'globe' ? PJ.cull.cos : -2, sel = g.misSel, hs = g.hlSel, ham = PJ.mode === 'hammer';
    var E = PJ.basis[1], N = PJ.basis[2], V0 = PJ.basis[0], cx = PJ.cx, cy = PJ.cy, v0 = v[0], v1 = v[1], v2 = v[2], x0 = PJ.x0, x1 = PJ.x1;
    // sel: the chosen survey or proposals, hs: the survey hovered in the menu
    var by = L.ms.map(function () { return { fillP: path2d(), lineP: path2d(), dots: [], rings: [], nf: 0, nl: 0 }; }), selF = path2d(), selL = path2d(), sdots = [], hF = path2d(), hL = path2d(), hdots = [];
    var marks = {}, simple = g.fast && fov > 20, cw = Math.ceil(w) + 8, ch = Math.ceil(h) + 8, cell = null;      // moving in a wide view: simpler, see below
    if (simple) { cell = g.misCell && g.misCell.length === cw * ch * by.length ? g.misCell : (g.misCell = new Uint8Array(cw * ch * by.length)); cell.fill(0); }
    var seen = new Map(), X = new Float64Array(64), Y = new Float64Array(64), real = this._misReal(g), far = L.ms.map(function (m) { return real && real[m] ? REAL_MAX : 0; });
    for (var i = 0, j = 0, ni = its.length; i < ni; i++, j += 4) {
      var c0 = C[j], c1 = C[j + 1], c2 = C[j + 2], rad = C[j + 3], rl = null; if (real && far[B[i]]) { if (c0 * v0 + c1 * v1 + c2 * v2 < vmin - REAL_MAX) continue; rl = realOf(its[i]); if (rl) rad = rl.rad; } if (c0 * v0 + c1 * v1 + c2 * v2 < vmin - rad) continue;
      var f = F[i], b = by[B[i]], q, x, y;
      if (ham) { q = PJ.pve(c0, c1, c2); x = q[0]; y = q[1]; } else { x = cx - R * (c0 * E[0] + c1 * E[1] + c2 * E[2]); y = cy - R * (c0 * N[0] + c1 * N[1] + c2 * N[2]); }
      var m = rad * R * (ham ? 2 : 1) + 4; if (!ham && (x < x0 - m || x > x1 + m || y < -m || y > h + m)) continue;             // beside the canvas
      if (f & 2 && sel.only && rad * R < RING) {                                               // once per place
        if (!ham && !(c0 * V0[0] + c1 * V0[1] + c2 * V0[2] > 0)) continue; var mk = Math.round(x / 2) * 65536 + Math.round(y / 2); marks[mk] = marks[mk] || [x, y, 0]; if (f & 1) marks[mk][2] = 1; continue;
      }
      if (rad * R < 1.2) {                                                                     // smaller than a pixel or two: a dot
        if (!ham && !(c0 * V0[0] + c1 * V0[1] + c2 * V0[2] > 0)) continue;
        if (simple && f < 2 && x > -4 && y > -4 && x < w + 4 && y < h + 4) { var ci = (B[i] * ch + ((y + 4) | 0)) * cw + ((x + 4) | 0); if ((cell[ci] & 15) > 2) continue; cell[ci]++; }      // three dots on a pixel already: one more would not show
        (f & 4 ? hdots : f & 2 ? sdots : b.dots).push(x, y, f & 1); continue;
      }
      var it = its[i], k;
      if (simple && f === 1 && rad * R < 6 && it.req > 0.6 * rad) {                            // moving: small and not elongated: an ellipse of the same area (a circle on the sky, projected)
        if (!ham && c0 * V0[0] + c1 * V0[1] + c2 * V0[2] <= rad) continue;                     // across the limb: left out, like the exact outlines
        if (x > -4 && y > -4 && x < w + 4 && y < h + 4) { ci = (B[i] * ch + ((y + 4) | 0)) * cw + ((x + 4) | 0); if (cell[ci] >> 4 > 5) continue; cell[ci] += 16; }      // likewise after six
        var h0 = Math.hypot(c0, c1) || 1e-9, t0 = -c1 / h0, t1 = c0 / h0, s0 = -c2 * t1, s1 = c2 * t0, s2 = h0, e = it.req * 0.99, qa, qb;      // east and north there
        if (ham) { qa = PJ.pve(c0 + e * t0, c1 + e * t1, c2); qb = PJ.pve(c0 + e * s0, c1 + e * s1, c2 + e * s2); if (Math.abs(qa[3] - q[3]) < 1.5 && Math.abs(qb[3] - q[3]) < 1.5) { b.rings.push(x, y, qa[0] - x, qa[1] - y, qb[0] - x, qb[1] - y); continue; } }
        else { e *= -R; b.rings.push(x, y, e * (t0 * E[0] + t1 * E[1]), e * (t0 * N[0] + t1 * N[1]), e * (s0 * E[0] + s1 * E[1] + s2 * E[2]), e * (s0 * N[0] + s1 * N[1] + s2 * N[2])); continue; }
      }
      var P2 = f & 4 ? (f & 1 ? hF : hL) : f & 2 ? (f & 1 ? selF : selL) : f & 1 ? (b.nf++, b.fillP) : (b.nl++, b.lineP);
      if (rl) {                                                                                // the rings of the real outline
        rl.V.forEach(function (W) {
          var n = W.length / 3, p = []; for (var k = 0; k < n; k++) { var a0 = W[3 * k], a1 = W[3 * k + 1], a2 = W[3 * k + 2]; if (ham) p.push(PJ.pve(a0, a1, a2)); else { if (!(a0 * V0[0] + a1 * V0[1] + a2 * V0[2] > 0)) return; p.push([cx - R * (a0 * E[0] + a1 * E[1] + a2 * E[2]), cy - R * (a0 * N[0] + a1 * N[1] + a2 * N[2])]); } }
          if (ham && !PJ.quadOk(p)) return; P2.moveTo(p[0][0], p[0][1]); for (k = 1; k < n; k++) P2.lineTo(p[k][0], p[k][1]); P2.closePath();
        });
        continue;
      }
                                                                         // the same outline again (repeated observations of a target) makes the line bolder, up to a point: at most SAME times
      if (it.ring) { k = (Math.round(x * 16) * 262144 + Math.round(y * 16)) * 64 + B[i] * 8 + f + it.ring / 2; } else k = -(it.key * 64 + B[i] * 8 + f + 0.75);
      var c = seen.get(k) || 0; if (c >= SAME) continue; seen.set(k, c + 1);
      var W = it.V, n = W.length / 3, ok = true; if (n > X.length) { X = new Float64Array(n); Y = new Float64Array(n); }
      if (ham) { var pts = []; for (k = 0; k < n; k++) { q = PJ.pve(W[3 * k], W[3 * k + 1], W[3 * k + 2]); pts.push(q); X[k] = q[0]; Y[k] = q[1]; } ok = PJ.quadOk(pts); }
      else for (k = 0; k < n; k++) {
        var a0 = W[3 * k], a1 = W[3 * k + 1], a2 = W[3 * k + 2]; if (!(a0 * V0[0] + a1 * V0[1] + a2 * V0[2] > 0)) { ok = false; break; }
        X[k] = cx - R * (a0 * E[0] + a1 * E[1] + a2 * E[2]); Y[k] = cy - R * (a0 * N[0] + a1 * N[1] + a2 * N[2]);
      }
      if (!ok) continue;
      P2.moveTo(X[0], Y[0]); for (k = 1; k < n; k++) P2.lineTo(X[k], Y[k]); P2.lineTo(X[0], Y[0]);
    }
    ctx.save(); ctx.lineWidth = 1;
    for (var ps = simple ? 0 : 1; ps < 2; ps++) for (i = 0; i < by.length; i++) {                // moving: first the few exact outlines of all missions, then all the rest in one go
      var o = by[i], mi = L.ms[i], col = MIS_COL[mi] || '#f2b84b', ga = sel && sel.ms[mi] ? 0.45 : 1; ctx.globalAlpha = ga;
      if (o.nf && !(simple && ps)) { ctx.fillStyle = rgba(col, 0.3); ctx.strokeStyle = rgba(col, 0.9); ctx.fill(o.fillP); ctx.stroke(o.fillP); }
      if (o.nl && !(simple && ps)) { ctx.setLineDash([3, 2]); ctx.strokeStyle = rgba(col, 0.75); ctx.stroke(o.lineP); ctx.setLineDash([]); }
      ctx.globalAlpha = 1; if (ps) this._misDots(g, ctx, o.dots, col, 0.9 * ga, 0.45 * ga, o.rings, ga, simple);
    }
    if (simple) this._misFlush(g, ctx);
    ctx.globalAlpha = 1; ctx.fillStyle = 'rgba(255,224,140,.55)'; ctx.strokeStyle = '#ffe08c'; ctx.lineWidth = 1.4; ctx.fill(selF); ctx.stroke(selF);
    ctx.setLineDash([3, 2]); ctx.stroke(selL); ctx.setLineDash([]);
    this._misDots(g, ctx, sdots, '#ffe08c', 1, 0.6);
    [1, 0].forEach(function (ob) {                                                           // dashed: still to be observed
      var p = path2d(); Object.keys(marks).forEach(function (k) { var a = marks[k]; if (a[2] === ob) { p.moveTo(a[0] + RING, a[1]); p.arc(a[0], a[1], RING, 0, 6.2832); } });
      ctx.setLineDash(ob ? [] : [3, 2.5]); ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 4; ctx.stroke(p); ctx.strokeStyle = '#ffe08c'; ctx.lineWidth = 1.8; ctx.stroke(p);
    });
    ctx.setLineDash([]);
    if (hs) { ctx.fillStyle = HL_FILL; ctx.strokeStyle = HL_LINE; ctx.fill(hF); ctx.stroke(hF); ctx.setLineDash([3, 2]); ctx.stroke(hL); ctx.setLineDash([]); for (i = 0; i < hdots.length; i += 3) { ctx.fillStyle = HL_LINE; ctx.fillRect(hdots[i] - 2, hdots[i + 1] - 2, 4, 4); } }
    ctx.restore();
    var self = this; Object.keys(g.mis).forEach(function (m) {                               // where the telescope points at the date: its icon
      if (!g.misOn[m]) return; var n = self._misNow(g, m); if (!n || n.ra == null) return;
      ctx.save(); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6; ctx.fillStyle = 'rgba(255,255,255,.25)';     // the footprints of the visit under way
      var box = null, fld = []; (n.s.its ? n.s.its.map(function (it) { return it.poly; }) : nominal(m, n.s)).forEach(function (pp) { var pts = []; for (var k = 0; k < pp.length; k += 2) { var a = proj(pp[k], pp[k + 1]); if (!a[2]) return; pts.push(a); }
        if (!PJ.quadOk(pts)) return; fld.push(pts); pts.forEach(function (a) { box = box ? [Math.min(box[0], a[0]), Math.min(box[1], a[1]), Math.max(box[2], a[0]), Math.max(box[3], a[1])] : [a[0], a[1], a[0], a[1]]; }); ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); pts.forEach(function (a) { ctx.lineTo(a[0], a[1]); }); ctx.lineTo(pts[0][0], pts[0][1]); ctx.fill(); ctx.stroke(); });
      ctx.restore();
      var q = proj(n.ra, n.dec); if (!q[2]) return;
      var ic = icon(m, function () { self._globeDraw(); }), iw = Math.max(18, Math.min(60, 0.25 * D2R * PJ.R));
      g.nowAt.push({ m: m, box: ic && besideField(ctx, ic, q, box, iw, iw, w, h), polys: fld });
    });
  };
  function inRing(q, ra, dec) {
    var k = Math.cos(dec * D2R), c = false; for (var i = 0, j = q.length - 2; i < q.length; j = i, i += 2) { var xi = ((q[i] - ra + 540) % 360 - 180) * k, yi = q[i + 1] - dec, xj = ((q[j] - ra + 540) % 360 - 180) * k, yj = q[j + 1] - dec; if ((yi > 0) !== (yj > 0) && 0 < (xj - xi) * -yi / (yj - yi) + xi) c = !c; }
    return c;
  }
  // footprints under the pointer -> tooltip text
  P._misAt = function (g, ra, dec, tol) {                                         // -> footprints there (observed first, newest first) or null; tol (radians): else the nearest one within it
    if (!g.mis) return null; var p = vec(ra, dec), hits = [], its = this._misShown(g).its, d = this._misDate(g), S = g.misSel, R = g.P.R, self = this;
    if (S && S.only) its.forEach(function (it) { if (it.rad * R < RING && it.c[0] * p[0] + it.c[1] * p[1] + it.c[2] * p[2] > Math.cos((RING + 1) / R) && self._misInSel(S, it)) hits.push(it); });      // inside a ring: what it marks
    if (!hits.length)
    for (var i = 0, real = this._misReal(g); i < its.length; i++) {
      var it = its[i], c = it.c, cd = c[0] * p[0] + c[1] * p[1] + c[2] * p[2], rl = real && real[it.m] && cd > Math.cos(REAL_MAX) ? realOf(it) : null; if (cd < (rl || it).cos - 1e-9) continue;
      if (rl) { if (rl.R.some(function (q) { return inRing(q, ra, dec); })) hits.push(it); continue; }
      var poly = it.poly, n = poly.length / 2, kc = Math.cos(dec * D2R), ins = false;
      for (var a = 0, b = n - 1; a < n; b = a++) {
        var xa = ((poly[2 * a] - ra + 540) % 360 - 180) * kc, ya = poly[2 * a + 1] - dec, xb = ((poly[2 * b] - ra + 540) % 360 - 180) * kc, yb = poly[2 * b + 1] - dec;
        if ((ya > 0) !== (yb > 0) && 0 < (xb - xa) * (0 - ya) / (yb - ya) + xa) ins = !ins;
      }
      if (ins) hits.push(it);
    }
    Object.keys(g.mis).forEach(function (m) {                                             // the visit under way, where the archive has no footprint of it yet
      var n = g.misOn[m] && self._misNow(g, m), s = n && n.s; if (!s || s.its || !s.nom || !s.nom.length) return;
      var v = vec(s.ra, s.dec), q = s.nom[0], k = Math.cos(dec * D2R), c = false;
      for (var i = 0, j = q.length - 2; i < q.length; j = i, i += 2) { var xi = ((q[i] - ra + 540) % 360 - 180) * k, yi = q[i + 1] - dec, xj = ((q[j] - ra + 540) % 360 - 180) * k, yj = q[j + 1] - dec; if ((yi > 0) !== (yj > 0) && 0 < (xj - xi) * -yi / (yj - yi) + xi) c = !c; }
      if (c || tol && v[0] * p[0] + v[1] * p[1] + v[2] * p[2] > Math.cos(tol)) hits.push({ m: m, t: s.t, dur: s.dur, prog: s.prog, obs: s.obs, inst: s.inst, tgt: s.tgt, sched: true, c: v });
    });
    if (!hits.length && tol) {
      var bc = Math.cos(tol), near = null; its.forEach(function (q) { var v = q.c[0] * p[0] + q.c[1] * p[1] + q.c[2] * p[2]; if (v > bc) { bc = v; near = q; } });
      if (near) hits = its.filter(function (q) { return q.c[0] * near.c[0] + q.c[1] * near.c[1] + q.c[2] * near.c[2] > 1 - 1e-11; });       // and those at the same place
    }
    if (!hits.length) return null;
    return hits.sort(function (a, b) { return (b.t <= d) - (a.t <= d) || (isNaN(a.t) - isNaN(b.t)) || b.t - a.t; });
  };
  function misWhen(it) { return isNaN(it.t) ? 'planned, not scheduled yet' : (it.t <= Date.now() ? (it.sched ? 'scheduled ' : 'observed ') : 'scheduled ') + new Date(it.t).toISOString().slice(0, 10); }
  P._misField = function (g, it) { return this._misFields(g).filter(function (f) { return f.mission === it.m && f.programs.indexOf(it.prog) >= 0; })[0]; };
  // footprints -> one entry per program (per observation where there is no number) for the popup, with the link of its newest observation
  P._misProgs = function (g, hits) {
    var self = this, by = {}, out = [], known = hits.some(function (it) { return it.m === 'hst' && it.prog; });
    hits.forEach(function (it) {
      if (it.m === 'hst' && !it.prog && known) return;                                         // Hubble mosaics of several visits: their programs are in the list
      var k = it.m + ':' + (it.prog || it.obs), x = by[k]; if (x) { x.n++; return; } by[k] = x = { it: it, n: 1 }; out.push(x);
    });
    return out.map(function (x) {
      var it = x.it, M = g.mis[it.m], L = (M && M.man.labels) || { prog: 'program', obs: 'obs' }, F = self._misField(g, it), nm = M ? M.man.name : it.m;
      return { name: nm + (it.prog ? ' ' + L.prog + ' ' + it.prog : L.obs && it.obs !== '' ? ' ' + L.obs + ' ' + it.obs : '') + (F ? ' (' + F.name + ')' : ''),
        txt: (it.prog && L.obs && it.obs !== '' ? L.obs + ' ' + it.obs + ' \u00b7 ' : '') + it.inst + (it.tgt ? ' \u00b7 ' + it.tgt : '') + ' \u00b7 ' + misWhen(it) + (x.n > 1 ? ' (newest of ' + x.n + ' here)' : '') +
          (it.m === 'hst' && !it.prog ? ' \u00b7 combined from several visits, no single program' : ''), link: misLink(it) };
    });
  };
  P._misHit = function (g, ra, dec) {
    var hits = this._misAt(g, ra, dec); if (!hits) return null;
    var it0 = hits[0], fl = this._misField(g, it0), when = misWhen(it0);
    var progs = {}; hits.forEach(function (x) { if (x.m === it0.m) progs[x.prog] = 1; });
    var MM = g.mis[it0.m], L = (MM && MM.man.labels) || { prog: 'program', obs: 'obs' };
    return (MM ? MM.man.name : it0.m) + (L.prog && it0.prog ? ' · ' + L.prog + ' ' + it0.prog : '') + (fl ? ' (' + fl.name + ')' : '') + (L.obs && it0.obs !== '' ? ' · ' + L.obs + ' ' + it0.obs : '') + ' · ' + it0.inst + (it0.tgt ? ' · ' + it0.tgt : '') + ' · ' + when +
      (it0.dur ? ' · ' + (it0.dur >= 3600 ? (it0.dur / 3600).toFixed(1) + ' h' : Math.round(it0.dur / 60) + ' min') : '') +
      (hits.length > 1 ? ' · ' + hits.length + ' footprints here' + (L.prog ? ' (' + Object.keys(progs).length + ' ' + L.prog + (Object.keys(progs).length > 1 ? 's' : '') + ')' : '') : '') + (MM && MM.man.note && !hits[0].real ? ' · ' + MM.man.note : '');
  };
  // ---------------------------------------------------------------------------------------------- stellar streams and Local Group dwarfs
  // data/nearby/ (eusurvey nearby): streams.json, the tracks of galstreams with their typical widths (bands; only a line where there is no width; nobody publishes
  // outlines), dwarfs.json, half-light ellipses from the Local Volume Database. Nothing is loaded before one of the two is ticked.
  var NB = [['streams', 'Streams', '#c9f26b', 'Stellar streams of the Milky Way (galstreams, Mateu 2023): the track, as a band of the typical width where one is known, else as a line. The widths are only indicative', 'Stream'],
    ['dwarfs', 'Local Group dwarfs', '#ffc9a3', 'Dwarf galaxies within the Local Group (Local Volume Database, Pace 2025): the ellipse that contains half of the light, or a small symbol where it would be too small to see. The galaxies reach further out', 'Dwarf']];
  var NB_HOST = [['mw', 'Milky Way'], ['lmc', 'Magellanic Clouds'], ['m_031', 'Andromeda (M31)'], ['m_033', 'Triangulum (M33)'], ['', 'Isolated']];
  function nbBase(self) { return self.opts.nearby || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'nearby/'; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function unit(a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function along(a, n, r) { var c = Math.cos(r), s = Math.sin(r); return [a[0] * c + n[0] * s, a[1] * c + n[1] * s, a[2] * c + n[2] * s]; }        // from a towards n (perpendicular to a) by r
  function bibLink(b) { return b ? ['Paper', /^10\./.test(b) ? 'https://doi.org/' + b : 'https://ui.adsabs.harvard.edu/abs/' + encodeURIComponent(b) + '/abstract'] : null; }
  P._nbUI = function (g) {
    var self = this; g.nb = {}; g.nbOn = {}; g.nbSel = {}; g.nbLab = {}; if (this.opts.nearby === false) return;
    NB.forEach(function (L) {
      var k = L[0], lb = el('label', 'eus-gp', g.tog), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.dataset.layer = k; cb.style.setProperty('--c', L[2]); el('span', '', lb, L[1]); lb.title = L[3]; g.nbLab[k] = lb;
      var w = el('label', 'eus-gsr1', g.sub), m = g.nbSel[k] = el('select', 'eus-gsel2', w); w.insertBefore(el('span', '', null, L[4]), m); w.style.display = 'none'; m.dataset.view = k; m.setAttribute('aria-label', L[1]); el('option', '', m, 'All').value = '';
      cb.addEventListener('change', function () { g.nbOn[k] = cb.checked; w.style.display = cb.checked ? '' : 'none'; if (cb.checked) self._nbLoad(g, k); self._globeDraw(); });
      m.addEventListener('change', function () {                                          // one of them: the globe turns to it, and it stands out
        if (g.selObj && (g.selObj.dw || g.selObj.nb && g.selObj.nb.length)) self._selDrop(g);                // the popup of another one
        var x = m.value !== '' && g.nb[k] && g.nb[k].rows[+m.value]; if (x && !g.lock) { g.searched = true; self._globeGoTo(g, true, { ra: x.ra, dec: x.dec, fov: k === 'streams' ? Math.max(8, Math.min(170, 2.6 * x.rad * R2D)) : Math.max(0.5, Math.min(60, (x.a || 1) / 60 * 8)) }); }
        self._globeDraw();
      });
      self._liveMenu(g, m, function () { var v = m.value; return function () { m.value = v; }; }, k === 'streams' ? function (v) { var x = v !== '' && g.nb[k] ? g.nb[k].rows[+v] : null; if (x !== (g.nbHov || null)) { g.nbHov = x; self._globeDraw(); } } : null);
    });
  };
  P._nbLoad = function (g, k) {
    var self = this; if (g.nb[k]) return; var N = g.nb[k] = { ok: false, rows: [] };
    dfetch(this, nbBase(this) + k + '.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      N.rows = j[k]; N.rows.forEach(k === 'streams' ? nbStream : nbDwarf); N.ok = true; g.nbLab[k].title += ' · data as of ' + j.updated.replace('T', ' ');
      var S = g.nbSel[k], opt = function (p, x) { el('option', '', p, x.name).value = String(N.rows.indexOf(x)); };
      if (k === 'streams') N.rows.forEach(function (x) { opt(S, x); });
      else NB_HOST.forEach(function (H) { var og = el('optgroup', '', S); og.label = H[1]; N.rows.filter(function (x) { return x.host === H[0]; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'en', { numeric: true }); }).forEach(function (x) { opt(og, x); }); });
      self._globeDraw();
    }).catch(function (e) { delete g.nb[k]; g.hint.textContent = 'Not available: ' + k + ' (' + e.message + ')'; });
  };
  function nbStream(x) {                                                                    // unit vectors of the track (v) and of the edges of the band (L, R); centre and radius of it all
    var n = x.p.length / 2, v = [], i, c = [0, 0, 0], h = (x.w || 0) / 2 * D2R; for (i = 0; i < n; i++) v.push(vec(x.p[2 * i], x.p[2 * i + 1]));
    x.v = v; if (h) { x.L = []; x.R = []; v.forEach(function (a, k) { var b = v[Math.max(0, k - 1)], d = v[Math.min(n - 1, k + 1)], m = unit(cross(a, [d[0] - b[0], d[1] - b[1], d[2] - b[2]])); x.L.push(along(a, m, h)); x.R.push(along(a, m, -h)); }); }
    v.forEach(function (a) { c[0] += a[0]; c[1] += a[1]; c[2] += a[2]; }); var mid = v[n >> 1]; if (x.len > 170) c = mid; x.c = c = unit(c); x.rad = h;                    // a stream around the sky: its middle
    v.forEach(function (a) { x.rad = Math.max(x.rad, h + Math.acos(Math.max(-1, Math.min(1, a[0] * c[0] + a[1] * c[1] + a[2] * c[2])))); });
    var q = lonlat(c); x.ra = (q[0] + 360) % 360; x.dec = q[1]; x.mid = mid; delete x.p;
  }
  function nbDwarf(x) {                                                                     // the half-light ellipse on the sky; x.o: as the other symbols (name, position, magnitude), for the tooltip, the popup and the copied position
    x.c = vec(x.ra, x.dec); x.o = [x.name, x.ra, x.dec, x.V]; x.o.dw = x; if (!x.a) return;
    var e = unit([-x.c[1], x.c[0], 0]), n = cross(x.c, e), pa = (x.pa || 0) * D2R, a = x.a / 60 * D2R, b = a * (1 - (x.e || 0)), k, t; x.ax = [e, n, pa, a, b]; x.el = [];
    for (k = 0; k < 48; k++) {
      t = k * Math.PI / 24; var u = a * Math.cos(t), w = b * Math.sin(t), X = u * Math.sin(pa) + w * Math.cos(pa), Y = u * Math.cos(pa) - w * Math.sin(pa), r = Math.hypot(X, Y);      // position angle from north to east
      x.el.push(along(x.c, [(X * e[0] + Y * n[0]) / r, (X * e[1] + Y * n[1]) / r, (X * e[2] + Y * n[2]) / r], r));
    }
  }
  P._nbShown = function (g, k) {                                                             // a stream chosen in the menu: only that one (and the one under the pointer in the open menu)
    var R = g.nb && g.nb[k] && g.nb[k].ok && g.nbOn[k] ? g.nb[k].rows : [], v = k === 'streams' && g.nbSel[k] ? g.nbSel[k].value : '';
    return v === '' || !R[+v] ? R : [R[+v]].concat(g.nbHov && g.nbHov !== R[+v] ? [g.nbHov] : []);
  };
  P._nbDraw = function (g, ctx, w, h, fov) {
    var S = this._nbShown(g, 'streams'), D = this._nbShown(g, 'dwarfs'); if (!S.length && !D.length) return;
    var PJ = g.P, R = PJ.R, cv = PJ.cull.v, crad = PJ.cull.cos < -1 ? 9 : Math.acos(Math.max(-1, PJ.cull.cos)), boxes = [], names = [];
    function near(x, rad) { return crad + rad >= Math.PI || x.c[0] * cv[0] + x.c[1] * cv[1] + x.c[2] * cv[2] >= Math.cos(crad + rad); }
    function pj(a) { return PJ.pve(a[0], a[1], a[2]); }
    function line(q) { for (var i = 0; i < q.length; i++) if (q[i][2] && i && q[i - 1][2] && !PJ.jump(q[i - 1], q[i])) ctx.lineTo(q[i][0], q[i][1]); else if (q[i][2]) ctx.moveTo(q[i][0], q[i][1]); }
    function name(txt, x, y, on) {                                                           // where there is room
      var l = ctx.measureText(txt).width, b = [x, y - 8, x + l, y + 4]; if (x > w || y > h || b[2] < 0 || y < 0) return;
      if (!on && boxes.some(function (o) { return b[0] < o[2] + 3 && b[2] > o[0] - 3 && b[1] < o[3] && b[3] > o[1]; })) return; boxes.push(b); if (name.halo) { ctx.strokeStyle = HALO; ctx.lineWidth = 2.5; ctx.strokeText(txt, x, y); } ctx.fillText(txt, x, y);
    }
    ctx.save(); ctx.lineJoin = 'round'; ctx.setLineDash([]); ctx.font = '10px sans-serif'; ctx.textAlign = 'left';
    var ss = g.nbSel.streams && g.nbSel.streams.value, sel = ss !== '' && g.nb.streams && g.nb.streams.rows[+ss], sc = NB[0][2], hit = (g.selObj && g.selObj.nb || []).map(function (h) { return h.s; });      // clicked, chosen or under the pointer in the menu: all of it in the blue of the other highlights, on top
    function hl(x) { return x === sel || x === g.nbHov || hit.indexOf(x) >= 0; }
    var list = S.filter(function (x) { return !hl(x); }).concat(S.filter(hl));
    list.forEach(function (x) {
      if (!near(x, x.rad)) return; var on = hl(x), q = x.v.map(pj), dim = sel && !on ? 0.45 : 1, i;
      if (x.L && x.w * D2R * R > 2) {                                                        // the band: pieces that are in front of the horizon and don't cross the seam of the all-sky map
        var l = x.L.map(pj), r = x.R.map(pj), from = -1, n = q.length; ctx.beginPath();
        for (i = 0; i <= n; i++) {
          var ok = i < n && l[i][2] && r[i][2] && !PJ.jump(l[i], r[i]), cut = ok && from >= 0 && (PJ.jump(l[i - 1], l[i]) || PJ.jump(r[i - 1], r[i]));
          if (from >= 0 && (!ok || cut)) { if (i - from > 1) { for (var k = from; k < i; k++) if (k === from) ctx.moveTo(l[k][0], l[k][1]); else ctx.lineTo(l[k][0], l[k][1]); for (k = i - 1; k >= from; k--) ctx.lineTo(r[k][0], r[k][1]); ctx.closePath(); } from = -1; }
          if (ok && from < 0) from = i;
        }
        ctx.fillStyle = on ? HL_FILL : rgba(sc, 0.15 * dim); ctx.fill();
      }
      ctx.beginPath(); line(q); ctx.strokeStyle = on ? HL_LINE : rgba(sc, dim); ctx.lineWidth = on ? 2 : 1; ctx.stroke();
      if (on || fov < 70) { var m = null, bd = 1e9; q.forEach(function (a) { var d = Math.hypot(a[0] - w / 2, a[1] - h / 2); if (a[2] && a[0] > 10 && a[0] < w - 40 && a[1] > 10 && a[1] < h - 10 && d < bd) { bd = d; m = a; } }); if (m) names.push([x.name, m[0] + 5, m[1] - 5, on, on ? HL_LINE : sc]); }
    });
    var ds = g.nbSel.dwarfs && g.nbSel.dwarfs.value, dsel = ds !== '' && D[+ds], ov = onDepth(g), dc = ov ? bright(NB[1][2]) : NB[1][2];
    D.forEach(function (x) {
      if (!near(x, (x.a || 0) / 60 * D2R)) return; var q = pj(x.c), px = x.ax ? x.ax[3] * R : 0, on = x === dsel; if (!q[2] && px < 4) return;
      function edge() { if (ov) { ctx.strokeStyle = HALO; ctx.lineWidth = on ? 4 : 3.5; ctx.stroke(); ctx.strokeStyle = dc; ctx.lineWidth = on ? 2 : 1.5; } ctx.stroke(); }
      ctx.strokeStyle = dc; ctx.lineWidth = on ? 2 : 1.2; ctx.setLineDash(x.gal ? [] : [3, 2]); ctx.beginPath();
      if (px >= 4) { var e = x.el.map(pj); line(e.concat([e[0]])); ctx.fillStyle = rgba(dc, on ? 0.3 : 0.14); if (e.every(function (a) { return a[2] && !PJ.jump(e[0], a); })) ctx.fill(); edge(); }
      else { ctx.ellipse(q[0], q[1], on ? 6 : 4, on ? 3.6 : 2.4, -0.7, 0, 6.2832); edge(); }
      if (!q[2] || q[0] < -8 || q[0] > w + 8 || q[1] < -8 || q[1] > h + 8) return;
      ctx.setLineDash([]); ctx.beginPath(); ctx.arc(q[0], q[1], 1, 0, 6.2832); ctx.fillStyle = dc; ctx.fill(); (g.objs = g.objs || []).push([q[0], q[1], 1, x.o, 'dw']);
      if (on || fov < 70) names.push([x.name, q[0] + 7, q[1] + 3, on, dc]);
    });
    ctx.setLineDash([]); names.sort(function (a, b) { return (b[3] ? 1 : 0) - (a[3] ? 1 : 0); }).forEach(function (n) { ctx.fillStyle = n[4]; name.halo = ov && n[4] === dc; name(n[0], n[1], n[2], n[3]); });
    ctx.restore();
  };
  // streams and dwarfs at a position: inside the band (at least 4 px around the track), inside the ellipse; the narrowest first
  P._nbAt = function (g, ra, dec) {
    var out = [], p = vec(ra, dec), px = 4 / g.P.R;
    this._nbShown(g, 'streams').forEach(function (x) {
      var tol = Math.max(px, (x.w || 0) / 2 * D2R), v = x.v; if (p[0] * x.c[0] + p[1] * x.c[1] + p[2] * x.c[2] < Math.cos(Math.min(Math.PI, x.rad + tol))) return;
      for (var i = 1; i < v.length; i++) {
        var a = v[i - 1], b = v[i], d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e = [p[0] - a[0], p[1] - a[1], p[2] - a[2]], l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], t = (e[0] * d[0] + e[1] * d[1] + e[2] * d[2]) / l2, o = t < 0 ? -t : t > 1 ? t - 1 : 0;
        if (o * Math.sqrt(l2) > px && (i === 1 && t < 0 || i === v.length - 1 && t > 1)) continue; t = Math.max(0, Math.min(1, t));                                           // not beyond the ends
        if (Math.hypot(e[0] - t * d[0], e[1] - t * d[1], e[2] - t * d[2]) <= tol) { out.push({ s: x, size: tol }); return; }
      }
    });
    this._nbShown(g, 'dwarfs').forEach(function (x) {
      var A = x.ax; if (!A || p[0] * x.c[0] + p[1] * x.c[1] + p[2] * x.c[2] < Math.cos(A[3] * 1.1)) return;
      var X = p[0] * A[0][0] + p[1] * A[0][1] + p[2] * A[0][2], Y = p[0] * A[1][0] + p[1] * A[1][1] + p[2] * A[1][2], u = X * Math.sin(A[2]) + Y * Math.cos(A[2]), w = X * Math.cos(A[2]) - Y * Math.sin(A[2]);
      if (u * u / (A[3] * A[3]) + w * w / (A[4] * A[4]) <= 1) out.push({ d: x, size: A[3] });
    });
    return out.sort(function (a, b) { return a.size - b.size; });
  };
  function nbDist(d) { return d >= 1000 ? (d / 1000).toFixed(2) + ' Mpc' : (+d.toFixed(d < 100 ? 1 : 0)) + ' kpc'; }
  function nbText(h) {
    var x = h.s; if (!x) return dwText(h.d);
    return x.len + '° long · ' + (x.w ? 'width about ' + x.w + '°' : 'no width known') + (x.d ? ' · ' + (x.d[0] === x.d[1] ? 'about ' + nbDist(x.d[0]) : nbDist(x.d[0]) + ' to ' + nbDist(x.d[1])) : ' · no distance in the library') + (x.gc ? ' · great circle by construction' : '') + ' · ' + x.ref;
  }
  function dwText(x) {
    return (x.d ? nbDist(x.d) : 'no distance') + (x.MV != null ? ' · M_V ' + x.MV.toFixed(1) : '') + (x.a ? ' · half-light radius ' + (x.a >= 60 ? (x.a / 60).toFixed(1) + '°' : +x.a.toFixed(x.a < 10 ? 2 : 1) + '′') : '') + (x.gal ? '' : ' · not confirmed as a galaxy');
  }
  P._nbHit = function (g, ra, dec, short) {                                                  // for the tooltip; short: what stands behind something else
    var H = this._nbAt(g, ra, dec); if (!H.length) return null;
    if (short) return H.slice(0, 3).map(function (h) { return h.s ? h.s.name + ' stream' : h.d.name + ' dwarf'; }).join(', ') + (H.length > 3 ? ', …' : '');
    var h = H[0]; return (h.s ? h.s.name + ' · stellar stream' : h.d.name + ' · dwarf galaxy') + ' · ' + nbText(h) + (H.length > 1 ? ' · also here: ' + H.slice(1, 4).map(function (o) { return o.s ? o.s.name : o.d.name; }).join(', ') + (H.length > 4 ? ', …' : '') : '');
  };
  // ---------------------------------------------------------------------------------------------- transients: GRBs and GW events
  // data/transients/ (eusurvey missions update --only transients, weekly): grb.json (positions to 10"), gw.json (50 / 90 % regions of the
  // LVK sky maps), euclid_grb.json (GRBs inside a Euclid pointing of the survey plan, within a year). On load, the matches within the
  // window (default 30 days) after a burst that Euclid has observed by now come up in a note; "don't show again" remembers those GRBs.
  var GRB_COL = '#ffd34d', GW_COL = '#ff6bd6', GW_DREF = 0.01;                                // GW maps of all events: full colour from 1 % of the probability per square degree
  // GRB detectors: key, name, colour, file in transients/ (another detector: one more entry and its grb_<key>.json). Swift is grb.json (the Euclid matches,
  // the lists); the others are drawn only
  // grb_web.json: the bursts of GRBweb (P. Coppin, IceCube) that the other files do not have, one detector each by the source of the position
  var GRB_DETS = [['swift', 'Swift', GRB_COL, 'grb.json'], ['gbm', 'Fermi GBM', '#ff8f3d', 'grb_gbm.json'], ['lat', 'Fermi LAT', '#7fe07a', 'grb_lat.json'],
    ['svom', 'SVOM (ECLAIRs)', '#5fd4ff', 'grb_web.json'], ['ep', 'Einstein Probe (WXT)', '#c79bff', 'grb_web.json'],
    ['ipn', 'IPN / Greiner list', '#e0c090', 'grb_web.json'], ['other', 'Others (GCN)', '#b0d84a', 'grb_web.json'], ['hist', 'BATSE, BeppoSAX', '#9ab8ff', 'grb_web.json']];
  var WEB_MAX = 3600, WEBD = { svom: 1, ep: 1, ipn: 1, other: 1, hist: 1 };                // GRBweb bursts: an error circle up to 1 degree (arcsec)
  function GBM_FILL(a) { return 'rgba(255,230,120,' + a + ')'; }
  var DET = {}; GRB_DETS.forEach(function (d) { DET[d[0]] = { k: d[0], name: d[1], col: d[2], file: d[3] }; });
  function secTxt(a) { return a < 59.5 ? (+a.toPrecision(2)) + '"' : a < 3570 ? (+(a / 60).toPrecision(2)) + "'" : (+(a / 3600).toPrecision(2)) + '\u00b0'; }
  function pct(v, q) { var i = Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1)))); return v[i]; }
  function spanTxt(v) { v = v.filter(function (x) { return x > 0; }).sort(function (a, b) { return a - b; }); return v.length ? secTxt(pct(v, 0.1)) + '\u2013' + secTxt(pct(v, 0.9)) : ''; }
  function trBase(self) { return self.opts.transients || (self.opts.skymap || SKYMAP_URL).replace(/[^\/]*$/, '') + 'transients/'; }
  function lsGet(k, d) { try { var v = root.localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { root.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function utcMin(ms) { return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; }
  var GW_FOV = 70;                                                                         // degrees: the view of a GW event is at least this wide
  P._trUI = function (g) {
    var self = this; if (this.opts.transients === false) return;
    var row = g.tog;                                                                       // two more sources
    g.trOn = { grb: false, gw: false }; g.tr = null; g.trLab = {};
    [['grb', 'GRB', GRB_COL, 'Gamma-ray bursts of the Swift table with a position (UVOT, XRT, BAT), up to the date; the largest error is chosen below'],
     ['gw', 'GW', GW_COL, 'Gravitational-wave events (LIGO / Virgo / KAGRA, significant). Thin line: the source is inside with 90 % probability; thick line: with 50 %, the most likely part']].forEach(function (L) {
      var lb = el('label', 'eus-gp', row), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.dataset.layer = 'tr-' + L[0]; cb.style.setProperty('--c', L[2]);
      el('span', '', lb, L[1]); lb.title = L[3]; g.trLab[L[0]] = lb; g.trCb = g.trCb || {}; g.trCb[L[0]] = cb;
      cb.addEventListener('change', function () { g.trOn[L[0]] = cb.checked; if (cb.checked) self._trLoad(g).then(function () { if (L[0] === 'gw' && g.trOn.gw) self._gwLatest(g); self._globeDraw(); }); g.gwRow.style.display = g.gwTerrRow.style.display = g.trOn.gw ? '' : 'none'; wl.style.display = g.trOn.grb ? '' : 'none'; el2.style.display = g.trOn.grb ? '' : 'none'; g.trDetBox.style.display = g.trOn.grb ? '' : 'none'; if (cb.checked && L[0] === 'grb') { Object.keys(g.trDetOn).forEach(function (k) { if (g.trDetOn[k]) self._trDetLoad(g, k); }); self._trLoad(g).then(function () { self._trNote(g, true); }); }
        if (!cb.checked && L[0] === 'grb') g.trNote.style.display = 'none'; self._globeDraw(); });
    });
    var wl = el('label', 'eus-gsr1 eus-trw', g.sub); wl.style.display = 'none'; el('span', '', wl, 'Euclid × GRB within'); g.trWin = el('input', 'eus-gfi eus-trwin', wl); g.trWin.type = 'number'; g.trWin.min = 1; g.trWin.max = 365;
    g.trWin.value = lsGet('eusurvey.grbwin', 30); el('span', '', wl, 'd'); g.trCnt = el('a', 'eus-trcnt', wl, ''); g.trCnt.href = '#'; g.trCnt.title = 'GRBs that Euclid observed within the window: show them';
    g.trCnt.addEventListener('click', function (e) { e.preventDefault(); self._trNote(g, true); }); wl.title = 'Note GRBs that Euclid observed during the burst or within this many days after it';
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { g.trWin.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    g.trWin.addEventListener('change', function () { var v = Math.max(1, Math.min(365, +g.trWin.value || 30)); g.trWin.value = v; lsSet('eusurvey.grbwin', v); self._trNote(g, true); });
    var el2 = el('label', 'eus-gsr1 eus-trw', g.sub); el2.style.display = 'none'; el('span', '', el2, 'GRB position error to'); el2.title = 'Largest error radius (90 % confidence) of the GRBs shown: UVOT positions are known to about 1", XRT to 20", BAT to a few arcminutes. A circle shows the error where it is larger than the symbol';
    g.trErr = el('select', 'eus-gsel2', el2); [['1.1', '1.1" (UVOT)'], ['20', '20" (XRT)'], ['480', "8' (BAT)"], ['Infinity', 'no limit']].forEach(function (o) { el('option', '', g.trErr, o[1]).value = o[0]; });
    g.trErr.value = String(lsGet('eusurvey.grberr', '20')).replace(/^300$/, '480'); if (!g.trErr.value) g.trErr.value = '20';
    el2.firstChild.textContent = 'Swift position error to';
    var db = g.trDetBox = el('div', 'eus-gsr1 eus-trdet', g.sub); db.style.display = 'none'; el('span', 'eus-trdh', db, 'GRB detectors'); g.trDetOn = lsGet('eusurvey.grbdet', { swift: true }); g.trDetT = {}; g.trX = {};
    GRB_DETS.forEach(function (d) {
      var k = d[0], lb = el('label', 'eus-trdl', db), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.style.setProperty('--c', d[2]); el('span', '', lb, d[1]); g.trDetT[k] = el('small', '', lb, '');
      (g.trDetCb = g.trDetCb || {})[k] = cb; cb.checked = !!g.trDetOn[k]; lb.title = d[1] + ' \u00b7 typical error radius of the bursts in the data (10 to 90 % of them)' +
        (WEBD[k] ? '. From GRBweb (P. Coppin, IceCube; user-web.icecube.wisc.edu/~grbweb_public), the bursts not in the Swift, GBM and LAT tables; circles up to 1\u00b0' : '');
      cb.addEventListener('change', function () { g.trDetOn[k] = cb.checked; lsSet('eusurvey.grbdet', g.trDetOn); if (cb.checked) self._trDetLoad(g, k); self._globeDraw(); });
    });
    g.trErr.addEventListener('change', function () { lsSet('eusurvey.grberr', g.trErr.value); self._trErrSet(g); self._trNote(g, true); if (g.twRes && g.twRes.cls === 'grb') self._globeTilesList(g, 'grb'); self._globeDraw(); });
    var gr = g.gwRow = el('label', 'eus-gsr1', g.sub); gr.style.display = 'none';
    el('span', 'eus-gwl', gr, 'GW'); g.gwYear = el('select', 'eus-gsel2 eus-gwy', gr); g.gwYear.dataset.view = 'gw-year'; g.gwYear.setAttribute('aria-label', 'Gravitational-wave events of'); g.gwYear.title = 'Last 12 months and all years: up to the date. One year: all its events';
    g.gwSel = el('select', 'eus-gsel2', gr); g.gwSel.dataset.view = 'gw-event'; g.gwSel.setAttribute('aria-label', 'Gravitational-wave event'); g.gwSel.title = 'One event: its sky map, centred';
    [['year', 'Last 12 months'], ['all', 'All years']].forEach(function (o) { var e = el('option', '', g.gwYear, o[1]); e.value = o[0]; });
    g.gwYear.addEventListener('change', function () { g.gwSel.value = ''; self._gwFill(g); self._globeDraw(); });
    g.gwSel.addEventListener('change', function () {
      var v = g.gwSel.value, E = g.tr && g.tr.gw.filter(function (e) { return e.id === v; })[0];
      if (E && E.c90 && E.c90.length && !g.lock) self._gwGoTo(g, E);
      self._globeDraw();
    });
    var tr = g.gwTerrRow = el('label', 'eus-gsr1 eus-trw', g.sub); tr.style.display = 'none'; el('span', '', tr, 'GW: hide if noise >');
    tr.title = 'Hide the events that the alert classified as most likely terrestrial noise: above this probability (%). 100: show all. ' +
      'Events confirmed in the GWTC catalogue are always shown (its analysis supersedes the alert\'s quick classification); events without a classification are hidden unless the limit is 100';
    g.gwTerr = el('input', 'eus-gfi eus-trwin', tr); g.gwTerr.type = 'number'; g.gwTerr.min = 0; g.gwTerr.max = 100; g.gwTerr.step = 1; g.gwTerr.value = lsGet('eusurvey.gwterr', 50); el('span', '', tr, '%');
    g.gwTerrN = el('small', 'eus-gwn', tr, '');
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { g.gwTerr.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    g.gwTerr.addEventListener('change', function () {
      var v = Math.max(0, Math.min(100, Math.round(+g.gwTerr.value))); if (!isFinite(v)) v = 50; g.gwTerr.value = v; lsSet('eusurvey.gwterr', v);
      self._gwTerrSet(g); g.gwKey = null; self._gwFill(g); self._globeDraw();
    });
    function keepGw() { var y = g.gwYear.value, v = g.gwSel.value; return function () { g.gwYear.value = y; g.gwSel.value = ''; self._gwFill(g); g.gwSel.value = v; }; }
    this._liveMenu(g, g.gwYear, keepGw); this._liveMenu(g, g.gwSel, keepGw);
    g.trNote = el('div', 'eus-trnote', g.body); g.trNote.style.display = 'none';
    setTimeout(function () { self._trNote(g, false); }, 1500);                            // the count only (in the background, after the globe is up): no note on load
  };
  P._trLoad = function (g) {
    var self = this; if (g.trP) return g.trP;
    var base = trBase(this);
    function get(u) { return dfetch(self, base + u).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + u); return r.json(); }); }
    g.trP = Promise.all([get('grb.json'), get('gw.json')]).then(function (a) {
      var G = a[0], W = a[1], C = G.cols, ix = {}; C.forEach(function (c, i) { ix[c] = i; });
      var grb = G.rows.map(function (r) { return { det: 'swift', name: r[ix.name], t: mjdMs(r[ix.t]), ra: r[ix.ra], dec: r[ix.dec], err: r[ix.err], rad: r[ix.err], src: r[ix.src], z: r[ix.z], sid: r[ix.sid], c: vec(r[ix.ra], r[ix.dec]) }; });
      var gw = W.events.map(function (e) { e.tm = mjdMs(e.t); ['c90', 'c50'].forEach(function (k) { if (e[k]) e[k] = e[k].map(ringFine); }); return e; });
      g.tr = { grbAll: grb, grb: grb, gwAll: gw, gw: gw, updG: G.updated, updW: W.updated, cosmo: W.cosmology, byName: {} };
      grb.forEach(function (x) { g.tr.byName[x.name] = x; }); self._trErrSet(g);
      var by = {}; grb.forEach(function (x) { (by[x.src] = by[x.src] || []).push(x.err); });                    // typical errors (10 to 90 %), from the data
      self._trDetTxt(g, 'swift', ['BAT', 'XRT', 'UVOT'].filter(function (k) { return by[k]; }).map(function (k) { return k + ' ' + spanTxt(by[k]); }).join(', ') + ' (90 %)');
      gw.forEach(function (e) { e.yr = new Date(e.tm).toISOString().slice(0, 4); });
      self._gwTerrSet(g); self._gwFill(g);
      [['grb', G.updated], ['gw', W.updated]].forEach(function (L) {
        var lb = g.trLab[L[0]], age = (Date.now() - Date.parse(L[1].replace('Z', ':00Z'))) / 86400000;
        lb.title = lb.title.replace(/ · data as of.*$/, '') + ' · data as of ' + L[1].replace('T', ' ') + (age > 14 ? ' (not updated for ' + Math.floor(age) + ' days)' : ''); lb.classList.toggle('eus-stale', age > 14);
      });
    }).catch(function (e) { g.trP = null; g.hint.textContent = 'Transients not available: ' + e.message; });
    return g.trP;
  };
  P._gwLatest = function (g) {                                                              // GW switched on: the latest event with a sky map (at the date shown)
    var S = this._trSpan(g), E = g.tr ? g.tr.gw.filter(function (e) { return e.c90 && e.c90.length && inSpan(S, e.tm); }) : [], e = E.slice(-1)[0]; if (!e) return;   // within the slider's range
    this._gwYears(g); g.gwYear.value = e.yr; g.gwSel.value = ''; this._gwFill(g); g.gwSel.value = e.id; if (!g.lock) this._gwGoTo(g, e);
  };
  // the whole 90 % region in view, at least 70 degrees wide. One that reaches around the sky (75 degrees or more from its middle) does not fit on one side of the globe:
  // the whole globe then, with its most likely part in the middle (the rings are sorted: the largest piece first)
  P._gwGoTo = function (g, e) {
    var c = this._trCentre(e.c90), wide = c[2] > 75, w = g.cv.clientWidth, h = g.cv.clientHeight, fit = this._globeFitR(g), lev = wide && g.mode === 'hammer'; g.searched = true;
    if (wide) c = this._trCentre(e.c50 && e.c50.length ? [e.c50[0]] : e.c90);
    var Rx = g.mode === 'hammer' ? w / (8 * Math.sin(GW_FOV / 8 * D2R)) : Math.min(g.mode === 'twin' ? w / 2 : w, h) / 2 / Math.sin(GW_FOV / 2 * D2R), cf = toFrame(g.frame || 'eq', c[0], c[1]);
    this._globeGoTo(g, true, { ra: c[0], dec: c[1], fov: 180, level: lev, R: wide ? fit : this._ringsR(g, e.c90, cf, fit, Math.max(fit, Rx)) });
  };
  // the events of the chosen year (or of the last 12 months, or all) in the second menu, newest first; the chosen event stays in it
  P._gwFill = function (g) {
    if (!g.tr) return; this._gwYears(g); var s = g.gwSel, v = s.value, self = this, S = this._trSpan(g);
    if (v && !g.ro && !g.tr.gw.some(function (e) { return e.id === v && inSpan(S, e.tm); })) { v = s.value = ''; g.gwKey = null; }   // the chosen event is outside the range now: all events
    var L = this._gwSet(g), one = v && L.every(function (e) { return e.id !== v; }) ? g.tr.gw.filter(function (e) { return e.id === v; }) : [], all = L.concat(one);
    var k = g.gwYear.value + '|' + all.length + '|' + (all.length ? all[0].id + all[all.length - 1].id : ''); if (k === g.gwKey) return; g.gwKey = k; s.textContent = '';
    el('option', '', s, L.length ? (L.length > 1 ? 'All ' + L.length + ' events' : 'The only event') : 'No events').value = '';
    all.sort(function (a, b) { return b.tm - a.tm; }).forEach(function (e) { var o = el('option', '', s, e.id + ' \u00b7 ' + new Date(e.tm).toISOString().slice(0, 10) + (e.cls ? ' \u00b7 ' + self._gwClass(e) : '')); o.value = e.id; }); s.value = v || '';
  };
  // the years in the first menu: those with events from the slider's From to the date, with their number there; the chosen year outside: all years
  P._gwYears = function (g) {
    var S = this._trSpan(g), yr = {}, sel = g.gwYear, k; g.tr.gw.forEach(function (e) { if (inSpan(S, e.tm)) yr[e.yr] = (yr[e.yr] || 0) + 1; });
    k = JSON.stringify(yr); if (k === g.gwYrKey) return; g.gwYrKey = k; var v = sel.value;
    Array.prototype.slice.call(sel.options).forEach(function (o) { if (o.value !== 'year' && o.value !== 'all') sel.removeChild(o); });
    Object.keys(yr).sort().reverse().forEach(function (y) { el('option', '', sel, y + ' (' + yr[y] + ')').value = y; });
    sel.value = v; if (sel.value !== v) { sel.value = 'all'; g.gwSel.value = ''; g.gwKey = null; }
  };
  P._gwSet = function (g) {
    var d = this._misDate(g), y = g.gwYear.value, F = this._trFade(g), S = this._trSpan(g);                // all within the slider's range (From to the date)
    if (F && (y === 'year' || y === 'all')) return g.tr.gw.filter(function (e) { return inSpan(S, e.tm) && e.tm > d - F.all; });
    return g.tr.gw.filter(function (e) { return inSpan(S, e.tm) && (y === 'year' ? e.tm > d - 365.25 * 86400000 : y === 'all' || e.yr === y); });
  };
  P._gwClass = function (e) {
    var best = null; Object.keys(e.cls || {}).forEach(function (k) { if (!best || e.cls[k] > e.cls[best]) best = k; });
    return best ? best + ' ' + Math.round(e.cls[best] * 100) + ' %' : '';
  };
  P._trCentre = function (rings) {
    var x = 0, y = 0, z = 0, pts = [];                                                     // centre of the smallest circle around the rings, and its radius (degrees)
    rings.forEach(function (r) { for (var k = 0; k < r.length; k += 2) { var v = vec(r[k], r[k + 1]); x += v[0]; y += v[1]; z += v[2]; pts.push(v); } });
    var c = unit([x, y, z]), rad = 0, best = null;
    for (var i = 1; i < 300; i++) {                                                          // steps towards the farthest point, ever smaller
      var far = null, lo = 2; pts.forEach(function (v) { var d = v[0] * c[0] + v[1] * c[1] + v[2] * c[2]; if (d < lo) { lo = d; far = v; } });
      rad = Math.acos(Math.max(-1, Math.min(1, lo))); if (!best || rad < best[1]) best = [c, rad];
      c = unit([c[0] + (far[0] - c[0]) / (i + 1), c[1] + (far[1] - c[1]) / (i + 1), c[2] + (far[2] - c[2]) / (i + 1)]);
    }
    c = best[0]; rad = best[1];
    return [(Math.atan2(c[1], c[0]) * R2D + 360) % 360, Math.asin(c[2]) * R2D, rad * R2D];
  };
  // flash and fade, in time of the movie: full brightness for trHold frames, then fading over trFade seconds; in sky time (ms) at the speed of the movie
  // (offline: its speed and frame rate; on the screen: the speed chosen, 30 frames per second) -> { hold, fade, all } or null (the date is now, or fade 0)
  P._trFade = function (g) {
    if (!isMovie(g) || !g.trFade || !(+g.trFade.value > 0)) return null;                  // flash and fade: in the movie only; on the screen an event stays
    var O = g.ro, sp = (O && O.speed != null ? O.speed : +g.rsdSpd.value) * 864e5, fps = O && O.fps || 30, ho = Math.max(0, +g.trHold.value || 0) / fps * sp, fa = +g.trFade.value * sp;
    return { hold: ho, fade: fa, all: ho + fa };
  };
  // the time range of the transients shown (ms): the slider's From to the date (no later than the slider's end); in a movie its own From 00:00 to Until 23:59:59
  P._trSpan = function (g) {
    var O = g.ro, R = g.rsd, d = this._misDate(g); if (O && O.fps && O.t0 != null) return [O.t0, Math.min(d, O.t1)];
    return R && R.from != null ? [R.t0 + R.from * 1000, Math.min(d, R.t0 + R.end * 1000)] : [-Infinity, d];
  };
  function inSpan(S, t) { return t >= S[0] && t <= S[1]; }
  P._trAlpha = function (g, t) { var F = this._trFade(g); if (!F) return 1; var a = this._misDate(g) - t - F.hold; return a <= 0 ? 1 : Math.max(0, 1 - a / F.fade); };
  P._trGrbs = function (g) { var d = this._misDate(g), F = this._trFade(g), lo = g.ro && g.ro.fps ? d - movieWin(this, g) : F ? d - F.all : -Infinity; if (!g.tr || !g.trOn.grb) return []; var on = g.trDetOn || { swift: true }, L = [], S = this._trSpan(g);
    function add(a) { for (var i = 0; i < a.length; i++) { var x = a[i]; if (x.t <= S[1] && x.t > lo && x.t >= S[0]) L.push(x); } }
    if (on.swift) add(g.tr.grb); Object.keys(g.trX || {}).forEach(function (k) { if (on[k] && g.trX[k].all) add(g.trX[k].all); }); return L; };
  function isMovie(g) { return !!(g.ro && g.ro.fps); }
  function movieWin(self, g) { var F = self._trFade(g); return F ? F.all : (g.ro.speed || 1) * 864e5; }   // ms an event stays in a movie frame (no fading set: one second of the movie)                                  // a frame of the movie: only the events of its own time (the GW menus do not count)
  // the GW events shown: those whose chance of being terrestrial noise (the alert's classification) is at most g.gwTerr %; GWTC events always; unclassified ones only at 100 %
  function gwKeep(e, cut) { if (cut >= 100 || e.gwtc) return true; var c = e.cls; return !!c && (c.Terrestrial || 0) * 100 <= cut + 1e-9; }
  P._gwTerrSet = function (g) {
    if (!g.tr) return; var cut = g.gwTerr ? +g.gwTerr.value : 50; if (!isFinite(cut)) cut = 50;
    g.tr.gw = g.tr.gwAll.filter(function (e) { return gwKeep(e, cut); });
    if (g.gwSel && g.gwSel.value && !g.tr.gw.some(function (e) { return e.id === g.gwSel.value; })) g.gwSel.value = '';
    if (g.gwTerrN) { var n = g.tr.gwAll.length - g.tr.gw.length; g.gwTerrN.textContent = n ? n + ' of ' + g.tr.gwAll.length + ' hidden' : ''; }
  };
  P._trGws = function (g) {
    if (!g.tr || !g.trOn.gw) return [];
    var S = this._trSpan(g);
    if (isMovie(g)) { var lo = this._misDate(g) - movieWin(this, g); return g.tr.gw.filter(function (e) { return inSpan(S, e.tm) && e.tm > lo; }); }
    var v = g.gwSel.value;
    return v ? g.tr.gw.filter(function (e) { return e.id === v && inSpan(S, e.tm); }) : this._gwSet(g);
  };
  function ringFine(r) {                                        // long edges (great circles) in steps of at most 3 degrees, so that they bend as they should in every view
    var n = r.length, o = [], i, j, k, a, b, l, m; for (i = 0; i < n; i += 2) {
      j = (i + 2) % n; o.push(r[i], r[i + 1]); a = vec(r[i], r[i + 1]); b = vec(r[j], r[j + 1]); l = 2 * Math.asin(Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2)) * R2D; m = Math.ceil(l / 3);
      for (k = 1; k < m; k++) { var q = lonlat(unit([a[0] + (b[0] - a[0]) * k / m, a[1] + (b[1] - a[1]) * k / m, a[2] + (b[2] - a[2]) * k / m])); o.push(q[0], q[1]); }
    }
    return o;
  }
  function capRing(x) {                                                                      // the error circle on the sky, as a ring (ra, dec, ...), kept with the burst
    if (x.ring) return x.ring; var c = x.c, r = x.rad / 3600 * D2R, a = Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    var e1 = unit([a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]]), e2 = [c[1] * e1[2] - c[2] * e1[1], c[2] * e1[0] - c[0] * e1[2], c[0] * e1[1] - c[1] * e1[0]], o = [];
    for (var i = 0; i < 48; i++) { var f = i / 48 * 6.2832, cs = Math.cos(r), sn = Math.sin(r) * Math.cos(f), sm = Math.sin(r) * Math.sin(f), l = lonlat([c[0] * cs + e1[0] * sn + e2[0] * sm, c[1] * cs + e1[1] * sn + e2[1] * sm, c[2] * cs + e1[2] * sn + e2[2] * sm]); o.push(l[0], l[1]); }
    return (x.ring = o);
  }
  function ringPath(P2, ring, proj, w, close) {                 // a ring as segments: gaps where it goes behind the globe or wraps in the hammer view
    var prev = null, first = null;
    for (var k = 0; k <= ring.length; k += 2) {
      var kk = k % ring.length; if (k === ring.length && !close) break;
      var q = proj(ring[kk], ring[kk + 1]);
      if (q[2] && prev && Math.abs(q[0] - prev[0]) < w / 3 && Math.abs(q[3] - prev[3]) < 1.5) P2.lineTo(q[0], q[1]); else if (q[2]) P2.moveTo(q[0], q[1]);
      prev = q[2] ? q : null; if (!first) first = q;
    }
  }
  // the heat map of the chosen event, transients/gw/<id>.bin (format: heat_bytes in transients.py): the pixels that hold 99 % of the probability. Loaded when the
  // event is chosen; the last few stay. H: a = 255 sqrt(probability / largest) per pixel, d, e = distance code and relative error, by face, row and column.
  P._gwHeatLoad = function (g, e) {
    var self = this, C = g.gwHeat || (g.gwHeat = {}), ids = Object.keys(C); if (C[e.id] || !e.heat || !root.DecompressionStream) return;
    if (ids.length > 5) delete C[ids[0]]; var H = C[e.id] = { ok: false };
    track(dfetch(this, trBase(this) + 'gw/' + e.id + '.bin').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return new Response(r.body.pipeThrough(new root.DecompressionStream('gzip'))).arrayBuffer(); }).then(function (b) {
      var v = new DataView(b), n = v.getUint32(16, true), m = v.getUint32(20, true), o = 24, i, p; if (v.getUint8(0) !== 1) throw new Error('unknown format');
      function even(x) { x &= 0x55555555; x = (x | x >> 1) & 0x33333333; x = (x | x >> 2) & 0x0f0f0f0f; x = (x | x >> 4) & 0x00ff00ff; return (x | x >> 8) & 0xffff; }      // every second bit
      function at(pix, K) { var q = pix % Math.pow(4, K), f = (pix - q) / Math.pow(4, K); return ((f << K | even(q >> 1)) << K) | even(q); }
      H.K = v.getUint8(1); H.Kd = v.getUint8(2); H.peak = v.getFloat32(4, true); H.lo = v.getFloat32(8, true); H.hi = v.getFloat32(12, true);
      H.a = new Uint8Array(12 << 2 * H.K); H.d = new Uint8Array(12 << 2 * H.Kd); H.e = new Uint8Array(12 << 2 * H.Kd); var Q = o + 4 * n + 4 * m;
      for (i = p = 0; i < n; i++, o += 4) { p += v.getUint32(o, true); H.a[at(p, H.K)] = v.getUint8(Q + i); }
      for (i = p = 0; i < m; i++, o += 4) { p += v.getUint32(o, true); var k = at(p, H.Kd); H.d[k] = v.getUint8(Q + n + i); H.e[k] = v.getUint8(Q + n + m + i); }
      H.ok = true; self._globeDraw();
    })).catch(function (x) { H.err = x.message; g.hint.textContent = 'No heat map for ' + e.id + ': ' + x.message; });
  };
  var hpF = 0, hpX = 0, hpY = 0;                                                            // HEALPix: face 0..11 and position on it (0..1) of a unit vector
  function hpix(x, y, z) {
    var t = Math.atan2(y, x) / (Math.PI / 2), a = Math.abs(z), p, m, i, j; if (t < 0) t += 4; if (t >= 4) t = 0;
    if (a <= 2 / 3) { p = 0.5 + t - 0.75 * z; m = 0.5 + t + 0.75 * z; i = Math.floor(p); j = Math.floor(m); hpF = i === j ? (i & 3) + 4 : i < j ? i & 3 : (j & 3) + 8; hpX = m - j; hpY = 1 - (p - i); }
    else { i = Math.min(3, Math.floor(t)); t -= i; var s = Math.sqrt(3 * (1 - a)); p = t * s; m = (1 - t) * s; if (z > 0) { hpF = i; hpX = 1 - m; hpY = 1 - p; } else { hpF = i + 8; hpX = p; hpY = m; } }
  }
  P._gwHeatAt = function (g, e, ra, dec) {                                                   // at a position: probability per square degree, distance range; null: outside or no map
    var H = g.gwHeat && g.gwHeat[e.id], v = vec(ra, dec), N, k, q; if (!H || !H.ok) return null; hpix(v[0], v[1], v[2]);
    N = 1 << H.K; q = H.a[(hpF * N + Math.min(N - 1, Math.floor(hpY * N))) * N + Math.min(N - 1, Math.floor(hpX * N))]; if (!q) return null; var o = { p: H.peak * q * q / 65025 };
    N = 1 << H.Kd; k = (hpF * N + Math.min(N - 1, Math.floor(hpY * N))) * N + Math.min(N - 1, Math.floor(hpX * N));
    if (H.d[k]) { var m = H.lo * Math.pow(H.hi / H.lo, (H.d[k] - 1) / 254), s = m * H.e[k] / 255; o.r = Math.max(0, Math.round(m - s)) + '\u2013' + Math.round(m + s) + ' Mpc'; } return o;
  };
  // all events in view (a movie; the screen when no single event is chosen): each map reduced to HEALPix order 6 (0.9 deg), as probability per square
  // degree on one scale for all events, 255 sqrt(density / GW_DREF) at most 255: a well localised event is bright, one spread over half the sky faint.
  // With the faces and the box on each face where it is not zero. g.gwLow[id]: { a, fm, bb }; loaded once, kept.
  P._gwLow = function (g, e) {
    var L = g.gwLow || (g.gwLow = {}), Pd = g.gwLowP || (g.gwLowP = {}), self = this; if (L[e.id] || Pd[e.id] || !e.heat || !root.DecompressionStream) return L[e.id] || null;
    Pd[e.id] = 1;
    track(dfetch(this, trBase(this) + 'gw/' + e.id + '.bin').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return new Response(r.body.pipeThrough(new root.DecompressionStream('gzip'))).arrayBuffer(); }).then(function (b) {
      var v = new DataView(b), n = v.getUint32(16, true), m = v.getUint32(20, true), o = 24, K = v.getUint8(1), Q = o + 4 * n + 4 * m, N = 64, sh = Math.pow(4, Math.max(0, K - 6)), i, p, pk = v.getFloat32(4, true);
      if (v.getUint8(0) !== 1) throw new Error('unknown format');
      function even(x) { x &= 0x55555555; x = (x | x >> 1) & 0x33333333; x = (x | x >> 2) & 0x0f0f0f0f; x = (x | x >> 4) & 0x00ff00ff; return (x | x >> 8) & 0xffff; }
      var S = new Float32Array(12 * N * N), a = new Uint8Array(12 * N * N), fm = 0, bb = [];
      for (i = p = 0; i < n; i++, o += 4) {
        p += v.getUint32(o, true); var q = v.getUint8(Q + i), p6 = Math.floor(p / sh), f = Math.floor(p6 / 4096), r6 = p6 % 4096;
        S[(f * N + even(r6 >> 1)) * N + even(r6)] += q * q;
      }
      for (i = 0; i < S.length; i++) if (S[i] > 0) {
        var val = Math.round(255 * Math.min(1, Math.sqrt(pk * S[i] / sh / 65025 / GW_DREF))); if (!val) continue; a[i] = val;
        var f2 = Math.floor(i / 4096), y = Math.floor(i / N) % N, x = i % N, B = bb[f2] || (bb[f2] = [x, x, y, y]); fm |= 1 << f2;
        if (x < B[0]) B[0] = x; if (x > B[1]) B[1] = x; if (y < B[2]) B[2] = y; if (y > B[3]) B[3] = y;
      }
      L[e.id] = { a: a, fm: fm, bb: bb }; self._globeDraw();
    })).catch(function () { L[e.id] = null; });
    return null;
  };
  // the maps of several events in one raster (as _gwHeatDraw): per pixel the sky position once, then each event whose face and box hold it; where they
  // overlap the most probable one shows (no piling up). L: [[map, fade 0..1, id], ...], peak: the opacity at a map's largest probability.
  // The raster is kept while the view, the events and their fading stay the same (a redraw for a popup, a hover, the next movie frame of a still view).
  P._gwHeatMany = function (g, ctx, L, w, h, peak) {
    var PJ = g.P, st = g.ro ? 2 / g.ro.rk : g.fast ? 7 : 3, sw = Math.ceil(w / st), sh = Math.ceil(h / st), N = 64;
    var key = [PJ.st.lam, PJ.st.phi, PJ.st.hy, PJ.R, PJ.mode, PJ.cx, PJ.x0, PJ.x1, w, h, g.frame, st, peak, L.map(function (l) { return l[2] + ':' + l[1].toFixed(3); }).join()].join('|');
    var C = g.gwMany || (g.gwMany = {}), slot = (g.ro ? 'o' : 's') + PJ.x0, cv = C[slot] && C[slot].cv || document.createElement('canvas');
    if (C[slot] && C[slot].key === key) { ctx.save(); ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = true; ctx.drawImage(cv, 0, 0, sw * st, sh * st); ctx.restore(); return; }
    C[slot] = { key: key, cv: cv };
    var r = parseInt(GW_COL.substr(1, 2), 16), gr = parseInt(GW_COL.substr(3, 2), 16), bl = parseInt(GW_COL.substr(5, 2), 16), nl = L.length, k;
    if (cv.width !== sw || cv.height !== sh || !cv._id) { cv.width = sw; cv.height = sh; cv._id = cv.getContext('2d').createImageData(sw, sh); }
    var d = cv._id.data; for (var i = 0, o = 0; i < sw * sh; i++, o += 4) { d[o] = r; d[o + 1] = gr; d[o + 2] = bl; d[o + 3] = 0; }
    var GV = g.ro && g.ro.gpu ? gwGpu(g, PJ, st, sw, sh, L, peak, [r, gr, bl]) : null;                   // movie on the GPU
    if (GV) { var gx = cv.getContext('2d'); gx.clearRect(0, 0, sw, sh); gx.drawImage(GV, 0, 0); GV.close(); ctx.save(); ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = true; ctx.drawImage(cv, 0, 0, sw * st, sh * st); ctx.restore(); return; }
    var fmAll = 0; for (k = 0; k < nl; k++) fmAll |= L[k][0].fm;
    for (var j = 0; j < sh; j++) for (i = 0; i < sw; i++) {
      var px = (i + 0.5) * st; if (px < PJ.x0 || px >= PJ.x1) continue; var v = PJ.unvec(px, (j + 0.5) * st); if (!v) continue; hpix(v[0], v[1], v[2]); if (!(fmAll >> hpF & 1)) continue;
      var X = hpX * N - 0.5, Y = hpY * N - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y), fx = X - x0, fy = Y - y0, x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1), F = hpF * N, top = 0; x0 = Math.max(0, x0); y0 = Math.max(0, y0);
      for (k = 0; k < nl; k++) {
        var M = L[k][0], B = M.bb[hpF]; if (!B || X < B[0] - 1 || X > B[1] + 1 || Y < B[2] - 1 || Y > B[3] + 1) continue; var A = M.a;
        var a = (A[(F + y0) * N + x0] * (1 - fx) + A[(F + y0) * N + x1] * fx) * (1 - fy) + (A[(F + y1) * N + x0] * (1 - fx) + A[(F + y1) * N + x1] * fx) * fy;
        a *= L[k][1]; if (a > top) top = a;
      }
      if (top > 0.5) d[(j * sw + i) * 4 + 3] = peak * top;
    }
    cv.getContext('2d').putImageData(cv._id, 0, 0); ctx.save(); ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = true; ctx.drawImage(cv, 0, 0, sw * st, sh * st); ctx.restore();
  };
  P._gwOne = function (g) { var v = g.tr && g.trOn.gw && g.gwSel.value; return v ? g.tr.gw.filter(function (e) { return e.id === v; })[0] : null; };
  P._gwHeatDraw = function (g, ctx, e, w, h) {                                                // like the Milky Way: a coarse raster, enlarged smoothly; false: nothing to draw (yet)
    var H = g.gwHeat && g.gwHeat[e.id]; if (!H || !H.ok) return false;
    var PJ = g.P, st = g.ro ? 2 / g.ro.rk : g.fast ? 7 : 3, sw = Math.ceil(w / st), sh = Math.ceil(h / st), cv = g.gwCv || (g.gwCv = document.createElement('canvas')), N = 1 << H.K, A = H.a, r = parseInt(GW_COL.substr(1, 2), 16), gr = parseInt(GW_COL.substr(3, 2), 16), bl = parseInt(GW_COL.substr(5, 2), 16);
    if (cv.width !== sw || cv.height !== sh || !g.gwId) { cv.width = sw; cv.height = sh; g.gwId = cv.getContext('2d').createImageData(sw, sh); }
    var d = g.gwId.data; for (var i = 0, o = 0; i < sw * sh; i++, o += 4) { d[o] = r; d[o + 1] = gr; d[o + 2] = bl; d[o + 3] = 0; }
    for (var j = 0; j < sh; j++) for (i = 0; i < sw; i++) {
      var px = (i + 0.5) * st; if (px < PJ.x0 || px >= PJ.x1) continue; var v = PJ.unvec(px, (j + 0.5) * st); if (!v) continue; hpix(v[0], v[1], v[2]);
      var X = hpX * N - 0.5, Y = hpY * N - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y), fx = X - x0, fy = Y - y0, x1 = Math.min(N - 1, x0 + 1), y1 = Math.min(N - 1, y0 + 1), F = hpF * N; x0 = Math.max(0, x0); y0 = Math.max(0, y0);      // between the pixels of a face
      var a = (A[(F + y0) * N + x0] * (1 - fx) + A[(F + y0) * N + x1] * fx) * (1 - fy) + (A[(F + y1) * N + x0] * (1 - fx) + A[(F + y1) * N + x1] * fx) * fy;
      if (a > 0.5) d[(j * sw + i) * 4 + 3] = 0.8 * a;
    }
    cv.getContext('2d').putImageData(g.gwId, 0, 0); ctx.imageSmoothingEnabled = true; ctx.drawImage(cv, 0, 0, sw * st, sh * st); return true;
  };
  P._trDraw = function (g, ctx, proj, w, h) {
    if (!g.tr) return; var PJ = g.P, one; if (g.trOn.gw && !g.ro) this._gwFill(g); one = !!g.gwSel.value && !isMovie(g);
    var gws = this._trGws(g), grbs = this._trGrbs(g);
    ctx.save(); var many = gws.length > 15, heat = false, self = this, lows = []; if (one && gws.length) { this._gwHeatLoad(g, gws[0]); heat = this._gwHeatDraw(g, ctx, gws[0], w, h); }
    else if (gws.length) {                                                                   // every event: its probability map, faded with the event (movie: brighter, as before)
      gws.forEach(function (e) { var M = self._gwLow(g, e), al = self._trAlpha(g, e.tm); if (M && al > 0.01) lows.push([M, al, e.id]); });
      if (lows.length) this._gwHeatMany(g, ctx, lows, w, h, isMovie(g) ? 0.85 : many ? Math.max(0.12, 0.6 * Math.sqrt(15 / gws.length)) : 0.6);     // many at once (all years): fainter
    }
    gws.forEach(function (e) {
      var f = path2d(), o = path2d(), vis = true;
      (e.c50 || []).forEach(function (r) { var pts = []; for (var k = 0; k < r.length; k += 2) { var q = proj(r[k], r[k + 1]); if (!q[2]) { vis = false; return; } pts.push(q); }
        if (!vis || !pts.length) return; f.moveTo(pts[0][0], pts[0][1]); pts.forEach(function (q) { f.lineTo(q[0], q[1]); }); f.closePath(); });
      (e.c90 || []).forEach(function (r) { ringPath(o, r, proj, w, true); });
      ctx.globalAlpha = (one ? 1 : 0.8) * (one ? 1 : self._trAlpha(g, e.tm)); ctx.fillStyle = rgba(GW_COL, one ? 0.28 : isMovie(g) ? 0.36 : 0.12); if (vis && !heat && PJ.mode === 'globe' && !(g.gwLow && g.gwLow[e.id])) ctx.fill(f, 'evenodd');      // flat: only until its map is there
      var mv = isMovie(g), c90 = !mv || !g.mvC90 || g.mvC90.checked, c50 = !mv || !g.mvC50 || g.mvC50.checked;                   // movie: the lines chosen in its panel
      ctx.strokeStyle = rgba(GW_COL, many ? 0.35 : 0.9); ctx.lineWidth = one ? 0.8 : 0.6; if (c90) ctx.stroke(o);                       // 90 %: thin; 50 %, where it most likely was: thick
      if (c50) { var o5 = path2d(); (e.c50 || []).forEach(function (r) { ringPath(o5, r, proj, w, true); }); ctx.lineWidth = one ? 1.8 : 1.2; ctx.stroke(o5); }
    });
    var ov = onDepth(g); g.trPts = []; var ORD = { hist: 0, gbm: 0, lat: 1, swift: 9 };
    grbs = grbs.slice().sort(function (a, b) { return (ORD[a.det] == null ? 5 : ORD[a.det]) - (ORD[b.det] == null ? 5 : ORD[b.det]); });          // coarse below, Swift on top
    var vis = [], cpx = PJ.R / 206264.8 * (PJ.mode === 'hammer' ? 2 : 1);
    grbs.forEach(function (x) { var q = proj(x.ra, x.dec); if (q[2]) vis.push([x, q, self._trAlpha(g, x.t)]); });                                            // opaque (fading: in movies only)
    var mv = isMovie(g), fill1 = !this._trFade(g), GF = path2d(), GS = path2d(), ox = null, nG = 0, nS = 0, vk = [PJ.st.lam, PJ.st.phi, PJ.st.hy, PJ.R, PJ.mode, PJ.cx, PJ.x0, w, h, g.frame].join();   // vk: the view, for the projected rings                    // fill1: no fading (the screen): one path of all GBM areas, filled once
    function gbmLayer() {                                                                    // the GBM areas on the screen: a canvas at half resolution
      var oc = g.gbmCv || (g.gbmCv = document.createElement('canvas')), ow = Math.ceil(w / 2), oh = Math.ceil(h / 2); if (oc.width !== ow || oc.height !== oh) { oc.width = ow; oc.height = oh; }
      var c = oc.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, ow, oh); c.setTransform(0.5, 0, 0, 0.5, 0, 0); c.fillStyle = 'rgb(255,230,120)'; return c;
    }
    var gau = mv && (!g.mvGrb || g.mvGrb.value === 'gauss');                                  // movie: a Gaussian profile (its option)
    // a 2-D Gaussian: E = [semi-axes of the projected circle (px), angle], the circle at k sigma; drawn out to 3.2 sigma
    function gauss(q, E, k, col, a) {
      ctx.save(); ctx.translate(q[0], q[1]); ctx.rotate(E[2]); ctx.scale(Math.max(0.01, E[0] / k), Math.max(0.01, E[1] / k));
      var R = 3.2, f = ctx.createRadialGradient(0, 0, 0, 0, 0, R); for (var i = 0; i <= 12; i++) { var r = R * i / 12; f.addColorStop(i / 12, rgba(col, i === 12 ? 0 : a * Math.exp(-r * r / 2))); }
      ctx.fillStyle = f; ctx.beginPath(); ctx.arc(0, 0, R, 0, 6.2832); ctx.fill(); ctx.restore();
    }
    function ell(q, pts) {                                                                   // the projected circle as an ellipse around q: from the spread of its points (a circle: variance r^2 / 2)
      var xx = 0, yy = 0, xy = 0, n = pts.length; pts.forEach(function (p) { var dx = p[0] - q[0], dy = p[1] - q[1]; xx += dx * dx; yy += dy * dy; xy += dx * dy; }); xx /= n; yy /= n; xy /= n;
      var tr = (xx + yy) / 2, d = Math.sqrt(Math.max(0, (xx - yy) * (xx - yy) / 4 + xy * xy)); return [Math.sqrt(2 * (tr + d)), Math.sqrt(2 * Math.max(0, tr - d)), 0.5 * Math.atan2(2 * xy, xx - yy)];
    }
    function ellC(P) {                                                                       // an ellipse from the spread of points about their own centre
      var mx = 0, my = 0, n = P.length; P.forEach(function (p) { mx += p[0]; my += p[1]; }); return ell([mx / n, my / n], P);
    }
    // a circle on the edge of the globe or across the seam of the all-sky map: the whole circle projected (behind the edge too: an ellipse), its Gaussian cut at the edge.
    // All sky: the points taken around the burst's side of the seam, and again around the other side, each piece where it is on the map
    function edgeGauss(x, q, ring) {
      var all = [], j, gb = x.det === 'gbm', k = gb ? 1.515 : 2.146, col = gb ? '#ffe678' : DET[x.det].col, a = gb ? 0.3 : 0.4; for (j = 0; j < ring.length; j += 2) all.push(proj(ring[j], ring[j + 1]));
      ctx.save(); PJ.limb(ctx); ctx.clip();
      if (PJ.mode !== 'hammer') gauss(q, ellC(all), k, col, a);
      else [0, q[3] > 0 ? -2 * Math.PI : 2 * Math.PI].forEach(function (sh) {
        var c0 = q[3] + sh, P = all.map(function (p) { var d = p[3]; while (d - c0 > Math.PI) d -= 2 * Math.PI; while (d - c0 < -Math.PI) d += 2 * Math.PI; return PJ.ham(d, Math.asin(Math.max(-1, Math.min(1, p[4])))); });
        gauss(PJ.ham(c0, Math.asin(Math.max(-1, Math.min(1, q[4])))), ellC(P), k, col, a);
      });
      ctx.restore();
    }
    function disk(q, rr, col, P2) {                                                          // the error circle shaded: brightest at the centre, fading out to the edge (PDF: flat)
      var a = mv ? 0.4 : 0.22, f;
      if (gau && ctx.createRadialGradient) { gauss(q, P2 ? ell(q, P2.pts) : [rr, rr, 0], 2.146, col, a); if (!P2) { ctx.beginPath(); ctx.arc(q[0], q[1], rr, 0, 6.2832); } return; }   // rr: the 90 % radius
      if (ctx.createRadialGradient) { f = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], rr); f.addColorStop(0, rgba(col, a)); f.addColorStop(0.5, rgba(col, a * 0.55)); f.addColorStop(1, rgba(col, a * 0.12)); }
      else f = rgba(col, a * 0.4);
      ctx.fillStyle = f; if (P2) ctx.fill(P2); else ctx.fill();
    }
    ctx.lineWidth = 1; ctx.setLineDash([4, 3]);                                              // the error circles, dashed, where they are larger than the symbol
    vis.forEach(function (v) {
      var x = v[0], q = v[1]; if (!x.rad || x.rad * cpx <= 6 || WEBD[x.det] && x.rad > WEB_MAX) return; ctx.globalAlpha = v[2]; ctx.strokeStyle = DET[x.det].col;
      if (x.rad < 1800) {                                                                    // small: a circle on the canvas
        var q2 = proj(x.ra, x.dec + (x.dec > 0 ? -1 : 1) * x.rad / 3600), rr = q2[2] ? Math.hypot(q2[0] - q[0], q2[1] - q[1]) : 0;
        if (rr <= 6 || q[0] < -rr || q[0] > w + rr || q[1] < -rr || q[1] > h + rr) return; ctx.beginPath(); ctx.arc(q[0], q[1], rr, 0, 6.2832); disk(q, rr, DET[x.det].col); ctx.stroke(); return;
      }
      var ring = capRing(x), pts, pq = null, P2, j;                                          // degrees (Fermi GBM): the small circle on the sky, projected once per view
      if (x.pk === vk) pts = x.pp; else {
        pts = []; for (j = 0; j < ring.length; j += 2) { var qq = proj(ring[j], ring[j + 1]); if (!qq[2] || pq && (Math.abs(qq[0] - pq[0]) > w / 3 || Math.abs(qq[3] - pq[3]) >= 1.5)) { pts = null; break; } pts.push(qq); pq = qq; }
        x.pk = vk; x.pp = pts;
      }
      P2 = path2d();
      if (pts) { P2.moveTo(pts[0][0], pts[0][1]); for (j = 1; j < pts.length; j++) P2.lineTo(pts[j][0], pts[j][1]); P2.closePath(); P2.pts = pts; }
      else { ringPath(P2, ring, proj, w, true); if (gau && ctx.createRadialGradient && (x.det !== 'gbm' || !fill1)) edgeGauss(x, q, ring); }   // on the edge of the globe or across the seam: the outline in pieces; the movie: its Gaussian, cut at the edge
      if (x.det === 'gbm') {                                                                 // like the GW regions: a pale yellow area, the outline fainter
        if (pts) {
          if (!fill1 && gau && ctx.createRadialGradient) gauss(q, ell(q, pts), 1.515, '#ffe678', 0.3);   // the movie, Gaussian: the circle (stat. and syst.) as the 68 % radius
          else if (!fill1) { ctx.fillStyle = GBM_FILL(mv ? 0.24 : 0.08); ctx.fill(P2); }   // the movie: each by its own fade
          else if (ctx.vec) { GF.addPath(P2); nG++; }                                        // PDF: one vector area
          else { if (!ox) ox = gbmLayer(); ox.beginPath(); ox.moveTo(pts[0][0], pts[0][1]); for (j = 1; j < pts.length; j++) ox.lineTo(pts[j][0], pts[j][1]); ox.fill(); nG++; }   // one by one: one big path is much slower   // screen: opaque, then laid on faintly
        }
        if (fill1) { if (!g.fast) { GS.addPath(P2); nS++; } return; }                                  // all outlines in one stroke below; turning, zooming, playing: they follow when it stops
        ctx.globalAlpha = v[2] * 0.55;
      }
      if (pts && x.det !== 'gbm') { var rr2 = 0; pts.forEach(function (p2) { rr2 = Math.max(rr2, Math.hypot(p2[0] - q[0], p2[1] - q[1])); }); disk(q, rr2, DET[x.det].col, P2); }   // large (IPN, ...): the projected circle
      ctx.stroke(P2);
    });
    if (fill1 && nG) {                                                                       // where they overlap, one flat pale area
      if (ctx.vec) { ctx.globalAlpha = 1; ctx.fillStyle = GBM_FILL(0.08); ctx.fill(GF, 'nonzero'); }
      else { ctx.save(); ctx.globalAlpha = 0.08; ctx.imageSmoothingEnabled = true; ctx.drawImage(ox.canvas, 0, 0, w, h); ctx.restore(); }
    }
    if (nS) { ctx.globalAlpha = Math.min(0.55, 0.55 * Math.sqrt(100 / nS)); ctx.strokeStyle = DET.gbm.col; ctx.stroke(GS); }   // the more circles, the fainter each outline
    ctx.setLineDash([]); ctx.strokeStyle = ov ? HALO : 'rgba(0,0,0,.6)'; ctx.lineWidth = ov ? 1.5 : 0.8;
    var s = (ov ? 9 : 8) / (isMovie(g) ? 1 : 2), u = 0.29 * s;                               // 16 px across in the movie, 8 on the screen
    vis.forEach(function (v) {
      var x = v[0], q = v[1]; if (q[0] < -10 || q[0] > w + 10 || q[1] < -10 || q[1] > h + 10) return; var col = DET[x.det].col;
      ctx.globalAlpha = v[2]; ctx.fillStyle = ov ? bright(col) : col; ctx.beginPath(); ctx.moveTo(q[0], q[1] - s); ctx.lineTo(q[0] + u, q[1] - u); ctx.lineTo(q[0] + s, q[1]); ctx.lineTo(q[0] + u, q[1] + u);
      ctx.lineTo(q[0], q[1] + s); ctx.lineTo(q[0] - u, q[1] + u); ctx.lineTo(q[0] - s, q[1]); ctx.lineTo(q[0] - u, q[1] - u); ctx.closePath(); ctx.fill(); ctx.stroke();
      g.trPts.push([q[0], q[1], x]);
    });
    if (g.blink && Date.now() < g.blink.until) {                                             // a GRB that was picked: rings pulse three times
      var bq = proj(g.blink.ra, g.blink.dec), ph = ((g.blink.until - Date.now()) % 700) / 700;
      if (bq[2]) { ctx.strokeStyle = GRB_COL; ctx.lineWidth = 2; ctx.globalAlpha = ph; ctx.beginPath(); ctx.arc(bq[0], bq[1], 6 + 18 * (1 - ph), 0, 6.2832); ctx.stroke(); }
      if (!g.ro) (g.win || root).requestAnimationFrame(function () { self._globeDraw(); });
    }
    ctx.restore();
  };
  P._trDetTxt = function (g, k, t) { if (g.trDetT && g.trDetT[k]) g.trDetT[k].textContent = t; };
  P._trDetLoad = function (g, k) {                                                          // the bursts of one more detector (not Swift: that is _trLoad)
    var self = this, D = DET[k]; if (k === 'swift' || !D || !D.file || g.trX[k]) return; g.trX[k] = { all: [], loading: true }; this._trDetTxt(g, k, 'loading \u2026');
    var P = g.trFile && g.trFile[D.file] || dfetch(this, trBase(this) + D.file).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    (g.trFile = g.trFile || {})[D.file] = P;                                                // one file for several detectors (grb_web.json): fetched once
    P.then(function (G) {
      var ix = {}, sys = (G.sys_deg || 0) * 3600; G.cols.forEach(function (c, i) { ix[c] = i; });
      var all = G.rows.filter(function (r) { return ix.det == null || r[ix.det] === k; }).map(function (r) { var e = r[ix.err]; return { det: k, name: r[ix.name], t: mjdMs(r[ix.t]), ra: r[ix.ra], dec: r[ix.dec], err: e, rad: e != null ? Math.sqrt(e * e + sys * sys) : null, src: r[ix.src], z: r[ix.z], t90: r[ix.t90], c: vec(r[ix.ra], r[ix.dec]) }; });
      g.trX[k] = { all: all, src: G.source, note: G.note, sys: sys, upd: G.updated, credit: G.credit };
      self._trDetTxt(g, k, spanTxt(all.map(function (x) { return x.rad; })) + (k === 'gbm' ? ' (stat. 1\u03c3 with ' + G.sys_deg + '\u00b0 syst.)' : ''));
      self._globeDraw();
    }).catch(function (e) { g.trX[k] = { all: [], err: e.message }; self._trDetTxt(g, k, 'not available'); });
  };
  P._trErrSet = function (g) {                                                              // the GRBs shown: error radius up to the chosen one
    if (!g.tr) return; var mx = g.trErr ? +g.trErr.value : 20; g.tr.ok = {};
    g.tr.grb = g.tr.grbAll.filter(function (x) { return x.err == null ? x.src === 'UVOT' || x.src === 'XRT' && mx >= 20 || mx === Infinity : x.err <= mx; });     // no radius given: UVOT about 1", XRT a few
    g.tr.grb.forEach(function (x) { g.tr.ok[x.name] = 1; });
  };
  function errTxt(e) { return e == null ? '' : e < 120 ? (+e.toFixed(2)) + '"' : (+(e / 60).toFixed(1)) + "'"; }
  P._trGrbText = function (g, x) {
    var m = (g.trMatch || []).filter(function (a) { return a.grb === x.name && a.t_obs + (a.dur || 0) / 86400 >= a.t_grb; }).sort(function (a, b) { return Math.abs(a.dt) - Math.abs(b.dt); })[0];
    var D = DET[x.det || 'swift'], et = x.err == null ? '' : x.det === 'gbm' ? ' \u00b1' + secTxt(x.err) + ' (statistical, 1\u03c3); circle: with the ' + (g.trX.gbm.sys / 3600) + '\u00b0 systematic error (Connaughton et al. 2015), about 68 %'
      : x.det === 'lat' ? ' \u00b1' + secTxt(x.err) + ' (error radius as given by the HEASARC table fermilgrb)'
      : x.det === 'ipn' ? ' \u00b1' + secTxt(x.err) + ' (radius as given by the IPN / Greiner list, confidence not stated) \u00b7 position from GRBweb'
      : WEBD[x.det] ? ' \u00b1' + secTxt(x.err) + ' (about 90 %) \u00b7 position from GRBweb (source: ' + x.src + ')' : ' \u00b1' + errTxt(x.err) + ' (90 % confidence)';
    var also = []; [['swift', g.tr && g.tr.grbAll]].concat(Object.keys(g.trX || {}).map(function (k) { return [k, g.trX[k].all]; })).forEach(function (L) {      // the same burst, seen by others: within 5 minutes
      if (L[0] === (x.det || 'swift') || !L[1]) return; for (var i = 0; i < L[1].length; i++) if (Math.abs(L[1][i].t - x.t) < 3e5) { also.push(DET[L[0]].name); break; }
    });
    var eu = m ? ' · Euclid ' + (m.observed ? 'observed it ' : 'observes it ') + (m.during ? 'during the burst' : m.dt.toFixed(1) + ' days after') + ' (field ' + m.field + (m.tiles.length ? ', tile ' + m.tiles[0] : '') +
        (m.inside === false ? '; the error circle overlaps the field, ' + Math.round(m.overlap * 100) + ' %' : '') + ')' : '';
    if (x.det && x.det !== 'swift') return D.name + ' \u00b7 ' + x.name + ' \u00b7 ' + utcMin(x.t) + (et ? ' \u00b7' + et : '') + (x.z ? ' \u00b7 z ' + x.z : '') + (also.length ? ' \u00b7 also seen by ' + also.join(', ') : '') + eu;
    return x.name + ' · ' + utcMin(x.t) + ' · Swift ' + x.src + et + (also.length ? ' \u00b7 also seen by ' + also.join(', ') : '') + (x.z ? ' · z ' + x.z : '') + eu;
  };
  P._trAt = function (g, x, y) {                                           // what is at the pointer: { grb } or { gws: newest first, pos } or null
    if (!g.tr) return null; var best = null, bd = 49;
    (g.trPts || []).forEach(function (p) { var d = (p[0] - x) * (p[0] - x) + (p[1] - y) * (p[1] - y); if (d < bd) { bd = d; best = p[2]; } });
    if (best) return { grb: best };
    var gws = this._trGws(g); if (!gws.length) return null;
    var pp = this._globeUnproj(g, x, y); if (!pp) return null;
    var hit = gws.filter(function (e) { return gwIn(e, pp[0], pp[1]); });
    return hit.length ? { gws: hit.sort(function (a, b) { return b.tm - a.tm; }), pos: pp } : null;
  };
  P._gwText = function (hit, here) {                                                              // newest first
    var e = hit[0];
    return e.id + ' \u00b7 ' + utcMin(e.tm) + (e.cls ? ' \u00b7 ' + this._gwClass(e) : '') + (here && here.r ? ' \u00b7 here ' + here.r : gwRange(e)) + (hit.length > 1 ? ' \u00b7 ' + hit.length + ' events here' : '');
  };
  function gwProb(p) { p *= 100; return (p >= 1 ? p.toFixed(1) : p >= 0.001 ? p.toPrecision(2) : '< 0.001') + ' % per deg\u00b2'; }
  function gwRange(e) {                                                                     // distance and redshift as ranges (mean \u00b1 1 sigma)
    return (e.dist ? ' \u00b7 ' + Math.max(0, Math.round(e.dist[0] - e.dist[1])) + '\u2013' + Math.round(e.dist[0] + e.dist[1]) + ' Mpc' : '') + (e.z && e.z[2] ? ' \u00b7 z ' + (e.z[1] || 0).toFixed(2) + '\u2013' + e.z[2].toFixed(2) : '');
  }
  function gwDetails(e) {                                                                   // the lines of the popup
    var L = [(e.gwtc && e.gwtc !== e.id ? e.id + ' \u00b7 ' : '') + utcMin(e.tm) + (e.instruments && e.instruments.length ? ' \u00b7 ' + e.instruments.join(', ') : '')], c = e.cls || {};
    var k = Object.keys(c).filter(function (n) { return c[n] >= 0.01; }).sort(function (a, b) { return c[b] - c[a]; }).map(function (n) { return n + ' ' + Math.round(c[n] * 100) + ' %'; }); if (e.props && e.props.HasNS >= 0.01) k.push('with a neutron star ' + Math.round(e.props.HasNS * 100) + ' %');
    if (k.length) L.push(k.join(' \u00b7 ')); var d = gwRange(e).slice(3); if (d) L.push(d); if (e.a90) L.push('90 % region ' + Math.round(e.a90) + ' deg\u00b2' + (e.a50 ? ', 50 % ' + Math.round(e.a50) + ' deg\u00b2' : '')); return L;
  }
  // inside the 90 % region? Crossings of its outlines (holes included) on the way along the meridian to a pole. Which pole, and whether it lies inside: what gives the
  // known area best (an outline may run through one of the poles)
  function gwIn(e, ra, dec) {
    if (!e.c90 || !e.c90.length) return false;
    if (!e.ref) {
      var best = 1e9; [[-1, 0], [-1, 1], [1, 0], [1, 1]].forEach(function (R) {
        var n = 0, m = 0; for (var z = -0.975; z < 1; z += 0.05) for (var l = 4; l < 360; l += 9) { m++; if (gwCross(e, l, Math.asin(z) * R2D, R[0]) !== R[1]) n++; }
        var d = Math.abs(n / m * 41253 - e.a90); if (d < best) { best = d; e.ref = R; }
      });
    }
    return gwCross(e, ra, dec, e.ref[0]) !== e.ref[1];
  }
  function gwCross(e, ra, dec, side) {                                     // 0 or 1: even or odd number of crossings
    var c = 0; e.c90.forEach(function (r) {
      for (var a = 0, b = r.length - 2; a < r.length; b = a, a += 2) {
        var x = (r[b] - ra + 540) % 360 - 180, y = (r[a] - ra + 540) % 360 - 180; if ((x > 0) === (y > 0) || Math.abs(x - y) > 180) continue;
        if ((r[b + 1] + (r[a + 1] - r[b + 1]) * x / (x - y) - dec) * side > 0) c ^= 1;
      }
    });
    return c;
  }
  P._trObjs = function (g) {
    var self = this; if (!g.tr) { this._trLoad(g).then(function () { if (g.twRes && g.twRes.cls === 'grb') self._globeTilesList(g, 'grb'); }); return []; }
    var S = this._trSpan(g); return g.tr.grb.filter(function (x) { return inSpan(S, x.t); }).map(function (x) { return [x.name, x.ra, x.dec]; });   // within the slider's range
  };
  // the note: matches within the window that Euclid observed by now, minus those dismissed for good
  P._trNote = function (g, force) {
    var self = this, N = g.trNote;
    var p = g.trMatchP || (g.trMatchP = dfetch(this, trBase(this) + 'euclid_grb.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { g.trMatch = d.matches || []; return g.trMatch; }).catch(function () { g.trMatch = []; return []; }));
    p.then(function (ms) {
      var win = +g.trWin.value || 30, now = Date.now(), by = {};
      ms.forEach(function (m) {
        if (m.dt > win || m.t_obs + (m.dur || 0) / 86400 < m.t_grb || mjdMs(m.t_obs) > now || (m.det || 'swift') === 'swift' && g.tr && g.tr.ok && !g.tr.ok[m.grb]) return;   // the Swift error menu: Swift bursts only   // during the burst or after it
        if (!by[m.grb] || Math.abs(m.dt) < Math.abs(by[m.grb].dt)) by[m.grb] = m;
      });
      var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.t_grb - a.t_grb; });
      if (g.trCnt) g.trCnt.textContent = '(' + list.length + ')';                        // bursts, not pointings
      if (!force) return;                                                                    // the note only when asked: GRB ticked, window or error menu changed, the count clicked
      if (!list.length) { N.style.display = 'none'; return; }
      N.textContent = ''; var hd = el('div', 'eus-trh', N, list.length === 1 ? 'Euclid observed a GRB position within ' + win + ' days after the burst:' : 'Euclid observed ' + list.length + ' GRB positions within ' + win + ' days after the burst:');
      var x = el('button', 'eus-trx', hd, '×'); x.type = 'button'; x.title = 'Close'; x.addEventListener('click', function () { N.style.display = 'none'; });
      list.slice(0, 6).forEach(function (m) {
        var a = el('div', 'eus-tri', N, m.grb + ': ' + (m.during ? 'during the burst' : m.dt < 0.1 ? Math.round(m.dt * 1440) + ' min after the burst' : m.dt.toFixed(1) + ' days after the burst') + ', ' + new Date(mjdMs(m.t_obs)).toISOString().slice(0, 10) + ' · ' + (RSD_LABELS[m.survey] || m.survey) + ' field ' + m.field + (m.tiles.length ? ' · tile ' + m.tiles[0] : '') + mErr(m));
        a.title = 'Show it'; a.addEventListener('click', function () { self._trShow(g, m); });
      });
      if (list.length > 6) el('div', 'eus-tri', N, '… and ' + (list.length - 6) + ' more (narrow the window in Transients)');
      N.style.display = '';
    });
  };
  // a match: the error radius (Swift, 90 %), and where only the error circle reaches the field, how much of it
  function mErr(m) { return (m.err != null ? ' · ' + m.src + ' \u00b1' + errTxt(m.err) : '') + (m.inside === false ? ' · error circle overlaps the field (' + Math.round(m.overlap * 100) + ' %)' : ''); }
  P._trShow = function (g, m) {
    var self = this; g.trCb.grb.checked = true; g.trOn.grb = true; var k = m.det || 'swift';
    if (!g.trDetOn[k]) { g.trDetOn[k] = true; lsSet('eusurvey.grbdet', g.trDetOn); if (g.trDetCb && g.trDetCb[k]) g.trDetCb[k].checked = true; this._trDetLoad(g, k); }   // its detector on
    this._trLoad(g).then(function () { g.searched = true; self._globeGoTo(g, true, { ra: m.ra, dec: m.dec, fov: 2 }); g.blink = { ra: m.ra, dec: m.dec, until: Date.now() + 2100 }; self._globeDraw(); });
  };
  // points of the chosen footprints (centre and corners) for the tile list
  P._misObjs = function (g) {
    var out = []; this._misItems(g, !!g.misSel).forEach(function (it) {
      var nm = (g.mis[it.m] ? g.mis[it.m].man.name : it.m) + ' ' + (it.prog ? it.prog : '') + (it.obs !== '' ? ' o' + it.obs : '') + (it.tgt ? ' ' + it.tgt : ''), poly = it.poly, c = it.c;
      out.push([nm, (Math.atan2(c[1], c[0]) * R2D + 360) % 360, Math.asin(c[2]) * R2D]);
      for (var k = 0; k < poly.length; k += 2) out.push([nm, poly[k], poly[k + 1]]);
    });
    return out;
  };
  // ---- Roman survey coverage (missions/roman/coverage.png: one bit per survey in the red channel, equatorial plate carree; built by 'eusurvey roman')
  // Roman (missions/roman/outlines.json, `eusurvey roman`): outer envelope of each survey, rings of [ra, dec, ...]; drawn as vectors
  // like the reference survey (outline and light fill); manifest 'surveys' order gives each survey its bit for _romanAt
  P._romanLoad = function (g) {
    var self = this; if (g.romanP) return g.romanP;
    var base = misBase(this) + 'roman/';
    g.romanP = dfetch(this, base + 'manifest.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (man) {
      return dfetch(self, base + 'outlines.json?v=' + encodeURIComponent(man.version || '')).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (O) {
        man.surveys.forEach(function (s, i) {
          s.bit = i; s.rings = (O[s.key] || []).map(function (r) {                   // bounding box (RA unwrapped around the first vertex) and centre vectors for culling
            var r0 = r[0], lo = 1e9, hi = -1e9, dlo = 90, dhi = -90, x = 0, y = 0, z = 0;
            for (var k = 0; k < r.length; k += 2) { var dx = (r[k] - r0 + 540) % 360 - 180; lo = Math.min(lo, dx); hi = Math.max(hi, dx); dlo = Math.min(dlo, r[k + 1]); dhi = Math.max(dhi, r[k + 1]); var v = vec(r[k], r[k + 1]); x += v[0]; y += v[1]; z += v[2]; }
            var l = Math.hypot(x, y, z) || 1, c = [x / l, y / l, z / l], rad = 0;
            for (k = 0; k < r.length; k += 2) { var w = vec(r[k], r[k + 1]); rad = Math.max(rad, Math.acos(Math.max(-1, Math.min(1, w[0] * c[0] + w[1] * c[1] + w[2] * c[2])))); }
            return { p: r, r0: r0, lo: lo, hi: hi, dlo: dlo, dhi: dhi, c: c, rad: rad };
          });
        });
        g.roman = { man: man }; self._globeDraw();
      });
    }).catch(function (e) { var R0 = g.sec && g.sec.roman; if (R0) { R0.err = true; R0.head.title = 'Roman coverage not available: ' + e.message; self._secSync(g); } g.romanP = null; });
    return g.romanP;
  };
  function romanIn(R, ra, dec) {                                                              // point in one envelope ring (RA unwrapped around the point)
    if (dec < R.dlo || dec > R.dhi) return false; var dx0 = (ra - R.r0 + 540) % 360 - 180; if (dx0 < R.lo || dx0 > R.hi) return false;
    var p = R.p, n = p.length / 2, ins = false;
    for (var a = 0, b = n - 1; a < n; b = a++) {
      var xa = (p[2 * a] - ra + 540) % 360 - 180, ya = p[2 * a + 1] - dec, xb = (p[2 * b] - ra + 540) % 360 - 180, yb = p[2 * b + 1] - dec;
      if (xb - xa > 180) xb -= 360; else if (xb - xa < -180) xb += 360;                        // an edge across the meridian opposite to ra
      if ((ya > 0) === (yb > 0)) continue; var x = (xb - xa) * (0 - ya) / (yb - ya) + xa; if (0 < x && x <= 180) ins = !ins;
    }
    return ins;
  }
  P._romanAt = function (g, ra, dec) {                                                         // bit mask of the surveys covering (ra, dec)
    var Rm = g.roman, m = 0; if (!Rm) return 0;
    Rm.man.surveys.forEach(function (s) { if (s.rings.some(function (R) { return romanIn(R, ra, dec); })) m |= 1 << s.bit; });
    return m;
  };
  P._romanOn = function (g) { var m = 0; if (g.roman && g.misOn) g.roman.man.surveys.forEach(function (s) { if (g.misOn['roman-' + s.key]) m |= 1 << s.bit; }); return m; };
  P._romanDraw = function (g, ctx, w, h) {
    var on = this._romanOn(g); if (!on) return;
    var PJ = g.P, proj = PJ.proj, v = PJ.cull.v, vmin = PJ.cull.cos, glob = PJ.mode !== 'hammer';
    ctx.save(); ctx.lineWidth = 1.3; ctx.lineJoin = 'round'; var L = [];
    g.roman.man.surveys.forEach(function (s) {
      if (!(on & (1 << s.bit))) return;
      var fill = path2d(), line = path2d();
      s.rings.forEach(function (R) {
        if (glob && R.c[0] * v[0] + R.c[1] * v[1] + R.c[2] * v[2] < Math.cos(Math.min(Math.PI, Math.acos(Math.max(-1, Math.min(1, vmin))) + R.rad))) return;   // wholly outside the view
        var p = R.p, n = p.length / 2, pts = [], seam = false;
        for (var k = 0; k < n; k++) {
          var q = proj(p[2 * k], p[2 * k + 1]);
          if (glob && !q[2]) { var dx = q[0] - PJ.cx, dy = q[1] - PJ.cy, l = Math.hypot(dx, dy) || 1; q = [PJ.cx + dx / l * PJ.R, PJ.cy + dy / l * PJ.R, false, 0]; }   // behind the globe: onto the limb
          pts.push(q);
        }
        function cut(a, c) { return !glob && Math.abs(a[3] - c[3]) > Math.PI; }                 // this edge crosses the left / right edge of the all-sky map
        for (k = 0; k < n; k++) if (cut(pts[(k + n - 1) % n], pts[k])) seam = true;
        if (seam) seamFill(fill, pts, PJ, romanIn(R, PJ.pole[0], PJ.pole[1]), romanIn(R, (PJ.pole[0] + 180) % 360, -PJ.pole[1]));
        else {
          fill.moveTo(pts[0][0], pts[0][1]);
          for (k = 1; k <= n; k++) {
            var u = pts[k - 1], z = pts[k % n];
            if (glob && !u[2] && !z[2]) {                                                        // both behind the globe: along the limb, the short way
              var t0 = Math.atan2(u[1] - PJ.cy, u[0] - PJ.cx), dt = Math.atan2(z[1] - PJ.cy, z[0] - PJ.cx) - t0; dt -= 2 * Math.PI * Math.round(dt / (2 * Math.PI));
              for (var j = 1, m = Math.ceil(Math.abs(dt) / 0.05); j < m; j++) fill.lineTo(PJ.cx + PJ.R * Math.cos(t0 + dt * j / m), PJ.cy + PJ.R * Math.sin(t0 + dt * j / m));
            }
            fill.lineTo(z[0], z[1]);
          }
          fill.closePath();
          // pushed onto the limb, a ring round the point opposite to the view centre encloses the visible rest of the sky instead of its area: the whole disc on top inverts it (even-odd)
          if (glob) { var A0 = lonlat([-v[0], -v[1], -v[2]]); if (romanIn(R, A0[0], A0[1])) { fill.moveTo(PJ.cx + PJ.R, PJ.cy); fill.arc(PJ.cx, PJ.cy, PJ.R, 0, 2 * Math.PI); fill.closePath(); } }
        }
        for (k = 0; k <= n; k++) {                                                               // the outline: only the visible edges, up to the all-sky seam on either side
          var a = pts[(k + n - 1) % n], c = pts[k % n];
          if (k === 0 || !(c[2] && a[2])) line.moveTo(c[0], c[1]);
          else if (cut(a, c)) {
            var sd = a[3] > 0 ? Math.PI : -Math.PI, la = Math.asin(a[4]), lc = Math.asin(c[4]), fr = (sd - a[3]) / (c[3] + 2 * sd - a[3] || 1), e1 = PJ.ham(sd, la + fr * (lc - la)), e2 = PJ.ham(-sd, la + fr * (lc - la));
            line.lineTo(e1[0], e1[1]); line.moveTo(e2[0], e2[1]); line.lineTo(c[0], c[1]);
          } else line.lineTo(c[0], c[1]);
        }
      });
      L.push({ k: s.key, c: s.color, a: ROMAN_FILL[s.key] || 0.16, fill: fill, line: line });
    });
    function outside(A) { L.forEach(function (B) { if (B.a <= A.a) return; var out = path2d(); out.rect(-w, -h, 3 * w, 3 * h); out.addPath(B.fill); ctx.clip(out, 'evenodd'); }); }   // clip to where no deeper survey (of those shown) lies
    L.forEach(function (A) { ctx.save(); outside(A); ctx.fillStyle = rgba(A.c, A.a); ctx.fill(A.fill, 'evenodd'); ctx.restore(); });   // fills do not add up among the Roman surveys: the deeper one replaces the shallower
    L.forEach(function (A) { ctx.strokeStyle = rgba(A.c, 0.3); ctx.stroke(A.line); });            // outlines: faint inside a deeper survey ...
    L.forEach(function (A) { ctx.save(); outside(A); ctx.strokeStyle = rgba(A.c, 0.95); ctx.stroke(A.line); ctx.restore(); });          // ... full elsewhere
    L.forEach(function (A) { if (g.hlx === 'roman-' + A.k) { ctx.fillStyle = HL_FILL; ctx.fill(A.fill, 'evenodd'); ctx.strokeStyle = HL_LINE; ctx.stroke(A.line); } });
    ctx.restore();
  };
  // an area cut by the left / right edge of the all-sky map: ring unwrapped in view longitude (round the pole if it contains one), clipped to one turn, each part closed along the edge
  function seamFill(path, pts, PJ, hasN, hasS) {
    var U = [], x = pts[0][3], T = 2 * Math.PI, n = pts.length;
    for (var k = 0; k <= n; k++) {
      if (k) { var d = pts[k % n][3] - pts[k - 1][3]; x += d - T * Math.round(d / T); }
      if (k < n || Math.abs(x - U[0][0]) > 1) U.push([x, Math.asin(Math.max(-1, Math.min(1, pts[k % n][4])))]);
    }
    if (Math.abs(x - U[0][0]) > 1 && (hasN || hasS)) { var pl = hasN ? Math.PI / 2 : -Math.PI / 2; U.push([x, pl], [U[0][0], pl]); }
    var lo = Infinity, hi = -Infinity; U.forEach(function (u) { lo = Math.min(lo, u[0]); hi = Math.max(hi, u[0]); });
    function half(P, X, sg) {                                                                  // keep the side sg * (x - X) >= 0
      var o = []; P.forEach(function (c, i) {
        var a = P[(i + P.length - 1) % P.length], ia = sg * (a[0] - X) >= 0, ic = sg * (c[0] - X) >= 0;
        if (ia !== ic) o.push([X, a[1] + (X - a[0]) / (c[0] - a[0]) * (c[1] - a[1])]); if (ic) o.push(c);
      }); return o;
    }
    for (var m = Math.floor((lo + Math.PI) / T); m <= Math.floor((hi + Math.PI) / T); m++) {
      var Q = half(half(U, m * T - Math.PI, 1), m * T + Math.PI, -1); if (Q.length < 3) continue;
      for (var i = 0; i < Q.length; i++) {
        var a = Q[i], c = Q[(i + 1) % Q.length], st = Math.max(1, Math.ceil(Math.max(Math.abs(c[1] - a[1]), Math.abs(c[0] - a[0])) / 0.04));   // in steps: the edge of the map is curved
        for (var j = 0; j < st; j++) { var q = PJ.ham(a[0] + (c[0] - a[0]) * j / st - m * T, a[1] + (c[1] - a[1]) * j / st); if (i || j) path.lineTo(q[0], q[1]); else path.moveTo(q[0], q[1]); }
      }
      path.closePath();
    }
  }
  P._romanHit = function (g, ra, dec) {
    var b = this._romanAt(g, ra, dec) & this._romanOn(g); if (!b) return null;
    var names = g.roman.man.surveys.filter(function (s) { return b & (1 << s.bit); }).map(function (s) {
      var best = null, bd = 6; (g.roman.man.fields || []).forEach(function (t) { if (t[0] !== s.key) return; var dd = Math.hypot(((t[2] - ra + 540) % 360 - 180) * Math.cos(dec * D2R), t[3] - dec); if (dd < bd) { bd = dd; best = t[1]; } });
      return s.name + (best ? ' (' + best + ')' : '');
    });
    return names.join(' + ') + ' · planned coverage, outer envelope (STScI simulated pointings)';
  };
  // the movie's speed, typed: '2 weeks', '10 d', '1.5 years/s', '30 min', a number alone: days -> days per second; null: not understood
  var SPD_U = [[/^(m|min|mins|minute|minutes)$/, 1 / 1440], [/^(h|hr|hrs|hour|hours)$/, 1 / 24], [/^(d|day|days)$/, 1], [/^(w|wk|wks|week|weeks)$/, 7], [/^(mo|mon|month|months)$/, 30.4375], [/^(y|yr|yrs|year|years|a)$/, 365.25]];
  function spdDays(t) {
    t = String(t || '').trim().toLowerCase().replace(/\s*(\/\s*s(ec(ond)?)?|per\s+s(ec(ond)?)?)$/, ''); var m = t.match(/^(\d*\.?\d+(?:e[+-]?\d+)?)?\s*([a-z]*)$/); if (!m || (!m[1] && !m[2])) return null;
    var n = m[1] ? +m[1] : 1, f = m[2] ? null : 1; if (m[2]) SPD_U.forEach(function (u) { if (u[0].test(m[2])) f = u[1]; }); if (f == null || !(n > 0)) return null;
    var d = n * f; return d >= 1 / 86400 && d <= 365.25 * 1000 ? d : null;
  }
  function spdTxt(d) {                                                                      // days per second -> '1 month/s', '10 days/s'
    for (var i = 0; i < SPEEDS.length; i++) if (Math.abs(SPEEDS[i][1] - d) < 1e-9 * d) return SPEEDS[i][0] + '/s';
    var U = [['year', 365.25], ['month', 30.4375], ['week', 7], ['day', 1], ['hour', 1 / 24], ['minute', 1 / 1440], ['second', 1 / 86400]];
    for (i = 0; i < U.length; i++) { var v = d / U[i][1]; if (v >= 1 && Math.abs(v - Math.round(v * 100) / 100) < 1e-9 * v) { v = Math.round(v * 100) / 100; return v + ' ' + U[i][0] + (v === 1 ? '' : 's') + '/s'; } }
    return +d.toPrecision(4) + ' days/s';
  }
  var SPEEDS = [['1 hour', 1 / 24], ['6 hours', 0.25], ['1 day', 1], ['1 week', 7], ['1 month', 30.4375], ['3 months', 91.3125], ['1 year', 365.25], ['3 years', 1095.75]];      // of the animation: days per second
  P._rsdUI = function (g) {
    var self = this, row0 = g.rsdRow = el('div', 'eus-gpar eus-rsd', g.root), row; g.root.insertBefore(row0, g.leg);
    g.rsdHd = el('b', 'eus-gmh', row0, 'Reference survey now'); row = el('div', 'eus-gind', row0);
    g.rsdOn = { fields: true, depth: false, planned: false };
    g.rsdSv = el('span', 'eus-rsv', row);                         // one checkbox per survey, filled when the data are loaded
    [['depth', '# pointings', '#f0c040'], ['planned', 'Planned', '#8fa3b8']].forEach(function (L) {
      var lb = el('label', 'eus-gp', row), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.checked = g.rsdOn[L[0]]; cb.dataset.layer = 'rsd-' + L[0];
      cb.style.setProperty('--c', L[2]); el('span', '', lb, L[1]);
      if (L[0] === 'planned') lb.title = 'Fields observed after the date are drawn as outlines';
      if (L[0] === 'depth') lb.title = 'Number of Euclid pointings at each position, up to the date, of all surveys whatever boxes are ticked, without those of the ice age (2024-03-21 to 2024-06-06)';
      cb.addEventListener('change', function () { g.rsdOn[L[0]] = cb.checked; if (cb.checked) self._rsdLoad(g); self._globeDraw(); });
    });
    var tr = g.rsdTime = el('div', 'eus-gpar eus-rsdt', g.root); g.root.insertBefore(tr, g.leg); tr.style.display = 'none';
    var fw = el('span', 'eus-rsdw', tr), uw = el('span', 'eus-rsdw', tr); el('b', 'eus-gmh', fw, 'From'); g.rsdFrom = el('input', 'eus-gfi eus-rsdd', fw); g.rsdFrom.type = 'date'; g.rsdFrom.value = FROM0;
    g.rsdFrom.title = 'Start of the slider and the animation. Default: the first HST observation after the repair of its optics in December 1993';
    el('b', 'eus-gmh', uw, 'Until'); tr.title = 'Date for all surveys and missions: observed up to it, planned after it';
    g.rsdDate = el('input', 'eus-gfi eus-rsdd', uw); g.rsdDate.type = 'date';
    var pr = el('div', 'eus-rsdp', tr); g.rsdSl = el('input', 'eus-rsds', pr); g.rsdSl.type = 'range'; g.rsdSl.min = 0; g.rsdSl.max = 1000; g.rsdSl.step = 1;      // days since 'from' (see _rsdRange)
    g.rsdPlay = el('button', 'eus-gqb', pr, '▶'); g.rsdPlay.type = 'button'; g.rsdPlay.title = 'Play from the first date to four years from now; paused: go on from the date shown';
    g.rsdSpd = el('select', 'eus-gsel2', pr); g.rsdSpd.title = 'Speed of the animation: time that passes per second'; g.rsdSpd.setAttribute('aria-label', 'Speed of the animation');
    SPEEDS.forEach(function (v) { var o = el('option', '', g.rsdSpd, v[0] + '/s'); o.value = v[1]; });
    g.rsdSpd.value = lsGet('eusurvey.speed', 365.25); if (!g.rsdSpd.value) g.rsdSpd.value = 365.25; g.rsdSpd.addEventListener('change', function () { lsSet('eusurvey.speed', +g.rsdSpd.value); });
    g.rsdNow = el('button', 'eus-gqb', pr, 'Now'); g.rsdNow.type = 'button'; g.rsdNow.title = 'Set the date to now and show where Euclid observes';
    g.rsdMv = el('button', 'eus-gqb eus-mvbtn', pr, 'Movie'); g.rsdMv.type = 'button'; g.rsdMv.title = 'Render the animation as a movie (MP4) or as PNG frames, frame by frame, at the size and bit rate you choose';
    g.rsdMv.addEventListener('click', function () { self._mvOpen(g); });
    g.rsdTxt = el('div', 'eus-rsdn', g.root); g.root.insertBefore(g.rsdTxt, g.leg); g.rsdTxt.style.display = 'none'; g.rsdTxt.title = 'Center on current Euclid observation';
    g.rsdTxt.addEventListener('click', function () { var R = g.rsd, c = g.rsdCur; if (!R || !c) return; g.searched = true; self._globeGoTo(g, true, { ra: R.pg.cen[2 * c.i], dec: R.pg.cen[2 * c.i + 1], fov: 12 }); });
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { [g.rsdFrom, g.rsdDate].forEach(function (i) { i.addEventListener(ev, function (e) { e.stopPropagation(); }); }); });
    g.rsdSl.addEventListener('input', function () { var R = g.rsd; if (!R) return; self._rsdLive(g, false); self._rsdSetT(g, +g.rsdSl.value >= +g.rsdSl.max ? R.end : R.from + g.rsdSl.value * DAY, true); });
    g.rsdFrom.addEventListener('change', function () { if (g.rsd) self._rsdRange(g); });
    g.rsdDate.addEventListener('change', function () { var R = g.rsd, t = Date.parse(g.rsdDate.value + 'T23:59:59Z'); if (R && isFinite(t)) { self._rsdLive(g, false); self._rsdSetT(g, (t - R.t0) / 1000); } });
    if (this.opts.rsd !== false) setTimeout(function () { self._rsdLoad(g); }, 0);        // survey fields and 'now' from the start (opts.rsd: false leaves the layer out)
    g.rsdNow.addEventListener('click', function () { self._rsdNowT(g); });
    g.rsdPlay.addEventListener('click', function () { self._rsdPlay(g); });
  };
  P._rsdLoad = function (g) {
    var self = this; if (g.rsdP) return g.rsdP;
    var url = rsdUrl(this); g.rsdTxt.style.display = ''; g.rsdTxt.textContent = 'Loading the reference survey …';
    g.rsdP = dfetch(this, url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(function (buf) {
      var d = parseRsd(buf), hd = d.hd, fp = hd.footprint || {}, DX = fp.dx || 0.709, DY = fp.dy || 0.787;
      var R = { hd: hd, f: d.f, p: d.p, t0: Date.parse(hd.t0), surveys: hd.codes.survey.slice(), otypes: hd.codes.otype, grisms: hd.codes.grism };
      R.fg = rsdGeom(d.f.lon, d.f.lat, d.f.pa, DX, DY); R.pg = rsdGeom(d.p.lon, d.p.lat, d.p.pa, DX, DY);
      R.fidx = rsdIndex(R.fg.cen); R.pidx = rsdIndex(R.pg.cen);
      var np = d.p.t.length; R.t0s = d.p.t[0]; R.t1s = d.p.t[np - 1] + d.p.dur[np - 1];
      R.fsv = new Uint8Array(d.f.id.length); R.psv = new Uint8Array(np);                       // survey code per field, per pointing
      for (var i = 0; i < d.f.id.length; i++) R.fsv[i] = d.f.survey[i];
      R.ft = new Uint32Array(d.f.id.length); for (i = 0; i < d.f.id.length; i++) R.ft[i] = d.p.t[d.f.first[i]];   // start of each field
      // shutter closed (some calibration blocks): nothing of the sky is seen, so they are treated like the SOPS slots: never shown, counted or listed
      var none = R.surveys.indexOf('NONE'); if (none < 0) { none = R.surveys.length; R.surveys.push('NONE'); }
      R.shut = R.otypes.map(function (o) { return (hd.closed || []).indexOf(o) >= 0; });
      var ne = hd.not_executed || [0, 0]; R.skip = function (i) { return R.ft[i] >= ne[0] && R.ft[i] < ne[1]; };      // planned, but never executed: the same
      for (i = 0; i < R.fsv.length; i++) if (R.shut[d.f.otype[i]] || R.skip(i)) R.fsv[i] = none;
      // ice age: what started in that time is a survey of its own here, with its own box (off at first); it never counts as pointings
      R.ice = -1; if (hd.ice_age) { R.ice = R.surveys.length; R.surveys.push('ICE'); R.iceEnd = hd.ice_age[1]; }
      if (R.ice >= 0) for (i = 0; i < R.ft.length; i++) if (R.fsv[i] !== none && R.ft[i] >= hd.ice_age[0] && R.ft[i] < hd.ice_age[1]) R.fsv[i] = R.ice;
      for (i = 0; i < np; i++) R.psv[i] = R.fsv[d.p.field[i]];
      R.son = R.surveys.map(function (s) { return s !== 'NONE' && s !== 'ICE'; });                            // SOPS slots (NONE): no observations, never drawn and without a checkbox; the 'Euclid now' line still reports them
      g.rsd = R; self._rsdSurveys(g); g.rsdTime.style.display = '';
      self._rsdRange(g, true); self._rsdNowT(g, true);
      self._emit('rsd', { fields: d.f.id.length, pointings: np, start: hd.start, end: hd.end, source: hd.source });
    }).catch(function (e) { g.rsdTxt.textContent = 'Reference survey not available (' + url + '): ' + e.message; g.rsdP = null; });
    return g.rsdP;
  };
  function rsdRank(s) { return s === 'NONE' ? -1 : RSD_ORDER.indexOf(s); }                      // the higher, the further on top
  function svKey(s) { return /^DEEP_/.test(s) ? 'EDS' : s; }
  P._rsdSurveys = function (g) {
    var self = this, R = g.rsd; g.rsdSv.textContent = '';
    var n = new Uint32Array(R.surveys.length); for (var i = 0; i < R.fsv.length; i++) n[R.fsv[i]]++;
    var done = {}; function rk(s) { var i = RSD_ORDER.indexOf(s); return i < 0 ? 99 : i; }
    R.surveys.map(function (s, k) { return [s, k]; }).sort(function (a, b) { return (rk(a[0]) - rk(b[0])) || (n[b[1]] - n[a[1]]); }).forEach(function (sk) {
      if (sk[0] === 'NONE') return;
      var s = sk[0], key = svKey(s); if (done[key]) return; done[key] = 1;                    // the three deep fields share one box
      var ks = R.surveys.map(function (x, k) { return k; }).filter(function (k) { return svKey(R.surveys[k]) === key; }), nf = ks.reduce(function (a, k) { return a + n[k]; }, 0);
      var lb = el('label', 'eus-gp', g.rsdSv), cb = el('input', 'eus-cb', lb); cb.type = 'checkbox'; cb.checked = ks.some(function (k) { return R.son[k]; }); cb.dataset.layer = 'rsd-sv-' + key;
      cb.style.setProperty('--c', RSD_COLORS[s] || '#9aa4ae'); el('span', '', lb, key === 'EDS' ? 'EDS' : RSD_LABELS[s] || s); lb.title = (key === 'EDS' ? 'Euclid Deep Survey: EDF-N, EDF-S, EDF-F' : s === 'ICE' ? 'Observations between the two decontaminations, from 2024-03-21 to 2024-06-06; they never count as pointings' : s) + ': ' + nf + ' fields';
      self._hlHover(g, lb, cb, 'hlx', 'rsd-sv-' + key);
      cb.addEventListener('change', function () { ks.forEach(function (k) { R.son[k] = cb.checked; }); self._globeDraw(); });
    });
  };
  // the current pointing at time t (seconds since T0): last pointing that started at or before t; null in a slew gap after it
  P._rsdPointingAt = function (g, t) {
    var p = g.rsd.p, lo = 0, hi = p.t.length;
    while (lo < hi) { var m = (lo + hi) >> 1; if (p.t[m] <= t) lo = m + 1; else hi = m; }
    var i = lo - 1; if (i < 0) return null;
    return { i: i, during: t < p.t[i] + p.dur[i] };
  };
  // R.from: where the slider and the animation start (seconds since T0, negative before Euclid); they end at endS
  var FROM0 = '1993-12-18';                                                                 // the first HST observation in the archive files: five days after the servicing mission that corrected the optics
  function endS(R) { var d = new Date(); d.setUTCFullYear(d.getUTCFullYear() + 4); return (Math.floor(d / 864e5) * 864e5 + 86399000 - R.t0) / 1000; }      // the slider and the animation end four years from today
  P._rsdRange = function (g, quiet) {
    var R = g.rsd, t = Date.parse(g.rsdFrom.value + 'T00:00:00Z'); if (!isFinite(t)) { t = Date.parse(FROM0); g.rsdFrom.value = FROM0; }
    t = Math.max(t, Date.parse('1990-04-24'));                                               // the launch of HST (also: a year half typed)
    R.end = endS(R); R.from = Math.min((t - R.t0) / 1000, R.end - 30 * DAY); if (R.from < (t - R.t0) / 1000) g.rsdFrom.value = isoDay(R.t0, R.from);
    g.rsdSl.max = Math.ceil((R.end - R.from) / DAY); if (quiet) return; if (g.rsdT < R.from) this._rsdLive(g, false); this._rsdSetT(g, g.rsdT);
  };
  P._rsdSetT = function (g, t, fromSlider, noDraw) {
    var R = g.rsd; if (!R) return;
    t = Math.max(R.from, Math.min(R.end, t)); g.rsdT = t;
    if (!fromSlider) g.rsdSl.value = Math.round((t - R.from) / DAY);
    g.rsdDate.value = isoDay(R.t0, t); g.rsdHd.textContent = 'Reference survey ' + (g.rsdLive ? 'now' : isoDay(R.t0, t));
    this._rsdNowText(g); this._misNowText(g); if (!noDraw) this._globeDraw();
  };
  P._rsdLive = function (g, on) {
    var self = this, w = g.win || root; g.rsdLive = on; g.rsdNow.classList.toggle('eus-rsdlive', on);
    g.rsdNow.title = on ? 'Following the clock (updated every second); click to centre on the current pointing' : 'Set the date to now, follow the clock and show where Euclid observes';
    if (on && !g.rsdTick) g.rsdTick = setInterval(function () {
      if (!g.rsdLive || !g.rsd) return; if (g.visible && !g.visible()) return;
      var c0 = g.rsdCur && g.rsdCur.i, d0 = g.rsdCur && g.rsdCur.during; self._rsdSetT(g, (Date.now() - g.rsd.t0) / 1000, false, true);
      if (!g.rsdCur || g.rsdCur.i !== c0 || g.rsdCur.during !== d0) self._globeDraw();           // redraw only when the pointing (or slew) changes
    }, 1000);
    if (!on && g.rsdTick) { clearInterval(g.rsdTick); g.rsdTick = 0; }
  };
  P._rsdNowT = function (g, quiet) {
    var R = g.rsd; if (!R) { this._rsdLoad(g); return; }
    if (g.rsdAnim) this._rsdPlay(g);
    if (Date.now() < R.t0 + R.from * 1000) { g.rsdFrom.value = FROM0; this._rsdRange(g, true); }
    this._rsdRange(g, true); this._rsdLive(g, true); this._rsdSetT(g, (Date.now() - R.t0) / 1000);
    if (!quiet && g.rsdCur && this._euclidOn(g)) { var c = g.rsdCur; g.searched = true; this._globeGoTo(g, true, { ra: R.pg.cen[2 * c.i], dec: R.pg.cen[2 * c.i + 1], fov: 12 }); }
  };
  P._rsdNowText = function (g) {
    var R = g.rsd, t = g.rsdT, c = this._rsdPointingAt(g, t), p = R.p, f = R.f; g.rsdCur = c; g.rsdTxt.style.display = this._euclidOn(g) ? '' : 'none';
    if (!misAlive('euclid', R.t0 + t * 1000)) { g.rsdCur = null; g.rsdTxt.style.display = 'none'; return; }
    var real = Math.abs(t - (Date.now() - R.t0) / 1000) < 120, head = (real ? 'Euclid now' : 'Euclid at ' + isoMin(R.t0, t)) + ': ';
    if (!c) { nowLine(g.rsdTxt, head + 'before the start of the survey (' + R.hd.start.slice(0, 10) + ')'); return; }
    if (t >= R.t1s) { g.rsdCur = null; nowLine(g.rsdTxt, head + 'after the end of the reference survey (' + isoDay(R.t0, R.t1s) + ')'); return; }
    var i = c.i, fi = p.field[i], s = R.surveys[f.survey[fi]], gr = R.grisms[p.grism[i]];
    nowLine(g.rsdTxt, head + (c.during ? '' : 'slewing after ') + (RSD_LABELS[s] || s) + (R.fsv[fi] === R.ice ? ' (ice age)' : '') + ' · ' + R.otypes[f.otype[fi]] + (R.shut[f.otype[fi]] ? ' (shutter closed)' : '') + (R.skip(fi) ? ' (planned, not executed: decontamination)' : '') + (gr ? ' · grism ' + gr : '') +
      ' · observation ' + f.id[fi] + ', dither ' + p.dither[i] + ' · ' + R.pg.cen[2 * i].toFixed(3) + ', ' + (R.pg.cen[2 * i + 1] >= 0 ? '+' : '') + R.pg.cen[2 * i + 1].toFixed(3) +
      ' · started ' + isoMin(R.t0, p.t[i]) + ', ' + (c.during ? Math.max(0, Math.floor(t - p.t[i])) + ' s / ' : '') + p.dur[i] + ' s');
  };
  P._rsdPlay = function (g) {
    var self = this, R = g.rsd, w = g.win || root; if (!R) return;
    if (g.rsdAnim) { w.cancelAnimationFrame(g.rsdAnim); g.rsdAnim = 0; g.rsdPlay.textContent = '▶'; return; }
    var t = g.rsdLive || g.rsdT >= R.end - DAY ? R.from : g.rsdT, last = performance.now(); this._rsdLive(g, false);      // from 'now': from the start
    g.rsdPlay.textContent = '❚❚';
    (function step() {
      var now = performance.now();
      t += (now - last) / 1000 * g.rsdSpd.value * DAY; last = now;                            // speed and range may be changed meanwhile
      t = Math.max(t, R.from); self._rsdSetT(g, t);
      if (t < R.end) g.rsdAnim = w.requestAnimationFrame(step); else { g.rsdAnim = 0; g.rsdPlay.textContent = '▶'; }
    })(last);
  };
  // drawing: depth (exposure count) under everything else of the survey, then field outlines, then the current pointing
  P._rsdDraw = function (g, ctx, proj, w, h, R0, fov) {
    var R = g.rsd; if (!R || !(g.rsdOn.fields || g.rsdOn.depth)) return;
    var none = R.surveys.indexOf('NONE'), PJ = g.P, v0 = PJ.cull.v[0], v1 = PJ.cull.v[1], v2 = PJ.cull.v[2], t = g.rsdT;
    var vmin = PJ.mode === 'globe' ? Math.cos(Math.min(Math.PI / 2, Math.asin(Math.min(1, Math.hypot(w, h) / 2 / R0)) + 1.2 * D2R)) : -2;
    function quad(G, i, c) { var k = 12 * i, K = G.cvec, a = PJ.pve(K[k], K[k + 1], K[k + 2]), b = PJ.pve(K[k + 3], K[k + 4], K[k + 5]), d = PJ.pve(K[k + 6], K[k + 7], K[k + 8]), e = PJ.pve(K[k + 9], K[k + 10], K[k + 11]);
      if (!(a[2] && b[2] && d[2] && e[2]) || !PJ.quadOk([a, b, d, e])) return false; c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.lineTo(d[0], d[1]); c.lineTo(e[0], e[1]); c.lineTo(a[0], a[1]); return [Math.min(a[0], b[0], d[0], e[0]), Math.min(a[1], b[1], d[1], e[1]), Math.max(a[0], b[0], d[0], e[0]), Math.max(a[1], b[1], d[1], e[1])]; }
    function seen(G, i) { return G.vec[3 * i] * v0 + G.vec[3 * i + 1] * v1 + G.vec[3 * i + 2] * v2 >= vmin; }
    if (g.rsdOn.depth) {
      var sc = g.ro ? g.ro.rk : (fov > 60 ? 0.5 : 1) * (g.fast ? 0.5 : 1), W = Math.max(1, Math.round(w * sc)), H = Math.max(1, Math.round(h * sc));
      var oc = g.rsdCv || (g.rsdCv = document.createElement('canvas')); if (oc.width !== W || oc.height !== H) { oc.width = W; oc.height = H; }
      var o = oc.getContext('2d'); o.setTransform(1, 0, 0, 1, 0, 0); o.clearRect(0, 0, W, H); o.setTransform(sc, 0, 0, sc, 0, 0);
      o.globalCompositeOperation = 'lighter'; o.fillStyle = 'rgb(15,0,0)';
      var np = R.p.t.length, last = this._rsdPointingAt(g, t); last = last ? last.i : -1;
      if (fov > 12) {                                                                         // zoomed out: one quad per field, weighted by its pointings up to t
        var nf = R.f.id.length, fill = ['', 'rgb(15,0,0)', 'rgb(30,0,0)', 'rgb(45,0,0)', 'rgb(60,0,0)'];
        for (var j = 0; j < nf; j++) {
          var f0 = R.f.first[j]; if (f0 > last) continue;
          if (R.fsv[j] === R.ice || R.fsv[j] === none || !seen(R.fg, j)) continue;                // all surveys, whatever boxes are ticked
          var nd = Math.min(R.f.npoint[j], last - f0 + 1); if (nd <= 0) continue;
          o.fillStyle = fill[nd] || 'rgb(' + Math.min(255, 15 * nd) + ',0,0)'; o.beginPath(); if (quad(R.fg, j, o)) o.fill();
        }
      } else for (var i = 0; i <= last; i++) {                                             // pointings are sorted by time
        if (R.psv[i] === R.ice || R.psv[i] === none || !seen(R.pg, i)) continue;
        o.beginPath(); if (quad(R.pg, i, o)) o.fill();
      }
      var im = o.getImageData(0, 0, W, H), px = im.data;
      for (var k = 0; k < px.length; k += 4) {
        var n = Math.round(px[k] / 15); if (!n) { px[k + 3] = 0; continue; }
        var c = DEPTH_RGB[Math.min(16, n) - 1]; px[k] = c[0]; px[k + 1] = c[1]; px[k + 2] = c[2]; px[k + 3] = 165;
      }
      o.putImageData(im, 0, 0); o.globalCompositeOperation = 'source-over';
      ctx.save(); ctx.imageSmoothingEnabled = sc < 1; ctx.drawImage(oc, 0, 0, W, H, 0, 0, w, h); ctx.restore();
    }
    if (g.rsdOn.fields) {
      var nf = R.f.id.length, big = fov < 40, groups = {}, ctx0 = ctx, oc2 = null, dk = ctx.getTransform().a || 1;
      for (var j = 0; j < nf; j++) {
        var sv = R.fsv[j]; if (!R.son[sv] || !seen(R.fg, j)) continue;
        var done = R.ft[j] <= t; if (!done && !g.rsdOn.planned) continue;
        var key = sv * 2 + (done ? 1 : 0); (groups[key] = groups[key] || []).push(j);
      }
      // EWS below, EDS on it, Calibration on top; what is on top replaces what is below (no mixed colours), so this is drawn on a canvas of its own
      var keys = Object.keys(groups).sort(function (a, b) { return rsdRank(R.surveys[a >> 1]) - rsdRank(R.surveys[b >> 1]) || (a & 1) - (b & 1); }), dep = g.rsdOn.depth;
      var lyr = keys.length > 1 && !dep;
      if (lyr && ctx.vec) ctx.beginLayer();
      else if (lyr) {
        oc2 = g.rsdCv2 || (g.rsdCv2 = document.createElement('canvas')); var W2 = Math.round(w * dk), H2 = Math.round(h * dk); if (oc2.width !== W2 || oc2.height !== H2) { oc2.width = W2; oc2.height = H2; }
        ctx = oc2.getContext('2d'); ctx.setTransform(dk, 0, 0, dk, 0, 0); ctx.clearRect(0, 0, w, h); ctx.lineJoin = ctx0.lineJoin;
      }
      // a movie: where the ice age was observed again later, the later fields cover it fully (the ice age is cut out there); on the screen it stays on top.
      // Later: started after the ice age, of a survey drawn (with the depth map: of any survey, as in the map), observed by the date
      var iceCut = null, iceAt = null;
      if (isMovie(g) && R.ice >= 0 && groups[R.ice * 2 + 1]) {
        iceCut = []; for (j = 0; j < nf; j++) { var s2 = R.fsv[j]; if (R.ft[j] >= R.iceEnd && R.ft[j] <= t && s2 !== R.ice && s2 !== none && (dep || R.son[s2]) && seen(R.fg, j)) iceCut.push(j); }
        if (iceCut.length) { iceAt = g.rsdCv3 || (g.rsdCv3 = document.createElement('canvas')); var W3 = Math.round(w * dk), H3 = Math.round(h * dk); if (iceAt.width !== W3 || iceAt.height !== H3) { iceAt.width = W3; iceAt.height = H3; } } else iceCut = null;
      }
      function cut(c) { c.globalCompositeOperation = 'destination-out'; c.globalAlpha = 1; c.fillStyle = '#000'; c.beginPath(); iceCut.forEach(function (j) { quad(R.fg, j, c); }); c.fill(); c.globalCompositeOperation = 'source-over'; }
      keys.forEach(function (key, nk) {
        var sv = key >> 1, done = key & 1, col = RSD_COLORS[R.surveys[sv]] || '#9aa4ae', ctxS = ctx, cutHere = iceCut && done && sv === R.ice, ic;
        if (cutHere) {                                                                          // the ice age: on a canvas of its own, without the later fields, then put on the others
          ic = iceAt.getContext('2d'); ic.setTransform(dk, 0, 0, dk, 0, 0); ic.clearRect(0, 0, w, h); ic.lineJoin = ctx.lineJoin;
          if (lyr && nk) {                                                                      // what is below it is replaced, but not where it was observed again
            ic.fillStyle = '#000'; ic.beginPath(); groups[key].forEach(function (j) { quad(R.fg, j, ic); }); ic.fill(); cut(ic);
            ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.drawImage(iceAt, 0, 0, w, h); ctx.restore();
            ic.clearRect(0, 0, w, h);
          }
          ctx = ic; nk = 0;                                                                     // nk 0: nothing to replace on its own canvas
        }
        ctx.beginPath(); groups[key].forEach(function (j) { quad(R.fg, j, ctx); });
        if (lyr && nk && done) { ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000'; ctx.fill(); ctx.globalCompositeOperation = 'source-over'; }
        if (done && !dep) { ctx.globalAlpha = (big ? 0.28 : 0.45) + (R.surveys[sv] === 'WIDE_SURVEY' ? 0 : big ? 0.1 : 0.2); ctx.fillStyle = col; ctx.fill(); }
        if (done && dep && sv === R.ice) { ctx.globalAlpha = big ? 0.3 : 0.45; ctx.fillStyle = col; ctx.fill(); }      // not in the depth map: a veil over it
        ctx.globalAlpha = done ? (dep ? (big ? 0.6 : 0) : big ? 0.9 : 0.5) : 0.35; ctx.strokeStyle = col; ctx.lineWidth = 1; if (big || !done) ctx.stroke(); ctx.globalAlpha = 1;
        if (g.hlx === 'rsd-sv-' + svKey(R.surveys[sv])) { ctx.strokeStyle = HL_LINE; if (done) { ctx.fillStyle = HL_FILL; ctx.fill(); } if (big || !done) { ctx.globalAlpha = done ? 1 : 0.6; ctx.stroke(); ctx.globalAlpha = 1; } }
        if (cutHere) { cut(ctx); ctx = ctxS; ctx.drawImage(iceAt, 0, 0, w, h); }
      });
      if (oc2) { ctx = ctx0; ctx.drawImage(oc2, 0, 0, w, h); } else if (lyr) ctx.endLayer();
    }
    var c = g.rsdCur;                                                                          // where Euclid points at the date: bright, with a ring when zoomed out
    if (c && this._euclidOn(g)) {
      ctx.beginPath(); var ok = quad(R.pg, c.i, ctx), q = proj(R.pg.cen[2 * c.i], R.pg.cen[2 * c.i + 1]);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; if (ok) { ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fill(); ctx.stroke(); }
      var self2 = this, ic = euclidIcon(function () { self2._globeDraw(); });
      if (q[2]) { if (ic) { var iw = Math.max(18, Math.min(72, 0.55 * D2R * (g.P.R || g.st.R))), ih = iw * ic.height / ic.width; g.nowAt.push({ m: 'euclid', box: besideField(ctx, ic, q, ok || null, iw, ih, w, h), polys: [] }); } else { ctx.beginPath(); ctx.arc(q[0], q[1], 9, 0, 6.2832); ctx.stroke(); } }
    }
  };
  // hover: field under the pointer -> its text; readout: number of exposures at the position
  // special fields (SXDS, VVDS): their reference-survey footprints, filled when ticked, outlined when hovered in the list; a label when zoomed in
  P._specIdx = function (g) {
    var R = g.rsd; if (!R) return null; if (R.spec) return R.spec;
    var at = {}, sp = R.spec = {}; for (var i = 0; i < R.f.id.length; i++) at[R.f.id[i]] = i;
    Object.keys(SPECIAL).forEach(function (n) { sp[n] = SPECIAL[n].ids.map(function (id) { return at[id]; }).filter(function (i) { return i !== undefined; }); });
    R.specOf = {}; Object.keys(sp).forEach(function (n) { sp[n].forEach(function (i) { R.specOf[i] = n; }); });
    return sp;
  };
  P._specDraw = function (g, ctx, proj, fov) {
    var sp = this._specIdx(g); if (!sp || !g.ssel) return;
    var G = g.rsd.fg;
    Object.keys(SPECIAL).forEach(function (n) {
      var on = g.ssel[n], hl = g.hl === n; if (!on && !hl) return;
      var col = SPECIAL[n].col, cx = 0, cy = 0, m = 0; ctx.beginPath();
      sp[n].forEach(function (i) {
        var k = 8 * i, q = [0, 2, 4, 6].map(function (o) { return proj(G.cor[k + o], G.cor[k + o + 1]); });
        if (!q.every(function (p) { return p[2]; }) || !g.P.quadOk(q)) return;
        ctx.moveTo(q[0][0], q[0][1]); ctx.lineTo(q[1][0], q[1][1]); ctx.lineTo(q[2][0], q[2][1]); ctx.lineTo(q[3][0], q[3][1]); ctx.lineTo(q[0][0], q[0][1]);
        q.forEach(function (p) { cx += p[0]; cy += p[1]; m++; });
      });
      if (!m) return;
      ctx.globalAlpha = on ? 0.4 : 0.15; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = col; ctx.lineWidth = hl ? 2.5 : 1.5; ctx.stroke();
      if (fov < 30) { ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = '#e8eef5'; ctx.strokeStyle = '#05070acc'; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.textAlign = 'center'; var ly = cy / m - (fov < 6 ? 0 : 8); ctx.strokeText(n, cx / m, ly); ctx.fillText(n, cx / m, ly); ctx.textAlign = 'left'; ctx.lineJoin = 'miter'; }
    });
  };
  P._specHit = function (g, ra, dec) {
    var sp = this._specIdx(g); if (!sp || !g.ssel) return null;
    var R = g.rsd, hits = rsdAt(R.fg, R.fidx, ra, dec, function (i) { var n = R.specOf[i]; return n && g.ssel[n]; });
    if (!hits.length) return null;
    var i = hits[0], n = R.specOf[i];
    return n + ' · field ' + R.f.id[i] + ' · ' + R.f.npoint[i] + ' pointings · ' + (R.ft[i] <= g.rsdT ? 'observed ' : 'planned ') + isoDay(R.t0, R.ft[i]) + ' · no tiles yet';
  };
  // pointings covering (ra, dec), of all surveys whatever boxes are ticked: up to the date, and in the whole plan (SOPS slots are not observations)
  P._rsdCountAt = function (g, ra, dec) {
    var R = g.rsd; if (!R) return null; var t = g.rsdT, n = 0, tot = 0, none = R.surveys.indexOf('NONE');
    rsdAt(R.pg, R.pidx, ra, dec, function (i) { var s = R.psv[i]; return s !== none && s !== R.ice; }).forEach(function (i) { tot++; if (R.p.t[i] <= t) n++; });
    return { n: n, tot: tot };
  };
  P._rsdCountText = function (c) {
    if (!c || !c.tot) return '';
    return c.n + ' pointing' + (c.n === 1 ? '' : 's') + ' here' + (c.tot > c.n ? ' (' + c.tot + ' in the full plan)' : '');
  };
  P._rsdHit = function (g, ra, dec) {
    var R = g.rsd; if (!R) return null;
    var t = g.rsdT, none = R.surveys.indexOf('NONE'), hits = rsdAt(R.fg, R.fidx, ra, dec, function (i) { return R.son[R.fsv[i]] && (g.rsdOn.planned || R.ft[i] <= t); });
    var cnt = this._rsdCountText(this._rsdCountAt(g, ra, dec));
    if (!hits.length) return g.rsdOn.depth && cnt ? cnt : null;
    hits.sort(function (a, b) { return (rsdRank(R.surveys[R.fsv[b]]) - rsdRank(R.surveys[R.fsv[a]])) || (R.ft[a] - R.ft[b]); });   // what is on top first (Calibration, EDS, EWS), then the earliest
    var i = hits[0], s = R.surveys[R.f.survey[i]]; this._specIdx(g);
    if (R.fsv[i] === none) return R.otypes[R.f.otype[i]] === 'SOPS' ? 'SOPS; no observations' : (RSD_LABELS[s] || s) + ' · ' + R.otypes[R.f.otype[i]];
    return (R.specOf[i] ? R.specOf[i] + ' · ' : '') + (R.fsv[i] === R.ice ? 'Ice age · ' : '') + (RSD_LABELS[s] || s) + ' · field ' + R.f.id[i] + ' · ' + R.otypes[R.f.otype[i]] + ' · ' + (R.ft[i] <= t ? 'observed ' : 'planned ') + isoDay(R.t0, R.ft[i]) +
      (cnt ? ' · ' + cnt : '');
  };
  P._rsdDepthAt = function (g, ra, dec) {
    var c = g.rsdOn && g.rsdOn.depth && this._euclidOn(g) && this._rsdCountAt(g, ra, dec); return c ? c.n : null;         // the same count as in the tooltip
  };

  /* ---------------------------------------------------------------- public */
  P.on = function (name, fn) { (this._ev[name] = this._ev[name] || []).push(fn); return this; };
  P.off = function (name, fn) { var a = this._ev[name]; if (a) this._ev[name] = a.filter(function (f) { return f !== fn; }); return this; };
  // fly to a position (degrees); fov = width of the view in degrees (default: the current width)
  P.goTo = function (ra, dec, fov) {
    var g = this._gd, cur = g.P ? Math.min(180, g.P.fov) : 180;
    g.searched = true; this._globeGoTo(g, true, { ra: +ra, dec: +dec, fov: fov ? +fov : cur });
  };
  // view mode ('globe', 'twin', 'hammer') and coordinate frame ('eq', 'ecl', 'gal'); the centre of the view stays where it is, north of the frame is up.
  // A new frame turns the sky into its orientation in 0.5 s: st.lam / phi have their final values at once, st.turn is the rotation still to go
  P.view = function (o) {
    var g = this._gd, s = g.st; o = o || {};
    if (!o.mode && !o.frame) return { mode: g.mode, frame: g.frame };
    var self = this, f0 = g.frame, W = g.win || root, c = fromFrame(f0, s.lam * R2D, s.phi * R2D), c2 = g.st2 && fromFrame(f0, g.st2.lam * R2D, g.st2.phi * R2D), B0 = (g.Ps || []).map(function (p) { return p.basis; });
    if (o.frame && FRAMES[o.frame]) { if (o.frame !== g.frame) { g.preset = ''; if (g.presetSel) g.presetSel.value = ''; } g.frame = o.frame; }
    var m0 = g.mode; if (o.mode && MODES[o.mode]) g.mode = o.mode;
    if (g.frame !== f0) { W.cancelAnimationFrame(g._raf); if (c2) { c2 = toFrame(g.frame, c2[0], c2[1]); g.st2.lam = c2[0] * D2R; g.st2.phi = c2[1] * D2R; } }
    W.cancelAnimationFrame(g._turnRaf); s.turn = null; if (g.st2) g.st2.turn = null;
    var cf = toFrame(g.frame, c[0], c[1]); s.lam = cf[0] * D2R; s.phi = cf[1] * D2R; s.hy = 0;
    if (g.mode === 'hammer' && (m0 !== 'hammer' || o.frame)) { s.phi = 0; if (g.frame === 'gal') s.lam = 0; }   // all-sky map: equatorial aspect; galactic: centred on the Galactic centre
    if (g.mode !== m0 || g.mode !== 'globe') s.R = this._globeFitR(g);
    if (g.modeSel) { g.modeSel.value = g.mode; g.frameSel.value = g.frame; g.twinCtl.style.display = g.mode === 'twin' ? '' : 'none'; }
    if (g.mode === 'twin' && (g.link !== false || !g.st2)) g.st2 = { lam: (s.lam + Math.PI) % (2 * Math.PI), phi: -s.phi, R: s.R };
    if (g.st2) g.st2.R = s.R;
    var cw = g.cv.clientWidth, ch = g.cv.clientHeight, T = [];
    if (g.frame !== f0 && g.mode === m0 && cw && ch) this._globePasses(g, cw, ch).forEach(function (p, i) { var t = B0[i] && turnOf(p.basis, B0[i]); if (!t) return; if (g.frame !== 'eq') t.k = mul(FRAMES[g.frame].M, t.k); T.push([p.st, t, t.a]); });
    if (T.length) {
      T = T.filter(function (t) { return t[0] === s || t[0] === g.st2; });                     // a linked far side follows the left globe
      var t0 = performance.now(); (function step() {
        var u = Math.min(1, Math.max(0, (performance.now() - t0) / 500)), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        T.forEach(function (t) { t[1].a = t[2] * (1 - e); t[0].turn = u < 1 ? t[1] : null; });
        if (u < 1) g._turnRaf = W.requestAnimationFrame(step);
        self._globeDraw();
      })(t0);
    } else this._globeDraw();
    this._emit('view', { mode: g.mode, frame: g.frame });
    return { mode: g.mode, frame: g.frame };
  };
  // preset orientation: 'polar' (the nearer pole of the frame in the middle; front + back: north left, south right) or 'equatorial' (latitude 0 at the current
  // meridian; front + back: opposite sides); eased over 0.5 s, a drag or zoom stops it (they cancel g._raf)
  P.preset = function (name) {
    var self = this, g = this._gd, s = g.st, W = g.win || root; W.cancelAnimationFrame(g._raf);
    if (name !== 'polar' && name !== 'equatorial') return;
    var p1 = name === 'polar' ? (s.phi < 0 ? -Math.PI / 2 : Math.PI / 2) : 0, R1 = this._globeFitR(g);
    var p0 = s.phi, R0 = s.R, h0 = s.hy || 0, unl = g.mode === 'twin' && g.link === false;
    var q = unl ? (g.st2 = g.st2 || { lam: (s.lam + Math.PI) % (2 * Math.PI), phi: -s.phi, R: s.R }) : null;
    var q0 = q && { lam: q.lam, phi: q.phi }, ql1 = name === 'polar' ? s.lam : (s.lam + Math.PI) % (2 * Math.PI), qp1 = -p1;
    var dql = q ? ((ql1 - q0.lam + 3 * Math.PI) % (2 * Math.PI)) - Math.PI : 0;
    g.preset = name; if (g.presetSel) g.presetSel.value = name;
    var t0 = performance.now(), dur = 500;
    (function step() {
      var u = Math.min(1, Math.max(0, (performance.now() - t0) / dur)), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      s.phi = p0 + (p1 - p0) * e; s.R = R0 * Math.pow(R1 / R0, e); s.hy = h0 * (1 - e);
      if (q) { q.lam = q0.lam + dql * e; q.phi = q0.phi + (qp1 - q0.phi) * e; q.R = s.R; } else if (g.st2) g.st2.R = s.R;
      self._globeDraw();
      if (u < 1) g._raf = W.requestAnimationFrame(step);
    })(t0);
  };
  P.home = function () { this._globeGoTo(this._gd, true); };
  P.search = function (text) { var g = this._gd; g.q.value = text; this._globeSearch(g, text); };
  // tiles drawn in orange: { tile: id } | { tiles: [ids] } | { footprint: [[ra, dec], ...] } | null to clear
  P.highlight = function (h) {
    h = h || {}; var g = this._gd;
    this.opts.tile = h.tile != null ? h.tile : null; this.opts.tiles = h.tiles || null;
    g.footprint = h.footprint && h.footprint.length > 2 ? h.footprint : null; g.mos = undefined;
    if (g.footprint) { var c = centroid(g.footprint); g.here = { ra: c[0], dec: c[1] }; }
    this._legHere(g); this._globeDraw();
  };
  P.setLayer = function (name, on) {
    if (name === 'sz' || name === 'rm') name = 'cl';                                                          // SZ / X-ray clusters: part of the galaxy clusters
    if (name === 'con') name = 'stars';
    var g = this._gd, cb = g.root.querySelector('input[data-layer="' + name + '"]');
    if (!cb) throw new Error("Unknown layer '" + name + "'");
    if (cb.checked !== !!on) cb.click();
  };
  P.layers = function () { return Object.assign({}, this._gd.layers); };
  P.selection = function () { var g = this._gd; return { tile: g.sel ? g.sel.t[0] : null, lasso: g.ls && g.ls.ids ? g.ls.ids.slice() : [], lassoGroups: g.ls && g.ls.all ? g.ls.all.groups.map(function (x) { return { label: x.label, ids: x.ids.slice() }; }) : [] }; };

  // ---------------------------------------------------------------------------------------------------------------------------------------------------------
  // exports: the movie (rendered offline, frame by frame: WebCodecs -> MP4, or PNG frames for ffmpeg) and the PDF of the view (overlays as vectors, maps as images)
  // offline drawing: _globePaint draws into g.ro = { ctx, w, h, k, rk, vec, print, date, speed } in place of the screen canvas: w, h the view in CSS px (as on the
  // screen, so that the frame shows what the screen shows), k device px per CSS px, rk samples per CSS px of the raster layers (maps, depth, GW heat)
  var PEND = 0;                                                                             // data loads under way (dfetch, images): an offline frame waits for them
  function track(p) { PEND++; var d = false; function f() { if (!d) { d = true; PEND--; pendWake(); } } p.then(f, f); return p; }
  // wait until no data load is under way (or maxMs): woken by the loads themselves, not by polling with timers, which a hidden page slows to once a second
  // or even once a minute (a movie rendered in a background tab or window)
  var PW = [];
  function pendWake() { if (PEND) return; var L = PW; PW = []; L.forEach(function (f) { f(); }); }
  function settle(maxMs) {
    return new Promise(function (ok) { var fin = false; function go() { if (!fin) { fin = true; yieldTask().then(ok); } } if (!PEND) return go(); PW.push(go); setTimeout(go, maxMs); });
  }
  var YQ = [], YC = null;                                                                   // yield to the event loop; not throttled in a background tab like setTimeout
  function yieldTask() { return new Promise(function (ok) { if (!YC && typeof MessageChannel !== 'undefined') { YC = new MessageChannel(); YC.port1.onmessage = function () { var f = YQ.shift(); if (f) f(); }; } if (YC) { YQ.push(ok); YC.port2.postMessage(0); } else setTimeout(ok, 0); }); }
  function saveBlob(win, blob, name) {
    var d = (win || root).document, a = d.createElement('a'), u = URL.createObjectURL(blob); a.href = u; a.download = name; d.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
  }
  P._offPaint = function (g, O) { var keep = g.ro; g.ro = O; try { this._globePaint(); } finally { g.ro = keep; } };
  P._offRender = function (g, mk, paint) {                                                  // mk(): a fresh g.ro; drawn again while the drawing asked for data (at most 4 rounds)
    var self = this, O = mk(), n = 0; paint = paint || function (O1) { self._offPaint(g, O1); }; paint(O);
    return (function again() {
      if (!PEND || n++ >= 4) return Promise.resolve(O);
      return settle(30000).then(function () { O = mk(); paint(O); return again(); });
    })();
  };
  // the date of the frame, lower left on a dark box (light grey, bold, twice the size of the constellation names); with the time of day when the movie runs slower than a day per second
  P._dateDraw = function (g, ctx, w, h, O) {
    var R = g.rsd; if (!R || g.rsdT == null) return;
    var sp = O && O.speed != null ? O.speed : +g.rsdSpd.value, t = R.t0 + g.rsdT * 1000, txt = sp < 1 ? utcMin(t) : new Date(t).toISOString().slice(0, 10), fs = 22, pad = 7;
    ctx.save(); ctx.globalAlpha = 1; ctx.setLineDash([]); ctx.font = 'bold ' + fs + 'px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    var tw = ctx.measureText(txt).width, bw = tw + 2 * pad + 4, bh = fs + 2 * pad, x0 = 10, y0 = h - 10 - bh;
    ctx.fillStyle = 'rgba(5,7,10,.78)'; ctx.fillRect(x0, y0, bw, bh); ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, bw - 1, bh - 1);
    ctx.fillStyle = '#d3d8de'; ctx.fillText(txt, x0 + pad + 2, y0 + bh / 2 + 0.36 * fs); ctx.restore();
  };
  P._credDraw = function (g, ctx, w, h) {                                                   // the credit of the map shown: on the screen a line of the page, in an export on the image
    var bk = bgOn(g), BI = bk ? g.bg && g.bg[bk] && g.bg[bk].img && bk : g.layers.ebv && g.ebvImg && 'ebv'; if (!BI) return; var cr = BG[BI] || EBV_CREDIT;
    ctx.save(); ctx.globalAlpha = 1; ctx.font = '10px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = 'rgba(255,255,255,.63)';
    ctx.fillText(cr.credit + ', ' + cr.lic[0], w - 6, h - 6); ctx.restore();
  };

  // ---- colours for print: white paper, the lightness turned over (OKLab), hue kept; strokes and text a little more opaque
  var S2L = new Float32Array(256); for (var si = 0; si < 256; si++) { var sc0 = si / 255; S2L[si] = sc0 <= 0.04045 ? sc0 / 12.92 : Math.pow((sc0 + 0.055) / 1.055, 2.4); }
  var L2S = new Uint8Array(4097); for (si = 0; si <= 4096; si++) { var lx = si / 4096; L2S[si] = Math.round(255 * (lx <= 0.0031308 ? 12.92 * lx : 1.055 * Math.pow(lx, 1 / 2.4) - 0.055)); }
  var PRT = [0, 0, 0];
  function printRGB(r, gg, b) {                                                             // -> PRT = [r, g, b] for white paper
    var lr = S2L[r], lg = S2L[gg], lb = S2L[b];
    var l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb), m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb), s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    var L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    var L2 = Math.max(0, Math.min(1, (1 - L) / 0.88)), k = L2 < L ? Math.pow(L2 / Math.max(L, 1e-3), 0.35) : Math.max(0, Math.min(1, (L - 0.12) / 0.25)); A *= k; B *= k;   // OKLab L of the dark sky (< 0.12) -> paper white, without its tint; darker: a little less chroma, to stay in gamut
    var l2 = L2 + 0.3963377774 * A + 0.2158037573 * B, m2 = L2 - 0.1055613458 * A - 0.0638541728 * B, s2 = L2 - 0.0894841775 * A - 1.2914855480 * B; l2 *= l2 * l2; m2 *= m2 * m2; s2 *= s2 * s2;
    var o = [4.0767416621 * l2 - 3.3077115913 * m2 + 0.2309699292 * s2, -1.2684380046 * l2 + 2.6097574011 * m2 - 0.3413193965 * s2, -0.0041960863 * l2 - 0.7034186147 * m2 + 1.7076147010 * s2];
    for (var i = 0; i < 3; i++) PRT[i] = L2S[Math.round(4096 * Math.max(0, Math.min(1, o[i])))];
    return PRT;
  }
  function printPixels(d) { for (var i = 0; i < d.length; i += 4) { if (!d[i + 3]) continue; var c = printRGB(d[i], d[i + 1], d[i + 2]); d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; } }

  // ---- PDF: a recorder with the part of CanvasRenderingContext2D that the drawing code uses. Paths, fills, strokes and text become PDF operators,
  // images (maps, raster layers, icons) image XObjects. Layers (beginLayer / endLayer) take the place of the offscreen canvases of the screen: an erase
  // ('destination-out') in a layer puts a soft mask over what the layer has so far, so that only that is cut away, as on the screen
  var VEC = false;                                                                          // while the PDF is drawn: the paths are recorded (path2d)
  function VPath() { this.o = []; }
  VPath.prototype.moveTo = function (x, y) { this.o.push(['moveTo', x, y]); };
  VPath.prototype.lineTo = function (x, y) { this.o.push(['lineTo', x, y]); };
  VPath.prototype.closePath = function () { this.o.push(['closePath']); };
  VPath.prototype.rect = function (x, y, w, h) { this.o.push(['rect', x, y, w, h]); };
  VPath.prototype.arc = function () { this.o.push(['arc'].concat([].slice.call(arguments))); };
  VPath.prototype.ellipse = function () { this.o.push(['ellipse'].concat([].slice.call(arguments))); };
  VPath.prototype.addPath = function (p) { if (p && p.o) this.o = this.o.concat(p.o); };
  function path2d() { return VEC ? new VPath() : new Path2D(); }
  function PB(M) { this.M = M; this.s = []; this.cur = null; this.st = null; }              // path builder: user space -> page (canvas CSS px), segments m l c h
  PB.prototype.t = function (x, y) { var M = this.M; return [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]; };
  PB.prototype.moveTo = function (x, y) { var p = this.t(x, y); this.s.push(['m', p[0], p[1]]); this.cur = this.st = [x, y]; };
  PB.prototype.lineTo = function (x, y) { if (!this.cur) { this.moveTo(x, y); return; } var p = this.t(x, y); this.s.push(['l', p[0], p[1]]); this.cur = [x, y]; };
  PB.prototype.closePath = function () { if (this.cur) { this.s.push(['h']); this.cur = this.st; } };
  PB.prototype.rect = function (x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); };
  PB.prototype.arc = function (x, y, r, a0, a1, ccw) { this.ellipse(x, y, r, r, 0, a0, a1, ccw); };
  PB.prototype.ellipse = function (x, y, rx, ry, rot, a0, a1, ccw) {
    var T = 2 * Math.PI, d = a1 - a0;
    if (!ccw) { if (d >= T) d = T; else { d %= T; if (d < 0) d += T; } } else { if (-d >= T) d = -T; else { d %= T; if (d > 0) d -= T; } }
    var cr = Math.cos(rot), sr = Math.sin(rot);
    function pt(a) { var u = rx * Math.cos(a), v = ry * Math.sin(a); return [x + u * cr - v * sr, y + u * sr + v * cr]; }
    function dv(a) { var u = -rx * Math.sin(a), v = ry * Math.cos(a); return [u * cr - v * sr, u * sr + v * cr]; }
    var p0 = pt(a0); if (this.cur) this.lineTo(p0[0], p0[1]); else this.moveTo(p0[0], p0[1]);
    var n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 2) - 1e-9)), th = d / n, k = 4 / 3 * Math.tan(th / 4);
    for (var i = 0; i < n; i++) {
      var t0 = a0 + i * th, t1 = t0 + th, q0 = pt(t0), q1 = pt(t1), e0 = dv(t0), e1 = dv(t1);
      var c1 = this.t(q0[0] + k * e0[0], q0[1] + k * e0[1]), c2 = this.t(q1[0] - k * e1[0], q1[1] - k * e1[1]), c3 = this.t(q1[0], q1[1]);
      this.s.push(['c', c1[0], c1[1], c2[0], c2[1], c3[0], c3[1]]);
    }
    this.cur = pt(a0 + d);
  };
  function fmtN(v) { var s = (Math.round(v * 100) / 100).toString(); return s === '-0' ? '0' : s; }
  function pathOps(S) {
    var o = []; S.forEach(function (q) { o.push(q[0] === 'h' ? 'h' : q.slice(1).map(fmtN).join(' ') + ' ' + q[0]); }); return o.join('\n');
  }
  var WIN = { 0x20ac: 128, 0x201a: 130, 0x192: 131, 0x201e: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x2c6: 136, 0x2030: 137, 0x160: 138, 0x2039: 139, 0x152: 140, 0x17d: 142,
    0x2018: 145, 0x2019: 146, 0x201c: 147, 0x201d: 148, 0x2022: 149, 0x2013: 150, 0x2014: 151, 0x2dc: 152, 0x2122: 153, 0x161: 154, 0x203a: 155, 0x153: 156, 0x17e: 158, 0x178: 159,
    0x2212: 45, 0x2032: 39, 0x2033: 34, 0x2009: 32, 0x202f: 32, 0x2002: 32, 0x2003: 32 };
  function winHex(t) { var o = ''; for (var i = 0; i < t.length; i++) { var c = t.charCodeAt(i), b = c < 128 && c >= 32 ? c : c >= 160 && c < 256 ? c : WIN[c] || 63; o += (b < 16 ? '0' : '') + b.toString(16); } return '<' + o + '>'; }
  var MCX = null;                                                                           // for text widths: Arial has the widths of Helvetica, the font of the PDF
  function vfont(f) { var b = /\b(bold|[6-9]00)\b/.test(f), m = /(\d+(?:\.\d+)?)px/.exec(f); return { bold: b, size: m ? +m[1] : 10 }; }
  function VecCtx(w, h, print) {
    this.vec = true; this.w = w; this.h = h; this.print = !!print; this.canvas = { width: w, height: h }; this.layer = 0;
    this.buf = []; this.bufs = []; this.res = { gs: {}, im: [], fm: [], mk: [] }; this.stk = [];
    this.S = { M: [1, 0, 0, 1, 0, 0], fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic',
      lineJoin: 'miter', lineCap: 'butt', dash: [], globalCompositeOperation: 'source-over', imageSmoothingEnabled: true };
    this.pb = new PB(this.S.M); this.cc = {};
  }
  ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font', 'textAlign', 'textBaseline', 'lineJoin', 'lineCap', 'globalCompositeOperation', 'imageSmoothingEnabled'].forEach(function (k) {
    Object.defineProperty(VecCtx.prototype, k, { get: function () { return this.S[k]; }, set: function (v) { this.S[k] = v; } });
  });
  var VC = VecCtx.prototype;
  VC.save = function () { this.stk.push(Object.assign({}, this.S, { M: this.S.M.slice(), dash: this.S.dash.slice() })); this.buf.push('q'); };
  VC.restore = function () { if (!this.stk.length) return; this.S = this.stk.pop(); this.buf.push('Q'); };
  VC.setTransform = function (a, b, c, d, e, f) { this.S.M = a && a.a != null ? [a.a, a.b, a.c, a.d, a.e, a.f] : [a, b, c, d, e, f]; };
  VC.getTransform = function () { var M = this.S.M; return { a: M[0], b: M[1], c: M[2], d: M[3], e: M[4], f: M[5] }; };
  VC.setLineDash = function (d) { this.S.dash = (d || []).slice(); };
  VC.getLineDash = function () { return this.S.dash.slice(); };
  VC.beginPath = function () { this.pb = new PB(this.S.M); };
  ['moveTo', 'lineTo', 'closePath', 'rect', 'arc', 'ellipse'].forEach(function (k) { VC[k] = function () { this.pb.M = this.S.M; PB.prototype[k].apply(this.pb, arguments); }; });
  VC._segs = function (p) { if (!(p instanceof VPath)) return this.pb.s; var b = new PB(this.S.M); p.o.forEach(function (q) { b[q[0]].apply(b, q.slice(1)); }); return b.s; };
  VC._col = function (st, stroke) {                                                         // -> [r, g, b, a] (sRGB 0..255, alpha with globalAlpha), print colours applied
    var c = this.cc[st];
    if (!c) {
      if (!MCX) MCX = document.createElement('canvas').getContext('2d');
      MCX.fillStyle = '#000'; MCX.fillStyle = st; var s = MCX.fillStyle, m;
      if (s[0] === '#') c = [parseInt(s.substr(1, 2), 16), parseInt(s.substr(3, 2), 16), parseInt(s.substr(5, 2), 16), 1];
      else if ((m = /rgba?\(([^)]+)\)/.exec(s))) { var v = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number); c = [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; }
      else c = [0, 0, 0, 1];
      if (this.print) { var q = printRGB(c[0], c[1], c[2]); c = [q[0], q[1], q[2], c[3]]; }
      this.cc[st] = c;
    }
    var a = c[3] * this.S.globalAlpha; if (this.print && stroke) a = 1 - Math.pow(1 - a, 1.5);
    return [c[0], c[1], c[2], a];
  };
  VC._gs = function (fa, sa) {                                                              // ExtGState for these alphas -> name
    var k = 'G' + Math.round(fa * 1000) + '_' + Math.round(sa * 1000); if (!this.res.gs[k]) this.res.gs[k] = '<< /Type /ExtGState /ca ' + fmtN(Math.round(fa * 1000) / 1000) + ' /CA ' + fmtN(Math.round(sa * 1000) / 1000) + ' >>'; return k;
  };
  function rgbOp(c, op) { return [c[0], c[1], c[2]].map(function (v) { return fmtN(Math.round(v / 255 * 1000) / 1000); }).join(' ') + ' ' + op; }
  VC._scale = function () { var M = this.S.M; return Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1; };
  VC._lineOps = function () {
    var s = this._scale(), o = [fmtN(this.S.lineWidth * s) + ' w', ({ round: 1, bevel: 2 })[this.S.lineJoin] || 0, 'j', ({ round: 1, square: 2 })[this.S.lineCap] || 0, 'J'];
    o = [o[0], o[1] + ' ' + o[2], o[3] + ' ' + o[4]]; o.push('[' + this.S.dash.map(function (d) { return fmtN(d * s); }).join(' ') + '] 0 d'); return o.join(' ');
  };
  VC.fill = function (a, b) {
    var S = this._segs(a), rule = typeof a === 'string' ? a : b; if (!S.length) return;
    if (this.S.globalCompositeOperation === 'destination-out') { this._erase(S, rule); return; }
    var c = this._col(this.S.fillStyle, false); if (c[3] <= 0.001) return;
    this.buf.push('q /' + this._gs(c[3], 1) + ' gs ' + rgbOp(c, 'rg') + '\n' + pathOps(S) + '\n' + (rule === 'evenodd' ? 'f*' : 'f') + ' Q');
  };
  VC.stroke = function (a) {
    var S = this._segs(a); if (!S.length || this.S.globalCompositeOperation === 'destination-out') return;
    var c = this._col(this.S.strokeStyle, true); if (c[3] <= 0.001 || !(this.S.lineWidth > 0)) return;
    this.buf.push('q /' + this._gs(1, c[3]) + ' gs ' + rgbOp(c, 'RG') + ' ' + this._lineOps() + '\n' + pathOps(S) + '\nS Q');
  };
  VC.clip = function (a, b) { var S = this._segs(a), rule = typeof a === 'string' ? a : b; this.buf.push(pathOps(S) + '\n' + (rule === 'evenodd' ? 'W*' : 'W') + ' n'); };
  VC.fillRect = function (x, y, w, h) { var p = new VPath(); p.rect(x, y, w, h); this.fill(p); };
  VC.strokeRect = function (x, y, w, h) { var p = new VPath(); p.rect(x, y, w, h); this.stroke(p); };
  VC.clearRect = function () { };
  VC.measureText = function (t) { if (!MCX) MCX = document.createElement('canvas').getContext('2d'); var f = vfont(this.S.font); MCX.font = (f.bold ? 'bold ' : '') + f.size + 'px Arial, Helvetica, sans-serif'; return MCX.measureText(t); };
  VC._text = function (t, x, y, stroke) {
    t = String(t); var f = vfont(this.S.font), wd = this.measureText(t).width, al = this.S.textAlign, bl = this.S.textBaseline, sz = f.size;
    var dx = al === 'center' ? -wd / 2 : al === 'right' || al === 'end' ? -wd : 0, dy = bl === 'middle' ? 0.3465 * sz : bl === 'top' ? 0.905 * sz : bl === 'hanging' ? 0.8 * sz : bl === 'bottom' || bl === 'ideographic' ? -0.212 * sz : 0;
    var c = this._col(stroke ? this.S.strokeStyle : this.S.fillStyle, true); if (c[3] <= 0.001) return; var M = this.S.M;
    this.buf.push('q ' + M.map(fmtN).join(' ') + ' cm /' + (stroke ? this._gs(1, c[3]) : this._gs(c[3], 1)) + ' gs ' + (stroke ? rgbOp(c, 'RG') + ' ' + fmtN(this.S.lineWidth) + ' w 1 j' : rgbOp(c, 'rg')) +
      ' BT /' + (f.bold ? 'F2' : 'F1') + ' ' + fmtN(sz) + ' Tf ' + (stroke ? '1' : '0') + ' Tr 1 0 0 -1 ' + fmtN(x + dx) + ' ' + fmtN(y + dy) + ' Tm ' + winHex(t) + ' Tj ET Q');
  };
  VC.fillText = function (t, x, y) { this._text(t, x, y, false); };
  VC.strokeText = function (t, x, y) { this._text(t, x, y, true); };
  VC.drawImage = function (img) {
    var a = arguments, iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, sx = 0, sy = 0, sw = iw, sh = ih, dx, dy, dw, dh;
    if (a.length === 3) { dx = a[1]; dy = a[2]; dw = iw; dh = ih; } else if (a.length === 5) { dx = a[1]; dy = a[2]; dw = a[3]; dh = a[4]; } else { sx = a[1]; sy = a[2]; sw = a[3]; sh = a[4]; dx = a[5]; dy = a[6]; dw = a[7]; dh = a[8]; }
    if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return;
    var pic = !(img.getContext), s = this._scale(), cw = pic ? Math.min(1024, Math.round(dw * s * 4)) : Math.round(sw), ch = pic ? Math.min(1024, Math.round(dh * s * 4)) : Math.round(sh);      // icons: drawn anew, four times finer
    var c = document.createElement('canvas'); c.width = Math.max(1, cw); c.height = Math.max(1, ch); var x = c.getContext('2d'); x.imageSmoothingEnabled = true; x.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    var id = x.getImageData(0, 0, c.width, c.height); if (this.print && !pic) printPixels(id.data);
    var n = 'I' + this.res.im.length; this.res.im.push({ w: c.width, h: c.height, d: id.data, smooth: this.S.imageSmoothingEnabled !== false || pic });
    var ga = this.S.globalAlpha, M = this.S.M;
    this.buf.push('q /' + this._gs(ga, ga) + ' gs ' + M.map(fmtN).join(' ') + ' cm ' + [dw, 0, 0, -dh, dx, dy + dh].map(fmtN).join(' ') + ' cm /' + n + ' Do Q');
  };
  VC.beginLayer = function () { this.bufs.push(this.buf); this.buf = []; this.layer++; };
  VC.endLayer = function () { var b = this.buf; this.buf = this.bufs.pop(); this.layer--; if (b.length) this.buf.push('q\n' + b.join('\n') + '\nQ'); };
  VC._erase = function (S, rule) {                                                          // what the layer has so far, under a soft mask that is black where S is
    if (!this.layer || !this.buf.length) return;
    var f = 'X' + this.res.fm.length; this.res.fm.push(this.buf.join('\n'));
    var m = 'M' + this.res.mk.length; this.res.mk.push('1 1 1 rg ' + [-this.w, -this.h, 3 * this.w, 3 * this.h].map(fmtN).join(' ') + ' re f 0 0 0 rg\n' + pathOps(S) + '\n' + (rule === 'evenodd' ? 'f*' : 'f'));
    this.buf = ['q /' + m + ' gs /' + f + ' Do Q'];
  };
  function deflate(u8) { return new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }
  function jpeg(w, h, d) {                                                                  // RGB of an RGBA image as JPEG (the alpha goes into a mask of its own)
    var c = document.createElement('canvas'); c.width = w; c.height = h; var x = c.getContext('2d'), id = x.createImageData(w, h), o = id.data;
    for (var i = 0; i < d.length; i += 4) { o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = d[i + 2]; o[i + 3] = 255; }
    x.putImageData(id, 0, 0); return new Promise(function (ok) { c.toBlob(function (b) { b.arrayBuffer().then(function (a) { ok(new Uint8Array(a)); }); }, 'image/jpeg', 0.92); });
  }
  VC.pdf = function (meta) {                                                                // -> promise of a Blob
    var self = this, W = this.w, H = this.h, R = this.res, objs = [], te = new TextEncoder();
    function add(o) { objs.push(o); return objs.length; }                                   // o: string, or { dict, data (Uint8Array | promise) }
    var cat = add(null), pages = add(null), page = add(null), resO = add(null), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    var bbox = '/BBox [' + [-W, -H, 2 * W, 2 * H].map(fmtN).join(' ') + ']', xo = [], gsx = [];
    R.im.forEach(function (I, i) {
      var n = I.w * I.h, rgb, alpha = new Uint8Array(n), op = true, big = n > 250000;
      for (var k = 0; k < n; k++) { alpha[k] = I.d[4 * k + 3]; if (alpha[k] !== 255) op = false; }
      var sm = op ? 0 : add({ dict: '/Type /XObject /Subtype /Image /Width ' + I.w + ' /Height ' + I.h + ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode' + (I.smooth ? ' /Interpolate true' : ''), data: deflate(alpha) });
      if (big) rgb = jpeg(I.w, I.h, I.d); else { var r = new Uint8Array(3 * n); for (k = 0; k < n; k++) { r[3 * k] = I.d[4 * k]; r[3 * k + 1] = I.d[4 * k + 1]; r[3 * k + 2] = I.d[4 * k + 2]; } rgb = deflate(r); }
      xo.push('/I' + i + ' ' + add({ dict: '/Type /XObject /Subtype /Image /Width ' + I.w + ' /Height ' + I.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ' + (big ? '/DCTDecode' : '/FlateDecode') + (I.smooth ? ' /Interpolate true' : '') + (sm ? ' /SMask ' + sm + ' 0 R' : ''), data: rgb }) + ' 0 R');
    });
    R.fm.forEach(function (s, i) { xo.push('/X' + i + ' ' + add({ dict: '/Type /XObject /Subtype /Form ' + bbox + ' /Resources ' + resO + ' 0 R', data: deflate(te.encode(s)) }) + ' 0 R'); });
    R.mk.forEach(function (s, i) {
      var g0 = add({ dict: '/Type /XObject /Subtype /Form ' + bbox + ' /Group << /S /Transparency /CS /DeviceRGB >> /Resources << >>', data: deflate(te.encode(s)) });
      gsx.push('/M' + i + ' << /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G ' + g0 + ' 0 R >> >>');
    });
    Object.keys(R.gs).forEach(function (k) { gsx.push('/' + k + ' ' + R.gs[k]); });
    objs[resO - 1] = '<< /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >> /ExtGState << ' + gsx.join(' ') + ' >> /XObject << ' + xo.join(' ') + ' >> >>';
    var body = '1 0 0 -1 0 ' + fmtN(H) + ' cm\n' + this.buf.join('\n');                     // canvas space: y down
    var cont = add({ dict: '', data: deflate(te.encode(body)) });
    objs[cat - 1] = '<< /Type /Catalog /Pages ' + pages + ' 0 R >>';
    objs[pages - 1] = '<< /Type /Pages /Kids [' + page + ' 0 R] /Count 1 >>';
    objs[page - 1] = '<< /Type /Page /Parent ' + pages + ' 0 R /MediaBox [0 0 ' + fmtN(W) + ' ' + fmtN(H) + '] /Resources ' + resO + ' 0 R /Contents ' + cont + ' 0 R /Group << /S /Transparency /CS /DeviceRGB >> >>';
    var info = add('<< /Producer (eusurvey.js) /Title ' + winHex(meta && meta.title || 'Space survey viewer') + ' /CreationDate (D:' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z) >>');
    return Promise.all(objs.map(function (o) { return o && o.data ? Promise.resolve(o.data).then(function (d) { return { dict: o.dict, data: d }; }) : o; })).then(function (L) {
      var parts = [], off = 0, xref = [];
      function put(x) { var b = typeof x === 'string' ? te.encode(x) : x; parts.push(b); off += b.length; }
      put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'.replace(/[\u0080-\u00ff]/g, 'x'));
      L.forEach(function (o, i) {
        xref.push(off); put((i + 1) + ' 0 obj\n');
        if (typeof o === 'string') put(o + '\n'); else { put('<< ' + o.dict + ' /Filter /FlateDecode'.slice(o.dict.indexOf('/Filter') >= 0 ? 99 : 0) + ' /Length ' + o.data.length + ' >>\nstream\n'); put(o.data); put('\nendstream\n'); }
        put('endobj\n');
      });
      var x0 = off; put('xref\n0 ' + (L.length + 1) + '\n0000000000 65535 f \n' + xref.map(function (v) { return ('000000000' + v).slice(-10) + ' 00000 n \n'; }).join(''));
      put('trailer\n<< /Size ' + (L.length + 1) + ' /Root ' + cat + ' 0 R /Info ' + info + ' 0 R >>\nstartxref\n' + x0 + '\n%%EOF\n');
      return new Blob(parts, { type: 'application/pdf' });
    });
  };
  var PDF_RK = 2.5;                                                                         // samples of the maps per point of the page (180 dpi)
  P._pdf = function (print) {
    var g = this._gd, self = this, w = g.cv.clientWidth, h = g.cv.clientHeight; if (!w || !h || g.pdfBusy) return; g.pdfBusy = true;
    var showDate = !!(g.rsd && !g.rsdLive), V = null; g.hint.textContent = 'Making the PDF …';
    function mk() { V = new VecCtx(w, h, print); return { ctx: V, w: w, h: h, k: 1, rk: PDF_RK, vec: true, print: print, date: showDate }; }
    function paintVec(O) { VEC = true; try { self._offPaint(g, O); } finally { VEC = false; } }
    this._offRender(g, mk, paintVec).then(function () { return V.pdf({ title: 'Space survey viewer' }); }).then(function (b) {
      var d = g.rsd && g.rsdT != null ? new Date(g.rsd.t0 + g.rsdT * 1000) : new Date();
      saveBlob(g.win, b, 'survey_view_' + d.toISOString().slice(0, 10) + (print ? '_print' : '') + '.pdf'); g.hint.textContent = 'PDF saved (' + (b.size / 1048576).toFixed(1) + ' MB)';
    }).catch(function (e) { g.hint.textContent = 'PDF failed: ' + e.message; if (root.console) console.error(e); }).then(function () {
      g.pdfBusy = false; setTimeout(function () { if (/^PDF /.test(g.hint.textContent)) g.hint.textContent = g._hint0; }, 6000); self._globeDraw();
    });
  };

  // ---- MP4: one video track (H.264 or VP9) with all samples in one chunk, the index (moov) in front so that it plays while it loads
  function mp4(o) {                                                                         // o: { type: 'avc1' | 'vp09', cfg: avcC / vpcC payload, w, h, fps, s: [{ d, key }] } -> Blob
    var TS = 90000, dt = Math.round(TS / o.fps), n = o.s.length, i;
    function u32(v) { return [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255]; }
    function u16(v) { return [v >> 8 & 255, v & 255]; }
    function u64(v) { return u32(Math.floor(v / 4294967296)).concat(u32(v >>> 0)); }
    function str(s) { return s.split('').map(function (c) { return c.charCodeAt(0); }); }
    function z(k) { var a = []; for (var j = 0; j < k; j++) a.push(0); return a; }
    function box(t, parts) { var len = 8; parts.forEach(function (p) { len += p.length; }); var b = new Uint8Array(len), q = 8; b.set(u32(len), 0); b.set(str(t), 4); parts.forEach(function (p) { b.set(p, q); q += p.length; }); return b; }
    function full(t, v, f, parts) { return box(t, [[v, f >> 16 & 255, f >> 8 & 255, f & 255]].concat(parts)); }
    var MAT = [].concat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)), msDur = Math.round(n * 1000 / o.fps);
    var sizes = [], keys = []; for (i = 0; i < n; i++) { sizes = sizes.concat(u32(o.s[i].d.length)); if (o.s[i].key) keys = keys.concat(u32(i + 1)); }
    // the samples in decode order (as the encoder gave them); B-frames are shown in another order: ctts = presentation - decode time, shifted to be >= 0,
    // and an edit list that takes the shift away again, so that the first frame is shown at 0
    var off = o.s.map(function (s, k) { return Math.round(s.ts * TS / 1e6) - k * dt; }), sh = Math.max(0, -Math.min.apply(null, off)), ct = [], ne = 0;
    for (i = 0; i < n; i++) { var v = off[i] + sh; if (ne && ct[ct.length - 1][1] === v) ct[ct.length - 1][0]++; else { ct.push([1, v]); ne++; } }
    var reo = ct.some(function (c) { return c[1] !== 0; }), ctts = [];
    ct.forEach(function (c) { ctts = ctts.concat(u32(c[0]), u32(c[1])); });
    var entry = box(o.type, [z(6), u16(1), z(16), u16(o.w), u16(o.h), u32(0x480000), u32(0x480000), u32(0), u16(1), z(32), u16(0x18), u16(0xffff), o.type === 'avc1' ? box('avcC', [o.cfg]) : full('vpcC', 1, 0, [o.cfg])]);
    function moov(off0) {
      var stbl = box('stbl', [full('stsd', 0, 0, [u32(1), entry]), full('stts', 0, 0, [u32(1), u32(n), u32(dt)])].concat(reo ? [full('ctts', 0, 0, [u32(ne), ctts])] : [], [full('stss', 0, 0, [u32(keys.length / 4), keys]),
        full('stsc', 0, 0, [u32(1), u32(1), u32(n), u32(1)]), full('stsz', 0, 0, [u32(0), u32(n), sizes]), full('co64', 0, 0, [u32(1), u64(off0)])]));
      var minf = box('minf', [full('vmhd', 0, 1, [z(8)]), box('dinf', [full('dref', 0, 0, [u32(1), full('url ', 0, 1, [])])]), stbl]);
      var mdia = box('mdia', [full('mdhd', 0, 0, [u32(0), u32(0), u32(TS), u32(n * dt), u16(0x55c4), u16(0)]), full('hdlr', 0, 0, [u32(0), str('vide'), z(12), str('VideoHandler'), [0]]), minf]);
      var tkhd = full('tkhd', 0, 3, [u32(0), u32(0), u32(1), u32(0), u32(msDur), z(8), u16(0), u16(0), u16(0), u16(0), MAT, u32(o.w * 65536), u32(o.h * 65536)]);
      return box('moov', [full('mvhd', 0, 0, [u32(0), u32(0), u32(1000), u32(msDur), u32(0x10000), u16(0x100), z(10), MAT, z(24), u32(2)]), box('trak', [tkhd].concat(sh ? [box('edts', [full('elst', 0, 0, [u32(1), u32(msDur), u32(sh), u16(1), u16(0)])])] : [], [mdia]))]);
    }
    var ftyp = box('ftyp', [str('isom'), u32(512), str('isom'), str('iso2'), str(o.type === 'avc1' ? 'avc1' : 'iso6'), str('mp41')]);
    var size = 16; o.s.forEach(function (s) { size += s.d.length; });
    var mv = moov(0); mv = moov(ftyp.length + mv.length + 16);
    var mdat = new Uint8Array([].concat(u32(1), str('mdat'), u64(size)));
    return new Blob([ftyp, mv, mdat].concat(o.s.map(function (s) { return s.d; })), { type: 'video/mp4' });
  }
  function avcMerge(L) {                                                                    // avcC records -> one with every distinct SPS and PPS (an encoder may send new ones later)
    var sps = [], pps = [], key = {}, tail = null;
    function hex(a) { return Array.prototype.map.call(a, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''); }
    L.forEach(function (c) {
      var p = 6, ns = c[5] & 31, k, len, u;
      for (k = 0; k < ns; k++) { len = c[p] << 8 | c[p + 1]; u = c.subarray(p + 2, p + 2 + len); if (!key['s' + hex(u)]) { key['s' + hex(u)] = 1; sps.push(u); } p += 2 + len; }
      var np = c[p++]; for (k = 0; k < np; k++) { len = c[p] << 8 | c[p + 1]; u = c.subarray(p + 2, p + 2 + len); if (!key['p' + hex(u)]) { key['p' + hex(u)] = 1; pps.push(u); } p += 2 + len; }
      if (!tail) tail = c.subarray(p);                                                      // High profile: chroma format, bit depths, SPS extensions
    });
    var o = [L[0][0], L[0][1], L[0][2], L[0][3], L[0][4], 0xe0 | sps.length];
    sps.forEach(function (u) { o.push(u.length >> 8, u.length & 255); o.push.apply(o, u); });
    o.push(pps.length); pps.forEach(function (u) { o.push(u.length >> 8, u.length & 255); o.push.apply(o, u); });
    o.push.apply(o, tail || []); return new Uint8Array(o);
  }
  // ---- ZIP (stored, the PNG frames are compressed already)
  var CRC = null;
  function crc32(u8) {
    if (!CRC) { CRC = new Int32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; } }
    var x = -1; for (var i = 0; i < u8.length; i++) x = CRC[(x ^ u8[i]) & 255] ^ (x >>> 8); return (x ^ -1) >>> 0;
  }
  function zipBlob(files) {                                                                 // files: [{ name, blob, crc, size }]
    var parts = [], cd = [], off = 0, te = new TextEncoder();
    function le(v, k) { var a = []; for (var i = 0; i < k; i++) { a.push(v & 255); v = Math.floor(v / 256); } return a; }
    files.forEach(function (f) {
      var nm = te.encode(f.name), h = new Uint8Array([].concat(le(0x04034b50, 4), le(20, 2), le(0, 2), le(0, 2), le(0, 2), le(0x21, 2), le(f.crc, 4), le(f.size, 4), le(f.size, 4), le(nm.length, 2), le(0, 2)));
      parts.push(h, nm, f.blob);
      cd.push(new Uint8Array([].concat(le(0x02014b50, 4), le(20, 2), le(20, 2), le(0, 2), le(0, 2), le(0, 2), le(0x21, 2), le(f.crc, 4), le(f.size, 4), le(f.size, 4), le(nm.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(off, 4))), nm);
      off += h.length + nm.length + f.size;
    });
    var cs = 0; cd.forEach(function (b) { cs += b.length; });
    return new Blob(parts.concat(cd, [new Uint8Array([].concat(le(0x06054b50, 4), le(0, 2), le(0, 2), le(files.length, 2), le(files.length, 2), le(cs, 4), le(off, 4), le(0, 2)))]), { type: 'application/zip' });
  }
  // the first codec of the format that this browser can encode at this size
  function pickCodec(fmt, w, h, fps, bps) {
    if (typeof VideoEncoder === 'undefined') return Promise.resolve(null);
    var mbs = Math.ceil(w / 16) * Math.ceil(h / 16), L = [];
    if (fmt === 'avc') {
      var lev = [[0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920]].filter(function (l) { return mbs <= l[1] && mbs * fps <= l[2]; });
      lev.slice(0, 2).forEach(function (l) { var x = ('0' + l[0].toString(16)).slice(-2); ['avc1.6400', 'avc1.4d00', 'avc1.4200'].forEach(function (p) { L.push(p + x); }); });
    } else {
      [[31, 1280 * 720], [40, 2048 * 1088], [41, 2048 * 1088], [50, 4096 * 2176], [51, 4096 * 2176], [60, 8192 * 4352]].filter(function (l) { return w * h <= l[1]; }).slice(0, 2).forEach(function (l) { L.push('vp09.00.' + l[0] + '.08'); });
    }
    return (function next(i) {
      if (i >= L.length) return null;
      var cfg = { codec: L[i], width: w, height: h, bitrate: bps, framerate: fps, latencyMode: 'quality' }; if (fmt === 'avc') cfg.avc = { format: 'avc' };
      return VideoEncoder.isConfigSupported(cfg).then(function (r) { return r.supported ? cfg : next(i + 1); }, function () { return next(i + 1); });
    })(0);
  }
  var MV_H = [[720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '2160p (4K)']], MV_FPS = [24, 25, 30, 50, 60], MV_MBPS = [4, 8, 12, 20, 30, 50, 80];
  P._mvUI = function (g) {                                                                  // the panel of the movie: over the globe, opened from the button by the slider
    var self = this, p = g.mv = el('div', 'eus-mv', g.body); p.style.display = 'none';
    var hd = el('div', 'eus-mvh', p); el('b', '', hd, 'Movie'); var x = el('button', 'eus-dx', hd, '\u2715'); x.type = 'button'; x.title = 'Close';
    var f = el('div', 'eus-mvf', p);
    function row(lab, tip) { var r = el('label', 'eus-mvr', f); el('span', 'eus-mvl', r, lab); if (tip) r.title = tip; return r; }
    function sel(r, opts, v) { var s = el('select', 'eus-gsel2', r); opts.forEach(function (o) { el('option', '', s, o[1]).value = o[0]; }); s.value = v; return s; }
    function date(r) { var d = el('input', 'eus-gfi eus-rsdd', r); d.type = 'date'; ['keydown', 'keyup', 'keypress'].forEach(function (ev) { d.addEventListener(ev, function (e) { e.stopPropagation(); }); }); return d; }
    var m = g.mvc = {};
    // From / Until: typed dates, completed: '1999' -> 1999-01-01 (From) or 1999-12-31 (Until), '2004-02' -> 2004-02-01 or 2004-02-29; 'now' -> today
    function day(r, end, tip) {
      var d = el('input', 'eus-gfi eus-rsdd', r); d.type = 'text'; d.placeholder = 'YYYY[-MM[-DD]]'; d.autocomplete = 'off'; d.spellcheck = false; d.style.width = '92px'; r.title = tip;
      ['keydown', 'keyup', 'keypress'].forEach(function (ev) { d.addEventListener(ev, function (e) { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Enter') d.blur(); }); });
      d.addEventListener('change', function () { var v = smartDay(d.value, end); d.classList.toggle('eus-gbad', !v); if (v) d.value = v; info(); });
      return d;
    }
    m.from = day(row('From'), false, 'First frame: a year (1999: from 1 January), a month (2004-02: from the 1st) or a day');
    var tr0 = row('Until'); m.to = day(tr0, true, 'Last frame: a year (2026: to 31 December), a month (2012-07: to the 31st), a day, or now');
    var nb = el('button', 'eus-gqb', tr0, 'Now'); nb.type = 'button'; nb.title = 'Until today'; nb.addEventListener('click', function (e) { e.preventDefault(); m.to.value = todayIso(); m.to.classList.remove('eus-gbad'); info(); });
    var sr = row('Speed', 'Time that passes per second of the movie: pick one, or type a number and a unit, e.g. 2 weeks, 10 d, 1.5 years, 30 min, 4 h (per second; a number alone: days)');
    m.spd = el('input', 'eus-gfi eus-rsdd', sr); m.spd.type = 'text'; m.spd.autocomplete = 'off'; m.spd.spellcheck = false; m.spd.style.flex = '1';
    var dl = el('datalist', '', sr); dl.id = 'eus-mvspd-' + Math.random().toString(36).slice(2); SPEEDS.forEach(function (v) { el('option', '', dl).value = v[0] + '/s'; }); m.spd.setAttribute('list', dl.id);
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { m.spd.addEventListener(ev, function (e) { e.stopPropagation(); if (ev === 'keydown' && e.key === 'Enter') m.spd.blur(); }); });
    m.spd.addEventListener('input', function () { if (spdDays(m.spd.value)) info(); });
    m.spd.addEventListener('change', function () { var v = spdDays(m.spd.value); m.spd.classList.toggle('eus-gbad', !v); if (v) m.spd.value = spdTxt(v); info(); });
    m.fps = sel(row('Frames', 'Frames per second'), MV_FPS.map(function (v) { return [v, v + ' per s']; }), lsGet('eusurvey.mvfps', 30));
    var rr = row('Rotate', 'Turn the view at a steady speed: degrees per second of the movie (360: one full turn a second; 0: no turning). Positive: the view centre moves east, to larger right ascension ' +
      '(longitude in the ecliptic and galactic frames), so the sky drifts to the right, as the stars do over a night seen facing south; negative: the other way. Globe and Front + back: the globe spins about its pole, ' +
      'the tilt stays; All sky: the centre of the map moves along');
    m.rot = el('input', 'eus-gfi eus-trwin', rr); m.rot.type = 'number'; m.rot.step = 1; m.rot.min = -3600; m.rot.max = 3600; m.rot.value = lsGet('eusurvey.mvrot', 0); m.rot.style.flex = '0 0 46px'; el('span', 'eus-mvu', rr, '\u00b0/s');
    ['keydown', 'keyup', 'keypress'].forEach(function (ev) { m.rot.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    m.rot.addEventListener('change', function () { var v = +m.rot.value; if (!isFinite(v)) v = 0; v = Math.max(-3600, Math.min(3600, v)); m.rot.value = v; lsSet('eusurvey.mvrot', v); info(); });
    m.hgt = sel(row('Size', 'Height of the movie; the width follows the shape of the view, as it is on the screen'), MV_H, lsGet('eusurvey.mvh', 1080));
    m.br = sel(row('Bit rate', 'Mbit per second (H.264, VP9): higher is sharper and larger'), MV_MBPS.map(function (v) { return [v, v + ' Mbit/s']; }), lsGet('eusurvey.mvbr', 12));
    var fm = [['avc', 'MP4, H.264'], ['vp9', 'MP4, VP9'], ['png', 'PNG frames (for ffmpeg)']];
    m.fmt = sel(row('Format', 'H.264 plays everywhere; VP9 is sharper at the same bit rate; PNG frames are lossless, to be joined with ffmpeg'), fm, lsGet('eusurvey.mvfmt', 'avc'));
    m.gpu = sel(row('Drawing', 'Where the sky maps (Gaia, SPHEREx, E(B-V), the Milky Way, the zodiacal light, the Magellanic Clouds) are computed for each frame. CPU: always works. ' +
      'GPU: WebGL2 on the graphics card, much faster for long, large or turning movies; if the browser or the graphics card cannot do it, the movie is drawn on the CPU and the message says so. ' +
      'Everything else (tiles, footprints, objects, labels) is drawn the same way either way'), [['cpu', 'CPU'], ['gpu', 'GPU (WebGL2)']], lsGet('eusurvey.mvgpu', 'cpu'));
    var cr = row('GW lines', 'The outlines of the region where each gravitational-wave event most likely was: 50 % (thick) and 90 % (thin) probability, in the movie. ' +
      'GRBs have a single error circle, shaded, with no such lines; the GW probability maps are shaded either way'), cb2 = function (key, lab, on) {
      var b = el('input', 'eus-cb', cr); b.type = 'checkbox'; b.checked = lsGet(key, on); b.style.setProperty('--c', GW_COL); el('span', 'eus-mvu', cr, lab);
      b.addEventListener('change', function () { lsSet(key, b.checked); }); return b; };
    g.mvC50 = cb2('eusurvey.mvc50', '50 %', true); g.mvC90 = cb2('eusurvey.mvc90', '90 %', false);
    m.grb = sel(row('GRB shade', 'How the error circle of each GRB is shaded. Gaussian: brightest at the burst, the circle (90 %) at a tenth of that, fading out to 1.5 times its radius, ' +
      'as the probability of the position falls off. Graded: the earlier look, a soft fill that ends at the circle'), [['gauss', 'Gaussian'], ['grad', 'Graded']], lsGet('eusurvey.mvgrb', 'gauss')); g.mvGrb = m.grb;
    var fr = row('GRB, GW', 'Each GRB and GW event appears at its date at full brightness for this many frames, then fades out over this many seconds of the movie. Fade 0: it stays one second'), u;
    g.trHold = el('input', 'eus-gfi eus-trwin', fr); el('span', 'eus-mvu', fr, 'frames, fade'); g.trFade = el('input', 'eus-gfi eus-trwin', fr); el('span', 'eus-mvu', fr, 's');
    [[g.trHold, 'eusurvey.trhold', 10, 0, 300, 1], [g.trFade, 'eusurvey.trfades', 1, 0, 60, 0.1]].forEach(function (c) {
      var i = c[0]; i.type = 'number'; i.min = c[3]; i.max = c[4]; i.step = c[5]; i.value = lsGet(c[1], c[2]); i.style.flex = '0 0 40px';
      ['keydown', 'keyup', 'keypress'].forEach(function (ev) { i.addEventListener(ev, function (e) { e.stopPropagation(); }); });
      i.addEventListener('change', function () { var v = Math.max(c[3], Math.min(c[4], +i.value)); if (!isFinite(v)) v = c[2]; v = Math.round(v / c[5]) * c[5]; i.value = +v.toFixed(1); lsSet(c[1], +i.value); });
    });
    var dr = row('Date', 'The date in each frame, lower left'); m.date = el('input', 'eus-cb', dr); m.date.type = 'checkbox'; m.date.checked = lsGet('eusurvey.mvdate', true); m.date.style.setProperty('--c', '#d3d8de');
    m.info = el('div', 'eus-mvi', p); m.msg = el('div', 'eus-mvm', p); m.lock = el('div', 'eus-mvi', p, 'Settings are locked while the movie renders; you can pan, zoom and change the date'); m.lock.style.display = 'none';
    var br = el('div', 'eus-mvb', p); m.go = el('button', 'eus-gqb', br, 'Render'); m.go.type = 'button'; m.stop = el('button', 'eus-gqb', br, 'Cancel'); m.stop.type = 'button'; m.stop.style.display = 'none';
    m.bar = el('div', 'eus-mvbar', p); m.bar.appendChild(el('i')); m.bar.style.display = 'none';
    function info() {
      var R = g.rsd, w = g.cv.clientWidth, h = g.cv.clientHeight; if (!R || !h) return; var H = +m.hgt.value, W = 2 * Math.round(w * H / h / 2);
      var t0 = Date.parse(smartDay(m.from.value, false) + 'T00:00:00Z'), t1 = Date.parse(smartDay(m.to.value, true) + 'T23:59:59Z'), sp = spdDays(m.spd.value), fps = +m.fps.value;
      var n = sp && isFinite(t0) && isFinite(t1) && t1 > t0 ? Math.floor((t1 - t0) / 864e5 / sp * fps) + 1 : 0, s = n / fps;
      var rot = +m.rot.value || 0, tr = Math.abs(rot) * s;
      m.info.textContent = (n ? smartDay(m.from.value, false) + ' to ' + smartDay(m.to.value, true) + ' (UTC) \u00b7 ' : 'From / Until: a year, a month (2004-02) or a day \u00b7 ') + W + ' \u00d7 ' + H + ' px \u00b7 ' + n + ' frames \u00b7 ' + (s >= 90 ? (s / 60).toFixed(1) + ' min' : s.toFixed(1) + ' s') + (rot ? ' \u00b7 turns ' + (tr >= 720 ? (tr / 360).toFixed(1) + ' times' : Math.round(tr) + '\u00b0') : '') + (m.fmt.value === 'png' ? '' : ' \u00b7 about ' + Math.max(1, Math.round(s * m.br.value / 8)) + ' MB');
      m.go.disabled = !n || n > 100000;
      ['br'].forEach(function (k) { m[k].parentNode.style.display = m.fmt.value === 'png' ? 'none' : ''; });
    }
    m.infoF = info;
    [m.fps, m.hgt, m.br, m.fmt].forEach(function (i) { i.addEventListener('change', info); });
    [['fps', 'mvfps'], ['hgt', 'mvh'], ['br', 'mvbr'], ['fmt', 'mvfmt'], ['gpu', 'mvgpu'], ['grb', 'mvgrb']].forEach(function (k) { m[k[0]].addEventListener('change', function () { lsSet('eusurvey.' + k[1], isNaN(+m[k[0]].value) ? m[k[0]].value : +m[k[0]].value); }); });
    m.date.addEventListener('change', function () { lsSet('eusurvey.mvdate', m.date.checked); });
    x.addEventListener('click', function () { if (g.mvRun) return; p.style.display = 'none'; });
    m.go.addEventListener('click', function () { self._mvRun(g); });
    m.stop.addEventListener('click', function () { if (g.mvRun) g.mvRun.stop = true; });
    ['pointerdown', 'wheel', 'dblclick', 'keydown'].forEach(function (ev) { p.addEventListener(ev, function (e) { e.stopPropagation(); }); });
  };
  P._mvOpen = function (g) {
    var m = g.mvc, R = g.rsd; if (!R) return; if (g.mv.style.display !== 'none' && !g.mvRun) { g.mv.style.display = 'none'; return; }
    m.from.value = g.rsdFrom.value; m.to.value = todayIso(); [m.from, m.to].forEach(function (d) { d.classList.remove('eus-gbad'); }); m.spd.value = spdTxt(+g.rsdSpd.value); m.spd.classList.remove('eus-gbad'); m.msg.textContent = '';
    g.mv.style.display = ''; m.infoF();
  };
  P._mvRun = function (g) {
    var self = this, m = g.mvc, R = g.rsd, w = g.cv.clientWidth, h = g.cv.clientHeight; if (!R || g.mvRun || !h) return;
    var H = +m.hgt.value, W = 2 * Math.round(w * H / h / 2), k = H / h, fps = +m.fps.value, sp = spdDays(m.spd.value), fmt = m.fmt.value, bps = +m.br.value * 1e6, wantDate = m.date.checked;
    var d0 = smartDay(m.from.value, false), d1 = smartDay(m.to.value, true); if (!d0 || !d1) return;
    var t0 = (Date.parse(d0 + 'T00:00:00Z') - R.t0) / 1000, t1 = (Date.parse(d1 + 'T23:59:59Z') - R.t0) / 1000, dt = sp * DAY / fps, N = Math.floor((t1 - t0) / dt) + 1;
    if (!(N > 0)) return;
    var run = g.mvRun = { stop: false }, started = performance.now(), win = g.win || root, dir = null, files = [], bytes = 0;
    // the movie has a state of its own (view as at the start, its own date), swapped in only while a frame is painted and swapped back at once:
    // meanwhile the viewer stays usable (turning, zooming, the date, playing), and what is done there does not reach the frames
    var SW = ['st', 'st2', 'mode', 'frame', 'link', 'rsdT', 'rsdCur', 'rsdLive', 'misL', 'P', 'proj', 'Ps', 'objs', 'view', 'nowAt', 'trPts', 'fast', 'lastDraw', 'refT', 'gwKey'];
    function cp(v) { return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v; }
    var mine = { st: cp(g.st), st2: cp(g.st2), mode: g.mode, frame: g.frame, link: g.link, rsdLive: false, misL: null };
    var rot = (+m.rot.value || 0) * D2R / fps, lam0 = mine.st.lam, lam20 = mine.st2 && mine.st2.lam, TAU = 2 * Math.PI;              // turning: radians per frame, from the view at the start
    function turn(i) { if (!rot) return; mine.st.lam = ((lam0 + rot * i) % TAU + TAU) % TAU; mine.st.turn = null; if (mine.st2 && lam20 != null) { mine.st2.lam = ((lam20 + rot * i) % TAU + TAU) % TAU; mine.st2.turn = null; } }
    function paintFrame(O1) {
      var user = {}; SW.forEach(function (k) { user[k] = g[k]; }); SW.forEach(function (k) { if (k in mine) g[k] = mine[k]; });
      try { self._offPaint(g, O1); } finally {
        SW.forEach(function (k) { mine[k] = g[k]; g[k] = user[k]; });
        if (user.refT) { clearTimeout(user.refT); g.refT = setTimeout(function () { g.lastDraw = 0; self._globeDraw(); }, 140); }      // the paint cancelled the screen's own fine redraw
      }
    }
    function say(t) { m.msg.textContent = t; }
    function busy(on) { m.go.style.display = on ? 'none' : ''; m.stop.style.display = on ? '' : 'none'; m.bar.style.display = on ? '' : 'none'; g.mv.classList.toggle('eus-mvbusy', on); g.ctl.classList.toggle('eus-mvlock', on); m.lock.style.display = on ? '' : 'none'; [m.from, m.to, m.spd, m.fps, m.hgt, m.br, m.fmt, m.date, g.trHold, g.trFade].forEach(function (i) { i.disabled = on; }); }
    function done(msg) {
      if (run.unlock) run.unlock(); g.mvRun = null; busy(false); say(msg + (/^Saved/.test(msg) ? gpuTxt() : ''));
      self._globeDraw();
    }
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H; var cx = cv.getContext('2d', { alpha: false });
    var gpu = m.gpu.value === 'gpu' && !!mwgInit();                                         // the sky maps on the GPU: asked for, and WebGL2 works
    function gpuTxt() { return m.gpu.value !== 'gpu' ? '' : MWG.err ? ' GPU not used (' + MWG.err + '): drawn on the CPU.' : ' Sky maps on the GPU' + (MWG.renderer ? ' (' + MWG.renderer + ')' : '') + '.'; }
    var bgc = rot ? null : {};                                                             // the maps of the background: the view does not move, so they are drawn once (turning: every frame)
    function mk() { return { ctx: cx, w: W / k, h: h, k: k, rk: k, vec: false, print: false, date: wantDate, speed: sp, fps: fps, bgc: bgc, gpu: gpu, t0: R.t0 + t0 * 1000, t1: R.t0 + t1 * 1000 }; }   // t0, t1: the movie's range of transients
    var enc = null, samples = [], cfgs = [], encErr = null, codec = null;
    var start = fmt === 'png' ? (win.showDirectoryPicker ? win.showDirectoryPicker({ mode: 'readwrite' }).then(function (d) { dir = d; }, function (e) { if (e && e.name === 'AbortError') throw e; }) : Promise.resolve()) :
      pickCodec(fmt, W, H, fps, bps).then(function (cfg) {
        if (!cfg) throw new Error(typeof VideoEncoder === 'undefined' ? 'this browser cannot encode video (WebCodecs); choose PNG frames' : 'this browser cannot encode ' + (fmt === 'avc' ? 'H.264' : 'VP9') + ' at ' + W + ' \u00d7 ' + H + '; try a smaller size, the other codec or PNG frames');
        codec = cfg.codec;
        enc = new VideoEncoder({ output: function (ch, md) {
          var b = new Uint8Array(ch.byteLength); ch.copyTo(b); samples.push({ d: b, key: ch.type === 'key', ts: ch.timestamp });
          if (md && md.decoderConfig && md.decoderConfig.description) { var d = md.decoderConfig.description; cfgs.push(d.buffer ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d.slice(0))); }
        }, error: function (e) { encErr = e; } });
        enc.configure(cfg);
      });
    busy(true); say('Starting …');
    var unlock = null; try { if (win.navigator.locks) win.navigator.locks.request('eusurvey-movie', function () { return new Promise(function (ok) { unlock = ok; }); }); } catch (e) { /* no locks */ }   // a tab that holds a lock is not frozen in the background
    run.unlock = function () { if (unlock) unlock(); unlock = null; };
    start.then(function () {
      return (function frame(i) {
        if (run.stop) throw new Error('cancelled');
        if (encErr) throw encErr;
        if (i >= N) return null;
        var tf = Math.max(R.from, Math.min(R.end, t0 + i * dt)); mine.rsdT = tf; turn(i); mine.rsdCur = self._rsdPointingAt(g, tf);
        var td = performance.now(); return self._offRender(g, mk, paintFrame).then(function () { run.draw = (run.draw || 0) + performance.now() - td;
          var el0 = (performance.now() - started) / 1000, eta = el0 / (i + 1) * (N - i - 1);
          m.bar.firstChild.style.width = (100 * (i + 1) / N).toFixed(1) + '%'; say('Frame ' + (i + 1) + ' of ' + N + ' \u00b7 ' + (eta >= 60 ? Math.round(eta / 60) + ' min' : Math.round(eta) + ' s') + ' to go');
          if (fmt === 'png') {
            var name = 'frame_' + ('00000' + i).slice(-6) + '.png';
            return new Promise(function (ok) { cv.toBlob(ok, 'image/png'); }).then(function (b) {
              if (dir) return dir.getFileHandle(name, { create: true }).then(function (fh) { return fh.createWritable(); }).then(function (ws) { return ws.write(b).then(function () { return ws.close(); }); });
              bytes += b.size + 100; if (bytes > 4.0e9) throw new Error('the ZIP would be larger than 4 GB: fewer frames, a smaller size, or a browser that can write into a folder (Chrome, Edge)');
              return b.arrayBuffer().then(function (a) { files.push({ name: name, blob: b, crc: crc32(new Uint8Array(a)), size: b.size }); });
            });
          }
          var vf = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) }); enc.encode(vf, { keyFrame: i % (2 * fps) === 0 }); vf.close();
          return (function drain() {                                                       // the encoder behind: wait for its 'dequeue' event (a timer would crawl in a hidden page)
            if (enc.encodeQueueSize <= 2) return yieldTask();
            return new Promise(function (ok) { if ('ondequeue' in enc) { var f = function () { enc.removeEventListener('dequeue', f); ok(); }; enc.addEventListener('dequeue', f); } else setTimeout(ok, 5); }).then(drain);
          })();
        }).then(function () { return frame(i + 1); });
      })(0);
    }).then(function () {
      var stem = 'survey_' + d0 + '_' + d1, cmd = 'ffmpeg -framerate ' + fps + ' -i frame_%06d.png -c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p movie.mp4';
      if (fmt === 'png') {
        var te = new TextEncoder(), sh = te.encode('#!/bin/sh\n# ' + N + ' frames, ' + W + ' x ' + H + ', ' + fps + ' per second\n' + cmd + '\n');
        if (dir) return dir.getFileHandle('make_movie.sh', { create: true }).then(function (fh) { return fh.createWritable(); }).then(function (ws) { return ws.write(sh).then(function () { return ws.close(); }); }).then(function () { done(N + ' PNG frames written; to make the movie: ' + cmd); });
        files.push({ name: 'make_movie.sh', blob: new Blob([sh]), crc: crc32(sh), size: sh.length });
        saveBlob(g.win, zipBlob(files), stem + '_frames.zip'); done(N + ' PNG frames saved as ZIP; to make the movie: ' + cmd); return;
      }
      say('Finishing …');
      return enc.flush().then(function () {
        var type = /^avc1/.test(codec) ? 'avc1' : 'vp09', cfg = type === 'avc1' && cfgs.length ? avcMerge(cfgs) : null;
        if (type === 'vp09') { var p = codec.split('.'); cfg = new Uint8Array([+p[1], +p[2], (8 << 4) | (1 << 1), 1, 1, 1, 0, 0]); }
        if (!cfg) throw new Error('the encoder gave no decoder configuration');
        var b = mp4({ type: type, cfg: cfg, w: W, h: H, fps: fps, s: samples }); enc.close();
        saveBlob(g.win, b, stem + '_' + H + 'p.mp4');
        done('Saved: ' + W + ' \u00d7 ' + H + ', ' + N + ' frames, ' + (b.size / 1048576).toFixed(1) + ' MB, ' + codec + ', in ' + Math.round((performance.now() - started) / 1000) + ' s (drawing ' + Math.round((run.draw || 0) / N) + ' ms a frame, in all ' + Math.round((performance.now() - started) / N) + ' ms)');
      });
    }).catch(function (e) {
      try { if (enc && enc.state !== 'closed') enc.close(); } catch (x) { /* closed */ }
      done(e && (e.message === 'cancelled' || e.name === 'AbortError') ? 'Cancelled.' : 'Failed: ' + (e && e.message || e)); if (root.console && e && e.message !== 'cancelled') console.error(e);
    });
  };

  var CSS = '.eus{position:relative;overflow:hidden;background:#05070a;color:#e8eef5;font:13px/1.35 system-ui,sans-serif;border-radius:4px}' +
    '.eus-dlg.eus-panel{position:absolute;left:0;top:0;right:0;bottom:0;display:flex;border:1px solid #ffffff20;border-radius:0;box-shadow:none;resize:none;min-width:0;min-height:0}' +
    '.eus-main{flex:1;display:flex;flex-direction:column;min-height:0}.eus-left{flex:1;display:flex;flex-direction:column;min-height:160px;min-width:0}.eus-left>.eus-db{flex:1;min-height:0}' +
    '.eus-ctl{flex:0 1 auto;max-height:42%;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column}.eus-ctl>*{flex:0 0 auto}' +
    '.eus-ctl,.eus-gtl{scrollbar-width:thin;scrollbar-color:#6b7785 #ffffff10}.eus-ctl::-webkit-scrollbar,.eus-gtl::-webkit-scrollbar{width:9px;height:9px}' +
    '.eus-ctl::-webkit-scrollbar-thumb,.eus-gtl::-webkit-scrollbar-thumb{background:#6b7785;border-radius:5px}.eus-ctl::-webkit-scrollbar-track,.eus-gtl::-webkit-scrollbar-track{background:#ffffff10}.eus-gtrel{color:#00ccaa}.eus-ctl{border-top:1px solid #ffffff20}.eus-wide .eus-main{flex-direction:row}.eus-wide .eus-ctl{width:330px;max-height:none;flex:0 0 330px;border-top:0;border-left:1px solid #ffffff20}' +
    '.eus-main{position:relative}.eus-grip{cursor:grab;touch-action:none;user-select:none;font-size:11px;color:#8fa3b8;padding:3px 8px;background:#ffffff08;border-bottom:1px solid #ffffff14}.eus-grip:active{cursor:grabbing}' +
    '.eus-dockghost{display:none;position:absolute;background:#4da3ff33;border:2px dashed #4da3ffaa;pointer-events:none;z-index:5}.eus-dg-top{display:block;left:0;right:0;top:0;height:30%}.eus-dg-bottom{display:block;left:0;right:0;bottom:0;height:30%}' +
    '.eus-dg-left{display:block;top:0;bottom:0;left:0;width:330px;max-width:40%}.eus-dg-right{display:block;top:0;bottom:0;right:0;width:330px;max-width:40%}' +
    '.eus-wide .eus-ctl,.eus-mcol{scrollbar-gutter:stable}.eus-dock-left .eus-ctl{order:-1;border-left:0;border-right:1px solid #ffffff20}.eus-dock-top .eus-ctl{order:-1;border-top:0;border-bottom:1px solid #ffffff20}' +
    '.eus-cols,.eus-mcol,.eus-msec{display:contents}.eus-mcol>*{flex:0 0 auto}.eus-rsdt{order:1}.eus-msec .eus-sec{order:2}.eus-ctl>.eus-gleg{order:3}' +
    '.eus-sect{white-space:nowrap}.eus-mc .eus-secn{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.eus-mopen,.eus-sech2{display:none}.eus-mc .eus-ctl{overflow:hidden}.eus-mc .eus-cols{display:grid;flex:0 1 auto;min-height:0;grid-template-rows:minmax(0,1fr)}.eus-mc .eus-mcol,.eus-mc .eus-msec{display:block;min-width:0;overflow-x:hidden;overflow-y:auto}' +
    '.eus-mc3 .eus-cols{grid-template-columns:minmax(230px,1.2fr) 294px 148px minmax(0,2.6fr)}' +
    '.eus-mc2 .eus-cols{grid-template-columns:minmax(294px,1fr) 146px minmax(0,1.3fr);grid-template-rows:auto minmax(0,1fr)}.eus-mc2 .eus-msec{grid-column:2;grid-row:1/3}.eus-mc2 .eus-mopen{grid-column:3;grid-row:1/3}' +
    '.eus-mc .eus-mopen{display:flex;contain:size;min-width:0;overflow-x:auto;overflow-y:hidden}.eus-mopen>.eus-secb.eus-open{display:block;flex:1 1 205px;min-width:205px;box-sizing:border-box;overflow-x:hidden;overflow-y:auto}.eus-mopen>.eus-secb[data-section=euclid]{flex:1.4 1 280px;min-width:280px}' +
    '.eus-mopen .eus-sech2{display:block;padding:5px 10px 2px;font-size:12px;font-weight:600}.eus-mopen>.eus-secb>.eus-gpar{padding-left:10px}.eus-mopen>.eus-secb+.eus-secb{border-left:1px solid #ffffff20}' +
    '.eus-mc .eus-cols>*+*{border-left:1px solid #ffffff20}.eus-mc2 .eus-cols>.eus-mcol{border-left:0}.eus-mc3 .eus-mcol>:first-child,.eus-mc .eus-msec>:first-child{border-top:0}' +
    '.eus-cols,.eus-mcol,.eus-msec,.eus-mopen,.eus-mopen>.eus-secb{scrollbar-width:thin;scrollbar-color:#6b7785 #ffffff10}' +
    '.eus-wide .eus-ctl .eus-gsr{flex-wrap:wrap}.eus-ctl .eus-ghint{margin-left:0;white-space:normal}.eus-noctl .eus-ctl{display:none}.eus-dctl{font-size:17px!important}.eus-under{flex:0 0 auto}.eus-gtwe{display:inline-flex;align-items:center;gap:4px}.eus-gtwe input.eus-gfi{width:44px}.eus-rsv{display:contents}.eus-rsdt{align-items:center}.eus-rsdw{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.eus-rsdp{flex:1 1 100%;display:flex;align-items:center;gap:8px;min-width:0}.eus-rsds{flex:1 1 60px;min-width:50px;accent-color:#5fa8ff}.eus-rsdt input.eus-rsdd{width:auto;background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:11px sans-serif;padding:2px 4px;color-scheme:dark}' +
    '.eus-lsp{position:absolute;left:8px;top:26px;max-width:min(560px,calc(100% - 16px));max-height:calc(100% - 40px);box-sizing:border-box;display:flex;flex-direction:column;background:rgba(11,17,24,.95);border:1px solid #b6ff4a90;border-radius:6px;padding:6px 8px;color:#e6e9ef;font-size:12px;z-index:5}.eus-lsh{display:flex;gap:10px;align-items:baseline}.eus-lsm{color:#b6ff4a;flex:1 1 auto}.eus-lsx{background:none;border:0;color:#9fb0c3;font-size:16px;line-height:1;cursor:pointer}.eus-lsl{overflow-y:auto;min-height:0;margin:4px 0}.eus-lsr{display:flex;gap:8px;align-items:center;padding:2px 0}.eus-lsk{flex:0 0 150px}.eus-lsn{flex:0 0 38px;text-align:right;color:#9fb0c3}.eus-lsi{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#c9d3de;user-select:text;-webkit-user-select:text}.eus-lsb{display:flex;gap:8px}' +
    '.eus-nowl{display:inline-block;flex:0 0 auto;min-width:112px;font-weight:600;white-space:pre}.eus-nowl.eus-nowat{min-width:222px}.eus-misnow>div{display:flex}.eus-misnow>div>span+span{min-width:0;overflow:hidden;text-overflow:ellipsis}.eus-misnow{white-space:pre-line}.eus-rsdn+.eus-misnow{border-top:0;padding-top:0;margin-top:-3px}.eus-trwin{width:52px;margin:0 3px}.eus-trcnt{margin-left:5px;color:#ffd34d;text-decoration:none;cursor:pointer}.eus-trcnt:hover{text-decoration:underline}.eus-trnote{position:absolute;left:8px;top:24px;max-width:min(460px,80%);background:rgba(20,26,36,.94);border:1px solid #ffd34d;border-radius:6px;padding:6px 9px;color:#e6e9ef;font-size:12px;z-index:5}.eus-trh{font-weight:600;color:#ffd34d;display:flex;gap:8px;justify-content:space-between}.eus-trx{background:none;border:0;color:#9fb0c3;cursor:pointer;font-size:15px;line-height:1;padding:0}.eus-tri{cursor:pointer;padding:2px 0}.eus-tri:hover{color:#ffd34d;text-decoration:underline}.eus-trn{display:block;margin-top:4px;color:#9fb0c3;font-size:11px}.eus-stale span{color:#f0b040}.eus-misp{flex:1 1 200px;min-width:150px}.eus-misf{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.eus-rsdn:hover{color:#fff}.eus-rsdn{cursor:pointer;padding:3px 10px;border-top:1px solid #ffffff20;color:#e8eef5;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.eus-panel .eus-dh{cursor:default}.eus-panel .eus-dt{font-weight:600}' +
    '.eus-globe .eus-db{padding:0;overflow:hidden;position:relative;background:#05070a}' +
    '.eus-gcv{display:block;width:100%;height:100%;cursor:default;touch-action:none}' +
    '.eus-gcv.eus-gdrag{cursor:grabbing}' +
    '.eus-ginfo{position:absolute;left:8px;top:6px;color:#9fb0c3;font-size:11px;pointer-events:none}' +
    '.eus-gsr{display:flex;flex-wrap:wrap;gap:4px 6px;padding:5px 10px;border-top:1px solid #ffffff20;font-size:11px}.eus-gsr>.eus-gmh{flex:1 1 100%}.eus-gqw{position:relative;flex:1;display:flex;min-width:0}.eus-gqw .eus-gq{flex:1;min-width:0;padding-right:24px}' +
    '.eus-gqx{position:absolute;right:3px;top:50%;transform:translateY(-50%);border:0;background:none;color:#9aa4ae;cursor:pointer;font-size:13px;line-height:1;padding:3px 5px}.eus-gqx:hover{color:#fff}.eus-rsdlive{border-color:#5fd0ff!important;color:#5fd0ff!important}' +
    '.eus-gq,.eus-gtws{flex:1;min-width:0;background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:12px sans-serif;padding:4px 7px}' +
    '.eus-gq:focus{outline:none;border-color:#28dcff}' +
    '.eus-gqb{background:#16222e;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:12px sans-serif;padding:3px 10px;cursor:pointer}' +
    '.eus-gqb:hover{border-color:#28dcff}' +
    '.eus-gtw{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:5px 10px;border-top:1px solid #ffffff20;color:#b9c0c9}' +
    '.eus-gtw .eus-gtws{flex:1 1 130px;font-size:11px;padding:2px 4px}.eus-gtw{font-size:11px}' +
    '.eus-gtwm{flex:1 1 120px;color:#ff7ad9}.eus-misf .eus-gtwm{flex:1 0 100%}.eus-misf .eus-gtwm:empty{display:none}' +
    '.eus-gtl{max-height:none;min-height:min(150px,30vh);flex:0 1 auto;overflow:auto;border-bottom:1px solid #ffffff20;font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#b9c0c9}' +
    '.eus-gtt{border-collapse:collapse;width:100%}' +
    '.eus-gtt th{position:sticky;top:0;background:#0e141b;text-align:left;font-weight:600;color:#8fa3b8;padding:1px 10px}' +
    '.eus-gtt td{vertical-align:top;padding:1px 10px;white-space:nowrap}' +
    '.eus-gtt td div{height:18px;line-height:18px}' +
    '.eus-gtr{cursor:pointer}' +
    '.eus-gtr:hover{background:#ffffff14}' +
    '.eus-gtid{color:#ff7ad9}' +
    '.eus-gfr input.eus-gfi{width:38px;margin:0;background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:11px sans-serif;padding:2px 4px}' +
    '.eus-gfr input.eus-gfi:focus{outline:none;border-color:#28dcff}' +
    '.eus-gtz{color:#8fa3b8}' +
    '.eus-gtp{user-select:text;-webkit-user-select:text;cursor:text}' +
    '.eus-gtk{width:1%}' +
    '.eus-gcp{background:none;border:1px solid #ffffff30;border-radius:3px;color:#b9c0c9;cursor:pointer;padding:0 3px;height:16px;line-height:0;vertical-align:middle}' +
    '.eus-gcp:hover{border-color:#28dcff;color:#28dcff}' +
    '.eus-gcp.eus-gok{color:#4ade80;border-color:#4ade80}' +
    '.eus-gcp.eus-gno{color:#ff6b6b;border-color:#ff6b6b}' +
    '.eus-gpop{position:absolute;display:none;background:#0b1118f5;border:1px solid #28dcff;border-radius:5px;padding:5px 9px;font-size:12px;line-height:1.5;color:#e8eef5;z-index:5;max-width:260px;user-select:text;-webkit-user-select:text}' +
    '.eus-gpop b{display:block;color:#28dcff}' +
    '.eus-gpop a{color:#28dcff;text-decoration:underline;cursor:pointer}' +
    '.eus-gpop .eus-gpc{display:block;cursor:text}' +
    '.eus-gsel{color:#28dcff}' +
    '.eus-gsel a{color:#28dcff;text-decoration:underline;cursor:pointer}' +
    '.eus-gtip{position:absolute;background:#0b1118f2;border:1px solid #ffffff40;border-radius:4px;padding:3px 7px;font-size:12px;color:#e8eef5;pointer-events:none;white-space:pre}' +
    '.eus-gcred{position:absolute;right:6px;bottom:4px;font-size:10px;color:#ffffffa0;pointer-events:none;text-shadow:0 0 3px #000}.eus-gcred a{color:inherit;pointer-events:auto}.eus-gtwin{display:inline-flex;gap:6px;align-items:center}.eus-gsel2{background:#0d1117;color:#d0d6dd;border:1px solid #ffffff30;border-radius:4px;font-size:11px;padding:1px 3px}.eus-gind{flex:1 1 100%;display:flex;flex-wrap:wrap;gap:3px 12px;padding-left:2ch}.eus-gprel span{font-weight:600}' +
    '.eus-gpar{display:flex;flex-wrap:wrap;gap:3px 12px;padding:5px 10px;border-top:1px solid #ffffff20;color:#b9c0c9;font-size:11px}' +
    '.eus-gp{display:flex;align-items:center;gap:4px;cursor:pointer}' +
    '.eus-sec{border-top:1px solid #ffffff20}.eus-sech{display:flex;align-items:center;gap:6px;padding:5px 10px;cursor:pointer;font-size:12px;user-select:none;-webkit-user-select:none}.eus-sech:hover{background:#ffffff0c}.eus-seca{width:10px;color:#8fa3b8}' +
    '.eus-sect{background:none;border:0;padding:0;margin:0;font:inherit;font-weight:600;color:#d0d6dd;cursor:pointer}.eus-secn{margin-left:auto;color:#8fa3b8;font-size:11px}.eus-secb{display:none;padding-bottom:4px}.eus-open>.eus-secb{display:block}.eus-open>.eus-sech{background:#ffffff08}' +
    '.eus-secb>.eus-gpar{border-top:0;padding:4px 10px 4px 26px}.eus-secb>.eus-missay{color:#8fa3b8;padding-top:0}.eus-secb>.eus-missay:empty{display:none}.eus-secb>.eus-secar{color:#c3cedb;font-variant-numeric:tabular-nums}.eus-msec>.eus-gtw,.eus-msec>.eus-twb{order:2;flex:0 0 auto}.eus-gtw>.eus-gmh{flex:1 1 100%}.eus-gtw>.eus-gtwm{flex:1 1 100%}.eus-gtw>.eus-gtwm:empty{display:none}.eus-twb{display:none}.eus-twb.eus-open{display:block}.eus-twb>.eus-gtl{max-height:320px;margin-right:12px}.eus-mopen>.eus-twb>.eus-gtl{margin-right:0}.eus-ctl .eus-lml{margin-right:12px}.eus-mopen>.eus-twb.eus-open{order:-1;flex:1.6 1 330px;min-width:330px;display:flex;flex-direction:column;border-right:1px solid #ffffff20}.eus-mopen>.eus-twb>.eus-gtl{max-height:none;min-height:0;flex:1 1 0;border-bottom:0}.eus-mc .eus-gtw{padding:6px 8px}.eus-stale .eus-sect{color:#f0b040}' +
    '.eus-misf .eus-misfb{flex:1 1 180px;min-width:0;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.eus-misfl{flex-basis:100%;max-height:220px;overflow-y:auto;border:1px solid #ffffff30;border-radius:4px;background:#0b1118}' +
    '.eus-misfl button{display:block;width:100%;text-align:left;background:none;border:0;padding:3px 8px;color:#d0d6dd;font:11px sans-serif;cursor:pointer}.eus-misfl button:hover,.eus-misfl button:focus{background:#28dcff22;outline:none}.eus-misfl .eus-on{color:#ffe08c}' +
    '.eus-gslew{display:flex;gap:8px;white-space:nowrap;align-items:center;min-height:20px}.eus-gview{display:grid;grid-template-columns:1.15fr 1fr auto;gap:4px 10px}.eus-gvf{display:flex;flex-direction:column;gap:2px;min-width:0}.eus-gvf select{width:100%}.eus-gview .eus-gtwin{grid-column:1/-1}' +
    '.eus-gov{display:grid;grid-template-columns:repeat(3,1fr);gap:3px 10px}.eus-gov .eus-gmh{grid-column:1/-1}.eus-gsrc{display:block}.eus-gtog{column-gap:12px}.eus-gsrc .eus-gtog{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:3px 10px;margin-top:3px}' +
    '.eus-gsr1 .eus-lm{flex:1 1 0;min-width:0;max-width:220px;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.eus-gsr1 .eus-lm.eus-gwy{flex:0 0 auto}.eus-gsr1 .eus-gwy~.eus-lm:not(.eus-gwy){max-width:none}.eus-lml{position:relative;margin:3px 0 4px}.eus-lmo{padding:3px 8px;color:#d0d6dd;font-size:11px;cursor:pointer}.eus-lmo:hover{background:#28dcff22}.eus-lml .eus-lmo.eus-on{background:#28dcff33;color:#ffe08c}.eus-lmg{padding:4px 8px 2px;font-size:10px;color:#8fa3b8}' +
    '.eus-gsrc{position:relative}.eus-lock{position:absolute;top:0;right:2px;background:none;border:0;padding:1px 3px;color:#6b7785;cursor:pointer;line-height:0}.eus-lock:hover{color:#d0d6dd}.eus-lock.eus-on{color:#ffe08c}' +
    '.eus-gsr1{display:flex;align-items:center;gap:6px;margin-top:5px}.eus-gwn{color:#9fb0c3;white-space:nowrap}.eus-gsr1 select{flex:1;min-width:0;max-width:220px}.eus-gsr1>span:first-child{flex:0 0 auto;min-width:84px;color:#8fa3b8}.eus-gsr1>span.eus-gwl{min-width:0!important}.eus-gsr1 select.eus-gwy{flex:0 0 auto}.eus-gsr1 select.eus-gwy+select{max-width:none}.eus-gsrc input.eus-gfi,.eus-misf input.eus-gfi{background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:11px sans-serif;padding:2px 4px}' +
    '.eus-gcln{font-size:11px;color:#9aa7b8;margin:2px 0 0 90px}.eus-gfr{display:grid;grid-template-columns:84px 1fr;align-items:center;gap:4px 6px;margin-top:4px}.eus-gfn{color:#8fa3b8}.eus-gfp{grid-column:2;display:flex;align-items:center;gap:4px}.eus-gfp>span:first-child{min-width:32px}.eus-gfu{white-space:nowrap}.eus-gfp .eus-gdesel{margin-left:auto}.eus-gfr input.eus-gbad{border-color:#ff6b6b}' +
    '.eus-gdesel{background:none;border:1px solid #ffffff30;border-radius:3px;color:#b9c0c9;font-size:11px;padding:0 6px;cursor:pointer}' +
    '.eus-gdesel:hover{border-color:#ffffff70;color:#fff}' +
    '.eus-gp .eus-cb{width:11px;height:11px}' +
    '.eus-grd{padding:4px 10px;border-top:1px solid #ffffff20;color:#b9c0c9;font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.eus-grd div{height:1.35em}' +
    '.eus-gmh{font-weight:600;color:#8fa3b8}' +
    '.eus-gleg{flex-wrap:wrap;display:flex;gap:4px 14px;align-items:center;padding:5px 10px;border-top:1px solid #ffffff20;color:#b9c0c9;font-size:11px}' +
    '.eus-gsw{display:inline-block;width:10px;height:10px;vertical-align:-1px;margin-right:2px}' +
    '.eus-gy{background:#00ccaa}' +
    '.eus-go{background:#ff8c14}' +
    '.eus-ghint{margin-left:auto;opacity:.6}' +
    '.eus-gcont{margin-left:auto;white-space:nowrap;opacity:.6}.eus-grd .eus-gcont{float:right;margin-left:14px}.eus-gcont:hover{opacity:1}.eus-gcont a{user-select:text;-webkit-user-select:text}' +
    '.eus-gleg span,.eus-gleg label{white-space:nowrap}' +
    '.eus-cp{position:absolute;left:-9999px;top:0;width:1px;height:1px;opacity:0}' +
    '.eus-cb{appearance:none;-webkit-appearance:none;width:13px;height:13px;margin:0;border:1.5px solid var(--c);border-radius:3px;background:transparent;cursor:pointer}' +
    '.eus-cb.eus-rb{border-radius:50%}.eus-cb.eus-rb:checked{box-shadow:inset 0 0 0 1.5px #0d1117}' +
    '.eus-cb:checked{background:var(--cf,var(--c))}' +
    '.eus-dlg{color:#d5dbe3;position:absolute;display:none;flex-direction:column;background:#0e141bf5;border:1px solid #ffffff40;border-radius:6px;box-shadow:0 6px 24px #000a;overflow:hidden;resize:both;min-width:300px;min-height:160px;max-width:100%;user-select:text;-webkit-user-select:text;font-size:12.5px}' +
    '.eus-dh{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px 6px 12px;background:#1b2735;font-weight:600;cursor:move;user-select:none;-webkit-user-select:none;touch-action:none}' +
    '.eus-dt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '@media (pointer:coarse){.eus-dx{min-width:38px;min-height:38px;font-size:20px!important}.eus-dbtn,.eus-dlg a.eus-dbtn{padding:9px 16px}.eus-gq,.eus-gtws,.eus-gqb,.eus-gfr input.eus-gfi{font-size:16px;min-height:38px}}' +
    '.eus-dpop{font-size:21px!important;font-weight:700;line-height:1;padding:0 6px!important}' +
    '.eus-dx{border:0;background:none;color:#cfd8e3;font-size:14px;cursor:pointer;padding:0 4px}' +
    '.eus-dx:hover{color:#fff}' +
    '.eus-db{flex:1;overflow:auto;padding:8px 12px;min-height:0}' +
    '.eus-dlg a{color:#6cc4ff}' +
    '.eus-dprint{display:inline-flex;align-items:center;padding:0 5px!important}.eus-dprint svg{display:block}' +
    '.eus-prm{position:absolute;z-index:30;background:#0e141bf8;border:1px solid #ffffff40;border-radius:5px;box-shadow:0 6px 20px #000a;padding:4px;display:flex;flex-direction:column}' +
    '.eus-dabout{font:13px system-ui,sans-serif!important;margin:0 2px;line-height:1}' +
    '.eus-about{position:absolute;z-index:30;right:6px;top:32px;width:min(430px,calc(100% - 12px));max-height:calc(100% - 44px);overflow:auto;box-sizing:border-box;background:#0e141bf8;border:1px solid #ffffff40;border-radius:6px;box-shadow:0 6px 24px #000a;padding:4px 12px 10px;font-size:12px;line-height:1.4;color:#d5dbe3;user-select:text;-webkit-user-select:text;overscroll-behavior:contain}' +
    '.eus-about a{color:#6cc4ff}.eus-about p{margin:6px 0}.eus-abh{display:flex;justify-content:space-between;align-items:center;position:sticky;top:-4px;background:#0e141b;padding:6px 0 4px;font-size:13px}' +
    '.eus-abs{margin:10px 0 3px;color:#9fb0c3;font-size:11px;text-transform:uppercase;letter-spacing:.06em}.eus-abl{margin:0}.eus-abl dt{color:#e8eef5;font-weight:600;margin-top:5px}.eus-abl dd{margin:0 0 0 10px;color:#b9c3cf}.eus-abf{color:#9fb0c3;margin-top:10px}' +
    '.eus-prmi{background:none;border:0;color:#d5dbe3;text-align:left;padding:6px 10px;font:inherit;font-size:13px;cursor:pointer;border-radius:3px;white-space:nowrap}.eus-prmi:hover{background:#ffffff18;color:#fff}' +
    '.eus-mv{position:absolute;left:10px;top:30px;z-index:20;width:290px;background:#0e141bf2;border:1px solid #ffffff40;border-radius:6px;box-shadow:0 6px 24px #000a;padding:8px 10px;font-size:12.5px}' +
    '.eus-mvh{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}.eus-mvf{display:grid;grid-template-columns:1fr;gap:4px}' +
    '.eus-mvr{display:flex;align-items:center;gap:8px}.eus-mvl{width:64px;color:#9fb0c3}.eus-mvu{color:#9fb0c3;white-space:nowrap}' +
    '.eus-mv input[type=number]{width:auto;min-width:0;margin:0;background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#d0d6dd;font:11px sans-serif;padding:2px 4px;color-scheme:dark}.eus-mvr select,.eus-mvr input[type=date]{flex:1}' +
    '.eus-mv input.eus-rsdd{background:#0b1118;border:1px solid #ffffff30;border-radius:4px;color:#e8eef5;font:11px sans-serif;padding:2px 4px;color-scheme:dark}.eus-mv select:disabled,.eus-mv input:disabled{opacity:.55}' +
    '.eus-mvi{margin-top:7px;color:#9fb0c3}.eus-mvm{margin-top:4px;color:#d5dbe3;word-break:break-word;user-select:text}.eus-mvb{margin-top:7px;display:flex;gap:6px}' +
    '.eus-mvlock{opacity:.6;pointer-events:none}.eus-mvlock .eus-rsdt{pointer-events:auto}' +
    '.eus-trdet{display:flex;flex-direction:column;align-items:flex-start;gap:2px}.eus-trdh{color:#9fb0c3}.eus-trdl{display:flex;gap:5px;align-items:center;cursor:pointer}.eus-trdl small{color:#9fb0c3}' +
    '.eus-mvbar{margin-top:6px;height:4px;background:#ffffff18;border-radius:2px;overflow:hidden}.eus-mvbar i{display:block;height:100%;width:0;background:#6cc4ff}';

  function ensureCSS() { if (!document.getElementById(CSS_ID)) { var s = document.createElement('style'); s.id = CSS_ID; s.textContent = CSS; document.head.appendChild(s); } }
  function list(v) { return v ? String(v).split(/[\s,]+/).filter(Boolean) : undefined; }
  function create(elm, opts) { ensureCSS(); return new Survey(elm, opts); }
  function autoInit() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-eusurvey]'), function (e) {
      if (e._eus) return; var d = e.dataset, c = list(d.center);
      e._eus = create(e, { skymap: d.skymap, skyextra: d.skyextra, proxy: d.proxy, height: d.height, fov: d.fov, view: d.view, frame: d.frame,
        center: c && c.length === 2 ? c.map(Number) : undefined, tile: d.tile, tiles: list(d.tiles) });
    });
  }
  if (document.readyState !== 'loading') autoInit(); else document.addEventListener('DOMContentLoaded', autoInit);
  root.EuSurvey = { create: create, init: autoInit, version: VERSION };
})(typeof window !== 'undefined' ? window : globalThis);
