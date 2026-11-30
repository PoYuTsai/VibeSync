// 任務卡「再調一下」整個 App 共用的狀態（#128 規格 3.2、3.5）：同卡的門、每個帳號今天的免費次數（照回應那一組、
// 同一天只往下、舊日期丟掉、換日變成待確認、送出中與上一次失敗是「送出後更新」）。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/application/guide_v3_refine_session.dart';

const _a = 'user-a';
const _b = 'user-b';

void main() {
  late DateTime now;
  late GuideV3RefineSession session;

  setUp(() {
    now = DateTime.utc(2026, 11, 30, 3);
    session = GuideV3RefineSession(now: () => now);
  });

  test('還沒拿到數字：今天前 10 次免費；拿到之後：今天還有 M 次免費；帳號分開', () {
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.unknown);
    expect(session.allowanceFor(_a).label, '今天前 10 次免費');
    session.endSend(_a, remaining: 7, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_a).label, '今天還有 7 次免費');
    expect(session.allowanceFor(_b).kind, GuideV3RefineAllowanceKind.unknown);
  });

  test('送出中、上一次失敗：送出後更新；三種文案都不提「則」', () {
    session.endSend(_a, remaining: 7, dayUtc: '2026-11-30');
    session.beginSend(_a);
    expect(session.allowanceFor(_a).label, '今天的免費次數送出後更新');
    session.endSend(_a);
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.pending);
    session.endSend(_a, remaining: 6, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_a).remaining, 6);
    for (final view in const [
      GuideV3RefineAllowanceView.unknown(),
      GuideV3RefineAllowanceView.pending(),
      GuideV3RefineAllowanceView.known(3),
    ]) {
      expect(view.label.contains('則'), isFalse);
    }
  });

  test('一次都沒送出、重播：數字不動', () {
    session.endSend(_a, remaining: 7, dayUtc: '2026-11-30');
    session.beginSend(_a);
    session.endSend(_a, unchanged: true);
    expect(session.allowanceFor(_a).remaining, 7);
  });

  test('晚到的回應不能把次數加回去：同一天比較多的丟掉，日期比較舊的丟掉，日期比較新的整組換掉', () {
    session.endSend(_a, remaining: 5, dayUtc: '2026-11-30');
    session.endSend(_a, remaining: 6, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_a).remaining, 5);
    session.endSend(_a, remaining: 9, dayUtc: '2026-11-29');
    expect(session.allowanceFor(_a).remaining, 5);
    session.endSend(_a, remaining: 4, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_a).remaining, 4);
    now = DateTime.utc(2026, 12, 1, 1);
    session.endSend(_a, remaining: 9, dayUtc: '2026-12-01');
    expect(session.allowanceFor(_a).remaining, 9);
  });

  test('換日（台灣早上 8 點）：存的數字變成待確認（今天前 10 次免費），今天用完的也恢復', () {
    session.endSend(_a, remaining: 0, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_a).exhaustedToday, isTrue);
    now = DateTime.utc(2026, 12, 1, 0, 0, 1);
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.unknown);
    expect(session.allowanceFor(_a).exhaustedToday, isFalse);
  });

  test('昨天失敗的「送出後更新」換日後不算了', () {
    session.endSend(_a);
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.pending);
    now = DateTime.utc(2026, 12, 1, 1);
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.unknown);
  });

  test('格式不對的日期、負數不採用（改成送出後更新）', () {
    session.endSend(_a, remaining: 5, dayUtc: '2026/11/30');
    expect(session.allowanceFor(_a).kind, GuideV3RefineAllowanceKind.pending);
    session.endSend(_b, remaining: -1, dayUtc: '2026-11-30');
    expect(session.allowanceFor(_b).kind, GuideV3RefineAllowanceKind.pending);
  });

  test('到下一次換日還有多久', () {
    now = DateTime.utc(2026, 11, 30, 23, 59, 30);
    expect(session.untilNextUtcDay(), const Duration(seconds: 30));
  });

  test('同一張卡的門：一筆做完才輪到下一筆；做的時候是忙碌中；前一筆丟出例外也會放開', () async {
    final order = <String>[];
    final firstGate = Completer<void>();
    final first = session.withCardLane('card', () async {
      order.add('first-start');
      await firstGate.future;
      order.add('first-end');
      throw StateError('boom');
    });
    final second = session.withCardLane('card', () async {
      order.add('second');
      return 2;
    });
    final other = session.withCardLane('other-card', () async {
      order.add('other');
      return 3;
    });
    await Future<void>.delayed(Duration.zero);
    expect(session.isBusy('card'), isTrue);
    expect(order, containsAll(['first-start', 'other']));
    expect(order, isNot(contains('second')));
    firstGate.complete();
    await expectLater(first, throwsStateError);
    expect(await second, 2);
    expect(await other, 3);
    expect(order.indexOf('second'), greaterThan(order.indexOf('first-end')));
    expect(session.isBusy('card'), isFalse);
  });

  test('功能停用、當成用完的卡：會通知畫面', () {
    var notified = 0;
    session.addListener(() => notified++);
    session.disable();
    session.disable();
    session.markExhausted('card');
    expect(session.disabled, isTrue);
    expect(session.isMarkedExhausted('card'), isTrue);
    expect(notified, 2);
  });
}
