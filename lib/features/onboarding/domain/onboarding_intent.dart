// lib/features/onboarding/domain/onboarding_intent.dart
//
// onboarding 轉換第 12 步：第 1 頁「你現在卡在哪一步？」的答案。
// [OnboardingIntent.wire] 同時是漏斗事件 `onboarding_intent.intent` 的值（server
// 白名單 ONBOARDING_INTENTS、docs/integrations/funnel-events-v1.md）與登入前
// 暫存 JSON 的值：改值要 client、server、文件同一批改。

/// 第 1 頁的四種答案。2026-11-23 Eric：analyze／opener／practice 登入後都先去練習室
/// 抽卡（OnboardingScreen.routeForIntent）；下面各值的註解是原本的意圖，漏斗照記。
enum OnboardingIntent {
  /// 她回我了：建好對象卡直接選截圖。
  analyze('analyze'),

  /// 剛配對：開場救星。
  opener('opener'),

  /// 還沒有對象：練習室圖鑑（第一次進去發首抽，決策 C）。
  practice('practice'),

  /// 先逛逛：不選路徑，直接去登入。2026-11-03 拿掉第 1 頁的「先逛逛」後 4 頁版不再
  /// 送；值保留，伺服器白名單、舊版 App 與手機裡還沒補送的佇列還會用到。
  browse('browse');

  const OnboardingIntent(this.wire);

  /// 送到伺服器、存進暫存的值。
  final String wire;

  /// 暫存讀回來時用；不認得的值回 null。
  static OnboardingIntent? fromWire(Object? value) {
    for (final intent in values) {
      if (intent.wire == value) return intent;
    }
    return null;
  }
}
