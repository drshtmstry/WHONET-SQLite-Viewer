<p align="center">
  <img src="public/logo.png" alt="WHONET SQLite Viewer Logo" width="128" />
</p>

# WHONET SQLite Viewer

### Inspect, Deduplicate &amp; Generate Cumulative Antibiograms

<p>A fast, local-first open-source application to inspect, deduplicate, and generate <strong>CLSI M39 Cumulative Antibiograms</strong> from WHONET SQLite databases — featuring <strong>Location-Wise Stratification (ICU / Inpatient / Outpatient)</strong>, <strong>Multi-Parameter Cohort Filtering</strong> (Specimens, Wards, Demographics, Phenotypes), and <strong>Longitudinal AMR Surveillance Trends</strong>.</p>
<p><a href="https://whonet-sqlite-viewer.vercel.app/"><strong>whonet-sqlite-viewer.vercel.app</strong></a> · <a href="docs/quick-start-guide.html"><strong>Quick Start Guide (Printable SOP)</strong></a></p>

---

> [!IMPORTANT]
> All data is processed **Locally** — nothing is uploaded to any cloud server.
> Verify all generated figures before submitting to any surveillance body.

## Features

- **Customizable CLSI M39 Cumulative Antibiogram Engine** — Full Clinical and Laboratory Standards Institute (CLSI M39-A4) compliance with interactive configuration:
  - **Interactive Options & Deduplication Parameters**: Comprehensive settings modal to configure isolate deduplication strategies (patient first-isolate per species, first isolate with AST, configurable episode-based window e.g. 30 days, most resistant/susceptible isolate, or all isolates).
  - **Statistical Cutoff (< 30 isolates)**: Species with fewer than 30 isolates are excluded from the antibiogram by default — per CLSI M39, only species with **≥ 30 isolates** are statistically significant for reporting — with customizable threshold cutoffs and hide/show toggles.
  - **Location & Specimen Filters**: Real-time filtering by clinical location (All Locations, ICU, Inpatient Non-ICU, Outpatient) and specimen cohorts (All Specimens, Urine only, Blood only, etc.).
  - **Drug Class Grouping & Alphabetical Sorting**: Instant switching between hierarchical grouping by drug classes (Penicillins, Cephalosporins, Carbapenems, Fluoroquinolones, Aminoglycosides, Glycopeptides, Polymyxins, etc. per CLSI Appendix E2) and alphabetical listing (CLSI Appendix E1).
  - **% Susceptible (%S) vs % Resistant (%R) Views**: Toggle between susceptibility rates for empiric therapy guidance and resistance rates for infection control.
  - **Urinary Tract Specific Restriction (CLSI M39 §5.3)**: Urinary tract agents (Nitrofurantoin, Norfloxacin, etc.) are strictly calculated from urine specimens only.
  - **Intrinsic Resistance Annotations**: Automatically displays intrinsic resistance markers (e.g., Ampicillin in _Klebsiella_, Vancomycin in Gram-negatives) based on CLSI M100 / EUCAST / WHONET rules.
  - **Export & Clipboard Integration**: One-click **Copy Data** (formatted TSV + HTML) with automatic hyperlink stripping for clean, instant pasting into Excel, Word, or Google Sheets.
  - **Streamlined Presentation**: Clean status banner with isolate and qualified species counters (`Isolates: X analyzed / Y raw`, `Species: A/B qualified`), and immediate inline access to Antibiogram Options.
- **Organism Susceptibility Spectrum Visualizer** — Interactive modal chart visualizer for any organism:
  - **Horizontal Bar & Vertical Column Layouts**: Instant switching between horizontal bar and vertical column presentations.
  - **Custom Metric Filters**: View full spectrum (%S, %I, %R), **%S Only**, or **%R Only** with auto-adjusting legends and intrinsic resistance flags.
  - **Antibiogram-Matched Color Thresholds**: In `%S Only` and `%R Only` modes, each antibiotic bar is individually color-coded matching the Antibiogram table (≥80% green, 50-79% yellow, <50% red, intrinsic dark red) with an adaptive legend.
  - **Streamlined 2-Row Modal Controls**: Top row arranges Metric, Orientation, and Sort dropdowns; bottom row positions the "Hide untested" toggle alongside action buttons on the same line.
  - **Native Excel Chart Integration**: One-click **Copy Data** places formatted tabular series into the clipboard; paste into Excel (`Ctrl + V`) and hit `Alt + F1` for an instant 100% native, fully editable Excel chart.
  - **Direct Image Clipboard Copy**: Copy high-resolution chart PNG directly to the OS clipboard (paste into Word/PowerPoint with `Ctrl + V`), or download as PNG.
- **Location-Wise Care Stratification (CLSI M39-A4 §6.4)** — Cross-setting antimicrobial susceptibility analysis:
  - **ICU vs Inpatient Non-ICU vs Outpatient**: Automatic patient classification based on `WARD` and `WARD_TYPE` to expose healthcare-associated vs. community resistance patterns.
  - **4 Executive KPI Stat Cards**: ICU isolate count, Inpatient count, Outpatient count, and Maximum Setting Disparity ($\Delta$).
  - **Grouped Multi-Series Bar Chart**: Visual comparison across ICU (Indigo), Inpatient (Emerald), and Outpatient (Amber) settings.
  - **Comparative Stratification Matrix Table**: Setting-specific isolate sample sizes ($N$), rates, and color-coded $\Delta$ disparity badges with sample size notices ($N < 30$).
  - **Chart Clipboard & Data Export**: One-click **Copy Data (for Excel)** for native editable charts, direct **Copy Image** to clipboard for slides and documents, and **Download PNG**.
- **Multi-Parameter Clinical & Epidemiological Analysis**:
  - **Specimen-Specific Cohorts**: Stratify isolates by specimen source (e.g., Urine, Blood, Respiratory, Pus/Wound), automatically enforcing CLSI rules (e.g. urine-only calculation for Nitrofurantoin/Norfloxacin).
  - **Temporal & Longitudinal Windows**: Filter across rolling periods (Last 3, 6, 12 months, or custom date ranges) and monitor month-by-month trajectory lines for high-concern resistance markers.
  - **Patient Demographics & Ward Drill-Down**: Distribution and cross-tabulation across age groups, gender cohorts, individual clinical wards, and hospital services.
  - **AMR Phenotype & Biomarker Tracking**: Real-time filtering and visualization of critical resistance profiles including MRSA, CRE, ESBL, CRAB, CRPA, and VRE.
- **Longitudinal AMR Trend Surveillance (CLSI Appendix F)** — Monthly and quarterly surveillance trajectories:
  - Tracks priority epidemiological phenotypes: MRSA, CRE, ESBL, CRAB, CRPA, VRE, and Fluoroquinolone-resistant Gram-negatives, plus custom bug-drug combinations.
  - Dual-axis trend lines with isolate volume bars and WHO priority pathogen classification benchmarks.
  - **Direct Chart Copy & PNG Export**: Instant **Copy Image** to OS clipboard and **Download PNG** for reports.
- **Resource Explorer (AMRIE Reference Library)** — Recreated from the open-source AMRIE reference system:
  - **Breakpoints**: Inspect over 51,000 published clinical breakpoints across CLSI, EUCAST, and SFM guidelines spanning 20+ revision years (2026 to 1998).
  - **Expert Interpretation Rules**: Clinical expert rules for ESBL confirmation, AmpC phenotypes, Methicillin resistance (MRS/MRSA), Macrolide-Lincosamide inducible resistance (ICR / MLS-DTest), and BLNAR *H. influenzae*.
  - **Intrinsic Resistance Phenotypes**: Over 1,020 intrinsic resistance profiles for CLSI and EUCAST.
  - **Lab Config Filter ("Available in Lab Config")**: Filter rules and breakpoints directly by antibiotics configured in an active WHONET lab configuration file (`.cfg`) or detected in the current SQLite database AST columns.
  - **Real-Time Multi-Parameter Filtering**: Instant search across organism codes and scientific names, generic antibiotic names and 3-letter codes; filter by Guideline (CLSI, EUCAST, SFM), Test Method (Disk, MIC), Type (Human, Animal, ECOFF), and Revision Year.
  - **Standardized $R$ / $S$ Display Formatting**: Method-aware boundary operators ($\le$ for Disk mm, $\ge$ for MIC mg/L for $R$; $\ge$ for Disk, $\le$ for MIC for $S$) with clinical color highlights.
  - **Data Exports**: One-click **Copy Table** (plain TSV) for spreadsheet pasting and **Export CSV** download.
- **Specimen & Organism Dictionary Translation** — Resolves cryptic WHONET 2-to-4 letter specimen codes (e.g. `ur`, `bl`, `sp`, `csf`) into standard clinical descriptions across 180+ specimen mappings, and provides full scientific binomial names from WHONET organism taxonomies.
- **Deduplication** — Identify and resolve duplicate isolates clustered by `SPEC_NUM` (Specimen #) or `PATIENT_ID` with batch selection and deletion.
- **Natural Column Sorting** — Interactive click-to-sort headers with intelligent alphanumeric ordering for specimen numbers (e.g. `CSR-1`, `CSR-2`, `CSR-10`, `CSR-151`, `-1/-2`, `-A/-B` suffixes) across Isolates, Duplicates, Antibiograms, and SQL Workspace.
- **Customizable Clinical Tables** — Patient Full Name display, combined `Age/Sex` formatting (`19/f`), locale-aware dates, compact action icons, and user-configurable resistance phenotype columns (ESBL, Carbapenem, MRSA) with browser persistence.
- **Monthly AMR Surveillance Report (SAPCAR-G)** — Standard Gujarat State Action Plan for Containment of Antimicrobial Resistance (SAPCAR-G) Culture & Sensitivity (C&S) reporting data (OPD / IPD / ICU × specimen types) with **Copy Data** (rich HTML + TSV with stripped hyperlinks for clean pasting) and CSV export.
- **Interactive Visual Analytics** — Real-time Chart.js distribution charts (Organisms, Specimen Types, Wards, Age Groups, Gender, AMR Phenotypes) with dynamic date range filtering and single/dual view toggles.
- **Collapsible Sidebar & Unified Navigation** — Space-saving collapsible sidebar with toggle button, persistent state saved to `localStorage`, accessible floating tooltips when collapsed, smooth CSS transition, mobile backdrop overlay, and persistent active database file pill with quick Refresh and Close database controls in the top header.
- **In-Place Record Corrections** — Clean, inline field editing and full-record correction modals with immediate database sync.
- **Bulk Data Cleansing** — One-click uppercase specimen normalization and whitespace sanitation.
- **Intelligent SQL Console** — Built-in query editor with schema-aware autocomplete, keyboard shortcuts, and instant result table sorting.
- **Dataset-Aware Surveillance Periods & Date Quality Checks** — Antibiogram periods are suggested from populated collection dates (annual, half-year, and quarter). Missing, malformed, impossible, future, pre-1990, and stray-year dates can be inspected without modifying records; users can scope results by year.
- **Safer Database Switching and Queries** — Database handles are cleaned up when switching files, uploaded SQLite files are read as binary, writable fields are schema-validated, and SQL query classification is shared by the Node and browser engines.
- **Dual Runtime Architecture** — Runs either completely client-side in the browser via the In-Browser Engine (`sql.js`), or locally via Node.js native `DatabaseSync` (`node:sqlite`).

---

## Usage

### Web / PWA App (In-Browser Engine (Client-side))

Open **[whonet-sqlite-viewer.vercel.app](https://whonet-sqlite-viewer.vercel.app/)** in Chrome or Edge (or click the browser address bar icon to install as a desktop/mobile app):

- **Direct Folder Access**: Connect your local data folder once (`C:\WHONET`) → the browser remembers the link and saves changes straight to disk.
- **Preloaded Sample Data**: Test immediately with bundled sample databases (`WHO-TST-2020-01.sqlite`, etc.).
- **100% Private On-Device Processing**: The database engine runs directly inside your browser; zero patient data is uploaded to any cloud server.

### Local SQLite Server (Node.js) Mode

1. Install [Node.js LTS](https://nodejs.org/) (v22+ recommended)
2. Run `start.bat` or use the command line:
   ```bash
   npm start              # run local Node server on http://localhost:7890 (with auto-restart)
   ```
3. Browser automatically opens at `http://localhost:7890`.
4. Reads `.sqlite` files directly from `C:\WHONET` (and `Data/` subfolder). Mutations save straight to disk with on-demand connection locking.

### Web / PWA Mode (Vercel)

For client-side Vite testing and building:

```bash
npm run web:dev        # launch in-browser WASM dev server
npm run web:build      # compile production bundle for Vercel (/dist)
npm run web:preview    # preview production build locally
```

### Running Automated Tests

Run the built-in Node test suite (`node:test`) covering SQL builders, query parity between Node SQLite and sql.js WASM, CLSI M39 antibiogram calculations, date quality checks, server security controls, formatted clipboard copying, lab configuration filtering, and responsive sidebar behavior:

```bash
npm test               # execute unit, parity, and security test suites (21 tests)
```

---

## Project Structure & Modular Schema

The codebase is organized into a dual-runtime architecture supporting both local desktop execution and cloud-deployed PWA builds:

```
├── docs/
│   ├── modular-schema.md   # Architectural specification & schema guide
│   └── antibiogram_implementation_plan.md # CLSI M39 antibiogram design & requirements
├── public/                 # Static assets, PWA files & reference data (served as web root)
│   ├── resources/          # Compiled AMRIE breakpoint, expert rule & intrinsic JSON
│   ├── sample-data/        # Bundled WHO sample SQLite databases
│   ├── manifest.json       # Web App Manifest for PWA installation
│   ├── sw.js               # Zero-cache Service Worker for instant updates
│   ├── favicon.ico / .png  # Official WHONET icons & touch assets
│   └── vendor/             # sql.js WebAssembly engine & binaries
├── scripts/
│   └── build-resources.js  # AMRIE resource compiler (Breakpoints, Expert & Intrinsic rules)
├── src/                    # Application source code
│   ├── index.html          # Application UI layout & modals
│   ├── styles.css          # Design system, themes & responsive layouts
│   └── js/                 # Modular ES Module architecture
│       ├── main.js         # ES Module entry point & global event bridge
│       ├── state/
│       │   └── store.js    # Reactive application state & observers
│       ├── api/
│       │   ├── client.js   # Unified hybrid API dispatcher (Node fetch vs. WASM emulator)
│       │   └── wasm-emulator.js # Client-side route emulator for browser WASM execution
│       ├── db/
│       │   ├── wasm.js     # sql.js loader, schema normalization & export
│       │   ├── filesystem.js # File System Access API, IndexedDB folder persistence
│       │   └── query-core.js # Pure-ESM shared SQL builders & parameter validation
│       ├── ui/
│       │   ├── table.js    # Accessible sortable table headers & pagination controls
│       │   ├── toast.js    # Toast notifications with semantic alert icons
│       │   └── modal.js    # Detail view, edit forms, chart spectrum & confirm dialogs
│       ├── utils/
│       │   ├── antibiogram-engine.js  # CLSI M39 deduplication, lab config & %S/%R matrix calculation
│       │   ├── antibiogram-rules.json # CLSI Appendix E antibiotic class groupings
│       │   ├── date-profile.js        # Dataset date profiling & suggested surveillance periods
│       │   ├── analytics.js           # Safe client-side telemetry wrapper (@vercel/analytics)
│       │   ├── specimens.js           # 180+ specimen code to clinical name mappings
│       │   ├── organisms.js           # Taxonomical badge rendering & scientific names
│       │   ├── natural-sort.js        # Alphanumeric specimen # sorting algorithm (NATURAL_KEY)
│       │   └── formatters.js          # Locale dates, Age/Sex merged formatting, HTML/TSV clipboard helper
│       └── pages/
│           ├── dashboard.js   # Summary KPIs & Chart.js visual analytics
│           ├── isolates.js    # All Isolates table & column configurations
│           ├── antibiogram.js # CLSI M39 cumulative antibiogram view & exports
│           ├── duplicates.js  # Isolate clustering & batch deduplication
│           ├── monthly-amr.js # Gujarat SAPCAR-G monthly surveillance matrix
│           ├── resource-explorer.js # AMRIE Breakpoint, Expert & Intrinsic rule explorer
│           ├── sql-workspace.js # Interactive SQL query runner with autocomplete
│           └── fixes.js       # Bulk specimen normalization & whitespace trim
├── tests/                  # Automated test suite (node:test)
│   ├── antibiogram-engine.test.js        # CLSI M39 calculation & deduplication tests
│   ├── copy-formatted.test.js            # Clipboard HTML/TSV dual payload & link stripping
│   ├── date-profile.test.js              # Surveillance period suggestion & date quality checks
│   ├── query-core.test.js                # Query builders, comment stripping & input sanitization
│   ├── resource-explorer-lab-config.test.js # Lab config parsing & schema AST column fallback
│   ├── server-security.test.js           # Path traversal, CORS, binary upload & custom-sql limits
│   ├── sidebar.test.js                   # Collapsible sidebar toggle, ARIA & persistence
│   └── wasm-parity.test.js               # Node.js vs sql.js query result parity
├── server.js               # Local Node.js server (native node:sqlite & auto-sync)
├── start.bat               # Windows 1-click launcher for lab machines
├── vite.config.js          # Vite configuration for production builds (/dist)
├── vercel.json             # Vercel deployment routing & static build config
└── package.json            # Project dependencies & operational scripts
```

For complete technical specifications, module contracts, and database table diagrams, refer to **[docs/modular-schema.md](docs/modular-schema.md)**.

---

## Disclaimer & Acknowledgments

**WHONET** is the intellectual property of the WHO Collaborating Centre for Surveillance of Antimicrobial Resistance (Brigham and Women's Hospital). [whonet.org](https://whonet.org)

**AMRIE (Antimicrobial Resistance Test Interpretation Engine)**:
The antimicrobial susceptibility test (AST) interpretation engine, clinical breakpoint resolution hierarchy (`getApplicableBreakpoint`), intrinsic resistance rules, and guideline resource files (`Breakpoints.txt`, `ExpectedResistancePhenotypes.txt`) utilized in this application are adapted from and based on the open-source **[WHONET-Development/AMRIE](https://github.com/WHONET-Development/AMRIE)** engine developed by the WHONET development team (licensed under the LGPL / WHO open-source terms).

This project is an independent community open-source utility by [Dr. Darshit Mistry](https://drshtmstry.github.io/) and is not officially affiliated with, endorsed by, or sponsored by the WHO Collaborating Centre for Surveillance of Antimicrobial Resistance.
