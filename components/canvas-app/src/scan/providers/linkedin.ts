// LinkedIn provider — REAL AUTHENTICATED SESSION.
//
// ⚠️ COMPLIANCE: LinkedIn's Terms of Service restrict automated data collection.
// This provider is therefore:
//   - opt-in and DISABLED by default (the user must add a linkedin entry),
//   - read-only and human-initiated (runs only when the user clicks "scan"),
//   - rate-limited and page-capped (mirrors what a person could read by hand),
//   - credential-free: it NEVER logs in or handles passwords — it reuses the
//     session the user already established in their own browser.
// Even so, the user is responsible for their own ToS compliance. nevoflux's
// edge over headless scrapers is precisely that this is the user's real
// browser, not a masked bot — but that does not make scraping ToS-clean.
// Show the runtime notice in COMPLIANCE_NOTICE before enabling.
//
// career-ops deliberately never shipped LinkedIn scanning (issue #238). We do,
// behind these guardrails, because the real-session model makes it materially
// different — but we keep the warning honest.

import type { Job, LinkedInSearch, PortalEntry, Provider, ScanContext } from "../types.js";

export const COMPLIANCE_NOTICE =
  "LinkedIn scanning uses your own logged-in session, read-only and rate-limited. " +
  "Automated collection may conflict with LinkedIn's Terms of Service; you are responsible for your use. Continue?";

// Selectors ROT — keep them here for one-line hot-fixes. The extraction strategy
// is defensive: it anchors on job-view links (stable) and reads sibling text
// with multiple fallbacks rather than trusting one brittle class.
const SELECTORS = {
  viewLink: 'a[href*="/jobs/view/"]',
  cardCompany: '[class*="subtitle"], [class*="company"], .job-card-container__company-name',
  cardLocation: '[class*="location"], .job-card-container__metadata-item',
  resultsContainer: '.scaffold-layout__list, .jobs-search__results-list, main',
};

const PAGE_SIZE = 25;

function buildSearchUrl(s: LinkedInSearch, start: number): string {
  const p = new URLSearchParams();
  p.set("keywords", s.keywords);
  if (s.location) p.set("location", s.location);
  if (s.posted_within) p.set("f_TPR", s.posted_within); // e.g. r86400 (24h), r604800 (week)
  if (s.remote) p.set("f_WT", "2");
  if (start > 0) p.set("start", String(start));
  return `https://www.linkedin.com/jobs/search/?${p.toString()}`;
}

// Runs IN the page. Returns minimal serializable rows. Pure DOM, no network.
function extractorSource(sel: typeof SELECTORS): string {
  return `(() => {
    const out = [];
    const seen = new Set();
    document.querySelectorAll(${JSON.stringify(sel.viewLink)}).forEach((a) => {
      const href = a.href.split('?')[0];
      const m = href.match(/\\/jobs\\/view\\/(\\d+)/);
      if (!m || seen.has(m[1])) return;
      seen.add(m[1]);
      const card = a.closest('li') || a.closest('[data-job-id]') || a.parentElement;
      const text = (s) => { const el = card && card.querySelector(s); return el ? el.textContent.trim() : ''; };
      // Easy Apply shows an "Easy Apply" footer label on the card; if present the
      // whole flow stays on LinkedIn (one-click). Otherwise "Apply" redirects off-site.
      var easyApply = !!(card && /easy apply/i.test(card.textContent || ''));
      out.push({
        id: m[1],
        title: (a.getAttribute('aria-label') || a.textContent || '').trim(),
        url: 'https://www.linkedin.com/jobs/view/' + m[1] + '/',
        company: text(${JSON.stringify(sel.cardCompany)}),
        location: text(${JSON.stringify(sel.cardLocation)}),
        easyApply: easyApply,
      });
    });
    return out;
  })()`;
}

export const linkedin: Provider = {
  id: "linkedin",
  kind: "session",
  detect: (e) => e.provider === "linkedin" || /(^|\.)linkedin\.com/.test(e.careers_url ?? ""),
  async fetch(entry: PortalEntry, ctx: ScanContext): Promise<Job[]> {
    const search = entry.search;
    if (!search) throw new Error(`linkedin: entry "${entry.name}" needs a search:{keywords,...} block`);

    const pages = Math.max(1, Math.min(search.pages ?? 1, 8)); // hard cap: be polite
    const jobs: Job[] = [];
    let tabId: string | undefined;

    const seenIds = new Set<string>();
    try {
      for (let page = 0; page < pages; page++) {
        const url = buildSearchUrl(search, page * PAGE_SIZE);
        const nav = await ctx.navigate(url, page === 0); // reuse the tab after page 1
        tabId = nav.tabId ?? tabId;
        await ctx.wait(2800); // let results render in the real session

        // LinkedIn's results list is VIRTUALIZED: cards scrolled out of view get
        // recycled/unmounted, so a single scroll-to-bottom-then-extract misses most of
        // them. Instead extract incrementally after each small scroll step and
        // accumulate unique ids, capturing cards while they're still mounted.
        let pageAdded = 0;
        for (let s = 0; s < 10; s++) {
          const rows = await ctx.evalJs<Array<Omit<Job, "company" | "source"> & { company: string; easyApply?: boolean }>>(
            extractorSource(SELECTORS),
          );
          for (const r of rows ?? []) {
            if (seenIds.has(r.id)) continue;
            seenIds.add(r.id);
            pageAdded++;
            jobs.push({
              id: `li:${r.id}`,
              title: r.title,
              url: r.url,
              company: r.company || entry.name,
              location: r.location,
              source: "linkedin",
              applyKind: r.easyApply ? "easy-apply" : "offsite",
            });
          }
          // LinkedIn's results are an INNER scroll container, so window.scrollBy does
          // nothing — only ~7 cards ever render. Instead scroll the LAST loaded job
          // card into view: that drives whichever element actually scrolls (the inner
          // list) and forces the virtual list to mount the next batch. Fall back to a
          // window scroll if no cards are present yet.
          await ctx.evalJs<void>(
            `(function(){var e=document.querySelectorAll('a[href*="/jobs/view/"]');` +
              `if(e.length){e[e.length-1].scrollIntoView({block:'end'});}else{window.scrollBy(0,700);}})()`,
          );
          await ctx.wait(750);
        }

        if (pageAdded === 0) {
          ctx.log("warn", `linkedin: no new cards on page ${page + 1} — end of results, or session not logged in`);
          break; // no point paging further once a page yields nothing new
        }
        ctx.log("info", `linkedin: page ${page + 1} added ${pageAdded} (running total ${jobs.length})`);
        await ctx.wait(1200); // inter-page politeness
      }
    } finally {
      if (tabId) await ctx.closeTab(tabId);
    }
    return jobs;
  },
};
