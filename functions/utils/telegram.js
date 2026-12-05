import { isEmptyBinding } from './http.js';
import { getMediaKind, isMusicAudio } from './telegram-album.js';
import { buildCaption } from './telegram-caption.js';

const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 300;
// Telegram's `retry_after` can reach a minute; waiting that long inside a single
// upload request only makes the caller time out, so the wait is capped.
const MAX_RETRY_AFTER_MS = 10 * 1000;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 429 (rate limit) and 5xx (Telegram hiccup) are worth retrying; a 4xx means
// the request itself is wrong and sending it again would fail the same way.
function isTransientFailure(response) {
  return response.status === 429 || response.status >= 500;
}

// 429 responses carry `parameters.retry_after`; anything else backs off
// linearly so a burst of album requests does not hammer the API.
function retryDelayMs(responseData, attempt) {
  const retryAfter = Number(responseData?.parameters?.retry_after);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS);
  }
  return RETRY_BASE_DELAY_MS * (attempt + 1);
}

export function validateTelegramConfig(env) {
  if (isEmptyBinding(env.TG_Bot_Token)) {
    throw new Error('Missing required environment variable: TG_Bot_Token');
  }

  if (isEmptyBinding(env.TG_Chat_ID)) {
    throw new Error('Missing required environment variable: TG_Chat_ID');
  }
}

// Multipart photo uploads are capped at 10 MB by the Bot API; a larger image
// can only be sent as a document, so it is routed there up front instead of
// failing once as a photo.
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

// Fields Telegram validates more strictly than `document` (photo dimensions,
// audio codec); a rejection there is retried once through `sendDocument`.
const DOCUMENT_FALLBACK_FIELDS = { sendPhoto: 'photo', sendAudio: 'audio', sendVideo: 'video' };

export function getUploadTarget(file) {
  if (file.type.startsWith('image/')) {
    if (file.size > MAX_PHOTO_BYTES) {
      return { endpoint: 'sendDocument', field: 'document' };
    }

    return { endpoint: 'sendPhoto', field: 'photo' };
  }

  if (file.type.startsWith('audio/')) {
    // `sendAudio` only accepts MP3 and M4A; anything else would be rejected, so
    // it goes through `sendDocument` where every format is allowed.
    if (!isMusicAudio(file.type)) {
      return { endpoint: 'sendDocument', field: 'document' };
    }

    return { endpoint: 'sendAudio', field: 'audio' };
  }

  if (file.type.startsWith('video/')) {
    return { endpoint: 'sendVideo', field: 'video' };
  }

  return { endpoint: 'sendDocument', field: 'document' };
}

export function createTelegramFormData(chatId, field, file, caption) {
  const formData = new FormData();
  formData.append('chat_id', chatId);
  formData.append(field, file);
  if (caption) {
    formData.append('caption', caption);
  }
  return formData;
}

export function getFileId(response) {
  if (!response.ok || !response.result) return null;

  const result = response.result;
  if (result.photo) {
    return result.photo.reduce((prev, current) =>
      (prev.file_size > current.file_size) ? prev : current
    ).file_id;
  }
  if (result.document) return result.document.file_id;
  if (result.video) return result.video.file_id;
  if (result.audio) return result.audio.file_id;

  return null;
}

export async function sendToTelegram(formData, apiEndpoint, env, retryCount = 0) {
  const apiUrl = `https://api.telegram.org/bot${env.TG_Bot_Token}/${apiEndpoint}`;

  try {
    const response = await fetch(apiUrl, { method: 'POST', body: formData });
    const responseData = await parseTelegramResponse(response);

    if (response.ok) {
      return { success: true, data: responseData };
    }

    // A batch of albums can push the bot into the per-chat rate limit; waiting
    // for the advertised retry window keeps that file in the batch instead of
    // failing it and forcing the caller to retry the whole upload.
    if (retryCount < MAX_RETRIES && isTransientFailure(response)) {
      await sleep(retryDelayMs(responseData, retryCount));
      return await sendToTelegram(formData, apiEndpoint, env, retryCount + 1);
    }

    // Media fields have stricter format requirements than documents (photo
    // dimensions, audio codec), so a rejection is retried once as a document
    // instead of losing the file.
    const fallbackField = DOCUMENT_FALLBACK_FIELDS[apiEndpoint];
    if (retryCount < MAX_RETRIES && fallbackField) {
      console.log(`Retrying ${fallbackField} upload as document...`);
      const newFormData = new FormData();
      newFormData.append('chat_id', formData.get('chat_id'));
      newFormData.append('document', formData.get(fallbackField));
      const caption = formData.get('caption');
      if (caption) {
        newFormData.append('caption', caption);
      }
      return await sendToTelegram(newFormData, 'sendDocument', env, retryCount + 1);
    }

    return {
      success: false,
      error: formatTelegramError(apiEndpoint, response, responseData),
    };
  } catch (error) {
    console.error('Network error:', error);
    if (retryCount < MAX_RETRIES) {
      await new Promise(resolve => setTimeout(resolve, 1000 * (retryCount + 1)));
      return await sendToTelegram(formData, apiEndpoint, env, retryCount + 1);
    }
    return { success: false, error: 'Network error occurred' };
  }
}

// Sends 2–10 files as one Telegram message (sendMediaGroup) and returns one
// entry per item, in input order:
//   { ok: true, data }               <- the Bot API message for that item
//   { ok: false, error }             <- that item's upload failed (never thrown)
// A failed album also falls back to the same files sent one by one, so a size
// or ratio rejected mid-group cannot take the other files down with it.
export async function sendMediaGroupToTelegram(entries, env) {
  const { response, responseData } = await requestAlbum(entries, env);
  const messages = Array.isArray(responseData?.result) ? responseData.result : [];

  if (response && !response.ok) {
    console.error(`Telegram sendMediaGroup failed: ${formatTelegramError('sendMediaGroup', response, responseData)}`);
  } else if (response && messages.length !== entries.length) {
    // A media group can be delivered partially; the missing items are retried
    // individually so no file is silently dropped.
    console.error(`Telegram sendMediaGroup returned ${messages.length}/${entries.length} messages; retrying missing items`);
  }

  const results = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (messages[index]) {
      // Same shape as a single-message Bot API response, so toResult and
      // getFileId work unchanged for album items.
      results.push({ ok: true, data: { ok: true, result: messages[index] } });
      continue;
    }

    // Sent sequentially on purpose: a burst of parallel sends is exactly what
    // trips Telegram's per-chat rate limit, and the album already failed here.
    const { endpoint, field } = getUploadTarget(entry.file);
    const single = await sendToTelegram(
      createTelegramFormData(env.TG_Chat_ID, field, entry.file, entry.caption.caption),
      endpoint,
      env,
    );

    results.push(single.success ? { ok: true, data: single.data } : { ok: false, error: single.error });
  }

  return results;
}

// Retries the album request itself on rate limits and Telegram 5xx errors
// before falling back to per-file sends: retrying one album costs one request,
// while splitting a 10-item album costs ten.
async function requestAlbum(entries, env) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${env.TG_Bot_Token}/sendMediaGroup`, {
        method: 'POST',
        body: buildAlbumFormData(entries, env),
      });
      const responseData = await parseTelegramResponse(response);

      if (response.ok || !isTransientFailure(response) || attempt >= MAX_RETRIES) {
        return { response, responseData };
      }

      await sleep(retryDelayMs(responseData, attempt));
    } catch (error) {
      console.error('Telegram sendMediaGroup error:', error.message);
      if (attempt >= MAX_RETRIES) {
        return { response: null, responseData: {} };
      }
      await sleep(RETRY_BASE_DELAY_MS * (attempt + 1));
    }
  }
}

function buildAlbumFormData(entries, env) {
  const formData = new FormData();
  formData.append('chat_id', env.TG_Chat_ID);

  // `media` must be a JSON part (application/json), not a plain string field.
  const media = entries.map((entry, index) => {
    const attachName = `file${index}`;
    // Appended in the same order as the media entries. Telegram matches each
    // attach:// name to a file part by position.
    formData.append(attachName, entry.file);

    // Most clients only render the first item's caption, so every item is
    // labelled with its position in the batch.
    return {
      type: getInputMediaType(entry.file),
      media: `attach://${attachName}`,
      caption: buildCaption({ ...entry.caption, albumPosition: [index + 1, entries.length] }),
    };
  });
  // A Blob part (filename 'media') is what the Bot API expects for this field;
  // a plain string field is rejected as not being application/json.
  formData.append('media', new Blob([JSON.stringify(media)], { type: 'application/json' }), 'media');

  return formData;
}

// The album planner guarantees one media type per album, but the mapping is
// still explicit: a video sent as `document` would lose inline playback.
function getInputMediaType(file) {
  const kind = getMediaKind(file.type);
  if (kind === 'photo' || kind === 'video' || kind === 'audio') {
    return kind;
  }
  return 'document';
}

async function parseTelegramResponse(response) {
  const contentType = response.headers.get('Content-Type') || '';

  if (contentType.includes('application/json')) {
    return await response.json();
  }

  return { description: await response.text() };
}

function formatTelegramError(apiEndpoint, response, responseData) {
  const details = responseData?.description || responseData?.error_code || 'Upload to Telegram failed';
  return `Telegram ${apiEndpoint} failed: ${response.status} ${details}`;
}

export async function editTelegramCaption(env, { chatId, messageId, caption }) {
  if (!env.TG_Bot_Token || !chatId || !messageId || !caption) {
    return false;
  }

  try {
    const body = new URLSearchParams();
    body.set('chat_id', String(chatId));
    body.set('message_id', String(messageId));
    body.set('caption', caption);

    const response = await fetch(`https://api.telegram.org/bot${env.TG_Bot_Token}/editMessageCaption`, {
      method: 'POST',
      body,
    });

    if (!response.ok) {
      const details = await response.text().catch(() => '');
      console.error(`Telegram editMessageCaption failed: ${response.status} ${details}`);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Telegram editMessageCaption error:', error.message);
    return false;
  }
}

// Deletes the message that carries an uploaded file. Telegram files live inside
// chat messages, so deleting the message is the only way to remove the file.
// `message is not modified`-style errors are not expected here; an already
// deleted message (404 "message to delete not found") counts as deleted.
export async function deleteTelegramMessage(env, { chatId, messageId }) {
    if (!env.TG_Bot_Token || !chatId || !messageId) {
        return { ok: false, error: 'Missing Telegram bot token, chat id or message id' };
    }

    try {
        const body = new URLSearchParams();
        body.set('chat_id', String(chatId));
        body.set('message_id', String(messageId));

        const response = await fetch(`https://api.telegram.org/bot${env.TG_Bot_Token}/deleteMessage`, {
            method: 'POST',
            body,
        });

        if (response.ok) {
            return { ok: true };
        }

        const details = await response.text().catch(() => '');
        // Deleting a message twice, or one the admin already removed by hand,
        // leaves nothing behind — treat it as success so a stale record can
        // still be cleaned up.
        if (response.status === 400 && /message to delete not found/i.test(details)) {
            return { ok: true };
        }

        // Bots can only delete messages younger than 48 hours; older uploads
        // stay in the chat forever. Report it as a distinct, permanent reason.
        if (response.status === 400 && /can't be deleted|too old/i.test(details)) {
            return {
                ok: false,
                reason: 'too_old',
                error: 'Telegram only lets bots delete messages sent within 48 hours',
            };
        }

        console.error(`Telegram deleteMessage failed: ${response.status} ${details}`);
        return { ok: false, error: `Telegram deleteMessage failed: ${response.status} ${details}`.trim() };
    } catch (error) {
        console.error('Telegram deleteMessage error:', error.message);
        return { ok: false, error: error.message };
    }
}

export async function getTelegramFilePath(env, fileId) {
  try {
    const url = `https://api.telegram.org/bot${env.TG_Bot_Token}/getFile?file_id=${fileId}`;
    const res = await fetch(url, { method: 'GET' });

    if (!res.ok) {
      console.error(`HTTP error! status: ${res.status}`);
      return null;
    }

    const responseData = await res.json();
    const { ok, result } = responseData;

    if (ok && result) {
      return result.file_path;
    }

    console.error('Error in response data:', responseData);
    return null;
  } catch (error) {
    console.error('Error fetching file path:', error.message);
    return null;
  }
}
