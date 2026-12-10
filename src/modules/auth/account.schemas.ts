import { z } from 'zod';
import { emailSchema, nameSchema, passwordSchema } from './auth.schemas.js';

/**
 * An Indian mobile number: spaces, dashes and a +91 / 91 / 0 prefix are
 * removed, then it must be 10 digits starting 6 to 9. Stored without +91.
 */
export const phoneSchema = z
  .string()
  .trim()
  .max(20)
  .transform((v) =>
    v.replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, ''),
  )
  .pipe(
    z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number'),
  );

export const updateProfileSchema = z
  .strictObject({
    name: nameSchema,
    /** null or "" removes it. */
    phone: z.union([
      z.literal('').transform(() => null),
      z.null(),
      phoneSchema,
    ]),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** Not length-checked, like the sign-in password. */
const currentPassword = z.string().min(1).max(128);

export const changeEmailSchema = z.object({
  newEmail: emailSchema,
  /** Required when the account has a password. */
  password: currentPassword.optional(),
});
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const confirmEmailChangeSchema = z.object({
  token: z.string().min(10).max(200),
});

export const changePasswordSchema = z.object({
  /** Required when the account already has a password (not for Google-only accounts). */
  currentPassword: currentPassword.optional(),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const deleteAccountSchema = z.object({
  /** Typed by the customer, to confirm which account goes. */
  confirmEmail: emailSchema,
  /** Required when the account has a password. */
  password: currentPassword.optional(),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

export const sessionIdParamSchema = z.string().regex(/^[a-z0-9]{10,40}$/);
