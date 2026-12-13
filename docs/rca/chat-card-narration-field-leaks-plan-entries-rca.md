# RCA: card narration, field-name leaks, plan entry count

1. `LEADING_META_PATTERNS` only covered 我先 + 確認/查/看/檢查/讀…; 取得/讀取/撈/載入 etc. and non-zh/en languages were not matched.
2. The system prompt itself told the model to "Report recipesCreated/recipesLinked"; no output filter existed.
3. The planMeals tool description said "one entry per dish … never merge dishes", so the model emitted rice and sides as separate entries; the server did no slot folding.
4. `mergeAddShoppingListItem` matched shopping rows on exact name only.
