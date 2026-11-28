import { guarded } from '@/lib/http';
import { forwardV2 } from '@/lib/passthrough-v2';

export const dynamic = 'force-dynamic';

/** `GET account`: passed through to Supertext (cost-free; the plugins' API key check). */
export const GET = guarded('v2', async (req: Request) => forwardV2(req, 'account', 'key_check'));
