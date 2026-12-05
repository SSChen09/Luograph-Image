const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

const TG_ENV = {
  TG_Bot_Token: 'bot-token',
  TG_Chat_ID: '-100123',
};

// Bot API ids are '/file/' + 33 chars + extension; Telegraph ids are shorter.
const BOT_ID = 'AgACAgUAAxkBAAIBY2RkZGRkZGRkZGRkAAE1.png';
const TELEGRAM_META = {
  provider: 'telegram',
  telegramMessageId: 42,
  telegramChatId: '-100123',
  fileName: 'cat.png',
};

const baseR2Meta = {
  provider: 'r2',
  fileName: 'cat.png',
  fileSize: 123,
};

function createMockR2() {
  const deleted = [];
  return {
    deleted,
    async delete(key) {
      deleted.push(key);
    },
  };
}

function telegramOk(description = 'ok') {
  return new Response(JSON.stringify({ ok: true, result: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function telegramError(status, description) {
  return new Response(JSON.stringify({ ok: false, error_code: status, description }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('deleting the source file with the record', function () {
  let restoreConsole;

  beforeEach(function () {
    restoreConsole = muteConsole();
  });

  afterEach(function () {
    restoreConsole();
  });

  it('deletes the R2 object before removing the record', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const r2 = createMockR2();
    const img_url = createMockKV({ 'r2-abc123.png': { ...baseR2Meta } });

    const result = await deleteFileRecord({ img_url, img_r2: r2 }, 'r2-abc123.png');

    assert.deepStrictEqual(result, {
      deleted: true,
      id: 'r2-abc123.png',
      sourceDeleted: true,
      sourceState: 'deleted',
      sourceNote: '源文件已删除',
    });
    assert.deepStrictEqual(r2.deleted, ['r2-abc123.png']);
    assert.strictEqual(img_url.snapshot('r2-abc123.png'), undefined);
  });

  it('never deletes an R2 object for an id it does not own', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const r2 = createMockR2();
    // A forged short id must not reach the bucket at all.
    const img_url = createMockKV({ 'cat.png': { ...TELEGRAM_META } });

    const result = await deleteFileRecord({ img_url, img_r2: r2, ...TG_ENV }, 'cat.png');

    assert.strictEqual(result.sourceDeleted, false);
    assert.strictEqual(result.sourceState, 'unsupported');
    assert.deepStrictEqual(r2.deleted, []);
  });

  it('deletes the Telegram message that carries a Bot API file', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const mock = installFetchMock(() => telegramOk());
    const img_url = createMockKV({ [BOT_ID]: { ...TELEGRAM_META } });

    try {
      const result = await deleteFileRecord({ img_url, ...TG_ENV }, BOT_ID);

      assert.strictEqual(result.sourceDeleted, true);
      assert.strictEqual(mock.calls.length, 1);
      assert.ok(mock.calls[0].url.endsWith('/deleteMessage'));
      assert.strictEqual(mock.calls[0].init.body.get('chat_id'), '-100123');
      assert.strictEqual(mock.calls[0].init.body.get('message_id'), '42');
      assert.strictEqual(img_url.snapshot(BOT_ID), undefined);
    } finally {
      mock.restore();
    }
  });

  it('prefers the chat id stored with the file over the current TG_Chat_ID', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const mock = installFetchMock(() => telegramOk());
    const img_url = createMockKV({
      [BOT_ID]: { ...TELEGRAM_META, telegramChatId: '-100999' },
    });

    try {
      await deleteFileRecord({ img_url, ...TG_ENV }, BOT_ID);
      assert.strictEqual(mock.calls[0].init.body.get('chat_id'), '-100999');
    } finally {
      mock.restore();
    }
  });

  it('treats an already deleted Telegram message as deleted', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const mock = installFetchMock(() =>
      telegramError(400, 'Bad Request: message to delete not found'));
    const img_url = createMockKV({ [BOT_ID]: { ...TELEGRAM_META } });

    try {
      const result = await deleteFileRecord({ img_url, ...TG_ENV }, BOT_ID);
      assert.strictEqual(result.sourceDeleted, true);
      assert.strictEqual(img_url.snapshot(BOT_ID), undefined);
    } finally {
      mock.restore();
    }
  });

  it('keeps the record and reports failure when Telegram refuses the delete', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const mock = installFetchMock(() =>
      telegramError(403, 'Forbidden: bot was kicked from the chat'));
    const img_url = createMockKV({ [BOT_ID]: { ...TELEGRAM_META } });

    try {
      const result = await deleteFileRecord({ img_url, ...TG_ENV }, BOT_ID);

      assert.strictEqual(result.deleted, true);
      assert.strictEqual(result.sourceDeleted, false);
      assert.strictEqual(result.sourceState, 'failed');
      assert.match(result.sourceError, /bot was kicked/);
      // The record still goes, so the dashboard is not stuck with a broken row.
      assert.strictEqual(img_url.snapshot(BOT_ID), undefined);
    } finally {
      mock.restore();
    }
  });

  it('removes the record without a source when R2 is not bound', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const img_url = createMockKV({ 'r2-abc123.png': { ...baseR2Meta } });

    const result = await deleteFileRecord({ img_url }, 'r2-abc123.png');

    assert.strictEqual(result.sourceState, 'unavailable');
    assert.strictEqual(result.sourceDeleted, false);
    assert.strictEqual(img_url.snapshot('r2-abc123.png'), undefined);
  });

  it('cleans short links and pretty paths only after the source is handled', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const img_url = createMockKV({
      'r2-abc123.png': {
        ...baseR2Meta,
        shortId: 'AbC123',
        prettyPath: 'pets/cat.png',
      },
      'short:AbC123': { target: 'r2-abc123.png' },
      'path:pets/cat.png': { target: 'r2-abc123.png' },
    });

    const result = await deleteFileRecord({ img_url, img_r2: createMockR2() }, 'r2-abc123.png');

    assert.strictEqual(result.sourceDeleted, true);
    assert.strictEqual(img_url.snapshot('short:AbC123'), undefined);
    assert.strictEqual(img_url.snapshot('path:pets/cat.png'), undefined);
    // The source is deleted before the mapping keys disappear.
    assert.deepStrictEqual(img_url.operations.delete, [
      'r2-abc123.png',
      'short:AbC123',
      'path:pets/cat.png',
    ]);
  });

  it('deletes one album member without touching its siblings', async function () {
    const { onRequest } = await import('../functions/api/manage/delete/[id].js');
    const mock = installFetchMock(() => telegramOk());
    const first = 'AgACAgUAAxkBAAIBY2RkZGRkZGRkZGRkAAE1a.png';
    const second = 'AgACAgUxkBAAIBY2RkZGRkZGRkZGRkAAE1b.png';
    // Every album item is its own Telegram message, so only the deleted
    // record's message goes; the sibling record and its message stay.
    const img_url = createMockKV({
      [first]: { ...TELEGRAM_META, telegramMessageId: 42 },
      [second]: { ...TELEGRAM_META, telegramMessageId: 43 },
    });

    try {
      const res = await onRequest(makeContext({
        env: { img_url, ...TG_ENV },
        params: { id: first },
      }));

      const body = await res.json();
      assert.strictEqual(body.sourceDeleted, true);
      assert.strictEqual(mock.calls.length, 1);
      assert.strictEqual(mock.calls[0].init.body.get('message_id'), '42');
      assert.strictEqual(img_url.snapshot(first), undefined);
      assert.ok(img_url.snapshot(second), 'the sibling record must survive');
    } finally {
      mock.restore();
    }
  });

  it('marks a message older than 48 hours as a permanent failure', async function () {
    const { onRequest } = await import('../functions/api/manage/delete/[id].js');
    const mock = installFetchMock(() => new Response(JSON.stringify({
      ok: false,
      description: "Bad Request: message can't be deleted for everyone",
    }), { status: 400 }));
    const img_url = createMockKV({ [BOT_ID]: { ...TELEGRAM_META } });

    try {
      const res = await onRequest(makeContext({
        env: { img_url, ...TG_ENV },
        params: { id: BOT_ID },
      }));

      const body = await res.json();
      assert.strictEqual(body.deleted, true);
      assert.strictEqual(body.sourceDeleted, false);
      assert.strictEqual(body.sourceState, 'too_old');
      assert.match(body.sourceNote, /48 小时/);
      assert.strictEqual(img_url.snapshot(BOT_ID), undefined);
    } finally {
      mock.restore();
    }
  });

  it('reports a missing record without touching storage', async function () {
    const { deleteFileRecord } = await import('../functions/utils/delete-file.js');
    const r2 = createMockR2();
    const img_url = createMockKV({});

    // No KV record means nothing proves the id is ours — do not delete by id.
    const result = await deleteFileRecord({ img_url, img_r2: r2 }, 'r2-unknown.png');

    assert.strictEqual(result.sourceState, 'not_found');
    assert.match(result.sourceNote, /记录不存在/);
    assert.deepStrictEqual(r2.deleted, []);
  });
});

describe('batch delete endpoint', function () {
  let restoreConsole;

  beforeEach(function () {
    restoreConsole = muteConsole();
  });

  afterEach(function () {
    restoreConsole();
  });

  function batchRequest(ids) {
    return new Request('https://example.com/api/manage/delete/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  }

  it('deletes every R2 record and source in one request', async function () {
    const { onRequestPost } = await import('../functions/api/manage/delete/batch.js');
    const r2 = createMockR2();
    const img_url = createMockKV({
      'r2-a.png': { ...baseR2Meta, fileName: 'a.png' },
      'r2-b.png': { ...baseR2Meta, fileName: 'b.png' },
    });

    const res = await onRequestPost(makeContext({
      request: batchRequest(['r2-a.png', 'r2-b.png']),
      env: { img_url, img_r2: r2 },
    }));

    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.deepStrictEqual(body.results.map(r => r.id), ['r2-a.png', 'r2-b.png']);
    assert.ok(body.results.every(r => r.sourceDeleted === true));
    assert.deepStrictEqual(r2.deleted.sort(), ['r2-a.png', 'r2-b.png']);
    assert.strictEqual(img_url.snapshot('r2-a.png'), undefined);
    assert.strictEqual(img_url.snapshot('r2-b.png'), undefined);
  });

  it('reports Telegraph entries as record-only deletes', async function () {
    const { onRequestPost } = await import('../functions/api/manage/delete/batch.js');
    const img_url = createMockKV({ 'cat.png': { ...TELEGRAM_META } });

    const res = await onRequestPost(makeContext({
      request: batchRequest(['cat.png']),
      env: { img_url, ...TG_ENV },
    }));

    const body = await res.json();
    assert.strictEqual(body.results[0].sourceState, 'unsupported');
    assert.match(body.results[0].sourceNote, /Telegraph/);
  });

  it('deletes a batch of Bot API files by message id, one call each', async function () {
    const { onRequestPost } = await import('../functions/api/manage/delete/batch.js');
    const mock = installFetchMock(() => telegramOk());
    const first = 'AgACAgUAAxkBAAIBY2RkZGRkZGRkZGRkAAE1a.png';
    const second = 'AgACAgUxkBAAIBY2RkZGRkZGRkZGRkAAE1b.png';
    const img_url = createMockKV({
      [first]: { ...TELEGRAM_META, telegramMessageId: 42 },
      [second]: { ...TELEGRAM_META, telegramMessageId: 43 },
    });

    try {
      const res = await onRequestPost(makeContext({
        request: batchRequest([first, second]),
        env: { img_url, ...TG_ENV },
      }));

      const body = await res.json();
      assert.ok(body.results.every(result => result.sourceDeleted === true));
      assert.deepStrictEqual(
        mock.calls.map(call => call.init.body.get('message_id')).sort(),
        ['42', '43'],
      );
      assert.strictEqual(img_url.snapshot(first), undefined);
      assert.strictEqual(img_url.snapshot(second), undefined);
    } finally {
      mock.restore();
    }
  });

  it('rejects an empty id list and a non-JSON body', async function () {
    const { onRequestPost } = await import('../functions/api/manage/delete/batch.js');

    const empty = await onRequestPost(makeContext({
      request: batchRequest([]),
      env: { img_url: createMockKV({}) },
    }));
    assert.strictEqual(empty.status, 400);

    const bad = await onRequestPost(makeContext({
      request: new Request('https://example.com/api/manage/delete/batch', { method: 'POST', body: 'nope' }),
      env: { img_url: createMockKV({}) },
    }));
    assert.strictEqual(bad.status, 400);
  });

  it('rejects oversized batches', async function () {
    const { onRequestPost } = await import('../functions/api/manage/delete/batch.js');
    const ids = Array.from({ length: 501 }, (_, index) => `r2-${index}.png`);

    const res = await onRequestPost(makeContext({
      request: batchRequest(ids),
      env: { img_url: createMockKV({}) },
    }));

    assert.strictEqual(res.status, 400);
  });
});
