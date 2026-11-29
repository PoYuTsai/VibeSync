# 動態配圖圖庫：ChatGPT 生成指令（100 張）

- 日期：2026-11-27（第三版：全部改成正面指令，分成每組 6 張的獨立指令）
- 用途：「她們的動態」貼文配圖的庫存圖庫，她們的貼文和路人貼文共用（規劃見 `docs/plans/2026-11-27-practice-moments-stock-images-plan.md`）
- 狀態：收件完成。100 張都通過並轉檔（2026-11-29，第一輪 91 張、第 8 批重畫 9 張）；收件與審核紀錄見 `docs/licenses/practice_moment_stock_images.md`
- 要守的規則跟舊圖庫一樣（`docs/plans/2026-08-24-practice-moments-scene-image-prompts.md`），寫法改成正面指令

## 版本紀錄

**收件後的調整**

- stock_056（第 1 批）：畫出來是雨天，描述改成「下雨天公車窗外流過的街景」；標籤、時段不變。
- stock_006（第 3 批）：畫出來是微波義大利麵，描述改成「租屋處小摺疊桌上的微波義大利麵」。
- stock_008（第 3 批）：蓋子是打開的、菜裝得滿滿，描述改成「自助餐夾了滿滿一盒，炸雞排壓在飯上」；標籤、領域不變。
- 第 8 批重畫：四段重畫指令合併成兩段（6 張、3 張）交給 Bruce，場景文字不變；9 張重畫版全部通過。
- stock_019、stock_049、stock_035（第 6 批）：筆電上蓋有真實品牌的標誌、窗外黑板寫著看得懂的字；棒球場滿是真實球隊和廠商的標誌與廣告；講義寫滿讀不懂的假中文字、插座是大陸規格。場景改寫成上蓋全素面的筆電靠著素白牆面、近拍一排空座位讓球場和外野牆糊成色塊、講義翻到背面靠著素面木架；分組指令與場景表同步更新，重畫用的指令見「重畫指令」。
- stock_040（第 5 批）：氣泡紙大多還在箱子裡，描述改成「剛拆開的包裹，氣泡紙裡露出白色盒子」。
- stock_032、stock_092（第 5 批）：筆電上蓋有真實品牌的標誌、便利商店的玻璃貼紙和店內海報一看就像真實的連鎖店，場景改寫成上蓋全素面的筆電，以及近拍、店裡糊成白光的雨傘；分組指令與場景表同步更新，重畫用的指令見「重畫指令」。
- stock_086（第 4 批）：畫出來是起霧的山上、桌面濕濕的，描述改成「起霧的山上，露營帳篷前的小桌和咖啡壺」。
- stock_033、stock_043（第 4 批）：筆記本寫滿看不懂的假中文字、手把一看就是真實的遊戲機手把，場景改寫成從桌子對面低角度拍、讓頁面糊成色塊，以及素面黑色手把配空白圓鈕；分組指令與場景表同步更新，重畫用的指令見「重畫指令」。
- stock_038、stock_046（第 3 批）：發票正面印滿看得懂的字、平板螢幕亮著影片畫面，場景改寫成發票翻到背面、平板從背後拍，分組指令與場景表同步更新；重畫用的指令見「重畫指令」。

**第三版**

- **只寫要畫什麼**：原本「不能有人、不能有字」這類禁止句，全部改寫成明確的畫法：畫面裡只有物品和空間、物品表面素面純色、店面虛化成光斑、螢幕是暗的。提到不要的東西，ChatGPT 反而容易畫出來（粉紅大象效應）。原本要擋的東西，審核時照樣逐項檢查，見「審核對照」。
- **每組 6 張，每組都是完整指令**：ChatGPT 一次最多畫 6 張。100 張分成 17 組（16 組 6 張、最後一組 4 張），每組自帶規則，貼一組就畫一組。
- **每組混不同主題**：同一組的 6 張都是不同類型（例如吃的、上班、通勤、寵物、天氣、心情），而且每組剛好一張晚上的，ChatGPT 比較不會把整組畫成同一個調性；檔名沒改時，也看得出哪張是哪個編號。
- **每個場景寫明角度和光線**：俯拍、平視、斜角、近拍、隔著窗拍、邊走邊拍；日光燈、窗光、陰天、雨天、檯燈、路燈。變化寫進場景裡，不靠 ChatGPT 自己發揮。
- **容易出現字的東西直接寫成素面**：素面紙杯和包裝、空白鍵帽、淡灰線條的單據和講義、從正面拍的機車、布偶是原創的圓滾滾造型。
- 標籤、領域、時段、季節都沒變；中文描述只拿掉 3 處「沒有字的」「看不清楚的」這類只跟畫圖有關的字眼。

**第二版**

- 更像真實 Threads 的附圖、題材涵蓋路人貼文、方形出圖、新增「領域」和「季節」欄位。

## 怎麼用

1. 開一個新的 ChatGPT 對話。
2. 從第 1 組開始，一次貼一整組：灰色框裡的全部文字。每組都是完整的指令，規則已經寫在裡面。
3. ChatGPT 會照順序畫 6 張（最後一組 4 張）。存檔時照框上面那行改檔名，例如第 1 組的第 1 張存成 `stock_001.png`。
   - 不想改檔名也可以，整組直接傳給我。同一組的 6 張主題都不一樣，我看內容就對得回編號。
4. 下一組可以接著貼在同一個對話。畫風開始變得很像、或開始不照指令時，就開新對話再貼下一組。
5. 每 3–4 組（約 20 張）傳一批給我審核。不合格的，我會列出編號和原因，再給你一段重畫用的指令，直接貼就好。
6. 「場景表」裡的中文描述不用貼給 ChatGPT。它之後會交給寫貼文的模型，讓貼文跟照片對得上；畫出來跟描述不一樣，就重畫或改描述。

## 分組指令

### 第 1 組

這組的檔名依序是：`stock_001`、`stock_022`、`stock_053`、`stock_082`、`stock_089`、`stock_098`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A Taiwanese pork chop bento in a plain kraft paper box on an office desk, a braised egg cut in half, chopsticks in a plain paper sleeve. Shot from above at a slight tilt, flat office fluorescent light.
第 2 張：A plain paper bag stuffed with freshly made red bean wheel cakes on a street stall counter, steam rising in the cold air, the stall behind softly out of focus. Close-up, overcast winter light.
第 3 張：A plain wooden acoustic guitar leaning against the side of a bed. Shot at eye level, even indoor light.
第 4 張：The view from an airplane window of a plain white wing above white clouds. Shot through the window, bright daylight.
第 5 張：A pair of plain black dumbbells and a towel on a rubber mat in a small gym. Shot from a low angle, flat gym light.
第 6 張：Streetlights along an empty riverside path at night, the city glow on the horizon. Wide shot at eye level, night light.
````

### 第 2 組

這組的檔名依序是：`stock_002`、`stock_027`、`stock_044`、`stock_056`、`stock_084`、`stock_093`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A half-eaten bowl of beef noodle soup on a stainless steel table at a local noodle shop, a crumpled tissue and a small dish of pickled greens beside it. Shot at a 45-degree angle, even fluorescent shop light.
第 2 張：A meal-prep box with sliced chicken breast, sweet potato and greens on a kitchen counter. Shot from directly above, even indoor light.
第 3 張：A gaming desk at night with a backlit RGB keyboard with blank keycaps and a mouse, the monitor dark. Shot at a 45-degree angle, the keyboard's colored glow the main light.
第 4 張：The view through a bus window of a Taiwanese street streaked with motion blur, a seat handle in the foreground. Shot through the window, overcast daylight.
第 5 張：A rocky coastline with waves breaking on dark rocks under an overcast sky. Wide shot, cool overcast light.
第 6 張：A long row of pigeons sitting on a power line above a residential street. Shot looking up, flat overcast sky.
````

### 第 3 組

這組的檔名依序是：`stock_003`、`stock_028`、`stock_054`、`stock_063`、`stock_071`、`stock_099`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：Pan-fried turnip cake on a metal breakfast-shop plate, a large plain cup of iced milk tea and a plain squeeze bottle of sauce nearby. Shot quickly from directly above, bright daylight from the open shopfront.
第 2 張：A mug of coffee on a cluttered office desk beside stacks of plain documents and a closed laptop. Shot at a 45-degree angle, flat office fluorescent light.
第 3 張：An empty metro platform with yellow waiting lines on the floor and glass platform doors, the far end softly out of focus. Shot at eye level along the platform, even station light.
第 4 張：Masking tape crossed in an X on an apartment window, heavy rain and swaying trees outside on a typhoon day. Shot from inside toward the window, gray stormy light.
第 5 張：An empty small apartment room with stacked plain moving boxes and a bare mattress on the floor. Wide shot from the doorway, a single bare ceiling bulb.
第 6 張：A city night view from an apartment rooftop: an ordinary skyline of apartment blocks with scattered lit windows. Wide shot at night.
````

### 第 4 組

這組的檔名依序是：`stock_004`、`stock_039`、`stock_047`、`stock_068`、`stock_072`、`stock_078`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：An open paper bag of Taiwanese popcorn chicken with bamboo skewers, resting on the footboard of a parked scooter at night. Shot from above, harsh orange street light.
第 2 張：Several plain brown cardboard boxes sealed with clear packing tape, stacked by an apartment door. Shot at a 45-degree angle, flat hallway light.
第 3 張：A plain red-and-white striped bucket of popcorn on an empty cinema seat in a dim theater, the big screen a soft blurred glow far ahead. Shot at eye level from the next seat.
第 4 張：White tung blossoms scattered all over a mountain trail in late spring. Shot looking down at the path, soft light through the trees.
第 5 張：Solid-color laundry hanging on a balcony drying rack, potted plants nearby. Shot at eye level, soft daylight.
第 6 張：A dog lying by the apartment door next to its leash, waiting for a walk. Shot from a low angle at the dog's eye level, flat hallway light.
````

### 第 5 組

這組的檔名依序是：`stock_005`、`stock_026`、`stock_051`、`stock_055`、`stock_065`、`stock_083`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A stir-fry restaurant table crowded with dishes, plain green beer cans and glasses, red plastic stools around it, an after-work dinner mess. Shot at a 45-degree angle, bright white restaurant light at night.
第 2 張：A collapsed chiffon cake in a baking tin inside a small countertop oven, an obviously failed bake. Close-up through the open oven door, warm oven light.
第 3 張：A half-finished jigsaw puzzle of a blue sky and sea on a coffee table, loose pieces scattered around. Shot from directly above, even indoor light.
第 4 張：Rows of parked scooters seen from the front, packed along a sidewalk outside a metro exit, helmets resting on the seats, the exit behind softly out of focus. Wide snapshot at eye level, overcast daylight.
第 5 張：A huge cumulus cloud in a bright blue summer sky over low rooftops. Shot looking up, bright summer sunlight.
第 6 張：An open suitcase on a hotel bed with clothes half packed. Shot from above at a slight tilt, even hotel room light.
````

### 第 6 組

這組的檔名依序是：`stock_006`、`stock_020`、`stock_031`、`stock_042`、`stock_062`、`stock_076`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A microwaved convenience-store meal in a plain clear plastic container on a small folding table in a tiny rented room, the edge of a bed in the frame. Shot from above at a slight tilt, flat ceiling light.
第 2 張：A small plain cream cake topped with fruit, candles just blown out and thin smoke rising, on a home table. Close-up in dim warm light at night.
第 3 張：A plain cardboard box on a desk holding a mug, a small potted plant and a desk lamp, packed up as if on the last day at a job. Shot at eye level, flat office light.
第 4 張：A claw machine full of plush toys in simple original round animal shapes and solid pastel colors, reflections on the glass, the shop's bright lights glowing. Shot through the glass at eye level.
第 5 張：A broken umbrella turned inside out lying on a wet sidewalk on a typhoon day, rain streaks in the air. A quick snapshot while walking, slight motion blur, gray stormy light.
第 6 張：A sofa with a cushion and a crumpled throw blanket. Shot at eye level, soft indoor light.
````

### 第 7 組

這組的檔名依序是：`stock_007`、`stock_018`、`stock_036`、`stock_038`、`stock_060`、`stock_081`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A plain white cup of instant noodles with a smartphone lying face down on the lid to hold it shut, on a desk late at night. Close-up, lit only by a small warm desk lamp in a dark room.
第 2 張：A heaped bowl of mango shaved ice with condensed milk running down the side, on a table at a shaved-ice shop, the shop interior softly out of focus. Shot at a 45-degree angle, bright summer daylight from the open shopfront.
第 3 張：An office pantry counter with a plain stainless coffee machine and a row of mismatched solid-color mugs. Shot at eye level, flat fluorescent light.
第 4 張：A small pile of crumpled thermal-paper receipts lying face down on an office desk, so only their blank white backs show, a calculator softly out of focus at the edge of the frame. Shot from above at a slight tilt, even indoor light.
第 5 張：Decorative iron window grilles with potted plants in a quiet residential alley. Shot from a low angle looking up, soft daylight.
第 6 張：A black stray dog napping on the stone steps of a temple courtyard beside a plain red wooden pillar. Shot at a 45-degree angle, soft daylight.
````

### 第 8 組

這組的檔名依序是：`stock_008`、`stock_034`、`stock_041`、`stock_046`、`stock_061`、`stock_091`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：An overfilled Taiwanese buffet takeaway box in plain kraft paper, side dishes piled so high over the rice that the lid stays propped open. Shot from directly above, flat fluorescent light.
第 2 張：Empty desks and chairs in the back row of a university classroom, a clean blank blackboard far ahead. Shot at eye level from the back row, daylight from the side windows.
第 3 張：A few plain red envelopes with a simple gold foil pattern, fanned out on a wooden table. Close-up from above, warm even indoor light.
第 4 張：A tablet propped up on a rumpled blanket in bed, seen from behind at a low angle, so only the back of its plain dark case shows while the screen's cool glow spills onto the blanket and the wall in a dark room.
第 5 張：A traditional market vegetable stall early in the morning, piles of greens and fruit in crates, the alley behind softly out of focus. Shot at a 45-degree angle, a bare bulb hanging over the stall.
第 6 張：An old sofa left on a sidewalk beside a lamp post. A quick snapshot while walking, overcast light.
````

### 第 9 組

這組的檔名依序是：`stock_010`、`stock_023`、`stock_052`、`stock_058`、`stock_070`、`stock_086`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A plain white paper cup of takeaway coffee resting on the seat of a parked scooter under a Taiwanese arcade, tiled floor around it. Shot at seat level, soft shade under the arcade.
第 2 張：Two slices of badly burnt toast on a plate next to a plain white toaster on a small kitchen counter. Shot at a 45-degree angle, soft window light.
第 3 張：A plain black film camera and a few plain film canisters on a wooden table. Close-up at a 45-degree angle, soft even light.
第 4 張：A plain solid-color helmet hanging on the mirror of a scooter parked under a Taiwanese arcade, tiled floor. Shot at eye level, soft shade under the arcade.
第 5 張：Warm string lights wrapped around a small tree on a street corner at night in December. Close-up with soft bokeh, night street light.
第 6 張：A camping table with a small coffee kettle in front of a solid-color tent at a mountain campsite, light mist. Shot at eye level, soft misty light.
````

### 第 10 組

這組的檔名依序是：`stock_011`、`stock_021`、`stock_043`、`stock_059`、`stock_066`、`stock_079`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A brunch plate of pancakes with syrup dripping off the edge, a fork resting on the table. Shot at a 45-degree angle, bright soft window light.
第 2 張：An iced latte in a clear glass and a slice of burnt Basque cheesecake on a wooden table in an indie cafe. Shot from directly above, soft even light.
第 3 張：A plain matte black game controller with blank round buttons and a simple rounded shape, next to an open plain silver bag of chips on a sofa cushion, lit by the bluish glow of a TV just out of frame. Shot from slightly above in a dark room.
第 4 張：A plain bicycle parked beside a riverside bike path with a bridge in the distance. Wide shot, bright overcast daylight.
第 5 張：A dusk sky with soft pink clouds above utility poles and tangled wires in a residential lane. Shot looking up, dusk light.
第 6 張：An orange street cat asleep on a scooter seat under an arcade. Close-up, soft shade under the arcade.
````

### 第 11 組

這組的檔名依序是：`stock_012`、`stock_014`、`stock_033`、`stock_057`、`stock_085`、`stock_097`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A plain white cup of hot black coffee on a cafe window counter, raindrops all over the glass, the wet street outside a soft blur. Shot at eye level toward the window, gray rainy light.
第 2 張：Sausages and corn on a small charcoal barbecue grill on the sidewalk in front of an apartment building on Mid-Autumn night, smoke rising. Shot at a 45-degree angle, glowing charcoal and warm street light.
第 3 張：An open notebook with pastel highlighter stripes over faint ruled lines on a long library table, highlighters scattered in front of it. Shot at a low angle from across the table with a shallow depth of field, so the pages melt into soft pastel stripes while the highlighters in front stay sharp, soft even library light.
第 4 張：The view from an elevated metro train window of a wide sky, rooftops and distant green hills, a slight reflection on the glass. Shot through the window, soft daylight.
第 5 張：A seawall with concrete tetrapods and the ocean beyond on a cloudy day. Wide shot at eye level, cloudy light.
第 6 張：A bouquet of flowers lying on the passenger seat of a car. Shot from above at a slight tilt, soft even light inside the car.
````

### 第 12 組

這組的檔名依序是：`stock_013`、`stock_030`、`stock_040`、`stock_075`、`stock_087`、`stock_092`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A plain brown paper delivery bag soaked through by a spilled bubble tea, sitting on a shoe cabinet by an apartment door, a small puddle of milk tea underneath. Shot from slightly above, flat hallway light.
第 2 張：A dark open-plan office after hours, dark monitors and empty chairs, one desk lamp still on. Wide shot at eye level, the single lamp the only light.
第 3 張：An opened package on the floor with bubble wrap spilling out and a plain white gadget box. Shot from directly above, even indoor light.
第 4 張：A plate of neatly cut fruit under plastic wrap on a dining table, a small fork beside it. Shot at a 45-degree angle, soft indoor light.
第 5 張：A pair of plain solid-color running shoes and a sports watch with a dark face on a doorstep mat. Shot from directly above, even light.
第 6 張：A long row of umbrellas leaning against the plain clear glass front of a convenience store on a rainy day. Shot close at umbrella height with a shallow depth of field, so the store behind the glass melts into soft white light and blurred color, gray rainy light.
````

### 第 13 組

這組的檔名依序是：`stock_016`、`stock_025`、`stock_032`、`stock_045`、`stock_064`、`stock_094`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A freshly peeled Taiwanese rice dumpling on a plate, its bamboo leaves opened, a small dish of sauce beside it. Close-up, even indoor light.
第 2 張：A plain white classic rice cooker steaming on a kitchen counter, the steam clearly visible. Shot at eye level, flat kitchen light.
第 3 張：A closed plain matte gray laptop with a completely blank, smooth lid, plain black headphones and a glass of water on a home desk, a few plants nearby. Shot from slightly above, even indoor light.
第 4 張：A new phone lying with its dark glass screen up beside its plain white box and cables on a desk. Shot from directly above, even indoor light.
第 5 張：Wet asphalt after rain reflecting traffic lights and shop lights as long colorful streaks of bokeh. Shot from a low angle near the ground, night street light.
第 6 張：An open scooter seat storage compartment stuffed with a raincoat, a helmet and snack bags in solid colors. Shot from directly above, soft shade.
````

### 第 14 組

這組的檔名依序是：`stock_017`、`stock_037`、`stock_050`、`stock_073`、`stock_077`、`stock_095`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：Four empty plain clear plastic bubble tea cups lined up on an office desk at the end of the day, a few tapioca pearls left at the bottom of each. Shot at eye level along the desk, flat office fluorescent light.
第 2 張：A ceramic piggy bank next to a small pile of coins on a desk. Close-up, even indoor light.
第 3 張：A worn orange basketball and a water bottle at the edge of an outdoor neighborhood court. Shot from a low angle, bright daylight.
第 4 張：Puddles on the tiled floor of a Taiwanese arcade on a rainy day, reflecting warm shop lights as soft colorful bokeh. Shot from a low angle, gray rainy light.
第 5 張：A cat lying across a laptop keyboard on a desk, looking completely relaxed, the laptop screen dark. Shot at eye level with the desk, even indoor light.
第 6 張：A smartphone lying face down on a bar counter next to a half-finished cocktail. Close-up, dim amber bar light at night.
````

### 第 15 組

這組的檔名依序是：`stock_019`、`stock_029`、`stock_049`、`stock_067`、`stock_074`、`stock_100`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A closed plain matte gray laptop with a completely blank, smooth lid and a plain cup of black coffee on a small table in the corner of a cafe, against a plain white wall with a power outlet and a charger cable. Shot from slightly above, soft even cafe light.
第 2 張：An empty meeting room with a long table, chairs pushed in and a clean blank whiteboard. Wide shot from the doorway, daylight through the blinds.
第 3 張：A row of empty green plastic outfield seats at a baseball stadium, shot close along the row at seat height with a shallow depth of field, so the green field and the plain dark green outfield wall beyond melt into soft blurred color. Bright overcast daylight.
第 4 張：Pink cherry blossom trees on a misty mountain slope in Taiwan in early spring. Wide shot, soft misty light.
第 5 張：A retro Taiwanese living room from decades ago: a rattan chair, an old pale green electric fan, a plain wall and a lace doily on a side table. Shot at eye level, soft indoor light.
第 6 張：A stack of books with plain cloth spines on a bedside table, lit by a small night lamp. Close-up, warm lamp light in a dark room.
````

### 第 16 組

這組的檔名依序是：`stock_024`、`stock_035`、`stock_069`、`stock_080`、`stock_088`、`stock_090`

````text
請照順序畫下面 6 個場景，每個場景各畫成一張獨立的正方形照片，一共 6 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 6 張是 6 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：Tomato and scrambled eggs in a wok on a gas stove in a small old apartment kitchen, tiled wall behind. Shot from above at a slight tilt, a single fluorescent tube light.
第 2 張：A dorm desk at night with a lamp, a stack of handouts lying face down so only their blank white backs show, and a plain silver drink can, against a plain wooden shelf. Shot at a 45-degree angle, warm desk lamp light in a dark room.
第 3 張：Silver grass swaying on a hillside under a cloudy autumn sky. Wide shot, slight motion in the grass, cool overcast light.
第 4 張：A squirrel clinging to a tree trunk in a Taiwanese city park. Close-up, dappled daylight.
第 5 張：Rows of empty chairs in a clinic waiting area, the far wall softly out of focus. Shot at eye level, flat fluorescent light.
第 6 張：A single blue-and-white rubber slipper lying alone in the middle of a quiet alley. Shot from a low angle, overcast light.
````

### 第 17 組

這組的檔名依序是：`stock_009`、`stock_015`、`stock_048`、`stock_096`

````text
請照順序畫下面 4 個場景，每個場景各畫成一張獨立的正方形照片，一共 4 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 4 張是 4 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A hot latte with failed latte art, the heart shape smeared into a lopsided blob, on a saucer at a cafe table. Close-up from above at a casual tilt, soft even cafe light.
第 2 張：A Lunar New Year dinner table with a whole steamed fish, a big pot of soup and several dishes on a red tablecloth, the room behind softly out of focus. Shot from above at a slight tilt, warm home light at night.
第 3 張：A glowing plain light stick resting on a plain canvas tote bag on a chair. Close-up, even indoor light, the light stick's soft glow.
第 4 張：Two plain cups of coffee facing each other on a small cafe table, both chairs empty. Shot at eye level across the table, soft even cafe light.
````

## 重畫指令

收件審核沒過的，在這裡給重畫用的完整指令，貼法跟分組指令一樣。

### 第 1 次重畫（第 3 批的 stock_038、stock_046）

這段的檔名依序是：`stock_038`、`stock_046`

````text
請照順序畫下面 2 個場景，每個場景各畫成一張獨立的正方形照片，一共 2 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 2 張是 2 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A small pile of crumpled thermal-paper receipts lying face down on an office desk, so only their blank white backs show, a calculator softly out of focus at the edge of the frame. Shot from above at a slight tilt, even indoor light.
第 2 張：A tablet propped up on a rumpled blanket in bed, seen from behind at a low angle, so only the back of its plain dark case shows while the screen's cool glow spills onto the blanket and the wall in a dark room.
````

### 第 2 次重畫（第 4 批的 stock_033、stock_043）

這段的檔名依序是：`stock_033`、`stock_043`

````text
請照順序畫下面 2 個場景，每個場景各畫成一張獨立的正方形照片，一共 2 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 2 張是 2 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：An open notebook with pastel highlighter stripes over faint ruled lines on a long library table, highlighters scattered in front of it. Shot at a low angle from across the table with a shallow depth of field, so the pages melt into soft pastel stripes while the highlighters in front stay sharp, soft even library light.
第 2 張：A plain matte black game controller with blank round buttons and a simple rounded shape, next to an open plain silver bag of chips on a sofa cushion, lit by the bluish glow of a TV just out of frame. Shot from slightly above in a dark room.
````

### 第 3 次重畫（第 5 批的 stock_032、stock_092）

這段的檔名依序是：`stock_032`、`stock_092`

````text
請照順序畫下面 2 個場景，每個場景各畫成一張獨立的正方形照片，一共 2 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 2 張是 2 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A closed plain matte gray laptop with a completely blank, smooth lid, plain black headphones and a glass of water on a home desk, a few plants nearby. Shot from slightly above, even indoor light.
第 2 張：A long row of umbrellas leaning against the plain clear glass front of a convenience store on a rainy day. Shot close at umbrella height with a shallow depth of field, so the store behind the glass melts into soft white light and blurred color, gray rainy light.
````

### 第 4 次重畫（第 6 批的 stock_019、stock_049、stock_035）

這段的檔名依序是：`stock_019`、`stock_049`、`stock_035`

````text
請照順序畫下面 3 個場景，每個場景各畫成一張獨立的正方形照片，一共 3 張。

這些照片是台灣 Threads 上隨手分享的貼文附圖，像用手機順手拍下、直接貼上去的那種。這 3 張是 3 則各自獨立的貼文，每張的地點、角度、光線、色調都各有變化。

每張都這樣畫：
1. 正方形 1:1 的滿版照片。主體放在畫面中央，約佔中間 70%，四邊留一點背景。
2. 手機隨手拍的原始照片：照片寫實、手機相機的原色、自然曝光、一點點雜訊、手機鏡頭的自然景深。角度可以有點歪，構圖隨性。
3. 室內的桌面留著生活痕跡：紙巾、包裝袋、水漬、吃到一半、隨手放的雜物。
4. 畫面裡只有物品和空間，四周安靜空蕩。物品都是放著的：放在桌上、地上、椅子上或架上。
5. 物品表面都是素面純色，或只有簡單的色塊和花紋。街上的店面虛化成柔和的色塊和光斑。
6. 地點是隨處可見的台灣日常：老公寓、騎樓、巷弄、小吃店、早餐店、便利商店、捷運、機車、河濱、鐵窗、亞熱帶植物。
7. 角度、光線、時段、季節都照場景寫的來畫；場景寫了節日或季節，才畫出那個季節，其餘的畫成一年四季都會看到的樣子。
8. 場景寫到失敗、好笑、被吹翻的，就照實拍出那種狼狽的真實感。
9. 色調柔和，亮部和暗部都保留細節，放在深色畫面上也舒服。

Style for every image: a casual smartphone photo taken in Taiwan, present day, shared on social media. Candid and lived-in, casual slightly tilted framing, natural phone-camera colors, soft natural exposure, gentle sensor noise, natural phone-lens depth of field, photorealistic. A quiet, empty scene of objects and space only. Plain solid-color surfaces; storefronts melt into soft bokeh. Full-bleed square photo.

第 1 張：A closed plain matte gray laptop with a completely blank, smooth lid and a plain cup of black coffee on a small table in the corner of a cafe, against a plain white wall with a power outlet and a charger cable. Shot from slightly above, soft even cafe light.
第 2 張：A row of empty green plastic outfield seats at a baseball stadium, shot close along the row at seat height with a shallow depth of field, so the green field and the plain dark green outfield wall beyond melt into soft blurred color. Bright overcast daylight.
第 3 張：A dorm desk at night with a lamp, a stack of handouts lying face down so only their blank white backs show, and a plain silver drink can, against a plain wooden shelf. Shot at a 45-degree angle, warm desk lamp light in a dark room.
````

## 審核對照（不用貼給 ChatGPT）

規則跟舊圖庫一樣，只是改成正面寫法。審核時照右欄逐張檢查。

| 要達到的 | 指令裡的寫法 | 審核時看 |
| --- | --- | --- |
| 畫面沒有人 | 「畫面裡只有物品和空間，四周安靜空蕩」「物品都是放著的」 | 沒有人、手、身體部位、剪影 |
| 沒有看得懂的字 | 「物品表面都是素面純色」「店面虛化成色塊和光斑」；個別場景寫明素面紙杯、空白鍵帽、淡灰線條、從正面拍機車、螢幕是暗的 | 沒有可讀的字、品牌、商標、車牌、浮水印 |
| 不像截圖 | 「正方形的滿版照片」 | 沒有 App 介面、手機外框 |
| 不是地標或既有作品 | 「隨處可見的台灣日常」；布偶寫原創圓滾滾造型、拼圖寫藍天和海、夜景寫一般的公寓天際線 | 沒有可辨識的地標、角色、畫作 |
| 時間、季節不穿幫 | 「角度、光線、時段、季節都照場景寫的來畫」「其餘的畫成一年四季都會看到的樣子」；每個場景寫明光線 | 跟標的時段、季節一致 |
| 像隨手拍，不像廣告 | 「手機隨手拍的原始照片」「留著生活痕跡」「構圖隨性」 | 不是商業攝影或擺盤網美照 |
| 每張不一樣 | 每個場景寫明角度和光線；每組混不同主題 | 同一組沒有變成同一個調性 |
| 深色介面上舒服 | 「色調柔和，亮部和暗部都保留細節」 | 沒有大片純白或過曝 |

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

| 編號 | 中文描述（給寫貼文的模型） | 標籤 | 領域 | 時段 | 季節 | 組 | 場景（英文，已放進分組指令） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| stock_001 | 辦公桌上的排骨便當，滷蛋切成一半 | food | D12 | 全時段 | 全年 | 1 | A Taiwanese pork chop bento in a plain kraft paper box on an office desk, a braised egg cut in half, chopsticks in a plain paper sleeve. Shot from above at a slight tilt, flat office fluorescent light. |
| stock_002 | 吃到一半的牛肉麵，旁邊有揉過的衛生紙 | food | D12 | 全時段 | 全年 | 2 | A half-eaten bowl of beef noodle soup on a stainless steel table at a local noodle shop, a crumpled tissue and a small dish of pickled greens beside it. Shot at a 45-degree angle, even fluorescent shop light. |
| stock_003 | 早餐店鐵盤上的蘿蔔糕和一大杯冰奶茶 | food | D12 | 白天 | 全年 | 3 | Pan-fried turnip cake on a metal breakfast-shop plate, a large plain cup of iced milk tea and a plain squeeze bottle of sauce nearby. Shot quickly from directly above, bright daylight from the open shopfront. |
| stock_004 | 鹽酥雞紙袋放在機車腳踏板上 | food、night | D12、D22 | 晚上 | 全年 | 4 | An open paper bag of Taiwanese popcorn chicken with bamboo skewers, resting on the footboard of a parked scooter at night. Shot from above, harsh orange street light. |
| stock_005 | 熱炒店滿桌的菜和幾罐啤酒 | food、night | D12、D03 | 晚上 | 全年 | 5 | A stir-fry restaurant table crowded with dishes, plain green beer cans and glasses, red plastic stools around it, an after-work dinner mess. Shot at a 45-degree angle, bright white restaurant light at night. |
| stock_006 | 租屋處小摺疊桌上的微波義大利麵 | food | D12、D14 | 全時段 | 全年 | 6 | A microwaved convenience-store meal in a plain clear plastic container on a small folding table in a tiny rented room, the edge of a bed in the frame. Shot from above at a slight tilt, flat ceiling light. |
| stock_007 | 深夜的泡麵，蓋子上壓著手機 | food、night | D12、D20、D23 | 深夜 | 全年 | 7 | A plain white cup of instant noodles with a smartphone lying face down on the lid to hold it shut, on a desk late at night. Close-up, lit only by a small warm desk lamp in a dark room. |
| stock_008 | 自助餐夾了滿滿一盒，炸雞排壓在飯上 | food | D12、D22 | 全時段 | 全年 | 8 | An overfilled Taiwanese buffet takeaway box in plain kraft paper, side dishes piled so high over the rice that the lid stays propped open. Shot from directly above, flat fluorescent light. |
| stock_009 | 拉花失敗的熱拿鐵，愛心歪成一團 | coffee、cafe | D12、D22 | 全時段 | 全年 | 17 | A hot latte with failed latte art, the heart shape smeared into a lopsided blob, on a saucer at a cafe table. Close-up from above at a casual tilt, soft even cafe light. |
| stock_010 | 騎樓下機車坐墊上的一杯外帶咖啡 | coffee、commute、city | D13、D12 | 全時段 | 全年 | 9 | A plain white paper cup of takeaway coffee resting on the seat of a parked scooter under a Taiwanese arcade, tiled floor around it. Shot at seat level, soft shade under the arcade. |
| stock_011 | 早午餐的鬆餅，糖漿滴到盤子外 | food、cafe | D12、D01 | 白天 | 全年 | 10 | A brunch plate of pancakes with syrup dripping off the edge, a fork resting on the table. Shot at a 45-degree angle, bright soft window light. |
| stock_012 | 下雨天咖啡廳窗邊的熱美式，玻璃上都是水滴 | coffee、cafe、rain | D21、D12 | 全時段 | 全年 | 11 | A plain white cup of hot black coffee on a cafe window counter, raindrops all over the glass, the wet street outside a soft blur. Shot at eye level toward the window, gray rainy light. |
| stock_013 | 外送的珍奶灑了一半在袋子裡 | dessert | D12、D22 | 全時段 | 全年 | 12 | A plain brown paper delivery bag soaked through by a spilled bubble tea, sitting on a shoe cabinet by an apartment door, a small puddle of milk tea underneath. Shot from slightly above, flat hallway light. |
| stock_014 | 公寓門口烤肉架上的香腸和玉米 | food、outdoor | D12、D21 | 晚上 | 中秋 | 11 | Sausages and corn on a small charcoal barbecue grill on the sidewalk in front of an apartment building on Mid-Autumn night, smoke rising. Shot at a 45-degree angle, glowing charcoal and warm street light. |
| stock_015 | 年夜飯桌上的一整條魚和一鍋湯 | food | D12、D15 | 晚上 | 農曆年 | 17 | A Lunar New Year dinner table with a whole steamed fish, a big pot of soup and several dishes on a red tablecloth, the room behind softly out of focus. Shot from above at a slight tilt, warm home light at night. |
| stock_016 | 盤子上剛剝開的粽子 | food | D12、D15 | 全時段 | 端午 | 13 | A freshly peeled Taiwanese rice dumpling on a plate, its bamboo leaves opened, a small dish of sauce beside it. Close-up, even indoor light. |
| stock_017 | 辦公桌上排成一排的空手搖杯 | dessert、desk | D03、D12 | 全時段 | 全年 | 14 | Four empty plain clear plastic bubble tea cups lined up on an office desk at the end of the day, a few tapioca pearls left at the bottom of each. Shot at eye level along the desk, flat office fluorescent light. |
| stock_018 | 一碗芒果冰，煉乳流下來 | dessert | D12、D21 | 白天 | 夏 | 7 | A heaped bowl of mango shaved ice with condensed milk running down the side, on a table at a shaved-ice shop, the shop interior softly out of focus. Shot at a 45-degree angle, bright summer daylight from the open shopfront. |
| stock_019 | 咖啡廳角落闔上的筆電和一杯美式 | coffee、cafe、desk、work | D03、D04 | 全時段 | 全年 | 15 | A closed plain matte gray laptop with a completely blank, smooth lid and a plain cup of black coffee on a small table in the corner of a cafe, against a plain white wall with a power outlet and a charger cable. Shot from slightly above, soft even cafe light. |
| stock_020 | 剛吹熄的生日蠟燭還在冒煙 | dessert、night | D23、D01 | 晚上 | 全年 | 6 | A small plain cream cake topped with fruit, candles just blown out and thin smoke rising, on a home table. Close-up in dim warm light at night. |
| stock_021 | 冰拿鐵和一塊巴斯克蛋糕 | coffee、cafe、dessert | D12 | 全時段 | 全年 | 10 | An iced latte in a clear glass and a slice of burnt Basque cheesecake on a wooden table in an indie cafe. Shot from directly above, soft even light. |
| stock_022 | 塞得滿滿的一袋紅豆餅 | dessert、city | D12 | 全時段 | 冬 | 1 | A plain paper bag stuffed with freshly made red bean wheel cakes on a street stall counter, steam rising in the cold air, the stall behind softly out of focus. Close-up, overcast winter light. |
| stock_023 | 烤焦的兩片吐司 | cooking | D22、D23 | 白天 | 全年 | 9 | Two slices of badly burnt toast on a plate next to a plain white toaster on a small kitchen counter. Shot at a 45-degree angle, soft window light. |
| stock_024 | 瓦斯爐上鍋裡的番茄炒蛋 | cooking、food | D12、D14 | 全時段 | 全年 | 16 | Tomato and scrambled eggs in a wok on a gas stove in a small old apartment kitchen, tiled wall behind. Shot from above at a slight tilt, a single fluorescent tube light. |
| stock_025 | 流理台上冒著蒸氣的電鍋 | cooking、calm | D14、D15 | 全時段 | 全年 | 13 | A plain white classic rice cooker steaming on a kitchen counter, the steam clearly visible. Shot at eye level, flat kitchen light. |
| stock_026 | 烤箱裡塌掉的戚風蛋糕 | cooking、dessert | D22 | 全時段 | 全年 | 5 | A collapsed chiffon cake in a baking tin inside a small countertop oven, an obviously failed bake. Close-up through the open oven door, warm oven light. |
| stock_027 | 健身餐盒：雞胸、地瓜和青菜 | food、fitness | D18 | 全時段 | 全年 | 2 | A meal-prep box with sliced chicken breast, sweet potato and greens on a kitchen counter. Shot from directly above, even indoor light. |
| stock_028 | 亂糟糟的辦公桌上一杯咖啡 | coffee、desk、work | D03 | 全時段 | 全年 | 3 | A mug of coffee on a cluttered office desk beside stacks of plain documents and a closed laptop. Shot at a 45-degree angle, flat office fluorescent light. |
| stock_029 | 空著的會議室，白板什麼都沒寫 | work | D03、D04 | 白天 | 全年 | 15 | An empty meeting room with a long table, chairs pushed in and a clean blank whiteboard. Wide shot from the doorway, daylight through the blinds. |
| stock_030 | 下班後的辦公室只剩一盞桌燈亮著 | work、night | D03、D04 | 晚上 | 全年 | 12 | A dark open-plan office after hours, dark monitors and empty chairs, one desk lamp still on. Wide shot at eye level, the single lamp the only light. |
| stock_031 | 離職打包的紙箱：馬克杯、盆栽和桌燈 | work | D04、D23 | 全時段 | 全年 | 6 | A plain cardboard box on a desk holding a mug, a small potted plant and a desk lamp, packed up as if on the last day at a job. Shot at eye level, flat office light. |
| stock_032 | 闔上的筆電、耳機和一杯水 | desk、work | D03、D11 | 全時段 | 全年 | 13 | A closed plain matte gray laptop with a completely blank, smooth lid, plain black headphones and a glass of water on a home desk, a few plants nearby. Shot from slightly above, even indoor light. |
| stock_033 | 圖書館長桌上的筆記和螢光筆 | desk、book | D19 | 全時段 | 全年 | 11 | An open notebook with pastel highlighter stripes over faint ruled lines on a long library table, highlighters scattered in front of it. Shot at a low angle from across the table with a shallow depth of field, so the pages melt into soft pastel stripes while the highlighters in front stay sharp, soft even library light. |
| stock_034 | 教室最後一排的空課桌椅 | desk | D19 | 白天 | 全年 | 8 | Empty desks and chairs in the back row of a university classroom, a clean blank blackboard far ahead. Shot at eye level from the back row, daylight from the side windows. |
| stock_035 | 宿舍書桌上的檯燈和一疊講義 | desk、book、night | D19 | 晚上 | 全年 | 16 | A dorm desk at night with a lamp, a stack of handouts lying face down so only their blank white backs show, and a plain silver drink can, against a plain wooden shelf. Shot at a 45-degree angle, warm desk lamp light in a dark room. |
| stock_036 | 茶水間的咖啡機和一排馬克杯 | coffee、work | D03 | 全時段 | 全年 | 7 | An office pantry counter with a plain stainless coffee machine and a row of mismatched solid-color mugs. Shot at eye level, flat fluorescent light. |
| stock_037 | 小豬撲滿和一小堆銅板 | — | D05 | 全時段 | 全年 | 14 | A ceramic piggy bank next to a small pile of coins on a desk. Close-up, even indoor light. |
| stock_038 | 計算機和一疊皺皺的發票 | desk、work | D05、D24 | 全時段 | 全年 | 7 | A small pile of crumpled thermal-paper receipts lying face down on an office desk, so only their blank white backs show, a calculator softly out of focus at the edge of the frame. Shot from above at a slight tilt, even indoor light. |
| stock_039 | 玄關疊了好幾個網購紙箱 | calm | D24、D14 | 全時段 | 全年 | 4 | Several plain brown cardboard boxes sealed with clear packing tape, stacked by an apartment door. Shot at a 45-degree angle, flat hallway light. |
| stock_040 | 剛拆開的包裹，氣泡紙裡露出白色盒子 | calm | D24、D11 | 全時段 | 全年 | 12 | An opened package on the floor with bubble wrap spilling out and a plain white gadget box. Shot from directly above, even indoor light. |
| stock_041 | 桌上幾個紅包袋 | — | D05、D15 | 全時段 | 農曆年 | 8 | A few plain red envelopes with a simple gold foil pattern, fanned out on a wooden table. Close-up from above, warm even indoor light. |
| stock_042 | 夾娃娃機裡的一堆布偶 | city、night | D22、D24、D10 | 全時段 | 全年 | 6 | A claw machine full of plush toys in simple original round animal shapes and solid pastel colors, reflections on the glass, the shop's bright lights glowing. Shot through the glass at eye level. |
| stock_043 | 沙發上的遊戲手把和一包洋芋片 | calm | D10 | 晚上 | 全年 | 10 | A plain matte black game controller with blank round buttons and a simple rounded shape, next to an open plain silver bag of chips on a sofa cushion, lit by the bluish glow of a TV just out of frame. Shot from slightly above in a dark room. |
| stock_044 | 電競桌上發光的鍵盤，螢幕關著 | desk、night | D10、D11、D20 | 晚上 | 全年 | 2 | A gaming desk at night with a backlit RGB keyboard with blank keycaps and a mouse, the monitor dark. Shot at a 45-degree angle, the keyboard's colored glow the main light. |
| stock_045 | 剛拆開的新手機和白色盒子 | desk | D11 | 全時段 | 全年 | 13 | A new phone lying with its dark glass screen up beside its plain white box and cables on a desk. Shot from directly above, even indoor light. |
| stock_046 | 平板架在棉被上追劇 | calm、night | D09、D08 | 晚上 | 全年 | 8 | A tablet propped up on a rumpled blanket in bed, seen from behind at a low angle, so only the back of its plain dark case shows while the screen's cool glow spills onto the blanket and the wall in a dark room. |
| stock_047 | 電影院空位子上的一桶爆米花 | night | D09、D01 | 全時段 | 全年 | 4 | A plain red-and-white striped bucket of popcorn on an empty cinema seat in a dim theater, the big screen a soft blurred glow far ahead. Shot at eye level from the next seat. |
| stock_048 | 演唱會手燈放在托特包上 | music | D08 | 全時段 | 全年 | 17 | A glowing plain light stick resting on a plain canvas tote bag on a chair. Close-up, even indoor light, the light stick's soft glow. |
| stock_049 | 棒球場外野的空看台 | outdoor | D07 | 白天 | 全年 | 15 | A row of empty green plastic outfield seats at a baseball stadium, shot close along the row at seat height with a shallow depth of field, so the green field and the plain dark green outfield wall beyond melt into soft blurred color. Bright overcast daylight. |
| stock_050 | 籃球場邊的籃球和水壺 | fitness、outdoor | D07、D18 | 白天 | 全年 | 14 | A worn orange basketball and a water bottle at the edge of an outdoor neighborhood court. Shot from a low angle, bright daylight. |
| stock_051 | 茶几上拼到一半的拼圖 | calm、art | D22、D23 | 全時段 | 全年 | 5 | A half-finished jigsaw puzzle of a blue sky and sea on a coffee table, loose pieces scattered around. Shot from directly above, even indoor light. |
| stock_052 | 木桌上的底片相機和幾卷底片 | art | D11 | 全時段 | 全年 | 9 | A plain black film camera and a few plain film canisters on a wooden table. Close-up at a 45-degree angle, soft even light. |
| stock_053 | 靠在床邊的木吉他 | music、calm | D23 | 全時段 | 全年 | 1 | A plain wooden acoustic guitar leaning against the side of a bed. Shot at eye level, even indoor light. |
| stock_054 | 空蕩蕩的捷運月台候車線 | commute | D13 | 全時段 | 全年 | 3 | An empty metro platform with yellow waiting lines on the floor and glass platform doors, the far end softly out of focus. Shot at eye level along the platform, even station light. |
| stock_055 | 捷運站出口外停滿的機車 | commute、city | D13 | 白天 | 全年 | 5 | Rows of parked scooters seen from the front, packed along a sidewalk outside a metro exit, helmets resting on the seats, the exit behind softly out of focus. Wide snapshot at eye level, overcast daylight. |
| stock_056 | 下雨天公車窗外流過的街景 | commute、city | D13 | 白天 | 全年 | 2 | The view through a bus window of a Taiwanese street streaked with motion blur, a seat handle in the foreground. Shot through the window, overcast daylight. |
| stock_057 | 捷運高架段窗外的天空和遠處的山 | commute、sky | D13 | 白天 | 全年 | 11 | The view from an elevated metro train window of a wide sky, rooftops and distant green hills, a slight reflection on the glass. Shot through the window, soft daylight. |
| stock_058 | 掛在機車後照鏡上的安全帽 | commute、city | D13、D22 | 全時段 | 全年 | 9 | A plain solid-color helmet hanging on the mirror of a scooter parked under a Taiwanese arcade, tiled floor. Shot at eye level, soft shade under the arcade. |
| stock_059 | 河濱自行車道旁停著一台腳踏車 | commute、walk、outdoor | D13、D18 | 白天 | 全年 | 10 | A plain bicycle parked beside a riverside bike path with a bridge in the distance. Wide shot, bright overcast daylight. |
| stock_060 | 巷子裡的鐵窗花和盆栽 | city、walk | D14 | 白天 | 全年 | 7 | Decorative iron window grilles with potted plants in a quiet residential alley. Shot from a low angle looking up, soft daylight. |
| stock_061 | 傳統市場的蔬果攤 | city、food | D12、D15 | 白天 | 全年 | 8 | A traditional market vegetable stall early in the morning, piles of greens and fruit in crates, the alley behind softly out of focus. Shot at a 45-degree angle, a bare bulb hanging over the stall. |
| stock_062 | 颱風天被吹翻丟在路邊的傘 | rain | D21、D22 | 全時段 | 夏 | 6 | A broken umbrella turned inside out lying on a wet sidewalk on a typhoon day, rain streaks in the air. A quick snapshot while walking, slight motion blur, gray stormy light. |
| stock_063 | 颱風天窗戶上貼著膠帶 | rain、calm | D21、D14 | 全時段 | 夏 | 3 | Masking tape crossed in an X on an apartment window, heavy rain and swaying trees outside on a typhoon day. Shot from inside toward the window, gray stormy light. |
| stock_064 | 雨後馬路上的燈光倒影 | night、city、rain | D21 | 晚上 | 全年 | 13 | Wet asphalt after rain reflecting traffic lights and shop lights as long colorful streaks of bokeh. Shot from a low angle near the ground, night street light. |
| stock_065 | 夏天藍天裡一朵超大的雲 | sky | D21、D23 | 白天 | 夏 | 5 | A huge cumulus cloud in a bright blue summer sky over low rooftops. Shot looking up, bright summer sunlight. |
| stock_066 | 傍晚的晚霞和電線桿 | sky | D21、D23 | 傍晚 | 全年 | 10 | A dusk sky with soft pink clouds above utility poles and tangled wires in a residential lane. Shot looking up, dusk light. |
| stock_067 | 山上起霧的櫻花樹 | nature、outdoor | D21、D17 | 白天 | 春 | 15 | Pink cherry blossom trees on a misty mountain slope in Taiwan in early spring. Wide shot, soft misty light. |
| stock_068 | 步道上滿地的油桐花 | nature、walk | D21、D17 | 白天 | 春 | 4 | White tung blossoms scattered all over a mountain trail in late spring. Shot looking down at the path, soft light through the trees. |
| stock_069 | 風中搖晃的芒草山坡 | nature、outdoor | D21、D17 | 白天 | 秋 | 16 | Silver grass swaying on a hillside under a cloudy autumn sky. Wide shot, slight motion in the grass, cool overcast light. |
| stock_070 | 街角小樹上的聖誕燈 | night、city | D21 | 晚上 | 聖誕 | 9 | Warm string lights wrapped around a small tree on a street corner at night in December. Close-up with soft bokeh, night street light. |
| stock_071 | 剛搬家的空房間和一堆紙箱 | calm | D14 | 全時段 | 全年 | 3 | An empty small apartment room with stacked plain moving boxes and a bare mattress on the floor. Wide shot from the doorway, a single bare ceiling bulb. |
| stock_072 | 陽台晾著的衣服 | calm | D14 | 白天 | 全年 | 4 | Solid-color laundry hanging on a balcony drying rack, potted plants nearby. Shot at eye level, soft daylight. |
| stock_073 | 雨天騎樓地上的積水倒映著燈光 | rain、walk、city | D21、D13 | 全時段 | 全年 | 14 | Puddles on the tiled floor of a Taiwanese arcade on a rainy day, reflecting warm shop lights as soft colorful bokeh. Shot from a low angle, gray rainy light. |
| stock_074 | 阿嬤家客廳的藤椅和電風扇 | calm | D15 | 全時段 | 全年 | 15 | A retro Taiwanese living room from decades ago: a rattan chair, an old pale green electric fan, a plain wall and a lace doily on a side table. Shot at eye level, soft indoor light. |
| stock_075 | 餐桌上留著一盤切好的水果 | calm、food | D15、D23 | 全時段 | 全年 | 12 | A plate of neatly cut fruit under plastic wrap on a dining table, a small fork beside it. Shot at a 45-degree angle, soft indoor light. |
| stock_076 | 沙發上的抱枕和薄毯 | calm | D14、D23、D09 | 全時段 | 全年 | 6 | A sofa with a cushion and a crumpled throw blanket. Shot at eye level, soft indoor light. |
| stock_077 | 貓躺在筆電鍵盤上 | pet、desk | D16、D22 | 全時段 | 全年 | 14 | A cat lying across a laptop keyboard on a desk, looking completely relaxed, the laptop screen dark. Shot at eye level with the desk, even indoor light. |
| stock_078 | 趴在玄關等出門的狗 | pet | D16 | 全時段 | 全年 | 4 | A dog lying by the apartment door next to its leash, waiting for a walk. Shot from a low angle at the dog's eye level, flat hallway light. |
| stock_079 | 在機車坐墊上睡覺的橘貓 | pet、city | D16、D22 | 全時段 | 全年 | 10 | An orange street cat asleep on a scooter seat under an arcade. Close-up, soft shade under the arcade. |
| stock_080 | 公園樹幹上的松鼠 | pet、outdoor、nature | D16、D22 | 白天 | 全年 | 16 | A squirrel clinging to a tree trunk in a Taiwanese city park. Close-up, dappled daylight. |
| stock_081 | 趴在廟口石階上睡覺的黑狗 | pet、city | D16 | 白天 | 全年 | 7 | A black stray dog napping on the stone steps of a temple courtyard beside a plain red wooden pillar. Shot at a 45-degree angle, soft daylight. |
| stock_082 | 機艙窗外的雲和機翼 | travel、sky | D17 | 白天 | 全年 | 1 | The view from an airplane window of a plain white wing above white clouds. Shot through the window, bright daylight. |
| stock_083 | 飯店床上攤開的行李箱 | travel | D17 | 全時段 | 全年 | 5 | An open suitcase on a hotel bed with clothes half packed. Shot from above at a slight tilt, even hotel room light. |
| stock_084 | 東北角的岩岸和浪花 | sea、outdoor | D17、D21 | 白天 | 全年 | 2 | A rocky coastline with waves breaking on dark rocks under an overcast sky. Wide shot, cool overcast light. |
| stock_085 | 海邊防波堤和消波塊 | sea、outdoor | D17 | 白天 | 全年 | 11 | A seawall with concrete tetrapods and the ocean beyond on a cloudy day. Wide shot at eye level, cloudy light. |
| stock_086 | 起霧的山上，露營帳篷前的小桌和咖啡壺 | outdoor、coffee、nature | D17 | 白天 | 全年 | 9 | A camping table with a small coffee kettle in front of a solid-color tent at a mountain campsite, light mist. Shot at eye level, soft misty light. |
| stock_087 | 門口地墊上的跑鞋和運動手錶 | fitness | D18、D07 | 全時段 | 全年 | 12 | A pair of plain solid-color running shoes and a sports watch with a dark face on a doorstep mat. Shot from directly above, even light. |
| stock_088 | 診所候診區的空椅子 | calm | D18 | 白天 | 全年 | 16 | Rows of empty chairs in a clinic waiting area, the far wall softly out of focus. Shot at eye level, flat fluorescent light. |
| stock_089 | 地墊上的啞鈴和毛巾 | fitness | D18 | 全時段 | 全年 | 1 | A pair of plain black dumbbells and a towel on a rubber mat in a small gym. Shot from a low angle, flat gym light. |
| stock_090 | 一隻拖鞋孤零零留在巷子中間 | city | D22 | 全時段 | 全年 | 16 | A single blue-and-white rubber slipper lying alone in the middle of a quiet alley. Shot from a low angle, overcast light. |
| stock_091 | 被丟在人行道上的沙發 | city | D22、D14 | 全時段 | 全年 | 8 | An old sofa left on a sidewalk beside a lamp post. A quick snapshot while walking, overcast light. |
| stock_092 | 便利商店門口排成一排的雨傘 | rain、city | D22、D21 | 全時段 | 全年 | 12 | A long row of umbrellas leaning against the plain clear glass front of a convenience store on a rainy day. Shot close at umbrella height with a shallow depth of field, so the store behind the glass melts into soft white light and blurred color, gray rainy light. |
| stock_093 | 電線上停了一整排鴿子 | sky、city | D22 | 白天 | 全年 | 2 | A long row of pigeons sitting on a power line above a residential street. Shot looking up, flat overcast sky. |
| stock_094 | 塞滿東西的機車置物箱 | commute | D22、D13 | 全時段 | 全年 | 13 | An open scooter seat storage compartment stuffed with a raincoat, a helmet and snack bags in solid colors. Shot from directly above, soft shade. |
| stock_095 | 吧台上螢幕朝下的手機和半杯調酒 | night、calm | D20、D23、D01 | 晚上 | 全年 | 14 | A smartphone lying face down on a bar counter next to a half-finished cocktail. Close-up, dim amber bar light at night. |
| stock_096 | 咖啡廳小桌上面對面的兩杯咖啡 | coffee、cafe | D01 | 全時段 | 全年 | 17 | Two plain cups of coffee facing each other on a small cafe table, both chairs empty. Shot at eye level across the table, soft even cafe light. |
| stock_097 | 放在副駕駛座上的一束花 | calm | D01 | 全時段 | 全年 | 11 | A bouquet of flowers lying on the passenger seat of a car. Shot from above at a slight tilt, soft even light inside the car. |
| stock_098 | 夜晚河濱步道的路燈 | night、walk | D01、D23 | 晚上 | 全年 | 1 | Streetlights along an empty riverside path at night, the city glow on the horizon. Wide shot at eye level, night light. |
| stock_099 | 從頂樓看出去的城市夜景 | night、city、sky | D23、D01 | 晚上 | 全年 | 3 | A city night view from an apartment rooftop: an ordinary skyline of apartment blocks with scattered lit windows. Wide shot at night. |
| stock_100 | 床頭的一疊書和小夜燈 | book、calm、night | D23 | 晚上 | 全年 | 15 | A stack of books with plain cloth spines on a bedside table, lit by a small night lamp. Close-up, warm lamp light in a dark room. |

## 統計

（由驗證腳本從上表算出）

- 時段：全時段 55、白天 27、傍晚 1、晚上 16、深夜 1。
- 季節：全年 87、春 2、夏 4、秋 1、冬 1、農曆年 2、端午 1、中秋 1、聖誕 1。
- 標籤（她們的貼文用）：city 18、calm 17、food 16、night 16、desk 11、outdoor 10、coffee 9、commute 8、work 8、dessert 7、cafe 6、rain 6、sky 6、nature 5、pet 5、walk 5、cooking 4、fitness 4、book 3、art 2、music 2、sea 2、travel 2。
- 加上現有 20 張後：她們最常用到的標籤 coffee 10、cafe 9、sky 7、rain 7、walk 7、commute 9、desk 13、work 10、food 19、calm 24；每個標籤至少 3 張（最少的是 art、music、sea，都是少數角色才有的興趣主題）。
- 只給路人貼文用（沒有標籤）：stock_037、stock_041。
- 領域（路人貼文用）：D01 8、D03 8、D04 4、D05 3、D07 3、D08 2、D09 3、D10 3、D11 5、D12 22、D13 9、D14 10、D15 7、D16 5、D17 8、D18 6、D19 3、D20 3、D21 15、D22 18、D23 14、D24 4。最少的是 D08（2 張）；現有 20 張的領域在收圖時補上，例如表演舞台補進 D08。
- 加上現有 20 張後（領域記在 manifest 的 `legacy`，表演舞台補進 D08）：D01 9、D03 10、D04 4、D05 3、D07 4、D08 3、D09 3、D10 3、D11 5、D12 27、D13 11、D14 11、D15 7、D16 7、D17 11、D18 9、D19 3、D20 3、D21 18、D22 18、D23 21、D24 4；每個領域至少 3 張。
- 跟現有 20 張（咖啡杯、咖啡廳角落、甜點、家常菜、宵夜、夜晚街道、夕陽、海景、山徑、健身房、瑜伽墊、貓、遛狗、書架、書桌、展覽牆、表演舞台、花束、雨窗、火車窗）錯開，沒有重複的畫面。
