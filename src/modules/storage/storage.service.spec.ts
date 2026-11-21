import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { StorageService } from './storage.service.js';

function service(values: Partial<Record<keyof Env, string>>) {
  return new StorageService({
    get: (key: keyof Env) => values[key],
  } as unknown as ConfigService<Env, true>);
}

const r2 = {
  R2_ACCOUNT_ID: 'acc123',
  R2_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  R2_SECRET_ACCESS_KEY: 'secret',
  R2_BUCKET: 'wedding',
  R2_PUBLIC_URL: 'https://cdn.example.com/',
};

describe('StorageService', () => {
  it('is disabled without config: no public URLs, uploads fail with 503', async () => {
    const s = service({});
    expect(s.isEnabled).toBe(false);
    expect(s.publicUrl('templates/a.webp')).toBeNull();
    await expect(
      s.presignUpload({
        key: 'x',
        contentType: 'image/webp',
        contentLength: 1,
      }),
    ).rejects.toMatchObject({ response: { code: 'STORAGE_UNAVAILABLE' } });
  });

  it('builds encoded public URLs', () => {
    expect(service(r2).publicUrl('templates/royal marigold/thumb.webp')).toBe(
      'https://cdn.example.com/templates/royal%20marigold/thumb.webp',
    );
    expect(service(r2).publicUrl(null)).toBeNull();
  });

  it('signs content-type and content-length into upload URLs (offline)', async () => {
    const upload = await service(r2).presignUpload({
      key: 'users/u1/photo.webp',
      contentType: 'image/webp',
      contentLength: 12345,
      expiresInSeconds: 120,
    });
    const url = new URL(upload.url);
    expect(url.host).toBe('wedding.acc123.r2.cloudflarestorage.com');
    expect(url.pathname).toBe('/users/u1/photo.webp');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('120');
    expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(
      expect.arrayContaining(['content-length', 'content-type', 'host']),
    );
    expect(upload.headers).toEqual({
      'content-type': 'image/webp',
      'content-length': '12345',
    });
  });
});
