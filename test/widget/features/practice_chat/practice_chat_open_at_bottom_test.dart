import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_draw_draft_store.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_message.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_chat_screen.dart';

// 一打開聊天頁就是聊過、很長的一場：停在最下面，先看到最新的幾則。原本清單從最上面排，要自己往下滑。

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _MemoryPracticeSessionRepository extends PracticeSessionRepository {
  _MemoryPracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  final Map<String, PracticeSession> _sessions = {};

  @override
  Future<void> save(PracticeSession session) async {
    _sessions[session.id] = session;
  }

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

const _lastLine = '最後這一則她回得很長：我其實也一直想找人去那間咖啡店，'
    '聽說週末早上人比較少，可以坐窗邊慢慢聊，你如果真的想去，我們就約週六十點，'
    '到了再看要不要順便去旁邊的書店逛逛，晚一點再決定午餐吃什麼';

/// 一場 12 來 12 往，畫面放不下整場。前面每則都短，最後幾則很長：清單先用前面幾則的高度估整場多長，
/// 估短了，跳一次還到不了真的最下面。
PracticeSession _longSession(String id, DateTime createdAt) {
  return PracticeSession(
    id: id,
    createdAt: createdAt,
    aiReplyCount: 12,
    messages: [
      for (var i = 1; i <= 9; i++) ...[
        PracticeMessage(role: 'user', text: '我說的第 $i 句'),
        PracticeMessage(role: 'ai', text: '她回的第 $i 句'),
      ],
      for (var i = 10; i <= 11; i++) ...[
        PracticeMessage(
          role: 'user',
          text: '我說的第 $i 句也很長：上次妳說喜歡安靜的地方，我找到一間在巷子裡的咖啡店，'
              '老闆自己烘豆子，下午兩點以後幾乎沒有人，座位旁邊就是一整面書牆',
        ),
        PracticeMessage(
          role: 'ai',
          text: '她回的第 $i 句也很長：聽起來很不錯耶，我最近剛好在找可以安靜看書的地方，'
              '不過我週末早上通常要去上瑜伽課，要等到中午以後才有空，你覺得呢',
        ),
      ],
      PracticeMessage(role: 'user', text: '我說的第 12 句：那就週六見，到時候我去捷運站接妳'),
      PracticeMessage(role: 'ai', text: _lastLine),
    ],
  );
}

/// 一場 6 來 6 往的短句，比畫面高一些：第一次排版就排到最後一則，一跳就到最下面，對齊次數還有剩。
PracticeSession _shortSession(String id, DateTime createdAt) {
  return PracticeSession(
    id: id,
    createdAt: createdAt,
    aiReplyCount: 6,
    messages: [
      for (var i = 1; i <= 6; i++) ...[
        PracticeMessage(role: 'user', text: '我說的第 $i 句'),
        PracticeMessage(role: 'ai', text: '她回的第 $i 句'),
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

  Future<void> pumpApp(WidgetTester tester, Widget app) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(ProviderScope(
      overrides: [
        practiceSessionRepositoryProvider.overrideWithValue(repo),
        practiceDrawDraftStoreProvider
            .overrideWithValue(InMemoryPracticeDrawDraftStore()),
        practiceDataGateProvider.overrideWithValue(gate),
      ],
      child: app,
    ));
  }

  /// 聊天訊息那一欄的捲動位置（頁面上只有它一個 ListView）。
  ScrollPosition chatScroll(WidgetTester tester) {
    final lists = tester.widgetList<ListView>(find.byType(ListView)).toList();
    expect(lists, hasLength(1));
    return lists.single.controller!.position;
  }

  testWidgets('一打開就是聊過、很長的一場：停在最下面，看得到最後一則', (tester) async {
    await repo.save(_longSession('open-long', DateTime(2026, 12, 12, 10)));
    await pumpApp(tester, const MaterialApp(home: PracticeChatScreen()));
    await tester.pumpAndSettle();

    final position = chatScroll(tester);
    expect(position.maxScrollExtent, greaterThan(0));
    expect(position.pixels, position.maxScrollExtent);
    expect(find.text(_lastLine).hitTestable(), findsOneWidget);
    expect(find.text('她回的第 1 句').hitTestable(), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('聊天頁一開始被上面的頁面蓋住（聊天那一欄還沒建）：回到聊天頁時停在最下面', (tester) async {
    await repo.save(_longSession('open-covered', DateTime(2026, 12, 12, 10)));
    await pumpApp(
      tester,
      MaterialApp(
        initialRoute: '/cover',
        routes: {
          '/': (_) => const PracticeChatScreen(),
          '/cover': (_) => const Scaffold(body: Text('蓋在上面的頁面')),
        },
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('蓋在上面的頁面'), findsOneWidget);
    // 聊天那一欄在排版時才建：蓋住的時候還沒有，回來時才是新的一欄。
    expect(find.byType(ListView, skipOffstage: false), findsNothing);

    tester.state<NavigatorState>(find.byType(Navigator)).pop();
    await tester.pumpAndSettle();

    final position = chatScroll(tester);
    expect(position.maxScrollExtent, greaterThan(0));
    expect(position.pixels, position.maxScrollExtent);
    expect(tester.takeException(), isNull);
  });

  testWidgets('同一欄因為換主題換了捲動位置：往上捲在看的位置不會被拉回最下面', (tester) async {
    await repo.save(_longSession('open-theme', DateTime(2026, 12, 12, 10)));
    final theme = ValueNotifier(ThemeData.light());
    addTearDown(theme.dispose);
    await pumpApp(
      tester,
      ValueListenableBuilder<ThemeData>(
        valueListenable: theme,
        builder: (context, data, _) => MaterialApp(
          theme: data,
          home: const PracticeChatScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final before = chatScroll(tester);
    expect(before.pixels, before.maxScrollExtent);
    before.jumpTo(0);
    await tester.pump();

    theme.value = ThemeData.dark();
    await tester.pumpAndSettle();

    final after = chatScroll(tester);
    // 真的換了一個捲動位置，這個測試才有在測重新掛上的那一次。
    expect(identical(after, before), isFalse);
    expect(after.pixels, 0);
    expect(tester.takeException(), isNull);
  });

  testWidgets('一到最下面就往上滑看前面的：不會被拉回最下面', (tester) async {
    await repo
        .save(_shortSession('open-scroll-up', DateTime(2026, 12, 12, 10)));
    await pumpApp(tester, const MaterialApp(home: PracticeChatScreen()));
    // 第一格跳到最下面，第二格看到已經在最下面。這時還沒有別的畫面更新，往上滑的那一格是下一格。
    await tester.pump();
    final position = chatScroll(tester);
    expect(position.maxScrollExtent, greaterThan(0));
    expect(position.pixels, position.maxScrollExtent);

    await tester.drag(find.byType(ListView), const Offset(0, 200));
    await tester.pumpAndSettle();

    expect(position.pixels, lessThan(position.maxScrollExtent));
    expect(tester.takeException(), isNull);
  });
}
