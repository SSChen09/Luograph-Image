import { jsonResponse } from "../../../utils/http.js";
import { deleteFileRecords } from "../../../utils/delete-file.js";

const MAX_BATCH = 500;

// Deletes several records (and their sources) in one request so the dashboard
// does not fire one request per selected file. Body: { ids: ["a.png", ...] }.
// The response is one result per id, in request order:
//   { id, deleted, sourceDeleted, sourceState, sourceNote, sourceError? }
export async function onRequestPost(context) {
    const { request, env } = context;

    let body;
    try {
        body = await request.json();
    } catch {
        return jsonResponse({ error: 'Expected a JSON body: { "ids": [...] }' }, { status: 400 });
    }

    const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string' && id) : [];
    if (!ids.length) {
        return jsonResponse({ error: 'No file ids provided.' }, { status: 400 });
    }
    if (ids.length > MAX_BATCH) {
        return jsonResponse({ error: `At most ${MAX_BATCH} files can be deleted per request.` }, { status: 400 });
    }

    const results = await deleteFileRecords(env, ids);

    return jsonResponse({ results });
}
