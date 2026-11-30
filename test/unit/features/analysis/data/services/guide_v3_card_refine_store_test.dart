// 任務卡「再調一下」每張卡的本機紀錄（#128 規格 3.2、3.3）：成功的 requestId（去重、最多算 3 次）、有效任務、待確認的
// 那一次；第一筆起 24 小時清掉；帳號分開；鑰匙不放字。
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/features/analysis/data/services/guide_v3_card_refine_store.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_context.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_refine_record.dart';
import 'package:vibesync/features/analysis/domain/entities/guide_v3_result.dart';

const _ownerA = '11111111-1111-4111-8111-111111111111';
const _ownerB = '22222222-2222-4222-8222-222222222222';

GuideV3CardIdentity _identity({
  String owner = _ownerA,
  int slot = 1,
  String task = 'push',
}) =>
    GuideV3CardIdentity(
      ownerUserId: owner,
      conversationId: 'conv-1',
      runId: 'run-1',
      slot: slot,
      task: task,
    );

const _spec = GuideV3RefineSpec(
  task: 'push',
  voice: 'default',
  method: 'reaction',
  questionBudget: 0,
  questionCount: 1,
);

/// 當時送出的背景資料（查回原樣重送，程式主審第 1 輪 P1-1）。
const _context = GuideV3RefineContext(
  messages: [
    GuideV3RefineContextMessage(
      isFromMe: false,
      content: '那家拉麵好想吃',
      quotedReplyPreview: '你上次說的那家',
      quotedReplyPreviewIsFromMe: true,
    ),
    GuideV3RefineContextMessage(isFromMe: true, content: '我也想吃'),
  ],
  session: GuideV3RefineContextSession(
    meetingContext: '交友軟體',
    duration: '剛認識',
    goal: '約出來',
    analysisContextNote: '她剛換工作',
  ),
  conversationSummary: '聊過週末',
  partnerSummary: '喜歡拉麵',
  effectiveStyleContext: '幽默但不油',
  knownContactName: '小美',
);

GuideV3RefinePending _pending(String requestId, DateTime at) =>
    GuideV3RefinePending(
      requestId: requestId,
      operation: const GuideV3RefineOperation(
        startText: '週六要不要一起去？',
        instruction: '先不約',
        quick: GuideV3RefineQuick.noInvite,
        spec: _spec,
        anchorText: '週六要不要一起去？',
      ),
      context: _context,
      sentAt: at,
    );

void main() {
  late Box box;
  late DateTime now;

  setUp(() async {
    Hive.init('./.dart_tool/test_hive_guide_v3_card_refine');
    box = await Hive.openBox<dynamic>(
      'guide_v3_card_refine_${DateTime.now().microsecondsSinceEpoch}',
    );
    now = DateTime.utc(2026, 11, 30, 12);
  });

  tearDown(() async {
    await box.deleteFromDisk();
  });

  HiveGuideV3CardRefineStore store() =>
      HiveGuideV3CardRefineStore(() => box, now: () => now);

  test('成功的 requestId 用 requestId 去重；3 次就用完', () async {
    final id = _identity();
    expect(await store().load(id), isNull);
    await store().recordSuccess(id, 'req-1');
    await store().recordSuccess(id, 'req-1');
    await store().recordSuccess(id, 'req-2');
    var record = (await store().load(id))!;
    expect(record.succeeded, ['req-1', 'req-2']);
    expect(record.exhausted, isFalse);
    await store().recordSuccess(id, 'req-3');
    record = (await store().load(id))!;
    expect(record.successCount, 3);
    expect(record.exhausted, isTrue);
  });

  test('有效任務與待確認那一次存在卡片身分底下；成功時清掉同一個 requestId 的待確認', () async {
    final id = _identity();
    await store().setEffectiveTask(id, 'accept');
    await store().savePending(id, _pending('req-9', now));
    var record = (await store().load(id))!;
    expect(record.effectiveTask, 'accept');
    expect(record.pending!.requestId, 'req-9');
    expect(record.pending!.operation.quick, GuideV3RefineQuick.noInvite);
    expect(record.pending!.operation.spec, _spec);
    expect(record.pending!.operation.resultEffectiveTask, 'accept');
    // 當時的背景資料整份存著（查回原樣重送）。
    expect(record.pending!.context.toJson(), _context.toJson());
    // 清別的 requestId 不動；成功時清掉同一筆。
    await store().clearPending(id, 'req-other');
    expect((await store().load(id))!.pending, isNotNull);
    await store().recordSuccess(id, 'req-9');
    record = (await store().load(id))!;
    expect(record.pending, isNull);
    expect(record.succeeded, ['req-9']);
    expect(record.effectiveTask, 'accept');
    // 放棄：清掉待確認，計數不動。
    await store().savePending(id, _pending('req-10', now));
    await store().clearPending(id, 'req-10');
    record = (await store().load(id))!;
    expect(record.pending, isNull);
    expect(record.successCount, 1);
  });

  test('結果還沒存下來：計數和待確認在同一次寫入裡一起寫進去（不先清再補），之後讀回兩個都在（程式主審第 2 輪 P2-1）', () async {
    final id = _identity();
    await store().savePending(id, _pending('req-1', now));
    var puts = 0;
    final subscription = box.watch().listen((_) => puts++);
    addTearDown(subscription.cancel);

    await store().recordSuccess(
      id,
      'req-1',
      keepPending: _pending('req-1', now),
    );
    await Future<void>.delayed(Duration.zero);
    expect(puts, 1);
    var record = (await store().load(id))!;
    expect(record.succeeded, ['req-1']);
    expect(record.pending?.requestId, 'req-1');
    expect(record.pending?.context.toJson(), _context.toJson());

    // 之後結果存下來了：一般的記成功（同一個 requestId 不重複算）才清掉待確認。
    await store().recordSuccess(id, 'req-1');
    record = (await store().load(id))!;
    expect(record.succeeded, ['req-1']);
    expect(record.pending, isNull);
  });

  test(
      '每一種寫入從呼叫到進盒子中間都沒有 await：還沒等它寫完，盒子裡就是新的一份（協調器核對完馬上寫，清理一開始就換世代，所以清理開始之後不會有舊工作的寫入落地；程式主審第 2 輪 P2-3）',
      () async {
    final id = _identity();
    final key = guideV3CardRefineStorageKey(id);
    Map<String, dynamic> stored() =>
        (jsonDecode(box.get(key) as String) as Map)['record']
            as Map<String, dynamic>;

    final saving = store().savePending(id, _pending('req-1', now));
    expect((stored()['pending'] as Map)['requestId'], 'req-1');
    await saving;

    final recording = store().recordSuccess(
      id,
      'req-1',
      keepPending: _pending('req-1', now),
    );
    expect(stored()['succeeded'], ['req-1']);
    expect((stored()['pending'] as Map)['requestId'], 'req-1');
    await recording;

    final clearing = store().clearPending(id, 'req-1');
    expect(stored().containsKey('pending'), isFalse);
    await clearing;

    final adopting = store().setEffectiveTask(id, 'accept');
    expect(stored()['effectiveTask'], 'accept');
    await adopting;

    // 過期的那一份也不用先刪：新的一份直接蓋過去。
    now = now.add(const Duration(hours: 24));
    final fresh = store().recordSuccess(id, 'req-2');
    expect(stored()['succeeded'], ['req-2']);
    await fresh;
  });

  test('第一筆起 24 小時清掉（計數、有效任務、待確認一起）；之後同一張卡可以再調', () async {
    final id = _identity();
    await store().recordSuccess(id, 'req-1');
    await store().setEffectiveTask(id, 'accept');
    now = now.add(const Duration(hours: 23, minutes: 59));
    expect((await store().load(id))!.successCount, 1);
    now = now.add(const Duration(minutes: 1));
    expect(await store().load(id), isNull);
    await store().recordSuccess(id, 'req-2');
    expect((await store().load(id))!.succeeded, ['req-2']);
  });

  test('帳號、卡片分開；鑰匙只放雜湊，不放帳號、對話或字', () async {
    await store().recordSuccess(_identity(), 'req-1');
    expect(await store().load(_identity(owner: _ownerB)), isNull);
    expect(await store().load(_identity(slot: 2)), isNull);
    // 降級不改身分：出卡的任務一樣就是同一張卡。
    expect(await store().load(_identity(task: 'tension')), isNull);
    final keys = box.keys.whereType<String>().toList();
    expect(keys, hasLength(1));
    expect(
        keys.single, startsWith(HiveGuideV3CardRefineStore.storageKeyPrefix));
    expect(keys.single.contains(_ownerA), isFalse);
    expect(keys.single.contains('conv-1'), isFalse);
  });

  test('讀不出來就當沒有並清掉；待確認那一份壞掉不影響計數', () async {
    final id = _identity();
    await box.put(guideV3CardRefineStorageKey(id), '{broken');
    expect(await store().load(id), isNull);
    expect(box.containsKey(guideV3CardRefineStorageKey(id)), isFalse);
    final record = GuideV3CardRefineRecord.fromJson({
      'createdAt': now.toIso8601String(),
      'succeeded': ['req-1'],
      'pending': {'requestId': 'req-2', 'operation': 'broken'},
    })!;
    expect(record.successCount, 1);
    expect(record.pending, isNull);
  });

  test('過期的紀錄在下一次寫入時順手掃掉', () async {
    await store().recordSuccess(_identity(slot: 1), 'req-1');
    now = now.add(const Duration(hours: 25));
    await store().recordSuccess(_identity(slot: 2), 'req-2');
    expect(box.keys.whereType<String>(), hasLength(1));
  });
}
