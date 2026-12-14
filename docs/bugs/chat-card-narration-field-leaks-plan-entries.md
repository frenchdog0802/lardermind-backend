# Bug: approval-card narration, leaked field names, 7-day plan with 9–17 entries

Severity: medium (user-visible chat quality; calendar clutter).

## Current
1. Chinese approval cards saved/sent with a lead-in such as 「我先取得你的偏好設定。」 before the approval sentence.
2. Replies show internal keys: "(recipesCreated 7)", "(recipesLinked 0)".
3. Chinese 7-day dinner plans create 9–17 calendar entries (白飯 and side dishes as separate entries).
4. Shopping list can hold 白米 / 米 / 白飯 / rice as separate items.

## Expected
1. Card text is only the localized approval sentence, in every language.
2. Replies never contain internal field/tool names.
3. One calendar entry per meal slot; rice/sides folded into the main dish.
4. One shopping item for plain rice.

## Repro
Staging chat dd2b6718 (2 of 3 Chinese plan chats); "plan 7 days of dinners" in Chinese.
