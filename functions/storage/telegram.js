import {
    createTelegramFormData,
    deleteTelegramMessage,
    getFileId,
    getTelegramFilePath,
    getUploadTarget,
    sendMediaGroupToTelegram,
    sendToTelegram,
    validateTelegramConfig,
} from '../utils/telegram.js';

import { buildCaption } from '../utils/telegram-caption.js';
import { planTelegramBatches, TELEGRAM_MAX_FILE_BYTES } from '../utils/telegram-album.js';

// Ids longer than '/file/' + 33 characters were uploaded through the Bot API;
// shorter ones are legacy Telegraph ids, which cannot be deleted.
export function isBotApiId(fileId) {
    return typeof fileId === 'string' && fileId.length > 33;
}

export const telegramProvider = {
    key: 'telegram',

    validateConfig(env) {
        validateTelegramConfig(env);
    },

    async upload(env, file, { fileName, fileExtension, remark = '', categoryName = '' }) {
        const entry = prepareEntry(file, { fileName, fileExtension, remark, categoryName });

        if (!entry) {
            throw tooLargeError();
        }

        const result = await sendToTelegram(
            createTelegramFormData(env.TG_Chat_ID, entry.field, file, entry.caption.caption),
            entry.endpoint,
            env,
        );
        if (!result.success) {
            throw new Error(result.error);
        }

        return toResult(result.data, entry.fileExtension, env);
    },

    // Files handed over together become as few Telegram messages as possible:
    // one sendMediaGroup per batch (see planTelegramBatches). Never throws for
    // one file's failure — a rejected file must not sink the rest of the batch.
    async uploadMany(env, files, shared = {}) {
        // Oversized files have no entry and are reported per file at the end;
        // they take part in neither the batching nor the sending.
        const entries = files.map(file => prepareEntry(file, shared));
        const sendable = files
            .map((file, index) => ({ file, index }))
            .filter(({ index }) => entries[index]);
        const planned = planTelegramBatches(sendable.map(({ file }) => file));
        const outcomes = new Map();

        for (const batch of planned) {
            const positions = batch.map(({ index }) => sendable[index].index);
            const batchEntries = positions.map(index => entries[index]);
            let results;

            if (batchEntries.length === 1) {
                const entry = batchEntries[0];
                const single = await sendToTelegram(
                    createTelegramFormData(env.TG_Chat_ID, entry.field, entry.file, entry.caption.caption),
                    entry.endpoint,
                    env,
                );
                results = [single.success ? { ok: true, data: single.data } : { ok: false, error: single.error }];
            } else {
                results = await sendMediaGroupToTelegram(
                    batchEntries.map(entry => ({ file: entry.file, caption: entry.caption })),
                    env,
                );
            }

            positions.forEach((index, position) => outcomes.set(index, results[position]));
        }

        return files.map((file, index) => {
            const entry = entries[index];
            if (!entry) {
                return { ok: false, error: tooLargeError().message };
            }

            const outcome = outcomes.get(index);
            if (!outcome || !outcome.ok) {
                return { ok: false, error: outcome ? outcome.error : 'Upload to Telegram failed' };
            }

            try {
                return { ok: true, result: toResult(outcome.data, entry.fileExtension, env) };
            } catch (error) {
                return { ok: false, error: error.message };
            }
        });
    },

    // Bot API files (ids longer than 33 characters) are removed by deleting the
    // chat message that carries them; Telegraph ids have no deletion API.
    async deleteFile(env, fileId, metadata = {}) {
        if (!isBotApiId(fileId)) {
            return {
                ok: false,
                unsupported: true,
                reason: 'telegraph',
                error: 'Telegraph files cannot be deleted: the Telegraph API has no delete endpoint',
            };
        }

        return deleteTelegramMessage(env, {
            chatId: metadata.telegramChatId || env.TG_Chat_ID,
            messageId: metadata.telegramMessageId,
        });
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

function tooLargeError() {
    return new Error(`File too large for Telegram (limit ${TELEGRAM_MAX_FILE_BYTES / 1024 / 1024} MB)`);
}

function prepareEntry(file, { fileName, fileExtension, remark = '', categoryName = '' }) {
    if (file.size > TELEGRAM_MAX_FILE_BYTES) {
        return null;
    }

    const { endpoint, field } = getUploadTarget(file);
    const name = fileName || file.name || '';
    const timestamp = Date.now();
    const extension = fileExtension || deriveExtension(name);

    return {
        file,
        fileExtension: extension,
        endpoint,
        field,
        // The media group sender appends the album position to this caption.
        caption: {
            timestamp,
            categoryName,
            fileName: name,
            remark,
            caption: buildCaption({ timestamp, categoryName, fileName: name, remark }),
        },
    };
}

function deriveExtension(fileName) {
    const name = String(fileName || '');
    return name.includes('.') ? name.split('.').pop().toLowerCase() : '';
}

function toResult(responseData, fileExtension, env) {
    const fileId = getFileId(responseData);
    if (!fileId) {
        throw new Error('Failed to get file ID');
    }

    return {
        id: `${fileId}.${fileExtension}`,
        telegramMessageId: responseData?.result?.message_id ?? null,
        telegramChatId: String(env.TG_Chat_ID),
    };
}

async function resolveFileUrl(env, url, fileId) {
    // Same threshold as the old `url.pathname.length > 39` check ('/file/' + id).
    if (isBotApiId(fileId)) {
        const filePath = await getTelegramFilePath(env, fileId.split('.')[0]);
        return `https://api.telegram.org/file/bot${env.TG_Bot_Token}/${filePath}`;
    }

    return 'https://telegra.ph//file/' + fileId + url.search;
}
