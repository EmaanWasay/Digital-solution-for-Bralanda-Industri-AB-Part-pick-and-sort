// settings.js
// Station settings, saved in this browser. Each unloading station has its own screen,
// so each station keeps its own settings: how the sheet is turned/mirrored, the pick order,
// whether the view zooms in on small parts, the simulated put-to-light, and whether picks are
// confirmed one piece at a time or a whole pallet at once.

import { PICK_ORDERS } from './picking.js';

const STORAGE_KEY = 'operator-picking.station';
export const CONFIRM_MODES = ['piece', 'pallet'];
export const DEFAULTS = Object.freeze({ rotation: 0, mirror: false, order: 'pallet', zoomSmall: true, putToLight: true, confirmMode: 'piece' });

// Only known values get through; anything else falls back to the default.
export function sanitize(s) {
  const v = s && typeof s === 'object' ? s : {};
  return {
    rotation: [0, 90, 180, 270].includes(v.rotation) ? v.rotation : DEFAULTS.rotation,
    mirror: typeof v.mirror === 'boolean' ? v.mirror : DEFAULTS.mirror,
    order: PICK_ORDERS.includes(v.order) ? v.order : DEFAULTS.order,
    zoomSmall: typeof v.zoomSmall === 'boolean' ? v.zoomSmall : DEFAULTS.zoomSmall,
    putToLight: typeof v.putToLight === 'boolean' ? v.putToLight : DEFAULTS.putToLight,
    confirmMode: CONFIRM_MODES.includes(v.confirmMode) ? v.confirmMode : DEFAULTS.confirmMode,
  };
}

export function loadSettings() {
  try { return sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
  catch { return { ...DEFAULTS }; }
}

// Returns false if the browser would not save (e.g. private window); the settings still apply until reload.
export function saveSettings(settings) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitize(settings))); return true; }
  catch { return false; }
}
