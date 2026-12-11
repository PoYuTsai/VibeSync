// 聊天控制器送出前要過的關（#176 主審第 1 輪 P1-4）：每一次送出前、在呼叫端最後一次 await 之後同步核對
// 「控制器沒過期、同一份登入狀態裡的帳號就是資料主人」，通過才帶那一份登入狀態的權杖送出；不通過就不送。
// 上一個帳號的對話不會用下一個帳號的登入送出去。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';

class _Sent {
  _Sent(this.functionName, this.body, this.accessToken);

  final String functionName;
  final Map<String, dynamic> body;
  final String accessToken;
}

/// 拆解卡的待重送紀錄：存的時候先卡住，好在「存完、送出之前」換帳號。
class _GatedPendingDebriefStore extends InMemoryPracticePendingDebriefStore {
  final saveStarted = Completer<void>();
  final release = Completer<void>();

  @override
  Future<void> save(PracticePendingDebrief pending) async {
    if (!saveStarted.isCompleted) saveStarted.complete();
    await release.future;
    await super.save(pending);
  }
}

void main() {
  final turns = [const PracticeTurnDto(role: 'user', text: '嗨')];
  const profile =
      PracticeProfileDto(personaId: 'slow_worker', difficulty: 'normal');
  const accountA = PracticeSessionCredentials(
    userId: 'user-a',
    accessToken: 'token-a',
  );
  const accountB = PracticeSessionCredentials(
    userId: 'user-b',
    accessToken: 'token-b',
  );

  late List<_Sent> sent;
  late bool stale;
  late PracticeSessionCredentials? credentials;

  Future<PracticeInvokeResponse> send(
    String functionName, {
    required Map<String, dynamic> body,
    required String accessToken,
  }) async {
    sent.add(_Sent(functionName, body, accessToken));
    return const PracticeInvokeResponse(status: 500, data: {'error': 'x'});
  }

  PracticeRequestGuard guardFor(String? owner) => PracticeRequestGuard(
        ownerId: owner,
        isStale: () => stale,
        credentials: () => credentials,
      );

  setUp(() {
    sent = [];
    stale = false;
    credentials = accountA;
  });

  test('登入的是資料主人、控制器沒過期：帶資料主人那一份權杖送出', () async {
    final invoke = guardFor('user-a').bind(send);
    await invoke('practice-chat', body: {'mode': 'draw'});
    expect(sent.single.functionName, 'practice-chat');
    expect(sent.single.body, {'mode': 'draw'});
    expect(sent.single.accessToken, 'token-a');
  });

  test('登入的已經是 B（就算事件還沒到）：不送，理由是換了帳號', () {
    credentials = accountB;
    final invoke = guardFor('user-a').bind(send);
    expect(
      () => invoke('practice-chat', body: {'mode': 'chat'}),
      throwsA(isA<PracticeRequestNotSentException>()
          .having((e) => e.reason, 'reason', 'account_changed')),
    );
    expect(sent, isEmpty);
  });

  test('沒有人登入（登入狀態不見了）：不送', () {
    credentials = null;
    expect(
      () => guardFor('user-a').bind(send)('practice-chat', body: const {}),
      throwsA(isA<PracticeRequestNotSentException>()
          .having((e) => e.reason, 'reason', 'account_changed')),
    );
    expect(sent, isEmpty);
  });

  test('控制器沒有資料主人（建立時關卡沒放行）：不送', () {
    expect(
      () => guardFor(null).bind(send)('practice-chat', body: const {}),
      throwsA(isA<PracticeRequestNotSentException>()
          .having((e) => e.reason, 'reason', 'account_changed')),
    );
    expect(sent, isEmpty);
  });

  test('控制器過期（換帳號、開始整理、資料清過）：同一個帳號也不送，理由是過期', () {
    stale = true;
    expect(
      () => guardFor('user-a').bind(send)('practice-chat', body: const {}),
      throwsA(isA<PracticeRequestNotSentException>()
          .having((e) => e.reason, 'reason', 'stale')),
    );
    expect(sent, isEmpty);
  });

  test('每一次送出都重新核對：綁好之後才換帳號，下一次就不送', () async {
    final invoke = guardFor('user-a').bind(send);
    await invoke('practice-chat', body: {'n': 1});
    credentials = accountB;
    expect(
      () => invoke('practice-chat', body: {'n': 2}),
      throwsA(isA<PracticeRequestNotSentException>()),
    );
    credentials = accountA;
    await invoke('practice-chat', body: {'n': 3});
    expect(sent.map((s) => s.body['n']), [1, 3]);
  });

  test('拆解卡：待重送紀錄存完之後、送出之前換成 B（主審點名的路）→ 不送，例外原樣交給呼叫端', () async {
    final store = _GatedPendingDebriefStore();
    final api = PracticeChatApiService(
      invoker: guardFor('user-a').bind(send),
      pendingDebriefStore: store,
    );
    final debrief = api.requestDebrief(
      sessionId: 's',
      profile: profile,
      turns: turns,
    );
    await store.saveStarted.future;
    credentials = accountB;
    store.release.complete();

    await expectLater(
      debrief,
      throwsA(isA<PracticeRequestNotSentException>()),
    );
    expect(sent, isEmpty);
  });

  test('拆解卡：同一個帳號照常送出，帶 A 的權杖', () async {
    final store = _GatedPendingDebriefStore()..release.complete();
    final api = PracticeChatApiService(
      invoker: guardFor('user-a').bind(send),
      pendingDebriefStore: store,
    );
    // 假的伺服器回 500：會失敗，但失敗的理由是伺服器，不是「沒送出」。
    await expectLater(
      api.requestDebrief(sessionId: 's', profile: profile, turns: turns),
      throwsA(isNot(isA<PracticeRequestNotSentException>())),
    );
    expect(sent.single.accessToken, 'token-a');
    expect(sent.single.body['mode'], 'debrief');
  });
}
