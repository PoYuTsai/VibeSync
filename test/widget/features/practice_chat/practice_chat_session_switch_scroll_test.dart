import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_chat_screen.dart';

// 換到另一場時聊天頁捲到最下面：兩場則數一樣時，原本只看則數有沒有變，畫面會停在上一場捲到的位置。

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  final Map<String, PracticeSession> _sessions = {};

  @override
  Future<void> save(PracticeSession session) async {
    _sessions[session.id] = session;
  }

  @override
  List<PracticeSession> historySessions() => recentSessions();

  @override
  List<PracticeSession> recentSessions() {
    final sorted = _sessions.values.toList()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final seen = <String>{};
    final result = <PracticeSession>[];
    for (final s in sorted) {
      if (seen.add(PracticeSessionRepository.threadKeyOf(s))) result.add(s);
    }
    return result.take(PracticeSessionRepository.maxThreads).toList();
  }

  @override
  PracticeSession? getById(String id) => _sessions[id];

  @override
  Future<void> delete(String id) async {
    _sessions.remove(id);
  }

  @override
  Future<void> deleteVisibleThread(String threadKey) async {
    _sessions.removeWhere(
      (_, s) => PracticeSessionRepository.threadKeyOf(s) == threadKey,
    );
  }
}

/// 一直放行的練習室資料關卡：這裡只看捲動，不切換關卡。
class _ReadyPracticeDataGate implements PracticeDataGateHandle {
  final _changes = StreamController<PracticeDataAccess>.broadcast();

  @override
  PracticeDataAccess get access => const PracticeDataAccess(
        status: PracticeDataStatus.ready,
        ownerId: 'user-a',
        generation: 1,
      );

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => 'user-a';

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}

  Future<void> close() => _changes.close();
}

/// 同一場、則數不變的畫面重畫（例如開始存檔）：測試用它確認不會把使用者往上捲的位置拉回最下面。
class _TouchablePracticeChatController extends PracticeChatController {
  _TouchablePracticeChatController({
    required super.repository,
    required PracticeSession session,
  }) : super(api: PracticeChatApiService(), initialSession: session);

  void togglePersisting() {
    state = state.copyWith(isPersistingTurn: !state.isPersistingTurn);
  }
}

/// 一場 10 來 10 往、夠長，畫面放不下整場。兩場的則數一樣。
PracticeSession _longSession(
  String id,
  DateTime createdAt,
  String tag, {
  String? profileId,
}) {
  return PracticeSession(
    id: id,
    createdAt: createdAt,
    aiReplyCount: 10,
    profileId: profileId,
    messages: [
      for (var i = 1; i <= 10; i++) ...[
        PracticeMessage(role: 'user', text: '$tag的那場我說的第 $i 句，週末想去走走嗎'),
        PracticeMessage(role: 'ai', text: '$tag的那場她回的第 $i 句，好啊可以呀'),
      ],
    ],
  );
}

void main() {
  late _MemoryPracticeSessionRepository repo;
  late _ReadyPracticeDataGate gate;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    repo = _MemoryPracticeSessionRepository();
    gate = _ReadyPracticeDataGate();
  });

  tearDown(() async {
    await gate.close();
  });

  Future<void> pumpChat(
    WidgetTester tester, {
    String? startProfileId,
    List<Override> extra = const [],
  }) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(ProviderScope(
      overrides: [
        practiceSessionRepositoryProvider.overrideWithValue(repo),
        practiceDrawDraftStoreProvider
            .overrideWithValue(InMemoryPracticeDrawDraftStore()),
        practiceDataGateProvider.overrideWithValue(gate),
        ...extra,
      ],
      child: MaterialApp(
        home: PracticeChatScreen(startProfileId: startProfileId),
      ),
    ));
  }

  String? currentSessionId(WidgetTester tester) {
    final container = ProviderScope.containerOf(
      tester.element(find.byType(PracticeChatScreen)),
    );
    return container.read(practiceChatControllerProvider).sessionId;
  }

  /// 聊天訊息那一欄的捲動位置（頁面上只有它一個 ListView）。
  ScrollPosition chatScroll(WidgetTester tester) {
    final lists = tester.widgetList<ListView>(find.byType(ListView)).toList();
    expect(lists, hasLength(1));
    return lists.single.controller!.position;
  }

  testWidgets('「最近練習」換到則數一樣的另一場：停在那一場的最下面', (tester) async {
    await repo.save(_longSession('open-old', DateTime(2026, 12, 9, 8), '舊'));
    await repo.save(_longSession('open-new', DateTime(2026, 12, 9, 10), '新'));
    await pumpChat(tester);
    await tester.pumpAndSettle();
    expect(currentSessionId(tester), 'open-new');

    // 在現在這場往上捲，看前面聊過的。
    chatScroll(tester).jumpTo(0);
    await tester.pump();

    await tester.tap(find.byIcon(Icons.history));
    await tester.pumpAndSettle();
    await tester.tap(find.text('舊的那場我說的第 1 句，週末想去走走嗎').last);
    await tester.pumpAndSettle();

    expect(currentSessionId(tester), 'open-old');
    final position = chatScroll(tester);
    expect(position.maxScrollExtent, greaterThan(0));
    expect(position.pixels, position.maxScrollExtent);
    expect(tester.takeException(), isNull);
  });

  testWidgets('從圖鑑點另一位、接回跟她還沒聊完、則數一樣的那一場：停在那一場的最下面', (tester) async {
    await repo.save(_longSession(
      'open-b',
      DateTime(2026, 12, 9, 8),
      '她',
      profileId: 'practice_girl_004',
    ));
    await repo.save(_longSession(
      'open-a',
      DateTime(2026, 12, 9, 10),
      '剛剛',
      profileId: 'practice_girl_001',
    ));
    // 頁面先畫出控制器現在的那一場（最新那場），下一格才換成圖鑑點的那位。
    await pumpChat(tester, startProfileId: 'practice_girl_004');
    await tester.pumpAndSettle();

    expect(currentSessionId(tester), 'open-b');
    final position = chatScroll(tester);
    expect(position.maxScrollExtent, greaterThan(0));
    expect(position.pixels, position.maxScrollExtent);
    expect(tester.takeException(), isNull);
  });

  testWidgets('同一場、則數不變的畫面重畫：往上捲在看的位置不會被拉回最下面', (tester) async {
    final session = _longSession('open-only', DateTime(2026, 12, 9, 10), '這');
    await repo.save(session);
    final controller = _TouchablePracticeChatController(
      repository: repo,
      session: session,
    );
    await pumpChat(tester, extra: [
      practiceChatControllerProvider.overrideWith((ref) => controller),
    ]);
    await tester.pumpAndSettle();

    chatScroll(tester).jumpTo(0);
    await tester.pump();

    controller.togglePersisting();
    await tester.pumpAndSettle();

    expect(currentSessionId(tester), 'open-only');
    expect(chatScroll(tester).pixels, 0);
    expect(tester.takeException(), isNull);
  });
}
