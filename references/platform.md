# Running dossier on Claude Code and on Codex

The skills are orchestrators. They do three platform-specific things: find the plugin root,
spawn specialist agents, and ask the user questions. Everything else is identical.

## 0. First run — no profile yet

dossier ships with **no profile**: each user builds their own, privately, in their own
workspace. Before any skill other than **setup** does real work, run
`node "$DOSSIER_ROOT/scripts/dossier.mjs" doctor` and read `onboarding`:

- `no-workspace` or `no-profile` → say in one line that dossier needs their profile first
  ("it takes about 5–10 minutes, from your CV or a few questions"), then run the **setup**
  skill and, once it finishes, continue with what they originally asked.
- `review` → their profile exists but nothing is confirmed yet (only confirmed entries are
  ever used): offer to finish the fact review (setup skill, step 6) before continuing.
- `ready` → carry on.

Any CLI error that says "no profile yet" or "No dossier workspace configured" means the
same thing: run setup.

## 1. Plugin root and CLI

`DOSSIER_ROOT` = the directory two levels above the SKILL.md you are reading
(`<DOSSIER_ROOT>/skills/<skill>/SKILL.md`). The CLI is:

```bash
node "$DOSSIER_ROOT/scripts/dossier.mjs" <command>
```

Run `node "$DOSSIER_ROOT/scripts/dossier.mjs" paths` once at the start to print the plugin
root, config and workspace. Commands print JSON; read it, don't guess.

## 2. Spawning agents

Agent briefs live in `<DOSSIER_ROOT>/agents/<name>.md`. Every spawn gets a **brief** written
by the orchestrator (never "see above"). Template:

```
DOSSIER_ROOT: <abs path>
APP: <abs path of the application folder>     (omit for profile work)
WORKSPACE: <abs path>
Task: <one sentence>
Inputs: <files to read, abs paths>
Output: <file to write, abs path> — schema in <DOSSIER_ROOT>/references/schemas.md#<section>
Budget: <lines, for writers>
Rules: <DOSSIER_ROOT>/references/writing-rules.md (+ others relevant)
Context: <anything the user said that matters, quoted>
Return: a 3–6 line summary + any open questions for the user (agents never ask them directly).
```

### Claude Code

Use the Agent tool with `subagent_type: "dossier:<name>"` (e.g. `dossier:job-analyst`).
Launch independent agents in **one message** so they run in parallel.

### Codex

Requires multi-agent support (`[features] multi_agent = true` in `~/.codex/config.toml`).
Setup installs role files with `dossier.mjs install-codex-agents` (→ `~/.codex/agents/dossier_<name>.toml`).

- If the role exists: `spawn_agent` with `agent_type: "dossier_<name>"`, `fork_turns: "none"`,
  and the brief as the message.
- If it doesn't: `spawn_agent` with `fork_turns: "none"` and start the message with
  "Read <DOSSIER_ROOT>/agents/<name>.md and follow it exactly." followed by the brief.
- Always set `model` and `reasoning_effort` explicitly when you set either (see your spawn
  allowlist). Use `wait_agent` with long timeouts (5–10 min) when idle; do not poll.

### No sub-agent support (fallback)

Run each agent's steps yourself, sequentially, by reading its `agents/<name>.md` and
following it with the same brief. Keep the same files — the pipeline must produce the same
artifacts either way.

## 3. Asking the user

Only the orchestrator talks to the user. Batch questions; ask once per stage.

**In the user's language.** Talk, ask and report in the language the user writes in, or in
`ui_language` from `preferences.yaml` (en, fr, de, it) when they haven't written yet. Questions,
option labels, summaries and hand-overs included; file names, commands and quoted posting text
stay as they are. The browser pages (preview, job board) follow `ui_language` too and have a
language switcher. This is separate from the documents' language, which is chosen per
application.

- **Claude Code:** `AskUserQuestion` (max 4 questions per call, 2–4 options each, an
  "Other" free-text answer is always available; mark the recommended option first with
  "(Recommended)"). Use several calls in a row if more than 4 questions are needed.
- **Codex:** `request_user_input` if available; otherwise print one numbered list of all
  questions (with the recommended answer for each) and end your turn — continue when the user
  replies.

## 4. Browser fallback for job pages

The plugin ships a Playwright MCP server (`.mcp.json`, server name `playwright`). In Claude
Code its tools appear as `mcp__plugin_dossier_playwright__browser_*`; in Codex as the
`playwright` server's `browser_*` tools. If the user already has another Playwright server,
either is fine. Never log in, never type credentials, never submit forms.

**When a site refuses.** A page that answers "too many requests" (HTTP 429) or shows an
anti-robot check ("Just a moment…", "Checking your browser", a captcha) is the site saying
no to automated reading. Stop there: don't reload it in a loop, don't switch to another
browser or tool to get past it, never solve or work around the check. Tell the user in one
line, in their language, that the site is limiting automated reading (not a fault on their
side), and offer what still works: retry later (`dossier scout retry` for a scout), or they
open the page themselves and paste the posting's text or link.

A second server, `playwright-visible` (same package, without `--headless`), opens a browser
window the user can see. Only the **fill** skill uses it: the user reviews the filled form
there and presses Submit themselves. Reading job pages always goes through the headless one.
