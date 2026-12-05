import { jsonResponse } from "../../../utils/http.js";
import { deleteFileRecord } from "../../../utils/delete-file.js";

// Removes the recorded file and, when the storage backend allows it, the file
// itself: an R2 object is deleted directly and a Bot API file by deleting the
// Telegram message that carries it. Legacy Telegraph files have no delete API —
// their record is removed and the response says the source is still there.
export async function onRequest(context) {
    const { env, params } = context;

    const result = await deleteFileRecord(env, params.id);

    if (!result.deleted) {
        return jsonResponse(result, { status: 500 });
    }

    return jsonResponse(result);
}
