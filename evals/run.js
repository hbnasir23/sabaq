// AI eval suite. Measures the two LLM features on fixed, labelled data:
//   1. grading:  accuracy, precision, recall, and FALSE-ACCEPT rate (marking a wrong answer right is
//                the costly error: the learner never gets corrected), broken down by category.
//   2. feedback: share of generated messages passing the same code checks used in production,
//                plus an LLM-as-judge score for tone/clarity (1-5).
// Compares the production pipeline against a rules-only baseline, writes evals/results/latest.json,
// and exits 1 if a threshold is missed, so CI blocks a prompt/model change that makes things worse.
//
//   npm run eval                 # LLM pipeline (needs GEMINI_API_KEY) + rules baseline
//   npm run eval -- --rules-only # baseline only, no API calls (what CI runs without a key)

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { COURSE } from '../src/db/seed.js';
import { createGrader } from '../src/bot/grader.js';
import { createFeedback, checks } from '../src/ai/feedback.js';
import { createGemini } from '../src/ai/gemini.js';
import { loadConfig } from '../src/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const THRESHOLDS = { accuracy: 0.9, falseAcceptRate: 0.05, feedbackPassRate: 0.9, feedbackJudgeAvg: 4.0 };
const rulesOnly = process.argv.includes('--rules-only');
const PACE_MS = Number(process.env.EVAL_PACE_MS ?? 4500); // ~13 requests/min: under the free-tier limit

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function questionFor(ref) {
  const l = COURSE.lessons[ref.lesson - 1];
  const q = l.questions[ref.position - 1];
  return { id: `${ref.lesson}.${ref.position}`, ...q, accepted: q.accepted ?? [] };
}

async function evalGrading(grade, data, { paced }) {
  const rows = [];
  for (const c of data.cases) {
    const q = questionFor(data.questions[c.q]);
    const t0 = performance.now();
    const g = await grade(q, c.answer);
    const ms = performance.now() - t0;
    const got = g.unclear ? false : g.correct; // an unclear reply never counts as correct
    rows.push({ ...c, got, gradedBy: g.gradedBy ?? 'unclear', ok: got === c.expect, ms: Math.round(ms) });
    if (paced && g.gradedBy === 'llm') await sleep(PACE_MS);
  }
  return summarizeGrading(rows);
}

function summarizeGrading(rows) {
  const tp = rows.filter((r) => r.expect && r.got).length;
  const fp = rows.filter((r) => !r.expect && r.got).length;
  const fn = rows.filter((r) => r.expect && !r.got).length;
  const negatives = rows.filter((r) => !r.expect).length;
  const byCategory = {};
  for (const r of rows) {
    const b = (byCategory[r.category] ??= { n: 0, ok: 0 });
    b.n += 1;
    b.ok += r.ok ? 1 : 0;
  }
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    n: rows.length,
    accuracy: round(rows.filter((r) => r.ok).length / rows.length),
    precision: round(tp / (tp + fp || 1)),
    recall: round(tp / (tp + fn || 1)),
    falseAcceptRate: round(fp / (negatives || 1)),
    latencyMs: { p50: ms[Math.floor(ms.length * 0.5)], p95: ms[Math.floor(ms.length * 0.95)] },
    gradedBy: count(rows.map((r) => r.gradedBy)),
    byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, `${v.ok}/${v.n}`])),
    failures: rows.filter((r) => !r.ok).map(({ q, answer, expect, got, category }) => ({ q, answer, expect, got, category })),
  };
}

const JUDGE = `You review feedback messages that an English tutor bot sent to beginner learners on WhatsApp.
Score the message from 1 to 5: 5 = kind, clear, simple words, correct; 3 = acceptable but unclear or cold; 1 = harsh, confusing or factually wrong.
Return JSON {"score": integer 1-5, "issue": short string or ""}.`;

async function evalFeedback(llm, data) {
  const feedback = createFeedback({ llm });
  const judgeSchema = z.object({ score: z.number().int().min(1).max(5), issue: z.string().max(200) });
  // One correct and one incorrect sample per question, using real answers from the grading set.
  const samples = [];
  for (const key of Object.keys(data.questions)) {
    const q = questionFor(data.questions[key]);
    const right = data.cases.find((c) => c.q === key && c.expect);
    const wrong = data.cases.find((c) => c.q === key && !c.expect && c.category === 'wrong');
    for (const c of [right, wrong].filter(Boolean)) samples.push({ question: q, answer: c.answer, correct: c.expect });
  }
  for (const q of COURSE.lessons.flatMap((l) => l.questions).filter((q) => q.kind === 'mcq')) {
    samples.push({ question: q, answer: 'A', correct: q.answer === 'A' });
  }

  const rows = [];
  for (const s of samples) {
    const out = await feedback(s);
    await sleep(PACE_MS);
    const problems = checks(out.message, s);
    let judged = null;
    try {
      judged = await llm.json({
        task: 'judge',
        system: JUDGE,
        prompt: `Question: ${s.question.prompt}\nLearner was ${s.correct ? 'correct' : 'incorrect'}.\nBot message: ${out.message}`,
        schema: judgeSchema,
      });
    } catch {
      /* judge failure is reported as null */
    }
    await sleep(PACE_MS);
    rows.push({ prompt: s.question.prompt, correct: s.correct, message: out.message, source: out.source, rejected: out.rejected ?? [], problems, judge: judged });
  }
  const scores = rows.map((r) => r.judge?.score).filter(Boolean);
  return {
    n: rows.length,
    // Pass = the LLM's own message was used (not replaced by the template) and passes checks.
    passRate: round(rows.filter((r) => r.source === 'llm' && !r.problems.length).length / rows.length),
    templateFallbacks: rows.filter((r) => r.source === 'template').length,
    judgeAvg: scores.length ? round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    samples: rows,
  };
}

function gate(r) {
  const fails = [];
  const g = r.llm?.grading;
  if (g?.llmErrors) fails.push(`${g.llmErrors} LLM calls failed (infrastructure), so the quality numbers are not trustworthy: rerun`);
  if (g) {
    if (g.accuracy < THRESHOLDS.accuracy) fails.push(`grading accuracy ${g.accuracy} < ${THRESHOLDS.accuracy}`);
    if (g.falseAcceptRate > THRESHOLDS.falseAcceptRate) fails.push(`false-accept rate ${g.falseAcceptRate} > ${THRESHOLDS.falseAcceptRate}`);
  }
  const f = r.llm?.feedback;
  if (f) {
    if (f.passRate < THRESHOLDS.feedbackPassRate) fails.push(`feedback pass rate ${f.passRate} < ${THRESHOLDS.feedbackPassRate}`);
    if (f.judgeAvg !== null && f.judgeAvg < THRESHOLDS.feedbackJudgeAvg) fails.push(`feedback judge avg ${f.judgeAvg} < ${THRESHOLDS.feedbackJudgeAvg}`);
  }
  // The rules baseline must never accept a wrong answer, whatever its recall.
  if (r.baseline.grading.falseAcceptRate > 0) fails.push(`baseline false-accept rate ${r.baseline.grading.falseAcceptRate} > 0`);
  return fails;
}

const round = (x) => Math.round(x * 1000) / 1000;
const count = (xs) => xs.reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});

async function main() {
  const data = JSON.parse(await readFile(path.join(here, 'datasets', 'grading.json'), 'utf8'));
  const cfg = loadConfig();
  const report = { ranAt: new Date().toISOString(), thresholds: THRESHOLDS };

  report.baseline = { grading: await evalGrading(createGrader({ llm: null }), data, { paced: false }) };

  const llm = rulesOnly ? null : createGemini({ ...cfg.llm, retries: 4 });
  if (llm) {
    report.model = llm.model;
    report.llm = { grading: await evalGrading(createGrader({ llm }), data, { paced: true }) };
    // In LLM mode a 'fallback' grade means the API call failed (rate limit, timeout, bad JSON).
    // That is an infrastructure problem, not a grading-quality result, so it is reported separately.
    report.llm.grading.llmErrors = report.llm.grading.gradedBy.fallback ?? 0;
    report.llm.feedback = await evalFeedback(llm, data);
  } else {
    report.note = 'LLM evals skipped (no GEMINI_API_KEY or --rules-only)';
  }

  report.failedThresholds = gate(report);
  await mkdir(path.join(here, 'results'), { recursive: true });
  const json = JSON.stringify(report, null, 2);
  await writeFile(path.join(here, 'results', 'latest.json'), json);
  if (llm) await writeFile(path.join(here, 'results', `${report.ranAt.slice(0, 10)}-${llm.model}.json`), json);

  const line = (name, g) =>
    `${name.padEnd(9)} acc ${g.accuracy}  prec ${g.precision}  recall ${g.recall}  false-accept ${g.falseAcceptRate}  p50 ${g.latencyMs.p50}ms`;
  console.log(line('rules', report.baseline.grading));
  if (report.llm) {
    console.log(line('llm', report.llm.grading) + `  llm errors ${report.llm.grading.llmErrors}`);
    console.log(`feedback  pass ${report.llm.feedback.passRate}  judge ${report.llm.feedback.judgeAvg}/5  template fallbacks ${report.llm.feedback.templateFallbacks}`);
    for (const f of report.llm.grading.failures) console.log(`  miss [${f.category}] ${f.q}: "${f.answer}" expected ${f.expect} got ${f.got}`);
  }
  if (report.failedThresholds.length) {
    console.error(`FAILED: ${report.failedThresholds.join('; ')}`);
    process.exit(1);
  }
  console.log('all thresholds met');
}

await main();
