// Visual proof：onboarding 落地圖鑑的兩個引導（規格 v2.1 第 09、14 幕）。
// 09＝guide=1 進圖鑑，Sydney 指向真的翻牌鈕；14＝第一筆成功抽卡收進圖鑑後，指向那張卡。
// 用真機畫框（iPhone 14 390×844 上 47 下 34／iPhone SE 375×667 上 20）與真的繁中字型，
// 另拍系統字級 1.3 倍。圖鑑資料、方案、抽卡結果都是替身：不打 API、不扣額度。
// 每張照片拍之前先驗畫面上的字與 key，避免拍錯頁。輸出在 build/visual_proof/onboarding/。
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart' show Box;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_session_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_catalog.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_girl_profile.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_session.dart';
import 'package:vibesync/features/practice_chat/presentation/screens/practice_collection_screen.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_collection_guides.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_draw_sfx.dart';
import 'package:vibesync/features/subscription/data/providers/subscription_providers.dart';

import '../helpers/onboarding_test_harness.dart';
import 'proof_support.dart';

class _SeededSubscriptionNotifier extends SubscriptionNotifier {
  _SeededSubscriptionNotifier(SubscriptionState seed) {
    state = seed;
  }
}

class _UnusedPracticeSessionBox extends Fake implements Box<PracticeSession> {}

class _FakePracticeSessionRepository extends PracticeSessionRepository {
  _FakePracticeSessionRepository() : super(_UnusedPracticeSessionBox());

  @override
  List<PracticeSession> recentSessions() => const [];

  @override
  Future<void> save(PracticeSession session) async {}
}

/// 截圖絕不打 API：任何真呼叫直接丟例外（進場發首抽的失敗由畫面吞掉）。
PracticeChatApiService _unusedApi() => PracticeChatApiService(
      invoker: (name, {required body}) async =>
          throw UnimplementedError('collection proof 不打 practice-chat'),
    );

/// 抽卡替身：不真的抽，由截圖腳本切 state 模擬「抽牌中 → 揭曉」。
class _ProofDrawController extends PracticeChatController {
  _ProofDrawController(PracticeChatState seed)
      : super(
          api: _unusedApi(),
          repository: _FakePracticeSessionRepository(),
          sessionId: seed.sessionId,
          createdAt: seed.createdAt,
        ) {
    state = seed;
  }

  @override
  Future<void> drawNewPracticeGirl({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {}

  @override
  Future<void> refreshDrawQuotaStatus() async {}

  void debugSetState(PracticeChatState next) => state = next;
}

/// 收藏替身：抽到時由腳本 [add]（同一輪寫進圖鑑，跟真的樂觀 +1 一樣）。
class _ProofCollection extends PracticeCollectionNotifier {
  _ProofCollection(this._ids);

  final Set<String> _ids;

  @override
  Future<PracticeCollection> build() async =>
      PracticeCollection(owner: null, profileIds: _ids);
}

/// 免費帳號剛完成 onboarding：一張都還沒有、首抽剩 1 次。
PracticeChatState _lockedSeed() => PracticeChatState(
      sessionId: 'collection-guide-proof',
      createdAt: DateTime(2026, 12, 21, 12),
      girl: null,
      personaId: '',
      personaLabel: '',
      difficulty: 'normal',
      difficultyLabel: '一般',
      drawStatus: PracticeDrawStatus.locked,
      drawFreeAllowance: 1,
      drawFreeRemaining: 1,
      drawNextResetAt:
          DateTime.now().add(const Duration(days: 1)).toIso8601String(),
    );

void main() {
  setUpAll(loadProofFonts);

  Future<_Proof> pumpProof(
    WidgetTester tester,
    OnboardingDevice device, {
    double textScale = 1,
    Set<String> unlocked = const {},
    _ProofDrawController? controller,
    _ProofCollection? collection,
  }) async {
    applyDeviceFrame(tester, device, textScale: textScale);
    final rootKey = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          practiceCollectionProvider
              .overrideWith(() => collection ?? _ProofCollection(unlocked)),
          practiceCollectionOwnerProvider
              .overrideWith((ref) => Stream.value(null)),
          practiceChatControllerProvider.overrideWith(
              (ref) => controller ?? _ProofDrawController(_lockedSeed())),
          practiceChatApiServiceProvider.overrideWithValue(_unusedApi()),
          practiceDrawSfxProvider
              .overrideWithValue(const NoopPracticeDrawSfx()),
          subscriptionProvider.overrideWith(
            (ref) => _SeededSubscriptionNotifier(const SubscriptionState()),
          ),
          subscriptionScreenRefreshProvider.overrideWithValue(() async {}),
        ],
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: ThemeData(fontFamily: 'AppTC', useMaterial3: true),
          builder: (context, child) => RepaintBoundary(
            key: rootKey,
            child: DefaultTextStyle.merge(
              style: const TextStyle(fontFamily: 'AppTC'),
              child: child!,
            ),
          ),
          home: const PracticeCollectionScreen(showOnboardingGuide: true),
        ),
      ),
    );
    final scale = textScale == 1 ? '' : '_x$textScale';
    final proof = _Proof(tester, rootKey, '${device.name}$scale');
    await proof.settle();
    return proof;
  }

  const guideKey = ValueKey('collection-onboarding-guide');
  const guideMessage = '哈囉！這裡是角色圖鑑～先按右上角的『翻牌』，抽出你的第一位練習夥伴吧！';

  for (final device in [iPhone14Frame, iPhoneSEFrame]) {
    for (final textScale in [1.0, 1.3]) {
      testWidgets('${device.name} ×$textScale：09 Sydney 指向翻牌鈕', (tester) async {
        final proof = await pumpProof(tester, device, textScale: textScale);
        expect(find.byKey(guideKey), findsOneWidget);
        expect(CollectionDrawGuideOverlay.message, guideMessage);
        final bubble = tester.getRect(
          find.byKey(CollectionDrawGuideOverlay.bubbleKey),
        );
        final button = tester.getRect(
          find.byKey(const ValueKey('collection-draw-button')),
        );
        expect(bubble.overlaps(button), isFalse);
        await proof.capture('c09-guide');
      });
    }
  }

  // 14：09 收起後抽到第一位、收卡走完，Sydney 指著那張新卡（原本的亮框收掉後照樣在）。
  final alice = practiceGirlProfiles.first; // 左欄第一格
  final natalie = practiceGirlProfiles
      .firstWhere((p) => p.profileId == 'practice_girl_022'); // 名字最長的一批
  const cardGuideKey = ValueKey('collection-onboarding-card-guide');

  Future<_Proof> drawAndArchive(
    WidgetTester tester,
    OnboardingDevice device, {
    required double textScale,
    required PracticeGirlProfile girl,
    Set<String> before = const {},
  }) async {
    final controller = _ProofDrawController(_lockedSeed());
    final collection = _ProofCollection(before);
    final proof = await pumpProof(
      tester,
      device,
      textScale: textScale,
      controller: controller,
      collection: collection,
    );
    // 09：點背景只收起（抽牌結果由腳本切，不按翻牌鈕）。
    await tester.tapAt(const Offset(8, 400));
    await tester.pump();
    expect(find.byKey(guideKey), findsNothing);

    controller.debugSetState(
      _lockedSeed().copyWith(drawStatus: PracticeDrawStatus.drawing),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));
    controller.debugSetState(
      _lockedSeed().copyWith(
        girl: girl,
        personaId: girl.personaId,
        drawStatus: PracticeDrawStatus.revealed,
      ),
    );
    collection.add(girl.profileId);
    await tester.pumpAndSettle();
    expect(find.text('點擊任意處繼續'), findsOneWidget);
    expect(find.byKey(cardGuideKey), findsNothing, reason: '揭曉停著時不出現');

    await tester.tap(
      find.byKey(const ValueKey('practice-draw-ceremony-continue')),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 800));
    // 原本的亮框（約 1.5 秒）走完，提示照樣在。
    await tester.pumpAndSettle();
    return proof;
  }

  void expectCardGuide(WidgetTester tester, PracticeGirlProfile girl) {
    expect(find.byKey(cardGuideKey), findsOneWidget);
    expect(
      find.byKey(ValueKey('collection-onboarding-target-${girl.profileId}')),
      findsOneWidget,
    );
    final card = tester.getRect(
      find.byKey(ValueKey('collection-card-${girl.profileId}')),
    );
    final bubble = tester.getRect(
      find.byKey(CollectionCardGuideOverlay.bubbleKey),
    );
    expect(bubble.overlaps(card), isFalse, reason: '不蓋卡面、臉和名字');
  }

  for (final device in [iPhone14Frame, iPhoneSEFrame]) {
    for (final textScale in [1.0, 1.3]) {
      testWidgets('${device.name} ×$textScale：14 左欄新卡（Alice）', (tester) async {
        final proof = await drawAndArchive(
          tester,
          device,
          textScale: textScale,
          girl: alice,
        );
        expectCardGuide(tester, alice);
        await proof.capture('c14-card-guide-left');
      });

      testWidgets('${device.name} ×$textScale：14 右欄長名字（Natalie）',
          (tester) async {
        final proof = await drawAndArchive(
          tester,
          device,
          textScale: textScale,
          girl: natalie,
          before: {alice.profileId},
        );
        expectCardGuide(tester, natalie);
        await proof.capture('c14-card-guide-right-long');
      });
    }
  }
}

class _Proof {
  _Proof(this.tester, this.rootKey, this.prefix);

  final WidgetTester tester;
  final GlobalKey rootKey;
  final String prefix;

  /// 翻牌鈕還沒抽過時會一直脈動（repeat），不能 pumpAndSettle：推固定幾幀讓進場動畫走完，
  /// 再讓 Sydney 與女孩照在真 async 裡解完碼。
  Future<void> settle() async {
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 700)),
    );
    await tester.pump();
  }

  Future<void> capture(String name) async {
    await settle();
    expect(tester.takeException(), isNull, reason: '$prefix-$name');
    final boundary = tester.renderObject<RenderRepaintBoundary>(
      find.byKey(rootKey),
    );
    await tester.runAsync(() async {
      final image = await boundary.toImage(pixelRatio: 2.0);
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      (File(outPath('onboarding/$prefix-$name.png'))
            ..createSync(recursive: true))
          .writeAsBytesSync(data!.buffer.asUint8List());
    });
  }
}
