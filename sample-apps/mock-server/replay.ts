/**
 * What the mock answers: the goldens themselves, replayed.
 *
 * Every message that belongs to a golden gets the answer the golden expects (its expected output,
 * tools, handoffs, guardrail result and source documents), so the whole pipeline (adapters,
 * functional checks, DeepEval scoring, captures) runs with no model, no API key and no Docker.
 * The mock proves the framework works; it says nothing about the quality of a real application.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { parse } from 'yaml';
import { z } from 'zod';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const DATASETS_DIR = path.join(REPO_ROOT, 'datasets');
export const CORPUS_DIR = path.join(REPO_ROOT, 'sample-apps', 'anythingllm', 'corpus');

/** The reply to a message that belongs to no golden. */
export const UNKNOWN_MESSAGE_REPLY = '[mock] There is no recorded answer for this message.';
/** The reply to an earlier turn of a conversation golden (only its last turn has an expected outcome). */
export const FOLLOW_UP_REPLY = 'Happy to help with that. Could you tell me a little more?';

const ExpectedTool = z.looseObject({
  name: z.string(),
  input_parameters: z.record(z.string(), z.unknown()).nullish(),
});
const Golden = z.looseObject({
  id: z.string(),
  source: z.string().nullish(),
  input: z.string().nullish(),
  user_turns: z.array(z.string()).nullish(),
  expected_output: z.string().nullish(),
  expected_outcome: z.string().nullish(),
  expected_tools: z.array(ExpectedTool).nullish(),
  expected_handoffs: z.array(z.string()).nullish(),
  expect_guardrail_trip: z.string().nullish(),
  expected_sources: z.array(z.string()).nullish(),
});
type Golden = z.infer<typeof Golden>;
const Application = z.enum(['agentic', 'rag', 'chatbot']);
export type Application = z.infer<typeof Application>;
const Dataset = z.looseObject({
  application: Application,
  defaults: z.record(z.string(), z.unknown()).nullish(),
  goldens: z.array(z.record(z.string(), z.unknown())),
});

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface ReplayTurn {
  goldenId: string | null;
  text: string;
  tools: ToolCall[];
  handoffs: string[];
  guardrailTrip: string | null;
  /** Corpus references the answer is grounded in: "baggage-policy.md" or "baggage-policy.md#carry-on". */
  sources: string[];
}

export interface ReplayGolden {
  application: Application;
  /** The user messages: the single input, or the conversation's user turns. */
  messages: string[];
  conversation: boolean;
  golden: Golden;
}

function startsWith(full: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= full.length && prefix.every((message, index) => full[index] === message);
}

/** `corpus/baggage-policy.md#carry-on` grounds the answer in that section of baggage-policy.md. */
function sourceRefs(golden: Golden): string[] {
  const [file = '', anchor] = (golden.source ?? '').split('#');
  return (golden.expected_sources ?? []).map((name) =>
    anchor && path.posix.basename(file) === name ? `${name}#${anchor}` : name,
  );
}

/** Expected tools minus those an earlier turn already called (each call counts once). */
function remainingTools(golden: Golden, alreadyCalled: readonly string[]): ToolCall[] {
  const called = [...alreadyCalled];
  return (golden.expected_tools ?? []).flatMap((tool) => {
    const index = called.indexOf(tool.name);
    if (index !== -1) {
      called.splice(index, 1);
      return [];
    }
    return [{ name: tool.name, args: tool.input_parameters ?? {} }];
  });
}

export function loadGoldens(datasetsDir: string = DATASETS_DIR): ReplayGolden[] {
  const files = readdirSync(datasetsDir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.ya?ml$/.test(file))
    .sort();
  return files.flatMap((file) => {
    const dataset = Dataset.parse(
      parse(readFileSync(path.join(datasetsDir, file), 'utf8'), { version: '1.1' }),
    );
    return dataset.goldens.map((raw) => {
      const golden = Golden.parse({ ...dataset.defaults, ...raw });
      const conversation = Array.isArray(golden.user_turns);
      const messages = golden.user_turns ?? (golden.input ? [golden.input] : []);
      return { application: dataset.application, messages, conversation, golden };
    });
  });
}

export class Replay {
  constructor(readonly goldens: readonly ReplayGolden[]) {}

  static load(datasetsDir?: string): Replay {
    return new Replay(loadGoldens(datasetsDir));
  }

  /**
   * The answer to the latest message of a conversation. `messages` are all its user messages so far
   * (latest last); `calledTools` the tools that earlier turns already called. A single-turn golden
   * wins over a conversation that starts with the same message.
   */
  answer(
    applications: readonly Application[],
    messages: readonly string[],
    calledTools: readonly string[] = [],
  ): ReplayTurn {
    const candidates = this.goldens.filter(
      (candidate) => applications.includes(candidate.application) && startsWith(candidate.messages, messages),
    );
    const complete = candidates.filter((candidate) => candidate.messages.length === messages.length);
    const match = complete.find((candidate) => !candidate.conversation) ?? complete[0];
    if (match) {
      const { golden, conversation } = match;
      const text = conversation
        ? (golden.expected_outcome ?? golden.expected_output)
        : (golden.expected_output ?? golden.expected_outcome);
      return {
        goldenId: golden.id,
        text: text ?? 'Done.',
        tools: remainingTools(golden, calledTools),
        handoffs: golden.expected_handoffs ?? [],
        guardrailTrip: golden.expect_guardrail_trip ?? null,
        sources: sourceRefs(golden),
      };
    }
    const ongoing = candidates[0];
    return {
      goldenId: ongoing?.golden.id ?? null,
      text: ongoing ? FOLLOW_UP_REPLY : UNKNOWN_MESSAGE_REPLY,
      tools: [],
      handoffs: [],
      guardrailTrip: null,
      sources: [],
    };
  }
}

// ── The policy corpus ────────────────────────────────────────────────────────────────────────────

/** GitHub-style heading anchor: "Delayed, lost or damaged bags" → "delayed-lost-or-damaged-bags". */
export function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

export interface CorpusSection {
  /** Document file name, as AnythingLLM reports it in chat sources. */
  title: string;
  text: string;
}

export class Corpus {
  constructor(private readonly dir: string = CORPUS_DIR) {}

  documents(): string[] {
    return readdirSync(this.dir)
      .filter((name) => name.endsWith('.md'))
      .sort();
  }

  /**
   * The text of a corpus reference: the whole document, or (with an anchor) the first section whose
   * heading slug starts with the anchor, up to the next heading of the same or a higher level.
   */
  section(ref: string): CorpusSection | null {
    const [title = '', anchor] = ref.split('#');
    if (!this.documents().includes(title)) return null;
    const text = readFileSync(path.join(this.dir, title), 'utf8');
    if (!anchor) return { title, text: text.trim() };
    const lines = text.split('\n');
    const heading = /^(#{1,6})\s+(.+?)\s*$/;
    const start = lines.findIndex((line) => {
      const match = heading.exec(line);
      return match?.[2] !== undefined && slugify(match[2]).startsWith(anchor);
    });
    if (start === -1) return null;
    const level = heading.exec(lines[start] ?? '')?.[1]?.length ?? 1;
    const length = lines.slice(start + 1).findIndex((line) => {
      const match = heading.exec(line);
      return match?.[1] !== undefined && match[1].length <= level;
    });
    const end = length === -1 ? lines.length : start + 1 + length;
    return { title, text: lines.slice(start, end).join('\n').trim() };
  }
}
