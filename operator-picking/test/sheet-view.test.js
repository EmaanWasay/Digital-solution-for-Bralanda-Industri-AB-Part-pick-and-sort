// sheet-view.test.js
// Checks that tapping a part on the screen hits that part, on the real sheet J14, where the T-shaped parts
// interlock and their boxes overlap. The sheet is drawn in a fully transparent SVG over the page for a moment,
// and for every part a point well inside it is "tapped" with document.elementFromPoint.

import { loadJob } from '../src/nest-loader.js';
import { SheetView, viewMatrix } from '../src/sheet-view.js';
import * as M from '../src/matrix.js';
import { check } from './harness.js';

export async function testSheetView() {
  const job = await loadJob('../data/jobs/J14.LST');
  const overlaps = [];
  job.parts.forEach((a, i) => job.parts.slice(i + 1).forEach(b => {
    if (a.bbox.minX < b.bbox.maxX && b.bbox.minX < a.bbox.maxX && a.bbox.minY < b.bbox.maxY && b.bbox.minY < a.bbox.maxY) overlaps.push([a, b]);
  }));
  check('J14: some parts\' boxes overlap (so tap areas must follow the outlines)', overlaps.length > 0, `${overlaps.length} pairs of boxes overlap`);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const w = Math.min(innerWidth, 1200);
  svg.style.cssText = `position: fixed; left: 0; top: 0; width: ${w}px; height: ${w / 2}px; opacity: 0; z-index: 9`;
  document.body.append(svg);
  try {
    const view = new SheetView(svg);
    view.setZoomSmall(false);
    view.show(job);
    const V = viewMatrix(view.orientation);
    const tapAll = () => job.parts.filter(p => {
      const q = M.apply(V, M.apply(p.matrix, innerPoint(p.geo)));
      const s = new DOMPoint(q.x, q.y).matrixTransform(svg.getScreenCTM());
      return document.elementFromPoint(s.x, s.y)?.closest('[data-hit]')?.dataset.hit !== p.uid;
    }).map(p => p.uid);

    view.setState(new Map(), null, null);
    const wrong = tapAll();
    check('Tapping: each of the 33 parts on J14 hits that part, not a neighbour', !wrong.length, wrong.length ? `wrong: ${wrong.join(', ')}` : 'all 33 correct');

    // The highlighted part gets a bigger tap area. Take the long part whose box covers the most neighbours.
    const big = job.parts.reduce((best, p) => {
      const n = overlaps.filter(pair => pair.includes(p)).length;
      return n > best.n ? { p, n } : best;
    }, { p: null, n: -1 });
    view.setState(new Map(), big.p.uid, big.p.uid);
    const wrong2 = tapAll();
    check(`Tapping: with ${big.p.uid} (${big.p.partNo}) highlighted, its ${big.n} neighbours inside its box still hit themselves`,
      !wrong2.length, wrong2.length ? `wrong: ${wrong2.join(', ')}` : 'all 33 correct');

    testManualZoom(svg, view);
  } finally {
    svg.remove();
  }
}

// Manual zoom (auto zoom off): + / −, zoom around the mouse, limits, the mouse wheel, and the hand.
function testManualZoom(svg, view) {
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const centre = vb => ({ x: vb[0] + vb[2] / 2, y: vb[1] + vb[3] / 2 });
  const onScreen = p => new DOMPoint(p.x, p.y).matrixTransform(svg.getScreenCTM());
  const rect = svg.getBoundingClientRect();
  const mid = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  view.setState(new Map(), null, null);
  const ov = [...view.overview];

  view.setZoomSmall(false);
  check('Manual zoom: switching auto zoom off keeps the view on screen', view.manualView === null && view.viewBox.every((v, i) => near(v, ov[i])), '');
  view.zoomBy(2, null, false);
  check('Manual zoom: + zooms in around the middle of the view', near(view.viewBox[2], ov[2] / 2) && near(centre(view.viewBox).x, centre(ov).x) && near(centre(view.viewBox).y, centre(ov).y),
    `width ${view.viewBox[2].toFixed(0)} of ${ov[2].toFixed(0)} mm`);
  const pt = { x: ov[0] + ov[2] * 0.4, y: ov[1] + ov[3] * 0.45 };
  const before = onScreen(pt);
  view.zoomBy(1.7, pt, false);
  const after = onScreen(pt);
  check('Manual zoom: the point under the mouse stays under the mouse', Math.hypot(after.x - before.x, after.y - before.y) < 0.5,
    `moved ${Math.hypot(after.x - before.x, after.y - before.y).toFixed(3)} px`);
  for (let i = 0; i < 20; i++) view.zoomBy(2, null, false);
  check('Manual zoom: at most 8× in', near(view.viewBox[2], ov[2] / 8), `${(ov[2] / view.viewBox[2]).toFixed(2)}×`);
  for (let i = 0; i < 20; i++) view.zoomBy(0.5, null, false);
  check('Manual zoom: zooming out stops at the whole view', view.manualView === null && view.viewBox.every((v, i) => near(v, ov[i])), '');

  view.setZoomSmall(true);
  let asked = 0;
  const keep = view.onWantManual;
  view.onWantManual = () => { asked++; view.setZoomSmall(false); };
  svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, clientX: mid.x, clientY: mid.y, bubbles: true, cancelable: true }));
  check('Mouse wheel with auto zoom on: switches to manual zoom and zooms in', asked === 1 && !view.zoomSmall && view.manualView && view.viewBox[2] < ov[2],
    `${(ov[2] / view.viewBox[2]).toFixed(2)}×`);
  view.onWantManual = keep;

  const pointer = (type, x, y) => svg.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 7, button: 0, bubbles: true }));
  view.setPanMode(true);
  const vb0 = [...view.viewBox], s = view.pxPerMm();
  pointer('pointerdown', mid.x, mid.y); pointer('pointermove', mid.x - 100, mid.y - 50); pointer('pointerup', mid.x - 100, mid.y - 50);
  check('Hand: dragging moves the sheet with the pointer', near(view.viewBox[0] - vb0[0], 100 / s) && near(view.viewBox[1] - vb0[1], 50 / s),
    `moved ${((view.viewBox[0] - vb0[0]) * s).toFixed(1)}, ${((view.viewBox[1] - vb0[1]) * s).toFixed(1)} px`);
  let tapped = 0;
  const keepTap = view.tapHandler;
  view.onPartTap(() => tapped++);
  const tapAny = () => svg.querySelector('[data-hit]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  tapAny();
  check('Hand: while the hand is on, tapping a part does not pick it', tapped === 0, '');
  pointer('pointerdown', mid.x, mid.y); pointer('pointermove', mid.x + 100000, mid.y + 100000); pointer('pointerup', mid.x + 100000, mid.y + 100000);
  const c = centre(view.viewBox);
  check('Hand: the sheet cannot be dragged out of sight', c.x >= ov[0] - 1e-6 && c.x <= ov[0] + ov[2] + 1e-6 && c.y >= ov[1] - 1e-6 && c.y <= ov[1] + ov[3] + 1e-6, '');
  view.setPanMode(false);
  tapAny();
  check('Hand off: tapping picks again', tapped === 1, '');
  view.onPartTap(keepTap);

  view.setPanMode(true);
  view.setZoomSmall(true);
  check('Auto zoom on again: the manual view and the hand are switched off', view.manualView === null && !view.panMode && view.targetViewBox().every((v, i) => near(v, ov[i])), '');
}

// A point well inside the part (not near an edge, not in a hole): the best of a grid of candidate points.
function innerPoint(geo) {
  const inside = (polys, p) => polys.reduce((n, poly) => n + crossings(poly, p), 0) % 2 === 1;
  const outers = geo.contours.filter(c => c.kind === 'outer').map(c => c.poly);
  const holes = geo.contours.filter(c => c.kind === 'hole').map(c => c.poly);
  const all = geo.contours.map(c => c.poly);
  const { minX, minY, maxX, maxY } = geo.bbox;
  let best = null, bestD = -1;
  for (let i = 1; i < 40; i++) {
    for (let j = 1; j < 20; j++) {
      const p = { x: minX + (maxX - minX) * i / 40, y: minY + (maxY - minY) * j / 20 };
      if (!inside(outers, p) || inside(holes, p)) continue;
      const d = Math.min(...all.map(poly => edgeDistance(poly, p)));
      if (d > bestD) { best = p; bestD = d; }
    }
  }
  return best;
}

function crossings(poly, p) {
  let n = 0;
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    if ((a.y <= p.y) !== (b.y <= p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)) n++;
  });
  return n;
}

function edgeDistance(poly, p) {
  let d = Infinity;
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    d = Math.min(d, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  });
  return d;
}
