// 生活圈的自動補查計時器（「她們的動態」載入優化規格第 5 節的補查生命週期）。
//
// server 在正式開啟的回應裡帶 `refreshAfterMs` 時（第一頁確實沒有內容、或這一串還在等第一波留言，
// 而且補生成已經排進了背景），畫面等這麼久，再對同一頁純讀一次。一個畫面一份：
// - 同一個鍵這次進入只排一次：之後畫面重繪、補查回來還是空的，都不會再排。
// - 同時間只有一個在等。時間到了才看條件：畫面還在、在最上層、App 在前景，才交給 notifier 讀
//   （notifier 再確認帳號、沒有別的讀取在跑）；不然就當作取消。
// - 切走分頁、下拉重整、按重試、App 進背景，取消還沒到時間的那一次（[cancel]，讓 notifier 拿掉
//   「正在確認」）；離開畫面、或退回舊版畫面（[dispose]）只停掉計時，notifier 跟著畫面一起丟掉。
// - [schedule] 在畫面的 build 裡跑，build 裡不能改 provider：被新的取代的那一個，拿掉「正在確認」
//   留到這一幀之後。
import 'dart:async';

import 'package:flutter/widgets.dart';

class CircleAutoRefresh<K extends Object> {
  CircleAutoRefresh({required this.onCancel});

  /// 還沒到時間就被取消時呼叫：交給 notifier 拿掉補查的等待。[dispose] 時不呼叫。
  final void Function(K key) onCancel;

  final Set<K> _scheduled = <K>{};
  Timer? _timer;
  K? _pending;
  bool _disposed = false;

  /// 正在等的那一個；沒有就是 null。
  K? get pending => _pending;

  /// 排 [key] 的補查：這次進入還沒排過才排。排新的之前，先停掉還在等的那一個；它的 [onCancel]
  /// 留到這一幀之後（這裡在 build 裡跑）。
  void schedule(K key, int delayMs, void Function(K key) onFire) {
    if (_disposed || !_scheduled.add(key)) return;
    final superseded = _pending;
    if (superseded != null) {
      _timer?.cancel();
      scheduleMicrotask(() {
        if (!_disposed) onCancel(superseded);
      });
    }
    _pending = key;
    _timer = Timer(Duration(milliseconds: delayMs), () {
      _timer = null;
      _pending = null;
      onFire(key);
    });
  }

  /// 取消還在等的那一個（沒有就什麼都不做）。
  void cancel() {
    final key = _pending;
    if (key == null) return;
    _timer?.cancel();
    _timer = null;
    _pending = null;
    onCancel(key);
  }

  /// 離開畫面、或畫面退回舊版不再看這些查詢時：停掉計時，之後也不再排；不呼叫 [onCancel]（那時 provider
  /// 可能已經丟掉，不能再讀）。
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
    _pending = null;
  }
}

/// App 在前景：還不知道生命週期時（測試、剛啟動）當作在前景。
bool circleAppInForeground() {
  final state = WidgetsBinding.instance.lifecycleState;
  return state == null || state == AppLifecycleState.resumed;
}
