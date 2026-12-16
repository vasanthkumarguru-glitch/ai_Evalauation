/**
 * Server-sent events, parsed from a complete `text/event-stream` body
 * (https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation).
 *
 * Playwright hands us the whole body once the stream has ended, so a pull parser is not needed.
 */

export interface SseEvent {
  event: string;
  data: string;
  id: string | null;
}

/** Parses an event stream into its events. Comments and unknown fields are ignored. */
export function parseSse(body: string): SseEvent[] {
  const events: SseEvent[] = [];
  let data: string[] = [];
  let event = '';
  let id: string | null = null;

  const dispatch = (): void => {
    if (data.length > 0) events.push({ event: event || 'message', data: data.join('\n'), id });
    data = [];
    event = '';
  };

  for (const line of body.split(/\r\n|\r|\n/)) {
    if (line === '') {
      dispatch();
      continue;
    }
    if (line.startsWith(':')) continue; // comment, e.g. a keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
    else if (field === 'id') id = value;
  }
  dispatch(); // a last event that is not followed by a blank line
  return events;
}

/** The JSON payload of every event. Events whose data is not JSON (e.g. `[DONE]`) are skipped. */
export function parseSseJson(body: string): unknown[] {
  return parseSse(body).flatMap((event) => {
    try {
      return [JSON.parse(event.data) as unknown];
    } catch {
      return [];
    }
  });
}
