import { signupBodySchema, signinBodySchema, googleLoginBodySchema, appleLoginBodySchema, updateUserBodySchema } from '../schemas/auth';
import { chatResumeBodySchema } from '../schemas/chat';
import { shoppingWriteBodySchema } from '../schemas/shopping-list';
import { zodToOpenApiSchema } from './zod-json';

const errorSchema = {
  type: 'object',
  required: ['success', 'message', 'code'],
  properties: {
    success: { type: 'boolean', enum: [false] },
    message: { type: 'string' },
    code: { type: 'string' },
    requestId: { type: 'string' },
    data: {},
  },
};

const okSchema = {
  type: 'object',
  required: ['success', 'message'],
  properties: {
    success: { type: 'boolean', enum: [true] },
    message: { type: 'string' },
    data: {},
    requestId: { type: 'string' },
  },
};

const nutritionPerServingSchema = {
  type: 'object',
  description: 'ESTIMATED nutrition for ONE serving. Not medical or dietary advice.',
  required: ['kcal', 'protein_g', 'carbs_g', 'fat_g'],
  properties: {
    kcal: { type: 'number', minimum: 0, maximum: 3000 },
    protein_g: { type: 'number', minimum: 0, maximum: 300 },
    carbs_g: { type: 'number', minimum: 0, maximum: 500 },
    fat_g: { type: 'number', minimum: 0, maximum: 300 },
    fiber_g: { type: 'number', minimum: 0, maximum: 100 },
    sugar_g: { type: 'number', minimum: 0, maximum: 300 },
    sodium_mg: { type: 'number', minimum: 0, maximum: 10000 },
  },
};

function jsonBody(schemaName: string) {
  return {
    required: true,
    content: {
      'application/json': {
        schema: { $ref: `#/components/schemas/${schemaName}` },
      },
    },
  };
}

export function buildOpenApiDocument() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'LarderMind API (Cloudflare)',
      version: '0.2.0',
      description:
        'Partial spec generated from the Zod request schemas. Existing clients may omit every new field.',
    },
    paths: {
      '/api/auth/signup': {
        post: {
          operationId: 'signup',
          requestBody: jsonBody('SignupBody'),
          responses: {
            '200': { description: 'Signed up', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation or signup error', content: { 'application/json': { schema: errorSchema } } },
            '429': { description: 'Rate limited', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/auth/signin': {
        post: {
          operationId: 'signin',
          requestBody: jsonBody('SigninBody'),
          responses: {
            '200': { description: 'Signed in', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation or credentials', content: { 'application/json': { schema: errorSchema } } },
            '429': { description: 'Rate limited', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/auth/account': {
        delete: {
          operationId: 'deleteAccount',
          description:
            'Soft-deletes the authenticated account (guests included). Frees the email / Google id for re-signup and invalidates the token. Response: { success: true, message: "Account deleted", data: null }.',
          responses: {
            '200': { description: 'Account deleted', content: { 'application/json': { schema: okSchema } } },
            '401': { description: 'Missing, invalid or already-deleted account', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/user': {
        patch: {
          operationId: 'updateUser',
          description:
            "Updates the authenticated user's display name (users.name only). Response: { success, data: { id, email, first_name, last_name, name } }.",
          requestBody: jsonBody('UpdateUserBody'),
          responses: {
            '200': { description: 'Updated user', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation error', content: { 'application/json': { schema: errorSchema } } },
            '401': { description: 'Missing or invalid token', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/auth/google-login': {
        post: {
          operationId: 'googleLogin',
          requestBody: jsonBody('GoogleLoginBody'),
          responses: {
            '200': { description: 'Signed in', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation or token error', content: { 'application/json': { schema: errorSchema } } },
            '429': { description: 'Rate limited', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/auth/apple-login': {
        post: {
          operationId: 'appleLogin',
          description:
            'Sign in with Apple. identityToken is the Apple identity token (verified against Apple JWKS, iss https://appleid.apple.com, aud = APPLE_BUNDLE_ID). fullName / email are only sent by Apple on first authorization and only used to fill a new account. Response: { success, data: { token, user, claimed } }.',
          requestBody: jsonBody('AppleLoginBody'),
          responses: {
            '200': { description: 'Signed in', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation or token error', content: { 'application/json': { schema: errorSchema } } },
            '429': { description: 'Rate limited', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/chat/resume': {
        post: {
          operationId: 'chatResume',
          description:
            'Approve or reject the pending HITL action. interruptId is optional. Omit it to act on the current pending action. A mismatch returns 409 interrupt_mismatch. Repeating a finished resume returns the original outcome.',
          requestBody: jsonBody('ChatResumeBody'),
          responses: {
            '200': { description: 'Resume completed (including idempotent replay and expiry-as-reject)' },
            '400': { description: 'Validation or tool_args_invalid' },
            '404': { description: 'no_pending_action' },
            '409': { description: 'interrupt_mismatch, resume_in_progress, or target_missing' },
          },
        },
      },
      '/api/recipe': {
        post: {
          operationId: 'createRecipe',
          description:
            'Create a recipe. Optional servings (1-100) and nutrition (user-entered PER-SERVING figures, stored with source "user"). Response data is the recipe DTO incl. servings (stored value, else legacy "Serves N." line, else null) and nutrition (estimate or null).',
          requestBody: jsonBody('RecipeWriteBody'),
          responses: {
            '201': { description: 'Created recipe DTO', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation (e.g. nutrition out of range)', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/recipe/{id}': {
        put: {
          operationId: 'updateRecipe',
          description:
            'Partial update. servings / nutrition may be set, or null to clear. Changing the ingredient amounts or servings WITHOUT sending nutrition clears the stored estimate (nutrition becomes null) so stale numbers are never shown.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: jsonBody('RecipeWriteBody'),
          responses: {
            '200': { description: 'Updated recipe DTO', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'Validation', content: { 'application/json': { schema: errorSchema } } },
            '404': { description: 'Not found', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/recipe/{id}/nutrition': {
        post: {
          operationId: 'estimateRecipeNutrition',
          description:
            'PRO ONLY. Estimate / refresh the per-serving nutrition of a saved recipe with the model and store it (source "llm"). Optional body { servings }. Does NOT consume the AI message quota; rate limited to 30 per hour per user. Response data is the full recipe DTO. Errors: 403 pro_required (free tier: show an upgrade prompt), 403 signup_required (guest), 400 validation_error, 404 not_found, 429 rate_limited (Retry-After), 502 nutrition_estimate_failed.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: false,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/EstimateNutritionBody' } } },
          },
          responses: {
            '200': { description: 'Recipe DTO with nutrition', content: { 'application/json': { schema: okSchema } } },
            '400': { description: 'validation_error', content: { 'application/json': { schema: errorSchema } } },
            '403': { description: 'pro_required or signup_required', content: { 'application/json': { schema: errorSchema } } },
            '404': { description: 'not_found', content: { 'application/json': { schema: errorSchema } } },
            '429': { description: 'rate_limited', content: { 'application/json': { schema: errorSchema } } },
            '502': { description: 'nutrition_estimate_failed', content: { 'application/json': { schema: errorSchema } } },
          },
        },
      },
      '/api/shopping-list': {
        get: {
          operationId: 'listShoppingList',
          responses: { '200': { description: 'Items include version' } },
        },
        post: {
          operationId: 'createShoppingListItem',
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string' },
              description: 'Optional. Retries with the same key return the original response.',
            },
          ],
          requestBody: jsonBody('ShoppingWriteBody'),
          responses: {
            '201': { description: 'Created or merged. Replay of an idempotent create returns this status again.' },
            '400': { description: 'Validation' },
            '409': { description: 'idempotency_key_reused or idempotency_in_progress' },
          },
        },
      },
      '/api/shopping-list/{id}': {
        put: {
          operationId: 'updateShoppingListItem',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'X-Expected-Version',
              in: 'header',
              required: false,
              schema: { type: 'integer' },
              description: 'Optional optimistic concurrency. Body version wins if both are sent and equal; disagreement is 400.',
            },
          ],
          requestBody: jsonBody('ShoppingWriteBody'),
          responses: {
            '200': { description: 'Updated' },
            '404': { description: 'Not found' },
            '409': { description: 'version_conflict — body data.current is the row' },
          },
        },
        delete: {
          operationId: 'deleteShoppingListItem',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'query', required: false, schema: { type: 'integer' } },
            { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } },
            { name: 'X-Expected-Version', in: 'header', required: false, schema: { type: 'integer' } },
          ],
          responses: {
            '200': { description: 'Deleted' },
            '404': { description: 'Not found' },
            '409': { description: 'version_conflict — body data.current is the row' },
          },
        },
      },
    },
    components: {
      schemas: {
        SignupBody: zodToOpenApiSchema(signupBodySchema),
        SigninBody: zodToOpenApiSchema(signinBodySchema),
        GoogleLoginBody: zodToOpenApiSchema(googleLoginBodySchema),
        AppleLoginBody: zodToOpenApiSchema(appleLoginBodySchema),
        UpdateUserBody: zodToOpenApiSchema(updateUserBodySchema),
        ChatResumeBody: zodToOpenApiSchema(chatResumeBodySchema),
        ShoppingWriteBody: zodToOpenApiSchema(shoppingWriteBodySchema),
        NutritionPerServing: nutritionPerServingSchema,
        RecipeNutrition: {
          allOf: [
            { $ref: '#/components/schemas/NutritionPerServing' },
            {
              type: 'object',
              required: ['source', 'updated_at'],
              properties: {
                source: { type: 'string', enum: ['llm', 'user'] },
                updated_at: { type: 'integer', nullable: true, description: 'Unix seconds' },
              },
            },
          ],
        },
        RecipeWriteBody: {
          type: 'object',
          description: 'Recipe create/update body (only the nutrition-related fields are listed here).',
          properties: {
            meal_name: { type: 'string' },
            servings: { type: 'integer', minimum: 1, maximum: 100, nullable: true },
            nutrition: { allOf: [{ $ref: '#/components/schemas/NutritionPerServing' }], nullable: true },
          },
        },
        EstimateNutritionBody: {
          type: 'object',
          properties: { servings: { type: 'integer', minimum: 1, maximum: 100 } },
        },
      },
    },
  };
}
