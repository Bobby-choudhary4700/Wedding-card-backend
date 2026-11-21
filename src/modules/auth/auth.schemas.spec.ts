import { loginSchema, registerSchema } from './auth.schemas.js';

describe('auth schemas', () => {
  it('normalises email and trims name', () => {
    expect(
      registerSchema.parse({
        name: '  Priya ',
        email: '  Priya@Example.COM ',
        password: '12345678',
      }),
    ).toEqual({
      name: 'Priya',
      email: 'priya@example.com',
      password: '12345678',
    });
  });

  it('enforces password length on register but not on login', () => {
    expect(
      registerSchema.safeParse({
        name: 'A',
        email: 'a@b.co',
        password: 'short',
      }).success,
    ).toBe(false);
    expect(
      loginSchema.safeParse({ email: 'a@b.co', password: 'short' }).success,
    ).toBe(true);
  });

  it('rejects malformed email', () => {
    expect(
      loginSchema.safeParse({ email: 'nope', password: 'x' }).success,
    ).toBe(false);
  });
});
