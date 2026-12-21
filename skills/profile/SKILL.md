---
name: profile
description: View or update the user's dossier master profile in plain language — add a new job, project, hackathon, skill or bullet, change dates, retire an entry, add translations — so future applications use it without re-explaining. Use when the user says things like "add my new job at X", "I now know Kubernetes", "mark my Acme job as ended", "show my profile", "I'm changing careers", "I took a career break", or "can a recruiter verify my CV?".
---

# dossier: profile

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.
The profile is `WORKSPACE/profile/profile.yaml` (schema: `../../references/schemas.md`).

Preflight: `dossier doctor` — if `onboarding` is `no-workspace` or `no-profile`, there is
nothing to show or update yet: run the **setup** skill (platform.md §0). Then
`dossier github probe` — if it reports new or changed repos, mention them in one
line and offer the **sync** skill ("dossier sync") to turn them into profile entries.

## Show

"Show my profile" / "what's in my profile": `dossier profile summary`, then list entries of
the requested section with dates and status. Don't dump the YAML unless asked.

## Update

1. Restate the change in one line. If a fact needed for a correct entry is missing (dates,
   title, organisation, what they did), ask for it — briefly, all at once.
2. Spawn **profile-curator** in mode `update` with the user's words quoted (and any URL).
   It writes `profile.proposed.yaml` and a diff summary.
3. Show the user the diff in plain words. On "yes": move `profile.proposed.yaml` over
   `profile.yaml`, run `dossier profile validate`, append to `profile/CHANGELOG.md`
   (date + one line). On "no"/changes: adjust and repeat.

Rules: entries the user states themselves are `status: confirmed`. Never delete — retire with
`use: never`. Past application folders are never changed by profile updates.

## Career changers, returners, new graduates ("I'm switching careers", "I took a break")

`dossier segment detect --text` reads `preferences.yaml` `segment:` (`career-change`,
`returner`, `new-grad`, `standard`; a list is fine) or infers hints: target roles in
`goals.roles` from a different family than most of the dated experience (career change), no
ongoing entry for > 6 months (returner), a degree ending within a year (new grad). If a hint
fits and `segment` isn't set, ask once ("It looks like you're moving from teaching into data
roles — should I tailor for a career change?") and store the answer in `preferences.yaml`.
The apply skill then passes the segment to profile-matcher (career-change mode).

- **Career change.** Truthful translation only: past achievements reworded in the target
  field's vocabulary where the underlying fact matches, every line still cited to the
  profile. Never a title, years or a skill in the new field the profile doesn't have. Offer
  one "career change" summary line built from stored facts; it is used only once the user
  approves it.
- **Returners.** `dossier gaps --text` lists each timeline gap > 6 months with what the
  profile already holds for that period and truthful framings. The user decides what is
  shown. A break is recorded in `profile.yaml` as
  ```yaml
  career_breaks:
    - id: break-2024
      start: 2024-01
      end: 2024-09          # or present
      reason: { en: "Family care" }   # the user's own words, a few at most
  ```
  It is never rendered or counted as experience; it marks the gap as explained, and the
  letter or interview pack may mention it in the user's words. Recent courses, projects and
  volunteering they really did go into the profile as normal entries (with dates) so they
  can lead. Never invent activity to fill a gap.
- **New graduates.** Projects and hackathons as skills evidence; keep the degree prominent.

## Recurring gaps → upskill plan

"What should I learn?", "which skills keep blocking me?" → the **upskill** skill
(`dossier upskill --text`).

## Can a recruiter verify my CV? (before sending)

`dossier verify-pack "$APP" --text`: identity consistency (name, email, phone, city on CV,
letter, profile, LinkedIn export, GitHub account), every CV link with the existing
`dossier integrity "$APP" --links` result, projects with a public link or `private: true`,
CV dates vs the LinkedIn `Positions.csv` export in `imports/` (optional), and a credential
link or id for each certification (`credential_url` / `credential_id` on the entry). Show
the warnings with their fixes; fix profile data through the update flow above. It never
fetches anything itself: run the integrity link check first if links show "not checked".

## Save answers from an application

After `apply`, the user may accept saving gap answers or new translations: spawn
profile-curator in mode `save-answers` with `APP`, then confirm the diff as above.
