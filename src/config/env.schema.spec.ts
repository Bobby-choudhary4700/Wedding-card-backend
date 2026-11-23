import { validateEnv } from './env.schema.js';

const valid = {
  FRONTEND_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/wedding',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults and coerces numbers', () => {
    expect(validateEnv(valid)).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      TRUST_PROXY: 'loopback',
      JWT_ACCESS_TTL_SECONDS: 900,
      REFRESH_TTL_DAYS: 30,
      COOKIE_SECURE: false,
    });
    expect(validateEnv({ ...valid, PORT: '5000' }).PORT).toBe(5000);
  });

  it('names every missing variable in one error', () => {
    expect(() => validateEnv({})).toThrow(
      /FRONTEND_URL[\s\S]*DATABASE_URL[\s\S]*JWT_ACCESS_SECRET/,
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() =>
      validateEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow(/DATABASE_URL: must be a postgresql/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => validateEnv({ ...valid, PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnv({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /JWT_ACCESS_SECRET: must be at least 32/,
    );
  });

  it('defaults LOG_FORMAT to text, json in production, and accepts an override', () => {
    expect(validateEnv(valid).LOG_FORMAT).toBe('text');
    expect(validateEnv({ ...valid, LOG_FORMAT: 'json' }).LOG_FORMAT).toBe(
      'json',
    );
    expect(() => validateEnv({ ...valid, LOG_FORMAT: 'xml' })).toThrow(
      /LOG_FORMAT/,
    );
  });

  it('treats blank optional values as unset', () => {
    const env = validateEnv({ ...valid, SMTP_URL: '', COOKIE_SECURE: '' });
    expect(env.SMTP_URL).toBeUndefined();
    expect(env.COOKIE_SECURE).toBe(false);
  });

  it('defaults COOKIE_SECURE to true in production and requires SMTP there', () => {
    expect(() => validateEnv({ ...valid, NODE_ENV: 'production' })).toThrow(
      /SMTP_URL: is required in production/,
    );
    const prod = validateEnv({
      ...valid,
      NODE_ENV: 'production',
      SMTP_URL: 'smtps://u:p@smtp.example.com:465',
      RAZORPAY_KEY_ID: 'rzp_live_abc123',
      RAZORPAY_KEY_SECRET: 'secret',
      RAZORPAY_WEBHOOK_SECRET: 'whsec',
      R2_ACCOUNT_ID: 'acc',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET: 'bucket',
      R2_PUBLIC_URL: 'https://cdn.example.com',
    });
    expect(prod.COOKIE_SECURE).toBe(true);
  });

  it('requires Razorpay keys and webhook secret in production only', () => {
    expect(() =>
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        SMTP_URL: 'smtps://u:p@smtp.example.com:465',
      }),
    ).toThrow(/RAZORPAY_KEY_ID: .*required in production/);
    expect(validateEnv(valid).RAZORPAY_KEY_ID).toBeUndefined();
  });

  it('validates the Razorpay key format and requires id and secret together', () => {
    expect(() =>
      validateEnv({
        ...valid,
        RAZORPAY_KEY_ID: 'pk_test_123',
        RAZORPAY_KEY_SECRET: 's',
      }),
    ).toThrow(/RAZORPAY_KEY_ID: must look like rzp_test_/);
    expect(() =>
      validateEnv({ ...valid, RAZORPAY_KEY_ID: 'rzp_test_abc' }),
    ).toThrow(/RAZORPAY_KEY_SECRET: set both/);
  });

  it('requires Google id and secret together', () => {
    expect(() => validateEnv({ ...valid, GOOGLE_CLIENT_ID: 'id' })).toThrow(
      /GOOGLE_CLIENT_SECRET/,
    );
  });
});
