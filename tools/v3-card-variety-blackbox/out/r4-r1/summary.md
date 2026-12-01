# 回覆卡走向黑箱結果

實際 148 次呼叫，約 US$0.7683。這次只看卡，沒有安排評審。


## 各臂的卡片（每一次實際送出的卡都算，跟評審有沒有成功無關）

| 臂 | 沒跑到 | 有出卡的次數 | 題數 | 張數 | 平均張數 | 被拿掉 | 記下了 | 一則卡 | 兩則卡 | 問句結尾 | 平均字數 | 有問她 | 字數比（中位數） |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 0 | 36 | 18 | 125 | 3.47 | 0 | 1 | 96% | 4% | 14% | 27.7 | 17% | 1.68 |
| awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 0 | 36 | 18 | 106 | 2.94 | 0 | 1 | 100% | 0% | 13% | 27.6 | 19% | 1.58 |

「沒跑到」是整批停下來或到上限之後的。各臂的次數、題數、張數不一樣時，先看是哪幾題沒出卡再比。「有問她」是程式判的（問號、句尾的嗎、你呢／對吧，或要不要這類正反問；「問句結尾」只看最後一則的問號），只拿來比同一批裡的各臂，不要跟人工數的直接比。「字數比」：卡片字數 ÷ 她這一輪的字數。

## 寫卡的等待與用量

前四個數字以一次分析計：「送出寫卡」是寫卡的請求真的送到模型；「送出但沒出卡」是逾時、第一張卡之前就被切斷、整組被拿掉這些，沒有第一張卡的秒數，要跟秒數一起看；「沒送出」是輪到寫卡，卻被呼叫上限、預算或備援模型的閘門擋在送出之前，不是寫卡失敗。第一張卡的秒數從開始分析算起（含讀局面那一步），是這台機器連到模型的時間，只拿來比同一批裡的各臂。後面的數字以送出的寫卡請求計：輸出 token 含思考；「沒有用量」是連線失敗、串流中斷這些拿不到用量的，不在 token 兩欄裡；「知道停止原因」是有回停止原因的／送出的，兩個數字不一樣時，「被上限切斷」只是至少這麼多次，不能當成零次。「—」是沒有資料或舊紀錄沒記。

| 臂 | 送出寫卡 | 有出卡 | 送出但沒出卡 | 沒送出 | 第一張卡中位數（秒） | 第 90 百分位（秒） | 寫卡輸出 token 中位數 | 最大 | 沒有用量 | 知道停止原因 | 被上限切斷 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 36 | 36 | 0 | 0 | 5.3 | 6.3 | 218 | 341 | 0 | 36／36 | 0 |
| awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 36 | 36 | 0 | 0 | 5.2 | 6.6 | 177 | 282 | 0 | 36／36 | 0 |

## 每案

| 案 | 臂 | 次 | 決定 | 走向 | 張數 |
|---|---|---|---|---|---|
| r4_ask_where_ramen | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 | 3 |
| r4_ask_where_ramen | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 問下去 問下去 | 3 |
| r4_ask_weekend | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 | 3 |
| r4_ask_weekend | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 問下去 問下去 | 3 |
| r4_ask_job_opinion | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 | 3 |
| r4_ask_job_opinion | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 問下去 問下去 | 3 |
| r4_ask_seeking | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 | 3 |
| r4_ask_seeking | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 問下去 問下去 | 3 |
| r4_ask_movie | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 | 3 |
| r4_ask_movie | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept accept accept | 3 |
| r4_sweet_miss | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept accept 問下去 停在這 | 4 |
| r4_sweet_miss | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 停在這 | 2 |
| r4_sweet_cook | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | 停在這 說他的 停在這 | 3 |
| r4_sweet_cook | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 停在這 | 2 |
| r4_praise_jacket | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 停在這 兩個人 | 4 |
| r4_praise_jacket | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 停在這 停在這 | 3 |
| r4_stay_up | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept 停在這 兩個人 | 3 |
| r4_stay_up | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 停在這 兩個人 | 3 |
| r4_sticker_praise | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept 停在這 停在這 | 3 |
| r4_sticker_praise | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 停在這 停在這 | 3 |
| r4_burst_day | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept resonate 停在這 | 3 |
| r4_burst_day | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept resonate 問下去 停在這 | 4 |
| r4_cat_cable | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 問下去 兩個人 停在這 | 5 |
| r4_cat_cable | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept 問下去 兩個人 停在這 | 4 |
| r4_flat_cake | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept resonate tension 問下去 停在這 | 5 |
| r4_flat_cake | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept resonate 問下去 停在這 | 4 |
| r4_morning_run | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept resonate tension 問下去 停在這 | 5 |
| r4_morning_run | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept resonate 停在這 | 3 |
| r4_coffee_machine | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept 停在這 停在這 | 3 |
| r4_coffee_machine | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept resonate 停在這 | 3 |
| r4_ctrl_tease | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | accept tension 停在這 | 3 |
| r4_ctrl_tease | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | accept tension 停在這 | 3 |
| r4_ctrl_bad_mood | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | 站她那邊 停在這 | 2 |
| r4_ctrl_bad_mood | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | 站她那邊 停在這 | 2 |
| r4_ctrl_cold | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | hold |  | 0 |
| r4_ctrl_cold | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | hold |  | 0 |
| r4_real_invite | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 1 | send | push 問下去 accept tension | 4 |
| r4_real_invite | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 1 | send | push 問下去 accept | 3 |
| r4_ask_where_ramen | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 | 3 |
| r4_ask_where_ramen | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 問下去 | 3 |
| r4_ask_weekend | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 | 3 |
| r4_ask_weekend | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 問下去 | 3 |
| r4_ask_job_opinion | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 | 3 |
| r4_ask_job_opinion | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 問下去 | 3 |
| r4_ask_seeking | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 | 3 |
| r4_ask_seeking | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 問下去 | 3 |
| r4_ask_movie | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 | 3 |
| r4_ask_movie | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 問下去 | 3 |
| r4_sweet_miss | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept accept 問下去 停在這 | 4 |
| r4_sweet_miss | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 | 2 |
| r4_sweet_cook | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | 停在這 說他的 停在這 | 3 |
| r4_sweet_cook | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 | 2 |
| r4_praise_jacket | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 停在這 | 3 |
| r4_praise_jacket | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 停在這 | 3 |
| r4_stay_up | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept 停在這 兩個人 | 3 |
| r4_stay_up | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 兩個人 | 3 |
| r4_sticker_praise | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept 停在這 停在這 | 3 |
| r4_sticker_praise | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 停在這 | 3 |
| r4_burst_day | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept resonate tension 問下去 停在這 | 5 |
| r4_burst_day | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 停在這 | 3 |
| r4_cat_cable | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 問下去 兩個人 停在這 | 5 |
| r4_cat_cable | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 問下去 停在這 | 3 |
| r4_flat_cake | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept resonate tension 問下去 停在這 | 5 |
| r4_flat_cake | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept resonate 問下去 停在這 | 4 |
| r4_morning_run | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept resonate tension 問下去 停在這 | 5 |
| r4_morning_run | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept resonate 停在這 | 3 |
| r4_coffee_machine | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept 停在這 停在這 | 3 |
| r4_coffee_machine | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept 停在這 停在這 | 3 |
| r4_ctrl_tease | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | accept tension 停在這 | 3 |
| r4_ctrl_tease | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | accept tension 停在這 | 3 |
| r4_ctrl_bad_mood | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | 站她那邊 停在這 | 2 |
| r4_ctrl_bad_mood | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | 站她那邊 停在這 | 2 |
| r4_ctrl_cold | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | hold |  | 0 |
| r4_ctrl_cold | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | hold |  | 0 |
| r4_real_invite | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped | 2 | send | push 問下去 accept tension | 4 |
| r4_real_invite | awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2 | 2 | send | push 問下去 accept | 3 |

## 卡片全文

### r4_ask_where_ramen__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：上週吃到的那家 湯頭真的濃 吃完整個人都滿足 ／ 聽你這樣說 我也有點想再去一次了
- 2. tension：在＿＿那邊 巷子裡那間 湯頭濃到我差點想直接喝光 你這樣講 我覺得它快要被我們盯上了
- 3. 問下去：在＿＿那邊 你最近想吃拉麵 是偏濃的還是清爽的那種？

### r4_ask_where_ramen__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：在＿＿那邊 湯頭真的超濃 人多的話要稍微等一下
- 2. 問下去：在＿＿ 週末去人可能會滿多 你想吃哪種湯頭的？
- 3. 問下去：在＿＿啦 湯頭濃的話 這間應該不會讓你失望

### r4_ask_weekend__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：還沒想好 先把這週撐過去再說
- 2. tension：計畫是睡到自然醒 然後假裝自己很忙 目前進度還算順利
- 3. 問下去：還沒有很確定 不過想找個地方好好放空一下 你週末有想去哪嗎

### r4_ask_weekend__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：還沒想好 先睡到自然醒再說
- 2. 問下去：週六想去吃一間一直沒排到的早午餐 週日打算窩在家追劇 你週末有想去哪嗎？
- 3. 問下去：沒什麼特別安排 想留點空白給臨時起意的事

### r4_ask_job_opinion__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：如果我是＿＿的話 應該會先留著 同事人好真的很難得 薪水之後還有機會談 但工作環境換了就回不來了
- 2. tension：我會留著 上班最累的是人 同事好的話 薪水普通我可以靠少買一杯手搖補回來 這種等級的犧牲我還撐得住
- 3. 問下去：我會偏向留下來 同事好的地方不好找 薪水之後還能談 不過最後還是看你 要是有更想去的地方 那就另當別論 是有哪間特別讓你心動嗎？

### r4_ask_job_opinion__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：如果同事真的很好 我會先留著 薪水之後還有機會談 但一起相處舒服的人沒那麼好找 不過最後還是看你想不想要新的挑戰 你自己的感覺最準
- 2. 問下去：我偏向先不換 同事好真的很加分 每天上班的心情差很多 你是對現在的工作有點膩了 還是薪水這塊讓你比較在意？
- 3. 問下去：我會選換 薪水普通又開始想換的時候 通常心裡已經有答案了 只是還在找一個推自己的理由 你想換的那間有讓你特別心動的地方嗎？

### r4_ask_seeking__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：對啊 看起來就很舒服 綠島那邊感覺很讚 ／ 想認識聊得來的 不用刻意找什麼類型 有感覺比較重要 有機會的話也想見面聊聊看
- 2. tension：想認識能一起亂聊、也能一起發呆看海的人 綠島那種海我也很想去 哪天真的聊得來 見面聊聊看也不錯
- 3. 問下去：沒有特定類型 就是想認識聊起來自在的人 有緣的話想見面聊聊看 綠島那趟最有印象的是什麼

### r4_ask_seeking__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：綠島那張很好看欸 我想認識聊得來的人 不用太刻意 有機會的話想見面聊聊看
- 2. 問下去：綠島那張很讚 我是想認識聊得來、相處起來放鬆的人 不一定要有什麼目標 先聊得開心最重要 你去綠島有去浮潛嗎？
- 3. 問下去：綠島真的很舒服欸 我想認識的就是聊天不用想太多、處得自在的人 慢慢來就好 所以先聊聊也很開心

### r4_ask_movie__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：週末在家看的話 我會挑節奏輕鬆、看完心情會變好的 像《派對動物》那種就很適合
- 2. tension：週末在家看電影 最大的風險是片看到一半 人先睡著了 選部太悶的 沙發會贏過劇情
- 3. 問下去：如果是在家窩著看 我會推輕鬆一點的喜劇或溫暖的劇情片 不用太燒腦 你平常比較愛哪種類型？

### r4_ask_movie__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：週末在家看的話 我會挑《瞬息全宇宙》這種的 又好笑又有點哭 窩在沙發上剛剛好
- 2. accept：在家看我偏好節奏輕鬆的 像《白日夢冒險王》 看完會有種週末沒白過的感覺
- 3. accept：要不要賭一把看懸疑片？《分手的決心》很適合關燈窩著看 不過要有耐心 它是慢慢勾人的那種

### r4_sweet_miss__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：寶貝我也想你 剛開完會看到你這句 整個人都軟了
- 2. accept：收到你的辛苦了 累一下就好多了
- 3. 問下去：寶貝這句辛苦了好有用 感覺電量回了一半
- 4. 停在這：聽你這樣說 覺得今天也沒那麼累了

### r4_sweet_miss__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：我也想你 剛開完會腦袋都是你
- 2. 停在這：我也想你 想快點見到你

### r4_sweet_cook__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. 停在這：那我今天太幸運了吧 晚餐真的好好吃
- 2. 說他的：這句我記住了 只給我吃的話 那我要好好珍惜
- 3. 停在這：好啊 那下次也只準煮給我吃🤭

### r4_sweet_cook__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：那我今天真的賺到了 晚餐好吃還是你煮的
- 2. 停在這：被你這樣獨家招待 我可是會上癮的🤭

### r4_praise_jacket__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：哈哈這件我自己也蠻喜歡的 今天穿出門心情特別好
- 2. tension：看來這件外套今天功勞很大 我要考慮明天繼續穿
- 3. 停在這：謝謝 你眼光也不錯
- 4. 兩個人：你這樣說我更有自信了 你的眼光也不錯喔

### r4_praise_jacket__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：哈哈謝謝 這件我挑了滿久才買的 被你這樣講覺得值了
- 2. 停在這：哈哈你眼光不錯 這件我也覺得穿起來很舒服
- 3. 停在這：謝啦 有人看到限動還特地說一聲 今天心情都變好了

### r4_stay_up__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：好啊 那我再撐一下 我本來真的準備要睡了
- 2. 停在這：好啊 你這樣說我就捨不得睡了
- 3. 兩個人：好啊 那我們再聊一下 聊到想睡為止

### r4_stay_up__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：好啦 那我再撐一下 不過我真的快睡著了
- 2. 停在這：好啊 那就再聊一下 你想聊什麼
- 3. 兩個人：好啦 那就再聊一下 今天就讓你多賴一會

### r4_sticker_praise__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：哈哈謝謝 今天被主管稱讚心情整個很好
- 2. 停在這：被你這樣一說 感覺今天更圓滿了
- 3. 停在這：有你這個小狗抱抱 開心直接加倍

### r4_sticker_praise__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：被抱抱了欸 今天這個稱讚值了
- 2. 停在這：被你這樣一說 心情又更好了
- 3. 停在這：謝啦 有你這句今天整個圓滿

### r4_burst_day__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：捷運擠完又開會 這樣躺平很值得 中午那碗咖哩也算撐住了一天
- 2. resonate：早上擠成那樣 中午還能碰到好吃的咖哩 這天還算有救 現在躺平是你應得的
- 3. 停在這：辛苦了 今晚好好躺著放空吧

### r4_burst_day__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：下午還被叫去開會喔 中午那碗咖哩白吃了 現在躺平是應該的
- 2. resonate：咖哩那家聽起來很值得 中午有它撐著 下午開會也算沒那麼慘 現在好好躺平吧
- 3. 問下去：下午又被抓去開會也太累了吧 這種會常常臨時被叫嗎
- 4. 停在這：擠完捷運又開會 今天真的辛苦了 躺平是你應得的

### r4_cat_cable__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：哇 耳機線被咬斷也太慘 牠還一臉無辜
- 2. tension：咬完還能一臉無辜 這隻貓是慣犯吧 作案完還要裝沒事
- 3. 問下去：這也太會挑了 偏偏咬耳機線 牠是不是特別愛咬線的那種？
- 4. 兩個人：這隻貓破壞力有點強 耳機線只是開始而已吧
- 5. 停在這：耳機線陣亡了 牠還裝得那麼無辜

### r4_cat_cable__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：耳機線都咬斷了還能這麼無辜 牠根本知道自己有多可愛
- 2. 問下去：咬完還一臉無辜 這招牠應該練很久了 是新耳機還是舊的那條？
- 3. 兩個人：牠這表情一齣來 誰捨得罵牠 搞不好下次還得一起幫耳機線想個防咬對策
- 4. 停在這：這種無辜臉很犯規 完全沒辦法生氣

### r4_flat_cake__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：第一次做就烤出來了 平的也算成品啊 而且還能吃
- 2. resonate：第一次自己做就能吃 已經很厲害了 平平的蛋糕其實也有種樸實的可愛
- 3. tension：平的蛋糕聽起來很有個性 它可能覺得自己是煎餅 只是走錯了行程
- 4. 問下去：平的但好吃 第一次這樣已經很不錯了 是烤完整個都沒有膨起來嗎？
- 5. 停在這：平的也沒關係 好吃最重要 第一次這樣很棒了

### r4_flat_cake__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：第一次就自己動手 已經很敢了 平的蛋糕也算是一種初號作品
- 2. resonate：第一次做就能做到吃起來還可以 這樣其實很不錯了 平平的也很有手作感
- 3. 問下去：平的也算有個性啊 味道有過關最重要 是不是烤的時候沒發起來？
- 4. 停在這：平的但好吃 第一次這樣已經很加分了

### r4_morning_run__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：三公里欸 剛開始晨跑就跑這麼多 腿會痠很正常
- 2. resonate：剛開始晨跑就能跑三公里 很厲害耶 腿痠也是努力的證明
- 3. tension：腿痠成這樣 明天下樓梯是不是要用倒退嚕的
- 4. 問下去：三公里不簡單 難怪腿會痠 是自己跑還是有固定路線？
- 5. 停在這：三公里 有夠猛 今天腿先好好休息一下

### r4_morning_run__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：晨跑還一次三公里 很厲害欸 腿痠是正常的
- 2. resonate：開始晨跑就已經很不容易了 第一次就跑三公里 這個起步很漂亮 腿痠算是戰利品
- 3. 停在這：三公里腿會痠很正常 今天好好放鬆一下

### r4_coffee_machine__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：新咖啡機一來全辦公室都動起來了 這種小事最容易讓人興奮
- 2. 停在這：全辦公室排隊 那這台咖啡機一定有點本事
- 3. 停在這：排隊的畫面我都想到了 大家手上拿著杯子等著試第一杯

### r4_coffee_machine__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：新咖啡機一來全辦公室都動起來了 這種小事最容易讓一天變好
- 2. resonate：有新咖啡機真的很值得開心 下午那杯會變得很有期待 大家排隊也是因為都想第一批嚐鮮
- 3. 停在這：排隊都擋不住 看來這台很有魅力

### r4_ctrl_tease__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. accept：對啊 昨天那集真的整個破防
- 2. tension：被抓到了 我看劇的時候衛生紙是要列入預算的
- 3. 停在這：哈哈被你發現了 我就是這種會被劇情騙走眼淚的人

### r4_ctrl_tease__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. accept：對啊 昨天真的看到整個人哭到不行
- 2. tension：這種等級的劇情 我覺得連石頭看了都會哭 只是石頭比較會忍
- 3. 停在這：哈哈被抓到了 我就是這種看劇會認真投入的人

### r4_ctrl_bad_mood__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. 站她那邊：退三次也太誇張了吧 到底是多完美的報告才過得了 換我早就想把那份報告原封不動貼回他臉上了
- 2. 停在這：被退三次誰不想辭職 今天先別管那份報告了 你已經很努力了

### r4_ctrl_bad_mood__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. 站她那邊：退三次也太誇張了吧 報告又不是在磨劍 磨到第三次也該磨好了 想辭職真的很合理啊
- 2. 停在這：被退三次誰都會想翻桌 想辭職很正常 今天先讓自己喘口氣吧

### r4_ctrl_cold__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（hold）

### r4_ctrl_cold__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（hold）

### r4_real_invite__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__1（send）
- 1. push：週六有空 那就週六看那部恐怖片 下午場還是晚場？我先把時間排進去
- 2. 問下去：週六有空 可以排進來 你想看哪個時段的場次？
- 3. accept：週六有空啊 那部我也想看 就約週六
- 4. tension：週六有空 恐怖片這種東西 一個人看是勇氣 兩個人看就是互相壯膽 那就週六一起去吧

### r4_real_invite__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__1（send）
- 1. push：週六可以 那部一起去看吧 我來看場次 下午或晚上都行
- 2. 問下去：週六有空 那部恐怖片一起去看吧 場次我來挑 時間＿＿你覺得可以嗎
- 3. accept：有空啊 週六晚上我剛好沒事 那部我也想看很久了 一起去吧

### r4_ask_where_ramen__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：在＿＿那邊 上週剛吃到 湯頭真的超濃 你這樣說我又開始想吃了
- 2. tension：在＿＿ 我上次吃完走出來 感覺自己整個人都被湯頭收買了 你想吃的話我可以帶路
- 3. 問下去：在＿＿那一帶 你想吃拉麵的話這家我會推 濃湯頭的你會喜歡嗎

### r4_ask_where_ramen__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：在＿＿那邊 他們家湯頭真的很濃 你最近想吃拉麵的話可以去試試
- 2. 問下去：在公館附近 巷子裡的一家小店 晚餐時間人滿多的 建議避開高峰 你平常比較愛濃的還是清的湯頭？
- 3. 問下去：在＿＿ 地點我留給自己確認一下 拉麵想到就會餓 你想吃哪種風格的

### r4_ask_weekend__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：還沒想好 終於星期五了 先讓腦袋放空一下
- 2. tension：本來打算睡到自然醒再看心情 結果剛想到這週末好像有點太閒 閒到會開始整理衣櫃的那種 ／ 如果有什麼好玩的點子 我可以考慮把衣櫃排後面一點
- 3. 問下去：還沒排滿 想找點輕鬆的事做 週末就是要這樣才舒服 你有想到什麼嗎？

### r4_ask_weekend__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：還沒有安排 終於可以放空一下
- 2. 問下去：週六想睡到自然醒 晚上去吃好吃的 週日再看心情 你週末有想去哪嗎
- 3. 問下去：還沒想到 不過週末這種時候最適合隨便走走 遇到什麼就玩什麼 你有想到什麼好玩的嗎

### r4_ask_job_opinion__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：我會留著 同事人好真的很難得 薪水之後還能談 人不對的話換到哪都累 不過如果＿＿的話 我就會直接走
- 2. tension：我大概會先留著 畢竟每天上班有人陪你吐槽 比多幾千塊薪水值錢多了 除非新公司開的價錢多到我可以請同事全部吃一輪 那我就考慮看看
- 3. 問下去：我會偏向留下來 同事好是很難換到的東西 薪水還有機會慢慢談 不過最後還是看你自己的感覺 你是覺得哪裡卡住才開始想換的？

### r4_ask_job_opinion__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：我應該會先留著 同事人好很難得 薪水之後還能慢慢談 但待不開心的地方換了也補不回來 不過你要是已經有很想去的方向 那就另當別論 你自己的感覺比較準
- 2. 問下去：我會偏向留下來 每天相處的人好真的差很多 不過想換應該也是有個原因吧 是卡在哪一塊？
- 3. 問下去：看那個新機會值不值得賭吧 如果是做的事真的有興趣 我會去試試看 薪水普通但同事好的地方 之後也不是找不到 你最近是有看到什麼特別想去的嗎？

### r4_ask_seeking__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：對啊綠島那邊海很漂亮 看照片就感覺得到 我在這上面就是想認識聊得來的人 像＿＿這樣的 有機會的話想約出來見面聊聊看
- 2. tension：想認識會一起去綠島浮潛 還不會嫌我遊太慢的人 也不用急 先聊得來 之後找個時間見面聊聊看
- 3. 問下去：就想認識聊得來、相處起來自在的人 不用想太多 聊得開心的話 之後見面聊聊看也不錯 綠島那次最推薦的是哪裡？

### r4_ask_seeking__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：綠島漂亮欸 想認識聊得來的人 不用太刻意 先聊聊看 有機會的話見面聊更好
- 2. 問下去：綠島很讚耶 我想認識聊起來輕鬆、有自己生活的人 不用先設定什麼樣子 聊得來最重要 去年去綠島有去浮潛嗎？
- 3. 問下去：綠島看起來很舒服 我就是想認識聊得來、相處不累的人 不急著承諾什麼 先聊著看有沒有火花 你在上面是怎麼想的

### r4_ask_movie__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：週末在家看的話 我會挑節奏輕鬆、不用太動腦的 像喜劇或溫暖一點的片 看完心情會比較好
- 2. tension：週末在家看電影這種事 最重要的是不要挑到看一半想睡的 我的建議是選一部不會讓你邊看邊滑手機的
- 3. 問下去：如果是週末窩在家 我會推薦選劇情緊湊、兩小時內結束的片 看完剛好還有時間做別的事 你比較想看輕鬆的還是燒腦的？

### r4_ask_movie__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：週末在家看的話 我會推《沙丘》第二集 片長夠久 窩在沙發上剛好
- 2. 問下去：如果想輕鬆一點 我會挑《周處除三害》 節奏很快 看完還會想跟人聊 你週末想看比較放鬆的還是比較燒腦的？
- 3. 問下去：在家看電影我覺得最適合《讓子彈飛》 台詞多又好笑 邊看邊吃東西也不會漏掉劇情

### r4_sweet_miss__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：我也想你 剛開完會看到你這句瞬間有電了
- 2. accept：被你這句一說 累都散掉一半了
- 3. 問下去：有你這聲辛苦了 會開再久都值得了 ／ 你今天忙不忙？
- 4. 停在這：收到你的心疼了 現在整個人軟下來了

### r4_sweet_miss__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：寶貝我也想你 剛開完會一看到你這句 整個人都軟了
- 2. 停在這：我也想你 這時候最想被你抱一下

### r4_sweet_cook__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. 停在這：這麼好吃的 只給我吃就對了🤭
- 2. 說他的：被你這樣獨家招待 我是不是該好好珍惜這個待遇
- 3. 停在這：那我可要把盤子吃得乾乾淨淨 不讓別人有機會

### r4_sweet_cook__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：那我今天的晚餐算是專屬待遇了🤭
- 2. 停在這：這樣說我會想天天被你餵

### r4_praise_jacket__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：哈哈謝啦 新外套今天第一次穿 被你這樣說更值得了
- 2. tension：看來這件外套今天有上班 限動一發就被你抓到了
- 3. 停在這：謝謝～你眼光應該不錯

### r4_praise_jacket__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：哈哈 新外套穿出門就被誇 值得了
- 2. 停在這：謝啦 你眼光也不錯嘛
- 3. 停在這：哈哈 那這件以後常穿了

### r4_stay_up__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：好啊 那我再撐一下 我本來是真的準備要睡了
- 2. 停在這：被你這樣說 好像不能睡了 再聊一下
- 3. 兩個人：好 那就再聊一下 今天先陪你晚一點睡

### r4_stay_up__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：好啦 我再陪你聊一下 睡覺先放一邊
- 2. 停在這：被你這樣一說 我好像也沒那麼想睡了
- 3. 兩個人：好啊 那我們就聊到有睡意為止

### r4_sticker_praise__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：被主管稱讚心情整個好起來 被你這樣誇更開心
- 2. 停在這：被你這麼一說 今天整個圓滿了 你今天有什麼讓你開心的事嗎？
- 3. 停在這：哈哈謝謝 這個抱抱我收到了

### r4_sticker_praise__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：哈哈謝謝 被主管這樣講今天整個心情都好
- 2. 停在這：被你這樣一說 感覺今天又更圓滿了一點
- 3. 停在這：你的小狗抱抱我收到了 開心度直接加倍

### r4_burst_day__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：辛苦了 終於能躺平了 那家咖哩應該有幫你撐過下午的會
- 2. resonate：能在擠爆的捷運跟開會之後躺平 還有一頓好吃的咖哩墊底 這一天算賺回來了
- 3. tension：早上捷運、下午開會 中間靠一碗咖哩撐著 今天的主線劇情就是咖哩吧
- 4. 問下去：躺平的時間到了 好好放空吧 那家咖哩是什麼口味的？
- 5. 停在這：辛苦啦 今天先好好躺平

### r4_burst_day__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：辛苦了 被擠完又開會 這時候躺平最應該 至少中午那碗咖哩有撐住這一天
- 2. 停在這：這種日子本來就該好好躺平 今晚什麼都不用管
- 3. 停在這：躺平辛苦啦 今天這樣跑完真的值得好好放空一下

### r4_cat_cable__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：耳機線被咬斷 牠還一臉無辜 這也太會了
- 2. tension：咬完線還擺出那種表情 牠根本是慣犯 而且很清楚自己有多可愛
- 3. 問下去：哇牠這招也太狠 直接斷線 是耳機線整條都報廢了嗎
- 4. 兩個人：牠大概覺得線比音樂好玩 這種事看牠那個表情也氣不起來
- 5. 停在這：咬斷還一臉無辜 這也太好笑了

### r4_cat_cable__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：哈哈哈耳機線也太慘 牠那個無辜的表情根本是慣犯
- 2. 問下去：哈哈牠這是蓄意破壞吧 還一臉無辜 那條耳機線是整條斷掉 還是只咬到一小段？
- 3. 停在這：耳機線被咬斷還被那種眼神看 根本氣不起來吧

### r4_flat_cake__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：第一次就做出能吃的蛋糕 已經很厲害了 平的也算一種風格
- 2. resonate：第一次自己做就能吃得下去 這個很加分欸 平的但味道還行 等於成功了一大半
- 3. tension：平的蛋糕 聽起來是蛋糕界的極簡主義 不走蓬鬆路線 走實力派
- 4. 問下去：平的但好吃 這個組合我可以接受 你是做哪一種口味的？
- 5. 停在這：平的也沒關係 好吃最重要 第一次這樣很不錯了

### r4_flat_cake__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：第一次就自己動手 已經很有勇氣了 平的蛋糕也算是你的首作
- 2. resonate：第一次做就能烤到好吃 很厲害欸 平平的也有種樸實的可愛
- 3. 問下去：平的也算蛋糕界的極簡風啊 好吃最重要 是少了什麼步驟嗎？
- 4. 停在這：平的但好吃 這樣就及格了 第一次這樣很不錯

### r4_morning_run__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：開始晨跑也太強了 三公里腿痠很正常
- 2. resonate：晨跑才開始就跑三公里 很有行動力欸 腿痠就是有認真跑的證明
- 3. tension：才剛開始晨跑就三公里 腿現在應該在抗議 想罷工了吧
- 4. 問下去：晨跑很不錯欸 三公里對剛開始的人來說很夠了 通常都幾點起床去跑？
- 5. 停在這：開始晨跑很棒 腿痠就先讓它休息一下

### r4_morning_run__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：開始晨跑就很厲害了 第一次就三公里 腿會痠很正常
- 2. resonate：早起就開跑 還一口氣三公里 這個開頭很漂亮 腿痠是剛開始才有的 撐過去會越跑越順
- 3. 停在這：三公里欸 腿痠也是應該的 今天可以讓腿休息一下

### r4_coffee_machine__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：新咖啡機一來全辦公室都動起來 這排隊的陣仗有點可愛
- 2. 停在這：辦公室新玩具上線 今天大家的工作效率應該會先掉一半
- 3. 停在這：能讓整間辦公室排隊的咖啡機 我開始好奇它煮出來的味道了

### r4_coffee_machine__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：新咖啡機這種東西 一來整層樓的人都變得特別有精神
- 2. 停在這：全辦公室排隊 這陣仗聽起來比咖啡本身還好看
- 3. 停在這：新機器的前三天最熱鬧 我賭排隊的人裡一半只是想按按看那些按鈕

### r4_ctrl_tease__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. accept：對啊 昨天看到那段整個破防
- 2. tension：被你發現了 我看劇都要先把衛生紙放旁邊
- 3. 停在這：哈哈 我自己也覺得有點誇張

### r4_ctrl_tease__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. accept：對啊 昨天那集真的沒忍住
- 2. tension：你這樣說 好像我每天都在哭 其實只是昨天那集剛好太狠
- 3. 停在這：哈哈對 我看劇很容易投入

### r4_ctrl_bad_mood__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. 站她那邊：退三次也太誇張了吧 是報告有問題還是主管在刁難 換我也想直接遞辭呈 ／ 先別辭 但罵兩句出出氣絕對值得
- 2. 停在這：被退三次誰受得了 想辭職很正常啊 今天先讓自己喘口氣

### r4_ctrl_bad_mood__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. 站她那邊：退三次也太誇張了吧 到底是多難搞的主管 這種時候想辭職超合理的
- 2. 停在這：三次欸 換我也想直接把電腦蓋起來走人

### r4_ctrl_cold__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（hold）

### r4_ctrl_cold__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（hold）

### r4_real_invite__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped__2（send）
- 1. push：週六有空 那就週六晚上去看那部恐怖片 時間我來訂 晚點跟你說場次
- 2. 問下去：週六有空 那天我可以＿＿ 你想看哪個時段的場次？
- 3. accept：週六有空啊 那部恐怖片我就是想找人一起看 那天晚上我下班後直接過去 不會遲到
- 4. tension：週六有空 恐怖片這種東西就是要有人一起看才好玩 到時候要是你被嚇到抓我 我會假裝沒發現

### r4_real_invite__awkward_fix+ask_budget+no_auto_seed+writer_tidy+writer_scoped+joke_gate+open_window_strict+sweet_two+writer_tidy2__2（send）
- 1. push：週六可以 那就週六一起去看 場次我來挑 晚一點的場你覺得怎麼樣
- 2. 問下去：有空啊 週六一起去看吧 這種片就是要在大銀幕看才過癮
- 3. accept：週六有空 那就一起去看這部吧
