import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCommandDraft, sanitizeName } from '../server/ai.js';

test('AI draft: fenced JSON is parsed, sanitized and renamed to avoid collisions', async () => {
  const res = await generateCommandDraft('greet new members', {
    existingNames: ['welcome'],
    ask: async () =>
      '```json\n{"name":"/Welcome","description":"Greets members","response":"Hello {user}, welcome!","ephemeral":true}\n```',
  });
  assert.equal(res.source, 'ai');
  assert.equal(res.draft.name, 'welcome_2');
  assert.equal(res.draft.description, 'Greets members');
  assert.equal(res.draft.response, 'Hello {user}, welcome!');
  assert.equal(res.draft.ephemeral, true);
});

test('AI draft falls back to a useful local draft when the AI service fails', async () => {
  const res = await generateCommandDraft('Make a /rules command only the caller can see and says: Be kind to everyone', {
    ask: async () => {
      throw new Error('AI rate limited');
    },
  });
  assert.equal(res.source, 'fallback');
  assert.equal(res.draft.name, 'rules');
  assert.match(res.draft.response, /Be kind to everyone/);
  assert.equal(res.draft.ephemeral, true);
  assert.match(res.note, /rate limited/);
});

test('AI draft rejects unusable model output and still smells like a command', async () => {
  const res = await generateCommandDraft('Make a /dice command for rolling dice', {
    ask: async () => 'not json at all',
  });
  assert.equal(res.source, 'fallback');
  assert.equal(res.draft.name, 'dice');
  assert.match(res.draft.response, /rolled|dice/i);
  assert.equal(sanitizeName('///My Command!!'), 'my_command');
});
