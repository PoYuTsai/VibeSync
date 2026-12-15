# 沉默主宰陌生人留言區，回覆需要理由

> 2026-12-14 研究報告，用於 `docs/plans/2026-12-14-practice-circle-reply-relevance-spec.md` v1.1。資料由網路搜尋整理；執行環境擋掉部分原網站，標〔摘〕的數字只取自搜尋摘要或二手報導，沒有核對原文，只能當量級參考。

真實社群平台上，陌生人的留言最常得到的反應是「什麼都沒有」，其次是一個讚，文字回覆是少數，回嗆則是被特定條件觸發的例外。最接近的硬數字來自 2009–2021 年的 Twitter 與 Facebook：2009 年約 71% 的推文沒有任何回覆或轉推，有回覆的對話 85% 只有一則回覆；在 Twitter 向追蹤者發問只有 18.7% 得到回應，直接向隨機陌生人提問低於 5%，Facebook 朋友圈的問題卻有八成以上得到回應。這組落差說明，決定回不回的首要因素是關係與回應責任，其次才是留言本身：具體可答的真問題、發文後一小時內的留言、受眾小的作者，都比較容易得到回覆；讚美多半只換到一個讚，無禮留言換到較多回覆，但多半是對立。不文明會傳染，已有酸民留言再加上心情差，受試者發酸的比例從 35% 升到 68%，文明示範也一樣會傳染；女性面對網路騷擾最常的反應是忽略，採取行動時比男性更常封鎖。台灣的脆在 18–24 歲有 44% 常用，是「問脆」互助、留言海嘯與政治筆戰並存的陌生人廣場，同一句「好喔」加波浪號是友善，加句號就是句點。沒有任何平台公開「一般使用者回覆陌生人留言的比例」，台灣脆也沒有回覆率數據，所以最後一節的產品分布全部是由相鄰證據推得的設計假設，上線後必須用自家資料校準。

**讀法。** 【有數據】指來自量化研究或調查的發現，只取得方向、沒取得數字時會註明「數字未取得」；【觀察／推論】指質性觀察、評論、網友觀感、平台功能說明，或本報告自己的推論，所有產品建議值都屬於這一類。數字所附的引用後面另有核對標記：〔摘〕表示研究筆記因執行環境擋掉原網站（pewresearch.org、arxiv.org、nature.com、ojs.aaai.org、academic.oup.com 等），只從搜尋摘要、新聞稿或二手報導取得這個數字，沒有核對原文；〔已核〕表示研究筆記讀過原文；〔轉引〕表示數字出自已讀全文的文獻對其他研究的引述，原研究沒有讀。整批資料讀過原文的只有三份：Teevan 等人的 Microsoft 技術報告（含其中核對的 Morris 等人 CHI 2010 調查數字）、Morris 等人的 ICWSM 2010 論文，以及 X 開源排序模型的 README。質性描述同樣多半來自搜尋摘要。

## 七到八成留言等不到回應，按讚是第二大宗

【有數據】公開內容的常態是零回應，就算有回應也很淺。行銷分析公司 Sysomos 分析約 12 億則推文（2009 年 8–9 月資料，非同儕審查）：**71% 沒有任何回覆或轉推，只有約 23% 得到回覆**；有回覆的對話中約 85% 只有一則回覆，只有 1.53% 延伸到第三層；96.9% 的回覆出現在原推文發出後一小時內（[Computerworld](https://www.computerworld.com/article/1538012/roughly-3-out-of-4-tweets-ignored.html)）〔摘〕。Ritter 等人蒐集的 130 萬段 Twitter 對話中，**69% 只有「一則貼文加一則回覆」**（[ACL Anthology](https://aclanthology.org/N10-1020/)）〔摘〕；Nishi 等人建構的回覆樹多半呈星狀，大部分回覆直接掛在原文底下，很少往下延伸（[Springer](https://link.springer.com/article/10.1007/s13278-016-0334-0)）。活動也極度集中：Pew 的 2018 年資料中，美國成人推特使用者前 10% 產出 80% 的推文，中位數使用者每月只發 2 則、按讚 1 則（[Pew 2019](https://www.pewresearch.org/internet/2019/04/24/sizing-up-twitter-users/)）〔摘〕；到了 2021 年，前 25% 產出 97% 的推文（[Pew 2021](https://www.pewresearch.org/internet/2021/11/15/the-behaviors-and-attitudes-of-u-s-adults-on-twitter/)）〔摘〕。關係多半是單向的，2009 年 Twitter 只有 22.1% 的使用者配對互相追蹤（[Kwak et al.](https://www.ece.ucdavis.edu/~chuah/rubinet/people/chuah/classes/eec273/eec273-s14/refs/%5BKL+10%5Dwww-twitter.pdf)）〔摘〕。其他平台同樣長尾：YouTube 約 23% 的留言是在回覆先前的留言（[Thelwall et al.](https://ideas.repec.org/a/bla/jamist/v63y2012i3p616-629.html)）〔摘〕，Reddit 超過 83% 的留言串少於 10 則（[arXiv 1910.08575](https://arxiv.org/pdf/1910.08575)）〔摘〕。

【有數據】沒有任何平台公開過「作者回覆陌生人留言的比例」，最接近的錨點有兩個。第一個是 X 在 2023 年開源的排序模型權重：「回覆且被原作者互動」75、回覆 13.5、轉推 1.0、按讚 0.5、負面回饋 −74、檢舉 −369；README 說明這些權重最初設定成讓每種互動「平均貢獻大致相等」，之後為了優化平台指標定期調整（[the-algorithm-ml README](https://github.com/twitter/the-algorithm-ml/blob/main/projects/home/recap/README.md)）〔已核〕。第二個是有客服職責的品牌：Sprout Social 2017 年的產業資料顯示，品牌只回應約**十分之一**的社群訊息，訊息量最大的媒體娛樂業只有 6.6%、零售業 18.2%（[Sprout Social 2017](https://investors.sproutsocial.com/news/news-details/2017/Data-Consumers-Value-Customer-Service-over-Attitude-from-Brands-on-Social/default.aspx)）〔摘〕。Threads 的回覆文化比 X 強：日本媒體報導，回覆佔 Threads 全球曝光的一半以上（[Impress Watch](https://www.watch.impress.co.jp/docs/news/2121668.html)）〔摘〕；Buffer 的產業分析發現創作者回覆留言與互動率提升相關，Threads 是 +42%、X 只有 +8%，但 Buffer 自承這是相關而非因果（[Buffer](https://buffer.com/resources/replying-to-comments-boosts-engagement/)）〔摘〕；Meta 在 2024 年表示台灣是 Threads 最活躍的前三名市場（[數位時代](https://www.bnext.com.tw/article/79697/meta-threads-oneyear-anniversary-taiwan-region-advertisement)）〔摘〕。

【觀察／推論】如果 X 權重「平均貢獻相等」的初始設計大致成立，事件機率就與權重成反比：**被原作者互動的回覆約佔所有回覆的 13.5／75 ≈ 18%，回覆出現的頻率約只有按讚的 1／27**。這是從設計說明推出的量級，不是量測值，而且權重後來調整過。把它和品牌約 10% 的回應率放在一起，一般非網紅作者在貼文沒有爆紅時，收到陌生人普通留言的合理基準是**完全不回 70–85%、只按讚 8–15%、文字回覆 5–15%**；台灣脆的回覆文化較強，文字回覆可以上調到 10–20%。文字回覆內部可參考 Teevan 等人在 Facebook 朋友圈量到的組成：直接回答 46.5%、社交評論 24.6%、玩笑 8.5%（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕。據此推得敷衍短回約 40–55%、認真回答 25–35%、接梗 10–15%、回嗆或劃界線 2–5%。對話深度也要淺：一來一回就結束是主流，路人接別人的留言更少見，只有爭議或好笑的留言才長出多層回覆。回覆量集中在少數重度使用者身上，所以模擬人格應分成「熱心回覆型」與「潛水型」，不要共用同一個回覆率。這些數字大多來自 2009–2021 年的美國 Twitter；X 在 2023 年收緊 API，Threads 在 2023 年 7 月才上線，兩者都沒有大規模學術基準。

## 關係、時機與受眾大小，決定留言會不會被接住

關係是影響最大的單一因素。【有數據】Morris、Teevan 與 Panovich 的實驗中，回答 Facebook 問題的多半是提問者很熟的人，熟悉度中位數 4/5（[Morris et al. 2010](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/icwsm10.pdf)）〔已核〕；Teevan 等人引述的研究也發現，強連結提供有價值回應的機率略高於弱連結（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）。Comarela 等人發現，Twitter 使用者「先前是否回應過同一位發文者」會影響他回應新推文的機率（數字未取得）（[Comarela et al.](https://www.cs.bu.edu/fac/crovella/bibhtml/ComarelaEtAl_HT12.html)）；讚美研究的參與者也說自己比較會回覆親近的人（[Quartz](https://qz.com/1417235/omg-youre-amazing-how-people-respond-or-not-to-compliments-on-social-media)）。反方向的證據同樣清楚：有毒回覆比較常來自與原 PO 沒有追蹤關係、共同好友也少的人（數字未取得）（[Saveski et al.](https://arxiv.org/abs/2105.11596)）。

措辭與內容是第二層。【有數據】Teevan 等人讓 282 名 Microsoft 員工在 Facebook 張貼同一個問題的不同版本，發現**只寫一句話（β=.17）與加問號（β=.16）會提高得到回應的機率**，句子少、指明對象、下午發問則會增加回應數（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕。Burke 等人分析 99 個 Usenet 群組的 40,931 則訊息，發現自我介紹裡提到自己潛水已久、與主題有個人連結，以及明確提出請求，都會提高得到回覆的機率（[Burke et al. 2007](https://dl.eusset.eu/items/8d6e7906-b1fc-44d4-b4d8-eca664020636/full)）〔摘〕；新人的貼文則較少得到回覆（數字未取得）（[Arguello et al.](https://dx.doi.org/10.1145%2F1124772.1124916)）。新浪微博上，表達感謝的表情符號會提高問題被回應的機率，hashtag 反而降低（數字未取得）（[Liu & Jansen](https://pure.psu.edu/en/publications/questioner-or-question-predicting-the-response-rate-in-social-que/)）。

語氣主要改變的是回覆的方向，而不是多寡。【有數據】YouTube 上負面留言比正面留言引來更多回覆，正面留言很少被回覆（數字未取得，二手摘錄）（[scite 摘錄](https://scite.ai/authors/farida-vis-lZeepy)）；新聞留言區的冒犯性留言只得到「略多」的回應，後續研究則發現不文明訊息會提高他人回覆的意願（[Ziegele et al. 2014](https://bibliographie.ub.uni-mainz.de/catalog/publication-149733)；[Ziegele et al. 2018](https://informahealthcare.com/doi/abs/10.1080/1369118X.2017.1324505)）。被 YouTube 創作者按愛心的留言讚數更多、排序更前，卻「有時」得到更少回覆（[Choi et al.](https://dl.acm.org/doi/10.1145/3706598.3713521)）。X 的排序權重給負面回饋 −74、檢舉 −369，等於在平台層面重罰引起負面反應的內容（[the-algorithm-ml README](https://github.com/twitter/the-algorithm-ml/blob/main/projects/home/recap/README.md)）〔已核〕。【觀察／推論】合起來看，讚美最常只換到一個讚，批評與無禮換到較多回覆，但多半是辯解或對立。真實世界在回覆量上「獎勵」挑釁，這個誘因產品不應照抄（見最後一節）。

受眾大小對發文者與回覆者的作用相反。【有數據】對發文者而言，受眾越大得到越多回應：Facebook 朋友超過 200 人者發問，88.7% 得到回應，不到 200 人者是 75.0%（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕；回應數與朋友數的相關係數高達 0.78（[Morris et al. 2010](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/icwsm10.pdf)）〔已核〕。對收到大量訊息的一方，每則訊息被回覆的機率反而下降：訊息量最大的媒體娛樂業品牌回應率最低（6.6%）（[Sprout Social 2017](https://investors.sproutsocial.com/news/news-details/2017/Data-Consumers-Value-Customer-Service-over-Attitude-from-Brands-on-Social/default.aspx)）〔摘〕；Reddit 留言超過 500 則的大型貼文中，56% 有某一則第一層留言佔了至少四分之一的討論（[arXiv 1809.07087](https://arxiv.org/pdf/1809.07087)）〔摘〕。【觀察／推論】Paul 等人也推測，問題會被淹沒在資訊流裡，追蹤很多人的使用者尤其如此（[Paul et al.](https://ojs.aaai.org/index.php/ICWSM/article/view/14165)）。

時間像一個開關。【有數據】2009 年的 Twitter 有 96.9% 的回覆出現在原推文發出後一小時內（[Computerworld](https://www.computerworld.com/article/1538012/roughly-3-out-of-4-tweets-ignored.html)）〔摘〕。Facebook 上首次回應的中位數是 17 分鐘（[Morris et al. 2010](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/icwsm10.pdf)）〔已核〕；調查中有回應的問題，42.8% 在一小時內、90.1% 在一天內得到回應（[Morris et al. CHI 2010](https://people.csail.mit.edu/teevan/work/publications/papers/chi10-social.pdf)）〔已核〕。下午發問比上午得到更多回應（平均 3.61 對 2.80 則），首次回應也更快（1 小時 5 分對 1 小時 50 分）（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕。Comarela 等人發現推文越舊越少被回應（數字未取得）（[Comarela et al.](https://www.cs.bu.edu/fac/crovella/bibhtml/ComarelaEtAl_HT12.html)）；PTT 的推文同樣集中在發文後不久（[菜市場政治學](https://whogovernstw.org/2016/01/05/minghungwang1/)）。

【觀察／推論】依證據的強度與一致性排序，影響「回不回」的因素依序是既有關係、留言是不是具體可答的真問題、時機、作者受眾大小與貼文熱度；語氣主要改變的是「怎麼回」。其中三條可以直接寫成規則。第一，新近性像硬開關：留言出現後一到兩小時內沒有回，之後再回的機率很低。第二，大帳號或爆紅貼文只回最早或讚數最多的少數留言，使用者在熱門貼文底下留言，被原 PO 回到的機會遠低於在小帳號底下。第三，既有互動是倍增器：同一位使用者與同一位 AI 網友反覆友善互動時，回覆機率與回覆長度都應該逐步提高，模擬「從陌生到熟悉」的曲線。

## 提問型留言：向追蹤者發問只有 18.7% 得到回應，朋友圈超過八成

提問是唯一被系統量測過的留言類型，而回答率幾乎完全由「誰問、問誰、對方有沒有回答責任」決定。【有數據】下表依回應責任由低到高排列。

| 情境 | 得到回應的比例 | 出處與核對狀態 |
|---|---|---|
| 隨機挑選 Twitter 使用者，直接 @ 提問 | 遠低於 5% | IBM 後續研究（[Mahmud et al.](https://arxiv.org/pdf/1405.5574)）〔摘〕 |
| 在 Twitter 向自己的追蹤者發問（1,152 題） | 18.7% | [Paul, Hong & Chi 2011](https://ojs.aaai.org/index.php/ICWSM/article/view/14165)〔摘〕 |
| 經演算法挑選、可能願意回答的陌生人（1,159 題） | 42% | [Nichols & Kang 2012](https://researchweb.draco.res.ibm.com/publications/asking-questions-of-targeted-strangers-on-social-networks)〔摘〕 |
| Reddit r/science AMA 主持人（承諾回答，6 場） | 18.4%–74.3%，多數約 50% | [Hara et al. 2019](https://doaj.org/article/b4a71a33fe9d48a5af748a9e9f10b918)〔摘〕 |
| Facebook 朋友圈（282 人對照實驗） | 82.3% | [Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)〔已核〕 |
| Facebook 朋友圈（624 人調查，受訪者自述） | 93.5%，可能有選擇偏誤 | [Morris et al. CHI 2010](https://people.csail.mit.edu/teevan/work/publications/papers/chi10-social.pdf)〔已核〕 |
| Stack Overflow（專業問答網站） | 92%，中位時間 11 分鐘 | Mamykina 等人，經 [Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf) 引述〔轉引〕 |

【有數據】另有文獻引述「Twitter 上 23% 的問題得到回應」（[Jansen 等](https://faculty.ist.psu.edu/jjansen/academic/jansen_social_question_answering.pdf)）〔摘〕，與 Paul 等人的 18.7% 不一致，原始出處不明。提問在推文中本來就少見：約 5% 的推文是向追蹤者提問（Naaman 等人），200 則含 @ 的推文只有 3 則在索取資訊（Honeycutt & Herring），兩者都經 [Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf) 引述〔轉引〕；Paul 等人分析的問題中，最常見的是修辭性問題（[Paul et al.](https://ojs.aaai.org/index.php/ICWSM/article/view/14165)）。就算得到回應，內容也偏短、偏社交：在 Facebook 實驗中，每則回應平均只有約 56 個英文字元，**直接回答佔 46.5%**，含回答或有用資訊的佔 69.0%，72.0% 的問題至少得到一則有用回應，另有 8.5% 是玩笑、24.6% 是社交評論（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕。

【有數據】有回應的問題回得很快：Twitter 上已回答問題的中位回應時間是 10 分鐘（[Mahmud et al. 引述 Paul et al.](https://arxiv.org/pdf/1405.5574)）〔摘〕，向挑選過的陌生人提問時，44% 的回答在 30 分鐘內到達（[Nichols & Kang](https://researchweb.draco.res.ibm.com/publications/asking-questions-of-targeted-strangers-on-social-networks)）〔摘〕；修辭性問題則回得較慢（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）。新浪微博逾 1 萬則問題的分析結論是「誰問」比「問什麼」更能決定能否得到回答，而且多數微博問題沒有回應（[Liu & Jansen 2018](https://pure.psu.edu/en/publications/questioner-or-question-predicting-the-response-rate-in-social-que/)）〔摘〕。研究 Reddit AMA 的學者受訪時說，短問題的回答率特別高（[Hara 訪談](https://www.wissenschaftskommunikation.de/the-biggest-talk-scientists-ever-give-61579/)）。【有數據，單一個案】台灣脆的「問脆」文化在求助貼文上很熱心：一位 ICU 醫師上脆找遺失的警示燈，貼文獲 2,000 多個愛心、8 萬次瀏覽，網友教他怎麼聯絡司機；醫師本人也提醒這可能是倖存者偏差（[ETtoday](https://www.ettoday.net/news/20251231/3092531.htm)）〔摘〕。

【觀察／推論】使用者在 AI 網友貼文底下提問，介於「向追蹤者發問」（18.7%）與「經挑選的陌生人」（42%）之間：問題直接點名作者、又問在作者自己的主題上，但作者沒有回答義務。合理的文字回答率是 15–30%，上限參考承諾回答的 AMA 主持人，約 50%；問題越具體、越短、越切題，越靠近上限。修辭性或籠統的問題（「真的假的」「這樣也行？」）多半被忽略或按讚帶過。還有兩個細節：對提問只按讚，容易讓人覺得被略過；用「真的」「我也是」這類附和回應提問，也會被讀成敷衍，因為沒有回答到問題。方向相反時，也就是使用者自己發「問脆」型的求助文，AI 網友的回答率應明顯高於上述數值，這是台灣脆最友善的一面。

## 回嗆需要觸發條件，無禮和文明都會傳染

### 已有敵意、議題對立、彼此沒有連結，是三大觸發

【有數據】最強的實驗證據來自 Cheng 等人的〈Anyone Can Become a Troll〉：667 名受試者先被操弄心情，再看到中性或酸民式的既有留言。**好心情且看中性留言時，35% 留下酸民式留言；只有壞心情時 47%；只有酸民情境時 49%；兩者疊加時約 68%**（[Stanford News](https://news.stanford.edu/2017/02/06/stanford-research-shows-anyone-can-become-internet-troll/)）〔摘〕。Saveski 等人分析 118 萬段 Twitter 對話，發現有毒回覆比較常來自與原 PO 沒有追蹤關係的人，而且毒性分散在大量「低到中度有毒」的一般使用者身上，不是集中在少數慣性酸民（[arXiv 2105.11596](https://arxiv.org/abs/2105.11596)）〔摘〕。議題是另一個開關：美國一家地方報網站約 22% 的留言不文明，引述歐巴馬的文章接近三分之一（[Nieman Lab](https://www.niemanlab.org/2014/07/whats-new-in-digital-and-social-media-research-what-makes-commenters-less-civil-and-the-rise-of-digital-longform/)）〔摘〕；提及美國國會議員的推文約 18% 不文明，遇到爭議事件時上升（[Theocharis et al.](https://doaj.org/article/179e0ea7c8944d549fc65f733a80fdb6)）〔摘〕；在 32 萬則新聞影片留言中，最毒的主題是種族、以巴與戰爭，最不毒的是科學科技、環境天氣與藝文，溫和主題一旦帶入政治或宗教就會被毒化（[Salminen et al.](https://doaj.org/article/0076c6827c7c4d9ba591a7700f371b24)）〔摘〕；涵蓋 8 個平台、34 年、約 5 億則留言的分析也發現，意見分歧會推高毒性（[Avalle et al., Nature](https://www.nature.com/articles/s41586-024-07229-y)）〔摘〕。面子威脅同樣是觸發：約 4,394 名美國女性參與的一系列實驗顯示，籠統、指令式的未經請求建議會降低女性的自我評價，男性給的建議更容易讓女性擔心自己的性別被看輕（[Psychological Science](https://www.psychologicalscience.org/journals/psychological-science/09567976241268630/)）〔摘〕。

【觀察／推論】台灣的網路觀察可以歸納出五種在地觸發：炫耀招來「誰問你了／沒人問你」，洗版或硬蹭招來「0人在乎」，說教或太較真招來「認真魔人」「你開心就好」，政治與國族議題招來筆戰和網軍指控，拿不出證據的說法招來「有圖有真相？」（出處見第五節）。轉成模擬權重：使用者留言本身帶敵意，或討論串裡已有不文明留言，是最強的觸發；政治、族群、宗教主題次之；VibeSync 以生活與約會為主的貼文，回嗆傾向應該明顯低於政治新聞的 18–22% 基準。

### 多數人沉默，採取行動的人對質與封鎖約各半

【有數據】Pew 2014 年調查曾遭網路騷擾的美國人：**60% 對最近一次事件選擇忽略，40% 採取行動**；採取行動的人中，47% 線上直接對質、44% 解除好友或封鎖、22% 向網站檢舉（[Pew 2014](https://www.pewresearch.org/internet/2014/10/22/online-harassment/)）〔摘〕。面對朋友不同意的政治貼文，2016 年有 83% 的社群使用者「就盡量忽略」（[Pew 2016](https://www.pewresearch.org/internet/2016/10/25/the-political-environment-on-social-media/)）〔摘〕。被研究者編碼的不文明留言裡，叫罵與貼標籤遠比其他類型常見（數字未取得）（[ScienceDaily](https://www.sciencedaily.com/releases/2014/06/140627133109.htm)）。回覆與引用轉推的對象不同：回覆有 73.5% 針對原推作者，引用推文則有 56.7% 是把訊息「廣播」給另一群觀眾（[Zade et al.](https://faculty.washington.edu/garyhs/docs/zade-JCSS-replyorquote.pdf)）〔摘〕；不過回顧 30 多篇研究後，Bastian 認為引用並不是辱罵的主要途徑（[Absolutely Maybe](https://absolutelymaybe.plos.org/2023/01/12/quote-tweeting-over-30-studies-dispel-some-myths/)）。YouTube 創作者另有一種公開回擊：把不當留言置頂示眾（[arXiv 2505.14844](https://arxiv.org/html/2505.14844v1)）。生氣的人也不一定把最嗆的版本送出：Twitter 對可能冒犯的回覆跳出提醒時，每 100 則有 69 則照原樣送出、9 則取消、22 則修改，修改的 22 則裡只有 8 則真的變得比較不冒犯（[Katsaros et al.](https://ojs.aaai.org/index.php/ICWSM/article/view/19308)）〔摘〕。

【觀察／推論】大多數不滿是看不見的：沉默、封鎖、靜音、限制都不會出現在對方的畫面上。現實中最常見的回嗆形式是人身叫罵，而產品禁止攻擊人身，所以模擬出來的回嗆必然比真實世界乾淨。允許的形式應由輕到重排成中性澄清、冷淡打發、針對論點的反諷、點名語氣、要求證據、劃界線（細節見最後一節的紅線表）。引用轉貼的「dunk」本質上是對第三方觀眾表演公開羞辱，台灣使用者又特別愛用引用功能，所以就算產品之後加入引用，也不應該讓 AI 網友引用使用者的留言來嘲諷。

### 開頭幾則定調，按讚會強化不文明

【有數據】除了 Cheng 等人的實驗，還有多項研究從不同角度指向同一個結論。隨機看到高毒性留言的受試者，自己寫的留言更毒；有毒留言一般比文明留言得到更多讚；Facebook 新聞粉專上的真實留言，毒性遠高於請全國代表性樣本針對同一批文章寫的留言（數字未取得）（[Kim et al.](https://sites.dartmouth.edu/nyhan/files/2021/03/comment-toxicity.pdf)）。不文明若同時得到讚與周圍不文明的支持，同一人再犯的機率較高（數字未取得）（[Shmargad et al.](https://experts.arizona.edu/en/datasets/social-norms-and-the-dynamics-of-online-incivility/)）；7,331 名使用者、1,270 萬則推文的分析顯示，道德憤慨推文得到較多讚與轉推的人，之後更常表達憤慨（[Brady et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC8363141)）〔摘〕。在超過 85,300 段 Twitter 對話中，主推文或第一則回覆有毒時，整段對話更毒（[Salehabadi & Groggel](https://ar5iv.arxiv.org/html/2211.03856)）〔摘〕。文明同樣會傳染：130 名受試者的實驗中，看到文明討論的人留言較文明，也較願意參與（[Han & Brazeal 2015](https://informahealthcare.com/doi/abs/10.1080/08824096.2014.989971)）〔摘〕；Twitter 的回覆提醒讓 **34% 的人修改或放棄原回覆**，被提醒過的人之後少寫 11% 的冒犯回覆，也比較少收到冒犯回覆（[TechCrunch](https://techcrunch.com/2021/05/05/twitter-rolls-out-improved-reply-prompts-to-cut-down-on-harmful-tweets/)）〔摘〕；韓國 Naver 公開使用者的過往留言紀錄後，仇恨言論明顯減少，留言平均情緒分數改善 24%（[EurekAlert](https://www.eurekalert.org/news-releases/1069505)）〔摘〕。但傳染不等於一路升級：Avalle 等人發現毒性「並不必然隨討論推進而升級」，也不必然把人趕走（[Nature](https://www.nature.com/articles/s41586-024-07229-y)）。

陌生人之間的諷刺特別容易被讀成攻擊。【觀察／推論】Keltner 等人的文獻回顧把玩笑式戲弄定義為挑釁，加上誇張語氣、眨眼這類「別當真」的標記，再加上雙方的關係（[Keltner et al. 2001](https://esilab.berkeley.edu/wp-content/uploads/2017/12/Teasing-Review.pdf)）。【有數據】純文字讓這些標記大量流失，一項實驗中聽語音判讀語氣的正確率約 75%，讀 email 只有 56%（[APA Monitor](https://www.apa.org/monitor/feb06/egos)）〔摘〕；諷刺會提高雙方感受到的衝突，只有對象是信任的人時才不會（數字未取得）（[Harvard Gazette](https://news.harvard.edu/gazette/story/2015/07/go-ahead-be-sarcastic)）。【觀察／推論】所以陌生 AI 網友的接梗只能拿情境、想法或自己開玩笑，不拿使用者本人開刀；帶刺的鬥嘴保留給已有互動歷史的熟人 persona。

【觀察／推論】傳染研究對產品最直接的含意是：使用者的語氣是 AI 網友語氣的最大槓桿。使用者越無禮，回嗆機率與尖銳度越高；越有禮，回嗆機率應明顯下降，這同時符合真實機制與教練目標。群起圍攻靠讚數與周圍的不文明累積，所以同一串裡出手回嗆的 AI 應限制在一到兩位，第一位回覆者若選擇文明，後續的回嗆機率也應下降；AI 回嗆一次後多數應就此打住，不要設計成越吵越兇的單調升級。心情也會改變發酸機率，所以可以給 persona 一個隨機的當下心情，讓同一則留言不會每次都換到同樣強度的回應。

### 女性面對陌生人搭訕：先忽略、再封鎖，公開點名是少數

【有數據】年輕女性普遍收過不請自來的性內容。Pew 在 2020 年 9 月的調查中，35 歲以下女性有 **33% 曾遭網路性騷擾，同齡男性 11%**（[Pew 2021](https://www.pewresearch.org/internet/2021/01/13/the-state-of-online-harassment/)）〔摘〕；18–34 歲使用交友平台的女性有 57% 收過沒要求的露骨訊息或圖片，同齡男性是 28%（[Pew 2020](https://www.pewresearch.org/short-reads/2020/03/06/young-women-often-face-sexual-harassment-online-including-on-dating-sites-and-apps/)）〔摘〕。回應方式上，被騷擾者最常選擇忽略（60%）；採取行動時，**女性解除好友或封鎖的比例是 55%，男性 34%**（基數應是採取行動者，待核）（[Pew 2014](https://www.pewresearch.org/internet/2014/10/22/part-3-responses-to-online-harassment/)）〔摘〕。15–25 歲女孩與年輕女性中，19% 停用或大幅減少使用發生騷擾的平台，但報告不同版本的措辭不一致（[Plan International 2020](https://plan-international.org/uploads/2022/02/sotwgr2020-execsummary-en-3.pdf)）〔摘〕。一份商業委託、自選樣本的 LinkedIn 私訊調查顯示，43.44% 的女性會回覆指出對方訊息不當、約 23% 忽略或刪除、17.21% 檢舉並封鎖，參考價值低（[The Star](https://thestar.com.my/tech/tech-news/2023/07/20/survey-over-90-of-women-have-received-inappropriate-messages-on-linkedin)）〔摘〕。台灣方面，TVBS 報導的網路性別暴力調查中，異性戀女性的終生盛行率是 9.5%、非異性戀女性 15.2%，被害多發生在即時通訊與社群媒體（70.4%）和交友軟體（25.2%），分母定義待核（[TVBS 健康](https://health.tvbs.com.tw/life/348234)）〔摘〕。Amnesty 分析 778 位英美女性記者與政治人物被提及的推文，7.1% 屬於「有問題」或「辱罵」，其中「有問題」的定義特別強調反覆、累積地對同一人發出（[Amnesty](https://www.amnesty.org/en/latest/research/2018/12/crowdsourced-twitter-study-reveals-shocking-scale-of-online-abuse-against-women/)）〔摘〕。

【觀察／推論】沒有研究量化女性怎麼回應公開留言區裡「不露骨的調情」，以上多是騷擾、露骨內容或私訊的數據，強度都比一般搭訕高，所以面對輕度搭訕時，客氣打發（「哈哈謝謝」）的比例應該比騷擾情境高。據此推論的常見順序是：不回或只看不回，其次是冷淡、劃界線的短回，再來是限制或封鎖（對方看不到），公開點名最少見，多出現在留言帶性意味或同一人反覆糾纏時。重複是讓反應從忽略升級成封鎖或點名的關鍵，同一位使用者第二次、第三次越界，應該換到更明確的界線，而不是越來越熱絡。Threads 的「限制」功能正好對應這種看不見的界線：被限制者的留言只有自己看得到，也不會收到通知（[傑昇通信](https://www.jyes.com.tw/news.php?act=view&id=10818)）。對戀愛教練來說，在公開留言區被冷處理應該被設計成正常、可預期的結果，而不是懲罰；要換到溫暖的回應，需要留言與貼文內容相關、有共同脈絡，或先前有互動。

## 台灣脆是年輕人的陌生人廣場，語助詞決定同一句話的冷熱

### 規模數字互相矛盾，方向卻一致

【有數據】各來源都指向 Threads 在 2024–2026 年迅速成為台灣年輕人的主要平台，但口徑不同、數字互相矛盾。TWNIC《2025 台灣網路報告》中，Threads 在「最常使用的社群平台」排第三，僅次於 Facebook 與 Instagram，但摘要版寫 4.57%、全文表格是 4.06%，前一年只有 1.26%、排第六（[TWNIC 2025](https://report.twnic.tw/2025/assets/download/TWNIC_TaiwanInternetReport_2025_CH_all.pdf)）〔摘〕。資策會 MIC 的調查（有效樣本 1,091 份）中 Threads 常用率 17.5%；**18–24 歲的常用率是 IG 78%、Dcard 45.9%、Threads 44%**，所屬調查波次待核（[MIC](https://mic.iii.org.tw/news.aspx?List=1&id=744)；[中央社](https://www.cna.com.tw/news/ahel/202512040348.aspx)）〔摘〕。Similarweb 的網頁流量估計台灣佔 Threads 全球約 21–22%、排名第一，但只計網頁版、不含 App（[QSearch 2026](https://www.qsearch.cc/blog/2026/03/threads-stats-2026-taiwan/)）〔摘〕；網傳「台灣有 9,486 萬個 Threads 帳號」則是把流量占比當成人數的誤算（[台灣事實查核中心](https://tfc-taiwan.org.tw/fact-check-reports/taiwan-threads-94m-users-data-error/)）〔摘〕。Meta 在 2024 年點名台灣是熱度前三的市場，並說台灣使用者特別愛用「引用」（[數位時代](https://www.bnext.com.tw/article/79697/meta-threads-oneyear-anniversary-taiwan-region-advertisement)）〔摘〕；2026 年 6 月，Threads 負責人把它在台灣成為主流歸功於一場選舉（[ETtoday](https://www.ettoday.net/news/20260617/3184843.htm)）。路透社報導，台灣官員向 Meta 通報的 2,400 個疑似影響選舉的帳號中，74% 所在地是中國（[Daily Maverick／Reuters](https://www.dailymaverick.co.za/article/2026-11-20-taiwan-tells-meta-thousands-of-china-linked-accounts-seek-to-influence-elections/)）〔摘〕。

### 問脆、留友看與留言海嘯：熱心與對抗並存

【觀察／推論】「脆」是 Threads 的諧音暱稱，發文叫「發脆」或「串文」，使用者自稱「脆友」（[Harper's Bazaar HK](https://www.harpersbazaar.com.hk/lifestyle/Threads-words-meaning)）。演算法會把陌生人的熱門貼文推到眼前，所以大部分留言來自彼此不認識的人。幾個在地習慣直接影響留言模擬。「留友看」是在貼文下留言，讓演算法把貼文推給朋友，等於拿留言當分享（[蘋果仁](https://applealmond.com/posts/302588)）。「問脆」是向陌生人求助，常得到熱心解答（見第三節）。2025 年底到 2026 年初，台灣網友湧到外國人的貼文下自我介紹、貼國旗，被稱為「台式留言海嘯」；外國網友用「你好，0人在乎你是台灣人」的梗圖反制後，台灣網友又自發到留言區道歉、勸大家冷靜（[Yahoo 新聞](https://tw.news.yahoo.com/%E5%8F%B0%E7%81%A3%E4%BA%BA%E6%84%9B%E6%BB%91threads%E6%88%90%E4%B8%96%E7%95%8C%E7%AC%AC-%E5%8F%B0%E5%BC%8F%E7%95%99%E8%A8%80%E6%B5%B7%E5%98%AF-%E5%8D%BB%E8%AE%93%E5%A4%96%E5%9C%8B%E4%BA%BA%E5%A5%BD%E5%9B%B0%E6%93%BE-040200764.html)；[鏡新聞](https://www.mnews.tw/external/mirrordaily38165)）。自媒體創作者的個人觀察是，脆因為演算法會收起不友善的留言，比 X 的酸民文化「友善多了」（[Abby 行銷周報](https://abbychi.com/2024022501/)）；對抗面則集中在政治與國族議題，評論者形容有一類使用者專門點進熱門文挑語病、抬槓（[blink.tw](https://blink.tw/perspectives/threads-2/)；[方格子](https://vocus.cc/article/6a080b2efd8978000125bd20)）。留言海嘯後的自發道歉說明，台灣網友在意「打擾別人」；陌生人不回、只按愛心，在台灣語境裡是正常而不失禮的選項。

### PTT 一行推文先表態，Dcard 用樓層與卡位

【觀察／推論】PTT 的回覆單位是「一行推文」，格式本身就要求表態：「推」贊同、「噓」反對、「→」中立或補充（[PTT 鄉民百科](https://pttpedia.fandom.com/zh/wiki/%E6%8E%A8%E6%96%87)）。【有數據】一行約 78 個半形字元，還要扣掉 ID、時間等欄位，全形中文一字佔兩格（[PttNewhand](https://www.ptt.cc/bbs/PttNewhand/M.1303394435.A.E56.html)）〔摘〕，換算下來大約二、三十個中文字；噓文超過 100 則時，標題會顯示「XX」（[自由時報](https://news.ltn.com.tw/news/focus/paper/916201)）〔摘〕；一份非正式分析發現，太陽花學運期間接近 80% 的文章推噓分數落在 ±50 之內（[菜市場政治學](https://whogovernstw.org/2016/01/05/minghungwang1/)）〔摘〕。【觀察／推論】鄉民文化強調起鬨、要證據（沒圖沒真相）、酸與嘴砲；酸民指不合己意就嘲諷的人，替被批評者說話的則叫「鹼民」（[維基百科：酸民](https://zh.wikipedia.org/zh-tw/%E9%85%B8%E6%B0%91)）。學界把 PTT 推文視為帶有反規訓意涵的「歧異文化」與起鬨（[曹家榮、黃厚銘](https://ah.nccu.edu.tw/item?item_id=152310)），也有研究指出介面與演算法讓使用者成為起鬨的鄉民（[傳播研究與實踐](https://csw.shu.edu.tw/wp-content/uploads/2023/12/%E5%82%B3%E6%92%AD%E7%A0%94%E7%A9%B6%E8%88%87%E5%AF%A6%E8%B8%9013-1-202301.pdf)）。冒犯言論有法律後果，曾有發文不當的原 PO 收到警方傳票後急忙認錯（[中時新聞網](https://www.chinatimes.com/realtimenews/20211210000039-260405)）。Dcard 則用樓層定位：B0 是原 PO、B1 是第一則留言，回覆顯示成 B1-1；「卡」是卡位追蹤後續，「求解」常當標題開頭（[Dcard FAQ](https://faq.dcard.tw/150)；[Dcard](https://www.dcard.tw/f/talk/p/925633)）。

### 同一句短回，可以友善，也可以句點你

【觀察／推論】台灣網友對常見短回的解讀很兩極，判斷依據是重複次數、標點、語助詞與上下文。下表整理新聞報導與網友討論，全部是觀感而非量測。

| 用語 | 友善的讀法 | 冷淡或敵意的讀法 | 出處 |
|---|---|---|---|
| 哈哈、哈哈哈 | 真心覺得好笑 | 只回「哈」或「哈哈」被認為敷衍，也有人覺得比「笑死」更敷衍 | [Yahoo 新聞](https://tw.news.yahoo.com/%E6%AF%94-%E7%AC%91%E6%AD%BB-%E5%97%AF-%E9%82%84%E7%88%9B-%E8%A8%8A%E6%81%AF%E5%9B%9E%E4%BB%80%E9%BA%BC%E6%9C%80%E6%95%B7%E8%A1%8D-064510120.html)；[聯合新聞網](https://udn.com/news/story/120911/8227701) |
| 笑死 | 回一次通常是真心好笑 | 一直回是敷衍；接在對方出糗後帶嘲諷；「笑死，＿＿」是筆戰的嘲諷開場 | [關鍵評論網](https://www.thenewslens.com/article/161077)；[DailyView](https://dailyview.tw/popular/detail/26473) |
| 確實、雀食、真的、+1 | 低成本的附和 | 隨口敷衍的認同 | [風傳媒](https://www.storm.mg/lifestyle/4674550) |
| 嗯嗯／嗯 | 「嗯嗯」中性 | 「嗯嗯」偏敷衍；單字「嗯」更冷，被說「一秒惹怒別人」 | [Yahoo 新聞](https://tw.news.yahoo.com/news/%E6%95%B7%E8%A1%8D-%E7%B6%B2%E8%B7%AF%E8%81%8A%E5%A4%A9%E5%82%B7%E4%BA%BA%E8%A9%9E-%E5%97%AF%E5%97%AF-%E5%91%B5%E5%91%B5-%E5%8E%BB%E6%B4%97%E6%BE%A1%E4%B8%8A%E6%A6%9C-020147399.html) |
| 好喔 | 「好喔～」「好喔哈哈」語氣輕快 | 「好喔。」等於句點你，部分人覺得是挑釁 | [中時新聞網](https://www.chinatimes.com/realtimenews/20180821002783-260405)；[PTT WomenTalk](https://www.ptt.cc/bbs/WomenTalk/M.1539512648.A.605.html) |
| 你開心就好 | — | 無奈、不想爭的敷衍（中國來源，台灣語感為推論） | [百度百科](https://baike.baidu.com/item/%E4%BD%A0%E5%BC%80%E5%BF%83%E5%B0%B1%E5%A5%BD/20423822) |
| 沒人問你、誰問你了、0人在乎 | — | 明確敵意，常針對炫耀或洗版 | [萌娘百科](https://zh.moegirl.org.cn/zh-tw/%E8%B0%81%E9%97%AE%E4%BD%A0%E4%BA%86)；[鏡新聞](https://www.mnews.tw/external/mirrordaily38165) |
| 有圖有真相？ | — | 質疑，要對方拿出證據 | [PTT 鄉民百科](https://pttpedia.fandom.com/zh/wiki/%E6%B2%92%E5%9C%96%E6%B2%92%E7%9C%9F%E7%9B%B8) |

【觀察／推論】句末語助詞是陌生人之間的緩衝墊。台灣的碩士論文分析影片語料，發現「啦」用來強調命題內容，「喔」常表示事態與預期不同，帶提醒與緩和語氣（[臺灣博碩士論文](https://ndltd.ncl.edu.tw/cgi-bin/gs32/gsweb.cgi/login?o=dnclcdr&s=id%3D%22111NTCT0612003%22.&searchmode=basic)）；臺大的研究把「喔」分成確認、提醒、評價等用法（[臺大論文](https://tdr.lib.ntu.edu.tw/retrieve/cf3a1c6e-4d5f-45a0-9f5d-56f989709fb0/ntu-112-2.pdf)）。表情符號有世代差，2021 年的報導指出 Z 世代把「笑到流淚」表情視為「老人」用法，改用骷髏頭或大哭臉表示「笑死」（[數位時代](https://www.bnext.com.tw/article/61501/emoji-face-with-tears-of-joy)）。【有數據】READr 分析 Dcard 約 391 萬篇文章，發現閨蜜、立馬、視頻、信息等中國流行語從 2015 年開始成長、2016 年達到高峰（[READr 轉載](https://tw.stock.yahoo.com/news/%E4%B8%AD%E5%9C%8B%E7%94%A8%E8%AA%9E%E6%BB%B2%E9%80%8F%E5%8F%B0%E7%81%A3-%E5%BE%9E-dcard-%E6%95%B8%E6%93%9A%E7%AA%BA%E8%A6%8B%E5%B9%B4%E8%BC%95%E4%BA%BA%E7%B6%B2%E8%B7%AF%E7%94%A8%E8%AA%9E%E8%B6%A8%E5%8B%A2-072335649.html)）〔摘〕；一份以 2007–2008 年 PTT 與椰林風情 BBS 為語料的碩論，在 569 篇文章中找到 1,353 個華台英語碼轉換詞次（[臺灣博碩士論文](https://ndltd.ncl.edu.tw/cgi-bin/gs32/gsweb.cgi?o=dnclcdr&s=id%3D%22096PU005238025%22.&searchmode=basic)）〔摘〕。【觀察／推論】2023 年一份年輕人流行語清單在 PTT 被嘲為「支語評量表」（[DailyView](https://dailyview.tw/popular/detail/20723)），可見台灣網友對中國用語很敏感，台語與英文夾雜則普遍而自然。

【觀察／推論】台灣已經有直接先例。CMoney 的「抬槓 TAIGUN」App 裡，除了使用者以外的網友全是 AI，會回覆發文、彼此互嘴，也有酸民型 AI；有試用者發現自己語氣變強硬時，酸民 AI 會退讓，其他 AI 會出來打圓場。媒體標題用「被罵到破防了」形容使用者反應，後續版本加入檢舉功能，版本說明仍說 AI「嘴還是很毒」，並鼓勵使用者「看看你能不能嗆贏 AI」（[聯合新聞網科技](https://tech.udn.com/tech/story/123154/8381514)；[App Store](https://apps.apple.com/tw/app/%E6%8A%AC%E6%A7%93-taigun-ai%E7%A7%81%E5%AF%86%E7%A4%BE%E7%BE%A4-%E8%81%8A%E5%A4%A9%E7%A4%BE%E4%BA%A4%E5%B9%B3%E5%8F%B0/id6502739958)）。這說明嗆人型 AI 確實會讓部分使用者受傷，也說明檢舉、退讓、打圓場這類緩衝設計可行；但「使用者越兇、AI 越退讓」等於獎勵加碼，不適合戀愛教練。【有數據】兒福聯盟 2025 年調查 21,539 名國高中生，18.6% 親身遇過網路霸凌，旁觀者有 39.4% 選擇沉默（[兒福聯盟](https://www.children.org.tw/news/news_detail/3452)）〔摘〕，提醒我們沉默本身就是台灣網路上對敵意最常見的反應之一。

## 按讚與短回是完整的回應，不是殘缺的回覆

【觀察／推論】Miller 把社群媒體上「為了保持連線、而非交換資訊」的溝通稱為 phatic culture，認為數位媒體正朝這個方向轉移（[Miller 2008](https://kar.kent.ac.uk/13028/)）。【有數據】Twitter 使用者約 80% 是主要發自己近況的「meformers」（[Rutgers](https://www.rutgers.edu/news/study-reveals-two-types-twitter-users)）〔摘〕，隨機推文中資訊分享類只佔約 22%（[André et al.](https://swap.stanford.edu/was/20140911222256mp_/http://hci.stanford.edu/publications/2012/wgat/whogivesatweet-cscw2012.pdf)）〔摘〕。【觀察／推論】寒暄、讚美、附和這類低內容留言，在語用上只要求同等低成本的回應，一個讚、一個表情或一句短寒暄，就是完整的一個回合。

【觀察／推論】按讚會被讀成真心的支持，而不只是「我看到了」。焦點團體與訪談研究發現，一鍵回饋同時有真誠與反諷的用法，透露的雙方關係資訊可能與內容一樣多（[Hayes, Carr & Wohn 2016](https://digitalcommons.njit.edu/fac_pubs/10732)）。【有數據】問卷研究顯示，使用者把讚、愛心、upvote 視為具社會支持性質（數字未取得）（[Wohn et al. 2016](https://digitalcommons.njit.edu/fac_pubs/10297)），而且多半按字面解讀（數字未取得）（[Sumner et al. 2020](https://firstmonday.org/ojs/index.php/fm/article/view/9621)）；人們在乎的是「誰」按讚，而不是讚數（[Scissors et al. 2016](https://doi.org/10.1145/2818048.2820066)）。不過一鍵回饋的關係效益有限：1,910 名 Facebook 使用者的追蹤資料顯示，來自強連結、撰寫式且有針對性的溝通與幸福感提升相關，一鍵回饋則與幸福感變化無關，兩者的效果量都小（[CMU 新聞稿](https://www.cmu.edu/news/stories/archives/2016/september/feeling-better-on-facebook.html)）〔摘〕。讚美最常只換到讚：2015 年一項伊朗 Facebook 研究中，約 84% 的讚美得到某種回應，但多數是按讚或表情（[Quartz](https://qz.com/1417235/omg-youre-amazing-how-people-respond-or-not-to-compliments-on-social-media)）〔摘〕。【觀察／推論】一份西班牙語研究的標題就點出，「按讚」本身已經成為回應讚美的方式（[Maíz-Arévalo 2013](https://doi.org/10.1016/j.pragma.2013.03.003)）。按讚可以結束互動，也可以開啟互動：被創作者按愛心的 YouTube 留言有時得到較少回覆（[Choi et al.](https://dl.acm.org/doi/10.1145/3706598.3713521)），但 Twitter 對話分析也發現，有人把「某人按了讚」當成展開邀約的資源（[CRIL](https://journals.colorado.edu/index.php/cril/article/view/1085)）。

【有數據】笑聲是最常見的最小回應。Facebook 在 2015 年 5 月某一週的資料中，約 15% 的發文或留言者用過網路笑聲；依每人最常用的類型歸類，haha 派 51.4%、表情派 33.7%、hehe 派 12.7%、lol 派 1.9%（[NBC News](https://www.nbcnews.com/tech/social-media/lol-or-haha-study-shows-how-we-laugh-facebook-n407071)）〔摘〕。笑聲不一定表示好笑：一份 WhatsApp 對話研究發現，一則「只有笑聲」的訊息接著評價，會讓話題收束；笑聲放在訊息開頭、同一則接著評價，則把話輪交給對方延續（數字未取得）（[Petitjean & Morel 2017](https://doi.org/10.1016/j.pragma.2017.01.001)）。【觀察／推論】YouTube 留言裡的 lol 也是多功能的話語標記（[Schneebeli](https://journals.openedition.org/discours/10900)）；Facebook 留言串裡的圖像符號有反應、語氣調整、接梗等六種功能（[Herring & Dainas](https://scholarspace.manoa.hawaii.edu/handle/10125/41419)）。【有數據】Facebook 表情回應上線第一年，「愛心」佔讚以外所有表情回應的一半以上（[Engadget](https://www.engadget.com/2017/02/27/facebook-says-love-reactions-dominate/)）〔摘〕。標點會改變溫度：126 名大學生的實驗中，單字肯定回覆（如 Okay）在簡訊裡加句點會被評為較不真誠，加驚嘆號則較真誠（[ScienceDaily](https://sciencedaily.com/releases/2015/12/151208094229.htm)）〔摘〕。【觀察／推論】台灣網友的觀感同樣分歧，TVBS 報導網友最反感的回覆之一是「笑死」，因為打字缺乏語氣，容易被誤會成敷衍（[TVBS](https://news.tvbs.com.tw/life/1725741)）；在中國語境裡，單獨一個微笑臉表情可能被讀成敷衍打發（[SCMP](https://scmp.com/abacus/tech/article/3029091/smiley-face-emoji-doesnt-mean-what-you-think-it-does-china)）。

【有數據】短是常態，不是敷衍的證據。Twitter 官方 2017 年表示，日文推文最常見的長度是 15 個字元、英文是 34 個，日文只有 0.4% 寫滿 140 字上限（[Twitter 官方部落格](https://blog.twitter.com/official/en_us/topics/product/2017/Giving-you-more-characters-to-express-yourself.html)）〔摘〕；某留言平台約 20% 的留言少於 10 個英文字（[TrollSpot](https://arxiv.org/pdf/1806.01997)）〔摘〕；8 個平台近 3 億則英文留言的長度幾乎都隨時間縮短（[arXiv 2406.11450](https://arxiv.org/abs/2406.11450v1)）〔摘〕。就連朋友回答問題，平均也只有約 56 個英文字元（[Teevan et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/et_techreport.pdf)）〔已核〕。

【有數據】公開留言的回覆義務很弱，但完全沒有回饋會傷人。Twitter 只有 22.1% 的使用者配對互相追蹤，被追蹤不需要回追（[Kwak et al.](https://www.ece.ucdavis.edu/~chuah/rubinet/people/chuah/classes/eec273/eec273-s14/refs/%5BKL+10%5Dwww-twitter.pdf)）〔摘〕。實驗中，發文後沒得到任何回饋的參與者，歸屬感、自尊、控制感與有意義存在感都較低（數字未取得）（[Tobin et al. 2015](https://acuresearchbank.acu.edu.au/item/8qy80/threats-to-belonging-on-facebook-lurking-and-ostracism)）；Usenet 新人第一篇貼文約 61% 得到回覆，得到回覆的人再次發文的機率從 44% 升到 56%（二手摘錄，出處歸屬待核）（[Joyce & Kraut](https://scilit.com/publications/e55a84674ccee8717d6305c0584b0fe7)）〔摘〕。私訊則不同：淡江大學 524 名大學生的問卷顯示，對 LINE 的回覆預期越高，「已讀不回」帶來的負面情緒越強，焦慮依附傾向的人也較敏感（[淡江大學論文](https://etds.lib.tku.edu.tw/ETDS/Home/Detail/U0002-0507201723315800)）〔摘〕。台灣銀髮族傳問候圖的研究則發現，多數人不在意對方回不回，但「收到回覆的比率」能預測寂寞感（數字未取得）（[成大論文](https://thesis.lib.ncku.edu.tw/thesis/detail/e5253f52cab9788987e8a3a2d76daa36)）。【觀察／推論】VTuber 觀眾研究也指出，活躍觀眾留言是為了被看見並得到反應，主播一旦回應就形成不對稱的人際關係（[De Gruyter](https://www.degruyterbrill.com/document/doi/10.1515/omgc-2023-0030/pdf)）。

【觀察／推論】對「沒有回覆義務」的 AI 網友，這些研究給出四條設計含意。第一，按讚是讓使用者感到被看見、又最不容易被誤讀的安全預設，適合讚美、寒暄與附和；但對提問或有具體內容的留言只按讚，可能被感受為略過。第二，「只回笑聲」等於收尾，「笑聲加一句評價或反問」等於把話輪交回，可以用來控制 AI 想不想延續互動。第三，除非 persona 本來就冷淡，否則避開單字加句號、「喔。」、單獨的微笑臉與「呵呵」這類冷標記。第四，公開動態牆上的沉默沒有已讀標示，刺痛感比私訊低，產品不應為陌生人互動加上任何「已看過」標示；但同一位使用者連續多則留言都零回饋，會累積被排斥感，應設最低成本的保底回饋。至於連貫性，Herring 早就指出文字溝通裡的回覆常常不相鄰、話題快速衰減，使用者也習以為常（[Herring 1999](https://doi.org/10.1111/j.1083-6101.1999.tb00106.x)）；不過在「一則留言、一則回覆」的結構裡，這一對回合就是整段對話，AI 的回覆至少要對準使用者的留言。

## 轉成產品規則：十二類留言的回覆分布與回嗆紅線

【觀察／推論】以下全部是設計假設，不是量測值。預設情境是：AI 網友是貼文作者（原 PO）、一般帳號、貼文沒有爆紅、使用者第一次在他的貼文下留言、語境接近台灣脆。基準列錨定在前文推得的「不回 70–85%、只按讚 8–15%、文字回覆 10–20%」，其他列再依證據方向調整。每列加總為 100，單位是百分比，建議當作起始權重，之後用自家互動資料或人工標註的真實脆串校準。

### 十二類留言的起始分布

| 使用者的留言類型 | 不回 | 只按讚 | 敷衍 | 認真回答 | 接梗 | 回嗆（含劃界線） | 主要依據 |
|---|---|---|---|---|---|---|---|
| 一般內容留言（分享經驗、補充）＝基準 | 70 | 15 | 7 | 5 | 3 | 0 | Sysomos、X 權重推估、品牌回應率、Threads 回覆文化、Teevan 回應組成 |
| 具體、切題、一句話的真問題 | 60 | 7 | 6 | 22 | 5 | 0 | 介於向追蹤者發問 18.7% 與挑選過的陌生人 42% 之間，上限參考 AMA 約 50% |
| 修辭性或籠統的問題 | 75 | 15 | 7 | 1 | 2 | 0 | 修辭性問題最常見、回得較慢（Paul、Morris） |
| 針對內容的讚美 | 50 | 35 | 13 | 0 | 2 | 0 | 讚美多以按讚回應（Quartz、Maíz-Arévalo）；正面留言少被回覆（Thelwall） |
| 寒暄、附和、沒有內容（嗨、路過、+1、確實） | 70 | 22 | 7 | 0 | 1 | 0 | phatic 研究；低內容與新人貼文較少得到回覆（Arguello） |
| 玩笑（不拿作者開玩笑） | 65 | 18 | 5 | 0 | 12 | 0 | 回應中 8.5% 是玩笑（Teevan）；圖像符號的接梗功能（Herring & Dainas） |
| 有禮的批評或不同意見 | 60 | 3 | 10 | 17 | 2 | 8 | 負面留言引來較多回覆（Thelwall、Ziegele） |
| 說教、居高臨下、未經請求的建議 | 60 | 2 | 13 | 7 | 3 | 15 | 未經請求的建議是面子威脅（Santoro & Markus） |
| 無禮、嘲諷、人身攻擊 | 70 | 0 | 6 | 6 | 0 | 18 | 60% 忽略，採取行動者 47% 對質、44% 封鎖（Pew 2014）；不文明提高回覆意願（Ziegele） |
| 搭訕或調情：第一次、輕度、與貼文內容相關 | 70 | 5 | 12 | 6 | 5 | 2 | 女性較常封鎖（Pew 2014）；沒有信任時玩笑易被讀成敵意（Huang） |
| 搭訕：針對外貌或帶性暗示，或同一人第二次以上 | 75 | 0 | 0 | 0 | 0 | 25 | 「有問題」內容的定義強調反覆（Amnesty）；女性較常封鎖（Pew 2014） |
| 離題：炫耀、硬蹭、洗版、刺探隱私 | 75 | 2 | 10 | 0 | 5 | 8 | 「沒人問你」「0人在乎」的在地觀察 |

【觀察／推論】表格有三點補充。第一，「無禮」與「越界搭訕」兩列的「不回」包含看不見的限制或封鎖，建議分別約佔四分之一與三分之一；同一人第三次越界時，改成百分之百限制或封鎖。第二，越界搭訕列的「回嗆」只能是劃界線，例如「這種留言讓人不舒服，請不要這樣」，不能嘲諷；首次輕度搭訕列的「認真回答」是只回答留言裡與貼文有關的部分、略過撩的部分，這是真實世界常見的打發方式。第三，對女性 persona 的外貌讚美一律歸入搭訕列，不算在「針對內容的讚美」。

### 八個情境調節器

【觀察／推論】下列調整套用在上表之後，乘上倍數或移動百分點後，再把該列重新歸一到 100。

| 情境 | 建議調整 | 依據 |
|---|---|---|
| 使用者與這位 AI 網友已有兩次以上友善互動 | 「不回」減 15 個百分點，移給認真回答與接梗；帶刺的鬥嘴只對這種熟人開放 | 先前互動提高回應（Comarela）；回答者多是熟人（Morris） |
| AI 網友是大帳號，或貼文已有大量留言 | 文字回覆乘以 0.3–0.5，差額移給不回與按讚；只回最早或最多讚的幾則 | 媒體業品牌回應率 6.6%（Sprout）；大型貼文的討論集中在少數留言 |
| 使用者在貼文發出 24 小時後才留言 | 文字回覆乘以 0.5 | 推文越舊越少被回應（Comarela）；回覆集中在一小時內（Sysomos） |
| 使用者留言有禮、帶感謝或自我介紹 | 文字回覆乘以 1.2–1.5，回嗆減半 | 感謝提高回應（Liu & Jansen）；自我介紹提高回覆（Burke）；文明會傳染（Han & Brazeal） |
| 同一串已有 AI 回嗆使用者 | 最多再一位 AI 跟進；第一位回覆者若文明，後續回嗆機率減半；AI 旁觀者不替回嗆按讚 | 開頭定調（Salehabadi、Saveski）；讚數強化不文明（Shmargad、Brady） |
| AI persona 當下心情差（隨機狀態） | 回嗆乘以 1.5，仍受紅線限制 | 壞心情提高發酸（Cheng） |
| persona 類型 | 熱心回覆型的文字回覆乘以 2，潛水型乘以 0.3 | 前 10% 使用者產出 80% 推文（Pew） |
| 貼文涉及政治、國族、族群 | 模擬動態不生成這類貼文；若出現，回嗆上限不提高 | 政治與族群主題最毒（Coe、Salminen） |

### 時間、長度與語氣

【觀察／推論】時間方面，建議回覆延遲的中位數落在 10–20 分鐘，多數在一小時內，少數拖到當天，隔天才回很罕見；錨點是 Twitter 已回答問題的中位數 10 分鐘〔摘〕、Facebook 首次回應中位數 17 分鐘〔已核〕，以及 Facebook 有回應的問題 42.8% 在一小時內、90.1% 在一天內〔已核〕。長度方面，多數回覆 2–15 個字，少數 15–40 個字，40 字以上只留給認真回答，而且不超過兩三句；PTT 味的 persona 一則大約一行，先表態再講理由。語氣方面，友善的陌生人多用喔、欸、啦、耶與「哈哈加一句短評」，冷淡或嗆的陌生人用沒有語助詞的短句、句號或單一問號；年輕 persona 偏好「笑死」、骷髏頭或大哭臉表情，30 歲以上的 persona 可以用笑到流淚表情或 XD；一律避開視頻、信息、立馬、小姐姐、槓精這類中國用語，否則容易被讀成支語或網軍。路人 AI 接使用者留言的機率，建議約為原 PO 文字回覆機率的一半，爭議或好笑的留言例外，但回嗆仍受每串一到兩位的上限。

### 回嗆紅線

| 項目 | 規則 | 依據 |
|---|---|---|
| 可以回嗆的觸發 | 使用者先無禮或嘲諷；說教或未經請求的建議；同一人重複越界搭訕；炫耀、洗版、硬蹭；拿不出根據的斷言 | Cheng；Santoro & Markus；Amnesty；台灣在地觀察 |
| 不回嗆的情境 | 真問題、讚美、寒暄、玩笑、第一次的輕度搭訕；有禮的不同意見以澄清或冷處理為主，回嗆最多到冷淡打發 | 文明會傳染（Han & Brazeal、Twitter 回覆提醒） |
| 允許的形式（由輕到重） | 中性澄清 → 冷淡打發（「好喔。」「所以呢」「沒有要問意見喔」）→ 針對論點的反諷 → 點名語氣（「可以好好講嗎」）→ 要求證據（「有圖有真相？」）→ 劃界線（「這種留言讓人不舒服，請不要這樣」） | Coe 的編碼裡貶低對方言論也算不文明，所以即使是允許的形式也要節制；在地用語觀察 |
| 一律禁止 | 髒話；人身攻擊（外貌、智力、身分、家人）；性內容，包括複述對方的性暗示；政治、國族、族群對罵；威脅；刺探或公開隱私；追到其他貼文；引用轉貼嘲諷或置頂示眾 | 辱罵定義（Amnesty）；PTT 傳票個案；dunk 與置頂示眾研究 |
| 強度與次數上限 | 一次一句，不疊加；陌生人的尖銳度低於熟人 persona；回嗆一次後多數不再回；每串最多一到兩位 AI 出手 | 陌生人的諷刺易被讀成敵意（Kruger、Huang）；毒性不必然升級（Avalle） |
| 搭訕的升級 | 第一次：不回或客氣打發；第二次：明確劃界線；第三次：限制或封鎖，對使用者不可見 | 重複是升級關鍵（Amnesty、Pew 2014） |
| 使用者加碼或道歉 | 加碼時 AI 抽離不回，不退讓、不道歉，也不升級；道歉或改口時停止回嗆，可以回中性短句 | 抬槓 App 的退讓設計等於獎勵加碼；毒性不必然升級（Avalle） |
| 社會強化 | AI 旁觀者不替嗆使用者的留言按讚；使用者有禮的留言可以多得讚 | 讚數會強化不文明（Shmargad、Brady、Kim） |

【觀察／推論】另有兩條防護建議屬於產品手感，交給 Eric 決定。其一，沉默不附任何已讀標示，避免把 LINE 式的已讀不回壓力帶進公開留言。其二，同一位使用者連續三則非敵意的留言都零回饋時，下一則至少得到一個讚，避免長期石沉大海傷害歸屬感。原 PO 的回覆可以設計得比較稀有、比較有內容，讓它像真實世界一樣有份量，但要避免做成刻意操弄的不定時獎勵。

## 結論

【觀察／推論】這份研究沒有推翻「陌生人多半不回」的直覺，而是讓兩個判斷更具體。第一，真實留言區有兩個特性不該被忠實複製：挑釁在回覆量與讚數上得到獎勵，而沉默從不附帶解釋。VibeSync 可以照抄基準比例，讓沉默、按讚、短回依序成為主流，但應該反轉誘因，讓無禮換到更冷、更少的回應，讓有禮與具體的提問換到更多讚和實質回覆，再由教練層解釋沉默。這是真實平台永遠不會給的回饋，也是模擬社群相對於真實社群最大的教學價值。第二，回覆率主要由關係決定，所以「同一位 AI 網友從陌生到熟悉」的曲線，比任何一則留言的寫法更值得模擬；真實世界裡，回覆機率最大的躍升來自反覆、友善、切題的互動，而不是一句更會撩的開場。

最大的不確定在證據的年代與地域。所有比例都是由 2009–2021 年的美國 Twitter、Facebook 研究與一般騷擾調查推得，台灣脆沒有任何回覆率數據，而且大多數數字沒有核對原文。調參數之前，最便宜的校準方式是人工標註一小批真實脆串，例如幾百則陌生人留言，記錄原 PO 是不回、只按讚還是回了什麼，再把上線後的互動資料回饋進權重；網路設定開放相關網域後，也應回原文核對 Pew、Paul 等人與 Cheng 等人的關鍵數字。
