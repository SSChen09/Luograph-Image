import { jsonResponse } from '../../utils/http.js';
import {
    CATEGORY_DEFAULTS,
    createCategoryId,
    findCategory,
    getCategories,
    normalizeCategoryName,
    saveCategories,
} from '../../utils/categories.js';

function errorResponse(message, status) {
    return jsonResponse({ error: message }, { status });
}

export async function onRequestGet(context) {
    const categories = await getCategories(context.env);
    return jsonResponse({ categories });
}

// One action-based endpoint keeps category CRUD in a single admin-only place:
// { action: 'create'|'rename'|'delete', id?, name? }.
export async function onRequestPost(context) {
    const { request, env } = context;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
        return errorResponse('Invalid JSON body.', 400);
    }

    const action = String(body.action || '').toLowerCase();
    const categories = await getCategories(env);
    const name = normalizeCategoryName(body.name);

    if (action === 'create') {
        if (!name) {
            return errorResponse('Category name is required.', 400);
        }
        if (categories.some(category => category.name.toLowerCase() === name.toLowerCase())) {
            return errorResponse('Category already exists.', 409);
        }
        if (categories.length >= CATEGORY_DEFAULTS.maxCategories) {
            return errorResponse(`At most ${CATEGORY_DEFAULTS.maxCategories} categories are supported.`, 400);
        }

        let id;
        do {
            id = createCategoryId();
        } while (categories.some(category => category.id === id));

        const category = { id, name };
        categories.push(category);
        await saveCategories(env, categories);
        return jsonResponse({ category, categories });
    }

    const category = findCategory(categories, String(body.id || ''));

    if (action === 'rename') {
        if (!category) {
            return errorResponse('Category not found.', 404);
        }
        if (!name) {
            return errorResponse('Category name is required.', 400);
        }
        if (categories.some(other => other.id !== category.id && other.name.toLowerCase() === name.toLowerCase())) {
            return errorResponse('Category already exists.', 409);
        }

        category.name = name;
        await saveCategories(env, categories);
        return jsonResponse({ category, categories });
    }

    if (action === 'delete') {
        if (!category) {
            return errorResponse('Category not found.', 404);
        }

        const remaining = categories.filter(other => other.id !== category.id);
        await saveCategories(env, remaining);
        return jsonResponse({ categories: remaining });
    }

    return errorResponse('Unknown action.', 400);
}
