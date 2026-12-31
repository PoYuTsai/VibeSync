import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';

// 練習室升溫 PR 8（App 端）：App 送的欄位名、認的值，要跟伺服器原始碼對得上。
// 伺服器改了字而 App 沒跟上時，這裡先紅（比照 practice_temperature_copy_test.dart 讀
// 伺服器檔的做法）。只讀檔，不連網、不跑伺服器。
const _serverDir = 'supabase/functions/practice-chat';

String _server(String name) => File('$_serverDir/$name').readAsStringSync();

/// 請求欄位名：App 這一邊寫死在 `_hintBody`，這裡是測試自己的一份，兩邊各自跟伺服器比。
const _requestField = 'acceptsGuidanceOnlyHint';

void main() {
  late Map<String, dynamic> hintBody;
  late Map<String, dynamic> prefetchBody;

  setUpAll(() async {
    const profile = PracticeProfileDto(
      personaId: 'cool_rational',
      difficulty: 'challenge',
      profileId: 'practice_girl_007',
      nameId: 'mia',
      professionId: 'nurse',
      photoId: 'practice_girl_007',
    );
    const turns = [
      PracticeTurnDto(role: 'user', text: '嗨'),
      PracticeTurnDto(role: 'ai', text: '嗨嗨'),
    ];
    final bodies = <Map<String, dynamic>>[];
    final svc = PracticeChatApiService(
      invoker: (fn, {required body}) async {
        bodies.add(body);
        return const PracticeInvokeResponse(
          status: 200,
          data: {'prefetched': true},
        );
      },
    );
    await svc.prefetchHint(
      sessionId: 'contract-session',
      requestId: 'contract-prefetch',
      profile: profile,
      turns: turns,
    );
    // 正式提示的回應在這裡不重要（會被判成格式不對），只看送出去的請求。
    try {
      await svc.requestHint(
        sessionId: 'contract-session',
        requestId: 'contract-hint',
        profile: profile,
        turns: turns,
      );
    } on Exception {
      // 預期：假回應不是合法的提示。
    }
    prefetchBody = bodies.firstWhere((body) => body['prefetch'] == true);
    hintBody = bodies.firstWhere((body) => body['prefetch'] == false);
  });

  test('提示與預取提示都送伺服器 validate.ts 讀的那個欄位，值是布林 true', () {
    final validate = _server('validate.ts');
    // 伺服器只認布林 true，而且缺少或型別不對不回 400（寬鬆）。
    expect(validate, contains('raw.$_requestField === true'));
    expect(validate, contains('$_requestField?: true;'));
    for (final body in [hintBody, prefetchBody]) {
      expect(body['mode'], 'hint');
      expect(body[_requestField], same(true));
      // 原本的能力宣告不能被換掉：伺服器兩個都看，意思不同。
      expect(body['acceptsNoPasteableHint'], same(true));
    }
  });

  test('伺服器 handler 用同一個欄位決定要不要只給方向', () {
    expect(
      _server('handler.ts'),
      contains('request.$_requestField === true'),
    );
    expect(
      _server('invite_hold_serving.ts'),
      contains('noPasteableKind: "$kPracticeHintGuidanceOnly"'),
    );
  });

  test('App 認的 noPasteableKind 值就是伺服器 hint.ts 宣告的唯一一個值', () {
    expect(kPracticeHintGuidanceOnly, 'guidance');
    final hint = _server('hint.ts');
    expect(hint, contains('noPasteableKind?: "$kPracticeHintGuidanceOnly";'));
    // 伺服器哪天多了第二種值，App 要先決定怎麼畫：這裡先紅。
    final kinds = RegExp(r'noPasteableKind\?:\s*([^;]+);')
        .allMatches(hint)
        .map((match) => match.group(1)!.trim())
        .toSet();
    expect(kinds, {'"$kPracticeHintGuidanceOnly"'});
  });

  test('App 解析的回應欄位名跟伺服器寫的一樣', () {
    final serving = _server('invite_hold_serving.ts');
    for (final field in ['replies', 'noPasteableReason', 'noPasteableKind']) {
      expect(serving, contains('$field:'), reason: field);
    }
    final parsed = PracticeHintResult.fromJson({
      'replies': <dynamic>[],
      'noPasteableReason': '她想先聊聊。接著她剛才的話聊就好。',
      'noPasteableKind': kPracticeHintGuidanceOnly,
      'coaching': '教練說明。',
      'costDeducted': 0,
      'hintUsedCount': 1,
    });
    expect(parsed?.isGuidanceOnly, isTrue);
  });

  test('伺服器會給的三句方向，App 都照原字收下', () {
    final hint = _server('hint.ts');
    for (final line in [
      '她想先聊聊。接著她剛才的話聊就好。',
      '她說過先不要見面。接著她剛才的話聊就好。',
      '她現在有點不舒服，先不約。接著她剛才的話聊就好。',
    ]) {
      expect(hint, contains('"$line"'), reason: line);
      final parsed = PracticeHintResult.fromJson({
        'replies': <dynamic>[],
        'noPasteableReason': line,
        'noPasteableKind': kPracticeHintGuidanceOnly,
        'coaching': '教練說明。',
        'costDeducted': 0,
        'hintUsedCount': 1,
      });
      expect(parsed?.noPasteableReason, line);
      expect(parsed?.isGuidanceOnly, isTrue);
    }
  });
}
