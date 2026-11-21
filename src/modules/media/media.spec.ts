import type { ConfigService } from '@nestjs/config';
import path from 'node:path';
import type { Env } from '../../config/env.schema.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StorageService } from '../storage/storage.service.js';
import { collectImageUrls } from '../invitations/invitation-images.js';
import type { TemplateSchema } from '../templates/template-schema.js';
import { signUploadToken, verifyUploadToken } from './local-upload-token.js';
import { MediaService } from './media.service.js';

describe('local upload tokens', () => {
  const secret = 'x'.repeat(40);

  it('accept a fresh token for the same media id only', () => {
    const token = signUploadToken('media1', secret, 600);
    expect(verifyUploadToken('media1', token, secret)).toBe(true);
    expect(verifyUploadToken('media2', token, secret)).toBe(false);
    expect(verifyUploadToken('media1', token, 'y'.repeat(40))).toBe(false);
  });

  it('expire', () => {
    const token = signUploadToken('media1', secret, 60, Date.now() - 120_000);
    expect(verifyUploadToken('media1', token, secret)).toBe(false);
  });

  it.each([undefined, '', 'garbage', '123', 'abc.def'])(
    'reject %j',
    (token) => {
      expect(verifyUploadToken('media1', token, secret)).toBe(false);
    },
  );
});

describe('MediaService', () => {
  function service(opts: { r2?: boolean; env?: string } = {}) {
    const values: Record<string, unknown> = {
      NODE_ENV: opts.env ?? 'development',
      LOCAL_UPLOADS_DIR: 'uploads-unit',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
    };
    const storage = {
      isEnabled: opts.r2 ?? false,
      publicUrl: (k: string) => `https://cdn.example.com/${k}`,
    } as unknown as StorageService;
    return new MediaService({} as PrismaService, storage, {
      get: (k: string) => values[k],
    } as unknown as ConfigService<Env, true>);
  }

  it('keeps local paths inside the uploads folder', () => {
    const s = service();
    const root = path.resolve('uploads-unit');
    expect(s.localPath('users/u1/a.webp')).toBe(
      path.join(root, 'users', 'u1', 'a.webp'),
    );
    for (const evil of [
      '../secrets.txt',
      'users/../../etc/passwd',
      '/etc/passwd',
    ]) {
      expect(() => s.localPath(evil)).toThrow(/Invalid file key/);
    }
  });

  it('only allows the user’s own photo URLs', () => {
    expect(service().allowedImagePrefixes('u1')).toEqual([
      '/api/v1/media/files/users/u1/',
    ]);
    expect(service({ r2: true }).allowedImagePrefixes('u1')).toEqual([
      'https://cdn.example.com/users/u1/',
    ]);
    // Production without R2: uploads are disabled, so no photo URL is accepted.
    expect(service({ env: 'production' }).allowedImagePrefixes('u1')).toEqual(
      [],
    );
  });
});

describe('collectImageUrls', () => {
  const schema: TemplateSchema = {
    version: 1,
    sections: [
      {
        id: 's',
        label: 'S',
        fields: [
          { key: 'cover', type: 'image', label: 'Cover' },
          { key: 'photos', type: 'gallery', label: 'Photos' },
          {
            key: 'events',
            type: 'list',
            label: 'Events',
            itemLabel: 'Event',
            itemFields: [
              { key: 'name', type: 'text', label: 'Name' },
              { key: 'photo', type: 'image', label: 'Photo' },
            ],
          },
          { key: 'title', type: 'text', label: 'Title' },
        ],
      },
    ],
  };

  it('finds images in image, gallery and list fields, with paths', () => {
    expect(
      collectImageUrls(schema, {
        cover: { url: '/a' },
        photos: [{ url: '/b' }, null, { url: '/c' }],
        events: [{ name: 'X', photo: { url: '/d' } }, { name: 'Y' }],
        title: 'not an image',
      }),
    ).toEqual([
      { path: 'cover', url: '/a' },
      { path: 'photos.0', url: '/b' },
      { path: 'photos.2', url: '/c' },
      { path: 'events.0.photo', url: '/d' },
    ]);
  });
});
