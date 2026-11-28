import { guarded } from '@/lib/http';
import { forwardV2, segment } from '@/lib/passthrough-v2';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** `GET translate/ai/file/{id}/translation`: passed through (the document as Supertext sends it). */
export const GET = guarded('v2', async (req: Request, { params }: Params) => forwardV2(req, `translate/ai/file/${segment((await params).id)}/translation`));
