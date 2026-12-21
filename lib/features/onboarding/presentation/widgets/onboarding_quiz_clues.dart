// lib/features/onboarding/presentation/widgets/onboarding_quiz_clues.dart
//
// onboarding v2.1 第 2 頁（02 作答、03 看線索、04 結果）用的線索資料：五題各自要畫線的
// 原句、短解與回覆示範（規格 §3「03」的核對表）。只在 onboarding 本機顯示，不改題庫、
// 不送伺服器、不叫模型。
//
// 每題都要題號、版本、正解、行次、說話者、唯一原句全部對得上才用；有一項對不上（題庫
// 改版、對話拆不開、原句不唯一、正解換了）就當這題沒有線索，畫面退回原題與原解析，
// 這題的畫線、短解、示範與對話板小標一起停用。
import '../../../analysis/domain/entities/guide_v3_result.dart'
    show GuideV3Light;
import '../../../learning/domain/models/chat_quiz.dart';
import 'onboarding_visuals.dart';

/// 要畫線的一句原文：第幾行（[parseOnboardingScenario] 拆出的對話輪次，1 起算，跟螢幕
/// 上怎麼換行無關）、誰說的、原文。
typedef OnboardingClueMark = ({int line, bool isMe, String text});

/// 回覆示範：先講在什麼情況下（例如「假如你還沒潛過」），再給一句可以傳的話。
typedef OnboardingReplyDemo = ({String condition, String text});

/// 一題的線索資料（還沒跟題庫核對）。
class OnboardingQuizClue {
  const OnboardingQuizClue({
    required this.questionId,
    required this.revision,
    required this.correctChoiceId,
    required this.correctLight,
    required this.marks,
    required this.shortExplanation,
    this.replyDemo,
    this.boardCaption,
  });

  final String questionId;

  /// 核對時的題目版本；題庫改版就不用這份資料。
  final int revision;
  final String correctChoiceId;
  final GuideV3Light correctLight;
  final List<OnboardingClueMark> marks;

  /// 答完馬上看的一兩句（題目原本的 feedback 與 takeaway 收在「看完整解析」）。
  final String shortExplanation;
  final OnboardingReplyDemo? replyDemo;

  /// 對話板上方置中的小字；null＝照題目原本的情境。
  final String? boardCaption;
}

/// 規格 v2.1 核對過的五題（題號 → 線索）。
const kOnboardingQuizClues = <String, OnboardingQuizClue>{
  'q-1-1-01': OnboardingQuizClue(
    questionId: 'q-1-1-01',
    revision: 4,
    correctChoiceId: 'q-1-1-01-a',
    correctLight: GuideV3Light.green,
    marks: [
      (line: 2, isMe: false, text: '還遇到海龜'),
      (line: 2, isMe: false, text: '你自己有在潛嗎'),
    ],
    shortExplanation: '你只問她去哪，她還聊到海龜，又問你有沒有在潛水。先回答她，再接海龜。',
    replyDemo: (
      condition: '假如你還沒潛過',
      text: '還沒欸，聽到海龜有點心動了 😂 妳那時候離牠多近啊？',
    ),
    boardCaption: '配對後的對話示範',
  ),
  'q-1-1-02': OnboardingQuizClue(
    questionId: 'q-1-1-02',
    revision: 4,
    correctChoiceId: 'q-1-1-02-b',
    correctLight: GuideV3Light.yellow,
    marks: [(line: 2, isMe: false, text: '就逛街吧哈哈')],
    shortExplanation: '她有回答，但還沒多說細節。單看「哈哈」還猜不出她的興趣。',
  ),
  'q-1-1-05': OnboardingQuizClue(
    questionId: 'q-1-1-05',
    revision: 3,
    correctChoiceId: 'q-1-1-05-a',
    correctLight: GuideV3Light.red,
    marks: [
      (line: 2, isMe: false, text: '喔'),
      (line: 4, isMe: false, text: '哈哈'),
      (line: 6, isMe: false, text: '（已讀，沒有回）'),
    ],
    shortExplanation: '她回得很短，最後也沒有接邀約。先停在這裡。',
  ),
  'q-1-1-08': OnboardingQuizClue(
    questionId: 'q-1-1-08',
    revision: 4,
    correctChoiceId: 'q-1-1-08-b',
    correctLight: GuideV3Light.green,
    marks: [(line: 2, isMe: false, text: '你那隻貓是自己養的還是撿的')],
    shortExplanation: '她主動從限動找話題，還問了你一個問題。先聊貓就好。',
  ),
  'q-1-1-11': OnboardingQuizClue(
    questionId: 'q-1-1-11',
    revision: 3,
    correctChoiceId: 'q-1-1-11-b',
    correctLight: GuideV3Light.yellow,
    marks: [(line: 2, isMe: false, text: '對啊哈哈哈')],
    shortExplanation: '她接了玩笑，還沒多說。可以先分享自己的習慣，不必連問。',
  ),
};

/// 選項拆成燈號與理由：題庫統一寫「🟢 綠燈——她給了你沒問的，還反問你」。沒有「——」、
/// 前半認不出是哪一種燈（或認出兩種）、後半是空的，都回 null，呼叫端照舊顯示整句。
({GuideV3Light light, String reason})? splitOnboardingChoice(String text) {
  final cut = text.indexOf('——');
  if (cut <= 0) return null;
  final head = text.substring(0, cut);
  final reason = text.substring(cut + '——'.length).trim();
  if (reason.isEmpty) return null;
  GuideV3Light? found;
  for (final light in GuideV3Light.values) {
    if (!head.contains(light.label)) continue;
    if (found != null) return null;
    found = light;
  }
  if (found == null) return null;
  return (light: found, reason: reason);
}

/// 答完那一行判斷，照實際作答產生：「答對了，這是綠燈」／「你選了黃燈，這題是綠燈。」
String onboardingQuizVerdict({
  required GuideV3Light picked,
  required GuideV3Light correct,
}) =>
    picked == correct
        ? '答對了，這是${correct.label}'
        : '你選了${picked.label}，這題是${correct.label}。';

/// 跟題庫核對過、可以直接畫的線索。
class OnboardingResolvedClue {
  const OnboardingResolvedClue._({
    required this.clue,
    required this.lines,
    required this.highlights,
    required this.lights,
  });

  final OnboardingQuizClue clue;

  /// 拆好的對話（跟 [parseOnboardingScenario] 同一份）。
  final List<OnboardingTranscriptLine> lines;

  /// 對話第幾行（0 起算）→ 這一行要畫線的原句，照出現的先後。
  final Map<int, List<String>> highlights;

  /// 每個選項是什麼燈（選項 ID → 燈號）。
  final Map<String, GuideV3Light> lights;

  GuideV3Light get correctLight => clue.correctLight;
  String get shortExplanation => clue.shortExplanation;
  OnboardingReplyDemo? get replyDemo => clue.replyDemo;
  String? get boardCaption => clue.boardCaption;

  /// 這題畫線的原句，一句一個「」，照題目裡的先後（結果頁複習卡、讀屏用）。
  String get quotedPhrases => [
        for (final mark in clue.marks) '「${mark.text}」',
      ].join();
}

/// 拿題庫的題目核對線索資料；任何一項對不上回 null（這題退回原題與原解析）。
OnboardingResolvedClue? resolveOnboardingQuizClue(ChatQuizQuestion question) {
  final clue = kOnboardingQuizClues[question.id];
  if (clue == null || clue.marks.isEmpty) return null;
  if (question.revision != clue.revision) return null;
  // 正解要是同一個選項、也要是同一種燈。對錯照樣只看 isCorrectChoice，不看位置或顏色。
  if (!question.isCorrectChoice(clue.correctChoiceId)) return null;
  final lights = <String, GuideV3Light>{};
  for (final choice in question.choices) {
    final split = splitOnboardingChoice(choice.text);
    if (split == null) return null;
    // 兩個選項同一種燈，「你選了黃燈，這題是黃燈」就說不通。
    if (lights.containsValue(split.light)) return null;
    lights[choice.id] = split.light;
  }
  if (lights[clue.correctChoiceId] != clue.correctLight) return null;

  final scenario = question.scenario;
  if (scenario == null) return null;
  final parsed = parseOnboardingScenario(scenario);
  if (parsed == null) return null;
  final lines = parsed.lines;

  final highlights = <int, List<String>>{};
  for (final mark in clue.marks) {
    final index = mark.line - 1;
    if (index < 0 || index >= lines.length) return null;
    final line = lines[index];
    if (line.isMe != mark.isMe || mark.text.isEmpty) return null;
    // 原句在整段對話只能出現一次，畫線才不會畫錯地方。
    var count = 0;
    for (final other in lines) {
      count += _occurrences(other.text, mark.text);
    }
    if (count != 1) return null;
    highlights.putIfAbsent(index, () => []).add(mark.text);
  }
  // 同一行的原句不能重疊。
  for (final entry in highlights.entries) {
    if (onboardingHighlightRanges(lines[entry.key].text, entry.value) == null) {
      return null;
    }
  }
  return OnboardingResolvedClue._(
    clue: clue,
    lines: lines,
    highlights: highlights,
    lights: lights,
  );
}

int _occurrences(String text, String phrase) {
  var count = 0;
  var from = 0;
  while (true) {
    final at = text.indexOf(phrase, from);
    if (at < 0) return count;
    count++;
    from = at + 1;
  }
}
