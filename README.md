# KESTREL — Autonomous Drone Fleet Mission Planner

Multi-objective flood-response drone fleet simulator for **IGNITE 2026 · Hard Problem Statement 3**.  
Shows who takes over each inspection site, what the handoff costs, and how conflicts and battery reserves are enforced live on a daylight sectional chart.

- **Live Demo (GitHub Pages):** https://rahul-gembali.github.io/hackathon-project/
- **Repository:** https://github.com/Rahul-Gembali/hackathon-project

---

## Quick Judge Walkthrough (3 Scenarios)

Open the live demo and click **Evidence** in the top bar (or use the bottom command dock directly).

### 01 · Highwater — *The clinic call*
1. Open **Evidence** and click **Run demo proof** (or manually add a `P1 thermal` task with **Add task**, drag a no-fly closure over the river corridor with **Block zone**, then press **Replan fleet**).
2. Observe **Clinic** assigned to **K01** (the only thermal-equipped drone), **Helicopter rescue** hatched at `14%`, prior routes faded to dashes with `650 ms` staggered redraw (`60 ms` per changed drone), **Before / After** delta pills on handoffs, and **0 violations**.

### 02 · Dam breach — *Separation conflict & hold*
1. Select **02 Dam breach**, open **Evidence → Conflicts** (or click **Run demo proof** / the conflict diamond on the map), and click **Scrub**.
2. Observe the live separation caliper between **K01** and **K03** at `100 s`: a `+20 s` pre-leg launch hold on **K03** raises minimum separation from `0.0 m` to `124.9 m`.

### 03 · Squall line — *Battery reserve handoff*
1. Select **03 Squall line** and click **Evidence → Run demo proof** (or open **Battery** / tap **K02**, drain charge to `32%`, and press **Replan fleet**).
2. Observe **K04** take over **Ferry landing** while **K02** serves only **West jetty** and returns above the `15%` reserve floor.

> **Mid-mission replan:** Press **Play** (or `Space`), pause partway through a sortie, perturb a task priority or airspace closure, and click **Replan fleet**. Both planners keep the displayed plan's completed scans and resume from the same paused drone positions. A battery edit sets the selected drone's charge at the pause time.

---

## Architecture & Optimization Approach

- **Routing:** 4-way A\* pathfinding on a `36 × 24` grid of `100 m` cells (`3.6 km × 2.4 km`) around active no-fly closures.
- **Heterogeneous Fleet (`K01`–`K04`):** Per-drone depot, cruise speed (`m/s`), battery capacity (`Wh`), linear burn rate (`Wh/km`), scan cost (`Wh`), sensor payload fit (`thermal`, `optical`, `lidar`, `relay`), `30 s` scan dwell, and mandatory **`15%` return charge reserve**.
- **Planners (identical snapshot comparison):**
  - **KESTREL:** Inserts tasks in `P1 → P3` priority order at the best feasible route position, then runs single-task relocation local search to improve mission score.
  - **Greedy Baseline:** Appends the nearest feasible task sequentially.
- **Continuous Deconfliction:** Evaluates pairwise continuous 2D separation along interpolated `WaypointSegment` trajectories; enforces **`100 m` minimum simultaneous separation** via deterministic pre-leg hold steps (`+10 s`, up to `180 s`).
- **Objective Function:**

```text
Score = 45C + 30R + 20 max(0, 1 - T/1200) + 5(1 - E/B)
```

| Symbol | Meaning |
| --- | --- |
| `C` | Coverage ratio (`servedCount / totalTasks`) |
| `R` | Weighted average of `max(0, 1 - arrivalSec / 1200)` across all sites (`P1 = 5`, `P2 = 3`, `P3 = 1`; missed sites score `0`) |
| `T` | Makespan in seconds (time to last drone return) |
| `E` | Total energy consumed (`Wh`) |
| `B` | Starting fleet energy (`Wh`) |

### Tech Stack
- **Core Solver & State:** TypeScript (`src/engine/`, `src/state/`, `src/data/`), verified with Vitest.
- **Cartography:** DPR-aware pure Canvas2D sectional chart (`src/components/canvas/`) with Swiss drafting tokens (`#F6F5F0` vellum, `#141517` ink, `#DCD8CC` contour, `#97CCDB` water, `#F9662C` action, `#D92D20` closure).
- **Flight Desk HUD:** React 19, Vite, Tailwind CSS v4, Radix UI (`Dialog`, `Tabs`, `Slider`), and `@liquid-glass` strictly on the floating Command Dock and contextual Map Inspector (with automatic matte Drafting Vellum fallback when WebGL2 is unavailable or reduced motion/transparency is requested).

---

## Local Setup & Verification

```bash
npm install
npm run dev          # http://localhost:5173
npx tsc --noEmit     # Strict TypeScript check
npx vitest run       # Unit tests across data, solver, and mission store
npm run build        # Production bundle -> dist/
npm run preview      # Preview production bundle locally
```

---

## Simulation Assumptions & Limitations

- Virtual 2D grid (`36 × 24` cells at `100 m` resolution) with flat terrain and no elevation/obstacle height modeling.
- Constant per-drone cruise speed and linear `Wh/km` battery burn; wind fields, gusts, and variable payloads are not modeled.
- Battery model tracks charge (%), distance/scan energy burn (Wh), and a 15% hard return reserve. Battery aging, temperature derating, and state-of-health (SOH) are not modeled.
- No-fly closures are axis-aligned discrete cell rectangles (`active` or `bypassed`).
- Deconfliction operates solely through pre-leg launch holds (`10 s` increments up to `180 s`) rather than altitude layering or speed modulation.
- All telemetry, runtime (`ms`), scores, and handoff deltas are computed live from simulation inputs—no external telemetry or backend services are required.
