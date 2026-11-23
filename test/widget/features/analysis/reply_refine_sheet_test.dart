import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/presentation/widgets/reply_refine_sheet.dart';

Widget _wrap(Widget child) => MaterialApp(home: Scaffold(body: child));

Finder _quick(String instruction) =>
    find.byKey(ValueKey('reply-refine-quick-$instruction'));

void main() {
  setUp(() => TestWidgetsFlutterBinding.ensureInitialized());

  Future<void> pumpSheet(
    WidgetTester tester, {
    required ReplyRefineRequest onRefine,
    int? freeRemaining,
    bool freeRemainingStale = false,
    String originalText = '這週要不要一起喝杯咖啡？',
    String? restoredText,
    String? restoredRequestId,
    List<String> quickInstructions = kRefineQuickInstructions,
  }) async {
    await tester.binding.setSurfaceSize(const Size(420, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      _wrap(
        ReplyRefineSheet(
          originalText: originalText,
          onRefine: onRefine,
          freeRemaining: freeRemaining,
          freeRemainingStale: freeRemainingStale,
          restoredText: restoredText,
          restoredRequestId: restoredRequestId,
          quickInstructions: quickInstructions,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('快捷指令調完會堆一個新版本，並以新版本為下一輪的原句', (tester) async {
    final seenTexts = <String>[];
    await pumpSheet(
      tester,
      freeRemaining: 4,
      onRefine: ({required currentText, required instruction}) async {
        seenTexts.add(currentText);
        return ReplyRefineOutcome(
          refinedText: '調過第 ${seenTexts.length} 次：$instruction',
          freeRemaining: 4 - seenTexts.length,
          requestId: 'req-${seenTexts.length}',
        );
      },
    );

    expect(find.text('今天還有 4 次免費微調。'), findsOneWidget);

    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();

    expect(find.text('調過第 1 次：短一點'), findsWidgets);
    expect(find.text('今天還有 3 次免費微調。'), findsOneWidget);
    expect(
        find.byKey(const ValueKey('reply-refine-version-1')), findsOneWidget);

    // 迭代：第二次要調的是上一輪的結果，不是最初的原句。
    // debounce 用真實時鐘擋連點，所以這裡要真的等過那個窗。
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 700)),
    );
    await tester.pumpAndSettle();
    await tester.tap(_quick('白話一點'));
    await tester.pumpAndSettle();

    expect(seenTexts, ['這週要不要一起喝杯咖啡？', '調過第 1 次：短一點']);
  });

  testWidgets('送出中鎖住輸入，連點不會送出第二次', (tester) async {
    var calls = 0;
    final gate = Completer<void>();
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async {
        calls += 1;
        await gate.future;
        return const ReplyRefineOutcome(refinedText: '調過了');
      },
    );

    await tester.tap(_quick('短一點'));
    await tester.pump();
    await tester.tap(_quick('短一點'), warnIfMissed: false);
    await tester.tap(_quick('白話一點'), warnIfMissed: false);
    await tester.pump();

    expect(calls, 1);

    gate.complete();
    await tester.pumpAndSettle();
    expect(find.text('調過了'), findsWidgets);
  });

  testWidgets('免費次數用完要在動手前就講清楚接下來會扣', (tester) async {
    await pumpSheet(
      tester,
      freeRemaining: 0,
      onRefine: ({required currentText, required instruction}) async => null,
    );

    expect(find.text('今天的免費次數用完了，接下來每次微調使用 1 則。'), findsOneWidget);
  });

  testWidgets('還沒問過 server 時只講免費上限，不謊報剩餘次數', (tester) async {
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async => null,
    );

    expect(find.text('今天前 $kRefineFreeDailyLimit 次微調免費。'), findsOneWidget);
  });

  testWidgets('失敗只顯示訊息，不得多堆一個版本', (tester) async {
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async {
        throw Exception('boom');
      },
    );

    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('reply-refine-error')), findsOneWidget);
    expect(find.byKey(const ValueKey('reply-refine-version-1')), findsNothing);
  });

  testWidgets('失敗之後不得繼續宣稱還有 N 次免費', (tester) async {
    // server 有一條真路徑是「免費額度已授權、結算才失敗」，額度表沒有退款
    // 函式。此時畫面上的剩餘次數已經過期，繼續顯示它等於在扣費前給錯誤揭露。
    await pumpSheet(
      tester,
      freeRemaining: 1,
      onRefine: ({required currentText, required instruction}) async {
        throw Exception('boom');
      },
    );

    expect(find.text('今天還有 1 次免費微調。'), findsOneWidget);

    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();

    expect(find.text('今天還有 1 次免費微調。'), findsNothing);
    expect(find.text('免費次數待確認，下一次微調可能會使用 1 則。'), findsOneWidget);
  });

  testWidgets('失敗後再調成功，權威餘額要把待確認狀態蓋回去', (tester) async {
    var calls = 0;
    await pumpSheet(
      tester,
      freeRemaining: 3,
      onRefine: ({required currentText, required instruction}) async {
        calls += 1;
        if (calls == 1) throw Exception('boom');
        return const ReplyRefineOutcome(
          refinedText: '喝杯咖啡？',
          requestId: 'req-2',
          freeRemaining: 2,
          chargedQuota: false,
        );
      },
    );

    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();
    expect(find.text('免費次數待確認，下一次微調可能會使用 1 則。'), findsOneWidget);

    await tester
        .runAsync(() => Future.delayed(const Duration(milliseconds: 700)));
    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();

    expect(find.text('今天還有 2 次免費微調。'), findsOneWidget);
  });

  testWidgets('上次失敗後關掉重開（呼叫端帶進待確認）：一打開就講待確認，成功帶回數字才換回來', (tester) async {
    await pumpSheet(
      tester,
      freeRemaining: 1,
      freeRemainingStale: true,
      onRefine: ({required currentText, required instruction}) async =>
          const ReplyRefineOutcome(
        refinedText: '喝杯咖啡？',
        requestId: 'req-1',
        freeRemaining: 0,
      ),
    );

    expect(find.text('今天還有 1 次免費微調。'), findsNothing);
    expect(find.text('免費次數待確認，下一次微調可能會使用 1 則。'), findsOneWidget);

    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();

    expect(find.text('今天的免費次數用完了，接下來每次微調使用 1 則。'), findsOneWidget);
  });

  testWidgets('自由指令長度上限與 server 對齊', (tester) async {
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async => null,
    );

    final field = tester.widget<TextField>(
      find.byKey(const ValueKey('reply-refine-instruction')),
    );
    expect(field.maxLength, kMaxRefineInstructionLength);
  });

  testWidgets('快捷指令不得出現升溫或改變邀約方向的捷徑', (tester) async {
    for (final instruction in kRefineQuickInstructions) {
      expect(instruction.contains('撩'), isFalse);
      expect(instruction.contains('直接'), isFalse);
    }
  });

  testWidgets('v3 任務卡用自己的四顆快捷指令；一般回覆那一組不變', (tester) async {
    expect(kRefineQuickInstructions, ['太油了，自然一點', '短一點', '白話一點', '語氣溫和一點']);
    expect(kGuideV3RefineQuickInstructions, ['短一點', '自然一點', '更直接', '更幽默']);

    final sent = <String>[];
    await pumpSheet(
      tester,
      originalText: '好啊\n那就週六，我來訂位',
      quickInstructions: kGuideV3RefineQuickInstructions,
      onRefine: ({required currentText, required instruction}) async {
        sent.add('$instruction|$currentText');
        return const ReplyRefineOutcome(
          refinedText: '好啊\n週六我來訂位',
          requestId: 'req-v3',
        );
      },
    );
    for (final chip in kGuideV3RefineQuickInstructions) {
      expect(_quick(chip), findsOneWidget, reason: chip);
    }
    expect(_quick('語氣溫和一點'), findsNothing);
    expect(_quick('太油了，自然一點'), findsNothing);
    // 多則卡的每一則各占一行。
    expect(find.text('好啊\n那就週六，我來訂位'), findsOneWidget);

    await tester.tap(_quick('更直接'));
    await tester.pumpAndSettle();
    expect(sent, ['更直接|好啊\n那就週六，我來訂位']);
    expect(find.text('好啊\n週六我來訂位'), findsWidgets);
  });

  testWidgets('接回 24 小時內的上一版：直接從那一版繼續調', (tester) async {
    final seenTexts = <String>[];
    await pumpSheet(
      tester,
      restoredText: '上次調到一半的版本',
      restoredRequestId: 'req-restored',
      onRefine: ({required currentText, required instruction}) async {
        seenTexts.add(currentText);
        return const ReplyRefineOutcome(refinedText: '再調過的');
      },
    );

    // 目前版本卡與版本列都標著同一個標籤。
    expect(find.text('上次調過的'), findsWidgets);
    expect(
        find.byKey(const ValueKey('reply-refine-version-1')), findsOneWidget);
    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();
    expect(seenTexts, ['上次調到一半的版本']);
  });

  testWidgets('暫存的版本和原句一樣時不多堆一層', (tester) async {
    await pumpSheet(
      tester,
      originalText: '原句',
      restoredText: '  原句  ',
      onRefine: ({required currentText, required instruction}) async => null,
    );

    expect(find.byKey(const ValueKey('reply-refine-version-1')), findsNothing);
  });

  testWidgets('採用版本會把選中的那一版與其 requestId 一起帶回去', (tester) async {
    ReplyRefineSheetResult? result;
    await tester.binding.setSurfaceSize(const Size(420, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      _wrap(
        Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              result = await showReplyRefineSheet(
                context,
                originalText: '原句',
                onRefine: (
                        {required currentText, required instruction}) async =>
                    const ReplyRefineOutcome(
                  refinedText: '調過的句子',
                  requestId: 'req-1',
                ),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(_quick('短一點'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('reply-refine-adopt')));
    await tester.pumpAndSettle();

    expect(result?.adoptedText, '調過的句子');
    expect(result?.isRefined, isTrue);
    expect(result?.requestId, 'req-1');
  });

  // 2026-11-23 Codex 主審 P1：付費身分要等面板真的把這一版畫出來才結案。面板在結果回來前
  // 就關掉時不結案，使用者重開同一張卡再按同一個指令會走 replay、不重扣。
  testWidgets('這一版畫出來之後才結案付費身分（onPresented 只呼叫一次）', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    var presented = 0;
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async =>
          ReplyRefineOutcome(
        refinedText: '週末喝杯咖啡？',
        requestId: 'req-1',
        onPresented: () async => presented++,
      ),
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pumpAndSettle();
    expect(find.text('週末喝杯咖啡？'), findsWidgets);
    expect(presented, 1);
  });

  testWidgets('結果回來前面板就關掉：不結案付費身分', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    var presented = 0;
    final pending = Completer<ReplyRefineOutcome?>();
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) =>
          pending.future,
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pump();
    // 關掉面板（整棵樹換掉，面板 dispose），結果之後才回來。
    await tester.pumpWidget(_wrap(const SizedBox()));
    pending.complete(
      ReplyRefineOutcome(
        refinedText: '週末喝杯咖啡？',
        requestId: 'req-1',
        onPresented: () async => presented++,
      ),
    );
    await tester.pumpAndSettle();
    expect(presented, 0);
  });

  testWidgets('App 不在前景時結果回來：不結案付費身分', (tester) async {
    var presented = 0;
    await pumpSheet(
      tester,
      onRefine: ({required currentText, required instruction}) async {
        tester.binding
            .handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        return ReplyRefineOutcome(
          refinedText: '週末喝杯咖啡？',
          requestId: 'req-1',
          onPresented: () async => presented++,
        );
      },
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pump();
    await tester.pump();
    expect(presented, 0);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  });

  // 2026-11-23 Codex 主審第 2 輪 P1：面板正在關（退場動畫中 State 還掛著）或被別的頁面
  // 蓋住時結果才回來，也不能結案。
  Future<void> openRealSheet(
    WidgetTester tester,
    ReplyRefineRequest onRefine,
  ) async {
    await tester.binding.setSurfaceSize(const Size(420, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              key: const ValueKey('open-refine'),
              onPressed: () => showReplyRefineSheet(
                context,
                originalText: '這週要不要一起喝杯咖啡？',
                onRefine: onRefine,
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('open-refine')));
    await tester.pumpAndSettle();
  }

  testWidgets('面板正在關（退場動畫中）時結果才回來：不結案', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    var presented = 0;
    final pending = Completer<ReplyRefineOutcome?>();
    await openRealSheet(
      tester,
      ({required currentText, required instruction}) => pending.future,
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pump();
    tester.state<NavigatorState>(find.byType(Navigator)).pop();
    await tester.pump(const Duration(milliseconds: 16));
    expect(find.byType(ReplyRefineSheet), findsOneWidget);
    pending.complete(
      ReplyRefineOutcome(
        refinedText: '週末喝杯咖啡？',
        requestId: 'req-1',
        onPresented: () async => presented++,
      ),
    );
    await tester.pump(const Duration(milliseconds: 16));
    await tester.pumpAndSettle();
    expect(find.byType(ReplyRefineSheet), findsNothing);
    expect(presented, 0);
  });

  testWidgets('被別的頁面蓋住時結果回來：不結案', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    var presented = 0;
    final pending = Completer<ReplyRefineOutcome?>();
    await openRealSheet(
      tester,
      ({required currentText, required instruction}) => pending.future,
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pump();
    unawaited(
      showDialog<void>(
        context: tester.element(find.byType(ReplyRefineSheet)),
        builder: (_) => const AlertDialog(content: Text('蓋住')),
      ),
    );
    // 送出中有轉圈動畫，不能 pumpAndSettle；等對話框進場完。
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('蓋住'), findsOneWidget);
    pending.complete(
      ReplyRefineOutcome(
        refinedText: '週末喝杯咖啡？',
        requestId: 'req-1',
        onPresented: () async => presented++,
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(presented, 0);
  });

  testWidgets('真的面板（modal route）上畫出來：結案一次', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    var presented = 0;
    await openRealSheet(
      tester,
      ({required currentText, required instruction}) async =>
          ReplyRefineOutcome(
        refinedText: '週末喝杯咖啡？',
        requestId: 'req-1',
        onPresented: () async => presented++,
      ),
    );
    await tester.tap(_quick(kRefineQuickInstructions.first));
    await tester.pumpAndSettle();
    expect(presented, 1);
  });
}
