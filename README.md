# Regional Small Hydropower Generation Forecasting & Optimal Dispatch System v1.2 (Dispatch Side)

**English** | [中文](README.zh-CN.md)

A complete, runnable system built to the development plan in *5.4 Software Development Process / 5.4.2 Overall Software Framework* and 16 reference UI screenshots.

- **Frontend**: React 18 + Vite + ECharts 5 (with echarts-gl for 3D surfaces)
- **Backend**: Node.js 24 + Express + built-in `node:sqlite` (no native compilation)
- **Algorithms**: pure JavaScript (multi-model inflow forecasting + particle-swarm multi-objective dispatch); user-uploaded **ONNX models** run locally on CPU through Microsoft's official onnxruntime-node

![Login](docs/01-使用手册/验收截图/01_login.png)
![Dispatch](docs/01-使用手册/验收截图/07_dispatch.png)

## Features

| Module | Capability |
| --- | --- |
| Auth & model management | Register/login, scrypt password hashing, HMAC tokens; **loaded model files actually drive predictions**: XGBoost official JSON, the built-in JSON descriptor, and **ONNX models (RNN / LSTM / GRU / Transformer)** — pick `.onnx` + its `.onnx.json` together, and the app reads the selected station's history, window, variable order and normalization from the config and restores m³/s |
| Station management | **Add / edit / delete stations** with upstream-downstream links and travel time; three parameter curves are generated on save |
| Hydrological data | Manual entry and Excel/CSV batch import, duplicate and invalid-value checks, SQLite storage |
| Inflow forecasting | Four built-in models (XGBoost / LSTM / ARIMA / Holt-Winters) plus user-loaded model files (including real ONNX networks), 31-day comparison chart, MAE/RMSE/MAPE |
| Optimal dispatch | Particle swarm produces a 96-point output plan; maximize energy while balancing water volume, subject to dead level, normal pool level and ecological flow; **cascades inflow from upstream using the configured travel time** |
| Visualization | Stage-storage (Z-V), turbine characteristic (N-H-Q 3D surface), tailwater rating (Z-Q) |
| History | Last 7 days of 96-point output, daily energy and unit energy, daily statistics bar chart |
| Data upload | File parsing, pre-upload duplicate detection, model file loading (XGBoost/own JSON and **ONNX + companion config**; incompatible graphs, missing variables and insufficient history get explicit reasons) |

### Requirements

- Node.js **22 or newer** (24.x recommended; the backend uses the built-in `node:sqlite`)
- Windows 10 / 11 if you want to build the .exe; the web app itself runs on any OS
- No database server, no Python, no native build tools required (the ONNX Runtime native library ships with the app; end users never install Python)

## Quick start

Double-click **`启动系统.cmd`** in the project root (first run installs dependencies and builds the frontend), or from a terminal:

```bash
npm install          # first run only
npm run build        # build the frontend
npm run start        # serves on http://127.0.0.1:3001
```

Development mode (hot reload for both sides):

```bash
npm run dev          # vite on 5173 + api on 3001
```

> The repo ships `data/seed/app.db` with demo data only (admin account, 2 stations, 31 days of inflow, 7 days of 96-point output). It is imported automatically on first start, so a fresh clone already has something to look at.

Default account: **admin / admin123**. Or click "No account? Register here" on the login page; a new account automatically gets its own model list.

## Packaging as a Windows desktop app

The plan requires installing a single .exe, so the project ships as a standard Windows desktop application.

| Artifact | Location | Notes |
| --- | --- | --- |
| Installer | release/交付包-V1.2/…-安装包.exe | NSIS wizard, selectable directory, desktop and start-menu shortcuts |
| Portable | release/交付包-V1.2/…-绿色版.exe | Double-click to run, no registry writes |
| Manual | release/交付包-V1.2/安装与使用说明.txt | Version differences, data location, uninstall, FAQ |

Rebuild:

```bash
npm run build          # build the frontend first
npm run pack:win       # bundle the backend + produce installer and portable exe
```

How packaging works:

- Electron 45 shell (bundled Node 24, so `node:sqlite` works and the backend needs no database change)
- The server is bundled by esbuild into a single `build/server.bundle.cjs`, so no node_modules inside the installer
- ONNX Runtime (onnxruntime-node 1.31.1) ships its native .dll/.node via the electron-builder `extraResources` entry under `resources/onnxruntime-node` — win32-x64 CPU files only, about 31 MB, outside asar; the backend is pointed at it by `WPD_ORT_DIR`
- The frontend build in `web/dist` is packed into the asar; the backend is pointed at it via `WPD_WEB_DIST`
- The database lives in `AppData/Roaming/WPD/data/app.db`; uploaded ONNX binaries live in `data/models/<sha256>.onnx`, avoiding write-permission issues under Program Files

## Automated tests

Four layers, everything runs locally with no external services:

| Layer | Command | Scope |
| --- | --- | --- |
| Unit | npm run test:unit | auth hashing/tokens, db curves and dates, four forecasting models, optimizer lookup and dispatch; **ONNX contract validation, import preflight, all three normalizers, point-by-point comparison against the Python reference, data-related error messages** |
| Integration | npm run test:integration | boots the whole Express app on a random port and exercises every route group over real HTTP; **ONNX import / model dropdown / forecast / persistence / errors / deletion** |
| Frontend | npm run test:web | api wrapper, 4 shared components, 8 pages; **ONNX multi-file import and missing-config hint** |
| Page acceptance (dev build) | npm run test:e2e | Playwright drives a real Electron window: import **RNN/LSTM/GRU/Transformer** + 2-variable window-8 + replacement model on the page → pick in the dropdown → click Re-forecast → assert chart/table/metrics match the Python reference point by point, other station, 3 runtime errors + 4 import errors |
| Page acceptance (packaged) | npm run test:e2e:packaged | after npm run pack:dir; drives the packaged win-unpacked exe to rerun four architectures + 2-variable, imports LSTM B on the page to hot-swap, and asserts exe/asar hashes and mtimes unchanged |
| Full + report | npm run test:all | unit → integration → frontend → report |

- **242** test cases in total (unit 94 / integration 58 / frontend 90) + **9** page acceptance tests (5 dev + 4 packaged), all passing. Temporary data goes to `tests/tmp/`, cleared before each run and deleted afterwards.
- Reports: [docs/05-测试报告/测试报告.md](docs/05-测试报告/测试报告.md) and [ONNX page acceptance report (zh)](docs/05-测试报告/ONNX页面验收报告.md).
- ONNX fixtures (4 architectures, replacement model, 2-variable window-8, incompatible samples, raw CSV, Python expected values) are in [samples/onnx/](samples/onnx/); generator scripts/onnx-train-fixtures.py, Python reference scripts/onnx-reference.py (development acceptance only; Python + torch/onnxruntime, the app does not need Python).

## Project layout

See the full path map in [docs/项目结构说明.md](docs/项目结构说明.md).

```
water-power-dispatch/
├─ server/src/        backend: entry, data layer, auth, routes, algorithms
├─ web/src/           frontend: eight pages + shared components
├─ electron/          desktop shell (Electron main process)
├─ tests/             unit / integration / frontend tests + e2e/ (Playwright page acceptance)
├─ scripts/           dev, test-all, mktoken, model-runner (run a model standalone)
├─ config/            packaging and test configuration
├─ assets/            icon and university emblem
├─ docs/              manuals, dev docs, student guide, copyright filing, test report
├─ samples/           sample Excel files + models/ sample model files + onnx/ four-architecture ONNX fixtures
├─ data/              runtime database (created on first start)
└─ release/           deliverables (installer, portable exe, source zips)
```

## Learning the codebase

| Document | Content |
| --- | --- |
| [docs/03-学生必读/00-从这里开始.md](docs/03-学生必读/00-从这里开始.md) | What the software does, how to run it, which file to read first |
| [01-系统架构与目录导览.md](docs/03-学生必读/01-系统架构与目录导览.md) | Three-layer architecture, role of each file, common pitfalls |
| [02-后端代码导读.md](docs/03-学生必读/02-后端代码导读.md) | Backend explained as "what happens to one request" |
| [03-前端代码导读.md](docs/03-学生必读/03-前端代码导读.md) | Four React basics + how the seven pages are organized |
| [04-核心算法讲解.md](docs/03-学生必读/04-核心算法讲解.md) | Formulas and derivations for forecasting and particle swarm |
| [05-一次点击到底发生了什么.md](docs/03-学生必读/05-一次点击到底发生了什么.md) | Two full traces: dispatch run, and upload with duplicates |
| [06-常见问题与调试手册.md](docs/03-学生必读/06-常见问题与调试手册.md) | Symptom-based troubleshooting, reset, adding endpoints |
| [07-模型文件与新增电站.md](docs/03-学生必读/07-模型文件与新增电站.md) | Loading model files, verifying results, adding stations and cascade routing |

Source comments: each file starts with what it does, which layer it belongs to and who calls it; key functions document parameters, return values and rationale; algorithm steps are commented section by section (about 26% comment density).

## UI mapping to the design document

| Reference figure | Page | Route |
| --- | --- | --- |
| Fig 5-12 login | Login / register | `#/login` |
| Fig 5-13 data upload | Upload | `#/upload` |
| Fig 5-15 duplicate warning | Upload (dialog) | `#/upload` |
| Fig 5-16 model selection | Upload (model picker) | `#/upload` |
| Fig 5-17 forecast chart | Forecast service | `#/forecast` |
| Fig 5-18 solver log | Dispatch (console) | `#/dispatch` |
| Fig 5-19 output plan | Dispatch (load curve) | `#/dispatch` |
| Fig 5-21 station info | Home | `#/` |
| Fig 5-22 Z-V curve | Curves (Z-V) | `#/curves` |
| Fig 5-23 N-H-Q curve | Curves (3D) | `#/curves?tab=nhq` |
| Fig 5-24 Z-Q curve | Curves (Z-Q) | `#/curves?tab=zq` |
| Fig 5-25 forecast module | Forecast service | `#/forecast` |
| Fig 5-26 history module | History | `#/history` |
| — (added beyond the design doc) | Station management | `#/stations` |

Colours were sampled from the reference screenshots: background `#1b4b65`, top bar `#102e3e`, buttons `#4472c4`.

## API reference

Request/response fields and error codes: [docs/02-开发文档/接口文档.md](docs/02-开发文档/接口文档.md).

## Contributing (humans and AI agents)

`main` is read-only by convention: **nobody commits or pushes to it directly**, AI agents included.

### 1. Worktree-first workflow

Every change gets its own worktree and branch, cut from the latest `origin/main`:

```bash
git fetch origin
git worktree add ../wpd-<topic> -b feat/<topic> origin/main
cd ../wpd-<topic>
npm install
npm run build
# ...make the change...
npm run test:all
git push -u origin feat/<topic>
```

Then open a pull request with the four sections below. Do not merge your own PR.

Clean up when the PR is closed:

```bash
git worktree remove ../wpd-<topic>
git branch -d feat/<topic>
```

Why a worktree instead of `git checkout -b` in place: the current tree keeps its `node_modules`, `data/app.db` and running dev server untouched, and the reviewer sees exactly one logical change per branch.

### 2. Every proposal must carry four sections

| Section | What reviewers need |
| --- | --- |
| **Scope** | Files and layers touched, and explicitly what is *not* touched |
| **Breaking estimate** | Impact on schema, API, UI, packaging, tests, user data — see the checklist below |
| **Verification** | Exact commands and expected results, new tests added, manual checklist |
| **Rollback** | How to revert: `git revert <hash>`, rebuild, restore database |

Breaking-estimate checklist — walk all six rows, do not write 'none' without checking:

| Area | Question to answer |
| --- | --- |
| Database | Does the schema in `db.js` change? Does an existing `data/app.db` have to be deleted? |
| API | Any route, field or status-code change? Does the frontend need the same PR? |
| UI | Which pages change? Before/after screenshots attached? |
| Packaging | Does the Electron bundle or installer need rebuilding (`npm run pack:win`)? |
| Tests | Which of the 168 cases are affected? Which new cases are required? |
| User data | Would an existing deployment lose or corrupt data? |

### 3. Rules for AI agents

- Same workflow as humans: one worktree, one branch, one PR. No direct pushes to `main`.
- Never `push --force`, never rewrite shared history, never `git reset` a shared branch.
- Paste test output verbatim in the PR description; never summarize a failure away.
- If the change touches the database schema, state the migration path and the data-loss risk **before** writing code.

## License

Course/graduation project, for learning purposes only. The university emblem is the property of Northwest A&F University.