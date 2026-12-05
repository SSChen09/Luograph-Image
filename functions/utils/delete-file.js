import { deletePrettyPath } from './prettylink.js';
import { deleteShortLink } from './shortlink.js';
import { getOwningProvider } from '../storage/index.js';

// A record can be "deleted" three ways, and the caller must be able to tell
// them apart:
//   { deleted: true,  sourceDeleted: true }   source removed, record removed
//   { deleted: true,  sourceDeleted: false }  record removed, source left as
//                                             is (Telegraph, or storage went away)
//   { deleted: false, error }                 nothing was touched
//
// The record is only removed after the source is gone (or known to be
// undeletable), so a storage failure can never orphan a file that the
// dashboard no longer lists.
export const SOURCE_STATE = {
    DELETED: 'deleted',
    UNSUPPORTED: 'unsupported',
    TOO_OLD: 'too_old',
    UNAVAILABLE: 'unavailable',
    NOT_FOUND: 'not_found',
    FAILED: 'failed',
};

export const SOURCE_NOTE = {
    [SOURCE_STATE.DELETED]: '源文件已删除',
    [SOURCE_STATE.UNSUPPORTED]: '记录已删除，但旧版 Telegraph 文件无法删除源文件',
    [SOURCE_STATE.TOO_OLD]: '记录已删除，但 Telegram 只允许删除 48 小时内的消息，源文件未删除',
    [SOURCE_STATE.UNAVAILABLE]: '记录已删除，但未配置对应的存储，源文件未删除',
    [SOURCE_STATE.NOT_FOUND]: '记录不存在，源文件未删除',
    [SOURCE_STATE.FAILED]: '记录已删除，但删除源文件失败',
};

export async function deleteFileRecord(env, id, { metadata } = {}) {
    if (!env.img_url) {
        return { deleted: false, id, error: 'KV storage is not configured' };
    }

    const record = metadata !== undefined
        ? { metadata }
        : await getMetadataOrNull(env, id);
    const info = record?.metadata || {};

    let sourceState = SOURCE_STATE.DELETED;
    let sourceError = null;

    const provider = getOwningProvider(id);
    if (!provider) {
        sourceState = SOURCE_STATE.UNSUPPORTED;
    } else if (!record?.metadata) {
        // Nothing in KV proves this id is ours. Deleting the source by id
        // alone would let any dashboard request remove an arbitrary object,
        // so the storage is left untouched. (A miss still returns a record
        // object with null metadata, hence the check on metadata itself.)
        sourceState = SOURCE_STATE.NOT_FOUND;
    } else if (provider.key === 'r2' && !env.img_r2) {
        sourceState = SOURCE_STATE.UNAVAILABLE;
    } else if (provider.key === 'telegram' && !env.TG_Bot_Token) {
        // Without a bot token the message cannot be reached. The record still
        // goes so the dashboard can be cleaned up, and the note says so.
        sourceState = SOURCE_STATE.UNAVAILABLE;
    } else {
        const result = await provider.deleteFile(env, id, info);
        if (!result || !result.ok) {
            if (result?.reason === 'too_old') {
                sourceState = SOURCE_STATE.TOO_OLD;
            } else if (result?.unsupported) {
                sourceState = SOURCE_STATE.UNSUPPORTED;
            } else {
                sourceState = SOURCE_STATE.FAILED;
            }
            sourceError = result?.error || 'Unknown storage error';
        }
    }

    // Removing the record is always attempted, even when the source could not
    // be deleted: the old behaviour was record-only, and keeping a broken
    // record around gives the admin nothing to work with.
    await env.img_url.delete(id);
    if (info.shortId) {
        await deleteShortLink(env, info.shortId);
    }
    if (info.prettyPath) {
        await deletePrettyPath(env, info.prettyPath);
    }

    return {
        deleted: true,
        id,
        sourceDeleted: sourceState === SOURCE_STATE.DELETED,
        sourceState,
        sourceNote: SOURCE_NOTE[sourceState],
        ...(sourceError ? { sourceError } : {}),
    };
}

export async function deleteFileRecords(env, ids, { metadataById = {} } = {}) {
    const unique = Array.from(new Set(ids.filter(id => typeof id === 'string' && id)));
    const results = [];

    // Modest concurrency: a dashboard batch can be hundreds of records, and
    // each one is an independent KV + Bot API round trip.
    const CONCURRENCY = 8;
    for (let start = 0; start < unique.length; start += CONCURRENCY) {
        const slice = unique.slice(start, start + CONCURRENCY);
        const settled = await Promise.all(slice.map(id => deleteFileRecord(env, id, {
            metadata: Object.prototype.hasOwnProperty.call(metadataById, id) ? metadataById[id] : undefined,
        })));
        results.push(...settled);
    }

    return results;
}

async function getMetadataOrNull(env, id) {
    const record = await env.img_url.getWithMetadata(id);
    return record || null;
}
