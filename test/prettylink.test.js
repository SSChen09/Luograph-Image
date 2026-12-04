const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

describe('pretty category links', function () {
  it('builds URL-safe category/file segments', async function () {
    const {
      buildPrettyPath,
      categoryPathSegment,
      filePathSegment,
    } = await import('../functions/utils/prettylink.js');

    assert.strictEqual(buildPrettyPath('bilibili', 'xxx.jpg'), 'bilibili/xxx.jpg');
    assert.strictEqual(categoryPathSegment('## bilibili'), 'bilibili');
    assert.strictEqual(categoryPathSegment(' 旅行  照片 '), '旅行-照片');
    assert.strictEqual(categoryPathSegment('a/b?c#d'), 'a-b-c-d');
    assert.strictEqual(filePathSegment('my photo.png'), 'my-photo.png');
    assert.strictEqual(filePathSegment('../../xxx.jpg'), 'xxx.jpg');
    assert.strictEqual(filePathSegment(''), 'file');
  });

  it('allocates a unique path, resolves it and deletes it', async function () {
    const {
      allocatePrettyPath,
      deletePrettyPath,
      resolvePrettyPath,
    } = await import('../functions/utils/prettylink.js');
    const img_url = createMockKV();
    const env = { img_url };

    const first = await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'long-1.jpg');
    assert.strictEqual(first, 'bilibili/xxx.jpg');
    assert.strictEqual(img_url.snapshot('path:bilibili/xxx.jpg').value, 'long-1.jpg');
    assert.strictEqual(img_url.snapshot('path:bilibili/xxx.jpg').metadata.target, 'long-1.jpg');
    assert.strictEqual(await resolvePrettyPath(env, 'bilibili', 'xxx.jpg'), 'long-1.jpg');

    const second = await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'long-2.jpg');
    assert.strictEqual(second, 'bilibili/xxx-2.jpg');
    assert.strictEqual(await resolvePrettyPath(env, 'bilibili', 'xxx-2.jpg'), 'long-2.jpg');

    // Re-claiming the same name for the same file is idempotent.
    assert.strictEqual(await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'long-1.jpg'), 'bilibili/xxx.jpg');

    await deletePrettyPath(env, 'bilibili/xxx.jpg');
    assert.strictEqual(await resolvePrettyPath(env, 'bilibili', 'xxx.jpg'), null);
  });

  it('adds the numeric suffix before the extension', async function () {
    const { allocatePrettyPath } = await import('../functions/utils/prettylink.js');
    const img_url = createMockKV();
    const env = { img_url };

    assert.strictEqual(await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'a.jpg'), 'bilibili/xxx.jpg');
    assert.strictEqual(await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'b.jpg'), 'bilibili/xxx-2.jpg');
    assert.strictEqual(await allocatePrettyPath(env, 'bilibili', 'xxx.jpg', 'c.jpg'), 'bilibili/xxx-3.jpg');
  });

  it('serves both root and /file pretty URLs and returns 404 for unknown paths', async function () {
    let restoreConsole = muteConsole();
    let fetchMock = installFetchMock(async input => {
      assert.strictEqual(String(input), 'https://telegra.ph//file/long-1.jpg');
      return new Response('image-body', {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    });

    try {
      const root = await import('../functions/[category]/[name].js');
      const img_url = createMockKV({
        'path:bilibili/xxx.jpg': { value: 'long-1.jpg', metadata: { target: 'long-1.jpg' } },
      });
      const env = { img_url };

      let res = await root.onRequest(makeContext({
        request: new Request('https://example.com/bilibili/xxx.jpg'),
        env,
        params: { category: 'bilibili', name: 'xxx.jpg' },
      }));
      assert.strictEqual(res.status, 200);
      assert.strictEqual(await res.text(), 'image-body');
      assert.strictEqual(res.headers.get('Content-Type'), 'image/jpeg');

      const prefixed = await import('../functions/file/[category]/[name].js');
      res = await prefixed.onRequest(makeContext({
        request: new Request('https://example.com/file/bilibili/xxx.jpg'),
        env,
        params: { category: 'bilibili', name: 'xxx.jpg' },
      }));
      assert.strictEqual(res.status, 200);

      res = await root.onRequest(makeContext({
        request: new Request('https://example.com/bilibili/missing.jpg'),
        env,
        params: { category: 'bilibili', name: 'missing.jpg' },
      }));
      assert.strictEqual(res.status, 404);
    } finally {
      fetchMock.restore();
      restoreConsole();
    }
  });
});
