import 'server-only';
import { HttpError } from '@/lib/http/errors';
import { safeFetch, SafeFetchError } from '@/lib/net/safeFetch';
import type { AiProvider } from '@/lib/types';
import { MODEL_ID } from './config';

// v0.4/v0.7: fixed hosts, safeFetch S1b, redirect:'error', 10 s, 256 KB (1 MB for web search: results carry citations).
const BASE: Record<AiProvider, string> = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com' };
const OPTS = { redirect: 'error', timeoutMs: 10_000, maxBytes: 256 * 1024 } as const;
const WEB_SEARCH_MAX_BYTES = 1024 * 1024;
const MAX_MODELS = 200;

const unavailable = () => new HttpError('ai_unavailable', 503, 'AI is unavailable');

/** One provider call. Logs only a reason code or status, never the key, request or response body. */
async function call(p: AiProvider, path: string, key: string, payload?: unknown, maxBytes: number = OPTS.maxBytes, signal?: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> =
    p === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${key}` };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await safeFetch(`${BASE[p]}${path}`, {
      ...OPTS,
      maxBytes,
      ...(signal ? { signal } : {}),
      method: payload === undefined ? 'GET' : 'POST',
      headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  } catch (e) {
    console.warn(`ai: ${p} request failed (${e instanceof SafeFetchError ? e.reason : 'error'})`);
    throw unavailable();
  }
  if (!res.ok) {
    console.warn(`ai: ${p} answered ${res.status}`);
    throw unavailable();
  }
  try {
    return await res.json();
  } catch {
    console.warn(`ai: ${p} sent invalid JSON`);
    throw unavailable();
  }
}

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === 'object') : []);
const strs = (v: unknown[]): string[] => v.filter((x): x is string => typeof x === 'string');

/**
 * Text, every URL the provider's web search cited or returned (`urls`, discovery), and only the search-result URLs
 * (`results`: Anthropic `web_search_tool_result`, OpenAI `web_search_call.action.sources`), never text citations.
 */
function parse(p: AiProvider, json: unknown): { text: string; urls: string[]; results: string[] } {
  const j = (json ?? {}) as Json;
  const text: string[] = [];
  const urls: unknown[] = [];
  const results: unknown[] = [];
  if (p === 'anthropic') {
    for (const b of list(j.content)) {
      if (b.type === 'text' && typeof b.text === 'string') {
        text.push(b.text);
        urls.push(...list(b.citations).map((c) => c.url));
      } else if (b.type === 'web_search_tool_result') {
        const found = list(b.content).map((r) => r.url);
        urls.push(...found);
        results.push(...found);
      }
    }
  } else {
    for (const item of list(j.output)) {
      if (item.type === 'message') {
        for (const part of list(item.content)) {
          if (part.type !== 'output_text' || typeof part.text !== 'string') continue;
          text.push(part.text);
          urls.push(...list(part.annotations).filter((a) => a.type === 'url_citation').map((a) => a.url));
        }
      } else if (item.type === 'web_search_call') {
        const found = list((item.action as Json | undefined)?.sources).map((s) => s.url);
        urls.push(...found);
        results.push(...found);
      }
    }
  }
  return { text: text.join(''), urls: strs(urls), results: strs(results) };
}

/** A no-tools, no-streaming completion: fixed system prompt + one user message. */
export async function complete(p: AiProvider, key: string, model: string, system: string, user: string, maxTokens: number): Promise<string> {
  const payload =
    p === 'anthropic'
      ? { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }
      : { model, instructions: system, input: user, max_output_tokens: maxTokens, store: false };
  return parse(p, await call(p, p === 'anthropic' ? '/v1/messages' : '/v1/responses', key, payload)).text;
}

/** One turn with the provider's built-in web search (v0.8 discovery). */
export async function webSearch(p: AiProvider, key: string, model: string, system: string, user: string, maxTokens: number): Promise<{ text: string; urls: string[] }> {
  const payload =
    p === 'anthropic'
      ? { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }], tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] }
      : { model, instructions: system, input: user, max_output_tokens: maxTokens, store: false, tools: [{ type: 'web_search' }], max_tool_calls: 3 };
  return parse(p, await call(p, p === 'anthropic' ? '/v1/messages' : '/v1/responses', key, payload, WEB_SEARCH_MAX_BYTES));
}

/**
 * The models this key can use (`GET /v1/models`), validated, deduped, sorted and capped.
 * @throws HttpError 503 `ai_unavailable` on any provider failure.
 */
export async function listModels(p: AiProvider, key: string): Promise<string[]> {
  const json = (await call(p, p === 'anthropic' ? '/v1/models?limit=1000' : '/v1/models', key)) as Json;
  const ids = strs(list(json.data).map((m) => m.id)).filter((id) => MODEL_ID.test(id));
  return [...new Set(ids)].sort().slice(0, MAX_MODELS);
}

/** A function tool we run server-side (read-only). `schema` is a strict JSON Schema object (OpenAI `strict: true` rules). */
export type AgentTool = { name: string; description: string; schema: Record<string, unknown> };
/** One function call the model asked for; `input` is untrusted and validated by the dispatcher. */
export type ToolCall = { id: string; name: string; input: unknown };
/** Provider-shaped running conversation (Anthropic `messages` / OpenAI Responses `input` items), opaque to callers. */
export type Conversation = { p: AiProvider; system: string; tools: AgentTool[]; items: unknown[] };

/** Starts a tool-using conversation: fixed system prompt + one user message. */
export function startConversation(p: AiProvider, system: string, user: string, tools: AgentTool[]): Conversation {
  return { p, system, tools, items: [{ role: 'user', content: user }] };
}

/**
 * One model turn with our function tools plus the provider's built-in web search (≤3 searches per turn).
 * Appends the model's output to `conv` verbatim (Anthropic content blocks / OpenAI output items, incl. encrypted reasoning).
 * `urls` = this turn's web-search result URLs only (the agent's page-check allow-list; text citations excluded).
 * `paused` = Anthropic `pause_turn` (a long server-tool turn; call again without adding anything).
 * @throws HttpError 503 `ai_unavailable` on any provider failure.
 */
export async function agentTurn(
  key: string, model: string, conv: Conversation, maxTokens: number, signal?: AbortSignal,
): Promise<{ calls: ToolCall[]; text: string; urls: string[]; paused: boolean }> {
  const { p, system, tools } = conv;
  const payload =
    p === 'anthropic'
      ? {
          model, max_tokens: maxTokens, system, messages: conv.items,
          tools: [...tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })), { type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        }
      : {
          model, instructions: system, input: conv.items, max_output_tokens: maxTokens, store: false, include: ['reasoning.encrypted_content', 'web_search_call.action.sources'],
          tools: [...tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: true })), { type: 'web_search' }],
          max_tool_calls: 3,
        };
  const j = ((await call(p, p === 'anthropic' ? '/v1/messages' : '/v1/responses', key, payload, WEB_SEARCH_MAX_BYTES, signal)) ?? {}) as Json;
  const calls: ToolCall[] = [];
  if (p === 'anthropic') {
    const content = list(j.content);
    conv.items.push({ role: 'assistant', content });
    for (const b of content) if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') calls.push({ id: b.id, name: b.name, input: b.input });
    const { text, results } = parse(p, j);
    return { calls, text, urls: results, paused: j.stop_reason === 'pause_turn' };
  }
  const output = list(j.output);
  conv.items.push(...output);
  for (const it of output) {
    if (it.type !== 'function_call' || typeof it.call_id !== 'string' || typeof it.name !== 'string') continue;
    let input: unknown = null;
    try {
      input = JSON.parse(typeof it.arguments === 'string' ? it.arguments : 'null');
    } catch {
      // bad JSON: the dispatcher rejects null input
    }
    calls.push({ id: it.call_id, name: it.name, input });
  }
  const { text, results } = parse(p, j);
  return { calls, text, urls: results, paused: false };
}

/** Appends our tool results (already wrapped as untrusted data) for the calls of the last turn. */
export function addToolResults(conv: Conversation, results: { id: string; content: string }[]): void {
  if (conv.p === 'anthropic') conv.items.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) });
  else conv.items.push(...results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.content })));
}
