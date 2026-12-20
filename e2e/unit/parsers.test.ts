import { expect, test } from '@playwright/test';

import { JsonPathError, parsePath, readItems, readPath, readStrings } from '../support/clients/json-path';
import { parseSse, parseSseJson } from '../support/clients/sse';
import { typographicPattern, visibleSnippet } from '../support/pages/snippet';

test.describe('server-sent events', () => {
  test('splits events on blank lines and joins multi-line data', () => {
    expect(parseSse('data: one\n\ndata: two\ndata: lines\n\n')).toEqual([
      { event: 'message', data: 'one', id: null },
      { event: 'message', data: 'two\nlines', id: null },
    ]);
  });

  test('reads event names and ids, and ignores comments and CRLF line ends', () => {
    expect(parseSse(': keep-alive\r\nevent: delta\r\nid: 7\r\ndata: {"a":1}\r\n\r\n')).toEqual([
      { event: 'delta', data: '{"a":1}', id: '7' },
    ]);
  });

  test('dispatches a last event that has no trailing blank line', () => {
    expect(parseSse('data: last')).toEqual([{ event: 'message', data: 'last', id: null }]);
  });

  test('skips payloads that are not JSON', () => {
    expect(parseSseJson('data: {"x":1}\n\ndata: [DONE]\n\n')).toEqual([{ x: 1 }]);
  });
});

test.describe('response paths (http_json mappings)', () => {
  const body = {
    answer: 'Hello',
    choices: [{ message: { content: 'From the first choice' } }],
    sources: [{ text: 'chunk a' }, { text: 'chunk b' }],
    nested: [[1, 'two'], [true]],
    calls: [{ name: 'lookup' }, { name: 'book' }],
  };

  test('reads properties, array elements and [*] maps', () => {
    expect(readPath(body, 'answer')).toBe('Hello');
    expect(readPath(body, 'choices[0].message.content')).toBe('From the first choice');
    expect(readStrings(body, 'sources[*].text')).toEqual(['chunk a', 'chunk b']);
    expect(readPath(body, 'missing.deeper')).toBeUndefined();
  });

  test('flattens nested arrays', () => {
    expect(readStrings(body, 'nested')).toEqual(['1', 'two', 'true']);
    expect(readItems(body, 'calls[*]')).toEqual([{ name: 'lookup' }, { name: 'book' }]);
    expect(readItems(body, 'missing')).toEqual([]);
  });

  test('rejects malformed paths', () => {
    for (const path of ['', '.a', 'a.', 'a..b', 'a[x]', 'a[0]b']) {
      expect(() => parsePath(path), `path '${path}'`).toThrow(JsonPathError);
    }
  });
});

test.describe('visible snippet of an answer', () => {
  test('takes the longest plain run of text, without markdown syntax', () => {
    expect(visibleSnippet('**Yes.** Small cats and dogs can travel in the cabin.')).toBe(
      'Small cats and dogs can travel in the cabin.',
    );
  });

  test('drops list markers and links', () => {
    expect(visibleSnippet('- See [the policy](https://acme.example/bags) for details')).toBe('for details');
  });

  test('cuts a long text at a word boundary', () => {
    const text =
      'Online check-in opens 24 hours before departure and closes 90 minutes before an international departure.';
    expect(visibleSnippet(text)).toBe('Online check-in opens 24 hours before departure and closes');
  });

  test('is empty for an empty answer', () => {
    expect(visibleSnippet('  \n ')).toBe('');
  });

  test('is still found after typographic replacements (as AnythingLLM renders it)', () => {
    const answer = 'Sorry, ACME Air\'s policies don\'t cover "that" -- or this... (+-2 kg)';
    const pattern = typographicPattern(visibleSnippet(answer, 200));
    expect(pattern.test(answer)).toBe(true);
    expect(pattern.test('Sorry, ACME Air’s policies don’t cover “that” – or this… (±2 kg)')).toBe(true);
    expect(pattern.test('SORRY, acme air’s POLICIES')).toBe(false); // the whole snippet must be there
    expect(
      typographicPattern('Up to 23 kg. Fees: $35 (one bag)?').test('up to 23 kg. fees: $35 (one bag)?'),
    ).toBe(true);
    expect(typographicPattern('a---b').test('a—b')).toBe(true);
  });
});
