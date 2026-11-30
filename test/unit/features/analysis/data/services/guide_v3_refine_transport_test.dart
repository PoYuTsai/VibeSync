// 任務卡「再調一下」自己的傳輸（#128 規格 3.3、3.4、3.7）：每一次 HTTP 前才從同一份登入狀態取帳號和權杖並核對；
// 沒拿到確定答案用同一個 requestId 自動重試；確定的答案照原樣交回；一次都沒送出跟可能已計次分得出來。
import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:vibesync/features/analysis/application/ports/guide_v3_refine_send_port.dart';
import 'package:vibesync/features/analysis/data/services/guide_v3_refine_transport.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_context.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';

const _owner = '11111111-1111-4111-8111-111111111111';
const _other = '22222222-2222-4222-8222-222222222222';
const _requestId = '123e4567-e89b-42d3-a456-426614174abc';

const _spec = GuideV3RefineSpec(
  task: 'push',
  voice: 'default',
  method: 'reaction',
  questionBudget: 0,
  questionCount: 1,
);

GuideV3RefineRequest _request({
  String draft = '週六要不要一起去？',
  String anchor = '週六要不要一起去？',
  GuideV3RefineQuick? quick = GuideV3RefineQuick.noInvite,
  String instruction = '先不約',
}) =>
    GuideV3RefineRequest(
      context: const GuideV3RefineContext(
        messages: [
          GuideV3RefineContextMessage(isFromMe: false, content: '那家拉麵好想吃'),
        ],
      ),
      userDraft: draft,
      refineInstruction: instruction,
      anchorText: anchor,
      spec: _spec,
      quick: quick,
      requestId: _requestId,
      expectedUserId: _owner,
    );

http.Response _json(int status, Map<String, Object?> body) => http.Response(
      jsonEncode(body),
      status,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );

final _success = {
  'optimizedMessage': {'optimized': '那家我也一直想吃', 'reason': ''},
  'guideV3CardChecked': true,
  'usage': {'refineFreeRemaining': 8, 'refineFreeDayUtc': '2026-11-30'},
};

class _Harness {
  _Harness(this.responses, {GuideV3RefineSessionSnapshot? Function()? session})
      : _session = session;

  final List<Object Function()> responses;
  final GuideV3RefineSessionSnapshot? Function()? _session;
  final bodies = <Map<String, dynamic>>[];
  final tokens = <String?>[];
  final sleeps = <Duration>[];
  var sessionReads = 0;
  var currentUser = _owner;

  GuideV3RefineTransport transport({
    Future<int?> Function()? clientBuild,
  }) =>
      GuideV3RefineTransport(
        clientFactory: () => MockClient((request) async {
          bodies.add(jsonDecode(request.body) as Map<String, dynamic>);
          tokens.add(request.headers['Authorization']);
          final next = responses.removeAt(0)();
          if (next is http.Response) return next;
          throw next;
        }),
        session: _session ??
            () {
              sessionReads++;
              return GuideV3RefineSessionSnapshot(
                userId: currentUser,
                accessToken: 'token-$currentUser',
              );
            },
        expectedTierProvider: () => null,
        revenueCatAppUserIdProvider: () async => null,
        clientBuildProvider: clientBuild ?? () async => 552,
        sleep: (delay) async => sleeps.add(delay),
      );
}

void main() {
  test('請求：version 2 的卡片規格與快捷指令代碼、指令原樣、按下去的帳號、requestId；錨點跟起點一樣就不送', () async {
    final h = _Harness([() => _json(200, _success)]);
    final out = await h.transport().send(_request());
    expect(out, isA<GuideV3RefineHttpSuccess>());
    final body = h.bodies.single;
    expect(body['guideV3Card'], {
      'version': 2,
      'spec': _spec.toJson(),
      'quick': 'no_invite',
    });
    expect(body['refineInstruction'], '先不約');
    expect(body['expectedUserId'], _owner);
    expect(body['requestId'], _requestId);
    expect(body['userDraft'], '週六要不要一起去？');
    expect(body.containsKey('refineAnchorText'), isFalse);
    expect(body.containsKey('recognizeOnly'), isFalse);
    expect(body['clientBuild'], 552);
    expect(h.tokens.single, 'Bearer token-$_owner');

    // 自己打字：不帶代碼；錨點跟起點不同才送。
    final typed = _Harness([() => _json(200, _success)]);
    await typed.transport().send(
          _request(quick: null, instruction: '別提星期六', draft: '那家我也想吃'),
        );
    expect(
      (typed.bodies.single['guideV3Card'] as Map).containsKey('quick'),
      isFalse,
    );
    expect(typed.bodies.single['refineAnchorText'], '週六要不要一起去？');
  });

  test('背景資料從快照組：對話照送出時的欄位、情境送那幾個字、摘要去頭尾空白（空的不送）', () async {
    final h = _Harness([() => _json(200, _success)]);
    await h.transport().send(
          GuideV3RefineRequest(
            context: const GuideV3RefineContext(
              messages: [
                GuideV3RefineContextMessage(
                  isFromMe: false,
                  content: ' 那家拉麵好想吃 ',
                  quotedReplyPreview: '  你上次說的那家  ',
                  quotedReplyPreviewIsFromMe: true,
                ),
                GuideV3RefineContextMessage(
                  isFromMe: true,
                  content: '我也想吃',
                  quotedReplyPreview: '   ',
                  quotedReplyPreviewIsFromMe: false,
                ),
              ],
              session: GuideV3RefineContextSession(
                meetingContext: '交友軟體',
                duration: '剛認識',
                goal: '約出來',
                analysisContextNote: ' 她剛換工作 ',
              ),
              conversationSummary: ' 聊過週末 ',
              partnerSummary: '   ',
              knownContactName: '小美',
            ),
            userDraft: '週六要不要一起去？',
            refineInstruction: '先不約',
            anchorText: '週六要不要一起去？',
            spec: _spec,
            quick: GuideV3RefineQuick.noInvite,
            requestId: _requestId,
            expectedUserId: _owner,
          ),
        );
    final body = h.bodies.single;
    expect(body['messages'], [
      {
        'isFromMe': false,
        'content': ' 那家拉麵好想吃 ',
        'quotedReplyPreview': '你上次說的那家',
        'quotedReplyPreviewIsFromMe': true,
      },
      {'isFromMe': true, 'content': '我也想吃'},
    ]);
    expect(body['sessionContext'], {
      'meetingContext': '交友軟體',
      'duration': '剛認識',
      'goal': '約出來',
      'analysisContextNote': '她剛換工作',
    });
    expect(body['conversationSummary'], '聊過週末');
    expect(body.containsKey('partnerSummary'), isFalse);
    expect(body.containsKey('effectiveStyleContext'), isFalse);
    expect(body['knownContactName'], '小美');
  });

  test('沒有代碼的閘道 502 不算確定的答案：照樣重試（程式主審第 1 輪 P1-2）；伺服器帶了代碼的 502 才是', () async {
    final gateway = _Harness([
      () => http.Response('bad gateway', 502),
      () => _json(200, _success),
    ]);
    expect(await gateway.transport().send(_request()),
        isA<GuideV3RefineHttpSuccess>());
    expect(gateway.bodies, hasLength(2));

    final allGateway = _Harness(
      List.generate(3, (_) => () => http.Response('bad gateway', 502)),
    );
    final out = await allGateway.transport().send(_request());
    expect(out, isA<GuideV3RefineHttpUncertain>());

    final coded = _Harness([
      () => _json(502, {'code': 'OPTIMIZE_MESSAGE_RESULT_INVALID'}),
    ]);
    final rejected = await coded.transport().send(_request());
    expect(rejected, isA<GuideV3RefineHttpRejected>());
    expect(coded.bodies, hasLength(1));
  });

  test('重試時才被擋：帶著「之前送出過」交回（協調器據此保留待確認）', () async {
    final h = _Harness([
      () => TimeoutException('x'),
      () => _json(401, {'code': 'UNAUTHORIZED'}),
    ]);
    final out = await h.transport().send(_request());
    expect(out, isA<GuideV3RefineHttpRejected>());
    expect((out as GuideV3RefineHttpRejected).sentBefore, isTrue);
    final first = _Harness([
      () => _json(401, {'code': 'UNAUTHORIZED'})
    ]);
    final firstOut =
        await first.transport().send(_request()) as GuideV3RefineHttpRejected;
    expect(firstOut.sentBefore, isFalse);
  });

  test('每一次 HTTP 前才讀登入狀態：等 App 版本時換了帳號就不送（一次都沒送出）', () async {
    final h = _Harness([() => _json(200, _success)]);
    final out = await h.transport(
      clientBuild: () async {
        h.currentUser = _other;
        return 552;
      },
    ).send(_request());
    expect(out, isA<GuideV3RefineHttpNotSent>());
    expect((out as GuideV3RefineHttpNotSent).code, 'ACCOUNT_CHANGED');
    expect(h.bodies, isEmpty);
  });

  test('送出過一次之後才換帳號：停止重送，可能已計次', () async {
    final h = _Harness([
      () {
        return _json(
            503, {'code': 'GUIDE_V3_REFINE_SETTLING', 'retryAfterMs': 3000});
      },
      () => _json(200, _success),
    ]);
    var builds = 0;
    final out = await h.transport(
      clientBuild: () async {
        builds++;
        if (builds == 2) h.currentUser = _other;
        return 552;
      },
    ).send(_request());
    expect(out, isA<GuideV3RefineHttpUncertain>());
    expect((out as GuideV3RefineHttpUncertain).accountChanged, isTrue);
    expect(h.bodies, hasLength(1));
  });

  test('處理中、次數服務暫時讀不到、結算回應中斷、其他 5xx：用同一個 requestId 自動重試', () async {
    for (final first in [
      _json(503, {'code': 'GUIDE_V3_REFINE_SETTLING', 'retryAfterMs': 3000}),
      _json(503, {'code': 'GUIDE_V3_REFINE_ALLOWANCE_UNAVAILABLE'}),
      _json(503, {'code': 'OPTIMIZE_MESSAGE_SETTLEMENT_RETRYABLE'}),
      _json(500, {'code': 'OPTIMIZE_MESSAGE_SETTLEMENT_FAILED'}),
      http.Response('gateway', 504),
    ]) {
      final h = _Harness([() => first, () => _json(200, _success)]);
      final out = await h.transport().send(_request());
      expect(out, isA<GuideV3RefineHttpSuccess>(), reason: first.body);
      expect(h.bodies, hasLength(2));
      expect(h.bodies.map((b) => b['requestId']).toSet(), {_requestId});
      // 每一次都重讀登入狀態。
      expect(h.sessionReads, 2);
    }
    // 伺服器說等 3 秒就等 3 秒。
    final h = _Harness([
      () => _json(
          503, {'code': 'GUIDE_V3_REFINE_SETTLING', 'retryAfterMs': 3000}),
      () => _json(200, _success),
    ]);
    await h.transport().send(_request());
    expect(h.sleeps, [const Duration(seconds: 3)]);
  });

  test('重試用完還是處理中或逾時：可能已計次（帶最後的原因）', () async {
    final settling = _Harness(List.generate(
      3,
      (_) => () => _json(503, {'code': 'GUIDE_V3_REFINE_SETTLING'}),
    ));
    final out = await settling.transport().send(_request());
    expect(out, isA<GuideV3RefineHttpUncertain>());
    expect(
      (out as GuideV3RefineHttpUncertain).lastCode,
      'GUIDE_V3_REFINE_SETTLING',
    );
    expect(settling.bodies, hasLength(3));

    final timeouts =
        _Harness(List.generate(3, (_) => () => TimeoutException('x')));
    final timedOut = await timeouts.transport().send(_request());
    expect((timedOut as GuideV3RefineHttpUncertain).lastCode, 'TIMEOUT');
  });

  test('確定的答案不重試、照原樣交回（403 帶剩餘次數與日期）', () async {
    for (final (status, code) in [
      (400, 'INVALID_GUIDE_V3_CARD'),
      (400, 'INVALID_GUIDE_V3_REFINE_REQUEST'),
      (403, 'GUIDE_V3_REFINE_FREE_EXHAUSTED'),
      (409, 'GUIDE_V3_REFINE_CLAIM_ORPHANED'),
      (409, 'ACCOUNT_MISMATCH'),
      (409, 'OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH'),
      (502, 'OPTIMIZE_MESSAGE_RESULT_INVALID'),
      (503, 'GUIDE_V3_REFINE_DISABLED'),
    ]) {
      final h = _Harness([
        () => _json(status, {
              'code': code,
              'message': '伺服器的字',
              if (status == 403) 'refineFreeRemaining': 0,
              if (status == 403) 'refineFreeDayUtc': '2026-11-30',
            }),
      ]);
      final out = await h.transport().send(_request());
      expect(out, isA<GuideV3RefineHttpRejected>(), reason: code);
      final rejected = out as GuideV3RefineHttpRejected;
      expect(rejected.status, status);
      expect(rejected.code, code);
      expect(rejected.message, '伺服器的字');
      expect(h.bodies, hasLength(1), reason: code);
      if (status == 403) {
        expect(rejected.body['refineFreeRemaining'], 0);
        expect(rejected.body['refineFreeDayUtc'], '2026-11-30');
      }
    }
  });

  test('連線根本沒建立（沒網路）：一定沒算；先送出過一次（逾時）之後才斷網：可能已計次', () async {
    final offline = _Harness(List.generate(
      3,
      (_) =>
          () => http.ClientException('Failed host lookup: example.supabase.co'),
    ));
    final out = await offline.transport().send(_request());
    expect(out, isA<GuideV3RefineHttpNotSent>());
    expect((out as GuideV3RefineHttpNotSent).code, 'NETWORK_ERROR');

    final later = _Harness([
      () => TimeoutException('x'),
      () => http.ClientException('Failed host lookup: example.supabase.co'),
      () => http.ClientException('Failed host lookup: example.supabase.co'),
    ]);
    expect(await later.transport().send(_request()),
        isA<GuideV3RefineHttpUncertain>());

    // 連線中途斷掉（不是連不上）：可能已計次。
    final dropped = _Harness(List.generate(
      3,
      (_) =>
          () => http.ClientException('Connection closed while receiving data'),
    ));
    expect(await dropped.transport().send(_request()),
        isA<GuideV3RefineHttpUncertain>());
  });

  test('畫面不要了、登入失效：一次都沒送出', () async {
    final h = _Harness([() => _json(200, _success)]);
    final cancelled =
        await h.transport().send(_request(), stillWanted: () => false);
    expect((cancelled as GuideV3RefineHttpNotSent).code, 'CANCELLED');
    final noSession =
        _Harness([() => _json(200, _success)], session: () => null);
    final unauthorized = await noSession.transport().send(_request());
    expect((unauthorized as GuideV3RefineHttpNotSent).code, 'UNAUTHORIZED');
    expect(h.bodies, isEmpty);
    expect(noSession.bodies, isEmpty);
  });
}
