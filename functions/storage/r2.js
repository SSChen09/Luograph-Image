// Keys are prefixed so /file/[id] can route an id to this provider without a
// KV metadata lookup — R2 files stay servable even when KV is not bound.
const R2_ID_PREFIX = 'r2-';

export const r2Provider = {
    key: 'r2',

    validateConfig(env) {
        if (!env.img_r2) {
            throw new Error('Missing required R2 bucket binding: img_r2');
        }
    },

    async upload(env, file, { fileExtension }) {
        const extension = sanitizeExtension(fileExtension);
        const id = `${R2_ID_PREFIX}${randomHex(16)}${extension ? '.' + extension : ''}`;

        await env.img_r2.put(id, await file.arrayBuffer(), {
            httpMetadata: {
                contentType: file.type || 'application/octet-stream',
            },
        });

        return { id };
    },

    // R2 deletes are idempotent: a key that does not exist still resolves, so
    // callers must have checked ownership against KV metadata first.
    async deleteFile(env, fileId) {
        if (!env.img_r2) {
            return { ok: false, error: 'R2 bucket binding (img_r2) is not configured' };
        }

        if (!r2Provider.ownsId(fileId)) {
            return { ok: false, error: 'Not an R2 file id' };
        }

        try {
            await env.img_r2.delete(fileId);
            return { ok: true };
        } catch (error) {
            console.error('R2 delete error:', error.message);
            return { ok: false, error: error.message };
        }
    },

    async fetchFile(env, request, url, fileId) {
        if (!env.img_r2) {
            return new Response('R2 bucket binding (img_r2) is not configured', { status: 500 });
        }

        const range = request.headers.get('Range');
        const object = await env.img_r2.get(fileId, range ? { range: request.headers } : undefined);
        if (!object) {
            return new Response('Not Found', { status: 404 });
        }

        const headers = new Headers();
        if (typeof object.writeHttpMetadata === 'function') {
            object.writeHttpMetadata(headers);
        }
        if (object.httpEtag) {
            headers.set('ETag', object.httpEtag);
        }
        headers.set('Accept-Ranges', 'bytes');

        let status = 200;
        if (object.range && typeof object.range.offset === 'number' && typeof object.range.length === 'number') {
            const start = object.range.offset;
            const end = start + object.range.length - 1;
            headers.set('Content-Range', `bytes ${start}-${end}/${object.size}`);
            headers.set('Content-Length', String(object.range.length));
            status = 206;
        } else if (typeof object.size === 'number') {
            headers.set('Content-Length', String(object.size));
        }

        return new Response(object.body, { status, headers });
    },

    ownsId(fileId) {
        return typeof fileId === 'string' && fileId.startsWith(R2_ID_PREFIX);
    },
};

function sanitizeExtension(extension) {
    const cleaned = String(extension || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return cleaned.slice(0, 10);
}

function randomHex(byteLength) {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
