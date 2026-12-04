import { errorHandling, telemetryData } from "./utils/middleware.js";
import { authenticateUploadRequest } from "./utils/auth.js";
import { jsonResponse } from "./utils/http.js";
import { createDefaultMetadata, putMetadata } from "./utils/metadata.js";
import { allocateShortId, isShortUrlsEnabled, putShortLink } from "./utils/shortlink.js";
import { allocatePrettyPath } from "./utils/prettylink.js";
import { findCategory, getCategories } from "./utils/categories.js";
import { normalizeRemark } from "./utils/remark.js";
import { getUploadProvider } from "./storage/index.js";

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

        const uploadFile = formData.get('file');
        if (!uploadFile) {
            throw new Error('No file uploaded');
        }

        const fileName = uploadFile.name;
        const fileExtension = fileName.split('.').pop().toLowerCase();
        const remark = normalizeRemark(formData.get('remark'));
        const categoryId = String(formData.get('categoryId') || '').trim();

        // Validate the category before uploading so an unknown id cannot leave
        // an orphaned file in Telegram/R2.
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

        const uploadResult = await provider.upload(env, uploadFile, {
            fileName,
            fileExtension,
            remark,
            categoryName: category ? category.name : '',
        });
        const longId = typeof uploadResult === 'string' ? uploadResult : uploadResult.id;
        let shortId = null;
        let prettyPath = null;

        // 将文件信息保存到 KV 存储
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
                fileSize: uploadFile.size,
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

        return jsonResponse([{ 'src': prettyPath ? `/${prettyPath}` : `/file/${shortId || longId}` }]);
    } catch (error) {
        console.error('Upload error:', error);
        return jsonResponse({ error: error.message }, { status: 500 });
    }
}
