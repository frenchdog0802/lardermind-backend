import type { LlmToolDefinition } from '../../lib/llm-chat';
import { APP_UNITS } from '../../db/units';

/** The only units the app understands; tools map anything else onto these. */
const UNIT_ENUM = [...APP_UNITS];
/** Recipe/plan ingredients may carry unit '' (vague amount saved as such). */
const RECIPE_UNIT_ENUM = ['', ...APP_UNITS];
/** YYYY-MM-DD (shape only; written without backslashes so it survives JSON tooling). */
export const DATE_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];
/** planMeals cap per call (the executor also truncates to this as a safety net). */
export const PLAN_MEALS_MAX_ENTRIES = 28;
const UNIT_RULE =
  'Must be one of the app units: g, kg, oz, lb, ml, l, tsp, tbsp, cup, pcs, clove, can, slice, stalk, bunch. Never invent units (no bottle, carton, loaf, pack). Liquids (milk, oil) use ml or l; bread/eggs/fruit use pcs (bread may use slice); dry goods use g or kg. Do not invent unit conversions (e.g. 包 ↔ g). The app converts tsp/tbsp/cup of common dry goods (sugar, salt, flour, rice, butter, spices) to grams, so that alone is not a shortage; for other unit mismatches ask or treat the item as missing. In recipes keep the source/user units exactly.';

const SERVINGS_PROP = {
  type: 'integer',
  minimum: 1,
  maximum: 100,
  description: 'How many servings the ingredient quantities make (household size, else 2).',
};
/** Optional per-serving estimate. planMeals omits it on purpose (tokens): the server estimates after saving. */
const NUTRITION_PER_SERVING_PROP = {
  type: 'object',
  description:
    'Optional ESTIMATE of nutrition for ONE serving (never exact). Rounded numbers: kcal, protein_g, carbs_g, fat_g; optional fiber_g, sugar_g, sodium_mg. Omit if unsure; the server can estimate it.',
  properties: {
    kcal: { type: 'number' },
    protein_g: { type: 'number' },
    carbs_g: { type: 'number' },
    fat_g: { type: 'number' },
    fiber_g: { type: 'number' },
    sugar_g: { type: 'number' },
    sodium_mg: { type: 'number' },
  },
  required: ['kcal', 'protein_g', 'carbs_g', 'fat_g'],
};

export const COOKING_TOOLS: LlmToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'listPantry',
      description:
        'List pantry items with on-hand quantity plus soft-reserve fields (reserved/available) for planned meals. quantity is on-hand; prefer available when planning.',
      parameters: {
        type: 'object',
        properties: {
          from: {
            type: 'string',
            description: 'YYYY-MM-DD soft-reserve window start (default: today UTC).',
          },
          to: {
            type: 'string',
            description: 'YYYY-MM-DD soft-reserve window end (default: from+14).',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'listMyRecipes',
      description: 'List the user saved recipes.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getRecipeDetails',
      description: 'Get one recipe by id.',
      parameters: {
        type: 'object',
        properties: { recipeId: { type: 'string' } },
        required: ['recipeId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'listMealPlans',
      description: 'List meal plans on the calendar.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getShoppingList',
      description:
        'Read-only: the current shopping list. Returns items (name, quantity, unit, checked) and totalCount. Use it to answer questions about the list or before claiming what is on it.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getPreferences',
      description: 'Get user cooking preferences.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'suggestMealsFromPantry',
      description:
        'Suggest saved recipes that match pantry ingredients. Each suggestion has cookStatus (cookable | conditionally_cookable | uncookable), missingMains, conditionalSeasonings. actions with action_required define_unit mean a unit card is shown to the user (point them to it, e.g. 「設定 1 包排骨 = ___ g」, instead of asking for a free-form ratio); call this tool again after they define the conversion (card submit or chat context). conditionally_cookable means only default staples (oil, salt, soy, sugar…) are missing: say they can cook IF they have them, never fully cookable; if preferences assumeBasicSeasonings is false treat every gap strictly. Lead with missingMains when uncookable. When the pantry is empty or nothing overlaps, it returns the user saved recipes (preference-filtered) as general suggestions (generalSuggestion: true, cookStatus uncookable, all ingredients in missingIngredients); with no saved recipes it returns an empty list plus a hint. Neither is a dead end: build a shopping list from them or from dishes you propose, instead of asking the user to add ingredients.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'addPantryItems',
      description:
        'Add or merge-add positive quantities into the pantry (requires approval). Food only: skip non-food lines and continue with the rest. Use name/unit in the same language as the user message. Do not invent quantities the user did not state — ask, or use 1 and say it was assumed.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                name: {
                  type: 'string',
                  minLength: 1,
                  description: 'Item name in the user message language.',
                },
                quantity: { type: 'number', exclusiveMinimum: 0 },
                unit: {
                  type: 'string',
                  enum: UNIT_ENUM,
                  description: UNIT_RULE,
                },
                canonical_en: {
                  type: 'string',
                  description: 'Optional English singular name of the item (egg, tomato, salmon, soy sauce) so the same item in another language merges.',
                },
              },
              required: ['name', 'quantity'],
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'updatePantryItems',
      description:
        'Set or change pantry quantities (requires approval). Use delta for reduce/increase; quantity≤0 or result≤0 deletes the row. Do not use negative addPantryItems.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                pantry_item_id: { type: 'string' },
                quantity: {
                  type: 'number',
                  description: 'Absolute quantity when mode is set (default).',
                },
                delta: {
                  type: 'number',
                  description:
                    'Signed change when mode is delta (e.g. -3 to reduce by 3).',
                },
                mode: {
                  type: 'string',
                  enum: ['set', 'delta'],
                  description:
                    'set = absolute quantity; delta = add delta to current. Default: delta if delta provided, else set.',
                },
                unit: {
                  type: 'string',
                  enum: UNIT_ENUM,
                  description: `Unit of the quantity. ${UNIT_RULE}`,
                },
              },
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'removePantryItems',
      description:
        'Delete pantry items by name or id (requires approval). Missing items return per-item errors.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                pantry_item_id: { type: 'string' },
              },
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'addItemsToShoppingList',
      description:
        'Add ad-hoc items the user names to the shopping list (requires approval). Result has addedCount and totalCount: quote them exactly. For missing meal-plan ingredients use addMealPlanShortagesToShoppingList instead. Use name/unit in the same language as the user message.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                name: {
                  type: 'string',
                  minLength: 1,
                  description: 'Item name in the user message language.',
                },
                quantity: { type: 'number', minimum: 0 },
                unit: {
                  type: 'string',
                  enum: RECIPE_UNIT_ENUM,
                  description: UNIT_RULE,
                },
                canonical_en: {
                  type: 'string',
                  description: 'Optional English singular name of the item (egg, tomato, salmon, soy sauce) so the same item in another language merges.',
                },
                amount_note: {
                  type: 'string',
                  description:
                    "Vague amount ('to taste', '少許', 'a pinch'): omit quantity and unit; listed without a number. NEVER invent one.",
                },
              },
              required: ['name'],
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'createRecipe',
      description:
        'Create a NEW recipe (requires approval). If a recipe with the same meal_name already exists, use updateRecipe instead unless the user explicitly wants another copy.',
      parameters: {
        type: 'object',
        properties: {
          meal_name: { type: 'string', minLength: 1 },
          instructions: {
            oneOf: [
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
            ],
          },
          ingredients: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                quantity: { type: 'number' },
                amount_note: {
                  type: 'string',
                  description:
                    "Vague amount exactly as the user wrote it ('to taste', '少許', 'a pinch'). For such items omit quantity and unit; NEVER invent a number or convert it (no '1 tsp').",
                },
                unit: {
                  type: 'string',
                  enum: RECIPE_UNIT_ENUM,
                  description: `Unit from the recipe text (cup and tbsp stay cup/tbsp; do not convert to ml). ${UNIT_RULE}`,
                },
              },
              required: ['name'],
            },
          },
          folder_id: { type: 'string' },
          servings: SERVINGS_PROP,
          nutrition_per_serving: NUTRITION_PER_SERVING_PROP,
        },
        required: ['meal_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'updateRecipe',
      description:
        'Update an existing recipe in place (requires approval). Prefer over createRecipe when the user asks to edit/update a recipe. Pass recipe_id from listMyRecipes or getRecipeDetails.',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string' },
          meal_name: { type: 'string' },
          instructions: {
            oneOf: [
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
            ],
          },
          ingredients: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                quantity: { type: 'number' },
                amount_note: {
                  type: 'string',
                  description:
                    "Vague amount exactly as the user wrote it ('to taste', '少許', 'a pinch'). For such items omit quantity and unit; NEVER invent a number or convert it (no '1 tsp').",
                },
                unit: {
                  type: 'string',
                  enum: RECIPE_UNIT_ENUM,
                  description: `Unit from the recipe text (do not convert cups/tbsp to ml). ${UNIT_RULE}`,
                },
              },
              required: ['name'],
            },
          },
          folder_id: { type: 'string' },
          servings: SERVINGS_PROP,
          nutrition_per_serving: NUTRITION_PER_SERVING_PROP,
        },
        required: ['recipe_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'addRecipeToMenu',
      description:
        'Schedule ONE dish on the meal plan (requires approval). Pass recipe_id and/or meal_name (at least one; the server takes the name from the recipe when meal_name is empty and rejects a nameless meal). For several dishes or days use planMeals.',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string' },
          meal_name: {
            type: 'string',
            description: 'Dish name. Required unless recipe_id is given.',
          },
          meal_type: {
            type: 'string',
            enum: MEAL_TYPES,
          },
          serving_date: {
            type: 'string',
            pattern: DATE_PATTERN,
            description:
              'YYYY-MM-DD. For 今天/today use the local calendar date from the system prompt.',
          },
        },
        required: ['meal_type', 'serving_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'planMeals',
      description:
        'Schedule multiple dishes on the calendar (requires approval). Prefer over repeated addRecipeToMenu for multi-day plans. One entry per meal slot: put rice and sides into the main dish name (e.g. 「番茄炒蛋配白飯」) and their ingredients into that entry; the server folds same-slot sides (rice, 小菜, side dishes) into the main dish, and in dinner-only multi-day plans any extra dish too. Include every dish of the plan (max 28 entries per call; if more is requested, tell the user you are capping and never claim a full calendar write). Each dish is saved as a recipe on approval (linked to an existing recipe with the same name or the same dish in another language, else created in Uncategorized; pass recipe_id from listMyRecipes to reuse a saved recipe), so include ingredients and steps per dish. Result: recipesCreated, recipesLinked (= linkedExistingCount), created (saved rows), createdCount, requested, byDate {date: {meal_type: names}}, mode, replacedCount (existing PLANNED meals in the same date+meal_type slots that were replaced; if > 0 say in one sentence that N existing dinners were replaced), shoppingReconciled {removedRows, reducedRows} (stale list lines of replaced meals cleaned up; mention in one short line if > 0; mode "add" never reconciles), errors, truncated — report only what is in created/byDate and name anything not saved. Does not deduct pantry; soft-reserves only.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['replace', 'add'],
            description:
              "Default 'replace': existing PLANNED meals in the same date + meal_type slots are replaced by this plan (cooked/confirmed ones are never touched). Use 'add' ONLY when the user explicitly asks to add/keep existing meals (\"add another dinner\", \"also\", \"keep my existing\").",
          },
          meals: {
            type: 'array',
            minItems: 1,
            maxItems: PLAN_MEALS_MAX_ENTRIES,
            items: {
              type: 'object',
              properties: {
                meal_name: {
                  type: 'string',
                  minLength: 1,
                  description: 'One dish (main, side, or soup) — never several dishes merged and never alternatives (no "or").',
                },
                meal_type: {
                  type: 'string',
                  enum: MEAL_TYPES,
                },
                serving_date: {
                  type: 'string',
                  pattern: DATE_PATTERN,
                  description: 'YYYY-MM-DD',
                },
                recipe_id: { type: 'string' },
                servings: SERVINGS_PROP,
                ingredients: {
                  type: 'array',
                  description: 'Recipe ingredients of this dish (saved as a recipe).',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      quantity: { type: 'number' },
                      unit: { type: 'string', enum: RECIPE_UNIT_ENUM },
                      amount_note: {
                        type: 'string',
                        description:
                          "Vague amount as the user wrote it ('to taste', '少許'): omit quantity and unit; never invent a number.",
                      },
                      canonical_en: { type: 'string', description: 'Optional English singular ingredient name (egg, salmon).' },
                    },
                    required: ['name'],
                  },
                },
                steps: {
                  type: 'array',
                  description: 'Cooking steps of this dish.',
                  items: { type: 'string' },
                },
              },
              required: ['meal_name', 'meal_type', 'serving_date'],
            },
          },
          allow_repeat: {
            type: 'boolean',
            description:
              'Default false: the server skips a dish already planned in the same range (skippedDuplicates). Pass true ONLY when the user explicitly asks to repeat a dish.',
          },
          addShortagesToShoppingList: {
            type: 'boolean',
            description:
              'Default true: on approval, after scheduling, the missing ingredients of the planned range are added to the shopping list in the same step (one approval). Pass false only when the user wants the schedule without shopping.',
          },
        },
        required: ['meals'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getMealPlanAvailability',
      description:
        "Read-only: week-allocate pantry against planned meals. Returns meals[] each with serving_date, meal_name, meal_type, status (ok | short | unknown), and that meal's shortages. Narrate per meal first: for each short entry give its serving_date, meal_name and only its own shortages. Never put meal A's shortages under meal B's heading, and do not invent doubt that a list belongs to another dish. status unknown = no usable recipe; say it cannot be scored, do not fabricate ingredients. Shortage reason unit_mismatch = ask how to convert. weekShortages/shoppingHints are a deduped aggregate for an optional shopping offer only, after the per-meal breakdown (or when the user asks for one combined cart); to add them use addMealPlanShortagesToShoppingList. Does not write pantry.",
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD' },
          to: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'addMealPlanShortagesToShoppingList',
      description:
        'Add ONLY the missing ingredients for planned meals in a date range to the shopping list (requires approval). The server computes needed minus what the pantry already has (unit- and name-aware) — the same numbers the Calendar shows — and skips what is already on the list. Prefer this over addItemsToShoppingList for meal-plan shopping; never compute quantities yourself.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD' },
          to: { type: 'string', pattern: DATE_PATTERN, description: 'YYYY-MM-DD' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'updatePreferences',
      description: 'Update user preferences (requires approval).',
      parameters: {
        type: 'object',
        properties: {
          allergies: { type: 'array', items: { type: 'string' } },
          dislikes: { type: 'array', items: { type: 'string' } },
          likes: { type: 'array', items: { type: 'string' } },
          dietaryRestrictions: { type: 'array', items: { type: 'string' } },
          householdNotes: { type: 'string' },
          measurementUnit: { type: 'string', enum: ['metric', 'imperial'] },
          notes: { type: 'string' },
          assumeBasicSeasonings: {
            type: 'boolean',
            description:
              'When true, recipes missing only default staples (oil, salt, soy, etc.) are conditionally cookable.',
          },
        },
      },
    },
  },
];

export function listToolNames(): string[] {
  return COOKING_TOOLS.map((t) => t.function.name);
}

export function cookingToolsForGuest(
  allowlist: Set<string>,
): typeof COOKING_TOOLS {
  return COOKING_TOOLS.filter((t) => allowlist.has(t.function.name));
}
