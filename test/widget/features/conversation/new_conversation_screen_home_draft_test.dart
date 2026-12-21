// 首頁 v1.1「分析聊天 → 手動輸入」：文字頁帶著首頁草稿（規格 §5A）。
// - 不再問名稱與分析設定（面板已填）。
// - 按「建立對話」才建卡，用草稿上的暱稱與情境；片段蓋章沿用卡上預設。
// - 建好後這頁換成她的對象頁、再疊分析頁：返回先回對象頁，再回首頁。
// - 按返回什麼都不建。
// - 換帳號就默默離開（主審 P1-1）。
// - 建立期間離不開；這一次建好卡、對話沒建成：留在這頁重試（訊息還在），
//   返回帶到她的對象頁（主審 P1-2）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_write_controller.dart';
import 'package:vibesync/features/conversation/data/repositories/conversation_repository.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';
import 'package:vibesync/features/conversation/presentation/screens/new_conversation_screen.dart';
import 'package:vibesync/features/partner/data/repositories/partner_repository.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/home_analyze_flow.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

import '../../../helpers/switchable_auth_scope.dart';

/// 記憶體版對象庫：真的 PartnerWriteController.create 寫進來。
class _MemoryPartnerRepo implements PartnerRepository {
  final partners = <String, Partner>{};
  int writes = 0;

  /// 給了就在寫進去之後停在這裡等（測寫入期間換帳號）。
  Completer<void>? hold;

  /// 寫進去了、卻回報失敗的次數（測「其實寫進去了」之後的重試）。
  int failAfterWriteLeft = 0;

  @override
  Future<bool> upsertIfAbsent(Partner partner) async {
    writes++;
    if (partners.containsKey(partner.id)) return false;
    partners[partner.id] = partner;
    final pending = hold;
    if (pending != null) await pending.future;
    if (failAfterWriteLeft > 0) {
      failAfterWriteLeft--;
      throw StateError('partner write reported failure');
    }
    return true;
  }

  @override
  Partner? getById(String id) => partners[id];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ConversationWriter extends ConversationWriteController {
  final createdFor = <String?>[];
  Conversation? saved;

  /// 寫入當下登入的帳號（正式版儲存庫讀 Supabase）；由 [_pump] 接上。
  String? Function() currentOwner = () => null;

  /// 給了就在記下這次嘗試之後停在這裡等（測建立期間的返回）。
  Completer<void>? hold;

  /// 建對話失敗的次數（記下這次嘗試之後丟錯）。
  int failuresLeft = 0;

  @override
  Future<Conversation> create({
    required String name,
    required List<Message> messages,
    String? partnerId,
    String? expectedOwnerUserId,
  }) async {
    // 同正式版儲存庫：寫入當下核對帳號，不對就什麼都不寫。
    if (expectedOwnerUserId != null && expectedOwnerUserId != currentOwner()) {
      throw const ConversationOwnerChangedException();
    }
    createdFor.add(partnerId);
    final pending = hold;
    if (pending != null) await pending.future;
    if (failuresLeft > 0) {
      failuresLeft--;
      throw StateError('create failed');
    }
    return Conversation(
      id: 'c${createdFor.length}',
      name: name,
      messages: messages,
      createdAt: DateTime(2026, 12, 1),
      updatedAt: DateTime(2026, 12, 1),
      partnerId: partnerId,
    );
  }

  @override
  Future<void> save(
    Conversation c, {
    String? previousPartnerId,
    ConversationSaveIntent intent = ConversationSaveIntent.contentChanged,
    String? expectedContentRevision,
    DateTime? preservedArchivedAt,
  }) async {
    saved = c;
  }
}

// NewConversationScreen 的背景有重複動畫，pumpAndSettle 不會停：用有限次 pump。
Future<void> _settle(WidgetTester t) async {
  await t.pump();
  await t.pump(const Duration(milliseconds: 400));
  await t.pump(const Duration(milliseconds: 400));
}

Future<GoRouter> _pump(
  WidgetTester t, {
  required HomeAnalyzeDraft draft,
  required _MemoryPartnerRepo repo,
  required _ConversationWriter writer,
  String? uid = 'u1',
  SwitchableAuthScope? auth,
}) async {
  final scope = auth ?? SwitchableAuthScope(uid);
  writer.currentOwner = () => scope.current;
  await t.binding.setSurfaceSize(const Size(400, 1200));
  addTearDown(() => t.binding.setSurfaceSize(null));
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      // 正式版首頁一直掛著（對象名單持有登入狀態），這裡用替身照做。
      GoRoute(
        path: '/',
        builder: (_, __) => Consumer(
          builder: (context, ref, _) {
            ref.watch(authConversationScopeProvider);
            return const Scaffold(body: Text('home-screen'));
          },
        ),
      ),
      GoRoute(
        path: '/new',
        builder: (_, state) => NewConversationScreen(
          homeDraft: state.extra as HomeAnalyzeDraft?,
        ),
      ),
      GoRoute(
        path: '/partner/:id',
        builder: (_, state) =>
            Scaffold(body: Text('partner-${state.pathParameters['id']}')),
      ),
      GoRoute(
        path: '/conversation/:id',
        builder: (_, state) =>
            Scaffold(body: Text('conversation-${state.pathParameters['id']}')),
      ),
    ],
  );
  addTearDown(router.dispose);
  await t.pumpWidget(
    ProviderScope(
      overrides: [
        scope.override,
        partnerRepositoryProvider.overrideWithValue(repo),
        conversationWriteControllerProvider.overrideWith(() => writer),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await _settle(t);
  router.push('/new', extra: draft);
  await _settle(t);
  return router;
}

/// 面板已經給了暱稱：第一個輸入框就是「她的訊息」。
Future<void> _addOneMessage(WidgetTester t) async {
  final herField = find.byType(TextField).at(0);
  await t.ensureVisible(herField);
  await _settle(t);
  await t.enterText(herField, '週末要不要去看展？');
  await _settle(t);
  final add = find.byIcon(Icons.add).first;
  await t.ensureVisible(add);
  await _settle(t);
  await t.tap(add);
  await _settle(t);
}

Future<void> _tapCreate(WidgetTester t) async {
  final cta = find.byType(BrandPrimaryButton);
  await t.ensureVisible(cta);
  await _settle(t);
  await t.tap(cta);
  await _settle(t);
}

/// 按下「建立對話」但不等寫入完成（寫入停在 hold）。
Future<void> _tapCreateAndHold(WidgetTester t) async {
  final cta = find.byType(BrandPrimaryButton);
  await t.ensureVisible(cta);
  await _settle(t);
  await t.tap(cta);
  await t.pump();
}

Finder get _backButton => find.widgetWithIcon(IconButton, Icons.arrow_back);

HomeAnalyzeDraft _draft() => HomeAnalyzeDraft(
      name: '小晴',
      meetingContext: MeetingContext.friendIntro,
      duration: AcquaintanceDuration.fewWeeks,
      goal: UserGoal.maintainHeat,
    );

void main() {
  testWidgets('不再問名稱與分析設定', (t) async {
    await _pump(
      t,
      draft: _draft(),
      repo: _MemoryPartnerRepo(),
      writer: _ConversationWriter(),
    );

    expect(find.text('對話對象'), findsNothing);
    expect(find.textContaining('這次分析設定'), findsNothing);
  });

  testWidgets('按建立對話才建卡；完成後 首頁 → 她的對象頁 → 分析頁', (t) async {
    final draft = _draft();
    final repo = _MemoryPartnerRepo();
    final writer = _ConversationWriter();
    final router = await _pump(t, draft: draft, repo: repo, writer: writer);

    await _addOneMessage(t);
    expect(repo.partners, isEmpty, reason: '打字、加訊息都還不建卡');

    await _tapCreate(t);

    final partner = repo.partners.values.single;
    expect(partner.name, '小晴');
    expect(partner.ownerUserId, 'u1');
    expect(partner.defaultMeetingContext, MeetingContext.friendIntro);
    expect(partner.defaultAcquaintanceDuration, AcquaintanceDuration.fewWeeks);
    expect(partner.defaultGoal, UserGoal.maintainHeat);
    expect(draft.partnerId, partner.id);
    expect(draft.completed, isTrue);

    expect(writer.createdFor, [partner.id]);
    // 片段蓋章沿用卡上的預設（面板選的情境）。
    expect(
      writer.saved?.sessionContext?.meetingContext,
      MeetingContext.friendIntro,
    );
    expect(writer.saved?.sessionContext?.goal, UserGoal.maintainHeat);

    expect(find.text('conversation-c1'), findsOneWidget);
    router.pop();
    await _settle(t);
    expect(find.text('partner-${partner.id}'), findsOneWidget);
    router.pop();
    await _settle(t);
    expect(find.text('home-screen'), findsOneWidget);
  });

  testWidgets('卡已經建過（上次失敗重試）：沿用同一個 ID，不再寫第二次', (t) async {
    final draft = _draft()
      ..partnerId = 'p-existing'
      ..partnerSaved = true;
    final repo = _MemoryPartnerRepo()
      ..partners['p-existing'] = Partner(
        id: 'p-existing',
        name: '小晴',
        createdAt: DateTime(2026, 12, 1),
        updatedAt: DateTime(2026, 12, 1),
        ownerUserId: 'u1',
      );
    final writer = _ConversationWriter();
    await _pump(t, draft: draft, repo: repo, writer: writer);

    await _addOneMessage(t);
    await _tapCreate(t);

    expect(repo.writes, 0);
    expect(writer.createdFor, ['p-existing']);
    expect(find.text('conversation-c1'), findsOneWidget);
  });

  testWidgets('按返回：什麼都不建，草稿留給面板', (t) async {
    final draft = _draft();
    final repo = _MemoryPartnerRepo();
    final writer = _ConversationWriter();
    final router = await _pump(t, draft: draft, repo: repo, writer: writer);

    await _addOneMessage(t);
    router.pop();
    await _settle(t);

    expect(find.text('home-screen'), findsOneWidget);
    expect(repo.partners, isEmpty);
    expect(writer.createdFor, isEmpty);
    expect(draft.completed, isFalse);
    expect(draft.partnerId, isNull);
  });

  testWidgets('還沒登入：不建沒有主人的卡', (t) async {
    final repo = _MemoryPartnerRepo();
    final writer = _ConversationWriter();
    await _pump(t, draft: _draft(), repo: repo, writer: writer, uid: null);

    await _addOneMessage(t);
    await _tapCreate(t);

    expect(find.text('請先登入再建立對象'), findsOneWidget);
    expect(repo.partners, isEmpty);
    expect(writer.createdFor, isEmpty);
  });

  // 主審第 1 輪 P1-1：草稿只寫給開始它的帳號；換了帳號就默默離開這頁：不寫、
  // 不提示（同 #246）。
  group('換帳號就默默停下', () {
    void expectLeftSilently(WidgetTester t) {
      expect(find.text('home-screen'), findsOneWidget);
      expect(find.byType(SnackBar), findsNothing);
      expect(find.textContaining('partner-'), findsNothing);
      expect(find.textContaining('conversation-'), findsNothing);
    }

    testWidgets('草稿開始之後換了帳號：按建立對話不建卡、不建對話', (t) async {
      final auth = SwitchableAuthScope('u1');
      final draft = _draft()..ownerUserId = 'u1';
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter();
      await _pump(t, draft: draft, repo: repo, writer: writer, auth: auth);
      await _addOneMessage(t);

      auth.switchTo('u2');
      await _settle(t);
      await _tapCreate(t);

      expect(repo.partners, isEmpty, reason: '甲的草稿不能建卡給乙');
      expect(writer.createdFor, isEmpty);
      expect(draft.completed, isFalse);
      expectLeftSilently(t);
    });

    testWidgets('建卡之後、建對話之前換帳號：卡留在甲，不建對話', (t) async {
      final auth = SwitchableAuthScope('u1');
      final draft = _draft()..ownerUserId = 'u1';
      final repo = _MemoryPartnerRepo()..hold = Completer<void>();
      final writer = _ConversationWriter();
      await _pump(t, draft: draft, repo: repo, writer: writer, auth: auth);
      await _addOneMessage(t);

      final cta = find.byType(BrandPrimaryButton);
      await t.ensureVisible(cta);
      await _settle(t);
      await t.tap(cta);
      await t.pump();
      expect(repo.partners, hasLength(1));

      auth.switchTo('u2');
      await t.pump();
      repo.hold!.complete();
      await _settle(t);

      expect(repo.partners.values.single.ownerUserId, 'u1');
      expect(writer.createdFor, isEmpty, reason: '卡與對話不能分屬兩個帳號');
      expectLeftSilently(t);
    });

    testWidgets('寫對話的當下才換人（登入狀態還沒跟上）：儲存庫擋下', (t) async {
      final auth = SwitchableAuthScope('u1');
      final draft = _draft()..ownerUserId = 'u1';
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter();
      await _pump(t, draft: draft, repo: repo, writer: writer, auth: auth);
      await _addOneMessage(t);

      // 只有儲存庫讀到的帳號換了，登入狀態串流還是甲。
      auth.current = 'u2';
      await _tapCreate(t);

      expect(repo.partners.values.single.ownerUserId, 'u1');
      expect(writer.createdFor, isEmpty);
      expect(writer.saved, isNull);
      expectLeftSilently(t);
    });
  });

  // 主審第 1 輪 P1-2：建立期間離不開這頁；這一次建好卡、對話沒建成時留在這頁
  // 重試，返回帶到她的對象頁（Eric 選「帶到她的對象頁並提示」）。
  group('建立期間離不開、建到一半帶到她的對象頁', () {
    testWidgets('建立期間：返回鍵停用、系統返回擋下；寫完照常換頁', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter()..hold = Completer<void>();
      final router = await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreateAndHold(t);
      expect(writer.createdFor, hasLength(1));

      expect(t.widget<IconButton>(_backButton).onPressed, isNull);
      await t.binding.handlePopRoute();
      await _settle(t);
      expect(find.byType(NewConversationScreen), findsOneWidget);
      expect(find.text('home-screen'), findsNothing);

      writer.hold!.complete();
      await _settle(t);
      final id = repo.partners.keys.single;
      expect(find.text('conversation-c1'), findsOneWidget);
      router.pop();
      await _settle(t);
      expect(find.text('partner-$id'), findsOneWidget);
      router.pop();
      await _settle(t);
      expect(find.text('home-screen'), findsOneWidget);
    });

    testWidgets('建立期間這頁被別的頁蓋住：寫完不換頁，不把別的頁換掉', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter()..hold = Completer<void>();
      final router = await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreateAndHold(t);

      // 例如通知開了別的頁，疊在文字頁上面。
      unawaited(router.push<void>('/partner/other'));
      await _settle(t);
      writer.hold!.complete();
      await _settle(t);

      expect(find.text('partner-other'), findsOneWidget);
      expect(find.textContaining('conversation-'), findsNothing);
      router.pop();
      await _settle(t);
      expect(find.byType(NewConversationScreen), findsOneWidget);
    });

    testWidgets('建好卡、建對話失敗：留在這頁提示、訊息還在；按返回帶到她的對象頁', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter()..failuresLeft = 1;
      final router = await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreate(t);

      final id = repo.partners.keys.single;
      expect(find.byType(NewConversationScreen), findsOneWidget);
      expect(find.text('建立對話失敗，請再試一次'), findsOneWidget);
      expect(find.text('週末要不要去看展？'), findsOneWidget, reason: '訊息還在');
      expect(draft.completed, isFalse);

      await t.tap(_backButton);
      await _settle(t);
      expect(find.text('partner-$id'), findsOneWidget);
      expect(draft.completed, isTrue, reason: '不再把草稿放回面板');
      expect(repo.partners.keys, [id], reason: '卡留著，不刪');

      router.pop();
      await _settle(t);
      expect(find.text('home-screen'), findsOneWidget);
    });

    testWidgets('建好卡、建對話失敗之後按系統返回：也帶到她的對象頁', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter()..failuresLeft = 1;
      await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreate(t);

      await t.binding.handlePopRoute();
      await _settle(t);
      expect(find.text('partner-${repo.partners.keys.single}'), findsOneWidget);
      expect(draft.completed, isTrue);
    });

    testWidgets('建好卡、建對話失敗之後重試：不建第二張卡，照常到分析頁', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo();
      final writer = _ConversationWriter()..failuresLeft = 1;
      final router = await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreate(t);
      await _tapCreate(t);

      final id = repo.partners.keys.single;
      expect(repo.writes, 1);
      expect(writer.createdFor, [id, id]);
      expect(find.text('conversation-c2'), findsOneWidget);
      router.pop();
      await _settle(t);
      expect(find.text('partner-$id'), findsOneWidget);
      router.pop();
      await _settle(t);
      expect(find.text('home-screen'), findsOneWidget);
    });

    testWidgets('卡寫進去了卻回報失敗：重試不會變兩張', (t) async {
      final draft = _draft();
      final repo = _MemoryPartnerRepo()..failAfterWriteLeft = 1;
      final writer = _ConversationWriter();
      await _pump(t, draft: draft, repo: repo, writer: writer);
      await _addOneMessage(t);
      await _tapCreate(t);

      expect(find.text('建立對話失敗，請再試一次'), findsOneWidget);
      expect(repo.partners, hasLength(1));
      expect(writer.createdFor, isEmpty);

      await _tapCreate(t);
      final id = repo.partners.keys.single;
      expect(repo.partners, hasLength(1), reason: '重試沿用同一個 ID');
      expect(writer.createdFor, [id]);
      expect(find.text('conversation-c1'), findsOneWidget);
    });
  });
}
