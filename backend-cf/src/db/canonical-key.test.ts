import { describe, expect, it } from 'vitest';
import { canonicalIngredientKey as k, ingredientNameKey, cookedToRawItem } from './units';
import { INGREDIENT_ALIAS_LINES } from './ingredient-aliases';

describe('canonicalIngredientKey', () => {
  it.each([
    ['Eggs', '雞蛋', '蛋', '鸡蛋', 'egg'],
    ['Tomatoes', '番茄', '蕃茄', '西红柿'],
    ['Salmon Fillets', '鮭魚', '三文鱼', '鮭魚片', 'salmon fillet'],
    ['Broccoli', '花椰菜', '青花菜', '西蘭花'],
    ['Garlic', '大蒜', '蒜頭', 'garlic cloves'],
    ['Soy Sauce', '醬油', 'soy sauce', 'soya sauce'],
    ['Rice', '米', '白飯（冷飯）', '白飯', 'cooked rice', '冷飯', 'Rice (cold)'],
    ['Chicken Breast', '雞胸肉', '雞胸肉片'],
    ['Cooking Oil', '食用油', 'vegetable oil', 'oil'],
    ['Black Pepper', '黑胡椒', 'pepper'],
    ['Green Onion', '蔥', 'scallions'],
    ['Potato', '馬鈴薯', 'potatoes'],
    ['Carrot', '紅蘿蔔', 'Carrots'],
    ['Cabbage', '高麗菜'],
    ['Tofu', '豆腐', '板豆腐'],
    ['Milk', '牛奶'],
    ['Butter', '奶油'],
  ])('%s share one key', (...names) => {
    const keys = new Set(names.map((n) => k(n)));
    expect([...keys]).toHaveLength(1);
  });

  it('keeps distinct ingredients apart', () => {
    expect(k('蘑菇')).not.toBe(k('香菇'));
    expect(k('mushroom')).not.toBe(k('shiitake'));
    expect(k('Chicken Breast')).not.toBe(k('Chicken Thigh'));
    expect(k('番茄醬')).not.toBe(k('番茄'));
    expect(k('Brown Rice')).not.toBe(k('Rice'));
    expect(k('sugar')).not.toBe(k('brown sugar'));
  });

  it('canonical_en hint wins; unknown names stay themselves', () => {
    expect(k('松露', 'Truffles')).toBe(k('truffle'));
    expect(k('Dragonfruit')).toBe('dragonfruit');
    expect(ingredientNameKey('Eggs')).toBe('egg');
  });

  it('covers at least 150 ingredients and no alias maps to two canonicals', () => {
    expect(INGREDIENT_ALIAS_LINES.length).toBeGreaterThanOrEqual(150);
    for (const [canon] of INGREDIENT_ALIAS_LINES) expect(k(canon)).toBe(canon);
  });

  it('cooked zh rice with parenthetical converts to raw rice', () => {
    expect(cookedToRawItem('白飯（冷飯）', 600, 'g')).toMatchObject({ name: '米', quantity: 200 });
  });
});
