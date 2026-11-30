// 任務卡「再調一下」的 composition root（程式主審第 1 輪 P2-2）：登入的帳號換了（含登出）協調器就重建，記憶體裡的待確認
// 跟著清掉；整個 App 共用的狀態（同卡的門、功能停用）不跟著換。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/data/providers/analysis_providers.dart';
import 'package:vibesync/features/conversation/data/providers/conversation_providers.dart';

void main() {
  test('登入的帳號換了（含登出）協調器就重建；同一個帳號的權杖更新不重建；共用狀態不換', () async {
    final auth = StreamController<String?>.broadcast();
    addTearDown(auth.close);
    final container = ProviderContainer(
      overrides: [
        authConversationScopeProvider.overrideWith((ref) => auth.stream),
      ],
    );
    addTearDown(container.dispose);
    final subscription = container.listen(
      guideV3CardRefineCoordinatorProvider,
      (_, __) {},
    );
    addTearDown(subscription.close);

    Future<void> emit(String? userId) async {
      auth.add(userId);
      await Future<void>.delayed(Duration.zero);
    }

    await emit('user-a');
    final a = container.read(guideV3CardRefineCoordinatorProvider);
    final session = container.read(guideV3RefineSessionProvider);
    expect(identical(a.session, session), isTrue);

    // 同一個帳號再來一次（例如權杖更新）：不重建。
    await emit('user-a');
    expect(
      identical(container.read(guideV3CardRefineCoordinatorProvider), a),
      isTrue,
    );

    await emit('user-b');
    final b = container.read(guideV3CardRefineCoordinatorProvider);
    expect(identical(a, b), isFalse);

    await emit(null);
    final signedOut = container.read(guideV3CardRefineCoordinatorProvider);
    expect(identical(b, signedOut), isFalse);

    // 共用狀態（同卡的門、功能停用、今天的次數）整個 App 一份。
    expect(identical(signedOut.session, session), isTrue);
  });
}
