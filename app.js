(() => {
  'use strict';

  // Public data sources: maps.gov.ge (National Agency of Public Registry) and its public WMS.
  const SRC = 'https://maps.gov.ge';
  const WMS = 'https://nv.napr.gov.ge/geoserver/wms';
  const BATUMI = [41.6441, 41.6367];

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  const ERR_TEXT = 'მონაცემების მიღება ვერ მოხერხდა. შეამოწმეთ ინტერნეტი ან სცადეთ მოგვიანებით.';

  /* ---------- Map ---------- */
  // Quarter-step zoom so the whole municipality can fit the window snugly
  const map = L.map('map', { zoomControl: false, attributionControl: true, zoomSnap: 0.25, zoomDelta: 0.5 }).setView(BATUMI, 13);
  L.control.zoom({ position: 'topright' }).addTo(map);
  // Every base map must allow the same top zoom: the layers menu disables (greys out) a base map
  // whose maxZoom is below the current zoom. OSM tiles exist to 19 and are enlarged above that.
  const osmTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxNativeZoom: 19,
    maxZoom: 20,
    attribution: '&copy; OpenStreetMap',
  });
  // "საკადასტრო რუკა" base map: the street map with the Public Registry's cadastral data on it
  // (maps.gov.ge's "საკადასტრო მონაცემები" layer NG_REG_LAYER: parcels, buildings, codes), under the zoning
  const registryData = L.tileLayer.wms('https://nv.napr.gov.ge/geoserver/wms', {
    layers: 'NG_REG_LAYER',
    format: 'image/png',
    transparent: true,
    version: '1.1.1',
    tiled: true,
    maxZoom: 20,
    zIndex: 2, // above the street map tiles in the same pane
    attribution: 'საჯარო რეესტრი',
  });
  const basemap = L.layerGroup([osmTiles, registryData]).addTo(map);

  // Cadastral lines: only the land parcel boundaries from the Public Registry map server
  // (cite:LR_PARCELS), drawn by the server as dark gray lines without labels (SLD style sent with the request).
  // Own pane above the zoning (overlayPane 400) and below the outside-Batumi cover (450);
  // switched on and off from the zoning panel.
  const PARCEL_LINE = '#3A3F45';
  // Hairlines that get lighter as the map zooms out (scale ranges: ~zoom ≤16.5 / ~17 / ~18 and closer)
  const parcelRule = (minScale, maxScale, width, opacity) =>
    '<Rule>' +
    (minScale ? `<MinScaleDenominator>${minScale}</MinScaleDenominator>` : '') +
    (maxScale ? `<MaxScaleDenominator>${maxScale}</MaxScaleDenominator>` : '') +
    '<LineSymbolizer><Stroke>' +
    `<CssParameter name="stroke">${PARCEL_LINE}</CssParameter>` +
    `<CssParameter name="stroke-width">${width}</CssParameter>` +
    `<CssParameter name="stroke-opacity">${opacity}</CssParameter>` +
    '</Stroke></LineSymbolizer></Rule>';
  const PARCEL_SLD =
    '<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld" xmlns:ogc="http://www.opengis.net/ogc">' +
    '<NamedLayer><Name>cite:LR_PARCELS</Name><UserStyle><FeatureTypeStyle>' +
    parcelRule(6000, null, 0.35, 0.35) +   // zoomed out: very fine and faint
    parcelRule(3000, 6000, 0.5, 0.5) +
    parcelRule(null, 3000, 0.7, 0.7) +     // close up: still thin, a little clearer
    '</FeatureTypeStyle></UserStyle></NamedLayer></StyledLayerDescriptor>';
  map.createPane('cadastreLines');
  map.getPane('cadastreLines').style.zIndex = 420;
  map.getPane('cadastreLines').style.pointerEvents = 'none';
  const parcels = L.tileLayer.wms(WMS, {
    pane: 'cadastreLines',
    layers: 'cite:LR_PARCELS',
    styles: '',
    SLD_BODY: PARCEL_SLD,
    format: 'image/png',
    transparent: true,
    version: '1.1.1',
    tiled: true,
    maxZoom: 20, // WMS draws at any scale; Leaflet's default (18) left it blank when zoomed to a parcel
    attribution: 'საჯარო რეესტრი',
  });

  // Street names: drawn along the streets from local OpenStreetMap data (streets-data.js, Georgian names),
  // above the zoning and the cadastral lines; switched on and off under "სხვა ფენები" in the zoning panel
  map.createPane('streetLabels');
  map.getPane('streetLabels').style.zIndex = 430;
  map.getPane('streetLabels').style.pointerEvents = 'none';

  const StreetLabels = L.Layer.extend({
    initialize(streets) {
      // [name, rank, [lng,lat,...]] -> { name, rank, pts: [[lat,lng]...], bbox, len }
      this._streets = (streets || []).map(([name, rank, flat]) => {
        const pts = [];
        let s = 90, w = 180, n = -90, e = -180;
        for (let i = 0; i < flat.length; i += 2) {
          const lng = flat[i], lat = flat[i + 1];
          pts.push([lat, lng]);
          if (lat < s) s = lat; if (lat > n) n = lat; if (lng < w) w = lng; if (lng > e) e = lng;
        }
        return { name, rank, pts, bbox: L.latLngBounds([s, w], [n, e]) };
      });
    },
    onAdd(m) {
      this._map = m;
      this._canvas = L.DomUtil.create('canvas', 'street-labels');
      this._canvas.style.position = 'absolute';
      m.getPane('streetLabels').appendChild(this._canvas);
      m.on('moveend zoomend resize', this._redraw, this);
      m.on('zoomstart', this._hide, this);
      this._redraw();
    },
    onRemove(m) {
      m.off('moveend zoomend resize', this._redraw, this);
      m.off('zoomstart', this._hide, this);
      L.DomUtil.remove(this._canvas);
    },
    _hide() { this._canvas.style.visibility = 'hidden'; },
    _redraw() {
      const m = this._map; if (!m) return;
      const size = m.getSize();
      const dpr = window.devicePixelRatio || 1;
      const c = this._canvas;
      c.width = Math.round(size.x * dpr); c.height = Math.round(size.y * dpr);
      c.style.width = size.x + 'px'; c.style.height = size.y + 'px';
      L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0]));
      c.style.visibility = 'visible';
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);

      const z = m.getZoom();
      // which streets at which zoom: main roads first, local streets when zoomed in
      const maxRank = z >= 17 ? 4 : z >= 15.5 ? 3 : z >= 14.25 ? 2 : z >= 13 ? 1 : 0;
      if (!maxRank) return;
      const view = m.getBounds().pad(0.05);
      const list = this._streets.filter((st) => st.rank <= maxRank && view.intersects(st.bbox));
      list.sort((a, b) => a.rank - b.rank);

      const placed = [];          // label boxes already drawn (axis-aligned, padded)
      const byName = new Map();   // name -> centres already labelled, to avoid repeats close together
      const fontFor = (rank) => `${rank <= 1 ? 700 : 600} ${rank <= 1 ? 13 : rank <= 3 ? 12 : 11}px "Noto Sans Georgian", "Sylfaen", sans-serif`;

      for (const st of list) {
        ctx.font = fontFor(st.rank);
        const textW = ctx.measureText(st.name).width;
        const need = textW + 16;
        const p = st.pts.map((ll) => m.latLngToContainerPoint(ll));
        const seg = [0];
        for (let i = 1; i < p.length; i++) seg.push(seg[i - 1] + p[i].distanceTo(p[i - 1]));
        const total = seg[seg.length - 1];
        if (total < need) continue;
        const pointAt = (d) => {
          let i = 1; while (i < seg.length - 1 && seg[i] < d) i++;
          const t = (d - seg[i - 1]) / ((seg[i] - seg[i - 1]) || 1);
          return L.point(p[i - 1].x + (p[i].x - p[i - 1].x) * t, p[i - 1].y + (p[i].y - p[i - 1].y) * t);
        };
        const spacing = Math.max(need * 3, 320);
        for (let d = Math.min(total / 2, spacing / 2); d <= total - need / 2; d += spacing) {
          if (d < need / 2) continue;
          const a = pointAt(d - need / 2), b = pointAt(d + need / 2);
          const mid = pointAt(d);
          if (mid.x < 0 || mid.y < 0 || mid.x > size.x || mid.y > size.y) continue;
          // the label follows the street only where the street is fairly straight
          const chord = a.distanceTo(b);
          if (chord < need * 0.85) continue;
          let angle = Math.atan2(b.y - a.y, b.x - a.x);
          if (angle > Math.PI / 2) angle -= Math.PI; else if (angle < -Math.PI / 2) angle += Math.PI;
          // collision box of the rotated label
          const hw = need / 2, hh = 9;
          const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
          const bx = hw * cos + hh * sin, by = hw * sin + hh * cos;
          const box = [mid.x - bx, mid.y - by, mid.x + bx, mid.y + by];
          if (placed.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
          const seen = byName.get(st.name) || [];
          if (seen.some((q) => q.distanceTo(mid) < 280)) continue;
          placed.push(box); seen.push(mid); byName.set(st.name, seen);

          ctx.save();
          ctx.translate(mid.x, mid.y);
          ctx.rotate(angle);
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(255, 255, 255, .92)'; ctx.lineWidth = 3.5;
          ctx.strokeText(st.name, 0, 0.5);
          ctx.fillStyle = '#25292D';
          ctx.fillText(st.name, 0, 0.5);
          ctx.restore();
        }
      }
    },
  });
  const streetLabels = new StreetLabels(window.STREETS).addTo(map);
  // the Georgian web font may arrive after the first drawing
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (map.hasLayer(streetLabels)) streetLabels._redraw(); });

  // Orthophoto: the newest one on the Municipal Services Development Agency map (ms.gov.ge/msmap),
  // "MSDA Satellite 2024" (its list: 2024, georgia, 2020, 2014, 2010, 2005). Tiles are /{x}/{y}/{z};
  // real imagery goes to zoom 19, above that the tiles are enlarged.
  const ortho = L.tileLayer('https://ms.gov.ge/gis-api/v1/tileserver/image2024/{x}/{y}/{z}', {
    maxNativeZoom: 19,
    maxZoom: 20,
    attribution: 'ორთოფოტო 2024 &copy; <a href="https://ms.gov.ge/msmap/" target="_blank" rel="noopener">ms.gov.ge</a>',
  });

  // Norwegian base map of the Public Registry ("ნორვეგიული" on maps.gov.ge, layer NORV),
  // from the registry's public tile cache (no access key needed)
  const norwegian = L.tileLayer('https://nt0.napr.gov.ge/NGCache?x={x}&y={y}&z={z}&l=NORV', {
    maxZoom: 20,
    attribution: 'საბაზისო რუკა &copy; <a href="https://maps.gov.ge" target="_blank" rel="noopener">საჯარო რეესტრი</a>',
  });

  L.control.layers(
    { 'საკადასტრო რუკა': basemap, 'საბაზისო რუკა': norwegian, 'ორთოფოტო': ortho },
    {},
    { position: 'topright', collapsed: true }
  ).addTo(map);

  // Info mode: only while this button is active does a click on the map look up the land parcel there.
  // It sits between the layers icon and the zoning icon (controls stack in the order they are added).
  let infoMode = false;
  let infoButton = null;
  function setInfoMode(on) {
    infoMode = on;
    map.getContainer().classList.toggle('info-mode', on);
    if (infoButton) {
      infoButton.classList.toggle('is-active', on);
      infoButton.setAttribute('aria-pressed', String(on));
      infoButton.title = on ? 'ნაკვეთის ინფორმაცია: ჩართულია (დააჭირეთ ნაკვეთს)' : 'ნაკვეთის ინფორმაცია';
    }
  }
  const InfoControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const div = L.DomUtil.create('div', 'info-control');
      L.DomEvent.disableClickPropagation(div);
      div.innerHTML = `
        <button type="button" class="info-toggle" aria-pressed="false" aria-label="ნაკვეთის ინფორმაცია" title="ნაკვეთის ინფორმაცია">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>
            <circle cx="12" cy="7.8" r="1.3" fill="currentColor"/>
            <path d="M12 11v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
          </svg>
        </button>`;
      infoButton = div.querySelector('.info-toggle');
      infoButton.addEventListener('click', () => setInfoMode(!infoMode));
      return div;
    },
  });
  new InfoControl().addTo(map);
  // Esc: clear the selected parcel (map highlight), collapse its panel, cancel a lookup in progress,
  // and leave info mode
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    reqSeq++;                        // a lookup still running must not bring the selection back
    highlight.clearLayers();
    if (!side.hidden) setPanel(false);
    if (infoMode) setInfoMode(false);
  });

  /* ---------- Functional zoning ---------- */
  // Names, order, colours and hatching follow the legend (ლეგენდა.pdf).
  // Regulation values (K1, K2, K3, H) come from the legend's "განაშენიანების მართვის რეგლამენტი" table.
  const HATCH_LINE = '#808080';
  const LEGEND_ZONES = [
    { key: 'sasoflo-samosaxlo_(Shz-1)', label: 'სასოფლო-სამოსახლო ზონა (შზ-1)', code: 'შზ-1', fill: '#C8B450', reg: ['0.5', '0.8', '0.3', '—'] },
    { key: 'centris_zona_(Shz-2)', label: 'ცენტრის ზონა (შზ-2)', code: 'შზ-2', fill: '#A00A0A', reg: ['0.5** / 0.7', '3.5', '0.2', '—'] },
    { key: 'komerciuli_zona_(Shz-5)', label: 'კომერციული ზონა (შზ-5)', code: 'შზ-5', fill: '#B43232', reg: ['0.7', '—', '0.2', '15*'] },
    { key: 'saqmiani_zona_(Shz-3)', label: 'საქმიანი ზონა (შზ-3)', code: 'შზ-3', fill: '#BE5A5A', reg: ['0.5** / 0.7', '4.6', '0.2', '—'] },
    { key: 'centris_sacxovrebeli_zona_(sz-5)', label: 'ცენტრის საცხოვრებელი ზონა (სზ-5)', code: 'სზ-5', fill: '#C3575A', hatch: true, isNew: true, reg: ['0.7', '—', '0.2', '12*'] },
    { key: 'maRali_intensivobis_(sz-4)', label: 'მაღალი ინტენსივობის საცხოვრებელი ზონა (სზ-4)', code: 'სზ-4', fill: '#F59B96', reg: ['0.5', '2.5', '0.3', '—'] },
    { key: 'saSualo_intensivobis_(sz-3)', label: 'საშუალო ინტენსივობის საცხოვრებელი ზონა (სზ-3)', code: 'სზ-3', fill: '#F5C3AA', reg: ['0.5', '1.8', '0.3', '—'] },
    { key: 'dabali_intensivobis_(sz-2)', label: 'დაბალი ინტენსივობის საცხოვრებელი ზონა (სზ-2)', code: 'სზ-2', fill: '#FFE6C8', reg: ['0.5', '1.2', '0.3', '15*'] },
    { key: 'sasoflo-sameurneo', label: 'სასოფლო-სამეურნეო ზონა', fill: '#808000' },
    { key: 'sakurorto-sarekreacio_(Shz-4)', label: 'საკურორტო-სარეკრეაციო ზონა (შზ-4)', code: 'შზ-4', fill: '#A08C32', reg: ['0.2', '—', '0.8', '15*'] },
    { key: 'gamwvanebuli_teritoria', label: 'გამწვანებული ტერიტორია', fill: '#029E21' },
    { key: 'landSafturi_teritoria', label: 'ბუნებრივ-ლანდშაფტური ტერიტორია', fill: '#98E198' },
    { key: 'sawarmoo_(iz-1)', label: 'საწარმოო ზონა', code: 'იზ', fill: '#C8C8C8', reg: ['—', '—', '0.2', '—'] },
    { key: 'specialuri_zona', label: 'სპეციალური ზონა', code: 'სპზ', fill: '#FF8000', reg: ['—', '—', '0.2', '—'] },
    { key: 'specialuri_regulirebis_zona', label: 'სპეციალური რეგულირების ზონა', code: 'სრზ', fill: '#F2C269', hatch: true, isNew: true, reg: ['—', '—', '0.2', '—'] },
    { key: 'sanapiro_turistuli_zona_(Sz-6)', label: 'სანაპირო ტურისტული ზონა (შზ-6)', code: 'შზ-6', fill: '#A08C32', hatch: true, isNew: true, reg: ['0.3', '—', '0.4', '26*'] },
    // In the drawing only one small area of this zone has a HATCH; the road network itself is
    // drawn as closed contours (outer contours with the blocks as nested contours), so its fill
    // is built from those contours, filled even-odd.
    { key: 'satransporto_zona', label: 'სატრანსპორტო ზონა', fill: '#FFFF00', fillFromOutlines: true },
  ];
  // Drawing layers that are not in the legend keep the drawing's own colours
  // (The city boundary, river and red lines are not shown as layers; the boundary still frames Batumi.)
  // Servitudes are only closed outlines in the drawing; each gets its own fill in the drawing's colour.
  const OTHER_LAYERS = [
    // filled with lilac 45° hatch lines (pattern 'zone-servitude' below), outlines in the same lilac
    { key: 'servituti', label: 'სერვიტუტები', fillOutlines: true, pattern: 'zone-servitude', lineColor: '#9A6BD3', swatchClass: 'servitude' },
  ];
  const REG_NAMES = [
    ['K1', 'განაშენიანების კოეფიციენტი'],
    ['K2', 'განაშენიანების ინტენსივობის კოეფიციენტი'],
    ['K3', 'გამწვანების კოეფიციენტი'],
    ['H', 'მაქსიმალური სიმაღლე (მ)'],
  ];

  const zoneFeatures = (window.ZONING_GEOJSON && window.ZONING_GEOJSON.features) || [];
  const offInDrawing = new Set(window.ZONING_OFF_LAYERS || []);

  // The drawing's data: "fill" = HATCH areas (what AutoCAD fills, rings filled even-odd),
  // "line" = polylines (outlines only, never filled in AutoCAD).
  // SVG renderer with the ANSI31 pattern (gray 45° lines on a transparent background)
  const svgRenderer = L.svg();
  map.addLayer(svgRenderer);
  const ANSI31 = 'zone-ansi31';
  (function addPatterns() {
    const svg = svgRenderer._container;
    const NS = 'http://www.w3.org/2000/svg';
    const defs = document.createElementNS(NS, 'defs');
    const p = document.createElementNS(NS, 'pattern');
    p.setAttribute('id', ANSI31);
    p.setAttribute('patternUnits', 'userSpaceOnUse');
    p.setAttribute('width', '8');
    p.setAttribute('height', '8');
    p.setAttribute('patternTransform', 'rotate(45)');
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', '0'); line.setAttribute('y1', '0'); line.setAttribute('x2', '0'); line.setAttribute('y2', '8');
    line.setAttribute('stroke', HATCH_LINE); line.setAttribute('stroke-width', '1.5');
    p.appendChild(line); defs.appendChild(p);

    // Servitudes: lilac lines at 45°, transparent between them
    const sp = document.createElementNS(NS, 'pattern');
    sp.setAttribute('id', 'zone-servitude');
    sp.setAttribute('patternUnits', 'userSpaceOnUse');
    sp.setAttribute('width', '7');
    sp.setAttribute('height', '7');
    sp.setAttribute('patternTransform', 'rotate(45)');
    const sl = document.createElementNS(NS, 'line');
    sl.setAttribute('x1', '0'); sl.setAttribute('y1', '0'); sl.setAttribute('x2', '0'); sl.setAttribute('y2', '7');
    sl.setAttribute('stroke', '#9A6BD3'); sl.setAttribute('stroke-width', '2');
    sp.appendChild(sl); defs.appendChild(sp);

    svg.insertBefore(defs, svg.firstChild);
  }());

  /* Permitted uses per zone, from "რეგლამენტი - 24022025.docx" (Batumi building plan regulation, articles 4–22, 32) */
  const FN_DGP = '* გამონაკლისი რეგულირდება განაშენიანების დეტალური გეგმით.';
  const FN_K1 = '** საგამონაკლისო წესით მრავალბინიანი საცხოვრებელი სახლის ფუნქციით (მათ შორის, მრავალფუნქციური შენობის დომინირებულად მრავალბინიანი საცხოვრებელი სახლის ფუნქციით) განვითარების შემთხვევაში.';
  const ZONE_RULES = {
    'dabali_intensivobis_(sz-2)': {
      article: 4, floors: 3, footnotes: [FN_DGP],
      allowed: ['ინდივიდუალური საცხოვრებელი სახლი (დომინირებული სახეობა)', 'ბლოკირებული (შეჯგუფებული) ტიპის ინდივიდუალური საცხოვრებელი სახლები (ე. წ. „თაუნჰაუსი“)', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების და სავაჭრო ობიექტი, რომელიც ემსახურება შესაბამის განაშენიანებას', 'საოჯახო (არასამეწარმეო) საბაღე და საბოსტნე მეურნეობისთვის საჭირო შენობა-ნაგებობა (მათ შორის, ორანჟერეა და სათბური), სამეზობლო თმენისა და სანიტარიულ-ჰიგიენური ნორმების დაცვით', 'მცირე ზომის სახელოსნო, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'საყოფაცხოვრებო მომსახურების ობიექტი', 'ადმინისტრაციული ობიექტი', 'ინდივიდუალური სამეურნეო და ტექნიკური დამხმარე ნაგებობა'],
      exceptional: ['სასტუმრო', 'მცირე ზომის სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს და არ არის საშიში სიცოცხლისა და ჯანმრთელობისათვის', 'ოფისი', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
    },
    'saSualo_intensivobis_(sz-3)': {
      article: 5, floors: 5,
      allowed: ['ინდივიდუალური საცხოვრებელი სახლი', 'ბლოკირებული (შეჯგუფებული) ტიპის ინდივიდუალური საცხოვრებელი სახლები (ე. წ. „თაუნჰაუსი“)', 'საშუალო ინტენსივობის მრავალბინიანი საცხოვრებელი სახლი', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'საბაღე და საბოსტნე მეურნეობისთვის საჭირო შენობა-ნაგებობა (მათ შორის, ორანჟერეა და სათბური)', 'კვების და სავაჭრო ობიექტი, რომელიც ემსახურება შესაბამის დასახლებას', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'მცირე ზომის სახელოსნო, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'საყოფაცხოვრებო მომსახურების ობიექტი', 'სასტუმრო', 'ინდივიდუალური სამეურნეო და ტექნიკური დამხმარე ნაგებობა', 'ადმინისტრაციული ობიექტი', 'ოფისი', 'ცალკე მდგომი და შენობაში ინტეგრირებული ავტოსადგომი'],
      exceptional: ['მცირე ზომის სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'სავაჭრო ცენტრი', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
    },
    'maRali_intensivobis_(sz-4)': {
      article: 6, floors: 8,
      allowed: ['მრავალბინიანი საცხოვრებელი სახლი (დომინირებული სახეობა)', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების და სავაჭრო ობიექტი, რომელიც ემსახურება შესაბამის განაშენიანებას', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'მცირე ზომის სახელოსნო, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სასტუმრო', 'პროფესიული სასწავლებელი', 'ოფისი', 'საყოფაცხოვრებო მომსახურების ობიექტი', 'ადმინისტრაციული ობიექტი', 'ინდივიდუალური სამეურნეო და ტექნიკური დამხმარე ნაგებობა', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
      exceptional: ['სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'სავაჭრო ცენტრი', 'უმაღლესი სასწავლებელი და პროფესიულ-ტექნიკური სასწავლო დაწესებულება'],
    },
    'centris_sacxovrebeli_zona_(sz-5)': {
      article: 7, footnotes: [FN_DGP],
      allowed: ['ინდივიდუალური საცხოვრებელი სახლი', 'მრავალბინიანი საცხოვრებელი სახლი', 'მრავალფუნქციური შენობა', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების და სავაჭრო ობიექტი, რომელიც ემსახურება შესაბამის განაშენიანებას', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'მცირე ზომის სახელოსნო, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სასტუმრო', 'პროფესიული სასწავლებელი', 'ოფისი', 'საყოფაცხოვრებო მომსახურების ობიექტი', 'ადმინისტრაციული ობიექტი', 'ინდივიდუალური სამეურნეო და ტექნიკური დამხმარე ნაგებობა'],
      exceptional: ['სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'სავაჭრო ცენტრი', 'უმაღლესი სასწავლებელი და პროფესიულ-ტექნიკური სასწავლო დაწესებულება'],
    },
    'sasoflo-samosaxlo_(Shz-1)': {
      article: 8,
      allowed: ['ინდივიდუალური საცხოვრებელი სახლი', 'სასოფლო-სამეურნეო და სატყეო-სამეურნეო დანიშნულების ობიექტი', 'საბაღე და საბოსტნე მეურნეობისთვის საჭირო შენობა-ნაგებობა (მათ შორის, ორანჟერეა და სათბური)', 'მეფრინველეობა-მეცხოველეობის სამეურნეო და ტექნიკური სამეურნეო ნაგებობა', 'სავაჭრო და კვების ობიექტი', 'სოციალური ინფრასტრუქტურის ობიექტი', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'ადმინისტრაციული ობიექტი'],
      exceptional: ['სასტუმრო', 'ოფისი', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
    },
    'centris_zona_(Shz-2)': {
      article: 9, floors: 10, footnotes: [FN_K1],
      allowed: ['მრავალფუნქციური შენობა', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების, სავაჭრო და საოფისე ობიექტი', 'სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'სასტუმრო', 'ადმინისტრაციული ობიექტი', 'უმაღლესი სასწავლებელი და პროფესიულ-ტექნიკური სასწავლო დაწესებულება', 'გასართობი დაწესებულება, რომლის დანიშნულება მისი დასაშვებობის საშუალებას იძლევა', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
      exceptional: ['მრავალბინიანი საცხოვრებელი სახლი', 'სავაჭრო ცენტრი'],
    },
    'saqmiani_zona_(Shz-3)': {
      article: 10, floors: 13, footnotes: [FN_K1],
      allowed: ['მრავალფუნქციური შენობა (დომინირებულად გამოყოფილია საზოგადოებრივი ფუნქციური სახეობები)', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების, სავაჭრო და საოფისე ობიექტი', 'სამეწარმეო ობიექტი, რომელიც არ არღვევს სამეზობლო თმენის პრინციპებს', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი', 'სკოლამდელი და სასკოლო აღზრდის დაწესებულება', 'სასტუმრო', 'ადმინისტრაციული ობიექტი', 'უმაღლესი საგანმანათლებლო დაწესებულება და პროფესიული საგანმანათლებლო დაწესებულება/კოლეჯი', 'გასართობი დაწესებულება, რომლის დანიშნულება მისი დასაშვებობის საშუალებას იძლევა', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
      exceptional: ['მრავალბინიანი საცხოვრებელი სახლი', 'სავაჭრო ცენტრი'],
    },
    'sakurorto-sarekreacio_(Shz-4)': {
      article: 11, footnotes: [FN_DGP],
      allowed: ['დაბალი ინტენსივობის დასასვენებელი სახლი', 'სანატორიუმი და პანსიონატი', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'დასასვენებელი ბანაკი', 'სასტუმრო', 'ტურისტული ობიექტი', 'სკოლამდელი აღზრდისა და განათლების და ზოგადი განათლების დაწესებულება', 'კვების ობიექტი', 'გასართობი დაწესებულება', 'კულტურის, სოციალური, ჯანდაცვის და სასპორტო ობიექტი'],
      exceptional: ['რელიგიური/საკულტო ობიექტი', 'საცალო ვაჭრობის ობიექტი'],
    },
    'komerciuli_zona_(Shz-5)': {
      article: 12, footnotes: [FN_DGP],
      allowed: ['მრავალფუნქციური შენობა (დომინირებულად გამოყოფილია საზოგადოებრივი ფუნქციური სახეობები)', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'კვების და საოფისე ობიექტი', 'მომსახურების ობიექტი', 'სავაჭრო ცენტრი (მათ შორის, მოლი და აგრარული ბაზარი)', 'ოფისი', 'სასტუმრო', 'ადმინისტრაციული ობიექტი', 'გასართობი დაწესებულებები, რომლის დანიშნულება მისი დასაშვებობის საშუალებას იძლევა', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი', 'პროფესიული გადამზადების ცენტრი', 'ტექნოლოგიური პარკი'],
      exceptional: ['საცხოვრებელი სახლი, ქვეზონაში დასაქმებული პირებისათვის', 'რელიგიური/საკულტო, კულტურის, სოციალური, ჯანდაცვისა და სასპორტო ობიექტი'],
    },
    'sanapiro_turistuli_zona_(Sz-6)': {
      article: 13, footnotes: [FN_DGP],
      allowed: ['დასასვენებელი სახლი', 'სანატორიუმი და პანსიონატი', 'სარეკრეაციო სივრცეები და მისი ფუნქციონირებისთვის საჭირო შენობა და ნაგებობა', 'დასასვენებელი ბანაკი', 'სასტუმრო', 'ტურისტული ობიექტი', 'სკოლამდელი აღზრდისა და განათლების და ზოგადი განათლების დაწესებულება', 'კვების ობიექტი', 'გასართობი დაწესებულება', 'კულტურის, სოციალური, ჯანდაცვის და სასპორტო ობიექტი'],
      exceptional: ['რელიგიური/საკულტო ობიექტი', 'საცალო ვაჭრობის ობიექტი'],
    },
    'sawarmoo_(iz-1)': {
      article: 14,
      allowed: ['საწარმოო ობიექტი', 'ღია და დახურული საწყობი', 'ავტოსატრანსპორტო საშუალების მომსახურების ობიექტი'],
      exceptional: ['სხვა არამავნე მრეწველობის ობიექტები'],
    },
    'specialuri_zona': {
      article: 15,
      notes: ['სპეციალური ფუნქციების ქვეზონა. ბათუმის განაშენიანების გეგმით განსაზღვრულია:',
        'სპზ-1: არსებული/დაგეგმილი უმაღლესი საგანმანათლებლო, პროფესიული საგანმანათლებლო დაწესებულებები/კოლეჯები, სტუდენტთა საცხოვრებელი სახლები და სპორტული ნაგებობები;',
        'სპზ-2: არსებული/დაგეგმილი საქალაქო ინფრასტრუქტურის, სახელმწიფო მომსახურების და სასაწყობო ტერიტორიები;',
        'სპზ-3: არსებული/დაგეგმილი სამხედრო, თავდაცვითი, სასაზღვრო, შინაგან საქმეთა სამინისტროს კუთვნილი და სასჯელაღსრულების ტერიტორიები.'],
    },
    'specialuri_regulirebis_zona': {
      article: 16,
      notes: ['ფუნქციური ზონები, სამშენებლოდ გამოყენების პირობები და პარამეტრები დგინდება განაშენიანების დეტალური გეგმით (ან კოდექსის 141-ე მუხლის 23-ე პუნქტითა და 1416-ე მუხლით გათვალისწინებულ შემთხვევებში); საბაზისო მონაცემებია ცენტრის ზონის (შზ-2) პარამეტრები.',
        'დეტალური გეგმის დამტკიცებამდე მოქმედებს დაბალი ინტენსივობის საცხოვრებელი ზონის (სზ-2) ნებადართული სახეობები და პარამეტრები.',
        'მოქმედი სამრეწველო ან დაგეგმილი დროებითი საწარმოო ობიექტის საკადასტრო ერთეულზე მოქმედებს საწარმოო ზონის (იზ-1) სახეობები და პარამეტრები.'],
    },
    'gamwvanebuli_teritoria': {
      article: 19,
      notes: ['ნაშენ გარემოში არსებული გამწვანების ობიექტი (ბულვარი, პარკი, ბაღი, სკვერი, გაზონი), რომლის ფართობის არანაკლებ 70%-ზე დაცულია წყალგამტარიანობა (კ-3).',
        'შესაძლებელია: დასასვენებელი/გასართობი ადგილები, სპორტული, სათამაშო, საკემპინგე, საქალაქო მებაღეობა, საბანაო ადგილები. ამ ტერიტორიას მიეკუთვნება სასაფლაოებიც.'],
    },
    'sasoflo-sameurneo': {
      article: 20,
      notes: ['არსებული სასოფლო-სამეურნეო ტერიტორია, სადაც შესაძლებელია მხოლოდ მისი ფუნქციონირებისათვის საჭირო დამხმარე ობიექტები (რეგლამენტის მე-18 მუხლის მოთხოვნათა დაცვით).'],
    },
    'landSafturi_teritoria': {
      article: 21,
      notes: ['დაუშვებელია ყოველგვარი მშენებლობა, გარდა:'],
      allowed: ['მისი ფუნქციონირებისა და დაცვისთვის საჭირო შენობა-ნაგებობებისა', 'სპეციალური ტურისტული მარშრუტით შეთანხმებული, პანორამული ხედების მქონე ტურისტული ინფრასტრუქტურის შენობა-ნაგებობებისა'],
      exceptional: ['რელიგიური/საკულტო შენობა-ნაგებობა'],
    },
    'satransporto_zona': {
      article: 22,
      allowed: ['ავტოსადგომები', 'ავტოგასამართი სადგურები ან კომპლექსები, აირგასამართი ან აირსავსები საკომპრესორო სადგურები', 'გზატკეცილების გასხვისების ზოლები და სადგურები (აეროსადგურები, საწყლოსნო სადგურები, ავტოსადგურები, რკინიგზის სადგურები)', 'სატრანსპორტო მომსახურების სხვა საზოგადოებრივი სათავსები, კანონმდებლობის შესაბამისად', 'გამწვანებული გზაგამყოფები'],
    },
  };

  function regTable(z) {
    if (!z.reg) return '';
    const rules = ZONE_RULES[z.key] || {};
    const notes = (rules.footnotes || []).map((t) => `<p class="reg-note">${esc(t)}</p>`).join('');
    return `<table class="reg">${REG_NAMES.map(([k, name], i) => `
      <tr><th title="${esc(name)}">${k}</th><td>${esc(name)}</td><td class="num">${esc(z.reg[i])}</td></tr>`).join('')}
      ${rules.floors ? `<tr><th>—</th><td>მაქსიმალური სართულიანობა</td><td class="num">${rules.floors}</td></tr>` : ''}
    </table>${notes}`;
  }

  // Permitted uses and exceptions for the zone window
  function usesHtml(z) {
    const r = ZONE_RULES[z.key];
    if (!r) return '';
    const list = (items) => `<ul class="uses">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
    return `
      ${(r.notes || []).map((t) => `<p class="uses-note">${esc(t)}</p>`).join('')}
      ${r.allowed && r.allowed.length ? `<details class="uses-group" open>
        <summary><span>ნებადართული სახეობები</span><span class="count">${r.allowed.length}</span></summary>${list(r.allowed)}</details>` : ''}
      ${r.exceptional && r.exceptional.length ? `<details class="uses-group">
        <summary><span>საგამონაკლისო წესით დასაშვები</span><span class="count">${r.exceptional.length}</span></summary>${list(r.exceptional)}</details>` : ''}
      <p class="uses-src">წყარო: განაშენიანების მართვის რეგლამენტი, მუხლი ${r.article}</p>`;
  }

  // Most common colour of the solid fills of a layer (the colour the legend shows for it)
  function mainSolidColor(features) {
    const count = {};
    features.filter((f) => f.properties.kind === 'fill' && f.properties.solid)
      .forEach((f) => { count[f.properties.color] = (count[f.properties.color] || 0) + 1; });
    return Object.keys(count).sort((a, b) => count[b] - count[a])[0] || null;
  }

  // Zoning opacity (20–100%), set from the slider in the zoning panel; every page load starts at 80%
  let zoneOpacity = 0.8;
  try { localStorage.removeItem('zoneOpacity'); } catch (e) { /* storage unavailable */ }

  // Hover text: zone name and, when the legend's regulation table has it, K1 / K2 / K3 / H
  function zoneTooltip(entry) {
    const name = `<div class="zone-tip-name">${esc(entry.label)}</div>`;
    if (!entry.reg) return name;
    return `${name}<table class="zone-tip-reg">${REG_NAMES.map(([k, title], i) => `
      <tr><th>${k}</th><td>${esc(title)}</td><td class="num">${esc(entry.reg[i])}</td></tr>`).join('')}</table>`;
  }

  /* Zone hover info: opens 0.5 s after the pointer settles on a zone, follows the pointer,
     and fades/scales in and out (see .zone-tip-inner in styles.css) */
  const HOVER_DELAY = 500;   // ms before the info opens
  const LEAVE_GRACE = 120;   // ms: crossing between two shapes of the same zone does not close it
  const LEAVE_ANIM = 180;    // ms: length of the closing animation
  const hoverTip = L.tooltip({ className: 'zone-tip', direction: 'right', offset: [16, 0], opacity: 1, interactive: false });
  let hoverOpenTimer = null;
  let hoverCloseTimer = null;
  let hoverLatLng = null;
  let hoverContent = null;   // what is (or is about to be) shown
  let hoverShown = false;

  function hoverClear() { clearTimeout(hoverOpenTimer); clearTimeout(hoverCloseTimer); }
  function hoverRemoveNow() {
    hoverClear();
    if (map.hasLayer(hoverTip)) map.removeLayer(hoverTip);
    hoverShown = false;
    hoverContent = null;
  }
  function zoneHoverStart(content, latlng) {
    clearTimeout(hoverCloseTimer);
    hoverLatLng = latlng;
    if (hoverContent === content) return;        // still on the same zone: keep what is open or pending
    if (hoverShown) hoverRemoveNow();             // moved to another zone: start over with the delay
    clearTimeout(hoverOpenTimer);
    hoverContent = content;
    hoverOpenTimer = setTimeout(() => {
      hoverTip.setContent(`<div class="zone-tip-inner">${content}</div>`).setLatLng(hoverLatLng);
      hoverTip.addTo(map);
      hoverShown = true;
    }, HOVER_DELAY);
  }
  function zoneHoverMove(latlng) {
    hoverLatLng = latlng;
    if (hoverShown) hoverTip.setLatLng(latlng);
  }
  function zoneHoverEnd() {
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = setTimeout(() => {
      clearTimeout(hoverOpenTimer);
      if (!hoverShown) { hoverContent = null; return; }
      const inner = hoverTip.getElement() && hoverTip.getElement().querySelector('.zone-tip-inner');
      if (inner) inner.classList.add('is-leaving');
      hoverCloseTimer = setTimeout(hoverRemoveNow, LEAVE_ANIM);
    }, LEAVE_GRACE);
  }
  map.on('movestart zoomstart', hoverRemoveNow);   // the map is moving: close at once
  // pointer left the map: close softly ('mouseleave' fires only on really leaving, unlike Leaflet's bubbling 'mouseout')
  map.getContainer().addEventListener('mouseleave', zoneHoverEnd);

  function makeLayer(entry, features) {
    const main = mainSolidColor(features);
    return L.geoJSON({ type: 'FeatureCollection', features }, {
      renderer: svgRenderer,
      style: (f) => {
        const p = f.properties;
        if (p.kind === 'line') {
          // outlines: the drawing's colour; the city boundary drawn thicker
          return { color: entry.lineColor || p.color, weight: entry.outline ? 3 : 1, opacity: zoneOpacity, fill: false, interactive: false };
        }
        if (!p.solid) {
          // pattern hatch (ANSI31): gray lines over the solid fill
          return { stroke: false, fillColor: `url(#${ANSI31})`, fillOpacity: zoneOpacity, interactive: false };
        }
        // solid fill: legend colour for the zone's own colour, the drawing's colour for anything else
        if (entry.pattern) return { stroke: false, fillColor: `url(#${entry.pattern})`, fillOpacity: zoneOpacity };
        const fill = entry.legend && p.color === main ? entry.fill : p.color;
        return { stroke: false, fillColor: fill, fillOpacity: zoneOpacity };
      },
      onEachFeature: (f, l) => {
        if (f.properties.kind !== 'fill' || !f.properties.solid) return;
        const content = zoneTooltip(entry);
        l.on('mouseover', (e) => zoneHoverStart(content, e.latlng));
        l.on('mousemove', (e) => zoneHoverMove(e.latlng));
        l.on('mouseout', zoneHoverEnd);
      },
    });
  }

  const zones = [];
  const isClosedLine = (f) => {
    const c = f.geometry.coordinates;
    return f.properties.kind === 'line' && c.length >= 4 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
  };

  LEGEND_ZONES.forEach((z) => {
    const features = zoneFeatures.filter((f) => f.properties.layer === z.key);
    if (!features.length) return;
    if (z.fillFromOutlines) {
      const rings = features.filter(isClosedLine).map((f) => f.geometry.coordinates);
      const color = mainSolidColor(features) || z.fill;
      if (rings.length) {
        features.push({
          type: 'Feature',
          properties: { layer: z.key, kind: 'fill', solid: true, color, fromOutlines: true },
          geometry: { type: 'Polygon', coordinates: rings },
        });
      }
    }
    // solid fills first, pattern lines on top, outlines last
    const order = (f) => (f.properties.kind === 'line' ? 2 : f.properties.solid ? 0 : 1);
    features.sort((a, b) => order(a) - order(b));
    z.fills = features.filter((f) => f.properties.kind === 'fill' && f.properties.solid);
    const entry = { ...z, legend: true };
    // zoning is off when the site opens; the zoning panel switches zones on
    zones.push({ ...entry, on: false, layer: makeLayer(entry, features) });
  });
  OTHER_LAYERS.forEach((o) => {
    const features = zoneFeatures.filter((f) => f.properties.layer === o.key);
    if (!features.length) return;
    if (o.fillOutlines) {
      // one fill per closed outline (servitudes may overlap, so no even-odd merging)
      features.filter(isClosedLine).forEach((f) => {
        features.unshift({
          type: 'Feature',
          properties: { layer: o.key, kind: 'fill', solid: true, color: f.properties.color },
          geometry: { type: 'Polygon', coordinates: [f.geometry.coordinates] },
        });
      });
    }
    const count = {};
    features.forEach((f) => { count[f.properties.color] = (count[f.properties.color] || 0) + 1; });
    const fill = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    const entry = { ...o, fill, legend: false };
    zones.push({ ...entry, on: !offInDrawing.has(o.key), layer: makeLayer(entry, features) });
  });
  // The built transport fill goes underneath, so zones filled in the drawing stay on top where they touch
  [...zones.filter((z) => z.fillFromOutlines), ...zones.filter((z) => !z.fillFromOutlines)]
    .forEach((z) => { if (z.on) z.layer.addTo(map); });

  // Zone at a point: inside a fill when an odd number of its rings contain the point (even-odd, as drawn)
  function inRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inFill(lng, lat, f) {
    return f.geometry.coordinates.filter((ring) => inRing(lng, lat, ring)).length % 2 === 1;
  }
  function zonesAt(lat, lng) {
    const found = LEGEND_ZONES.filter((z) => (z.fills || []).some((f) => inFill(lng, lat, f)));
    const drawn = found.filter((z) => !z.fillFromOutlines);
    return drawn.length ? drawn : found;
  }
  // zones that are switched on (shown on the map) at a point
  function visibleZonesAt(lat, lng) {
    return zonesAt(lat, lng).filter((lz) => {
      const z = zones.find((x) => x.key === lz.key);
      return z && map.hasLayer(z.layer);
    });
  }
  function zoneSection(latlng, list = null) {
    if (!latlng) return '';
    const found = list || zonesAt(latlng.lat, latlng.lng);
    if (!found.length) return '<p class="muted">ამ ადგილას ფუნქციური ზონა არ არის მონიშნული.</p>';
    return `${found.map((z) => `
      <div class="zone-card">
        <div class="zone-name"><span class="swatch ${z.hatch ? 'hatch' : ''}" style="--c:${z.fill}"></span>${esc(z.label)}${z.isNew ? ' <span class="zone-new">ახალი სამშენებლო ზონა</span>' : ''}</div>
        ${z.reg ? regTable(z) : ''}
        ${usesHtml(z)}
      </div>`).join('')}`;
  }

  const ZoningPanel = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      // Collapsed to an icon (under the layers icon); expands into the zone list on click
      const div = L.DomUtil.create('div', 'zoning-control');
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      const row = (z, i) => `
            <label class="zone-row">
              <input type="checkbox" data-i="${i}" ${z.on ? 'checked' : ''}>
              <span class="swatch ${z.hatch ? 'hatch' : ''} ${z.swatchClass || ''}" style="--c:${z.fill}"></span>
              <span>${esc(z.label)}</span>
            </label>`;
      div.innerHTML = `
        <button type="button" class="zoning-toggle" aria-expanded="false" aria-controls="zoningPanel" title="ფუნქციური ზონები">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="8" height="8" rx="1.5" fill="#A00A0A"/>
            <rect x="13" y="3" width="8" height="8" rx="1.5" fill="#F59B96"/>
            <rect x="3" y="13" width="8" height="8" rx="1.5" fill="#029E21"/>
            <rect x="13" y="13" width="8" height="8" rx="1.5" fill="#FFFF00" stroke="#808080" stroke-width=".8"/>
          </svg>
        </button>
        <div class="zoning-panel" id="zoningPanel" hidden>
          <div class="zoning-head">
            <span>ფუნქციური ზონები</span>
            <button type="button" class="zoning-close" aria-label="დაკეცვა" title="დაკეცვა">×</button>
          </div>
          <div class="zone-actions">
            <button type="button" data-all="on">ყველას ჩართვა</button>
            <button type="button" data-all="off">ყველას გამორთვა</button>
          </div>
          <label class="cad-toggle">
            <span>საკადასტრო ხაზები</span>
            <input type="checkbox" id="cadToggle" role="switch">
            <span class="switch" aria-hidden="true"></span>
          </label>
          <div class="zone-opacity">
            <label for="zoneOpacity">გამჭვირვალობა</label>
            <input id="zoneOpacity" type="range" min="20" max="100" step="5" value="${Math.round(zoneOpacity * 100)}" aria-describedby="zoneOpacityValue">
            <output id="zoneOpacityValue" for="zoneOpacity">${Math.round(zoneOpacity * 100)}%</output>
          </div>
          ${zones.map((z, i) => (z.legend ? row(z, i) : '')).join('')}
          <div class="zone-sub">სხვა ფენები</div>
          ${zones.map((z, i) => (z.legend ? '' : row(z, i))).join('')}
          <label class="zone-row">
            <input type="checkbox" id="streetToggle" ${map.hasLayer(streetLabels) ? 'checked' : ''}>
            <span class="swatch street" aria-hidden="true">Aa</span>
            <span>ქუჩების დასახელებები</span>
          </label>
        </div>`;
      const toggle = div.querySelector('.zoning-toggle');
      const panelEl = div.querySelector('.zoning-panel');
      const setOpen = (open) => {
        panelEl.hidden = !open;
        toggle.hidden = open;
        toggle.setAttribute('aria-expanded', String(open));
      };
      toggle.addEventListener('click', () => setOpen(true));

      // Cadastral lines on top of the zoning
      const cadToggle = div.querySelector('#cadToggle');
      cadToggle.checked = map.hasLayer(parcels);
      cadToggle.addEventListener('change', () => {
        if (cadToggle.checked) {
          parcels.addTo(map);
          // cadastral lines go on the Norwegian base map: switch the base layer to "საბაზისო რუკა"
          // (the layers menu follows the change by itself)
          [basemap, ortho].forEach((l) => { if (map.hasLayer(l)) map.removeLayer(l); });
          if (!map.hasLayer(norwegian)) norwegian.addTo(map);
        } else {
          map.removeLayer(parcels);
        }
      });

      const slider = div.querySelector('#zoneOpacity');
      const sliderValue = div.querySelector('#zoneOpacityValue');
      slider.addEventListener('input', () => {
        zoneOpacity = Number(slider.value) / 100;
        sliderValue.textContent = `${slider.value}%`;
        zones.forEach((z) => z.layer.setStyle(z.layer.options.style));
      });
      div.querySelector('.zoning-close').addEventListener('click', () => { setOpen(false); toggle.focus(); });
      map.on('click', () => setOpen(false));
      const setZone = (i, on) => {
        const cb = div.querySelector(`input[data-i="${i}"]`);
        if (cb) cb.checked = on;
        if (on) {
          zones[i].layer.addTo(map);
          if (zones[i].fillFromOutlines) zones[i].layer.bringToBack();
        } else map.removeLayer(zones[i].layer);
      };
      div.querySelectorAll('.zone-row input[data-i]').forEach((cb) => {
        cb.addEventListener('change', () => setZone(Number(cb.dataset.i), cb.checked));
      });
      // Street names (not a zone: "ყველას ჩართვა / გამორთვა" leaves it as it is)
      const streetToggle = div.querySelector('#streetToggle');
      streetToggle.addEventListener('change', () => {
        if (streetToggle.checked) streetLabels.addTo(map); else map.removeLayer(streetLabels);
      });
      // "ყველას ჩართვა": every layer in this panel on (zones, cadastral lines, street names) except servitudes;
      // "ყველას გამორთვა": everything in this panel off
      const setCheckbox = (cb, on) => {
        if (cb.checked !== on) { cb.checked = on; cb.dispatchEvent(new Event('change')); }
      };
      div.querySelectorAll('[data-all]').forEach((b) => {
        b.addEventListener('click', () => {
          const on = b.dataset.all === 'on';
          zones.forEach((z, i) => setZone(i, on && z.key !== 'servituti'));
          setCheckbox(cadToggle, on);
          setCheckbox(streetToggle, on);
          if (!on) {
            // everything off: back to the "საკადასტრო რუკა" base map (the layers menu follows by itself)
            [norwegian, ortho].forEach((l) => { if (map.hasLayer(l)) map.removeLayer(l); });
            if (!map.hasLayer(basemap)) basemap.addTo(map);
          }
        });
      });
      return div;
    },
  });
  new ZoningPanel().addTo(map);

  /* ---------- Batumi only ---------- */
  // Everything outside the municipality boundary (from the zoning drawing) is covered by an opaque mask,
  // and panning/zooming is kept around Batumi. The drawing has the boundary twice; one copy is used.
  const boundaryFeature = zoneFeatures.find((f) => f.properties.layer === 'ბათუმის_საზღვარი' && f.properties.kind === 'line');
  const boundaryRing = boundaryFeature ? boundaryFeature.geometry.coordinates : null; // [lng, lat]
  const insideBatumi = (lat, lng) => !boundaryRing || inRing(lng, lat, boundaryRing);

  if (boundaryRing) {
    const boundaryLatLngs = boundaryRing.map(([lng, lat]) => [lat, lng]);
    const world = [[-85, -180], [85, -180], [85, 180], [-85, 180]];
    map.createPane('outsideMask');
    const maskPane = map.getPane('outsideMask');
    maskPane.style.zIndex = 450; // above tiles and zones, below tooltips and popups
    maskPane.style.pointerEvents = 'none';
    // Land and sea outside Batumi at 80% opacity, applied to the layer as a whole so the colours don't mix
    maskPane.style.opacity = '0.8';
    map.createPane('batumiBoundary');
    map.getPane('batumiBoundary').style.zIndex = 460;
    map.getPane('batumiBoundary').style.pointerEvents = 'none';
    // Outside Batumi: land dark green, sea light blue (sea shape from the OpenStreetMap coastline, sea-data.js)
    const OUTSIDE_LAND = '#1E4630';
    const OUTSIDE_SEA = '#A8D8EA';
    const maskRenderer = L.svg({ pane: 'outsideMask' });
    const base = { renderer: maskRenderer, pane: 'outsideMask', stroke: false, fillOpacity: 1, interactive: false };
    L.polygon([world, boundaryLatLngs], { ...base, fillColor: OUTSIDE_LAND }).addTo(map);

    if (Array.isArray(window.SEA_RING) && window.SEA_RING.length) {
      // The sea polygon also covers Batumi's own waters; an SVG mask cut to the Batumi boundary keeps it outside only
      const svg = maskRenderer._container;
      const NS = 'http://www.w3.org/2000/svg';
      const defs = document.createElementNS(NS, 'defs');
      const mask = document.createElementNS(NS, 'mask');
      mask.setAttribute('id', 'outside-batumi');
      mask.setAttribute('maskUnits', 'userSpaceOnUse');
      ['x', 'y'].forEach((a) => mask.setAttribute(a, '-10000000'));
      ['width', 'height'].forEach((a) => mask.setAttribute(a, '20000000'));
      const all = document.createElementNS(NS, 'rect');
      ['x', 'y'].forEach((a) => all.setAttribute(a, '-10000000'));
      ['width', 'height'].forEach((a) => all.setAttribute(a, '20000000'));
      all.setAttribute('fill', 'white');
      mask.appendChild(all);
      defs.appendChild(mask);
      svg.insertBefore(defs, svg.firstChild);

      // Batumi shape drawn black inside the mask; Leaflet keeps its path updated on pan and zoom
      const cutter = L.polygon(boundaryLatLngs, { ...base, fillColor: '#000000' }).addTo(map);
      mask.appendChild(cutter._path);

      const sea = L.polygon(window.SEA_RING, { ...base, fillColor: OUTSIDE_SEA }).addTo(map);
      sea._path.setAttribute('mask', 'url(#outside-batumi)');
    }
    L.polyline(boundaryLatLngs, {
      renderer: L.svg({ pane: 'batumiBoundary' }), pane: 'batumiBoundary', color: '#FF0000', weight: 2.5, interactive: false,
    }).addTo(map);

    const batumiBounds = L.latLngBounds(boundaryLatLngs);
    // Room for the search bar on top and the side controls
    const FIT = { paddingTopLeft: [24, 76], paddingBottomRight: [72, 24] };
    // getBoundsZoom clamps to the current minZoom, so lift it while measuring
    const fitZoom = () => {
      const prevMin = map.options.minZoom;
      map.options.minZoom = 0;
      const z = map.getBoundsZoom(batumiBounds, false, L.point(24 + 72, 76 + 24));
      map.options.minZoom = prevMin;
      return z;
    };
    const showWholeBatumi = () => {
      map.invalidateSize();
      map.setMinZoom(fitZoom());
      map.fitBounds(batumiBounds, FIT);
    };
    map.setMaxBounds(batumiBounds.pad(0.1));
    map.options.maxBoundsViscosity = 1;    // Fit once the page is laid out; later size changes are handled by the resize handler below
    showWholeBatumi();
    requestAnimationFrame(showWholeBatumi);
    // When the window size changes, the whole municipality must still be reachable
    let resizeTimer;
    map.on('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const z = fitZoom();
        const zoomedOutFully = map.getZoom() <= map.getMinZoom() + 0.01;
        map.setMinZoom(z);
        if (zoomedOutFully) map.fitBounds(batumiBounds, FIT);
      }, 150);
    });
  }

  const highlight = L.layerGroup().addTo(map);

  /* ---------- Panel helpers ---------- */
  // Left column with two independent windows: parcel information (top) and zone information (below).
  // Each window opens when it has something to show and closes on its own X; the column as a whole
  // collapses to the small icon (‹ in either window) and opens again from it.
  const side = $('#side');
  const body = $('#panelBody');
  const panel = $('#panel');
  const zoneBody = $('#zoneBody');
  const zonePanel = $('#zonePanel');
  const panelOpenBtn = $('#panelOpen');
  function setPanel(open) {          // open or collapse the whole column
    side.hidden = !open;
    panelOpenBtn.hidden = open;
  }
  function afterWindowClosed() {     // both windows closed: no column and no icon
    if (panel.hidden && zonePanel.hidden) { side.hidden = true; panelOpenBtn.hidden = true; }
  }
  const setBody = (html) => { body.innerHTML = html; body.scrollTop = 0; panel.hidden = false; setPanel(true); };
  const setZoneBody = (html) => { zoneBody.innerHTML = html; zoneBody.scrollTop = 0; zonePanel.hidden = false; setPanel(true); };
  const hideZone = () => { zonePanel.hidden = true; };
  const notice = (msg, cls = '') => { hideZone(); setBody(`<div class="notice ${cls}">${esc(msg)}</div>`); };
  const skeleton = () => { hideZone(); setBody('<div class="skeleton" aria-label="იტვირთება"><div></div><div></div><div></div></div>'); };

  let toastTimer;
  function toast(msg) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 2200);
  }

  /* ---------- Geometry ---------- */
  // lon/lat -> EPSG:3857 metres (the portal uses these bbox values)
  function toMercator(lng, lat) {
    const R = 6378137;
    return {
      x: (lng * Math.PI / 180) * R,
      y: Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * R,
    };
  }

  // WKT (lon lat pairs) -> Leaflet rings ([lat, lng])
  function wktToRings(wkt) {
    const rings = [];
    const re = /\(([^()]+)\)/g;
    let m;
    while ((m = re.exec(wkt))) {
      const ring = m[1].split(',').map((pair) => {
        const [lng, lat] = pair.trim().split(/\s+/).map(Number);
        return [lat, lng];
      }).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
      if (ring.length >= 3) rings.push(ring);
    }
    return rings;
  }

  function drawShape(wkt, fit) {
    highlight.clearLayers();
    const rings = wktToRings(wkt || '');
    if (!rings.length) return;
    const poly = L.polygon(rings, { color: '#ff6a00', weight: 3, fillColor: '#ff6a00', fillOpacity: 0.18 });
    highlight.addLayer(poly);
    if (fit) map.fitBounds(poly.getBounds(), { padding: [60, 60], maxZoom: 19 });
  }

  /* ---------- Parsing maps.gov.ge info HTML ---------- */
  const LINK_OK = /^https:\/\/(bs\.napr\.gov\.ge|maps\.gov\.ge)\//;

  function linkItem(a) {
    const href = a.getAttribute('href') || '';
    if (!LINK_OK.test(href)) return null;
    const text = clean(a.textContent);
    const date = (text.match(/\d{2}\.\d{2}\.\d{4}/) || [''])[0];
    const num = (text.match(/\d{4,}/) || [text])[0];
    return { text, num, date, href };
  }

  // Source titles look like "საკადასტრო გეგმა (3)"; normalise to the two groups we show
  function docGroupTitle(raw) {
    if (/საკადასტრო\s*გეგმა/.test(raw)) return 'საკადასტრო გეგმები';
    if (/ამონაწერი/.test(raw)) return 'ამონაწერი საჯარო რეესტრიდან';
    return null;
  }

  function collect(el, items) {
    // Map-click pages list documents as flat links (no group wrapper)
    if (el.matches('a')) {
      const link = linkItem(el);
      if (link) items.push({ link });
      return;
    }
    if (el.matches('label.expandable')) {
      const rawName = clean(el.querySelector('span')?.textContent);
      const name = docGroupTitle(rawName) || rawName.replace(/\s*\(\d+\)\s*$/, '');
      const seen = new Set();
      const links = [...el.querySelectorAll('a')]
        .map(linkItem)
        .filter((l) => l && !seen.has(l.href) && seen.add(l.href));
      items.push({ group: name, links });
    } else if (el.querySelector('p')) {
      el.querySelectorAll('p').forEach((p) => {
        const t = clean(p.textContent);
        if (t) items.push({ text: t });
      });
    } else if (el.querySelector('a')) {
      const seen = new Set();
      const links = [...el.querySelectorAll('a')]
        .map(linkItem)
        .filter((l) => l && !seen.has(l.href) && seen.add(l.href));
      if (links.length) items.push({ links });
    } else {
      const t = clean(el.textContent);
      if (t) items.push({ text: t });
    }
  }

  function parseInfo(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const facts = [];
    doc.querySelectorAll('.text-sm.text-gray-600').forEach((label) => {
      const key = clean(label.textContent);
      const value = clean(label.nextElementSibling?.textContent);
      if (key && value) facts.push([key, value]);
    });

    const sections = [];
    doc.querySelectorAll('.font-bold').forEach((title) => {
      const name = clean(title.textContent);
      if (!name) return;
      const items = [];
      let s = title.nextElementSibling;
      while (s && !s.matches('.font-bold')) {
        collect(s, items);
        s = s.nextElementSibling;
      }
      sections.push({ title: name, items });
    });

    // A map click can return several objects, each with its own "დოკუმენტები"/"მესაკუთრეები" block
    const merged = new Map();
    sections.forEach((s) => {
      if (!merged.has(s.title)) merged.set(s.title, { title: s.title, items: [] });
      merged.get(s.title).items.push(...s.items);
    });

    return { facts, sections: [...merged.values()] };
  }

  /* ---------- Rendering ---------- */
  const GROUP_ORDER = ['საკადასტრო გეგმები', 'ამონაწერი საჯარო რეესტრიდან'];

  // Every document link is put into its type group, whether the page wraps it in a group or not
  function renderItems(items) {
    const texts = [...new Set(items.filter((i) => i.text).map((i) => i.text))].map((text) => ({ text }));
    let out = '';
    if (texts.length) {
      out += `<ul class="owners">${texts.map((t) => `<li>${esc(t.text)}</li>`).join('')}</ul>`;
    }

    const groups = new Map();
    const add = (name, link) => {
      if (!groups.has(name)) groups.set(name, []);
      const list = groups.get(name);
      if (!list.some((x) => x.href === link.href)) list.push(link);
    };
    items.forEach((i) => {
      if (i.group !== undefined) i.links.forEach((l) => add(i.group, l));
      else if (i.link) add(docGroupTitle(i.link.text) || 'სხვა დოკუმენტები', i.link);
      else if (i.links) i.links.forEach((l) => add(docGroupTitle(l.text) || 'სხვა დოკუმენტები', l));
    });

    const order = [
      ...GROUP_ORDER.filter((n) => groups.has(n)),
      ...[...groups.keys()].filter((n) => !GROUP_ORDER.includes(n)),
    ];
    order.forEach((name) => {
      const links = groups.get(name);
      out += `<details class="doc-group">
        <summary><span>${esc(name)}</span><span class="count">${links.length}</span></summary>
        ${renderLinks(links)}
      </details>`;
    });
    return out;
  }

  function renderLinks(links) {
    return `<ul>${links.map((l) => `
      <li><a href="${esc(l.href)}" target="_blank" rel="noopener"><span>${esc(l.num || l.text)}</span><time>${esc(l.date)}</time></a></li>`).join('')}</ul>`;
  }

  function renderCard(info, fallbackCode = '', latlng = null) {
    const val = (k) => info.facts.find((f) => f[0] === k)?.[1] || '';
    const code = val('საკადასტრო კოდი') || fallbackCode;
    const area = val('ფართობი');
    const rest = info.facts.filter((f) => f[0] !== 'საკადასტრო კოდი' && f[0] !== 'ფართობი');

    if (!code && !info.sections.length && !rest.length) {
      return notice('ამ ობიექტზე მონაცემები ვერ მოიძებნა.');
    }

    const factsHtml = [
      area ? `<div><dt>ფართობი</dt><dd>${esc(area)}</dd></div>` : '',
      ...rest.map(([k, v]) => `<div class="${v.length > 28 ? 'wide' : ''}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`),
    ].join('');

    const sectionsHtml = info.sections
      .filter((s) => s.items.length)
      .map((s) => `<h3 class="sec-title">${esc(s.title)}</h3>${renderItems(s.items)}`)
      .join('');

    setBody(`
      <article class="obj">
        <div class="obj-head">
          <div>
            <span class="obj-type">ნაკვეთი</span>
            <div class="obj-title">${esc(code || '—')}</div>
          </div>
        </div>
        ${factsHtml ? `<dl class="facts">${factsHtml}</dl>` : ''}
        ${sectionsHtml}
        <div class="actions">
          <button type="button" class="btn-secondary" data-copy="${esc(code)}">კოდის კოპირება</button>
          <a class="btn-secondary" href="${SRC}/map/portal/" target="_blank" rel="noopener">maps.gov.ge ↗</a>
        </div>
        <p class="notice" style="margin-top:16px">მონაცემები აღებულია საჯაროდ. ეს არ არის ოფიციალური ამონაწერი — იურიდიული მიზნებისთვის გამოიყენეთ საჯარო რეესტრის დოკუმენტი.</p>
      </article>`);
    // the zone(s) at the parcel go to their own window
    if (latlng) setZoneBody(zoneSection(latlng)); else hideZone();
  }

  /* ---------- Data access ---------- */
  // Click on map -> parcel at that point
  // Each new request gets a number; a response that is no longer the latest is dropped
  let reqSeq = 0;

  async function pointQuery(lat, lng) {
    const id = ++reqSeq;
    skeleton();
    highlight.clearLayers();
    const { x, y } = toMercator(lng, lat);
    const d = 12;
    const bbox = [x - d, y - d, x + d, y + d].join(',');
    const q = `lang=ka&coords=${lng},${lat}&zoom=19&projection=EPSG:4326&bbox=${bbox}`;
    try {
      const [html, json] = await Promise.all([
        fetch(`${SRC}/lr/bo/mg/getinfo?${q}`).then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }),
        fetch(`${SRC}/lr/bo/mg/getinfo?${q}&fmt=json&res=shp`).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
      ]);
      if (id !== reqSeq) return;
      const item = json?.data?.[0];
      if (!item) return notice('ამ წერტილზე ნაკვეთი ვერ მოიძებნა. სცადეთ სხვა ადგილი.');
      renderCard(parseInfo(html), item.name, L.latLng(lat, lng));
      drawShape(item.shape, false);
    } catch (e) {
      if (id === reqSeq) notice(ERR_TEXT, 'error');
    }
  }

  // Search by cadastral code or address
  let lastResults = [];
  async function search(keyword) {
    const id = ++reqSeq;
    skeleton();
    highlight.clearLayers();
    try {
      const res = await fetch(`${SRC}/map/portal/search`, {
        method: 'POST',
        body: new URLSearchParams({ keyword }),
      });
      if (!res.ok) throw new Error(res.status);
      const json = await res.json();
      if (id !== reqSeq) return;
      const all = Array.isArray(json.result) ? json.result : [];
      // Batumi cadastral codes are in zone 05
      const list = all.filter((r) => clean(r.name).startsWith('05.'));
      if (!list.length) {
        return notice(all.length
          ? 'ნაპოვნი ობიექტი ბათუმის მუნიციპალიტეტის გარეთაა.'
          : 'შედეგი ვერ მოიძებნა. სცადეთ სხვა კოდი ან მისამართი.');
      }
      const exact = list.find((r) => clean(r.name) === keyword);
      if (exact) return openRecord(exact, id);
      if (list.length === 1) return openRecord(list[0], id);
      lastResults = list;
      setBody(`
        <p class="results-head">ნაპოვნია: ${list.length}</p>
        <ul class="result-list">
          ${list.map((r, i) => `
            <li><button type="button" class="result-item" data-idx="${i}">
              <strong>${esc(r.name)}</strong>
              <span>${esc(clean(r.descript))}</span>
            </button></li>`).join('')}
        </ul>`);
    } catch (e) {
      if (id === reqSeq) notice(ERR_TEXT, 'error');
    }
  }

  async function openRecord(r, id = ++reqSeq) {
    const info = r.details?.info_link || '';
    const geo = r.details?.geometry_link || '';
    if (!info.startsWith('/lr/bo/mg/getinfo')) return notice('ამ ჩანაწერის მონაცემები ვერ გაიხსნა.', 'error');
    skeleton();
    try {
      const [html, geoJson] = await Promise.all([
        fetch(SRC + info).then((res) => { if (!res.ok) throw new Error(res.status); return res.text(); }),
        geo.startsWith('/lr/bo/mg/getinfo')
          ? fetch(SRC + geo).then((res) => (res.ok ? res.json() : null)).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (id !== reqSeq) return;
      const shape = geoJson?.data?.[0]?.shape;
      const rings = shape ? wktToRings(shape) : [];
      const center = rings.length ? L.polygon(rings).getBounds().getCenter() : null;
      if (center && !insideBatumi(center.lat, center.lng)) return notice('ეს ობიექტი ბათუმის მუნიციპალიტეტის გარეთაა.');
      renderCard(parseInfo(html), r.name, center);
      if (shape) drawShape(shape, true);
    } catch (e) {
      if (id === reqSeq) notice(ERR_TEXT, 'error');
    }
  }

  /* ---------- Events ---------- */
  const form = $('#searchForm');
  const input = $('#q');

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = clean(input.value);
    if (q.length < 3) return notice('შეიყვანეთ მინიმუმ 3 სიმბოლო.', 'error');
    clearTimeout(autoTimer);
    lastAuto = q;
    search(q);
  });

  // While typing: once the text is a complete cadastral code, open the parcel and zoom to it
  // (zone.sector.quarter.parcel, optionally followed by building/unit parts, e.g. 05.22.45.009 or 05.22.45.009.01.501)
  const FULL_CODE = /^\d{2}\.\d{2}\.\d{2}\.\d{3}(\.\d{2,3}){0,2}$/;
  let autoTimer = null;
  let lastAuto = '';
  input.addEventListener('input', () => {
    clearTimeout(autoTimer);
    const q = clean(input.value);
    if (!FULL_CODE.test(q) || q === lastAuto) return;
    autoTimer = setTimeout(() => { lastAuto = q; search(q); }, 450);
  });

  body.addEventListener('click', (e) => {
    const item = e.target.closest('.result-item');
    if (item) return openRecord(lastResults[Number(item.dataset.idx)]);
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const code = copy.dataset.copy;
      if (!code) return;
      navigator.clipboard?.writeText(code)
        .then(() => toast('კოდი დაკოპირდა'))
        .catch(() => toast(code));
    }
  });

  map.on('click', (e) => {
    if (!infoMode) {
      // info button off: no parcel lookup; a click on a zone shown on the map opens the zone window
      const found = insideBatumi(e.latlng.lat, e.latlng.lng) ? visibleZonesAt(e.latlng.lat, e.latlng.lng) : [];
      if (found.length) setZoneBody(zoneSection(e.latlng, found));
      return;
    }
    if (!insideBatumi(e.latlng.lat, e.latlng.lng)) return toast('აირჩიეთ ნაკვეთი ბათუმის ტერიტორიაზე');
    if (map.getZoom() < 15) return toast('გაადიდეთ რუკა ნაკვეთის ასარჩევად');
    pointQuery(e.latlng.lat, e.latlng.lng);
  });

  // ‹ in either window: collapse the column to the icon
  document.querySelectorAll('#side [data-collapse]').forEach((b) => {
    b.addEventListener('click', () => { setPanel(false); panelOpenBtn.focus(); });
  });
  // X on the parcel window: close it, clear the selection, cancel a lookup in progress
  $('#panelClose').addEventListener('click', () => {
    reqSeq++;
    highlight.clearLayers();
    panel.hidden = true;
    afterWindowClosed();
  });
  // X on the zone window: close only that window
  $('#zonePanelClose').addEventListener('click', () => {
    zonePanel.hidden = true;
    afterWindowClosed();
  });
  panelOpenBtn.addEventListener('click', () => setPanel(true));
})();
