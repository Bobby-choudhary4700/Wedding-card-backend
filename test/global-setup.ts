import { execSync } from 'node:child_process';

/**
 * Applies pending migrations before the e2e suite runs, against DATABASE_URL
 * from .env. Tests only create users on the @e2e.test domain and delete them
 * afterwards, so a development database is safe to use.
 */
export default function setup(): void {
  execSync('pnpm exec prisma migrate deploy', { stdio: 'inherit' });
}
