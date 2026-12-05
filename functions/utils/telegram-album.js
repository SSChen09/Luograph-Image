// Batches a multi-file upload into the very few Telegram messages possible.
//
// One message type serves both tiers of the sendMediaGroup API:
//   - media group: 2–10 items, each image (≤10 MB) / video inline, sharing one message
//   - media album: 2–10 items, any Bot API supported file (≤50 MB), sent as
//     attachments; documents cannot join a group that large, so they end up
//     next to the album as their own message — same client "attachment group".
//
// 11+ selected files are split into several groups, so a large batch is never
// uploaded one file at a time.

export const MEDIA_GROUP_MAX_ITEMS = 10;
// Bot API refuses photos over 10 MB and videos over 20 MB inside a media group,
// so both are sent as attachments instead of being split off.
export const MEDIA_GROUP_MAX_ITEM_BYTES = 10 * 1024 * 1024;
// Bot API "upload a file" ceiling; documents above it cannot be sent at all.
export const TELEGRAM_MAX_FILE_BYTES = 50 * 1024 * 1024;
// Without an album group sendMediaGroup accepts 2–10 items but only delivers
// 2–9: every such request fails with "wrong item number".
export const ATTACHMENT_ALBUM_MAX_ITEM_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_ALBUM_MAX_ITEMS = 9;

export function getMediaKind(type) {
    const mime = String(type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'photo';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
}

function isMediaGroupItem(file) {
    const kind = getMediaKind(file.type);
    return (kind === 'photo' || kind === 'video') && file.size <= MEDIA_GROUP_MAX_ITEM_BYTES;
}

function isAttachmentAlbumItem(file) {
    const kind = getMediaKind(file.type);
    return kind !== 'photo' && kind !== 'video' && file.size > 0 && file.size <= ATTACHMENT_ALBUM_MAX_ITEM_BYTES;
}

// Returns ordered batches of `{ file, index }` entries, best first:
//   1. media groups (images first, videos second), so a lone image or video in
//      a mixed selection can still reach the 2-item minimum
//   2. one attachment album for the remaining small non-media files
//   3. leftovers on their own, in the selected order
// A selection with a single media kind keeps the user's order exactly.
export function planTelegramBatches(files) {
    const entries = files.map((file, index) => ({ file, index }));
    const phased = { photo: [], video: [], attachable: [], solo: [] };

    for (const entry of entries) {
        const kind = getMediaKind(entry.file.type);
        if (kind === 'photo' && isMediaGroupItem(entry.file)) phased.photo.push(entry);
        else if (kind === 'video' && isMediaGroupItem(entry.file)) phased.video.push(entry);
        // audio, plain documents and oversized files can still share an
        // attachment album when Telegram accepts them as attachments.
        else if (isAttachmentAlbumItem(entry.file)) phased.attachable.push(entry);
        else phased.solo.push(entry);
    }

    const batches = [
        ...chunk(phased.photo, MEDIA_GROUP_MAX_ITEMS),
        ...chunk(phased.video, MEDIA_GROUP_MAX_ITEMS),
    ];

    if (phased.attachable.length >= 2) {
        batches.push(...chunk(phased.attachable, ATTACHMENT_ALBUM_MAX_ITEMS));
    } else {
        phased.solo.push(...phased.attachable);
    }

    phased.solo.forEach(entry => batches.push([entry]));

    return batches.sort((a, b) => a[0].index - b[0].index);
}

function chunk(items, size) {
    const batches = [];
    for (let i = 0; i < items.length; i += size) {
        batches.push(items.slice(i, i + size));
    }
    return batches;
}
