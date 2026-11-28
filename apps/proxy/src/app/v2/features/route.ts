import { guarded } from '@/lib/http';
import { forwardV2 } from '@/lib/passthrough-v2';

export const dynamic = 'force-dynamic';

/** `GET features`: passed through to Supertext (cost-free). */
export const GET = guarded('v2', async (req: Request) => forwardV2(req, 'features'));
