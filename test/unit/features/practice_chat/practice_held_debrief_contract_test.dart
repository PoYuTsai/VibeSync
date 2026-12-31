import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';

// 練習室升溫 PR 8 收尾（拆解卡）：App 送的欄位名要跟伺服器原始碼對得上；伺服器在她不談邀約時
// 送出去的拆解卡（幾個文字欄位少了幾句），App 真正的解析程式每一張都要收得下。
// 只讀檔，不連網、不跑伺服器（比照 practice_hint_guidance_contract_test.dart）。
const _serverDir = 'supabase/functions/practice-chat';

String _server(String name) => File('$_serverDir/$name').readAsStringSync();

/// 請求欄位名：App 這一邊寫死在 `requestDebrief`，這裡是測試自己的一份，兩邊各自跟伺服器比。
const _requestField = 'acceptsHeldDebrief';

/// 伺服器算出來的樣本：`invite_hold_serving_test.ts` 守著這個檔就是現在的伺服器算的。
const _fixture = 'test/fixtures/practice_held_debrief_cards.json';

const _profile = PracticeProfileDto(
  personaId: 'cool_rational',
  difficulty: 'challenge',
  profileId: 'practice_girl_007',
  nameId: 'mia',
  professionId: 'nurse',
  photoId: 'practice_girl_007',
);
const _turns = [
  PracticeTurnDto(role: 'user', text: '嗨'),
  PracticeTurnDto(role: 'ai', text: '嗨嗨'),
];

Future<PracticeDebrief> _parse(
  Map<String, dynamic> response,
  PracticeLearningMode mode,
) {
  var id = 0;
  final svc = PracticeChatApiService(
    requestIdFactory: () => 'held-debrief-${++id}',
    invoker: (fn, {required body}) async =>
        PracticeInvokeResponse(status: 200, data: response),
  );
  return svc.requestDebrief(
    sessionId: 'held-debrief-session',
    profile: _profile,
    turns: _turns,
    practiceMode: mode,
  );
}

void main() {
  test('拆解卡請求送伺服器 validate.ts 讀的那個欄位，值是布林 true；提示請求不送', () async {
    final bodies = <Map<String, dynamic>>[];
    final svc = PracticeChatApiService(
      requestIdFactory: () => 'held-debrief-1',
      invoker: (fn, {required body}) async {
        bodies.add(body);
        return const PracticeInvokeResponse(status: 200, data: {});
      },
    );
    for (final mode in PracticeLearningMode.values) {
      try {
        await svc.requestDebrief(
          sessionId: 'held-debrief-session',
          profile: _profile,
          turns: _turns,
          practiceMode: mode,
        );
      } on Exception {
        // 預期：假回應不是合法的拆解卡。這裡只看送出去的請求。
      }
    }
    try {
      await svc.requestHint(
        sessionId: 'held-debrief-session',
        profile: _profile,
        turns: _turns,
      );
    } on Exception {
      // 同上。
    }
    final debriefs = bodies.where((body) => body['mode'] == 'debrief').toList();
    expect(debriefs, hasLength(PracticeLearningMode.values.length));
    for (final body in debriefs) {
      expect(body[_requestField], same(true));
      // 原本的欄位照送。
      expect(body['requestId'], isA<String>());
      expect(body['acceptedQualitySchemaVersion'],
          kPracticeDebriefQualitySchemaVersion);
    }
    final hint = bodies.singleWhere((body) => body['mode'] == 'hint');
    expect(hint.containsKey(_requestField), isFalse);

    final validate = _server('validate.ts');
    // 伺服器只認拆解卡請求的布林 true，缺少或型別不對不回 400（寬鬆）。
    expect(validate, contains('raw.$_requestField === true'));
    expect(validate, contains('$_requestField?: true;'));
    expect(
      _server('handler.ts'),
      contains('request.$_requestField !== true'),
    );
  });

  test('多了這個欄位不會換掉拆解卡的請求編號（升級前後同一場的重試沿用同一個 id）', () async {
    // 請求編號的指紋只吃場次事實；這個欄位放在指紋之外。這裡用「同一場連送兩次、第一次沒
    // 拿到合法回應」確認第二次沿用同一個 id（指紋若含會變動的欄位，這裡會換 id）。
    final ids = <Object?>[];
    var generated = 0;
    final svc = PracticeChatApiService(
      requestIdFactory: () => 'held-debrief-${++generated}',
      invoker: (fn, {required body}) async {
        ids.add(body['requestId']);
        return const PracticeInvokeResponse(status: 200, data: {});
      },
    );
    for (var i = 0; i < 2; i++) {
      try {
        await svc.requestDebrief(
          sessionId: 'held-debrief-session',
          profile: _profile,
          turns: _turns,
        );
      } on Exception {
        // 預期。
      }
    }
    expect(ids, ['held-debrief-1', 'held-debrief-1']);
    // 原始碼層面再釘一次：欄位寫在 intentBody（指紋之外），不在 durableIntentBody。
    final source = File(
      'lib/features/practice_chat/data/services/practice_chat_api_service.dart',
    ).readAsStringSync();
    final durable =
        source.indexOf('final durableIntentBody = <String, dynamic>{');
    final intent = source.indexOf('final intentBody = <String, dynamic>{');
    final field = source.indexOf("'$_requestField': true");
    expect(durable, greaterThan(0));
    expect(intent, greaterThan(durable));
    expect(field, greaterThan(intent));
    expect(source.indexOf("'$_requestField'"), field, reason: '只出現一次');
  });

  test('伺服器在她不談邀約時送出去的拆解卡樣本：App 的解析程式每一張都收下，沒有 malformed_debrief', () async {
    final cases = (jsonDecode(File(_fixture).readAsStringSync()) as List)
        .cast<Map<String, dynamic>>();
    expect(cases, hasLength(84));
    var changed = 0;
    var gameCards = 0;
    for (final c in cases) {
      final name = c['name'] as String;
      final original = (c['original'] as Map).cast<String, dynamic>();
      final served = (c['served'] as Map).cast<String, dynamic>();
      if (jsonEncode(original) != jsonEncode(served)) changed++;
      for (final mode in PracticeLearningMode.values) {
        // 原卡 App 收得下（樣本本身是合法的卡）；送出去的那一份也要收得下。
        final before = await _parse(original, mode);
        final PracticeDebrief after;
        try {
          after = await _parse(served, mode);
        } on PracticeGenerationFailedException catch (e) {
          fail('$name／$mode：App 拒收（${e.message}）');
        }
        // Game 拆盤：原卡有，送出去的那一份也要有（五格都不是空的才算有）。
        expect(
          after.gameBreakdown == null,
          before.gameBreakdown == null,
          reason: '$name／$mode',
        );
        if (mode == PracticeLearningMode.game && c['game'] == true) {
          expect(after.gameBreakdown, isNotNull, reason: name);
          expect(after.gameBreakdown!.isComplete, isTrue, reason: name);
          expect(
            after.gameBreakdown!.phaseReached,
            before.gameBreakdown!.phaseReached,
            reason: name,
          );
          gameCards++;
        }
        // 筆數不變；沒被點名的欄位一個字不動。
        expect(after.watchouts, hasLength(before.watchouts.length),
            reason: name);
        expect(after.strengths, before.strengths, reason: name);
        expect(after.dateChance, before.dateChance, reason: name);
        expect(after.dateChanceReason, before.dateChanceReason, reason: name);
        expect(after.vibe, before.vibe, reason: name);
        // 被改的欄位都還有字（Dart 的 trim() 清完不是空的）。
        final pairs = <(String, String)>[
          (after.summary, before.summary),
          (after.suggestedLine, before.suggestedLine),
          (after.nextInviteMove ?? '', before.nextInviteMove ?? ''),
          for (var i = 0; i < before.watchouts.length; i++)
            (after.watchouts[i], before.watchouts[i]),
        ];
        for (final (now, was) in pairs) {
          if (now == was) continue;
          expect(now.trim(), isNotEmpty, reason: name);
          expect(now.length, lessThan(was.length), reason: name);
        }
      }
    }
    // 樣本不是空比：有一批真的少了幾句，Game 的卡也真的走過 Game 的解析。
    expect(changed, greaterThanOrEqualTo(56));
    expect(gameCards, 42);
  });
}
