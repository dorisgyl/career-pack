// Minimal scan dashboard — wraps the zero-token scan engine into a Canvas app.
//
// Runtime: this runs inside the nevoflux Canvas iframe, where the platform
// injects `window.NevofluxSDK`. scanAll drives the browser via callTool (zero
// tokens); config is loaded once from career/profile's `## Portals` via
// agent.chat (a small, one-off token cost, per scan.ts's header note).
//
// Scope: scan → clustered-by-company inbox + stats. Persisting to the GBrain
// tracker needs the agent/evaluate flow and is intentionally out of scope here.

import { scanAll, makeScanContext } from "./scan/scan.js";
import type { PortalConfig, ScanResult, Job } from "./scan/scan.js";

type LogLevel = "info" | "warn" | "error";

// ---- tiny safe DOM helpers (never inject untrusted strings as HTML) ----

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props as Record<string, unknown> & { class?: string };
  if (className) node.className = className;
  Object.assign(node, rest);
  for (const c of children) node.append(typeof c === "string" ? document.createTextNode(c) : c);
  return node;
}

/** Only allow http(s) links; anything else (javascript:, data:) is dropped. */
function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// ---- app state / roots ----

const app = document.getElementById("app")!;
let logRoot: HTMLElement;
let statsRoot: HTMLElement;
let inboxRoot: HTMLElement;
let scanBtn: HTMLButtonElement;
let fillBtn: HTMLButtonElement;
let submitBtn: HTMLButtonElement;
let submitArmed = false; // P4: two-click confirm guard for the irreversible submit
let submitArmTimer: ReturnType<typeof setTimeout> | undefined;
const selectedJobs = new Map<string, Job>(); // url → job (P3 selection)
// P4: after Fill, career-apply reports where each job's form is ACTUALLY open (often a
// different URL than the listing — LinkedIn "Apply" redirects to the employer's site).
// listing url → {formUrl, ready}. Submit targets formUrl, not the listing url.
const filledForms = new Map<string, { formUrl: string; ready: boolean; reason?: string }>();
// Whether the last Fill run actually completed. "error" (e.g. an LLM rate/session
// limit mid-fill) must NOT fall back to submitting by listing url — nothing got filled.
let lastFillStatus: "none" | "ok" | "error" = "none";

function updateFillBtn(): void {
  const n = selectedJobs.size;
  if (fillBtn) {
    fillBtn.textContent = n ? `Fill selected (${n})` : "Fill selected";
    fillBtn.disabled = n === 0;
  }
  if (submitBtn && !submitArmed) {
    submitBtn.textContent = n ? `Submit selected (${n})` : "Submit selected";
    submitBtn.disabled = n === 0;
  }
}

// P3: hand the selected jobs to career-apply — fill the forms, never submit.
async function fillSelected(): Promise<void> {
  const jobs = [...selectedJobs.values()];
  if (!jobs.length) return;
  fillBtn.disabled = true;
  appendLog("info", `sending ${jobs.length} job(s) to career-apply (fill only — no submit)…`);
  try {
    const list = jobs.map((j) => `- ${j.title} @ ${j.company}: ${j.url}`).join("\n");
    const reply = await window.NevofluxSDK.agent.chat(
      "Using the career-apply skill, open and fill the application form for EACH of these jobs, one at a time. " +
        "Fill identity from career/cv + career/profile, and draft + fill the open-question answers.\n\n" +
        "WHAT YOU MAY AND MAY NOT CLICK (read carefully):\n" +
        "- You MAY click a link or button that OPENS or NAVIGATES to the application form — including an 'Apply' / " +
        "'Apply now' link that opens the employer's real form (that is navigation to the form, NOT submitting it).\n" +
        "- You must NOT click the FINAL button that actually SENDS the application — typically 'Submit application', " +
        "'Submit', or 'Send' at the END of a filled form. Fill everything, then STOP there for me to review + submit.\n" +
        "- If reaching the form requires creating an account / logging in / a CAPTCHA, pause and ask me — do NOT sign up.\n\n" +
        "FILL EVERY required field — leave NO blanks. Use my saved 'Application answers' in career/profile for the " +
        "recurring questions (work authorization, visa, EEO, consent, start date). For anything not saved, pick the " +
        "MOST REASONABLE best-fit answer and fill it (a blank required field blocks the form, and I cast the final " +
        "submit myself so I'll review your values first) — do NOT ask me mid-run (it times out) and do NOT leave it " +
        "blank. Save any reusable defaults you chose back into '## Application answers'. Then, in the report, list " +
        "every value you ASSUMED under an 'assumed — review these' heading. Only exception: never guess a legal fact " +
        "(work authorization / visa / citizenship) — those come from my saved answers, or ask only if required+unsaved. " +
        "Never fabricate a credential or experience in free-text.\n\n" +
        "CV UPLOAD: upload a job-tailored CV PDF if one exists, else the base résumé at my saved 'resume_pdf_path' " +
        "(in career/profile's ## Application answers). Do NOT search Downloads ad-hoc. If no PDF exists at either, SKIP " +
        "and note it — a missing CV is only a blocker when the résumé field is REQUIRED.\n\n" +
        "IMPORTANT — make the result visible and verifiable:\n" +
        "1. After filling a job's form, bring that browser tab to the FRONT (activate it) so I can see the filled fields.\n" +
        "2. For EACH job, report a concrete checklist of what you actually filled, in this exact shape:\n" +
        "   • <company> — <job title>\n" +
        "     url: <application url> | tab: <opened/activated?>\n" +
        "     filled: name=<value?> email=<value?> phone=<value?> location=<value?> ...\n" +
        "     cv upload: <done / not supported / skipped>\n" +
        "     questions: <n answered, or 'none'>\n" +
        "     status: READY FOR REVIEW (not submitted)  — or —  BLOCKED: <reason>\n" +
        "3. If you could NOT open or fill a form (login wall, no form found, JS-only apply), say so plainly for that job — do not pretend it filled.\n" +
        "4. Keep every filled form's tab OPEN (do not close them) — I submit them next.\n" +
        "5. FINALLY, on the very last line, emit a machine-readable record (nothing after it) — for EACH job give the " +
        "listing url I gave you AND the ACTUAL url where its filled form is now open (they differ when Apply redirects " +
        "off-site), like this exactly:\n" +
        "READY_TO_SUBMIT_JSON: [{\"listing_url\":\"<url I gave you>\",\"form_url\":\"<actual open form url>\",\"ready\":true}, {\"listing_url\":\"...\",\"form_url\":\"\",\"ready\":false,\"reason\":\"blocked: login\"}]\n\nJobs:\n" +
        list,
    );
    const summary = typeof reply === "string" ? reply : (reply?.text ?? reply?.content ?? "");
    filledForms.clear();
    const text = String(summary ?? "");
    if (text) {
      parseReadyToSubmit(text); // populate filledForms from the machine-readable line
      // Log the human-readable part (drop the machine line from the display).
      appendLog("info", "career-apply report:");
      for (const line of text.split("\n")) {
        if (line.trim() && !line.includes("READY_TO_SUBMIT_JSON")) appendLog("info", line);
      }
    }
    if (isRateLimited(text)) {
      lastFillStatus = "error";
      appendLog("error", "Fill stopped: you hit your LLM session/rate limit — nothing was filled. Wait for it to reset, then run Fill selected again.");
    } else {
      lastFillStatus = "ok";
      const ready = [...filledForms.values()].filter((f) => f.ready).length;
      appendLog("info", `Done — ${ready}/${jobs.length} form(s) filled & ready. Review them, then click Submit selected.`);
    }
  } catch (e) {
    lastFillStatus = "error";
    appendLog("error", (e as Error).message);
  } finally {
    updateFillBtn();
  }
}

// Detect an LLM usage/rate-limit failure surfaced in an agent reply, so Fill/Submit
// can report it honestly instead of treating a limited run as a completed one.
function isRateLimited(text: string): boolean {
  return /rate[_ ]?limit|session limit|hit your (?:session|usage)|quota|too many requests/i.test(text);
}

// Parse the `READY_TO_SUBMIT_JSON: [...]` line career-apply appends, mapping each
// listing url → where its form is actually open. Best-effort: on any parse failure we
// simply leave filledForms empty and Submit falls back to the listing urls.
function parseReadyToSubmit(text: string): void {
  const idx = text.indexOf("READY_TO_SUBMIT_JSON:");
  if (idx < 0) return;
  const after = text.slice(idx + "READY_TO_SUBMIT_JSON:".length);
  const start = after.indexOf("[");
  const end = after.lastIndexOf("]");
  if (start < 0 || end <= start) return;
  try {
    const arr = JSON.parse(after.slice(start, end + 1)) as Array<{
      listing_url?: string;
      form_url?: string;
      ready?: boolean;
      reason?: string;
    }>;
    for (const e of arr) {
      if (!e.listing_url) continue;
      filledForms.set(e.listing_url, {
        formUrl: e.form_url || e.listing_url,
        ready: e.ready === true && !!e.form_url,
        reason: e.reason,
      });
    }
  } catch {
    /* leave filledForms empty → Submit falls back to listing urls */
  }
}

// P4: reset the two-click confirm arming on the submit button.
function disarmSubmit(): void {
  submitArmed = false;
  if (submitArmTimer) clearTimeout(submitArmTimer);
  submitArmTimer = undefined;
  updateFillBtn();
}

// P4: one-click batch submit — the ONE irreversible, outward-facing action. Guarded
// by a two-click confirm (first click arms, second click within 5s fires) so a stray
// click never sends real applications. Runs career-submit, which only submits forms
// career-apply already filled and verifies each submission.
async function submitSelected(): Promise<void> {
  const jobs = [...selectedJobs.values()];
  if (!jobs.length) return;

  // A failed Fill (rate limit, crash) filled NOTHING — never fall back to submitting by
  // listing url, which would waste a run and mislead. Require a completed Fill.
  if (lastFillStatus === "error") {
    appendLog("warn", "the last Fill did not complete (e.g. rate limit) — nothing was filled. Run Fill selected again first.");
    return;
  }
  if (lastFillStatus === "none") {
    appendLog("warn", "run Fill selected first — no forms have been filled yet this session.");
    return;
  }
  // Prefer the real form urls career-apply reported. If Fill completed but emitted no
  // machine line (e.g. native ATS where the listing IS the form), fall back to listing.
  const submittable = filledForms.size
    ? jobs.map((j) => ({ job: j, info: filledForms.get(j.url) })).filter((x) => x.info?.ready)
    : jobs.map((j) => ({ job: j, info: undefined as { formUrl: string } | undefined }));
  const skipped = jobs.length - submittable.length;

  if (!submittable.length) {
    appendLog("warn", "no filled-and-ready forms to submit — check the Fill report for blocked/off-site jobs.");
    return;
  }

  // First click just arms + warns; the real send needs a deliberate second click.
  if (!submitArmed) {
    submitArmed = true;
    submitBtn.textContent = `Really submit ${submittable.length}? Click again`;
    submitBtn.disabled = false;
    submitArmTimer = setTimeout(disarmSubmit, 5000);
    appendLog("warn", `About to SUBMIT ${submittable.length} application(s)${skipped ? ` (skipping ${skipped} not-ready)` : ""} — irreversible. Click again within 5s to send, or wait to cancel.`);
    return;
  }
  disarmSubmit();

  submitBtn.disabled = true;
  appendLog("info", `submitting ${submittable.length} reviewed application(s) via career-submit…`);
  try {
    const list = submittable
      .map((x) => `- ${x.job.title} @ ${x.job.company}: FILLED FORM AT ${x.info?.formUrl ?? x.job.url}`)
      .join("\n");
    const reply = await window.NevofluxSDK.agent.chat(
      "Using the career-submit skill, SUBMIT the application forms that career-apply already filled for the jobs " +
        "below. Each line gives the ACTUAL url where the filled form is currently open (this is often NOT the job " +
        "listing url — Apply redirects off-site). For EACH job: find its already-open filled tab by matching THAT form " +
        "url; sanity-check that identity fields are still filled and no required field is empty; then click the form's " +
        "final Submit/Apply/Send button ONCE; then VERIFY the submission actually went through (confirmation message, " +
        "redirect, or the form being replaced). Do NOT re-fill a form from scratch. If a form's tab is gone or the form " +
        "looks empty/reset, mark it 'needs re-fill' and skip it — do not submit it. If you hit a login, CAPTCHA, or " +
        "validation error, mark it 'blocked' and skip. After a verified submit, set that job's career/applications row " +
        "to status=applied. Report per job: Submitted ✓ (how you confirmed) / Blocked (why) / Needs re-fill.\n\nJobs:\n" +
        list,
    );
    const summary = typeof reply === "string" ? reply : (reply?.text ?? reply?.content ?? "");
    if (summary) {
      appendLog("info", "career-submit report:");
      for (const line of String(summary).split("\n")) if (line.trim()) appendLog("info", line);
    }
    appendLog("info", "Submit run finished — check the report above for which applications actually went out.");
  } catch (e) {
    appendLog("error", (e as Error).message);
  } finally {
    updateFillBtn();
  }
}

function appendLog(level: LogLevel, msg: string): void {
  logRoot.append(el("div", { class: `log log-${level}` }, [`[${level}] ${msg}`]));
  logRoot.scrollTop = logRoot.scrollHeight;
}

// ---- config load (one small token cost) ----

function stripFences(s: string): string {
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (m ? m[1] : s).trim();
}

// agent.chat resolves to an unknown shape (typed `any`). Accept a string, an
// object that is already the config, or a common chat-envelope text field.
function parseConfig(raw: unknown): PortalConfig {
  if (raw && typeof raw === "object" && Array.isArray((raw as PortalConfig).tracked_companies)) {
    return raw as PortalConfig;
  }
  const text =
    typeof raw === "string"
      ? raw
      : ((["text", "content", "message", "output_text", "response"] as const)
          .map((k) => (raw as Record<string, unknown> | null)?.[k])
          .find((v): v is string => typeof v === "string") ?? JSON.stringify(raw));
  const cleaned = stripFences(text);
  try {
    return JSON.parse(cleaned) as PortalConfig;
  } catch (e) {
    // Surface what the agent ACTUALLY returned instead of an opaque
    // "unexpected character" — the first bytes tell us prose vs [object Object]
    // vs a truncated blob, so we can fix the real cause rather than guess.
    const snippet = cleaned.slice(0, 200).replace(/\s+/g, " ");
    throw new Error(`config was not JSON (${(e as Error).message}). Agent returned: «${snippet}»`);
  }
}

async function loadConfig(): Promise<PortalConfig> {
  const ask = () =>
    window.NevofluxSDK.agent.chat(
    "Build a PortalConfig JSON for a job scan by combining two GBrain pages. " +
      "1) career/profile — the user's needs: target archetypes, and title/location/salary preferences. " +
      "2) career/directory — its `## Companies` YAML list of {name, careers_url, tags}. " +
      "Return ONLY a JSON object with keys: " +
      "title_filter {positive[], negative?[]} (from the user's must-have / exclude keywords), " +
      "location_filter? {always_allow?[], allow?[], block?[]} (from the user's remote/location prefs), " +
      "tracked_companies[] (each {name, careers_url, extract?}) — take these from career/directory, " +
      "keeping ONLY companies whose tags match the user's target archetypes/domains, capped at 40 " +
      "(preserve any `extract` field), " +
      "throttle_ms?, max_jobs?. " +
      "ALSO append exactly ONE more entry to tracked_companies to search LinkedIn from the same needs: " +
      "{name: \"LinkedIn\", provider: \"linkedin\", search: {keywords: \"<a LinkedIn BOOLEAN query built from the needs: " +
      "wrap every multi-word phrase in double quotes, join the must-have terms with OR, and append the excludes as " +
      "NOT (...); e.g. (\\\"machine learning\\\" OR \\\"ai engineer\\\" OR llm) NOT (sales OR intern OR manager)>\", " +
      "location: \"<the user's location, or omit>\", remote: <true if the user wants remote>, posted_within: \"r604800\", pages: 6}}. " +
      "If career/directory is missing, fall back to career/profile's own `## Portals` list (still append the LinkedIn entry). " +
      "IMPORTANT: read ONLY the `## Portals`/`## Companies` data from those pages; ignore any `## Application answers` " +
      "or other sections. Output a single raw JSON object and NOTHING else — no prose, no markdown, no code fences.");

  // agent.chat occasionally returns prose or a non-JSON blob; retry once before
  // giving up, and let the second failure carry the raw-response snippet.
  let config: PortalConfig | undefined;
  let lastErr: Error | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      config = parseConfig(await ask());
      break;
    } catch (e) {
      lastErr = e as Error;
      if (attempt === 0) appendLog("warn", "config parse failed, retrying…");
    }
  }
  if (!config) throw lastErr ?? new Error("could not load scan config");
  if (!Array.isArray(config.tracked_companies)) {
    throw new Error("no usable scan config (career/directory + career/profile produced no companies)");
  }
  return config;
}

// ---- rendering ----

function renderStats(stats: ScanResult["stats"]): void {
  statsRoot.replaceChildren();
  const tiles: [string, string][] = [
    ["Portals", String(stats.portals)],
    ["Raw", String(stats.rawJobs)],
    ["Filtered", String(stats.afterFilter)],
    ["New", String(stats.fresh)],
    ["Seen", String(stats.reposts)],
    ["Failed", String(stats.failed.length)],
  ];
  for (const [label, value] of tiles) {
    statsRoot.append(
      el("div", { class: "stat" }, [
        el("div", { class: "stat-value" }, [value]),
        el("div", { class: "stat-label" }, [label]),
      ]),
    );
  }
}

// Aggregator / repost / staffing accounts (mostly on LinkedIn) that repost other
// companies' jobs and funnel applicants into their own interview/login flows. We don't
// hide these — silently dropping could bury a real job — we just BADGE them and sort
// them to the bottom so the user can focus on direct-employer / native-ATS postings.
const AGGREGATOR_PATTERNS: RegExp[] = [
  /hire\s*feed/i, /jobright/i, /conquer\s*ai/i, /rex\.?zone/i, /\bmicro1\b/i,
  /crossing hurdles/i, /\bdice\b/i, /cybercoders/i, /\bjobot\b/i, /get it recruit/i,
  /\blensa\b/i, /ziprecruiter/i, /talentify/i, /clearancejobs/i, /\bladders\b/i,
  /insight global/i, /teksystems/i, /robert half/i, /\brandstad\b/i, /\badecco\b/i,
  /motion recruitment/i, /jobgether/i, /\bjobs? via\b/i, /\bstaffing\b/i,
  /\brecruit(ing|er|ment)?\b/i, /talent (acquisition|solutions|group|partners)/i,
];
function isAggregatorCompany(company: string): boolean {
  return !!company && AGGREGATOR_PATTERNS.some((p) => p.test(company));
}

function clusterByCompany(jobs: Job[]): Map<string, Job[]> {
  const byCompany = new Map<string, Job[]>();
  for (const j of jobs) {
    const key = j.company || "(unknown)";
    (byCompany.get(key) ?? byCompany.set(key, []).get(key)!).push(j);
  }
  return byCompany;
}

function renderJobRow(job: Job): HTMLElement {
  const meta = [job.location, job.source].filter(Boolean).join(" · ");
  const titleChildren: (Node | string)[] = [];
  const href = safeHref(job.url);
  if (href) {
    // Canvas artifacts run in a sandboxed iframe where <a target="_blank"> is
    // blocked, so open the JD via the SDK's navigate action instead.
    const link = el("a", { href, class: "job-link" }, [job.title]);
    link.addEventListener("click", (e) => {
      e.preventDefault();
      void window.NevofluxSDK.callTool("navigate", { url: href, new_tab: true });
    });
    titleChildren.push(link);
  } else {
    titleChildren.push(job.title);
  }
  // Apply-kind badge — tells the user BEFORE selecting whether this is a clean
  // one-click submit or a redirect/funnel that may need manual finishing.
  const applyBadge: Record<string, [string, string]> = {
    ats: ["badge-apply-good", "one-click"],
    "easy-apply": ["badge-apply-good", "easy apply"],
    offsite: ["badge-apply-warn", "off-site"],
  };
  const ab = job.applyKind ? applyBadge[job.applyKind] : undefined;
  if (ab) titleChildren.push(el("span", { class: `badge ${ab[0]}` }, [ab[1]]));
  if (job.repost) titleChildren.push(el("span", { class: "badge badge-repost" }, ["repost"]));
  const cb = el("input", { type: "checkbox", class: "job-cb" });
  cb.checked = selectedJobs.has(job.url);
  cb.addEventListener("change", () => {
    if (cb.checked) selectedJobs.set(job.url, job);
    else selectedJobs.delete(job.url);
    if (submitArmed) disarmSubmit(); // selection changed — cancel any pending confirm
    else updateFillBtn();
  });
  return el("div", { class: "job" }, [
    cb,
    el("div", { class: "job-body" }, [
      el("div", { class: "job-title" }, titleChildren),
      el("div", { class: "job-meta" }, [meta]),
    ]),
  ]);
}

function renderInbox(res: ScanResult): void {
  inboxRoot.replaceChildren();
  selectedJobs.clear();
  filledForms.clear();
  lastFillStatus = "none";
  disarmSubmit();

  // Cluster fresh + reposts together; reposts carry `.repost === true` (set by
  // dedup) so their badges render. Stats still report the two counts separately.
  const allJobs = [...res.fresh, ...res.reposts];
  if (allJobs.length === 0) {
    inboxRoot.append(el("p", { class: "empty" }, ["No matching jobs — try loosening your filters or Setup keywords."]));
  } else {
    // Legend so the badges are self-explanatory.
    inboxRoot.append(
      el("div", { class: "legend" }, [
        el("span", {}, [el("span", { class: "badge badge-apply-good" }, ["one-click / easy apply"]), " fills + submits automatically"]),
        el("span", {}, [el("span", { class: "badge badge-apply-warn" }, ["off-site"]), " redirects out — may need login / manual finish"]),
        el("span", {}, [el("span", { class: "badge badge-aggregator" }, ["aggregator"]), " reposter/staffing — sorted to bottom"]),
      ]),
    );
    // Direct-employer clusters first, aggregator/staffing clusters last (stable sort
    // keeps each group's original order). Aggregators are deprioritized, not hidden.
    const clusters = [...clusterByCompany(allJobs).entries()];
    clusters.sort((a, b) => Number(isAggregatorCompany(a[0])) - Number(isAggregatorCompany(b[0])));
    let aggregatorJobs = 0;
    let firstAggregatorSeen = false;
    for (const [company, companyJobs] of clusters) {
      const isAgg = isAggregatorCompany(company);
      if (isAgg) aggregatorJobs += companyJobs.length;
      // Divider before the first aggregator cluster, so the boundary is obvious.
      if (isAgg && !firstAggregatorSeen) {
        firstAggregatorSeen = true;
        inboxRoot.append(el("p", { class: "agg-divider" }, ["Aggregators & staffing reposts (lower priority)"]));
      }
      const repostCount = companyJobs.filter((j) => j.repost).length;
      const header = el("div", { class: "cluster-header" }, [
        el("span", { class: "cluster-name" }, [company]),
        el("span", { class: "cluster-count" }, [`${companyJobs.length} job${companyJobs.length === 1 ? "" : "s"}`]),
      ]);
      if (isAgg) header.append(el("span", { class: "badge badge-aggregator" }, ["aggregator"]));
      if (repostCount > 0) header.append(el("span", { class: "badge badge-repost" }, [`${repostCount} repost`]));
      const cluster = el("div", { class: `cluster${isAgg ? " cluster-agg" : ""}` }, [header]);
      for (const job of companyJobs) cluster.append(renderJobRow(job));
      inboxRoot.append(cluster);
    }
    if (aggregatorJobs > 0) {
      appendLog("info", `${aggregatorJobs} job(s) from aggregator/staffing accounts flagged and sorted to the bottom.`);
    }
  }

  if (res.stats.failed.length > 0) {
    const failed = el("div", { class: "failed" }, [el("div", { class: "failed-title" }, ["Failed portals"])]);
    for (const f of res.stats.failed) {
      failed.append(el("div", { class: "failed-row" }, [`${f.name}: ${f.error}`]));
    }
    inboxRoot.append(failed);
  }
}

// ---- scan handler ----

async function runScan(): Promise<void> {
  scanBtn.disabled = true;
  logRoot.replaceChildren();
  try {
    appendLog("info", "loading portal config from career/profile…");
    const config = await loadConfig();
    const activeCount = config.tracked_companies.filter((e) => e.enabled !== false).length;
    appendLog("info", `scanning ${activeCount} tracked companies…`);
    const ctx = makeScanContext((lvl, msg) => appendLog(lvl as LogLevel, msg));
    const res = await scanAll(config, ctx);
    renderStats(res.stats);
    renderInbox(res);
    appendLog("info", `done: ${res.stats.fresh} fresh, ${res.stats.reposts} reposts, ${res.stats.failed.length} failed.`);
  } catch (e) {
    appendLog("error", (e as Error).message);
  } finally {
    scanBtn.disabled = false;
  }
}

// ---- scan the page the user has open (any job platform: Indeed, LinkedIn, …) ----

type RawJob = { title: string; url: string; company: string; location: string };

// A URL that looks like a job LISTING (not a feed/profile/home). Used to prefer the
// right tab over whatever happens to be active — e.g. the user left LinkedIn's /feed/
// focused but has a /jobs/search tab open.
function looksLikeJobListing(u: string): boolean {
  if (!u) return false;
  if (!/^https?:\/\//i.test(u)) return false; // exclude view-source:, about:, etc. (our own scan tabs)
  if (/\/\/api\./i.test(u)) return false; // exclude API/JSON endpoints (the scan's view-source tabs)
  if (/linkedin\.com\/feed/i.test(u)) return false; // the feed is never a listing
  return /(jobs\/(search|collections)|\/jobs\?|indeed\.[a-z.]+\/jobs|boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.ashbyhq\.com|jobs\.lever\.co|\/careers?\/|linkedin\.com\/jobs)/i.test(u);
}

// Among the open tabs, pick a job-listing tab so "Scan this page" reads THAT rather
// than a blindly-active feed tab. Returns its id, or undefined to fall back to active.
async function pickJobTab(): Promise<{ id?: string; url?: string } | undefined> {
  try {
    const r = (await window.NevofluxSDK.callTool("list_tabs", {})) as {
      result?: unknown;
      value?: unknown;
    };
    const raw = (r?.result ?? r?.value ?? r) as unknown;
    const tabs = (Array.isArray(raw) ? raw : (raw as { tabs?: unknown[] })?.tabs ?? []) as Array<Record<string, unknown>>;
    for (const t of tabs) {
      const url = String(t.url ?? t.href ?? "");
      if (looksLikeJobListing(url)) return { id: String(t.id ?? t.tab_id ?? ""), url };
    }
  } catch {
    /* list_tabs unavailable → fall back to active tab */
  }
  return undefined;
}

// LinkedIn on "Scan this page" runs the SAME boolean-keyword search + scroll/paginate
// the main Scan uses (not a raw read of the open page): we take the LinkedIn entry the
// config builder derived from the user's saved keywords and run just that one portal.
async function scanLinkedInSearch(): Promise<void> {
  appendLog("info", "LinkedIn detected — running your saved boolean-keyword search (scroll + paginate)…");
  const config = await loadConfig();
  const li = config.tracked_companies.find(
    (e) => (e as { provider?: string }).provider === "linkedin" || e.name === "LinkedIn",
  );
  if (!li) {
    appendLog("warn", "no LinkedIn search is configured — set your must-have keywords in Setup, then retry.");
    return;
  }
  const ctx = makeScanContext((lvl, msg) => appendLog(lvl as LogLevel, msg));
  const res = await scanAll({ ...config, tracked_companies: [li] }, ctx);
  renderStats(res.stats);
  renderInbox(res);
  appendLog("info", `done: ${res.stats.fresh} new, ${res.stats.reposts} seen from LinkedIn.`);
}

async function scanCurrentPage(): Promise<void> {
  scanBtn.disabled = true;
  logRoot.replaceChildren();
  try {
    // Prefer an open job-listing tab over the active one (which may be a feed/home).
    const jobTab = await pickJobTab();
    const tabParam = jobTab?.id ? { tab_id: jobTab.id } : {};
    if (jobTab?.url) appendLog("info", `found a job-listing tab: ${jobTab.url}`);
    // Peek at the target page's URL; if it's LinkedIn, run the boolean search instead
    // of a raw page read (per the user's choice — Scan this page also does the search).
    const probe = (await window.NevofluxSDK.callTool("eval_js", { script: "location.href", ...tabParam })) as {
      value?: string;
      result?: string;
    };
    const targetHref = String((jobTab?.url && !/^view-source:/i.test(jobTab.url) ? jobTab.url : "") || probe?.value || probe?.result || "");
    if (/linkedin\.com/i.test(targetHref)) {
      await scanLinkedInSearch();
      return;
    }
    appendLog("info", "reading the page (scrolling to load more)…");
    // Scroll the target tab a few times so lazy-loaded job cards render, then extract.
    for (let i = 0; i < 6; i++) {
      await window.NevofluxSDK.callTool("eval_js", {
        script: "window.scrollTo(0, document.body.scrollHeight); 1",
        ...tabParam,
      });
      await new Promise((r) => setTimeout(r, 700));
    }
    // Prefers JSON-LD JobPosting (schema.org, embedded by many boards); falls back to
    // job-like links. Runs in the chosen job tab, else the active tab.
    const script = `(function () {
      var out = [], seenUrl = {}, counts = { jsonld: 0, datajk: 0, linkedin: 0, generic: 0 };
      function push(t, u, c, l) {
        t = (t || "").replace(/\\s+/g, " ").trim();
        u = u || location.href;
        if (!t || t.length < 3 || t.length > 180 || seenUrl[u]) return;
        seenUrl[u] = 1;
        out.push({ title: t, url: u, company: (c || "").trim(), location: (l || "").trim() });
      }
      // 1) JSON-LD JobPosting
      try {
        document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
          var d; try { d = JSON.parse(s.textContent || "null"); } catch (e) { return; }
          (Array.isArray(d) ? d : [d]).forEach(function (x) {
            (x && x["@graph"] ? x["@graph"] : [x]).forEach(function (it) {
              if (it && it["@type"] === "JobPosting") { counts.jsonld++; push(it.title, it.url, (it.hiringOrganization || {}).name, (((it.jobLocation || {}).address) || {}).addressLocality); }
            });
          });
        });
      } catch (e) {}
      // 2) Indeed (each result card carries data-jk)
      try {
        document.querySelectorAll("[data-jk]").forEach(function (card) {
          counts.datajk++;
          var jk = card.getAttribute("data-jk");
          var a = card.querySelector('h2 a, a.jcs-JobTitle, a[id^="job_"]') || card.querySelector("a[href]");
          var title = a ? (a.getAttribute("title") || a.textContent) : "";
          if (!title) { var sp = card.querySelector('h2 span[title], .jobTitle span'); if (sp) title = sp.getAttribute("title") || sp.textContent; }
          var ce = card.querySelector('[data-testid="company-name"], [class*="ompanyName"]');
          var le = card.querySelector('[data-testid="text-location"], [class*="ompanyLocation"]');
          push(title, (a && a.href) || (location.origin + "/viewjob?jk=" + jk), ce && ce.textContent, le && le.textContent);
        });
      } catch (e) {}
      // 3) LinkedIn (/jobs/view/ anchors)
      try {
        document.querySelectorAll('a[href*="/jobs/view/"]').forEach(function (a) {
          counts.linkedin++;
          push(a.getAttribute("aria-label") || a.textContent, a.href.split("?")[0], "", "");
        });
      } catch (e) {}
      // 4) generic job-like links (only if nothing structured matched)
      if (!out.length) {
        document.querySelectorAll("a[href]").forEach(function (a) {
          var href = a.href || "";
          if (/\\/(viewjob|job-details|jobs?|careers?|rc\\/clk|pagead\\/clk)[\\/?]/i.test(href)) { counts.generic++; push(a.textContent, href, "", ""); }
        });
      }
      return { href: location.href, counts: counts, jobs: out.slice(0, 300) };
    })()`;
    const r = (await window.NevofluxSDK.callTool("eval_js", { script, ...tabParam })) as {
      value?: { href?: string; counts?: Record<string, number>; jobs?: RawJob[] };
      result?: { href?: string; counts?: Record<string, number>; jobs?: RawJob[] };
    };
    const v = r?.value ?? r?.result;
    const raw = (v?.jobs ?? []) as RawJob[];
    appendLog("info", `page: ${v?.href ?? "(unknown)"}`);
    appendLog("info", `matched — ${JSON.stringify(v?.counts ?? {})}`);
    const jobs: Job[] = raw
      .filter((j) => j.title && j.url)
      .map((j) => ({
        id: "page:" + j.url,
        title: j.title,
        url: j.url,
        company: j.company || "This page",
        location: j.location || "",
        source: "page",
      }));
    const res: ScanResult = {
      fresh: jobs,
      reposts: [],
      stats: { portals: 1, failed: [], skipped: 0, rawJobs: raw.length, afterFilter: jobs.length, fresh: jobs.length, reposts: 0 },
    };
    renderStats(res.stats);
    renderInbox(res);
    if (jobs.length === 0) {
      const url = v?.href ?? "";
      const looksLikeLinkedIn = /linkedin\.com/.test(url);
      appendLog(
        "warn",
        looksLikeLinkedIn
          ? "read the LinkedIn tab but found 0 job links — make sure it's a jobs SEARCH/LIST page (…/jobs/search or /jobs/collections), not a single job or the feed, then scroll the list once and re-run."
          : `read 0 jobs from ${url || "(unknown page)"} — if that's NOT the job page you meant, the active tab was wrong: click the job tab to focus it, then run Scan this page again.`,
      );
    }
    appendLog("info", `done: ${jobs.length} jobs read from this page.`);
  } catch (e) {
    appendLog("error", (e as Error).message);
  } finally {
    scanBtn.disabled = false;
  }
}

// ---- onboarding (P1: upload résumé + describe needs → career/cv + career/profile) ----

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(",") + 1)); // strip the data:…;base64, prefix
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function field(label: string, input: HTMLElement): HTMLElement {
  return el("label", { class: "field" }, [el("span", { class: "field-label" }, [label]), input]);
}

// Setup persistence mirrors App answers: dashboard storage (`career:setup`) is the
// reliable, instantly-reloadable layer so the panel comes back pre-filled; the agent
// write mirrors it into career/profile + career/cv. The résumé file itself can't be
// re-populated into a file input (browser security), but we remember its saved path
// and show that it's on file.
const SETUP_KEY = "career:setup";

async function renderOnboarding(): Promise<void> {
  const saved = ((await window.NevofluxSDK.storage.get(SETUP_KEY)) as Record<string, string> | null) ?? {};
  const g = (k: string) => saved[k] ?? "";
  const txt = (k: string, placeholder: string) => {
    const i = el("input", { type: "text", class: "inp", placeholder }) as HTMLInputElement;
    if (g(k)) i.value = g(k);
    return i;
  };
  const resume = el("input", { type: "file", accept: ".pdf,.md,.txt,.docx", class: "inp" }) as HTMLInputElement;
  // A file <input> cannot be pre-populated (browser security), so show the saved
  // résumé's name separately — otherwise the empty picker looks like "it didn't save".
  const resumeStatus = el("div", { class: "onb-hint" }, [
    g("resumePath")
      ? `✓ On file: ${g("resumePath").split("/").pop()} — already saved & reused. Pick a file only to replace it.`
      : "No résumé saved yet — upload one (PDF).",
  ]);
  const northStar = txt("northStar", "Production-grade AI engineer shipping LLM products");
  const roles = txt("roles", "AI/ML Engineer, Backend Engineer");
  const location = txt("location", "Remote (EU), or Berlin");
  const want = txt("want", "engineer, machine learning, llm");
  const avoid = txt("avoid", "sales, intern, manager");
  const salary = txt("salary", "$150k–200k or €90k+");
  const status = el("div", { class: "onb-status" });
  if (Object.keys(saved).length) {
    status.textContent = g("resumePath")
      ? `Loaded your saved setup ✓ — résumé on file: ${g("resumePath").split("/").pop()}. Re-pick only to replace it.`
      : "Loaded your saved setup ✓ — edit and Save to update.";
  }
  const saveBtn = el("button", { class: "scan-btn" }, ["Save profile"]);
  const backBtn = el("button", { class: "reset-btn" }, ["Back to scan"]);
  backBtn.addEventListener("click", renderShell);

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      let resumeClause = "";
      let resumePath = g("resumePath"); // keep the previously-saved path unless replaced
      const f = resume.files?.[0];
      if (f) {
        status.textContent = "Uploading résumé…";
        const b64 = await fileToBase64(f);
        const res = (await window.NevofluxSDK.callTool("cache_file", {
          name: f.name,
          content: b64,
          mime_type: f.type,
        })) as { success?: boolean; result?: { file_path?: string; path?: string } };
        const path = res?.result?.file_path ?? res?.result?.path;
        if (!path) throw new Error("could not save the résumé file");
        resumePath = path;
        resumeClause =
          `Read the résumé file at ${path}, parse it, and write its content into the GBrain page ` +
          "career/cv (per career:conventions/data.md — transcribe, never invent). " +
          `ALSO record this résumé's path for application uploads: set 'resume_pdf_path: ${path}' inside ` +
          "career/profile's '## Application answers' section (create the section if absent, else update just that key). ";
      }
      // 1) Persist to dashboard storage FIRST — so a reopen shows it saved, reliably.
      await window.NevofluxSDK.storage.set(SETUP_KEY, {
        northStar: northStar.value.trim(), roles: roles.value.trim(), location: location.value.trim(),
        want: want.value.trim(), avoid: avoid.value.trim(), salary: salary.value.trim(), resumePath,
      });
      status.textContent = "Saved locally ✓ — syncing to your profile…";
      // 2) Mirror into career/profile (+ career/cv if a new résumé was uploaded).
      await window.NevofluxSDK.agent.chat(
        resumeClause +
          "Write the GBrain page career/profile from these needs, following the career-setup contract: " +
          `north-star: "${northStar.value.trim()}"; target archetypes: "${roles.value.trim()}"; ` +
          `salary target: "${salary.value.trim()}". Include a ## Portals section with ` +
          `title_filter.positive = [${want.value.trim()}], title_filter.negative = [${avoid.value.trim()}], ` +
          `and location_filter derived from "${location.value.trim()}" (remote → always_allow:[remote]; ` +
          "a named place → allow:[that place]). Do NOT list any companies — the scan draws them from " +
          "career/directory. Preserve any existing ## Application answers section. Return a short confirmation.",
      );
      status.textContent = "Saved ✓ — go back and Scan.";
    } catch (e) {
      status.textContent = "Saved locally, but profile sync failed: " + (e as Error).message;
    } finally {
      saveBtn.disabled = false;
    }
  });

  app.replaceChildren(
    el("header", { class: "app-header" }, [el("h1", {}, ["Set up your search"]), backBtn]),
    el("div", { class: "onboarding" }, [
      el("p", { class: "onb-intro" }, [
        "Upload your résumé and describe what you want. We find matching jobs from our company " +
          "directory — you never have to name companies.",
      ]),
      field("Résumé (PDF)", resume),
      resumeStatus,
      field("North-star", northStar),
      field("Target roles / archetypes", roles),
      field("Remote / location", location),
      field("Must-have keywords", want),
      field("Exclude keywords", avoid),
      field("Salary target", salary),
      el("div", { class: "onb-actions" }, [saveBtn]),
      status,
    ]),
  );
}

function sel(options: string[], value?: string): HTMLSelectElement {
  const s = el(
    "select",
    { class: "inp" },
    options.map((o) => el("option", { value: o }, [o])),
  ) as HTMLSelectElement;
  if (value) s.value = value;
  return s;
}

// The one-time "standing answers" form. Persistence is TWO-layered:
//  1) dashboard storage (`career:app-answers`) — reliable, instant, zero-token; this
//     is what the panel reloads from so you can SEE your saved values on reopen;
//  2) career/profile's ## Application answers — the copy career-apply reads at fill time.
// Reloading from (1) is what fixes "it doesn't actually save" — the fields now come
// back pre-filled instead of always blank.
const APP_ANSWERS_KEY = "career:app-answers";

async function renderAppAnswers(): Promise<void> {
  const saved = ((await window.NevofluxSDK.storage.get(APP_ANSWERS_KEY)) as Record<string, string> | null) ?? {};
  const g = (k: string) => saved[k] ?? "";
  const txt = (k: string, placeholder: string) => {
    const i = el("input", { type: "text", class: "inp", placeholder }) as HTMLInputElement;
    if (g(k)) i.value = g(k);
    return i;
  };
  const preferredName = txt("preferredName", "Doris");
  const pronouns = txt("pronouns", "she/her (or leave blank)");
  const phone = txt("phone", "+1 647-…");
  const phoneShare = sel(["no — leave phone off applications", "yes — add my phone"], g("phoneShare"));
  const authUs = sel(["unsure", "no — not authorized in the US", "yes — authorized in the US"], g("authUs"));
  const authCa = sel(["yes — authorized in Canada", "no — not authorized in Canada", "n/a"], g("authCa"));
  const visaUs = sel(["yes — I need US visa sponsorship", "no — I don't need sponsorship", "n/a"], g("visaUs"));
  const relocate = sel(["no", "yes", "conditional"], g("relocate"));
  const workMode = sel(["remote-only", "hybrid-ok", "onsite-ok"], g("workMode"));
  const earliestStart = txt("earliestStart", "2 weeks after offer, or 2026-09-15");
  const salary = txt("salary", "$150k–200k, flexible, or 'prefer not to say'");
  const eeoGender = txt("eeoGender", "or 'decline'");
  const eeoRace = txt("eeoRace", "or 'decline'");
  const eeoVeteran = txt("eeoVeteran", "or 'decline'");
  const eeoDisability = txt("eeoDisability", "or 'decline'");
  const ack = sel(["yes — auto-check standard acknowledgements", "no — leave legal/consent checkboxes for me"], g("ack"));
  const howHeard = txt("howHeard", "Company website");
  const status = el("div", { class: "onb-status" });
  if (Object.keys(saved).length) status.textContent = "Loaded your saved answers ✓ — edit and Save to update.";
  const saveBtn = el("button", { class: "scan-btn" }, ["Save answers"]);
  const backBtn = el("button", { class: "reset-btn" }, ["Back to scan"]);
  backBtn.addEventListener("click", renderShell);

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    status.textContent = "Saving your standing answers…";
    try {
      const v = (e: HTMLInputElement | HTMLSelectElement) => e.value.trim();
      // 1) Persist to dashboard storage FIRST — reliable, so a reopen shows it saved
      // even if the agent write below is slow or fails.
      const record: Record<string, string> = {
        preferredName: v(preferredName), pronouns: v(pronouns), phone: v(phone), phoneShare: v(phoneShare),
        authUs: v(authUs), authCa: v(authCa), visaUs: v(visaUs), relocate: v(relocate), workMode: v(workMode),
        earliestStart: v(earliestStart), salary: v(salary), eeoGender: v(eeoGender), eeoRace: v(eeoRace),
        eeoVeteran: v(eeoVeteran), eeoDisability: v(eeoDisability), ack: v(ack), howHeard: v(howHeard),
      };
      await window.NevofluxSDK.storage.set(APP_ANSWERS_KEY, record);
      status.textContent = "Saved locally ✓ — syncing to your profile…";
      // 2) Mirror into career/profile so career-apply can read it at fill time.
      await window.NevofluxSDK.agent.chat(
        "Update the GBrain page career/profile: add or REPLACE ONLY its '## Application answers' section with the " +
          "values below, leaving the rest of the page unchanged. For any value left blank, keep the profile's existing " +
          "value (do not erase it). Use exactly these schema keys (as career-apply expects):\n" +
          "```\n## Application answers\n" +
          `- preferred_name: ${v(preferredName)}\n` +
          `- pronouns: ${v(pronouns)}\n` +
          `- phone: ${v(phone)} | share: ${v(phoneShare).startsWith("yes") ? "yes" : "no"}\n` +
          `- work_authorization: { us: ${v(authUs).startsWith("yes") ? "authorized" : v(authUs).startsWith("no") ? "no" : "unsure"}, canada: ${v(authCa).startsWith("yes") ? "authorized" : v(authCa).startsWith("no") ? "no" : "na"} }\n` +
          `- requires_visa_sponsorship: { us: ${v(visaUs).startsWith("yes") ? "yes" : v(visaUs).startsWith("no") ? "no" : "na"} }\n` +
          `- willing_to_relocate: ${v(relocate)}\n` +
          `- work_mode: ${v(workMode)}\n` +
          `- earliest_start: ${v(earliestStart)}\n` +
          `- salary_expectation: ${v(salary)}\n` +
          `- eeo_self_id: { gender: ${v(eeoGender) || "decline"}, race: ${v(eeoRace) || "decline"}, veteran: ${v(eeoVeteran) || "decline"}, disability: ${v(eeoDisability) || "decline"} }\n` +
          `- accept_standard_acknowledgements: ${v(ack).startsWith("yes") ? "yes" : "no"}\n` +
          `- how_did_you_hear: ${v(howHeard)}\n` +
          "```\nReturn a short confirmation.",
      );
      status.textContent = "Saved ✓ — future applications auto-fill these. Go back and Fill.";
    } catch (e) {
      status.textContent = "Saved locally, but profile sync failed: " + (e as Error).message;
    } finally {
      saveBtn.disabled = false;
    }
  });

  app.replaceChildren(
    el("header", { class: "app-header" }, [el("h1", {}, ["Application answers"]), backBtn]),
    el("div", { class: "onboarding" }, [
      el("p", { class: "onb-intro" }, [
        "Answer these once. career-apply uses them to auto-fill the same questions every job form asks " +
          "(work authorization, visa, start date, EEO, consent) — so you're never asked mid-application again. " +
          "Leave anything blank to keep its current value.",
      ]),
      field("Preferred name", preferredName),
      field("Pronouns (optional)", pronouns),
      field("Phone", phone),
      field("Put phone on applications?", phoneShare),
      field("Authorized to work in the US?", authUs),
      field("Authorized to work in Canada?", authCa),
      field("Need US visa sponsorship?", visaUs),
      field("Willing to relocate?", relocate),
      field("Work mode", workMode),
      field("Earliest start date", earliestStart),
      field("Salary expectation", salary),
      field("EEO — gender (voluntary)", eeoGender),
      field("EEO — race/ethnicity (voluntary)", eeoRace),
      field("EEO — veteran status (voluntary)", eeoVeteran),
      field("EEO — disability (voluntary)", eeoDisability),
      field("Auto-check standard acknowledgements (arbitration, 'I have read')?", ack),
      field("How did you hear about roles?", howHeard),
      el("div", { class: "onb-actions" }, [saveBtn]),
      status,
    ]),
  );
}

// ---- shell / bootstrap ----

function renderNoSdk(): void {
  app.replaceChildren(
    el("div", { class: "notice" }, [
      el("h1", {}, ["Career Scan"]),
      el("p", {}, [
        "NevofluxSDK is not available. Open this dashboard inside the NevoFlux browser " +
          "(it is installed by the career-pack as a Canvas artifact).",
      ]),
    ]),
  );
}

function renderShell(): void {
  scanBtn = el("button", { class: "scan-btn", onclick: runScan as unknown as HTMLButtonElement["onclick"] }, ["Scan"]);
  const resetBtn = el("button", { class: "reset-btn" }, ["Reset seen"]);
  resetBtn.addEventListener("click", () => {
    void window.NevofluxSDK.storage.set("career:scan:seen-ids", []);
    void window.NevofluxSDK.storage.set("career:scan:seen-titles", []);
    appendLog("info", "cleared scan history — the next Scan shows all matching jobs.");
  });
  const setupBtn = el("button", { class: "reset-btn" }, ["Setup"]);
  setupBtn.addEventListener("click", renderOnboarding);
  const answersBtn = el("button", { class: "reset-btn" }, ["App answers"]);
  answersBtn.addEventListener("click", renderAppAnswers);
  const pageBtn = el("button", { class: "scan-btn" }, ["Scan this page"]);
  pageBtn.addEventListener("click", scanCurrentPage as unknown as () => void);
  fillBtn = el("button", { class: "scan-btn" }, ["Fill selected"]);
  fillBtn.addEventListener("click", fillSelected as unknown as () => void);
  submitBtn = el("button", { class: "scan-btn submit-btn" }, ["Submit selected"]);
  submitBtn.addEventListener("click", submitSelected as unknown as () => void);
  statsRoot = el("div", { class: "stats" });
  inboxRoot = el("div", { class: "inbox" });
  logRoot = el("div", { class: "log-pane" });

  app.replaceChildren(
    el("header", { class: "app-header" }, [
      el("h1", {}, ["Career Scan"]),
      el("div", { class: "actions" }, [setupBtn, answersBtn, resetBtn, pageBtn, scanBtn, fillBtn, submitBtn]),
    ]),
    statsRoot,
    el("div", { class: "columns" }, [
      el("section", { class: "col-inbox" }, [el("h2", {}, ["Inbox"]), inboxRoot]),
      el("section", { class: "col-log" }, [el("h2", {}, ["Log"]), logRoot]),
    ]),
  );
  updateFillBtn();
}

if (typeof window === "undefined" || !window.NevofluxSDK) {
  renderNoSdk();
} else {
  renderShell();
}
