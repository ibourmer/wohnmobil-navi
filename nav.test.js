// Aufruf: node --test
const test = require('node:test'), assert = require('node:assert'), Nav = require('./nav.js');
const V = { height: 3.3, width: 2.3, weight: 4.2, length: 7.5 };
// 1 km nach Osten, 1 km nach Norden
const shape = [[52, 10], [52, 10.0146], [52.009, 10.0146]], cum = [0, 1000, 2000];
const step = (at, time) => ({ at, time });
const route = { shape, cum, length: 2000, steps: [step(0, 60), step(1000, 90), step(2000, 0)] };

test('Anfrage enthält immer die Fahrzeugmaße', () => {
  const r = Nav.routeRequest([52, 10], [53, 11], V, 90), t = r.costing_options.truck;
  assert.equal(r.costing, 'truck');
  assert.deepEqual([t.height, t.width, t.weight, t.length], [3.3, 2.3, 4.2, 7.5]);
});
test('Polyline mit 6 Stellen', () => assert.deepEqual(Nav.decode('_izlhA~rlgdF')[0], [38.5, -120.2]));
test('Fortschritt vor und nach dem Abbiegen', () => {
  const a = Nav.progress(route, [52.0001, 10.0073], 0);
  assert.equal(a.next, 1); assert.ok(Math.abs(a.toNext - 500) < 5); assert.ok(Math.abs(a.time - 120) < 2);
  assert.equal(Nav.progress(route, [52.0045, 10.0146], 900).next, 2);
});
test('Abweichung wird erkannt', () => assert.ok(Nav.progress(route, [51.995, 10.0073], 0).off > 500));
test('Anzeige', () => {
  assert.equal(Nav.fmtDist(1540), '1,5 km'); assert.equal(Nav.fmtTime(3900), '1 h 05 min');
});
test('Zu enge Startstraße wird gemeldet', () => {
  const r = (type, value) => ({ type, value, truck: true });
  const l = [{ edges: [{ access_restrictions: [r('max_height', 3), r('max_width', 2.5), r('max_weight', 3.5)] }] }];
  assert.deepEqual(Nav.startLimits(l, V), ['Höhe 3 m', 'Gewicht 3,5 t']);
  assert.deepEqual(Nav.startLimits([{ edges: null }], V), []);
});
test('Hauptstraßen nach Länge', () => {
  const m = (n, length) => ({ street_names: n && [n], length, begin_shape_index: 0 });
  const r = Nav.buildRoute({ legs: [{ shape: '_izlhA~rlgdF', maneuvers: [m('B 6', 5), m('A 7', 40), m(null, 90), m('B 6', 9), m('Weg', 1)] }], summary: { time: 1 } });
  assert.deepEqual(r.via, ['A 7', 'B 6']);
});
test('PKW-Anfrage ohne Fahrzeugmaße', () => {
  const r = Nav.routeRequest([52, 10], [53, 11], null);
  assert.equal(r.costing, 'auto'); assert.equal(r.costing_options, undefined);
});
test('3,5-t-Beschränkungen erkennen', () => {
  const s = t => Nav.limitOf(t)?.sign;
  assert.deepEqual([s({ maxweight: '3.5' }), s({ 'maxweightrating:hgv': '3.5' }), s({ maxweight: '2.8 t' }), s({ hgv: 'no' }), s({ hgv: 'destination' }), s({ 'hgv:conditional': 'no @ (weight>3.5)' })],
    ['3,5t', '3,5t', '2,8t', 'Lkw', 'Lkw', 'Lkw']);
  assert.deepEqual([s({ maxweight: '7.5' }), s({ hgv: 'yes' }), s({})], [undefined, undefined, undefined]);
});
test('Zwischenpunkt liegt auf der Abweichung', async () => {
  const mk = (shape) => { const c = [0]; for (let i = 1; i < shape.length; i++) c.push(c[i - 1] + Nav.dist(shape[i - 1], shape[i])); return { shape, cum: c, length: c.at(-1), steps: [{ at: 0 }, { at: c.at(-1) }] }; };
  const ours = mk([[52, 10], [52.01, 10], [52.01, 10.02], [52, 10.02]]), direct = mk([[52, 10], [52, 10.02]]);
  assert.equal(Nav.deviations(ours, ours).length, 0);
  ours.time = direct.time = 600;
  const p = await Nav.planPins(ours, async pts => [pts.length ? ours : direct], null, true); // bewusst gewählt
  assert.ok(p.points.length >= 1 && p.points[0][0] > 52.005); assert.equal(p.open, 0);
  const n = async (car, womo) => (await Nav.planPins(ours, car, womo, false)).points.length;
  assert.equal(await n(async () => [ours], async () => ours), 0); // keine Ausweichstrecke
  assert.equal(await n(async () => [direct], async () => direct), 0); // Pkw-Strecke für Womo frei
  assert.ok(await n(async pts => [pts.length ? ours : direct], async () => null) > 0); // Pkw-Strecke gesperrt
  // Pkw fährt normal wie wir, aber die Ausweichstrecke ist gesperrt (Fall A 43 bei Herne)
  assert.ok(await n(async (pts, avoid) => [avoid && !pts.length ? direct : ours], async () => null) > 0);
  const l = new URL(Nav.googleLink(null, [52, 10.02], p.points));
  assert.equal(new URL(Nav.appleLink(null, [52, 10.02], [[1, 2], [3, 4]])).searchParams.getAll('waypoint').join('|'), '1.000000,2.000000|3.000000,4.000000');
  assert.equal(l.searchParams.get('destination'), '52.000000,10.020000'); assert.equal(l.searchParams.has('origin'), false);
});
test('Reststrecke ab aktueller Position', () => {
  const r = Nav.restOf(route, 500);
  assert.ok(Math.abs(r.length - 1500) < 1 && Math.abs(r.cum.at(-1) - 1500) < 1);
  assert.deepEqual(r.steps.map(s => s.at), [500, 1500]); assert.ok(Math.abs(r.shape[0][1] - 10.0073) < .0001);
});
test('Lkw-Verbote abschalten lässt die Maße unverändert', () => {
  const t = v => Nav.routeRequest([52, 10], [53, 11], v).costing_options.truck;
  assert.equal('hgv_no_access_penalty' in t(V), false);
  assert.deepEqual(t({ ...V, ignoreBans: true }), { ...t(V), hgv_no_access_penalty: 0 });
});
