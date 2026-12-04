import { jsonResponse } from '../utils/http.js';
import { getCategories } from '../utils/categories.js';

// Read-only category list used by the public upload form. Creating, renaming
// and deleting categories stays behind the dashboard's Basic auth middleware.
export async function onRequestGet(context) {
    return jsonResponse({ categories: await getCategories(context.env) }, {
        headers: { 'Cache-Control': 'no-store' },
    });
}
