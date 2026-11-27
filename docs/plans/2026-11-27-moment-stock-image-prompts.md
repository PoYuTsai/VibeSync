# 動態配圖圖庫：ChatGPT 生成指令（100 張）

- 日期：2026-11-27
- 用途：「她們的動態」貼文配圖的庫存圖庫（規劃見 `docs/plans/2026-11-27-practice-moments-stock-images-plan.md`）
- 狀態：指令已備好，等 Eric 生成上傳
- 規範沿用舊圖庫：`docs/plans/2026-08-24-practice-moments-scene-image-prompts.md`

## 怎麼用

1. 開一個新的 ChatGPT 對話，先貼下面「共用規則」整段。
2. 每次貼 5 列場景（從表格的「場景」欄複製，連編號一起），請它依序各畫一張。
3. 每張存成編號檔名：`stock_001.png`…`stock_100.png`（png、jpg、webp 都可以），從 ChatGPT 直接存原檔，不要截圖。
4. 每 20–25 張上傳一批給 Claude 審核。不合格的會列出編號和原因，請 ChatGPT 重畫那幾張。
5. 「中文描述」那欄不用貼給 ChatGPT。它之後會交給寫貼文的模型，讓貼文跟照片對得上；畫出來跟描述不一樣，就重畫或改描述。

## 共用規則（先貼這段）

````text
接下來我會給你一系列編號場景，請每個場景各畫一張照片。每一張都要遵守：

1. 3:2 橫式。主體放在畫面中央的 4:3 範圍內，最左和最右各留約 6% 不放重要東西（之後會裁成 4:3）。
2. 畫面裡不能有人：沒有臉、手、手指、身體部位，也沒有看得出是人的背影或剪影。
3. 不能有可讀的字：招牌、商標、品牌、包裝上的字、書名、站名、螢幕畫面、浮水印都不要。需要店家或街道氣氛時，招牌一律失焦到讀不出來。
4. 除非場景寫明是晚上或深夜，不要讓人看出是幾點：室內用中性的室內光，戶外用陰天或柔和的散射光，不要明顯的晨光或夕陽。
5. 台灣日常的感覺（老公寓、騎樓、巷弄、小吃店、捷運、河濱、亞熱帶植物），不是歐美或日本雜誌風。
6. 像一般人用手機隨手拍：構圖可以不完美、有生活痕跡；不要商業攝影、不要擺盤網美照、不要 HDR。
7. 主體約佔畫面 40–60%，背景乾淨，縮小也看得懂。避免大片純白和過曝，深色背景上也要好看。
8. 不要出現可辨識的真實地標，也不要重現既有的畫作或作品。

每張都套用這段風格：
Amateur smartphone photograph, taken casually with one hand. No people in frame. Everyday life in Taiwan, present day. Natural available light, soft and slightly warm color, gentle contrast with lifted shadows, mild lens softness and fine sensor grain. Slightly imperfect framing, lived-in and unstaged. Photorealistic.

每張都避開：
people, person, face, hands, fingers, body parts, silhouette, text, letters, words, chinese characters, signage, labels, book titles, logos, brand marks, watermark, UI, screen content, illustration, anime, painting, 3D render, CGI, AI-glossy look, HDR, oversaturated, heavy vignette, blown-out highlights, pure white background, studio product lighting, perfectly styled flat lay, stock photo look, collage, border, frame, tilt-shift

我每次給你 5 個場景，請依序各畫一張，並在每張下面標上場景編號。
````

## 時段代號

| 時段 | 會配到的貼文時段（程式裡的 dayPart） |
| --- | --- |
| 全時段 | morning、noon、afternoon、early_evening、evening、late_night |
| 白天 | morning、noon、afternoon |
| 傍晚 | afternoon、early_evening |
| 晚上 | early_evening、evening、late_night |
| 深夜 | evening、late_night |

## 場景表

| 編號 | 中文描述（給寫貼文的模型） | 標籤 | 時段 | 場景（貼給 ChatGPT） |
| --- | --- | --- | --- | --- |
| stock_001 | 窗邊吧台上的冰拿鐵，杯壁都是水珠 | coffee、cafe | 全時段 | An iced latte in a clear glass on a narrow window counter of a small cafe, condensation on the glass, the street outside softly out of focus. |
| stock_002 | 手沖濾杯架在玻璃壺上，咖啡粉剛膨脹 | coffee、cafe | 全時段 | A pour-over dripper sitting on a glass server on a wooden bar, freshly bloomed coffee grounds, a kettle resting beside it. |
| stock_003 | 一杯外帶咖啡放在騎樓下的機車坐墊上 | coffee、commute | 全時段 | A plain paper cup of takeaway coffee resting on the seat of a parked scooter under a Taiwanese arcade, no logo on the cup. |
| stock_004 | 老公寓陽台小桌上的濾掛咖啡和盆栽 | coffee、calm | 全時段 | A drip-bag coffee in a mug on a small table on an old apartment balcony, potted plants and iron window grilles around it. |
| stock_005 | 咖啡廳角落的舊沙發和一杯黑咖啡 | coffee、cafe、calm | 全時段 | A worn leather sofa in the corner of a quiet cafe with a cup of black coffee on a low wooden table. |
| stock_006 | 辦公桌上的咖啡和幾張空白便利貼 | coffee、desk、work | 全時段 | A mug of coffee on an office desk beside a few blank sticky notes and a closed notebook. |
| stock_007 | 吧台上的磨豆機和一袋沒有標籤的咖啡豆 | coffee、cafe | 全時段 | A small coffee grinder on a cafe counter next to a plain kraft bag of coffee beans with no label. |
| stock_008 | 拉花沒拉好的熱拿鐵，愛心歪一邊 | coffee、cafe | 全時段 | A hot latte with slightly lopsided heart latte art on a saucer, seen at a casual angle on a cafe table. |
| stock_009 | 巷弄咖啡店戶外座位的鐵桌和一杯冰咖啡 | coffee、cafe、city | 白天 | An iced coffee on a small metal table at an outdoor cafe seat in a quiet lane, bougainvillea on the wall behind. |
| stock_010 | 下雨天咖啡廳的窗，玻璃上都是水滴 | coffee、cafe、rain | 全時段 | Raindrops on a cafe window with a cup of coffee on the sill, the wet street outside blurred. |
| stock_011 | 早午餐店的咖啡配一個可頌 | coffee、cafe、food | 白天 | A croissant on a small plate next to a cup of coffee on a marble cafe table. |
| stock_012 | 暖黃燈下的一杯熱可可 | cafe、calm、night | 晚上 | A mug of hot chocolate under a warm pendant lamp in a cozy cafe at night, dark window behind. |
| stock_013 | 文青咖啡店木桌上的冷萃和一小塊蛋糕 | coffee、cafe、dessert | 全時段 | A glass of cold brew and a small slice of cake on a wooden table in an indie cafe, plants in the background. |
| stock_014 | 紙便當盒裡的排骨飯，筷子擺在旁邊 | food | 全時段 | A Taiwanese pork chop rice bento in a paper box with a braised egg and greens, wooden chopsticks beside it on a desk. |
| stock_015 | 自助餐的外帶盒：三樣菜一碗白飯 | food | 全時段 | A Taiwanese buffet takeaway box with three side dishes and white rice, the plastic lid set aside. |
| stock_016 | 一碗牛肉麵，熱氣往上飄 | food | 全時段 | A bowl of Taiwanese beef noodle soup with steam rising, a small dish of pickled greens beside it. |
| stock_017 | 早餐店的蛋餅和一杯奶茶 | food | 白天 | A Taiwanese egg crepe on a paper plate next to a plain cup of milk tea on a breakfast shop counter. |
| stock_018 | 小吃店的滷肉飯和一碗貢丸湯 | food | 全時段 | A small bowl of braised pork rice and a bowl of meatball soup on a stainless steel table at a local eatery. |
| stock_019 | 火鍋正在滾，旁邊一盤青菜 | food | 晚上 | A simmering hot pot on a portable stove with a plate of vegetables beside it, steam rising. |
| stock_020 | 夜市的鹽酥雞裝在沒有字的紙袋裡 | food、night | 晚上 | Taiwanese popcorn chicken in a plain paper bag with wooden skewers, night market lights blurred behind. |
| stock_021 | 便利商店窗邊的一杯關東煮 | food | 全時段 | A paper cup of oden with radish and fish cakes on a convenience store window counter, cup without logos. |
| stock_022 | 深夜的泡麵加一顆滷蛋 | food、night | 深夜 | A bowl of instant noodles with a braised egg on a desk under a small lamp late at night. |
| stock_023 | 熱炒店桌上的三杯雞和一盤空心菜 | food | 晚上 | A clay pot of three-cup chicken and a plate of stir-fried water spinach on a stir-fry restaurant table. |
| stock_024 | 一盤水餃配醬油碟 | food | 全時段 | A plate of boiled dumplings with a small dish of soy sauce and chili on a simple table. |
| stock_025 | 早午餐盤：吐司、荷包蛋和沙拉 | food、cafe | 白天 | A brunch plate with toast, a fried egg and a small salad on a cafe table near a window. |
| stock_026 | 健身餐盒：雞胸、糙米和花椰菜 | food、fitness | 全時段 | A meal-prep box with sliced chicken breast, brown rice and broccoli on a kitchen counter. |
| stock_027 | 外送餐點放在玄關的鞋櫃上 | food、calm | 全時段 | A plain delivery bag of takeout food placed on a shoe cabinet by an apartment door, no logos. |
| stock_028 | 書桌邊的一杯手搖飲，杯子沒有字 | dessert、desk | 全時段 | A cup of bubble milk tea with a wide straw on the corner of a desk, plain cup without logos. |
| stock_029 | 一碗豆花加花生和粉圓 | dessert、food | 全時段 | A bowl of tofu pudding with peanuts and tapioca pearls in syrup on a small eatery table. |
| stock_030 | 一盤芒果冰 | dessert | 白天 | A plate of mango shaved ice with condensed milk on a table at a shaved-ice shop. |
| stock_031 | 打開的蛋糕盒，小蛋糕少了一角 | dessert | 全時段 | An opened cake box on a home table with a small cake missing one corner, a fork beside it. |
| stock_032 | 辦公桌上的便利商店甜點和一杯咖啡 | dessert、coffee | 全時段 | A convenience store dessert cup and a coffee on an office desk, packaging without text. |
| stock_033 | 小攤上剛烤好的紅豆餅 | dessert、city | 全時段 | Freshly made red bean wheel cakes resting in a plain paper bag on a street stall counter. |
| stock_034 | 老公寓廚房瓦斯爐上的番茄蛋花湯 | cooking、food | 全時段 | A pot of tomato egg drop soup on a gas stove in a small old apartment kitchen, tiled wall behind. |
| stock_035 | 砧板上切到一半的青菜和菜刀 | cooking | 全時段 | Half-chopped bok choy and a kitchen knife on a wooden cutting board by the sink. |
| stock_036 | 小烤箱裡剛烤好的一盤餅乾 | cooking、dessert | 全時段 | A tray of freshly baked cookies inside a small countertop oven with the door open. |
| stock_037 | 流理台上冒著蒸氣的電鍋 | cooking、calm | 全時段 | A classic rice cooker steaming on a kitchen counter, no brand marks. |
| stock_038 | 闔上的筆電、耳機和一杯水 | desk、work | 全時段 | A closed laptop with headphones and a glass of water on a home desk, plants nearby. |
| stock_039 | 空著的會議室，白板什麼都沒寫 | work | 白天 | An empty meeting room with a long table, chairs pushed in and a blank whiteboard. |
| stock_040 | 堆了好幾疊資料夾的辦公桌 | work、desk | 全時段 | An office desk piled with plain folders and paper stacks, a mug among them, no readable text. |
| stock_041 | 手機螢幕朝下放在桌上 | desk | 全時段 | A smartphone lying face down on a wooden desk beside a pen and a small notebook. |
| stock_042 | 圖書館長桌上的筆記本和螢光筆 | desk、book | 全時段 | An open notebook with blurred handwriting and highlighters on a long library table. |
| stock_043 | 床上的平板和觸控筆 | desk、calm | 全時段 | A tablet with a stylus lying on a bed with rumpled sheets, screen dark. |
| stock_044 | 工作桌上的草稿、尺和鉛筆 | desk、art、work | 全時段 | Rough sketches on paper with a ruler and pencils on a studio desk, no readable writing. |
| stock_045 | 鍵盤旁邊放著一包打開的零食 | desk、work | 全時段 | A mechanical keyboard and mouse on a desk with an open snack bag beside it, bag without text. |
| stock_046 | 檯燈下攤開的講義 | desk、book、night | 晚上 | Open study handouts under a desk lamp at night, text too blurred to read, a pen on top. |
| stock_047 | 辦公室窗邊的小盆栽 | work、calm | 白天 | A small potted plant on an office windowsill with blinds and a hazy city view behind. |
| stock_048 | 共享工作空間的長桌和延長線 | work、desk | 全時段 | A long shared workspace table with power strips, a few closed laptops and empty chairs. |
| stock_049 | 咖啡桌上翻開的書 | book、calm | 全時段 | An open paperback face up on a coffee table, pages too soft to read, a mug beside it. |
| stock_050 | 二手書店的木書架一角 | book | 全時段 | A corner of a secondhand bookstore with worn wooden shelves, book spines blurred and unreadable. |
| stock_051 | 床頭的一疊書和小夜燈 | book、calm、night | 晚上 | A stack of books on a bedside table lit by a small night lamp. |
| stock_052 | 公園長椅上放著一本書 | book、outdoor | 白天 | A closed book resting on a wooden park bench under the shade of a banyan tree. |
| stock_053 | 空蕩蕩的捷運月台候車線 | commute | 全時段 | An empty metro platform with waiting lines on the floor and platform doors, no signs or station names visible. |
| stock_054 | 公車窗外流過的街景 | commute、city | 白天 | The view through a bus window of a Taiwanese street with motion blur, a seat handle in the foreground. |
| stock_055 | 人行道旁停滿的機車格 | commute、city | 白天 | A row of parked scooters in marked spaces along a sidewalk in a Taiwanese city. |
| stock_056 | 河濱自行車道旁停著一台腳踏車 | commute、walk、outdoor | 白天 | A bicycle parked beside a riverside bike path with a bridge in the distance, no logos. |
| stock_057 | 騎樓縫隙間露出的一條天空 | sky、city | 白天 | Looking up from a Taiwanese arcade, a strip of sky between old buildings with balconies and plants. |
| stock_058 | 高架橋上方的藍天和雲 | sky | 白天 | Soft clouds over an elevated highway seen from street level, plain blue sky. |
| stock_059 | 鄉下小火車站月台上的長椅 | commute、travel | 白天 | A bench on a small countryside train station platform with green hills behind, no signs. |
| stock_060 | 雨天公車站旁的雨傘和積水 | commute、rain | 全時段 | A folded umbrella leaning against a bus stop shelter, puddles on the pavement. |
| stock_061 | 傍晚的天空和電線桿 | sky | 傍晚 | A dusk sky with soft pink clouds above utility poles and tangled wires in a residential lane. |
| stock_062 | 頂樓水塔旁的晚霞 | sky、city | 傍晚 | Sunset colors over rooftops with water tanks and antennas on an apartment roof. |
| stock_063 | 老街紅磚牆和一叢九重葛 | city、walk | 白天 | An old red brick wall on a historic street with bougainvillea spilling over, no signs. |
| stock_064 | 巷子裡的鐵窗花和盆栽 | city、walk | 白天 | Decorative iron window grilles with potted plants in a quiet residential alley. |
| stock_065 | 河濱步道和遠處的橋 | walk、outdoor、sky | 白天 | A riverside walking path lined with grass and a bridge in the distance under an overcast sky. |
| stock_066 | 廟前的石階和石獅 | city、walk、art | 白天 | Stone steps and a stone lion in front of a Taiwanese temple courtyard, no deity statues, no text. |
| stock_067 | 傳統市場的蔬果攤 | city、food | 白天 | A traditional market vegetable stall with piles of greens and fruit in crates, no people, signs blurred. |
| stock_068 | 社區公園的溜滑梯和樹影 | walk、outdoor | 白天 | A small playground slide in a neighborhood park with dappled tree shadows, empty. |
| stock_069 | 轉角雜貨店的門口 | city、walk | 白天 | The front of a small corner grocery shop with crates and a parked bicycle, signage blurred. |
| stock_070 | 夜市的燈泡串和攤位 | night、city、food | 晚上 | Strings of bare bulbs over night market stalls, steam and colorful lights softly blurred. |
| stock_071 | 深夜便利商店透出來的燈光 | night、city | 深夜 | The bright glow of a convenience store at night seen from across a quiet street, signage blurred. |
| stock_072 | 雨後馬路上的燈光倒影 | night、city、rain | 晚上 | Wet asphalt after rain reflecting traffic lights and shop lights, all lettering blurred. |
| stock_073 | 夜晚河濱步道的路燈 | night、walk | 晚上 | Streetlights along an empty riverside path at night with the city glow on the horizon. |
| stock_074 | 從頂樓看出去的城市夜景 | night、city、sky | 晚上 | A city night view from an apartment rooftop, scattered lit windows, no recognizable landmarks. |
| stock_075 | 門口傘架上還在滴水的透明雨傘 | rain | 全時段 | A clear umbrella dripping water in an umbrella stand by an apartment door. |
| stock_076 | 騎樓地上的雨鞋和積水 | rain、city | 全時段 | Rain boots on the tiled floor of an arcade with puddles and splashes near the edge. |
| stock_077 | 窗外冷氣機上的雨滴 | rain、calm | 全時段 | Raindrops falling on an air conditioner unit outside a window with a gray sky. |
| stock_078 | 披在濕機車坐墊上的雨衣 | rain、commute | 全時段 | A folded raincoat draped over a wet scooter seat under a light drizzle. |
| stock_079 | 沙發上的抱枕和薄毯 | calm | 全時段 | A sofa with a cushion and a crumpled throw blanket, soft indoor light. |
| stock_080 | 床邊點著的一盞蠟燭 | calm、night | 晚上 | A lit candle in a plain glass jar on a bedside table at night, no label. |
| stock_081 | 洗手台上幾瓶沒有標籤的保養品 | calm | 全時段 | A few skincare bottles without labels arranged on a bathroom sink counter. |
| stock_082 | 陽台晾著的衣服 | calm | 白天 | Laundry hanging on a balcony drying rack with soft daylight and potted plants. |
| stock_083 | 窗台上一排多肉植物 | calm、nature | 全時段 | Small succulents in pots lined up on a windowsill. |
| stock_084 | 茶几上的熱茶和遙控器 | calm | 全時段 | A cup of hot tea and a TV remote on a living room coffee table. |
| stock_085 | 床上剛摺好的一疊衣服 | calm | 全時段 | A neat stack of freshly folded clothes on a bed. |
| stock_086 | 東北角的岩岸和浪花 | sea、outdoor | 白天 | Rocky coastline with waves breaking on dark rocks under an overcast sky, northeast Taiwan feel. |
| stock_087 | 海邊防波堤和消波塊 | sea、outdoor | 白天 | A seawall with concrete tetrapods and the ocean beyond on a cloudy day. |
| stock_088 | 亞熱帶石階步道和蕨類 | nature、outdoor | 白天 | Stone steps on a subtropical hiking trail with ferns and moss on both sides. |
| stock_089 | 山上起霧的茶園梯田 | nature、outdoor、travel | 白天 | Terraced tea fields on a misty mountainside. |
| stock_090 | 立在飯店房門口的行李箱 | travel | 全時段 | A suitcase standing by the door of a hotel room with a key card on the shelf. |
| stock_091 | 機場大片玻璃窗外的停機坪 | travel、sky | 白天 | Looking out a large airport terminal window at the apron and a hazy sky, no airline logos. |
| stock_092 | 貓窩在紙箱裡只露出耳朵和眼睛 | pet、calm | 全時段 | A cat hiding inside a cardboard box with only its ears and eyes peeking out. |
| stock_093 | 玄關掛著的狗繩和地上的水碗 | pet | 全時段 | A dog leash hanging on a hook above a water bowl by an apartment entrance. |
| stock_094 | 籃球場邊的籃球和水壺 | fitness、outdoor | 白天 | A basketball and a water bottle at the edge of an outdoor neighborhood court. |
| stock_095 | 地墊上的啞鈴和毛巾 | fitness | 全時段 | A pair of dumbbells and a towel on a rubber mat in a small gym. |
| stock_096 | 桌上的水彩盤和畫筆 | art、desk | 全時段 | A watercolor palette and brushes on a desk beside a jar of water and an abstract painting in progress. |
| stock_097 | 木架上晾乾的手作陶杯和工具 | art | 全時段 | Handmade ceramic cups drying on a wooden shelf with pottery tools beside them. |
| stock_098 | 手作市集攤位上的小物 | art、city | 白天 | A craft market table with handmade trinkets and small plants, no signs or text. |
| stock_099 | 靠在床邊的木吉他 | music、calm | 全時段 | An acoustic guitar leaning against the side of a bed. |
| stock_100 | 黑膠唱盤和耳機 | music、calm | 全時段 | A record player with a spinning vinyl and headphones on a shelf, no readable labels. |

## 統計

- 時段：全時段 56、白天 29、晚上 11、傍晚 2、深夜 2。白天和晚上的貼文，另外都有全時段的圖可配。
- 標籤（新 100 張）：calm 20、food 19、city 17、coffee 13、desk 12、cafe 11、night 11、outdoor 9、commute 8、work 8、dessert 8、walk 8、rain 7、sky 7、book 6、art 5、cooking 4、travel 4、fitness 3、nature 3、sea 2、pet 2、music 2。
- 加上現有 20 張後，每個標籤至少 3 張：最少的是 sea、music 各 3 張，pet 4 張，cooking、nature 各 5 張。
- 跟現有 20 張（咖啡杯、咖啡廳角落、甜點、家常菜、宵夜、夜晚街道、夕陽、海景、山徑、健身房、瑜伽墊、貓、遛狗、書架、書桌、展覽牆、表演舞台、花束、雨窗、火車窗）錯開，沒有重複的畫面。
