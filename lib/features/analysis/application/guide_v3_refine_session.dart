/// 任務卡「再調一下」整個 App 共用的狀態（#128 規格 3.2、3.5、3.7），由 composition root 建一份：
///
/// - **同一張卡的門**：依卡片身分排隊，同一時間只能有一筆在送；關掉面板不會中斷那一筆。
/// - **這次開 App 期間當成用完的卡**：成功了但計數寫不進去（3.2「先記再給」）。
/// - **每個帳號今天的免費剩餘次數**：跟伺服器的日期一起存；成功與 403 照回應那一組更新，同一天只往下，
///   日期比較舊的晚到回應丟掉（3.5）。送出中、上一次失敗時當成「送出後更新」。
/// - **功能停用**：伺服器回 `GUIDE_V3_REFINE_DISABLED` 之後，這次開 App 期間不再給入口（3.7）。
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

/// 面板上「今天還有幾次免費」那一段要怎麼講（3.5 的表）。
enum GuideV3RefineAllowanceKind {
  /// 還沒拿到伺服器回的剩餘次數，或已經換日：「今天前 10 次免費」。
  unknown,

  /// 送出中、上一次失敗：「今天的免費次數送出後更新」。
  pending,

  /// 「今天還有 M 次免費」。
  known,
}

class GuideV3RefineAllowanceView {
  const GuideV3RefineAllowanceView.unknown()
      : kind = GuideV3RefineAllowanceKind.unknown,
        remaining = null;

  const GuideV3RefineAllowanceView.pending()
      : kind = GuideV3RefineAllowanceKind.pending,
        remaining = null;

  const GuideV3RefineAllowanceView.known(int this.remaining)
      : kind = GuideV3RefineAllowanceKind.known;

  final GuideV3RefineAllowanceKind kind;
  final int? remaining;

  /// 今天的免費次數確定用完了（不是待確認）：不能再送出，換日後自己恢復。
  bool get exhaustedToday =>
      kind == GuideV3RefineAllowanceKind.known && remaining == 0;

  /// 面板那一行的後半段（任務卡的文案都不提「則」）。
  String get label => switch (kind) {
        GuideV3RefineAllowanceKind.unknown => '今天前 10 次免費',
        GuideV3RefineAllowanceKind.pending => '今天的免費次數送出後更新',
        GuideV3RefineAllowanceKind.known => '今天還有 $remaining 次免費',
      };
}

/// 伺服器的 UTC 日期格式（`YYYY-MM-DD`）。
String guideV3RefineUtcDay(DateTime time) {
  final utc = time.toUtc();
  String two(int value) => value.toString().padLeft(2, '0');
  return '${utc.year.toString().padLeft(4, '0')}-${two(utc.month)}-'
      '${two(utc.day)}';
}

final _utcDayPattern = RegExp(r'^\d{4}-\d{2}-\d{2}$');

class _Allowance {
  int? remaining;
  String? dayUtc;

  /// 上一次失敗時手機的 UTC 日期：同一天內當成「送出後更新」，換日就不算了（伺服器已經重新計算）。
  String? staleDayUtc;
  int inFlight = 0;
}

class GuideV3RefineSession extends ChangeNotifier {
  GuideV3RefineSession({DateTime Function()? now}) : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  final Map<String, Future<void>> _tails = {};
  final Map<String, int> _holders = {};
  final Set<String> _exhausted = {};
  final Map<String, _Allowance> _allowances = {};
  bool _disabled = false;

  /// 伺服器說這個功能停用了：這次開 App 期間不再給入口。
  bool get disabled => _disabled;

  void disable() {
    if (_disabled) return;
    _disabled = true;
    notifyListeners();
  }

  /// 這張卡有一筆在送（或在排隊）。
  bool isBusy(String cardKey) => (_holders[cardKey] ?? 0) > 0;

  /// 這張卡成功了但計數寫不進去：這次開 App 期間當成已經用完。
  bool isMarkedExhausted(String cardKey) => _exhausted.contains(cardKey);

  void markExhausted(String cardKey) {
    if (_exhausted.add(cardKey)) notifyListeners();
  }

  /// 同一張卡的門：前一筆做完（不論成敗）才輪到下一筆。[action] 要在放開門之前寫好計數。
  Future<T> withCardLane<T>(
    String cardKey,
    Future<T> Function() action,
  ) async {
    final previous = _tails[cardKey];
    final released = Completer<void>();
    _tails[cardKey] = released.future;
    _holders[cardKey] = (_holders[cardKey] ?? 0) + 1;
    notifyListeners();
    try {
      if (previous != null) await previous;
      return await action();
    } finally {
      final left = (_holders[cardKey] ?? 1) - 1;
      if (left <= 0) {
        _holders.remove(cardKey);
      } else {
        _holders[cardKey] = left;
      }
      if (identical(_tails[cardKey], released.future)) {
        _tails.remove(cardKey);
      }
      released.complete();
      notifyListeners();
    }
  }

  /// 這個帳號今天的免費次數要怎麼顯示。
  GuideV3RefineAllowanceView allowanceFor(String userId) {
    final allowance = _allowances[userId];
    if (allowance == null) return const GuideV3RefineAllowanceView.unknown();
    final today = guideV3RefineUtcDay(_now());
    if (allowance.inFlight > 0 || allowance.staleDayUtc == today) {
      return const GuideV3RefineAllowanceView.pending();
    }
    final remaining = allowance.remaining;
    if (allowance.dayUtc != today || remaining == null) {
      return const GuideV3RefineAllowanceView.unknown();
    }
    return GuideV3RefineAllowanceView.known(remaining);
  }

  /// 到下一次換日（UTC 0 點＝台灣早上 8 點）還有多久：面板開著跨過去要自己重新整理。
  Duration untilNextUtcDay() {
    final now = _now().toUtc();
    final next = DateTime.utc(now.year, now.month, now.day + 1);
    return next.difference(now);
  }

  /// 真的要送出了：送出中的帳號顯示「送出後更新」。
  void beginSend(String userId) {
    _allowances.putIfAbsent(userId, _Allowance.new).inFlight++;
    notifyListeners();
  }

  /// 送出結束。
  ///
  /// - [unchanged]：重播、一次都沒送出——數字不動。
  /// - 帶了 [remaining] 和 [dayUtc]（成功或 403 的那一組，而且原帳號、面板還在）：照那一組更新；日期比存的舊就丟掉，
  ///   同一天比存的多也丟掉（同一天只往下），日期比較新整組換掉。
  /// - 其他（失敗、回應沒帶、面板已經不在）：改成「送出後更新」。
  void endSend(
    String userId, {
    bool unchanged = false,
    int? remaining,
    String? dayUtc,
  }) {
    final allowance = _allowances.putIfAbsent(userId, _Allowance.new);
    if (allowance.inFlight > 0) allowance.inFlight--;
    if (!unchanged) {
      if (remaining != null &&
          remaining >= 0 &&
          dayUtc != null &&
          _utcDayPattern.hasMatch(dayUtc)) {
        _apply(allowance, remaining, dayUtc);
      } else {
        allowance.staleDayUtc = guideV3RefineUtcDay(_now());
      }
    }
    notifyListeners();
  }

  void _apply(_Allowance allowance, int remaining, String dayUtc) {
    final storedDay = allowance.dayUtc;
    if (storedDay != null && dayUtc.compareTo(storedDay) < 0) return;
    final storedRemaining = allowance.remaining;
    if (storedDay == dayUtc &&
        storedRemaining != null &&
        remaining > storedRemaining) {
      allowance.staleDayUtc = null;
      return;
    }
    allowance
      ..remaining = remaining
      ..dayUtc = dayUtc
      ..staleDayUtc = null;
  }
}
