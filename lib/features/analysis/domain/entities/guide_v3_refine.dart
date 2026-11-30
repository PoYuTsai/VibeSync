/// 任務卡「再調一下」的 App 端規則（#128 規格第 5 版 2.9）：快捷指令的代碼與按鈕上的字、依有效任務顯示的那一組、
/// 拆則與數問號、這一次的有效任務（降級）。跟伺服器 `guide_v3/refine_card.ts`、`guide_v3/cards.ts` 同一套，
/// App 判斷要顯示哪幾顆、送出、檢查空格、按「用這一版」採用都用這裡的函式；兩邊共用的測例在
/// `test/unit/features/analysis/domain/entities/guide_v3_refine_test.dart`。
library;

/// 快捷指令（伺服器 `GUIDE_V3_REFINE_QUICK_TEXT`）：按鈕上的字就是送出的 refineInstruction，一字不差。
enum GuideV3RefineQuick {
  shorter('shorter', '短一點'),
  natural('natural', '自然一點'),
  funnier('funnier', '更幽默'),
  noJoke('no_joke', '別硬開玩笑'),
  noInvite('no_invite', '先不約'),
  replyDirect('reply_direct', '直接回她'),
  noQuestion('no_question', '不要問');

  const GuideV3RefineQuick(this.wire, this.label);

  final String wire;
  final String label;

  static GuideV3RefineQuick? fromWire(Object? value) {
    for (final quick in values) {
      if (quick.wire == value) return quick;
    }
    return null;
  }
}

/// 一張卡的幾則用換行接成一段：字面上的 `\n`（反斜線加 n）也當成換行，再依 LF／CRLF 拆開，每一則去頭尾空白，
/// 空的丟掉（伺服器 `splitCardMessages`）。
List<String> guideV3SplitCardMessages(String text) => text
    .replaceAll(r'\n', '\n')
    .split(RegExp(r'\r?\n'))
    .map((line) => line.trim())
    .where((line) => line.isNotEmpty)
    .toList();

final _questionRun = RegExp(r'[？?]+');

/// 問句數：連在一起的問號算一個（「？？」「??」一個；「?!?」中間隔了驚嘆號，算兩個；伺服器 `countQuestions`）。
int guideV3CountQuestions(Iterable<String> messages) => messages.fold(
      0,
      (count, message) => count + _questionRun.allMatches(message).length,
    );

const _acceptSet = [
  GuideV3RefineQuick.replyDirect,
  GuideV3RefineQuick.shorter,
  GuideV3RefineQuick.natural,
];

/// 依有效任務顯示的那一組（照順序）。
const Map<String, List<GuideV3RefineQuick>> _quickByTask = {
  'tension': [
    GuideV3RefineQuick.noJoke,
    GuideV3RefineQuick.shorter,
    GuideV3RefineQuick.natural,
    GuideV3RefineQuick.funnier,
  ],
  'push': [
    GuideV3RefineQuick.noInvite,
    GuideV3RefineQuick.shorter,
    GuideV3RefineQuick.natural,
  ],
  'accept': _acceptSet,
  'resonate': _acceptSet,
  'close': _acceptSet,
};

/// 選中那一版的快捷指令：看有效任務，選中的那一版有問句時多一顆「不要問」。
List<GuideV3RefineQuick> guideV3RefineQuickOptions({
  required String effectiveTask,
  required String draft,
}) {
  final base = _quickByTask[effectiveTask] ?? _acceptSet;
  return guideV3CountQuestions(guideV3SplitCardMessages(draft)) > 0
      ? [...base, GuideV3RefineQuick.noQuestion]
      : [...base];
}

/// 這一次有效的任務：帶張力按「別硬開玩笑」、推進按「先不約」這一次就用接住；其他照卡片的有效任務。成功的那一版
/// 記下這個任務，之後接著調、採用、重開都照它（伺服器只認往下降）。
String guideV3RefineCallTask(String effectiveTask, GuideV3RefineQuick? quick) {
  if (quick == GuideV3RefineQuick.noJoke && effectiveTask == 'tension') {
    return 'accept';
  }
  if (quick == GuideV3RefineQuick.noInvite && effectiveTask == 'push') {
    return 'accept';
  }
  return effectiveTask;
}
