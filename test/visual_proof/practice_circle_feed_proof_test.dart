// 生活圈 feed 的版面證據（PR-5 第一張）：對照 UI 規格頁的 mockup。
//
// 1. 為你推薦：熱門話題列、路人（打包頭像）、她（細環＋已抽到＋私訊）、城市帳號（字加漸層）、
//    串預覽、到底提示。驗 Threads 密度：一屏至少 3 則純文字。
// 2. 追蹤中：只有抽到的她。
// 3. 第一次進來的說明卡（唯讀版的字）。
// 4. 按讚開了（PR-8a）：server 說按過的是實心橘色愛心；點一下立刻變實心、讚數加一。
// 5. 第一頁還沒回來：跟貼文同樣排版的輪廓，不是沙漏（首頁載入優化 v2 第 4.4 節）。
//
// 只換掉最外層的網路呼叫與登入身分，畫面、provider、API 對應都是產品程式碼。
// 產出落在 build/visual_proof/。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_circle_intro_store.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_circle_feed_screen.dart';

import 'proof_support.dart';

/// 假資料的時間基準跟畫面用的時鐘同一個（理由見 practice_moments_proof_test.dart）。
final DateTime _now = kProofNow.toUtc();

String _ago(Duration d) => _now.subtract(d).toIso8601String();

Map<String, Object?> _passerby(
  String id,
  String name,
  String glyph,
  String a,
  String b,
) =>
    {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': null,
      'avatar': {'assetId': id, 'glyph': glyph, 'a': a, 'b': b},
      'canDm': false,
      'simulated': true,
    };

final _mimi = _passerby('pb_002', '米米', '米', '#2F9BB6', '#7DD9C8');
final _azhe = _passerby('pb_001', '阿哲', '哲', '#F2A541', '#F7D774');
final _akai = _passerby('pb_007', '阿凱', '凱', '#8E6CE0', '#7FC8F8');
final _xiaoyu = _passerby('pb_004', '小魚', '魚', '#6C7BEA', '#B3B9F7');

const Map<String, Object?> _her = {
  'kind': 'her',
  'id': 'practice_girl_001',
  'displayName': 'Alice',
  'handle': null,
  'avatar': null,
  'canDm': true,
  'simulated': true,
};

const Map<String, Object?> _cityWeather = {
  'kind': 'city',
  'id': 'city_weather',
  'displayName': '今天要不要帶傘',
  'handle': 'umbrella.or.not',
  'avatar': {'assetId': null, 'glyph': '傘', 'a': '#6C7BEA', 'b': '#8FD3FE'},
  'canDm': false,
  'simulated': true,
};

Map<String, Object?> _comment(
  String key,
  Map<String, Object?> author,
  String body,
) =>
    {
      'key': key,
      'n': 1,
      'parentN': null,
      'author': author,
      'body': body,
      'postedAt': _ago(const Duration(minutes: 10)),
      'likes': 3,
      'likedByMe': false,
    };

Map<String, Object?> _post({
  required String key,
  required Map<String, Object?> author,
  required String body,
  required Duration ago,
  String? topicTag,
  int likes = 0,
  int replies = 0,
  List<Object?> preview = const [],
}) =>
    {
      'kind': 'post',
      'key': key,
      'author': author,
      'postedAt': _ago(ago),
      'body': body,
      'imageUrl': null,
      'imageId': null,
      'topicCode': topicTag == null ? null : 'D01',
      'topicTag': topicTag,
      'eventId': null,
      'counts': {'likes': likes, 'replies': replies},
      'likedByMe': false,
      'thread': {'status': 'ready', 'preview': preview, 'myBranchCount': 0},
    };

final List<Object?> _forYou = [
  _post(
    key: 'c:pb_002:2026-11-30:1',
    author: _mimi,
    body: '排了四十分鐘的蔥油餅，老闆說今天最後一鍋，我差點當場感動到哭',
    ago: const Duration(minutes: 32),
    topicTag: '美食',
    likes: 41,
    replies: 6,
    preview: [
      _comment('c:pb_002:2026-11-30:1#w0.1', _akai, '值得排，但四十分鐘我會先餓昏'),
      _comment('c:pb_002:2026-11-30:1#w0.2', _mimi, '下次帶椅子'),
    ],
  ),
  _post(
    key: 'g:practice_girl_001:2026-11-30:0',
    author: _her,
    body: '剪到第三小時，開始覺得來賓的呼吸聲很有節奏感 該睡了',
    ago: const Duration(hours: 2),
    likes: 24,
    replies: 5,
  ),
  _post(
    key: 'c:pb_001:2026-11-30:0',
    author: _azhe,
    body: '捷運上有人外放影片，全車廂被迫一起追劇',
    ago: const Duration(hours: 3),
    topicTag: '通勤',
    likes: 88,
    replies: 12,
  ),
  _post(
    key: 'c:city_weather:2026-11-30:0',
    author: _cityWeather,
    body: '下午三點後北部有短暫陣雨，出門前看一下天空再決定',
    ago: const Duration(hours: 4),
    topicTag: '天氣',
    likes: 12840,
    replies: 37,
  ),
  _post(
    key: 'c:pb_004:2026-11-29:1',
    author: _xiaoyu,
    body: '同事問我週末要幹嘛，我說要練習一個人去看展，結果他也要去同一個',
    ago: const Duration(hours: 20),
    topicTag: '職場',
    likes: 203,
    replies: 18,
  ),
];

final List<Object?> _following = [
  _post(
    key: 'g:practice_girl_001:2026-11-30:0',
    author: _her,
    body: '剪到第三小時，開始覺得來賓的呼吸聲很有節奏感 該睡了',
    ago: const Duration(hours: 2),
    likes: 24,
    replies: 5,
  ),
  _post(
    key: 'g:practice_girl_001:2026-11-29:1',
    author: _her,
    body: '下雨天的咖啡廳靠窗位，終於搶到一次',
    ago: const Duration(hours: 26),
    likes: 31,
    replies: 4,
  ),
];

/// 按讚開了的版本：每則都收按讚，米米那則 server 說按過了（讚數已經含他那一個）。
List<Object?> _likeable(List<Object?> items) => [
      for (final (i, item) in items.indexed)
        {
          ...item! as Map<String, Object?>,
          'canLike': true,
          'likedByMe': i == 0,
        },
    ];

PracticeChatInvoker _invokeWith({
  required bool likes,
  bool waiting = false,
  bool pending = false,
}) =>
    (
      String functionName, {
      required Map<String, dynamic> body,
    }) =>
        pending && body['mode'] == 'practice_circle_feed'
            // 第一頁一直不回：截的是載入中的輪廓。
            ? Completer<PracticeInvokeResponse>().future
            : _invoke(functionName, body: body, likes: likes, waiting: waiting);

/// [waiting]：第一頁確實是空的，server 排了補文（載入優化 PR-4 的「正在確認」）。等待取上限 12 秒，
/// 截圖時補查還不會發生。
Future<PracticeInvokeResponse> _invoke(
  String functionName, {
  required Map<String, dynamic> body,
  bool likes = false,
  bool waiting = false,
}) async {
  switch (body['mode']) {
    case 'practice_circle_like':
      return PracticeInvokeResponse(status: 200, data: {
        'liked': body['liked'],
        'changed': true,
        'capped': false,
      });
    case 'practice_collection':
      return const PracticeInvokeResponse(
        status: 200,
        data: {
          'profileIds': ['practice_girl_001'],
        },
      );
    case 'practice_circle_feed':
      if (waiting) {
        return PracticeInvokeResponse(status: 200, data: {
          'items': const [],
          'nextCursor': null,
          'trending': const [],
          'features': const {'circle': true, 'replies': false, 'dmQuote': false},
          'serverNow': _now.toIso8601String(),
          'readVersion': 2,
          'refreshAfterMs': 12000,
        });
      }
      final items = body['tab'] == 'following' ? _following : _forYou;
      return PracticeInvokeResponse(status: 200, data: {
        'items': likes ? _likeable(items) : items,
        'nextCursor': null,
        'trending': const [
          {'topic': 'D01', 'label': '美食'},
          {'topic': 'D05', 'label': '通勤'},
          {'topic': 'D09', 'label': '寵物'},
          {'topic': 'D11', 'label': '職場'},
        ],
        'features': {
          'circle': true,
          if (likes) 'likes': true,
          'replies': false,
          'dmQuote': false,
        },
        'serverNow': _now.toIso8601String(),
      });
  }
  return const PracticeInvokeResponse(
    status: 400,
    data: {'error': 'invalid_mode'},
  );
}

Widget _app({
  required bool introSeen,
  bool likes = false,
  bool waiting = false,
  bool pending = false,
}) {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, __) => const PracticeCircleFeedScreen(),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      practiceCollectionOwnerProvider.overrideWith(
        (ref) => Stream<String?>.value('user-1'),
      ),
      practiceChatApiServiceProvider.overrideWithValue(
        PracticeChatApiService(
          invoker: _invokeWith(
            likes: likes,
            waiting: waiting,
            pending: pending,
          ),
        ),
      ),
      practiceCircleIntroStoreProvider.overrideWithValue(
        InMemoryPracticeCircleIntroStore(
          seenVersion: introSeen ? kPracticeCircleIntroFullVersion : 0,
        ),
      ),
    ],
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(fontFamily: 'AppTC', useMaterial3: true),
      routerConfig: router,
    ),
  );
}

Future<void> _frames(WidgetTester tester, [int count = 12]) async {
  for (var i = 0; i < count; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  setUpAll(loadProofFonts);

  testWidgetsAtProofNow('生活圈 feed：為你推薦（頭像、已抽到、私訊、串預覽）', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true),
      // 打包的頭像與她的照片要真的 decode 出來才截得到。
      rasterDecodeWait: const Duration(milliseconds: 900),
      outPath: outPath('practice_circle_feed.png'),
    );
    // 時間字照固定時鐘算（issue #202）。
    expect(find.text('· 32 分鐘前'), findsOneWidget);
    expect(find.text('· 2 小時前'), findsOneWidget);
    expect(find.text('· 剛剛'), findsNothing);
  });

  testWidgetsAtProofNow('生活圈 feed：第一頁確實是空的、server 排了補文：正在確認有沒有新動態（載入優化 PR-4）',
      (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true, waiting: true),
      outPath: outPath('practice_circle_feed_checking.png'),
    );
    expect(find.text('正在確認有沒有新動態…'), findsOneWidget);
  });

  testWidgetsAtProofNow('生活圈 feed：第一頁還沒回來，畫貼文輪廓（首頁載入優化 v2 第 4.4 節）',
      (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true, pending: true),
      outPath: outPath('practice_circle_feed_loading.png'),
    );
    expect(find.byKey(PracticeCircleFeedScreen.loadingKey), findsOneWidget);
    // 讀取的逾時（16 秒）走完，不留計時器到測試結束。
    await tester.pump(const Duration(seconds: 17));
  });

  testWidgetsAtProofNow('生活圈 feed：捲到底的結束提示', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) async {
        await tester.drag(find.byType(ListView).last, const Offset(0, -900));
        await _frames(tester, 6);
      },
      outPath: outPath('practice_circle_feed_end.png'),
    );
  });

  testWidgetsAtProofNow('生活圈 feed：追蹤中只有抽到的她', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) async {
        await tester.tap(find.text('追蹤中'));
        await _frames(tester, 6);
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 600)),
        );
        await tester.pump();
      },
      outPath: outPath('practice_circle_following.png'),
    );
  });

  testWidgetsAtProofNow('生活圈 feed：按讚（server 說按過的、剛點的都是實心橘色愛心）', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: true, likes: true),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) async {
        await tester.tap(find.byKey(const ValueKey('circle-like-c:pb_001:2026-11-30:0')));
        // 點擊的水波紋跑完再截。
        await _frames(tester, 20);
      },
      outPath: outPath('practice_circle_feed_likes.png'),
    );
  });

  testWidgetsAtProofNow('生活圈 feed：第一次進來的說明卡', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(introSeen: false),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) => _frames(tester),
      outPath: outPath('practice_circle_intro.png'),
    );
  });
}
