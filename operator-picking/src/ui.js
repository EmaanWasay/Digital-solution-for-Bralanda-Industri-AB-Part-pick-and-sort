// ui.js
// Builds the screen and connects the pieces. The flow for every job:
//
//   A. Setup (setup-view.js, in a wide right-hand panel; the sheet is shown on the left as a preview)
//      1. choose the job  →  2. how many pallets  →  3. which parts on which pallet  →  4. hang the cards
//   B. Sorting, one pallet at a time (picking.js): only the pallet being sorted is highlighted, the others
//      are grey; tap each piece (or "picked N"); the next pallet starts by itself; "Pallet full" adds a pallet.
//   C. Summary: "3 pallets · 33 pieces · 0 corrections", then the next job.
//
// It also keeps the station settings, the test log and the saved progress (a page reload during a test
// loses nothing), and redraws the header, the panels, the sheet and the pallet tiles after every change.
// With the simulated put-to-light, the tile of the pallet that should receive the current piece lights up,
// and pressing it confirms the pick (pressing another tile is logged as a wrong-pallet attempt).

import { loadJob, loadJobIndex } from './nest-loader.js';
import { SheetView, drawPartDetail, drawPartPicture, nearEdge } from './sheet-view.js';
import { PickSession } from './picking.js';
import { PalletPlan, MAX_PALLETS } from './plan.js';
import { findLookAlikes } from './lookalike.js';
import { renderJobList, renderCount, renderAssign, renderCards, palletName } from './setup-view.js';
import { loadSettings, saveSettings, sanitize, DEFAULTS } from './settings.js';
import { TestLog } from './log.js';
import { t, getLang, setLang, applyStatic, formatNumber } from './i18n.js';

const FALLBACK_JOBS = [{ file: 'example-sheet.json', url: new URL('data/jobs/example-sheet.json', location.href).href, title: 'EX-S001' }];
const STATE_KEY = 'operator-picking.state.v2'; // job, setup and sorting progress, so a reload loses nothing
const DONE_KEY = 'operator-picking.done';      // jobs sorted on this screen (shown as "Sorted" in the list)
const SETUP_PHASES = ['jobs', 'count', 'assign', 'cards'];
const $ = id => document.getElementById(id);

let jobs = [];                 // the job list: [{ file, url, title, note, summary, error }]
const jobCache = new Map();    // url → loaded job
let entry = null;              // the job list entry of the open job
let job = null;                // the open job (nest-loader.js)
let pairs = [];                // look-alike pairs in the job (lookalike.js)
let plan = null;               // the pallet plan being set up (plan.js)
let phase = 'jobs';            // 'jobs' | 'count' | 'assign' | 'cards' | 'sort'
let splitOpen = new Set();     // assignment rows with the split controls open
let session = null;            // the sorting session (picking.js)
let pendingCard = null;        // after "Pallet full": { pallet, from, n } until the operator has hung the card
let view = null;
let message = { key: 'loading', detail: '' };
let feedback = null;           // last feedback, kept as key + values so it can be re-translated
let settings = loadSettings();
let settingsSaved = true;
let panelMode = 'work';        // right-hand panel: 'work' (setup or sorting), 'settings' or 'test'
let received = { pallet: null, until: 0 };    // put-to-light: the pallet tile that just received a piece flashes ✓
const log = new TestLog();

const partByUid = uid => session?.parts.get(uid) ?? job.parts.find(p => p.uid === uid);
const palletOfPiece = part => session.pallet(part.pallet);
const isSetup = () => SETUP_PHASES.includes(phase);

// ---------- drawing the screen ----------

function render() {
  applyStatic();
  $('lang-btn').textContent = t('switchLang');
  document.querySelector('.main').classList.toggle('is-setup', isSetup() && panelMode === 'work');
  $('message').hidden = !!job;
  if (!job) {
    $('message').textContent = message ? t(message.key) + (message.detail ? `: ${message.detail}` : '') : t('chooseJob');
  }
  renderHeader();
  for (const id of ['jobs-btn', 'station-btn', 'test-btn']) $(id).hidden = !job;
  // Zoom tools: whenever a sheet is shown, except while matching the station view (the whole sheet then).
  const tools = !!job && panelMode !== 'settings';
  $('zoom-tools').hidden = !tools;
  document.querySelector('.sheet-area').classList.toggle('has-tools', tools);
  $('auto-zoom-btn').setAttribute('aria-pressed', String(settings.zoomSmall));
  $('zoom-manual').hidden = settings.zoomSmall;
  $('pan-btn').setAttribute('aria-pressed', String(!!view?.panMode));
  $('setup-panel').hidden = !(isSetup() && panelMode === 'work');
  $('work-panel').hidden = !(phase === 'sort' && panelMode === 'work');
  $('settings-panel').hidden = panelMode !== 'settings';
  $('test-panel').hidden = panelMode !== 'test';
  $('station-btn').setAttribute('aria-pressed', String(panelMode === 'settings'));
  $('test-btn').setAttribute('aria-pressed', String(panelMode === 'test'));
  if (panelMode === 'settings') renderSettings();
  else if (panelMode === 'test') renderTest();
  if (isSetup()) renderSetup();
  else if (session) renderSorting();
  renderPallets();
}

function renderHeader() {
  const n = formatNumber;
  $('sheet-info').textContent = job
    ? `${t('sheet')} ${job.id} · ${job.material} ${n(job.thickness)} mm · ${n(job.size.w)} × ${n(job.size.h)} mm · ${job.parts.length} ${t('parts')}`
    : '';
  // Banner: invented example data, or a real job with a part file missing.
  const missing = job ? [...job.geos.values()].filter(g => g.boxOnly).map(g => g.partNo) : [];
  $('example-banner').hidden = !job || (!job.example && !missing.length);
  if (job?.example) {
    $('banner-title').textContent = t('exampleBanner');
    const real = [...new Set(job.parts.filter(p => !p.isExample).map(p => p.partNo))];
    $('example-note').textContent = real.length ? t('exampleNoteReal', { real: real.join(', ') }) : t('exampleNote');
  } else if (missing.length) {
    $('banner-title').textContent = t('missingGeoBanner');
    $('example-note').textContent = t('missingGeo', { parts: missing.join(', ') });
  }
  $('overall').hidden = phase !== 'sort' || !session;
  if (session) {
    const p = session.progress();
    $('overall-text').textContent = t('overall', { done: p.picked, total: p.total });
    $('overall-fill').style.width = `${(100 * (p.picked + p.missing + p.scrap) / p.total).toFixed(1)}%`;
  }
}

// ---------- A. setup ----------

function renderSetup() {
  const root = $('setup-panel');
  if (phase === 'jobs') {
    renderJobList(root, { jobs, doneIds: doneJobs(), onPick: e => openJob(e) });
    return;
  }
  if (phase === 'count') {
    renderCount(root, {
      count: plan.pallets.length, suggested: plan.suggestedCount, orders: job.orders, max: MAX_PALLETS,
      onChange: n => { plan.propose(n); splitOpen.clear(); log.record('pallet_count', { detail: `pallets=${plan.pallets.length}; suggested=${plan.suggestedCount}` }); setupChanged(); },
      onNext: () => goStep('assign'),
      onBack: closeJob,
    });
  } else if (phase === 'assign') {
    renderAssign(root, {
      plan, job, pairs, splitOpen,
      colorOfLine: line => { const ids = plan.palletsOfLine(line.id); return ids.length === 1 ? plan.palletById(ids[0]).hex : '#9aa5ab'; },
      onMove: (lineId, palletId) => { if (plan.moveLine(lineId, palletId)) { log.record('plan_move', { detail: `${lineId} → ${palletLabel(palletId)}` }); setupChanged(); } },
      onShift: (lineId, palletId, d) => { if (plan.shift(lineId, palletId, d)) { log.record('plan_split', { detail: `${lineId} ${d > 0 ? '+1' : '−1'} on ${palletLabel(palletId)}` }); setupChanged(); } },
      onToggleSplit: lineId => { splitOpen.has(lineId) ? splitOpen.delete(lineId) : splitOpen.add(lineId); render(); },
      onAddPallet: () => { if (plan.addPallet()) { log.record('plan_add_pallet', { detail: `pallets=${plan.pallets.length}` }); setupChanged(); } },
      onRemovePallet: id => { const name = palletLabel(id); if (plan.removePallet(id)) { log.record('plan_remove_pallet', { detail: name }); setupChanged(); } },
      onNext: () => goStep('cards'),
      onBack: () => goStep('count'),
    });
  } else if (phase === 'cards') {
    renderCards(root, { pallets: plan.view, onReady: startSorting, onBack: () => goStep('assign') });
  }
  // The sheet on the left shows the plan as it is now, with the look-alike marks.
  const assign = plan.assignPieces();
  view.colorOf = part => plan.palletById(assign.get(part.uid))?.hex ?? '#9aa5ab';
  view.secondLine = part => { const p = plan.palletById(assign.get(part.uid)); return p ? palletName(p) : ''; };
  view.recolor();
  view.setState(new Map(), null, null, () => false);
  view.setMarkers(markersFor(uid => assign.get(uid)));
}

function goStep(next) {
  phase = next;
  log.record('setup_step', { detail: `${next}; pallets=${plan.pallets.length}` });
  setupChanged();
  $('setup-panel').scrollTop = 0;
  $('panel').scrollTop = 0;
}

function setupChanged() { saveState(); render(); }

const palletLabel = id => { const p = plan?.palletById(id) || session?.pallet(id); return p ? palletName(p) : id; };

// Look-alike marks: on every piece whose look-alike partner goes on another pallet, circle the feature
// that tells them apart. palletOf(uid) gives each piece's pallet.
function markersFor(palletOf) {
  const out = new Map();
  for (const pair of pairs) {
    const pa = job.parts.filter(p => p.partNo === pair.a), pb = job.parts.filter(p => p.partNo === pair.b);
    const pallets = new Set([...pa, ...pb].map(p => palletOf(p.uid)));
    if (pallets.size < 2) continue;
    for (const p of pa) out.set(p.uid, pair.regions.map(r => r.a));
    for (const p of pb) out.set(p.uid, pair.regions.map(r => r.b));
  }
  return out;
}

async function openJob(e, { restore = null } = {}) {
  let j = jobCache.get(e.url);
  try {
    if (!j) { j = await loadJob(e.url); jobCache.set(e.url, j); }
  } catch (err) {
    console.error(err);
    e.error = err.message;
    render();
    return false;
  }
  j.warnings.forEach(w => console.warn(w));
  entry = e; job = j;
  // Look-alikes are only checked for parts whose real outline is known.
  pairs = findLookAlikes(new Map([...job.geos].filter(([, g]) => !g.boxOnly)));
  plan = new PalletPlan(job, pairs);
  session = null; pendingCard = null; feedback = null; splitOpen = new Set();
  view.show(job);
  // Every log row says which job it belongs to, so opening another job simply continues the log
  // (and never throws away rows that have not been exported yet).
  log.context = { sheet: job.id };
  if (restore) {
    if (!plan.restore(restore.plan)) plan.propose();
    phase = restore.phase;
    if (phase === 'sort') {
      createSession(restore.snap);
      pendingCard = restore.pendingCard || null;
    }
  } else {
    plan.propose();
    phase = 'count';
    log.record('job_selected', { detail: `job=${job.id}; file=${e.file}; pieces=${job.parts.length}; orders=${job.orders.length}; lookalike_pairs=${pairs.length}` });
  }
  saveState();
  render();
  return true;
}

// Back to the job list. While sorting is unfinished, ask first.
function closeJob() {
  if (session && !session.isComplete && !window.confirm(t('leaveJob', { job: job.id }))) return;
  log.record('job_closed', { detail: `job=${job?.id}; phase=${phase}${session ? `; picked=${session.count('picked')}/${session.progress().total}` : ''}` });
  log.context = {};
  entry = null; job = null; plan = null; session = null; pendingCard = null; pairs = []; feedback = null;
  phase = 'jobs'; panelMode = 'work'; message = null;
  view.clear();
  saveState();
  render();
}

// ---------- B. sorting ----------

// Turn the plan into a sorting session: every piece gets its pallet, and sorting starts with pallet 1.
function startSorting() {
  const assign = plan.assignPieces();
  const pallets = plan.view.map(p => ({ id: p.id, num: p.num, key: p.key, hex: p.hex, ink: p.ink }));
  log.record('cards_ready', {
    detail: `pallets=${pallets.map(palletName).join(' | ')}; plan=${plan.view.map(p => `${palletName(p)}: ${p.parts.map(x => `${x.qty}×${x.partNo}`).join(' ')}`).join(' | ')}; lookalike_warnings=${plan.check().lookAlikes.length}`,
  });
  phase = 'sort';
  createSession(null, { ...job, pallets, parts: job.parts.map(p => ({ ...p, pallet: assign.get(p.uid) })) });
  render();
}

// A new sorting session; with a saved snapshot, the saved progress (and any added pallets) is put back.
function createSession(snap, sortJob) {
  if (!sortJob) {
    const assign = plan.assignPieces();
    sortJob = { ...job, pallets: plan.view.map(p => ({ id: p.id, num: p.num, key: p.key, hex: p.hex, ink: p.ink })), parts: job.parts.map(p => ({ ...p, pallet: assign.get(p.uid) })) };
  }
  session = new PickSession(sortJob, { order: settings.order, operatorEdge: nearEdge(settings) });
  const resumed = snap ? session.restore(snap) : false;
  session.on(onSessionEvent);
  view.colorOf = part => palletOfPiece(session.parts.get(part.uid))?.hex ?? '#9aa5ab';
  view.secondLine = (part, status) => (status === 'missing' || status === 'scrap') ? t(`short_${status}`) : palletName(palletOfPiece(session.parts.get(part.uid)));
  view.recolor();
  session.start({ resumed });
}

function renderSorting() {
  const active = session.activePallet;
  const dim = uid => !!active && session.parts.get(uid).pallet !== active;
  view.setMarkers(markersFor(uid => session.parts.get(uid).pallet));
  view.setState(session.status, session.current?.uid ?? null, session.next?.uid ?? null, dim);
  renderCurrent();
  $('undo-btn').disabled = !session.canUndo;
  $('feedback').textContent = feedback ? t(feedback.key, feedback.params) : '';
}

// The right-hand panel: the piece being worked on, where it goes, and which buttons apply to it.
function renderCurrent() {
  const cur = session.current;
  const selected = !!session.selectedUid;
  const status = cur ? session.status.get(cur.uid) : null;
  const p = session.progress();
  const active = session.activePallet ? session.pallet(session.activePallet) : null;

  // New pallet after "Pallet full": hang its card first.
  $('new-card').hidden = !pendingCard;
  if (pendingCard) {
    const np = session.pallet(pendingCard.pallet);
    const face = $('new-card-face');
    face.textContent = String(np.num);
    face.style.background = np.hex; face.style.color = np.ink;
    $('new-card-title').textContent = t('newCardTitle', { pallet: palletName(np) });
    $('new-card-help').textContent = t('newCardHelp', { n: pendingCard.n, from: palletLabel(pendingCard.from), pallet: palletName(np) });
  }

  // While a new card has to be hung, that is the one thing to do (Undo stays, to take "Pallet full" back).
  const waiting = !!pendingCard;
  for (const id of ['next-card', 'destination', 'confirm-btn', 'batch', 'reopen-btn']) if (waiting) $(id).hidden = true;
  $('next-card').hidden = waiting;
  if (waiting) { document.querySelector('.exceptions').hidden = true; return; }

  $('card-title').textContent = !cur ? `${t('sheet')} ${job.id}` : selected ? t('selectedPart') : active ? `${t('nowSorting')}: ${palletName(active)}` : t('nextPart');
  $('next-count').textContent = cur ? t('pickedOf', { done: p.picked, total: p.total }) : '';
  $('selected-strip').hidden = !selected;
  if (selected) {
    const sp = palletOfPiece(cur);
    $('selected-text').textContent = active && cur.pallet !== active.id ? t('goesLater', { pallet: palletName(sp) }) : t('notSuggested', { part: session.next?.partNo ?? '–' });
  }
  $('next-card').classList.toggle('is-complete', !cur);
  $('next-card').classList.toggle('has-problems', !cur && (p.missing + p.scrap) > 0);
  for (const id of ['destination', 'next-hint', 'part-status', 'next-name']) $(id).hidden = !cur;
  $('next-drawing').classList.toggle('is-empty', !cur);
  $('part-status').hidden = !cur || status === 'open';
  $('summary').hidden = !!cur;
  const canReopen = !!cur && session.can('reopen', cur.uid);
  $('reopen-btn').hidden = !canReopen;
  $('confirm-btn').hidden = !cur || (canReopen && !session.can('confirm'));
  $('confirm-btn').disabled = !session.can('confirm');
  $('missing-btn').disabled = !session.can('missing');
  $('scrap-btn').disabled = !session.can('scrap');
  $('other-btn').disabled = !session.next;
  $('full-btn').hidden = session.order !== 'pallet' || !cur;
  $('full-btn').disabled = !session.openOnActive().length || !!pendingCard;
  document.querySelector('.exceptions').hidden = !cur;

  // The main button: "Confirm pick" for the piece shown, or, when the station confirms a whole pallet at once,
  // "✓ Blue 1 done · 11 pieces" for every piece still open on the pallet being sorted.
  const open = session.openOnActive().length;
  const whole = wholePalletNow();
  $('confirm-btn').classList.toggle('is-whole', whole);
  if (whole) {
    $('confirm-btn').replaceChildren(
      node('span', null, t('palletDone', { pallet: palletName(session.pallet(session.activePallet)) })),
      node('small', null, open === 1 ? t('palletDoneOne') : t('palletDoneN', { n: open })));
  } else {
    $('confirm-btn').textContent = t('confirm');
  }

  // "Picked 2 / 3 / 4 / All": only while sorting one pallet at a time, piece by piece, with at least two pieces left on it.
  const showBatch = !!cur && !selected && !whole && session.order === 'pallet' && open >= 2;
  $('batch').hidden = !showBatch;
  if (showBatch) {
    const ns = [2, 3, 4].filter(n => n < open);
    $('batch-btns').replaceChildren(...ns.map(n => batchButton(String(n), n)), batchButton(t('pickedAll', { n: open }), open));
  }

  if (!cur) { renderSummary(p); $('la-note').hidden = true; return; }
  const pallet = palletOfPiece(cur);
  const marks = markersFor(uid => session.parts.get(uid).pallet).get(cur.uid) || [];
  drawPartDetail($('next-drawing'), cur, pallet.hex, view.orientation, marks);
  $('next-partno').textContent = cur.partNo;
  $('next-name').textContent = cur.boxOnly ? t('boxOnly') : cur.geo.name;
  $('part-status').textContent = status === 'open' ? '' : t(`status_${status}`);
  $('part-status').className = `part-status is-${status}`;
  if (status !== 'open') $('reopen-btn').textContent = t(`reopen_${status}`);
  $('destination').style.background = pallet.hex;
  $('destination').style.color = pallet.ink;
  $('dest-label').textContent = `→ ${palletName(pallet).toUpperCase()}`;
  $('dest-order').textContent = `${t('order')} ${cur.order}`;

  // Look-alike on another pallet: name it and show it, with the same red marks.
  const pair = marks.length ? pairs.find(x => x.a === cur.partNo || x.b === cur.partNo) : null;
  $('la-note').hidden = !pair;
  if (pair) {
    const other = pair.a === cur.partNo ? pair.b : pair.a;
    $('la-note-text').textContent = t('laNext', { other });
    drawPartPicture($('la-note-pic'), job.geos.get(other), { fill: '#c9cfd3', markers: pair.regions.map(r => (other === pair.a ? r.a : r.b)) });
  }
}

const breakdownText = palletId => session.breakdown(palletId).map(b => t('breakdownItem', { ...b, part: b.partNo })).join(' · ');

function batchButton(label, n) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn btn-batch'; b.textContent = label;
  b.addEventListener('click', () => confirmSeveral(n));
  return b;
}

// Confirm the n nearest open pieces of the pallet being sorted (one Undo takes them all back).
function confirmSeveral(n) {
  const before = session.activePallet;
  const done = session.confirmMany(n);
  if (!done) return;
  const after = session.activePallet;
  feedback = before && after && before !== after
    ? { key: 'fbPalletDone', params: { pallet: palletLabel(before), next: palletLabel(after) } }
    : { key: 'fbBatch', params: { n: done, pallet: palletLabel(before) } };
  render();
}

// Station set to "whole pallet at once", sorting one pallet at a time, and the panel shows an open piece of
// the pallet being sorted (not a piece the operator tapped elsewhere, and not a pallet-full card to hang).
function wholePalletNow() {
  const cur = session?.current;
  if (!cur || settings.confirmMode !== 'pallet') return false;
  return session.order === 'pallet' && !pendingCard && !session.selectedUid &&
    cur.pallet === session.activePallet && session.status.get(cur.uid) === 'open' && session.openOnActive().length > 0;
}

// "✓ Blue 1 done": every piece still open on the pallet being sorted is confirmed at once.
// via: 'button' (the green button) or 'pallet' (the lit put-to-light tile).
function confirmWholePallet(via) {
  const n = session.openOnActive().length;
  log.record('pallet_confirm', { pallet: palletLabel(session.activePallet), via, detail: `whole pallet: ${n} pieces at once` });
  confirmSeveral(n);
}

// C. Summary: "3 pallets · 33 pieces · 0 corrections", the time, problems, and what is on each pallet,
// with the part numbers of missing and scrapped pieces so they can be reported and cut again.
function renderSummary(p) {
  $('next-drawing').replaceChildren();
  $('next-partno').textContent = t('summaryTitle', { job: job.id });
  const s = session.summary();
  const count = (n, key) => t(n === 1 ? `${key}One` : `${key}Many`, { n });
  $('summary-line').textContent = [count(session.pallets.length, 'pallets'), count(p.total, 'pieces'), count(session.corrections, 'corrections')].join(' · ');
  $('summary-time').textContent = t('summaryTime', { time: formatDuration(s.durationMs) });
  const problems = p.missing + p.scrap;
  $('summary-issues').hidden = !problems;
  $('summary-issues').textContent = t('summaryIssues', p);
  $('summary-report').hidden = !problems;
  $('summary-pallets').replaceChildren(...s.pallets.map(sp => {
    const pl = session.pallet(sp.id);
    const li = node('li', null);
    const sw = node('span', 'swatch-mini', String(pl.num));
    sw.style.background = pl.hex; sw.style.color = pl.ink;
    li.append(sw, node('span', null, `${palletName(pl)}: ${breakdownText(pl.id)}`));
    const list = status => sp.problems.filter(x => x.status === status).map(x => x.partNo).join(', ');
    const issues = [list('missing') && t('problemsMissing', { list: list('missing') }), list('scrap') && t('problemsScrap', { list: list('scrap') })].filter(Boolean);
    if (issues.length) li.append(node('span', 'summary-problems', issues.join(' · ')));
    return li;
  }));
}

const formatDuration = ms => t('duration', { m: Math.floor(ms / 60000), s: Math.round((ms % 60000) / 1000) });

// Pallet tiles under the sheet. While sorting: done / total, broken down by part, problems in red.
// During setup: what the plan puts on each pallet.
function renderPallets() {
  // During setup the panel shows the pallets itself; the sheet gets the room.
  $('pallets').hidden = !job || isSetup();
  if ($('pallets').hidden) { $('pallets').replaceChildren(); return; }
  const cur = session.current;
  const target = cur ? cur.pallet : null;
  const ptl = settings.putToLight;
  $('pallets').replaceChildren(...session.pallets.map(pl => {
    const p = session.progress(pl.id);
    const done = p.open === 0, whole = p.picked === p.total;
    const issues = [p.missing && t('issueMissing', { n: p.missing }), p.scrap && t('issueScrap', { n: p.scrap })].filter(Boolean);
    return tile(pl, {
      orders: [...new Set(session.job.parts.filter(x => x.pallet === pl.id).map(x => x.order))].join(', '),
      count: done ? null : `${p.picked} / ${p.total}`,
      done, whole, issues, target: pl.id === target, active: pl.id === session.activePallet,
      detail: session.breakdown(pl.id).map(b => t('breakdownItem', { ...b, part: b.partNo })),
      bar: [p.picked / p.total, (p.missing + p.scrap) / p.total],
      button: ptl,
      lit: ptl && panelMode === 'work' && !pendingCard && pl.id === target && session.can('confirm', cur.uid),
      flash: ptl && received.pallet === pl.id && Date.now() < received.until,
    });
  }));
}

// One pallet tile. With put-to-light the tile is a button (button: true); the lit tile pulses in its
// pallet's colour, and the tile that just received a piece flashes ✓.
function tile(pl, { orders, count, detail, done = false, whole = false, issues = [], target = false, active = false, bar = null, button = false, lit = false, flash = false }) {
  const li = node('li', null);
  const box = node(button ? 'button' : 'div',
    `pallet${target ? ' is-target' : ''}${active ? ' is-active' : ''}${done ? (whole ? ' is-done' : ' is-incomplete') : ''}${lit ? ' is-lit' : ''}`);
  li.append(box);
  if (button) {
    box.type = 'button';
    box.dataset.pallet = pl.id;
    box.append(node('span', 'ptl-light'));
    if (lit) box.append(node('span', 'sr-only', t('litPallet'))); // read out by screen readers, not shown
  }
  fillTile(box, pl, { orders, count, detail, done, whole, issues, bar });
  if (flash) box.append(node('span', 'received-mark', '✓'));
  return li;
}

// The tile's contents: number, name, orders, count (or ✓/⚠), the count per part, and the progress bar.
function fillTile(box, pl, { orders, count, detail, done, whole, issues, bar }) {
  box.style.setProperty('--pallet', pl.hex);
  box.style.setProperty('--ink', pl.ink);
  const text = node('div', 'pallet-text');
  text.append(node('div', 'pallet-name', palletName(pl)), node('div', 'pallet-order', `${t('order')} ${orders || '–'}`));
  if (issues.length) text.append(node('div', 'pallet-issues', issues.join(' · ')));
  // While open: "3 / 8". When done: a big ✓ or ⚠ with the word under it.
  const c = node('div', 'pallet-count', count);
  if (done) c.append(node('span', 'count-icon', whole ? '✓' : '⚠'), node('span', 'count-word', whole ? t('palletComplete') : t('palletIncomplete')));
  box.append(node('div', 'swatch', String(pl.num)), text, c);
  // The running count per part, one item per part number, across the whole tile.
  if (detail && !(done && whole)) {
    const d = node('div', 'pallet-detail');
    for (const item of detail) d.append(node('span', null, item));
    box.append(d);
  }
  if (bar) {
    const b = node('div', 'pallet-bar');
    const picked = node('span', 'bar-picked'), problem = node('span', 'bar-problem');
    picked.style.width = `${(100 * bar[0]).toFixed(1)}%`;
    problem.style.width = `${(100 * bar[1]).toFixed(1)}%`;
    b.append(picked, problem);
    box.append(b);
  }
}

function renderSettings() {
  $('view-now').textContent = t(settings.mirror ? 'viewNowMirrored' : 'viewNow', { deg: settings.rotation });
  $('mirror-btn').setAttribute('aria-pressed', String(settings.mirror));
  $('zoom-btn').setAttribute('aria-pressed', String(settings.zoomSmall));
  $('ptl-btn').setAttribute('aria-pressed', String(settings.putToLight));
  document.querySelectorAll('[data-order]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.order === settings.order)));
  document.querySelectorAll('[data-confirm]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.confirm === settings.confirmMode)));
  $('saved-note').textContent = settingsSaved ? t('savedHere') : t('notSaved');
  $('saved-note').classList.toggle('error', !settingsSaved);
}

function renderTest() {
  const s = log.session;
  const started = new Date(s.startedAt).toLocaleTimeString(getLang() === 'sv' ? 'sv-SE' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  $('session-box').replaceChildren(
    node('div', 'session-who', t('sessionWho', { participant: s.participant || '–', condition: s.condition || '–' })),
    node('div', 'session-meta', t('sessionMeta', { id: s.id, time: started, n: log.rows.length })),
    node('div', `session-export${log.unexported ? ' is-unsaved' : ''}`, log.unexported ? t('notExported', { n: log.unexported }) : t('allExported')),
  );
  $('log-note').textContent = log.saveOk ? '' : t('logNotSaved');
}

// Data from files goes in with textContent, never as HTML.
function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

// ---------- panels: work, station settings, test session ----------

function setPanel(mode) {
  const next = panelMode === mode ? 'work' : mode; // pressing the same header button again closes it
  if (next === panelMode) return;
  log.record('panel', { detail: next });
  panelMode = next;
  if (panelMode === 'settings') view.setPanMode(false);
  view.setFit(panelMode === 'settings' ? 'sheet' : 'parts');
  view.tapsEnabled = panelMode === 'work';
  if (panelMode === 'test') {
    $('tp-participant').value = log.session.participant;
    $('tp-condition').value = log.session.condition;
    $('tp-note').value = log.session.note;
  }
  render();
}

function changeSettings(change) {
  settings = sanitize({ ...settings, ...change });
  settingsSaved = saveSettings(settings);
  view.setOrientation({ rotation: settings.rotation, mirror: settings.mirror });
  view.setZoomSmall(settings.zoomSmall);
  log.record('settings', { detail: settingsDetail() });
  if (session) session.setOrder(settings.order, nearEdge(settings));
  render();
}

const settingsDetail = () =>
  `rotation=${settings.rotation}; mirror=${+settings.mirror}; order=${settings.order}; zoom_small=${+settings.zoomSmall}; put_to_light=${+settings.putToLight}; confirm=${settings.confirmMode}; lang=${getLang()}`;

function turn(direction) {
  const step = direction === 'left' ? 90 : -90;
  changeSettings({ rotation: (settings.rotation + (settings.mirror ? -step : step) + 360) % 360 });
}

// ---------- saved progress and the test log ----------

function saveState() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(entry ? {
      job: { file: entry.file, url: entry.url, title: entry.title }, jobId: job.id, sessionId: log.session.id,
      phase, plan: plan.snapshot(), snap: session?.snapshot() ?? null, pendingCard,
    } : {}));
  } catch { /* not saved */ }
}

function loadState() {
  try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch { return {}; }
}

function doneJobs() {
  try { return new Set(JSON.parse(localStorage.getItem(DONE_KEY)) || []); } catch { return new Set(); }
}

function markDone(id) {
  try { localStorage.setItem(DONE_KEY, JSON.stringify([...new Set([...doneJobs(), id])])); } catch { /* not remembered */ }
}

// Start a new test session: new participant data, empty log, and the job's setup starts again.
function startNewTestSession() {
  if (log.unexported > 0 && !window.confirm(t('confirmNewSession', { n: log.unexported }))) return;
  log.newSession({
    participant: $('tp-participant').value.trim(),
    condition: $('tp-condition').value.trim(),
    note: $('tp-note').value.trim(),
    jobId: job?.id ?? '',
  });
  log.record('session_start', { detail: `${settingsDetail()}; job=${job?.id ?? ''}; window=${innerWidth}x${innerHeight}` });
  feedback = null; pendingCard = null; session = null; splitOpen = new Set();
  panelMode = 'work';
  view.setFit('parts');
  view.tapsEnabled = true;
  if (job) { plan.propose(); phase = 'count'; } else phase = 'jobs';
  saveState();
  render();
}

function exportLog() {
  log.record('export', { detail: log.fileName() });
  log.download();
  render();
}

// Tapping a piece of the pallet being sorted (or the piece shown in the panel) confirms it.
// Tapping any other piece shows it in the panel first, with its pallet, so nothing is confirmed by accident.
function onPartTap(uid) {
  if (phase !== 'sort' || !session) return;
  const part = partByUid(uid);
  const status = session.status.get(uid);
  const tap = result => log.record('tap', { uid, part_no: part.partNo, pallet: palletLabel(part.pallet), via: 'tap', detail: result });
  const onActive = session.order === 'pallet' && part.pallet === session.activePallet;
  if (uid === session.current?.uid || (onActive && status === 'open')) {
    if (session.can('confirm', uid)) { tap('confirm'); session.confirm(uid, 'tap'); return; }
    tap(`refused: ${status}`);
    feedback = { key: status === 'scrap' ? 'fbIsScrap' : 'fbAlreadyPicked', params: { part: part.partNo } };
    render();
    return;
  }
  tap('select');
  session.select(uid);
  if (session.selectedUid) {
    feedback = session.activePallet && part.pallet !== session.activePallet && status === 'open'
      ? { key: 'fbOtherPallet', params: { part: part.partNo, pallet: palletLabel(part.pallet) } }
      : { key: 'fbSelected', params: { part: part.partNo } };
  }
  render();
}

// Put-to-light: pressing a pallet tile. The lit tile does what the green button does (confirm the current
// piece, or the whole pallet when the station confirms whole pallets); any other tile is a wrong-pallet
// attempt, which is explained and logged (something the screen could not detect otherwise).
function onPalletTap(palletId) {
  const cur = session?.current;
  if (!settings.putToLight || phase !== 'sort' || panelMode !== 'work' || pendingCard || !cur || !session.can('confirm', cur.uid)) return;
  const fields = { uid: cur.uid, part_no: cur.partNo, pallet: palletLabel(palletId), via: 'pallet' };
  if (palletId === cur.pallet) {
    const whole = wholePalletNow();
    log.record('pallet_tap', { ...fields, detail: whole ? 'correct pallet (whole pallet)' : 'correct pallet' });
    if (whole) confirmWholePallet('pallet');
    else session.confirm(cur.uid, 'pallet');
    return;
  }
  log.record('pallet_tap', { ...fields, detail: `wrong pallet (piece goes on ${palletLabel(cur.pallet)})` });
  feedback = { key: 'fbWrongPallet', params: { pallet: palletLabel(palletId), part: cur.partNo, right: palletLabel(cur.pallet) } };
  render();
}

function onSessionEvent(e) {
  log.recordSessionEvent(e, partByUid, palletLabel);
  saveState();
  const part = e.uid ? partByUid(e.uid) : null;
  if (e.type === 'confirm') {
    // Put-to-light: the receiving tile flashes ✓ for a second.
    received = { pallet: part.pallet, until: Date.now() + 1000 };
    setTimeout(render, 1050);
  }
  if (e.type === 'confirm' && e.via !== 'batch') {
    feedback = { key: e.outOfOrder ? 'fbPickedOutOfOrder' : 'fbPicked', params: { part: part.partNo, pallet: palletLabel(part.pallet) } };
  } else if (e.type === 'pallet' && e.previous && !e.reason) {
    feedback = { key: 'fbPalletDone', params: { pallet: palletLabel(e.previous), next: palletLabel(e.pallet) } };
  } else if (e.type === 'missing') {
    feedback = { key: 'fbMissing', params: { part: part.partNo } };
  } else if (e.type === 'scrap') {
    feedback = { key: 'fbScrap', params: { part: part.partNo } };
  } else if (e.type === 'reopen') {
    feedback = { key: 'fbReopened', params: { part: part.partNo } };
  } else if (e.type === 'pallet_full') {
    pendingCard = { pallet: e.pallet, from: e.fromPallet, n: e.moved };
    feedback = { key: 'fbPalletFull', params: { pallet: palletLabel(e.pallet), n: e.moved, from: palletLabel(e.fromPallet) } };
    view.recolor();
    saveState();
  } else if (e.type === 'undo') {
    if (e.undid === 'pallet_full') {
      if (pendingCard?.pallet === e.pallet) pendingCard = null;
      feedback = { key: 'fbUndonePallet', params: { pallet: e.removed ? palletName(e.removed) : e.pallet, from: palletLabel(e.fromPallet) } };
      view.recolor();
      saveState();
    } else if (e.undid === 'batch') {
      feedback = { key: 'fbUndoneBatch', params: { n: e.count } };
    } else {
      feedback = { key: 'fbUndone', params: { part: part.partNo, status: t(`statusWord_${e.restored}`) } };
    }
  } else if (e.type === 'deselect') {
    feedback = null;
  } else if (e.type === 'complete') {
    markDone(job.id);
  }
  render();
}

// ---------- start ----------

async function start() {
  $('lang-btn').addEventListener('click', () => {
    setLang(getLang() === 'en' ? 'sv' : 'en');
    log.record('language', { detail: getLang() });
    render();
  });
  render();

  view = new SheetView($('sheet'));
  view.setMinimap($('minimap'));
  view.onZoomChange = zoomed => { $('minimap-btn').hidden = !zoomed; };
  view.setZoomSmall(settings.zoomSmall);
  view.setOrientation({ rotation: settings.rotation, mirror: settings.mirror });
  view.onPartTap(onPartTap);

  // The job list, with a short summary of each job (loading a job is quick: a few small files).
  try { jobs = await loadJobIndex(); } catch (err) { console.error(err); jobs = FALLBACK_JOBS; }
  await Promise.all(jobs.map(async j => {
    try {
      const jb = await loadJob(j.url); jobCache.set(j.url, jb);
      j.summary = { id: jb.id, pieces: jb.parts.length, partNos: jb.geos.size, orders: jb.orders.length, example: jb.example,
        material: jb.material, thickness: formatNumber(jb.thickness), w: formatNumber(jb.size.w), h: formatNumber(jb.size.h) };
    } catch (err) { console.error(err); j.error = err.message; }
  }));
  message = null;

  // Open a job: the one being worked on before a reload, or one given as ?job=path/to/job, or none (job list).
  const saved = loadState();
  const asked = new URLSearchParams(location.search).get('job');
  let opened = false;
  if (saved.job && saved.sessionId === log.session.id) {
    const e = jobs.find(j => j.url === saved.job.url) || { ...saved.job };
    opened = await openJob(e, { restore: saved });
    if (opened) log.record('page_load', { detail: `${settingsDetail()}; job=${job.id}; phase=${phase}; window=${innerWidth}x${innerHeight}` });
  }
  if (!opened && asked) {
    const url = new URL(asked, location.href).href;
    opened = await openJob(jobs.find(j => j.url === url) || { file: asked.split('/').pop(), url, title: asked });
  }
  if (!opened) {
    phase = 'jobs';
    log.record(log.rows.length ? 'page_load' : 'session_start', { detail: `${settingsDetail()}; window=${innerWidth}x${innerHeight}` });
  }

  $('jobs-btn').addEventListener('click', closeJob);
  $('station-btn').addEventListener('click', () => setPanel('settings'));
  $('test-btn').addEventListener('click', () => setPanel('test'));
  $('done-btn').addEventListener('click', () => setPanel('work'));
  $('test-done-btn').addEventListener('click', () => setPanel('work'));
  $('turn-left-btn').addEventListener('click', () => turn('left'));
  $('turn-right-btn').addEventListener('click', () => turn('right'));
  $('mirror-btn').addEventListener('click', () => changeSettings({ mirror: !settings.mirror }));
  $('zoom-btn').addEventListener('click', () => changeSettings({ zoomSmall: !settings.zoomSmall }));
  $('ptl-btn').addEventListener('click', () => changeSettings({ putToLight: !settings.putToLight }));
  // Zoom: "Auto" switches auto zoom on/off (the same station setting as in ⚙ Station); with it off,
  // + / −, the hand and "whole sheet", and the mouse wheel at any time (it switches to manual by itself).
  $('auto-zoom-btn').addEventListener('click', () => {
    feedback = { key: settings.zoomSmall ? 'fbManualZoom' : 'fbAutoZoom' };
    changeSettings({ zoomSmall: !settings.zoomSmall });
  });
  $('zoom-in-btn').addEventListener('click', () => view.zoomIn());
  $('zoom-out-btn').addEventListener('click', () => view.zoomOut());
  $('zoom-whole-btn').addEventListener('click', () => { view.showOverview(); view.onViewChange?.('whole'); });
  $('pan-btn').addEventListener('click', () => {
    view.setPanMode(!view.panMode);
    log.record('pan_mode', { detail: view.panMode ? 'on' : 'off' });
    feedback = { key: view.panMode ? 'fbPanOn' : 'fbPanOff' };
    render();
  });
  view.onWantManual = () => {
    log.record('zoom_mode', { detail: 'manual (mouse wheel)' });
    feedback = { key: 'fbManualZoom' };
    changeSettings({ zoomSmall: false });
  };
  // Zooming and moving go into the test log; a whole mouse-wheel gesture is one row.
  let lastWheel = 0;
  view.onViewChange = kind => {
    if (kind === 'wheel') {
      const now = Date.now(), first = now - lastWheel > 800;
      lastWheel = now;
      if (!first) return;
    }
    log.record('zoom', { detail: kind });
  };
  $('pallets').addEventListener('click', e => {
    const tile = e.target.closest('[data-pallet]');
    if (tile) onPalletTap(tile.dataset.pallet);
  });
  document.querySelectorAll('[data-order]').forEach(b => b.addEventListener('click', () => changeSettings({ order: b.dataset.order })));
  document.querySelectorAll('[data-confirm]').forEach(b => b.addEventListener('click', () => changeSettings({ confirmMode: b.dataset.confirm })));
  $('reset-btn').addEventListener('click', () => changeSettings({ ...DEFAULTS }));
  $('export-btn').addEventListener('click', exportLog);
  $('new-session-btn').addEventListener('click', startNewTestSession);
  // The sorting buttons do nothing while no job is being sorted (there is no session then).
  $('confirm-btn').addEventListener('click', () => (wholePalletNow() ? confirmWholePallet('button') : session?.confirm()));
  $('missing-btn').addEventListener('click', () => session?.markMissing());
  $('scrap-btn').addEventListener('click', () => session?.markScrap());
  $('reopen-btn').addEventListener('click', () => session?.reopen());
  $('other-btn').addEventListener('click', () => { log.record('other_part_button'); feedback = { key: 'fbChooseOther' }; render(); });
  $('back-btn').addEventListener('click', () => session?.clearSelection());
  $('undo-btn').addEventListener('click', () => session?.undo());
  $('full-btn').addEventListener('click', () => session?.palletFull());
  $('new-card-btn').addEventListener('click', () => {
    log.record('card_ready', { pallet: palletLabel(pendingCard?.pallet), detail: 'new pallet after "pallet full"' });
    pendingCard = null; saveState(); render();
  });
  $('next-job-btn').addEventListener('click', closeJob);
  $('minimap-btn').addEventListener('click', () => { log.record('zoom_overview', { uid: session?.current?.uid ?? '' }); view.showOverview(); });
  // The close-up's rings have a minimum size in pixels, so redraw them when the box changes size.
  new ResizeObserver(() => { if (session?.current && panelMode === 'work') renderCurrent(); }).observe($('next-drawing'));
  render();
}

start();
