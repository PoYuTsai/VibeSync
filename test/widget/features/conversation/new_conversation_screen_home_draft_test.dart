// 首頁 v1.1「分析聊天 → 手動輸入」：文字頁帶著首頁草稿（規格 §5A）。
// - 不再問名稱與分析設定（面板已填）。
// - 按「建立對話」才建卡，用草稿上的暱稱與情境；片段蓋章沿用卡上預設。
// - 建好後這頁換成她的對象頁、再疊分析頁：返回先回對象頁，再回首頁。
// - 按返回什麼都不建。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_write_controller.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';
import 'package:vibesync/features/conversation/presentation/screens/new_conversation_screen.dart';
import 'package:vibesync/features/partner/data/repositories/partner_repository.dart';
import 'package:vibesync/features/partner/domain/entities/partner.dart';
import 'package:vibesync/features/partner/presentation/providers/home_analyze_flow.dart';
import 'package:vibesync/features/partner/presentation/providers/partner_providers.dart';
import 'package:vibesync/shared/widgets/brand/brand_kit.dart';

/// 記憶體版對象庫：真的 PartnerWriteController.create 寫進來。
class _MemoryPartnerRepo implements PartnerRepository {
  final partners = <String, Partner>{};
  int writes = 0;

  @override
  Future<bool> upsertIfAbsent(Partner partner) async {
    writes++;
    if (partners.containsKey(partner.id)) return false;
    partners[partner.id] = partner;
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

  @override
  Future<Conversation> create({
    required String name,
    required List<Message> messages,
    String? partnerId,
  }) async {
    createdFor.add(partnerId);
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
}) async {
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
        authConversationScopeProvider.overrideWith((_) => Stream.value(uid)),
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
    final repo = _MemoryPartnerRepo();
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
}
