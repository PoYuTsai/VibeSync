// 首頁 v1.1「分析聊天」→「跟誰聊天？」面板（規格 §5A、§6）。
//
// 用真的 MainShell＋首頁，相簿、建卡、建片段都換成替身：
// - 沒有對象直接開新對象表單；已有對象先選人，不自動選第一個。
// - 暱稱去掉空白是空的 → 兩個輸入方式都停用。
// - 取消相簿、圖不合格、關閉面板都不建卡；草稿留著。
// - 建卡失敗重試沿用同一個 ID；連點只開一次相簿。
// - 這一次建好卡、建片段失敗：收面板、帶到她的對象頁並提示（卡留著）；既有對象
//   建片段失敗留在面板重試。
// - 成功後堆疊是 首頁 → 她的對象頁 → 分析頁（截圖帶進分析頁）。
// - 手動輸入開文字頁；返回時同一份草稿放回面板。
// - 換帳號就默默停下（主審 P1-1）；建立期間關不掉、換頁前確認面板還在最上層
//   （主審 P1-2）。
import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_write_controller.dart';
import 'package:vibesync/features/conversation/data/repositories/conversation_repository.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';
import 'package:vibesync/features/partner/data/providers/partner_write_controller.dart';
import 'package:vibesync/features/partner/data/repositories/partner_repository.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/home_analyze_flow.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_action_button.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_analyze_entry.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_hero_card.dart';
import 'package:vibesync/shared/services/screenshot_batch_picker.dart';
import 'package:vibesync/shared/widgets/image_picker_widget.dart';

import '../../../helpers/home_shell_harness.dart';
import '../../../helpers/switchable_auth_scope.dart';

class _FakePicker {
  _FakePicker([List<ScreenshotBatchPickResult>? results])
      : _results = results ?? [_picked()];

  final List<ScreenshotBatchPickResult> _results;
  int calls = 0;

  /// 給了就停在這裡等（測連點）。
  Completer<ScreenshotBatchPickResult>? hold;

  Future<ScreenshotBatchPickResult> call() {
    calls++;
    final pending = hold;
    if (pending != null) return pending.future;
    final next = _results.length > 1 ? _results.removeAt(0) : _results.first;
    return Future.value(next);
  }
}

ScreenshotBatchPicked _picked({int count = 1}) => ScreenshotBatchPicked(
      ScreenshotBatch(
        images: [for (var i = 0; i < count; i++) Uint8List(4)],
        metrics: [
          for (var i = 0; i < count; i++)
            const SelectedImageMetrics(originalBytes: 4, compressedBytes: 4),
        ],
      ),
    );

/// 記憶體版對象庫：建對話前核對「這張卡是他的」會讀這裡。
class _MemoryPartnerRepo implements PartnerRepository {
  final partners = <String, Partner>{};

  @override
  Future<bool> upsertIfAbsent(Partner partner) async {
    if (partners.containsKey(partner.id)) return false;
    partners[partner.id] = partner;
    return true;
  }

  @override
  Partner? getById(String id) => partners[id];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakePartnerWriter extends PartnerWriteController {
  _FakePartnerWriter(this.repo);

  final _MemoryPartnerRepo repo;
  final created = <Partner>[];

  /// 寫入前就失敗的次數。
  int failuresLeft = 0;

  /// 卡寫進去了、卻回報失敗的次數。
  int failuresAfterWriteLeft = 0;

  /// 給了就在寫進去之後停在這裡等（測寫入期間換帳號、關面板）。
  Completer<void>? hold;

  @override
  Future<void> create(Partner partner) async {
    created.add(partner);
    if (failuresLeft > 0) {
      failuresLeft--;
      throw StateError('寫入失敗');
    }
    await repo.upsertIfAbsent(partner);
    final pending = hold;
    if (pending != null) await pending.future;
    if (failuresAfterWriteLeft > 0) {
      failuresAfterWriteLeft--;
      throw StateError('回報失敗');
    }
  }
}

class _FakeConversationWriter extends ConversationWriteController {
  _FakeConversationWriter(this.auth);

  final SwitchableAuthScope auth;
  final createdFor = <String?>[];
  final expectedOwners = <String?>[];
  int failuresLeft = 0;

  /// 給了就在寫進去之後停在這裡等。
  Completer<void>? hold;

  @override
  Future<Conversation> create({
    required String name,
    required List<Message> messages,
    String? partnerId,
    String? expectedOwnerUserId,
  }) async {
    // 同正式版儲存庫：寫入當下核對帳號，不對就什麼都不寫。
    if (expectedOwnerUserId != null && expectedOwnerUserId != auth.current) {
      throw const ConversationOwnerChangedException();
    }
    createdFor.add(partnerId);
    expectedOwners.add(expectedOwnerUserId);
    final pending = hold;
    if (pending != null) await pending.future;
    if (failuresLeft > 0) {
      failuresLeft--;
      throw StateError('寫入失敗');
    }
    return Conversation(
      id: 'c${createdFor.length}',
      name: name,
      messages: messages,
      createdAt: DateTime(2026, 12, 1),
      updatedAt: DateTime(2026, 12, 1),
      ownerUserId: auth.current,
      partnerId: partnerId,
    );
  }
}

class _Fakes {
  _Fakes({String? uid = 'u-home'}) : auth = SwitchableAuthScope(uid) {
    partners = _FakePartnerWriter(partnerRepo);
    conversations = _FakeConversationWriter(auth);
  }

  final SwitchableAuthScope auth;
  final picker = _FakePicker();
  final partnerRepo = _MemoryPartnerRepo();
  late final _FakePartnerWriter partners;
  late final _FakeConversationWriter conversations;
}

Future<GoRouter> _pump(
  WidgetTester tester,
  _Fakes fakes, {
  List<Partner> partners = const [],
  _FakePicker? picker,
}) {
  for (final partner in partners) {
    fakes.partnerRepo.partners[partner.id] = partner;
  }
  return pumpHomeShell(
    tester,
    partners: partners,
    uid: fakes.auth.current,
    extraOverrides: [
      fakes.auth.override,
      partnerRepositoryProvider.overrideWithValue(fakes.partnerRepo),
      homeScreenshotPickerProvider.overrideWithValue(
        (picker ?? fakes.picker).call,
      ),
      partnerWriteControllerProvider.overrideWith(() => fakes.partners),
      conversationWriteControllerProvider
          .overrideWith(() => fakes.conversations),
    ],
  );
}

Future<void> _openSheet(WidgetTester tester) async {
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(kHomeAnalyzeButtonKey));
  await tester.pumpAndSettle();
}

/// 打暱稱並重畫一次（按鈕的停用狀態跟著暱稱變）。
Future<void> _typeName(WidgetTester tester, String name) async {
  await tester.enterText(find.byKey(HomeAnalyzeSheet.nameFieldKey), name);
  await tester.pump();
}

bool _enabled(WidgetTester tester, Key key) =>
    tester.widget<HomeActionButton>(find.byKey(key)).onPressed != null;

String _nameText(WidgetTester tester) => tester
    .widget<TextField>(find.byKey(HomeAnalyzeSheet.nameFieldKey))
    .controller!
    .text;

bool _nameFocused(WidgetTester tester) => tester
    .widget<EditableText>(
      find.descendant(
        of: find.byKey(HomeAnalyzeSheet.nameFieldKey),
        matching: find.byType(EditableText),
      ),
    )
    .focusNode
    .hasFocus;

double _helperOpacity(WidgetTester tester) => tester
    .widget<AnimatedOpacity>(
      find.ancestor(
        of: find.byKey(HomeAnalyzeSheet.nameHelperKey),
        matching: find.byType(AnimatedOpacity),
      ),
    )
    .opacity;

const _sheetTitle = '跟誰聊天？';

void main() {
  group('沒有對象', () {
    testWidgets('點分析聊天直接開新對象表單：暱稱自動聚焦、預設情境', (tester) async {
      await _pump(tester, _Fakes());
      await _openSheet(tester);

      expect(find.text(_sheetTitle), findsOneWidget);
      expect(find.text('對方的暱稱'), findsOneWidget);
      expect(find.text('例如，小晴'), findsOneWidget);
      expect(_nameFocused(tester), isTrue);
      expect(find.text('預設情境'), findsOneWidget);
      expect(find.text('交友軟體・剛認識・邀約見面'), findsOneWidget);
      expect(find.text('調整'), findsOneWidget);
      expect(find.text('選聊天截圖'), findsOneWidget);
      expect(find.text('手動輸入'), findsOneWidget);
      // 暱稱欄 52、選截圖 56、手動輸入 48。
      expect(
        tester.getSize(find.byKey(HomeAnalyzeSheet.nameFieldKey)).height,
        greaterThanOrEqualTo(52),
      );
      expect(
        tester.getSize(find.byKey(HomeAnalyzeSheet.screenshotKey)).height,
        greaterThanOrEqualTo(56),
      );
      expect(
        tester.getSize(find.byKey(HomeAnalyzeSheet.manualKey)).height,
        greaterThanOrEqualTo(48),
      );
      expect(
        tester.getSize(find.byKey(HomeAnalyzeSheet.contextRowKey)).height,
        greaterThanOrEqualTo(76),
      );
    });

    testWidgets('暱稱是空白就停用兩個輸入方式；填了才出現說明', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes);
      await _openSheet(tester);

      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isFalse);
      expect(_enabled(tester, HomeAnalyzeSheet.manualKey), isFalse);
      expect(_helperOpacity(tester), 0);

      await _typeName(tester, '   ');
      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isFalse);
      expect(_enabled(tester, HomeAnalyzeSheet.manualKey), isFalse);
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(fakes.picker.calls, 0);

      await _typeName(tester, ' 小晴 ');
      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isTrue);
      expect(_enabled(tester, HomeAnalyzeSheet.manualKey), isTrue);
      expect(_helperOpacity(tester), 1);
      expect(find.text('同一個人的聊天會放在一起。'), findsOneWidget);
    });

    testWidgets('關閉面板不建卡', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.closeKey));
      await tester.pumpAndSettle();

      expect(find.text(_sheetTitle), findsNothing);
      expect(fakes.picker.calls, 0);
      expect(fakes.partners.created, isEmpty);
      expect(fakes.conversations.createdFor, isEmpty);
    });

    testWidgets('取消相簿：面板還在、暱稱留著、沒有建卡', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker([const ScreenshotBatchCancelled()]);
      await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(picker.calls, 1);
      expect(find.text(_sheetTitle), findsOneWidget);
      expect(_nameText(tester), '小晴');
      expect(find.byKey(HomeAnalyzeSheet.noticeKey), findsNothing);
      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isTrue);
      expect(fakes.partners.created, isEmpty);
      expect(fakes.conversations.createdFor, isEmpty);
    });

    testWidgets('圖不合格：面板內提示，沒有建卡', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker([
        const ScreenshotBatchRejected('目前只支援 JPEG、PNG、WebP、HEIC 截圖。'),
      ]);
      await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(find.byKey(HomeAnalyzeSheet.noticeKey), findsOneWidget);
      expect(find.text('目前只支援 JPEG、PNG、WebP、HEIC 截圖。'), findsOneWidget);
      expect(fakes.partners.created, isEmpty);
    });

    testWidgets('選到截圖：建一張卡、一段空片段，先到她的對象頁再到分析頁', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker([_picked(count: 2)]);
      final router = await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, ' 小晴 ');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      final partner = fakes.partners.created.single;
      expect(partner.name, '小晴');
      expect(partner.ownerUserId, 'u-home');
      expect(partner.defaultMeetingContext, MeetingContext.datingApp);
      expect(partner.defaultAcquaintanceDuration, AcquaintanceDuration.justMet);
      expect(partner.defaultGoal, UserGoal.dateInvite);
      expect(fakes.conversations.createdFor, [partner.id]);

      expect(find.text(_sheetTitle), findsNothing);
      expect(find.text('conversation-c1 shots=2'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      expect(find.text('partner-${partner.id}'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
    });

    testWidgets('建卡失敗 → 面板提示；重試沿用同一個對象 ID', (tester) async {
      final fakes = _Fakes()..partners.failuresLeft = 1;
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(find.text('建立對象失敗，請再試一次'), findsOneWidget);
      expect(find.text(_sheetTitle), findsOneWidget);
      expect(fakes.conversations.createdFor, isEmpty);

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(fakes.partners.created, hasLength(2));
      expect(
        fakes.partners.created.first.id,
        fakes.partners.created.last.id,
        reason: '重試寫同一張卡（upsertIfAbsent），不會多出第二張',
      );
      expect(fakes.conversations.createdFor, [fakes.partners.created.last.id]);
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
    });

    testWidgets('建好卡、建片段失敗：收面板，帶到她的對象頁並提示，卡留著', (tester) async {
      final fakes = _Fakes()..conversations.failuresLeft = 1;
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      final id = fakes.partners.created.single.id;
      expect(fakes.partnerRepo.partners.keys, [id], reason: '卡留著，不刪');
      expect(fakes.conversations.createdFor, [id]);
      expect(find.text(_sheetTitle), findsNothing);
      expect(find.text('partner-$id'), findsOneWidget);
      expect(find.text('建立對話失敗，請再試一次'), findsOneWidget);

      router.pop();
      await tester.pumpAndSettle();
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
      expect(find.text(_sheetTitle), findsNothing, reason: '不再把草稿放回面板');
    });

    testWidgets('卡寫進去了卻回報失敗：面板提示，重試不會變兩張', (tester) async {
      final fakes = _Fakes()..partners.failuresAfterWriteLeft = 1;
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(find.text('建立對象失敗，請再試一次'), findsOneWidget);
      expect(fakes.partnerRepo.partners, hasLength(1));
      expect(fakes.conversations.createdFor, isEmpty);

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(
        fakes.partnerRepo.partners,
        hasLength(1),
        reason: '重試沿用同一個 ID，upsertIfAbsent 不會寫第二張',
      );
      expect(fakes.partners.created.map((p) => p.id).toSet(), hasLength(1));
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
    });

    testWidgets('連點選聊天截圖：相簿只開一次，等待中兩個按鈕都停用', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker()
        ..hold = Completer<ScreenshotBatchPickResult>();
      await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, '小晴');

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isFalse);
      expect(_enabled(tester, HomeAnalyzeSheet.manualKey), isFalse);
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.tap(find.byKey(HomeAnalyzeSheet.manualKey));
      await tester.pump();
      expect(picker.calls, 1);

      picker.hold!.complete(_picked());
      await tester.pumpAndSettle();
      expect(fakes.partners.created, hasLength(1));
      expect(fakes.conversations.createdFor, hasLength(1));
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
    });

    testWidgets('還沒登入：不建沒有主人的卡，面板內提示', (tester) async {
      final fakes = _Fakes(uid: null);
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(find.text('請先登入再建立對象'), findsOneWidget);
      expect(fakes.partners.created, isEmpty);
    });

    testWidgets('手動輸入：開文字頁；返回時同一份草稿放回面板', (tester) async {
      final fakes = _Fakes();
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.manualKey));
      await tester.pumpAndSettle();

      expect(find.text(_sheetTitle), findsNothing);
      expect(find.text('manual-screen partner=null'), findsOneWidget);
      expect(fakes.partners.created, isEmpty, reason: '按「建立對話」之前不建卡');

      router.pop();
      await tester.pumpAndSettle();

      expect(find.text(_sheetTitle), findsOneWidget);
      expect(_nameText(tester), '小晴');
      expect(fakes.partners.created, isEmpty);
    });

    testWidgets('調整情境：摘要跟著變，建卡帶新設定', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');

      await tester.tap(find.byKey(HomeAnalyzeSheet.contextRowKey));
      await tester.pumpAndSettle();
      final meeting = MeetingContext.friendIntro;
      final duration = AcquaintanceDuration.fewWeeks;
      final goal = UserGoal.maintainHeat;
      for (final label in [
        meeting.displayLabel,
        duration.displayLabel,
        goal.displayLabel,
      ]) {
        final option = find.byKey(HomeAnalyzeSheet.optionKey(label));
        await tester.ensureVisible(option);
        await tester.pumpAndSettle();
        await tester.tap(option);
        await tester.pumpAndSettle();
      }
      await tester.ensureVisible(find.byKey(HomeAnalyzeSheet.contextDoneKey));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(HomeAnalyzeSheet.contextDoneKey));
      await tester.pumpAndSettle();

      expect(
        find.text(
          '${meeting.displayLabel}・${duration.displayLabel}・'
          '${goal.displayLabel}',
        ),
        findsOneWidget,
      );
      expect(_nameText(tester), '小晴', reason: '調整情境不會清掉暱稱');

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();
      final partner = fakes.partners.created.single;
      expect(partner.defaultMeetingContext, meeting);
      expect(partner.defaultAcquaintanceDuration, duration);
      expect(partner.defaultGoal, goal);
    });
  });

  group('已有對象', () {
    final partners = [
      homeTestPartner('p1', '小晴'),
      homeTestPartner('p2', 'Abby'),
    ];

    testWidgets('先選人：列出新的對象與每一位，不自動選第一個', (tester) async {
      await _pump(tester, _Fakes(), partners: partners);
      await _openSheet(tester);

      expect(find.text(_sheetTitle), findsOneWidget);
      expect(find.byKey(HomeAnalyzeSheet.newPartnerKey), findsOneWidget);
      expect(find.byKey(HomeAnalyzeSheet.partnerKey('p1')), findsOneWidget);
      expect(find.byKey(HomeAnalyzeSheet.partnerKey('p2')), findsOneWidget);
      expect(find.byKey(HomeAnalyzeSheet.nameFieldKey), findsNothing);
      expect(find.byKey(HomeAnalyzeSheet.screenshotKey), findsNothing);
    });

    testWidgets('新的對象：開空白表單並聚焦；可以返回選人', (tester) async {
      await _pump(tester, _Fakes(), partners: partners);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.newPartnerKey));
      await tester.pumpAndSettle();

      expect(_nameText(tester), isEmpty);
      expect(_nameFocused(tester), isTrue);
      await tester.tap(find.byTooltip('返回'));
      await tester.pumpAndSettle();
      expect(find.byKey(HomeAnalyzeSheet.partnerKey('p1')), findsOneWidget);
    });

    testWidgets('選既有對象：沿用那張卡，不建新卡，堆疊一樣先回她的對象頁', (tester) async {
      final fakes = _Fakes();
      final router = await _pump(tester, fakes, partners: partners);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p2')));
      await tester.pumpAndSettle();

      expect(find.text('Abby'), findsWidgets);
      expect(find.byKey(HomeAnalyzeSheet.nameFieldKey), findsNothing);
      expect(_enabled(tester, HomeAnalyzeSheet.screenshotKey), isTrue);

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(fakes.partners.created, isEmpty);
      expect(fakes.conversations.createdFor, ['p2']);
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      expect(find.text('partner-p2'), findsOneWidget);
    });

    testWidgets('選既有對象、建片段失敗：留在面板提示，重試成功', (tester) async {
      final fakes = _Fakes()..conversations.failuresLeft = 1;
      await _pump(tester, fakes, partners: partners);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(find.text(_sheetTitle), findsOneWidget);
      expect(find.text('建立對話失敗，請再試一次'), findsOneWidget);

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();
      expect(fakes.partners.created, isEmpty);
      expect(fakes.conversations.createdFor, ['p1', 'p1']);
      expect(find.text('conversation-c2 shots=1'), findsOneWidget);
    });

    testWidgets('選既有對象＋手動輸入：文字頁帶那張卡的 ID', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes, partners: partners);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(HomeAnalyzeSheet.manualKey));
      await tester.pumpAndSettle();

      expect(find.text('manual-screen partner=p1'), findsOneWidget);
      expect(fakes.partners.created, isEmpty);
    });
  });

  // 主審第 1 輪 P1-1：草稿記下開面板的帳號；換了帳號或登出就默默停下：不寫、
  // 不換頁、不提示（同 #246）。
  group('換帳號就默默停下', () {
    final partners = [homeTestPartner('p1', '小晴')];

    void expectNothingVisible(WidgetTester tester) {
      expect(find.text(_sheetTitle), findsNothing);
      expect(find.byKey(HomeAnalyzeSheet.noticeKey), findsNothing);
      expect(find.byType(SnackBar), findsNothing);
      expect(find.textContaining('conversation-'), findsNothing);
      expect(find.textContaining('partner-'), findsNothing);
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
    }

    testWidgets('選了既有對象之後換帳號：面板默默收起', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes, partners: partners);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p1')));
      await tester.pumpAndSettle();

      fakes.auth.switchTo('u-other');
      await tester.pumpAndSettle();

      expectNothingVisible(tester);
      expect(fakes.picker.calls, 0);
      expect(fakes.conversations.createdFor, isEmpty);
    });

    testWidgets('選了既有對象、相簿開著時換帳號：選完圖也不建對話', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker()
        ..hold = Completer<ScreenshotBatchPickResult>();
      await _pump(tester, fakes, partners: partners, picker: picker);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(picker.calls, 1);

      fakes.auth.switchTo('u-other');
      await tester.pump();
      picker.hold!.complete(_picked());
      await tester.pumpAndSettle();

      expect(
        fakes.conversations.createdFor,
        isEmpty,
        reason: '乙的對話不能掛在甲的對象上',
      );
      expect(fakes.partners.created, isEmpty);
      expectNothingVisible(tester);
    });

    testWidgets('新對象：填好暱稱、相簿開著時換帳號，不建卡也不建對話', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker()
        ..hold = Completer<ScreenshotBatchPickResult>();
      await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();

      fakes.auth.switchTo('u-other');
      await tester.pump();
      picker.hold!.complete(_picked());
      await tester.pumpAndSettle();

      expect(fakes.partners.created, isEmpty, reason: '甲填的卡不能寫給乙');
      expect(fakes.conversations.createdFor, isEmpty);
      expectNothingVisible(tester);
    });

    testWidgets('建卡之後、建對話之前換帳號：卡留在甲，不建對話', (tester) async {
      final fakes = _Fakes();
      fakes.partners.hold = Completer<void>();
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(fakes.partners.created, hasLength(1));

      fakes.auth.switchTo('u-other');
      await tester.pump();
      fakes.partners.hold!.complete();
      await tester.pumpAndSettle();

      expect(fakes.partnerRepo.partners.values.single.ownerUserId, 'u-home');
      expect(
        fakes.conversations.createdFor,
        isEmpty,
        reason: '卡與對話不能分屬兩個帳號',
      );
      expectNothingVisible(tester);
    });

    testWidgets('寫對話的當下才換人（登入狀態還沒跟上）：儲存庫擋下，默默收面板', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      // 只有儲存庫讀到的帳號換了，登入狀態串流還是甲。
      fakes.auth.current = 'u-other';
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pumpAndSettle();

      expect(fakes.partners.created.single.ownerUserId, 'u-home');
      expect(fakes.conversations.createdFor, isEmpty);
      expectNothingVisible(tester);
    });

    testWidgets('面板開著時登出：默默收起；同一個帳號再送一次不影響', (tester) async {
      final fakes = _Fakes();
      await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');

      // 換 token 之類：還是同一個帳號。
      fakes.auth.switchTo('u-home');
      await tester.pumpAndSettle();
      expect(find.text(_sheetTitle), findsOneWidget);
      expect(_nameText(tester), '小晴');

      fakes.auth.switchTo(null);
      await tester.pumpAndSettle();
      expectNothingVisible(tester);
      expect(fakes.partners.created, isEmpty);
    });

    testWidgets('手動輸入頁期間換帳號：返回時不把甲的草稿放回面板', (tester) async {
      final fakes = _Fakes();
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.manualKey));
      await tester.pumpAndSettle();
      expect(find.text('manual-screen partner=null'), findsOneWidget);

      fakes.auth.switchTo('u-other');
      await tester.pump();
      router.pop();
      await tester.pumpAndSettle();

      expectNothingVisible(tester);
      expect(fakes.partners.created, isEmpty);
    });
  });

  // 主審第 1 輪 P1-2：建立期間關不掉；換頁前確認面板還在最上層；這一次建好卡
  // 之後離開文字頁，帶到她的對象頁。
  group('建立期間關不掉、不換錯頁', () {
    Future<void> tryEveryWayToClose(WidgetTester tester) async {
      await tester.tap(find.byKey(HomeAnalyzeSheet.closeKey));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(_sheetTitle), findsOneWidget, reason: '× 停用');

      await tester.tapAt(const Offset(20, 20));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(_sheetTitle), findsOneWidget, reason: '點外面關不掉');

      await tester.drag(find.text(_sheetTitle), const Offset(0, 600));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(_sheetTitle), findsOneWidget, reason: '下滑關不掉');

      await tester.binding.handlePopRoute();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(_sheetTitle), findsOneWidget, reason: '系統返回關不掉');
    }

    testWidgets('建空片段期間：×、點外面、下滑、系統返回都關不掉；寫完照常換頁', (tester) async {
      final fakes = _Fakes();
      fakes.conversations.hold = Completer<void>();
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(fakes.conversations.createdFor, hasLength(1));

      await tryEveryWayToClose(tester);

      fakes.conversations.hold!.complete();
      await tester.pumpAndSettle();
      final id = fakes.partners.created.single.id;
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      expect(find.text('partner-$id'), findsOneWidget);
      router.pop();
      await tester.pumpAndSettle();
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
    });

    testWidgets('選既有對象、建立期間：標題的返回也停用，寫完照常換頁', (tester) async {
      final fakes = _Fakes();
      fakes.conversations.hold = Completer<void>();
      await _pump(tester, fakes, partners: [homeTestPartner('p1', '小晴')]);
      await _openSheet(tester);
      await tester.tap(find.byKey(HomeAnalyzeSheet.partnerKey('p1')));
      await tester.pumpAndSettle();
      final back = find.widgetWithIcon(IconButton, Icons.arrow_back_rounded);
      expect(tester.widget<IconButton>(back).onPressed, isNotNull);

      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();
      expect(tester.widget<IconButton>(back).onPressed, isNull);
      await tryEveryWayToClose(tester);
      expect(find.byKey(HomeAnalyzeSheet.screenshotKey), findsOneWidget);

      fakes.conversations.hold!.complete();
      await tester.pumpAndSettle();
      expect(fakes.conversations.createdFor, ['p1']);
      expect(find.text('conversation-c1 shots=1'), findsOneWidget);
    });

    testWidgets('相簿開著時也關不掉；取消相簿之後 × 照常能關', (tester) async {
      final fakes = _Fakes();
      final picker = _FakePicker()
        ..hold = Completer<ScreenshotBatchPickResult>();
      await _pump(tester, fakes, picker: picker);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();

      await tryEveryWayToClose(tester);

      picker.hold!.complete(const ScreenshotBatchCancelled());
      await tester.pumpAndSettle();
      expect(_nameText(tester), '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.closeKey));
      await tester.pumpAndSettle();
      expect(find.text(_sheetTitle), findsNothing);
      expect(fakes.partners.created, isEmpty);
    });

    testWidgets('寫入期間面板被別的頁蓋住：寫完不換頁，也不多退一頁', (tester) async {
      final fakes = _Fakes();
      fakes.conversations.hold = Completer<void>();
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.screenshotKey));
      await tester.pump();

      // 例如通知開了別的頁，疊在面板上面。
      unawaited(router.push<void>('/settings'));
      await tester.pumpAndSettle();
      expect(find.text('settings-screen'), findsOneWidget);

      fakes.conversations.hold!.complete();
      await tester.pumpAndSettle();
      expect(find.text('settings-screen'), findsOneWidget, reason: '不換掉別的頁');
      expect(find.textContaining('conversation-'), findsNothing);

      router.pop();
      await tester.pumpAndSettle();
      expect(find.text(_sheetTitle), findsOneWidget, reason: '面板還在，沒被多退');
      expect(find.byKey(kHomeAnalyzeButtonKey), findsOneWidget);
    });

    testWidgets('這一次建好卡之後才離開文字頁：帶到她的對象頁，不把草稿放回面板', (tester) async {
      final fakes = _Fakes();
      final router = await _pump(tester, fakes);
      await _openSheet(tester);
      await _typeName(tester, '小晴');
      await tester.tap(find.byKey(HomeAnalyzeSheet.manualKey));
      await tester.pumpAndSettle();

      // 文字頁裡建好了卡、對話沒建成，然後繞過那頁的返回鍵、直接被 pop 掉。
      final draft = homeShellLastManualExtra! as HomeAnalyzeDraft;
      draft
        ..partnerId = 'p-new'
        ..partnerSaved = true;
      router.pop();
      await tester.pumpAndSettle();

      expect(find.text(_sheetTitle), findsNothing);
      expect(find.text('partner-p-new'), findsOneWidget);
      expect(draft.completed, isTrue);
    });
  });
}
