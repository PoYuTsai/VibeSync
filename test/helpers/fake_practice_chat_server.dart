import 'dart:async';
import 'dart:convert';

import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_hint.dart';

import 'fake_practice_guide.dart';

/// `practice-chat` 的假伺服器：收真的請求內容、回真的回應格式，走正式的 [PracticeChatApiService] 解析。聊天、
/// 正式 Hint 一成功就在引導的假伺服器留下證據，跟正式的一樣。
class FakePracticeChatServer {
  FakePracticeChatServer(this.guide, {required this.owner});

  final FakePracticeGuideServer guide;
  final String owner;
  final List<Map<String, dynamic>> bodies = [];
  final Map<String, int> _aiTurns = {};

  /// 下一次翻到誰。
  String drawn = 'practice_girl_001';

  /// 她下一句回什麼，之後溫度變多少（null＝這則回覆沒帶溫度）。
  String reply = '嗯？';
  int? delta = 2;

  /// 每個請求在路上多久。畫面測試要有一點：等回覆時輸入框會鎖住、鍵盤收起，跟真的一樣。
  Duration latency = Duration.zero;

  /// 不是 null 時，聊天改回這個（失敗、逾時、重放）。
  Future<PracticeInvokeResponse> Function(Map<String, dynamic> body)? onChat;
  Future<PracticeInvokeResponse> Function(Map<String, dynamic> body)? onHint;
  Future<PracticeInvokeResponse> Function(Map<String, dynamic> body)? onDraw;

  /// 這個場次已經有幾則 AI 回覆（還原的舊場從這裡接著算）。
  void seedTurns(String sessionId, int aiTurns) =>
      _aiTurns[sessionId] = aiTurns;

  List<Map<String, dynamic>> sent(String mode) =>
      bodies.where((body) => body['mode'] == mode).toList();

  /// 正式的 Hint 請求；玩家回完之後預先產生的那種不算。
  List<Map<String, dynamic>> get hintRequests =>
      sent('hint').where((body) => body['prefetch'] != true).toList();

  Future<PracticeInvokeResponse> call(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    bodies.add(jsonDecode(jsonEncode(body)) as Map<String, dynamic>);
    if (latency > Duration.zero) await Future<void>.delayed(latency);
    return switch (body['mode']) {
      'chat' => await (onChat?.call(body) ?? Future.value(chatReply(body))),
      'hint' when body['prefetch'] == true => _ok({'prefetched': true}),
      'hint' => await (onHint?.call(body) ?? Future.value(hintReply())),
      'draw_profile' => await (onDraw?.call(body) ?? Future.value(drawReply())),
      'draw_status' => _ok({
          'draw': {
            'freeAllowance': 2,
            'freeUsed': 0,
            'freeRemaining': 2,
            'extraCostMessages': 5,
            'nextResetAt': '2099-01-01T04:00:00.000Z',
          },
        }),
      _ => const PracticeInvokeResponse(status: 400, data: {'error': 'x'}),
    };
  }

  PracticeInvokeResponse drawReply() => _ok({
        'profile': {
          'profileId': drawn,
          'nameId': 'n',
          'professionId': 'p',
          'photoId': drawn,
          'personaId': 'slow_worker',
        },
        'draw': {
          'costMessages': 0,
          'freeAllowance': 1,
          'freeUsed': 1,
          'freeRemaining': 0,
          'extraCostMessages': 5,
          'nextResetAt': '2099-01-01T04:00:00.000Z',
        },
        'usage': {'monthlyRemaining': 30, 'dailyRemaining': 15},
      });

  PracticeInvokeResponse chatReply(Map<String, dynamic> body, {int? aiTurns}) {
    final sessionId = body['sessionId'] as String;
    final turns = aiTurns ?? (_aiTurns[sessionId] ?? 0) + 1;
    _aiTurns[sessionId] = turns;
    if (turns == 1) guide.ensureRow(owner);
    guide.chatted.add(owner);
    return _ok({
      'reply': reply,
      'aiTurnCount': turns,
      'sessionComplete': false,
      'costDeducted': 0,
      if (body['practiceMode'] != 'standard' && delta != null)
        'temperature': {
          'score': 28 + turns * 2,
          'delta': delta,
          'band': 'warm',
          'reason': '接得自然',
          'familiarityScore': 4,
          'stageLabel': '建立熟悉中',
        },
    });
  }

  PracticeInvokeResponse hintReply() {
    guide.hinted.add(owner);
    return _ok({
      'fallbackUsed': false,
      'generationSource': 'model',
      'qualitySchemaVersion': kPracticeHintQualitySchemaVersion,
      'replies': [
        {
          'type': 'steady',
          'label': '穩住回覆',
          'text': '你剛剛提到酒單，看起來你蠻懂這類店。',
          'decision': {
            'phase': '建立互動',
            'targetVariable': '投入感',
            'move': '接住她的品味後自我揭露',
            'rationale': '先形成有來有往，再打開邀約窗口',
            'inviteRoute': 'hold',
          },
        },
      ],
      'coaching': '先接住資訊。',
      'costDeducted': 1,
      'hintUsedCount': 1,
    });
  }

  static PracticeInvokeResponse _ok(Map<String, dynamic> data) =>
      PracticeInvokeResponse(status: 200, data: data);
}
