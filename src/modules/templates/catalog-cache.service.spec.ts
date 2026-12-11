import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { CatalogCacheService } from './catalog-cache.service.js';

const SECRET = 'x'.repeat(40);

function service(env: Partial<Env>): CatalogCacheService {
  const values: Partial<Env> = {
    NODE_ENV: 'development',
    FRONTEND_URL: 'http://localhost:3000',
    ...env,
  };
  const config = {
    get: (key: keyof Env) => values[key],
  } as unknown as ConfigService<Env, true>;
  return new CatalogCacheService(config);
}

describe('CatalogCacheService', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to the website with the shared secret', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await service({ CATALOG_REVALIDATE_SECRET: SECRET }).expire('test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:3000/internal/catalog-revalidate');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ authorization: `Bearer ${SECRET}` });
  });

  it('does nothing without a secret', async () => {
    await service({}).expire('test');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing in the test environment', async () => {
    await service({
      NODE_ENV: 'test',
      CATALOG_REVALIDATE_SECRET: SECRET,
    }).expire('test');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when the website is unreachable or refuses', async () => {
    const s = service({ CATALOG_REVALIDATE_SECRET: SECRET });
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(s.expire('test')).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(s.expire('test')).resolves.toBeUndefined();
  });
});
