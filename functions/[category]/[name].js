import { onRequest as serveFile } from '../file/[id].js';
import { resolvePrettyPath } from '../utils/prettylink.js';

// Root-level pretty URL: https://example.com/bilibili/xxx.jpg
// The dashboard still returns `/file/...` for ordinary id/short links.
export async function onRequest(context) {
    const fileId = await resolvePrettyPath(context.env, context.params.category, context.params.name);
    if (!fileId) {
        return notFound();
    }

    return serveFile({
        ...context,
        params: { ...context.params, id: fileId },
    });
}

function notFound() {
    return new Response('Not found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    });
}
