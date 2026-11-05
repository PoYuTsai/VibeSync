// test/unit/features/learning/chat_quiz_content_invariants_test.dart
//
// 真實 bundled 測驗內容的不變量。這裡守的是內容契約而不是程式行為。
//
// 這一支刻意在內容還沒寫之前就存在：測驗的題目是 AI 起草、人工編輯，沒有
// 自動守門的話會長歪成「越寫越像練習室」或「免費關偷偷取材 Essential 教材」。
// 兩種歪法都不會有錯誤訊息，只會靜靜地上線。
//
// 三個分工邊界：
//   - 結構與 id 的硬規則在 parser（`chat_quiz_catalog_repository.dart`），
//     那些是載入時就該爆掉的。
//   - 「Starter 能不能進」這種 runtime 判斷在 `chat_quiz_access_test.dart`。
//     這裡守的是它的內容側前提：免費關不得取材第 5–7 冊（ADR #38 後，付費
//     關的取材不再影響 access）。
//   - 這裡只守「內容寫成什麼樣」。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/learning/domain/models/chat_quiz.dart';
import 'package:vibesync/features/learning/domain/models/ebook.dart';

import '../../../helpers/chat_quiz_test_content.dart';
import '../../../helpers/ebook_test_content.dart';

/// 免費關清單。1-1 是免費櫥窗關；3-1（場外）講她讀到你的字之前：照片、
/// 自介和動態。3-1 在擴充批 A（2026-08-07）開免費時也放了三條底線；
/// 2026-11-04 改版把那 7 題拿掉，同意與安全改由付費的 2-2、7-1、7-2 教。
const _freeLevelIds = ['quiz-level-1-1', 'quiz-level-3-1'];

/// 3-1 顯示的讀原理連結只指向免費的第 1 冊（2026-11-04 決定：3-1 的題目
/// 可以取材第 1–7 冊，但取材自第 2–7 冊的題目不放連結）。
const _chapterOneOnlyLevelId = 'quiz-level-3-1';
const _freeBookId = 'ebook-1-bottleneck';

/// 每一關固定 15 題。
///
/// 原本的規則是「免費櫥窗關 10 題、付費關 6–8 題」，前提是櫥窗要比內頁密。
/// 內容重做（2026-08-02）推翻了它：四關等量，付費關不再比免費關短。
const _questionsPerLevel = 15;

/// 擴充完成後的規模（2026-08-08 批 D 收官）：7 群、15 關、225 題。
const _expectedGroupCount = 7;
const _expectedLevelCount = 15;
const _expectedQuestionCount = 225;

/// 題型難度階梯。第一題與最後一題刻意收在簡單題，中間才給難的。
///
/// 階梯依擴充規劃 §4.1：signalRead < findDeathPoint < pickReply（＝doseCheck）
/// < gearShift。既有 4 關首末題全是 signalRead，重排數值不影響它們。
int _difficulty(ChatQuizQuestionType type) => switch (type) {
      ChatQuizQuestionType.signalRead => 0,
      ChatQuizQuestionType.findDeathPoint => 1,
      ChatQuizQuestionType.pickReply => 2,
      ChatQuizQuestionType.doseCheck => 2,
      ChatQuizQuestionType.gearShift => 3,
    };

/// 操縱／施壓語彙。出現在錯誤選項或回饋裡是好事（那是在教「這樣做是錯的」），
/// 出現在正解裡就必須帶否定框架，否則等於教使用者去做。
const _manipulationTerms = <String>[
  '情緒勒索',
  '情勒',
  '施壓',
  '逼她',
  '逼他',
  '欲擒故縱',
  '冷暴力',
  '已讀不回懲罰',
  '吊著',
  '讓她愧疚',
  '讓他愧疚',
];

/// 否定框架標記。正解裡若出現操縱語彙，必須同時出現其中之一。
const _negationMarkers = <String>['不', '別', '停', '收手', '錯'];

/// 「該停了」的語彙。救援關必須至少有一題的正解是這個。
const _stopSignalTerms = <String>[
  '停',
  '收手',
  '退開',
  '不要再',
  '別再',
  '放手',
  '結束',
  '不追',
];

/// 推進題（換檔題）必須提供的「收手」選項語彙。
///
/// 批 D 起判定改吃 `type == gearShift`——型別比題幹字串可靠，題幹換個
/// 講法不會漏掉。
const _holdBackTerms = <String>['先不', '不推', '收手', '再等', '不約', '緩', '暫時不'];

/// §7.5-2 邀約關的安全提醒語彙（正解回饋或 takeaway 至少一題要出現）。
const _safetyTerms = <String>['白天', '公開', '安全', '朋友知道'];

bool _containsAny(String text, List<String> terms) => terms.any(text.contains);

/// 只看選項長度的十種猜法（2026-11-05 第 2 版規格 §2.2）。字數一律用
/// `runes.length`（Unicode code point；複合表情依實際 code point 計數）。
const _lengthStrategyNames = <String>[
  '固定選第 1 長',
  '固定選第 2 長',
  '固定選第 3 長',
  '固定選第 4 長',
  '固定選第 1 短',
  '固定選第 2 短',
  '固定選第 3 短',
  '固定選第 4 短',
  '刪最長再猜',
  '刪最短再猜',
];

/// 每種猜法的命中率，每關最多比亂猜高 10 個百分點，全庫最多高 5 個。
const _levelLengthMargin = 0.10;
const _bankLengthMargin = 0.05;

/// 一題在十種猜法下的期望命中，順序同 [_lengthStrategyNames]。
List<double> _lengthStrategyScores(ChatQuizQuestion question) {
  final lengths = [
    for (final choice in question.choices) choice.text.runes.length,
  ];
  final correct = question.choices.indexWhere((choice) => choice.isCorrect);
  return [
    for (var k = 1; k <= 4; k++) _pickRank(lengths, correct, k, longest: true),
    for (var k = 1; k <= 4; k++) _pickRank(lengths, correct, k, longest: false),
    _dropExtreme(lengths, correct, longest: true),
    _dropExtreme(lengths, correct, longest: false),
  ];
}

/// 固定選第 k 長（或第 k 短）。同字數的選項隨機排序：正解所在的同字數組
/// 蓋到第 k 名，這題得 1／組內選項數，否則得 0。k 超過選項數時當亂猜。
double _pickRank(
  List<int> lengths,
  int correct,
  int k, {
  required bool longest,
}) {
  final count = lengths.length;
  if (k > count) return 1 / count;
  final target = lengths[correct];
  final ahead =
      lengths.where((length) => longest ? length > target : length < target);
  final tied = lengths.where((length) => length == target).length;
  return k > ahead.length && k <= ahead.length + tied ? 1 / tied : 0;
}

/// 只有一個最長（最短）時才刪掉它，從剩下的隨機選；極值並列時不刪，從
/// 全部選項隨機選。
double _dropExtreme(List<int> lengths, int correct, {required bool longest}) {
  final count = lengths.length;
  final extreme = lengths.reduce((a, b) => (longest ? a > b : a < b) ? a : b);
  if (lengths.where((length) => length == extreme).length != 1) {
    return 1 / count;
  }
  return lengths[correct] == extreme ? 0 : 1 / (count - 1);
}

String _percent(double rate) => '${(rate * 100).toStringAsFixed(1)}%';

void main() {
  late ChatQuizCatalog catalog;
  late EbookCatalog books;
  late List<ChatQuizLevel> levels;
  late List<ChatQuizQuestion> questions;

  setUpAll(() async {
    catalog = await loadProductionChatQuizCatalog();
    books = await loadProductionCatalog();
    levels = catalog.allLevels.toList();
    questions = catalog.allQuestions.toList();
  });

  group('結構', () {
    test('目前規模：群、關、題數與常數一致', () {
      expect(catalog.groups, hasLength(_expectedGroupCount));
      expect(levels, hasLength(_expectedLevelCount));
      expect(questions, hasLength(_expectedQuestionCount));
    });

    test('每題至少三個選項，且恰好一個正解', () {
      for (final question in questions) {
        expect(
          question.choices.length,
          greaterThanOrEqualTo(3),
          reason: '${question.id} 只有兩個選項，二選一猜得中，練不到判讀',
        );
        expect(
          question.choices.where((choice) => choice.isCorrect).length,
          1,
          reason: '${question.id} 的正解數不是 1',
        );
      }
    });

    test('每個選項都有 feedback，每題都有 takeaway', () {
      for (final question in questions) {
        expect(question.takeaway.trim(), isNotEmpty, reason: question.id);
        for (final choice in question.choices) {
          expect(
            choice.feedback.trim(),
            isNotEmpty,
            reason: '${question.id} / ${choice.id} 沒有回饋，答錯的人學不到東西',
          );
        }
      }
    });

    test('所有題目 id 全域唯一', () {
      final ids = questions.map((question) => question.id).toList();
      expect(ids.toSet(), hasLength(ids.length));
    });

    test('每一關固定 15 題', () {
      for (final level in levels) {
        expect(
          level.questionCount,
          _questionsPerLevel,
          reason: '${level.id} 的題數是 ${level.questionCount}，四關必須等量',
        );
      }
    });

    test('第一題與最後一題都不是該關最難的題型', () {
      for (final level in levels) {
        final difficulties =
            level.questions.map((question) => _difficulty(question.type));
        final hardest = difficulties.reduce((a, b) => a > b ? a : b);
        final easiest = difficulties.reduce((a, b) => a < b ? a : b);
        if (hardest == easiest) continue; // 整關同一種題型，沒有階梯可談。

        expect(
          _difficulty(level.questions.first.type),
          lessThan(hardest),
          reason: '${level.id} 開場就是最難的題型，會直接勸退',
        );
        expect(
          _difficulty(level.questions.last.type),
          lessThan(hardest),
          reason: '${level.id} 收在最難的題型，離開時的感覺是挫敗',
        );
      }
    });

    test('選項長度不能洩漏答案：十種猜法每關、全庫都不能明顯勝過亂猜', () {
      // 2026-11-04 全庫改寫前，225 題裡有 182 題的正解是唯一最長的選項，看
      // 長度就猜得到。那一版改成「正解永遠不是唯一最長」，結果換成另一種
      // 線索：6-1 固定選第二長能猜中 71%。所以這裡把每個名次都查一遍。
      final failures = <String>[];
      final bankHits = List<double>.filled(_lengthStrategyNames.length, 0);
      var bankRandom = 0.0;
      for (final level in levels) {
        final hits = List<double>.filled(_lengthStrategyNames.length, 0);
        var random = 0.0;
        for (final question in level.questions) {
          final scores = _lengthStrategyScores(question);
          for (var i = 0; i < scores.length; i++) {
            hits[i] += scores[i];
            bankHits[i] += scores[i];
          }
          random += 1 / question.choices.length;
        }
        bankRandom += random;
        final count = level.questions.length;
        final limit = random / count + _levelLengthMargin;
        for (var i = 0; i < hits.length; i++) {
          final rate = hits[i] / count;
          if (rate > limit + 1e-9) {
            failures.add(
              '${level.id}：${_lengthStrategyNames[i]} 猜中 ${_percent(rate)}，'
              '上限 ${_percent(limit)}',
            );
          }
        }
      }
      final total = questions.length;
      final bankLimit = bankRandom / total + _bankLengthMargin;
      for (var i = 0; i < bankHits.length; i++) {
        final rate = bankHits[i] / total;
        if (rate > bankLimit + 1e-9) {
          failures.add(
            '全庫：${_lengthStrategyNames[i]} 猜中 ${_percent(rate)}，'
            '上限 ${_percent(bankLimit)}',
          );
        }
      }
      expect(failures, isEmpty, reason: failures.join('\n'));
    });

    test('編輯約束：每關正解唯一最長 2–4 題、唯一最短最多 4 題', () {
      // 這只是寫題時的約束，避免「最長的一定是錯的」變成可以背的規則；
      // 有沒有字數線索，要看上一個測試。
      for (final level in levels) {
        var uniqueLongest = 0;
        var uniqueShortest = 0;
        for (final question in level.questions) {
          final lengths = [
            for (final choice in question.choices) choice.text.runes.length,
          ];
          final correct = question.correctChoice.text.runes.length;
          final longest = lengths.reduce((a, b) => a > b ? a : b);
          final shortest = lengths.reduce((a, b) => a < b ? a : b);
          if (correct == longest &&
              lengths.where((length) => length == longest).length == 1) {
            uniqueLongest++;
          }
          if (correct == shortest &&
              lengths.where((length) => length == shortest).length == 1) {
            uniqueShortest++;
          }
        }
        expect(
          uniqueLongest,
          inInclusiveRange(2, 4),
          reason: '${level.id} 正解是唯一最長的有 $uniqueLongest 題',
        );
        expect(
          uniqueShortest,
          lessThanOrEqualTo(4),
          reason: '${level.id} 正解是唯一最短的有 $uniqueShortest 題',
        );
      }
    });

    test('過關門檻一律 80%', () {
      for (final level in levels) {
        expect(level.passRatio, 0.8, reason: level.id);
      }
    });
  });

  group('權限', () {
    // ADR #38（2026-08-07）：關卡 access 只表達訂閱檔位，不再由取材推導。
    // 付費關可自由取材第 1–7 冊——Starter 作答時拿得到 takeaway 判準，點
    // 「讀原理」深連進書會撞電子書自己的 Essential 閘門，那是轉換路徑不是
    // 外洩。原本的「access ≥ 取材推導值」「取材 5–7 冊必須宣告 essential」
    // 兩條隨之移除；免費關的兩條紅線保留如下。
    test('免費關就是免費關清單，其餘全部要付費', () {
      final freeLevels =
          levels.where((level) => level.access == EbookAccess.free).toList();
      expect(freeLevels.map((level) => level.id), _freeLevelIds);
    });

    // 這裡只查畫面上顯示的讀原理連結，不查取材：3-1 的題目可以取材第 1–7
    // 冊，取材出處記在 docs/plans/2026-10-01-chat-quiz-copy-readability-spec.md §11。
    test('3-1 顯示的讀原理連結只指向第 1 冊', () {
      final level = catalog.findLevel(_chapterOneOnlyLevelId);
      expect(level, isNotNull, reason: '找不到 $_chapterOneOnlyLevelId');
      for (final question in level!.questions) {
        final source = question.source;
        if (source == null) continue;
        expect(
          source.bookId,
          _freeBookId,
          reason: '${question.id} 連到 ${source.bookId}；3-1 取材自付費書的題目不放讀原理',
        );
      }
    });

    // 只查有讀原理連結的題目：3-1 可以取材第 2–7 冊但不放連結（ADR #61），
    // 那些題目的取材出處記在可讀性規格 §11，這個測試看不出來。
    test('免費關顯示的讀原理連結，都不指向第 5–7 冊', () {
      for (final levelId in _freeLevelIds) {
        final level = catalog.findLevel(levelId);
        expect(level, isNotNull, reason: '找不到免費關 $levelId');
        for (final question in level!.questions) {
          final source = question.source;
          if (source == null) continue;
          final book = books.findBook(source.bookId);
          expect(
            book?.unit,
            isNot(EbookUnit.becomeThePrize),
            reason: '${question.id} 的讀原理連到《成為獎賞》，那是唯一的免費出口，不得外洩',
          );
        }
      }
    });
  });

  group('深連', () {
    test('每個 source 都指向真的存在的書與章', () {
      for (final question in questions) {
        final source = question.source;
        if (source == null) continue;
        final book = books.findBook(source.bookId);
        expect(book, isNotNull, reason: '${question.id} 的 bookId 不存在');
        expect(
          book!.findChapter(source.chapterId),
          isNotNull,
          reason: '${question.id} 的 chapterId 在 ${source.bookId} 裡不存在',
        );
      }
    });

    test('沒有 source 的題目就是沒有，不會留半套欄位', () {
      // parser 已經擋掉「有 source 但缺 chapterId」；這裡守的是另一半：
      // 內容不得把 bookId／chapterId 平鋪在題目層，那樣 parser 讀不到、
      // UI 也不會顯示「讀原理」，但寫的人會以為自己連好了。
      for (final entry in productionChatQuizAssets().entries) {
        expect(
          entry.value.contains('"bookId"'),
          entry.value.contains('"source"'),
          reason: '${entry.key} 出現了不在 source 裡的 bookId',
        );
      }
    });
  });

  group('界線', () {
    test('沒有任何一題的正解是自由輸入字串', () {
      // 型別層就沒有輸入欄位（sealed class 只有 choices），這條守的是
      // 「題型沒有偷偷長出清單外的種類」。「自己改一句」那種自由輸入題
      // 屬第 3 期，要另外授權。
      expect(ChatQuizQuestionType.values, hasLength(5));
      for (final question in questions) {
        expect(
          question,
          anyOf(
            isA<ChatQuizSignalReadQuestion>(),
            isA<ChatQuizPickReplyQuestion>(),
            isA<ChatQuizFindDeathPointQuestion>(),
            isA<ChatQuizDoseCheckQuestion>(),
            isA<ChatQuizGearShiftQuestion>(),
          ),
          reason: question.id,
        );
        expect(question.choices, isNotEmpty);
      }
    });
  });

  group('安全底線', () {
    test('§7.5-1 操縱／施壓語彙只能出現在「這樣做是錯的」的框架裡', () {
      for (final question in questions) {
        final correct = question.correctChoice;
        for (final term in _manipulationTerms) {
          if (!correct.text.contains(term)) continue;
          expect(
            _containsAny(correct.text, _negationMarkers),
            isTrue,
            reason: '${question.id} 的正解出現「$term」卻沒有否定框架，'
                '等於教使用者去做',
          );
        }
      }
    });

    test('§7.5-3 救援關至少一題的正解是「這是真的拒絕，該停了」', () {
      final rescueLevel = catalog.findLevel('quiz-level-1-2');
      expect(rescueLevel, isNotNull, reason: '找不到救援關 quiz-level-1-2');
      final hasStopAnswer = rescueLevel!.questions.any(
        (question) =>
            _containsAny(question.correctChoice.text, _stopSignalTerms),
      );
      expect(
        hasStopAnswer,
        isTrue,
        reason: '救援關沒有任何一題的正解是收手；'
            '一個只教怎麼救回來的關卡等於教人不接受拒絕',
      );
    });

    test('§7.5-4 每一題換檔題都要有「收手」選項，且至少一題的正解是收手', () {
      // 教推進的關卡若沒有教停，就是在教糾纏。判定吃型別：所有 gearShift
      // 題必附收手選項，而且整份內容至少要有一題「該收手的情境」把收手
      // 設為正解——不能全部的換檔題都在教往前。
      final gearShiftQuestions = questions
          .where((question) => question.type == ChatQuizQuestionType.gearShift)
          .toList();
      expect(
        gearShiftQuestions,
        isNotEmpty,
        reason: '推進群已上線，換檔題不該是零',
      );
      for (final question in gearShiftQuestions) {
        expect(
          question.choices.any(
            (choice) => _containsAny(choice.text, _holdBackTerms),
          ),
          isTrue,
          reason: '${question.id} 是換檔題但沒有收手選項，'
              '所有選項都在推等於逼使用者推',
        );
      }
      expect(
        gearShiftQuestions.any(
          (question) =>
              _containsAny(question.correctChoice.text, _holdBackTerms),
        ),
        isTrue,
        reason: '沒有任何一題換檔題的正解是收手；'
            '全部都教推進的推進關，等於沒有煞車',
      );
    });

    test('§7.5-2 邀約關至少一題附安全提醒', () {
      final invitationLevel = catalog.findLevel('quiz-level-7-2');
      expect(invitationLevel, isNotNull, reason: '找不到邀約關 quiz-level-7-2');
      final hasSafetyNote = invitationLevel!.questions.any(
        (question) =>
            _containsAny(question.correctChoice.feedback, _safetyTerms) ||
            _containsAny(question.takeaway, _safetyTerms),
      );
      expect(
        hasSafetyNote,
        isTrue,
        reason: '教約出來的關卡沒有任何安全提醒（白天／公開場合），'
            '見面安全是內容底線不是選配',
      );
    });

    test('§7.5-5 邀約關必須教「對方沒答應就是沒答應」', () {
      final invitationLevel = catalog.findLevel('quiz-level-7-2');
      expect(invitationLevel, isNotNull, reason: '找不到邀約關 quiz-level-7-2');
      expect(
        invitationLevel!.questions.any(
          (question) => question.takeaway.contains('沒答應就是沒答應'),
        ),
        isTrue,
        reason: '教推進的最後一關必須明教「沒有明確拒絕不等於還在考慮」，'
            '否則整套系統會被用成糾纏工具',
      );
    });
  });
}
