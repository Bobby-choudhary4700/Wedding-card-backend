import { validateEnv } from './env.schema.js';

const valid = {
  FRONTEND_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/wedding',
};

describe('validateEnv', () => {
  it('applies defaults and coerces PORT', () => {
    expect(validateEnv(valid)).toEqual({
      ...valid,
      NODE_ENV: 'development',
      PORT: 4000,
    });
    expect(validateEnv({ ...valid, PORT: '5000' }).PORT).toBe(5000);
  });

  it('names every missing variable in one error', () => {
    expect(() => validateEnv({})).toThrow(/FRONTEND_URL[\s\S]*DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() =>
      validateEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow(/DATABASE_URL: must be a postgresql/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => validateEnv({ ...valid, PORT: '70000' })).toThrow(/PORT/);
  });
});
