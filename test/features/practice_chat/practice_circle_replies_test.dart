// 生活圈的留言（規格 7.2、8.5、12.1、14.2、14.3，PR-8b）。
//
// 這幾條釘的是留言「安靜地錯」的形狀：
// - 你的分支接錯地方，或整串壞掉卻當成空的：少了自己的留言，以為沒送出、再送一次（8.5）。
// - 額度用完被當成付費牆、跨過午夜還說用完、路上還沒回來的沒算進去，連按好幾則才發現（D8）。
// - 沒送出的重送換了新的 replyId：server 判不出重複，多一則、多扣一次額度（7.2 末）。
// - 換帳號後前一個帳號的請求寫進新帳號；框裡的字留給下一個人。
// - 送出的當下整串跳位置；有你參與的被收起來（Bruce 2026-12-05 選定的排序）。
// - 第一次留言沒先問同意、問的不是留言自己的字、不同意卻送出或把字清掉（12.1）。
// - server 沒開留言、或這則不收留言時，還有回覆框或「回覆」。
//
// 只換掉最外層的網路呼叫、登入身分與同意的存放處；中間的 provider、notifier、API 對應都是
// 產品程式碼。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show FunctionException;

import 'package:vibesync/core/theme/app_colors.dart';
import 'package:vibesync/app/routes.dart'
    show buildPracticeCircleProfileScreen, buildPracticeCircleThreadScreen;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_likes_provider.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_circle_replies_provider.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/presentation/circle_navigation.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_comment_tree.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/circle_reply_composer.dart';
import 'package:vibesync/shared/widgets/ai_data_sharing_consent.dart';

const _postKey = 'c:pb_002:2026-12-05:0';

String _commentKey(int n) => '$_postKey#w0.$n';

/// 分支節點的鍵：`u:{小寫 UUID}`。
String _node(int i) {
  final hex = i.toRadixString(16);
  return 'u:${hex.padLeft(8, '0')}-0000-4000-8000-${hex.padLeft(12, '0')}';
}

/// App 產生的 replyId：小寫的第 4 版 UUID。
final _replyIdPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
);

final _consentKey = '${AiDataSharingConsent.circleReplyConsentKey}::user-1';

Map<String, Object?> _author({String id = 'pb_002', String name = '米米'}) => {
      'kind': 'passerby',
      'id': id,
      'displayName': name,
      'handle': 'handle_$id',
      // 不帶 assetId：測試不讀打包的圖，退回字加漸層。
      'avatar': {
        'assetId': null,
        'glyph': name.substring(0, 1),
        'a': '#FFD27A',
        'b': '#FF9F43',
      },
      'canDm': false,
      'simulated': true,
    };

String _ago(Duration ago) =>
    DateTime.now().toUtc().subtract(ago).toIso8601String();

Map<String, Object?> _post({
  bool canReply = true,
  bool canLike = true,
}) =>
    {
      'kind': 'post',
      'key': _postKey,
      'author': _author(),
      'postedAt': _ago(const Duration(hours: 2)),
      'body': '排了四十分鐘的蔥油餅，老闆說今天最後一鍋',
      'imageUrl': null,
      'imageId': null,
      'topicCode': 'D01',
      'topicTag': '美食',
      'counts': {'likes': 41, 'replies': 6},
      'likedByMe': false,
      'canLike': canLike,
      'canReply': canReply,
      'thread': const {'status': 'ready', 'preview': [], 'myBranchCount': 0},
    };

Map<String, Object?> _comment(
  int n, {
  int? parentN,
  String? name,
  String? body,
}) =>
    {
      'key': _commentKey(n),
      'n': n,
      'parentN': parentN,
      'author': _author(id: 'pb_0${10 + n}', name: name ?? '路人$n'),
      'body': body ?? '第 $n 則留言',
      'postedAt': _ago(Duration(minutes: 90 - n)),
      'likes': n,
      'likedByMe': false,
    };

/// 你的回覆（server 的 `myBranch[]`）。
Map<String, Object?> _mine(
  int i, {
  required String parentKey,
  String? body,
  Map<String, Object?>? likedBy,
}) =>
    {
      'key': _node(i),
      'parentKey': parentKey,
      'mine': true,
      'author': null,
      'body': body ?? '我的第 $i 則',
      'postedAt': _ago(Duration(minutes: 30 - i)),
      'likes': likedBy == null ? 0 : 1,
      'likedByMe': false,
      'likedBy': likedBy,
    };

/// AI 給你的回覆。
Map<String, Object?> _ai(
  int i, {
  required String parentKey,
  String? body,
  String name = '小魚',
  bool likedByMe = false,
}) =>
    {
      'key': _node(i),
      'parentKey': parentKey,
      'mine': false,
      'author': _author(id: 'pb_005', name: name),
      'body': body ?? 'AI 的第 $i 則',
      'postedAt': _ago(Duration(minutes: 30 - i)),
      'likes': likedByMe ? 1 : 0,
      'likedByMe': likedByMe,
      'likedBy': null,
    };

/// 今天的重置時刻：同一天每次讀到的都一樣（server 給的是下一個台北午夜）。
final DateTime _resetsAt =
    DateTime.now().toUtc().add(const Duration(hours: 6));

Map<String, Object?> _quota(int used, {int limit = 10, DateTime? resetsAt}) =>
    {
      'used': used,
      'limit': limit,
      'resetsAt': (resetsAt ?? _resetsAt).toIso8601String(),
    };

Map<String, Object?> _thread({
  Map<String, Object?>? post,
  List<Object?> comments = const [],
  List<Object?>? myBranch,
  Map<String, Object?>? quota,
  bool replies = true,
  bool likes = false,
}) =>
    {
      'post': post ?? _post(),
      'comments': comments,
      if (myBranch != null) 'myBranch': myBranch,
      if (quota != null) 'quota': quota,
      'features': {
        'circle': true,
        'likes': likes,
        'replies': replies,
        'dmQuote': false,
      },
      'serverNow': DateTime.now().toUtc().toIso8601String(),
    };

PracticeInvokeResponse _ok(Object? data) =>
    PracticeInvokeResponse(status: 200, data: data);

PracticeInvokeResponse _error(int status, String error) =>
    PracticeInvokeResponse(status: status, data: {'error': error});

/// 送出了：回 `u:{replyId}` 與今天的額度。
PracticeInvokeResponse _posted(Map<String, dynamic> body, {int used = 1}) =>
    _ok({
      'posted': true,
      'capped': false,
      'replyKey': 'u:${body['replyId']}',
      'quota': _quota(used),
    });

PracticeInvokeResponse _capped({int limit = 10}) => _ok({
      'posted': false,
      'capped': true,
      'replyKey': null,
      'quota': _quota(limit, limit: limit),
    });

typedef _Respond = FutureOr<PracticeInvokeResponse> Function(
  Map<String, dynamic> body,
);

/// 假的 practice-chat：圖鑑、串詳情、個人頁、按讚、留言。每一次呼叫都記下來。
class _Server {
  _Server({_Respond? thread, _Respond? reply, _Respond? like})
      : thread = thread ?? ((_) => _ok(_thread())),
        reply = reply ?? ((body) => _posted(body)),
        like = like ??
            ((body) => _ok({
                  'liked': body['liked'],
                  'changed': true,
                  'capped': false,
                }));

  _Respond thread;
  _Respond reply;
  _Respond like;
  final List<Map<String, dynamic>> calls = [];

  /// 這一篇的純讀取（載入優化 PR-4 的自動補查）；沒給就像新版讀取的開關關著一樣回 400 invalid_mode。
  _Respond? pure;

  List<Map<String, dynamic>> callsOf(String mode) =>
      calls.where((c) => c['mode'] == mode).toList();

  List<Map<String, dynamic>> get replyCalls => callsOf('practice_circle_reply');

  Future<PracticeInvokeResponse> invoke(
    String functionName, {
    required Map<String, dynamic> body,
  }) async {
    calls.add(body);
    switch (body['mode']) {
      case 'practice_collection':
        return _ok({'profileIds': const <String>[]});
      case 'practice_circle_thread':
        return thread(body);
      case 'practice_circle_reply':
        return reply(body);
      case 'practice_circle_like':
        return like(body);
      case 'practice_circle_thread_read':
        final pure = this.pure;
        if (pure != null) return pure(body);
      case 'practice_circle_profile':
        return _ok({
          'profile': {'author': _author()},
          'tab': 'posts',
          'items': const [],
          'nextCursor': null,
        });
    }
    return _error(400, 'invalid_mode');
  }
}

/// 一個個手動放行的回應：看得到送出中的樣子。
class _Gate {
  final List<Completer<PracticeInvokeResponse>> pending = [];

  Future<PracticeInvokeResponse> call(Map<String, dynamic> body) {
    final completer = Completer<PracticeInvokeResponse>();
    pending.add(completer);
    return completer.future;
  }
}

ProviderContainer _container(
  _Server server, {
  Stream<String?>? owner,
  Duration? timeout,
}) {
  final container = ProviderContainer(overrides: [
    practiceCollectionOwnerProvider.overrideWith(
      (ref) => owner ?? Stream<String?>.value('user-1'),
    ),
    practiceChatApiServiceProvider.overrideWithValue(
      PracticeChatApiService(invoker: server.invoke),
    ),
    if (timeout != null)
      circleReplyRequestTimeoutProvider.overrideWithValue(timeout),
  ]);
  addTearDown(container.dispose);
  // 有畫面在看（串詳情）。
  container.listen(practiceCircleRepliesProvider, (_, __) {});
  return container;
}

Future<PracticeCircleRepliesNotifier> _ready(ProviderContainer c) async {
  await c.read(practiceCollectionOwnerProvider.future);
  await pumpEventQueue();
  return c.read(practiceCircleRepliesProvider.notifier);
}

CircleThreadDetail _detail(Map<String, Object?> json) =>
    CircleThreadDetail.fromJson(json)!;

/// 串裡一組的樣子：第一層的鍵，以及底下每一列的鍵（照畫面的順序）。
List<String> _shape(List<CircleCommentGroup> groups) => [
      for (final group in groups) ...[
        group.root.key,
        for (final row in group.replies) '  ${row.entry.key}',
      ],
    ];

void main() {
  group('entity', () {
    test('貼文讀 canReply：只有 true 才算；沒有或型別不對都當不能留言', () {
      expect(CirclePost.fromJson(_post())!.canReply, isTrue);
      expect(CirclePost.fromJson(_post(canReply: false))!.canReply, isFalse);
      expect(
        CirclePost.fromJson({..._post(), 'canReply': 'true'})!.canReply,
        isFalse,
      );
      expect(
        CirclePost.fromJson({..._post()}..remove('canReply'))!.canReply,
        isFalse,
      );
      expect(CircleFeatures.fromJson({'replies': true}).replies, isTrue);
      expect(CircleFeatures.fromJson({'replies': 'true'}).replies, isFalse);
    });

    test('分支節點：鍵是小寫 u:UUID；你的回覆不認 server 給的作者，AI 的回覆一定要有作者', () {
      final mine = CircleBranchNode.fromJson(
        {
          ..._mine(1, parentKey: _postKey),
          'author': _author(),
          'likedByMe': true,
          'likedBy': _author(id: 'pb_005', name: '小魚'),
          'likes': 1,
        },
        likesReadAt: 7,
      )!;
      expect(mine.key, _node(1));
      expect(mine.mine, isTrue);
      expect(mine.author, isNull, reason: '畫面寫「你」');
      expect(mine.likedByMe, isFalse, reason: '你不能按自己的回覆');
      expect(mine.likedBy?.displayName, '小魚');
      expect(mine.likes, 1);
      expect(mine.likesReadAt, 7);

      final ai = CircleBranchNode.fromJson({
        ..._ai(2, parentKey: _node(1), likedByMe: true),
        'likedBy': _author(),
      })!;
      expect([ai.mine, ai.author?.displayName, ai.likedByMe, ai.likedBy],
          [false, '小魚', true, null]);

      final broken = <Map<String, Object?>>[
        {..._mine(1, parentKey: _postKey), 'key': _node(1).toUpperCase()},
        {..._mine(1, parentKey: _postKey), 'key': _node(1).substring(2)},
        {..._mine(1, parentKey: _postKey), 'key': '$_postKey#w0.1'},
        {..._mine(1, parentKey: _postKey), 'parentKey': ''},
        {..._mine(1, parentKey: _postKey)}..remove('parentKey'),
        {..._mine(1, parentKey: _postKey), 'mine': 'true'},
        {..._mine(1, parentKey: _postKey), 'body': '  '},
        {..._mine(1, parentKey: _postKey), 'postedAt': 'yesterday'},
        {..._ai(2, parentKey: _node(1)), 'author': null},
      ];
      for (final raw in broken) {
        expect(CircleBranchNode.fromJson(raw), isNull, reason: '$raw');
      }
      expect(CircleBranchNode.fromJson('u:1'), isNull);
    });

    test('分支接不接得上：你的回覆接貼文、全域留言、AI 的回覆；AI 只接你的回覆；接不上的連同底下略過',
        () {
      final commentKeys = {_commentKey(1)};
      final branch = parseCircleBranch(
        [
          _mine(1, parentKey: _postKey), // 回貼文
          _mine(2, parentKey: _commentKey(1)), // 回全域留言
          _ai(3, parentKey: _node(2)), // AI 回你
          _mine(4, parentKey: _node(3)), // 你回 AI
          _ai(5, parentKey: _node(4)), // AI 再回你
          _ai(6, parentKey: _postKey), // AI 直接回貼文：不行
          _ai(7, parentKey: _commentKey(1)), // AI 回全域留言：不行
          _mine(8, parentKey: _node(1)), // 你回你自己：不行
          _mine(9, parentKey: _commentKey(9)), // 回的那則不在這串
          _ai(10, parentKey: _node(9)), // 接在接不上的底下
          _ai(11, parentKey: _node(6)), // 接在不行的底下
          _mine(12, parentKey: _node(13)), // 繞圈
          _ai(13, parentKey: _node(12)),
          {..._mine(1, parentKey: _commentKey(1)), 'body': '重複的鍵'},
          'junk',
        ],
        postKey: _postKey,
        commentKeys: commentKeys,
      );
      expect(
        branch.map((node) => node.key),
        [_node(1), _node(2), _node(3), _node(4), _node(5)],
      );
      expect(branch.first.parentKey, _postKey, reason: '重複的鍵只留第一則');
      expect(branch.first.body, '我的第 1 則');
    });

    test('額度：格式不對就是不知道；用完看重置時刻，過了午夜就不算用完', () {
      final quota = CircleReplyQuota.fromJson(_quota(3))!;
      expect([quota.used, quota.limit, quota.remaining], [3, 10, 7]);
      expect(quota.resetsAt!.isUtc, isTrue);
      for (final raw in <Object?>[
        null,
        'x',
        {'used': -1, 'limit': 10},
        {'used': 1, 'limit': 0},
        {'used': 1.0, 'limit': 10},
        {'used': '1', 'limit': 10},
        {'used': 1},
      ]) {
        expect(CircleReplyQuota.fromJson(raw), isNull, reason: '$raw');
      }
      expect(
        CircleReplyQuota.fromJson({'used': 1, 'limit': 10, 'resetsAt': 'x'})!
            .resetsAt,
        isNull,
      );

      final now = DateTime.utc(2026, 12, 5, 12);
      final reset = DateTime.utc(2026, 12, 5, 16);
      final full = CircleReplyQuota(used: 10, limit: 10, resetsAt: reset);
      expect(full.remaining, 0);
      expect(full.exhaustedAt(now), isTrue);
      expect(full.exhaustedAt(reset), isFalse, reason: '到了重置時刻就等 server 給新的');
      expect(full.exhaustedAt(reset.add(const Duration(minutes: 1))), isFalse);
      expect(
        CircleReplyQuota(used: 9, limit: 10, resetsAt: reset).exhaustedAt(now),
        isFalse,
      );
      expect(
        const CircleReplyQuota(used: 12, limit: 10).exhaustedAt(now),
        isTrue,
        reason: '不知道什麼時候重置：照 server 說的',
      );
      expect(const CircleReplyQuota(used: 12, limit: 10).remaining, 0);
    });

    test('額度合併：同一天取用掉比較多的（一樣多取新的），跨天取比較晚重置的', () {
      final today = DateTime.utc(2026, 12, 5, 16);
      final tomorrow = DateTime.utc(2026, 12, 6, 16);
      final a = CircleReplyQuota(used: 4, limit: 10, resetsAt: today);
      final b = CircleReplyQuota(used: 3, limit: 10, resetsAt: today);
      final plan = CircleReplyQuota(used: 4, limit: 20, resetsAt: today);
      final next = CircleReplyQuota(used: 0, limit: 10, resetsAt: tomorrow);
      expect(CircleReplyQuota.merge(null, a), same(a));
      expect(CircleReplyQuota.merge(a, null), same(a));
      expect(CircleReplyQuota.merge(null, null), isNull);
      expect(CircleReplyQuota.merge(a, b), same(a), reason: '晚到的舊讀取不讓額度倒退');
      expect(CircleReplyQuota.merge(b, a), same(a));
      expect(CircleReplyQuota.merge(a, plan), same(plan), reason: '方案改了上限才跟得上');
      expect(CircleReplyQuota.merge(a, next), same(next));
      expect(CircleReplyQuota.merge(next, a), same(next), reason: '昨天的晚到也不蓋掉今天的');
    });

    test('內文：去掉頭尾空白後 1–140 字（emoji 算一個）；換行與 tab 以外的控制字元、落單的代理字元不收',
        () {
      expect(circleReplyText('  我也排過  '), '我也排過');
      expect(circleReplyText('第一行\n第二行\t完'), '第一行\n第二行\t完');
      expect(circleReplyText(''), isNull);
      expect(circleReplyText(' \n\t '), isNull);
      expect(circleReplyText('好' * 140), '好' * 140);
      expect(circleReplyText('好' * 141), isNull);
      expect(circleReplyText(' ${'好' * 140} '), '好' * 140, reason: '頭尾空白不算');
      expect(circleReplyText('😀' * 140), '😀' * 140, reason: 'emoji 算一個字');
      expect(circleReplyText('😀' * 141), isNull);
      expect(circleReplyLength('  😀好  '), 2);
      for (final bad in [
        '\u0000',
        '\u0007',
        '\u000B',
        '\u000C',
        '\u001B',
        '\u007F',
        '\u0085',
        '\uD83D',
        '\uDE00',
      ]) {
        expect(circleReplyText('好$bad好'), isNull, reason: bad.codeUnits.join());
      }
    });

    test('串詳情：沒帶 myBranch＝空的、額度不知道；帶了卻不是陣列＝整份壞掉；分支照留言接', () {
      final plain = _detail(_thread(comments: [_comment(1)]));
      expect(plain.myBranch, isEmpty);
      expect(plain.quota, isNull);

      expect(
        CircleThreadDetail.fromJson(_thread()..['myBranch'] = {'a': 1}),
        isNull,
        reason: '少了自己的留言會以為沒送出、再送一次（8.5）',
      );

      final detail = CircleThreadDetail.fromJson(
        _thread(
          comments: [_comment(1), _comment(2)],
          myBranch: [
            _mine(1, parentKey: _commentKey(2)),
            _ai(2, parentKey: _node(1)),
            _mine(3, parentKey: _commentKey(5)),
          ],
          quota: _quota(4),
        ),
        likesReadAt: 9,
      )!;
      expect(detail.myBranch.map((n) => n.key), [_node(1), _node(2)]);
      expect(detail.myBranch.map((n) => n.likesReadAt), [9, 9]);
      expect(detail.quota?.used, 4);
    });
  });

  group('API：sendPracticeCircleReply', () {
    const replyId = '0a1b2c3d-0000-4000-8000-000000000001';

    Future<CircleReplyResult> send(_Respond respond) {
      final server = _Server(reply: respond);
      return PracticeChatApiService(invoker: server.invoke)
          .sendPracticeCircleReply(
        replyId: replyId,
        postKey: _postKey,
        parentKey: _commentKey(1),
        body: '我也排過',
      );
    }

    test('送的欄位照規格 7.2', () async {
      final server = _Server();
      await PracticeChatApiService(invoker: server.invoke)
          .sendPracticeCircleReply(
        replyId: replyId,
        postKey: _postKey,
        parentKey: _node(3),
        body: '第一行\n第二行',
      );
      expect(server.replyCalls.single, {
        'mode': 'practice_circle_reply',
        'replyId': replyId,
        'postKey': _postKey,
        'parentKey': _node(3),
        'body': '第一行\n第二行',
      });
    });

    test('各種回應對到結果；額度用完是 200 capped，不是付費牆；任何 429 都不丟例外；'
        '連線出錯與 2xx 看不懂是不確定，server 回錯誤碼才是沒送出（Bruce 2026-12-05）', () async {
      final cases = <(_Respond, CircleReplyStatus)>[
        ((body) => _posted(body, used: 3), CircleReplyStatus.posted),
        (
          (_) => _ok({
                'posted': true,
                'capped': false,
                'replyKey': 'u:00000000-0000-4000-8000-000000000009',
              }),
          CircleReplyStatus.uncertain,
        ),
        (
          (_) => _ok({'posted': true, 'capped': true, 'replyKey': null}),
          CircleReplyStatus.uncertain,
        ),
        ((_) => _capped(), CircleReplyStatus.capped),
        (
          (_) => _ok({'posted': 'yes', 'capped': false}),
          CircleReplyStatus.uncertain,
        ),
        ((_) => _ok({'capped': true}), CircleReplyStatus.uncertain),
        (
          (_) => _ok({'posted': false, 'capped': false}),
          CircleReplyStatus.uncertain,
        ),
        ((_) => _ok('posted'), CircleReplyStatus.uncertain),
        (
          (_) => const PracticeInvokeResponse(status: 204),
          CircleReplyStatus.uncertain,
        ),
        ((_) => _error(404, 'post_not_found'), CircleReplyStatus.notFound),
        ((_) => _error(404, 'parent_not_found'), CircleReplyStatus.notFound),
        (
          (_) => _error(404, 'practice_circle_replies_unavailable'),
          CircleReplyStatus.unavailable,
        ),
        ((_) => _error(409, 'author_muted'), CircleReplyStatus.authorMuted),
        ((_) => _error(409, 'conflict'), CircleReplyStatus.failed),
        ((_) => _error(400, 'invalid_mode'), CircleReplyStatus.unavailable),
        ((_) => _error(400, 'invalid_reply_request'), CircleReplyStatus.invalid),
        (
          (_) => const PracticeInvokeResponse(
                status: 429,
                data: {'code': 'DAILY_LIMIT', 'used': 5, 'limit': 5},
              ),
          CircleReplyStatus.failed,
        ),
        ((_) => _error(500, 'practice_circle_failed'), CircleReplyStatus.failed),
        (
          (_) => const PracticeInvokeResponse(status: 503, data: 'unavailable'),
          CircleReplyStatus.failed,
        ),
        (
          (_) => throw FunctionException(
                status: 500,
                details: {'error': 'practice_circle_failed'},
              ),
          CircleReplyStatus.failed,
        ),
        ((_) => throw StateError('offline'), CircleReplyStatus.uncertain),
        (
          (_) => throw FunctionException(
                status: 429,
                details: {'code': 'DAILY_LIMIT'},
              ),
          CircleReplyStatus.failed,
        ),
      ];
      for (final (respond, status) in cases) {
        final result = await send(respond);
        expect(result.status, status);
      }

      final posted = await send((body) => _posted(body, used: 3));
      expect(posted.replyKey, 'u:$replyId');
      expect(posted.quota?.used, 3);
      final capped = await send((_) => _capped(limit: 5));
      expect([capped.replyKey, capped.quota?.used, capped.quota?.limit],
          [null, 5, 5]);
    });

    test('按 AI 給你的回覆的讚：targetKind 是 reply、帶貼文鍵；留言不帶', () async {
      final server = _Server();
      final api = PracticeChatApiService(invoker: server.invoke);
      await api.setPracticeCircleLike(
        targetKey: _node(2),
        kind: CircleLikeTargetKind.reply,
        liked: true,
        postKey: _postKey,
      );
      await api.setPracticeCircleLike(
        targetKey: _commentKey(1),
        kind: CircleLikeTargetKind.comment,
        liked: true,
        postKey: _postKey,
      );
      expect(server.callsOf('practice_circle_like'), [
        {
          'mode': 'practice_circle_like',
          'targetKey': _node(2),
          'targetKind': 'reply',
          'liked': true,
          'postKey': _postKey,
        },
        {
          'mode': 'practice_circle_like',
          'targetKey': _commentKey(1),
          'targetKind': 'comment',
          'liked': true,
        },
      ]);
    });

    test('讀取交給按讚狀態的：AI 給你的回覆算，你自己的回覆不算（它的讚是 AI 按的）', () {
      final detail = _detail(_thread(
        comments: [_comment(1)],
        myBranch: [
          _mine(1, parentKey: _commentKey(1)),
          _ai(2, parentKey: _node(1), likedByMe: true),
        ],
      ));
      final reads = circleLikeReads(branch: detail.myBranch).toList();
      expect(reads.map((r) => (r.key, r.liked)), [(_node(2), true)]);
    });
  });

  group('留言的狀態', () {
    test('未登入不送、不放進串裡', () async {
      final server = _Server();
      final c = _container(server, owner: Stream<String?>.value(null));
      final notifier = await _ready(c);
      expect(
        notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉'),
        isNull,
      );
      expect(server.replyCalls, isEmpty);
      expect(c.read(practiceCircleRepliesProvider).replies, isEmpty);
    });

    test('樂觀插入：一按就在串裡（送出中）、用小寫 UUID；server 確認後標已送出，額度跟著更新', () async {
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      CircleRepliesState state() => c.read(practiceCircleRepliesProvider);

      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(2)),
      );
      final id = notifier.send(
        postKey: _postKey,
        parentKey: _commentKey(1),
        body: '我也排過',
      )!;
      expect(id, matches(_replyIdPattern));
      final sending = state().replies[id]!;
      expect(sending.status, CircleOutgoingStatus.sending);
      expect(sending.key, 'u:$id');
      expect(state().forPost(_postKey).single.replyId, id);
      expect(state().forPost('c:pb_009:2026-12-05:0'), isEmpty);
      expect(state().effectiveQuota?.used, 3, reason: '路上的先算進去');
      expect(state().quota?.used, 2);

      await pumpEventQueue();
      expect(server.replyCalls.single, {
        'mode': 'practice_circle_reply',
        'replyId': id,
        'postKey': _postKey,
        'parentKey': _commentKey(1),
        'body': '我也排過',
      });

      gate.pending.single.complete(_posted(server.replyCalls.single, used: 3));
      await pumpEventQueue();
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state().quota?.used, 3);
      expect(state().effectiveQuota?.used, 3, reason: 'server 的則數已經含它，不再多算');
    });

    test('沒送出：標原因；能重送的用同一個 replyId 重送；看不到了、靜音、格式不對只能刪掉', () async {
      final responses = <PracticeInvokeResponse>[
        _error(500, 'practice_circle_failed'),
      ];
      final server = _Server(
        reply: (body) =>
            responses.isEmpty ? _posted(body) : responses.removeAt(0),
      );
      final c = _container(server);
      final notifier = await _ready(c);
      CircleRepliesState state() => c.read(practiceCircleRepliesProvider);

      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉')!;
      await pumpEventQueue();
      final failed = state().replies[id]!;
      expect([failed.status, failed.failure, failed.canRetry],
          [CircleOutgoingStatus.failed, CircleReplyStatus.failed, true]);

      notifier.retry(id);
      expect(state().replies[id]!.status, CircleOutgoingStatus.sending);
      await pumpEventQueue();
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(server.replyCalls.map((c) => c['replyId']), [id, id],
          reason: '重送用同一個 id：server 判重，不會多一則、多扣一次');
      expect(server.replyCalls.map((c) => c['body']), ['哈囉', '哈囉']);

      notifier.retry(id);
      notifier.discard(id);
      await pumpEventQueue();
      expect(server.replyCalls, hasLength(2), reason: '送出了的不重送');
      expect(state().replies[id], isNotNull, reason: '送出了的不刪');

      for (final (error, status) in [
        (_error(404, 'post_not_found'), CircleReplyStatus.notFound),
        (_error(409, 'author_muted'), CircleReplyStatus.authorMuted),
        (_error(400, 'invalid_reply_request'), CircleReplyStatus.invalid),
      ]) {
        responses.add(error);
        final other =
            notifier.send(postKey: _postKey, parentKey: _postKey, body: '再一則')!;
        await pumpEventQueue();
        final reply = state().replies[other]!;
        expect([reply.failure, reply.canRetry], [status, false]);
        final before = server.replyCalls.length;
        notifier.retry(other);
        await pumpEventQueue();
        expect(server.replyCalls, hasLength(before));
        notifier.discard(other);
        expect(state().replies[other], isNull);
      }
      expect(state().replies.keys, [id]);
    });

    test('今天用完：沒送出（可以重送，過了午夜就能送），額度換成 server 說的', () async {
      final server = _Server(reply: (_) => _capped());
      final c = _container(server);
      final notifier = await _ready(c);
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉')!;
      await pumpEventQueue();
      final state = c.read(practiceCircleRepliesProvider);
      expect(state.replies[id]!.failure, CircleReplyStatus.capped);
      expect(state.replies[id]!.canRetry, isTrue);
      expect(state.quota!.exhaustedAt(DateTime.now()), isTrue);
    });

    test('逾時當成不確定有沒有送出（Bruce 2026-12-05）；重送用同一個 id', () async {
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server, timeout: const Duration(milliseconds: 20));
      final notifier = await _ready(c);
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉')!;
      await Future<void>.delayed(const Duration(milliseconds: 40));
      final reply = c.read(practiceCircleRepliesProvider).replies[id]!;
      expect([reply.status, reply.failure, reply.canRetry],
          [CircleOutgoingStatus.failed, CircleReplyStatus.uncertain, true]);

      // 逾時的那個回應晚到：不改已經標沒送出的那一則。
      gate.pending.first.complete(_posted(server.replyCalls.first));
      await pumpEventQueue();
      expect(c.read(practiceCircleRepliesProvider).replies[id]!.status,
          CircleOutgoingStatus.failed);

      notifier.retry(id);
      await pumpEventQueue();
      expect(server.replyCalls.map((c) => c['replyId']), [id, id]);
      gate.pending.last.complete(_posted(server.replyCalls.last));
      await pumpEventQueue();
      expect(c.read(practiceCircleRepliesProvider).replies[id]!.status,
          CircleOutgoingStatus.sent);
    });

    test('換帳號：清空；路上的請求回來不寫進新帳號，新帳號自己送的另外算', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      final notifier = await _ready(c);
      CircleRepliesState state() => c.read(practiceCircleRepliesProvider);

      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(9)),
      );
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉')!;
      await pumpEventQueue();

      owner.add('user-2');
      await pumpEventQueue();
      expect(state().owner, 'user-2');
      expect(state().replies, isEmpty);
      expect(state().quota, isNull);

      gate.pending.single.complete(_posted(server.replyCalls.single, used: 10));
      await pumpEventQueue();
      expect(state().replies, isEmpty, reason: '前一個帳號的結果不寫進來');
      expect(state().quota, isNull);

      final mine =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '新帳號')!;
      expect(mine, isNot(id));
      expect(state().replies.keys, [mine]);
      await pumpEventQueue();
      gate.pending.last.complete(_posted(server.replyCalls.last));
      await pumpEventQueue();
      expect(state().replies[mine]!.status, CircleOutgoingStatus.sent);
    });

    test('登出又登入同一個帳號：前一輪路上的請求回來也不寫', () async {
      final owner = StreamController<String?>();
      addTearDown(owner.close);
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server, owner: owner.stream);
      owner.add('user-1');
      final notifier = await _ready(c);
      notifier.send(postKey: _postKey, parentKey: _postKey, body: '哈囉');
      await pumpEventQueue();

      owner.add(null);
      await pumpEventQueue();
      owner.add('user-1');
      await pumpEventQueue();
      gate.pending.single.complete(_posted(server.replyCalls.single));
      await pumpEventQueue();
      expect(c.read(practiceCircleRepliesProvider).replies, isEmpty);
    });

    test('串詳情讀到的額度：別的帳號、沒有帳號、沒有額度都不收；收的跟知道的合在一起', () async {
      final server = _Server();
      final c = _container(server);
      final notifier = await _ready(c);
      CircleReplyQuota? quota() => c.read(practiceCircleRepliesProvider).quota;

      notifier.observeQuota(
        owner: 'user-2',
        quota: CircleReplyQuota.fromJson(_quota(1)),
      );
      notifier.observeQuota(
        owner: null,
        quota: CircleReplyQuota.fromJson(_quota(1)),
      );
      notifier.observeQuota(owner: 'user-1', quota: null);
      expect(quota(), isNull);

      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(5)),
      );
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(3)),
      );
      expect(quota()?.used, 5, reason: '晚到的舊讀取不讓額度倒退');

      // 路上的那幾則算進去，但不超過上限。
      final gate = _Gate();
      server.reply = gate.call;
      for (var i = 0; i < 7; i++) {
        notifier.send(postKey: _postKey, parentKey: _postKey, body: '第 $i 則');
      }
      final effective = c.read(practiceCircleRepliesProvider).effectiveQuota!;
      expect([effective.used, effective.limit, effective.remaining], [10, 10, 0]);
      await pumpEventQueue();
      for (var i = 0; i < gate.pending.length; i++) {
        gate.pending[i].complete(_posted(server.replyCalls[i], used: 6 + i));
      }
      await pumpEventQueue();
      expect(c.read(practiceCircleRepliesProvider).quota?.used, 12,
          reason: 'server 說幾則就是幾則（用掉的只增不減）');
    });

    test('串詳情讀回來時把今天的額度交給回覆框', () async {
      final server = _Server(
        thread: (_) => _ok(_thread(quota: _quota(8))),
      );
      final c = _container(server);
      await _ready(c);
      c.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await c.read(practiceCircleThreadProvider(_postKey).future);
      expect(c.read(practiceCircleRepliesProvider).quota?.used, 8);
    });

    test('分支裡已經讀到的那一則改成送出了：額度不重複算，路上的請求晚回來也不改它（預審 P3）',
        () async {
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      CircleRepliesState state() => c.read(practiceCircleRepliesProvider);
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(8)),
      );
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '第 9 則')!;
      expect(state().effectiveQuota!.used, 9, reason: '8 加路上的 1 則');

      // 別的帳號的讀取不改；沒帶分支的讀取也不改。
      notifier.observeQuota(owner: 'user-2', quota: null, branchKeys: ['u:$id']);
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(8)),
      );
      expect(state().replies[id]!.status, CircleOutgoingStatus.sending);

      // 重整：server 已經寫進去（分支裡有，則數 9 也含它）。
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(9)),
        branchKeys: ['u:$id', _node(7)],
      );
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state().effectiveQuota!.used, 9, reason: '不再多算路上的那一則');

      // 路上的請求晚回來（就算是錯的）也不改它：server 的分支裡已經有了。
      await pumpEventQueue();
      gate.pending.single.complete(_error(500, 'practice_circle_failed'));
      await pumpEventQueue();
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state().quota!.used, 9);
    });

    test('讀到的分支裡有它、則數卻還沒含它：路上的請求晚回來時，帶回的額度照樣合進去（預審第 2 輪 P3）',
        () async {
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server);
      final notifier = await _ready(c);
      CircleRepliesState state() => c.read(practiceCircleRepliesProvider);
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(8)),
      );
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '第 9 則')!;

      // 重整時 server 分開查分支與則數，寫入剛好落在中間：分支裡有它，則數還是 8。
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(8)),
        branchKeys: ['u:$id'],
      );
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state().effectiveQuota!.used, 8);

      // 送出的回應晚回來，帶 used 9：紀錄不動，額度換成 server 新給的。
      await pumpEventQueue();
      gate.pending.single.complete(_posted(server.replyCalls.single, used: 9));
      await pumpEventQueue();
      expect(state().replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state().effectiveQuota!.used, 9, reason: '不會一直少算一則');
    });

    test('逾時的那一則，之後讀到 server 的分支裡有它：改成送出了，不用重送', () async {
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      final c = _container(server, timeout: const Duration(milliseconds: 20));
      final notifier = await _ready(c);
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '慢的那則')!;
      await Future<void>.delayed(const Duration(milliseconds: 40));
      final timedOut = c.read(practiceCircleRepliesProvider).replies[id]!;
      expect([timedOut.status, timedOut.failure, timedOut.canRetry],
          [CircleOutgoingStatus.failed, CircleReplyStatus.uncertain, true]);

      notifier.observeQuota(owner: 'user-1', quota: null, branchKeys: ['u:$id']);
      final found = c.read(practiceCircleRepliesProvider).replies[id]!;
      expect([found.status, found.canRetry], [CircleOutgoingStatus.sent, false]);
      gate.pending.single.complete(_posted(server.replyCalls.single));
      await pumpEventQueue();
    });

    test('串詳情讀回來時：分支裡你的回覆一起交過去（AI 的不算），路上的那一則改成送出了', () async {
      final gate = _Gate();
      String? sentKey;
      final server = _Server(
        reply: gate.call,
        thread: (_) => _ok(_thread(
              myBranch: [
                if (sentKey != null)
                  {..._mine(1, parentKey: _postKey), 'key': sentKey},
                if (sentKey != null) _ai(2, parentKey: sentKey),
              ],
              quota: _quota(9),
            )),
      );
      final c = _container(server);
      final notifier = await _ready(c);
      notifier.observeQuota(
        owner: 'user-1',
        quota: CircleReplyQuota.fromJson(_quota(8)),
      );
      final id =
          notifier.send(postKey: _postKey, parentKey: _postKey, body: '第 9 則')!;
      sentKey = 'u:$id';
      c.listen(practiceCircleThreadProvider(_postKey), (_, __) {});
      await c.read(practiceCircleThreadProvider(_postKey).future);
      final state = c.read(practiceCircleRepliesProvider);
      expect(state.replies[id]!.status, CircleOutgoingStatus.sent);
      expect(state.effectiveQuota!.used, 9);
      gate.pending.single.complete(_posted(server.replyCalls.single, used: 9));
      await pumpEventQueue();
    });
  });

  group('留言樹的排序（Bruce 2026-12-05 選定）', () {
    CircleOutgoingReply outgoing(
      String id, {
      required String parentKey,
      CircleOutgoingStatus status = CircleOutgoingStatus.sending,
    }) =>
        CircleOutgoingReply(
          replyId: id,
          postKey: _postKey,
          parentKey: parentKey,
          body: '剛送的 $id',
          createdAt: DateTime.now().toUtc(),
          status: status,
        );

    // 跟 _node(i) 同一個格式，給這次送出的用。
    String id(int i) => _node(i).substring(2);

    test('你直接回貼文的排最上面，接著是你回過的那幾組，其餘照原本的順序', () {
      final detail = _detail(_thread(
        comments: [
          _comment(1),
          _comment(2),
          _comment(3),
          _comment(4, parentN: 3),
          _comment(5),
        ],
        myBranch: [
          _mine(1, parentKey: _commentKey(5)),
          _mine(2, parentKey: _postKey),
          _ai(3, parentKey: _node(2)),
          _mine(4, parentKey: _commentKey(4)),
          _mine(5, parentKey: _postKey),
        ],
      ));
      final groups = circleCommentGroups(
        detail.comments,
        postKey: _postKey,
        branch: detail.myBranch,
      );
      expect(_shape(groups), [
        _node(2),
        '  ${_node(3)}',
        _node(5),
        _commentKey(3),
        '  ${_commentKey(4)}',
        '  ${_node(4)}',
        _commentKey(5),
        '  ${_node(1)}',
        _commentKey(1),
        _commentKey(2),
      ]);
      expect(groups.map((g) => g.hasBranch),
          [true, true, true, true, false, false]);
      expect(groups.first.root.kind, CircleEntryKind.mine);
      expect(groups.first.replies.single.entry.kind, CircleEntryKind.ai);
    });

    test('這次送出的不換位置：接在它回的那一則底下的最後；新的回貼文排在你原本回貼文的後面', () {
      final detail = _detail(_thread(
        comments: [_comment(1), _comment(2), _comment(3, parentN: 2)],
        myBranch: [_mine(1, parentKey: _postKey)],
      ));
      final groups = circleCommentGroups(
        detail.comments,
        postKey: _postKey,
        branch: detail.myBranch,
        outgoing: [
          outgoing(id(7), parentKey: _commentKey(2)),
          outgoing(id(8), parentKey: _postKey, status: CircleOutgoingStatus.failed),
          outgoing(id(10), parentKey: _commentKey(99)),
        ],
      );
      expect(_shape(groups), [
        _node(1),
        _node(8),
        _commentKey(1),
        _commentKey(2),
        '  ${_commentKey(3)}',
        '  ${_node(7)}',
      ], reason: '第 2 則只有這次送出的：留在原本的位置，下次打開才排上去；'
          '回的那一則不在這串的不顯示');
      expect(groups.map((g) => g.hasBranch), [true, true, false, true],
          reason: '有你參與的那一組一律展開');
    });

    test('server 讀回來的同一則：用 server 的那一則，標已送出；還沒讀回來的照這次送的狀態', () {
      final sent = outgoing(id(1), parentKey: _postKey, status: CircleOutgoingStatus.sent);
      final detail = _detail(_thread(myBranch: [_mine(1, parentKey: _postKey)]));
      final groups = circleCommentGroups(
        detail.comments,
        postKey: _postKey,
        branch: detail.myBranch,
        outgoing: [sent, outgoing(id(2), parentKey: _postKey)],
      );
      expect(_shape(groups), [_node(1), _node(2)]);
      expect(groups[0].root.fromServer, isTrue);
      expect(groups[0].root.body, '我的第 1 則', reason: '用 server 的那一則');
      expect(groups[0].root.sendStatus, CircleOutgoingStatus.sent);
      expect(groups[1].root.fromServer, isFalse);
      expect(groups[1].root.sendStatus, CircleOutgoingStatus.sending);

      final plain = circleCommentGroups(
        detail.comments,
        postKey: _postKey,
        branch: detail.myBranch,
      );
      expect(plain.single.root.sendStatus, isNull, reason: '之前送的：不標狀態');
    });

    test('第三層以後攤平並標回覆對象：回你的寫「回覆 @你」，回 AI 的寫它的名字', () {
      final detail = _detail(_thread(
        comments: [_comment(1, name: '阿凱')],
        myBranch: [
          _mine(1, parentKey: _commentKey(1)),
          _ai(2, parentKey: _node(1), name: '小魚'),
          _mine(3, parentKey: _node(2)),
        ],
      ));
      final rows = circleCommentGroups(
        detail.comments,
        postKey: _postKey,
        branch: detail.myBranch,
      ).single.replies;
      expect(rows.map((r) => (r.entry.displayName, r.depth, r.replyToName)), [
        (kCircleMeName, 1, null),
        ('小魚', 1, kCircleMeName),
        (kCircleMeName, 1, '小魚'),
      ]);
    });
  });

  group('畫面', () {
    late SharedPreferences prefs;

    setUp(() async {
      AiDataSharingConsent.debugUserIdOverride = () => 'user-1';
      SharedPreferences.setMockInitialValues({_consentKey: true});
      prefs = await SharedPreferences.getInstance();
    });

    tearDown(() {
      AiDataSharingConsent.debugUserIdOverride = null;
    });

    Widget app(
      _Server server, {
      Stream<String?>? owner,
      Duration? timeout,
    }) {
      final router = GoRouter(
        initialLocation: circleThreadLocation(_postKey),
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
            (ref) => owner ?? Stream<String?>.value('user-1'),
          ),
          practiceChatApiServiceProvider.overrideWithValue(
            PracticeChatApiService(invoker: server.invoke),
          ),
          if (timeout != null)
            circleReplyRequestTimeoutProvider.overrideWithValue(timeout),
        ],
        child: MaterialApp.router(routerConfig: router),
      );
    }

    /// 讓假 server 的回應（microtask）跑完並畫出來；彈窗的轉場也用固定幾個 frame 跑完。
    Future<void> settle(WidgetTester tester, [int frames = 8]) async {
      for (var i = 0; i < frames; i++) {
        await tester.pump(const Duration(milliseconds: 16));
      }
    }

    final field = find.byKey(CircleReplyComposer.fieldKey);
    final send = find.byKey(CircleReplyComposer.sendKey);

    bool sendEnabled(WidgetTester tester) =>
        tester.widget<IconButton>(send).onPressed != null;

    Color? counterColor(WidgetTester tester) => tester
        .widget<Text>(find.byKey(CircleReplyComposer.counterKey))
        .style
        ?.color;

    Future<void> type(WidgetTester tester, String text) async {
      await tester.enterText(field, text);
      await tester.pump();
    }

    Future<void> tapSend(WidgetTester tester) async {
      await tester.tap(send);
      await settle(tester, 30);
    }

    Finder entry(String key) => find.byKey(ValueKey('circle-comment-$key'));

    /// 先捲到看得到（捲動在下一個 frame 才生效），再點。
    Future<void> tapVisible(WidgetTester tester, Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pump();
      await tester.tap(finder);
      await tester.pump();
    }

    Finder statusOf(String key) =>
        find.byKey(ValueKey('circle-reply-status-$key'));

    /// 名字那一行後面的「送出中…」「已送出」；沒有是 null。
    String? statusText(WidgetTester tester, String key) {
      final finder = statusOf(key);
      if (finder.evaluate().isEmpty) return null;
      return tester.widget<Text>(finder).data;
    }

    testWidgets('server 沒開留言：沒有回覆框，留言也沒有「回覆」', (tester) async {
      final server = _Server(
        thread: (_) => _ok(_thread(replies: false, comments: [_comment(1)])),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.text('第 1 則留言'), findsOneWidget);
      expect(field, findsNothing);
      expect(find.byKey(CircleReplyClosedBar.barKey), findsNothing);
      expect(find.byKey(ValueKey('circle-reply-to-${_commentKey(1)}')),
          findsNothing);
    });

    testWidgets('這則不收留言（超過 7 天、作者被你靜音）：回覆框的位置換成一行字，也沒有「回覆」',
        (tester) async {
      final server = _Server(
        thread: (_) => _ok(_thread(
          post: _post(canReply: false),
          comments: [_comment(1)],
          myBranch: [
            _mine(1, parentKey: _commentKey(1)),
            _ai(2, parentKey: _node(1)),
          ],
        )),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.text(kCircleReplyClosedText), findsOneWidget);
      expect(field, findsNothing);
      expect(find.text('我的第 1 則'), findsOneWidget, reason: '之前的留言照樣看得到');
      expect(find.textContaining('AI 的第 2 則'), findsOneWidget);
      expect(find.text('回覆'), findsNothing);
    });

    testWidgets('回覆框：灰字寫只有你看得到；空白送不出去；快到上限才顯示字數，超過變紅、送不出去',
        (tester) async {
      final server = _Server();
      await tester.pumpWidget(app(server));
      await settle(tester);

      expect(find.text(kCircleReplyHint), findsOneWidget);
      expect(sendEnabled(tester), isFalse);
      await type(tester, '   \n ');
      expect(sendEnabled(tester), isFalse);
      await type(tester, '好' * 119);
      expect(find.byKey(CircleReplyComposer.counterKey), findsNothing);
      await type(tester, '好' * 120);
      expect(find.text('120/140'), findsOneWidget);
      expect(sendEnabled(tester), isTrue);
      expect(counterColor(tester), isNot(AppColors.error));
      await type(tester, '😀' * 141);
      expect(find.text('141/140'), findsOneWidget, reason: 'emoji 算一個字');
      expect(counterColor(tester), AppColors.error);
      expect(sendEnabled(tester), isFalse);
    });

    testWidgets('第一次留言先問同意，用留言自己的字；不同意不送、字留著；同意後送出、清空，之後不再問',
        (tester) async {
      SharedPreferences.setMockInitialValues({});
      final gate = _Gate();
      final server = _Server(reply: gate.call);
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '  我也排過  ');
      await tapSend(tester);
      expect(find.text('資料使用說明'), findsOneWidget);
      expect(find.text(AiDataSharingConsent.circleReplyIntroText), findsOneWidget);
      expect(find.text(AiDataSharingConsent.circleReplyDataDescription),
          findsOneWidget);
      // 彈窗把各功能共用的「用途：」開頭拿掉，放在「VibeSync 如何幫你」底下。
      expect(
        find.text(AiDataSharingConsent.circleReplyPurposeText
            .substring('用途：'.length)),
        findsOneWidget,
      );
      expect(find.text(AiDataSharingConsent.circleReplyProcessingText),
          findsOneWidget);
      expect(find.textContaining('最多 30 天'), findsOneWidget);
      expect(find.textContaining('Anthropic'), findsNothing);
      expect(find.textContaining('為了理解這段互動'), findsNothing,
          reason: '開頭換成留言自己的');

      await tester.tap(find.text('暫不同意'));
      await settle(tester, 30);
      expect(server.replyCalls, isEmpty);
      expect(find.text('  我也排過  '), findsOneWidget, reason: '不同意只是不能留言，字留著');
      expect(sendEnabled(tester), isTrue);

      await tapSend(tester);
      await tester.ensureVisible(find.byType(CheckboxListTile));
      await tester.tap(find.byType(CheckboxListTile));
      await settle(tester);
      await tester.ensureVisible(find.text('同意並繼續'));
      await tester.tap(find.text('同意並繼續'));
      await settle(tester, 30);

      final call = server.replyCalls.single;
      expect(call['parentKey'], _postKey);
      expect(call['body'], '我也排過');
      expect(call['replyId'], matches(_replyIdPattern));
      expect(prefs.getBool(_consentKey), isTrue);
      expect(find.text('  我也排過  '), findsNothing);
      expect(tester.widget<TextField>(field).controller!.text, isEmpty);

      final key = 'u:${call['replyId']}';
      expect(find.text('我也排過'), findsOneWidget);
      expect(statusText(tester, key), '· 送出中…');
      gate.pending.single.complete(_posted(call));
      await settle(tester);
      expect(statusText(tester, key), '· 已送出');

      await type(tester, '再一則');
      await tapSend(tester);
      expect(find.text('資料使用說明'), findsNothing, reason: '同意過就不再問');
      expect(server.replyCalls, hasLength(2));
      gate.pending.last.complete(_posted(server.replyCalls.last));
      await settle(tester);
    });

    testWidgets('別的功能同意過不算：留言自己問一次', (tester) async {
      SharedPreferences.setMockInitialValues({
        '${AiDataSharingConsent.practiceConsentKey}::user-1': true,
        '${AiDataSharingConsent.acceptedKeyForTesting}::user-1': true,
      });
      final server = _Server();
      await tester.pumpWidget(app(server));
      await settle(tester);
      await type(tester, '哈囉');
      await tapSend(tester);
      expect(find.text('資料使用說明'), findsOneWidget);
      expect(server.replyCalls, isEmpty);
    });

    testWidgets('送出：你的回覆出現在最上面（你的頭像、名字寫你）；回覆某一則時接在它底下', (tester) async {
      final server = _Server(
        thread: (_) => _ok(_thread(
          comments: [_comment(1, name: '阿凱'), _comment(2, name: '米米')],
        )),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '先回貼文');
      await tapSend(tester);
      final first = 'u:${server.replyCalls.last['replyId']}';
      expect(server.replyCalls.last['parentKey'], _postKey);
      expect(
        tester.getTopLeft(find.text('先回貼文')).dy,
        lessThan(tester.getTopLeft(find.text('第 1 則留言')).dy),
      );
      expect(
        find.descendant(of: entry(first), matching: find.byKey(const ValueKey('circle-avatar-me'))),
        findsOneWidget,
      );
      expect(find.byKey(ValueKey('circle-reply-to-$first')), findsNothing,
          reason: '你自己的回覆不能再回（7.3）');

      await tapVisible(tester, find.byKey(ValueKey('circle-reply-to-${_commentKey(2)}')));
      expect(find.text('回覆 @米米'), findsOneWidget);
      await type(tester, '回米米');
      await tapSend(tester);
      expect(server.replyCalls.last['parentKey'], _commentKey(2));
      expect(find.text('回覆 @米米'), findsNothing, reason: '送出後改回回貼文');
      expect(
        tester.getTopLeft(find.text('回米米')).dy,
        greaterThan(tester.getTopLeft(find.text('第 2 則留言')).dy),
      );
      expect(
        tester.getTopLeft(find.text('回米米')).dx,
        greaterThan(tester.getTopLeft(find.text('第 2 則留言')).dx),
        reason: '第二層縮排',
      );

      // 選了回覆對象又按 ✕：改回回貼文。
      await tapVisible(tester, find.byKey(ValueKey('circle-reply-to-${_commentKey(1)}')));
      expect(find.text('回覆 @阿凱'), findsOneWidget);
      await tester.tap(find.byKey(CircleReplyComposer.clearTargetKey));
      await tester.pump();
      expect(find.text('回覆 @阿凱'), findsNothing);
      await type(tester, '還是回貼文');
      await tapSend(tester);
      expect(server.replyCalls.last['parentKey'], _postKey);
    });

    testWidgets('沒送出：串裡那一則標原因，重試用同一個 id；刪掉只刪手機上的', (tester) async {
      final responses = <PracticeInvokeResponse>[
        _error(500, 'practice_circle_failed'),
      ];
      final server = _Server(
        reply: (body) =>
            responses.isEmpty ? _posted(body) : responses.removeAt(0),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '連不上的那則');
      await tapSend(tester);
      final id = server.replyCalls.single['replyId'] as String;
      final key = 'u:$id';
      expect(find.text('連不上，沒送出'), findsOneWidget);
      expect(find.byKey(ValueKey('circle-reply-retry-$key')), findsOneWidget);
      expect(statusOf(key), findsNothing);

      final semantics = tester.getSemantics(entry(key)).getSemanticsData();
      expect(semantics.label, contains('連不上，沒送出'));
      expect(
        [
          for (final action in semantics.customSemanticsActionIds ?? const <int>[])
            CustomSemanticsAction.getAction(action)?.label,
        ],
        containsAll(['重新送出', '刪掉這則']),
      );

      await tapVisible(tester, find.byKey(ValueKey('circle-reply-retry-$key')));
      await settle(tester);
      expect(server.replyCalls.map((c) => c['replyId']), [id, id]);
      expect(find.text('連不上，沒送出'), findsNothing);
      expect(statusText(tester, key), '· 已送出');

      responses.add(_error(409, 'author_muted'));
      await type(tester, '靜音的那則');
      await tapSend(tester);
      final muted = 'u:${server.replyCalls.last['replyId']}';
      expect(find.text('你靜音了這個帳號，取消靜音才能留言'), findsOneWidget);
      expect(find.byKey(ValueKey('circle-reply-retry-$muted')), findsNothing,
          reason: '再送也一樣：只能刪掉');
      await tapVisible(
          tester, find.byKey(ValueKey('circle-reply-discard-$muted')));
      await settle(tester);
      expect(find.text('靜音的那則'), findsNothing);
      expect(server.replyCalls, hasLength(3), reason: '刪掉不打 server');
    });

    testWidgets(
        '不確定有沒有送出（連線出錯）：可以重試或刪掉；刪掉後重整，其實送到了的照樣出現，'
        '跟你其他的回覆一樣（Bruce 2026-12-05）', (tester) async {
      var branch = <Object?>[];
      final server = _Server(
        thread: (_) => _ok(_thread(myBranch: branch)),
        reply: (_) => throw StateError('connection closed'),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '斷線的那則');
      await tapSend(tester);
      final id = server.replyCalls.single['replyId'] as String;
      final key = 'u:$id';
      expect(find.text('不確定有沒有送出'), findsOneWidget);
      expect(find.text('連不上，沒送出'), findsNothing);
      expect(find.byKey(ValueKey('circle-reply-retry-$key')), findsOneWidget);
      expect(find.byKey(ValueKey('circle-reply-discard-$key')), findsOneWidget);
      expect(tester.getSemantics(entry(key)).getSemanticsData().label,
          contains('不確定有沒有送出'));

      await tapVisible(tester, find.byKey(ValueKey('circle-reply-retry-$key')));
      await settle(tester);
      expect(server.replyCalls.map((c) => c['replyId']), [id, id],
          reason: '重試用同一個 id：送到過的 server 會判重');
      expect(find.text('不確定有沒有送出'), findsOneWidget, reason: '又斷線：還是不確定');

      // 刪掉只刪手機上的。server 其實寫進去了：重整後照樣出現，不再標「已送出」（那是這次送出、
      // 還留著紀錄的才標），也不會自己重送。
      await tapVisible(
          tester, find.byKey(ValueKey('circle-reply-discard-$key')));
      await settle(tester);
      expect(entry(key), findsNothing);

      branch = [
        {..._mine(1, parentKey: _postKey, body: '斷線的那則'), 'key': key},
      ];
      final refreshing = ProviderScope.containerOf(tester.element(field))
          .read(practiceCircleThreadProvider(_postKey).notifier)
          .refresh();
      await settle(tester);
      await refreshing;
      await settle(tester);
      expect(entry(key), findsOneWidget);
      expect(statusText(tester, key), isNull);
      expect(find.text('不確定有沒有送出'), findsNothing);
      expect(server.replyCalls, hasLength(2));
    });

    testWidgets('額度：剩 2 則以下才提醒（路上的算進去）；用完換成 D8 的字，不跳付費牆', (tester) async {
      final server = _Server(
        thread: (_) => _ok(_thread(quota: _quota(7))),
        reply: (body) => _posted(body, used: 8),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.byKey(CircleReplyComposer.remainingKey), findsNothing);

      await type(tester, '第 8 則');
      await tapSend(tester);
      expect(find.text('今天還能留 2 則'), findsOneWidget);

      server.reply = (body) => _capped();
      await type(tester, '第 9 則');
      await tapSend(tester);
      expect(find.text(kCircleReplyCappedText), findsOneWidget);
      expect(field, findsNothing);
      expect(find.text('今天的回覆次數用完了，沒送出'), findsOneWidget);
      expect(find.textContaining('升級'), findsNothing);
      expect(find.textContaining('方案'), findsNothing);
    });

    testWidgets('打開時已經用完：一開始就是 D8 的字；過了重置時刻的不算用完，也不顯示剩幾則', (tester) async {
      final server = _Server(thread: (_) => _ok(_thread(quota: _quota(10))));
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.text(kCircleReplyCappedText), findsOneWidget);
      expect(field, findsNothing);

      server.thread = (_) => _ok(_thread(
            quota: _quota(
              10,
              resetsAt: DateTime.now().toUtc().subtract(const Duration(minutes: 1)),
            ),
          ));
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.text(kCircleReplyCappedText), findsNothing);
      expect(field, findsOneWidget);
      expect(find.byKey(CircleReplyComposer.remainingKey), findsNothing,
          reason: '前一天的則數：不寫「今天還能留 0 則」（預審 P3）');

      server.thread = (_) => _ok(_thread(
            quota: _quota(
              8,
              resetsAt: DateTime.now().toUtc().subtract(const Duration(minutes: 1)),
            ),
          ));
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(field, findsOneWidget);
      expect(find.byKey(CircleReplyComposer.remainingKey), findsNothing,
          reason: '前一天用了 8 則，今天其實還有 10 則：不寫「還能留 2 則」');
    });

    testWidgets('自動補查（載入優化 PR-4）：讀不到或讀到了，回覆框裡的字與剛送出的留言都留著', (tester) async {
      for (final pure in <_Respond>[
        (_) => _error(500, 'x'),
        (_) => _ok({..._thread(comments: [_comment(1)]), 'readVersion': 2}),
      ]) {
        final server = _Server(
          thread: (_) => _ok({
            ..._thread(post: {
              ..._post(),
              'thread': const {
                'status': 'pending',
                'preview': [],
                'myBranchCount': 0,
              },
            }),
            'readVersion': 2,
            'refreshAfterMs': 4300,
          }),
        )..pure = pure;
        await tester.pumpWidget(app(server));
        await settle(tester);
        await type(tester, '先送出的留言');
        await tapSend(tester);
        await type(tester, '還沒送的字');

        await tester.pump(const Duration(seconds: 5));
        await settle(tester);
        expect(server.callsOf('practice_circle_thread_read'), hasLength(1));
        expect(find.text('先送出的留言'), findsOneWidget);
        expect(tester.widget<TextField>(field).controller!.text, '還沒送的字');
        await tester.pumpWidget(const SizedBox.shrink());
      }
    });

    testWidgets('送出中又重整：server 已經寫進去的那一則不重複算，不會誤顯示用完（預審 P3）',
        (tester) async {
      final gate = _Gate();
      var branch = <Object?>[];
      var used = 8;
      final server = _Server(
        thread: (_) => _ok(_thread(myBranch: branch, quota: _quota(used))),
        reply: gate.call,
      );
      await tester.pumpWidget(app(server));
      await settle(tester);
      expect(find.text('今天還能留 2 則'), findsOneWidget);

      await type(tester, '第 9 則');
      await tapSend(tester);
      expect(find.text('今天還能留 1 則'), findsOneWidget, reason: '路上的算進去');

      final id = server.replyCalls.single['replyId'] as String;
      branch = [
        {..._mine(1, parentKey: _postKey, body: '第 9 則'), 'key': 'u:$id'},
      ];
      used = 9;
      final refreshing = ProviderScope.containerOf(tester.element(field))
          .read(practiceCircleThreadProvider(_postKey).notifier)
          .refresh();
      await settle(tester);
      await refreshing;
      await settle(tester);
      expect(find.text(kCircleReplyCappedText), findsNothing);
      expect(find.text('今天還能留 1 則'), findsOneWidget);
      expect(statusText(tester, 'u:$id'), '· 已送出');

      gate.pending.single.complete(_posted(server.replyCalls.single, used: 9));
      await settle(tester);
      expect(find.text('今天還能留 1 則'), findsOneWidget);
    });

    testWidgets('問同意時出錯：這次當成不同意，字留著、送出鈕恢復，再按一次就送得出去（預審 P3）',
        (tester) async {
      final server = _Server();
      await tester.pumpWidget(app(server));
      await settle(tester);

      AiDataSharingConsent.debugUserIdOverride = () => throw StateError('讀不到');
      await type(tester, '出錯的那則');
      await tapSend(tester);
      expect(tester.takeException(), isNull);
      expect(server.replyCalls, isEmpty);
      expect(find.text('出錯的那則'), findsOneWidget);
      expect(sendEnabled(tester), isTrue);

      AiDataSharingConsent.debugUserIdOverride = () => 'user-1';
      await tapSend(tester);
      expect(server.replyCalls, hasLength(1));
      expect(server.replyCalls.single['body'], '出錯的那則');
    });

    testWidgets('沒送出時念出原因；送出了不念（系統支援念出時，預審 P3）', (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(supportsAnnounce: true);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      final announced = <Object?>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockDecodedMessageHandler<dynamic>(
        SystemChannels.accessibility,
        (message) async {
          final event = message as Map<Object?, Object?>;
          if (event['type'] == 'announce') {
            announced.add((event['data']! as Map<Object?, Object?>)['message']);
          }
          return null;
        },
      );
      addTearDown(() => messenger.setMockDecodedMessageHandler<dynamic>(
            SystemChannels.accessibility,
            null,
          ));
      final responses = <PracticeInvokeResponse>[
        _error(500, 'practice_circle_failed'),
        _error(500, 'practice_circle_failed'),
      ];
      final server = _Server(
        reply: (body) =>
            responses.isEmpty ? _posted(body) : responses.removeAt(0),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '連不上的那則');
      await tapSend(tester);
      expect(announced, ['連不上，沒送出']);

      final key = 'u:${server.replyCalls.single['replyId']}';
      await tapVisible(tester, find.byKey(ValueKey('circle-reply-retry-$key')));
      await settle(tester);
      expect(announced, ['連不上，沒送出', '連不上，沒送出'], reason: '重試又沒送出：再念一次');

      await tapVisible(tester, find.byKey(ValueKey('circle-reply-retry-$key')));
      await settle(tester);
      expect(statusText(tester, key), '· 已送出');
      expect(announced, hasLength(2), reason: '送出了不念');
    });

    testWidgets('系統不支援念出時不念，那一則照樣寫原因（例如較新的 Android，預審第 2 輪 P3）',
        (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(supportsAnnounce: false);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      final announced = <Object?>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockDecodedMessageHandler<dynamic>(
        SystemChannels.accessibility,
        (message) async {
          final event = message as Map<Object?, Object?>;
          if (event['type'] == 'announce') {
            announced.add((event['data']! as Map<Object?, Object?>)['message']);
          }
          return null;
        },
      );
      addTearDown(() => messenger.setMockDecodedMessageHandler<dynamic>(
            SystemChannels.accessibility,
            null,
          ));
      final server =
          _Server(reply: (_) => _error(500, 'practice_circle_failed'));
      await tester.pumpWidget(app(server));
      await settle(tester);

      await type(tester, '連不上的那則');
      await tapSend(tester);
      expect(find.text('連不上，沒送出'), findsOneWidget);
      expect(announced, isEmpty);
    });

    testWidgets('你的分支：有你參與的那一組排到前面、全部展開；AI 給你的回覆可以回、可以按讚（帶貼文鍵）',
        (tester) async {
      final server = _Server(
        thread: (_) => _ok(_thread(
          likes: true,
          comments: [
            _comment(1),
            _comment(2, name: '阿凱'),
            for (var n = 3; n <= 7; n++) _comment(n, parentN: 2),
          ],
          myBranch: [
            _mine(1,
                parentKey: _commentKey(2),
                body: '我也排過',
                likedBy: _author(id: 'pb_012', name: '阿凱')),
            _ai(2, parentKey: _node(1), name: '小魚', body: '你排多久'),
          ],
        )),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      expect(
        tester.getTopLeft(find.text('第 2 則留言')).dy,
        lessThan(tester.getTopLeft(find.text('第 1 則留言')).dy),
      );
      expect(find.textContaining('查看另外'), findsNothing, reason: '有你參與的那一組不收起來');
      expect(find.byKey(ValueKey('circle-reply-liked-by-${_node(1)}')),
          findsOneWidget);
      expect(find.text('阿凱按了讚'), findsOneWidget);
      expect(find.byKey(ValueKey('circle-like-${_node(1)}')), findsNothing,
          reason: '你不能按自己的回覆');
      expect(
        tester.getSemantics(entry(_node(1))).getSemanticsData().label,
        contains('阿凱按了讚'),
      );

      await tapVisible(tester, find.byKey(ValueKey('circle-like-${_node(2)}')));
      await settle(tester);
      expect(server.callsOf('practice_circle_like').single, {
        'mode': 'practice_circle_like',
        'targetKey': _node(2),
        'targetKind': 'reply',
        'liked': true,
        'postKey': _postKey,
      });

      await tapVisible(
          tester, find.byKey(ValueKey('circle-reply-to-${_node(2)}')));
      expect(find.text('回覆 @小魚'), findsOneWidget);
      await type(tester, '四十分鐘');
      await tapSend(tester);
      expect(server.replyCalls.single['parentKey'], _node(2));
      expect(find.text('回覆 @小魚  四十分鐘'), findsOneWidget,
          reason: '第三層以後攤平，標回覆對象');
    });

    testWidgets('送出的當下不換位置：回第 3 則的那一組留在原地，重整後才排到前面', (tester) async {
      var branch = <Object?>[];
      final server = _Server(
        thread: (_) => _ok(_thread(
          comments: [_comment(1), _comment(2), _comment(3)],
          myBranch: branch,
        )),
      );
      await tester.pumpWidget(app(server));
      await settle(tester);

      await tapVisible(tester, find.byKey(ValueKey('circle-reply-to-${_commentKey(3)}')));
      await type(tester, '回第 3 則');
      await tapSend(tester);
      expect(
        tester.getTopLeft(find.text('第 3 則留言')).dy,
        greaterThan(tester.getTopLeft(find.text('第 2 則留言')).dy),
      );

      final id = server.replyCalls.single['replyId'] as String;
      branch = [
        {..._mine(1, parentKey: _commentKey(3), body: '回第 3 則'), 'key': 'u:$id'},
      ];
      final refreshing = ProviderScope.containerOf(tester.element(field))
          .read(practiceCircleThreadProvider(_postKey).notifier)
          .refresh();
      await settle(tester);
      await refreshing;
      await settle(tester);
      expect(
        tester.getTopLeft(find.text('第 3 則留言')).dy,
        lessThan(tester.getTopLeft(find.text('第 1 則留言')).dy),
      );
      expect(find.text('回第 3 則'), findsOneWidget, reason: 'server 讀回來的同一則不重複');
      expect(statusText(tester, 'u:$id'), '· 已送出');
    });

    testWidgets('換帳號：框裡的字、回覆對象、前一個帳號送的都清掉', (tester) async {
      final owner = StreamController<String?>.broadcast();
      addTearDown(owner.close);
      final server = _Server(
        thread: (_) => _ok(_thread(comments: [_comment(1, name: '阿凱')])),
      );
      await tester.pumpWidget(app(server, owner: owner.stream));
      owner.add('user-1');
      await settle(tester);

      await type(tester, '前一個帳號送的');
      await tapSend(tester);
      expect(find.text('前一個帳號送的'), findsOneWidget);
      await tapVisible(tester, find.byKey(ValueKey('circle-reply-to-${_commentKey(1)}')));
      await type(tester, '還沒送的字');

      owner.add('user-2');
      await settle(tester, 12);
      expect(find.text('前一個帳號送的'), findsNothing);
      expect(find.text('還沒送的字'), findsNothing);
      expect(find.text('回覆 @阿凱'), findsNothing);
    });
  });
}
