import { errorHandling, telemetryData } from "./utils/middleware.js";
import { authenticateUploadRequest } from "./utils/auth.js";
import { jsonResponse } from "./utils/http.js";
import { createDefaultMetadata, putMetadata } from "./utils/metadata.js";
import { allocateShortId, isShortUrlsEnabled, putShortLink } from "./utils/shortlink.js";
import { allocatePrettyPath } from "./utils/prettylink.js";
import { findCategory, getCategories } from "./utils/categories.js";
import { normalizeRemark } from "./utils/remark.js";
import { getUploadProvider } from "./storage/index.js";

// A batch is one message to Telegram rather than one message per file, so the
// endpoint accepts several files under the same `file` field. Responses are
// always one entry per file, in request order: either { src } or { error }.
export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const authResponse = authenticateUploadRequest(request, env);
        if (authResponse) {
            return authResponse;
        }

        const provider = getUploadProvider(env);
        provider.validateConfig(env);

        const clonedRequest = request.clone();
        const formData = await clonedRequest.formData();

        await errorHandling(context);
        telemetryData(context);

        const uploadFiles = formData.getAll('file').filter(file => file && typeof file !== 'string');
        if (!uploadFiles.length) {
            throw new Error('No file uploaded');
        }

        // Validate the category before uploading so an unknown id cannot leave
        // an orphaned file in Telegram/R2.
        const categoryId = String(formData.get('categoryId') || '').trim();
        let category = null;
        if (categoryId) {
            if (!env.img_url) {
                return jsonResponse({ error: 'Categories require KV storage.' }, { status: 400 });
            }

            const categories = await getCategories(env);
            category = findCategory(categories, categoryId);
            if (!category) {
                return jsonResponse({ error: 'Unknown category.' }, { status: 400 });
            }
        }

        const shared = {
            remark: normalizeRemark(formData.get('remark')),
            categoryName: category ? category.name : '',
        };

        const results = await uploadTogether(provider, env, uploadFiles, shared);
        const entries = [];

        for (let index = 0; index < uploadFiles.length; index++) {
            const result = results[index];
            if (result && !result.ok) {
                entries.push({ error: result.error });
                continue;
            }

            try {
                const stored = result && result.result != null
                    ? result.result
                    : await provider.upload(env, uploadFiles[index], describeFile(uploadFiles[index], shared));
                entries.push({ src: await persistUpload(env, provider, uploadFiles[index], stored, shared, category) });
            } catch (error) {
                console.error('Upload error:', error);
                entries.push({ error: error.message });
            }
        }

        if (entries.every(entry => entry.error)) {
            return jsonResponse(entries.length === 1 ? entries[0] : entries, { status: 500 });
        }

        return jsonResponse(entries);
    } catch (error) {
        console.error('Upload error:', error);
        return jsonResponse({ error: error.message }, { status: 500 });
    }
}

// Providers that can send several files as one Telegram message implement
// uploadMany; others (R2) upload one at a time, still concurrently.
async function uploadTogether(provider, env, uploadFiles, shared) {
    if (uploadFiles.length === 1) {
        return [await uploadOne(provider, env, uploadFiles[0], shared)];
    }

    if (typeof provider.uploadMany === 'function') {
        return provider.uploadMany(env, uploadFiles, shared);
    }

    return Promise.all(uploadFiles.map(file => uploadOne(provider, env, file, shared)));
}

async function uploadOne(provider, env, file, shared) {
    try {
        return { ok: true, result: await provider.upload(env, file, describeFile(file, shared)) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
}

function describeFile(file, { remark, categoryName }) {
    const fileName = file.name || '';
    return {
        fileName,
        fileExtension: describeExtension(fileName),
        remark,
        categoryName,
    };
}

function describeExtension(fileName) {
    return fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
}

// Stores KV metadata, then a pretty category path or a short link, and returns
// the src the caller (and the upload page) uses.
async function persistUpload(env, provider, file, uploadResult, { remark }, category) {
    const longId = typeof uploadResult === 'string' ? uploadResult : uploadResult.id;
    const fileName = file.name || '';
    let shortId = null;
    let prettyPath = null;

    if (env.img_url) {
        // A categorized upload gets a human-readable "<category>/<name>" URL.
        // If that name is taken, fall back to a normal short id.
        if (category) {
            prettyPath = await allocatePrettyPath(env, category.name, fileName, longId);
        }
        if (!prettyPath && isShortUrlsEnabled(env)) {
            shortId = await allocateShortId(env);
        }

        await putMetadata(env, longId, createDefaultMetadata(longId, {
            fileName,
            fileSize: file.size,
            provider: provider.key,
            remark,
            categoryId: category ? category.id : '',
            ...(prettyPath ? { prettyPath } : {}),
            ...(shortId ? { shortId } : {}),
            ...(uploadResult.telegramMessageId ? {
                telegramMessageId: uploadResult.telegramMessageId,
                telegramChatId: uploadResult.telegramChatId,
            } : {}),
        }));

        if (shortId) {
            await putShortLink(env, shortId, longId);
        }
    }

    return prettyPath ? `/${prettyPath}` : `/file/${shortId || longId}`;
}
