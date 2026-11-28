/**
 * `POST translate/ai/text` of API v2, answered by the proxy: every text is looked up in the
 * translation memory; only the texts it doesn't know go to Supertext (one request, in the same
 * order), and the answer has a translation for every text in the integration's order, with
 * reviewers' corrections where there are any.
 *
 * Plain texts (`tag_handling` none or omitted) are stored as escaped HTML, so reviewers see and
 * correct them like any other segment, and are served back as plain text. HTML texts
 * (`tag_handling` html) are stored and served as they are, like the segments of a v1 document.
 * A body the proxy doesn't understand (or `tag_handling` xml) goes to Supertext unchanged, so its
 * validation errors reach the integration as they are.
 *
 * See docs/DEVELOPER.md → How the proxy answers → API v2.
 */
import { decodeEntities, escapeHtml, isBlankSegment, isSafeSegmentContent } from '@supertext-review/shared';
import { json, problem, readBody } from './http';
import { recordIntegration } from './integrations';
import { countHits, segmentKeyV2, servedTranslations, storeAiResults, type AiResult, type PairScope } from './memory';
import { markVerified, recentlyVerified, touchTenant, type Caller } from './tenant';
import { callV2, passThroughV2, textOf, type UpstreamV2Response } from './upstream-v2';

/** Request body cap: 10,000 characters of text (Supertext's limit) are far below it even fully escaped. */
export const MAX_TEXT_BODY_BYTES = 1_000_000;

interface TextRequest {
  text: string[];
  target_lang: string;
  source_lang?: string;
  politeness?: string;
  glossary?: Record<string, string>;
  tag_handling?: string;
}

/** The parsed body, or null when the proxy should leave it to Supertext. */
export function parseTextRequest(value: unknown): TextRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.text) || v.text.length === 0 || v.text.length > 1000 || !v.text.every((t) => typeof t === 'string')) return null;
  if (typeof v.target_lang !== 'string' || v.target_lang === '' || v.target_lang.length > 100) return null;
  if (v.source_lang !== undefined && v.source_lang !== null && (typeof v.source_lang !== 'string' || v.source_lang.length > 100)) return null;
  if (v.politeness !== undefined && v.politeness !== null && !['default', 'more', 'less'].includes(v.politeness as string)) return null;
  if (v.tag_handling !== undefined && v.tag_handling !== null && !['none', 'html'].includes(v.tag_handling as string)) return null;
  if (v.glossary !== undefined && v.glossary !== null) {
    if (typeof v.glossary !== 'object' || Array.isArray(v.glossary)) return null;
    if (!Object.values(v.glossary as object).every((t) => typeof t === 'string')) return null;
  }
  if ((v.text as string[]).some((t) => t.includes('\u0000'))) return null;
  return v as unknown as TextRequest;
}

/** Upstream call that never throws: network failures become 502 in the problem shape. */
async function tryUpstream(fn: () => Promise<UpstreamV2Response>): Promise<UpstreamV2Response | Response> {
  try {
    return await fn();
  } catch {
    return problem(502, 'upstream_unreachable', 'Supertext could not be reached.');
  }
}

/**
 * Makes sure Supertext still accepts the key before answering from the memory alone
 * (`GET account`, cost-free). Returns an error response to pass on, or null.
 */
export async function verifyKeyV2(caller: Caller): Promise<Response | null> {
  if (recentlyVerified(caller.tenant)) return null;
  const r = await tryUpstream(() => callV2('account', caller.key, caller.userAgent));
  if (r instanceof Response) return r;
  if (r.status === 200) {
    markVerified(caller.tenant);
    return null;
  }
  return passThroughV2(r);
}

/** A stored translation as the text to answer: HTML as it is; for plain texts the text it encodes. */
function servedText(stored: string, html: boolean): string | undefined {
  if (html) return isSafeSegmentContent(stored) ? stored : undefined;
  // Plain sources have no tags, so neither may their translations (checkCorrection keeps the source's markup).
  return stored.includes('<') ? undefined : decodeEntities(stored);
}

export async function translateTextV2(req: Request, caller: Caller): Promise<Response> {
  const raw = await readBody(req, MAX_TEXT_BODY_BYTES);
  if (raw === null) return problem(413, 'payload_too_large', 'The request is too large.');
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    parsed = null;
  }
  const request = parseTextRequest(parsed);
  if (!request) {
    // Not something the memory can answer: Supertext decides (and validates) as usual.
    const r = await tryUpstream(() => callV2('translate/ai/text', caller.key, caller.userAgent, { method: 'POST', body: raw, contentType: 'application/json' }));
    return r instanceof Response ? r : passThroughV2(r);
  }

  const html = request.tag_handling === 'html';
  const politeness = request.politeness === 'more' || request.politeness === 'less' ? request.politeness : '';
  const scope: PairScope = { tenant: caller.tenant, sourceLang: request.source_lang ?? '', targetLang: request.target_lang, politeness };
  const glossary = request.glossary && Object.keys(request.glossary).length > 0 ? request.glossary : null;
  const sources = request.text.map((t) => (html ? t : escapeHtml(t)));
  const keys = sources.map((s) => (isBlankSegment(s) ? null : segmentKeyV2(scope, s, glossary)));
  const known = await servedTranslations(keys.flatMap((k) => (k ? [k] : [])));

  const answers: (string | undefined)[] = request.text.map((t, i) => {
    const key = keys[i];
    if (!key) return t; // blank: as it is, like Supertext
    const stored = known.get(key);
    return stored === undefined ? undefined : servedText(stored, html);
  });
  const missing = answers.flatMap((a, i) => (a === undefined ? [i] : []));

  let detected: string | null = null;
  let enforced: Record<string, unknown> = {};
  let requestId: string | null = null;
  if (missing.length === 0) {
    const refused = await verifyKeyV2(caller);
    if (refused) return refused;
  } else {
    const body = JSON.stringify({ ...request, text: missing.map((i) => request.text[i]!) });
    const r = await tryUpstream(() => callV2('translate/ai/text', caller.key, caller.userAgent, { method: 'POST', body, contentType: 'application/json' }));
    if (r instanceof Response) return r;
    if (r.status !== 200) return passThroughV2(r);
    let answer: { translated_text?: unknown; detected_source_lang?: unknown; enforced_terms?: unknown; request_id?: unknown };
    try {
      answer = JSON.parse(textOf(r)) as typeof answer;
    } catch {
      return problem(502, 'upstream_invalid_answer', 'Supertext sent an answer the review service could not read.');
    }
    const translated = answer.translated_text;
    if (!Array.isArray(translated) || translated.length !== missing.length || !translated.every((t) => typeof t === 'string')) {
      return problem(502, 'upstream_invalid_answer', 'Supertext sent an answer the review service could not read.');
    }
    markVerified(caller.tenant);
    detected = typeof answer.detected_source_lang === 'string' ? answer.detected_source_lang : null;
    if (answer.enforced_terms && typeof answer.enforced_terms === 'object' && !Array.isArray(answer.enforced_terms)) {
      enforced = answer.enforced_terms as Record<string, unknown>;
    }
    requestId = typeof answer.request_id === 'string' ? answer.request_id : null;

    const results: AiResult[] = [];
    missing.forEach((index, j) => {
      const ai = translated[j] as string;
      answers[index] = ai;
      const stored = html ? ai : escapeHtml(ai);
      // Only store what can be served back safely.
      if (!isBlankSegment(stored) && isSafeSegmentContent(stored)) results.push({ key: keys[index]!, sourceHtml: sources[index]!, aiHtml: stored });
    });
    await storeAiResults(scope, results, caller.userAgent);
  }

  const fromMemory = keys.flatMap((k, i) => (k && !missing.includes(i) ? [k] : []));
  await touchTenant(caller);
  await recordIntegration(caller, missing.length === 0 ? 'memory_answer' : 'upload');
  await countHits(fromMemory, caller.userAgent);
  return json(200, { request_id: requestId, detected_source_lang: detected, translated_text: answers, enforced_terms: enforced });
}
