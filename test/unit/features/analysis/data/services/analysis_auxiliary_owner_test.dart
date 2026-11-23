// 潤飾／微調的背景重試要用送出那個人的身分（2026-11-23 Codex 主審 P1）：每次嘗試讀權杖前都
// 核對登入的還是同一個帳號，換人就整個停掉、不送出（不在自動重試清單裡）。
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:vibesync/features/analysis/data/services/analysis_auxiliary_client.dart';
import 'package:vibesync/features/analysis/domain/errors/analysis_exceptions.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';

Message _msg(String content) => Message(
      id: 'm1',
      content: content,
      isFromMe: false,
      timestamp: DateTime(2026, 11, 23),
    );

void main() {
  test('送出前登入的就不是送出的人：一次都不送、丟 ACCOUNT_CHANGED', () async {
    var calls = 0;
    final client = AnalysisAuxiliaryClient(
      clientFactory: () => MockClient((request) async {
        calls++;
        return http.Response('{}', 200);
      }),
      accessTokenProvider: () => 'token-b',
      expectedTierProvider: () => null,
      revenueCatAppUserIdProvider: () async => null,
      currentUserIdProvider: () => 'user-b',
    );
    await expectLater(
      () => client.refineReply(
        messages: [_msg('週末要幹嘛')],
        userDraft: '星期六去喝咖啡',
        refineInstruction: '短一點',
        requestId: 'req-1',
        expectedOwnerUserId: 'user-a',
      ),
      throwsA(isA<AnalysisException>()
          .having((e) => e.code, 'code', 'ACCOUNT_CHANGED')),
    );
    expect(calls, 0);
  });

  test('第一次連線失敗、重試前換了帳號：不用新帳號的權杖重送', () async {
    var currentUser = 'user-a';
    final authHeaders = <String?>[];
    final client = AnalysisAuxiliaryClient(
      clientFactory: () => MockClient((request) async {
        authHeaders.add(request.headers['Authorization']);
        // 第一次送出之後、回應之前換成另一個帳號。
        currentUser = 'user-b';
        throw http.ClientException('connection reset');
      }),
      accessTokenProvider: () => 'token-$currentUser',
      expectedTierProvider: () => null,
      revenueCatAppUserIdProvider: () async => null,
      currentUserIdProvider: () => currentUser,
    );
    await expectLater(
      () => client.optimizeDraft(
        messages: [_msg('週末要幹嘛')],
        userDraft: '星期六去喝咖啡',
        requestId: 'req-1',
        expectedOwnerUserId: 'user-a',
      ),
      throwsA(isA<AnalysisException>()
          .having((e) => e.code, 'code', 'ACCOUNT_CHANGED')),
    );
    expect(authHeaders, ['Bearer token-user-a']);
  });

  test('沒帶送出者（OCR 等其他路徑）照舊不核對', () async {
    var calls = 0;
    final client = AnalysisAuxiliaryClient(
      clientFactory: () => MockClient((request) async {
        calls++;
        throw http.ClientException('connection reset');
      }),
      accessTokenProvider: () => 'token-b',
      expectedTierProvider: () => null,
      revenueCatAppUserIdProvider: () async => null,
      currentUserIdProvider: () => 'user-b',
    );
    await expectLater(
      () => client.optimizeDraft(
        messages: [_msg('週末要幹嘛')],
        userDraft: '星期六去喝咖啡',
        requestId: 'req-1',
      ),
      throwsA(isA<AnalysisException>()
          .having((e) => e.code, 'code', isNot('ACCOUNT_CHANGED'))),
    );
    expect(calls, greaterThan(0));
  });

  // 2026-11-23 Codex 主審第 2 輪：核對要在所有 await 之後、HTTP 之前，跟讀權杖在同一個
  // 同步區塊；呼叫端也可以說這次不用送了。
  test('等訂閱資料的時候換了帳號：不送出（送出前最後一刻才核對、讀權杖）', () async {
    var currentUser = 'user-a';
    var calls = 0;
    final client = AnalysisAuxiliaryClient(
      clientFactory: () => MockClient((request) async {
        calls++;
        return http.Response('{}', 200);
      }),
      accessTokenProvider: () => 'token-$currentUser',
      expectedTierProvider: () => null,
      revenueCatAppUserIdProvider: () async => null,
      // 讀 App 版本這個 await 期間換了帳號（權杖原本在它之前就讀了）。
      clientBuildProvider: () async {
        currentUser = 'user-b';
        return null;
      },
      currentUserIdProvider: () => currentUser,
    );
    await expectLater(
      () => client.refineReply(
        messages: [_msg('週末要幹嘛')],
        userDraft: '星期六去喝咖啡',
        refineInstruction: '短一點',
        requestId: 'req-1',
        expectedOwnerUserId: 'user-a',
      ),
      throwsA(isA<AnalysisException>()
          .having((e) => e.code, 'code', 'ACCOUNT_CHANGED')),
    );
    expect(calls, 0);
  });

  test('呼叫端說不用送了：不送出、丟 ANALYSIS_RESTARTED、不重試', () async {
    var calls = 0;
    final client = AnalysisAuxiliaryClient(
      clientFactory: () => MockClient((request) async {
        calls++;
        return http.Response('{}', 200);
      }),
      accessTokenProvider: () => 'token-a',
      expectedTierProvider: () => null,
      revenueCatAppUserIdProvider: () async => null,
      currentUserIdProvider: () => 'user-a',
    );
    await expectLater(
      () => client.refineReply(
        messages: [_msg('週末要幹嘛')],
        userDraft: '星期六去喝咖啡',
        refineInstruction: '短一點',
        requestId: 'req-1',
        expectedOwnerUserId: 'user-a',
        stillWanted: () => false,
      ),
      throwsA(isA<AnalysisException>()
          .having((e) => e.code, 'code', 'ANALYSIS_RESTARTED')),
    );
    expect(calls, 0);
  });
}
