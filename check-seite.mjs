/* Prüft Ampel, Gruppenrechnung, Hinweis zum Datenstand, Maskierung und geteilte Links
   aus index.html ohne Browser und ohne Netz. Aufruf: node check-seite.mjs */
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const page = read('index.html');
const script = html => html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));

async function open({now = '2026-12-22T12:00:00+01:00', hash = '', stored = {}, activities = JSON.parse(read('catalog.json')).activities} = {}) {
  const els = {}, listeners = {};
  const element = id => els[id] ??= {
    id, value: {rad: '120', bp: '10', bg: '120', gs: '8', sort: 'fit'}[id] ?? '', checked: false, hidden: false, textContent: '',
    tagName: ['env', 'tier', 'dur', 'sort'].includes(id) ? 'SELECT' : 'INPUT', type: 'text', dataset: {}, on: {},
    addEventListener(n, f) { (this.on[n] ??= []).push(f) }, setAttribute() {}, getAttribute: () => null, querySelectorAll: () => [],
    append(...n) { this.textContent += n.map(x => x.textContent ?? x).join('') }
  };
  const location = {hash, pathname: '/', search: ''};
  const Fixed = class extends Date { constructor(...a) { super(...(a.length ? a : [now])) } };
  const context = vm.createContext({
    document: {getElementById: element, createElement: () => ({textContent: ''}), querySelectorAll: () => [], addEventListener() {}, documentElement: element('html')},
    window: {EMBEDDED_CATALOG: {catalog_version: '2026-12-13.1', activities}, EMBEDDED_EVENTS: {events: []}, matchMedia: () => ({matches: true, addEventListener() {}}),
      addEventListener: (n, f) => { listeners[n] = f }},
    history: {replaceState: (a, b, url) => { location.hash = url.startsWith('#') ? url : '' }}, location,
    localStorage: {getItem: k => stored[k] ?? null, setItem() {}, removeItem() {}}, setTimeout, URL, URLSearchParams, Date: Fixed, Intl, console
  });
  vm.runInContext(script(page), context);
  await new Promise(done => setImmediate(done));
  assert.equal(els.loaderr?.hidden ?? true, true, 'Seite meldet einen Ladefehler');
  return {els, location, listeners, run: code => vm.runInContext(code, context)};
}
const base = {seed_key: 'x', title: 'Probe', summary: '', activity_type: 'Museum', locality: 'Ort', distance_from_wuerzburg_km: 1.5,
  cost_status: 'known', cost_per_person_cents: 500, environment: 'indoor', duration_min: 60, duration_max: 90, sunday_status: 'confirmed',
  sunday_text: '', next_review_on: '2027-03-01', source_checked_on: '2026-12-01', tags: [], pre_departure_checks: [],
  sources: [{url: 'https://example.org', publisher: 'Quelle', status: 'official'}]};

test('Ampel: nur ein bestätigter Sonntag wird grün, jede Abstufung nennt einen Grund', async () => {
  const {run} = await open();
  for (const [status, state] of [['confirmed', 'ok'], ['closed', 'no'], ['derived', 'check'], ['seasonal', 'check'], ['unknown', 'check'], [undefined, 'check'], ['tippfehler', 'check']]) {
    const ev = run(`evaluate(mapEntry(${JSON.stringify({...base, sunday_status: status})}), readFilters())`);
    assert.equal(ev.state, state, String(status));
    assert.ok(ev.reasons.length > 0, 'Grund fehlt: ' + status);
  }
});

test('Gruppenrechnung: Budgetgrenze, ganze Personen, Feld zeigt die gerechnete Zahl', async () => {
  const {run, els} = await open();
  const state = size => { els.gs.value = String(size); return run(`evaluate(mapEntry(${JSON.stringify(base)}), readFilters())`) };
  assert.equal(state(24).state, 'ok');            // 24 x 5 EUR = 120 EUR
  assert.equal(state(25).state, 'no');            // 125 EUR
  assert.match(state(75).reasons[0].replace(/\s/g, ' '), /375,00 € für 75 Pers/);
  assert.equal(state(8.5) && run('readFilters().gs'), 8);
  els.gs.value = '9999'; els.bp.value = '';
  els.gs.on.change.forEach(f => f());
  assert.deepEqual([els.gs.value, els.bp.value].map(Number), [500, 0], 'Feld zeigt eine andere Zahl als gerechnet wird');
});

test('Datenstand: Hinweis bei altem Pflegelauf oder vielen fälligen Zielen', async () => {
  const fresh = [base, {...base, seed_key: 'y'}];
  assert.equal((await open({activities: fresh})).els.staleNote?.textContent ?? '', '');
  assert.match((await open({activities: fresh, now: '2027-01-31T12:00:00+01:00'})).els.staleNote.textContent, /13\.12\.2026.*vor 49 Tagen/);
  assert.match((await open({activities: [base, {...base, seed_key: 'y', next_review_on: '2026-12-21'}]})).els.staleNote?.textContent ?? '', /13\.12\.2026.*1 von 2 Zielen/);
});

test('Der Tag wechselt um Mitternacht deutscher Zeit', async () => {
  assert.equal((await open({now: '2026-12-23T00:20:00+01:00'})).run('TODAY'), '2026-12-23');
  assert.equal((await open({now: '2027-06-01T01:30:00+02:00'})).run('TODAY'), '2027-06-01');
});

test('Suchfeld rendert beim Verlassen nicht erneut (erster Klick geht sonst verloren)', async () => {
  const {els} = await open();
  assert.equal((els.q.on.change ?? []).length, 0);
  assert.equal(els.sort.on.change.length, 1);
});

test('Filter der Schwesterseite auf derselben Adresse werden nicht übernommen', async () => {
  assert.equal((await open({stored: {'sf-state': 'q=käppele'}})).els.q.value, '');
  assert.equal((await open({stored: {'sf-todtmoos': 'q=zoo'}})).els.q.value, 'zoo');
});

test('Zugeklappter Filterknopf zählt Filter aus einem Link', async () => {
  const {els} = await open({hash: '#q=zoo&free=1'});
  assert.deepEqual([els.filters.hidden, els.filterToggleAnz.hidden, els.filterToggleAnz.textContent], [true, false, 2]);
});

test('Katalogtexte werden nie als HTML oder Skriptlink ausgegeben', async () => {
  const bad = `"><img src=x onerror=1>'`;
  const entry = {...base, title: bad, locality: bad, summary: bad, tags: [bad], environment: bad, sunday_status: bad, duration_min: bad, duration_max: bad,
    distance_from_wuerzburg_km: bad, pre_departure_checks: [bad], booking_url: 'javascript:alert(1)', sources: [{url: 'javascript:alert(1)', publisher: bad, status: bad}]};
  const {run, els} = await open({activities: [entry]});
  const html = run('card(DATA[0], evaluate(DATA[0], readFilters()))') + els.grid.innerHTML;
  assert.doesNotMatch(html, /<img src=x|javascript:|undefined/);
  const loose = await open({activities: [{...base, tags: 'kein Feld', pre_departure_checks: null, sources: null}]});
  assert.equal(loose.els.count.textContent, 1);
});

test('Geteilter Link wirkt auch in der bereits offenen Seite', async () => {
  const {els, location, listeners} = await open({hash: '#q=wald&gs=30&free=1'});
  assert.deepEqual([els.q.value, els.gs.value, els.free.checked], ['wald', '30', true]);
  location.hash = '#gs=20'; listeners.hashchange();
  assert.deepEqual([els.q.value, els.gs.value, els.free.checked, location.hash], ['', '20', false, '#gs=20']);
  location.hash = '#results'; listeners.hashchange();
  assert.equal(els.gs.value, '20', 'Sprunglink darf Filter nicht verwerfen');
});

test('Winterhinweis: Außenziele von Dezember bis März nie ohne Warnung grün, ab April wieder frei', async () => {
  const state = async (now, extra) => (await open({now})).run(`evaluate(mapEntry(${JSON.stringify({...base, next_review_on: '2027-12-31', environment: 'outdoor', activity_type: 'Schlucht und Wanderung', ...extra})}), readFilters())`);
  for (const [now, winter] of [['2026-11-30T23:50:00+01:00', false], ['2026-12-01T00:10:00+01:00', true], ['2026-12-23T12:00:00+01:00', true],
    ['2027-03-31T23:50:00+02:00', true], ['2027-04-01T00:10:00+02:00', false], ['2027-04-15T12:00:00+02:00', false]]) {
    const ev = await state(now);
    assert.equal(ev.state, winter ? 'check' : 'ok', now);
    assert.equal(ev.reasons.some(r => /Eis, Schnee oder Sperrungen möglich/.test(r)), winter, now);
  }
  const day = '2026-12-23T12:00:00+01:00';
  assert.equal((await state(day, {environment: 'indoor'})).state, 'ok');
  assert.equal((await state(day, {activity_type: 'Kurpark'})).state, 'ok');
  assert.equal((await state(day, {sunday_status: 'closed'})).state, 'no', 'Der Hinweis darf keine Schließung überdecken');
});

test('Winterhinweis trifft im Katalog Schluchten, Wasserfälle und Bergwege, nicht Parks, Altstädte und Loipen', async () => {
  const {run} = await open({now: '2026-12-23T12:00:00+01:00'});
  const hits = JSON.parse(run('JSON.stringify(DATA.filter(winterRisk).map(it => it.k))'));
  for (const key of ['rabenschlucht-todtmoos', 'ravennaschlucht', 'wehraschlucht-wehratalsperre', 'wutachschlucht', 'feldsee', 'todtmooser-wasserfall', 'triberger-wasserfaelle',
    'feldberg-gipfel', 'belchen-gipfel', 'schlossbergturm-freiburg', 'hoechenschwand', 'titisee', 'albsteig-schwarzwald'])
    assert.ok(hits.includes(key), key + ' fehlt');
  for (const key of ['kurpark-todtmoos', 'waldshut-altstadt', 'mundenhof-freiburg', 'loipen-winterwandern-todtmoos', 'skigebiet-feldberg', 'dom-st-blasien'])
    assert.ok(!hits.includes(key), key + ' gehört nicht dazu');
  assert.deepEqual(JSON.parse(run('JSON.stringify(DATA.filter(it => winterRisk(it) && evaluate(it, readFilters()).state === "ok").map(it => it.k))')), []);
});

test('Entfernungen stehen mit Komma', async () => {
  const {els} = await open({activities: [base]});
  assert.match(els.grid.innerHTML, /ca\. 1,5 km/);
});

test('Offline-Ausgabe enthält die aktuelle Seite', () => {
  for (const [source, target] of [['index.html', 'todtmoos-offline.html'], ['vorlagen.html', 'todtmoos-vorlagen-offline.html']])
    assert.ok(read(target).includes(script(read(source))), target + ' neu erzeugen (make-offline.ps1)');
  for (const file of ['todtmoos-offline.html', 'todtmoos-vorlagen-offline.html']) {
    const data = read(file).match(/window\.EMBEDDED_CATALOG = ([\s\S]*?); window\.EMBEDDED_EVENTS = ([\s\S]*?); window\.EMBEDDED_BUILD/);
    assert.deepEqual(JSON.parse(data[1]), JSON.parse(read('catalog.json')), file + ': Katalog ist veraltet');
    assert.deepEqual(JSON.parse(data[2]), JSON.parse(read('events.json')), file + ': Termine sind veraltet');
  }
});
