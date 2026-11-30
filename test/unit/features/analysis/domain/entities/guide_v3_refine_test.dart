// 任務卡「再調一下」的 App 端規則：跟伺服器（guide_v3/refine_card.ts、cards.ts）同一組測例（#128 規格 2.9）。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';

void main() {
  group('拆則（伺服器 splitCardMessages 同一套）', () {
    test('換行、CRLF、字面的 \\n 都算分開；每一則去頭尾空白；空行不算一則', () {
      expect(guideV3SplitCardMessages('好啊'), ['好啊']);
      expect(guideV3SplitCardMessages('好啊\n週六見'), ['好啊', '週六見']);
      expect(guideV3SplitCardMessages(r'好啊\n週六見'), ['好啊', '週六見']);
      expect(
        guideV3SplitCardMessages(' 好啊 \r\n\n 週六見 \n'),
        ['好啊', '週六見'],
      );
      expect(guideV3SplitCardMessages('  '), isEmpty);
    });
  });

  group('問號（伺服器 countQuestions 同一套）', () {
    test('全形、半形都算；連在一起的算一個；「?!?」中間隔了驚嘆號算兩個', () {
      expect(guideV3CountQuestions(const []), 0);
      expect(guideV3CountQuestions(const ['真的？']), 1);
      expect(guideV3CountQuestions(const ['真的?']), 1);
      expect(guideV3CountQuestions(const ['？？', '??']), 2);
      expect(guideV3CountQuestions(const ['?!?']), 2);
      expect(guideV3CountQuestions(const ['你呢？好嗎?']), 2);
    });
  });

  group('快捷指令', () {
    test('代碼與按鈕字照伺服器的代碼表，一字不差；沒有「更直接」與「合成一則」', () {
      expect(
        {for (final q in GuideV3RefineQuick.values) q.wire: q.label},
        {
          'shorter': '短一點',
          'natural': '自然一點',
          'funnier': '更幽默',
          'no_joke': '別硬開玩笑',
          'no_invite': '先不約',
          'reply_direct': '直接回她',
          'no_question': '不要問',
        },
      );
      expect(GuideV3RefineQuick.fromWire('merge_one'), isNull);
      expect(GuideV3RefineQuick.fromWire('no_invite'),
          GuideV3RefineQuick.noInvite);
    });

    test('依有效任務顯示一組（照順序），選中那一版有問句時多「不要問」', () {
      expect(
        guideV3RefineQuickOptions(effectiveTask: 'tension', draft: '哈哈'),
        [
          GuideV3RefineQuick.noJoke,
          GuideV3RefineQuick.shorter,
          GuideV3RefineQuick.natural,
          GuideV3RefineQuick.funnier,
        ],
      );
      expect(
        guideV3RefineQuickOptions(effectiveTask: 'push', draft: '週六一起去'),
        [
          GuideV3RefineQuick.noInvite,
          GuideV3RefineQuick.shorter,
          GuideV3RefineQuick.natural,
        ],
      );
      for (final task in ['accept', 'resonate', 'close']) {
        expect(
          guideV3RefineQuickOptions(effectiveTask: task, draft: '辛苦了'),
          [
            GuideV3RefineQuick.replyDirect,
            GuideV3RefineQuick.shorter,
            GuideV3RefineQuick.natural,
          ],
          reason: task,
        );
      }
      for (final draft in ['真的？', '真的?', '真的？？', r'好啊\n要去嗎?']) {
        expect(
          guideV3RefineQuickOptions(effectiveTask: 'accept', draft: draft).last,
          GuideV3RefineQuick.noQuestion,
          reason: draft,
        );
      }
      // 帶張力又有問句：最多 5 顆。
      expect(
        guideV3RefineQuickOptions(effectiveTask: 'tension', draft: '哈哈？'),
        hasLength(5),
      );
    });

    test('這一次的有效任務：帶張力按「別硬開玩笑」、推進按「先不約」降成接住；其他照有效任務', () {
      expect(
        guideV3RefineCallTask('tension', GuideV3RefineQuick.noJoke),
        'accept',
      );
      expect(
        guideV3RefineCallTask('push', GuideV3RefineQuick.noInvite),
        'accept',
      );
      expect(
        guideV3RefineCallTask('push', GuideV3RefineQuick.noQuestion),
        'push',
      );
      expect(guideV3RefineCallTask('push', null), 'push');
      expect(
        guideV3RefineCallTask('accept', GuideV3RefineQuick.shorter),
        'accept',
      );
    });
  });
}
