---
name: career-apply
description: >-
  Semi-automatic application assist. Opens a job's application form, fills it from
  your CV/profile and drafted answers (including click-to-fill controls — dropdowns,
  plain radios, checkboxes), uploads your generated CV, and STOPS at the submit
  button for you to review and submit. It NEVER clicks Submit / Apply / Send / Next.
  Recurring questions (work authorization, visa, EEO, consent, start date) are filled
  from your saved "Application answers"; any other required field gets a best-fit
  default (never left blank, never asked mid-run) and is disclosed for your review.
  Also drafts open answers into ## H).
version: 0.1.0
tags:
  - career
  - apply
  - application
  - semi-auto
dependencies:
  - career:conventions/rules.md
  - career:conventions/writing.md
  - career:conventions/data.md
allowed_tools:
  - browser_navigate
  - browser_snapshot
  - browser_get_elements
  - browser_get_element
  - browser_find_elements
  - browser_fill
  - browser_fill_by_id
  - browser_type_by_id
  - browser_click
  - browser_click_by_id
  - browser_select_option
  - browser_upload_file
  - browser_ask_user
  - brain_get_page
  - brain_put_page
enabled: true
---

# /career-apply

Do the tedious part of applying — fill the form — and hand it back for the user to
submit. Read `career:conventions/rules.md` first.

**The one hard line — the human gate:** you may click controls that *fill a field*
(open a dropdown and pick an option, toggle a plain radio/checkbox), but you MUST
NEVER click a button that *submits or advances* the form — **Submit / Apply / Send /
Continue / Next / Save & Continue** or anything that leaves the current page. The
final submit is the human's action (rules.md). This gate is now enforced by this
rule, not by the absence of a click tool — hold it strictly. You never invent:
everything comes from the user's real data.

## Step 0 — Contracts

`skill_read('career', 'conventions/rules.md')`, then `writing.md` (answer tone /
ATS) and `data.md` (tracker row + status taxonomy).

## Step 1 — Identify the job + sources + standing answers

Get the job: its `career/reports/{slug}` (if evaluated — reuse its research and
any drafted answers), the JD, or the application URL. `brain_get_page`
`career/cv`, `career/profile`, and the report. Note the generated CV PDF path from
career-pdf (e.g. `$SESSION_DIR/{company}-cv.pdf`) if one exists. Also note the base
résumé at the standing answers' `resume_pdf_path` (the reliable upload source — don't
search Downloads ad-hoc).

**Standing application answers.** Read `career/profile`'s `## Application answers`
block — the user's reusable answers to the recurring questions every form asks, so
they're answered ONCE and auto-filled forever after. If the block is missing, treat
every standing field as unknown (Step 4b will collect them). Schema (facts, not
per-form phrasings — you DERIVE each form's Yes/No from these):

```
## Application answers
- resume_pdf_path: <absolute path to the user's résumé PDF, uploaded to every form>
- preferred_name: <e.g. Doris>
- pronouns: <e.g. she/her, or "prefer not to say">
- phone: <number> | share: <yes|no>          # honor rules.md phone caution
- work_authorization: { canada: <authorized|no>, us: <authorized|no>, uk_eu: <...> }
- requires_visa_sponsorship: { us: <yes|no>, uk_eu: <...> }
- willing_to_relocate: <no | yes | conditional: ...>
- work_mode: <remote-only | hybrid-ok | onsite-ok>
- earliest_start: <e.g. "2 weeks after offer" | a date>
- salary_expectation: <range | "flexible" | "prefer not to say">
- eeo_self_id: { gender: <...|decline>, race: <...|decline>, veteran: <...|decline>, disability: <...|decline> }
- accept_standard_acknowledgements: <yes|no>   # arbitration, "I have read", truthfulness attests
- how_did_you_hear: <e.g. "Company website">
```

## Step 2 — Open + read the form

`browser_navigate` to the application URL. `browser_snapshot` /
`browser_get_elements` to map the fields — text inputs, textareas, file uploads,
dropdowns, checkboxes. Don't act yet; understand the form first.

## Step 3 — Draft the open-question answers

For each free-text question, draft an answer per `writing.md`: direct, specific,
grounded in `career/cv` (never invent), opening with the strongest fit signal.
`brain_put_page` them into the report's `## H) Application answers` section too,
so there's a saved copy.

## Step 4 — Fill (fields only)

- **Identity** — name, email, location, GitHub, portfolio, LinkedIn from
  `career/cv` / `career/profile`, via `browser_fill_by_id` / `browser_type_by_id`
  / `browser_fill`.
- **Résumé** — `browser_upload_file` with, in priority order: (1) a job-tailored
  career-pdf PDF at `$SESSION_DIR/{company}-cv.pdf` if it exists; else (2) the user's
  base résumé at `resume_pdf_path` from the standing answers; else (3) skip and note
  it. NEVER guess a random file. If the résumé field is REQUIRED and none of these
  exist, say so in the report as the one thing blocking submit.
- **Open questions** — put each drafted answer into its textarea.
- **Standard / sensitive fields — fill from the standing answers, don't leave them.**
  Derive each form's specific answer from the `## Application answers` facts and set
  it via `browser_select_option` / `browser_click` / `browser_click_by_id`:
  - *Work authorization* Yes/No → from `work_authorization` for the job's country
    (US job + `us: no` → **No**).
  - *Visa sponsorship* Yes/No → from `requires_visa_sponsorship` for that country.
  - *Onsite / office-attendance / relocation* → from `work_mode` + `willing_to_relocate`
    (remote-only + an onsite requirement → answer honestly **No**, and flag the mismatch).
  - *Start date* → `earliest_start` (fill the date field / picker if it takes one).
  - *Salary* → `salary_expectation`.
  - *EEO self-ID* → from `eeo_self_id` (use "decline" where the user declined).
  - *"How did you hear"* → `how_did_you_hear`.
  - *Standard acknowledgements — arbitration agreement, truthfulness certification,
    "I have read / I confirm" boxes* → **check them by default** (they're required to
    submit and the user opted into auto-checking). Skip ONLY if the standing answers
    explicitly say `accept_standard_acknowledgements: no`. ALWAYS disclose every
    acknowledgement you checked under "Assumed — review these" (name each one — e.g.
    "checked the arbitration agreement; untick before submitting if you disagree") so
    the two-stage review can catch it. When unsure whether a checkbox is a legal
    acknowledgement vs. a genuine question, check it if required and disclose it.
  - *Phone* → fill only if `phone.share: yes`.
  After a click you can't screenshot to confirm, so read the form back
  (`get_markdown` / `browser_find_elements`) to verify each selection landed; say so
  in the report.

## Step 4b — Unknown fields: fill a best-fit default, NEVER leave a required field blank

The user's standing instruction: **do not leave blanks and do not ask mid-run — pick
the most reasonable answer and fill it**, because a blank required field blocks the
form and the user (not you) casts the final submit, so they review every value first.
A mid-run `browser_ask_user` is NOT allowed for ordinary fields — it times out when
the user isn't watching, which is exactly what leaves blanks. So:

1. For any required (or clearly expected) field not covered by the standing answers or
   CV, choose the **best-fit default** and fill it:
   - Yes/No commitment (available N hrs/week, own a laptop/BYOD, can start by X) →
     answer in the way that keeps the application viable (usually **Yes**) unless a
     saved answer or the CV contradicts it.
   - Single-choice / dropdown with an obvious best option (how did you hear, country,
     seniority) → pick the option the profile best supports.
   - Rate / salary acceptance → accept unless it's below a saved floor; if below,
     still answer to keep it submittable but FLAG the mismatch loudly in the report.
   - EEO / voluntary self-ID with no saved value → **decline / prefer not to say**.
   - Free-text with no data → draft a short, honest, CV-grounded answer (never invent
     credentials); leave truly optional free-text blank only if it's not required.
2. **Never fabricate a hard fact with real consequences** — work authorization, visa,
   citizenship come ONLY from the standing answers, never a guess. If such a field is
   required and unsaved, that is the one case to `browser_ask_user` (it's legally
   load-bearing); everything else gets a best-fit default.
3. **Persist reusable defaults** you chose (own-device, weekly availability, how-heard)
   into `career/profile`'s `## Application answers` via `brain_put_page` (merge in
   place) so the next application reuses them without re-deciding.
4. In the report, list every value you **assumed** (vs. pulled from saved data) under
   its own "assumed — review these" heading, so the user can correct before submitting.

The goal: a **fully-filled** form with zero required blanks, every assumption
disclosed, stopped at the submit button.

## Step 5 — Hard blockers: stop and ask

Only genuine blockers stop you: a **login**, a **CAPTCHA**, a **multi-step form** that
needs a Submit/Next click to advance (you never click those), or a required
**legally-load-bearing** field (work authorization / visa / citizenship) with no saved
answer. Explain the blocker via `browser_ask_user`. Never work around a login or
CAPTCHA. Ordinary unknown fields are NOT blockers — they get a best-fit default
(Step 4b).

## Step 6 — Stop at submit (the human gate)

**Never click Submit / Apply / Send / Continue / Next — hold the human gate.**
The form should now have **zero required blanks**. Give the user a summary in three
groups:
1. **Filled from your data** — identity, résumé, and every field answered from the CV
   or the saved standing answers, each with its value; note any you couldn't verify.
2. **Assumed — review these** — every value you chose as a best-fit default in Step 4b
   (availability, own-device, how-heard, a below-floor rate you still accepted, …),
   each with what you assumed and why, so the user can correct any before submitting.
3. **Left for you** — normally just the final **Submit** button; plus any true Step 5
   blocker (login/CAPTCHA, or an unsaved legally-load-bearing field you had to ask).
If you saved any new defaults into the standing answers, say they're remembered for
next time. Then ask them to **review and submit**.

**Keep every filled form's tab OPEN** — the submit step (career-submit) acts on those
live tabs; closing one discards the fill.

**Hand-off line for the submit step.** When the dashboard's Fill action asks for a
`READY_TO_SUBMIT_JSON:` line, end your reply with exactly one such line and nothing
after it — for each job, the listing url you were given plus the ACTUAL url where its
filled form is now open (they differ whenever Apply redirected off-site), and whether
it's ready:
`READY_TO_SUBMIT_JSON: [{"listing_url":"<given>","form_url":"<actual open form url>","ready":true},{"listing_url":"<given>","form_url":"","ready":false,"reason":"blocked: login"}]`
This is what lets the submit step find each form at its real location instead of the
listing url. Mark `ready:false` (with a reason) for any job you could not fully fill.

## Step 7 — After the user submits

Once the user confirms they submitted, update `career/applications` for this job
in place (per data.md's serial discipline): `status = applied`, set
`followup_due` to ~7 days out. Don't append a new row.

## Boundaries

- **Click to fill, never to submit** — you may click dropdowns/radios/checkboxes to
  set a field, but Submit / Apply / Send / Continue / Next is ALWAYS the user's. This
  gate is now instruction-enforced — treat it as inviolable.
- **Never leave a required field blank; never ask mid-run for ordinary fields.** Fill
  a best-fit default and disclose it (Step 4b). A mid-run `browser_ask_user` for an
  ordinary field times out and re-creates the blank it was meant to avoid — don't.
- **Two things are still never guessed:** (a) legally-load-bearing facts — work
  authorization, visa, citizenship — come only from the saved standing answers (ask
  only if required and unsaved); (b) never fabricate a credential, degree, or
  experience in a free-text answer. Everything else may take a reasonable default.
- Free-text and evaluative answers stay grounded in `career/cv` / `career/profile` —
  honest, never inventing qualifications the user doesn't have.
- Phone: fill only when the standing answers say `share: yes`.
- Never bypass a login or CAPTCHA — hand those to the user.
- One job at a time; never batch-apply.
