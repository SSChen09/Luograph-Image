// Batches a multi-file upload into the very few Telegram messages possible.
//
// A sendMediaGroup album holds 2–10 items and is the cheapest way to move a
// batch: one message, one request. There are two album flavours, and their
// rules differ:
//
//   - media album: photos and videos, freely mixed, each ≤10 MB (the Bot API
//     multipart limit for photos). Videos are sent as `video`, so clients play
//     them inline instead of showing a document attachment.
//   - attachment album: MP3/M4A audio, or documents — never both. The Bot API
//     only lets documents and audio share an album with items of their own
//     type, and its audio player only accepts MP3 and M4A, so every other audio
//     format is uploaded as a document.
//
// Anything that cannot join an album (oversized files, a lone attachment) goes
// out on its own. 11+ selected files are split into several albums, so a large
// batch is never uploaded one file at a time.

export const MEDIA_GROUP_MAX_ITEMS = 10;
// Bot API refuses photos over 10 MB inside a media group (multipart limit), so
// those fall back to a single send, which delivers the file as a document.
export const MEDIA_GROUP_MAX_ITEM_BYTES = 10 * 1024 * 1024;
// Bot API "upload a file" ceiling; documents above it cannot be sent at all.
export const TELEGRAM_MAX_FILE_BYTES = 50 * 1024 * 1024;
// A file stored in Telegram can only be proxied back to a visitor while it is
// under the 20 MB getFile download limit, so bigger attachments are sent on
// their own instead of stretching one album request.
export const ATTACHMENT_ALBUM_MAX_ITEM_BYTES = 20 * 1024 * 1024;
// sendMediaGroup accepts 2–10 items but an attachment album is kept at nine:
// the tenth slot is not worth a rejected request, and the leftover file is
// still delivered on its own.
export const ATTACHMENT_ALBUM_MAX_ITEMS = 9;

export function getMediaKind(type) {
    const mime = String(type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'photo';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
}

// `sendAudio` (and the audio entries of an album) only take MP3 and M4A; other
// audio formats cannot be delivered through that field at all.
const MUSIC_AUDIO_TYPES = new Set(['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a']);

export function isMusicAudio(type) {
    const mime = String(type || '').toLowerCase().split(';')[0].trim();
    return MUSIC_AUDIO_TYPES.has(mime);
}

// The kind of message a file ends up as: audio the Bot API cannot play as music
// is uploaded (and therefore grouped) as a document.
function albumKind(type) {
    const kind = getMediaKind(type);
    if (kind === 'audio' && !isMusicAudio(type)) {
        return 'document';
    }
    return kind;
}

function isMediaGroupItem(file) {
    const kind = getMediaKind(file.type);
    return (kind === 'photo' || kind === 'video') && file.size <= MEDIA_GROUP_MAX_ITEM_BYTES;
}

function isAttachmentAlbumItem(file) {
    const kind = albumKind(file.type);
    return (kind === 'audio' || kind === 'document')
        && file.size > 0
        && file.size <= ATTACHMENT_ALBUM_MAX_ITEM_BYTES;
}

// Returns ordered batches of `{ file, index }` entries, best first:
//   1. media albums (photos and videos in one stream, so a mixed selection
//      still reaches the 2-item minimum)
//   2. one album for the MP3/M4A audio, one album for the documents
//   3. leftovers on their own, in the selected order
// Batches are finally ordered by their first selected file, and the selection
// order is preserved inside a batch.
export function planTelegramBatches(files) {
    const entries = files.map((file, index) => ({ file, index }));
    const media = [];
    const audio = [];
    const documents = [];
    const solo = [];

    for (const entry of entries) {
        if (isMediaGroupItem(entry.file)) {
            media.push(entry);
            continue;
        }

        if (isAttachmentAlbumItem(entry.file)) {
            // Audio and documents cannot share an album; keep them apart.
            (albumKind(entry.file.type) === 'audio' ? audio : documents).push(entry);
            continue;
        }

        solo.push(entry);
    }

    const batches = [
        ...chunk(media, MEDIA_GROUP_MAX_ITEMS),
        ...attachmentBatches(audio),
        ...attachmentBatches(documents),
    ];

    for (const entry of solo) {
        batches.push([entry]);
    }

    return batches.sort((a, b) => a[0].index - b[0].index);
}

// An album needs at least two items; a lone attachment becomes a normal
// single-file message instead of a request Telegram rejects.
function attachmentBatches(items) {
    if (items.length < 2) {
        return items.map(item => [item]);
    }

    return chunk(items, ATTACHMENT_ALBUM_MAX_ITEMS);
}

function chunk(items, size) {
    const batches = [];
    for (let i = 0; i < items.length; i += size) {
        batches.push(items.slice(i, i + size));
    }
    return batches;
}
