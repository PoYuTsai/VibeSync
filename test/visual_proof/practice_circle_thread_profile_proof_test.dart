// 生活圈串詳情與個人頁的版面證據（PR-5 第二張）：對照 UI 規格頁的 mockup。
//
// 1. 串詳情：貼文在上、留言樹（第二層縮排、第三層攤平標「回覆 @名字」、回覆多時收起來）。
// 2. 路人的個人頁：帳號名、自介、追蹤數、「AI 模擬帳號」，沒有私訊。
// 3. 她的個人頁：已抽到、「私訊她」。
// 4. 個人頁的回覆分頁：每則帶著它回的那則貼文。
// 5. 串詳情、按讚開了（PR-8a）：貼文與留言都有愛心；server 說按過的、剛點的都是實心橘色。
// 6. 串詳情、留言開了（PR-8b）：你回貼文的排最上面、你回過的那一組排前面；你的回覆寫「你」、
//    AI 按了讚的標出來；AI 給你的回覆可以回；回覆框選了對象、今天剩 2 則的提醒。
// 7. 同上，往下捲：剛送出的「已送出」（第三層攤平標回覆對象）、沒送出的原因與重試、刪掉。
//
// 只換掉最外層的網路呼叫與登入身分，畫面、provider、API 對應、路由 builder 都是產品程式碼。
// 產出落在 build/visual_proof/。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:vibesync/app/routes.dart'
    show buildPracticeCircleProfileScreen, buildPracticeCircleThreadScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/presentation/circle_navigation.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_reply_composer.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

import 'proof_support.dart';

/// 假資料的時間基準跟畫面用的時鐘同一個（理由見 practice_moments_proof_test.dart）。
final DateTime _now = kProofNow.toUtc();

String _ago(Duration d) => _now.subtract(d).toIso8601String();

Map<String, Object?> _passerby(
  String id,
  String name,
  String handle,
  String glyph,
  String a,
  String b,
) =>
    {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': handle,
      'avatar': {'assetId': id, 'glyph': glyph, 'a': a, 'b': b},
      'canDm': false,
      'simulated': true,
    };

final _mimi =
    _passerby('pb_002', '米米', 'mimi_bakes03', '米', '#2F9BB6', '#7DD9C8');
final _azhe = _passerby('pb_001', '阿哲', 'azhe.run', '哲', '#F2A541', '#F7D774');
final _akai = _passerby('pb_007', '阿凱', 'kai_0712', '凱', '#8E6CE0', '#7FC8F8');
final _xiaoyu =
    _passerby('pb_004', '小魚', 'fish.daily', '魚', '#6C7BEA', '#B3B9F7');
final _anan = _passerby('pb_005', '安安', 'anan_ok', '安', '#E46A8E', '#F7B2C4');

const Map<String, Object?> _her = {
  'kind': 'her',
  'id': 'practice_girl_001',
  'displayName': 'Alice',
  'handle': null,
  'avatar': null,
  'canDm': true,
  'simulated': true,
};

const _postKey = 'c:pb_002:2026-11-30:1';

Map<String, Object?> _comment(
  int n,
  Map<String, Object?> author,
  String body, {
  int? parentN,
  int minutesAgo = 10,
  int likes = 0,
}) =>
    {
      'key': '$_postKey#w0.$n',
      'n': n,
      'parentN': parentN,
      'author': author,
      'body': body,
      'postedAt': _ago(Duration(minutes: minutesAgo)),
      'likes': likes,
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
      'thread': {'status': 'ready', 'preview': const [], 'myBranchCount': 0},
    };

final _mimiPost = _post(
  key: _postKey,
  author: _mimi,
  body: '排了四十分鐘的蔥油餅，老闆說今天最後一鍋，我差點當場感動到哭',
  ago: const Duration(minutes: 32),
  topicTag: '美食',
  likes: 41,
  replies: 6,
);

final List<Object?> _comments = [
  _comment(1, _akai, '值得排，但四十分鐘我會先餓昏', minutesAgo: 28, likes: 12),
  _comment(2, _mimi, '下次帶椅子，順便帶一本書', parentN: 1, minutesAgo: 25, likes: 3),
  _comment(3, _akai, '帶書太文青了吧，我帶行動電源', parentN: 2, minutesAgo: 22, likes: 5),
  _comment(4, _xiaoyu, '是不是巷口那家？我上週也排到最後一鍋', parentN: 1, minutesAgo: 20),
  _comment(5, _anan, '最後一鍋這種話老闆每天都會說吧', parentN: 1, minutesAgo: 18, likes: 9),
  _comment(6, _azhe, '看到蔥油餅就餓了，半夜不要這樣', minutesAgo: 12, likes: 2),
];

final List<Object?> _mimiPosts = [
  _mimiPost,
  _post(
    key: 'c:pb_002:2026-11-29:0',
    author: _mimi,
    body: '烤箱預熱十分鐘，我在旁邊盯了十分鐘，好像在等它跟我告白',
    ago: const Duration(hours: 21),
    topicTag: '美食',
    likes: 96,
    replies: 14,
  ),
  _post(
    key: 'c:pb_002:2026-11-28:1',
    author: _mimi,
    body: '下雨天最適合做司康，雖然做完只剩三個，其他都在試吃的時候不見了',
    ago: const Duration(days: 2, hours: 3),
    topicTag: '生活',
    likes: 57,
    replies: 8,
  ),
];

final List<Object?> _herPosts = [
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

Map<String, Object?> _reply(
  String key,
  String postKey,
  Map<String, Object?> postAuthor,
  String postBody,
  String body,
  Duration ago,
) =>
    {
      'kind': 'reply',
      'comment': {
        'key': '$postKey#$key',
        'n': 2,
        'parentN': 1,
        'author': _mimi,
        'body': body,
        'postedAt': _ago(ago),
        'likes': 4,
        'likedByMe': false,
      },
      'post': {
        'key': postKey,
        'author': postAuthor,
        'body': postBody,
        'postedAt': _ago(ago + const Duration(minutes: 40)),
      },
    };

final List<Object?> _mimiReplies = [
  _reply(
    'w0.2',
    'c:pb_001:2026-11-30:0',
    _azhe,
    '捷運上有人外放影片，全車廂被迫一起追劇，劇情還滿好看的我有點想知道結局',
    '我也遇過，最後全車一起等下一集',
    const Duration(hours: 1),
  ),
  _reply(
    'w1.4',
    'c:pb_004:2026-11-29:1',
    _xiaoyu,
    '同事問我週末要幹嘛，我說要練習一個人去看展，結果他也要去同一個',
    '這就是命運吧，看完一起去吃蔥油餅',
    const Duration(hours: 9),
  ),
];

Map<String, Object?> _profile(
  Map<String, Object?> author, {
  required String? bio,
  required int followers,
  required String tab,
  required List<Object?> items,
}) =>
    {
      'profile': {'author': author, 'bio': bio, 'followers': followers},
      'tab': tab,
      'items': items,
      'nextCursor': null,
      'serverNow': _now.toIso8601String(),
    };

// 你的分支（留言開了的版本）：一則回貼文；一則回阿凱、阿凱按了讚，阿凱又回你一則。
const _myTopKey = 'u:6f1c2a90-3b4d-4e5f-8a6b-7c8d9e0f1a2b';
const _myReplyKey = 'u:0d9e8f7a-6b5c-4d3e-9f2a-1b0c9d8e7f6a';
const _aiReplyKey = 'u:a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

final List<Object?> _myBranch = [
  {
    'key': _myTopKey,
    'parentKey': _postKey,
    'mine': true,
    'author': null,
    'body': '下次排隊算我一個，我負責帶椅子',
    'postedAt': _ago(const Duration(minutes: 16)),
    'likes': 0,
    'likedByMe': false,
    'likedBy': null,
  },
  {
    'key': _myReplyKey,
    'parentKey': '$_postKey#w0.1',
    'mine': true,
    'author': null,
    'body': '四十分鐘我可以，餓昏的話換你扛我',
    'postedAt': _ago(const Duration(minutes: 14)),
    'likes': 1,
    'likedByMe': false,
    'likedBy': _akai,
  },
  {
    'key': _aiReplyKey,
    'parentKey': _myReplyKey,
    'mine': false,
    'author': _akai,
    'body': '先說好，扛你要請我一份蔥油餅',
    'postedAt': _ago(const Duration(minutes: 6)),
    'likes': 0,
    'likedByMe': false,
    'likedBy': null,
  },
];

PracticeChatInvoker _invokeWith({required bool likes, bool replies = false}) =>
    (
      String functionName, {
      required Map<String, dynamic> body,
    }) =>
        _invoke(functionName, body: body, likes: likes, replies: replies);

Future<PracticeInvokeResponse> _invoke(
  String functionName, {
  required Map<String, dynamic> body,
  bool likes = false,
  bool replies = false,
}) async {
  switch (body['mode']) {
    case 'practice_circle_reply':
      // 寫到「會餓」的那則當成連不上（截沒送出的樣子），其他送出了。
      if ((body['body'] as String).contains('會餓')) {
        return const PracticeInvokeResponse(
          status: 500,
          data: {'error': 'practice_circle_failed'},
        );
      }
      return PracticeInvokeResponse(status: 200, data: {
        'posted': true,
        'capped': false,
        'replyKey': 'u:${body['replyId']}',
        'quota': {
          'used': 9,
          'limit': 10,
          'resetsAt': _now.add(const Duration(hours: 8)).toIso8601String(),
        },
      });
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
    case 'practice_circle_thread':
      return PracticeInvokeResponse(status: 200, data: {
        // 按讚開了的版本：貼文收按讚；阿凱第一則留言 server 說按過了（讚數已經含他那一個）。
        'post': {
          ..._mimiPost,
          if (likes) 'canLike': true,
          if (replies) 'canReply': true,
        },
        'comments': likes
            ? [
                for (final (i, comment) in _comments.indexed)
                  {...comment! as Map<String, Object?>, 'likedByMe': i == 0},
              ]
            : _comments,
        // 留言開了的版本：你的分支與今天的額度（已經用了 8 則，剩 2 則時提醒）。
        if (replies) 'myBranch': _myBranch,
        if (replies)
          'quota': {
            'used': 8,
            'limit': 10,
            'resetsAt': _now.add(const Duration(hours: 8)).toIso8601String(),
          },
        'features': {
          'circle': true,
          if (likes) 'likes': true,
          'replies': replies,
          'dmQuote': false,
        },
        'serverNow': _now.toIso8601String(),
      });
    case 'practice_circle_profile':
      final tab = body['tab'] as String;
      if (body['authorId'] == 'practice_girl_001') {
        return PracticeInvokeResponse(
          status: 200,
          data: _profile(
            _her,
            bio: '剪片中，偶爾去拍咖啡廳',
            followers: 2316,
            tab: tab,
            items: tab == 'posts' ? _herPosts : const [],
          ),
        );
      }
      return PracticeInvokeResponse(
        status: 200,
        data: _profile(
          _mimi,
          bio: '台北人，烤箱是我的室友。週末在家烤吐司，平日在辦公室想吐司。',
          followers: 1280,
          tab: tab,
          items: tab == 'posts' ? _mimiPosts : _mimiReplies,
        ),
      );
  }
  return const PracticeInvokeResponse(
    status: 400,
    data: {'error': 'invalid_mode'},
  );
}

Widget _app(String location, {bool likes = false, bool replies = false}) {
  final router = GoRouter(
    initialLocation: location,
    routes: [
      GoRoute(
        path: '/practice-moments/thread',
        builder: (_, state) => buildPracticeCircleThreadScreen(state.uri),
      ),
      GoRoute(
        path: '/practice-moments/profile',
        builder: (_, state) => buildPracticeCircleProfileScreen(state.uri),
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
          invoker: _invokeWith(likes: likes, replies: replies),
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

Future<void> _frames(WidgetTester tester, [int count = 6]) async {
  for (var i = 0; i < count; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  setUpAll(loadProofFonts);

  testWidgetsAtProofNow('生活圈串詳情：貼文與留言樹', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(circleThreadLocation(_postKey)),
      rasterDecodeWait: const Duration(milliseconds: 900),
      outPath: outPath('practice_circle_thread.png'),
    );
  });

  testWidgetsAtProofNow('生活圈串詳情：按讚（貼文與留言都有愛心）', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(circleThreadLocation(_postKey), likes: true),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) async {
        await tester.tap(find.byKey(const ValueKey('circle-like-$_postKey#w0.2')));
        // 點擊的水波紋跑完再截。
        await _frames(tester, 20);
      },
      outPath: outPath('practice_circle_thread_likes.png'),
    );
  });

  group('留言開了（PR-8b）', () {
    setUp(() {
      // 同意過生活圈的留言：截的是留言之後的樣子，不是同意框。
      AiDataSharingConsent.debugUserIdOverride = () => 'user-1';
      SharedPreferences.setMockInitialValues({
        '${AiDataSharingConsent.circleReplyConsentKey}::user-1': true,
      });
    });

    tearDown(() => AiDataSharingConsent.debugUserIdOverride = null);

    Future<void> tapVisible(WidgetTester tester, Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pump();
      await tester.tap(finder);
      await _frames(tester, 2);
    }

    Future<void> reply(WidgetTester tester, String to, String text) async {
      await tapVisible(tester, find.byKey(ValueKey('circle-reply-to-$to')));
      await tester.enterText(find.byKey(CircleReplyComposer.fieldKey), text);
      await _frames(tester, 2);
    }

    testWidgetsAtProofNow('生活圈串詳情：留言開了（你的分支、回覆框）', (tester) async {
      await pumpAndCapture(
        tester,
        child: _app(circleThreadLocation(_postKey), likes: true, replies: true),
        rasterDecodeWait: const Duration(milliseconds: 900),
        beforeCapture: (tester) async {
          await reply(tester, _aiReplyKey, '成交，再加一顆蛋');
          // 捲回最上面再截：貼文、你回貼文的那一則、你回過的那一組。
          await tester.drag(
            find.byKey(const ValueKey('circle-thread-list')),
            const Offset(0, 2000),
          );
          await _frames(tester, 10);
        },
        outPath: outPath('practice_circle_thread_replies.png'),
      );
    });

    testWidgetsAtProofNow('生活圈串詳情：留言的已送出與沒送出', (tester) async {
      await pumpAndCapture(
        tester,
        child: _app(circleThreadLocation(_postKey), likes: true, replies: true),
        rasterDecodeWait: const Duration(milliseconds: 900),
        beforeCapture: (tester) async {
          await reply(tester, '$_postKey#w0.5', '每天都說，但每天都有人信');
          await tester.tap(find.byKey(CircleReplyComposer.sendKey));
          await _frames(tester, 6);
          await reply(tester, '$_postKey#w0.6', '半夜看到真的會餓');
          await tester.tap(find.byKey(CircleReplyComposer.sendKey));
          await _frames(tester, 6);
          await tester.ensureVisible(
            find.byKey(const ValueKey('circle-comment-$_postKey#w0.6')),
          );
          await _frames(tester, 6);
        },
        outPath: outPath('practice_circle_thread_replies_status.png'),
      );
    });
  });

  testWidgetsAtProofNow('生活圈個人頁：路人（AI 模擬帳號、沒有私訊）', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(circleProfileLocation('pb_002')),
      rasterDecodeWait: const Duration(milliseconds: 900),
      outPath: outPath('practice_circle_profile_passerby.png'),
    );
  });

  testWidgetsAtProofNow('生活圈個人頁：已抽到的她（私訊她）', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(circleProfileLocation('practice_girl_001')),
      rasterDecodeWait: const Duration(milliseconds: 900),
      outPath: outPath('practice_circle_profile_her.png'),
    );
    // 時間字照固定時鐘算（issue #202）：26 小時前的那則是前一天的 19:40。
    expect(find.text('· 2 小時前'), findsOneWidget);
    expect(find.text('· 昨天 19:40'), findsOneWidget);
  });

  testWidgetsAtProofNow('生活圈個人頁：回覆分頁', (tester) async {
    await pumpAndCapture(
      tester,
      child: _app(circleProfileLocation('pb_002')),
      rasterDecodeWait: const Duration(milliseconds: 900),
      beforeCapture: (tester) async {
        await tester.tap(find.text('回覆'));
        await _frames(tester);
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 600)),
        );
        await tester.pump();
      },
      outPath: outPath('practice_circle_profile_replies.png'),
    );
  });
}
