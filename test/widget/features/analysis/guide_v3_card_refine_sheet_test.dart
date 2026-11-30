// 任務卡「再調一下」面板（#128 規格 3.1–3.5）：只有選中、展開的那一版有「用這一版」「再來一版」，還原版只有「用這一版」；
// 快捷指令依選中那一版的有效任務和長相；次數那一行；每張卡用完、今天用完、換日恢復；上一次沒拿到結果的提示與查回、
// 放棄；另一個面板正在調整中；換帳號關掉面板。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/application/guide_v3_card_refine_coordinator.dart';
import 'package:vibesync/features/analysis/application/guide_v3_refine_session.dart';
import 'package:vibesync/features/analysis/application/ports/reply_refine_draft_port.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_context.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_record.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';
import 'package:vibesync/features/analysis/presentation/widgets/guide_v3_card_refine_sheet.dart';

const _owner = 'owner-1';
const _cardKey = 'card-key';

const _pushSpec = GuideV3RefineSpec(
  task: 'push',
  voice: 'default',
  method: 'reaction',
  questionBudget: 1,
  questionCount: 1,
);

const _tensionSpec = GuideV3RefineSpec(
  task: 'tension',
  voice: 'his',
  method: 'invented',
  questionBudget: 0,
  questionCount: 0,
);

Finder _quick(GuideV3RefineQuick quick) =>
    find.byKey(ValueKey('guide-v3-refine-quick-${quick.wire}'));

final _adopt = find.byKey(const ValueKey('guide-v3-refine-adopt'));
final _retry = find.byKey(const ValueKey('guide-v3-refine-retry'));
final _count = find.byKey(const ValueKey('guide-v3-refine-count'));
final _notice = find.byKey(const ValueKey('guide-v3-refine-notice'));
final _pending = find.byKey(const ValueKey('guide-v3-refine-pending'));
final _input = find.byKey(const ValueKey('guide-v3-refine-instruction'));
final _submit = find.byKey(const ValueKey('guide-v3-refine-submit'));

Finder _versionTap(int index) =>
    find.byKey(ValueKey('guide-v3-refine-version-tap-$index'));

String _countText(WidgetTester tester) =>
    tester.widget<Text>(_count).data ?? '';

/// 連點的擋法用真實時鐘，下一次送出前要真的等過那個窗。
Future<void> _waitDebounce(WidgetTester tester) => tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 650)),
    );

bool _chipEnabled(WidgetTester tester, GuideV3RefineQuick quick) =>
    tester.widget<ActionChip>(_quick(quick)).onPressed != null;

/// 假的協調器那一側：照順序回 [outcomes]，記下送出的操作。
class _Actions {
  _Actions({
    List<GuideV3CardRefineOutcome Function(GuideV3RefineOperation? op)>?
        outcomes,
    this.card = const GuideV3CardRefineCardState.empty(),
  }) : outcomes = outcomes ?? [];

  final List<GuideV3CardRefineOutcome Function(GuideV3RefineOperation? op)>
      outcomes;
  final sent = <GuideV3RefineOperation>[];
  var resumes = 0;
  final abandoned = <String>[];
  GuideV3CardRefineCardState card;
  ReplyRefineDraftSnapshot? draft;
  Completer<void>? gate;

  GuideV3CardRefineSheetActions build() => GuideV3CardRefineSheetActions(
        refine: (operation) async {
          sent.add(operation);
          final waitFor = gate;
          if (waitFor != null) await waitFor.future;
          return outcomes.removeAt(0)(operation);
        },
        resume: () async {
          resumes++;
          return outcomes.removeAt(0)(null);
        },
        abandon: (requestId) async {
          abandoned.add(requestId);
          card = GuideV3CardRefineCardState(
            used: card.used,
            exhausted: card.exhausted,
            effectiveTask: card.effectiveTask,
          );
        },
        reloadCard: () async => card,
        reloadDraft: () async => draft,
      );
}

GuideV3CardRefineDelivered _delivered(
  GuideV3RefineOperation operation,
  String text, {
  required String requestId,
  required int used,
}) =>
    GuideV3CardRefineDelivered(
      text: text,
      requestId: requestId,
      operation: operation,
      counted: true,
      card: GuideV3CardRefineCardState(
        used: used,
        exhausted: used >= kGuideV3CardRefineMaxRounds,
      ),
    );

const _pendingContext = GuideV3RefineContext(
  messages: [
    GuideV3RefineContextMessage(isFromMe: false, content: '那家拉麵好想吃'),
  ],
);

const _pendingOperation = GuideV3RefineOperation(
  startText: '週六要不要一起去？',
  instruction: '先不約',
  quick: GuideV3RefineQuick.noInvite,
  spec: _pushSpec,
  anchorText: '週六要不要一起去？',
);

void main() {
  late GuideV3RefineSession session;
  late DateTime now;

  setUp(() {
    now = DateTime.utc(2026, 11, 30, 3);
    session = GuideV3RefineSession(now: () => now);
  });

  Future<void> pumpSheet(
    WidgetTester tester, {
    required _Actions actions,
    String original = '週六要不要一起去？',
    GuideV3RefineSpec spec = _pushSpec,
    ReplyRefineDraftSnapshot? restored,
    bool tooLong = false,
  }) async {
    await tester.binding.setSurfaceSize(const Size(420, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: GuideV3CardRefineSheet(
            key: UniqueKey(),
            originalText: original,
            spec: spec,
            cardKey: _cardKey,
            ownerUserId: _owner,
            session: session,
            initialCard: actions.card,
            actions: actions.build(),
            restored: restored,
            tooLong: tooLong,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('只有選中、展開的那一版有「用這一版」「再來一版」；原句沒有；沒有底部固定的按鈕', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => _delivered(op!, '那家我也一直想吃', requestId: 'req-1', used: 1),
    ]);
    await pumpSheet(tester, actions: actions);
    // 只有原句：沒有兩顆按鈕。
    expect(_adopt, findsNothing);
    expect(_retry, findsNothing);
    expect(find.byKey(const ValueKey('reply-refine-adopt')), findsNothing);

    await tester.tap(_quick(GuideV3RefineQuick.noInvite));
    await tester.pumpAndSettle();
    // 新版本自動選中，按鈕在它的卡片裡。
    expect(_adopt, findsOneWidget);
    expect(_retry, findsOneWidget);
    expect(
      find.descendant(of: _versionTap(1), matching: _adopt),
      findsOneWidget,
    );
    // 選回原句：兩顆按鈕都不見。
    await tester.tap(_versionTap(0));
    await tester.pumpAndSettle();
    expect(_adopt, findsNothing);
    expect(_retry, findsNothing);
  });

  testWidgets('從草稿還原的版本只有「用這一版」；按了帶走那一版的字、requestId、有效任務', (tester) async {
    GuideV3CardRefineAdoption? adopted;
    await tester.binding.setSurfaceSize(const Size(420, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final actions = _Actions();
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async {
              adopted = await showGuideV3CardRefineSheet(
                context,
                originalText: '週六要不要一起去？',
                spec: _pushSpec,
                cardKey: _cardKey,
                ownerUserId: _owner,
                session: session,
                initialCard: actions.card,
                actions: actions.build(),
                restored: const ReplyRefineDraftSnapshot(
                  refinedText: '那家我也一直想吃',
                  requestId: 'req-old',
                  effectiveTask: 'accept',
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('上次調過的'), findsOneWidget);
    expect(_adopt, findsOneWidget);
    expect(_retry, findsNothing);
    // 還原版的有效任務是接住：快捷指令是接住那一組。
    expect(_quick(GuideV3RefineQuick.replyDirect), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.noInvite), findsNothing);
    await tester.tap(_adopt);
    await tester.pumpAndSettle();
    expect(adopted?.text, '那家我也一直想吃');
    expect(adopted?.requestId, 'req-old');
    expect(adopted?.effectiveTask, 'accept');
  });

  testWidgets('快捷指令依任務：推進「先不約、短一點、自然一點」（有問句多「不要問」）；帶張力多「別硬開玩笑」「更幽默」；沒有「更直接」',
      (tester) async {
    await pumpSheet(tester, actions: _Actions());
    expect(_quick(GuideV3RefineQuick.noInvite), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.shorter), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.natural), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.noQuestion), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.funnier), findsNothing);
    expect(_quick(GuideV3RefineQuick.noJoke), findsNothing);
    expect(find.text('更直接'), findsNothing);
    expect(find.text('合成一則'), findsNothing);

    await pumpSheet(
      tester,
      actions: _Actions(),
      original: '妳這樣說我會當真喔',
      spec: _tensionSpec,
    );
    expect(_quick(GuideV3RefineQuick.noJoke), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.funnier), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.noInvite), findsNothing);
    // 沒有問句：不出現「不要問」。
    expect(_quick(GuideV3RefineQuick.noQuestion), findsNothing);
  });

  testWidgets('按快捷指令：帶代碼與固定文字、選中那一版的有效任務；自己打一樣的字不帶代碼', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => _delivered(op!, '那家我也一直想吃', requestId: 'req-1', used: 1),
      (op) => _delivered(op!, '那家我也想吃', requestId: 'req-2', used: 2),
    ]);
    await pumpSheet(tester, actions: actions);
    await tester.tap(_quick(GuideV3RefineQuick.noInvite));
    await tester.pumpAndSettle();
    final first = actions.sent.single;
    expect(first.quick, GuideV3RefineQuick.noInvite);
    expect(first.instruction, '先不約');
    expect(first.startText, '週六要不要一起去？');
    expect(first.anchorText, '週六要不要一起去？');
    expect(first.spec.effectiveTask, 'push');

    // 選中按過「先不約」的那一版：快捷指令換成接住那一組，自己打「先不約」不帶代碼、從這一版接著調。
    expect(_quick(GuideV3RefineQuick.replyDirect), findsOneWidget);
    expect(_quick(GuideV3RefineQuick.noInvite), findsNothing);
    await tester.enterText(_input, '先不約');
    await tester.pump();
    await _waitDebounce(tester);
    await tester.tap(_submit);
    await tester.pumpAndSettle();
    final second = actions.sent.last;
    expect(second.quick, isNull);
    expect(second.instruction, '先不約');
    expect(second.startText, '那家我也一直想吃');
    expect(second.anchorText, '週六要不要一起去？');
    expect(second.spec.effectiveTask, 'accept');
  });

  testWidgets('再來一版：切換選中的版本後按，送的是那一版自己記的操作', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => _delivered(op!, '第一版', requestId: 'req-1', used: 1),
      (op) => _delivered(op!, '第二版', requestId: 'req-2', used: 2),
      (op) => _delivered(op!, '第三版', requestId: 'req-3', used: 3),
    ]);
    await pumpSheet(tester, actions: actions);
    await tester.tap(_quick(GuideV3RefineQuick.noInvite));
    await tester.pumpAndSettle();
    await _waitDebounce(tester);
    await tester.tap(_quick(GuideV3RefineQuick.replyDirect));
    await tester.pumpAndSettle();
    // 選回第 1 版，按「再來一版」。
    await tester.tap(_versionTap(1));
    await tester.pumpAndSettle();
    await _waitDebounce(tester);
    await tester.tap(_retry);
    await tester.pumpAndSettle();
    expect(actions.sent, hasLength(3));
    expect(actions.sent[2], actions.sent[0]);
  });

  testWidgets('次數那一行：前 10 次免費 → 拿到數字之後今天還有 M 次；不提「則」', (tester) async {
    final actions = _Actions(outcomes: [
      (op) {
        session.endSend(_owner, remaining: 7, dayUtc: '2026-11-30');
        return _delivered(op!, '那家我也一直想吃', requestId: 'req-1', used: 1);
      },
    ]);
    await pumpSheet(tester, actions: actions);
    expect(_countText(tester), '這張卡還能調 3 次・今天前 10 次免費');
    await tester.tap(_quick(GuideV3RefineQuick.shorter));
    await tester.pumpAndSettle();
    expect(_countText(tester), '這張卡還能調 2 次・今天還有 7 次免費');
    expect(_countText(tester).contains('則'), isFalse);
  });

  testWidgets('這張卡用完：快捷指令、輸入框、再來一版都停用，「用這一版」照樣能按', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => _delivered(op!, '第三版', requestId: 'req-3', used: 3),
    ], card: const GuideV3CardRefineCardState(used: 2, exhausted: false));
    await pumpSheet(tester, actions: actions);
    expect(_countText(tester), startsWith('這張卡還能調 1 次'));
    await tester.tap(_quick(GuideV3RefineQuick.shorter));
    await tester.pumpAndSettle();
    expect(_countText(tester), startsWith('這張卡還能調 0 次'));
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);
    expect(tester.widget<TextField>(_input).enabled, isFalse);
    expect(tester.widget<OutlinedButton>(_retry).onPressed, isNull);
    expect(tester.widget<FilledButton>(_adopt).onPressed, isNotNull);
    expect(
      tester.widget<Text>(_notice).data,
      '這張卡調過 3 次了，挑一版送出，或換一張卡試試',
    );
  });

  testWidgets('今天的免費次數用完：不能送出；面板開著跨過早上 8 點自己恢復', (tester) async {
    session.endSend(_owner, remaining: 0, dayUtc: '2026-11-30');
    await pumpSheet(tester, actions: _Actions());
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);
    expect(tester.widget<Text>(_notice).data, '今天的免費次數用完了，早上 8 點重新計算');
    now = DateTime.utc(2026, 12, 1, 0, 0, 2);
    await tester.pump(session.untilNextUtcDay() + const Duration(days: 1));
    await tester.pump();
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isTrue);
    expect(_countText(tester), endsWith('今天前 10 次免費'));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('上一次沒拿到結果：提示與兩顆按鈕，快捷指令和輸入框停用；查回拿到那一版', (tester) async {
    final actions = _Actions(
      card: GuideV3CardRefineCardState(
        used: 0,
        exhausted: false,
        pending: GuideV3RefinePending(
          requestId: 'req-1',
          operation: _pendingOperation,
          context: _pendingContext,
          sentAt: DateTime.utc(2026, 11, 30, 2),
        ),
      ),
      outcomes: [
        (_) => _delivered(
              _pendingOperation,
              '那家我也一直想吃',
              requestId: 'req-1',
              used: 1,
            ),
      ],
    );
    await pumpSheet(tester, actions: actions);
    expect(_pending, findsOneWidget);
    expect(find.text('上一次的調整沒有拿到結果，可能已經算過 1 次免費。'), findsOneWidget);
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);
    expect(tester.widget<TextField>(_input).enabled, isFalse);

    // 查回之後提示不見（協調器已經記好、清掉待確認）。
    actions.card = const GuideV3CardRefineCardState(used: 1, exhausted: false);
    await tester.tap(find.byKey(const ValueKey('guide-v3-refine-resume')));
    await tester.pumpAndSettle();
    expect(actions.resumes, 1);
    expect(_pending, findsNothing);
    expect(find.text('那家我也一直想吃'), findsOneWidget);
    expect(_chipEnabled(tester, GuideV3RefineQuick.replyDirect), isTrue);
  });

  testWidgets('查回時還在處理：提示改成「還在處理，請稍後再查」；放棄就清掉、恢復輸入', (tester) async {
    final pendingCard = GuideV3CardRefineCardState(
      used: 0,
      exhausted: false,
      pending: GuideV3RefinePending(
        requestId: 'req-1',
        operation: _pendingOperation,
        context: _pendingContext,
        sentAt: DateTime.utc(2026, 11, 30, 2),
      ),
    );
    final actions = _Actions(card: pendingCard, outcomes: [
      (_) => const GuideV3CardRefineStopped(
            GuideV3CardRefineStop.maybeCounted,
            message: '還在處理，請稍後再查',
          ),
    ]);
    await pumpSheet(tester, actions: actions);
    await tester.tap(find.byKey(const ValueKey('guide-v3-refine-resume')));
    await tester.pumpAndSettle();
    expect(find.text('還在處理，請稍後再查'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('guide-v3-refine-abandon')));
    await tester.pumpAndSettle();
    expect(actions.abandoned, ['req-1']);
    expect(_pending, findsNothing);
    expect(
      tester.widget<Text>(_notice).data,
      '之後再調會算新的一次；上一次如果已經算過，不會退回。',
    );
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isTrue);
  });

  testWidgets('送出後沒拿到結果（可能已計次）：顯示提示，不是錯誤訊息', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => const GuideV3CardRefineStopped(
            GuideV3CardRefineStop.maybeCounted,
            message: '上一次的調整沒有拿到結果，可能已經算過 1 次免費。',
          ),
    ]);
    await pumpSheet(tester, actions: actions);
    actions.card = GuideV3CardRefineCardState(
      used: 0,
      exhausted: false,
      pending: GuideV3RefinePending(
        requestId: 'req-1',
        operation: _pendingOperation,
        context: _pendingContext,
        sentAt: DateTime.utc(2026, 11, 30, 2),
      ),
    );
    await tester.tap(_quick(GuideV3RefineQuick.noInvite));
    await tester.pumpAndSettle();
    expect(_pending, findsOneWidget);
    expect(_notice, findsNothing);
  });

  testWidgets('錯誤的文案照協調器給的顯示（例如確認已計次、功能停用）', (tester) async {
    final actions = _Actions(outcomes: [
      (op) => const GuideV3CardRefineStopped(
            GuideV3CardRefineStop.confirmedCounted,
            message: '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。',
          ),
      (op) {
        session.disable();
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.disabled,
          message: '這個功能暫時不能用。',
        );
      },
    ]);
    await pumpSheet(tester, actions: actions);
    await tester.tap(_quick(GuideV3RefineQuick.shorter));
    await tester.pumpAndSettle();
    expect(
      tester.widget<Text>(_notice).data,
      '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。',
    );
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isTrue);
    await _waitDebounce(tester);
    await tester.tap(_quick(GuideV3RefineQuick.shorter));
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(_notice).data, '這個功能暫時不能用。');
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);
  });

  testWidgets('對話太長：不能送出，提示這張卡沒辦法再調', (tester) async {
    await pumpSheet(tester, actions: _Actions(), tooLong: true);
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);
    expect(tester.widget<Text>(_notice).data, '這段對話太長，這張卡沒辦法再調');
  });

  testWidgets('另一個面板正在調整中：不能送出；那一筆做完後看到它調好的版本（只有「用這一版」）', (tester) async {
    final release = Completer<void>();
    unawaited(session.withCardLane(_cardKey, () => release.future));
    final actions = _Actions();
    await pumpSheet(tester, actions: actions);
    expect(tester.widget<Text>(_notice).data, '這張卡正在調整中');
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isFalse);

    actions.card = const GuideV3CardRefineCardState(used: 1, exhausted: false);
    actions.draft = const ReplyRefineDraftSnapshot(
      refinedText: '那家我也一直想吃',
      requestId: 'req-bg',
      effectiveTask: 'push',
    );
    release.complete();
    await tester.pumpAndSettle();
    expect(find.text('上次調過的'), findsOneWidget);
    expect(_adopt, findsOneWidget);
    expect(_retry, findsNothing);
    expect(_countText(tester), startsWith('這張卡還能調 2 次'));
    expect(_chipEnabled(tester, GuideV3RefineQuick.shorter), isTrue);
  });

  testWidgets('登入的帳號換了：面板馬上關掉', (tester) async {
    final accounts = StreamController<String?>();
    addTearDown(accounts.close);
    GuideV3CardRefineAdoption? adopted;
    var closed = false;
    final actions = _Actions();
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async {
              adopted = await showGuideV3CardRefineSheet(
                context,
                originalText: '週六要不要一起去？',
                spec: _pushSpec,
                cardKey: _cardKey,
                ownerUserId: _owner,
                session: session,
                initialCard: actions.card,
                actions: actions.build(),
                accountChanges: accounts.stream,
              );
              closed = true;
            },
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('再調一下'), findsOneWidget);
    accounts.add(_owner);
    await tester.pumpAndSettle();
    expect(find.text('再調一下'), findsOneWidget);
    accounts.add('someone-else');
    await tester.pumpAndSettle();
    expect(find.text('再調一下'), findsNothing);
    expect(closed, isTrue);
    expect(adopted, isNull);
  });
}
