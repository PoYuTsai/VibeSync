import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:vibesync/core/theme/app_theme.dart';
import 'package:vibesync/features/analysis/domain/entities/analysis_record.dart';
import 'package:vibesync/features/analysis/presentation/screens/analysis_record_detail_screen.dart';
import 'package:vibesync/features/analysis/presentation/screens/partner_analysis_records_screen.dart';
import 'package:vibesync/features/analysis/presentation/widgets/analysis_platform_picker.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';
import 'package:vibesync/features/subscription/domain/services/subscription_tier_helper.dart';
import '../../../helpers/text_not_clipped.dart';

String _snapshot() => jsonEncode({
      'enthusiasm': {'score': 72, 'level': 'warm'},
      'strategy': '先接住她提到的旅行，再分享一個短故事。',
      'gameStage': {
        'current': 'premise',
        'status': 'normal',
        'nextStep': '延伸共同話題',
      },
      'psychology': {
        'subtext': '她願意多分享，是可以繼續接球的訊號。',
        'shitTest': {
          'detected': true,
          'suggestion': '她在確認你是不是只會嘴上說說。',
        },
        'qualificationSignal': true,
      },
      'topicDepth': {
        'current': 'personal',
        'suggestion': '從旅行經驗聊到她在意的生活感受。',
      },
      'healthCheck': {
        'issues': ['連續問句偏多'],
        'suggestions': ['先分享再提一個問題'],
      },
      'dimensions': {
        'heat': 72,
        'engagement': 68,
        'topicDepth': 64,
        'replyWillingness': 75,
        'emotionalConnection': 61,
      },
      'replies': {
        'extend': '聽起來超有趣，哪一段最讓妳印象深刻？',
        'resonate': '我也很喜歡那種意外找到小店的驚喜感。',
        'tease': '妳這樣講，我要先懷疑妳是不是台南美食臥底。',
        'humor': '收到，下次行程直接交給妳這位民間米其林。',
        'coldRead': '感覺妳旅行時比起踩景點，更在意遇到的小驚喜。',
      },
      'finalRecommendation': {
        'pick': 'extend',
        'content': '聽起來超有趣，哪一段最讓妳印象深刻？',
        'reason': '順著她主動分享的內容延伸，回覆壓力比較低。',
        'psychology': '讓她感覺你真的有在聽，而不是急著換話題。',
      },
      'reminder': '別急著證明自己，先觀察她是否也願意投入。',
    });

AnalysisRecord _record({
  required String id,
  required DateTime createdAt,
  required String preview,
  String? sourcePlatform,
  String? analysisSnapshotJson,
  String gameStageLabel = '建立男女感',
}) {
  return AnalysisRecord(
    id: id,
    ownerUserId: 'user-1',
    conversationId: 'conversation-$id',
    partnerId: 'partner-1',
    subjectName: '小雲',
    segmentStart: 0,
    segmentEnd: 2,
    createdAt: createdAt,
    messages: [
      AnalysisRecordMessage(
        id: '$id-1',
        content: '妳週末去哪裡玩？',
        isFromMe: true,
        timestamp: createdAt,
      ),
      AnalysisRecordMessage(
        id: '$id-2',
        content: preview,
        isFromMe: false,
        timestamp: createdAt.add(const Duration(minutes: 1)),
        quotedReplyPreview: '妳週末去哪裡玩？',
        quotedReplyPreviewIsFromMe: true,
      ),
    ],
    analysisSnapshotJson: analysisSnapshotJson ?? _snapshot(),
    analyzedContentRevision: 'revision-$id',
    completionKey: 'completion-$id',
    sourcePlatform: sourcePlatform,
    enthusiasmScore: 72,
    gameStageLabel: gameStageLabel,
  );
}

AnalysisRecord _guideV3Record({required String id, required DateTime at}) {
  final base = _record(id: id, createdAt: at, preview: '新流程的片段');
  return AnalysisRecord(
    id: base.id,
    ownerUserId: base.ownerUserId,
    conversationId: base.conversationId,
    partnerId: base.partnerId,
    subjectName: base.subjectName,
    segmentStart: base.segmentStart,
    segmentEnd: base.segmentEnd,
    createdAt: base.createdAt,
    messages: base.messages,
    analysisSnapshotJson: jsonEncode({
      'guideVersion': 'v3.4',
      'read': {'decision': 'send', 'light': 'yellow', 'judgment': '她有在接'},
      'cards': [],
      'partial': false,
    }),
    analyzedContentRevision: base.analyzedContentRevision,
    completionKey: base.completionKey,
    sourcePlatform: base.sourcePlatform,
    enthusiasmScore: null,
    gameStageLabel: '',
    guideVersion: 'v3.4',
    guideV3Light: 'yellow',
  );
}

/// 目前方案：回看紀錄不分方案（免費也看全部的卡，Eric 2026-10-19），測試用來確認這件事。
class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(String tier) {
    final limits = SubscriptionTierHelper.limitsFor(tier);
    state = SubscriptionState(
      tier: tier,
      monthlyLimit: limits.monthly,
      dailyLimit: limits.daily,
    );
  }

  @override
  Future<void> refresh() async {}

  @override
  Future<void> syncWithRevenueCat() async {}
}

/// 伺服器改成免費也看全部的卡之前（Eric 2026-10-19）存的免費 v3 紀錄：排了 3 張，只寫了
/// 第 1 張，後兩張鎖住。
AnalysisRecord _freeLockedGuideV3Record() {
  final base = _guideV3Record(id: 'v3-free-locked', at: DateTime(2026, 10, 17));
  return AnalysisRecord(
    id: base.id,
    ownerUserId: base.ownerUserId,
    conversationId: base.conversationId,
    partnerId: base.partnerId,
    subjectName: base.subjectName,
    segmentStart: base.segmentStart,
    segmentEnd: base.segmentEnd,
    createdAt: base.createdAt,
    messages: base.messages,
    analysisSnapshotJson: jsonEncode({
      'guideVersion': 'v3.5',
      'read': {
        'guideVersion': 'v3.5',
        'decision': 'send',
        'light': 'green',
        'judgment': '她主動分享週末的事，可以往前一步。',
        'plannedCards': [
          {'slot': 1, 'task': 'accept', 'locked': false},
          {'slot': 2, 'task': 'tension', 'locked': true},
          {'slot': 3, 'task': 'push', 'locked': true},
        ],
      },
      'cards': [
        {
          'slot': 1,
          'task': 'accept',
          'method': 'reaction',
          'voice': 'default',
          'messages': ['哪一家？我也想去吃吃看'],
          'hasInventedDetail': false,
          'hasBlank': false,
        },
      ],
      'partial': false,
    }),
    analyzedContentRevision: base.analyzedContentRevision,
    completionKey: base.completionKey,
    sourcePlatform: base.sourcePlatform,
    enthusiasmScore: null,
    gameStageLabel: '',
    guideVersion: 'v3.5',
    guideV3Light: 'green',
  );
}

void main() {
  // ── 免費也看全部的卡（Bruce PR #97，Eric 2026-10-19）：舊的免費紀錄回看也不出鎖卡區塊、不推升級 ──
  testWidgets('不分方案回看免費時存的紀錄：不出鎖卡區塊、不推升級，看得到的卡照樣能用', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    for (final tier in [
      SubscriptionTierHelper.free,
      SubscriptionTierHelper.starter,
      SubscriptionTierHelper.essential,
    ]) {
      final record = _freeLockedGuideV3Record();
      final snapshotBefore = record.analysisSnapshotJson;
      // 每一輪換新的 ProviderScope：同一個 scope 重建時 override 不會換掉。
      await tester.pumpWidget(ProviderScope(
        key: ValueKey(tier),
        overrides: [
          subscriptionProvider.overrideWith(
            (ref) => _SeededSubscriptionNotifier(tier),
          ),
        ],
        child: MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
      ));
      expect(
        ProviderScope.containerOf(
          tester.element(find.byType(AnalysisRecordDetailScreen)),
        ).read(subscriptionProvider).tier,
        tier,
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('guide-v3-locked-block')), findsNothing,
          reason: tier);
      expect(find.textContaining('付費方案還有'), findsNothing, reason: tier);
      expect(find.text('看方案'), findsNothing, reason: tier);
      expect(find.byKey(const ValueKey('guide-v3-card-1-copy')), findsOneWidget,
          reason: tier);
      expect(record.analysisSnapshotJson, snapshotBefore, reason: '紀錄不改');
    }
  });

  testWidgets('新流程紀錄詳情：判讀與任務卡，沒有熱度卡；有空格要先填', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 1400));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final base = _guideV3Record(id: 'v3-detail', at: DateTime(2026, 10, 17));
    final record = AnalysisRecord(
      id: base.id,
      ownerUserId: base.ownerUserId,
      conversationId: base.conversationId,
      partnerId: base.partnerId,
      subjectName: base.subjectName,
      segmentStart: base.segmentStart,
      segmentEnd: base.segmentEnd,
      createdAt: base.createdAt,
      messages: base.messages,
      analysisSnapshotJson: jsonEncode({
        'guideVersion': 'v3.4',
        'read': {
          'guideVersion': 'v3.4',
          'decision': 'send',
          'light': 'yellow',
          'judgment': '她在問你的事，先接住再說。',
          'plannedCards': [
            {'slot': 1, 'task': 'accept', 'locked': false},
            {'slot': 2, 'task': 'push', 'locked': true},
          ],
        },
        'cards': [
          {
            'slot': 1,
            'task': 'accept',
            'method': 'blank',
            'voice': 'default',
            'messages': ['我是做＿＿的'],
            'hasInventedDetail': false,
            'hasBlank': true,
          },
        ],
        'partial': false,
      }),
      analyzedContentRevision: base.analyzedContentRevision,
      completionKey: base.completionKey,
      sourcePlatform: base.sourcePlatform,
      enthusiasmScore: null,
      gameStageLabel: '',
      guideVersion: 'v3.4',
      guideV3Light: 'yellow',
    );

    await tester.pumpWidget(ProviderScope(
      overrides: [
        subscriptionProvider.overrideWith(
          (ref) => _SeededSubscriptionNotifier(SubscriptionTierHelper.free),
        ),
      ],
      child: MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    ));
    await tester.pumpAndSettle();

    expect(
        find.byKey(const ValueKey('analysis-record-score-card')), findsNothing);
    expect(find.text('局面判讀'), findsOneWidget);
    expect(find.text('黃燈'), findsOneWidget);
    expect(find.text('她在問你的事，先接住再說。'), findsOneWidget);
    expect(find.text('接住'), findsOneWidget);
    expect(find.text('填好空格再複製'), findsOneWidget);
    expect(find.byKey(const ValueKey('guide-v3-card-1-copy')), findsNothing);
    // 「再調一下」只在結果頁的最終結果給，紀錄頁不給（Eric 2026-10-18）。
    expect(find.text('再調一下'), findsNothing);
    // 免費方案當時沒寫的卡（舊紀錄裡標 locked）：不畫、不推升級（Eric 2026-10-19）。
    expect(find.text('推進'), findsNothing);
    expect(find.textContaining('付費方案還有'), findsNothing);
    expect(find.byKey(const ValueKey('guide-v3-locked-block')), findsNothing);
    expect(find.text('這筆分析內容暫時無法顯示，但上方聊天片段仍完整保留。'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('新流程紀錄帶了關係狀態與說明（Bruce 2026-10-19 路線二）：跟結果頁一樣畫關係狀態卡與為什麼這樣回，雷達不分方案',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 2000));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final base = _guideV3Record(id: 'v3-relation', at: DateTime(2026, 10, 20));
    final record = AnalysisRecord(
      id: base.id,
      ownerUserId: base.ownerUserId,
      conversationId: base.conversationId,
      partnerId: base.partnerId,
      subjectName: base.subjectName,
      segmentStart: base.segmentStart,
      segmentEnd: base.segmentEnd,
      createdAt: base.createdAt,
      messages: base.messages,
      analysisSnapshotJson: jsonEncode({
        'guideVersion': 'v3.6',
        'read': {
          'guideVersion': 'v3.6',
          'decision': 'send',
          'light': 'green',
          'judgment': '她主動回來聊。',
          'inviteReadiness': 'none',
          'relation': {
            'stage': 'premise',
            'heat': 72,
            'dimensions': {
              'heat': 72,
              'engagement': 70,
              'topicDepth': 45,
              'replyWillingness': 78,
              'emotionalConnection': 60,
            },
            'herMove': 'high_point',
            'willingness': 'high',
          },
          'plannedCards': [
            {'slot': 1, 'task': 'accept', 'locked': false},
          ],
        },
        'cards': [
          {
            'slot': 1,
            'task': 'accept',
            'method': 'reaction',
            'voice': 'default',
            'messages': ['那當然 我挑的欸'],
            'hasInventedDetail': false,
            'hasBlank': false,
          },
        ],
        'partial': false,
        'cardExplains': [
          {'card': 1, 'text': '接住她誇你，用短短一句收下。'},
        ],
      }),
      analyzedContentRevision: base.analyzedContentRevision,
      completionKey: base.completionKey,
      sourcePlatform: base.sourcePlatform,
      // 紀錄不寫熱度（列表照舊顯示燈號），階段照 v2 的寫法。
      enthusiasmScore: null,
      gameStageLabel: '建立男女感',
      guideVersion: 'v3.6',
      guideV3Light: 'green',
    );

    await tester.pumpWidget(ProviderScope(
      overrides: [
        subscriptionProvider.overrideWith(
          (ref) => _SeededSubscriptionNotifier(SubscriptionTierHelper.free),
        ),
      ],
      child: MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('guide-v3-relation')), findsOneWidget);
    expect(find.text('分享開心的事'), findsOneWidget);
    expect(find.text('還沒提過見面'), findsOneWidget);
    expect(find.text('接住她誇你，用短短一句收下。'), findsOneWidget);
    final toggle = find.byKey(const ValueKey('guide-v3-relation-detail'));
    await tester.ensureVisible(toggle);
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(
        find.byKey(const ValueKey('guide-v3-relation-radar')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('新流程紀錄在列表顯示燈號，不顯示熱度（Eric 2026-10-17）', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final v2 = _record(
      id: 'v2',
      createdAt: DateTime(2026, 10, 16, 21),
      preview: '舊流程的片段',
    );
    final v3 = _guideV3Record(id: 'v3', at: DateTime(2026, 10, 17, 21));

    await tester.pumpWidget(
      MaterialApp(
        home: PartnerAnalysisRecordsScreen(
          subjectName: '小雲',
          metVia: null,
          records: [v2, v3],
          platformForRecord: (record) => record.sourcePlatform,
          onSetMetVia: (_) {},
          onDelete: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('2 則訊息 · 黃燈'), findsOneWidget);
    expect(find.textContaining('本次投入'), findsOneWidget, reason: '只有舊流程那筆');
    expect(tester.takeException(), isNull);
  });

  testWidgets('平台 picker 提供常用平台、暫不設定與自訂值', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 800));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    AnalysisPlatformPickerResult? selection;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async {
                selection = await showAnalysisPlatformPicker(context);
              },
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    for (final platform in commonAnalysisPlatforms) {
      expect(find.text(platform), findsOneWidget);
    }
    expect(find.text('暫不設定'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('analysis-platform-unset')),
      findsOneWidget,
    );
    expect(find.text('未分類'), findsNothing);

    await tester.tap(find.text('其他平台'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('analysis-platform-custom-input')),
      'Discord',
    );
    await tester.tap(
      find.byKey(const ValueKey('analysis-platform-custom-confirm')),
    );
    await tester.pumpAndSettle();

    expect(selection?.platform, 'Discord');
    expect(tester.takeException(), isNull);
  });

  testWidgets('紀錄抽屜最新優先、只篩選已知平台，並從詳情刪除', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final older = _record(
      id: 'older',
      createdAt: DateTime(2026, 7, 10, 21),
      preview: 'LINE 上的舊片段',
      sourcePlatform: 'LINE',
    );
    final newer = _record(
      id: 'newer',
      createdAt: DateTime(2026, 7, 12, 21),
      preview: 'Omi 上的新片段',
      sourcePlatform: 'Omi',
    );
    final unknownSource = _record(
      id: 'unknown-source',
      createdAt: DateTime(2026, 7, 11, 21),
      preview: '還沒標記平台的片段',
    );
    AnalysisRecord? deleted;

    await tester.pumpWidget(
      MaterialApp(
        home: PartnerAnalysisRecordsScreen(
          subjectName: '名字非常長但仍然不能讓窄螢幕爆版的小雲',
          metVia: 'Omi',
          records: [older, newer, unknownSource],
          platformForRecord: (record) => record.sourcePlatform,
          onSetMetVia: (_) {},
          onDelete: (record) => deleted = record,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('每次分析獨立保存，不會串成逐字稿'), findsOneWidget);
    expect(find.text('認識於 Omi'), findsOneWidget);
    expect(find.text('全部 3'), findsOneWidget);
    expect(find.text('Omi 1'), findsOneWidget);
    expect(find.text('LINE 1'), findsOneWidget);
    expect(find.text('未分類'), findsNothing);
    expect(find.textContaining('本次投入 72'), findsNWidgets(3));
    expect(find.byIcon(Icons.delete_outline_rounded), findsNothing);
    expect(
      tester.getTopLeft(find.text('她說：「Omi 上的新片段」')).dy,
      lessThan(
        tester.getTopLeft(find.text('她說：「LINE 上的舊片段」')).dy,
      ),
    );

    await tester.tap(
      find.byKey(const ValueKey('analysis-record-filter-LINE')),
    );
    await tester.pumpAndSettle();
    expect(find.text('她說：「LINE 上的舊片段」'), findsOneWidget);
    expect(find.text('她說：「Omi 上的新片段」'), findsNothing);
    expect(find.text('她說：「還沒標記平台的片段」'), findsNothing);

    await tester.tap(
      find.byKey(const ValueKey('analysis-record-older')),
    );
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('analysis-record-detail-menu')),
      findsOneWidget,
    );
    expect(find.byIcon(Icons.delete_outline_rounded), findsNothing);
    await tester.tap(
      find.byKey(const ValueKey('analysis-record-detail-menu')),
    );
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('analysis-record-delete-action')),
    );
    await tester.pumpAndSettle();
    expect(find.text('刪除這筆分析？'), findsOneWidget);
    await tester.tap(
      find.byKey(const ValueKey('analysis-record-delete-confirm')),
    );
    await tester.pumpAndSettle();

    expect(deleted?.id, 'older');
    expect(find.text('她說：「LINE 上的舊片段」'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('批次刪除：選取→多選→確認後逐筆刪、離開選取模式', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final older = _record(
      id: 'older',
      createdAt: DateTime(2026, 7, 10, 21),
      preview: 'LINE 上的舊片段',
      sourcePlatform: 'LINE',
    );
    final newer = _record(
      id: 'newer',
      createdAt: DateTime(2026, 7, 12, 21),
      preview: 'Omi 上的新片段',
      sourcePlatform: 'Omi',
    );
    final third = _record(
      id: 'third',
      createdAt: DateTime(2026, 7, 11, 21),
      preview: '還沒標記平台的片段',
    );
    final deletedIds = <String>[];

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.darkTheme,
        home: Scaffold(
          body: PartnerAnalysisRecordsScreen(
            subjectName: '小雲',
            records: [older, newer, third],
            platformForRecord: (record) => record.sourcePlatform,
            onDelete: (record) => deletedIds.add(record.id),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('analysis-record-select')));
    await tester.pump();
    expect(find.text('已選 0 筆'), findsOneWidget);

    // 選取模式點卡片是勾選，不是進詳情。
    await tester.tap(find.byKey(const ValueKey('analysis-record-newer')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('analysis-record-older')));
    await tester.pump();
    expect(find.text('已選 2 筆'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('analysis-record-detail-menu')),
      findsNothing,
    );

    expectButtonTextNotClipped(
      tester,
      find.byKey(const ValueKey('analysis-record-batch-delete')),
    );
    await tester
        .tap(find.byKey(const ValueKey('analysis-record-batch-delete')));
    await tester.pumpAndSettle();
    expect(find.text('刪除 2 筆分析紀錄？'), findsOneWidget);
    await tester.tap(
      find.byKey(const ValueKey('analysis-record-batch-delete-confirm')),
    );
    await tester.pumpAndSettle();

    // 逐筆刪、順序照列表（最新在前）；成功後退出選取、剩下那筆還在。
    expect(deletedIds, ['newer', 'older']);
    expect(find.text('已刪除 2 筆分析紀錄'), findsOneWidget);
    expect(find.text('她說：「還沒標記平台的片段」'), findsOneWidget);
    expect(
        find.byKey(const ValueKey('analysis-record-select')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('長按進選取；篩選下全選只選看得到的', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final line1 = _record(
      id: 'line-1',
      createdAt: DateTime(2026, 7, 10, 21),
      preview: 'LINE 上的舊片段',
      sourcePlatform: 'LINE',
    );
    final omi1 = _record(
      id: 'omi-1',
      createdAt: DateTime(2026, 7, 12, 21),
      preview: 'Omi 上的新片段',
      sourcePlatform: 'Omi',
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PartnerAnalysisRecordsScreen(
            subjectName: '小雲',
            records: [line1, omi1],
            platformForRecord: (record) => record.sourcePlatform,
            onDelete: (_) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester
        .longPress(find.byKey(const ValueKey('analysis-record-line-1')));
    await tester.pump();
    expect(find.text('已選 1 筆'), findsOneWidget);

    // 篩到 Omi 後全選：只加看得到的 omi-1（line-1 原本已選，維持）。
    await tester.tap(find.byKey(const ValueKey('analysis-record-filter-Omi')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('analysis-record-select-all')));
    await tester.pump();
    expect(find.text('已選 2 筆'), findsOneWidget);
    expect(find.text('取消全選'), findsOneWidget);

    await tester
        .tap(find.byKey(const ValueKey('analysis-record-select-cancel')));
    await tester.pump();
    expect(find.text('分析紀錄'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('未設來源紀錄留在全部，不從認識平台推測或顯示未分類', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final unknownSource = _record(
      id: 'unknown-source',
      createdAt: DateTime(2026, 7, 11, 21),
      preview: '從這一句開始繼續聊',
    );
    final oneKnownSource = _record(
      id: 'one-known-source',
      createdAt: DateTime(2026, 7, 10, 21),
      preview: 'Omi 上的另一段對話',
      sourcePlatform: 'Omi',
    );

    await tester.pumpWidget(
      MaterialApp(
        home: PartnerAnalysisRecordsScreen(
          subjectName: '小雲',
          metVia: 'IG',
          records: [unknownSource, oneKnownSource],
          platformForRecord: (record) => record.sourcePlatform,
          onSetMetVia: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('認識於 IG'), findsOneWidget);
    expect(find.text('她說：「從這一句開始繼續聊」'), findsOneWidget);
    expect(find.text('她說：「Omi 上的另一段對話」'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('analysis-record-platform-filters')),
      findsNothing,
    );
    expect(find.text('IG'), findsNothing);
    expect(find.text('未分類'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('多筆紀錄時仍可捲到已收起對話次入口', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final records = List.generate(
      4,
      (index) => _record(
        id: 'scroll-$index',
        createdAt: DateTime(2026, 7, 16).subtract(Duration(days: index)),
        preview: '第 ${index + 1} 筆獨立分析',
        sourcePlatform: index.isEven ? 'Omi' : 'LINE',
      ),
    );
    PartnerAnalysisRecordsSheetAction? action;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                action = await showPartnerAnalysisRecordsSheet(
                  context,
                  subjectName: '小雲',
                  records: records,
                  platformForRecord: (record) => record.sourcePlatform,
                  archivedConversationCount: 2,
                );
              },
              child: const Text('開啟分析紀錄'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('開啟分析紀錄'));
    await tester.pumpAndSettle();
    await tester.drag(
      find.byKey(const ValueKey('partner-analysis-records-list')),
      const Offset(0, -520),
    );
    await tester.pumpAndSettle();
    final secondaryEntry = find.byKey(
      const ValueKey('archived-conversations-secondary-entry'),
    );

    expect(secondaryEntry.hitTestable(), findsOneWidget);
    await tester.tap(secondaryEntry);
    await tester.pumpAndSettle();
    expect(
      action,
      PartnerAnalysisRecordsSheetAction.openArchivedConversations,
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('紀錄詳情：長回覆單卡不疊到建議接法（溢出迴歸）', (tester) async {
    // 病灶同首頁空態疊字（2026-08 dogfood）：固定高容器裝會長高的卡。
    // 單卡＋多段內容時，卡比 360 高的部分在 release 會直接畫到下方
    // 「建議接法」區塊上。預設字級就能觸發。
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final longReply = List.generate(
      14,
      (i) => '第 ${i + 1} 段：先接住她的分享，再帶一點自己的生活細節。',
    ).join('\n');
    final record = _record(
      id: 'overlap',
      createdAt: DateTime(2026, 7, 12, 21),
      preview: '我去了台南，吃到一家很好吃的小店。',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 72, 'level': 'warm'},
        'replies': {'extend': longReply},
        'finalRecommendation': {
          'pick': 'extend',
          'content': '聽起來超有趣，哪一段最讓妳印象深刻？',
          'reason': '順著她主動分享的內容延伸，回覆壓力比較低。',
        },
      }),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: AnalysisRecordDetailScreen(
          record: record,
          platform: record.sourcePlatform,
          onDelete: () async {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    final detailList = find.byKey(const ValueKey('analysis-record-detail'));
    await tester.drag(detailList, const Offset(0, -700));
    await tester.pumpAndSettle();
    await tester.drag(detailList, const Offset(0, -700));
    await tester.pumpAndSettle();

    final adviceRect = tester.getRect(find.text('建議接法', skipOffstage: false));
    final replyTexts = find.text(longReply, skipOffstage: false);
    for (var i = 0; i < replyTexts.evaluate().length; i++) {
      expect(
        tester.getRect(replyTexts.at(i)).overlaps(adviceRect),
        isFalse,
        reason: '回覆卡內容溢出固定高容器，疊到「建議接法」——'
            '卡高必須照內容自然長（同 analysis_screen 2026-08-09 拍板）。',
      );
    }
  });

  testWidgets('紀錄詳情只讀顯示當時聊天與建議', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'detail',
      createdAt: DateTime(2026, 7, 12, 21),
      preview: '我去了台南，吃到一家很好吃的小店。',
      sourcePlatform: 'Threads',
    );
    await tester.pumpWidget(
      MaterialApp(
        home: AnalysisRecordDetailScreen(
          record: record,
          platform: record.sourcePlatform,
          onDelete: () async {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('7 月 12 日的分析'), findsOneWidget);
    expect(find.text('小雲'), findsOneWidget);
    expect(find.text('7 月 12 日 · 21:00 · 2 則訊息'), findsOneWidget);
    expect(find.text('獨立分析'), findsOneWidget);
    expect(find.text('Threads'), findsOneWidget);
    expect(find.text('本次投入 · 投入明顯'), findsOneWidget);
    expect(find.text('只反映這次互動中的文字訊號'), findsOneWidget);
    expect(find.text('妳週末去哪裡玩？'), findsOneWidget);
    expect(find.text('我去了台南，吃到一家很好吃的小店。'), findsOneWidget);
    expect(find.text('引用我說的：妳週末去哪裡玩？'), findsOneWidget);
    expect(find.text('先接住她提到的旅行，再分享一個短故事。'), findsOneWidget);
    expect(find.text('聽起來超有趣，哪一段最讓妳印象深刻？'), findsWidgets);
    expect(find.text('為什麼這樣回'), findsOneWidget);
    expect(find.text('順著她主動分享的內容延伸，回覆壓力比較低。'), findsOneWidget);
    expect(find.text('五維度剖析', skipOffstage: false), findsOneWidget);
    expect(find.text('目前互動重點', skipOffstage: false), findsOneWidget);
    expect(find.text('她在確認你是不是只會嘴上說說。', skipOffstage: false), findsOneWidget);
    expect(find.text('從旅行經驗聊到她在意的生活感受。', skipOffstage: false), findsOneWidget);
    expect(find.text('連續問句偏多', skipOffstage: false), findsOneWidget);
    expect(find.text('先分享再提一個問題', skipOffstage: false), findsOneWidget);
    expect(find.text('接法建議・5 種風格', skipOffstage: false), findsOneWidget);
    expect(
      find.text('別急著證明自己，先觀察她是否也願意投入。', skipOffstage: false),
      findsOneWidget,
    );
    final detailList = find.byKey(const ValueKey('analysis-record-detail'));
    await tester.drag(detailList, const Offset(0, -700));
    await tester.pumpAndSettle();
    await tester.drag(detailList, const Offset(0, -700));
    await tester.pumpAndSettle();
    expect(find.text('延展'), findsOneWidget);
    final replyCarousel =
        find.byKey(const ValueKey('analysis-record-reply-styles'));
    await tester.drag(replyCarousel, const Offset(-330, 0));
    await tester.pumpAndSettle();
    expect(find.text('共鳴'), findsOneWidget);
    await tester.drag(replyCarousel, const Offset(-330, 0));
    await tester.pumpAndSettle();
    expect(find.text('調情'), findsOneWidget);
    await tester.drag(replyCarousel, const Offset(-330, 0));
    await tester.pumpAndSettle();
    expect(find.text('幽默'), findsOneWidget);
    await tester.drag(replyCarousel, const Offset(-330, 0));
    await tester.pumpAndSettle();
    expect(find.text('冷讀'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('analysis-record-copy-recommendation')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('analysis-record-detail-menu')),
      findsOneWidget,
    );
    expect(find.byIcon(Icons.edit_outlined), findsNothing);
    expect(find.byIcon(Icons.delete_outline_rounded), findsNothing);
    expect(find.text('未分類'), findsNothing);
    expect(find.textContaining('重新分析'), findsNothing);
    expect(find.textContaining('繼續這一段'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('伴侶 opening 封存詳情顯示重新連線，不顯示破冰', (tester) async {
    await tester.binding.setSurfaceSize(const Size(430, 1200));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'reconnect-detail',
      createdAt: DateTime(2026, 8, 22),
      preview: '我們好久沒好好聊了。',
      gameStageLabel: '重新連線',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 62, 'level': 'hot'},
        'gameStage': {
          'current': 'opening',
          'status': 'normal',
          'nextStep': '先重新接上互動',
        },
        'strategy': '先接住彼此近況。',
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(find.text('目前・重新連線', skipOffstage: false), findsOneWidget);
    expect(find.text('目前・破冰', skipOffstage: false), findsNothing);
  });

  testWidgets('冰點分析紀錄會保留當時的停損警示', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'cold-detail',
      createdAt: DateTime(2026, 7, 13, 22),
      preview: '她只回了一個貼圖。',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 18, 'level': 'cold'},
        'warnings': ['建議放棄：目前投入明顯不對等'],
        'strategy': '先停止追問，觀察對方是否會主動。',
        'reminder': '你不需要靠更多訊息換取回覆。',
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('analysis-record-give-up-warning')),
      findsOneWidget,
    );
    expect(
      find.text('這段互動目前不建議再投入，先保護自己的時間與情緒成本。'),
      findsOneWidget,
    );
    expect(
      find.text('你不需要靠更多訊息換取回覆。', skipOffstage: false),
      findsOneWidget,
    );
    expect(find.textContaining('重新分析'), findsNothing);
    expect(find.textContaining('繼續這一段'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('V2 不回決策的紀錄顯示決策卡，不顯示本地停損警示', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'no-send-detail',
      createdAt: DateTime(2026, 9, 2, 22),
      preview: '哈哈',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 18, 'level': 'cold'},
        'warnings': ['建議放棄：目前投入明顯不對等'],
        'strategy': '先停一下。',
        // 殘留回覆與矛盾 replyMode：決策是唯一權威，不得顯示接法建議。
        'replies': {'extend': '殘留延展句', 'tease': '殘留調情句'},
        'finalRecommendation': {'pick': 'extend', 'content': '殘留延展句'},
        'analysisDecisionV2': {
          'schemaVersion': 2,
          'messageDecision': 'do_not_send',
          'replyMode': 'variants',
          'closingMessage': '殘留收尾句',
          'action': 'pause',
          'reason': '她只回哈哈，沒有新內容',
          'stopCondition': '等她主動給新話題',
        },
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('analysis-decision-card')),
      findsOneWidget,
    );
    expect(find.text('這輪先不要回'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('analysis-record-give-up-warning')),
      findsNothing,
    );
    expect(find.textContaining('接法建議', skipOffstage: false), findsNothing);
    expect(find.textContaining('殘留', skipOffstage: false), findsNothing);
    expect(find.text('複製收尾句', skipOffstage: false), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('先不要回的紀錄：展開「我還是想回」後可複製備用句', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final copied = <String>[];
    tester.binding.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        copied.add((call.arguments as Map)['text'] as String);
      }
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null));

    final record = _record(
      id: 'no-send-line',
      createdAt: DateTime(2026, 9, 2, 22),
      preview: '哈哈',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 18, 'level': 'cold'},
        'strategy': '先停一下。',
        'analysisDecisionV2': {
          'schemaVersion': 2,
          'messageDecision': 'do_not_send',
          'replyMode': 'none',
          'closingMessage': '好，那妳先忙。',
          'action': 'pause',
          'reason': '她只回哈哈，沒有新內容',
          'stopCondition': '等她主動給新話題',
        },
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(find.text('好，那妳先忙。'), findsNothing);
    expect(find.text('用新話題重新開'), findsNothing);
    await tester.ensureVisible(find.text('我還是想回'));
    await tester.tap(find.text('我還是想回'));
    await tester.pump();
    expect(find.text('好，那妳先忙。'), findsOneWidget);
    await tester.ensureVisible(find.text('複製這句'));
    await tester.tap(find.text('複製這句'));
    await tester.pump();
    expect(copied, ['好，那妳先忙。']);
    expect(find.text('已複製這句'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('先不要回的紀錄沒備用句：展開「我還是想回」是通用提醒、沒有複製', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'no-send-no-line',
      createdAt: DateTime(2026, 9, 2, 22),
      preview: '哈哈',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 18, 'level': 'cold'},
        'strategy': '先停一下。',
        'analysisDecisionV2': {
          'schemaVersion': 2,
          'messageDecision': 'do_not_send',
          'replyMode': 'none',
          'action': 'pause',
          'reason': '她只回哈哈，沒有新內容',
          'stopCondition': '等她主動給新話題',
        },
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('我還是想回'));
    await tester.tap(find.text('我還是想回'));
    await tester.pump();
    expect(
      find.text('教練不建議現在回。真的要回，只傳一句不帶問號、不追問的短句，傳完就停。'),
      findsOneWidget,
    );
    expect(find.text('複製這句', skipOffstage: false), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('舊版缺欄位快照仍能唯讀顯示已有分析', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'legacy-detail',
      createdAt: DateTime(2026, 6, 1, 18),
      preview: '這是舊版保存的聊天。',
      analysisSnapshotJson: jsonEncode({
        'enthusiasm': {'score': 58, 'level': 'warm'},
        'strategy': '舊版仍有的互動策略。',
        'finalRecommendation': {
          'content': '先接住她的情緒，再問一個小問題。',
          'reason': '讓對話保持輕鬆。',
          'psychology': '',
        },
      }),
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(find.text('這是舊版保存的聊天。'), findsOneWidget);
    expect(find.text('舊版仍有的互動策略。', skipOffstage: false), findsOneWidget);
    expect(
      find.text('先接住她的情緒，再問一個小問題。', skipOffstage: false),
      findsOneWidget,
    );
    expect(find.text('五維度剖析', skipOffstage: false), findsNothing);
    expect(find.textContaining('種風格', skipOffstage: false), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('損壞分析快照仍保留當時聊天且不提供重跑入口', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 1000));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final record = _record(
      id: 'corrupt-detail',
      createdAt: DateTime(2026, 6, 2, 19),
      preview: '即使分析壞掉，這段聊天也不能消失。',
      analysisSnapshotJson: '{not-json',
    );

    await tester.pumpWidget(
      MaterialApp(home: AnalysisRecordDetailScreen(record: record)),
    );
    await tester.pumpAndSettle();

    expect(find.text('即使分析壞掉，這段聊天也不能消失。'), findsOneWidget);
    expect(
      find.text('這筆分析內容暫時無法顯示，但上方聊天片段仍完整保留。'),
      findsOneWidget,
    );
    expect(find.textContaining('重新分析'), findsNothing);
    expect(find.textContaining('繼續這一段'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
