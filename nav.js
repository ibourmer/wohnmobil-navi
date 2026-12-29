// Reine Navigationslogik ohne Browser-Abhängigkeiten (getestet in nav.test.js)
(function (root) {
  // Abstand in Metern (für die kurzen Strecken hier genau genug)
  function dist(a, b) {
    const k = Math.PI / 180, x = (b[1] - a[1]) * k * Math.cos((a[0] + b[0]) / 2 * k), y = (b[0] - a[0]) * k;
    return Math.hypot(x, y) * 6371000;
  }

  // Valhalla liefert die Strecke als Polyline mit 6 Nachkommastellen
  function decode(s) {
    const out = []; let i = 0, lat = 0, lon = 0;
    const next = () => {
      let r = 0, shift = 0, b;
      do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << shift; shift += 5; } while (b >= 32);
      return r & 1 ? ~(r >> 1) : r >> 1;
    };
    while (i < s.length) { lat += next(); lon += next(); out.push([lat / 1e6, lon / 1e6]); }
    return out;
  }

  function vehicleOptions(v) {
    return {
      height: v.height, width: v.width, weight: v.weight, length: v.length,
      axle_count: 2,
      axle_load: v.weight, // Achslast unbekannt; mehr als das Gesamtgewicht kann sie nie sein
      top_speed: 100,      // Autobahn-Limit in Deutschland für Wohnmobile über 3,5 t
      ...(v.ignoreBans && { hgv_no_access_penalty: 0 }), // Lkw-Verbote erlauben, Maße und Gewicht gelten weiter
    };
  }

  function routeRequest(from, to, vehicle, heading) {
    const start = { lat: from[0], lon: from[1] };
    if (heading != null) { start.heading = Math.round(heading) % 360; start.heading_tolerance = 60; }
    return {
      locations: [start, { lat: to[0], lon: to[1] }],
      // Ohne Fahrzeugmaße: normale Pkw-Route
      ...(vehicle ? { costing: 'truck', costing_options: { truck: vehicleOptions(vehicle) } } : { costing: 'auto' }),
      units: 'kilometers', language: 'de-DE',
    };
  }

  // Valhalla prüft die Straße, auf der die Route beginnt, nicht auf Höhe, Breite usw.
  // Deshalb hier die Beschränkungen aus einer /locate-Antwort selbst vergleichen.
  function startLimits(located, v) {
    const own = { max_height: ['Höhe', v.height, 'm'], max_width: ['Breite', v.width, 'm'],
      max_weight: ['Gewicht', v.weight, 't'], max_length: ['Länge', v.length, 'm'] };
    const found = new Set();
    for (const e of located[0].edges || []) for (const r of e.access_restrictions || []) {
      const o = own[r.type];
      if (o && r.truck && r.value < o[1]) found.add(`${o[0]} ${String(+r.value.toFixed(2)).replace('.', ',')} ${o[2]}`);
    }
    return [...found];
  }

  // Overpass-Abfrage: Straßen mit Gewichtsgrenze bis 3,5 t oder Verbot für Lkw (Zeichen 253, gilt für Kfz über 3,5 t)
  function limitsQuery(s, w, n, e) {
    const road = '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road)(_link)?$"]';
    return `[out:json][timeout:20][bbox:${[s, w, n, e].map(x => x.toFixed(4))}];(` +
      `way${road}["hgv"~"^(no|destination|delivery)$"];` +
      `way${road}["hgv:conditional"~"no.*3[.]5"];` +
      `way${road}[~"^max(weight|weightrating|gcweight)(:hgv)?$"~"^([0-2]([.][0-9]+)?|3([.][0-5]+)?)( ?t)?$"];` +
      `);out tags geom qt;`;
  }
  // Beschreibt die Beschränkung einer Straße; null, wenn keine zutrifft
  function limitOf(tags) {
    for (const k of ['maxweight', 'maxweightrating', 'maxgcweight', 'maxweight:hgv', 'maxweightrating:hgv']) {
      const t = parseFloat(tags[k]);
      if (t <= 3.5) return { sign: String(t).replace('.', ',') + 't', text: `Nur bis ${String(t).replace('.', ',')} t` };
    }
    if (tags.hgv === 'no') return { sign: 'Lkw', text: 'Lkw-Verbot: gilt für Fahrzeuge über 3,5 t' };
    if (/^(destination|delivery)$/.test(tags.hgv || '')) return { sign: 'Lkw', text: 'Lkw-Verbot, Anlieger frei: gilt für Fahrzeuge über 3,5 t' };
    if (/no.*3\.5/.test(tags['hgv:conditional'] || '')) return { sign: 'Lkw', text: 'Lkw-Verbot über 3,5 t mit Zusatzbedingung' };
    return null;
  }

  // Die zwei Straßen mit dem größten Anteil, um Routen unterscheiden zu können
  function mainRoads(maneuvers) {
    const km = {};
    for (const m of maneuvers) { const n = m.street_names?.[0]; if (n) km[n] = (km[n] || 0) + m.length; }
    return Object.keys(km).sort((a, b) => km[b] - km[a]).slice(0, 2);
  }

  function buildRoute(trip) {
    const leg = trip.legs[0], shape = decode(leg.shape), cum = [0];
    for (let i = 1; i < shape.length; i++) cum.push(cum[i - 1] + dist(shape[i - 1], shape[i]));
    return {
      shape, cum, length: cum[cum.length - 1], time: trip.summary.time, via: mainRoads(leg.maneuvers),
      steps: leg.maneuvers.map(m => ({
        type: m.type, text: m.instruction, at: cum[m.begin_shape_index], time: m.time,
        alert: m.verbal_transition_alert_instruction || m.instruction,
        say: m.verbal_pre_transition_instruction || m.instruction,
      })),
    };
  }

  function snap(route, p, from, to) {
    const { shape, cum } = route, k = Math.PI / 180, c = Math.cos(p[0] * k), m = 6371000 * k;
    let best = { off: Infinity, along: 0 };
    for (let i = 0; i < shape.length - 1; i++) {
      if (cum[i + 1] < from || cum[i] > to) continue;
      const ax = (shape[i][1] - p[1]) * c * m, ay = (shape[i][0] - p[0]) * m;
      const dx = (shape[i + 1][1] - shape[i][1]) * c * m, dy = (shape[i + 1][0] - shape[i][0]) * m;
      const l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
      const off = Math.hypot(ax + t * dx, ay + t * dy);
      if (off < best.off) best = { off, along: cum[i] + t * (cum[i + 1] - cum[i]) };
    }
    return best;
  }

  // Erst nahe der letzten Position suchen, damit Kreuzungen der Route mit sich selbst nicht stören
  function progress(route, p, last) {
    let s = snap(route, p, last - 100, last + 2000);
    if (s.off > 50) s = snap(route, p, 0, Infinity);
    let n = route.steps.findIndex(x => x.at > s.along + 5);
    if (n < 0) n = route.steps.length - 1;
    const cur = route.steps[Math.max(0, n - 1)], next = route.steps[n];
    const span = next.at - cur.at, toNext = Math.max(0, next.at - s.along);
    let time = span > 0 ? cur.time * Math.min(1, toNext / span) : 0;
    for (let i = n; i < route.steps.length; i++) time += route.steps[i].time;
    return { off: s.off, along: s.along, next: n, toNext, left: route.length - s.along, time };
  }

  // ---------- Export für Google Maps und Apple Karten ----------
  const MAX_PINS = 8; // Google erlaubt 9, der Routendienst zum Prüfen aber nur 10 Orte samt Start und Ziel

  function pointAt(route, along) {
    const { shape, cum } = route;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= along) lo = m; else hi = m; }
    const t = cum[hi] > cum[lo] ? (along - cum[lo]) / (cum[hi] - cum[lo]) : 0;
    return [0, 1].map(i => shape[lo][i] + t * (shape[hi][i] - shape[lo][i]));
  }

  // Reststrecke ab einer Position, für die Übergabe während der Fahrt
  function restOf(route, along) {
    const i = route.cum.findIndex(c => c > along);
    if (i < 0) return route;
    return {
      shape: [pointAt(route, along), ...route.shape.slice(i)], cum: [0, ...route.cum.slice(i).map(c => c - along)],
      length: route.length - along, time: route.time * (1 - along / route.length), steps: route.steps.filter(s => s.at > along).map(s => ({ ...s, at: s.at - along })),
    };
  }

  // Stelle für die Beschriftung: Mitte des längsten Stücks, das keine andere Route teilt
  function labelPoint(route, others) {
    let part = [0, route.length];
    for (const o of others) {
      const own = deviations(route, o).map(([a, b]) => [Math.max(a, part[0]), Math.min(b, part[1])]).sort((a, b) => b[1] - b[0] - a[1] + a[0])[0];
      if (own && own[1] > own[0]) part = own;
    }
    return pointAt(route, (part[0] + part[1]) / 2);
  }

  // Abschnitte [von, bis] in Metern, auf denen Route a nicht auf Route b liegt (Raster von etwa 45 m)
  function deviations(a, b) {
    const k = Math.cos(a.shape[0][0] * Math.PI / 180), cells = new Set(), runs = [];
    const cell = p => [Math.round(p[0] * 2500), Math.round(p[1] * 2500 * k)];
    for (let d = 0; d < b.length; d += 25) cells.add(cell(pointAt(b, d)).join());
    const covered = p => {
      const [y, x] = cell(p);
      for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) if (cells.has((y + i) + ',' + (x + j))) return true;
      return false;
    };
    for (let d = 0; d < a.length; d += 50) {
      if (covered(pointAt(a, d))) continue;
      const last = runs[runs.length - 1];
      if (last && d - last[1] <= 300) last[1] = d; else runs.push([d, d]);
    }
    return runs.filter(r => r[1] - r[0] >= 100);
  }

  // Punkt im mittleren Teil des Abschnitts, möglichst weit weg von Abzweigungen
  function pickPin(route, [from, to]) {
    let best = -1, at = (from + to) / 2;
    for (let i = 0; i <= 20; i++) {
      const d = from + (to - from) * (.3 + .02 * i);
      const clear = Math.min(200, ...route.steps.map(s => Math.abs(s.at - d))) - Math.abs(i - 10);
      if (clear > best) { best = clear; at = d; }
    }
    return at;
  }
  function largestGap(from, to, pins) {
    const e = [from, ...pins.filter(p => p > from && p < to), to];
    let g = [from, from];
    for (let i = 1; i < e.length; i++) if (e[i] - e[i - 1] > g[1] - g[0]) g = [e[i - 1], e[i]];
    return g;
  }

  // Setzt möglichst wenige Zwischenpunkte.
  // carRoutes(punkte, gesperrt): Pkw-Routen über diese Punkte (beste zuerst, [] wenn unmöglich); `gesperrt` ist eine zu meidende Stelle.
  // womoRoute(punkte): Route mit Fahrzeugmaßen, null wenn unmöglich. Fehlt sie (Pkw), entfällt die Prüfung auf Beschränkungen.
  // hold: Die Route wurde bewusst gewählt und soll genau gehalten werden.
  async function planPins(route, carRoutes, womoRoute, hold) {
    const pins = [], points = () => pins.map(p => pointAt(route, p));
    const byLength = (a, b) => b[1] - b[0] - a[1] + a[0], sum = r => r.reduce((s, [a, b]) => s + b - a, 0);
    const add = p => { if (pins.length < MAX_PINS) { pins.push(p); pins.sort((a, b) => a - b); return true; } return false; };
    // Kann das Womo diese Pkw-Route nicht genauso fahren?
    const restricted = async car => {
      let devs = deviations(car, route), check = [];
      // Zweiter Versuch mit mehr Punkten: Das Womo bevorzugt manchmal nur andere Straßen, ohne dass etwas gesperrt ist
      for (let i = 0; i < 2 && devs.length; i++) {
        const more = devs.sort(byLength).slice(0, MAX_PINS - check.length).map(d => pickPin(car, largestGap(d[0], d[1], check)));
        if (!more.length) break;
        check = [...check, ...more].sort((a, b) => a - b);
        const womo = await womoRoute(check.map(p => pointAt(car, p)));
        if (!womo) return true;
        devs = deviations(car, womo);
      }
      return devs.length > 0;
    };
    const follow = async car => {
      let devs = deviations(route, car);
      for (let round = 0; round < 5 && devs.length && pins.length < MAX_PINS; round++) {
        let added = false;
        for (const [from, to] of devs.sort(byLength)) {
          const g = largestGap(from, to, pins);
          if (g[1] - g[0] >= 100) added = add(pickPin(route, g)) || added;
        }
        if (!added) break;
        devs = deviations(route, (await carRoutes(points()))[0]);
      }
    };

    const base = await carRoutes([]);
    if (hold || (womoRoute && await restricted(base[0]))) await follow(base[0]);

    let risk = 0;
    if (womoRoute) {
      // Karten-Apps wählen wegen Verkehr oder eigener Daten auch andere Strecken. Deshalb unsere Route stückweise sperren
      // und die Ausweichstrecken prüfen: Ist eine für das Womo verboten, kommt dort ein Punkt hin.
      const count = Math.min(10, Math.max(3, Math.ceil(route.length / 30000))), limit = route.time + Math.max(900, route.time * .1);
      let probes = Array.from({ length: count }, (_, i) => route.length * (i + .5) / count), extra = pins.length ? [] : base.slice(1);
      const seen = new Set();
      for (let round = 0; round < 3 && probes.length; round++) {
        const found = [...extra, ...(await Promise.all(probes.map(d => carRoutes(points(), pointAt(route, d))))).map(r => r[0])];
        extra = [];
        const detours = found.filter(c => {
          if (!c || c.time > limit) return false;
          const key = deviations(route, c).map(r => r.map(x => Math.round(x / 500))).join();
          return key && !seen.has(key) && seen.add(key);
        });
        const flags = await Promise.all(detours.map(restricted));
        const bad = detours.filter((_, i) => flags[i]), next = [];
        for (const run of bad.flatMap(c => deviations(route, c)).sort((a, b) => a[1] - a[0] - b[1] + b[0])) {
          if (next.some(n => n.pin > run[0] && n.pin < run[1])) continue; // ein neuer Punkt deckt dieses Stück schon ab
          const g = largestGap(run[0], run[1], pins), pin = pickPin(route, g);
          if (g[1] - g[0] < 100) continue;
          if (add(pin)) next.push({ pin, g }); else risk += run[1] - run[0];
        }
        // Rund um neue Punkte noch einmal prüfen
        probes = next.filter(({ g }) => g[1] - g[0] > 5000).flatMap(({ pin, g }) => [(g[0] + pin) / 2, (pin + g[1]) / 2]);
      }
    }
    const car = (await carRoutes(points()))[0], off = Math.max(sum(deviations(route, car)), sum(deviations(car, route)));
    return { points: points(), open: off && (hold || (womoRoute && await restricted(car))) ? Math.max(off, risk) : risk };
  }

  // from = null: Start am aktuellen Standort
  const c = p => p.map(x => x.toFixed(6)).join(',');
  function googleLink(from, to, points) {
    const q = { api: 1, ...(from && { origin: c(from) }), destination: c(to), travelmode: 'driving', ...(points.length && { waypoints: points.map(c).join('|') }) };
    return 'https://www.google.com/maps/dir/?' + new URLSearchParams(q);
  }

  function appleLink(from, to, points) { // ab iOS 18.4
    const q = [...(from ? [['source', c(from)]] : []), ['destination', c(to)], ...points.map(p => ['waypoint', c(p)]), ['mode', 'driving']];
    return 'https://maps.apple.com/directions?' + new URLSearchParams(q);
  }

  function fmtDist(m) {
    if (m >= 10000) return Math.round(m / 1000) + ' km';
    if (m >= 1000) return (m / 1000).toFixed(1).replace('.', ',') + ' km';
    return (m >= 100 ? Math.round(m / 50) * 50 : Math.round(m / 10) * 10) + ' m';
  }
  function fmtTime(s) {
    const min = Math.round(s / 60);
    return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min';
  }

  const api = { dist, decode, routeRequest, startLimits, limitsQuery, limitOf, buildRoute, progress, deviations, restOf, labelPoint, planPins, googleLink, appleLink, fmtDist, fmtTime };
  if (typeof module !== 'undefined') module.exports = api; else root.Nav = api;
})(this);
