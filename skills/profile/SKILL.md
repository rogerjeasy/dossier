---
name: profile
description: View or update the user's dossier master profile in plain language — add a new job, project, hackathon, skill or bullet, change dates, retire an entry, add translations — so future applications use it without re-explaining. Use when the user says things like "add my new job at X", "I now know Kubernetes", "mark my Acme job as ended", or "show my profile".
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

## Save answers from an application

After `apply`, the user may accept saving gap answers or new translations: spawn
profile-curator in mode `save-answers` with `APP`, then confirm the diff as above.
