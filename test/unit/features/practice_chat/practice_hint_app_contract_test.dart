import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';

// 提示：伺服器在扣點前用「App 收不收得下」先看一次（`hint_app_contract.ts`）。那一支是 App
// 這一段解析的對照，兩邊走樣的話，伺服器會把 App 收得下的提示打回、或照舊替 App 拒收的提示扣點。
//
// 樣本檔是伺服器算的（`hint_app_contract_test.ts` 守著它就是現在的伺服器算的）：每一筆是一份
// 回應與伺服器的預期。這裡拿 App 真正的解析程式逐筆跑，「收不收」與拒收的代碼都要一樣。
// 只讀檔，不連網、不跑伺服器（比照 practice_held_debrief_contract_test.dart）。
const _fixture = 'test/fixtures/practice_hint_app_contract.json';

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

Future<PracticeHintResult> _parse(Map<String, dynamic> response) {
  final svc = PracticeChatApiService(
    invoker: (fn, {required body}) async =>
        PracticeInvokeResponse(status: 200, data: response),
  );
  return svc.requestHint(
    sessionId: 'hint-contract-session',
    requestId: 'hint-contract-request',
    profile: _profile,
    turns: _turns,
  );
}

void main() {
  late Map<String, dynamic> fixture;

  setUpAll(() {
    fixture = (jsonDecode(File(_fixture).readAsStringSync()) as Map)
        .cast<String, dynamic>();
  });

  test('Dart trim() 清掉的碼點就是伺服器那份清單（U+0000–U+10FFFF 逐一實測）', () {
    final listed = (fixture['appBlankCodePoints'] as List).cast<int>().toSet();
    expect(listed, hasLength(26));
    expect(listed, contains(0x85));
    final trimmed = <int>{};
    for (var point = 0; point <= 0x10FFFF; point++) {
      if (point >= 0xD800 && point <= 0xDFFF) continue;
      final char = String.fromCharCode(point);
      final blank = char.trim().isEmpty;
      if (blank) trimmed.add(point);
      // 夾在字的前後也一樣：是空白就被清掉，不是就原樣留著。
      final wrapped = '$char字$char'.trim();
      if (wrapped != (blank ? '字' : '$char字$char')) {
        fail('U+${point.toRadixString(16)} 單獨與夾在字的前後結果不一致');
      }
    }
    expect(trimmed, listed);
  });

  test('App 認的提示版本就是樣本檔記的那一個', () {
    expect(fixture['qualitySchemaVersion'], kPracticeHintQualitySchemaVersion);
  });

  test('伺服器算的每一筆樣本：App 真正的解析程式收不收、丟哪個代碼，都跟伺服器的預期一樣', () async {
    final cases = (fixture['cases'] as List).cast<Map<String, dynamic>>();
    expect(cases.length, greaterThanOrEqualTo(400));
    var accepted = 0;
    final rejected = <String, int>{};
    for (final c in cases) {
      final name = c['name'] as String;
      final payload = (c['payload'] as Map).cast<String, dynamic>();
      final expected = c['rejection'] as String?;
      String? actual;
      PracticeHintResult? result;
      try {
        result = await _parse(payload);
      } on PracticeGenerationFailedException catch (e) {
        actual = e.message;
      }
      expect(actual, expected, reason: name);
      if (result == null) {
        rejected[actual!] = (rejected[actual] ?? 0) + 1;
        continue;
      }
      accepted++;
      // 收下的那一份：每一格 App 都讀得到字。
      expect(result.coaching.trim(), isNotEmpty, reason: name);
      for (final reply in result.replies) {
        expect(reply.text.trim(), isNotEmpty, reason: name);
        expect(reply.label.trim(), isNotEmpty, reason: name);
        expect(reply.decision?.isComplete, isTrue, reason: name);
      }
      expect(
        result.replies.isEmpty,
        result.noPasteableReason != null,
        reason: name,
      );
    }
    // 樣本不是空比：收與不收都有，四種拒收代碼都跑到。
    expect(accepted, greaterThanOrEqualTo(100));
    expect(rejected.keys.toSet(), {
      'malformed_hint',
      'malformed_hint_decision',
      'practice_hint_fallback_rejected',
      'practice_hint_quality_schema_mismatch',
    });
    expect(rejected['malformed_hint'], greaterThanOrEqualTo(200));
  });
}
