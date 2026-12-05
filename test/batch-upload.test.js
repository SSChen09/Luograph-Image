const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

const MB = 1024 * 1024;

function fileOfSize(name, type, megabytes) {
  return new File([new Uint8Array(Math.round(megabytes * MB))], name, { type });
}

async function createBatchRequest(files, options = {}) {
  const formData = new FormData();
  files.forEach(file => formData.append('file', file));
  if (options.remark !== undefined) {
    formData.append('remark', options.remark);
  }
  if (options.categoryId !== undefined) {
    formData.append('categoryId', options.categoryId);
  }

  return new Request('https://example.com/upload', { method: 'POST', body: formData });
}

function baseEnv(img_url) {
  return {
    disable_telemetry: 'true',
    TG_Bot_Token: 'bot-token',
    TG_Chat_ID: '-100123',
    img_url,
  };
}

function albumMessages(count, { startId = 1, startMessage = 100 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    message_id: startMessage + index,
    document: { file_id: `doc-${startId + index}`, file_size: 10 },
    photo: [{ file_id: `small-${startId + index}`, file_size: 1 }, { file_id: `full-${startId + index}`, file_size: 9 }],
  }));
}

describe('batch upload (merged Telegram messages)', function () {
  let restoreConsole;
  let fetchMock;

  beforeEach(function () {
    restoreConsole = muteConsole();
  });

  afterEach(function () {
    if (fetchMock) {
      fetchMock.restore();
      fetchMock = null;
    }
    restoreConsole();
  });

  it('sends several images as one sendMediaGroup request', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendMediaGroup');
      return Response.json({ ok: true, result: albumMessages(3) });
    });

    const files = [
      new File(['aa'], 'a.png', { type: 'image/png' }),
      new File(['bb'], 'b.png', { type: 'image/png' }),
      new File(['cc'], 'c.png', { type: 'image/png' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files, { remark: '  周末 露营  ' }),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [
      { src: '/file/full-1.png' },
      { src: '/file/full-2.png' },
      { src: '/file/full-3.png' },
    ]);
    assert.strictEqual(fetchMock.calls.length, 1);

    assert.strictEqual(img_url.snapshot('full-1.png').metadata.telegramMessageId, 100);
    assert.strictEqual(img_url.snapshot('full-3.png').metadata.telegramMessageId, 102);
  });

  it('labels each album item with its position and the shared caption', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(init.body.get('chat_id'), '-100123');
      const media = JSON.parse(await init.body.get('media').text());
      assert.deepStrictEqual(media.map(item => item.media), ['attach://file0', 'attach://file1']);
      assert.deepStrictEqual(media.map(item => item.type), ['photo', 'photo']);
      assert.ok(media[0].caption.includes('📄 [1/2] a.png'));
      assert.ok(media[1].caption.includes('📄 [2/2] b.png'));
      assert.ok(media[0].caption.includes('📝 周末 露营'));
      assert.ok(media[1].caption.includes('#未分类'));
      assert.ok(init.body.get('file0') instanceof File);
      assert.ok(init.body.get('file1') instanceof File);
      return Response.json({ ok: true, result: albumMessages(2) });
    });

    const files = [
      new File(['aa'], 'a.png', { type: 'image/png' }),
      new File(['bb'], 'b.png', { type: 'image/png' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files, { remark: '  周末 露营  ' }),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    assert.strictEqual(fetchMock.calls.length, 1);
  });

  it('sends a non-media file on its own next to an image group', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/sendMediaGroup')) {
        const media = JSON.parse(await init.body.get('media').text());
        assert.strictEqual(media.length, 2);
        return Response.json({ ok: true, result: albumMessages(2) });
      }
      assert.ok(url.endsWith('/sendDocument'));
      return Response.json({ ok: true, result: { message_id: 300, document: { file_id: 'solo-doc' } } });
    });

    const files = [
      new File(['aa'], 'a.png', { type: 'image/png' }),
      new File(['bb'], 'b.png', { type: 'image/png' }),
      new File(['cc'], 'notes.txt', { type: 'text/plain' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [
      { src: '/file/full-1.png' },
      { src: '/file/full-2.png' },
      { src: '/file/solo-doc.txt' },
    ]);
    assert.strictEqual(fetchMock.calls.length, 2);
  });

  it('splits more than ten images into several media groups', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input, init) => {
      const media = JSON.parse(await init.body.get('media').text());
      const names = media.map(item => init.body.get(item.media.replace('attach://', '')).name);
      const start = names[0].replace('p', '').replace('.png', '');
      return Response.json({ ok: true, result: albumMessages(media.length, { startId: Number(start), startMessage: Number(start) }) });
    });

    const files = Array.from({ length: 12 }, (_, index) =>
      new File(['x'], `p${index}.png`, { type: 'image/png' }));
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    const body = JSON.parse(await res.text());
    assert.strictEqual(body.length, 12);
    assert.ok(body.every(entry => entry.src));
    assert.strictEqual(fetchMock.calls.length, 2);
    const mediaSizes = [];
    for (const call of fetchMock.calls) {
      mediaSizes.push(JSON.parse(await call.init.body.get('media').text()).length);
    }
    assert.deepStrictEqual(mediaSizes, [10, 2]);
  });

  it('falls back to per-file sends when the album request fails', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();
    let soloSends = 0;

    fetchMock = installFetchMock(async (input, init) => {
      if (String(input).endsWith('/sendMediaGroup')) {
        return Response.json({ ok: false, error_code: 400, description: 'Bad Request: wrong file type' }, { status: 400 });
      }

      assert.ok(String(input).endsWith('/sendDocument'));
      soloSends += 1;
      // A stand-alone message carries no album position label.
      const caption = init.body.get('caption');
      assert.ok(caption.includes('a.txt') || caption.includes('b.txt'));
      assert.ok(!caption.includes('[1/2]') && !caption.includes('[2/2]'));
      return Response.json({ ok: true, result: { message_id: 7, document: { file_id: `solo-doc-${soloSends}` } } });
    });

    const files = [
      new File(['aa'], 'a.txt', { type: 'text/plain' }),
      new File(['bb'], 'b.txt', { type: 'text/plain' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [
      { src: '/file/solo-doc-1.txt' },
      { src: '/file/solo-doc-2.txt' },
    ]);
    assert.strictEqual(fetchMock.calls.length, 3);
  });

  it('fails a single oversized file and keeps the rest of the batch', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async () =>
      Response.json({ ok: true, result: albumMessages(2) }));

    const files = [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File([new Uint8Array(51 * MB)], 'huge.png', { type: 'image/png' }),
      new File(['c'], 'c.png', { type: 'image/png' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 200);
    const body = JSON.parse(await res.text());
    assert.strictEqual(body.length, 3);
    assert.ok(body[0].src);
    assert.match(body[1].error, /File too large for Telegram/);
    assert.ok(body[2].src);
    // Only the two accepted files were handed to Telegram.
    assert.strictEqual(fetchMock.calls.length, 1);
    const media = JSON.parse(await fetchMock.calls[0].init.body.get('media').text());
    assert.strictEqual(media.length, 2);
  });

  it('answers every file when the whole batch is rejected', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input) => {
      if (String(input).endsWith('/sendMediaGroup')) {
        return new Response('boom', { status: 400, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response('boom', { status: 400, headers: { 'Content-Type': 'text/plain' } });
    });

    const files = [
      new File(['a'], 'a.txt', { type: 'text/plain' }),
      new File(['b'], 'b.txt', { type: 'text/plain' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 500);
    const body = JSON.parse(await res.text());
    assert.strictEqual(body.length, 2);
    assert.match(body[0].error, /Telegram (sendMediaGroup|sendDocument) failed: 400 boom/);
    assert.match(body[1].error, /Telegram sendDocument failed: 400 boom/);
  });

  it('validates the category before sending any file', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();
    fetchMock = installFetchMock(async () => {
      throw new Error('Telegram must not be called');
    });

    const files = [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' }),
    ];
    const res = await onRequestPost(makeContext({
      request: await createBatchRequest(files, { categoryId: 'nope' }),
      env: baseEnv(img_url),
    }));

    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(JSON.parse(await res.text()), { error: 'Unknown category.' });
    assert.strictEqual(fetchMock.calls.length, 0);
  });
});

describe('telegram album planning', function () {
  it('chunks photos and videos into ten-item media groups', async function () {
    const { planTelegramBatches } = await import('../functions/utils/telegram-album.js');
    const photos = Array.from({ length: 10 }, (_, index) =>
      ({ type: 'image/png', size: MB, name: `p${index}.png` }));
    const video = { type: 'video/mp4', size: 5 * MB, name: 'v.mp4' };

    const batches = planTelegramBatches([...photos, video]);
    assert.deepStrictEqual(batches.map(batch => batch.length), [10, 1]);
    assert.strictEqual(batches[0][0].file.name, 'p0.png');
  });

  it('keeps the selection order for a single media kind', async function () {
    const { planTelegramBatches } = await import('../functions/utils/telegram-album.js');
    const files = [
      { type: 'image/png', size: MB, name: 'b.png' },
      { type: 'image/png', size: MB, name: 'a.png' },
    ];
    const batches = planTelegramBatches(files);
    assert.deepStrictEqual(batches.map(batch => batch.map(item => item.index)), [[0, 1]]);
  });

  it('puts small non-media files into one attachment album of at most nine', async function () {
    const { planTelegramBatches } = await import('../functions/utils/telegram-album.js');
    const docs = Array.from({ length: 11 }, (_, index) =>
      ({ type: 'text/plain', size: 1024, name: `d${index}.txt` }));

    const lengths = planTelegramBatches(docs).map(batch => batch.length);
    assert.deepStrictEqual(lengths, [9, 2]);
  });

  it('plans a lone small file on its own', async function () {
    const { planTelegramBatches } = await import('../functions/utils/telegram-album.js');
    const batches = planTelegramBatches([{ type: 'text/plain', size: 1024, name: 'a.txt' }]);
    assert.strictEqual(batches.length, 1);
    assert.strictEqual(batches[0].length, 1);
  });
});

describe('media group sender', function () {
  let restoreConsole;

  beforeEach(function () {
    restoreConsole = muteConsole();
  });

  afterEach(function () {
    restoreConsole();
  });

  it('retries items missing from a partial media group on their own', async function () {
    const { sendMediaGroupToTelegram } = await import('../functions/utils/telegram.js');
    const calls = [];
    const fetchMock = installFetchMock(async (input, init) => {
      calls.push(String(input));
      if (String(input).endsWith('/sendMediaGroup')) {
        return Response.json({ ok: true, result: albumMessages(1) });
      }
      return Response.json({ ok: true, result: { message_id: 55, photo: [{ file_id: 'retried', file_size: 3 }] } });
    });

    try {
      const entries = [
        { file: new File(['a'], 'a.png', { type: 'image/png' }), caption: { timestamp: 0, fileName: 'a.png', caption: 'one' } },
        { file: new File(['b'], 'b.png', { type: 'image/png' }), caption: { timestamp: 0, fileName: 'b.png', caption: 'two' } },
      ];
      const results = await sendMediaGroupToTelegram(entries, { TG_Bot_Token: 't', TG_Chat_ID: '-1' });

      assert.strictEqual(results.length, 2);
      assert.strictEqual(results[0].ok, true);
      assert.strictEqual(results[1].ok, true);
      assert.deepStrictEqual(calls.map(url => url.split('/').pop()), ['sendMediaGroup', 'sendPhoto']);
    } finally {
      fetchMock.restore();
    }
  });

  it('does not throw when the album request fails outright', async function () {
    const { sendMediaGroupToTelegram } = await import('../functions/utils/telegram.js');
    const fetchMock = installFetchMock(async () =>
      Response.json({ ok: false, description: 'Bad Request' }, { status: 400 }));

    try {
      const entries = [
        { file: new File(['a'], 'a.txt', { type: 'text/plain' }), caption: { timestamp: 0, fileName: 'a.txt', caption: 'one' } },
        { file: new File(['b'], 'b.txt', { type: 'text/plain' }), caption: { timestamp: 0, fileName: 'b.txt', caption: 'two' } },
      ];
      const results = await sendMediaGroupToTelegram(entries, { TG_Bot_Token: 't', TG_Chat_ID: '-1' });

      assert.strictEqual(results.length, 2);
      assert.deepStrictEqual(results.map(result => result.ok), [false, false]);
      assert.match(results[0].error, /Telegram sendDocument failed: 400 Bad Request/);
    } finally {
      fetchMock.restore();
    }
  });
});
