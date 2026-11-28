import { guarded } from '@/lib/http';
import { forwardV2 } from '@/lib/passthrough-v2';

export const dynamic = 'force-dynamic';

/** `POST translate/ai/text/quote`: passed through (Supertext's price for the whole request). */
export const POST = guarded('v2', async (req: Request) => forwardV2(req, 'translate/ai/text/quote'));
