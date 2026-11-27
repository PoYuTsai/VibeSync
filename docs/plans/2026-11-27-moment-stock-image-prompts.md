# 動態配圖圖庫：ChatGPT 生成指令（100 張）

- 日期：2026-11-27（第二版：配合「她們的動態」改版成台灣生活圈）
- 用途：「她們的動態」貼文配圖的庫存圖庫，她們的貼文和路人貼文共用（規劃見 `docs/plans/2026-11-27-practice-moments-stock-images-plan.md`）
- 狀態：指令已備好，等 Eric 生成上傳
- 硬規則沿用舊圖庫：`docs/plans/2026-08-24-practice-moments-scene-image-prompts.md`

## 第二版改了什麼

- **更像真實 Threads 的附圖**：吃到一半的、桌上亂的、拍壞的、好笑的、颱風天、節日，不再只有整齊的情境照。
- **更多元**：除了她們的日常，也涵蓋路人貼文的題材（職場、錢、運動、遊戲、追劇追星、3C、居住、家庭、寵物、天氣、奇聞、網路文化、購物、感情、心情）。
- **方形出圖**：主體放在畫面中央。現在的 4:3 配圖框裁得出來，改版後如果用直式或方形的大圖也裁得出來。
- **新欄位**：
  - 「領域」：路人貼文用，對應生活圈規格 4A.2 的 D01–D24；
  - 「季節」：中秋、農曆年、颱風天這類圖只在對的日子出現。
- **硬規則不變**：沒有人、沒有手、沒有可讀的字、沒有品牌、沒有地標。

## 怎麼用

1. 開一個新的 ChatGPT 對話，先貼下面「共用規則」整段。
2. 每次貼 5 列場景（從表格的「場景」欄複製，連編號一起），請它依序各畫一張。
3. 每張存成編號檔名：`stock_001.png`…`stock_100.png`（png、jpg、webp 都可以）。從 ChatGPT 直接存原檔，不要截圖。
4. 每 20–25 張上傳一批給 Claude 審核。不合格的會列出編號和原因，請 ChatGPT 重畫那幾張。
5. 「中文描述」那欄不用貼給 ChatGPT。它之後會交給寫貼文的模型，讓貼文跟照片對得上；畫出來跟描述不一樣，就重畫或改描述。

## 共用規則（先貼這段）

````text
接下來我會給你一系列編號場景，請每個場景各畫一張照片。這些照片會當成台灣年輕人在社群上隨手分享的貼文附圖，要像真的有人用手機拍下來、順手貼上去的那種。每一張都要遵守：

【畫面】
1. 正方形 1:1。主體放在畫面中央，約佔中間 70% 的範圍；四邊各留一點空間，之後會裁成橫式或直式。
2. 像一般人用手機隨手拍：角度可以歪、構圖可以不完美，桌上可以有紙巾、包裝袋、水漬、吃到一半的東西。不要商業攝影、不要擺盤網美照、不要廣告感、不要 HDR、不要濾鏡感太重。
3. 拍法要多樣，依場景決定：隨手俯拍桌面、平視、斜角、近拍、從室內往窗外拍、走路時隨手拍（可以有一點晃動）。
4. 光線要多樣，依場景決定：室內日光燈、黃色燈泡、窗邊自然光、陰天、雨天灰、夜晚手機閃光燈、霓虹反光。不要每張都是同一種暖黃色調。
5. 場景寫到「好笑」「失敗」「被吹翻」的，就照實拍出那種狼狽感。

【一定不能有】
6. 畫面裡不能有人：沒有臉、手、手指、腳、身體部位，也沒有看得出是人的背影或剪影。
7. 不能有可讀的字：招牌、商標、品牌、包裝上的字、書名、站名、車牌、價格、螢幕畫面、浮水印都不要。春聯、紅包、月餅這類節日物品也不要有字。需要店家或街道氣氛時，招牌一律失焦到讀不出來。
8. 不能出現社群 App 的介面：沒有按讚、留言圖示、時間戳記、手機外框或截圖。
9. 不要出現可辨識的真實地標，也不要重現既有的畫作、角色或作品。

【時間與季節】
10. 場景沒寫晚上、深夜或傍晚的，不要讓人看出是幾點：室內用中性的室內光，戶外用陰天或柔和的散射光。
11. 場景沒寫季節或節日的，不要有明顯的季節或節日特徵。

【台灣感】
12. 台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、亞熱帶植物、鐵窗、頂樓加蓋。不是歐美或日本雜誌風。

每張都套用這段風格：
Casual smartphone photo taken in Taiwan, present day, the kind someone would share with friends on social media. Unposed and lived-in, slightly imperfect framing, natural phone-camera look with mild noise. Photorealistic. No people in frame.

每張都避開：
people, person, face, hands, fingers, feet, body parts, silhouette, text, letters, words, chinese characters, numbers, price tags, license plates, signage, labels, book titles, logos, brand marks, watermark, social media interface, app UI, like icons, comment icons, timestamp, phone frame, screenshot, screen content, illustration, anime, painting, 3D render, CGI, AI-glossy look, HDR, heavy filter, oversaturated, heavy vignette, blown-out highlights, studio product lighting, perfectly styled flat lay, advertising look, stock photo look, collage, border, frame, tilt-shift

我每次給你 5 個場景，請依序各畫一張，並在每張下面標上場景編號。
````

## 欄位說明

**時段**（這張圖可以配給哪些時段的貼文）

| 時段 | 程式裡的 dayPart |
| --- | --- |
| 全時段 | morning、noon、afternoon、early_evening、evening、late_night |
| 白天 | morning、noon、afternoon |
| 傍晚 | afternoon、early_evening |
| 晚上 | early_evening、evening、late_night |
| 深夜 | evening、late_night |

**季節**（只在這段期間出現；節日日期跟生活圈的 `circle_calendar.ts` 共用）

| 季節 | 期間 |
| --- | --- |
| 全年 | 不限 |
| 春 | 2–4 月 |
| 夏 | 5–9 月 |
| 秋 | 10–11 月 |
| 冬 | 12–2 月 |
| 農曆年 | 除夕前 7 天到元宵 |
| 端午 | 端午節前 7 天到當天 |
| 中秋 | 中秋節前 7 天到當天 |
| 聖誕 | 12 月 15 日到 26 日 |

**標籤**：她們的貼文用，跟現有的 23 個場景標籤一致，主題的 `imageTags` 跟它有交集才會配到。「—」表示只給路人貼文用。

**領域**：路人貼文用，對應生活圈規格 4A.2：

| 代號 | 領域 | 代號 | 領域 |
| --- | --- | --- | --- |
| D01 | 感情與約會 | D13 | 交通通勤 |
| D03 | 職場 | D14 | 居住 |
| D04 | 職涯與產業 | D15 | 家庭與長輩 |
| D05 | 錢與投資 | D16 | 寵物 |
| D07 | 運動 | D17 | 旅行 |
| D08 | 娛樂圈（虛構） | D18 | 健康與身體 |
| D09 | 追劇影視 | D19 | 校園 |
| D10 | 遊戲 | D20 | 網路文化 |
| D11 | 3C 科技 | D21 | 天氣季節 |
| D12 | 美食 | D22 | 奇聞與荒謬 |
| | | D23 | 人生與心情 |
| | | D24 | 消費與購物 |

政治（D06）與性別觀點（D02）不配圖。

## 場景表

| 編號 | 中文描述（給寫貼文的模型） | 標籤 | 領域 | 時段 | 季節 | 場景（貼給 ChatGPT） |
| --- | --- | --- | --- | --- | --- | --- |
| stock_001 | 辦公桌上的排骨便當，滷蛋切成一半 | food | D12 | 全時段 | 全年 | A Taiwanese pork chop bento in a paper box on an office desk, a braised egg cut in half, chopsticks still in their paper sleeve. |
| stock_002 | 吃到一半的牛肉麵，旁邊有揉過的衛生紙 | food | D12 | 全時段 | 全年 | A half-eaten bowl of beef noodle soup on a stainless steel table at a local noodle shop, a crumpled tissue and a small dish of pickled greens. |
| stock_003 | 早餐店鐵盤上的蘿蔔糕和一大杯冰奶茶 | food | D12 | 白天 | 全年 | Pan-fried turnip cake on a metal breakfast-shop plate with a large plain cup of iced milk tea and a sauce bottle nearby, shot quickly from above. |
| stock_004 | 鹽酥雞紙袋放在機車腳踏板上 | food、night | D12、D22 | 晚上 | 全年 | An open paper bag of Taiwanese popcorn chicken with skewers resting on the footboard of a parked scooter at night, harsh street light. |
| stock_005 | 熱炒店滿桌的菜和沒有字的啤酒罐 | food、night | D12、D03 | 晚上 | 全年 | A crowded stir-fry restaurant table with several dishes, plain unlabeled beer cans and glasses, red plastic stools, after-work dinner mess. |
| stock_006 | 租屋處小摺疊桌上的微波便當 | food | D12、D14 | 全時段 | 全年 | A microwaved convenience-store meal on a small folding table in a tiny rented room, packaging without text, a bed edge visible. |
| stock_007 | 深夜的泡麵，蓋子上壓著手機 | food、night | D12、D20、D23 | 深夜 | 全年 | A cup of instant noodles with the lid held down by a smartphone, on a desk late at night under a small lamp. |
| stock_008 | 自助餐夾太多菜，便當盒蓋不起來 | food | D12、D22 | 全時段 | 全年 | An overfilled Taiwanese buffet takeaway box with too many side dishes piled over the rice, the lid unable to close. |
| stock_009 | 拉花失敗的熱拿鐵，愛心歪成一團 | coffee、cafe | D12、D22 | 全時段 | 全年 | A hot latte with failed latte art, the heart shape smeared into a blob, on a saucer at a cafe table, casual angle. |
| stock_010 | 騎樓下機車坐墊上的一杯外帶咖啡 | coffee、commute、city | D13、D12 | 全時段 | 全年 | A plain paper cup of takeaway coffee resting on the seat of a parked scooter under a Taiwanese arcade, no logo on the cup. |
| stock_011 | 早午餐的鬆餅，糖漿滴到盤子外 | food、cafe | D12、D01 | 白天 | 全年 | A brunch plate of pancakes with syrup dripping off the edge and a fork on the table by a bright window. |
| stock_012 | 下雨天咖啡廳窗邊的熱美式，玻璃上都是水滴 | coffee、cafe、rain | D21、D12 | 全時段 | 全年 | A cup of hot black coffee on a cafe window counter, raindrops all over the glass and the wet street outside blurred. |
| stock_013 | 外送的珍奶灑了一半在袋子裡 | dessert | D12、D22 | 全時段 | 全年 | A delivery paper bag soaked by a spilled bubble tea leaking inside, placed on a shoe cabinet by an apartment door, no logos. |
| stock_014 | 公寓門口烤肉架上的香腸和玉米 | food、outdoor | D12、D21 | 晚上 | 中秋 | Sausages and corn on a small charcoal barbecue grill on the sidewalk in front of an apartment building, smoke rising, Mid-Autumn night. |
| stock_015 | 年夜飯桌上的一整條魚和一鍋湯 | food | D12、D15 | 晚上 | 農曆年 | A Lunar New Year dinner table with a whole steamed fish, a big pot of soup and several dishes on a red tablecloth. |
| stock_016 | 盤子上剛剝開的粽子 | food | D12、D15 | 全時段 | 端午 | A freshly unwrapped Taiwanese rice dumpling on a plate with its bamboo leaves opened and a small dish of sauce beside it. |
| stock_017 | 辦公桌上排成一排的空手搖杯 | dessert、desk | D03、D12 | 全時段 | 全年 | Four empty bubble tea cups lined up on an office desk at the end of the day, plain cups without logos. |
| stock_018 | 一碗芒果冰，煉乳流下來 | dessert | D12、D21 | 白天 | 夏 | A heaped bowl of mango shaved ice with condensed milk running down the side, on a table at a shaved-ice shop. |
| stock_019 | 咖啡廳角落闔上的筆電和一杯美式 | coffee、cafe、desk、work | D03、D04 | 全時段 | 全年 | A closed laptop and a cup of black coffee on a small table in the corner of a cafe, a power outlet and charger cable nearby. |
| stock_020 | 剛吹熄的生日蠟燭還在冒煙 | dessert、night | D23、D01 | 晚上 | 全年 | A small birthday cake with candles just blown out and thin smoke rising, on a home table in dim light. |
| stock_021 | 冰拿鐵和一塊巴斯克蛋糕 | coffee、cafe、dessert | D12 | 全時段 | 全年 | An iced latte and a slice of burnt Basque cheesecake on a wooden table in an indie cafe. |
| stock_022 | 塞得滿滿的一袋紅豆餅 | dessert、city | D12 | 全時段 | 冬 | A plain paper bag stuffed with freshly made red bean wheel cakes on a street stall counter, steam visible in cold air. |
| stock_023 | 烤焦的兩片吐司 | cooking | D22、D23 | 白天 | 全年 | Two slices of badly burnt toast on a plate next to a toaster on a small kitchen counter. |
| stock_024 | 瓦斯爐上鍋裡的番茄炒蛋 | cooking、food | D12、D14 | 全時段 | 全年 | Tomato and scrambled eggs in a wok on a gas stove in a small old apartment kitchen, tiled wall behind. |
| stock_025 | 流理台上冒著蒸氣的電鍋 | cooking、calm | D14、D15 | 全時段 | 全年 | A classic rice cooker steaming on a kitchen counter, no brand marks. |
| stock_026 | 烤箱裡塌掉的戚風蛋糕 | cooking、dessert | D22 | 全時段 | 全年 | A collapsed chiffon cake in a baking tin inside a small countertop oven, an obviously failed bake. |
| stock_027 | 健身餐盒：雞胸、地瓜和青菜 | food、fitness | D18 | 全時段 | 全年 | A meal-prep box with sliced chicken breast, sweet potato and greens on a kitchen counter. |
| stock_028 | 亂糟糟的辦公桌上一杯咖啡 | coffee、desk、work | D03 | 全時段 | 全年 | A mug of coffee on a cluttered office desk beside stacks of plain documents and a closed laptop. |
| stock_029 | 空著的會議室，白板什麼都沒寫 | work | D03、D04 | 白天 | 全年 | An empty meeting room with a long table, chairs pushed in and a blank whiteboard. |
| stock_030 | 下班後的辦公室只剩一盞桌燈亮著 | work、night | D03、D04 | 晚上 | 全年 | A dark open-plan office after hours with only one desk lamp still on and empty chairs. |
| stock_031 | 離職打包的紙箱：馬克杯、盆栽和桌燈 | work | D04、D23 | 全時段 | 全年 | A cardboard box on a desk holding a mug, a small potted plant and a desk lamp, as if packing up to leave a job. |
| stock_032 | 闔上的筆電、耳機和一杯水 | desk、work | D03、D11 | 全時段 | 全年 | A closed laptop with headphones and a glass of water on a home desk, plants nearby. |
| stock_033 | 圖書館長桌上的筆記和螢光筆 | desk、book | D19 | 全時段 | 全年 | An open notebook with blurred handwriting and highlighters on a long library table. |
| stock_034 | 教室最後一排的空課桌椅 | desk | D19 | 白天 | 全年 | Empty desks and chairs in the back row of a university classroom with a blank blackboard. |
| stock_035 | 宿舍書桌上的檯燈和一疊講義 | desk、book、night | D19 | 晚上 | 全年 | A dorm desk at night with a lamp, a stack of handouts with unreadable text and an unlabeled energy drink can. |
| stock_036 | 茶水間的咖啡機和一排馬克杯 | coffee、work | D03 | 全時段 | 全年 | An office pantry with a coffee machine and a row of mismatched mugs on the counter, no logos. |
| stock_037 | 小豬撲滿和一小堆銅板 | — | D05 | 全時段 | 全年 | A ceramic piggy bank next to a small pile of coins on a desk. |
| stock_038 | 計算機和一疊看不清楚的發票 | desk、work | D05、D24 | 全時段 | 全年 | A calculator beside a pile of crumpled receipts with unreadable print on a desk. |
| stock_039 | 玄關疊了好幾個網購紙箱 | calm | D24、D14 | 全時段 | 全年 | Several plain cardboard delivery boxes stacked by an apartment door with packing tape, no labels or logos. |
| stock_040 | 拆開的包裹和滿地氣泡紙 | calm | D24、D11 | 全時段 | 全年 | An opened package on the floor with bubble wrap spilling out and a new gadget box without branding. |
| stock_041 | 桌上幾個沒有字的紅包袋 | — | D05、D15 | 全時段 | 農曆年 | A few blank red envelopes fanned out on a wooden table, no characters printed on them. |
| stock_042 | 夾娃娃機裡的一堆布偶 | city、night | D22、D24、D10 | 全時段 | 全年 | A claw machine full of plush toys in a bright claw-machine shop, glass reflections, no signs or text. |
| stock_043 | 沙發上的遊戲手把和一包洋芋片 | calm | D10 | 晚上 | 全年 | A game controller and an open bag of chips on a sofa cushion, lit by a TV glowing just out of frame. |
| stock_044 | 電競桌上發光的鍵盤，螢幕關著 | desk、night | D10、D11、D20 | 晚上 | 全年 | A gaming desk with a backlit RGB keyboard and mouse at night, the monitor turned off. |
| stock_045 | 剛拆開的新手機和白色盒子 | desk | D11 | 全時段 | 全年 | An unboxed new phone lying beside its plain white box and cables on a desk, no logos. |
| stock_046 | 平板架在棉被上追劇 | calm、night | D09、D08 | 晚上 | 全年 | A tablet propped on a blanket in bed, its screen glowing but the content too blurred to see. |
| stock_047 | 電影院空位子上的一桶爆米花 | night | D09、D01 | 全時段 | 全年 | A bucket of popcorn on an empty cinema seat in a dim theater, screen glow blurred. |
| stock_048 | 演唱會手燈放在托特包上 | music | D08 | 全時段 | 全年 | A glowing concert light stick resting on a tote bag on a chair, no text or logos. |
| stock_049 | 棒球場外野的空看台 | outdoor | D07 | 白天 | 全年 | Empty outfield seats at a baseball stadium with the green field beyond, no signs or team logos. |
| stock_050 | 籃球場邊的籃球和水壺 | fitness、outdoor | D07、D18 | 白天 | 全年 | A basketball and a water bottle at the edge of an outdoor neighborhood court. |
| stock_051 | 茶几上拼到一半的拼圖 | calm、art | D22、D23 | 全時段 | 全年 | A half-finished jigsaw puzzle on a coffee table with loose pieces scattered around. |
| stock_052 | 木桌上的底片相機和幾卷底片 | art | D11 | 全時段 | 全年 | A film camera and a few rolls of film on a wooden table, no brand markings. |
| stock_053 | 靠在床邊的木吉他 | music、calm | D23 | 全時段 | 全年 | An acoustic guitar leaning against the side of a bed. |
| stock_054 | 空蕩蕩的捷運月台候車線 | commute | D13 | 全時段 | 全年 | An empty metro platform with waiting lines on the floor and platform doors, no signs or station names visible. |
| stock_055 | 捷運站出口外停滿的機車 | commute、city | D13 | 白天 | 全年 | Rows of parked scooters packed along a sidewalk outside a metro exit, helmets on the seats, no people. |
| stock_056 | 公車窗外流過的街景 | commute、city | D13 | 白天 | 全年 | The view through a bus window of a Taiwanese street with motion blur, a seat handle in the foreground. |
| stock_057 | 捷運高架段窗外的天空和遠處的山 | commute、sky | D13 | 白天 | 全年 | The view from an elevated metro train window of a wide sky, rooftops and distant green hills, slight reflection on the glass. |
| stock_058 | 掛在機車後照鏡上的安全帽 | commute、city | D13、D22 | 全時段 | 全年 | A helmet hanging on a scooter mirror under a Taiwanese arcade, tiled floor. |
| stock_059 | 河濱自行車道旁停著一台腳踏車 | commute、walk、outdoor | D13、D18 | 白天 | 全年 | A bicycle parked beside a riverside bike path with a bridge in the distance, no logos. |
| stock_060 | 巷子裡的鐵窗花和盆栽 | city、walk | D14 | 白天 | 全年 | Decorative iron window grilles with potted plants in a quiet residential alley. |
| stock_061 | 傳統市場的蔬果攤 | city、food | D12、D15 | 白天 | 全年 | A traditional market vegetable stall with piles of greens and fruit in crates, no people, signs blurred. |
| stock_062 | 颱風天被吹翻丟在路邊的傘 | rain | D21、D22 | 全時段 | 夏 | A broken umbrella turned inside out lying on a wet sidewalk on a typhoon day, rain streaks. |
| stock_063 | 颱風天窗戶上貼著膠帶 | rain、calm | D21、D14 | 全時段 | 夏 | Masking tape crossed on an apartment window with heavy rain and swaying trees outside on a typhoon day. |
| stock_064 | 雨後馬路上的燈光倒影 | night、city、rain | D21 | 晚上 | 全年 | Wet asphalt after rain reflecting traffic lights and shop lights, all lettering blurred. |
| stock_065 | 夏天藍天裡一朵超大的雲 | sky | D21、D23 | 白天 | 夏 | A huge cumulus cloud in a bright blue summer sky over low rooftops. |
| stock_066 | 傍晚的晚霞和電線桿 | sky | D21、D23 | 傍晚 | 全年 | A dusk sky with soft pink clouds above utility poles and tangled wires in a residential lane. |
| stock_067 | 山上起霧的櫻花樹 | nature、outdoor | D21、D17 | 白天 | 春 | Pink cherry blossom trees on a misty mountain slope in Taiwan, early spring, no people. |
| stock_068 | 步道上滿地的油桐花 | nature、walk | D21、D17 | 白天 | 春 | White tung blossoms scattered all over a mountain trail path in late spring. |
| stock_069 | 風中搖晃的芒草山坡 | nature、outdoor | D21、D17 | 白天 | 秋 | Silver grass swaying on a hillside under a cloudy autumn sky. |
| stock_070 | 街角小樹上的聖誕燈 | night、city | D21 | 晚上 | 聖誕 | Warm string lights wrapped around a small tree on a street corner at night in December, no text. |
| stock_071 | 剛搬家的空房間和一堆紙箱 | calm | D14 | 全時段 | 全年 | An empty small apartment room with stacked moving boxes and a bare mattress on the floor. |
| stock_072 | 陽台晾著的衣服 | calm | D14 | 白天 | 全年 | Laundry hanging on a balcony drying rack with soft daylight and potted plants. |
| stock_073 | 雨天騎樓地上的積水倒映著燈光 | rain、walk、city | D21、D13 | 全時段 | 全年 | Puddles on the tiled floor of a Taiwanese arcade on a rainy day, reflecting shop lights with all lettering blurred. |
| stock_074 | 阿嬤家客廳的藤椅和電風扇 | calm | D15 | 全時段 | 全年 | A grandparent's living room with a rattan chair, an old electric fan and a plain wall. |
| stock_075 | 餐桌上留著一盤切好的水果 | calm、food | D15、D23 | 全時段 | 全年 | A plate of neatly cut fruit left on a dining table with a small fork, as if a parent left it. |
| stock_076 | 沙發上的抱枕和薄毯 | calm | D14、D23、D09 | 全時段 | 全年 | A sofa with a cushion and a crumpled throw blanket, soft indoor light. |
| stock_077 | 貓躺在筆電鍵盤上 | pet、desk | D16、D22 | 全時段 | 全年 | A cat lying across a laptop keyboard on a desk, looking completely unbothered. |
| stock_078 | 趴在玄關等出門的狗 | pet | D16 | 全時段 | 全年 | A dog lying by the apartment door next to its leash, waiting for a walk. |
| stock_079 | 在機車坐墊上睡覺的橘貓 | pet、city | D16、D22 | 全時段 | 全年 | An orange street cat asleep on a scooter seat under an arcade. |
| stock_080 | 公園樹幹上的松鼠 | pet、outdoor、nature | D16、D22 | 白天 | 全年 | A squirrel clinging to a tree trunk in a Taiwanese city park. |
| stock_081 | 趴在廟口石階上睡覺的黑狗 | pet、city | D16 | 白天 | 全年 | A black stray dog napping on the stone steps of a temple courtyard, no deity statues. |
| stock_082 | 機艙窗外的雲和機翼 | travel、sky | D17 | 白天 | 全年 | The view from an airplane window of a wing above white clouds. |
| stock_083 | 飯店床上攤開的行李箱 | travel | D17 | 全時段 | 全年 | An open suitcase on a hotel bed with clothes half packed. |
| stock_084 | 東北角的岩岸和浪花 | sea、outdoor | D17、D21 | 白天 | 全年 | Rocky coastline with waves breaking on dark rocks under an overcast sky. |
| stock_085 | 海邊防波堤和消波塊 | sea、outdoor | D17 | 白天 | 全年 | A seawall with concrete tetrapods and the ocean beyond on a cloudy day. |
| stock_086 | 露營帳篷前的小桌和咖啡壺 | outdoor、coffee、nature | D17 | 白天 | 全年 | A camping table with a small coffee kettle in front of a tent at a mountain campsite, light mist. |
| stock_087 | 門口地墊上的跑鞋和運動手錶 | fitness | D18、D07 | 全時段 | 全年 | A pair of running shoes and a sports watch on a doorstep mat. |
| stock_088 | 診所候診區的空椅子 | calm | D18 | 白天 | 全年 | Rows of empty chairs in a clinic waiting area, signs blurred and unreadable. |
| stock_089 | 地墊上的啞鈴和毛巾 | fitness | D18 | 全時段 | 全年 | A pair of dumbbells and a towel on a rubber mat in a small gym. |
| stock_090 | 一隻拖鞋孤零零留在巷子中間 | city | D22 | 全時段 | 全年 | A single slipper lying alone in the middle of a quiet alley. |
| stock_091 | 被丟在人行道上的沙發 | city | D22、D14 | 全時段 | 全年 | An abandoned sofa sitting on a sidewalk beside a lamp post. |
| stock_092 | 便利商店門口排成一排的雨傘 | rain、city | D22、D21 | 全時段 | 全年 | A long row of umbrellas leaning against a convenience store entrance on a rainy day, signage blurred. |
| stock_093 | 電線上停了一整排鴿子 | sky、city | D22 | 白天 | 全年 | A long row of pigeons sitting on a power line above a residential street. |
| stock_094 | 塞滿東西的機車置物箱 | commute | D22、D13 | 全時段 | 全年 | An open scooter seat storage compartment stuffed with a raincoat, a helmet and snacks. |
| stock_095 | 吧台上螢幕朝下的手機和半杯調酒 | night、calm | D20、D23、D01 | 晚上 | 全年 | A smartphone lying face down on a bar counter next to a half-finished cocktail. |
| stock_096 | 咖啡廳小桌上面對面的兩杯咖啡 | coffee、cafe | D01 | 全時段 | 全年 | Two cups of coffee facing each other on a small cafe table, both chairs empty. |
| stock_097 | 放在副駕駛座上的一束花 | calm | D01 | 全時段 | 全年 | A bouquet of flowers lying on the passenger seat of a car, soft interior light. |
| stock_098 | 夜晚河濱步道的路燈 | night、walk | D01、D23 | 晚上 | 全年 | Streetlights along an empty riverside path at night with the city glow on the horizon. |
| stock_099 | 從頂樓看出去的城市夜景 | night、city、sky | D23、D01 | 晚上 | 全年 | A city night view from an apartment rooftop, scattered lit windows, no recognizable landmarks. |
| stock_100 | 床頭的一疊書和小夜燈 | book、calm、night | D23 | 晚上 | 全年 | A stack of books on a bedside table lit by a small night lamp. |

## 統計

（由驗證腳本從上表算出）

- 時段：全時段 55、白天 27、傍晚 1、晚上 16、深夜 1。
- 季節：全年 87、春 2、夏 4、秋 1、冬 1、農曆年 2、端午 1、中秋 1、聖誕 1。
- 標籤（她們的貼文用）：city 18、calm 17、food 16、night 16、desk 11、outdoor 10、coffee 9、commute 8、work 8、dessert 7、cafe 6、rain 6、sky 6、nature 5、pet 5、walk 5、cooking 4、fitness 4、book 3、art 2、music 2、sea 2、travel 2。
- 加上現有 20 張後：她們最常用到的標籤 coffee 10、cafe 9、sky 7、rain 7、walk 7、commute 9、desk 13、work 10、food 19、calm 24；每個標籤至少 3 張（最少的是 art、music、sea，都是少數角色才有的興趣主題）。
- 只給路人貼文用（沒有標籤）：stock_037、stock_041。
- 領域（路人貼文用）：D01 8、D03 8、D04 4、D05 3、D07 3、D08 2、D09 3、D10 3、D11 5、D12 22、D13 9、D14 10、D15 7、D16 5、D17 8、D18 6、D19 3、D20 3、D21 15、D22 18、D23 14、D24 4。最少的是 D08（2 張）；現有 20 張的領域在收圖時補上，例如表演舞台補進 D08。
- 跟現有 20 張（咖啡杯、咖啡廳角落、甜點、家常菜、宵夜、夜晚街道、夕陽、海景、山徑、健身房、瑜伽墊、貓、遛狗、書架、書桌、展覽牆、表演舞台、花束、雨窗、火車窗）錯開，沒有重複的畫面。
