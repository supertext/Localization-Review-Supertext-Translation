import { guarded } from '@/lib/http';
import { readCallerV2 } from '@/lib/tenant';
import { translateTextV2 } from '@/lib/text-v2';

export const dynamic = 'force-dynamic';

/** `POST translate/ai/text`: see src/lib/text-v2.ts. */
export const POST = guarded('v2', async (req: Request) => {
  const caller = readCallerV2(req);
  if (caller instanceof Response) return caller;
  return translateTextV2(req, caller);
});
