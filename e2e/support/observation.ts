/**
 * Plays a golden through a chat session and records what the application did, in the shape the
 * eval service scores: a single-turn case for a golden with `input`, a conversation for `user_turns`.
 */
import type { ChatSession, Exchange } from './clients/types';
import type { Golden } from './config';
import type { ConversationCase, SingleTurnCase, TurnIn } from './eval-api.types';

export interface Observation {
  goldenId: string;
  case: SingleTurnCase | ConversationCase;
  exchanges: Exchange[];
}

/** The user messages of a golden: its single input, or the user turns of its conversation. */
export function userMessages(golden: Golden): string[] {
  if (golden.user_turns !== null) return [...golden.user_turns];
  if (golden.input !== null) return [golden.input];
  throw new Error(`golden '${golden.id}' has neither input nor user_turns`);
}

export function toObservation(golden: Golden, exchanges: readonly Exchange[]): Observation {
  const [first, ...rest] = exchanges;
  if (first === undefined) throw new Error(`golden '${golden.id}': no exchange was recorded`);
  if (golden.user_turns === null) {
    if (rest.length > 0)
      throw new Error(`golden '${golden.id}' is single-turn but ${exchanges.length} messages were sent`);
    return {
      goldenId: golden.id,
      exchanges: [first],
      case: {
        kind: 'single_turn',
        input: first.input,
        actual_output: first.output,
        retrieval_context: first.retrievalContext,
        tools_called: first.toolsCalled,
        latency_ms: first.latencyMs,
      },
    };
  }
  const turns = (exchange: Exchange): [TurnIn, TurnIn] => [
    { role: 'user', content: exchange.input, retrieval_context: null, tools_called: null, latency_ms: null },
    {
      role: 'assistant',
      content: exchange.output,
      retrieval_context: exchange.retrievalContext,
      tools_called: exchange.toolsCalled,
      latency_ms: exchange.latencyMs,
    },
  ];
  return {
    goldenId: golden.id,
    exchanges: [...exchanges],
    case: { kind: 'conversation', turns: [...turns(first), ...rest.flatMap(turns)] },
  };
}

/** Sends the golden's messages in order (one conversation) and returns the observation. */
export async function observe(golden: Golden, session: ChatSession): Promise<Observation> {
  const exchanges: Exchange[] = [];
  for (const message of userMessages(golden)) exchanges.push(await session.send(message));
  return toObservation(golden, exchanges);
}
