import { isBotApiId, telegramProvider } from './telegram.js';
import { r2Provider } from './r2.js';

// Storage provider contract:
//   key                                       - tag persisted in KV metadata for provenance
//   validateConfig(env)                       - throws when required bindings/vars are missing
//   upload(env, file, { fileName, fileExtension }) -> long file id (string)
//   fetchFile(env, request, url, fileId)      -> Response with the file body
const PROVIDERS = {
    [telegramProvider.key]: telegramProvider,
    [r2Provider.key]: r2Provider,
};

export function getUploadProvider(env) {
    const name = (env.STORAGE_PROVIDER || telegramProvider.key).toLowerCase();
    const provider = PROVIDERS[name];

    if (!provider) {
        throw new Error(`Unknown STORAGE_PROVIDER: ${env.STORAGE_PROVIDER}`);
    }

    return provider;
}

// Ids are self-describing (R2 ids carry the 'r2-' prefix), so serving does not
// depend on a KV metadata read; ids that predate providers are Telegram/Telegraph.
export function getServingProvider(fileId) {
    if (r2Provider.ownsId(fileId)) {
        return r2Provider;
    }

    return telegramProvider;
}

// Returns the provider that physically stores fileId, or null when the id does
// not belong to any provider. Deletion MUST go through this check: R2 deletes
// are idempotent and Telegram message deletion needs the id to be a Bot API id,
// so a forged or malformed id could otherwise remove an unrelated object.
export function getOwningProvider(fileId) {
    if (r2Provider.ownsId(fileId)) {
        return r2Provider;
    }

    // Legacy Telegraph ids predate the provider contract and cannot be deleted.
    if (!isBotApiId(fileId)) {
        return null;
    }

    return telegramProvider;
}
