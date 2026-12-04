// Optional note supplied on the upload page. It is stored in KV and appended
// to the Telegram caption, so keep it to a single short line.
export const MAX_REMARK_LENGTH = 200;

export function normalizeRemark(value) {
    const text = (typeof value === 'string' ? value : '')
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    return Array.from(text).slice(0, MAX_REMARK_LENGTH).join('');
}
