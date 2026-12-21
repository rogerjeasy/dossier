---
name: upskill
description: Turn the must-haves the user keeps missing into a short, honest learning plan — "what should I learn?", "which skills keep blocking me?", "upskill plan", "why don't I fit these roles?" — from the gaps job-screener and profile-matcher already recorded across scouted roles and applications, ranked by how many roles each gap blocks. Never invents course links; every plan ends in evidence the user can add to their profile.
---

# dossier: upskill

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

One posting's gaps say little; the same gap across 20 roles is a learning signal. This skill
reads what dossier already knows — job-screener verdicts in every scout
(`scouts/*/screen/*.json`) and profile-matcher's `match.json` in every application — and
never re-screens anything.

1. `dossier upskill --text` (and the JSON without `--text` for details). `--min 1` when
   there are fewer than ~10 screened roles. Nothing screened yet → say so and offer a scout
   of a company they like (scout skill).
2. Read the ranking: `unlocks` = roles where this is the **only** open must-have (the best
   return on effort), then roles where it is `missing`, then `partial`. `in_profile: true`
   means the user already lists the skill but no entry shows it: that's an **evidence gap**,
   and the fix is a project or a bullet, not a course. `other` holds what no course fixes
   quickly (years, degree, language level, work authorisation): name them honestly, once.
3. **Write the plan** for the top 3 learnable gaps (fewer if that's all there is), ≤ 15 lines:
   - the gap, the roles it blocks (2–3 examples from `examples`), and whether it's a skill gap
     or an evidence gap;
   - a concrete, small proof to build (a project, a contribution, a certificate only where
     the postings ask for one), sized in hours or weeks the user can judge;
   - what to add to the profile when it's done (profile skill), so the next CV can use it.
   Learning resources: name official docs or well-known free sources generically ("the
   official Kubernetes tutorials"). Never invent a course name, price or link. If you search
   the web for resources, cite every link you give, and say when you didn't check one.
4. Offer, don't push: "Want me to add a 'learning' note to your profile so we track it?"
   (a `notes/` file, sync skill). Never mark a skill as learned; the user says when.

Rules: no "apply more" nudges, no ranking of the user against others, no guessing at what a
recruiter "really" wants beyond the recorded must-haves. A gap is a fact about the postings,
not a judgement of the user.
