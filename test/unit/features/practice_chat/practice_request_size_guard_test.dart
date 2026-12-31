import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';

// 練習室升溫 PR 8 收尾（主審第 1 輪 P1）：新增的選填欄位（拆解卡的 acceptsHeldDebrief、提示與
// 預取提示的 acceptsGuidanceOnlyHint）不得把原本送得出去的請求推過伺服器的大小上限。
// 走真正的 PracticeChatApiService，抓它交給傳輸層的 body。不連網。
const _limit = 64 * 1024;
const _esc = '\u001b'; // JSON 裡寫成 \u001b，一個字元佔 6 個字元

const _profile = PracticeProfileDto(
  personaId: 'cool_rational',
  difficulty: 'challenge',
  profileId: 'practice_girl_007',
  nameId: 'mia',
  professionId: 'nurse',
  photoId: 'practice_girl_007',
);

enum _Kind { debrief, hint, prefetch }

String _fieldOf(_Kind kind) =>
    kind == _Kind.debrief ? 'acceptsHeldDebrief' : 'acceptsGuidanceOnlyHint';

/// 送一次，回傳 App 交給傳輸層的 body（回應故意給壞的，解析失敗不關這裡的事）。
Future<Map<String, dynamic>> _sent(_Kind kind, String text) async {
  Map<String, dynamic>? sent;
  final svc = PracticeChatApiService(
    requestIdFactory: () => 'size-guard-request-id',
    invoker: (fn, {required body}) async {
      sent = body;
      return const PracticeInvokeResponse(status: 400, data: {'error': 'x'});
    },
  );
  final turns = [
    PracticeTurnDto(role: 'user', text: text),
    const PracticeTurnDto(role: 'ai', text: 'hi'),
  ];
  try {
    switch (kind) {
      case _Kind.debrief:
        await svc.requestDebrief(
          sessionId: 'size-guard-session',
          profile: _profile,
          turns: turns,
          practiceMode: PracticeLearningMode.game,
        );
      case _Kind.hint:
        await svc.requestHint(
          sessionId: 'size-guard-session',
          profile: _profile,
          turns: turns,
          requestId: 'size-guard-hint-id',
          practiceMode: PracticeLearningMode.game,
        );
      case _Kind.prefetch:
        await svc.prefetchHint(
          sessionId: 'size-guard-session',
          profile: _profile,
          turns: turns,
          requestId: 'size-guard-hint-id',
          expectedAiCount: 1,
          practiceMode: PracticeLearningMode.game,
        );
    }
  } catch (_) {}
  return sent!;
}

Map<String, dynamic> _without(Map<String, dynamic> body, String field) =>
    <String, dynamic>{...body}..remove(field);

/// 造一則訊息，讓「不含新欄位的請求」JSON 剛好 [target] 個字元：大量 U+001B（每個 6 字元）
/// 加幾個 a 補齊。
Future<String> _textFor(_Kind kind, int target) async {
  final field = _fieldOf(kind);
  final base = jsonEncode(_without(await _sent(kind, ''), field)).length;
  final extra = target - base;
  expect(extra, greaterThan(6 * 4));
  final escapes = extra ~/ 6 - 2;
  return _esc * escapes + 'a' * (extra - escapes * 6);
}

void main() {
  test('上限跟伺服器原始碼同一個數字：64 * 1024；伺服器量的是 JSON 文字的字元數', () {
    final handler =
        File('supabase/functions/practice-chat/handler.ts').readAsStringSync();
    expect(handler, contains('const MAX_BODY_BYTES = 64 * 1024;'));
    expect(handler, contains('if (rawText.length > MAX_BODY_BYTES) {'));
    expect(kPracticeChatMaxRequestBodyLength, _limit);
    expect(kPracticeChatMaxRequestBodyLength, 65536);
  });

  for (final kind in _Kind.values) {
    final field = _fieldOf(kind);
    // `"<欄位>":true,` 的長度
    final added = '"$field":true,'.length;

    test('${kind.name}・正常長度：帶新欄位', () async {
      final body = await _sent(kind, '嗨');
      expect(body[field], isTrue);
      expect(jsonEncode(body).length, lessThan(_limit));
    });

    test(
        '${kind.name}・原本的長度落在［上限−新增長度+1, 上限］的每一個值：送出的 body 不含新欄位、長度不超過上限，其他內容跟帶欄位那一份逐字相同（含 requestId）',
        () async {
      for (var target = _limit - added + 1; target <= _limit; target++) {
        final text = await _textFor(kind, target);
        final body = await _sent(kind, text);
        final encoded = jsonEncode(body);
        expect(body.containsKey(field), isFalse, reason: '$target');
        expect(encoded.length, target, reason: '$target');
        expect(encoded.length, lessThanOrEqualTo(_limit));
        expect(utf8.encode(encoded).length, lessThanOrEqualTo(_limit));
        expect(body['requestId'], isNotNull);
        // 同一則訊息、正常長度那條路會帶欄位；拿掉欄位以後兩份逐字相同＝只少了那一格。
        final withField = <String, dynamic>{};
        for (final entry in (await _sent(kind, '嗨')).entries) {
          withField[entry.key] = entry.value;
        }
        expect(
          body.keys.toList(),
          _without(withField, field).keys.toList(),
          reason: '$target',
        );
      }
    });

    test('${kind.name}・原本的長度剛好是上限−新增長度（帶了欄位剛好等於上限）：照帶', () async {
      final text = await _textFor(kind, _limit - added);
      final body = await _sent(kind, text);
      expect(body[field], isTrue);
      expect(jsonEncode(body).length, _limit);
    });

    test('${kind.name}・原本就超過上限（上限+1、上限+500）：行為跟基準相同——欄位照帶、內容原樣送，由伺服器回 413',
        () async {
      for (final target in [_limit + 1, _limit + 500]) {
        final text = await _textFor(kind, target);
        final body = await _sent(kind, text);
        expect(body[field], isTrue, reason: '$target');
        expect(jsonEncode(_without(body, field)).length, target);
      }
    });

    test(
        '${kind.name}・中文訊息（一個字 3 個位元組、1 個字元）：字元數落在邊界就拿掉；字元數離上限很遠、只是位元組數早就超過的，照帶（伺服器量字元數，基準本來就收）',
        () async {
      final base = jsonEncode(_without(await _sent(kind, ''), field)).length;
      final atEdge = await _sent(kind, '好' * (_limit - base - 3));
      expect(atEdge.containsKey(field), isFalse);
      expect(jsonEncode(atEdge).length, _limit - 3);
      final far = await _sent(kind, '好' * 30000);
      expect(far[field], isTrue);
      expect(jsonEncode(far).length, lessThan(_limit));
      expect(utf8.encode(jsonEncode(far)).length, greaterThan(_limit));
    });

    test('${kind.name}・位元組數落在邊界（字元數沒超過）：保守拿掉', () async {
      final base = utf8
          .encode(jsonEncode(_without(await _sent(kind, ''), field)))
          .length;
      final n = (_limit - base) ~/ 3;
      final body = await _sent(kind, '好' * n);
      expect(body.containsKey(field), isFalse);
      expect(utf8.encode(jsonEncode(body)).length, lessThanOrEqualTo(_limit));
    });
  }

  test('拆解卡：欄位被拿掉的請求，requestId 跟帶欄位時算出來的相同（指紋不含這一格，也不含大小判斷）', () async {
    final text = await _textFor(_Kind.debrief, _limit - 5);
    final dropped = await _sent(_Kind.debrief, text);
    expect(dropped.containsKey('acceptsHeldDebrief'), isFalse);
    expect(dropped['requestId'], 'size-guard-request-id');
    final kept = await _sent(_Kind.debrief, '嗨');
    expect(kept['acceptsHeldDebrief'], isTrue);
    expect(kept['requestId'], 'size-guard-request-id');
  });

  test('提示與預取提示：requestId 是呼叫端傳進來的，原樣送出，跟欄位帶不帶無關', () async {
    for (final kind in [_Kind.hint, _Kind.prefetch]) {
      final text = await _textFor(kind, _limit - 5);
      final dropped = await _sent(kind, text);
      expect(dropped.containsKey('acceptsGuidanceOnlyHint'), isFalse);
      expect(dropped['requestId'], 'size-guard-hint-id');
      expect((await _sent(kind, '嗨'))['requestId'], 'size-guard-hint-id');
    }
  });

  test('practiceChatBodyWithinLimit：沒有那個欄位的 body 原樣回傳同一個物件；不改傳進來的 map', () {
    final plain = <String, dynamic>{'mode': 'chat', 'x': 'a' * 70000};
    expect(
      identical(
          practiceChatBodyWithinLimit(plain, 'acceptsHeldDebrief'), plain),
      isTrue,
    );
    final body = <String, dynamic>{
      'mode': 'debrief',
      'acceptsHeldDebrief': true,
      'x': 'a' * (_limit - 30),
    };
    final out = practiceChatBodyWithinLimit(body, 'acceptsHeldDebrief');
    expect(out.containsKey('acceptsHeldDebrief'), isFalse);
    expect(body['acceptsHeldDebrief'], isTrue);
  });
}
