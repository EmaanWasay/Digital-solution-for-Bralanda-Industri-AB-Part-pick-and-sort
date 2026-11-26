// sheet-view.js
// Draws the cut sheet from above as SVG: every part in its real position, filled with its pallet's colour
// and labelled with its part number where the laser marks it. Shows the part being worked on (yellow ring),
// the suggested part when another one is selected (dashed ring), each part's status (picked = grey,
// missing = dashed red outline, scrap = red hatching), and reports taps on parts. While sorting one pallet
// at a time, the parts of the other pallets are greyed out. Look-alike parts get a red marker on the
// feature that tells them apart. Auto zoom: zooms in smoothly when the current part would be too small to
// see or tap on this screen, with an overview map in the corner. Manual zoom (auto zoom off): + / −, the
// mouse wheel, and a hand mode to drag the sheet around. It knows nothing about picking rules.
// Also draws single part pictures (the close-up, the setup screens, the look-alike comparison).
//
// Three coordinate systems:
//   part  — mm, the part's own .GEO coordinates
//   sheet — mm, origin at the sheet's bottom-left corner, y up (the nest layout)
//   view  — mm, y down (SVG), turned/mirrored so the screen matches the operator's view of the sheet

import * as M from './matrix.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PAD_MM = 40;            // margin around the parts in the view
const LABEL_PX = [12, 24];    // smallest and largest part-number label on screen, in px
const CHAR_W = 0.6;           // average character width as a share of the font size
const HIT_PAD_PX = 5;         // tap area reaches this far past a part's box (into the gap to its neighbours)
const NEXT_HIT_PX = 72;       // the highlighted part can always be tapped on at least this square
const MARKER_PX = 9;          // radius of a look-alike marker on the sheet, in px
// Auto-zoom: a part counts as small when its box on screen is under SMALL_PX (long side, short side).
// The view then zooms so its long side becomes about ZOOM_TARGET_PX, but at most MAX_ZOOM times,
// so the neighbouring parts stay in view for orientation.
const SMALL_PX = [90, 40];
const ZOOM_TARGET_PX = 200;
const MAX_ZOOM = 3;
const ZOOM_MS = 450;
// Manual zoom (auto zoom switched off): + / − zoom by ZOOM_STEP, the mouse wheel zooms smoothly.
// Never further out than the overview, never further in than MAX_MANUAL_ZOOM times it.
const ZOOM_STEP = 1.5;
const MAX_MANUAL_ZOOM = 8;

// sheet → view, for a station orientation { rotation: 0/90/180/270 counter-clockwise, mirror: true/false }.
// The picture is turned first and then mirrored, so "mirror" always flips left↔right on the screen.
export function viewMatrix({ rotation = 0, mirror = false } = {}) {
  return M.multiply(M.FLIP_Y, M.multiply(mirror ? M.MIRROR_X : M.IDENTITY, M.rotation(rotation)));
}

// Which sheet edge ('bottom' | 'top' | 'left' | 'right', in sheet terms) is shown at the bottom of the screen.
// When the screen matches the operator's view, that is the edge nearest the operator.
export function nearEdge(orientation) {
  const V = viewMatrix(orientation);
  const outward = { bottom: { x: 0, y: -1 }, top: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
  for (const [edge, n] of Object.entries(outward)) {
    if (V.b * n.x + V.d * n.y > 0.5) return edge; // points down on the screen
  }
  return 'bottom';
}

export class SheetView {
  constructor(svg) {
    this.svg = svg;
    this.job = null;
    this.orientation = { rotation: 0, mirror: false };
    this.fit = 'parts';        // 'parts': zoom to the parts; 'sheet': show the whole sheet (used while setting up the station)
    this.tapsEnabled = true;
    this.status = new Map();
    this.currentUid = null;
    this.suggestedUid = null;
    this.tapHandler = null;
    this.zoomSmall = true;           // station setting: auto zoom on small parts (off = manual zoom)
    this.zoomSuspendedFor = null;    // the operator asked to see the whole view for this part
    this.manualView = null;          // manual zoom: the view the operator chose (null = the whole view)
    this.panMode = false;            // ✋ on: dragging moves the sheet, and taps don't pick parts
    this.drag = null;                // the drag in progress while the hand is on
    this.minimap = null;             // optional overview map, shown while zoomed in
    this.onZoomChange = null;        // fn(isZoomed)
    this.onWantManual = null;        // fn(): the mouse wheel was used while auto zoom was on (ui.js switches it off)
    this.onViewChange = null;        // fn(kind): the operator zoomed or moved the view ('in', 'out', 'wheel', 'pan', 'whole')
    this.animation = 0;
    this.isDim = () => false;        // uid → true for parts of other pallets (greyed out)
    this.markers = new Map();        // uid → [{ x, y, r }] look-alike markers, in the part's own mm
    // Fill colour of a part (ui.js sets this from the pallet plan) and the second label line under the
    // part number (ui.js replaces this to show the pallet and translated status words).
    this.colorOf = () => '#9aa5ab';
    this.secondLine = (part) => part.pallet ?? '';
    svg.addEventListener('click', e => {
      const hit = e.target.closest('[data-hit]');
      if (hit && this.tapHandler && this.tapsEnabled && !this.panMode) this.tapHandler(hit.dataset.hit);
    });
    // Mouse wheel: zoom in or out around the pointer. With auto zoom on, the wheel first switches to manual
    // zoom (through onWantManual), so auto zoom doesn't jump back while the operator looks around.
    svg.addEventListener('wheel', e => {
      if (!this.overview || this.fit === 'sheet') return;
      e.preventDefault();
      if (this.zoomSmall) this.onWantManual?.();
      if (this.zoomSmall) return;
      const k = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)); // lines or pixels per notch
      this.zoomBy(k, this.toView(e.clientX, e.clientY), false);
      this.onViewChange?.('wheel');
    }, { passive: false });
    // The hand: drag to move the sheet (pointer events cover mouse, pen and touch).
    svg.addEventListener('pointerdown', e => {
      if (!this.panMode || !this.viewBox || e.button > 0) return;
      // Start from the view that was asked for, even if a zoom is still animating towards it.
      cancelAnimationFrame(this.animation);
      const base = this.manualView || this.overview;
      this.setViewBox(base);
      this.drag = { x: e.clientX, y: e.clientY, vb: [...base], moved: false };
      svg.classList.add('is-dragging');
      try { svg.setPointerCapture(e.pointerId); } catch { /* not a real pointer (tests) */ }
    });
    svg.addEventListener('pointermove', e => {
      if (!this.drag) return;
      const s = this.pxPerMm(), vb = this.drag.vb;
      this.manualView = this.clampView([vb[0] - (e.clientX - this.drag.x) / s, vb[1] - (e.clientY - this.drag.y) / s, vb[2], vb[3]]);
      this.drag.moved = true;
      const target = this.manualView || this.overview;
      this.setViewBox(target);
      this.drawMinimap(target, target !== this.overview);
    });
    const endDrag = () => {
      if (!this.drag) return;
      const moved = this.drag.moved;
      this.drag = null;
      svg.classList.remove('is-dragging');
      if (moved) { this.updateZoom(false); this.onViewChange?.('pan'); }
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);
    // On resize the pixels per mm change, so the zoom decision and all pixel-sized things are redone.
    new ResizeObserver(() => { if (this.overview) this.updateZoom(false); }).observe(svg);
  }

  // svg: an element for the overview map (shows the whole parts area and the zoomed-in window).
  setMinimap(svg) { this.minimap = svg; }

  // on: auto zoom (the view follows the current part). off: manual zoom, which starts from the view on screen.
  setZoomSmall(on) {
    on = !!on;
    if (!on && this.zoomSmall) this.manualView = this.viewBox && this.overview ? this.clampView([...this.viewBox]) : null;
    if (on) { this.manualView = null; this.setPanMode(false); }
    this.zoomSmall = on;
    if (this.overview) this.updateZoom(true);
  }

  // Show the whole view: for the current part with auto zoom (the operator tapped the overview map),
  // or until the next zoom with manual zoom ("whole sheet" button).
  showOverview() {
    if (this.zoomSmall) this.zoomSuspendedFor = this.currentUid;
    else this.manualView = null;
    this.updateZoom(true);
  }

  // Manual zoom by factor k (> 1 = in) around point `at` (view mm; default the middle of the view).
  zoomBy(k, at = null, animate = true) {
    if (!this.overview || this.zoomSmall || this.fit === 'sheet') return;
    const vb = this.manualView || this.overview;
    const c = at || { x: vb[0] + vb[2] / 2, y: vb[1] + vb[3] / 2 };
    this.manualView = this.clampView([c.x - (c.x - vb[0]) / k, c.y - (c.y - vb[1]) / k, vb[2] / k, vb[3] / k]);
    this.updateZoom(animate);
  }
  zoomIn() { this.zoomBy(ZOOM_STEP); this.onViewChange?.('in'); }
  zoomOut() { this.zoomBy(1 / ZOOM_STEP); this.onViewChange?.('out'); }

  // ✋ on/off (only with manual zoom).
  setPanMode(on) {
    this.panMode = !!on && !this.zoomSmall;
    this.drag = null;
    this.svg.classList.toggle('is-panning', this.panMode);
    this.svg.classList.remove('is-dragging');
  }

  // A manual view, kept sensible: zoomed out as far as the overview it is the overview (null); never more than
  // MAX_MANUAL_ZOOM times in; its centre stays over the parts area, so the sheet can't be moved out of sight.
  clampView([x, y, w, h]) {
    const ov = this.overview;
    if (w >= ov[2] - 1e-6) return null;
    const minW = ov[2] / MAX_MANUAL_ZOOM;
    if (w < minW) { const f = minW / w, cx0 = x + w / 2, cy0 = y + h / 2; w *= f; h *= f; x = cx0 - w / 2; y = cy0 - h / 2; }
    const cx = Math.min(ov[0] + ov[2], Math.max(ov[0], x + w / 2));
    const cy = Math.min(ov[1] + ov[3], Math.max(ov[1], y + h / 2));
    return [cx - w / 2, cy - h / 2, w, h];
  }

  // Screen pixels per view mm, and a screen point in view mm.
  pxPerMm() {
    const r = this.svg.getBoundingClientRect();
    return Math.min(r.width / this.viewBox[2], r.height / this.viewBox[3]);
  }
  toView(clientX, clientY) {
    const p = new DOMPoint(clientX, clientY).matrixTransform(this.svg.getScreenCTM().inverse());
    return { x: p.x, y: p.y };
  }

  show(job) {
    this.job = job;
    this.zoomSuspendedFor = null;
    this.manualView = null;
    this.render();
  }

  // No job open (or another one is loading): an empty sheet area.
  clear() {
    cancelAnimationFrame(this.animation);
    Object.assign(this, {
      job: null, overview: null, viewBox: null, partEls: null, labelLayer: null, manualView: null,
      status: new Map(), currentUid: null, suggestedUid: null, zoomSuspendedFor: null, markers: new Map(),
    });
    this.setPanMode(false);
    this.svg.replaceChildren();
    if (this.minimap) this.minimap.replaceChildren();
    if (this.onZoomChange) this.onZoomChange(false);
  }

  setOrientation(orientation) {
    const changed = ['rotation', 'mirror'].some(k => k in orientation && orientation[k] !== this.orientation[k]);
    this.orientation = { ...this.orientation, ...orientation };
    if (changed) this.manualView = null; // a manual view is in screen terms, so turning the sheet resets it
    if (this.job) this.render();
  }

  setFit(fit) {
    this.fit = fit === 'sheet' ? 'sheet' : 'parts';
    this.svg.classList.toggle('is-whole-sheet', this.fit === 'sheet');
    if (this.job) this.render();
  }

  // status: Map uid → 'open' | 'picked' | 'missing' | 'scrap'
  // currentUid: the part being worked on (yellow ring); suggestedUid: the suggested part (dashed ring if different)
  // isDim: uid → true for parts that are not on the pallet being sorted now (drawn grey)
  setState(status, currentUid, suggestedUid = currentUid, isDim = this.isDim) {
    this.status = status;
    this.currentUid = currentUid;
    this.suggestedUid = suggestedUid;
    this.isDim = isDim;
    if (!this.partEls) return;
    for (const p of this.job.parts) {
      const dim = p.uid !== currentUid && this.isDim(p.uid);
      this.partEls.get(p.uid).setAttribute('class',
        `part is-${this.status.get(p.uid) || 'open'}${p.uid === currentUid ? ' is-current' : ''}${dim ? ' is-dim' : ''}${p.boxOnly ? ' is-box-only' : ''}`);
    }
    if (currentUid !== this.zoomSuspendedFor) this.zoomSuspendedFor = null;
    this.updateZoom(true);
  }

  // Where the view should be: with manual zoom, where the operator put it; with auto zoom, the overview,
  // or zoomed in around a small current part.
  targetViewBox() {
    const ov = this.overview;
    const uid = this.currentUid;
    if (this.fit === 'sheet') return ov;
    if (!this.zoomSmall) return this.manualView || ov;
    if (!uid || uid === this.zoomSuspendedFor) return ov;
    const rect = this.svg.getBoundingClientRect();
    const scale = Math.min(rect.width / ov[2], rect.height / ov[3]);
    if (!(scale > 0)) return ov;
    const p = this.job.parts.find(q => q.uid === uid);
    if (!p) return ov;
    const T = M.multiply(viewMatrix(this.orientation), p.matrix);
    const b = M.bounds(M.boxCorners(p.geo.bbox).map(q => M.apply(T, q)));
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    if (Math.max(w, h) * scale >= SMALL_PX[0] && Math.min(w, h) * scale >= SMALL_PX[1]) return ov;
    const k = Math.min(MAX_ZOOM, ZOOM_TARGET_PX / (Math.max(w, h) * scale));
    if (k < 1.2) return ov;
    // Always centred on the part, so it never ends up under the overview map in the corner.
    const vw = ov[2] / k, vh = ov[3] / k;
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    return [cx - vw / 2, cy - vh / 2, vw, vh];
  }

  // Move the view to where it should be: smoothly (animate) or at once.
  updateZoom(animate) {
    const target = this.targetViewBox();
    const zoomed = target !== this.overview;
    this.drawMinimap(target, zoomed);
    if (this.onZoomChange) this.onZoomChange(zoomed);
    cancelAnimationFrame(this.animation);
    const from = this.viewBox;
    const same = from && from.every((v, i) => Math.abs(v - target[i]) < 0.5);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!animate || same || reduce || !from) {
      this.setViewBox(target);
      this.layoutOverlay();
      return;
    }
    this.layoutOverlay(); // rings and tap areas for the new part right away
    const t0 = performance.now();
    const step = now => {
      const k = Math.min(1, (now - t0) / ZOOM_MS);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease in-out
      this.setViewBox(from.map((v, i) => v + (target[i] - v) * e));
      if (k < 1) this.animation = requestAnimationFrame(step);
      else this.layoutOverlay(); // labels and tap areas sized for the new zoom
    };
    this.animation = requestAnimationFrame(step);
  }

  setViewBox(vb) {
    this.viewBox = vb;
    this.svg.setAttribute('viewBox', vb.join(' '));
  }

  // The overview map: the whole parts area (the sheet drawing is reused with <use>) and the zoomed-in window.
  drawMinimap(target, zoomed) {
    const map = this.minimap;
    if (!map) return;
    map.setAttribute('viewBox', this.overview.join(' '));
    if (!zoomed) { map.replaceChildren(); return; }
    // The screen area is usually wider (or taller) than the view box, so more is visible than the box:
    // widen the marked window to what is really on screen.
    const rect = this.svg.getBoundingClientRect();
    let [x, y, w, h] = target;
    if (rect.width / rect.height > w / h) { const w2 = h * rect.width / rect.height; x -= (w2 - w) / 2; w = w2; }
    else { const h2 = w * rect.height / rect.width; y -= (h2 - h) / 2; h = h2; }
    const r = { x, y, width: w, height: h };
    map.replaceChildren(
      el('use', { href: '#sheet-layer' }),
      el('rect', { ...r, class: 'zoom-window-back' }),
      el('rect', { ...r, class: 'zoom-window' }),
    );
  }

  // fn(uid) is called when a part is tapped or clicked.
  onPartTap(fn) { this.tapHandler = fn; }

  // Look-alike markers: Map uid → [{ x, y, r }] in the part's own mm. Shown on open, highlighted parts.
  setMarkers(markers) {
    this.markers = markers || new Map();
    this.layoutOverlay();
  }

  // Colours changed (new pallet plan, or a pallet was added while sorting): repaint the parts.
  recolor() {
    if (!this.partEls) return;
    for (const p of this.job.parts) this.partEls.get(p.uid)?.firstChild?.setAttribute('fill', this.colorOf(p));
    this.layoutOverlay();
  }

  render() {
    const { job, svg } = this;
    const V = viewMatrix(this.orientation);

    // Normally fit the view to the area that has parts on it, so small parts get as big as possible.
    // While setting up the station, show the whole sheet so its edges and corners can be matched.
    const sheetBox = { minX: 0, minY: 0, maxX: job.size.w, maxY: job.size.h };
    const boxes = this.fit === 'sheet' ? [sheetBox] : job.parts.map(p => p.bbox);
    const used = M.bounds(boxes.flatMap(M.boxCorners).map(q => M.apply(V, q)));
    this.overview = [used.minX - PAD_MM, used.minY - PAD_MM, used.maxX - used.minX + 2 * PAD_MM, used.maxY - used.minY + 2 * PAD_MM];
    this.viewBox = null; // the next zoom update jumps straight to the right view
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    // Red diagonal hatching for scrapped parts (in part mm, so it turns with the part).
    const defs = el('defs');
    const hatch = el('pattern', { id: 'scrap-hatch', patternUnits: 'userSpaceOnUse', width: 24, height: 24, patternTransform: 'rotate(45)' });
    hatch.append(el('rect', { width: 24, height: 24, class: 'hatch-bg' }), el('rect', { width: 9, height: 24, class: 'hatch-line' }));
    defs.append(hatch);

    const sheetLayer = el('g', { id: 'sheet-layer', class: 'sheet-layer', transform: M.toSVG(V) });
    sheetLayer.append(
      el('rect', { class: 'sheet', x: 0, y: 0, width: job.size.w, height: job.size.h }),
      el('path', { class: 'origin', d: 'M0,0 L80,0 L0,80 Z' }), // marks the sheet's (0,0) corner
    );
    this.partEls = new Map();
    for (const p of job.parts) {
      const g = el('g', { class: 'part', transform: M.toSVG(p.matrix), 'data-uid': p.uid });
      g.append(el('path', { d: outlinePath(p.geo), fill: this.colorOf(p), 'fill-rule': 'evenodd' }));
      sheetLayer.append(g);
      this.partEls.set(p.uid, g);
    }
    this.ringLayer = el('g', { class: 'rings' });
    this.markerLayer = el('g', { class: 'markers' });
    this.labelLayer = el('g', { class: 'labels' });
    this.hitLayer = el('g', { class: 'hits' });
    svg.replaceChildren(defs, sheetLayer, this.ringLayer, this.markerLayer, this.labelLayer, this.hitLayer);
    this.setState(this.status, this.currentUid, this.suggestedUid);
  }

  // Everything sized in screen pixels: labels, the ring around the next part, and tap areas.
  // Redone when the window resizes, because the number of pixels per mm changes.
  layoutOverlay() {
    if (!this.job || !this.labelLayer || !this.viewBox) return;
    const rect = this.svg.getBoundingClientRect();
    const scale = Math.min(rect.width / this.viewBox[2], rect.height / this.viewBox[3]); // screen px per mm
    if (!(scale > 0)) return;
    const V = viewMatrix(this.orientation);
    const labels = [], hits = [], rings = [], markers = [];
    let currentHit = null;

    for (const p of this.job.parts) {
      const T = M.multiply(V, p.matrix);
      const box = M.bounds(M.boxCorners(p.geo.bbox).map(q => M.apply(T, q)));
      const status = this.status.get(p.uid) || 'open';
      const dim = p.uid !== this.currentUid && this.isDim(p.uid);

      // Label: upright, as close to the laser marking as possible, inside the part. It uses the room the part
      // has around the marking, not the whole box: on a T-shaped part that is the bar, and the box would let
      // the label spill onto a neighbour. Two lines (part number, pallet) or, where the part is too narrow
      // for that, one line "1045574 · P1", whichever gives the bigger text.
      const at = M.apply(T, markCenter(p.geo));
      const room = roomAround(outerInView(p.geo, T), at) || box;
      const second = this.secondLine(p, status);
      const oneLine = `${p.partNo} · ${second}`;
      const roomW = (room.maxX - room.minX) * scale, roomH = (room.maxY - room.minY) * scale;
      const twoPx = Math.min(LABEL_PX[1], 0.9 * roomW / (p.partNo.length * CHAR_W), roomH / 2.4);
      const onePx = Math.min(LABEL_PX[1], 0.9 * roomW / (oneLine.length * CHAR_W), roomH / 1.3);
      const single = onePx > twoPx && onePx >= LABEL_PX[0]; // tiny parts keep the narrower two-line label
      const fs = Math.max(LABEL_PX[0], single ? onePx : twoPx) / scale; // font size in view mm
      const halfW = (single ? oneLine : p.partNo).length * CHAR_W * fs / 2, halfH = (single ? 0.6 : 1.05) * fs;
      const x = clampInside(at.x, room.minX + halfW, room.maxX - halfW);
      const y = clampInside(at.y, room.minY + halfH, room.maxY - halfH);
      const g = el('g', { class: `label is-${status}${dim ? ' is-dim' : ''}`, 'stroke-width': 3 / scale });
      if (single) g.append(el('text', { x, y, 'font-size': fs }, oneLine));
      else {
        g.append(
          el('text', { x, y: y - 0.45 * fs, 'font-size': fs }, p.partNo),
          el('text', { x, y: y + 0.6 * fs, 'font-size': 0.8 * fs }, second),
        );
      }
      labels.push(g);

      // Rings: a thick yellow line along the part's own outline, solid and pulsing for the current part,
      // dashed for the suggested part if that is another one. It follows the outline, not the part's box,
      // because on real sheets parts interlock: a T-shaped part's box also covers bits of its neighbours.
      const transform = M.toSVG(T);
      const ring = cls => el('g', { class: cls }, null, [
        el('path', { d: outerPath(p.geo), transform, class: 'ring-back' }),
        el('path', { d: outerPath(p.geo), transform, class: 'ring-front' }),
      ]);
      if (p.uid === this.currentUid) rings.push(ring('ring-current'));
      else if (p.uid === this.suggestedUid) rings.push(ring('ring-suggested'));

      // Look-alike markers: a small red ring on each feature that tells this part from its look-alike.
      // Small and the same size on screen (the close-up and the setup screen show the full circles).
      if (status === 'open' && !dim) {
        for (const m of this.markers.get(p.uid) || []) {
          const c = M.apply(T, m), r = MARKER_PX / scale;
          markers.push(el('circle', { cx: c.x, cy: c.y, r, class: 'marker-back', 'stroke-width': 7 / scale }),
            el('circle', { cx: c.x, cy: c.y, r, class: 'marker', 'stroke-width': 4 / scale }));
        }
      }

      // Tap area: the part's own outline (holes included) plus a few pixels around it, for the same reason.
      // T only moves, turns and mirrors (no scaling), so a stroke width in part mm is also in view mm.
      // The current part gets a wider margin and, if it is small on screen, a square of at least
      // NEXT_HIT_PX, drawn on top.
      const hitPath = padPx => el('path', { class: 'hit', 'data-hit': p.uid, d: outerPath(p.geo), transform, fill: 'transparent', stroke: 'transparent', 'stroke-linejoin': 'round', 'stroke-width': 2 * padPx / scale });
      if (p.uid === this.currentUid) {
        currentHit = [hitPath(2 * HIT_PAD_PX)];
        if (Math.min(box.maxX - box.minX, box.maxY - box.minY) * scale < NEXT_HIT_PX) currentHit.unshift(hitRect(growTo(box, NEXT_HIT_PX / scale), p.uid));
      } else hits.push(hitPath(HIT_PAD_PX));
    }
    this.labelLayer.replaceChildren(...labels);
    this.ringLayer.replaceChildren(...rings);
    this.markerLayer.replaceChildren(...markers);
    this.hitLayer.replaceChildren(...hits, ...(currentHit || []));
  }
}

// A close-up of one part, turned the same way as on the sheet, with a yellow ring where the number is
// marked and the marked text drawn at its true size, position and angle. markers: look-alike features
// ({ x, y, r } in the part's own mm), circled in red.
export function drawPartDetail(svg, part, color, orientation, markers = []) {
  const T = M.multiply(viewMatrix(orientation), part.matrix);
  const outline = part.geo.contours.filter(c => c.kind === 'outer').flatMap(c => c.poly);
  const box = M.bounds(outline.map(q => M.apply(T, q)));
  const w = box.maxX - box.minX, h = box.maxY - box.minY, pad = 0.06 * Math.max(w, h);
  const vb = [box.minX - pad, box.minY - pad, w + 2 * pad, h + 2 * pad];
  svg.setAttribute('viewBox', vb.join(' '));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const rect = svg.getBoundingClientRect();
  const scale = Math.min(rect.width / vb[2], rect.height / vb[3]) || 1;

  const shape = el('g', { transform: M.toSVG(T) });
  shape.append(el('path', { class: 'detail-part', d: outlinePath(part.geo), fill: color, 'fill-rule': 'evenodd' }));
  const nodes = [shape];
  const t = part.geo.texts[0];
  if (t) {
    const c = M.apply(T, markCenter(part.geo));
    const len = t.text.length * CHAR_W * t.height;
    const r = Math.max(len / 2 + t.height, 16 / scale);
    nodes.push(el('circle', { class: 'mark-ring-back', cx: c.x, cy: c.y, r }), el('circle', { class: 'mark-ring', cx: c.x, cy: c.y, r }));
    // Text runs along its angle from the anchor. FLIP_Y turns the glyphs upright again; if the whole
    // transform mirrors, flip the glyphs back inside the same box so they stay readable.
    let tm = M.multiply(T, M.multiply(M.translation(t.x, t.y), M.multiply(M.rotation(t.angle), M.FLIP_Y)));
    if (tm.a * tm.d - tm.b * tm.c < 0) tm = M.multiply(tm, M.multiply(M.translation(len, 0), M.MIRROR_X));
    nodes.push(el('text', { class: 'mark-text', transform: M.toSVG(tm), x: 0, y: 0, 'font-size': t.height / 0.72 }, t.text));
  }
  for (const m of markers) {
    const c = M.apply(T, m), r = Math.max(m.r, 14 / scale);
    nodes.push(el('circle', { class: 'marker-back', cx: c.x, cy: c.y, r, 'stroke-width': 8 / scale }),
      el('circle', { class: 'marker', cx: c.x, cy: c.y, r, 'stroke-width': 5 / scale }));
  }
  svg.replaceChildren(...nodes);
}

// A picture of one part in its own .GEO coordinates (seen from above, not turned), for the setup screens
// and the look-alike comparison. markers: features circled in red ({ x, y, r } in the part's mm).
export function drawPartPicture(svg, geo, { fill = '#9aa5ab', markers = [] } = {}) {
  const b = geo.bbox, w = b.maxX - b.minX, h = b.maxY - b.minY, pad = 0.08 * Math.max(w, h);
  const vb = [b.minX - pad, -b.maxY - pad, w + 2 * pad, h + 2 * pad];
  svg.setAttribute('viewBox', vb.join(' '));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const rect = svg.getBoundingClientRect();
  const scale = Math.min(rect.width / vb[2], rect.height / vb[3]) || 1;
  const g = el('g', { transform: M.toSVG(M.FLIP_Y) });
  g.append(el('path', { class: `detail-part${geo.boxOnly ? ' is-box-only' : ''}`, d: outlinePath(geo), fill, 'fill-rule': 'evenodd' }));
  for (const m of markers) {
    const r = Math.max(m.r, 10 / scale);
    g.append(el('circle', { class: 'marker-back', cx: m.x, cy: m.y, r, 'stroke-width': 7 / scale }),
      el('circle', { class: 'marker', cx: m.x, cy: m.y, r, 'stroke-width': 4 / scale }));
  }
  svg.replaceChildren(g);
}

// Centre of the laser-marked text on the part (anchor = start of the text baseline).
// Parts without marked text use the middle of their box.
function markCenter(geo) {
  const t = geo.texts[0];
  if (!t) return { x: (geo.bbox.minX + geo.bbox.maxX) / 2, y: (geo.bbox.minY + geo.bbox.maxY) / 2 };
  const a = t.angle * Math.PI / 180, len = t.text.length * CHAR_W * t.height;
  return {
    x: t.x + Math.cos(a) * len / 2 - Math.sin(a) * t.height / 2,
    y: t.y + Math.sin(a) * len / 2 + Math.cos(a) * t.height / 2,
  };
}

// The part's outer outline(s) in view coordinates.
const outerInView = (geo, T) => geo.contours.filter(c => c.kind === 'outer').map(c => c.poly.map(q => M.apply(T, q)));

// How far the part reaches around point pt, as a box: where a horizontal and a vertical line through pt
// cross the outline. For a point in the bar of a T-shaped part this is the bar. Null if pt is outside the part.
function roomAround(polys, pt) {
  const xs = [], ys = [];
  for (const poly of polys) {
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      if ((a.y <= pt.y) !== (b.y <= pt.y)) xs.push(a.x + (pt.y - a.y) * (b.x - a.x) / (b.y - a.y));
      if ((a.x <= pt.x) !== (b.x <= pt.x)) ys.push(a.y + (pt.x - a.x) * (b.y - a.y) / (b.x - a.x));
    });
  }
  const span = (list, v) => {
    list.sort((m, n) => m - n);
    for (let k = 0; k + 1 < list.length; k += 2) if (list[k] <= v && v <= list[k + 1]) return [list[k], list[k + 1]];
    return null;
  };
  const h = span(xs, pt.x), v = span(ys, pt.y);
  return h && v ? { minX: h[0], maxX: h[1], minY: v[0], maxY: v[1] } : null;
}

// Keep v between lo and hi; if the range is empty (label wider than the part), use its middle.
const clampInside = (v, lo, hi) => lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v));

// Grow a box around its centre until it is at least `min` wide and high.
function growTo(b, min) {
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const hw = Math.max(b.maxX - b.minX, min) / 2, hh = Math.max(b.maxY - b.minY, min) / 2;
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
}

const hitRect = (b, uid) => el('rect', { class: 'hit', 'data-hit': uid, x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY, fill: 'transparent' });

// One SVG path with the outline and all holes; the even-odd fill rule leaves the holes open.
const pathCache = new WeakMap();
function outlinePath(geo) {
  if (!pathCache.has(geo)) pathCache.set(geo, contourPath(geo.contours));
  return pathCache.get(geo);
}

// Only the outer outline, without the holes: for rings and tap areas.
const outerCache = new WeakMap();
function outerPath(geo) {
  if (!outerCache.has(geo)) outerCache.set(geo, contourPath(geo.contours.filter(c => c.kind === 'outer')));
  return outerCache.get(geo);
}

const contourPath = contours => contours.map(c => 'M' + c.poly.map(q => `${+q.x.toFixed(3)},${+q.y.toFixed(3)}`).join('L') + 'Z').join('');

function el(tag, attrs = {}, text, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  node.append(...children);
  return node;
}
