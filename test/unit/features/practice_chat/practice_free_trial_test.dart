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
            {bool enforced = true, DateTime? resetAt}) =>
        (
          enforced: enforced,
          remaining: remaining,
          remainingToday: today,
          nextResetAt: resetAt ?? DateTime(2100),
        );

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
            {bool enforced = true, DateTime? resetAt}) =>
        (
          enforced: enforced,
          remaining: remaining,
          remainingToday: today,
          nextResetAt: resetAt ?? DateTime(2100),
        );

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

  // 早上 8 點前查的、8 點後才用：今天的是舊數字（#173 主審第 1 輪 P2）。
  group('過了今天場次的恢復時間', () {
    final reset = DateTime.utc(2026, 12, 10); // 台北早上 8 點
    final before = reset.subtract(const Duration(minutes: 1));
    final after = reset.add(const Duration(minutes: 1));
    PracticeFreeTrialStatus status(int remaining, int today) => (
          enforced: true,
          remaining: remaining,
          remainingToday: today,
          nextResetAt: reset,
        );

    test('今天用完：恢復時間之前擋；到了（含剛好那一刻）就是舊的，不擋', () {
      expect(practiceTrialBlockOf(status(3, 0), now: before),
          PracticeTrialBlock.daily);
      expect(practiceTrialBlockOf(status(3, 0), now: reset),
          PracticeTrialBlock.none);
      expect(practiceTrialBlockOf(status(3, 0), now: after),
          PracticeTrialBlock.none);
    });

    test('總數用完不會恢復：過了恢復時間照樣擋', () {
      expect(practiceTrialBlockOf(status(0, 0), now: after),
          PracticeTrialBlock.total);
    });

    test('圖鑑那一句：過了恢復時間不說「明天再來」', () {
      expect(
          practiceFreeTrialLine(status(3, 0), now: before), '免費試玩 剩 3 場・明天再來');
      expect(practiceFreeTrialLine(status(3, 0), now: after), '免費試玩 剩 3 場');
      expect(practiceFreeTrialLine(status(0, 0), now: after), '試玩用完了');
    });

    test('沒在算場次（沒有恢復時間）：不算過期', () {
      const PracticeFreeTrialStatus off = (
        enforced: false,
        remaining: 0,
        remainingToday: 0,
        nextResetAt: null,
      );
      expect(practiceFreeTrialTodayStale(off, now: after), isFalse);
      expect(practiceFreeTrialTodayStale(status(3, 0), now: before), isFalse);
      expect(practiceFreeTrialTodayStale(status(3, 0), now: reset), isTrue);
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
