# Hackathon Execution Rules — Tri-Engine Hands (Codex GUI / Antigravity GUI / OpenCode)

## 1. Phase-by-Phase Discipline & Targeted Scoping

* **Role:** Creative direction, domain math, and starter datasets come from **the Brain** (`DESIGN_SPEC.md` + the active `PHASE X` prompt). You are **the Hands**—wire every specified design token, formula, dataset, and interaction faithfully without simplifying or inventing new architecture.
* **Wait for phases:** If I paste a problem statement or overview without a `PHASE X` header, summarize the goal in 3 short bullets and **STOP and wait for `PHASE 1`**. Never scaffold early.
* **One phase per turn:** Build ONLY the deliverables in the active `PHASE X` prompt. Do not pre-build later phases or rewrite unrelated files.
* **Targeted File Scoping (No Full-Repo Scans):** When a phase specifies target/attached files, edit ONLY those files and their direct imports—do not scan or refactor unrelated parts of the codebase.
* **Tri-Engine GUI Handoff Rule:** Multiple engines share this single folder (Codex GUI in Local mode, Antigravity GUI, and backup). Always check `git status` and `DESIGN_SPEC.md` before large edits, and leave the repo on a clean green build (`npm run build`) + `git commit` before I switch apps.

## 2. Browser Automation (`/browser`), Data Sourcing & Secret Hygiene

* **Antigravity GUI (`/browser`):** Always use the built-in `/browser` subagent proactively for dashboard setup (e.g., Supabase URLs/public keys), live GitHub Pages checks, and `localhost` interactive playtesting.
* **Codex GUI / OpenCode:** Do **NOT** stall looking for `/browser`. Use standard CLI/build tools (`gh`, `supabase`, `curl`, unit tests) and print a 1-line note listing what I should click or verify in Antigravity `/browser`.
* **Auth handoff:** Whenever a dashboard requires Google Sign-In, SSO, MFA, or CAPTCHA, pause cleanly so I can sign in, then resume automatically.
* **Login-free data fallback:** Use the starter JSON datasets provided by the Brain first. If a phase requires external public data, fetch open, authentication-free raw JSON/CSV endpoints—never stall on login-walled portals (like Kaggle) or leave views empty.
* **Secret hygiene (Public Repo / GitHub Pages):** Never put private API keys (`service_role`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, etc.) into tracked files or frontend `VITE_*` bundles—automated scanners will revoke them. Route AI calls through **Supabase Edge Functions** (using Supabase Secrets), or if there is no backend, use a runtime BYOK modal stored in `localStorage`.

## 3. Phase 1 Mandatory Infrastructure (Single Folder + Git + GitHub + Pages + Localhost)

Whenever executing `PHASE 1`, keep everything inside this **single project folder**:

1. Initialize **Vite + React 19 + TypeScript + Tailwind CSS v4** with an `@/` path alias configured in `tsconfig.json` and `vite.config.ts`.
2. Run `git init` and create a public GitHub repo via `gh repo create <repo-name> --public --source=. --remote=origin --push` (if unauthenticated, stop and print the login command).
3. Configure **GitHub Pages** immediately:
   * Set `base` in `vite.config.ts` to `'/<repo-name>/'` (or conditional on `process.env.GITHUB_ACTIONS`) so assets never 404 on Pages.
   * **Asset paths:** Never hardcode root-relative `/...` paths (e.g., `/assets/foo.png`) in JSX or CSS—always use static ES imports or `import.meta.env.BASE_URL`.
   * Use `HashRouter` (or add `public/404.html` SPA redirect) so route refreshes never break.
   * Create `.github/workflows/deploy.yml` (`configure-pages` -> `upload-pages-artifact` -> `deploy-pages`) for `dist/` on pushes to `main`, and enable workflow Pages via `gh api` (or note the 1-click Settings > Pages > GitHub Actions toggle if blocked).
4. Add `.env` to `.gitignore` and create `.env.example`.
5. Start `npm run dev` (or verify it starts cleanly) and print all three URLs: **Localhost**, **GitHub Repo**, and **GitHub Pages**.

## 4. Mandatory MCP-First UI/UX, 80/20 `@liquid-glass` & Responsive Guardrails

Right after `npx shadcn@latest init -y` in Phase 1, merge these registries into `components.json` without deleting existing keys (in Antigravity, remind me to click **Refresh** on the `shadcn` MCP server before Phase 2):

* `"@animate-ui"`: `"https://animate-ui.com/r/{name}.json"`
* `"@kokonutui"`: `"https://kokonutui.com/r/{name}.json"`
* `"@react-bits"`: `"https://reactbits.dev/r/{name}.json"`
* `"@liquid-glass"`: `"https://liquidglass.onemorethink.dev/r/{name}.json"`

**80/20 Component Priority & Install Gotchas:**

1. **80% Structure & Motion (`shadcn` MCP / CLI):** Query and install via MCP in Antigravity (or direct CLI fallback if MCP lags or when in Codex) before writing custom JSX: `shadcn` + `sonner` for core UI/forms/tables/toasts; `@animate-ui` for animated primitives; `@kokonutui` for interactive buttons/inputs/cards; `@react-bits` for hero/text/scroll motion.
   * **CLI Fallback:** `npx shadcn@latest add @namespace/component` (for React Bits, always include the `-TS-TW` suffix, e.g., `@react-bits/SplitText-TS-TW`; for Kokonut UI, add `https://kokonutui.com/r/utils.json` if `cn` is missing).
2. **20% Signature Tactile Controls (`@liquid-glass`):**
   * Reserve `@liquid-glass` strictly for 1–3 high-impact moments floating over maps, images, or CSS/Canvas backdrops—**never stack heavy WebGL React Bits backgrounds directly behind `@liquid-glass` WebGL2 controls** on the same viewport.
   * Reference `https://liquidglass.onemorethink.dev/llms.txt` before wiring glass props (e.g., `live` mode on `GlassCard` for moving backdrops). Install via `npx shadcn@4.24.1 add https://liquidglass.onemorethink.dev/r/liquid-glass.json` if `shadcn@latest` errors.
   * **Do NOT Edit Shaders:** Never hand-edit internal files inside `components/liquid-glass/`—use them strictly via props.
3. **Zero Dead Controls:** Every visible button, tab, slider, and toggle must mutate real application state or trigger an actual calculation—never ship toast-only, `console.log`, or disconnected placeholder handlers.
4. **Aspect Ratio & Viewport Safety:** Use `min-h-dvh` instead of rigid `100vh`, `overflow-x-hidden` on root wrappers, `min-w-0` on flex/grid children, fluid `max-w-7xl mx-auto` containers, and clamped responsive heights for maps/canvases so layouts never distort on mobile (`390px`) or mobile "Request Desktop Site" (`1024px`) views.
5. **Proof:** List the exact MCP/CLI components installed at the start of every UI phase.

## 5. Model-Agnostic AI via OpenRouter (When the App Uses AI)

* Route LLM calls through a single **OpenRouter** client (`https://openrouter.ai/api/v1/chat/completions`) via a Supabase Edge Function (or runtime BYOK modal if frontend-only).
* Strictly isolate tiers in one config module so rate limits never silently burn paid credits:
  * **Fast / Free Tier:** Use `openrouter/free` or `:free` models **only**—never mix paid models into this tier's `models` fallback array.
  * **High-Reasoning Tier:** Separate paid/frontier model config strictly for complex synthesis or deep analysis, with a deterministic local fallback if no key is present.

## 6. Authentic Content & Zero Fake Social Proof

* **Never generate fabricated marketing fluff:** No fake user reviews, made-up testimonials, bogus traction numbers ("Trusted by 1M+ users", "4.9/5 stars", "99.99% uptime"), fake partner/client logo strips, fake press/compliance badges ("Featured in Forbes", "SOC 2 Certified"), unsolicited pricing tables, or dead footer links ("Careers", "Book a Demo", fake newsletter signups).
* **Show real product substance:** Any stat displayed in the UI must be computed live from actual database/app state or clearly labeled as simulated demo data.

## 7. End-of-Phase Verification, 2-Strike Rule & Final Skill Pass

At the end of every phase:

1. Run `npm run build` and fix any TypeScript/build errors.
2. **UI Verification:**
   * **Antigravity GUI:** Open `localhost` in `/browser` at both `390px` (mobile) and `1024px` (tablet / mobile desktop-site width). Click the main interactive controls to confirm visible state updates (zero dead buttons), zero horizontal overflow, and zero console/network errors.
   * **Codex GUI / OpenCode:** Verify logic via build/unit checks and list the exact UI controls/viewports for Antigravity `/browser` QA.
3. Commit and push (`git add . && git commit -m "Phase X: <short summary>" && git push`).
4. Print a compact **Phase X Complete** block (engine used, files changed, MCP/CLI components used, Localhost/Repo/Pages URLs, any blockers) and **STOP**.

* **2-Strike Stop Rule:** If the same error fails twice in a row, STOP retrying and output the exact trace + root cause so I can switch engines/models or consult the Brain.
* **Final Skill Audit:** When all phases finish and I trigger my QA skill in Antigravity, audit end-to-end flows, browser console/network logs, RLS/env fallbacks, `390px` + `1024px` responsiveness, and GitHub Pages subpath assets, then push the verified build.