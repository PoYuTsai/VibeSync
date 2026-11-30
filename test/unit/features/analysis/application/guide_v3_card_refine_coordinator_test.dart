// 任務卡「再調一下」的協調器（#128 規格 3.2–3.7）：同卡排隊與重讀次數、先記再給、三種結果（一定沒算／可能已計次／
// 確認已計次）與查回、放棄、帳號核對、剩餘次數照回應那一組更新、錯誤代碼的文案。
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/application/analysis_run_preparer.dart';
import 'package:vibesync/features/analysis/application/guide_v3_card_refine_coordinator.dart';
import 'package:vibesync/features/analysis/application/guide_v3_refine_session.dart';
import 'package:vibesync/features/analysis/application/ports/guide_v3_card_refine_port.dart';
import 'package:vibesync/features/analysis/application/ports/guide_v3_refine_send_port.dart';
import 'package:vibesync/features/analysis/application/ports/reply_refine_draft_port.dart';
import 'package:vibesync/features/analysis/data/services/guide_v3_card_refine_store.dart';
import 'package:vibesync/features/analysis/domain/entities/analysis_models.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_record.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';

const _owner = '11111111-1111-4111-8111-111111111111';
const _other = '22222222-2222-4222-8222-222222222222';

const _identity = GuideV3CardIdentity(
  ownerUserId: _owner,
  conversationId: 'conv-1',
  runId: 'run-1',
  slot: 1,
  task: 'push',
);

const _spec = GuideV3RefineSpec(
  task: 'push',
  voice: 'default',
  method: 'reaction',
  questionBudget: 1,
  questionCount: 1,
);

const _operation = GuideV3RefineOperation(
  startText: '週六要不要一起去？',
  instruction: '先不約',
  quick: GuideV3RefineQuick.noInvite,
  spec: _spec,
  anchorText: '週六要不要一起去？',
);

final _now = DateTime.utc(2026, 11, 30, 3);

final _context = AuxiliaryAnalysisContext(
  requestMessages: [
    Message(
      id: '1',
      content: '那家拉麵好想吃',
      isFromMe: false,
      timestamp: DateTime(2026, 11, 30, 12),
    ),
  ],
  conversationSummary: '摘要',
  partnerSummary: null,
  effectiveStyleContext: null,
  knownContactName: '小美',
);

Map<String, dynamic> _successBody(
  String text, {
  int? remaining = 7,
  String? day = '2026-11-30',
  bool checked = true,
  bool replay = false,
}) =>
    {
      'optimizedMessage': {'original': '', 'optimized': text, 'reason': ''},
      if (checked) 'guideV3CardChecked': true,
      'usage': replay
          ? {'quotaReason': 'optimize_message_idempotent_replay'}
          : {
              'quotaReason': 'refine_free_daily',
              if (remaining != null) 'refineFreeRemaining': remaining,
              if (day != null) 'refineFreeDayUtc': day,
            },
    };

GuideV3RefineHttpSuccess _success(
  String text, {
  int? remaining = 7,
  String? day = '2026-11-30',
  bool checked = true,
  bool replay = false,
}) {
  final body = _successBody(
    text,
    remaining: remaining,
    day: day,
    checked: checked,
    replay: replay,
  );
  return GuideV3RefineHttpSuccess(
    body: body,
    result: AnalysisResult.fromJson(body),
  );
}

GuideV3RefineHttpRejected _rejected(
  int status,
  String code, {
  Map<String, dynamic> extra = const {},
  bool sentBefore = false,
}) =>
    GuideV3RefineHttpRejected(
      status: status,
      code: code,
      message: '伺服器的字',
      body: {'code': code, ...extra},
      sentBefore: sentBefore,
    );

/// 包住 InMemory 那一份，可以讓某一步寫不進去。
class _Records implements GuideV3CardRefinePort {
  _Records({DateTime Function()? now})
      : inner = InMemoryGuideV3CardRefineStore(now: now ?? () => _now);

  final InMemoryGuideV3CardRefineStore inner;
  final calls = <String>[];
  bool failRecord = false;
  bool failSavePending = false;
  bool failLoad = false;

  /// 計數寫進去之後 App 馬上被關掉：之後的寫入都不會落地。
  bool dieAfterRecord = false;
  bool _dead = false;

  void _checkAlive(String step) {
    if (_dead) throw StateError('app killed before $step');
  }

  /// 讀紀錄的時候發生的事（例如登出清掉了本機資料）。
  void Function()? onLoad;

  @override
  Future<GuideV3CardRefineRecord?> load(GuideV3CardIdentity identity) {
    calls.add('load');
    onLoad?.call();
    if (failLoad) throw StateError('load');
    return inner.load(identity);
  }

  @override
  Future<void> recordSuccess(
    GuideV3CardIdentity identity,
    String requestId, {
    GuideV3RefinePending? keepPending,
  }) async {
    calls.add(
      keepPending == null
          ? 'record:$requestId'
          : 'record+pending:$requestId/${keepPending.requestId}',
    );
    _checkAlive('record');
    if (failRecord) throw StateError('record');
    await inner.recordSuccess(identity, requestId, keepPending: keepPending);
    if (dieAfterRecord) _dead = true;
  }

  @override
  Future<void> setEffectiveTask(
    GuideV3CardIdentity identity,
    String effectiveTask,
  ) async {
    calls.add('effective:$effectiveTask');
    _checkAlive('effective');
    await inner.setEffectiveTask(identity, effectiveTask);
  }

  @override
  Future<void> savePending(
    GuideV3CardIdentity identity,
    GuideV3RefinePending pending,
  ) async {
    calls.add('savePending:${pending.requestId}');
    _checkAlive('savePending');
    if (failSavePending) throw StateError('savePending');
    await inner.savePending(identity, pending);
  }

  @override
  Future<void> clearPending(
    GuideV3CardIdentity identity,
    String requestId,
  ) async {
    calls.add('clearPending:$requestId');
    _checkAlive('clearPending');
    await inner.clearPending(identity, requestId);
  }
}

class _Drafts implements ReplyRefineDraftPort {
  final saves = <Map<String, Object?>>[];
  void Function()? onSave;

  /// 存草稿的時候（寫進去或失敗之前）發生的事。
  void Function()? whileSaving;
  bool failSave = false;

  @override
  Future<ReplyRefineDraftSnapshot?> loadFor({
    required String ownerUserId,
    required String originText,
    String? scope,
  }) async {
    for (final save in saves.reversed) {
      if (save['owner'] == ownerUserId &&
          save['origin'] == originText &&
          save['scope'] == scope) {
        return ReplyRefineDraftSnapshot(
          refinedText: save['text'] as String,
          requestId: save['requestId'] as String?,
          effectiveTask: save['effectiveTask'] as String?,
        );
      }
    }
    return null;
  }

  @override
  Future<void> save({
    required String ownerUserId,
    required String originText,
    required String refinedText,
    String? requestId,
    String? scope,
    String? effectiveTask,
  }) async {
    whileSaving?.call();
    if (failSave) throw StateError('draft save');
    saves.add({
      'owner': ownerUserId,
      'origin': originText,
      'text': refinedText,
      'requestId': requestId,
      'scope': scope,
      'effectiveTask': effectiveTask,
    });
    onSave?.call();
  }
}

class _Harness {
  /// [records]、[drafts] 傳進來＝同一份本機儲存（模擬 App 重開：新的協調器與共用狀態，Hive 照舊）。
  _Harness(
    List<GuideV3RefineHttpOutcome Function()> outcomes, {
    _Records? records,
    _Drafts? drafts,
  })  : _outcomes = outcomes,
        records = records ?? _Records(),
        drafts = drafts ?? _Drafts();

  final List<GuideV3RefineHttpOutcome Function()> _outcomes;
  final _Records records;
  final _Drafts drafts;
  late final session = GuideV3RefineSession(now: () => clock);

  /// 協調器與共用狀態看的時鐘（可以往後撥）。
  DateTime clock = _now;
  final requests = <GuideV3RefineRequest>[];
  final events = <String>[];
  String? currentUser = _owner;
  var nextId = 0;

  /// 本機資料的世代（`StorageService.localDataEpoch`）。
  var epoch = 0;

  /// 登出（帳號變成沒有）或刪帳號（帳號還在、資料先清）：一開始就換世代，再清掉任務卡紀錄。
  void clearLocalData({required bool signOut}) {
    epoch++;
    records.inner.records.clear();
    if (signOut) currentUser = null;
  }

  /// 每一筆送出前可以先等這個（測排隊）。
  Completer<void>? gate;

  late final coordinator = GuideV3CardRefineCoordinator(
    records: records,
    drafts: drafts,
    send: (request, {stillWanted}) async {
      requests.add(request);
      events.add('send:${request.requestId}');
      final waitFor = gate;
      if (waitFor != null) await waitFor.future;
      return _outcomes.removeAt(0)();
    },
    session: session,
    newRequestId: () => 'req-${++nextId}',
    currentUserId: () => currentUser,
    localDataEpoch: () => epoch,
    now: () => clock,
  );

  Future<GuideV3CardRefineOutcome> refine({
    GuideV3RefineOperation operation = _operation,
    AuxiliaryAnalysisContext? context,
    bool Function()? isStillCurrent,
    bool Function()? isPanelOpen,
  }) =>
      coordinator.refine(
        identity: _identity,
        operation: operation,
        context: context ?? _context,
        sessionContext: null,
        isStillCurrent: isStillCurrent ?? () => true,
        isPanelOpen: isPanelOpen ?? () => true,
      );

  Future<GuideV3CardRefineOutcome> resume() => coordinator.resumePending(
        identity: _identity,
        isStillCurrent: () => true,
        isPanelOpen: () => true,
      );
}

GuideV3CardRefineStopped _stopped(GuideV3CardRefineOutcome outcome) {
  expect(outcome, isA<GuideV3CardRefineStopped>());
  return outcome as GuideV3CardRefineStopped;
}

void main() {
  test('成功：新的 requestId、按下去的帳號、完整操作；先存待確認再送，存好結果、記好計數後才交出，次數照回應那一組', () async {
    final h = _Harness([() => _success('那家我也一直想吃\n下次一起')]);
    h.drafts.onSave = () => h.records.calls.add('draft');
    final outcome = await h.refine();
    expect(outcome, isA<GuideV3CardRefineDelivered>());
    final delivered = outcome as GuideV3CardRefineDelivered;
    expect(delivered.text, '那家我也一直想吃\n下次一起');
    expect(delivered.requestId, 'req-1');
    expect(delivered.counted, isTrue);
    expect(delivered.card.used, 1);
    expect(delivered.card.remaining, 2);
    // 按過「先不約」的那一版，有效任務是接住。
    expect(delivered.effectiveTask, 'accept');

    final request = h.requests.single;
    expect(request.requestId, 'req-1');
    expect(request.expectedUserId, _owner);
    expect(request.userDraft, _operation.startText);
    expect(request.refineInstruction, '先不約');
    expect(request.quick, GuideV3RefineQuick.noInvite);
    expect(request.spec, _spec);
    expect(request.anchorText, _operation.anchorText);
    // 背景資料是這一次的快照（待確認存同一份，查回原樣重送）。
    expect(
      request.context.toJson(),
      GuideV3CardRefineCoordinator.contextSnapshot(_context, null).toJson(),
    );
    expect(request.context.messages.single.content, '那家拉麵好想吃');
    expect(request.context.conversationSummary, '摘要');
    expect(request.context.knownContactName, '小美');

    // 先存結果（草稿）才記計數、清待確認（程式主審第 1 輪 P2-1）。
    expect(h.records.calls, [
      'load',
      'savePending:req-1',
      'draft',
      'record:req-1',
    ]);
    final draft = h.drafts.saves.single;
    expect(draft['owner'], _owner);
    expect(draft['origin'], _operation.anchorText);
    expect(draft['text'], '那家我也一直想吃\n下次一起');
    expect(draft['requestId'], 'req-1');
    expect(draft['effectiveTask'], 'accept');
    expect(
      draft['scope'],
      GuideV3CardRefineCoordinator.draftScope(_identity, _spec),
    );

    final record = await h.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending, isNull);
    expect(
        h.session.allowanceFor(_owner).kind, GuideV3RefineAllowanceKind.known);
    expect(h.session.allowanceFor(_owner).remaining, 7);
  });

  test('草稿分區：卡片身分＋出卡的卡片規格（有效任務變了也同一區），跟一般微調、舊格式分開', () {
    final base = GuideV3CardRefineCoordinator.draftScope(_identity, _spec);
    expect(
      GuideV3CardRefineCoordinator.draftScope(
        _identity,
        _spec.withEffectiveTask('accept'),
      ),
      base,
    );
    expect(
      GuideV3CardRefineCoordinator.draftScope(
        const GuideV3CardIdentity(
          ownerUserId: _owner,
          conversationId: 'conv-1',
          runId: 'run-1',
          slot: 2,
          task: 'push',
        ),
        _spec,
      ),
      isNot(base),
    );
    expect(base, isNot(startsWith('guide_v3:')));
  });

  test('拆則跟伺服器同一套：字面 \\n、CRLF、空行都拆成一則一行', () async {
    final h = _Harness([() => _success('第一則\\n第二則\r\n\r\n第三則')]);
    final delivered = await h.refine() as GuideV3CardRefineDelivered;
    expect(delivered.text, '第一則\n第二則\n第三則');
  });

  test('先記再給：計數寫不進去照樣交出，但這張卡這次開 App 期間當成用完，下一次不送', () async {
    final h = _Harness([() => _success('那家我也一直想吃')]);
    h.records.failRecord = true;
    final delivered = await h.refine() as GuideV3CardRefineDelivered;
    expect(delivered.counted, isFalse);
    expect(delivered.card.exhausted, isTrue);
    expect(h.session.isMarkedExhausted(_identity.key), isTrue);
    // 計數寫不進去時待確認留在原處（結果草稿已經存了；App 重開之後還能查回，見下面那條）。
    expect(
        (await h.records.inner.load(_identity))?.pending?.requestId, 'req-1');
    expect(h.drafts.saves, hasLength(1));

    final again = _stopped(await h.refine());
    expect(again.reason, GuideV3CardRefineStop.cardExhausted);
    expect(again.message, '這張卡調過 3 次了，挑一版送出，或換一張卡試試');
    expect(h.requests, hasLength(1));
  });

  test('每張卡 3 次：成功 3 次後不送；同一個 requestId 只算一次', () async {
    final h = _Harness([
      () => _success('一'),
      () => _success('二'),
      () => _success('三'),
    ]);
    for (var i = 0; i < 3; i++) {
      expect(await h.refine(), isA<GuideV3CardRefineDelivered>());
    }
    final state = await h.coordinator.loadCard(_identity);
    expect(state.used, 3);
    expect(state.remaining, 0);
    expect(state.exhausted, isTrue);
    expect(
        _stopped(await h.refine()).reason, GuideV3CardRefineStop.cardExhausted);
    expect(h.requests, hasLength(3));
    expect(h.requests.map((r) => r.requestId).toSet(), hasLength(3));
  });

  test('同一張卡排隊：兩個面板同時送只有一筆在送；舊的完成第 3 次之後，等著的那一筆重讀到 3 次就不送', () async {
    final h = _Harness([
      () => _success('一'),
      () => _success('二'),
      () => _success('三'),
    ]);
    await h.refine();
    await h.refine();
    h.gate = Completer<void>();
    final first = h.refine();
    final second = h.refine();
    await Future<void>.delayed(Duration.zero);
    expect(h.session.isBusy(_identity.key), isTrue);
    // 第二筆在門外等，還沒送。
    expect(h.requests, hasLength(3));
    h.gate!.complete();
    expect(await first, isA<GuideV3CardRefineDelivered>());
    expect(_stopped(await second).reason, GuideV3CardRefineStop.cardExhausted);
    expect(h.requests, hasLength(3));
    expect(h.session.isBusy(_identity.key), isFalse);
  });

  test('關掉面板那一筆照樣做完：記好計數、存好草稿，但不更新今天的次數（改成送出後更新）', () async {
    final h = _Harness([() => _success('那家我也一直想吃', remaining: 3)]);
    final outcome = await h.refine(isPanelOpen: () => false);
    expect(outcome, isA<GuideV3CardRefineDelivered>());
    expect((await h.records.inner.load(_identity))!.succeeded, ['req-1']);
    expect(h.drafts.saves, hasLength(1));
    expect(
      h.session.allowanceFor(_owner).kind,
      GuideV3RefineAllowanceKind.pending,
    );
  });

  test('回程換帳號：不交給畫面、不記計數、不更新次數，待確認留著（原帳號回來還能查回）', () async {
    final h = _Harness([
      () {
        return _success('那家我也一直想吃');
      },
    ]);
    // 送出的當下才換帳號（傳輸已經核對過）。
    final coordinator = GuideV3CardRefineCoordinator(
      records: h.records,
      drafts: h.drafts,
      send: (request, {stillWanted}) async {
        h.currentUser = _other;
        return _success('那家我也一直想吃');
      },
      session: h.session,
      newRequestId: () => 'req-x',
      currentUserId: () => h.currentUser,
      now: () => _now,
    );
    final outcome = _stopped(await coordinator.refine(
      identity: _identity,
      operation: _operation,
      context: _context,
      sessionContext: null,
      isStillCurrent: () => true,
      isPanelOpen: () => true,
    ));
    expect(outcome.reason, GuideV3CardRefineStop.accountChanged);
    expect(outcome.message, '帳號已切換，已停止重送。');
    final record = await h.records.inner.load(_identity);
    expect(record!.succeeded, isEmpty);
    expect(record.pending?.requestId, 'req-x');
    expect(h.drafts.saves, isEmpty);
    expect(
      h.session.allowanceFor(_owner).kind,
      isNot(GuideV3RefineAllowanceKind.known),
    );
  });

  test(
      '存草稿時換帳號：草稿存在原帳號名下，但不記計數、不交給畫面、不更新次數；待確認留著，原帳號回來還能查回（規格 3.4、程式主審第 2 輪 P2-3）',
      () async {
    final h = _Harness([
      () => _success('那家我也一直想吃'),
      () => _success('那家我也一直想吃', replay: true),
    ]);
    h.drafts.onSave = () => h.currentUser = _other;
    final outcome = _stopped(await h.refine());
    expect(outcome.reason, GuideV3CardRefineStop.accountChanged);
    var record = (await h.records.inner.load(_identity))!;
    expect(record.succeeded, isEmpty);
    expect(record.pending?.requestId, 'req-1');
    expect(h.records.calls, ['load', 'savePending:req-1']);
    expect(h.drafts.saves.single['owner'], _owner);
    expect(
      h.session.allowanceFor(_owner).kind,
      GuideV3RefineAllowanceKind.pending,
    );

    // 真的切回原帳號查回（#136 程式主審第 1 輪的殘餘風險）：同一個 requestId、伺服器重播，這張卡只算一次。
    h.drafts.onSave = null;
    h.currentUser = _owner;
    final resumed = await h.resume() as GuideV3CardRefineDelivered;
    expect(resumed.requestId, 'req-1');
    expect(h.requests.map((request) => request.requestId), ['req-1', 'req-1']);
    expect(resumed.card.used, 1);
    record = (await h.records.inner.load(_identity))!;
    expect(record.succeeded, ['req-1']);
    expect(record.pending, isNull);
  });

  test(
      '等草稿時登出或刪帳號清掉了本機資料、接著草稿寫不進去：不記計數、不把待確認和背景資料寫回去，記憶體也不留，不交給畫面（程式主審第 2 輪 P2-3）',
      () async {
    for (final signOut in [true, false]) {
      final h = _Harness([() => _success('那家我也一直想吃')]);
      h.drafts.whileSaving = () => h.clearLocalData(signOut: signOut);
      h.drafts.failSave = true;
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, GuideV3CardRefineStop.accountChanged,
          reason: 'signOut=$signOut');
      // 清掉之後沒有任何寫入：沒有計數、沒有待確認（背景資料）被寫回去。
      expect(h.records.inner.records, isEmpty, reason: 'signOut=$signOut');
      expect(h.records.calls, ['load', 'savePending:req-1'],
          reason: 'signOut=$signOut');
      expect(h.drafts.saves, isEmpty, reason: 'signOut=$signOut');
      expect((await h.coordinator.loadCard(_identity)).pending, isNull,
          reason: 'signOut=$signOut');
      expect(
        h.session.allowanceFor(_owner).kind,
        GuideV3RefineAllowanceKind.pending,
        reason: 'signOut=$signOut',
      );
    }
  });

  test('存草稿的時候刪帳號清掉了本機資料（草稿已經寫出去）：之後不記計數、不交給畫面（程式主審第 2 輪 P2-3）', () async {
    final h = _Harness([() => _success('那家我也一直想吃')]);
    h.drafts.whileSaving = () => h.clearLocalData(signOut: false);
    final outcome = _stopped(await h.refine());
    expect(outcome.reason, GuideV3CardRefineStop.accountChanged);
    expect(h.records.inner.records, isEmpty);
    expect(h.records.calls, ['load', 'savePending:req-1']);
  });

  test(
      '同一張卡兩筆排隊，清理之後才放行第一筆（刪帳號：帳號還在）：第一筆回來被擋，第二筆進門就停，沒有送出、沒有存待確認（#136 程式主審第 1 輪 P2-1）',
      () async {
    final h = _Harness([
      () => _success('第一筆'),
      () => _success('第二筆'),
    ]);
    h.gate = Completer<void>();
    final first = h.refine();
    await Future<void>.delayed(Duration.zero);
    expect(h.requests, hasLength(1));
    // 第二筆帶著清理前的背景資料排隊。
    final second = h.refine();
    await Future<void>.delayed(Duration.zero);
    expect(h.session.isBusy(_identity.key), isTrue);

    h.clearLocalData(signOut: false);
    h.gate!.complete();

    expect(_stopped(await first).reason, GuideV3CardRefineStop.accountChanged);
    final queued = _stopped(await second);
    expect(queued.reason, GuideV3CardRefineStop.accountChanged);
    expect(queued.message, '帳號已切換，這次沒有送出，不會用掉免費次數。');
    expect(h.requests, hasLength(1));
    expect(h.records.calls, ['load', 'savePending:req-1']);
    expect(h.records.inner.records, isEmpty);
    expect((await h.coordinator.loadCard(_identity)).pending, isNull);
  });

  test('讀紀錄的時候本機資料被清掉了：不送、不存待確認（程式主審第 2 輪 P2-3）', () async {
    for (final signOut in [true, false]) {
      final h = _Harness([() => _success('x')]);
      var cleared = false;
      h.records.onLoad = () {
        if (cleared) return;
        cleared = true;
        h.clearLocalData(signOut: signOut);
      };
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, GuideV3CardRefineStop.accountChanged,
          reason: 'signOut=$signOut');
      expect(outcome.message, '帳號已切換，這次沒有送出，不會用掉免費次數。',
          reason: 'signOut=$signOut');
      expect(h.requests, isEmpty, reason: 'signOut=$signOut');
      expect(h.records.calls, ['load'], reason: 'signOut=$signOut');
      expect(h.records.inner.records, isEmpty, reason: 'signOut=$signOut');
    }
  });

  test('送出後、回應前本機資料被清掉了：被擋也不清待確認（清也是寫入，會把紀錄寫回去）（程式主審第 2 輪 P2-3）', () async {
    final h = _Harness([() => _rejected(400, 'INVALID_GUIDE_V3_CARD')]);
    h.gate = Completer<void>();
    final running = h.refine();
    await Future<void>.delayed(Duration.zero);
    expect(h.requests, hasLength(1));
    h.clearLocalData(signOut: false);
    h.gate!.complete();
    await running;
    expect(h.records.calls, ['load', 'savePending:req-1']);
    expect(h.records.inner.records, isEmpty);
  });

  test('Hive 寫不進去、記在記憶體的待確認：本機資料被清掉之後（世代變了）就不算（程式主審第 2 輪 P2-3）', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
    ]);
    h.records.failSavePending = true;
    await h.refine();
    expect(
        (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1');
    h.clearLocalData(signOut: false);
    expect((await h.coordinator.loadCard(_identity)).pending, isNull);
  });

  test('一開始就不是原帳號：不送（一次都沒送出）', () async {
    final h = _Harness([() => _success('x')]);
    h.currentUser = _other;
    final outcome = _stopped(await h.refine());
    expect(outcome.reason, GuideV3CardRefineStop.accountChanged);
    expect(outcome.message, '帳號已切換，這次沒有送出，不會用掉免費次數。');
    expect(h.requests, isEmpty);
  });

  test('分析結果已經不在（重新分析開始）：不送、不顯示', () async {
    final h = _Harness([() => _success('x')]);
    final outcome = _stopped(await h.refine(isStillCurrent: () => false));
    expect(outcome.reason, GuideV3CardRefineStop.cancelled);
    expect(h.requests, isEmpty);
  });

  test('可能已計次：待確認留著；查回用同一個 requestId、同一份操作；伺服器重播後每張卡只算一次、次數不改', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => _success('那家我也一直想吃', replay: true),
    ]);
    h.session.endSend(_owner, remaining: 5, dayUtc: '2026-11-30');
    final first = _stopped(await h.refine());
    expect(first.reason, GuideV3CardRefineStop.maybeCounted);
    expect(first.message, '上一次的調整沒有拿到結果，可能已經算過 1 次免費。');
    final state = await h.coordinator.loadCard(_identity);
    expect(state.pending?.requestId, 'req-1');
    expect(state.pending?.operation, _operation);
    expect(
      h.session.allowanceFor(_owner).kind,
      GuideV3RefineAllowanceKind.pending,
    );

    // 有待確認時，一般的送出不送，先選查回或放棄。
    final blocked = _stopped(await h.refine(
      operation: const GuideV3RefineOperation(
        startText: '週六要不要一起去？',
        instruction: '短一點',
        quick: GuideV3RefineQuick.shorter,
        spec: _spec,
        anchorText: '週六要不要一起去？',
      ),
    ));
    expect(blocked.reason, GuideV3CardRefineStop.pendingExists);
    expect(h.requests, hasLength(1));

    // 別的卡成功帶回了新的一組（今天還有 5 次）。
    h.session.endSend(_owner, remaining: 5, dayUtc: '2026-11-30');

    final resumed = await h.resume() as GuideV3CardRefineDelivered;
    expect(h.requests, hasLength(2));
    expect(h.requests.last.requestId, 'req-1');
    expect(h.requests.last.refineInstruction, '先不約');
    expect(h.requests.last.quick, GuideV3RefineQuick.noInvite);
    expect(resumed.requestId, 'req-1');
    expect(resumed.card.used, 1);
    final record = await h.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending, isNull);
    // 重播不改次數：還是 5（不會變成送出後更新）。
    expect(h.session.allowanceFor(_owner).remaining, 5);
  });

  test('查回時還在處理：提示改成「還在處理，請稍後再查」，待確認留著', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => const GuideV3RefineHttpUncertain(
            lastCode: 'GUIDE_V3_REFINE_SETTLING',
          ),
    ]);
    await h.refine();
    final resumed = _stopped(await h.resume());
    expect(resumed.reason, GuideV3CardRefineStop.maybeCounted);
    expect(resumed.message, '還在處理，請稍後再查');
    expect(
        (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1');
  });

  test('查回時伺服器說確認已計次：文案、清掉待確認、不記計數、次數改成送出後更新', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => _rejected(409, 'GUIDE_V3_REFINE_CLAIM_ORPHANED', sentBefore: false),
    ]);
    await h.refine();
    final resumed = _stopped(await h.resume());
    expect(resumed.reason, GuideV3CardRefineStop.confirmedCounted);
    expect(
      resumed.message,
      '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。',
    );
    final state = await h.coordinator.loadCard(_identity);
    expect(state.pending, isNull);
    expect(state.used, 0);
    expect(
      h.session.allowanceFor(_owner).kind,
      GuideV3RefineAllowanceKind.pending,
    );
  });

  test('放棄，重新調：清掉待確認；下一次用新的 requestId', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => _success('那家我也一直想吃'),
    ]);
    await h.refine();
    await h.coordinator.abandonPending(_identity, 'req-1');
    expect((await h.coordinator.loadCard(_identity)).pending, isNull);
    final next = await h.refine() as GuideV3CardRefineDelivered;
    expect(next.requestId, 'req-2');
  });

  test('查回時沒網路：待確認留著（還沒有答案）；一般送出沒網路：清掉、不顯示提示、次數不變', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => const GuideV3RefineHttpNotSent(code: 'NETWORK_ERROR'),
    ]);
    await h.refine();
    final resumed = _stopped(await h.resume());
    expect(resumed.message, '沒有連上網路，這次沒有送出。');
    expect(
        (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1');

    final fresh = _Harness([
      () => const GuideV3RefineHttpNotSent(code: 'NETWORK_ERROR'),
    ]);
    fresh.session.endSend(_owner, remaining: 5, dayUtc: '2026-11-30');
    final outcome = _stopped(await fresh.refine());
    expect(outcome.reason, GuideV3CardRefineStop.failed);
    expect(outcome.message, '沒有連上網路，這次沒有送出。');
    expect((await fresh.coordinator.loadCard(_identity)).pending, isNull);
    expect(fresh.session.allowanceFor(_owner).remaining, 5);
  });

  test('待確認寫不進 Hive：照樣送；可能已計次時這次開 App 期間照樣能查回', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => _success('那家我也一直想吃', replay: true),
    ]);
    h.records.failSavePending = true;
    await h.refine();
    expect(h.requests, hasLength(1));
    final state = await h.coordinator.loadCard(_identity);
    expect(state.pending?.requestId, 'req-1');
    final resumed = await h.resume() as GuideV3CardRefineDelivered;
    expect(resumed.requestId, 'req-1');
    expect((await h.coordinator.loadCard(_identity)).pending, isNull);
  });

  test('送出過一次之後才換帳號（傳輸停止重送）：帳號已切換，已停止重送；待確認留著', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(
            lastCode: 'GUIDE_V3_REFINE_SETTLING',
            accountChanged: true,
          ),
    ]);
    final outcome = _stopped(await h.refine());
    expect(outcome.reason, GuideV3CardRefineStop.accountChanged);
    expect(outcome.message, '帳號已切換，已停止重送。');
    expect(
        (await h.records.inner.load(_identity))?.pending?.requestId, 'req-1');
  });

  group('403 今天用完：照回應那一組更新，不硬改成 0', () {
    test('剩 0：今天用完；次數變成 0（知道是 0）', () async {
      final h = _Harness([
        () => _rejected(403, 'GUIDE_V3_REFINE_FREE_EXHAUSTED', extra: {
              'refineFreeRemaining': 0,
              'refineFreeDayUtc': '2026-11-30',
            }),
      ]);
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, GuideV3CardRefineStop.freeExhausted);
      expect(outcome.message, '今天的免費次數用完了，早上 8 點重新計算');
      final view = h.session.allowanceFor(_owner);
      expect(view.exhaustedToday, isTrue);
      expect((await h.coordinator.loadCard(_identity)).pending, isNull);
      expect((await h.coordinator.loadCard(_identity)).used, 0);
    });

    test('大於 0（搶輸最後一次、舊的被拒編號）：這次沒有送成，次數照那一組', () async {
      final h = _Harness([
        () => _rejected(403, 'GUIDE_V3_REFINE_FREE_EXHAUSTED', extra: {
              'refineFreeRemaining': 4,
              'refineFreeDayUtc': '2026-11-30',
            }),
      ]);
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, GuideV3CardRefineStop.failed);
      expect(outcome.message, '這次沒有送成，沒有用掉免費次數，請再按一次。');
      expect(h.session.allowanceFor(_owner).remaining, 4);
    });

    test('沒帶那一組：今天用完的文案，次數改成送出後更新', () async {
      final h = _Harness([
        () => _rejected(403, 'GUIDE_V3_REFINE_FREE_EXHAUSTED'),
      ]);
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, GuideV3CardRefineStop.freeExhausted);
      expect(
        h.session.allowanceFor(_owner).kind,
        GuideV3RefineAllowanceKind.pending,
      );
    });
  });

  test('第一次送出就被擋（這個 requestId 只送過這一次）：文案各自不同，清掉待確認、不記計數', () async {
    final cases = <(GuideV3RefineHttpRejected, GuideV3CardRefineStop, String)>[
      (
        _rejected(503, 'GUIDE_V3_REFINE_DISABLED'),
        GuideV3CardRefineStop.disabled,
        '這個功能暫時不能用。',
      ),
      (
        _rejected(400, 'INVALID_GUIDE_V3_CARD'),
        GuideV3CardRefineStop.failed,
        '這個功能暫時不能用。',
      ),
      (
        _rejected(400, 'INVALID_GUIDE_V3_REFINE_REQUEST'),
        GuideV3CardRefineStop.failed,
        '這個功能暫時不能用。',
      ),
      (
        _rejected(409, 'ACCOUNT_MISMATCH'),
        GuideV3CardRefineStop.accountChanged,
        '帳號已切換，這次沒有用掉免費次數。',
      ),
      (
        _rejected(401, 'UNAUTHORIZED'),
        GuideV3CardRefineStop.relogin,
        '登入狀態有問題，請重新登入後再試。這次不會用掉免費次數。',
      ),
      (
        _rejected(429, 'RATE_LIMITED'),
        GuideV3CardRefineStop.failed,
        '這次沒有送成，請再按一次。',
      ),
      (
        _rejected(400, 'INVALID_EXPECTED_USER_ID'),
        GuideV3CardRefineStop.relogin,
        '登入狀態有問題，請重新登入後再試。這次不會用掉免費次數。',
      ),
      (
        _rejected(409, 'GUIDE_V3_REFINE_CLAIM_ORPHANED'),
        GuideV3CardRefineStop.confirmedCounted,
        '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。',
      ),
      (
        _rejected(409, 'OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH'),
        GuideV3CardRefineStop.failed,
        '這次沒有送成，請再按一次。',
      ),
      (
        _rejected(502, 'OPTIMIZE_MESSAGE_RESULT_INVALID'),
        GuideV3CardRefineStop.failed,
        '這次沒有調出可用的版本，請再試一次。',
      ),
      (
        _rejected(400, 'CONTENT_TOO_LONG_FOR_ANALYSIS'),
        GuideV3CardRefineStop.failed,
        '這段對話太長，這張卡沒辦法再調',
      ),
    ];
    for (final (rejected, reason, message) in cases) {
      final h = _Harness([() => rejected]);
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, reason, reason: rejected.code);
      expect(outcome.message, message, reason: rejected.code);
      final state = await h.coordinator.loadCard(_identity);
      expect(state.pending, isNull, reason: rejected.code);
      expect(state.used, 0, reason: rejected.code);
      expect(h.drafts.saves, isEmpty, reason: rejected.code);
      expect(
        h.session.disabled,
        rejected.code == 'GUIDE_V3_REFINE_DISABLED',
        reason: rejected.code,
      );
    }
  });

  test('之前送出過（重試時才被擋）：只有今天用完、確認已計次、對不上算結案；其他拒絕都只說明這一次沒處理，待確認留著（程式主審第 1 輪 P1-2）',
      () async {
    final keeps = <(GuideV3RefineHttpRejected, GuideV3CardRefineStop, String)>[
      (
        _rejected(401, 'UNAUTHORIZED', sentBefore: true),
        GuideV3CardRefineStop.relogin,
        // 之前那一次可能已經算過：不說「不會用掉」（程式主審第 2 輪 P2-2）。
        '登入狀態有問題，請重新登入後再試。上一次可能已經算過 1 次免費。',
      ),
      (
        _rejected(409, 'ACCOUNT_MISMATCH', sentBefore: true),
        GuideV3CardRefineStop.accountChanged,
        '帳號已切換，已停止重送。',
      ),
      (
        _rejected(400, 'INVALID_EXPECTED_USER_ID', sentBefore: true),
        GuideV3CardRefineStop.relogin,
        '登入狀態有問題，請重新登入後再試。上一次可能已經算過 1 次免費。',
      ),
      (
        _rejected(429, 'RATE_LIMITED', sentBefore: true),
        GuideV3CardRefineStop.failed,
        '這次沒有送成，請再按一次。',
      ),
      (
        _rejected(400, 'INVALID_GUIDE_V3_CARD', sentBefore: true),
        GuideV3CardRefineStop.failed,
        '這個功能暫時不能用。',
      ),
      (
        _rejected(502, 'OPTIMIZE_MESSAGE_RESULT_INVALID', sentBefore: true),
        GuideV3CardRefineStop.failed,
        '這次沒有調出可用的版本，請再試一次。',
      ),
      (
        _rejected(503, 'GUIDE_V3_REFINE_DISABLED', sentBefore: true),
        GuideV3CardRefineStop.disabled,
        '這個功能暫時不能用。',
      ),
    ];
    for (final (rejected, reason, message) in keeps) {
      final h = _Harness([() => rejected]);
      final outcome = _stopped(await h.refine());
      expect(outcome.reason, reason, reason: rejected.code);
      expect(outcome.message, message, reason: rejected.code);
      final state = await h.coordinator.loadCard(_identity);
      expect(state.pending?.requestId, 'req-1', reason: rejected.code);
      expect(state.used, 0, reason: rejected.code);
      expect(
        h.session.allowanceFor(_owner).kind,
        GuideV3RefineAllowanceKind.pending,
        reason: rejected.code,
      );
    }

    // 伺服器查過帳本與授權紀錄才回的答案：結案。
    final orphaned = _Harness([
      () => _rejected(409, 'GUIDE_V3_REFINE_CLAIM_ORPHANED', sentBefore: true),
    ]);
    expect(_stopped(await orphaned.refine()).reason,
        GuideV3CardRefineStop.confirmedCounted);
    expect((await orphaned.coordinator.loadCard(_identity)).pending, isNull);

    final exhausted = _Harness([
      () => _rejected(403, 'GUIDE_V3_REFINE_FREE_EXHAUSTED', sentBefore: true),
    ]);
    expect(_stopped(await exhausted.refine()).reason,
        GuideV3CardRefineStop.freeExhausted);
    expect((await exhausted.coordinator.loadCard(_identity)).pending, isNull);

    // 對不上：帳本裡這個 requestId 已經有一筆，之前那一次算過、拿不回來。
    final mismatch = _Harness([
      () => _rejected(
            409,
            'OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH',
            sentBefore: true,
          ),
    ]);
    final mismatchOut = _stopped(await mismatch.refine());
    expect(mismatchOut.reason, GuideV3CardRefineStop.confirmedCounted);
    expect(mismatchOut.message, '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。');
    expect((await mismatch.coordinator.loadCard(_identity)).pending, isNull);
  });

  test('查回中被擋（登入失效、功能停用、帳號不符、限流、定稿沒過）：待確認一律留著，之後還能再查回', () async {
    for (final rejected in [
      _rejected(401, 'UNAUTHORIZED'),
      _rejected(503, 'GUIDE_V3_REFINE_DISABLED'),
      _rejected(409, 'ACCOUNT_MISMATCH'),
      _rejected(429, 'RATE_LIMITED'),
      _rejected(502, 'OPTIMIZE_MESSAGE_RESULT_INVALID'),
      _rejected(400, 'INVALID_GUIDE_V3_REFINE_REQUEST'),
    ]) {
      final h = _Harness([
        () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
        () => rejected,
      ]);
      await h.refine();
      final out = _stopped(await h.resume());
      expect(out.reason, isNot(GuideV3CardRefineStop.confirmedCounted),
          reason: rejected.code);
      expect(
          (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1',
          reason: rejected.code);
    }
  });

  test('查回中遇到登入問題或帳號切換：提示說上一次可能已經算過，不說「不會用掉免費次數」；待確認留著（程式主審第 2 輪 P2-2）',
      () async {
    const relogin = '登入狀態有問題，請重新登入後再試。上一次可能已經算過 1 次免費。';
    const switched = '帳號已切換，這次沒有送出。上一次可能已經算過 1 次免費。';
    final cases = <(GuideV3RefineHttpOutcome, GuideV3CardRefineStop, String)>[
      (
        _rejected(401, 'UNAUTHORIZED'),
        GuideV3CardRefineStop.relogin,
        relogin,
      ),
      (
        _rejected(400, 'INVALID_EXPECTED_USER_ID'),
        GuideV3CardRefineStop.relogin,
        relogin,
      ),
      // 查回時一次都沒送出就發現登入失效、帳號切換。
      (
        const GuideV3RefineHttpNotSent(code: 'UNAUTHORIZED'),
        GuideV3CardRefineStop.relogin,
        relogin,
      ),
      (
        const GuideV3RefineHttpNotSent(code: 'ACCOUNT_CHANGED'),
        GuideV3CardRefineStop.accountChanged,
        switched,
      ),
    ];
    for (final (outcome, reason, message) in cases) {
      final h = _Harness([
        () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
        () => outcome,
      ]);
      await h.refine();
      final out = _stopped(await h.resume());
      expect(out.reason, reason, reason: '$outcome');
      expect(out.message, message, reason: '$outcome');
      expect(
          (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1',
          reason: '$outcome');
    }

    // 查回前就發現不是原帳號（一次都沒送出）。
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
    ]);
    await h.refine();
    h.currentUser = _other;
    final out = _stopped(await h.resume());
    expect(out.reason, GuideV3CardRefineStop.accountChanged);
    expect(out.message, switched);
    expect(h.requests, hasLength(1));

    // 新的一次、一次都沒送出：這一次一定沒算，照舊說不會用掉。
    final fresh = _Harness([
      () => const GuideV3RefineHttpNotSent(code: 'UNAUTHORIZED'),
      () => const GuideV3RefineHttpNotSent(code: 'ACCOUNT_CHANGED'),
    ]);
    expect(
        _stopped(await fresh.refine()).message, '登入狀態有問題，請重新登入後再試。這次不會用掉免費次數。');
    expect(_stopped(await fresh.refine()).message, '帳號已切換，這次沒有送出，不會用掉免費次數。');
  });

  test('伺服器沒標「已過任務卡定稿」、原稿的空格不見：不交出、不記計數，次數照回應那一組', () async {
    final unchecked = _Harness([
      () => _success('那家我也一直想吃', checked: false, remaining: 6),
    ]);
    final outcome = _stopped(await unchecked.refine());
    expect(outcome.message, '這次沒有調出可用的版本，請再試一次。');
    expect((await unchecked.coordinator.loadCard(_identity)).used, 0);
    expect(unchecked.session.allowanceFor(_owner).remaining, 6);

    final blanks = _Harness([() => _success('週六一起去')]);
    final outcome2 = _stopped(await blanks.refine(
      operation: const GuideV3RefineOperation(
        startText: '週六一起去＿＿',
        instruction: '短一點',
        quick: GuideV3RefineQuick.shorter,
        spec: _spec,
        anchorText: '週六一起去＿＿',
      ),
    ));
    expect(outcome2.message, '這次沒有調出可用的版本，請再試一次。');
  });

  test('成功的回應沒帶那一組：次數改成送出後更新', () async {
    final h = _Harness([() => _success('那家我也一直想吃', remaining: null)]);
    h.session.endSend(_owner, remaining: 5, dayUtc: '2026-11-30');
    await h.refine();
    expect(
      h.session.allowanceFor(_owner).kind,
      GuideV3RefineAllowanceKind.pending,
    );
  });

  test('用這一版：有效任務寫進這張卡；草稿讀回同一張卡同一個原句的稿', () async {
    final h = _Harness([() => _success('那家我也一直想吃')]);
    final delivered = await h.refine() as GuideV3CardRefineDelivered;
    await h.coordinator
        .adopt(_identity, effectiveTask: delivered.effectiveTask);
    expect((await h.coordinator.loadCard(_identity)).effectiveTask, 'accept');
    final restored = await h.coordinator.restoreDraft(
      identity: _identity,
      originText: _operation.anchorText,
      spec: _spec,
    );
    expect(restored?.refinedText, '那家我也一直想吃');
    expect(restored?.effectiveTask, 'accept');
    // 別張卡、別的原句讀不到。
    expect(
      await h.coordinator.restoreDraft(
        identity: _identity,
        originText: '別的原句',
        spec: _spec,
      ),
      isNull,
    );
  });

  test('紀錄讀不到：當成沒有（不擋）', () async {
    final h = _Harness([() => _success('那家我也一直想吃')]);
    h.records.failLoad = true;
    expect((await h.coordinator.loadCard(_identity)).used, 0);
    expect(await h.refine(), isA<GuideV3CardRefineDelivered>());
  });

  // ---- 程式主審第 1 輪 ----

  test('查回重送當時的整份內容：對話、名稱、背景資料之後變了，App 重開（協調器重建）也一樣；拿到原結果、只算一次（P1-1）',
      () async {
    final first = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
    ]);
    await first.refine();
    final sentContext = first.requests.single.context.toJson();
    // 待確認存了當時的整份背景資料。
    final stored = await first.records.inner.load(_identity);
    expect(stored!.pending!.context.toJson(), sentContext);

    // App 重開：新的協調器與共用狀態，本機紀錄照舊；這之間對話多了一則、名稱也改了。
    final restarted = _Harness(
      [() => _success('那家我也一直想吃', replay: true)],
      records: first.records,
      drafts: first.drafts,
    );
    final changed = AuxiliaryAnalysisContext(
      requestMessages: [
        ..._context.requestMessages,
        Message(
          id: '2',
          content: '你週末有空嗎',
          isFromMe: false,
          timestamp: DateTime(2026, 11, 30, 13),
        ),
      ],
      conversationSummary: '新的摘要',
      partnerSummary: null,
      effectiveStyleContext: null,
      knownContactName: '小美美',
    );
    final changedSnapshot =
        GuideV3CardRefineCoordinator.contextSnapshot(changed, null).toJson();
    expect(changedSnapshot, isNot(sentContext));

    final resumed = await restarted.resume() as GuideV3CardRefineDelivered;
    final request = restarted.requests.single;
    expect(request.requestId, 'req-1');
    expect(request.context.toJson(), sentContext);
    expect(request.refineInstruction, '先不約');
    expect(resumed.requestId, 'req-1');
    final record = await restarted.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending, isNull);
  });

  test('先存結果再結案：草稿寫不進去時，計數照記、待確認留著；就算這張卡滿 3 次也能查回同一版、不多算（P2-1）', () async {
    final h = _Harness([
      () => _success('一'),
      () => _success('二'),
      () => _success('三'),
      () => _success('三', replay: true),
    ]);
    await h.refine();
    await h.refine();
    h.drafts.failSave = true;
    final third = await h.refine() as GuideV3CardRefineDelivered;
    expect(third.counted, isTrue);
    expect(third.card.used, 3);
    var record = await h.records.inner.load(_identity);
    expect(record!.successCount, 3);
    // 結果沒存下來：待確認留著，查回的路還在。
    expect(record.pending?.requestId, 'req-3');

    h.drafts.failSave = false;
    final resumed = await h.resume() as GuideV3CardRefineDelivered;
    expect(resumed.requestId, 'req-3');
    expect(h.requests.last.requestId, 'req-3');
    record = await h.records.inner.load(_identity);
    expect(record!.successCount, 3);
    expect(record.pending, isNull);
    expect(h.drafts.saves.last['requestId'], 'req-3');

    // 已經用完、又沒有待確認：新的一次照樣不送。
    expect(
        _stopped(await h.refine()).reason, GuideV3CardRefineStop.cardExhausted);
  });

  test('結果存了、計數還沒寫進去就中斷（App 被關掉）：待確認還在；重開之後看得到那一版，查回只算一次（P2-1）', () async {
    final first = _Harness([() => _success('那家我也一直想吃')]);
    first.records.failRecord = true;
    await first.refine();
    expect(first.drafts.saves, hasLength(1));
    expect((await first.records.inner.load(_identity))?.pending?.requestId,
        'req-1');

    first.records.failRecord = false;
    final restarted = _Harness(
      [() => _success('那家我也一直想吃', replay: true)],
      records: first.records,
      drafts: first.drafts,
    );
    final state = await restarted.coordinator.loadCard(_identity);
    expect(state.pending?.requestId, 'req-1');
    expect(state.exhausted, isFalse);
    final draft = await restarted.coordinator.restoreDraft(
      identity: _identity,
      originText: _operation.anchorText,
      spec: _spec,
    );
    expect(draft?.refinedText, '那家我也一直想吃');
    await restarted.resume();
    final record = await restarted.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending, isNull);
  });

  test('草稿寫不進去、計數一寫進去 App 就被關掉：計數和待確認是同一次寫入，重開之後照樣查回同一版、只算一次（程式主審第 2 輪 P2-1）',
      () async {
    final first = _Harness([() => _success('那家我也一直想吃')]);
    first.drafts.failSave = true;
    first.records.dieAfterRecord = true;
    final delivered = await first.refine() as GuideV3CardRefineDelivered;
    expect(delivered.counted, isTrue);
    // 不先清再補：計數那一次寫入就帶著待確認，之後沒有再寫待確認。
    expect(first.records.calls, [
      'load',
      'savePending:req-1',
      'record+pending:req-1/req-1',
    ]);
    var record = await first.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending?.requestId, 'req-1');
    expect(record.pending?.context.toJson(),
        GuideV3CardRefineCoordinator.contextSnapshot(_context, null).toJson());

    // App 重開：新的協調器（記憶體是空的），Hive 照舊。
    first.drafts.failSave = false;
    final restarted = _Harness(
      [() => _success('那家我也一直想吃', replay: true)],
      records: _Records()..inner.records.addAll(first.records.inner.records),
      drafts: first.drafts,
    );
    final state = await restarted.coordinator.loadCard(_identity);
    expect(state.pending?.requestId, 'req-1');
    expect(state.used, 1);
    final resumed = await restarted.resume() as GuideV3CardRefineDelivered;
    expect(resumed.requestId, 'req-1');
    expect(restarted.requests.single.requestId, 'req-1');
    record = await restarted.records.inner.load(_identity);
    expect(record!.succeeded, ['req-1']);
    expect(record.pending, isNull);
    expect(restarted.drafts.saves.single['requestId'], 'req-1');
  });

  test('記憶體裡的待確認：只有 Hive 寫不進去時才用，一天後不算（協調器不重建也一樣）（P2-2）', () async {
    final h = _Harness([
      () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      () => _success('那家我也一直想吃'),
    ]);
    h.records.failSavePending = true;
    await h.refine();
    expect(
        (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-1');
    h.clock = _now.add(const Duration(hours: 23, minutes: 59));
    expect((await h.coordinator.loadCard(_identity)).pending, isNotNull);
    h.clock = _now.add(const Duration(hours: 24));
    expect((await h.coordinator.loadCard(_identity)).pending, isNull);
    // 過期之後新的一次照常送（不會被舊的待確認擋住）。
    h.records.failSavePending = false;
    expect(await h.refine(), isA<GuideV3CardRefineDelivered>());
  });

  test('Hive 存好的待確認跟整份紀錄一起過期（第一筆起一天）：不會從記憶體復活（P2-2）', () async {
    var clock = _now;
    final records = _Records(now: () => clock);
    final h = _Harness(
      [
        () => _success('那家我也一直想吃'),
        () => const GuideV3RefineHttpUncertain(lastCode: 'TIMEOUT'),
      ],
      records: records,
    );
    // 第一筆（紀錄從這時候起算一天）。
    await h.refine();
    // 12 小時後的待確認：Hive 存好了，記憶體不留。
    clock = _now.add(const Duration(hours: 12));
    h.clock = clock;
    await h.refine(
      operation: const GuideV3RefineOperation(
        startText: '那家我也一直想吃',
        instruction: '短一點',
        quick: GuideV3RefineQuick.shorter,
        spec: _spec,
        anchorText: '週六要不要一起去？',
      ),
    );
    expect(
        (await h.coordinator.loadCard(_identity)).pending?.requestId, 'req-2');
    // 第一筆起滿一天：整份紀錄清掉，待確認不會從記憶體回來。
    clock = _now.add(const Duration(hours: 24));
    h.clock = clock;
    final state = await h.coordinator.loadCard(_identity);
    expect(state.pending, isNull);
    expect(state.used, 0);
  });
}
