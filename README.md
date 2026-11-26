# Operator Picking Support

**A touch-screen mock-up that guides a machine operator to sort laser-cut sheet-metal parts onto the right pallets, one pallet at a time.**

Built in the course *Project in AI* (PAI700, 7.5 hp) at University West (Högskolan Väst), autumn 2026, together with the industry partner **Brålanda Industri AB**.

![Sorting screen: the current part is outlined on the sheet, with its pallet and a Confirm button](docs/screenshots/sorting.png)

---

## The problem

After a TRUMPF laser cuts a steel sheet, an operator has to take every part out of the sheet skeleton and put it on the right pallet for the right customer order. One sheet can hold dozens of parts for several orders, and many parts look almost the same.

Today this is done with a paper part list: read the list, search the sheet, choose the pallet and keep a tally by hand. It is slow, and mix-ups are often found only at final inspection.

## The solution

A screen at the unloading station shows the cut sheet **exactly as the operator sees it**. Every part is drawn in its real position, coloured by the pallet it belongs to, and the app guides the operator through the sheet one pallet at a time while it keeps the count.

There is **no camera**. Shiny sheet metal reflects light, so camera recognition is unreliable. Instead, the app knows where every part is because it reads the laser's own job files.

## How it works

**A. Setup (per job)**
1. **Choose the job.** The app reads the parts, quantities and sheet layout from the job file.
2. **How many pallets?** The app suggests one pallet per order; the operator decides.
3. **Which parts go on which pallet?** The app proposes a plan. Move a whole part, split a quantity, add or remove a pallet. Look-alike parts are shown side by side with the difference circled in red.
4. **Hang the cards** ("Blue 1, Orange 2, …"), then start sorting.

**B. Sorting, one pallet at a time**
- Only the active pallet is highlighted; everything else is grey.
- Pick the part, then tap it on the sheet or press **Confirm pick**. Took several? Press **2 / 3 / 4 / All**.
- **Missing**, **Scrap / damaged**, **Took another part** and **Pallet full → new pallet** cover the real-life exceptions. **Undo** takes back any step.
- When a pallet is complete, the next one starts by itself.

**C. Summary**: for example "3 pallets · 33 pieces · 0 corrections", the time taken, and any missing or scrapped parts to report so they can be cut again.

![Setup: which parts go on which pallet, with look-alike warnings](docs/screenshots/setup.png)

## Features

- **Reads real job data**: TruTops Boost `.LST` job files (sheet, part positions, orders) and TRUMPF `.GEO` part files (outline, holes, marked part number, exact net area). Every piece's centre of mass is checked against the job file.
- **Matches the operator's view**: rotate (0/90/180/270°) and mirror the sheet per station, so the same corner is top-left on the screen and on the machine.
- **Colour-blind-safe pallet colours** (Okabe–Ito), always shown together with a pallet number.
- **Look-alike detection** computed from the part outlines (size, area, holes, overlap, mirror images). The feature that tells two parts apart is marked in red.
- **Auto-zoom** on small parts, with an overview map, plus manual zoom (+ / − / move / whole sheet).
- **Two ways to confirm**: one piece at a time, or a whole pallet at once.
- **Simulated put-to-light**: the active pallet tile lights up, and pressing it confirms the piece.
- **Usability-test log**: every action is recorded with a timestamp and exported as CSV per participant.
- **Built for the shop floor**: designed for a 1920 × 1080 touch screen, with big touch targets for gloved hands, high contrast and readability from about 1.5 m.
- **Progress survives a page reload.** English and Swedish interface (the Swedish is a draft).

![Summary screen after a completed sheet](docs/screenshots/summary.png)

## Getting started

You need a web browser (Edge, Chrome or Firefox) and Python 3, which is used only for its built-in local web server. Nothing else needs to be installed.

```bash
git clone https://github.com/<your-username>/operator-picking.git
cd operator-picking
python tools/serve.py
```

Then open:

| Page | Address |
| --- | --- |
| The app | http://localhost:8000/ |
| The example job directly | http://localhost:8000/?job=data/jobs/example-sheet.json |
| The automated tests | http://localhost:8000/test/ |

A local server is needed because browsers do not let a page opened straight from disk (`file://`) load the other files it needs.

## Running a usability test session

1. Press **📋 Test** and enter the participant ID, the condition (for example "with auto-zoom") and an optional note.
2. Press **Start new session**. The job setup starts again and a new log begins.
3. The participant sorts the sheet. Every action is logged with a time.
4. Press **📋 Test → Export log (CSV)**. The file is saved to the Downloads folder, named after the participant.

## Tests

`test/index.html` runs **174 automated checks** in the browser: the `.GEO` parser against the real parts, the job loader (including the real job J14), tapping on the sheet, the pallet plan, the look-alike check, the picking rules, the station settings and the test log.

## Project structure

```
operator-picking/
├── index.html, styles.css   The app page (built for a 1920×1080 screen)
├── src/
│   ├── ui.js                Builds the screens and connects everything
│   ├── setup-view.js        Setup: job, number of pallets, pallet plan, hang the cards
│   ├── sheet-view.js        Draws the sheet, handles taps, zoom and overview map
│   ├── picking.js           Picking rules (no screen code): next part, confirm, undo, exceptions
│   ├── plan.js              Pallet plan and the fixed colour order
│   ├── lookalike.js         Finds look-alike parts from their outlines
│   ├── nest-loader.js       Reads TruTops .LST jobs and the example JSON job
│   ├── geo-parser.js        Reads TRUMPF .GEO part files
│   ├── log.js               Usability-test log with CSV export
│   ├── settings.js          Per-station settings, saved in the browser
│   ├── matrix.js            Small helpers to move, rotate and mirror shapes
│   └── i18n.js              English and Swedish screen text
├── data/
│   ├── jobs/                Job list, example job and the real job J14
│   └── parts/               Part files (.GEO); examples/ holds invented parts
├── test/                    Browser-based automated tests
├── tools/
│   ├── serve.py             Local web server that disables caching
│   └── make_examples.py     Generates the invented example parts and job
└── reference/geo-viewer.html  Earlier 3D part viewer the parser came from
```

## Data

<!-- TODO before publishing: confirm that Brålanda Industri AB agrees to sharing J14.LST and the three real .GEO files. If they do not, remove those files and this sentence, and note that the app and the tests need them. -->

| Data | Source |
| --- | --- |
| `data/jobs/J14.LST`, `data/parts/1045572.GEO`, `1045574.GEO`, `1045575.GEO` | **Real** data from Brålanda Industri AB, included with the company's permission. |
| `data/parts/examples/EX-*.GEO`, `data/jobs/example-sheet.json` | **Invented** example parts and job (the example job also uses the real shapes of 1045572 and 1045574). The app shows an "Example data" banner for it. |

The job format is kept in a single module (`src/nest-loader.js`), so another export format can be added without touching the rest of the app.

## Status

This is a university mock-up for testing the workflow with users. It is not production software.

## Team

| Name | Role |
| --- | --- |
| Tijani-Ahmed Oboirien | Technical lead (systems and data) |
| Hussein Lekis | Research and documentation lead |
| Ch Emaan Wasay | Design and testing lead (UI/UX, test planning) |

Thanks to **Brålanda Industri AB** for the real production problem and the job files.
