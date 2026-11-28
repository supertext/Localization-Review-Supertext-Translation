/**
 * Calls to Supertext's platform API (API v2, `https://api-platform.supertext.com/v1/`), or the v2
 * stand-in in tests, always with the integration's own key (`Authorization: Bearer …`). Answers
 * come back as they are (bytes, so translated DOCX or PDF files pass through intact).
 */
import { APP_VERSION } from './version';

export const LIVE_BASE_URL_V2 = 'https://api-platform.supertext.com/v1/';
const TIMEOUT_MS = 60_000;

export function baseUrlV2(): string {
  const url = process.env.SUPERTEXT_API_V2_URL || LIVE_BASE_URL_V2;
  return url.endsWith('/') ? url : `${url}/`;
}

export interface UpstreamV2Response {
  status: number;
  headers: Headers;
  body: Uint8Array<ArrayBuffer>;
}

/** Headers that are passed back to the integration. */
const PASSED_HEADERS = ['content-type', 'content-disposition', 'retry-after', 'www-authenticate', 'x-request-id'];

function userAgent(integration: string): string {
  return `${integration ? integration + ' ' : ''}supertext-review-proxy/${APP_VERSION}`.slice(0, 500);
}

export interface CallV2 {
  method?: string;
  body?: BodyInit | null;
  contentType?: string | null;
  /** Passed on when the integration sent it (human-review orders). */
  idempotencyKey?: string | null;
}

export async function callV2(path: string, key: string, ua: string, init: CallV2 = {}): Promise<UpstreamV2Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json, application/problem+json',
    'User-Agent': userAgent(ua),
  };
  if (init.contentType) headers['Content-Type'] = init.contentType;
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
  const res = await fetch(baseUrlV2() + path, {
    method: init.method ?? 'GET',
    body: init.body ?? null,
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'error',
  });
  return { status: res.status, headers: res.headers, body: new Uint8Array(await res.arrayBuffer()) };
}

/** The upstream answer as the proxy's answer, unchanged. */
export function passThroughV2(r: UpstreamV2Response): Response {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  for (const name of PASSED_HEADERS) {
    const value = r.headers.get(name);
    if (value) headers[name] = value;
  }
  // 204/304 must not carry a body.
  const body = r.status === 204 || r.status === 304 ? null : r.body;
  return new Response(body, { status: r.status, headers });
}

export function textOf(r: UpstreamV2Response): string {
  return new TextDecoder().decode(r.body);
}
