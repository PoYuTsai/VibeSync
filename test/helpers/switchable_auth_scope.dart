// 可以換帳號的登入狀態替身（authConversationScopeProvider）。
//
// [SwitchableAuthScope.current] 同時當作「寫入當下讀到的帳號」（正式版儲存庫讀
// Supabase 的目前使用者），測試用它模擬儲存庫比登入狀態串流先換人的那一段。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';

class SwitchableAuthScope {
  SwitchableAuthScope(this.current);

  /// 現在登入的帳號；null＝沒登入。
  String? current;

  final StreamController<String?> _changes =
      StreamController<String?>.broadcast();

  /// 先給現在的帳號，之後每次 [switchTo] 都送出新的。
  Stream<String?> stream() async* {
    yield current;
    yield* _changes.stream;
  }

  /// 換帳號（或給 null 登出）：寫入當下立刻讀到新的，登入狀態串流也送出新值。
  void switchTo(String? uid) {
    current = uid;
    _changes.add(uid);
  }

  Override get override =>
      authConversationScopeProvider.overrideWith((_) => stream());
}
