import { z } from 'zod';

export const signupBodySchema = z.object({
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().min(1).max(100),
  email: z.string().trim().min(1).max(320),
  password: z.string().min(8).max(256),
  guest_token: z.string().optional(),
});

export const signinBodySchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(256),
  guest_token: z.string().optional(),
});

export const googleLoginBodySchema = z.object({
  token: z.string().trim().min(1),
  guest_token: z.string().optional(),
});

export const appleLoginBodySchema = z.object({
  identityToken: z.string().trim().min(1),
  // expo-apple-authentication gives { givenName, familyName, ... } (all nullable), first sign-in only.
  fullName: z
    .union([
      z.string().trim().max(200),
      z
        .object({
          givenName: z.string().trim().max(100).nullish(),
          familyName: z.string().trim().max(100).nullish(),
        })
        .passthrough(),
    ])
    .nullish(),
  email: z.string().trim().max(320).nullish(),
  guest_token: z.string().optional(),
});

export const claimGuestBodySchema = z.object({
  guest_token: z.string().trim().min(1),
});

export const passwordResetRequestBodySchema = z.object({
  email: z.string().trim().min(1).max(320),
});

export const passwordResetConfirmBodySchema = z.object({
  token: z.string().trim().min(1).max(256),
  // Same rule as signup.
  password: signupBodySchema.shape.password,
});

export const USER_NAME_MAX_CHARS = 60;

export const updateUserBodySchema = z.object({
  // Count characters (code points), not UTF-16 units, so CJK / emoji names are not over-counted.
  name: z
    .string()
    .trim()
    .min(1)
    .refine((v) => [...v].length <= USER_NAME_MAX_CHARS, {
      message: `Must be at most ${USER_NAME_MAX_CHARS} characters`,
    }),
});

export type SignupBody = z.infer<typeof signupBodySchema>;
export type SigninBody = z.infer<typeof signinBodySchema>;
export type AppleLoginBody = z.infer<typeof appleLoginBodySchema>;
export type GoogleLoginBody = z.infer<typeof googleLoginBodySchema>;
