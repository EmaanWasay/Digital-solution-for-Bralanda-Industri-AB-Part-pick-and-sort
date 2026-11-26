// run-tests.js
// Runs every test module and shows the results on test/index.html.
// Each test file is loaded on its own, so a file that fails to load (e.g. a typo in it)
// shows up as a FAIL with its error message instead of stopping the whole page.

import { check, renderResults } from './harness.js';

const MODULES = [
  ['./geo-parser.test.js', 'testGeoParser'],
  ['./nest-loader.test.js', 'testNestLoader'],
  ['./sheet-view.test.js', 'testSheetView'],
  ['./picking.test.js', 'testPicking'],
  ['./settings.test.js', 'testSettings'],
  ['./log.test.js', 'testLog'],
  ['./plan.test.js', 'testPlan'],
  ['./lookalike.test.js', 'testLookAlike'],
];

let parts = null;
let gallery = null;
for (const [file, fn] of MODULES) {
  try {
    const mod = await import(file);
    const result = await mod[fn]();
    if (mod.renderGallery) { parts = result; gallery = mod.renderGallery; }
  } catch (e) {
    check(`${file} ran without crashing`, false, e.message);
  }
}
if (gallery && parts) gallery(parts);
renderResults();
