// 練習室「模擬社群動態」：已抽到的角色今天發了什麼。
//
// **版面參照是 Threads，不是 WeChat 朋友圈（D5b）**：文字優先、緊湊列表、
// 頭像靠左、配圖單張且次要。刻意不做九宮格、不做全寬大圖、不把每則包成
// 帶陰影的卡片——卡片流會把密度殺光。驗收條件是可以在截圖上直接量的：
// **一屏至少看得到 3 則純文字貼文**。
//
// 唯讀：這一版只有瀏覽（D4 不做按讚／留言）。v1 不做離線快取（D7），
// 每次進畫面打一次 API。
import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../domain/entities/practice_moment_post.dart';
import '../../domain/entities/practice_profile.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_ai_disclosure.dart';
import '../widgets/practice_moments_message.dart';
import '../widgets/practice_moments_debug_fixtures.dart';

class PracticeMomentsScreen extends ConsumerStatefulWidget {
  const PracticeMomentsScreen({super.key});

  @override
  ConsumerState<PracticeMomentsScreen> createState() =>
      _PracticeMomentsScreenState();
}

class _PracticeMomentsScreenState
    extends ConsumerState<PracticeMomentsScreen> {
  /// D3 debug 情境索引。型別刻意是 `int`（不是 fixtures 檔的 enum），
  /// release 端連型別參照都不指向 fixtures。0＝走真實 provider。
  int _debugScenario = 0;

  @override
  Widget build(BuildContext context) {
    var feed = ref.watch(practiceMomentsProvider);
    // 相對時間的基準取一次，整屏一致（每則各自 DateTime.now() 會讓同一批
    // 貼文的「N 分鐘前」互相打架）。
    final now = clock.now();

    // ── D3：debug-only 假資料 ───────────────────────────────────────────
    // kDebugMode 是 const bool，release AOT 把整段連同 fixtures 檔一起
    // tree-shake 掉（編譯期消除，不是 runtime 判斷）。
    Widget? debugBar;
    if (kDebugMode) {
      final override = practiceMomentsDebugFeed(_debugScenario, now);
      if (override != null) feed = override;
      debugBar = PracticeMomentsDebugBar(
        scenario: _debugScenario,
        onChanged: (next) => setState(() => _debugScenario = next),
      );
    }
    // ───────────────────────────────────────────────────────────────────

    return Scaffold(
      backgroundColor: Colors.transparent,
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        leading: IconButton(
          icon: const Icon(
            Icons.arrow_back,
            color: AppColors.onBackgroundPrimary,
          ),
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/');
            }
          },
        ),
        title: Text(
          '她們的動態',
          style: AppTypography.titleLarge.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        iconTheme: const IconThemeData(color: AppColors.onBackgroundPrimary),
      ),
      body: BrandPageBackground(
        child: SafeArea(
          child: Column(
            children: [
              if (debugBar != null) debugBar,
              const PracticeMomentsAiDisclosure(),
              Expanded(
                child: RefreshIndicator(
                  key: const ValueKey('moments-refresh'),
                  color: AppColors.ctaStart,
                  backgroundColor: AppColors.brandSurface,
                  onRefresh: () =>
                      ref.read(practiceMomentsProvider.notifier).refresh(),
                  child: _MomentsBody(
                    feed: feed,
                    now: now,
                    onRetry: () =>
                        ref.read(practiceMomentsProvider.notifier).refresh(),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 三態：載入中／空／錯誤。有資料時就是那條緊湊列表。
class _MomentsBody extends StatelessWidget {
  const _MomentsBody({
    required this.feed,
    required this.now,
    required this.onRetry,
  });

  static const loadingKey = ValueKey('moments-loading');
  static const emptyKey = ValueKey('moments-empty');
  static const errorKey = ValueKey('moments-error');
  static const listKey = ValueKey('moments-list');

  final AsyncValue<List<PracticeMomentPost>> feed;
  final DateTime now;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    // 錯誤優先於「有舊資料」：連不上就要講，不能靜靜顯示過期的一屏。
    if (feed.hasError && !feed.isLoading) {
      return PracticeMomentsMessage(
        stateKey: errorKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，動態先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: onRetry,
      );
    }
    // 換帳號重抓中（依賴改變的重建，Riverpod 會留著前一個帳號的值）：不顯示那些貼文，
    // 當成還在載入（生活圈 #138 主審第 1 輪 P1，同一個形狀）。下拉重整不算，照舊留著。
    if (feed.isLoading && (!feed.hasValue || feed.isReloading)) {
      return const PracticeMomentsMessage(
        stateKey: loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀她們的動態…',
        message: '第一次進來可能要等一下，她們正在寫。',
      );
    }
    final posts = feed.valueOrNull ?? const <PracticeMomentPost>[];
    if (posts.isEmpty) {
      return const PracticeMomentsMessage(
        stateKey: emptyKey,
        icon: Icons.filter_drama_outlined,
        title: '今天還沒有人發動態',
        message: '動態只會出現在你已經抽到的角色身上，去圖鑑多認識幾位吧。',
      );
    }

    return ListView.separated(
      key: listKey,
      // 下拉重整需要永遠可捲動，否則貼文不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      itemCount: posts.length,
      separatorBuilder: (_, __) => const PracticeMomentDivider(),
      itemBuilder: (context, index) {
        final post = posts[index];
        return PracticeMomentTile(
          post: post,
          profile: girlProfileById(post.profileId),
          now: now,
        );
      },
    );
  }
}
