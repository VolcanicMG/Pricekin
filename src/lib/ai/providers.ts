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
async function call(p: AiProvider, path: string, key: string, payload?: unknown, maxBytes: number = OPTS.maxBytes): Promise<unknown> {
  const headers: Record<string, string> =
    p === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${key}` };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await safeFetch(`${BASE[p]}${path}`, {
      ...OPTS,
      maxBytes,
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

/** Text, plus every URL the provider's web search cited or returned (Anthropic Messages / OpenAI Responses). */
function parse(p: AiProvider, json: unknown): { text: string; urls: string[] } {
  const j = (json ?? {}) as Json;
  const text: string[] = [];
  const urls: unknown[] = [];
  if (p === 'anthropic') {
    for (const b of list(j.content)) {
      if (b.type === 'text' && typeof b.text === 'string') {
        text.push(b.text);
        urls.push(...list(b.citations).map((c) => c.url));
      } else if (b.type === 'web_search_tool_result') urls.push(...list(b.content).map((r) => r.url));
    }
  } else {
    for (const item of list(j.output)) {
      if (item.type === 'message') {
        for (const part of list(item.content)) {
          if (part.type !== 'output_text' || typeof part.text !== 'string') continue;
          text.push(part.text);
          urls.push(...list(part.annotations).filter((a) => a.type === 'url_citation').map((a) => a.url));
        }
      } else if (item.type === 'web_search_call') urls.push(...list((item.action as Json | undefined)?.sources).map((s) => s.url));
    }
  }
  return { text: text.join(''), urls: strs(urls) };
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
