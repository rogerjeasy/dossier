// `dossier practice …` and `dossier debrief …` — interview practice sessions with
// deterministic answer checks, and round-by-round debriefs (feature 7). Command module.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, readYaml, expandHome, today } from '../lib/util.mjs';
import { loadProfile, profilePaths, loadPreferences } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { interviewFacts } from './track.mjs';
import {
  MODES, buildQuestions, allQuestions, scoreAnswer, startSession, readSession, logAnswer, listSessions,
  practiceSummary, summaryText, addDebrief, listDebriefs, markPromiseDone, truthSources,
} from '../lib/practice.mjs';

export const help = `  practice start APP [--mode ${MODES.join('|')}] [--n 6] [--lang L]
                                 pick the questions (must-haves weighted, weak ones first)
                                 → APP/practice/<date>-<n>.json
  practice questions APP [--mode M] [--n N]
                                 the same list without writing a session
  practice score APP --question-id ID (--answer-file F | --answer "…") [--session S]
                                 checks one answer: STAR cues, I-vs-we, numbers + tools, truth
                                 vs profile, must-have terms, CV-line consistency, length, filler
  practice log APP --session S --question-id ID (--answer-file F | --answer "…")
                                 score + store the answer in the session
  practice summary APP [--text]  trends across sessions, must-haves that stay weak, story to fix
  practice list APP              sessions of an application
  debrief APP --round N [--on YYYY-MM-DD] [--file notes.md] [--json F] [--format F]
          [--interviewers "A (role); B"] [--questions "…; …"] [--went-well "…"]
          [--went-badly "…"] [--promises "send code sample; …"] [--story-ideas "…"]
                                 record a real interview round → APP/debriefs/round-N.md + .json
  debrief APP --round N --done <n|text>
                                 mark a promise kept
  debrief list APP               the rounds recorded so far`;

function flagsAndPos(args) {
  const { flags, pos } = parseFlags(args);
  for (const k of ['text']) if (typeof flags[k] === 'string') { pos.push(flags[k]); flags[k] = true; }
  return { flags, pos };
}

const str = (v) => (typeof v === 'string' ? v : null);
// A CLI list: "a; b; c" (the structured --json file keeps its own arrays as they are).
const split = (v) => (typeof v === 'string' ? v.split(/;\s*/).map((x) => x.trim()).filter(Boolean) : []);

function context(dir) {
  const ws = workspaceDir();
  const profile = loadProfile(ws);
  const prefs = loadPreferences(ws);
  const sp = path.join(profilePaths(ws).dir, 'stories.yaml');
  const stories = fs.existsSync(sp) ? readYaml(sp) : null;
  const job = readJsonIf(path.join(dir, 'job.json'));
  const match = readJsonIf(path.join(dir, 'match.json'));
  const answers = readJsonIf(path.join(dir, 'answers.json')) ?? {};
  const jobMd = path.join(dir, 'job.md');
  const jobText = fs.existsSync(jobMd) ? fs.readFileSync(jobMd, 'utf8') : '';
  const facts = interviewFacts({ app: dir, profile, prefs, stories });
  return { ws, profile, prefs, stories, job, match, answers, jobText, facts };
}

function readAnswer(flags) {
  if (typeof flags['answer-file'] === 'string') {
    const p = path.resolve(expandHome(flags['answer-file']));
    if (!fs.existsSync(p)) throw new UserError(`answer file not found: ${p}`);
    return fs.readFileSync(p, 'utf8');
  }
  if (typeof flags.answer === 'string') return flags.answer;
  throw new UserError('give the answer: --answer-file F or --answer "…"');
}

function resolveQuestion(ctx, dir, flags) {
  const id = str(flags['question-id']);
  if (!id) throw new UserError('--question-id ID is required (see `dossier practice questions APP`)');
  if (str(flags.session)) {
    const { data } = readSession(dir, flags.session);
    const q = data.questions?.find((x) => x.id === id);
    if (!q) throw new UserError(`question ${id} is not in session ${flags.session}`);
    return { q, mode: data.mode };
  }
  const q = allQuestions({ facts: ctx.facts, job: ctx.job, match: ctx.match, stories: ctx.stories, lang: str(flags.lang) })
    .find((x) => x.id === id);
  if (!q) throw new UserError(`unknown question id ${id} (see \`dossier practice questions APP\`)`);
  return { q, mode: null };
}

function score(ctx, q, answer, mode, lang) {
  return scoreAnswer({
    answer, question: q, profile: ctx.profile, job: ctx.job, jobText: ctx.jobText, mode, lang,
    sources: truthSources({ prefs: ctx.prefs, answers: ctx.answers, profile: ctx.profile }),
  });
}

export const commands = {
  practice(args) {
    const [sub, ...rest] = args;
    const { flags, pos } = flagsAndPos(rest);
    const dir = appDir(pos[0]);
    if (sub === 'list') {
      return out({ app: dir, sessions: listSessions(dir).map((s) => ({ id: s.id, mode: s.data?.mode, questions: s.data?.questions?.length ?? 0, answered: s.data?.answers?.length ?? 0, path: s.path })) });
    }
    if (sub === 'summary') {
      const ws = workspaceDir();
      const sp = path.join(profilePaths(ws).dir, 'stories.yaml');
      const r = practiceSummary(dir, { job: readJsonIf(path.join(dir, 'job.json')), stories: fs.existsSync(sp) ? readYaml(sp) : null, lang: readJsonIf(path.join(dir, 'selection.json'))?.lang ?? 'en' });
      return out(flags.text ? summaryText(r) : r);
    }
    const ctx = context(dir);
    if (sub === 'start' || sub === 'questions') {
      const mode = str(flags.mode) ?? 'mixed';
      const questions = buildQuestions({ facts: ctx.facts, job: ctx.job, match: ctx.match, stories: ctx.stories,
        history: listSessions(dir), mode, n: Number(flags.n ?? 6), lang: str(flags.lang) });
      if (sub === 'questions') return out({ app: dir, mode, questions });
      const s = startSession(dir, { questions, mode, lang: questions[0]?.lang ?? ctx.facts.lang });
      return out({
        written: s.path, session: s.session.id, mode, time_limit_sec: s.session.time_limit_sec, questions,
        rules: [
          'Ask one question at a time; wait for the whole answer; then run `practice log` and give back the checks and at most 3 improvements.',
          mode === 'ai-interviewer'
            ? 'AI-interviewer mode: tell the user to answer within 2 minutes, keep follow-ups neutral, give feedback only after the last question.'
            : 'Use one adaptive follow-up (score.follow_up) before moving on.',
          'No overall grade. No scoring of voice, face, emotion or personality.',
        ],
      });
    }
    if (sub === 'score') {
      const { q, mode } = resolveQuestion(ctx, dir, flags);
      return out(score(ctx, q, readAnswer(flags), mode, str(flags.lang)));
    }
    if (sub === 'log') {
      if (!str(flags.session)) throw new UserError('--session S is required (from `practice start`)');
      const { q, mode } = resolveQuestion(ctx, dir, flags);
      const answer = readAnswer(flags);
      const sc = score(ctx, q, answer, mode, str(flags.lang));
      const r = logAnswer(dir, flags.session, { question_id: q.id, answer, score: sc });
      return out({ session: flags.session, logged: r.path, attempt: r.attempt, ...sc });
    }
    throw new UserError('practice start|questions|score|log|summary|list APP');
  },

  debrief(args) {
    const { flags, pos } = flagsAndPos(args);
    if (pos[0] === 'list') {
      const dir = appDir(pos[1]);
      return out({ app: dir, rounds: listDebriefs(dir).map(({ round, path: p, data }) => ({
        round, on: data.on ?? null, format: data.format ?? null, interviewers: (data.interviewers ?? []).map((i) => i.name),
        questions: data.questions?.length ?? 0, open_promises: (data.promises ?? []).filter((x) => !x.done).map((x) => x.text),
        story_ideas: data.story_ideas?.length ?? 0, md: p.replace(/\.json$/, '.md'),
      })) });
    }
    const dir = appDir(pos[0]);
    if (flags.round == null || flags.round === true) throw new UserError('--round N is required');
    if (str(flags.done)) {
      const d = markPromiseDone(dir, flags.round, flags.done);
      return out({ app: dir, round: d.round, promises: d.promises });
    }
    let notes = null;
    if (str(flags.file)) {
      const p = path.resolve(expandHome(flags.file));
      if (!fs.existsSync(p)) throw new UserError(`notes file not found: ${p}`);
      notes = fs.readFileSync(p, 'utf8');
    }
    let structured = {};
    if (str(flags.json)) {
      const p = path.resolve(expandHome(flags.json));
      structured = readJsonIf(p);
      if (!structured || typeof structured !== 'object') throw new UserError(`--json: not a JSON object: ${p}`);
    }
    const job = readJsonIf(path.join(dir, 'job.json')) ?? {};
    const r = addDebrief(dir, {
      ...structured,
      round: flags.round, on: str(flags.on) ?? structured.on ?? null, format: str(flags.format) ?? structured.format ?? null,
      notes: notes ?? structured.notes ?? null, company: job.company ?? null, role: job.role ?? null, at: today(),
      interviewers: [...(structured.interviewers ?? []), ...split(flags.interviewers)],
      questions: [...(structured.questions ?? []), ...split(flags.questions)],
      went_well: [...(structured.went_well ?? []), ...split(flags['went-well'])],
      went_badly: [...(structured.went_badly ?? []), ...split(flags['went-badly'])],
      promises: [...(structured.promises ?? []), ...split(flags.promises)],
      story_ideas: [...(structured.story_ideas ?? []), ...split(flags['story-ideas'])],
    });
    const d = r.debrief;
    out({
      written: { md: r.md, json: r.json }, round: d.round, on: d.on,
      counts: { questions: d.questions.length, went_well: d.went_well.length, went_badly: d.went_badly.length, promises: d.promises.length, story_ideas: d.story_ideas.length },
      open_promises: d.promises.filter((p) => !p.done).map((p) => p.text),
      interviewers: d.interviewers,
      next: [
        d.interviewers.length ? `add the interviewers as contacts: dossier contact APP add --name "…" --role "…" (once the user says yes)` : null,
        d.promises.some((p) => !p.done) ? 'open promises go into the thank-you / follow-up draft; mark them kept with --done' : null,
        d.story_ideas.length ? 'story ideas → interview-coach drafts them in profile/stories.yaml (status: draft)' : null,
        'the next round\'s pack reads APP/debriefs/ (interview skill)',
      ].filter(Boolean),
    });
  },
};
