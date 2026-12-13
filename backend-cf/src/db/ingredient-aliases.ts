/**
 * Bilingual (en / zh-Hant / zh-Hans) ingredient identity table. Each line is
 * "canonical english singular | alias, alias, ...". Aliases are matched after the
 * name was lowercased, NFKC-normalized, stripped of parentheticals and cut words.
 * English plurals are handled by the key function, so list singular forms only.
 */
const TABLE = `
egg | 蛋, 雞蛋, 鸡蛋, 雞卵, 全蛋, 蛋液
tomato | 番茄, 蕃茄, 西紅柿, 西红柿, 洋柿子, cherry tomato, grape tomato, roma tomato, plum tomato, beefsteak tomato, 小番茄, 聖女番茄, 圣女果, 牛番茄, 櫻桃番茄, 樱桃番茄
salmon | 鮭魚, 鲑鱼, 三文魚, 三文鱼, 大西洋鮭, 鮭, 鮭魚排, 鲑鱼排, 三文魚排, 三文鱼排, 鮭魚菲力, salmon steak, salmon fillet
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
ground pork | 豬絞肉, 猪绞肉, 豬肉末, 猪肉末, 豬肉碎, minced pork, pork mince, 豬肉絞肉, 猪肉馅, 豬肉餡, 豬肉泥, 絞豬肉, 绞猪肉
pork belly | 五花肉, 豬五花, 猪五花, 三層肉, 三层肉
pork chop | 豬排, 猪排, 豬扒
pork rib | 排骨, 豬肋排, 猪肋排, spare rib, spareribs
beef | 牛肉, beef chuck, chuck roast, chuck, beef stew meat, stew meat, stewing beef, stew beef, beef stew, beef brisket, brisket, beef shank, 牛腩, 牛腱, 牛腿肉, 牛肉丁, 燉牛肉, 炖牛肉, 牛肋條, 牛肋条, 牛小排, 牛肉片
ground beef | 牛絞肉, 牛绞肉, 牛肉末, 牛肉碎, minced beef, beef mince, hamburger meat, 牛肉餡, 牛肉馅, 絞牛肉, 绞牛肉, lean ground beef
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
potato | 馬鈴薯, 马铃薯, 土豆, 洋芋, baby potato, new potato, russet potato, yukon gold, yukon gold potato, red potato, 小馬鈴薯, 小马铃薯, 小土豆, 迷你馬鈴薯, 薯仔
sweet potato | 地瓜, 番薯, 紅薯, 红薯, 甘藷
carrot | 紅蘿蔔, 红萝卜, 胡蘿蔔, 胡萝卜, 甘筍, baby carrot, 小胡蘿蔔, 小胡萝卜, 迷你紅蘿蔔
cabbage | 高麗菜, 高丽菜, 包心菜, 卷心菜, 捲心菜, 洋白菜, 甘藍
napa cabbage | 大白菜, 白菜, 結球白菜, chinese cabbage
bok choy | 青江菜, 小白菜, 上海青, pak choi, bok choi
spinach | 菠菜, 菠薐菜
lettuce | 萵苣, 生菜, 莴苣, 萵苣菜, romaine, 美生菜
kale | 羽衣甘藍, 羽衣甘蓝
celery | 芹菜, 西芹, 西洋芹
cucumber | 小黃瓜, 小黄瓜, 黃瓜, 黄瓜, 青瓜
zucchini | 櫛瓜, 西葫芦, 节瓜, courgette, 夏南瓜, 綠櫛瓜, 绿节瓜, 夏季南瓜
eggplant | 茄子, aubergine
bell pepper | 甜椒, 彩椒, 青椒, 紅椒, 红椒, 燈籠椒, 灯笼椒, capsicum, green pepper, red bell pepper, green bell pepper, yellow bell pepper, orange bell pepper, 黃椒, 黄椒, 黃甜椒, 红甜椒, 紅甜椒, 青甜椒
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
pasta | 義大利麵, 意大利面, 意麵, 意面, 義大利麵條
spaghetti | spaghetti pasta, 義大利直麵, 意大利直面, 直麵
penne | penne pasta, 筆管麵, 笔管面, 斜管麵
macaroni | macaroni pasta, 通心粉, 通心麵, 彎管麵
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
ketchup | 番茄醬, 番茄酱, tomato ketchup, catsup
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
canned tomato | 番茄罐頭, 番茄罐头, canned tomatoes, diced tomato, crushed tomato, 去皮番茄罐頭, canned diced tomato, canned crushed tomato, canned whole tomato, canned chopped tomato, whole peeled tomato, chopped tomato, tinned tomato, 罐頭番茄, 罐头番茄, 番茄罐, 切丁番茄罐頭, 碎番茄罐頭, 整粒番茄罐頭
kimchi | 泡菜, 韓式泡菜, 韩式泡菜
pickle | 醃黃瓜, 腌黄瓜, 酸黃瓜, pickles, gherkin
ground chicken | 雞絞肉, 鸡绞肉, 雞肉末, 鸡肉末, 雞肉餡, minced chicken, chicken mince
ground turkey | 火雞絞肉, 火鸡绞肉, 火雞肉末, minced turkey, turkey mince
turkey | 火雞, 火鸡, 火雞肉, 火鸡肉, turkey breast
duck | 鴨肉, 鸭肉, 鴨, 鸭, 鴨胸, duck breast
pork loin | 豬里肌, 猪里脊, 里肌肉, 里脊肉, pork tenderloin, 豬腰內肉, 梅花肉, pork shoulder, 豬肩肉
pork liver | 豬肝, 猪肝
chicken drumstick | 棒棒腿, 雞小腿, 鸡小腿, drumstick
whole chicken | 全雞, 整雞, 全鸡, 整鸡
beef tenderloin | 牛菲力, 牛里肌, 菲力牛排, filet mignon, beef fillet
ribeye | 肋眼, 肋眼牛排, 肋眼牛, rib eye, ribeye steak
sirloin | 沙朗, 沙朗牛排, 西冷, 西冷牛排, sirloin steak
beef bone | 牛骨, 牛大骨
pork bone | 豬骨, 猪骨, 豬大骨, 猪大骨
hot dog | 熱狗, 热狗, 熱狗腸, frankfurter
chorizo | 西班牙辣腸, 西班牙辣肠
prosciutto | 帕瑪火腿, 帕玛火腿, 生火腿
crab | 螃蟹, 蟹, 蟹肉, crab meat, crabmeat
lobster | 龍蝦, 龙虾
scallop | 干貝, 干贝, 扇貝, 扇贝, 帆立貝
oyster | 牡蠣, 牡蛎, 蚵仔, 生蠔
mussel | 淡菜, 青口, 貽貝, 贻贝
octopus | 章魚, 章鱼, 八爪魚
sardine | 沙丁魚, 沙丁鱼
anchovy | 鯷魚, 鳀鱼, 小魚乾, 鯷魚罐頭
canned tuna | 鮪魚罐頭, 金枪鱼罐头, 吞拿魚罐頭, tinned tuna
tuna | tuna steak
swordfish | 旗魚, 旗鱼, 劍旗魚
trout | 鱒魚, 鳟鱼
halibut | 比目魚, 比目鱼, 大比目魚
eel | 鰻魚, 鳗鱼
meatball | 貢丸, 贡丸, 肉丸, 肉圓
fish ball | 魚丸, 鱼丸
egg white | 蛋白, 蛋清
egg yolk | 蛋黃, 蛋黄
leek | 韭蔥, 韭葱, 大蒜苗, 蒜苗, 西式韭蔥
chive | 韭菜, 韭菜花, chinese chive, garlic chive, chives
shallot | 紅蔥頭, 红葱头, 乾蔥, 干葱, 珠蔥
beet | 甜菜根, 紅菜頭, 红菜头, beetroot
turnip | 蕪菁, 芜菁, 大頭菜
parsnip | 歐防風, 欧防风, 防風根
okra | 秋葵, 黃秋葵, 羊角豆
artichoke | 朝鮮薊, 朝鲜蓟
fennel | 茴香, 球莖茴香, 茴香球莖
arugula | 芝麻菜, 火箭菜, 芝蔴菜, rocket
chard | 瑞士甜菜, 厚皮菜, swiss chard
collard green | 羽衣甘藍葉, collard greens
water spinach | 空心菜, 蕹菜, 通菜, ong choy
sweet pea shoot | 豌豆苗, 豆苗
choy sum | 菜心, 菜芯, 油菜, 油菜心
gai lan | 芥藍, 芥蓝, chinese broccoli, kai lan
amaranth | 莧菜, 苋菜
sweet potato leaf | 地瓜葉, 地瓜叶, 番薯葉
taro | 芋頭, 芋头
yam | 山藥, 山药, 淮山
lotus root | 蓮藕, 莲藕, 藕
burdock | 牛蒡
bamboo shoot | 竹筍, 竹笋, 筍, 笋, 綠竹筍, 麻竹筍
chayote | 佛手瓜, 隼人瓜
green papaya | 青木瓜
cherry | 櫻桃, 樱桃
raspberry | 覆盆子, 樹莓, 树莓
blackberry | 黑莓
grapefruit | 葡萄柚, 西柚
kiwi | 奇異果, 猕猴桃, 奇异果, kiwifruit
plum | 李子, 梅子, 李
apricot | 杏桃, 杏子
persimmon | 柿子
date | 紅棗, 红枣, 棗, 枣, 椰棗, jujube
raisin | 葡萄乾, 葡萄干
dried cranberry | 蔓越莓乾, 蔓越莓干, cranberry, 蔓越莓
coconut | 椰子, 椰肉, 椰絲, 椰丝, shredded coconut
olive | 橄欖, 橄榄, 黑橄欖, 綠橄欖, black olive, green olive
caper | 酸豆, 刺山柑, capers
sun-dried tomato | 蕃茄乾, 番茄乾, 番茄干, sundried tomato, dried tomato
tomato sauce | 番茄泥, 番茄醬汁, marinara, marinara sauce, pasta sauce, passata, tomato puree
pizza sauce | 披薩醬, 比萨酱
pesto | 青醬, 青酱, 羅勒青醬, basil pesto
chickpea | 鷹嘴豆, 鹰嘴豆, 雪蓮子, garbanzo, garbanzo bean
lentil | 扁豆, 小扁豆, 紅扁豆, red lentil, green lentil
black bean | 黑豆, 黑豆子
kidney bean | 紅腰豆, 红腰豆, 腰豆, red kidney bean
white bean | 白腰豆, 白豆, cannellini, cannellini bean, navy bean
mung bean | 綠豆, 绿豆
red bean | 紅豆, 红豆, adzuki, adzuki bean
soybean | 黃豆, 黄豆, 大豆
soy milk | 豆漿, 豆浆
tofu skin | 豆皮, 腐皮, 豆腐皮, yuba
fried tofu | 油豆腐, 炸豆腐, 豆腐泡, tofu puff
century egg | 皮蛋, 松花蛋
salted egg | 鹹蛋, 咸蛋
couscous | 庫斯庫斯, 古斯米, 北非小米
barley | 大麥, 大麦, 薏仁, 薏米, pearl barley
millet | 小米, 粟米
brown rice | 糙米, 玄米
glutinous rice | 糯米, 長糯米, 圓糯米, sticky rice
sushi rice | 壽司米, 寿司米, 壽司飯
jasmine rice | 茉莉香米, 泰國香米, 香米
basmati rice | 印度香米, 巴斯馬蒂米
breadcrumb | 麵包粉, 面包粉, 麵包屑, 面包屑, panko, 日式麵包粉, bread crumbs
rice paper | 越南春捲皮, 米紙, 春捲皮, spring roll wrapper
wonton wrapper | 餛飩皮, 馄饨皮, 雲吞皮
ramen | 拉麵, 拉面, 日式拉麵, ramen noodle
soba | 蕎麥麵, 荞麦面
egg noodle | 雞蛋麵, 鸡蛋面, 蛋麵
lasagna | 千層麵, 千层面, lasagne, lasagna sheet
bagel | 貝果, 贝果
pita | 皮塔餅, 皮塔饼, pita bread
baguette | 法國麵包, 法棍, 法式長棍
croissant | 可頌, 牛角麵包
tortilla chip | 玉米片, 墨西哥玉米片, nacho chip
cracker | 蘇打餅, 苏打饼, 餅乾, 饼干
granola | 穀麥, 谷麦, 穀物麥片
cereal | 麥片, 玉米脆片, 早餐麥片, 早餐麦片
almond milk | 杏仁奶, 杏仁漿
oat milk | 燕麥奶, 燕麦奶
buttermilk | 酪乳, 白脫牛奶
sour cream | 酸奶油, 酸忌廉
condensed milk | 煉乳, 炼乳, sweetened condensed milk
evaporated milk | 淡奶, 無糖煉乳, 奶水
milk powder | 奶粉, 全脂奶粉, powdered milk
feta | 菲達起司, 羊奶酪, feta cheese
cheddar | 切達起司, 切达起司, 車打芝士, cheddar cheese
ricotta | 瑞可塔, 瑞可达, ricotta cheese
gouda | 高達起司, 高达奶酪
shredded cheese | 起司絲, 起司丝, 乳酪絲, 披薩起司, pizza cheese
tahini | 芝麻醬, 芝麻酱, 中東芝麻醬
hummus | 鷹嘴豆泥, 鹰嘴豆泥
teriyaki sauce | 照燒醬, 照烧酱, teriyaki
worcestershire sauce | 伍斯特醬, 烏斯特醬, 伍斯特辣醬油, worcestershire
hot sauce | 辣醬, 辣酱, 辣椒醬, 辣椒酱, 是拉差, sriracha, tabasco, chili sauce, chili oil
sweet chili sauce | 甜辣醬, 甜辣酱
bbq sauce | 烤肉醬, 烧烤酱, 燒烤醬, barbecue sauce
satay sauce | 沙茶醬, 沙茶酱, 沙嗲醬
sweet bean sauce | 甜麵醬, 甜面酱, 黃豆醬, 黄豆酱
black bean sauce | 豆豉, 豆豉醬, 黑豆豉, fermented black bean
xo sauce | XO醬, XO酱
salad dressing | 沙拉醬汁, 和風醬, 凱薩醬, caesar dressing, ranch, ranch dressing
ponzu | 柚子醋, 橘醋, 柑橘醋
dashi | 柴魚高湯, 柴鱼高汤, 昆布高湯, 日式高湯, 鰹魚粉, 鲣鱼粉, bonito flake, 柴魚片
beef stock | 牛高湯, 牛高汤, beef broth, 牛骨高湯
vegetable stock | 蔬菜高湯, 蔬菜高汤, vegetable broth
msg | 味精, 雞精, 鸡精, 雞粉, 鸡粉, chicken powder
maple syrup | 楓糖漿, 枫糖浆, 楓糖
molasses | 糖蜜, 黑糖蜜
corn syrup | 玉米糖漿, 玉米糖浆
powdered sugar | 糖粉, icing sugar, confectioners sugar
maltose | 麥芽糖, 麦芽糖
garlic powder | 蒜粉, 大蒜粉
onion powder | 洋蔥粉, 洋葱粉
ginger powder | 薑粉, 姜粉
garlic chili sauce | 蒜蓉辣醬, 蒜蓉辣酱
minced garlic | 蒜末, 蒜蓉, 蒜泥
nutmeg | 肉豆蔻, 肉豆蔻粉, 荳蔻
clove spice | 丁香, 丁香粉
cardamom | 小荳蔻, 豆蔻, 小豆蔻
coriander seed | 芫荽籽, 香菜籽, 胡荽籽
fennel seed | 茴香籽, 小茴香籽
mustard seed | 芥末籽, 黃芥末籽, 芥籽
sage | 鼠尾草
dill | 蒔蘿, 莳萝, 小茴香葉
tarragon | 龍蒿, 龙蒿
lemongrass | 香茅, 檸檬草, 柠檬草
kaffir lime leaf | 檸檬葉, 柠檬叶, 泰國檸檬葉, lime leaf
curry paste | 咖哩醬, 咖喱酱, 紅咖哩醬, 綠咖哩醬, red curry paste, green curry paste
curry roux | 咖哩塊, 咖喱块, 咖哩磚
vanilla sugar | 香草糖
gelatin | 吉利丁, 明膠, 明胶, 吉利丁片
agar | 洋菜, 洋菜粉, 寒天, 瓊脂
tapioca pearl | 珍珠, 粉圓, 粉圆, tapioca, 西米
sweet potato starch | 地瓜粉, 番薯粉
glutinous rice flour | 糯米粉, 糯米麵粉
rice flour | 在來米粉, 在来米粉, 米粉末, 粘米粉
whole wheat flour | 全麥麵粉, 全麦面粉, 全麥粉, wholemeal flour
almond flour | 杏仁粉
cocoa nib | 可可碎
walnut oil | 核桃油
peanut oil | 花生油
coconut oil | 椰子油
chili crisp | 辣油, 辣椒油
lard | 豬油, 猪油
ghee | 酥油, 澄清奶油
sparkling water | 氣泡水, 气泡水, 蘇打水, club soda, soda water, 汽水
orange juice | 柳橙汁, 橙汁, 柳丁汁
lemon juice | 檸檬汁, 柠檬汁
lime juice | 萊姆汁, 青檸汁
apple juice | 蘋果汁, 苹果汁
beer | 啤酒
sake | 清酒, 日本酒
whiskey | 威士忌
brandy | 白蘭地, 白兰地
tea bag | 茶包
green tea | 綠茶葉, 抹茶, matcha, 抹茶粉
instant coffee | 即溶咖啡, 速溶咖啡
instant noodle | 泡麵, 泡面, 速食麵, 方便面, ramen pack
peanut sauce | 花生醬汁
walnut halves | 核桃仁
pine nut | 松子, 松子仁, pine nuts
pistachio | 開心果, 开心果
pecan | 胡桃仁, 碧根果, 美國山核桃
hazelnut | 榛果, 榛子
chestnut | 栗子, 板栗
sunflower seed | 葵花籽, 葵瓜子, 瓜子
pumpkin seed | 南瓜籽, 南瓜子
chia seed | 奇亞籽, 奇亚籽
flaxseed | 亞麻籽, 亚麻籽, 亞麻仁籽, flax seed
dried shrimp | 蝦米, 虾米, 蝦皮, 虾皮, 乾蝦, 干虾
dried scallop | 干貝絲
dried mushroom | 乾香菇片, 乾蘑菇, 干蘑菇, 乾燥香菇
sesame paste | 芝麻糊
rice cake | 年糕, 韓式年糕, 韩式年糕, tteok
spring roll | 春捲, 春卷
dumpling | 水餃, 水饺, 餃子, 饺子, 煎餃, 鍋貼, 锅贴, gyoza
mochi | 麻糬, 麻薯, 年糕糰
ice cream | 冰淇淋, 冰激凌, 雪糕
whipped topping | 奶泡, 發泡鮮奶油
`;

/** English canonical key -> every alias (including the canonical word itself). */
export const INGREDIENT_ALIAS_LINES: ReadonlyArray<readonly [string, readonly string[]]> = TABLE.split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => {
    const [canon, rest] = l.split('|');
    return [canon!.trim(), (rest ?? '').split(',').map((a) => a.trim()).filter(Boolean)] as const;
  });
