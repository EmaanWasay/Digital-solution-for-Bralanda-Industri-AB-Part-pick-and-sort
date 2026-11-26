# Operator Picking Support (mock-up)

University West, "Project in AI", with Brålanda Industri AB. See CLAUDE.md for the full brief.

## What you need
- A web browser (Edge, Chrome or Firefox).
- Python 3, used only for its built-in local web server. Nothing else needs installing.

## How to run
1. Open a terminal (PowerShell) in this folder.
2. Start the local server:
   ```
   python tools/serve.py
   ```
   Leave this window open. Stop the server with Ctrl+C.
   (`python -m http.server 8000` also works, but then the browser may keep showing an old version after changes; press Ctrl+F5 to force a fresh load.)
3. Open in the browser:
   - The app: http://localhost:8000/
   - The tests: http://localhost:8000/test/

A local server is needed because browsers do not let a page opened straight from disk (file://) load the other files it needs.

The app starts with a list of jobs (from `data/jobs/index.json`). To open one job directly:
http://localhost:8000/?job=data/jobs/J14.LST

## The workflow (for every job)
**A. Setup**
1. **Choose the job.** The app reads the parts, quantities and sheet map from the job file (the real TruTops `.LST` file, or the example JSON).
2. **How many pallets?** The app suggests one per order. Use − / +.
3. **Which parts on which pallet?** The app proposes an assignment. Tap a pallet number to move a whole part there; **Split** moves one piece at a time between pallets; **+ Pallet** / **×** add or remove a pallet. If look-alike parts end up on different pallets, the app warns and shows both outlines side by side with the differences circled in red.
4. **Hang the cards.** "Hang Blue 1, Orange 2, …", then **Ready**.

**B. Sorting, one pallet at a time**
- Only the pallet being sorted is highlighted on the sheet; everything else is grey. Look-alike pieces carry a small red marker on the feature that tells them apart.
- Pick a piece and tap it on the sheet (or press Confirm). Took several? Press **2 / 3 / 4 / All**.
- When a pallet is complete, the next one starts by itself. If a pallet is full early, press **Pallet full → new pallet**: the next colour and number is assigned and the remaining pieces move to it.
- Always on screen: the count per pallet broken down by part, the sheet's progress in the header, and **Undo** (it also takes back "picked N" and "pallet full").

**C. Summary:** "3 pallets · 33 pieces · 0 corrections", then **Next job**.

Progress (setup and sorting) survives a page reload. **☰ Jobs** goes back to the job list.

## Running a usability test session
1. Press **📋 Test**. Enter the participant ID, the condition (e.g. "with auto-zoom") and an optional note.
2. Press **Start new session**. The job's setup starts again (from "How many pallets?") and a new log starts.
3. The participant picks the sheet. Every action is recorded with a time (part shown, confirm, missing, scrap, undo, taps…).
4. Press **📋 Test** → **Export log (CSV)**. The file lands in your Downloads folder, named after the participant.
5. Repeat from step 1 for the next participant.

The log and the picking progress survive a page reload. Useful CSV columns: `ms_since_shown` (time from when the suggested part was shown to the action, i.e. time per pick), `out_of_order`, `via` (button, tap, or batch for "picked N"), and the `undo`/`reopen` rows (corrections, for the error rate). Setup is logged too (`job_selected`, `pallet_count`, `plan_move`, `plan_split`, `plan_add_pallet`, `plan_remove_pallet`, `cards_ready`), as are `pallet` (a new pallet is being sorted) and `pallet_full`. If Excel shows everything in one column, open the file via Data → From Text/CSV and choose comma as the separator.

## Files
| File | What it does |
| --- | --- |
| `index.html`, `styles.css` | The app page and its look (built for a 1920×1080 shop-floor screen). |
| `src/ui.js` | Builds the screen and connects the pieces: the job list, setup, sorting and the summary; keeps the panel, the sheet and the pallet tiles up to date; saves progress. |
| `src/setup-view.js` | The setup screens: choose the job, number of pallets, which parts on which pallet (with the look-alike comparison), hang the cards. |
| `src/plan.js` | The pallet plan, no screen code: the fixed colour order (Blue 1, Orange 2, …), the proposal, move / split / add / remove, and which physical piece goes on which pallet. |
| `src/lookalike.js` | Finds look-alike parts from their .GEO outlines (size, area, holes, overlap), where they differ, and whether they are mirror images. No screen code. |
| `src/picking.js` | The picking rules, no screen code: one pallet at a time, which piece is next, confirm, "picked N", "pallet full", missing, scrap, picked out of order, undo, undo of one specific piece (reopen), count per pallet and per part, save/restore. |
| `src/sheet-view.js` | Draws the sheet from above: every part in place, coloured by pallet (other pallets grey), labelled; rings the current part, marks look-alike features, shows each part's status (picked, missing, scrap), handles taps, zooms in on small parts (with an overview map). Also draws the close-up of the current part and the part pictures of the setup screens. |
| `src/log.js` | The test log for the usability study: every action with a timestamp, exported as CSV. Survives page reloads. |
| `src/nest-loader.js` | The only file that knows the job formats: reads the real TruTops `.LST` file (sheet, part positions, orders) and the example JSON. A part whose .GEO file is missing is shown as its box. Also reads the job list. |
| `src/geo-parser.js` | Reads a TRUMPF .GEO part file: outline, holes, marked part number, exact net area. |
| `src/settings.js` | Station settings (turn/mirror the view, pick order, zoom on small parts), saved in this browser so each station screen keeps its own. |
| `src/matrix.js` | Small maths helpers to move, rotate and mirror shapes. |
| `src/i18n.js` | All screen text in English and Swedish, and the language switch. The Swedish is a draft to be checked. |
| `test/index.html` | Test page: checks the parser, the example data, the job loader (incl. J14.LST), the pallet plan, the look-alike check, the picking rules, the station settings and the test log, and draws every part. (It never touches a real study log.) |
| `data/parts/*.GEO` | Real part files from Brålanda. |
| `data/parts/examples/EX-*.GEO` | **Invented** example parts (not Brålanda data), in the same format. |
| `data/jobs/J14.LST` | **Real** job J14 from Brålanda (TruTops Boost): sheet, positions and orders. Real company data: do not share it outside the project. |
| `data/jobs/example-sheet.json` | **Invented** example job: where each part sits on a 3000×1500 sheet and which order it belongs to. |
| `data/jobs/index.json` | The list of jobs shown at the start. Add a line here to make another job choosable. |
| `tools/make_examples.py` | Creates the example parts and the example job. Run `python tools/make_examples.py` after changing it. |
| `tools/serve.py` | The local web server. Like `python -m http.server`, but tells the browser not to keep old copies of the files. |
| `docs/report-brief.md` | Project summary for writing the report (decisions, findings, open questions). |
| `reference/geo-viewer.html` | The earlier 3D part viewer that the parser code comes from. |
