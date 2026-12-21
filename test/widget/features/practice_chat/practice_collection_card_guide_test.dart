// 圖鑑 14 的狀態（規格 v2.1 §5.2）：只記原本的事件，事件不照順序到也用同一個判斷重算。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_collection_card_guide.dart';

void main() {
  const alice = 'practice_girl_001';
  const mia = 'practice_girl_004';

  CollectionCardGuideTracker guided() =>
      CollectionCardGuideTracker(enabled: true);

  /// 抽到 [id] 並揭曉、收卡（照原本的先後）。
  void drawAndArchive(
    CollectionCardGuideTracker tracker,
    String id, {
    int generation = 1,
    Set<String>? before = const {},
  }) {
    tracker
      ..drawStarted(generation: generation, unlockedBefore: before)
      ..drawEnded(succeededProfileId: id)
      ..revealed(id)
      ..archived(id);
  }

  test('不是 onboarding 入口：一開始就結束，什麼事件都不會讓它出現', () {
    final tracker = CollectionCardGuideTracker(enabled: false);
    drawAndArchive(tracker, alice);
    expect(tracker.phase, CollectionCardGuidePhase.done);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), isNull);
  });

  test('照順序：成功、揭曉、收卡、解鎖都對上同一位才可以指', () {
    final tracker = guided()
      ..drawStarted(generation: 1, unlockedBefore: const {});
    expect(tracker.phase, CollectionCardGuidePhase.waiting);

    tracker.drawEnded(succeededProfileId: alice);
    expect(tracker.phase, CollectionCardGuidePhase.pending);
    expect(tracker.targetId, alice);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), isNull,
        reason: '還沒揭曉、還沒收卡');

    tracker.revealed(alice);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), isNull,
        reason: '光球還沒到');

    tracker.archived(alice);
    expect(tracker.readyTarget(generation: 1, unlocked: const {}), isNull,
        reason: '解鎖還沒到：不指鎖卡');
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), alice);

    tracker.show();
    expect(tracker.isShowing, isTrue);
    expect(tracker.targetId, alice);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), isNull,
        reason: '只出現一次');
  });

  test('減少動態效果：揭曉、收卡比抽牌結束早到，也一樣對得上', () {
    final tracker = guided()
      ..drawStarted(generation: 1, unlockedBefore: const {})
      ..revealed(alice)
      ..archived(alice)
      ..drawEnded(succeededProfileId: alice);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), alice);
  });

  test('揭曉、收卡的不是這次成功的那一位：不指', () {
    final tracker = guided()
      ..drawStarted(generation: 1, unlockedBefore: const {})
      ..drawEnded(succeededProfileId: alice)
      ..revealed(mia)
      ..archived(alice);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice, mia}), isNull);
  });

  test('抽牌沒成功（402、409、429、斷線）：這一抽作廢；之後真的重試成功照新的一抽判斷', () {
    final tracker = guided()
      ..drawStarted(generation: 1, unlockedBefore: const {})
      ..drawEnded();
    expect(tracker.phase, CollectionCardGuidePhase.waiting);
    expect(tracker.targetId, isNull);

    drawAndArchive(tracker, mia);
    expect(tracker.readyTarget(generation: 1, unlocked: {mia}), mia);
  });

  test('確定抽前就收藏了（重複角色）：不出新手提示，也不等下一抽', () {
    final tracker = guided();
    drawAndArchive(tracker, alice, before: {alice});
    expect(tracker.phase, CollectionCardGuidePhase.done);

    drawAndArchive(tracker, mia);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice, mia}), isNull);
  });

  test('抽前圖鑑還沒讀到（不知道不等於沒有）：沒確認是重複，照樣可以指', () {
    final tracker = guided();
    drawAndArchive(tracker, alice, before: null);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), alice);
  });

  test('資料換了一份：抽到之後就整個結束；還沒抽到只丟掉抽到一半的那一抽', () {
    final pending = guided();
    drawAndArchive(pending, alice);
    pending.dataChanged();
    expect(pending.phase, CollectionCardGuidePhase.done);

    final showing = guided();
    drawAndArchive(showing, alice);
    showing
      ..show()
      ..dataChanged();
    expect(showing.phase, CollectionCardGuidePhase.done);

    final waiting = guided()
      ..drawStarted(generation: 1, unlockedBefore: const {})
      ..dataChanged()
      ..drawEnded(succeededProfileId: alice);
    expect(waiting.phase, CollectionCardGuidePhase.waiting,
        reason: '換資料前開始的那一抽不算');
    drawAndArchive(waiting, mia, generation: 2);
    expect(waiting.readyTarget(generation: 2, unlocked: {mia}), mia);
  });

  test('世代對不上（抽的時候是另一份資料）：不指', () {
    final tracker = guided();
    drawAndArchive(tracker, alice, generation: 1);
    expect(tracker.readyTarget(generation: 2, unlocked: {alice}), isNull);
  });

  test('已經抽到（還在等或正在指）又開始新的一抽：不再指上一張，下一抽也不教', () {
    final pending = guided();
    drawAndArchive(pending, alice);
    pending.drawStarted(generation: 1, unlockedBefore: {alice});
    expect(pending.phase, CollectionCardGuidePhase.done);

    final showing = guided();
    drawAndArchive(showing, alice);
    showing
      ..show()
      ..drawStarted(generation: 1, unlockedBefore: {alice});
    expect(showing.phase, CollectionCardGuidePhase.done);
    expect(showing.targetId, isNull);
  });

  test('結束之後（點卡、關閉、離頁）：不重播', () {
    final tracker = guided();
    drawAndArchive(tracker, alice);
    tracker
      ..finish()
      ..show();
    expect(tracker.phase, CollectionCardGuidePhase.done);
    expect(tracker.readyTarget(generation: 1, unlocked: {alice}), isNull);
  });
}
