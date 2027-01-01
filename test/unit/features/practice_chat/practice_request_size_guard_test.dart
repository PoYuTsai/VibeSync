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

    test('${kind.name}・位元組數落在邊界或早就超過、字元數沒超過：照帶（伺服器只量字元數，不論位元組數）', () async {
      final base = utf8
          .encode(jsonEncode(_without(await _sent(kind, ''), field)))
          .length;
      // 不帶欄位的位元組數剛好卡在上限附近（帶了就超過）、以及遠超過上限。
      for (final n in [(_limit - base) ~/ 3, (_limit - base) ~/ 3 - 5, 25000]) {
        final body = await _sent(kind, '好' * n);
        expect(body[field], isTrue, reason: '$n');
        expect(jsonEncode(body).length, lessThanOrEqualTo(_limit));
        expect(utf8.encode(jsonEncode(body)).length, greaterThan(_limit));
      }
    });

    test(
        '${kind.name}・性質：長度橫跨邊界的一批訊息（ASCII、中文、跳脫字元、表情符號含代理對、混合）——帶欄位的字元數 <= 上限 ⇔ 送出的 body 含欄位，除非不帶也超過（那時照帶）；拿掉只發生在「帶 > 上限 且 不帶 <= 上限」',
        () async {
      const units = <String>['a', '好', _esc, '😀', '"', '\\', 'é', '\n'];
      final base = jsonEncode(_without(await _sent(kind, ''), field)).length;
      var seed = 20261231;
      int next(int n) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed % n;
      }

      var kept = 0, dropped = 0, overBoth = 0;
      for (var round = 0; round < 240; round++) {
        // 先用一種或混合的字元鋪到離目標不遠，再用 a 補到剛好的字元數。
        final target = _limit - added - 40 + next(added + 120);
        final mix = round % (units.length + 1);
        final buffer = StringBuffer();
        var length = base;
        while (true) {
          final unit =
              mix == units.length ? units[next(units.length)] : units[mix];
          final cost = jsonEncode(unit).length - 2;
          if (length + cost > target - 8) break;
          buffer.write(unit);
          length += cost;
        }
        buffer.write('a' * (target - length));
        final text = buffer.toString();
        final body = await _sent(kind, text);
        final sentLength = jsonEncode(body).length;
        final withoutLength = jsonEncode(_without(body, field)).length;
        expect(withoutLength, target, reason: '$round');
        final withLength = withoutLength + added;
        final has = body.containsKey(field);
        if (withLength <= _limit) {
          expect(has, isTrue, reason: '$round／$target');
          expect(sentLength, withLength);
          kept++;
        } else if (withoutLength <= _limit) {
          expect(has, isFalse, reason: '$round／$target');
          expect(sentLength, withoutLength);
          dropped++;
        } else {
          expect(has, isTrue, reason: '$round／$target');
          overBoth++;
        }
        // 內容原樣：那一則訊息一個字不變。
        expect(((body['turns'] as List).first as Map)['text'], text);
      }
      expect(kept, greaterThan(20));
      expect(dropped, greaterThan(20));
      expect(overBoth, greaterThan(20));
    });
  }

  test(
      '量法：Dart 的 String.length 是 UTF-16 單位數（代理對算 2），jsonEncode 不跳脫非 ASCII——跟伺服器 rawText.length 量同一段 JSON 文字的結果相同',
      () {
    expect('😀'.length, 2);
    expect('好'.length, 1);
    expect(jsonEncode('😀'), '"😀"');
    expect(jsonEncode('😀').length, 4);
    expect(jsonEncode('好é'), '"好é"');
    expect(jsonEncode(_esc), r'"\u001b"');
    expect(jsonEncode('"\\\n'), r'"\"\\\n"');
    // 經 UTF-8 送出再解回來，字元數不變（單獨的代理碼位變成 U+FFFD，也是 1 個單位）。
    for (final text in ['😀好a$_esc', 'a\uD83Db', '\uDE00']) {
      final encoded = jsonEncode({'t': text});
      expect(utf8.decode(utf8.encode(encoded)).length, encoded.length);
    }
  });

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
