import { onRequest as serveFile } from '../[id].js';
import { resolvePrettyPath } from '../../utils/prettylink.js';

// Prefixed alias for deployments that prefer every image under /file/:
// https://example.com/file/bilibili/xxx.jpg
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
