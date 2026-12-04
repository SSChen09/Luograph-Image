// Pretty links map "<category>/<file name>" to a real file id. They live in the
// same KV namespace as short links but use a different prefix, so the dashboard
// can keep hiding every internal bookkeeping entry with isInternalKey().
const PRETTY_KEY_PREFIX = 'path:';
const MAX_ALLOCATION_ATTEMPTS = 20;

export function categoryPathSegment(name) {
    const cleaned = String(name == null ? '' : name)
        .normalize('NFKC')
        .trim()
        .replace(/^#+/, '')
        .replace(/[\u0000-\u001F\u007F/\\?#%]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/[^\p{L}\p{N}._-]+/gu, '')
        .replace(/-+/g, '-')
        .replace(/^[._-]+|[._-]+$/g, '');

    return cleaned || 'category';
}

export function filePathSegment(fileName) {
    const base = String(fileName == null ? '' : fileName)
        .normalize('NFKC')
        .split(/[\\/]/)
        .pop()
        .trim();
    const cleaned = base
        .replace(/[\u0000-\u001F\u007F/\\?#%]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/[^\p{L}\p{N}._-]+/gu, '')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');

    return Array.from(cleaned).slice(0, 120).join('') || 'file';
}

export function buildPrettyPath(categoryName, fileName) {
    return `${categoryPathSegment(categoryName)}/${filePathSegment(fileName)}`;
}

export function prettyPathKey(path) {
    return PRETTY_KEY_PREFIX + String(path == null ? '' : path);
}

export async function resolvePrettyPath(env, category, name) {
    if (!env.img_url) {
        return null;
    }

    const categorySegment = String(category == null ? '' : category).trim();
    const fileSegment = String(name == null ? '' : name).trim();
    if (!categorySegment || !fileSegment) {
        return null;
    }

    const record = await env.img_url.getWithMetadata(prettyPathKey(`${categorySegment}/${fileSegment}`));
    return record?.metadata?.target || record?.value || null;
}

// Claim "<category>/<file>" for longId. A name collision gets a numeric suffix
// ("photo-2.jpg") so two files with the same name never overwrite each other.
export async function allocatePrettyPath(env, categoryName, fileName, longId) {
    if (!env.img_url) {
        return null;
    }

    const base = buildPrettyPath(categoryName, fileName);

    for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt++) {
        const candidate = attempt === 0 ? base : addSuffix(base, attempt + 1);
        const key = prettyPathKey(candidate);
        const record = await env.img_url.getWithMetadata(key);
        const target = record?.metadata?.target || record?.value || null;

        if (!target || target === longId) {
            await env.img_url.put(key, longId, { metadata: { target: longId } });
            return candidate;
        }
    }

    return null;
}

export async function deletePrettyPath(env, path) {
    if (!env.img_url || !path) {
        return;
    }

    await env.img_url.delete(prettyPathKey(path));
}

function addSuffix(path, suffix) {
    const slash = path.lastIndexOf('/');
    const directory = path.slice(0, slash + 1);
    const base = path.slice(slash + 1);
    const dot = base.lastIndexOf('.');
    const extension = dot > 0 ? base.slice(dot) : '';
    const stem = dot > 0 ? base.slice(0, dot) : base;

    return `${directory}${stem}-${suffix}${extension}`;
}
