// Categories are a deployment-level list stored in the img_url KV namespace.
// The public upload form can pick from this list, but creating, renaming and
// deleting categories stays behind the dashboard's Basic auth middleware.
const CATEGORY_KEY = 'category:list';
const MAX_CATEGORY_NAME_LENGTH = 40;
const MAX_CATEGORIES = 100;

export const CATEGORY_DEFAULTS = {
    key: CATEGORY_KEY,
    maxNameLength: MAX_CATEGORY_NAME_LENGTH,
    maxCategories: MAX_CATEGORIES,
};

export async function getCategories(env) {
    if (!env.img_url) {
        return [];
    }

    const record = await env.img_url.getWithMetadata(CATEGORY_KEY);
    if (!record || !record.value) {
        return [];
    }

    try {
        const parsed = JSON.parse(record.value);
        if (!Array.isArray(parsed)) {
            return [];
        }

        return parsed
            .filter(category => category && typeof category.id === 'string' && typeof category.name === 'string')
            .map(category => ({ id: category.id, name: category.name }));
    } catch (error) {
        console.error('Failed to parse category list:', error.message);
        return [];
    }
}

export async function saveCategories(env, categories) {
    await env.img_url.put(CATEGORY_KEY, JSON.stringify(categories));
    return categories;
}

export function createCategoryId() {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return 'cat-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizeCategoryName(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, MAX_CATEGORY_NAME_LENGTH);
}

export function findCategory(categories, id) {
    return categories.find(category => category.id === id) || null;
}
