---
name: career-submit
description: >-
  Submit application forms that career-apply already filled. This is the ONE skill
  allowed to click a form's final Submit / Apply / Send button — a deliberate,
  irreversible, outward-facing action the user explicitly triggered. It submits ONLY
  forms that are already filled and open, verifies each submission actually went
  through, never re-fills-and-blindly-submits, stops on any login / CAPTCHA / error,
  and marks the tracker `applied`. Keeps career-apply's fill-only guarantee intact by
  living in a separate skill.
version: 0.1.0
tags:
  - career
  - apply
  - submit
dependencies:
  - career:conventions/rules.md
  - career:conventions/data.md
allowed_tools:
  - browser_navigate
  - browser_snapshot
  - browser_find_elements
  - browser_get_element
  - browser_click
  - browser_click_by_id
  - browser_ask_user
  - brain_get_page
  - brain_put_page
enabled: true
---

# /career-submit

Finish the job: click Submit on applications that **career-apply already filled**.
This skill — and only this skill — may click the final submit button. It is triggered
by the user's explicit "Submit selected" action, one deliberate step after they
reviewed the filled forms. Read `career:conventions/rules.md` and `data.md` first.

**You submit; you never fill from scratch.** If a form isn't already filled, you do
NOT fill it and submit — you report it back for the user to Fill + review first.
Submitting is irreversible and outward-facing: correctness and honesty matter more
than completing every job.

## Step 1 — For each job, find its filled form

Each job is given to you with the **actual form url** where career-apply left the
filled form open — this is frequently NOT the job's listing url (a LinkedIn/aggregator
"Apply" redirects to the employer's own site, e.g. an ashby/greenhouse/micro1 form). So
match the open tab by that **form url**, not the listing url. If no open tab matches the
form url — the tab was closed or navigated away — **do not silently re-open and
re-fill**; mark that job `needs re-fill` and move on. The user's review happened on that
filled tab; a lost tab means the review is void.

## Step 2 — Pre-submit sanity check (guard against submitting garbage)

Before clicking Submit, `browser_snapshot` / `browser_find_elements` and confirm:
- the identity fields (name, email) still hold values — an empty/reset form means the
  fill was lost; mark `needs re-fill`, don't submit;
- no **required** field is visibly empty or showing a "required" error;
- the page is the real application form, not a login wall, CAPTCHA, or error page.
If any check fails, stop for that job and report why — never submit a form you can't
confirm is complete.

## Step 3 — Submit

Click the form's final **Submit application / Submit / Apply / Send** button
(`browser_click` / `browser_click_by_id`). Click it once. If the form is multi-step
(a "Next" leads to more required fields), do NOT power through inventing answers —
stop and report it as `needs re-fill` (career-apply should have filled all steps).

## Step 4 — Verify the submission actually happened

A click is not a submission. Confirm success by re-reading the page: a confirmation
message ("Thank you for applying", "Application received"), a redirect to a
confirmation/URL, or the form being replaced. If instead you see validation errors, a
login prompt, or a CAPTCHA challenge, the submit did **not** go through — report it as
`blocked: <reason>` and do not retry blindly. Never assume success.

## Step 5 — Update the tracker

For each job that verifiably submitted, update `career/applications` in place (per
data.md's serial discipline): `status = applied`, `applied_date = today`,
`followup_due` ~7 days out. Don't append duplicate rows. Do not mark `applied` any job
that didn't verifiably submit.

## Step 6 — Report

Give the user a per-job result, grouped:
- **Submitted ✓** — job, and how you confirmed (the confirmation text / redirect seen).
- **Blocked** — job + reason (login, CAPTCHA, validation error), left un-submitted.
- **Needs re-fill** — job whose filled form was lost/closed; ask them to Fill it again.
Be exact about which applications actually went out — the user is trusting this count.

## Boundaries

- **Only submit already-filled, verified forms.** Never fill-from-scratch-then-submit;
  never invent an answer to get past a required field.
- **Verify every submission** — never report `applied` on an unconfirmed click.
- **Stop on login / CAPTCHA / error** — never work around them.
- Never submit a job career-apply flagged as blocked or a poor/again-review fit without
  the user having reviewed it.
- One job at a time; submit sequentially, never batch-fire browser actions.
