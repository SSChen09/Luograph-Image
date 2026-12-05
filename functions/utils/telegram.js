import { isEmptyBinding } from './http.js';
import { getMediaKind } from './telegram-album.js';
import { buildCaption } from './telegram-caption.js';

const MAX_RETRIES = 2;

export function validateTelegramConfig(env) {
  if (isEmptyBinding(env.TG_Bot_Token)) {
    throw new Error('Missing required environment variable: TG_Bot_Token');
  }

  if (isEmptyBinding(env.TG_Chat_ID)) {
    throw new Error('Missing required environment variable: TG_Chat_ID');
  }
}

export function getUploadTarget(file) {
  if (file.type.startsWith('image/')) {
    return { endpoint: 'sendPhoto', field: 'photo' };
  }

  if (file.type.startsWith('audio/')) {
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

    if (retryCount < MAX_RETRIES && apiEndpoint === 'sendPhoto') {
      console.log('Retrying image as document...');
      const newFormData = new FormData();
      newFormData.append('chat_id', formData.get('chat_id'));
      newFormData.append('document', formData.get('photo'));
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
      type: getMediaKind(entry.file.type) === 'photo' ? 'photo' : 'document',
      media: `attach://${attachName}`,
      caption: buildCaption({ ...entry.caption, albumPosition: [index + 1, entries.length] }),
    };
  });
  // A Blob part (filename 'media') is what the Bot API expects for this field;
  // a plain string field is rejected as not being application/json.
  formData.append('media', new Blob([JSON.stringify(media)], { type: 'application/json' }), 'media');

  const response = await fetch(`https://api.telegram.org/bot${env.TG_Bot_Token}/sendMediaGroup`, {
    method: 'POST',
    body: formData,
  });
  const responseData = await parseTelegramResponse(response);
  const messages = Array.isArray(responseData?.result) ? responseData.result : [];

  if (!response.ok) {
    console.error(`Telegram sendMediaGroup failed: ${formatTelegramError('sendMediaGroup', response, responseData)}`);
  } else if (messages.length !== entries.length) {
    // A media group can be delivered partially; the missing items are retried
    // individually so no file is silently dropped.
    console.error(`Telegram sendMediaGroup returned ${messages.length}/${entries.length} messages; retrying missing items`);
  }

  return Promise.all(entries.map(async (entry, index) => {
    if (messages[index]) {
      // Same shape as a single-message Bot API response, so toResult and
      // getFileId work unchanged for album items.
      return { ok: true, data: { ok: true, result: messages[index] } };
    }

    const { endpoint, field } = getUploadTarget(entry.file);
    const single = await sendToTelegram(
      createTelegramFormData(env.TG_Chat_ID, field, entry.file, entry.caption.caption),
      endpoint,
      env,
    );

    return single.success ? { ok: true, data: single.data } : { ok: false, error: single.error };
  }));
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
