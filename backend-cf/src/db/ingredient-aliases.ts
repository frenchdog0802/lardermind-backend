/**
 * Bilingual (en / zh-Hant / zh-Hans) ingredient identity table. Each line is
 * "canonical english singular | alias, alias, ...". Aliases are matched after the
 * name was lowercased, NFKC-normalized, stripped of parentheticals and cut words.
 * English plurals are handled by the key function, so list singular forms only.
 */
const TABLE = `
egg | 蛋, 雞蛋, 鸡蛋, 雞卵, 全蛋, 蛋液
tomato | 番茄, 蕃茄, 西紅柿, 西红柿, 洋柿子
salmon | 鮭魚, 鲑鱼, 三文魚, 三文鱼, 大西洋鮭, 鮭
broccoli | 花椰菜, 青花菜, 西蘭花, 西兰花, 綠花椰, 绿花椰, 綠花椰菜, 青花椰
cauliflower | 白花椰, 白花椰菜, 椰菜花, 菜花
garlic | 大蒜, 蒜頭, 蒜头, 蒜, 蒜瓣, garlic clove, clove of garlic
soy sauce | 醬油, 酱油, 生抽, 老抽, soya sauce, shoyu, light soy sauce, dark soy sauce
rice | 米, 白米, 白飯, 白饭, 米飯, 米饭, 冷飯, 冷饭, 熟飯, 熟饭, 剩飯, 隔夜飯, 飯, 饭, white rice, cooked rice, steamed rice, plain rice, uncooked rice, raw rice, cold rice, leftover rice, 稻米
onion | 洋蔥, 洋葱, 圓蔥, 紫洋蔥, yellow onion, white onion, brown onion
red onion | 紅洋蔥, 红洋葱
green onion | 蔥, 葱, 青蔥, 青葱, 大蔥, 蔥花, 葱花, scallion, spring onion, 小蔥, 細香蔥
ginger | 薑, 姜, 生薑, 生姜, 老薑, 薑片, 姜片
chicken breast | 雞胸肉, 鸡胸肉, 雞胸, 鸡胸
chicken thigh | 雞腿肉, 鸡腿肉, 雞腿, 鸡腿, 去骨雞腿
chicken wing | 雞翅, 鸡翅, 雞翅膀
chicken | 雞肉, 鸡肉, 雞, 鸡
pork | 豬肉, 猪肉, 豬, 猪
ground pork | 豬絞肉, 猪绞肉, 豬肉末, 猪肉末, 豬肉碎, minced pork, pork mince
pork belly | 五花肉, 豬五花, 猪五花, 三層肉, 三层肉
pork chop | 豬排, 猪排, 豬扒
pork rib | 排骨, 豬肋排, 猪肋排, spare rib, spareribs
beef | 牛肉
ground beef | 牛絞肉, 牛绞肉, 牛肉末, 牛肉碎, minced beef, beef mince, hamburger meat
beef steak | 牛排, 牛扒, steak
lamb | 羊肉, 羔羊肉
bacon | 培根, 煙肉, 烟肉
ham | 火腿
sausage | 香腸, 香肠, 臘腸, 腊肠
shrimp | 蝦, 虾, 蝦仁, 虾仁, 大蝦, 大虾, prawn
squid | 魷魚, 鱿鱼, 花枝, 墨魚, 墨鱼, calamari
fish | 魚, 鱼, 魚肉, white fish
cod | 鱈魚, 鳕鱼, 鱈, 銀鱈魚
tuna | 鮪魚, 金枪鱼, 吞拿魚, 鮪, 鲔鱼
mackerel | 鯖魚, 鲭鱼, 青花魚, 鯖
tilapia | 吳郭魚, 罗非鱼, 鯛魚, 鲷鱼
sea bass | 鱸魚, 鲈鱼
clam | 蛤蜊, 蛤, 蜆, 蚬
tofu | 豆腐, 板豆腐, 嫩豆腐, 傳統豆腐, firm tofu, soft tofu, silken tofu, bean curd
dried tofu | 豆乾, 豆干, 豆腐乾
tempeh | 天貝, 天贝
potato | 馬鈴薯, 马铃薯, 土豆, 洋芋
sweet potato | 地瓜, 番薯, 紅薯, 红薯, 甘藷
carrot | 紅蘿蔔, 红萝卜, 胡蘿蔔, 胡萝卜, 甘筍
cabbage | 高麗菜, 高丽菜, 包心菜, 卷心菜, 捲心菜, 洋白菜, 甘藍
napa cabbage | 大白菜, 白菜, 結球白菜, chinese cabbage
bok choy | 青江菜, 小白菜, 上海青, pak choi, bok choi
spinach | 菠菜, 菠薐菜
lettuce | 萵苣, 生菜, 莴苣, 萵苣菜, romaine, 美生菜
kale | 羽衣甘藍, 羽衣甘蓝
celery | 芹菜, 西芹, 西洋芹
cucumber | 小黃瓜, 小黄瓜, 黃瓜, 黄瓜, 青瓜
zucchini | 櫛瓜, 西葫芦, 节瓜, courgette
eggplant | 茄子, aubergine
bell pepper | 甜椒, 彩椒, 青椒, 紅椒, 红椒, 燈籠椒, 灯笼椒, capsicum, green pepper
chili | 辣椒, 紅辣椒, 红辣椒, 小辣椒, chilli, chili pepper, chile, red chili
corn | 玉米, 玉蜀黍, 甜玉米, sweet corn
pumpkin | 南瓜
winter melon | 冬瓜
bitter melon | 苦瓜
loofah | 絲瓜, 丝瓜
radish | 白蘿蔔, 白萝卜, 蘿蔔, 萝卜, daikon
green bean | 四季豆, 敏豆, 豆角, 菜豆, string bean
pea | 豌豆, 青豆, 青豆仁, 豌豆仁, green pea
edamame | 毛豆, 毛豆仁
bean sprout | 豆芽, 豆芽菜, 綠豆芽, 绿豆芽, bean sprouts
asparagus | 蘆筍, 芦笋
mushroom | 蘑菇, 洋菇, 白蘑菇, button mushroom, white mushroom, champignon
shiitake | 香菇, 冬菇, 乾香菇, 干香菇, shiitake mushroom, 香蕈
enoki | 金針菇, 金针菇, enoki mushroom, enokitake
king oyster mushroom | 杏鮑菇, 杏鲍菇, eryngii
oyster mushroom | 蠔菇, 蚝菇, 秀珍菇, 平菇
wood ear | 木耳, 黑木耳, wood ear mushroom, black fungus
seaweed | 海苔, 紫菜, nori
kelp | 海帶, 海带, 昆布
lemon | 檸檬, 柠檬
lime | 萊姆, 青檸, 青柠, 酸橙
orange | 柳橙, 橙子, 橘子, 甜橙, 柳丁
apple | 蘋果, 苹果
banana | 香蕉
avocado | 酪梨, 牛油果, 鱷梨
strawberry | 草莓
blueberry | 藍莓, 蓝莓
mango | 芒果, 檬果
grape | 葡萄
pineapple | 鳳梨, 凤梨, 菠萝, 波羅
watermelon | 西瓜
peach | 桃子, 水蜜桃
pear | 梨, 梨子
coconut milk | 椰奶, 椰漿, 椰浆, 椰汁
milk | 牛奶, 鮮奶, 鲜奶, 全脂牛奶, 低脂牛奶, whole milk, 乳
butter | 奶油, 牛油, 黃油, 黄油, 無鹽奶油, 无盐黄油, unsalted butter, salted butter
cream | 鮮奶油, 鲜奶油, 動物性鮮奶油, 淡奶油, heavy cream, whipping cream, whipped cream, 奶霜
yogurt | 優格, 优格, 酸奶, 原味優格, yoghurt, plain yogurt
cheese | 起司, 乳酪, 芝士, 奶酪
mozzarella | 莫札瑞拉, 馬茲瑞拉, 莫扎雷拉, mozzarella cheese
parmesan | 帕瑪森, 帕玛森, 帕馬森起司, parmesan cheese, parmigiano
cream cheese | 奶油乳酪, 奶油奶酪, 忌廉芝士
oil | 食用油, 油, 沙拉油, 植物油, 烹調油, 烹饪油, vegetable oil, cooking oil, salad oil, canola oil, 菜籽油, 葵花油, sunflower oil
olive oil | 橄欖油, 橄榄油, extra virgin olive oil, evoo
sesame oil | 麻油, 香油, 芝麻油
salt | 鹽, 盐, 食鹽, 食盐, 細鹽, 海鹽, 海盐, sea salt, table salt, kosher salt
sugar | 糖, 白糖, 砂糖, 細砂糖, 细砂糖, 白砂糖, granulated sugar, white sugar, caster sugar
brown sugar | 紅糖, 红糖, 黑糖, 黃糖, 黄糖
rock sugar | 冰糖
honey | 蜂蜜
black pepper | 黑胡椒, 胡椒, 胡椒粉, 黑胡椒粉, 黑胡椒粒, pepper, ground pepper, ground black pepper, peppercorn
white pepper | 白胡椒, 白胡椒粉
chili powder | 辣椒粉, 韓式辣椒粉, 韩式辣椒粉, chilli powder, chili flakes, red pepper flakes
paprika | 紅椒粉, 红椒粉, 甜椒粉, 煙燻紅椒粉
cumin | 孜然, 孜然粉, 小茴香, cumin powder
curry powder | 咖哩粉, 咖喱粉, 咖哩
cinnamon | 肉桂, 桂皮, 肉桂粉, 肉桂棒, cinnamon stick
turmeric | 薑黃, 姜黄, 薑黃粉
star anise | 八角, 大茴香
bay leaf | 月桂葉, 月桂叶, 香葉, 香叶
five spice | 五香粉, five-spice powder, five spice powder
sichuan pepper | 花椒, 花椒粒, szechuan pepper, sichuan peppercorn
oregano | 奧勒岡, 牛至, 奥勒冈
basil | 羅勒, 罗勒, 九層塔, 九层塔
parsley | 巴西里, 香芹, 洋香菜, 荷蘭芹, 欧芹
cilantro | 香菜, 芫荽, 胡荽, coriander, 芫茜
thyme | 百里香
rosemary | 迷迭香
mint | 薄荷
flour | 麵粉, 面粉, 中筋麵粉, 中筋面粉, all-purpose flour, plain flour, 低筋麵粉, 高筋麵粉, bread flour, cake flour
cornstarch | 玉米粉, 太白粉, 玉米澱粉, 玉米淀粉, corn starch, corn flour, cornflour, 生粉, 澱粉, 淀粉, starch
baking powder | 泡打粉, 發粉, 发粉
baking soda | 小蘇打, 小苏打, 蘇打粉, bicarbonate of soda, bicarb
yeast | 酵母, 酵母粉, 乾酵母, dry yeast
bread | 麵包, 面包, 吐司, 土司, toast, 白吐司, sandwich bread
noodle | 麵條, 面条, 麵, 面, 乾麵, 挂麵, 掛麵, noodles
pasta | 義大利麵, 意大利面, 意麵, 意面, spaghetti, penne, macaroni, 通心粉, 義大利麵條
udon | 烏龍麵, 乌冬面, 烏冬
rice noodle | 米粉, 河粉, 粿條, 米線, 米线, vermicelli, rice vermicelli
glass noodle | 冬粉, 粉絲, 粉丝, 韓式冬粉, cellophane noodle, glass noodles
oat | 燕麥, 燕麦, 燕麥片, 燕麦片, rolled oat, oatmeal, oats
quinoa | 藜麥, 藜麦
tortilla | 墨西哥薄餅, 墨西哥饼, 玉米餅, wrap
dumpling wrapper | 餃子皮, 饺子皮, 水餃皮, 水饺皮, gyoza wrapper
vinegar | 醋, 白醋, 米醋, 烏醋, 乌醋, 黑醋, 白米醋, white vinegar, rice vinegar, black vinegar
balsamic vinegar | 巴薩米克醋, 巴萨米克醋, 巴沙米可醋
rice wine | 米酒, 料酒, 紹興酒, 绍兴酒, 料理酒, cooking wine, shaoxing wine, mirin, 味醂, 味淋
wine | 葡萄酒, 紅酒, 红酒, red wine, white wine
oyster sauce | 蠔油, 蚝油
fish sauce | 魚露, 鱼露
hoisin sauce | 海鮮醬, 海鲜酱, hoisin
ketchup | 番茄醬, 番茄酱, tomato ketchup, catsup, tomato sauce
tomato paste | 番茄糊, 番茄膏
mayonnaise | 美乃滋, 蛋黃醬, 蛋黄酱, 沙拉醬, mayo
mustard | 芥末, 黃芥末, 黄芥末, 芥末醬, dijon, dijon mustard
miso | 味噌, 味噌醬, miso paste
gochujang | 韓式辣醬, 韩式辣酱, korean chili paste
doubanjiang | 豆瓣醬, 豆瓣酱, chili bean paste, spicy bean paste
sesame | 芝麻, 白芝麻, 黑芝麻, sesame seed, white sesame
peanut | 花生, 花生米, 落花生, peanuts
peanut butter | 花生醬, 花生酱
almond | 杏仁, 杏仁果, 大杏仁, almonds
walnut | 核桃, 胡桃
cashew | 腰果
chicken stock | 雞湯, 鸡汤, 高湯, 高汤, 雞高湯, 鸡高汤, chicken broth, stock, broth, bouillon
water | 水, 清水, 開水, 冷水, 熱水
ice | 冰塊, 冰块
cocoa | 可可粉, cocoa powder, 可可
chocolate | 巧克力, 黑巧克力, dark chocolate
vanilla | 香草, 香草精, vanilla extract
jam | 果醬, 果酱
tea | 茶, 茶葉, 茶叶, 紅茶, 綠茶
coffee | 咖啡, 咖啡粉
canned tomato | 番茄罐頭, 番茄罐头, canned tomatoes, diced tomato, crushed tomato, 去皮番茄罐頭
kimchi | 泡菜, 韓式泡菜, 韩式泡菜
pickle | 醃黃瓜, 腌黄瓜, 酸黃瓜, pickles, gherkin
`;

/** English canonical key -> every alias (including the canonical word itself). */
export const INGREDIENT_ALIAS_LINES: ReadonlyArray<readonly [string, readonly string[]]> = TABLE.split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => {
    const [canon, rest] = l.split('|');
    return [canon!.trim(), (rest ?? '').split(',').map((a) => a.trim()).filter(Boolean)] as const;
  });
