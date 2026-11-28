import { guarded } from '@/lib/http';
import { forwardV2 } from '@/lib/passthrough-v2';

export const dynamic = 'force-dynamic';

/** `POST translate/ai/file/quote`: passed through. */
export const POST = guarded('v2', async (req: Request) => forwardV2(req, 'translate/ai/file/quote'));
