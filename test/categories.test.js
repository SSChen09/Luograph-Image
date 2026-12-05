const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

function jsonRequest(url, body) {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('categories', function () {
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

  it('builds a Telegram caption with time, category tag, remark and real filename', async function () {
    const { buildCaption, categoryHashtag, UNCATEGORIZED_LABEL } = await import('../functions/utils/telegram-caption.js');

    const caption = buildCaption({
      timestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
      categoryName: '旅行 照片',
      fileName: 'holiday.png',
      remark: '海边 日落',
    });

    assert.strictEqual(caption, '🕒 2026-01-02 03:04:05 UTC\n🏷 #旅行_照片\n📝 海边 日落\n📄 holiday.png');
    assert.strictEqual(categoryHashtag(''), '#' + UNCATEGORIZED_LABEL);
    assert.strictEqual(categoryHashtag('## 旅行/照片'), '#旅行照片');

    const longCaption = buildCaption({ fileName: 'x'.repeat(2000) });
    assert.ok(Array.from(longCaption).length <= 1024);
    // Telegram measures the limit in UTF-16 code units, so a caption full of
    // emoji must not grow past 1024 of them either.
    assert.ok(longCaption.length <= 1024);

    const emojiCaption = buildCaption({ fileName: '😀'.repeat(600) });
    assert.ok(emojiCaption.length <= 1024);
    assert.strictEqual(emojiCaption, emojiCaption.toWellFormed());
  });

  it('normalizes optional remarks', async function () {
    const { normalizeRemark, MAX_REMARK_LENGTH } = await import('../functions/utils/remark.js');

    assert.strictEqual(normalizeRemark('  海边\n\n日落\t '), '海边 日落');
    assert.strictEqual(normalizeRemark(''), '');
    assert.strictEqual(normalizeRemark(null), '');
    assert.strictEqual(Array.from(normalizeRemark('x'.repeat(300))).length, MAX_REMARK_LENGTH);
  });

  it('returns an empty list when the category registry is missing or invalid', async function () {
    const { getCategories } = await import('../functions/utils/categories.js');

    assert.deepStrictEqual(await getCategories({ img_url: createMockKV() }), []);
    assert.deepStrictEqual(await getCategories({ img_url: createMockKV({ 'category:list': { value: '{bad json', metadata: {} } }) }), []);
  });

  it('serves the read-only category list used by the upload form', async function () {
    const { onRequestGet } = await import('../functions/api/categories.js');
    const img_url = createMockKV({
      'category:list': {
        value: JSON.stringify([{ id: 'cat-bili', name: 'bilibili' }]),
        metadata: {},
      },
    });

    const res = await onRequestGet(makeContext({ env: { img_url } }));

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), {
      categories: [{ id: 'cat-bili', name: 'bilibili' }],
    });
  });

  it('creates, renames and deletes categories', async function () {
    const { onRequestGet, onRequestPost } = await import('../functions/api/manage/categories.js');
    const img_url = createMockKV();
    const env = { img_url };
    const url = 'https://example.com/api/manage/categories';

    let res = await onRequestPost(makeContext({
      request: jsonRequest(url, { action: 'create', name: ' 旅行  照片 ' }),
      env,
    }));
    assert.strictEqual(res.status, 200);
    const created = await res.json();
    assert.deepStrictEqual(created.categories.map(category => category.name), ['旅行 照片']);
    const id = created.categories[0].id;
    assert.match(id, /^cat-[0-9a-f]{8}$/);

    res = await onRequestPost(makeContext({
      request: jsonRequest(url, { action: 'create', name: '旅行 照片' }),
      env,
    }));
    assert.strictEqual(res.status, 409);

    res = await onRequestPost(makeContext({
      request: jsonRequest(url, { action: 'rename', id, name: '风景' }),
      env,
    }));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual((await res.json()).categories.map(category => category.name), ['风景']);

    res = await onRequestGet(makeContext({ env }));
    assert.deepStrictEqual((await res.json()).categories.map(category => category.name), ['风景']);

    res = await onRequestPost(makeContext({
      request: jsonRequest(url, { action: 'delete', id }),
      env,
    }));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual((await res.json()).categories, []);
  });

  it('assigns a category and refreshes the Telegram caption', async function () {
    const { onRequestPost } = await import('../functions/api/manage/category/[id].js');
    const { formatTelegramTimestamp } = await import('../functions/utils/telegram-caption.js');
    const timestamp = 1760000000000;
    const img_url = createMockKV({
      'cat.png': {
        provider: 'telegram',
        TimeStamp: timestamp,
        fileName: 'cat.png',
        fileSize: 11,
        ListType: 'None',
        Label: 'None',
        liked: false,
        telegramMessageId: 42,
        telegramChatId: '-100123',
        remark: '海边',
      },
      'category:list': {
        value: JSON.stringify([{ id: 'cat-aaaaaaaa', name: '旅行' }]),
        metadata: {},
      },
    });

    fetchMock = installFetchMock(async (input, init) => {
      assert.strictEqual(String(input), 'https://api.telegram.org/botbot-token/editMessageCaption');
      assert.strictEqual(init.method, 'POST');
      assert.strictEqual(init.body.get('chat_id'), '-100123');
      assert.strictEqual(init.body.get('message_id'), '42');
      const caption = init.body.get('caption');
      assert.ok(caption.includes(`🕒 ${formatTelegramTimestamp(timestamp)}`));
      assert.ok(caption.includes('#旅行'));
      assert.ok(caption.includes('📝 海边'));
      assert.ok(caption.includes('cat.png'));
      return Response.json({ ok: true, result: true });
    });

    const res = await onRequestPost(makeContext({
      request: jsonRequest('https://example.com/api/manage/category/cat.png', { categoryId: 'cat-aaaaaaaa' }),
      env: { img_url, TG_Bot_Token: 'bot-token' },
      params: { id: 'cat.png' },
    }));

    assert.strictEqual(res.status, 200);
    const metadata = await res.json();
    assert.strictEqual(metadata.categoryId, 'cat-aaaaaaaa');
    assert.strictEqual(img_url.snapshot('cat.png').metadata.categoryId, 'cat-aaaaaaaa');
    assert.strictEqual(fetchMock.calls.length, 1);
  });

  it('clears a category and tags the caption as uncategorized', async function () {
    const { onRequestPost } = await import('../functions/api/manage/category/[id].js');
    const img_url = createMockKV({
      'cat.png': {
        provider: 'telegram',
        TimeStamp: Date.UTC(2026, 0, 2, 3, 4, 5),
        fileName: 'cat.png',
        categoryId: 'cat-aaaaaaaa',
        telegramMessageId: 42,
        telegramChatId: '-100123',
      },
      'category:list': {
        value: JSON.stringify([{ id: 'cat-aaaaaaaa', name: '旅行' }]),
        metadata: {},
      },
    });

    fetchMock = installFetchMock(async (input, init) => {
      assert.ok(init.body.get('caption').includes('#未分类'));
      return Response.json({ ok: true, result: true });
    });

    const res = await onRequestPost(makeContext({
      request: jsonRequest('https://example.com/api/manage/category/cat.png', { categoryId: '' }),
      env: { img_url, TG_Bot_Token: 'bot-token' },
      params: { id: 'cat.png' },
    }));

    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).categoryId, '');
    assert.strictEqual(fetchMock.calls.length, 1);
  });

  it('does not touch Telegram for r2 files', async function () {
    const { onRequestPost } = await import('../functions/api/manage/category/[id].js');
    const img_url = createMockKV({
      'r2-0123456789abcdef0123456789abcdef.png': {
        provider: 'r2',
        TimeStamp: Date.now(),
        fileName: 'cat.png',
        categoryId: '',
      },
      'category:list': {
        value: JSON.stringify([{ id: 'cat-aaaaaaaa', name: '旅行' }]),
        metadata: {},
      },
    });

    fetchMock = installFetchMock(async () => {
      throw new Error('r2 files must not call Telegram');
    });

    const res = await onRequestPost(makeContext({
      request: jsonRequest('https://example.com/api/manage/category/r2-0123456789abcdef0123456789abcdef.png', { categoryId: 'cat-aaaaaaaa' }),
      env: { img_url, TG_Bot_Token: 'bot-token' },
      params: { id: 'r2-0123456789abcdef0123456789abcdef.png' },
    }));

    assert.strictEqual(res.status, 200);
    assert.strictEqual(fetchMock.calls.length, 0);
  });

  it('rejects unknown categories and missing files', async function () {
    const { onRequestPost } = await import('../functions/api/manage/category/[id].js');
    const img_url = createMockKV({
      'cat.png': { fileName: 'cat.png' },
      'category:list': { value: JSON.stringify([{ id: 'cat-aaaaaaaa', name: '旅行' }]) },
    });
    const env = { img_url };

    let res = await onRequestPost(makeContext({
      request: jsonRequest('https://example.com/api/manage/category/cat.png', { categoryId: 'cat-bbbbbbbb' }),
      env,
      params: { id: 'cat.png' },
    }));
    assert.strictEqual(res.status, 400);

    res = await onRequestPost(makeContext({
      request: jsonRequest('https://example.com/api/manage/category/missing.png', { categoryId: '' }),
      env,
      params: { id: 'missing.png' },
    }));
    assert.strictEqual(res.status, 404);
  });
});
