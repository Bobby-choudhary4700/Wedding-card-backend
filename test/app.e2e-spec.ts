import { Body, Controller, Post } from '@nestjs/common';
import request from 'supertest';
import { z } from 'zod';
import { Public } from '../src/modules/auth/decorators/auth.decorators.js';
import { createTestApp, type TestApp } from './utils/test-app.js';

// A throwaway route that exercises the global Zod validation pipe and error filter.
const echoSchema = z.object({ email: z.email(), age: z.number().int() });

@Public()
@Controller('__test')
class EchoController {
  @Post('echo')
  echo(@Body({ schema: echoSchema }) body: z.infer<typeof echoSchema>) {
    return body;
  }
}

describe('App (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp([EchoController]);
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('GET /v1/health reports the database as up', async () => {
    const res = await request(t.app.getHttpServer())
      .get('/v1/health')
      .expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('GET /health (unversioned) works for load balancers', () =>
    request(t.app.getHttpServer()).get('/health').expect(200));

  it('unknown routes return the error envelope', async () => {
    const res = await request(t.app.getHttpServer())
      .get('/v1/nope')
      .expect(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
  });

  it('valid body passes validation and strips unknown keys', async () => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/__test/echo')
      .send({ email: 'a@b.co', age: 30, isAdmin: true })
      .expect(201);
    expect(res.body).toEqual({ email: 'a@b.co', age: 30 });
  });

  it('invalid body returns VALIDATION_ERROR with field paths', async () => {
    const res = await request(t.app.getHttpServer())
      .post('/v1/__test/echo')
      .send({ email: 'nope', age: 'x' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual(
      ['email', 'age'],
    );
  });
});
