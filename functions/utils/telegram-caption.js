// Caption shared by Telegram uploads and by the dashboard when a category is
// assigned later. Telegram caps captions at 1024 characters.
import { normalizeRemark } from './remark.js';

const MAX_CAPTION_LENGTH = 1024;
export const UNCATEGORIZED_LABEL = '未分类';

export function formatTelegramTimestamp(timestamp = Date.now()) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) {
        return '';
    }

    // UTC is used so the caption is identical no matter which Cloudflare edge
    // region handled the upload; the dashboard shows local time separately.
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function categoryHashtag(name) {
    const cleaned = String(name == null ? '' : name)
        .trim()
        .replace(/^#+/, '')
        .replace(/\s+/g, '_')
        .replace(/[^\p{L}\p{N}_-]/gu, '')
        .replace(/^[_-]+|[_-]+$/g, '');

    return `#${cleaned || UNCATEGORIZED_LABEL}`;
}

// `albumPosition` is `[index, total]` when the media group form is used: a
// sendMediaGroup caption caps at 1024 characters *per item* but only the first
// item shows its caption in most clients, so the position is spelled out.
export function buildCaption({ timestamp = Date.now(), categoryName = '', fileName = '', remark = '', albumPosition = null } = {}) {
    const note = normalizeRemark(remark);
    const lines = [
        `🕒 ${formatTelegramTimestamp(timestamp)}`,
        `🏷 ${categoryHashtag(categoryName)}`,
    ];

    if (note) {
        lines.push(`📝 ${note}`);
    }

    const name = String(fileName == null ? '' : fileName);
    if (albumPosition) {
        lines.push(`📄 [${albumPosition[0]}/${albumPosition[1]}] ${name}`);
    } else {
        lines.push(`📄 ${name}`);
    }

    return truncate(lines.join('\n'), MAX_CAPTION_LENGTH);
}

// Telegram counts a caption in UTF-16 code units, not code points, so the cut
// is made on the raw string; landing between the halves of a surrogate pair
// would corrupt the last emoji instead of dropping it.
function truncate(text, maxLength) {
    if (text.length <= maxLength) {
        return text;
    }

    let end = maxLength - 1;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
    }

    return text.slice(0, end) + '…';
}
