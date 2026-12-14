/** Read-only tools guests may call. Guests never get mutating tools, so no approval card is ever produced. */
export const GUEST_TOOL_ALLOWLIST = new Set([
  'listPantry',
  'listMyRecipes',
  'getRecipeDetails',
  'getPreferences',
  'getShoppingList',
  'suggestMealsFromPantry',
]);

export function isGuestAllowedTool(name: string): boolean {
  return GUEST_TOOL_ALLOWLIST.has(name);
}
