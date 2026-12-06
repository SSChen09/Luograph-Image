const assert = require('assert');
const { createMockKV, installFetchMock, makeContext, muteConsole } = require('./helpers');

const baseMetadata = {
  TimeStamp: 1710000000000,
  ListType: 'None',
  Label: 'None',
  liked: false,
  fileName: 'cat.png',
  fileSize: 123,
};

describe('file response caching (FILE_CACHE_TTL)', function () {
  let restoreConsole;
  let fetchMock;

  beforeEach(function () {
    restoreConsole = muteConsole();
    fetchMock = installFetchMock(async () => new Response('image-body', {
      status: 200,
      headers: { 'Content-Type': 'image/png' },
    }));
  });

  afterEach(function () {
    fetchMock.restore();
    fetchMock = null;
    restoreConsole();
  });

  async function requestFile(env, headers = {}) {
    const { onRequest } = await import('../functions/file/[id].js');

    return onRequest(makeContext({
      request: new Request('https://example.com/file/cat.png', { headers }),
      env,
      params: { id: 'cat.png' },
    }));
  }

  function envWith(value) {
    const env = { img_url: createMockKV({ 'cat.png': baseMetadata }) };
    if (value !== undefined) env.FILE_CACHE_TTL = value;
    return env;
  }

  it('sends no Cache-Control when FILE_CACHE_TTL is unset', async function () {
    const res = await requestFile(envWith());
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('Cache-Control'), null);
  });

  it('marks the file response publicly cacheable when FILE_CACHE_TTL is set', async function () {
    const res = await requestFile(envWith('3600'));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('Cache-Control'), 'public, max-age=3600');
  });

  it('truncates fractional TTL values', async function () {
    const res = await requestFile(envWith('86400.9'));
    assert.strictEqual(res.headers.get('Cache-Control'), 'public, max-age=86400');
  });

  it('ignores invalid or non-positive TTL values', async function () {
    for (const value of ['abc', '0', '-60', '']) {
      const res = await requestFile(envWith(value));
      assert.strictEqual(res.headers.get('Cache-Control'), null, `unexpected header for ${JSON.stringify(value)}`);
    }
  });

  it('does not cache rejected hotlink responses', async function () {
    const env = envWith('3600');
    env.ALLOWED_REFERERS = 'myblog.com';

    const res = await requestFile(env, { Referer: 'https://evil.example.net/page' });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers.get('Cache-Control'), null);
  });

  it('caches pretty category URLs through the shared handler', async function () {
    const env = {
      img_url: createMockKV({
        '019.png': baseMetadata,
        'path:mowt_bilibili/019.png': { value: '019.png', metadata: { target: '019.png' } },
      }),
      FILE_CACHE_TTL: '86400',
    };

    const { onRequest } = await import('../functions/[category]/[name].js');
    const res = await onRequest(makeContext({
      request: new Request('https://example.com/mowt_bilibili/019.png'),
      env,
      params: { category: 'mowt_bilibili', name: '019.png' },
    }));

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('Cache-Control'), 'public, max-age=86400');
  });
});
