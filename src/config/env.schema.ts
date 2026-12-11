import { z } from 'zod';

/** Treats a blank value (`FOO=`) as unset, so the default or "optional" applies. */
const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(blankToUndefined, z.string().optional());

/**
 * Every environment variable the API reads. The app refuses to boot if any
 * of them is missing or malformed, so misconfiguration fails at startup
 * instead of at the first request that happens to need the value.
 *
 * Later phases add their variables here (see PLAN.md §8).
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    FRONTEND_URL: z.url(),
    /**
     * The admin app (the Trackbud-admin repo, a Vite SPA on Cloudflare), e.g.
     * https://admin.xyz.com or http://localhost:5173. Like FRONTEND_URL it may
     * send writes (Origin check) and is allowed by CORS. Empty = no admin app.
     */
    ADMIN_URL: z.preprocess(blankToUndefined, z.url().optional()),
    /**
     * Shared with the website. After an admin changes a design, the API asks
     * the site to drop its cached catalog (POST FRONTEND_URL/internal/catalog-
     * revalidate). Empty = the cache just expires on its own (minutes).
     */
    CATALOG_REVALIDATE_SECRET: z.preprocess(
      blankToUndefined,
      z
        .string()
        .min(32, 'must be at least 32 characters (use a long random string)')
        .optional(),
    ),
    /**
     * Published invitations live at https://<slug>.<INVITE_HOST>, e.g.
     * "xyz.com" (needs a wildcard DNS record) or "localhost:3000" locally.
     * Defaults to FRONTEND_URL's host without a leading "www.".
     */
    INVITE_HOST: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(
          /^[a-z0-9.-]+(:\d+)?$/,
          'must be a host name like xyz.com or localhost:3000',
        )
        .optional(),
    ),
    /**
     * Express "trust proxy" setting, so `req.ip` is the real client IP behind
     * the Next.js rewrite or a load balancer (rate limiting keys on it).
     * "loopback" fits local dev, where Next and Nest run on the same machine.
     */
    TRUST_PROXY: z.string().default('loopback'),
    /** `json` (one object per line, for log collectors) or `text` (readable). Defaults to json in production. */
    LOG_FORMAT: z.preprocess(
      blankToUndefined,
      z.enum(['json', 'text']).optional(),
    ),

    DATABASE_URL: z
      .string()
      .regex(
        /^postgres(ql)?:\/\//,
        'must be a postgresql:// connection string',
      ),

    // ── Auth ──────────────────────────────────────────
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'must be at least 32 characters (use a long random string)'),
    /** Access-token lifetime in seconds (default 15 minutes). */
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    /** Session / refresh-token lifetime in days (default 30). */
    REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
    /** Defaults to true in production. Browsers accept Secure cookies on http://localhost too. */
    COOKIE_SECURE: z.preprocess(blankToUndefined, z.stringbool().optional()),

    // ── Mail ──────────────────────────────────────────
    /** e.g. smtps://user:pass@smtp.example.com:465. Leave empty to print emails to the log instead. */
    SMTP_URL: optionalString,
    MAIL_FROM: z.string().default('Wedding Card <no-reply@localhost>'),

    // ── Google sign-in (optional; the button is disabled when unset) ──
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,

    // ── Razorpay (optional in development; payments return 503 without keys) ──
    RAZORPAY_KEY_ID: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(
          /^rzp_(test|live)_\w+$/,
          'must look like rzp_test_… or rzp_live_…',
        )
        .optional(),
    ),
    RAZORPAY_KEY_SECRET: optionalString,
    /** Set in Razorpay Dashboard → Webhooks. Used to verify webhook signatures. */
    RAZORPAY_WEBHOOK_SECRET: optionalString,

    // ── Cloudflare R2 (optional until uploads arrive in Phase 5) ──
    R2_ACCOUNT_ID: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET: optionalString,
    /** Public base URL of the bucket (custom domain), e.g. https://cdn.example.com */
    R2_PUBLIC_URL: z.preprocess(blankToUndefined, z.url().optional()),
    /** Development only: where uploads are stored when R2 isn't configured. */
    LOCAL_UPLOADS_DIR: z.string().default('uploads'),
  })
  .superRefine((env, ctx) => {
    const r2 = [
      env.R2_ACCOUNT_ID,
      env.R2_ACCESS_KEY_ID,
      env.R2_SECRET_ACCESS_KEY,
      env.R2_BUCKET,
    ];
    if (r2.every(Boolean) && !env.R2_PUBLIC_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_PUBLIC_URL'],
        message: 'is required with R2 (uploaded photos are shown from it)',
      });
    }
    if (env.NODE_ENV === 'production' && !r2.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_BUCKET'],
        message: 'R2 is required in production (photo uploads)',
      });
    }
    if (r2.some(Boolean) && !r2.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_BUCKET'],
        message:
          'set all of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET, or none',
      });
    }
    if (env.NODE_ENV === 'production' && !env.SMTP_URL) {
      // Without SMTP, emails (with their secret links) would only be logged.
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'is required in production',
      });
    }
    if (Boolean(env.RAZORPAY_KEY_ID) !== Boolean(env.RAZORPAY_KEY_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_SECRET'],
        message: 'set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET, or neither',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_WEBHOOK_SECRET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_ID'],
        message:
          'RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are required in production',
      });
    }
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_SECRET'],
        message:
          'set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither',
      });
    }
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    LOG_FORMAT:
      env.LOG_FORMAT ?? (env.NODE_ENV === 'production' ? 'json' : 'text'),
  }));

export type Env = z.infer<typeof envSchema>;

/** Used as `ConfigModule.forRoot({ validate })`. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(
      `Invalid environment configuration:\n${problems}\n` +
        'Copy .env.example to .env and fill in the missing values.',
    );
  }
  return result.data;
}
