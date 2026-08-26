# career-pack

> An AI-native career copilot pack for the [nevoflux](https://github.com/nevoflux-browser) browser: scan job boards, evaluate roles, fill applications, and submit them — mostly at **zero token cost**, driven from a Canvas dashboard inside your own logged-in browser.

`career-pack` installs a set of skills, seed pages, and a self-contained Canvas dashboard. The dashboard finds matching jobs (from a built-in company directory + LinkedIn), lets you pick the ones you want, fills each application form from your CV and saved answers, and — after you review — submits them for you. It never invents facts, and the final submit is always a deliberate action you trigger.

---

## What it does

- **Scan (zero token).** Reads ATS boards (Greenhouse / Ashby / Lever) via their public JSON APIs and LinkedIn via your real logged-in session — all through direct browser dispatch, so job data never passes through the LLM.
- **Pre-flag applications.** Every job is badged before you select it: `one-click` / `easy apply` (fills + submits automatically), `off-site` (redirects out, may need login), or `aggregator` (reposter/staffing account — sorted to the bottom).
- **Fill (semi-auto).** `career-apply` opens each selected form, fills identity from your CV/profile, drafts open-question answers, uploads your résumé, answers recurring questions from your saved standing answers (work authorization, visa, EEO, consent, start date), and **stops at the submit button** for your review. Anything unknown gets a best-fit default, disclosed under "Assumed — review these".
- **Submit (one-click, you-triggered).** `career-submit` — the only skill allowed to click a final Submit — submits the forms you reviewed, verifies each submission actually landed, and records `status=applied` in your tracker. A two-click confirm guards the irreversible action.

---

## Install

Requires the nevoflux browser and its `nevoflux-agent` CLI.

```bash
nevoflux-agent pack install /path/to/career-pack/pack.toml --force
```

This registers the skills, seeds your GBrain pages (`career/cv`, `career/profile`, `career/applications`, `career/directory`), and installs the Canvas dashboard. Open it from the browser at the pack's dashboard canvas (the **Career Scan** artifact).

---

## Usage guide

The end-to-end flow is: **Setup → App answers → Scan → select → Fill → review → Submit.**

### 1. Setup (once)
Open the dashboard → **Setup**. Upload your résumé (PDF) and describe what you want: north-star, target roles, remote/location, must-have and exclude keywords, salary target. Save. This writes `career/cv` + `career/profile` and remembers your résumé for uploads. Your entries persist and reload — you only redo it to change something.

### 2. App answers (once)
Open **App answers** and fill the recurring questions every form asks: phone (and whether to share it), work authorization, visa sponsorship, relocation, work mode, earliest start, salary expectation, EEO self-ID (optional — leave blank to decline), and whether to auto-check standard legal acknowledgements. Save. `career-apply` reads these to auto-fill applications, so you're **never asked the same question mid-application again**.

### 3. Scan
Click **Scan** to sweep the company directory + your saved LinkedIn boolean search. Or open a job page yourself (Indeed, a specific board, LinkedIn) and click **Scan this page** — on LinkedIn it runs your boolean search with scroll + pagination. Results land in the inbox, clustered by company. Read the badges:

| Badge | Meaning |
|---|---|
| 🟢 `one-click` | Native ATS — the listing is the form; fills + submits end-to-end. |
| 🟢 `easy apply` | LinkedIn Easy Apply — stays on LinkedIn; one-click works. |
| 🟡 `off-site` | Redirects to an employer/funnel site — may need login or manual steps. |
| ⚪ `aggregator` | Reposter/staffing account — deprioritized to the bottom (not hidden). |

### 4. Select + Fill
Check the jobs you want (prefer the 🟢 ones for a clean one-click run) and click **Fill selected**. `career-apply` opens and fills each form, leaves the tabs open, and reports what it filled — with an **"Assumed — review these"** section listing any best-fit defaults (e.g. a below-floor rate it accepted to keep the form submittable).

### 5. Review + Submit
Switch to the filled tabs and check the values — especially the "Assumed" ones. When you're happy, click **Submit selected** (yellow — it's the irreversible action). Click once to arm (it warns), again within 5s to send. `career-submit` finds each filled form at its real URL, submits it, **verifies the confirmation**, and marks the tracker `applied`. Off-site/interview-funnel forms that can't be one-click submitted are reported back for you to finish manually — never silently skipped.

---

## How scanning works

The scan module lives entirely in the Canvas dashboard's JavaScript (`components/canvas-app/src/scan/`). It talks to the browser through `NevofluxSDK.callTool(...)`, a direct iframe→daemon dispatch: the call returns `{success, result, error}` to the dashboard's JS and the model never sees the data. Only `agent.chat()` puts content into the LLM context. So scanning — fetching JSON per company, rendering pages, parsing, filtering, deduping — runs as a **deterministic, zero-token runtime** rather than an agent loop.

### Two fetch paths, one interface

| Path | Use | Cost | Providers |
|---|---|---|---|
| **API** (`kind:'api'`) | Public, auth-free ATS JSON endpoints | Zero token, no rendering, fastest & most stable | greenhouse / ashby / lever |
| **Session** (`kind:'session'`) | Sites without a public API — open the page in the user's **real logged-in session** and extract | Zero token (callTool), but renders and risks selector rot | linkedin / genericSession |

The real-session model is nevoflux's edge over headless scrapers: it's the user's own logged-in browser (able to read login/region-gated jobs), not a masked bot.

### Architecture

```
              ┌─────────────────────────────────────────────┐
 dashboard ──▶│  scanAll(config, ctx)        scan.ts         │  Orchestrates: serial + throttled
              │     │                                         │  per provider → filter → dedup
              │     ├─ resolveProvider(entry)  providers/index.ts
              │     │      ├─ greenhouse/ashby/lever  providers/ats.ts       (API)
              │     │      ├─ linkedin               providers/linkedin.ts  (session, real login)
              │     │      └─ genericSession         providers/genericSession.ts (session, config-driven)
              │     │            │
              │     │            ▼  provider.fetch(entry, ctx)
              │     ├─ ScanContext              context.ts   │  The ONLY place that touches callTool
              │     │      fetchJson/navigate/evalJs/getMarkdown/listTabs…
              │     └─ passesTitle/passesLocation/dedup  filters.ts (pure functions)
              └─────────────────────────────────────────────┘
                         │ callTool (zero token)       │ storage (scan-history)
                         ▼                              ▼
                  browser / public API           NevofluxSDK.storage
```

**Layer responsibilities**
- `scan.ts` — the single entry point `scanAll`. Iterates the config, schedules serially (the browser is a serial resource — never fan out `callTool` browser actions), throttles, applies filtering + dedup, maintains scan-history, returns a `ScanResult`.
- `providers/*` — one `Provider` per site/ATS, each responsible only for turning one entry into normalized `Job[]`.
- `context.ts` — `ScanContext` wraps `callTool` into typed helpers so providers never touch the SDK directly (keeps them testable and confines the "callTool result shape" assumptions to one place).
- `filters.ts` — title/location filters and dedup/repost detection, as pure functions.

### Core types

```ts
interface Job {
  id: string;        // dedup key — provider-specific id ("gh:123") if available, else URL
  title: string; url: string; company: string; location: string;
  postedAt?: string; // ISO or raw "x days ago" when the source exposes it
  source: string;    // provider id that produced this row
  repost?: boolean;  // set by dedup when the same company+title reappears at a new URL
  applyKind?: "ats" | "easy-apply" | "offsite" | "unknown"; // inferred at scan time for pre-flagging
}

interface Provider {
  id: string;
  kind: "api" | "session";
  detect(entry: PortalEntry): boolean;            // auto-route: can this provider handle the entry?
  fetch(entry: PortalEntry, ctx: ScanContext): Promise<Job[]>;  // throw = this entry failed; scan continues
}
```

`detect` must not throw (the registry try/catches and skips it); a `fetch` throw fails **only that one** entry (recorded in `stats.failed`) and never stops the rest. A board that 404s / returns non-JSON is treated as a dead/moved board and skipped quietly, not counted as a failure.

### ScanContext capabilities

Providers may only use what `ctx` exposes, all of which bottoms out in `callTool`:

| Method | Underlying callTool | Notes |
|---|---|---|
| `fetchJson<T>(url)` / `fetchText(url)` | `web_fetch {url}` | API-path workhorse, zero token |
| `navigate(url, newTab?)` | `navigate {url, new_tab}` | opens pages on the session path; returns `{tabId}` |
| `evalJs<T>(code)` | `eval_js {code}` | runs a self-contained expression in the page (session-extraction core) |
| `getMarkdown()` | `get_markdown` | fallback: whole page as markdown |
| `listTabs/activateTab/closeTab` | `list_tabs/activateTab/close_tab` | multi-tab management |
| `wait(ms)` / `log(level,msg)` | — | politeness/render waits; log piped to the dashboard UI |

Config is built once at scan start: the dashboard runs one `agent.chat` to read `career/profile`'s `## Portals` + `career/directory`'s `## Companies` and parse them into a `PortalConfig` (that single read costs a little token); everything after is zero token.

## Extending

### Add an ATS with a public API — write an API provider

```ts
// providers/smartrecruiters.ts
import type { Provider, PortalEntry, Job } from "../types.js";
const HOST = /jobs\.smartrecruiters\.com\/([^/?#]+)/;
const apiUrl = (e: PortalEntry) =>
  e.api ?? (e.careers_url?.match(HOST) ? `https://api.smartrecruiters.com/v1/companies/${RegExp.$1}/postings` : null);
export const smartrecruiters: Provider = {
  id: "smartrecruiters", kind: "api",
  detect: (e) => apiUrl(e) !== null,
  async fetch(entry, ctx) {
    const json = await ctx.fetchJson<{ content?: any[] }>(apiUrl(entry)!);
    return (json.content ?? []).map<Job>((j) => ({
      id: `sr:${j.id}`, title: j.name, url: j.ref ?? j.applyUrl, company: entry.name,
      location: j.location?.city ?? "", source: "smartrecruiters",
    }));
  },
};
```

Then add it to the `API_PROVIDERS` array in `providers/index.ts`.

### A plain SSR/SPA careers page — no code, just config

```yaml
- name: Acme
  careers_url: https://acme.com/careers
  extract:
    prefer_json_ld: true            # most modern careers pages embed schema.org JobPosting
    # fallback selectors when there's no JSON-LD:
    card_selector: ".job-list .job"
    title_selector: ".job-title"
    link_selector: "a"
    location_selector: ".job-loc"
    pagination: { kind: "param", param: "page", pages: 3 }
```

### A login-gated / complex site (e.g. Indeed) — write a dedicated session provider

Model it on `linkedin.ts`: open the page in the real session with `ctx.navigate(url, true)`, extract with `ctx.evalJs`, cap pages and throttle, close the tab in `finally`, and add a compliance note (below). Register it in `SESSION_PROVIDERS`.

### Selector rot

The session path's main maintenance burden is DOM redesigns. Three practices reduce the churn: (1) prefer structured data — `genericSession` defaults to `prefer_json_ld`, reading `<script type="application/ld+json">` `JobPosting` blocks, far more stable than CSS classes; (2) anchor on stable signals — `linkedin` extraction anchors on `/jobs/view/<id>` links (that URL shape rarely changes) and reads siblings with multiple fallbacks; (3) keep selectors centralized and visible at the top of each file (`SELECTORS` / `extract` config) so a redesign is a one-line hot-fix.

## Compliance (read before enabling LinkedIn)

`providers/linkedin.ts` carries a `COMPLIANCE_NOTICE` and detailed notes. In short: LinkedIn's Terms of Service restrict automated data collection, so this provider is **disabled by default** (the user must add a `linkedin` entry), **read-only**, **human-initiated** (runs only when the user clicks scan), **rate-limited and page-capped** (hard cap, per-page throttle), and **credential-free** (it reuses the already-logged-in session — it never logs in or handles passwords). The real-session model is materially different from headless scraping, but that does not make scraping ToS-clean — show `COMPLIANCE_NOTICE` before enabling and leave the responsibility with the user.

## Development

```bash
cd components/canvas-app
bun install
bun run typecheck   # tsc --noEmit
bun test            # pure-function + provider unit tests
bun run build       # bundles the self-contained dashboard into dist/
```

The dashboard is vanilla TypeScript (no framework), built into a single self-contained bundle. Note: because browsers cache Canvas artifacts by URL, each dashboard change ships under a new `artifact_id` in `pack.toml`.

## File index

| File | Responsibility |
|---|---|
| `scan.ts` | orchestration entry `scanAll` + history persistence + re-exports |
| `types.ts` | all contracts + the `NevofluxSDK` ambient declaration |
| `context.ts` | `ScanContext`: the callTool wrapper + result-shape assumptions (**adjust here when integrating**) |
| `filters.ts` | title/location filtering, dedup/repost detection (pure functions) |
| `providers/ats.ts` | greenhouse / ashby / lever (API, zero token) |
| `providers/linkedin.ts` | LinkedIn (real session + compliance guardrails) |
| `providers/genericSession.ts` | generic session fallback (JSON-LD/selectors, config-driven) |
| `providers/index.ts` | registry + `resolveProvider` (**add new sites here**) |
