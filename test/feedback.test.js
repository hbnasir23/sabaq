import { describe, it, expect } from 'vitest';
import { checks, createFeedback, templateFeedback } from '../src/ai/feedback.js';
import { fakeLlm } from './helpers.js';

const q = { kind: 'mcq', prompt: 'At 9 am?', options: ['A) Good night', 'B) Good morning'], answer: 'B' };

describe('feedback checks', () => {
  it('requires the correct answer when the learner was wrong', () => {
    expect(checks('Nice try, keep going!', { question: q, correct: false })).toContain('missing_correct_answer');
    expect(checks('Nice try! The answer is "Good morning".', { question: q, correct: false })).toEqual([]);
  });

  it('rejects harsh words and long messages', () => {
    expect(checks('That is wrong.', { question: q, correct: true })).toContain('harsh_word');
    expect(checks('x'.repeat(300), { question: q, correct: true })).toContain('too_long');
  });
});

describe('createFeedback', () => {
  it('uses the LLM message when it passes the checks', async () => {
    const fb = createFeedback({ llm: fakeLlm({ feedback: () => ({ message: 'Lovely! Use it before noon.' }) }) });
    expect(await fb({ question: q, answer: 'b', correct: true })).toEqual({ message: 'Lovely! Use it before noon.', source: 'llm' });
  });

  it('replaces an LLM message that breaks a rule with the template', async () => {
    const fb = createFeedback({ llm: fakeLlm({ feedback: () => ({ message: 'Wrong, try harder.' }) }) });
    const out = await fb({ question: q, answer: 'a', correct: false });
    expect(out.source).toBe('template');
    expect(out.rejected).toEqual(expect.arrayContaining(['harsh_word', 'missing_correct_answer']));
    expect(out.message).toBe(templateFeedback({ question: q, correct: false }));
    expect(out.message).toContain('Good morning');
  });

  it('works with no LLM configured', async () => {
    const out = await createFeedback({ llm: null })({ question: q, answer: 'b', correct: true });
    expect(out.source).toBe('template');
  });
});
