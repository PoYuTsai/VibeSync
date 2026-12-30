// 溫度計下面那一行，與「你們現在多熟」的字。
//
// 分數與判定的真相源在 server；這裡只把 server 回傳的 `reason` 換成短句。兩種情況退回
// 「這輪有升溫／這輪降溫，先放慢／這輪持平」：
// 1. 沒列到的字（舊版 server、日後改字）——不顯示原文。
// 2. 原因跟數字對不上——例如判定說「有接住」，但她這輪只回已讀，加分被壓成 0。
//
// 左邊必須跟 `temperature.ts`／`game_fsm.ts`／`handler.ts` 一字不差（有測試盯著）。
// 只說這一輪發生什麼。不寫「她在試你」：那是猜的，寫了玩家會開始找破解招式。也不叫他改聊
// 什麼（例如「先聊聊你自己」）：她可能剛問了他一題。想看建議有提示與拆解卡。

/// 只在真的加分時顯示。
const kPracticeTemperatureUpCopy = <String, String>{
  '有接住她的情緒和前文，互動自然升溫。': '有接到她剛說的',
  '你接住她的小測試，穩定又有一點幽默感。': '她想知道的，你有好好回',
};

/// 只在 ±0 時顯示。
const kPracticeTemperatureFlatCopy = <String, String>{
  '低壓接住對話，讓互動穩定前進。': '這輪持平，接住她的心情或玩笑會升溫',
  '這句不用比分數，先不加不減。': '這輪不加不減',
  '套用提示回覆，維持不降溫': '照提示回，這輪不扣分',
  '低影響回合，先保守調整': '這句沒判出來，先不加不減',
  // 他一直在跟她要資料：聊到一半不唸他，留給拆解卡講。
  '這句溫度先持平。': '這輪持平',
  '一直在幫她做事，這次先不加分': '一直在幫她做事，這次先不加分',
  '最近幾句都很短，這次先不加分': '最近幾句都很短，這次先不加分',
  '她這句回得有點防備，這一輪先不加溫。': '她有點防備，這次先不加分',
  '整段聊下來她還沒那麼投入，溫度先停在這裡。': '整段看下來她還沒那麼投入，先停在這裡',
};

/// 扣分或 ±0 時顯示。
const kPracticeTemperatureDownCopy = <String, String>{
  '這句沒有接住她前面的情緒或梗。': '她剛說的，這句沒有接到',
  '她在測你穩不穩，這句有防禦感、沒有接穩。': '她想知道的，這句沒回好',
  '回得有防禦感，會讓互動變硬。': '這句有點防備，氣氛變硬了',
  '這句有壓迫感，先放慢，讓她覺得你穩。': '這句太急了，先放慢',
  '這句踩到界線或越界，先退回安全、低壓的互動。': '這句踩到她的界線，先退一步',
  '這句讓她不舒服，先緩一緩。': '這句讓她不舒服，先緩一緩',
};

/// 已經 100 度：接得好也加不上去，不能說他回得普通。
const kPracticeTemperatureFullText = '這次有接到，已經滿了';

/// 這一輪的說明；null＝還沒有結果（送出中、剛進聊天頁）。
String? practiceTemperatureSignalText({
  required int? delta,
  required int score,
  String? reason,
}) {
  if (delta == null) return null;
  final key = reason?.trim();
  if (delta > 0) return kPracticeTemperatureUpCopy[key] ?? '這輪有升溫';
  if (delta < 0) return kPracticeTemperatureDownCopy[key] ?? '這輪降溫，先放慢';
  if (score >= 100 && kPracticeTemperatureUpCopy.containsKey(key)) {
    return kPracticeTemperatureFullText;
  }
  return kPracticeTemperatureFlatCopy[key] ??
      kPracticeTemperatureDownCopy[key] ??
      '這輪持平';
}

/// 「建立熟悉中」要累積很久才會換下一個，這段時間改用三段口語，讓玩家看得到有在
/// 前進；不顯示數字。其他照 server 給的字（包含她還在意時的「先聊原本的話題」）。
String practiceStageText({
  required int? familiarity,
  required String stageLabel,
}) {
  if (stageLabel != '建立熟悉中') return stageLabel;
  final score = familiarity ?? 0;
  if (score >= 30) return '快混熟了';
  if (score >= 15) return '慢慢變熟';
  return '還不太熟';
}
