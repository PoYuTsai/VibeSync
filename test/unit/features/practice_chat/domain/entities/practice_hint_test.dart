import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';

// ── W1（2026-08-06）：「本輪沒有可貼句」是合法結果 ──
// 她封鎖使用者時，硬擠兩句可貼回覆會被 server 守門打回並轉 503（真實事故：模型
// 自己判斷「沒有任何可貼句能送出」是對的，是系統接不住）。client 端要認得空
// replies + noPasteableReason 這個形狀，並在請求裡宣告自己認得——專案鐵則：
// 新的 server 輸出形狀必配 client 能力宣告，缺席一律 fail-closed。
void main() {
  group('W1 無可貼句', () {
    test('空 replies + noPasteableReason → 解析成功', () {
      final result = PracticeHintResult.fromJson({
        'replies': <dynamic>[],
        'noPasteableReason': '她已經明確要求停止聯絡並封鎖了你，這輪沒有任何適合送出的訊息。',
        'coaching': '她已經把界線畫死，再傳任何訊息都只會讓情況更糟。這裡要學的是收手。',
        'costDeducted': 1,
        'hintUsedCount': 3,
      });
      expect(result, isNotNull);
      expect(result!.replies, isEmpty);
      expect(result.noPasteableReason, isNotNull);
      expect(result.hasPasteableReplies, isFalse);
    });

    test('空 replies 但沒有 noPasteableReason → 判失敗（不得靜默給空畫面）', () {
      final result = PracticeHintResult.fromJson({
        'replies': <dynamic>[],
        'coaching': '教練說明',
        'costDeducted': 1,
        'hintUsedCount': 3,
      });
      expect(result, isNull);
    });

    // 2026-08-06 W3（Eric 拍板「零 503」）推翻了 W1 的「一般情形恰好兩句」：
    // salvage 對「兩句寫成同一句」去重後只剩一句，那一句仍是可用的建議，不該
    // 因為數量不是 2 就整份丟掉。零句仍然只有「本輪沒有可貼句」一種合法解釋。
    test('salvage 去重後只剩一句仍是合法結果', () {
      final result = PracticeHintResult.fromJson({
        'replies': <dynamic>[
          {'type': 'warm_up', 'label': '升溫回覆', 'text': '哈哈那我先不吵妳。'},
        ],
        'coaching': '教練說明',
        'costDeducted': 1,
        'hintUsedCount': 3,
      });
      expect(result, isNotNull);
      expect(result!.replies.length, 1);
      expect(result.noPasteableReason, isNull);
    });

    test('三句以上不是任何合法形狀', () {
      final result = PracticeHintResult.fromJson({
        'replies': <dynamic>[
          {'type': 'warm_up', 'label': '升溫回覆', 'text': '哈哈那我先不吵妳。'},
          {'type': 'steady', 'label': '穩住回覆', 'text': '那我等妳有空再說。'},
          {'type': 'steady', 'label': '穩住回覆', 'text': '多出來的第三句。'},
        ],
        'coaching': '教練說明',
        'costDeducted': 1,
        'hintUsedCount': 3,
      });
      expect(result, isNull);
    });

    test('noPasteableReason 跨 toJson/fromJson 來回不遺失', () {
      final original = PracticeHintResult.fromJson({
        'replies': <dynamic>[],
        'noPasteableReason': '她已經封鎖你了，這輪沒有可送出的訊息。',
        'coaching': '這裡要學的是收手。',
        'costDeducted': 1,
        'hintUsedCount': 3,
      })!;
      final restored = PracticeHintResult.fromJson(original.toJson());
      expect(restored, isNotNull);
      expect(restored!.noPasteableReason, original.noPasteableReason);
      expect(restored.replies, isEmpty);
    });
  });

  // ── 練習室升溫 PR 8（App 端）：「只給一句方向」的空提示 ──
  // 伺服器在她不想談邀約、每張卡都不能用時回 replies: []＋noPasteableReason＋
  // noPasteableKind: "guidance"。沒有這一格＝她要求停止聯絡，照原本的保護畫面。
  group('只給一句方向（noPasteableKind）', () {
    Map<String, dynamic> guidanceJson() => {
          'replies': <dynamic>[],
          'noPasteableReason': '她說過先不要見面。接著她剛才的話聊就好。',
          'noPasteableKind': 'guidance',
          'coaching': '先接住她剛說的，普通聊天就好。',
          'costDeducted': 0,
          'hintUsedCount': 2,
          'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
        };
    const oneReply = <String, dynamic>{
      'type': 'steady',
      'label': '穩住回覆',
      'text': '那妳今天過得怎麼樣？',
    };

    test('空 replies＋說明＋guidance → 只有方向，沒扣聊天額度也照收', () {
      final result = PracticeHintResult.fromJson(guidanceJson())!;
      expect(result.isGuidanceOnly, isTrue);
      expect(result.noPasteableKind, kPracticeHintGuidanceOnly);
      expect(result.noPasteableReason, '她說過先不要見面。接著她剛才的話聊就好。');
      expect(result.replies, isEmpty);
      expect(result.hasPasteableReplies, isFalse);
      expect(result.costDeducted, 0);
    });

    test('沒有 noPasteableKind → 不是只有方向（今天的停止聯絡畫面）', () {
      final result = PracticeHintResult.fromJson(
        guidanceJson()..remove('noPasteableKind'),
      )!;
      expect(result.isGuidanceOnly, isFalse);
      expect(result.noPasteableKind, isNull);
      expect(result.noPasteableReason, isNotNull);
    });

    test('認不得的值、大小寫不同、別的型別 → 當作沒有，整份照樣讀得回來', () {
      for (final bad in <dynamic>[
        'stop',
        'Guidance',
        ' guidance ',
        '',
        true,
        1,
        ['guidance'],
        {'kind': 'guidance'},
        null,
      ]) {
        final result = PracticeHintResult.fromJson(
          guidanceJson()..['noPasteableKind'] = bad,
        );
        expect(result, isNotNull, reason: '$bad');
        expect(result!.isGuidanceOnly, isFalse, reason: '$bad');
        expect(result.noPasteableKind, isNull, reason: '$bad');
      }
    });

    test('還有可貼句卻帶 guidance → 照一般提示，不算只有方向', () {
      final result = PracticeHintResult.fromJson(
        guidanceJson()
          ..remove('noPasteableReason')
          ..['replies'] = [oneReply],
      )!;
      expect(result.replies, hasLength(1));
      expect(result.isGuidanceOnly, isFalse);
      expect(result.noPasteableKind, isNull);
      expect(result.toJson().containsKey('noPasteableKind'), isFalse);
    });

    test('有可貼句又有說明：帶不帶 guidance 都跟今天一樣判失敗', () {
      final withKind = guidanceJson()..['replies'] = [oneReply];
      final withoutKind = {...withKind}..remove('noPasteableKind');
      expect(PracticeHintResult.fromJson(withKind), isNull);
      expect(PracticeHintResult.fromJson(withoutKind), isNull);
    });

    test('guidance 卻沒有說明：跟今天一樣判失敗（不靜默給空畫面）', () {
      expect(
        PracticeHintResult.fromJson(
          guidanceJson()..remove('noPasteableReason'),
        ),
        isNull,
      );
      expect(
        PracticeHintResult.fromJson(
          guidanceJson()..['noPasteableReason'] = '   ',
        ),
        isNull,
      );
    });

    test('直接建構時三個條件少一個都不算只有方向', () {
      const reply = PracticeHintReply(
        type: PracticeHintReplyType.steady,
        label: '穩住回覆',
        text: '那妳今天過得怎麼樣？',
      );
      PracticeHintResult build({
        List<PracticeHintReply> replies = const [],
        String? reason = '她想先聊聊。接著她剛才的話聊就好。',
        String? kind = kPracticeHintGuidanceOnly,
      }) =>
          PracticeHintResult(
            replies: replies,
            coaching: '教練說明',
            noPasteableReason: reason,
            noPasteableKind: kind,
            costDeducted: 0,
            hintUsedCount: 1,
          );
      expect(build().isGuidanceOnly, isTrue);
      expect(build(replies: const [reply]).isGuidanceOnly, isFalse);
      expect(build(reason: null).isGuidanceOnly, isFalse);
      expect(build(reason: '  ').isGuidanceOnly, isFalse);
      expect(build(kind: null).isGuidanceOnly, isFalse);
      expect(build(kind: 'other').isGuidanceOnly, isFalse);
      // 不算只有方向的，存檔裡也不寫這一格。
      expect(
        build(kind: 'other').toJson().containsKey('noPasteableKind'),
        isFalse,
      );
    });

    test('存檔往返：只有方向存得進去、讀得回來', () {
      final original = PracticeHintResult.fromJson(guidanceJson())!;
      final stored = original.toJson();
      expect(stored['noPasteableKind'], 'guidance');
      final restored = PracticeHintResult.fromJson(stored)!;
      expect(restored.isGuidanceOnly, isTrue);
      expect(restored.noPasteableReason, original.noPasteableReason);
      expect(restored.coaching, original.coaching);
      expect(restored.costDeducted, 0);
      expect(restored.hintUsedCount, 2);
      expect(restored.toJson(), stored);
    });

    test('舊存檔（沒有這一格）讀回來不是只有方向，再存也不會多出這一格', () {
      final oldNoPasteable = <String, dynamic>{
        'replies': <dynamic>[],
        'noPasteableReason': '她已經封鎖你了，這輪沒有可送出的訊息。',
        'coaching': '這裡要學的是收手。',
        'costDeducted': 1,
        'hintUsedCount': 3,
        'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
      };
      final oldNormal = <String, dynamic>{
        'replies': [
          {'type': 'warm_up', 'label': '升溫回覆', 'text': '哈哈那我先不吵妳。'},
          oneReply,
        ],
        'coaching': '教練說明',
        'costDeducted': 1,
        'hintUsedCount': 1,
        'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
      };
      for (final old in [oldNoPasteable, oldNormal]) {
        final restored = PracticeHintResult.fromJson(old)!;
        expect(restored.isGuidanceOnly, isFalse);
        expect(restored.noPasteableKind, isNull);
        expect(restored.toJson(), old);
      }
    });
  });
}
