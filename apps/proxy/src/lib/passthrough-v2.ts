/**
 * API v2 requests the review service passes to Supertext unchanged, with the integration's key:
 * the account and features (key checks), quotes, and the AI file endpoints. Files aren't kept in
 * the translation memory (see docs/DEVELOPER.md → How the proxy answers → API v2).
 */
import { problem, readBody } from './http';
import { recordIntegration, type IntegrationEvent } from './integrations';
import { markVerified, readCallerV2, touchTenant } from './tenant';
import { callV2, passThroughV2 } from './upstream-v2';

/** Upload cap for documents (Supertext's own limits apply after it). */
export const MAX_FILE_BYTES = 50_000_000;

export async function forwardV2(req: Request, path: string, event?: IntegrationEvent): Promise<Response> {
  const caller = readCallerV2(req);
  if (caller instanceof Response) return caller;
  let body: Uint8Array<ArrayBuffer> | null = null;
  if (req.method !== 'GET' && req.method !== 'DELETE') {
    body = await readBody(req, MAX_FILE_BYTES);
    if (body === null) return problem(413, 'payload_too_large', 'The request is too large.');
  }
  const query = new URL(req.url).search;
  let r;
  try {
    r = await callV2(path + query, caller.key, caller.userAgent, {
      method: req.method,
      body,
      contentType: req.headers.get('content-type'),
      idempotencyKey: req.headers.get('idempotency-key'),
    });
  } catch {
    return problem(502, 'upstream_unreachable', 'Supertext could not be reached.');
  }
  if (r.status >= 200 && r.status < 300) {
    markVerified(caller.tenant);
    if (event) {
      await touchTenant(caller);
      await recordIntegration(caller, event);
    }
  }
  return passThroughV2(r);
}

/** A route parameter as one path segment. */
export const segment = (id: string) => encodeURIComponent(id);
