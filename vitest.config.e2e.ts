import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // The suites share one database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // Values for the test run only. DATABASE_URL and the rest come from .env.
    // process.env wins over .env in @nestjs/config, so these take effect.
    env: {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'e2e-only-secret-not-used-anywhere-else-0123456789',
      SMTP_URL: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      COOKIE_SECURE: 'false',
      // The admin app's origin (writes from it pass the Origin check).
      ADMIN_URL: 'http://localhost:5173',
      // Never call the website from tests.
      CATALOG_REVALIDATE_SECRET: '',
      // Test-only Razorpay values; the gateway itself is faked (no network).
      RAZORPAY_KEY_ID: 'rzp_test_e2e',
      RAZORPAY_KEY_SECRET: 'e2e_key_secret',
      RAZORPAY_WEBHOOK_SECRET: 'e2e_webhook_secret',
      // R2 off, so uploads use the local-disk driver, in a folder the suite deletes afterwards.
      R2_ACCOUNT_ID: '',
      R2_ACCESS_KEY_ID: '',
      R2_SECRET_ACCESS_KEY: '',
      R2_BUCKET: '',
      R2_PUBLIC_URL: '',
      LOCAL_UPLOADS_DIR: 'uploads-e2e',
    },
  },
});
