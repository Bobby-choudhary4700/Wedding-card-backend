import { z } from 'zod';

/**
 * Every environment variable the API reads. The app refuses to boot if any
 * of them is missing or malformed, so misconfiguration fails at startup
 * instead of at the first request that happens to need the value.
 *
 * Later phases add their variables here (see PLAN.md §8).
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FRONTEND_URL: z.url(),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// connection string'),
});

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
