# Retirement Modeling Engine

A Node.js, Express, and TypeScript retirement cash-flow, progressive tax/RMD, Monte Carlo, and optimization engine with an integrated Tailwind CSS / Alpine.js / Chart.js web interface served on a single port (`3000`).

## Architecture Overview

- **Backend (`server.ts` & `server/`):** Express 4 API server written in TypeScript (`server.ts`) hosting the simulation, optimization, tax strategy, and prompt export engines under `/api/v1/*`.
- **Frontend (`index.html` & `public/app.js`):** Single-page UI built with Tailwind CSS, Alpine.js, and Chart.js (copied from `public/` into `dist/` during `vite build`).
- **Build & Runtime:**
  - **Development:** `tsx server.ts` mounts Vite middleware (`vite.middlewares`) and serves both the UI and API on `http://localhost:3000`.
  - **Production (Docker):** Multi-stage `node:22-alpine` build compiles the frontend via `vite build` into `dist/`, bundles `server.ts` into `server.js` via `esbuild`, and serves static assets and API routes as the non-root `node` user.

---

## Features

- **Deterministic Cash-Flow Engine** — Year-by-year projection with configurable withdrawal orders (`taxable`, `tax_deferred`, `tax_free`), fixed-point tax deduction, surplus reinvestment, per-account contribution growth, and optional bracket-filling Roth conversions.
- **Progressive Tax & RMD Engine** — Date-resolved 2026 federal ordinary & stacked capital gains brackets, IRS provisional Social Security taxation, NIIT (3.8%), state tax & cost-of-living schedules, SECURE 2.0 RMDs (IRS Uniform Lifetime Table), IRMAA tier-1 threshold checks, and Qualified Charitable Distributions (QCDs).
- **Adjustable Spending Phases** — Optional **Go-Go**, **Slow-Go**, and **No-Go** retirement phases with per-phase age ranges, spending multipliers or explicit annual budget overrides, intra-phase real drift, and healthcare/LTC buffers.
- **Monte Carlo Simulation** — Stochastic projections with inflation volatility, optional balance-weighted `account_allocations`, percentile trajectories (P10/P25/P50/P75/P90), survival rates, and principal preservation tracking.
- **Optimizers**
  - **Max Sustainable Spending:** Binary search over `annual_living_expenses` to meet a target confidence level for either `preserve_principal` or `avoid_ruin`.
  - **Roth Conversions:** Sweeps candidate bracket ceilings prior to RMD start age to maximize after-tax heir wealth under SECURE Act 10-year beneficiary rules.
- **Tax Strategies Comparison** — Selectively evaluate and compare up to 10 strategies (using individual checkboxes or **All / Sequencing / Roth Fill / Advanced** presets) across withdrawal order, Roth conversion bracket-filling, and advanced tactics:
  - *Baseline:* Conventional Order (always computed as the comparison benchmark)
  - *Withdrawal Order:* Tax-Deferred First, Pro-Rata Blended
  - *Roth Conversion:* Fill Std. Deduction (0%), Bracket Fill 12% / 22% / 24%
  - *Advanced:* IRMAA-Aware Roth Fill, QCD Offset, and optional Delay SS to 70 + 22% Fill
  - Click any row, winner KPI card, chart bar, or use the **Inspecting** dropdown to review details and ending tax mix; click **Apply** on any row (or inside the detail panel) to apply that strategy directly to the scenario without leaving the tab.
- **AI Prompt Export** — Builds a token-estimated, optionally anonymized CFP analysis prompt from exact simulation outputs (including any active tax strategy) across four focus modes (`general_audit`, `roth_conversion`, `ss_claiming`, `legacy_tax`).

---

## Getting Started

### Option 1: Docker Compose (Recommended)

Requires Docker Desktop (or Docker Engine with Compose).

```bash
docker compose up --build
```

Services started:
- **Web UI & API:** http://localhost:3030
- **Health Check:** http://localhost:3030/api/v1/health

To stop:

```bash
docker compose down
```

Or build and run directly with Docker:

```bash
docker build -t retirement-modeler .
docker run --rm -p 3030:3000 retirement-modeler
```

### Option 2: Run Locally Without Docker

Requires Node.js 22+ and npm.

```bash
npm install
npm run dev
```

Open http://localhost:3000.

Other useful scripts:

```bash
npm run build   # Builds frontend assets into ./dist
npm run lint    # Type-checks with tsc --noEmit
npm run clean   # Removes ./dist and ./server.js
```

To run the production server locally outside Docker:

```bash
npm run build
npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=server.js
NODE_ENV=production node server.js
```

### Environment Variables

See `.env.example`:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` (local) / `3030` (Compose host) | Host port for Docker Compose (`3030:3000`), or Express port when running locally |
| `APP_URL` | `http://localhost:3030` (in Compose) | Hosted application URL |
| `GEMINI_API_KEY` | *(empty)* | Optional API key placeholder from `.env.example` |

Docker Compose automatically reads values from a local `.env` file when present and falls back to defaults otherwise.

---

## Basic Operation

### Using the Web UI

1. Open http://localhost:3000. On load, the app fetches the starter scenario from `GET /api/v1/scenarios/template` and runs both deterministic and Monte Carlo projections.
2. Adjust inputs in the left sidebar:
   - **Core Assumptions:** Current age, retirement age, end age, base calendar year, annual living expenses (**post-tax / after-tax** in today's dollars), return rate, and inflation.
   - **Spending Phases:** Toggle **Enable** to activate Go-Go, Slow-Go, and No-Go age bands with multipliers, real drift rates, and annual healthcare buffers.
   - **Accounts:** Add/edit `taxable`, `tax_deferred`, or `tax_free` accounts, starting balances, annual contributions, and annual contribution growth rates.
   - **Income Streams:** Add Social Security streams (PIA, FRA, claim age) and pensions (monthly benefit, start age, COLA).
   - **Tax & State Schedules:** Set filing status, birth year, taxable gain ratio, and date-effective state tax / cost-of-living schedules.
3. Click **Run Simulation** to refresh charts and summary metrics across the **Monte Carlo** and **Deterministic** tabs.
4. Use the **Optimizers** tab to solve for maximum sustainable spending (and click **Apply to Scenario**) or sweep Roth conversion bracket ceilings.
5. Use the **Tax Strategies** tab to choose which strategies to evaluate (checkboxes or preset buttons), compare them visually (tax breakdown, net heir wealth, cumulative taxes, annual RMDs), inspect any strategy via the table/dropdown/KPI cards/chart bars, and click **Apply** on any row to update your scenario (with a banner linking to **View Deterministic →** or **Reset to Baseline**).
6. Click **AI Prompt** to generate a structured review prompt (toggle label anonymization, choose a focus area, or add a custom question) and copy it to your clipboard.
7. Use **Export JSON** / **Import JSON** to save and reload scenarios locally.

### Quick API Usage

Fetch the starter scenario template and run a deterministic simulation:

```bash
curl -s http://localhost:3000/api/v1/scenarios/template > scenario.json

curl -s -X POST http://localhost:3000/api/v1/simulate/deterministic \
  -H "Content-Type: application/json" \
  -d @scenario.json
```

Check API health:

```bash
curl http://localhost:3000/api/v1/health
```

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Service status and engine version (`0.3.0`) |
| `GET` | `/api/v1/scenarios/template` | Starter `SimulationRequest` JSON with 2026 federal tax schedule |
| `POST` | `/api/v1/simulate/deterministic` | Year-by-year cash-flow, tax, RMD, QCD, and balance projection |
| `POST` | `/api/v1/simulate/montecarlo` | Stochastic portfolio percentile trajectory & success rates |
| `POST` | `/api/v1/optimize/max-income` | Binary search for max sustainable annual living expenses |
| `POST` | `/api/v1/optimize/roth-conversions` | Bracket-filling Roth conversion sweep for after-tax heir wealth |
| `POST` | `/api/v1/optimize/tax-strategies` | Multi-strategy comparison across withdrawal, Roth, IRMAA, QCD, and SS delay (accepts optional `strategy_ids` array to evaluate a subset) |
| `POST` | `/api/v1/export/ai-prompt` | Formatted CFP review prompt with estimated token count |

> **Notes:**
> - `annual_living_expenses` is entered as **post-tax (after-tax)** spending in today's dollars; both deterministic and Monte Carlo engines calculate federal and state taxes separately on top of living expenses.
> - When calling `POST /api/v1/optimize/tax-strategies` with a subset in `strategy_ids`, the `baseline` strategy is still computed internally so `net_heir_wealth_delta_vs_baseline` remains accurate.
> - When **Spending Phases** are enabled, `max-income` defaults to `scale_phase_overrides: true` so any phase with an explicit `annual_budget_override` scales proportionally with `annual_living_expenses`. Set `objective` to `preserve_principal` (default, ending balance ≥ retirement balance) or `avoid_ruin` (never hits `$0`).

---

## Project Structure

```text
.
├── server.ts                    # Express server, API routes, Vite dev middleware / static serving
├── server/
│   ├── types.ts                 # Shared TypeScript interfaces, defaults, and normalizers
│   └── engine/
│       ├── deterministic.ts     # Cash-flow, fixed-point tax, RMD, Roth conversion engine
│       ├── montecarlo.ts        # Stochastic Monte Carlo simulation engine
│       ├── optimizer.ts         # Max-income bisection & Roth conversion sweep
│       ├── spending.ts          # Go-Go / Slow-Go / No-Go expense resolver
│       ├── taxStrategies.ts     # Multi-strategy tax evaluator & comparison engine
│       ├── taxes.ts             # Federal/state schedules, SS tax, NIIT, IRMAA, RMDs
│       └── export.ts            # CFP AI prompt builder & token estimator
├── index.html                   # Tailwind CSS + Alpine.js UI shell
├── public/
│   └── app.js                   # Frontend state, API client, and Chart.js rendering
├── src/                         # Vite starter React entry files (unused by main UI)
│   ├── App.tsx
│   ├── index.css
│   └── main.tsx
├── Dockerfile                   # Multi-stage Node 22 Alpine production image
├── docker-compose.yml           # Single-service Compose configuration (host port 3030 -> 3000)
├── .dockerignore
├── .env.example
├── package.json
├── tsconfig.json
└── vite.config.ts
```
