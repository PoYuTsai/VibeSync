import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show FunctionException;
import 'package:vibesync/features/practice_chat/data/repositories/practice_pending_debrief_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_catalog.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_temperature.dart';

PracticeChatApiService serviceReturning(int status, dynamic data) {
  return PracticeChatApiService(
    invoker: (fn, {required body}) async =>
        PracticeInvokeResponse(status: status, data: data),
  );
}

class _FailOncePendingDebriefStore extends InMemoryPracticePendingDebriefStore {
  bool failNextSave = true;
  PracticePendingDebrief? lastAttempted;

  @override
  Future<void> save(PracticePendingDebrief pending) async {
    lastAttempted = pending;
    if (failNextSave) {
      failNextSave = false;
      throw StateError('pending debrief persistence unavailable');
    }
    await super.save(pending);
  }
}

/// 攔截送出的 functionName 與 body，用來驗證有把 persona/difficulty 帶進請求。
class _CapturedInvoke {
  String? functionName;
  Map<String, dynamic>? body;

  /// 翻牌成功回應（draw 測試設定後由 mode==draw_profile 分支回傳）。
  Map<String, dynamic>? drawBody;
  Map<String, dynamic>? hintBody;
  Map<String, dynamic>? ensureSrTicketBody;

  Future<PracticeInvokeResponse> call(
    String fn, {
    required Map<String, dynamic> body,
  }) async {
    functionName = fn;
    this.body = body;
    if (body['mode'] == 'draw_profile') {
      return PracticeInvokeResponse(status: 200, data: drawBody ?? const {});
    }
    if (body['mode'] == 'hint') {
      return PracticeInvokeResponse(status: 200, data: hintBody ?? const {});
    }
    if (body['mode'] == 'ensure_subscription_sr_ticket') {
      return PracticeInvokeResponse(
        status: 200,
        data: ensureSrTicketBody ?? const {},
      );
    }
    if (body['mode'] == 'debrief') {
      return const PracticeInvokeResponse(
        status: 200,
        data: {
          'generationSource': 'model',
          'fallbackUsed': false,
          'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
          'card': {
            'summary': '有來有回，但可以少一點查戶口。',
            'strengths': ['有接到她的情緒'],
            'watchouts': ['問題略連續'],
            'suggestedLine': '哈哈你今天感覺真的很滿，我先不吵你。',
            'vibe': '自然',
            'gameBreakdown': {
              'phaseReached': '建立互動',
              'missedVariable': '投入感',
              'failureState': '問題略連續',
              'nextFirstLine': '先接住她的狀態',
              'inviteDirection': '等她投入後再看窗口',
            },
          },
          'costDeducted': 0,
        },
      );
    }
    return const PracticeInvokeResponse(
      status: 200,
      data: {
        'reply': '嗯？',
        'aiTurnCount': 1,
        'sessionComplete': false,
        'costDeducted': 1,
      },
    );
  }
}

void main() {
  final turns = [const PracticeTurnDto(role: 'user', text: '嗨')];
  const profile =
      PracticeProfileDto(personaId: 'slow_worker', difficulty: 'normal');

  group('PracticeLearningMode', () {
    test('standard/beginner/game expose wireName and labels', () {
      expect(PracticeLearningMode.standard.wireName, 'standard');
      expect(PracticeLearningMode.standard.label, '標準');
      expect(PracticeLearningMode.beginner.wireName, 'beginner');
      expect(PracticeLearningMode.beginner.label, '新手');
      expect(PracticeLearningMode.game.wireName, 'game');
      expect(PracticeLearningMode.game.label, 'Game');
    });

    test('fromWire falls back to standard for null or unknown values', () {
      expect(
          PracticeLearningMode.fromWire(null), PracticeLearningMode.standard);
      expect(
        PracticeLearningMode.fromWire('expert'),
        PracticeLearningMode.standard,
      );
      expect(
        PracticeLearningMode.fromWire('beginner'),
        PracticeLearningMode.beginner,
      );
      expect(
        PracticeLearningMode.fromWire('game'),
        PracticeLearningMode.game,
      );
    });
  });

  group('PracticeTemperature', () {
    test('wentUp and wentDown reflect delta direction', () {
      const warmer = PracticeTemperature(
        score: 38,
        delta: 8,
        band: 'cold',
        reason: '有接住話題',
      );
      const cooler = PracticeTemperature(
        score: 28,
        delta: -2,
        band: 'cold',
        reason: '回覆太短',
      );
      const flat = PracticeTemperature(
        score: 30,
        delta: 0,
        band: 'cold',
        reason: '維持',
      );

      expect(warmer.wentUp, true);
      expect(warmer.wentDown, false);
      expect(cooler.wentUp, false);
      expect(cooler.wentDown, true);
      expect(flat.wentUp, false);
      expect(flat.wentDown, false);
    });
  });

  group('sendMessage', () {
    test('200 → 解析 reply / 計數 / 額度', () async {
      final svc = serviceReturning(200, {
        'reply': '嗯？幹嘛',
        'aiTurnCount': 1,
        'sessionComplete': false,
        'costDeducted': 1,
        'monthlyRemaining': 29,
        'dailyRemaining': 14,
      });
      final r =
          await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);
      expect(r.reply, '嗯？幹嘛');
      expect(r.aiTurnCount, 1);
      expect(r.sessionComplete, false);
      expect(r.costDeducted, 1);
      expect(r.monthlyRemaining, 29);
      expect(r.dailyRemaining, 14);
      expect(r.temperature, isNull);
    });

    test('Phase 4.5c：partnerStatus 白名單解析（缺席／不認得的值一律 null）',
        () async {
      Future<String?> statusFor(Object? raw) async {
        final svc = serviceReturning(200, {
          'reply': '先這樣囉',
          'aiTurnCount': 1,
          'sessionComplete': false,
          'costDeducted': 1,
          if (raw != null) 'partnerStatus': raw,
        });
        final r = await svc.sendMessage(
            sessionId: 's', profile: profile, turns: turns);
        return r.partnerStatus;
      }

      expect(await statusFor('checked_out'), 'checked_out');
      expect(await statusFor('read_only'), 'read_only');
      // key 不存在（絕大多數的輪次）＋ server 之後多出新值／型別怪的值。
      expect(await statusFor(null), isNull);
      expect(await statusFor('未來新值'), isNull);
      expect(await statusFor(1), isNull);
    });

    test('sendMessage parses partnerState tracker payload', () async {
      final svc = serviceReturning(200, {
        'reply': '嗯？聽起來你今天很忙。',
        'aiTurnCount': 1,
        'sessionComplete': false,
        'costDeducted': 1,
        'partnerState': {
          'mood': 'curious',
          'innerThought': '他有回到我的情緒，我想多問一點。',
        },
      });

      final r =
          await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);

      expect(r.partnerState?.mood, 'curious');
      expect(r.partnerState?.innerThought, '他有回到我的情緒，我想多問一點。');
    });

    test('sendMessage body includes default standard practiceMode', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);

      expect(captured.body?['practiceMode'], 'standard');
      expect(captured.body?.containsKey('temperatureScore'), false);
    });

    test('beginner sendMessage sends temperatureScore and parses temperature',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(
        invoker: (fn, {required body}) async {
          captured.functionName = fn;
          captured.body = body;
          return const PracticeInvokeResponse(
            status: 200,
            data: {
              'reply': '可以先輕鬆接住她的關鍵字。',
              'aiTurnCount': 2,
              'sessionComplete': false,
              'costDeducted': 1,
              'hintUsedCount': 1,
              'temperature': {
                'score': 38,
                'delta': 8,
                'band': 'cold',
                'reason': '有具體延伸話題',
                'familiarityScore': 10,
                'familiarityDelta': 10,
                'stageLabel': '建立熟悉中',
              },
            },
          );
        },
      );

      final result = await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
        familiarityScore: 0,
      );

      expect(captured.body?['practiceMode'], 'beginner');
      expect(captured.body?['temperatureScore'], 30);
      expect(captured.body?['familiarityScore'], 0);
      expect(result.hintUsedCount, 1);
      expect(result.temperature?.score, 38);
      expect(result.temperature?.delta, 8);
      expect(result.temperature?.band, 'cold');
      expect(result.temperature?.reason, '有具體延伸話題');
      expect((result.temperature as dynamic).familiarityScore, 10);
      expect((result.temperature as dynamic).familiarityDelta, 10);
      expect((result.temperature as dynamic).stageLabel, '建立熟悉中');
    });

    test('sendMessage includes applied hint source when hint reply is used',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: 'original hint reply',
      );

      expect(captured.body?['appliedHintType'], 'warm_up');
      expect(captured.body?['appliedHintText'], 'original hint reply');
    });

    test('sendMessage trims appliedHintText before sending', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
        appliedHintType: PracticeHintReplyType.steady,
        appliedHintText: '  original hint reply  ',
      );

      expect(captured.body?['appliedHintType'], 'steady');
      expect(captured.body?['appliedHintText'], 'original hint reply');
    });

    test('sendMessage omits blank appliedHintText', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: '   ',
      );

      expect(captured.body?['appliedHintType'], 'warm_up');
      expect(captured.body?.containsKey('appliedHintText'), false);
    });

    test('sendMessage omits appliedHintText without appliedHintType', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
        appliedHintText: 'original hint reply',
      );

      expect(captured.body?.containsKey('appliedHintType'), false);
      expect(captured.body?.containsKey('appliedHintText'), false);
    });

    test('sendMessage omits appliedHintType when user did not apply hint',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        temperatureScore: 30,
      );

      expect(captured.body?.containsKey('appliedHintType'), false);
      expect(captured.body?.containsKey('appliedHintText'), false);
    });

    test('sendMessage omits appliedHintType outside beginner mode', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.standard,
        appliedHintType: PracticeHintReplyType.warmUp,
        appliedHintText: 'original hint reply',
      );

      expect(captured.body?.containsKey('appliedHintType'), false);
      expect(captured.body?.containsKey('appliedHintText'), false);
    });

    test('429 → PracticeQuotaExceededException 帶剩餘額度', () async {
      final svc = serviceReturning(429, {
        'message': '本月額度已用完',
        'used': 30,
        'limit': 30,
        'monthlyRemaining': 0,
        'dailyRemaining': 0,
      });
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeQuotaExceededException>()
            .having((e) => e.monthlyRemaining, 'monthlyRemaining', 0)),
      );
    });

    // Onboarding 第 3 步補：本月或今日照伺服器說的（共用額度 payload 的 error），分不出來
    // 當本月；說明由畫面照目前方案組，伺服器那句不分方案。
    test('429：本月或今日照伺服器的 error 判斷，分不出來當本月', () async {
      Future<PracticeQuotaExceededException> caught(
        Map<String, dynamic> body,
      ) async {
        try {
          await serviceReturning(429, body)
              .sendMessage(sessionId: 's', profile: profile, turns: turns);
        } on PracticeQuotaExceededException catch (e) {
          return e;
        }
        fail('應該丟 PracticeQuotaExceededException');
      }

      final daily = await caught({
        'error': 'Daily limit exceeded',
        'message': '今日額度已用完，每天早上 8 點恢復；也可以升級取得更多額度。',
        'dailyRemaining': 0,
      });
      expect(daily.isMonthly, isFalse);
      final monthly = await caught({
        'error': 'Monthly limit exceeded',
        'message': '本月額度已用完，升級方案可取得更多分析與教練額度。',
        'monthlyRemaining': 0,
      });
      expect(monthly.isMonthly, isTrue);
      final unknown = await caught({'message': '額度已用完'});
      expect(unknown.isMonthly, isTrue, reason: '分不出來當本月（保守寫法）');
    });

    test('MODEL_RATE_LIMITED 429 不當 quota 例外（不得誤導升級）', () async {
      final svc = serviceReturning(429, {
        'error': 'Model rate limited',
        'code': 'MODEL_RATE_LIMITED',
        'message': '操作太頻繁，請稍等一分鐘再試。',
        'retryable': false,
      });
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(
          allOf(
            isNot(isA<PracticeQuotaExceededException>()),
            isA<PracticeApiException>()
                .having((e) => e.status, 'status', 429)
                .having((e) => e.message, 'message', contains('太頻繁')),
          ),
        ),
      );
    });

    test('409 → PracticeSessionCompleteException', () async {
      final svc = serviceReturning(409, {'error': 'practice_session_complete'});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeSessionCompleteException>()),
      );
    });

    test('409 practice_mode_locked → PracticeModeLockedException（不是場次已滿）',
        () async {
      final svc = serviceReturning(409, {'error': 'practice_mode_locked'});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeModeLockedException>()),
      );
    });

    test('409 讀不到 body → 維持 PracticeSessionCompleteException', () async {
      final svc = serviceReturning(409, null);
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeSessionCompleteException>()),
      );
    });

    test('402 upgrade_required → PracticeUpgradeRequiredException（導向付費牆）',
        () async {
      final svc = serviceReturning(402, {'error': 'upgrade_required'});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeUpgradeRequiredException>()),
      );
    });

    test('500 → PracticeGenerationFailedException（不扣額度語意）', () async {
      final svc =
          serviceReturning(500, {'error': 'practice_generation_failed'});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('400 → PracticeApiException', () async {
      final svc = serviceReturning(400, {'error': 'invalid_mode'});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeApiException>()),
      );
    });

    test('200 但 data 非 map → generation failed', () async {
      final svc = serviceReturning(200, 'oops');
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('200 但 reply 空白字串 → generation failed（不渲染空泡泡）', () async {
      final svc = serviceReturning(200, {
        'reply': '   ',
        'aiTurnCount': 1,
        'sessionComplete': false,
        'costDeducted': 1,
      });
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('200 但 reply 非字串 → generation failed', () async {
      final svc = serviceReturning(200, {'reply': 42, 'aiTurnCount': 1});
      expect(
        () => svc.sendMessage(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });
  });

  group('requestDebrief', () {
    const okResponse = PracticeInvokeResponse(
      status: 200,
      data: {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': 'solid',
          'strengths': ['hook'],
          'watchouts': ['too fast'],
          'suggestedLine': 'next line',
          'vibe': 'neutral',
        },
        'costDeducted': 0,
      },
    );

    test('requestDebrief sends a generated requestId', () async {
      Map<String, dynamic>? capturedBody;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-1',
        invoker: (fn, {required body}) async {
          capturedBody = body;
          return okResponse;
        },
      );

      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(capturedBody?['requestId'], 'debrief-req-1');
      expect(capturedBody?['acceptedQualitySchemaVersion'],
          kPracticeDebriefQualitySchemaVersion);
    });

    test(
        'rejects a canned/fallback debrief 200 as retryable generation failure',
        () async {
      for (final marker in <Map<String, dynamic>>[
        {},
        {'fallbackUsed': true},
        {'generationSource': 'fallback'},
        {'generationSource': 'CANNED'},
      ]) {
        final svc = serviceReturning(200, {
          ...marker,
          'card': {
            'summary': 'generic',
            'strengths': ['generic'],
            'watchouts': ['generic'],
            'suggestedLine': 'generic',
            'vibe': 'neutral',
          },
        });

        await expectLater(
          svc.requestDebrief(
            sessionId: 's',
            profile: profile,
            turns: turns,
          ),
          throwsA(
            isA<PracticeGenerationFailedException>().having(
              (e) => e.message,
              'message',
              'practice_debrief_fallback_rejected',
            ),
          ),
        );
      }
    });

    test('timeout is bounded and retry reuses the same requestId', () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final neverCompletes = Completer<PracticeInvokeResponse>();
      final svc = PracticeChatApiService(
        debriefRequestTimeout: const Duration(milliseconds: 5),
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          return invokeCount == 1
              ? neverCompletes.future
              : Future.value(okResponse);
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<TimeoutException>()),
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-1']);
      expect(generatedCount, 1);
    });

    test(
        'persistence failure blocks dispatch; retry and rebuilt service reuse the same id',
        () async {
      final store = _FailOncePendingDebriefStore();
      final dispatchedRequestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final first = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-durable-${++generatedCount}',
        invoker: (fn, {required body}) async {
          dispatchedRequestIds.add(body['requestId'] as String);
          invokeCount++;
          throw StateError('connection reset');
        },
      );

      await expectLater(
        first.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsStateError,
      );

      expect(invokeCount, 0, reason: 'save failure must prevent billable HTTP');
      expect(store.lastAttempted?.requestId, 'debrief-durable-1');
      expect(store.load(), isNull);

      await expectLater(
        first.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsStateError,
      );

      expect(invokeCount, 1);
      expect(dispatchedRequestIds, ['debrief-durable-1']);
      expect(store.load()?.requestId, 'debrief-durable-1');

      final rebuilt = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-durable-${++generatedCount}',
        invoker: (fn, {required body}) async {
          dispatchedRequestIds.add(body['requestId'] as String);
          return okResponse;
        },
      );

      await rebuilt.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(
        dispatchedRequestIds,
        ['debrief-durable-1', 'debrief-durable-1'],
      );
      expect(generatedCount, 1);
    });

    test(
        'requestId survives service/App rebuild and ignores volatile applied Hint context',
        () async {
      final store = InMemoryPracticePendingDebriefStore();
      final firstRequestIds = <String>[];
      final neverCompletes = Completer<PracticeInvokeResponse>();
      final first = PracticeChatApiService(
        pendingDebriefStore: store,
        debriefRequestTimeout: const Duration(milliseconds: 5),
        requestIdFactory: () => 'debrief-restart-1',
        invoker: (fn, {required body}) {
          firstRequestIds.add(body['requestId'] as String);
          return neverCompletes.future;
        },
      );

      await expectLater(
        first.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
          practiceMode: PracticeLearningMode.beginner,
          memorySummary: '逐字稿裡沒有的舊摘要',
          appliedHintTurns: const [
            PracticeAppliedHintTurnDto(
              turnIndex: 0,
              type: PracticeHintReplyType.steady,
              originalHintText: '敏感提示原文',
              sentText: '敏感提示原文',
              exact: true,
            ),
          ],
        ),
        throwsA(isA<TimeoutException>()),
      );
      final persisted = store.load();
      expect(persisted, isNotNull);
      expect(persisted!.payloadDigest, hasLength(64));
      expect(persisted.payloadDigest, isNot(contains('敏感提示原文')));
      expect(persisted.payloadDigest, isNot(contains('舊摘要')));

      final secondRequestIds = <String>[];
      final rebuilt = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-restart-2',
        invoker: (fn, {required body}) async {
          secondRequestIds.add(body['requestId'] as String);
          return okResponse;
        },
      );
      final replayed = await rebuilt.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
        // controller 重建後 appliedHintTurns/memory side-channel 可能消失。
      );

      expect(firstRequestIds, ['debrief-restart-1']);
      expect(secondRequestIds, ['debrief-restart-1']);
      // HTTP success alone must not open an app-kill window; controller clears
      // only after the debrief card reaches the durable session store.
      expect(store.load()?.requestId, 'debrief-restart-1');
      await rebuilt.confirmDebriefPersisted(
        sessionId: 's',
        requestId: replayed.idempotencyRequestId!,
      );
      expect(store.load(), isNull);
    });

    test(
        'A in-flight then B cannot overwrite A; rebuilt A replays the same requestId',
        () async {
      final store = InMemoryPracticePendingDebriefStore();
      final aGate = Completer<PracticeInvokeResponse>();
      final calls = <String>[];
      var generatedCount = 0;
      var firstACall = true;
      final first = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-multi-${++generatedCount}',
        invoker: (fn, {required body}) {
          final sessionId = body['sessionId'] as String;
          final requestId = body['requestId'] as String;
          calls.add('$sessionId:$requestId');
          if (sessionId == 'session-a' && firstACall) {
            firstACall = false;
            return aGate.future;
          }
          return Future.value(okResponse);
        },
      );

      final aFuture = first.requestDebrief(
        sessionId: 'session-a',
        profile: profile,
        turns: turns,
      );
      await pumpEventQueue();
      await first.requestDebrief(
        sessionId: 'session-b',
        profile: profile,
        turns: turns,
      );

      final aRequestId = calls.first.split(':').last;

      final rebuilt = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-multi-${++generatedCount}',
        invoker: (fn, {required body}) async {
          calls.add('${body['sessionId']}:${body['requestId']}');
          return okResponse;
        },
      );
      await rebuilt.requestDebrief(
        sessionId: 'session-a',
        profile: profile,
        turns: turns,
      );

      expect(
        calls,
        [
          'session-a:$aRequestId',
          'session-b:debrief-multi-2',
          'session-a:$aRequestId',
        ],
      );
      expect(generatedCount, 2);

      aGate.complete(okResponse);
      await aFuture;
    });

    test('ambiguous network failure keeps requestId until a successful retry',
        () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          if (invokeCount == 1) throw StateError('connection reset');
          return okResponse;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsStateError,
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-1']);
      expect(generatedCount, 1);
    });

    test('changed debrief payload after failure gets a new requestId',
        () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          if (invokeCount == 1) throw StateError('connection reset');
          return okResponse;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsStateError,
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: [
          ...turns,
          const PracticeTurnDto(role: 'ai', text: 'new turn'),
        ],
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-2']);
      expect(generatedCount, 2);
    });

    test('rate limit keeps requestId for a later retry', () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          if (invokeCount == 1) {
            return const PracticeInvokeResponse(
              status: 429,
              data: {
                'code': 'MODEL_RATE_LIMITED',
                'message': '請求太頻繁，請稍後再試。',
              },
            );
          }
          return okResponse;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeApiException>()),
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-1']);
      expect(generatedCount, 1);
    });

    test('server in-flight response keeps requestId for replay retry',
        () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          if (invokeCount == 1) {
            return const PracticeInvokeResponse(
              status: 425,
              data: {'error': 'practice_debrief_in_flight'},
            );
          }
          return okResponse;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeApiException>()
              .having((e) => e.status, 'status', 425)
              .having(
                (e) => e.message,
                'message',
                'practice_debrief_in_flight',
              ),
        ),
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-1']);
      expect(generatedCount, 1);
    });

    test('definitive 4xx clears pending requestId', () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          invokeCount++;
          if (invokeCount == 1) {
            return const PracticeInvokeResponse(
              status: 403,
              data: {'error': 'practice_session_not_started'},
            );
          }
          return okResponse;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeApiException>()),
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-2']);
      expect(generatedCount, 2);
    });

    test(
        'successful request keeps requestId until durable persistence confirms it',
        () async {
      final requestIds = <String>[];
      var generatedCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          return okResponse;
        },
      );

      final first = await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );
      await svc.confirmDebriefPersisted(
        sessionId: 's',
        requestId: first.idempotencyRequestId!,
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(
        requestIds,
        ['debrief-req-1', 'debrief-req-1', 'debrief-req-2'],
      );
    });

    test('late persistence confirmation cannot clear a newer session requestId',
        () async {
      final store = InMemoryPracticePendingDebriefStore();
      var generatedCount = 0;
      final svc = PracticeChatApiService(
        pendingDebriefStore: store,
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async => okResponse,
      );

      final old = await svc.requestDebrief(
        sessionId: 'old-session',
        profile: profile,
        turns: turns,
      );
      final newer = await svc.requestDebrief(
        sessionId: 'new-session',
        profile: profile,
        turns: turns,
      );
      expect(store.load()?.requestId, newer.idempotencyRequestId);

      await svc.confirmDebriefPersisted(
        sessionId: 'old-session',
        requestId: old.idempotencyRequestId!,
      );

      expect(store.load()?.sessionId, 'new-session');
      expect(store.load()?.requestId, newer.idempotencyRequestId);
    });

    test('requestDebrief parses optional gameBreakdown', () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': 'solid',
          'strengths': ['hook'],
          'watchouts': ['too fast'],
          'suggestedLine': 'next line',
          'vibe': 'neutral',
          'gameBreakdown': {
            'phaseReached': 'value stage',
            'missedVariable': 'investment',
            'failureState': 'too many questions',
            'nextFirstLine': 'lead with a callback',
            'inviteDirection': 'soft invite',
          },
        },
        'costDeducted': 0,
      });

      final d = await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.game,
      );

      expect(d.gameBreakdown?.phaseReached, 'value stage');
      expect(d.gameBreakdown?.missedVariable, 'investment');
      expect(d.gameBreakdown?.failureState, 'too many questions');
      expect(d.gameBreakdown?.nextFirstLine, 'lead with a callback');
      expect(d.gameBreakdown?.inviteDirection, 'soft invite');
    });

    test('requestDebrief rejects partial or blank Game breakdowns', () async {
      final complete = <String, dynamic>{
        'phaseReached': 'value stage',
        'missedVariable': 'investment',
        'failureState': 'too many questions',
        'nextFirstLine': 'lead with a callback',
        'inviteDirection': 'soft invite',
      };
      final malformed = <Map<String, dynamic>>[
        for (final field in complete.keys)
          (Map<String, dynamic>.from(complete)..remove(field)),
        Map<String, dynamic>.from(complete)..['phaseReached'] = '   ',
      ];

      for (final gameBreakdown in malformed) {
        final svc = serviceReturning(200, {
          'generationSource': 'model',
          'fallbackUsed': false,
          'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
          'card': {
            'summary': 'solid',
            'strengths': ['hook'],
            'watchouts': ['too fast'],
            'suggestedLine': 'next line',
            'vibe': 'neutral',
            'gameBreakdown': gameBreakdown,
          },
          'costDeducted': 0,
        });

        await expectLater(
          svc.requestDebrief(
            sessionId: 's',
            profile: profile,
            turns: turns,
            practiceMode: PracticeLearningMode.game,
          ),
          throwsA(
            isA<PracticeGenerationFailedException>().having(
              (e) => e.message,
              'message',
              'malformed_debrief',
            ),
          ),
        );
      }
    });

    // 2026-08-06 W3（Codex 首審 P1）：server salvage 端出「沒有拆盤但完整」的卡時，
    // client 不能把它判成 malformed_debrief，否則 server 的降級在這裡被吃掉。
    test('requestDebrief：Game 模式接受沒有拆盤的完整卡', () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': 'solid',
          'strengths': ['hook'],
          'watchouts': ['too fast'],
          'suggestedLine': 'next line',
          'vibe': 'neutral',
          'gameBreakdown': null,
        },
        'costDeducted': 0,
      });

      final result = await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.game,
      );

      expect(result.gameBreakdown, isNull);
      expect(result.summary, 'solid');
    });

    test('requestDebrief drops gameBreakdown outside game mode', () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': 'solid',
          'strengths': ['hook'],
          'watchouts': ['too fast'],
          'suggestedLine': 'next line',
          'vibe': 'neutral',
          'gameBreakdown': {
            'phaseReached': 'value stage',
            'missedVariable': 'investment',
            'failureState': 'too many questions',
            'nextFirstLine': 'lead with a callback',
            'inviteDirection': 'soft invite',
          },
        },
        'costDeducted': 0,
      });

      final d = await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.beginner,
      );

      expect(d.gameBreakdown, isNull);
    });

    test('200 → 解析教練拆解卡', () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': '整體有來有往',
          'strengths': ['開場自然'],
          'watchouts': ['問句太密'],
          'suggestedLine': '週末一起去？',
          'vibe': '中性',
          'dateChance': 'high',
          'dateChanceReason': '她已經主動接住話題。',
          'nextInviteMove': '用模糊邀約測窗口。',
        },
        'costDeducted': 0,
        'monthlyRemaining': 29,
        'dailyRemaining': 14,
      });
      final d = await svc.requestDebrief(
          sessionId: 's', profile: profile, turns: turns);
      expect(d.summary, '整體有來有往');
      expect(d.strengths, ['開場自然']);
      expect(d.watchouts, ['問句太密']);
      expect(d.suggestedLine, '週末一起去？');
      expect(d.vibe, '中性');
      expect(d.dateChance, 'high');
      expect(d.dateChanceReason, '她已經主動接住話題。');
      expect(d.nextInviteMove, '用模糊邀約測窗口。');
      expect(d.qualitySchemaVersion, kPracticeDebriefQualitySchemaVersion);
    });

    test('new model Debrief requires the current quality schema version',
        () async {
      for (final version in <String?>[null, 'string-heuristics-v0']) {
        final body = <String, dynamic>{
          'generationSource': 'model',
          'fallbackUsed': false,
          if (version != null) 'qualitySchemaVersion': version,
          'card': {
            'summary': 'solid',
            'strengths': ['hook'],
            'watchouts': ['too fast'],
            'suggestedLine': 'next line',
            'vibe': 'neutral',
          },
          'costDeducted': 0,
        };

        await expectLater(
          serviceReturning(200, body).requestDebrief(
            sessionId: 's',
            profile: profile,
            turns: turns,
          ),
          throwsA(
            isA<PracticeGenerationFailedException>().having(
              (e) => e.message,
              'message',
              'practice_debrief_quality_schema_mismatch',
            ),
          ),
        );
      }
    });

    test('200 但缺 card → generation failed', () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'costDeducted': 0,
      });
      expect(
        () =>
            svc.requestDebrief(sessionId: 's', profile: profile, turns: turns),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });
  });

  group('profile metadata', () {
    test('sendMessage body includes personaId and difficulty', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: const PracticeProfileDto(
          personaId: 'teasing_humor',
          difficulty: 'challenge',
        ),
        turns: turns,
      );

      expect(captured.functionName, 'practice-chat');
      expect(captured.body?['personaId'], 'teasing_humor');
      expect(captured.body?['difficulty'], 'challenge');
    });

    test('requestDebrief body includes personaId and difficulty', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.requestDebrief(
        sessionId: 's',
        profile: const PracticeProfileDto(
          personaId: 'cool_rational',
          difficulty: 'normal',
        ),
        turns: turns,
      );

      expect(captured.functionName, 'practice-chat');
      expect(captured.body?['mode'], 'debrief');
      expect(captured.body?['practiceMode'], 'standard');
      expect(captured.body?['personaId'], 'cool_rational');
      expect(captured.body?['difficulty'], 'normal');
    });

    test('帶身份時 body 含 profileId/nameId/professionId/photoId', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: const PracticeProfileDto(
          personaId: 'slow_worker',
          difficulty: 'normal',
          profileId: 'practice_girl_001',
          nameId: 'alice',
          professionId: 'flight_attendant',
          photoId: 'practice_girl_001',
        ),
        turns: turns,
      );

      expect(captured.body?['profileId'], 'practice_girl_001');
      expect(captured.body?['nameId'], 'alice');
      expect(captured.body?['professionId'], 'flight_attendant');
      expect(captured.body?['photoId'], 'practice_girl_001');
    });

    test('未帶身份（舊路徑）→ body 不含 profileId 等鍵', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);

      expect(captured.body?.containsKey('profileId'), false);
      expect(captured.body?.containsKey('nameId'), false);
      expect(captured.body?.containsKey('professionId'), false);
      expect(captured.body?.containsKey('photoId'), false);
    });
  });

  group('fetchFreeTrialStatus（免費試玩場次，#173 主審第 1 輪 P2）', () {
    const reset = '2026-12-10T00:00:00.000Z';
    const full = <String, dynamic>{
      'enforced': true,
      'totalLimit': 6,
      'dailyLimit': 3,
      'used': 3,
      'usedToday': 1,
      'remaining': 3,
      'remainingToday': 2,
      'nextResetAt': reset,
    };

    test('在算場次：欄位齊全才用，帶著今天的恢復時間', () async {
      final status = await serviceReturning(200, full).fetchFreeTrialStatus();
      expect(status.enforced, isTrue);
      expect(status.remaining, 3);
      expect(status.remainingToday, 2);
      expect(status.nextResetAt, DateTime.parse(reset));
    });

    test('在算場次但欄位少了或壞了：當作查不到（丟例外），不補成 0 擋人', () async {
      final broken = <Map<String, dynamic>>[
        Map.of(full)..remove('remaining'),
        Map.of(full)..remove('remainingToday'),
        Map.of(full)..remove('nextResetAt'),
        {...full, 'remaining': '3'},
        {...full, 'remainingToday': null},
        {...full, 'remaining': -1},
        {...full, 'remainingToday': -1},
        // 不是整數的場次也算壞了，不截成整數（#173 主審第 2 輪：0.5 會被截成 0 誤擋）。
        {...full, 'remainingToday': 0.5},
        {...full, 'remaining': 2.5},
        {...full, 'remaining': -1.0},
        {...full, 'remaining': double.infinity},
        {...full, 'remainingToday': double.nan},
        {...full, 'nextResetAt': '明天早上'},
        {...full, 'nextResetAt': 1765324800000},
        {...full, 'nextResetAt': 20261210},
      ];
      for (final data in broken) {
        await expectLater(
          serviceReturning(200, data).fetchFreeTrialStatus(),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: '$data',
        );
      }
    });

    test('場次是沒有小數的數字（例如 3.0）：照整數收', () async {
      final status = await serviceReturning(
        200,
        {...full, 'remaining': 3.0, 'remainingToday': 0.0},
      ).fetchFreeTrialStatus();
      expect(status.remaining, 3);
      expect(status.remainingToday, 0);
      expect(
        practiceTrialBlockOf(
          status,
          now: DateTime.parse(reset).subtract(const Duration(hours: 1)),
        ),
        PracticeTrialBlock.daily,
      );
    });

    test('沒在算場次：其他欄位少了也照樣回（不顯示、不擋）', () async {
      // enforced 不是 true（false、沒帶、型別不對）都算沒在算。
      for (final data in const <Map<String, dynamic>>[
        {'enforced': false},
        {},
        {'enforced': 'true', 'remaining': 0, 'remainingToday': 0},
      ]) {
        final status = await serviceReturning(200, data).fetchFreeTrialStatus();
        expect(status.enforced, isFalse, reason: '$data');
        expect(practiceTrialBlockOf(status), PracticeTrialBlock.none);
        expect(practiceFreeTrialLine(status), isNull);
      }
    });

    test('查詢失敗：丟例外', () async {
      await expectLater(
        serviceReturning(500, const {'error': 'boom'}).fetchFreeTrialStatus(),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });
  });

  group('fetchDrawQuotaStatus（額度列 v2 唯讀）', () {
    test('body 只帶 mode: draw_status；200 正確拆包', () async {
      String? fn;
      Map<String, dynamic>? sent;
      final svc = PracticeChatApiService(
        invoker: (name, {required body}) async {
          fn = name;
          sent = body;
          return const PracticeInvokeResponse(status: 200, data: {
            'draw': {
              'freeAllowance': 5,
              'freeUsed': 2,
              'freeRemaining': 3,
              'nextResetAt': '2026-06-27T04:00:00.000Z',
            },
          });
        },
      );

      final status = await svc.fetchDrawQuotaStatus();

      expect(fn, 'practice-chat');
      expect(sent, {'mode': 'draw_status'});
      expect(status.freeAllowance, 5);
      expect(status.freeUsed, 2);
      expect(status.freeRemaining, 3);
      expect(status.nextResetAt, '2026-06-27T04:00:00.000Z');
    });

    test('非 200 或欄位殘缺 → 丟例外（呼叫端 fail-quiet 吞掉）', () async {
      Future<void> expectThrows(int status, Object? data) {
        final svc = PracticeChatApiService(
          invoker: (name, {required body}) async =>
              PracticeInvokeResponse(status: status, data: data),
        );
        return expectLater(
          svc.fetchDrawQuotaStatus(),
          throwsA(isA<PracticeGenerationFailedException>()),
        );
      }

      await expectThrows(500, {'error': 'draw_status_failed'});
      await expectThrows(200, {
        'draw': {'freeAllowance': 5},
      });
      await expectThrows(200, {'nope': true});
    });

    test('第二刀：extraRemaining 有帶就解析；沒帶或負數當不知道，不拒收整份', () async {
      Future<PracticeDrawQuotaStatus> statusWith(Object? extraRemaining) {
        final svc = serviceReturning(200, {
          'draw': {
            'freeAllowance': 2,
            'freeUsed': 2,
            'freeRemaining': 0,
            'extraCostMessages': 20,
            if (extraRemaining != null) 'extraRemaining': extraRemaining,
            'nextResetAt': '2026-06-27T04:00:00.000Z',
          },
        });
        return svc.fetchDrawQuotaStatus();
      }

      expect((await statusWith(1)).extraRemaining, 1);
      expect((await statusWith(0)).extraRemaining, 0);
      expect((await statusWith(null)).extraRemaining, isNull);
      final negative = await statusWith(-1);
      expect(negative.extraRemaining, isNull);
      expect(negative.extraCostMessages, 20);
    });

    test('extraCostMessages：有帶就解析；沒帶（舊伺服器）或負數當不知道，不拒收整份', () async {
      Future<PracticeDrawQuotaStatus> statusWith(Object? extraCost) {
        final svc = serviceReturning(200, {
          'draw': {
            'freeAllowance': 2,
            'freeUsed': 2,
            'freeRemaining': 0,
            if (extraCost != null) 'extraCostMessages': extraCost,
            'nextResetAt': '2026-06-27T04:00:00.000Z',
          },
        });
        return svc.fetchDrawQuotaStatus();
      }

      expect((await statusWith(5)).extraCostMessages, 5);
      expect((await statusWith(0)).extraCostMessages, 0);
      expect((await statusWith(null)).extraCostMessages, isNull);
      final negative = await statusWith(-1);
      expect(negative.extraCostMessages, isNull);
      expect(negative.freeRemaining, 0);
    });
  });

  group('drawProfile', () {
    Map<String, dynamic> okBody() => {
          'profile': {
            'profileId': 'practice_girl_007',
            'nameId': 'mia',
            'professionId': 'nurse',
            'photoId': 'practice_girl_007',
            'personaId': 'cool_rational',
          },
          'draw': {
            'costMessages': 0,
            'freeAllowance': 3,
            'freeUsed': 1,
            'freeRemaining': 2,
            'extraCostMessages': 5,
            'nextResetAt': '2026-06-27T04:00:00.000Z',
          },
          'usage': {
            'monthlyUsed': 12,
            'monthlyLimit': 500,
            'dailyUsed': 3,
            'dailyLimit': 30,
          },
        };

    test('body 帶 mode/requestId/currentProfileId/visiblePracticeThreadId',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = okBody();

      await svc.drawProfile(
        requestId: 'req-1',
        currentProfileId: 'practice_girl_001',
        visiblePracticeThreadId: 'thread-9',
      );

      expect(captured.functionName, 'practice-chat');
      expect(captured.body?['mode'], 'draw_profile');
      expect(captured.body?['requestId'], 'req-1');
      expect(captured.body?['currentProfileId'], 'practice_girl_001');
      expect(captured.body?['visiblePracticeThreadId'], 'thread-9');
    });

    test('currentProfileId / visiblePracticeThreadId 為 null 時不放進 body',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = okBody();

      await svc.drawProfile(requestId: 'req-2');

      expect(captured.body?['requestId'], 'req-2');
      expect(captured.body?.containsKey('currentProfileId'), false);
      expect(captured.body?.containsKey('visiblePracticeThreadId'), false);
    });

    test('body 一律帶 catalogSize = client catalog 人數（server 切池相容 gate）',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = okBody();

      await svc.drawProfile(requestId: 'req-cs-1');

      // 不可硬編 100：catalog 擴充/回滾時 client 宣告值必須自動跟上。
      expect(captured.body?['catalogSize'], practiceGirlProfiles.length);
      expect(captured.body?['catalogSize'], isA<int>());
    });

    test('第二刀：收據的 extraRemaining 有帶就解析，沒帶或負數是 null', () async {
      Future<PracticeDrawResult> drawWith(Object? extraRemaining) {
        final body = okBody();
        final draw = Map<String, dynamic>.from(body['draw'] as Map);
        if (extraRemaining == null) {
          draw.remove('extraRemaining');
        } else {
          draw['extraRemaining'] = extraRemaining;
        }
        body['draw'] = draw;
        return serviceReturning(200, body).drawProfile(requestId: 'req-er');
      }

      expect((await drawWith(1)).draw.extraRemaining, 1);
      expect((await drawWith(0)).draw.extraRemaining, 0);
      expect((await drawWith(null)).draw.extraRemaining, isNull);
      expect((await drawWith(-2)).draw.extraRemaining, isNull);
    });

    test(
        '第二刀：429 practice_draw_used_up → PracticeDrawUsedUpException（帶伺服器那句與重置點）',
        () async {
      final svc = serviceReturning(429, {
        'error': 'practice_draw_used_up',
        'message': '今天的翻牌用完了，每天中午 12 點恢復。',
        'draw': {
          'freeAllowance': 2,
          'freeUsed': 2,
          'freeRemaining': 0,
          'extraCostMessages': 0,
          'extraRemaining': 0,
          'nextResetAt': '2026-06-27T04:00:00.000Z',
        },
      });
      await expectLater(
        svc.drawProfile(requestId: 'req-used-up'),
        throwsA(isA<PracticeDrawUsedUpException>()
            .having((e) => e.message, 'message', '今天的翻牌用完了，每天中午 12 點恢復。')
            .having((e) => e.nextResetAt, 'nextResetAt',
                '2026-06-27T04:00:00.000Z')),
      );
    });

    test('第二刀：409 先確認也帶 extraRemaining', () async {
      final svc = serviceReturning(409, {
        'error': 'practice_draw_confirm_required',
        'draw': {'extraCostMessages': 20, 'extraRemaining': 1},
      });
      await expectLater(
        svc.drawProfile(requestId: 'req-409-er'),
        throwsA(isA<PracticeDrawConfirmRequiredException>()
            .having((e) => e.extraCostMessages, 'extraCostMessages', 20)
            .having((e) => e.extraRemaining, 'extraRemaining', 1)),
      );
    });

    test('confirmPaidExtra：使用者按了扣額度確認才放進 body，預設不帶（D12）', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = okBody();

      await svc.drawProfile(requestId: 'req-cp-1');
      expect(captured.body?.containsKey('confirmPaidExtra'), false);

      await svc.drawProfile(requestId: 'req-cp-2', confirmPaidExtra: true);
      expect(captured.body?['confirmPaidExtra'], true);
      expect(captured.body?.containsKey('confirmPaidExtraCost'), false);

      // 同意綁確認窗上寫的價格（第二刀預審 P2-2）；沒同意就不帶價格。
      await svc.drawProfile(
        requestId: 'req-cp-3',
        confirmPaidExtra: true,
        confirmPaidExtraCost: 20,
      );
      expect(captured.body?['confirmPaidExtraCost'], 20);
      await svc.drawProfile(requestId: 'req-cp-4', confirmPaidExtraCost: 20);
      expect(captured.body?.containsKey('confirmPaidExtra'), false);
      expect(captured.body?.containsKey('confirmPaidExtraCost'), false);
    });

    test(
        '409 practice_draw_confirm_required → PracticeDrawConfirmRequiredException 帶 allowance／加抽價／重置時間',
        () async {
      final svc = serviceReturning(409, {
        'error': 'practice_draw_confirm_required',
        'message': '這一次會扣額度，請先確認。',
        'draw': {
          'freeAllowance': 2,
          'freeUsed': 2,
          'freeRemaining': 0,
          'extraCostMessages': 5,
          'nextResetAt': '2026-06-27T04:00:00.000Z',
        },
      });
      await expectLater(
        svc.drawProfile(requestId: 'req-cp-3'),
        throwsA(isA<PracticeDrawConfirmRequiredException>()
            .having((e) => e.freeAllowance, 'freeAllowance', 2)
            .having((e) => e.extraCostMessages, 'extraCostMessages', 5)
            .having((e) => e.nextResetAt, 'nextResetAt',
                '2026-06-27T04:00:00.000Z')),
      );
    });

    test('SR 券的 409 仍是券用掉了，不被「先確認」接走', () async {
      final svc = serviceReturning(409, {
        'error': 'practice_draw_confirm_required',
      });
      await expectLater(
        svc.drawProfile(requestId: 'req-cp-4', srTicket: true),
        throwsA(isA<PracticeSrTicketUnavailableException>()),
      );
    });

    test('200 → 解析 profile / draw / usage', () async {
      final svc = serviceReturning(200, okBody());
      final r = await svc.drawProfile(requestId: 'req-3');

      expect(r.profile.profileId, 'practice_girl_007');
      expect(r.profile.nameId, 'mia');
      expect(r.profile.professionId, 'nurse');
      expect(r.profile.photoId, 'practice_girl_007');
      expect(r.profile.personaId, 'cool_rational');

      expect(r.draw.costMessages, 0);
      expect(r.draw.freeAllowance, 3);
      expect(r.draw.freeUsed, 1);
      expect(r.draw.freeRemaining, 2);
      expect(r.draw.extraCostMessages, 5);
      expect(r.draw.nextResetAt, '2026-06-27T04:00:00.000Z');

      expect(r.usage.monthlyUsed, 12);
      expect(r.usage.monthlyLimit, 500);
      expect(r.usage.dailyUsed, 3);
      expect(r.usage.dailyLimit, 30);
    });

    test('200 但缺 profile → generation failed', () async {
      final svc = serviceReturning(200, {'draw': {}, 'usage': {}});
      expect(
        () => svc.drawProfile(requestId: 'req-4'),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('402 → PracticeDrawUpgradeRequiredException 帶 allowance/成本/重置時間',
        () async {
      final svc = serviceReturning(402, {
        'error': 'practice_draw_upgrade_required',
        'message': '升級後每天可以翻更多陪練女孩。',
        'draw': {
          'freeAllowance': 1,
          'freeUsed': 1,
          'freeRemaining': 0,
          'extraCostMessages': 5,
          'nextResetAt': '2026-06-27T04:00:00.000Z',
        },
      });
      expect(
        () => svc.drawProfile(requestId: 'req-5'),
        throwsA(isA<PracticeDrawUpgradeRequiredException>()
            .having((e) => e.freeAllowance, 'freeAllowance', 1)
            .having((e) => e.extraCostMessages, 'extraCostMessages', 5)
            .having((e) => e.nextResetAt, 'nextResetAt',
                '2026-06-27T04:00:00.000Z')),
      );
    });

    test('429 → PracticeQuotaExceededException 帶剩餘額度', () async {
      final svc = serviceReturning(429, {
        'message': '本月額度已用完',
        'used': 500,
        'limit': 500,
        'monthlyRemaining': 0,
        'dailyRemaining': 0,
      });
      expect(
        () => svc.drawProfile(requestId: 'req-6'),
        throwsA(isA<PracticeQuotaExceededException>()
            .having((e) => e.monthlyRemaining, 'monthlyRemaining', 0)),
      );
    });

    test('500 → PracticeGenerationFailedException', () async {
      final svc = serviceReturning(500, {'error': 'draw_failed'});
      expect(
        () => svc.drawProfile(requestId: 'req-7'),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('403 無訂閱 → PracticeApiException', () async {
      final svc = serviceReturning(403, {'error': 'No subscription found'});
      expect(
        () => svc.drawProfile(requestId: 'req-8'),
        throwsA(isA<PracticeApiException>()),
      );
    });
  });

  // functions_client 2.5.0 的 invoke 對非 2xx 一律 throw FunctionException
  // （status + details＝decode 後的 body），不會回 FunctionResponse。service 必須
  // 接住並餵進既有 status→typed exception 映射，否則 402/429 分支是死碼、
  // 一律落到 catch-all 顯示通用錯誤。
  group('FunctionException（functions_client 非 2xx throw）映射', () {
    PracticeChatApiService serviceThrowing(FunctionException e) {
      return PracticeChatApiService(
        invoker: (fn, {required body}) async => throw e,
      );
    }

    test(
        'drawProfile：402 practice_draw_upgrade_required → PracticeDrawUpgradeRequiredException',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 402,
        details: {
          'error': 'practice_draw_upgrade_required',
          'message': '升級後每天可以翻更多陪練女孩。',
          'draw': {
            'freeAllowance': 1,
            'freeUsed': 1,
            'freeRemaining': 0,
            'extraCostMessages': 0,
            'nextResetAt': '2026-07-05T04:00:00.000Z',
          },
        },
      ));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-1'),
        throwsA(isA<PracticeDrawUpgradeRequiredException>()
            .having((e) => e.freeAllowance, 'freeAllowance', 1)
            .having((e) => e.extraCostMessages, 'extraCostMessages', 0)
            .having((e) => e.nextResetAt, 'nextResetAt',
                '2026-07-05T04:00:00.000Z')),
      );
    });

    test(
        'drawProfile：409 practice_draw_confirm_required → PracticeDrawConfirmRequiredException',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 409,
        details: {
          'error': 'practice_draw_confirm_required',
          'message': '這一次會扣額度，請先確認。',
          'draw': {
            'freeAllowance': 1,
            'freeUsed': 1,
            'freeRemaining': 0,
            'extraCostMessages': 5,
            'nextResetAt': '2026-07-05T04:00:00.000Z',
          },
        },
      ));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-cp'),
        throwsA(isA<PracticeDrawConfirmRequiredException>()
            .having((e) => e.extraCostMessages, 'extraCostMessages', 5)),
      );
    });

    test(
        'drawProfile：429 practice_draw_used_up → PracticeDrawUsedUpException（不當成訊息額度不足）',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 429,
        details: {
          'error': 'practice_draw_used_up',
          'message': '今天的翻牌用完了，每天中午 12 點恢復。',
          'draw': {'nextResetAt': '2026-07-05T04:00:00.000Z'},
        },
      ));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-used-up'),
        throwsA(isA<PracticeDrawUsedUpException>()),
      );
    });

    test('drawProfile：429 quota body → PracticeQuotaExceededException',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 429,
        details: {
          'error': 'Daily limit exceeded',
          'message': '今日額度已用完',
          'used': 50,
          'limit': 50,
          'monthlyRemaining': 10,
          'dailyRemaining': 0,
        },
      ));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-2'),
        throwsA(isA<PracticeQuotaExceededException>()
            .having((e) => e.dailyRemaining, 'dailyRemaining', 0)
            .having((e) => e.message, 'message', '今日額度已用完')),
      );
    });

    test('drawProfile：details 非 Map（如純文字 body）→ 仍走 402 映射不炸', () async {
      final svc = serviceThrowing(const FunctionException(
        status: 402,
        details: 'Payment Required',
      ));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-3'),
        throwsA(isA<PracticeDrawUpgradeRequiredException>()),
      );
    });

    test('drawProfile：500 → PracticeGenerationFailedException（不 rotate 語意不變）',
        () async {
      final svc = serviceThrowing(const FunctionException(status: 500));
      await expectLater(
        svc.drawProfile(requestId: 'req-fx-4'),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('sendMessage：402 upgrade_required → PracticeUpgradeRequiredException',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 402,
        details: {'error': 'upgrade_required'},
      ));
      await expectLater(
        svc.sendMessage(sessionId: 's1', profile: profile, turns: turns),
        throwsA(isA<PracticeUpgradeRequiredException>()),
      );
    });

    test(
        'sendMessage：429 MODEL_RATE_LIMITED → PracticeApiException（絕不誤標 quota）',
        () async {
      final svc = serviceThrowing(const FunctionException(
        status: 429,
        details: {
          'code': 'MODEL_RATE_LIMITED',
          'message': '請求太頻繁，請稍後再試。',
        },
      ));
      await expectLater(
        svc.sendMessage(sessionId: 's1', profile: profile, turns: turns),
        throwsA(isA<PracticeApiException>()
            .having((e) => e.status, 'status', 429)
            .having((e) => e.message, 'message', '請求太頻繁，請稍後再試。')),
      );
    });
  });

  group('requestHint', () {
    Map<String, dynamic> okHintBody() => {
          'fallbackUsed': false,
          'generationSource': 'model',
          'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
          'replies': [
            {
              'type': 'warm_up',
              'label': '升溫回覆',
              'text': '那我先查朧月。你如果只推一道，會推熟成魚還是酒單？',
              'decision': {
                'phase': '建立互動',
                'targetVariable': '投入感',
                'move': '用具體二選一讓她投入偏好',
                'rationale': '問題容易接，又能取得她的品味素材',
                'inviteRoute': 'hold',
              },
            },
            {
              'type': 'steady',
              'label': '穩住回覆',
              'text': '好，我自己查。你剛剛提到酒單，看起來你蠻懂這類店。',
              'decision': {
                'phase': '建立互動',
                'targetVariable': '投入感',
                'move': '接住她的品味後自我揭露',
                'rationale': '先形成有來有往，再打開邀約窗口',
                'inviteRoute': 'soft_invite',
              },
            },
          ],
          'coaching': '先接住資訊，再問一個具體但低壓力的問題。',
          'costDeducted': 1,
          'hintUsedCount': 2,
          'monthlyRemaining': 28,
          'dailyRemaining': 13,
        };

    test('sends hint mode, beginner practiceMode, turns/profile/metadata',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = okHintBody();

      await svc.requestHint(
        sessionId: 'session-1',
        profile: const PracticeProfileDto(
          personaId: 'cool_rational',
          difficulty: 'challenge',
          profileId: 'practice_girl_007',
          nameId: 'mia',
          professionId: 'nurse',
          photoId: 'practice_girl_007',
        ),
        turns: turns,
        expectedAiCount: 7,
        roundIndex: 4,
        visiblePracticeThreadId: 'thread-abc',
      );

      expect(captured.functionName, 'practice-chat');
      expect(captured.body?['mode'], 'hint');
      expect(captured.body?['prefetch'], false);
      expect(captured.body?['acceptedQualitySchemaVersion'],
          kPracticeHintQualitySchemaVersion);
      expect(captured.body?['practiceMode'], 'beginner');
      expect(captured.body?['sessionId'], 'session-1');
      expect(captured.body?['expectedAiCount'], 7);
      expect(captured.body?['personaId'], 'cool_rational');
      expect(captured.body?['difficulty'], 'challenge');
      expect(captured.body?['profileId'], 'practice_girl_007');
      expect(captured.body?['nameId'], 'mia');
      expect(captured.body?['professionId'], 'nurse');
      expect(captured.body?['photoId'], 'practice_girl_007');
      expect(captured.body?['turns'], [
        {'role': 'user', 'text': '嗨'},
      ]);
      expect(captured.body?['roundIndex'], 4);
      expect(captured.body?['visiblePracticeThreadId'], 'thread-abc');
    });

    test('sends game practiceMode when requesting a game hint', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = okHintBody();

      await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
        practiceMode: PracticeLearningMode.game,
      );

      expect(captured.functionName, 'practice-chat');
      expect(captured.body?['mode'], 'hint');
      expect(captured.body?['practiceMode'], 'game');
    });

    test('sendMessage body includes memorySummary when provided', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        memorySummary: '更早聊過咖啡、論文與朋友聚餐',
      );

      expect(captured.body?['memorySummary'], '更早聊過咖啡、論文與朋友聚餐');
    });

    test('body 帶 client 產的 requestId（扣費 idempotency）', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = okHintBody();

      await svc.requestHint(
        sessionId: 'session-1',
        requestId: 'hint-req-1',
        profile: profile,
        turns: turns,
      );

      expect(captured.body?['requestId'], 'hint-req-1');
    });

    test('parses two replies, coaching, cost, hint count, and remaining counts',
        () async {
      final svc = serviceReturning(200, okHintBody());

      final result = await svc.requestHint(
        sessionId: 'session-1',
        requestId: 'hint-ledger-1',
        profile: profile,
        turns: turns,
      );

      expect(result.replies, hasLength(2));
      expect(result.replies[0].type, PracticeHintReplyType.warmUp);
      expect(result.replies[0].label, '升溫回覆');
      expect(result.replies[0].text, contains('朧月'));
      expect(result.replies[1].type, PracticeHintReplyType.steady);
      expect(result.replies[1].label, '穩住回覆');
      expect(result.replies[1].text, contains('酒單'));
      expect(result.replies[0].decision?.phase, '建立互動');
      expect(result.replies[0].decision?.targetVariable, '投入感');
      expect(result.replies[1].decision?.move, '接住她的品味後自我揭露');
      expect(result.replies[1].decision?.inviteRoute, 'soft_invite');
      expect(result.replies[0].hintRequestId, 'hint-ledger-1');
      expect(result.replies[1].hintRequestId, 'hint-ledger-1');
      expect(result.coaching, '先接住資訊，再問一個具體但低壓力的問題。');
      expect(result.costDeducted, 1);
      expect(result.hintUsedCount, 2);
      expect(result.monthlyRemaining, 28);
      expect(result.dailyRemaining, 13);
      expect(result.qualitySchemaVersion, kPracticeHintQualitySchemaVersion);
    });

    // ── 2026-08-06 W3：live 回應這條路徑漏掉了 W1 的新形狀 ──
    // W1 只改了 domain 的 fromJson（快照還原用）；requestHint 走的是
    // _parseHintResult，它硬要求恰兩句也沒讀 noPasteableReason，會把 server
    // 端出的合法形狀判成 malformed_hint——client 宣告了能力卻畫不出來。
    test('W3：live 回應接得住「本輪沒有可貼句」', () async {
      final body = okHintBody()
        ..['replies'] = <dynamic>[]
        ..['noPasteableReason'] = '她已經封鎖你，這輪沒有可送出的訊息。';
      final svc = serviceReturning(200, body);

      final result = await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
      );

      expect(result.replies, isEmpty);
      expect(result.noPasteableReason, '她已經封鎖你，這輪沒有可送出的訊息。');
    });

    // ── 練習室升溫 PR 8（App 端）：「只給一句方向」──
    test('提示請求帶 acceptsGuidanceOnlyHint: true（布林），原本的能力宣告照送', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = okHintBody();

      await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
      );

      expect(captured.body?['mode'], 'hint');
      expect(captured.body?['prefetch'], false);
      expect(captured.body?['acceptsGuidanceOnlyHint'], same(true));
      expect(captured.body?['acceptsNoPasteableHint'], same(true));
    });

    Map<String, dynamic> guidanceBody() => okHintBody()
      ..['replies'] = <dynamic>[]
      ..['noPasteableReason'] = '她現在有點不舒服，先不約。接著她剛才的話聊就好。'
      ..['noPasteableKind'] = 'guidance'
      ..['costDeducted'] = 0;

    test('live 回應：空 replies＋說明＋guidance → 只有方向', () async {
      final svc = serviceReturning(200, guidanceBody());

      final result = await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
      );

      expect(result.isGuidanceOnly, isTrue);
      expect(result.noPasteableKind, kPracticeHintGuidanceOnly);
      expect(result.replies, isEmpty);
      expect(result.noPasteableReason, '她現在有點不舒服，先不約。接著她剛才的話聊就好。');
      expect(result.coaching, '先接住資訊，再問一個具體但低壓力的問題。');
      expect(result.costDeducted, 0);
      expect(result.hintUsedCount, 2);
    });

    test('live 回應：沒有 noPasteableKind 或值認不得 → 照今天的空提示', () async {
      for (final kind in <dynamic>[null, 'stop', 'Guidance', true, 1]) {
        final body = guidanceBody();
        if (kind == null) {
          body.remove('noPasteableKind');
        } else {
          body['noPasteableKind'] = kind;
        }
        final result = await serviceReturning(200, body).requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        );
        expect(result.isGuidanceOnly, isFalse, reason: '$kind');
        expect(result.noPasteableKind, isNull, reason: '$kind');
        expect(result.replies, isEmpty, reason: '$kind');
        expect(result.noPasteableReason, isNotNull, reason: '$kind');
      }
    });

    test('live 回應：還有可貼句卻帶 guidance → 照一般提示（一張或兩張都一樣）', () async {
      final two = okHintBody()..['noPasteableKind'] = 'guidance';
      final one = okHintBody()..['noPasteableKind'] = 'guidance';
      one['replies'] = [(one['replies']! as List<dynamic>).first];
      for (final (body, count) in [(two, 2), (one, 1)]) {
        final result = await serviceReturning(200, body).requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        );
        expect(result.replies, hasLength(count));
        expect(result.isGuidanceOnly, isFalse);
        expect(result.noPasteableKind, isNull);
        expect(result.noPasteableReason, isNull);
      }
    });

    test('live 回應：有可貼句又有說明，帶不帶 guidance 都跟今天一樣判失敗', () async {
      for (final withKind in [true, false]) {
        final body = okHintBody()..['noPasteableReason'] = '她想先聊聊。接著她剛才的話聊就好。';
        if (withKind) body['noPasteableKind'] = 'guidance';
        await expectLater(
          () => serviceReturning(200, body).requestHint(
            sessionId: 'session-1',
            profile: profile,
            turns: turns,
          ),
          throwsA(isA<PracticeGenerationFailedException>()),
          reason: 'withKind=$withKind',
        );
      }
    });

    test('live 回應：guidance 卻沒有說明，跟今天一樣判失敗', () async {
      final body = guidanceBody()..remove('noPasteableReason');
      await expectLater(
        () => serviceReturning(200, body).requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('W3：live 回應接得住 salvage 去重後只剩一句', () async {
      final body = okHintBody();
      body['replies'] = [(body['replies']! as List<dynamic>).first];
      final svc = serviceReturning(200, body);

      final result = await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
      );

      expect(result.replies, hasLength(1));
      expect(result.noPasteableReason, isNull);
    });

    test('W3：空 replies 又沒有 noPasteableReason＝靜默空畫面，照樣判失敗', () async {
      final body = okHintBody()..['replies'] = <dynamic>[];
      final svc = serviceReturning(200, body);

      await expectLater(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });

    test('parses and preserves distinct complete per-reply decisions',
        () async {
      final body = okHintBody();
      final replies = (body['replies']! as List<dynamic>)
          .map((raw) => Map<String, dynamic>.from(raw as Map))
          .toList();
      replies.first['decision'] = {
        'phase': '測試節奏',
        'targetVariable': '情緒張力',
        'move': '先用玩笑升溫',
        'rationale': '她正在測節奏',
        'inviteRoute': 'hold',
      };
      body['replies'] = replies;
      final svc = serviceReturning(200, body);

      final result = await svc.requestHint(
        sessionId: 'session-1',
        profile: profile,
        turns: turns,
      );

      expect(result.replies.first.decision?.move, '先用玩笑升溫');
      expect(result.replies.first.decision?.phase, '測試節奏');
      expect(result.replies.last.decision?.phase, '建立互動');
      final restored = PracticeHintResult.fromJson(result.toJson());
      expect(restored?.replies.first.decision?.targetVariable, '情緒張力');
      expect(restored?.replies.last.decision?.inviteRoute, 'soft_invite');
      expect(restored?.qualitySchemaVersion, kPracticeHintQualitySchemaVersion);
    });

    test('legacy paid model Hint without a quality version is rejected',
        () async {
      final body = okHintBody()
        ..remove('generationSource')
        ..remove('fallbackUsed')
        ..remove('qualitySchemaVersion');
      for (final reply in body['replies']! as List<dynamic>) {
        (reply as Map<String, dynamic>).remove('decision');
      }
      final svc = serviceReturning(200, body);

      await expectLater(
        svc.requestHint(
          sessionId: 'session-1',
          requestId: 'legacy-paid-hint',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeGenerationFailedException>().having(
            (e) => e.message,
            'message',
            'practice_hint_fallback_rejected',
          ),
        ),
      );
    });

    test(
        'current-version paid Hint still requires explicit model provenance and decisions',
        () async {
      final body = okHintBody()
        ..remove('generationSource')
        ..remove('fallbackUsed')
        ..['costDeducted'] = 1;
      for (final reply in body['replies']! as List<dynamic>) {
        (reply as Map<String, dynamic>).remove('decision');
      }
      final svc = serviceReturning(200, body);

      await expectLater(
        svc.requestHint(
          sessionId: 'session-1',
          requestId: 'forged-current-paid-hint',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeGenerationFailedException>().having(
            (e) => e.message,
            'message',
            'practice_hint_fallback_rejected',
          ),
        ),
      );
    });

    test('new model Hint requires the current quality schema version',
        () async {
      for (final version in <String?>[null, 'string-heuristics-v0']) {
        final body = okHintBody();
        if (version == null) {
          body.remove('qualitySchemaVersion');
        } else {
          body['qualitySchemaVersion'] = version;
        }
        final svc = serviceReturning(200, body);

        await expectLater(
          svc.requestHint(
            sessionId: 'session-1',
            profile: profile,
            turns: turns,
          ),
          throwsA(
            isA<PracticeGenerationFailedException>().having(
              (e) => e.message,
              'message',
              'practice_hint_quality_schema_mismatch',
            ),
          ),
        );
      }
    });

    test('new model Hint requires a complete strategy decision per reply',
        () async {
      final body = okHintBody();
      final replies = body['replies']! as List<dynamic>;
      (replies.first as Map<String, dynamic>)['decision'] = {
        'phase': '建立互動',
        'move': '少了其他欄位',
      };
      final svc = serviceReturning(200, body);

      await expectLater(
        svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeGenerationFailedException>().having(
            (e) => e.message,
            'message',
            'malformed_hint_decision',
          ),
        ),
      );
    });

    test('rejects a canned/fallback Hint 200 instead of rendering replies',
        () async {
      for (final marker in <Map<String, dynamic>>[
        {'generationSource': null, 'fallbackUsed': null},
        {'fallbackUsed': true},
        {'generationSource': 'fallback'},
        {'generationSource': 'canned'},
      ]) {
        final body = okHintBody()..addAll(marker);
        final svc = serviceReturning(200, body);

        await expectLater(
          svc.requestHint(
            sessionId: 'session-1',
            profile: profile,
            turns: turns,
          ),
          throwsA(
            isA<PracticeGenerationFailedException>().having(
              (e) => e.message,
              'message',
              'practice_hint_fallback_rejected',
            ),
          ),
        );
      }
    });

    test('429 maps to PracticeQuotaExceededException', () async {
      final svc = serviceReturning(429, {
        'message': '本月額度已用完',
        'monthlyRemaining': 0,
        'dailyRemaining': 0,
      });

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeQuotaExceededException>()),
      );
    });

    test('409 practice_mode_locked maps to PracticeModeLockedException',
        () async {
      final svc = serviceReturning(409, {'error': 'practice_mode_locked'});

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeModeLockedException>()),
      );
    });

    test('409 practice_hint_stale stays a retryable Hint conflict', () async {
      final svc = serviceReturning(409, {'error': 'practice_hint_stale'});

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeApiException>()
              .having((e) => e.status, 'status', 409)
              .having((e) => e.message, 'message', 'practice_hint_stale'),
        ),
      );
    });

    test('403 practice_hint_limit maps to PracticeHintLimitException',
        () async {
      final svc = serviceReturning(403, {'error': 'practice_hint_limit'});

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeHintLimitException>()),
      );
    });

    test('500 keeps hint readiness error code for controller copy', () async {
      final svc = serviceReturning(500, {'error': 'practice_hint_not_ready'});

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeGenerationFailedException>()
              .having((e) => e.message, 'message', 'practice_hint_not_ready'),
        ),
      );
    });

    test('malformed response maps to PracticeGenerationFailedException',
        () async {
      final svc = serviceReturning(200, {
        'generationSource': 'model',
        'fallbackUsed': false,
        'replies': [
          {'type': 'warmUp', 'label': '升溫回覆', 'text': '只有一則'},
        ],
        'coaching': '少一則回覆',
      });

      expect(
        () => svc.requestHint(
          sessionId: 'session-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });
  });

  group('prefetchHint', () {
    test('sends the shared hint payload with prefetch true and requestId',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = {'prefetched': true};

      final Future<void> future = svc.prefetchHint(
        sessionId: 'session-1',
        requestId: '  hint-prefetch-1  ',
        profile: const PracticeProfileDto(
          personaId: 'cool_rational',
          difficulty: 'challenge',
          profileId: 'practice_girl_007',
          nameId: 'mia',
          professionId: 'nurse',
          photoId: 'practice_girl_007',
        ),
        turns: turns,
        expectedAiCount: 3,
        roundIndex: 4,
        visiblePracticeThreadId: 'thread-abc',
        memorySummary: '  durable memory  ',
        continuationPartnerState: const PracticePartnerState(
          mood: 'curious',
          innerThought: 'keep listening',
        ),
        practiceMode: PracticeLearningMode.game,
      );
      await future;

      expect(captured.functionName, 'practice-chat');
      expect(captured.body, {
        'mode': 'hint',
        'sessionId': 'session-1',
        'acceptedQualitySchemaVersion': kPracticeHintQualitySchemaVersion,
        // 能力宣告：這個 build 認得「本輪沒有可貼句」的形狀（2026-08-06 W1）。
        // server 缺席一律 fail-closed，所以舊 build 不會收到自己畫不出來的 payload。
        'acceptsNoPasteableHint': true,
        // 練習室升溫 PR 8：預取提示也宣告分得出「只給一句方向」（布林 true）。
        'acceptsGuidanceOnlyHint': true,
        'requestId': 'hint-prefetch-1',
        'expectedAiCount': 3,
        'prefetch': true,
        'practiceMode': 'game',
        'personaId': 'cool_rational',
        'difficulty': 'challenge',
        'profileId': 'practice_girl_007',
        'nameId': 'mia',
        'professionId': 'nurse',
        'photoId': 'practice_girl_007',
        'turns': turns.map((turn) => turn.toJson()).toList(),
        'memorySummary': 'durable memory',
        'roundIndex': 4,
        'visiblePracticeThreadId': 'thread-abc',
        'continuationPartnerState': {
          'mood': 'curious',
          'innerThought': 'keep listening',
        },
      });
    });

    test('accepts only the exact opaque prefetched acknowledgement', () async {
      final svc = serviceReturning(200, {'prefetched': true});

      await expectLater(
        svc.prefetchHint(
          sessionId: 'session-1',
          requestId: 'hint-prefetch-1',
          profile: profile,
          turns: turns,
        ),
        completes,
      );
    });

    test('rejects a 200 response that exposes hint content', () async {
      final svc = serviceReturning(200, {
        'prefetched': true,
        'coaching': 'must remain server-side',
      });

      await expectLater(
        svc.prefetchHint(
          sessionId: 'session-1',
          requestId: 'hint-prefetch-1',
          profile: profile,
          turns: turns,
        ),
        throwsA(
          isA<PracticeGenerationFailedException>().having(
            (e) => e.message,
            'message',
            'malformed_hint_prefetch_ack',
          ),
        ),
      );
    });

    test('rejects missing, false, or non-opaque acknowledgements', () async {
      for (final body in <Map<String, dynamic>>[
        {},
        {'prefetched': false},
        {'prefetched': true, 'result': null},
      ]) {
        final svc = serviceReturning(200, body);
        await expectLater(
          svc.prefetchHint(
            sessionId: 'session-1',
            requestId: 'hint-prefetch-1',
            profile: profile,
            turns: turns,
          ),
          throwsA(isA<PracticeGenerationFailedException>()),
        );
      }
    });

    test('requires a non-empty requestId before invoking', () async {
      var invoked = false;
      final svc = PracticeChatApiService(
        invoker: (fn, {required body}) async {
          invoked = true;
          return const PracticeInvokeResponse(
            status: 200,
            data: {'prefetched': true},
          );
        },
      );

      await expectLater(
        svc.prefetchHint(
          sessionId: 'session-1',
          requestId: '   ',
          profile: profile,
          turns: turns,
        ),
        throwsArgumentError,
      );
      expect(invoked, false);
    });

    test('keeps hint status mapping for prefetch failures', () async {
      final quota = serviceReturning(429, {'message': 'quota exhausted'});
      final hintCap = serviceReturning(
        403,
        {'error': 'practice_hint_limit'},
      );
      final failed = serviceReturning(
        500,
        {'error': 'practice_hint_prefetch_failed'},
      );

      Future<void> invoke(PracticeChatApiService svc) => svc.prefetchHint(
            sessionId: 'session-1',
            requestId: 'hint-prefetch-1',
            profile: profile,
            turns: turns,
          );

      await expectLater(
        invoke(quota),
        throwsA(isA<PracticeQuotaExceededException>()),
      );
      await expectLater(
        invoke(hintCap),
        throwsA(isA<PracticeHintLimitException>()),
      );
      await expectLater(
        invoke(failed),
        throwsA(
          isA<PracticeGenerationFailedException>().having(
            (e) => e.message,
            'message',
            'practice_hint_prefetch_failed',
          ),
        ),
      );
    });
  });

  group('continuation metadata (roundIndex / visiblePracticeThreadId)', () {
    test('sendMessage body includes continuationPartnerState when provided',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        continuationPartnerState: const PracticePartnerState(
          mood: 'guarded',
          innerThought: '他剛剛有點急，我想先看他穩不穩。',
        ),
      );

      expect(captured.body?['continuationPartnerState'], {
        'mood': 'guarded',
        'innerThought': '他剛剛有點急，我想先看他穩不穩。',
      });
    });

    test('sendMessage body includes roundIndex and visiblePracticeThreadId',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        roundIndex: 2,
        visiblePracticeThreadId: 'thread-abc',
      );

      expect(captured.body?['roundIndex'], 2);
      expect(captured.body?['visiblePracticeThreadId'], 'thread-abc');
    });

    test('requestDebrief body includes roundIndex and visiblePracticeThreadId',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        roundIndex: 3,
        visiblePracticeThreadId: 'thread-xyz',
      );

      expect(captured.body?['roundIndex'], 3);
      expect(captured.body?['visiblePracticeThreadId'], 'thread-xyz');
    });

    test('requestDebrief body includes appliedHintTurns for assisted modes',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: const [
          PracticeTurnDto(role: 'user', text: '嗨'),
          PracticeTurnDto(role: 'ai', text: '哈囉 正在看點東西'),
          PracticeTurnDto(
            role: 'user',
            text: '我對妳剛說的那個點有點好奇，哪個部分最吸引妳？',
          ),
          PracticeTurnDto(role: 'ai', text: '在看 YouTube 啦'),
        ],
        practiceMode: PracticeLearningMode.game,
        appliedHintTurns: const [
          PracticeAppliedHintTurnDto(
            turnIndex: 2,
            type: PracticeHintReplyType.steady,
            originalHintText: '我對妳剛說的那個點有點好奇，哪個部分最吸引妳？',
            sentText: '我對妳剛說的那個點有點好奇，哪個部分最吸引妳？',
            exact: true,
            hintRequestId: 'hint-ledger-1',
            decision: PracticeHintDecision(
              phase: '建立互動',
              targetVariable: '投入感',
              move: '接她的興趣再自我揭露',
              rationale: '避免查戶口，建立交換感',
              inviteRoute: 'hold',
            ),
          ),
        ],
      );

      final applied = captured.body?['appliedHintTurns'];
      expect(applied, isA<List>());
      expect((applied as List).length, 1);
      expect(applied.first['turnIndex'], 2);
      expect(applied.first['type'], 'steady');
      expect(applied.first['exact'], true);
      expect(applied.first['hintRequestId'], 'hint-ledger-1');
      expect(applied.first, isNot(contains('decision')));
    });

    test('hint and debrief body include memorySummary when provided', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.hintBody = {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
        'replies': [
          {
            'type': 'warm_up',
            'label': '升溫回覆',
            'text': '先接住她的狀態。',
            'decision': {
              'phase': '建立互動',
              'targetVariable': '投入感',
              'move': '承接她的狀態',
              'rationale': '從她最新一句的情緒繼續，不另開空泛話題',
              'inviteRoute': 'hold',
            },
          },
          {
            'type': 'steady',
            'label': '穩住回覆',
            'text': '延續前面咖啡話題。',
            'decision': {
              'phase': '建立熟悉',
              'targetVariable': '共同感',
              'move': '用咖啡 callback 延續共同脈絡',
              'rationale': '舊脈絡比抽象提問更像真實對話',
              'inviteRoute': 'soft_invite',
            },
          },
        ],
        'coaching': '用舊脈絡做自然承接',
        'costDeducted': 1,
        'hintUsedCount': 1,
      };

      await svc.requestHint(
        sessionId: 's',
        profile: profile,
        turns: const [
          PracticeTurnDto(role: 'user', text: 'hi'),
          PracticeTurnDto(role: 'ai', text: 'hello'),
        ],
        memorySummary: '更早她說喜歡巷口咖啡',
      );
      expect(captured.body?['memorySummary'], '更早她說喜歡巷口咖啡');

      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: const [
          PracticeTurnDto(role: 'user', text: 'hi'),
          PracticeTurnDto(role: 'ai', text: 'hello'),
        ],
        memorySummary: '更早她說喜歡巷口咖啡',
      );
      expect(captured.body?['memorySummary'], '更早她說喜歡巷口咖啡');
    });

    test('roundIndex 缺值 → 預設 1；visiblePracticeThreadId 為 null 時不放進 body',
        () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);

      expect(captured.body?['roundIndex'], 1);
      expect(captured.body?.containsKey('visiblePracticeThreadId'), false);
    });
  });

  group('SR 限定翻牌券', () {
    Map<String, dynamic> srOkBody() => {
          'profile': {
            'profileId': 'practice_girl_016',
            'nameId': 'mia',
            'professionId': 'nurse',
            'photoId': 'practice_girl_016',
            'personaId': 'cool_rational',
          },
          'draw': {
            'costMessages': 0,
            'srTicket': true,
            'freeAllowance': 3,
            'freeUsed': 0,
            'freeRemaining': 0,
            'extraCostMessages': 0,
            'nextResetAt': '2026-06-27T04:00:00.000Z',
          },
          'usage': {
            'monthlyUsed': 12,
            'monthlyLimit': 500,
            'dailyUsed': 3,
            'dailyLimit': 30,
          },
        };

    test('drawProfile(srTicket: true) → body 帶 srTicket', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = srOkBody();

      await svc.drawProfile(requestId: 'req-sr-1', srTicket: true);

      expect(captured.body?['mode'], 'draw_profile');
      expect(captured.body?['srTicket'], true);
    });

    test('預設（非券抽）body 不帶 srTicket', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.drawBody = srOkBody();

      await svc.drawProfile(requestId: 'req-sr-2');

      expect(captured.body?.containsKey('srTicket'), false);
    });

    test('409 sr_ticket_not_available → PracticeSrTicketUnavailableException',
        () async {
      final svc = serviceReturning(409, {'error': 'sr_ticket_not_available'});
      expect(
        () => svc.drawProfile(requestId: 'req-sr-3', srTicket: true),
        throwsA(isA<PracticeSrTicketUnavailableException>()),
      );
    });

    test('ensureSubscriptionSrTicket → body 帶 mode、200 解析三欄', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      captured.ensureSrTicketBody = {
        'eligible': true,
        'granted': true,
        'consumed': false,
      };

      final r = await svc.ensureSubscriptionSrTicket();

      expect(captured.body?['mode'], 'ensure_subscription_sr_ticket');
      expect(r.eligible, true);
      expect(r.granted, true);
      expect(r.consumed, false);
    });

    test('ensureSubscriptionSrTicket：free 帳號 → eligible false', () async {
      final svc = serviceReturning(200, {
        'eligible': false,
        'granted': false,
        'consumed': false,
      });
      final r = await svc.ensureSubscriptionSrTicket();
      expect(r.eligible, false);
      expect(r.granted, false);
    });

    test('ensureSubscriptionSrTicket：非 200 → 丟例外（呼叫端 best-effort）',
        () async {
      final svc = serviceReturning(500, {'error': 'sr_ticket_ensure_failed'});
      expect(
        () => svc.ensureSubscriptionSrTicket(),
        throwsA(isA<PracticeGenerationFailedException>()),
      );
    });
  });

  // 生活圈私訊引用（規格 9.2，PR-9c）：chat／hint／預先產生的 hint 帶 ref 與
  // fresh，debrief 只帶 ref；格式不對的 ref 不送（server 也不收）。
  group('quoted moment fields (PR-9c)', () {
    const ref = 'g:practice_girl_007:2026-12-07:1';
    const okDebrief = PracticeInvokeResponse(
      status: 200,
      data: {
        'generationSource': 'model',
        'fallbackUsed': false,
        'qualitySchemaVersion': kPracticeDebriefQualitySchemaVersion,
        'card': {
          'summary': 'solid',
          'strengths': ['hook'],
          'watchouts': ['too fast'],
          'suggestedLine': 'next line',
          'vibe': 'neutral',
        },
        'costDeducted': 0,
      },
    );

    test('chat sends ref and fresh only when asked', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        quotedMomentRef: ref,
        quotedMomentFresh: true,
      );
      expect(captured.body?['quotedMomentRef'], ref);
      expect(captured.body?['quotedMomentFresh'], true);

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        quotedMomentRef: ref,
      );
      expect(captured.body?['quotedMomentRef'], ref);
      expect(captured.body?.containsKey('quotedMomentFresh'), false);

      await svc.sendMessage(sessionId: 's', profile: profile, turns: turns);
      expect(captured.body?.containsKey('quotedMomentRef'), false);
      expect(captured.body?.containsKey('quotedMomentFresh'), false);
    });

    test('fresh without a usable ref sends neither field', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);
      for (final bad in <String?>[null, '', '   ', 'g' * 81]) {
        await svc.sendMessage(
          sessionId: 's',
          profile: profile,
          turns: turns,
          quotedMomentRef: bad,
          quotedMomentFresh: true,
        );
        expect(captured.body?.containsKey('quotedMomentRef'), false,
            reason: '$bad');
        expect(captured.body?.containsKey('quotedMomentFresh'), false,
            reason: '$bad');
      }

      await svc.sendMessage(
        sessionId: 's',
        profile: profile,
        turns: turns,
        quotedMomentRef: '  ${'g' * 80}  ',
      );
      expect(captured.body?['quotedMomentRef'], 'g' * 80);
    });

    test('formal and prefetched hints carry the same fields', () async {
      final captured = _CapturedInvoke();
      final svc = PracticeChatApiService(invoker: captured.call);

      captured.hintBody = {'prefetched': true};
      await svc.prefetchHint(
        sessionId: 's',
        requestId: 'hint-1',
        profile: profile,
        turns: turns,
        quotedMomentRef: ref,
        quotedMomentFresh: true,
      );
      expect(captured.body?['prefetch'], true);
      expect(captured.body?['quotedMomentRef'], ref);
      expect(captured.body?['quotedMomentFresh'], true);

      captured.hintBody = null;
      await expectLater(
        svc.requestHint(
          sessionId: 's',
          profile: profile,
          turns: turns,
          requestId: 'hint-2',
          quotedMomentRef: ref,
        ),
        throwsA(anything),
      );
      expect(captured.body?['prefetch'], false);
      expect(captured.body?['quotedMomentRef'], ref);
      expect(captured.body?.containsKey('quotedMomentFresh'), false);
    });

    test('debrief carries the ref but never fresh', () async {
      Map<String, dynamic>? sent;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-1',
        invoker: (fn, {required body}) async {
          sent = body;
          return okDebrief;
        },
      );

      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
        quotedMomentRef: ref,
      );

      expect(sent?['quotedMomentRef'], ref);
      expect(sent?.containsKey('quotedMomentFresh'), false);
    });

    test('debrief retry after the quote is forgotten keeps the requestId',
        () async {
      // 引用只記在記憶體，重開 App 就不帶；同一場 lost-response retry 必須沿用
      // 同一個 requestId，不然會多扣一次拆解。
      final requestIds = <String>[];
      final refs = <Object?>[];
      var generatedCount = 0;
      var invokeCount = 0;
      final svc = PracticeChatApiService(
        requestIdFactory: () => 'debrief-req-${++generatedCount}',
        invoker: (fn, {required body}) async {
          requestIds.add(body['requestId'] as String);
          refs.add(body['quotedMomentRef']);
          invokeCount++;
          if (invokeCount == 1) throw StateError('connection reset');
          return okDebrief;
        },
      );

      await expectLater(
        svc.requestDebrief(
          sessionId: 's',
          profile: profile,
          turns: turns,
          quotedMomentRef: ref,
        ),
        throwsStateError,
      );
      await svc.requestDebrief(
        sessionId: 's',
        profile: profile,
        turns: turns,
      );

      expect(requestIds, ['debrief-req-1', 'debrief-req-1']);
      expect(refs, [ref, null]);
      expect(generatedCount, 1);
    });
  });
}
