const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

describe('upload function', function () {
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

  async function createUploadRequest(file, remark, categoryId) {
    const formData = new FormData();
    formData.append('file', file);
    if (remark !== undefined) {
      formData.append('remark', remark);
    }
    if (categoryId !== undefined) {
      formData.append('categoryId', categoryId);
    }

    return new Request('https://example.com/upload', {
      method: 'POST',
      body: formData,
    });
  }

  it('uploads images with sendPhoto and stores metadata in KV', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendPhoto');
      assert.strictEqual(init.method, 'POST');
      assert.strictEqual(init.body.get('chat_id'), '-100123');
      assert.ok(init.body.get('photo') instanceof File);
      const caption = init.body.get('caption');
      assert.ok(caption.includes('cat.png'));
      assert.ok(caption.includes('#未分类'));
      assert.ok(caption.includes('📝 周末 露营'));

      return Response.json({
        ok: true,
        result: {
          message_id: 99,
          photo: [
            { file_id: 'small-id', file_size: 10 },
            { file_id: 'large-id', file_size: 20 },
          ],
        },
      });
    });

    const request = await createUploadRequest(new File(['image-bytes'], 'cat.png', { type: 'image/png' }), '  周末 露营  ');
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/large-id.png' }]);
    assert.strictEqual(fetchMock.calls.length, 1);

    const stored = img_url.snapshot('large-id.png');
    assert.strictEqual(stored.value, '');
    assert.strictEqual(stored.metadata.ListType, 'None');
    assert.strictEqual(stored.metadata.Label, 'None');
    assert.strictEqual(stored.metadata.fileName, 'cat.png');
    assert.strictEqual(stored.metadata.fileSize, 11);
    assert.strictEqual(stored.metadata.liked, false);
    assert.strictEqual(stored.metadata.categoryId, '');
    assert.strictEqual(stored.metadata.remark, '周末 露营');
    assert.strictEqual(stored.metadata.telegramMessageId, 99);
    assert.strictEqual(stored.metadata.telegramChatId, '-100123');
    assert.ok(Number.isFinite(stored.metadata.TimeStamp));
  });

  it('retries failed image uploads as documents', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async (input, init, calls) => {
      if (calls.length === 1) {
        assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendPhoto');
        assert.ok(init.body.get('photo') instanceof File);
        assert.ok(init.body.get('caption').includes('cat.webp'));
        assert.ok(init.body.get('caption').includes('📝 海边 日落'));
        return Response.json({ ok: false, description: 'Bad Request: wrong file identifier' }, { status: 400 });
      }

      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      assert.ok(init.body.get('document') instanceof File);
      assert.ok(init.body.get('caption').includes('cat.webp'));
      assert.ok(init.body.get('caption').includes('📝 海边 日落'));
      return Response.json({
        ok: true,
        result: {
          document: { file_id: 'doc-id' },
        },
      });
    });

    const request = await createUploadRequest(new File(['image-bytes'], 'cat.webp', { type: 'image/webp' }), '  海边  日落 ');
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/doc-id.webp' }]);
    assert.strictEqual(fetchMock.calls.length, 2);
  });

  it('sends images over the multipart photo limit as documents', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      assert.ok(init.body.get('document') instanceof File);
      assert.ok(init.body.get('caption').includes('huge.png'));
      return Response.json({
        ok: true,
        result: {
          message_id: 101,
          document: { file_id: 'huge-id' },
        },
      });
    });

    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' });
    const request = await createUploadRequest(big);
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/huge-id.png' }]);
    // A 10 MB+ photo fails outright as multipart, so it must go out as a
    // document on the first try instead of being retried as one.
    assert.strictEqual(fetchMock.calls.length, 1);
  });

  it('sends audio formats sendAudio rejects as documents', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      assert.ok(init.body.get('document') instanceof File);
      assert.ok(init.body.get('caption').includes('take.wav'));
      return Response.json({
        ok: true,
        result: {
          message_id: 102,
          document: { file_id: 'wav-id' },
        },
      });
    });

    const request = await createUploadRequest(new File(['RIFF'], 'take.wav', { type: 'audio/x-wav' }));
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/wav-id.wav' }]);
    // sendAudio is documented for MP3/M4A only, so the request must never be
    // wasted on it for other audio containers.
    assert.strictEqual(fetchMock.calls.length, 1);
  });

  it('retries rejected audio uploads as documents', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async (input, init, calls) => {
      if (calls.length === 1) {
        assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendAudio');
        assert.ok(init.body.get('audio') instanceof File);
        return Response.json({ ok: false, description: 'Bad Request: wrong file type' }, { status: 400 });
      }

      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      assert.ok(init.body.get('document') instanceof File);
      return Response.json({
        ok: true,
        result: {
          message_id: 103,
          document: { file_id: 'mp3-id' },
        },
      });
    });

    const request = await createUploadRequest(new File(['ID3'], 'song.mp3', { type: 'audio/mpeg' }));
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/mp3-id.mp3' }]);
    assert.strictEqual(fetchMock.calls.length, 2);
  });

  it('uploads non-media files with sendDocument', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      assert.strictEqual(init.body.get('chat_id'), '-100123');
      assert.ok(init.body.get('document') instanceof File);
      return Response.json({
        ok: true,
        result: {
          document: { file_id: 'doc-id' },
        },
      });
    });

    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/doc-id.txt' }]);
  });

  it('returns a JSON error when the upload form has no file field', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const request = new Request('https://example.com/upload', {
      method: 'POST',
      body: new FormData(),
    });

    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 500);
    assert.deepStrictEqual(JSON.parse(await res.text()), { error: 'No file uploaded' });
  });

  it('requires basic auth when upload credentials are configured', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));

    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        UPLOAD_BASIC_USER: 'uploader',
        UPLOAD_BASIC_PASS: 'secret',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.headers.get('WWW-Authenticate'), 'Basic realm="my scope", charset="UTF-8"');
    assert.strictEqual(await res.text(), 'You need to login.');
  });

  it('rejects invalid upload basic auth credentials', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    request.headers.set('Authorization', `Basic ${btoa('uploader:wrong')}`);

    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        UPLOAD_BASIC_USER: 'uploader',
        UPLOAD_BASIC_PASS: 'secret',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 401);
    assert.strictEqual(await res.text(), 'Invalid upload credentials.');
  });

  it('allows uploads with valid basic auth credentials', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async input => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      return Response.json({
        ok: true,
        result: {
          document: { file_id: 'doc-id' },
        },
      });
    });

    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    request.headers.set('Authorization', `Basic ${btoa('uploader:secret')}`);

    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        UPLOAD_BASIC_USER: 'uploader',
        UPLOAD_BASIC_PASS: 'secret',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/file/doc-id.txt' }]);
    assert.strictEqual(img_url.operations.put.length, 1);
    assert.strictEqual(img_url.operations.put[0].key, 'doc-id.txt');
  });

  it('returns a short link and stores the mapping when short URLs are enabled', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV();

    fetchMock = installFetchMock(async () => Response.json({
      ok: true,
      result: { document: { file_id: 'doc-id' } },
    }));

    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        ENABLE_SHORT_URLS: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 200);
    const [entry] = JSON.parse(await res.text());
    const match = entry.src.match(/^\/file\/([A-Za-z0-9]{6})$/);
    assert.ok(match, `expected a short link, got ${entry.src}`);

    const shortId = match[1];
    assert.strictEqual(img_url.snapshot('doc-id.txt').metadata.shortId, shortId);
    assert.strictEqual(img_url.snapshot(`short:${shortId}`).metadata.target, 'doc-id.txt');
  });

  it('stores a category and returns a pretty category URL', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV({
      'category:list': {
        value: JSON.stringify([{ id: 'cat-bili', name: 'bilibili' }]),
        metadata: {},
      },
    });

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendPhoto');
      const caption = init.body.get('caption');
      assert.ok(caption.includes('🏷 #bilibili'));
      assert.ok(caption.includes('📄 xxx.jpg'));
      assert.ok(caption.includes('📝 分类测试'));
      return Response.json({
        ok: true,
        result: {
          message_id: 101,
          photo: [{ file_id: 'large-id', file_size: 20 }],
        },
      });
    });

    const request = await createUploadRequest(
      new File(['image-bytes'], 'xxx.jpg', { type: 'image/jpeg' }),
      '分类测试',
      'cat-bili',
    );
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/bilibili/xxx.jpg' }]);

    const stored = img_url.snapshot('large-id.jpg');
    assert.strictEqual(stored.metadata.categoryId, 'cat-bili');
    assert.strictEqual(stored.metadata.prettyPath, 'bilibili/xxx.jpg');
    assert.strictEqual(stored.metadata.telegramMessageId, 101);

    const mapping = img_url.snapshot('path:bilibili/xxx.jpg');
    assert.strictEqual(mapping.value, 'large-id.jpg');
    assert.strictEqual(mapping.metadata.target, 'large-id.jpg');
  });

  it('adds a suffix when the pretty category URL is already taken', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV({
      'category:list': {
        value: JSON.stringify([{ id: 'cat-bili', name: 'bilibili' }]),
        metadata: {},
      },
      'path:bilibili/xxx.jpg': {
        value: 'old-id.jpg',
        metadata: { target: 'old-id.jpg' },
      },
    });

    fetchMock = installFetchMock(async () => Response.json({
      ok: true,
      result: { photo: [{ file_id: 'large-id', file_size: 20 }] },
    }));

    const request = await createUploadRequest(
      new File(['image-bytes'], 'xxx.jpg', { type: 'image/jpeg' }),
      undefined,
      'cat-bili',
    );
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(await res.text()), [{ src: '/bilibili/xxx-2.jpg' }]);
    assert.strictEqual(img_url.snapshot('path:bilibili/xxx-2.jpg').value, 'large-id.jpg');
  });

  it('rejects an unknown category before uploading the file', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const img_url = createMockKV({
      'category:list': {
        value: JSON.stringify([{ id: 'cat-bili', name: 'bilibili' }]),
        metadata: {},
      },
    });

    fetchMock = installFetchMock(async () => new Response('should not upload', { status: 500 }));

    const request = await createUploadRequest(
      new File(['image-bytes'], 'xxx.jpg', { type: 'image/jpeg' }),
      undefined,
      'cat-missing',
    );
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
        img_url,
      },
    }));

    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(JSON.parse(await res.text()), { error: 'Unknown category.' });
    assert.strictEqual(fetchMock.calls.length, 0);
  });

  it('returns a clear error when Telegram responds with non-JSON text', async function () {
    const { onRequestPost } = await import('../functions/upload.js');

    fetchMock = installFetchMock(async input => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/sendDocument');
      return new Response('error code: 502', {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      });
    });

    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    const res = await onRequestPost(makeContext({
      request,
      env: {
        disable_telemetry: 'true',
        TG_Bot_Token: 'bot-token',
        TG_Chat_ID: '-100123',
      },
    }));

    assert.strictEqual(res.status, 500);
    assert.deepStrictEqual(JSON.parse(await res.text()), {
      error: 'Telegram sendDocument failed: 502 error code: 502',
    });
  });

  it('returns a clear error when Telegram environment variables are missing', async function () {
    const { onRequestPost } = await import('../functions/upload.js');
    const request = await createUploadRequest(new File(['hello'], 'notes.txt', { type: 'text/plain' }));

    const res = await onRequestPost(makeContext({
      request,
      env: { disable_telemetry: 'true' },
    }));

    assert.strictEqual(res.status, 500);
    assert.deepStrictEqual(JSON.parse(await res.text()), {
      error: 'Missing required environment variable: TG_Bot_Token',
    });
  });
});
