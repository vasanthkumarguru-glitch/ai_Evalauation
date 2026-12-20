/**
 * A short, distinctive piece of an answer that a chat UI renders verbatim: the longest run of plain
 * text in its first lines, without markdown syntax, list markers or links. Used for the web-first
 * check that an answer is shown, whatever markdown formatting the UI applies around it.
 */
export function visibleSnippet(text: string, maxLength = 60): string {
  const segments = text
    .split('\n')
    .slice(0, 12)
    .map((line) => line.replace(/https?:\/\/\S+/g, ' ').replace(/^\s*(?:[-*+>]|\d+[.)]|#{1,6})\s+/, ''))
    .flatMap((line) => line.split(/[*_`~|[\]()<>#\\]/))
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const longest = segments.reduce((best, segment) => (segment.length > best.length ? segment : best), '');
  if (longest.length <= maxLength) return longest;
  const cut = longest.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace >= maxLength / 2 ? cut.slice(0, lastSpace) : cut).trim();
}

/**
 * A case-insensitive pattern that finds `snippet` in rendered text, also after the typographic
 * replacements markdown renderers apply (AnythingLLM's markdown-it runs with `typographer: true`):
 * curly quotes and apostrophes, en and em dashes, the ellipsis character and ±.
 */
export function typographicPattern(snippet: string): RegExp {
  const source = snippet
    .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    .replace(/\\\.\\\.\\\./g, '(?:\\.\\.\\.|…)')
    .replace(/---/g, '(?:---|—)')
    .replace(/(?<![-|])--(?![-|])/g, '(?:--|–)')
    .replace(/\\\+-/g, '(?:\\+-|±)')
    .replace(/'/g, "['‘’]")
    .replace(/"/g, '["“”]');
  return new RegExp(source, 'i');
}
