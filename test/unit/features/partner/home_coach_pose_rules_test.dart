// 首頁 v1.1 Sydney 姿勢規則（規格 §3、§6）：用固定亂數驗四個初始姿勢、
// 切回首頁的 0.2 臨界值，以及換姿勢時不會抽到原本那個。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/partner/presentation/widgets/home_coach_presence.dart';

import '../../../helpers/home_shell_harness.dart';

void main() {
  group('第一次建立首頁：四個姿勢等機率', () {
    for (final pose in HomeCoachPose.values) {
      test('nextInt(4) = ${pose.index} → ${pose.name}', () {
        final random = ScriptedRandom(ints: [pose.index]);
        expect(HomeCoachPoseRules.initial(random), pose);
        expect(random.draws, 1);
      });
    }
  });

  group('從報告或學習切回首頁', () {
    test('0.2 保持原姿勢，只抽一次', () {
      for (final pose in HomeCoachPose.values) {
        final random = ScriptedRandom(doubles: [0.2]);
        expect(HomeCoachPoseRules.onReturnHome(pose, random), pose);
        expect(random.draws, 1, reason: '保持時不再抽第二個數');
      }
    });

    test('0.9999 也保持原姿勢', () {
      final random = ScriptedRandom(doubles: [0.9999]);
      expect(
        HomeCoachPoseRules.onReturnHome(HomeCoachPose.tip, random),
        HomeCoachPose.tip,
      );
    });

    test('0.1999 一定換成另外三個之一（不會抽到自己）', () {
      for (final current in HomeCoachPose.values) {
        final picked = <HomeCoachPose>{};
        for (var step = 0; step < 3; step++) {
          final random = ScriptedRandom(doubles: [0.1999], ints: [step]);
          final next = HomeCoachPoseRules.onReturnHome(current, random);
          expect(next, isNot(current));
          expect(random.draws, 2);
          picked.add(next);
        }
        expect(
          picked,
          HomeCoachPose.values.toSet()..remove(current),
          reason: '其餘三個姿勢都抽得到',
        );
      }
    });

    test('0.0 也會換', () {
      final random = ScriptedRandom(doubles: [0.0], ints: [0]);
      expect(
        HomeCoachPoseRules.onReturnHome(HomeCoachPose.greeting, random),
        isNot(HomeCoachPose.greeting),
      );
    });

    test('換姿勢機率維持 0.2', () {
      expect(HomeCoachPoseRules.changeChance, 0.2);
    });
  });
}
