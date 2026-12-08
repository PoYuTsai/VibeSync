import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/subscription/presentation/paywall_entry.dart';

void main() {
  test('伺服器 code 對應擋下類型，認不得就是一般額度不足', () {
    expect(
      PracticeTrialBlock.fromCode('PRACTICE_FREE_TRIAL_DAILY_USED'),
      PracticeTrialBlock.daily,
    );
    expect(
      PracticeTrialBlock.fromCode('PRACTICE_FREE_TRIAL_TOTAL_USED'),
      PracticeTrialBlock.total,
    );
    expect(PracticeTrialBlock.fromCode(null), PracticeTrialBlock.none);
    expect(PracticeTrialBlock.fromCode('OTHER'), PracticeTrialBlock.none);
  });

  group('圖鑑場次文案', () {
    PracticeFreeTrialStatus status(int remaining, int today,
            {bool enforced = true}) =>
        (enforced: enforced, remaining: remaining, remainingToday: today);

    test('沒有在算場次時不顯示', () {
      expect(practiceFreeTrialLine(null), isNull);
      expect(practiceFreeTrialLine(status(6, 3, enforced: false)), isNull);
    });

    test('照報告的順序顯示', () {
      expect(practiceFreeTrialLine(status(6, 3)), '免費試玩 剩 6 場');
      expect(practiceFreeTrialLine(status(4, 1)), '免費試玩 剩 4 場');
      expect(practiceFreeTrialLine(status(3, 0)), '免費試玩 剩 3 場・明天再來');
      expect(practiceFreeTrialLine(status(0, 0)), '試玩用完了');
    });
  });

  // 從她的貼文按 ✈︎（生活圈規格 9.2，PR-9c）：按下去當下先說會不會被擋。
  group('現在開新的一場會不會被擋', () {
    PracticeFreeTrialStatus status(int remaining, int today,
            {bool enforced = true}) =>
        (enforced: enforced, remaining: remaining, remainingToday: today);

    test('查不到或沒有在算場次時一律不擋', () {
      expect(practiceTrialBlockOf(null), PracticeTrialBlock.none);
      expect(
        practiceTrialBlockOf(status(0, 0, enforced: false)),
        PracticeTrialBlock.none,
      );
    });

    test('跟伺服器同一個順序：總數用完先算總數，再看今天', () {
      expect(practiceTrialBlockOf(status(0, 0)), PracticeTrialBlock.total);
      // 總數用完但今天的還有（照理不會）：仍是總數。
      expect(practiceTrialBlockOf(status(0, 2)), PracticeTrialBlock.total);
      expect(practiceTrialBlockOf(status(3, 0)), PracticeTrialBlock.daily);
      expect(practiceTrialBlockOf(status(1, 1)), PracticeTrialBlock.none);
      expect(practiceTrialBlockOf(status(6, 3)), PracticeTrialBlock.none);
    });
  });

  group('付費頁入口', () {
    test('大標講真實狀況，不說額度用完', () {
      expect(
        PaywallEntry.practiceTrialDailyUsed.headlineFor('free'),
        startsWith('今天的試玩用完了'),
      );
      expect(
        PaywallEntry.practiceTrialTotalUsed.headlineFor('free'),
        startsWith('免費試玩用完了'),
      );
      expect(
        PaywallEntry.practiceContinue.headlineFor('free'),
        '她還記得你\n升級後下次能接著上次的話題聊',
      );
    });

    test('三個入口分開記錄', () {
      expect(
        {
          PaywallEntry.practiceTrialDailyUsed.funnelValue,
          PaywallEntry.practiceTrialTotalUsed.funnelValue,
          PaywallEntry.practiceContinue.funnelValue,
        },
        {'practice_trial_daily', 'practice_trial_total', 'practice_continue'},
      );
    });
  });
}
