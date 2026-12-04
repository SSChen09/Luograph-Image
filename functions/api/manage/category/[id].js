import { jsonResponse, textResponse } from '../../../utils/http.js';
import { findCategory, getCategories } from '../../../utils/categories.js';
import { getMetadata, updateMetadata } from '../../../utils/metadata.js';
import { buildCaption } from '../../../utils/telegram-caption.js';
import { editTelegramCaption } from '../../../utils/telegram.js';

// Assign (or clear, with an empty categoryId) the category of one file.
export async function onRequestPost(context) {
    const { request, env, params } = context;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
        return jsonResponse({ error: 'Invalid JSON body.' }, { status: 400 });
    }

    const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';
    const categories = await getCategories(env);
    const category = categoryId ? findCategory(categories, categoryId) : null;

    if (categoryId && !category) {
        return jsonResponse({ error: 'Unknown category.' }, { status: 400 });
    }

    const previous = await getMetadata(env, params.id);
    if (!previous) {
        return textResponse(`Image metadata not found for ID: ${params.id}`, { status: 404 });
    }

    const previousCategoryId = previous.categoryId || '';
    const metadata = await updateMetadata(env, params.id, current => {
        current.categoryId = categoryId;
        return current;
    });
    if (!metadata) {
        return textResponse(`Image metadata not found for ID: ${params.id}`, { status: 404 });
    }

    // Keep the Telegram message in sync when the file was uploaded through the
    // Bot API. This is best effort: a failed edit never fails the admin request.
    if (categoryId !== previousCategoryId && metadata.provider !== 'r2' && metadata.telegramMessageId) {
        const caption = buildCaption({
            timestamp: metadata.TimeStamp,
            categoryName: category ? category.name : '',
            fileName: metadata.fileName || params.id,
            remark: metadata.remark || '',
        });

        await editTelegramCaption(env, {
            chatId: metadata.telegramChatId || env.TG_Chat_ID,
            messageId: metadata.telegramMessageId,
            caption,
        });
    }

    return jsonResponse(metadata);
}
