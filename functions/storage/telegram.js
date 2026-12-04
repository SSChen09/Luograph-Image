import {
    createTelegramFormData,
    getFileId,
    getTelegramFilePath,
    getUploadTarget,
    sendToTelegram,
    validateTelegramConfig,
} from '../utils/telegram.js';

import { buildCaption } from '../utils/telegram-caption.js';

export const telegramProvider = {
    key: 'telegram',

    validateConfig(env) {
        validateTelegramConfig(env);
    },

    async upload(env, file, { fileName, fileExtension, remark = '', categoryName = '' }) {
        const { endpoint, field } = getUploadTarget(file);
        const caption = buildCaption({
            timestamp: Date.now(),
            categoryName,
            fileName: fileName || file.name || '',
            remark,
        });
        const formData = createTelegramFormData(env.TG_Chat_ID, field, file, caption);

        const result = await sendToTelegram(formData, endpoint, env);
        if (!result.success) {
            throw new Error(result.error);
        }

        const fileId = getFileId(result.data);
        if (!fileId) {
            throw new Error('Failed to get file ID');
        }

        return {
            id: `${fileId}.${fileExtension}`,
            telegramMessageId: result.data?.result?.message_id ?? null,
            telegramChatId: String(env.TG_Chat_ID),
        };
    },

    async fetchFile(env, request, url, fileId) {
        const fileUrl = await resolveFileUrl(env, url, fileId);
        return fetch(fileUrl, {
            method: request.method,
            headers: request.headers,
            body: request.body,
        });
    },
};

async function resolveFileUrl(env, url, fileId) {
    // Same threshold as the old `url.pathname.length > 39` check ('/file/' + id):
    // ids longer than 33 characters were uploaded via the Telegram Bot API.
    if (fileId.length > 33) {
        const filePath = await getTelegramFilePath(env, fileId.split('.')[0]);
        return `https://api.telegram.org/file/bot${env.TG_Bot_Token}/${filePath}`;
    }

    return 'https://telegra.ph//file/' + fileId + url.search;
}
