/** Reply languages the assistant supports. 'zh' = Traditional Chinese. */
export const CHAT_LANGUAGES = ['en', 'zh', 'es', 'fr', 'de', 'ja'] as const;

/** Reply language of a chat turn. */
export type ChatLanguage = (typeof CHAT_LANGUAGES)[number];

export const DEFAULT_CHAT_LANGUAGE: ChatLanguage = 'en';

/** A message needs at least this many letters / CJK chars to set the language. */
export const MIN_LANGUAGE_LETTERS = 4;

/**
 * Normalise a client-supplied language tag by primary subtag: 'zh', 'zh-TW', 'zh_Hant',
 * 'ZH-cn' → 'zh'; 'en-US' → 'en'; likewise es / fr / de / ja. Anything else → undefined
 * (ignored, so a bad value never fails the request).
 */
export function normalizeChatLanguage(raw: unknown): ChatLanguage | undefined {
  if (typeof raw !== 'string') return undefined;
  const tag = raw.trim().toLowerCase();
  const m = /^([a-z]{2})(?:$|[-_])/.exec(tag);
  if (!m) return undefined;
  return (CHAT_LANGUAGES as readonly string[]).includes(m[1]) ? (m[1] as ChatLanguage) : undefined;
}

const CJK_RE = /[㐀-䶿一-鿿豈-﫿]/g;
const KANA_RE = /[぀-ヿ]/g;
const LATIN_RE = /[A-Za-z]/g;

/**
 * Language of one message, or null when it is too short to tell (e.g. "A",
 * "ok", 「好」). A CJK character carries roughly a word, so it is weighted 3×
 * against Latin letters ("請把 salt 加入購物清單" → zh; "Add 排骨 to pantry" → en).
 */
export function detectMessageLanguage(text: string): ChatLanguage | null {
  // Hiragana / katakana only occur in Japanese; a few kana are enough to tell it from Chinese.
  const kana = text.match(KANA_RE)?.length ?? 0;
  if (kana >= 2) return 'ja';
  const cjk = text.match(CJK_RE)?.length ?? 0;
  const latin = text.match(LATIN_RE)?.length ?? 0;
  if (cjk + latin < MIN_LANGUAGE_LETTERS) return null;
  return cjk * 3 >= latin ? 'zh' : 'en';
}

/**
 * Conversation language from user messages (oldest → newest): the newest
 * message with enough letters wins; short replies fall back to earlier ones;
 * default English.
 */
export function detectConversationLanguage(
  userMessages: readonly string[],
): ChatLanguage {
  for (let i = userMessages.length - 1; i >= 0; i--) {
    const found = detectMessageLanguage(userMessages[i] ?? '');
    if (found) return found;
  }
  return DEFAULT_CHAT_LANGUAGE;
}

/**
 * Reply language priority: (1) the language of the user's LATEST message when it is long
 * enough to tell; (2) for short replies ("ok", 「好」) the language of earlier user messages;
 * (3) the client UI language; (4) default English. A stale UI language ('en') never overrides
 * a message written in another language. (No profile language field exists to consult.)
 */
export function resolveChatLanguage(
  explicit: unknown,
  userMessages: readonly string[],
): ChatLanguage {
  const ui = normalizeChatLanguage(explicit);
  for (let i = userMessages.length - 1; i >= 0; i--) {
    const found = detectMessageLanguage(userMessages[i] ?? '');
    if (!found) continue;
    // Script detection only separates zh / ja / "Latin" (reported as en): Latin text in an
    // es / fr / de UI, or kanji-only text in a ja UI, keeps the UI language.
    if (found === 'en' && (ui === 'es' || ui === 'fr' || ui === 'de')) return ui;
    if (found === 'zh' && ui === 'ja') return ui;
    return found;
  }
  return ui ?? DEFAULT_CHAT_LANGUAGE;
}

/** User-role text contents of LLM / history messages (oldest → newest). */
export function userTextsOf(
  messages: ReadonlyArray<{ role?: unknown; content?: unknown }>,
): string[] {
  return messages
    .filter((m) => m.role === 'user' && typeof m.content === 'string')
    .map((m) => m.content as string);
}

const DISPLAY_NAMES: Record<ChatLanguage, string> = {
  en: 'English',
  zh: 'Traditional Chinese',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  ja: 'Japanese',
};

export function languageDisplayName(language: ChatLanguage): string {
  return DISPLAY_NAMES[language];
}

/** Hard-coded server strings shown to the user, by reply language. */
const STRINGS = {
  approvalNeeded: {
    en: 'I need your approval before making these changes.',
    zh: '這些變更需要你先確認，我才會執行。',
    es: 'Necesito tu aprobación antes de hacer estos cambios.',
    fr: "J'ai besoin de ton accord avant d'effectuer ces modifications.",
    de: 'Ich brauche deine Zustimmung, bevor ich diese Änderungen vornehme.',
    ja: 'これらの変更を行う前に、あなたの承認が必要です。',
  },
  pendingReminder: {
    en: 'There is a pending action waiting for your approval. Approve or reject it first.',
    zh: '有一個操作正在等你確認，請先核准或拒絕。',
    es: 'Hay una acción pendiente de tu aprobación. Apruébala o recházala primero.',
    fr: "Une action attend ton approbation. Approuve-la ou refuse-la d'abord.",
    de: 'Eine Aktion wartet auf deine Freigabe. Bestätige oder lehne sie zuerst ab.',
    ja: '承認待ちの操作があります。先に承認または却下してください。',
  },
  meals: { en: 'meals', zh: '道菜', es: 'comidas', fr: 'repas', de: 'Gerichte', ja: '食' },
  more: { en: 'more', zh: '道', es: 'más', fr: 'de plus', de: 'weitere', ja: '件' },
  remove: { en: 'remove', zh: '刪除', es: 'eliminar', fr: 'supprimer', de: 'entfernen', ja: '削除' },
  update: { en: 'update', zh: '更新', es: 'actualizar', fr: 'mettre à jour', de: 'aktualisieren', ja: '更新' },
  on: { en: 'on', zh: '於', es: 'el', fr: 'le', de: 'am', ja: '：' },
  items: { en: 'item(s)', zh: '項', es: 'artículo(s)', fr: 'article(s)', de: 'Artikel', ja: '個' },
  updates: { en: 'update(s)', zh: '項更新', es: 'actualización(es)', fr: 'mise(s) à jour', de: 'Aktualisierung(en)', ja: '件の更新' },
  missingIngredients: { en: 'missing ingredients', zh: '缺少的食材', es: 'ingredientes que faltan', fr: 'ingrédients manquants', de: 'fehlende Zutaten', ja: '足りない食材' },
  thenAddMissing: { en: 'then add missing ingredients to the shopping list', zh: '然後把缺少的食材加入購物清單', es: 'luego añadir los ingredientes que faltan a la lista de compras', fr: 'puis ajouter les ingrédients manquants à la liste de courses', de: 'dann fehlende Zutaten zur Einkaufsliste hinzufügen', ja: '続けて足りない食材を買い物リストに追加' },
  replacesMeals: {
    en: 'Replaces {n} existing {noun} on {range}',
    zh: '將取代 {range} 已排的 {n} 道{noun}',
    es: 'Sustituye {n} comidas existentes el {range}',
    fr: 'Remplace {n} repas existants le {range}',
    de: 'Ersetzt {n} vorhandene Gerichte am {range}',
    ja: '{range} の既存の {n} 件を置き換えます',
  },
  updatePreferences: { en: 'update preferences', zh: '更新偏好設定', es: 'actualizar preferencias', fr: 'mettre à jour les préférences', de: 'Einstellungen aktualisieren', ja: '設定を更新' },
  serves: { en: 'Serves', zh: '份量', es: 'Raciones', fr: 'Portions', de: 'Portionen', ja: '人数' },
  steps: { en: 'steps updated', zh: '步驟已修改', es: 'pasos actualizados', fr: 'étapes modifiées', de: 'Schritte geändert', ja: '手順を変更' },
  recipe: { en: 'recipe', zh: '食譜', es: 'receta', fr: 'recette', de: 'Rezept', ja: 'レシピ' },
  statusPlanning: { en: 'Planning your week…', zh: '正在規劃你的一週餐點…', es: 'Planificando tu semana…', fr: 'Je planifie ta semaine…', de: 'Plane deine Woche…', ja: '1週間の献立を考えています…' },
  statusShopping: { en: 'Adding to shopping list…', zh: '正在加入購物清單…', es: 'Añadiendo a la lista de compras…', fr: 'Ajout à la liste de courses…', de: 'Füge zur Einkaufsliste hinzu…', ja: '買い物リストに追加しています…' },
  statusSaveRecipe: { en: 'Saving recipe…', zh: '正在儲存食譜…', es: 'Guardando la receta…', fr: 'Enregistrement de la recette…', de: 'Speichere das Rezept…', ja: 'レシピを保存しています…' },
  statusPantryCheck: { en: 'Checking your pantry…', zh: '正在查看你的食材庫…', es: 'Revisando tu despensa…', fr: 'Je regarde ton garde-manger…', de: 'Prüfe deinen Vorrat…', ja: 'パントリーを確認しています…' },
  statusPantryUpdate: { en: 'Updating your pantry…', zh: '正在更新你的食材庫…', es: 'Actualizando tu despensa…', fr: 'Mise à jour du garde-manger…', de: 'Aktualisiere deinen Vorrat…', ja: 'パントリーを更新しています…' },
  statusRecipes: { en: 'Looking through recipes…', zh: '正在翻閱食譜…', es: 'Buscando entre las recetas…', fr: 'Je parcours les recettes…', de: 'Durchsuche die Rezepte…', ja: 'レシピを探しています…' },
  statusDefault: { en: 'Working on it…', zh: '處理中…', es: 'Trabajando en ello…', fr: "J'y travaille…", de: 'Ich arbeite daran…', ja: '処理しています…' },
  thinking: { en: 'Thinking about your meal…', zh: '正在思考你的餐點…', es: 'Pensando en tu comida…', fr: 'Je réfléchis à ton repas…', de: 'Denke über dein Essen nach…', ja: '食事について考えています…' },
  newChat: { en: 'New chat', zh: '新對話', es: 'Nuevo chat', fr: 'Nouvelle discussion', de: 'Neuer Chat', ja: '新しいチャット' },
  approvedUpdates: { en: 'Approved kitchen updates', zh: '已核准的廚房更新', es: 'Actualizaciones de cocina aprobadas', fr: 'Mises à jour de cuisine approuvées', de: 'Genehmigte Küchenänderungen', ja: '承認したキッチンの更新' },
  rejectedUpdates: { en: 'Rejected kitchen updates', zh: '已拒絕的廚房更新', es: 'Actualizaciones de cocina rechazadas', fr: 'Mises à jour de cuisine refusées', de: 'Abgelehnte Küchenänderungen', ja: '却下したキッチンの更新' },
  approvalExpired: { en: 'That approval expired, so I did not make the changes.', zh: '這個確認已過期，所以我沒有執行變更。', es: 'Esa aprobación caducó, así que no hice los cambios.', fr: "Cette approbation a expiré, je n'ai donc effectué aucune modification.", de: 'Diese Freigabe ist abgelaufen, deshalb habe ich nichts geändert.', ja: 'その承認は期限切れになったため、変更は行っていません。' },
  approvalHandled: { en: 'That approval was already handled.', zh: '這個確認已經處理過了。', es: 'Esa aprobación ya se gestionó.', fr: 'Cette approbation a déjà été traitée.', de: 'Diese Freigabe wurde bereits bearbeitet.', ja: 'その承認はすでに処理されています。' },
  approvalInterrupted: { en: 'That approval was interrupted before it finished. I did not run it again. Check your kitchen and ask again if something is missing.', zh: '這個確認在完成前被中斷了，我沒有再次執行。請檢查你的廚房資料，若有缺漏請再告訴我。', es: 'Esa aprobación se interrumpió antes de terminar. No la volví a ejecutar. Revisa tu cocina y vuelve a pedirlo si falta algo.', fr: "Cette approbation a été interrompue avant la fin. Je ne l'ai pas relancée. Vérifie ta cuisine et redemande si quelque chose manque.", de: 'Diese Freigabe wurde vor dem Abschluss unterbrochen. Ich habe sie nicht erneut ausgeführt. Prüfe deine Küche und frage erneut, falls etwas fehlt.', ja: 'その承認は完了前に中断されました。再実行はしていません。キッチンを確認し、足りないものがあればもう一度依頼してください。' },
  changesRejected: { en: 'I did not make those changes.', zh: '我沒有執行這些變更。', es: 'No hice esos cambios.', fr: "Je n'ai pas effectué ces modifications.", de: 'Ich habe diese Änderungen nicht vorgenommen.', ja: 'それらの変更は行っていません。' },
  meal: { en: 'meal', zh: '餐點', es: 'comida', fr: 'repas', de: 'Mahlzeit', ja: '食事' },
} as const;

export type ServerStringKey = keyof typeof STRINGS;

const TOOL_STATUS_KEY: Record<string, ServerStringKey> = {
  planMeals: 'statusPlanning',
  addRecipeToMenu: 'statusPlanning',
  listMealPlans: 'statusPlanning',
  addItemsToShoppingList: 'statusShopping',
  addMealPlanShortagesToShoppingList: 'statusShopping',
  createRecipe: 'statusSaveRecipe',
  updateRecipe: 'statusSaveRecipe',
  listPantry: 'statusPantryCheck',
  suggestMealsFromPantry: 'statusPantryCheck',
  getMealPlanAvailability: 'statusPantryCheck',
  addPantryItems: 'statusPantryUpdate',
  updatePantryItems: 'statusPantryUpdate',
  removePantryItems: 'statusPantryUpdate',
  listMyRecipes: 'statusRecipes',
  getRecipeDetails: 'statusRecipes',
};

/** Short, friendly progress text for a tool call (SSE `status` event), in the reply language. */
export function toolStatusMessage(
  toolName: string,
  language: ChatLanguage = DEFAULT_CHAT_LANGUAGE,
): string {
  return t(TOOL_STATUS_KEY[toolName] ?? 'statusDefault', language);
}

export function t(key: ServerStringKey, language: ChatLanguage = DEFAULT_CHAT_LANGUAGE): string {
  return STRINGS[key][language];
}
