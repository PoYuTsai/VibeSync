import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/core/theme/app_typography.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_temperature_copy.dart';

import '../../../helpers/onboarding_test_harness.dart';

const _serverDir = 'supabase/functions/practice-chat';

String _server(String name) => File('$_serverDir/$name').readAsStringSync();

/// 伺服器真的會跑的程式（不含測試檔）：檔名 → 內容。
Map<String, String> _serverSources() => {
      for (final file in Directory(_serverDir).listSync().whereType<File>())
        if (file.path.endsWith('.ts') && !file.path.endsWith('_test.ts'))
          file.uri.pathSegments.last: file.readAsStringSync(),
    };

const _all = {
  ...kPracticeTemperatureUpCopy,
  ...kPracticeTemperatureFlatCopy,
  ...kPracticeTemperatureDownCopy,
};

/// 規格的 17 句「伺服器原文」，照規格表格的順序；右邊是現在寫在哪個伺服器檔。
const _onServer = <String, String>{
  '有接住她的情緒和前文，互動自然升溫。': 'temperature.ts',
  '你接住她的小測試，穩定又有一點幽默感。': 'temperature.ts',
  '低壓接住對話，讓互動穩定前進。': 'temperature.ts',
  '這句不用比分數，先不加不減。': 'temperature.ts',
  '套用提示回覆，維持不降溫': 'handler.ts',
  '低影響回合，先保守調整': 'handler.ts',
  '這句溫度先持平。': 'game_fsm.ts',
  '一直在幫她做事，這次先不加分': 'game_fsm.ts',
  '最近幾句都很短，這次先不加分': 'game_fsm.ts',
  '她這句回得有點防備，這一輪先不加溫。': 'temperature.ts',
  '整段聊下來她還沒那麼投入，溫度先停在這裡。': 'temperature.ts',
  '這句沒有接住她前面的情緒或梗。': 'temperature.ts',
  '她在測你穩不穩，這句有防禦感、沒有接穩。': 'temperature.ts',
  '回得有防禦感，會讓互動變硬。': 'temperature.ts',
  '這句有壓迫感，先放慢，讓她覺得你穩。': 'temperature.ts',
  '這句踩到界線或越界，先退回安全、低壓的互動。': 'temperature.ts',
  '這句讓她不舒服，先緩一緩。': 'temperature.ts',
};

/// 規格寫了、伺服器還沒加的原因（後面幾張 PR 才會加）。現在是空的：17 句都已經在伺服器。
/// 之後 App 先加了新的對照、伺服器還沒有時列在這裡；伺服器補上後下面的測試會紅，提醒搬到
/// [_onServer]。
const _notYetOnServer = <String>{};

/// 「她還在意剛剛那句」時伺服器給的階段字：規格在後面的 PR 才加，App 這邊照字顯示就好。
const _repairingStageLabel = '先聊原本的話題';

void main() {
  test('17 句短句表的左邊＝伺服器原文，一字不差（讀 .ts 檔比對）', () {
    expect(_all.length, 17);
    expect(
      {..._onServer.keys, ..._notYetOnServer},
      _all.keys.toSet(),
      reason: '短句表的每一句都要歸在「伺服器已有」或「伺服器尚未加入」其中一邊',
    );
    expect(_onServer.keys.toSet().intersection(_notYetOnServer), isEmpty);

    final sources = _serverSources();
    for (final MapEntry(key: reason, value: file) in _onServer.entries) {
      // 用引號包起來找：要是完整的一個字串，不是別句的一部分。
      expect(
        sources[file],
        contains('"$reason"'),
        reason: '$file 應該有這一句的原文：$reason',
      );
    }
    final everything = sources.values.join('\n');
    for (final reason in _notYetOnServer) {
      expect(
        everything,
        isNot(contains(reason)),
        reason: '伺服器已經加上這一句了，請把它從「尚未加入」搬到「已有」：$reason',
      );
    }
  });

  test('伺服器照判定寫的原因，App 每一句都有短句', () {
    final source = _server('temperature.ts');
    final learningReason = source.substring(
      source.indexOf('function learningReason('),
      source.indexOf('export function applyLearningClassification('),
    );
    final returned = RegExp('return "([^"]+)";')
        .allMatches(learningReason)
        .map((m) => m.group(1)!)
        .toSet();
    expect(returned.length, 9);
    expect(
      returned.difference(_all.keys.toSet()),
      isEmpty,
      reason: 'server 有、App 沒有短句的原因',
    );
  });

  test('多熟：14／15、29／30、39／40 換字，滿 40 照 server 給的字；server 改名時這裡會紅', () {
    final stages = _server('temperature.ts');
    expect(stages, contains('label: "建立熟悉中"'));
    expect(stages, contains('familiarity < 40'));
    String at(int? f, [String label = '建立熟悉中']) =>
        practiceStageText(familiarity: f, stageLabel: label);
    expect([null, 0, 14].map(at), everyElement('還不太熟'));
    expect([15, 29].map(at), everyElement('慢慢變熟'));
    expect([30, 39].map(at), everyElement('快混熟了'));
    for (final label in ['可以聊個人', '可以輕推曖昧']) {
      expect(stages, contains('label: "$label"'));
      expect(at(40, label), label);
      expect(at(100, label), label);
    }
    expect(at(12, '可以輕推曖昧'), '可以輕推曖昧');
    // 她還在意剛剛那句：伺服器給中性的字，不管多熟都照原字。
    expect(
      [0, 20, 80].map((f) => at(f, _repairingStageLabel)),
      everyElement(_repairingStageLabel),
    );
    // 這個字伺服器還沒加（規格排在後面的 PR）。加上的那天這條會紅：改成比對伺服器的原文。
    expect(
      _serverSources().values.join('\n'),
      isNot(contains(_repairingStageLabel)),
      reason: '伺服器已經有「$_repairingStageLabel」了，請改成跟伺服器的原文比對',
    );
  });

  test('原因跟數字對不上時，不顯示原因', () {
    const caught = '有接住她的情緒和前文，互動自然升溫。';
    const neutral = '低壓接住對話，讓互動穩定前進。';
    const missed = '這句沒有接住她前面的情緒或梗。';
    String? text(int delta, String reason) => practiceTemperatureSignalText(
          delta: delta,
          score: 40,
          reason: reason,
        );
    expect(text(2, caught), '有接到她剛說的');
    expect(text(0, caught), '這輪持平');
    expect(text(-1, caught), '這輪降溫，先放慢');
    expect(text(0, neutral), '這輪持平，接住她的心情或玩笑會升溫');
    expect(text(2, neutral), '這輪有升溫');
    expect(text(-2, neutral), '這輪降溫，先放慢');
    expect(text(-2, missed), '她剛說的，這句沒有接到');
    expect(text(0, missed), '她剛說的，這句沒有接到');
    expect(text(2, missed), '這輪有升溫');
    expect(text(1, '套用提示回覆，維持不降溫'), '這輪有升溫');
  });

  test('每一句只在規格寫的方向顯示，其他方向退回三句預設字', () {
    String? text(int delta, String reason) => practiceTemperatureSignalText(
          delta: delta,
          score: 40,
          reason: reason,
        );
    for (final MapEntry(key: reason, value: shown)
        in kPracticeTemperatureUpCopy.entries) {
      expect(text(3, reason), shown);
      expect(text(0, reason), '這輪持平');
      expect(text(-3, reason), '這輪降溫，先放慢');
    }
    for (final MapEntry(key: reason, value: shown)
        in kPracticeTemperatureFlatCopy.entries) {
      expect(text(3, reason), '這輪有升溫');
      expect(text(0, reason), shown);
      expect(text(-3, reason), '這輪降溫，先放慢');
    }
    for (final MapEntry(key: reason, value: shown)
        in kPracticeTemperatureDownCopy.entries) {
      expect(text(3, reason), '這輪有升溫');
      expect(text(0, reason), shown);
      expect(text(-3, reason), shown);
    }
  });

  test('畫面上的字照規格，一字不改', () {
    expect(_all.values.toList(), [
      '有接到她剛說的',
      '她想知道的，你有好好回',
      '這輪持平，接住她的心情或玩笑會升溫',
      '這輪不加不減',
      '照提示回，這輪不扣分',
      '這句沒判出來，先不加不減',
      '這輪持平',
      '一直在幫她做事，這次先不加分',
      '最近幾句都很短，這次先不加分',
      '她有點防備，這次先不加分',
      '整段看下來她還沒那麼投入，先停在這裡',
      '她剛說的，這句沒有接到',
      '她想知道的，這句沒回好',
      '這句有點防備，氣氛變硬了',
      '這句太急了，先放慢',
      '這句踩到她的界線，先退一步',
      '這句讓她不舒服，先緩一緩',
    ]);
    expect(_all.keys.toList(), _onServer.keys.toList());
    expect(kPracticeTemperatureFullText, '這次有接到，已經滿了');
  });

  test('99 到 100 顯示實際的 +1；100 再接到不說他回得普通', () {
    const caught = '有接住她的情緒和前文，互動自然升溫。';
    const passed = '你接住她的小測試，穩定又有一點幽默感。';
    const neutral = '低壓接住對話，讓互動穩定前進。';
    String? text(int delta, String reason, {int score = 100}) =>
        practiceTemperatureSignalText(
          delta: delta,
          score: score,
          reason: reason,
        );
    expect(text(1, caught), '有接到她剛說的');
    expect(text(0, caught), '這次有接到，已經滿了');
    expect(text(0, passed), '這次有接到，已經滿了');
    // 還沒滿就不說滿了。
    expect(text(0, caught, score: 99), '這輪持平');
    expect(text(0, neutral), '這輪持平，接住她的心情或玩笑會升溫');
    // 她還在防備而沒加分：滿分時也照實寫，不說「已經滿了」。
    const wary = '她這句回得有點防備，這一輪先不加溫。';
    expect(text(0, wary), '她有點防備，這次先不加分');
    expect(text(-1, wary), '這輪降溫，先放慢');
    // 整段看下來還沒那麼投入：停在上限寫原因，還有加到分就照平常寫。
    const ceiling = '整段聊下來她還沒那麼投入，溫度先停在這裡。';
    expect(text(0, ceiling), '整段看下來她還沒那麼投入，先停在這裡');
    expect(text(1, ceiling), '這輪有升溫');
  });

  test('只說這一輪發生什麼：不說她在試他、不叫他改聊什麼', () {
    for (final text in {..._all.values, kPracticeTemperatureFullText}) {
      for (final word in ['試', '測', '考你', '先聊聊', '多講', '多聊', '你自己']) {
        expect(text, isNot(contains(word)), reason: text);
      }
    }
  });

  test('他一直在跟她要資料：聊到一半只說持平，不唸他（留給拆解卡）', () {
    expect(_server('game_fsm.ts'), contains('return "這句溫度先持平。"'));
    expect(
      practiceTemperatureSignalText(delta: 0, score: 40, reason: '這句溫度先持平。'),
      '這輪持平',
    );
    for (final text in _all.values) {
      expect(text, isNot(contains('問了')), reason: text);
    }
  });

  test('不認得的原因、簡體原文都不顯示原文', () {
    String? text(int? delta, String? reason) => practiceTemperatureSignalText(
          delta: delta,
          score: 40,
          reason: reason,
        );
    expect(text(3, '回复展现了風格'), '這輪有升溫');
    expect(text(0, '互動維持穩定'), '這輪持平');
    expect(text(0, null), '這輪持平');
    expect(text(-2, ''), '這輪降溫，先放慢');
    expect(text(null, '套用提示回覆，維持不降溫'), isNull);
  });

  // App 最大只放大到 1.4 倍（lib/app/app.dart 的 maxScaleFactor）。真的畫面在
  // practice_chat_screen_style_test.dart 另外量。
  TextPainter painter(
    String text,
    double scale, {
    int lines = 1,
    String? fontFamily,
  }) =>
      TextPainter(
        text: TextSpan(
          text: text,
          style: AppTypography.caption.copyWith(
            height: 1.25,
            fontFamily: fontFamily,
          ),
        ),
        textDirection: TextDirection.ltr,
        textScaler: TextScaler.linear(scale),
        maxLines: lines,
      );

  /// 溫度計第一列要多寬：圖示 17、間距 6／8／8，加上三段字。
  double headerRow(String stage, {String? fontFamily}) =>
      17 +
      6 +
      (painter('升溫 100', 1.4, fontFamily: fontFamily)..layout()).width +
      8 +
      (painter(stage, 1.4, fontFamily: fontFamily)..layout()).width +
      8 +
      (painter('+11', 1.4, fontFamily: fontFamily)..layout()).width;

  // 測試字型每個字（含數字）都是一格寬，比真的字型寬，過了就一定放得下。
  testWidgets('每一句在 320 寬的手機上一行放得下；字放到最大也不超過兩行，三段多熟的字不會被切', (tester) async {
    final reasons = {
      ..._all.values,
      kPracticeTemperatureFullText,
      '這輪有升溫',
      '這輪持平',
      '這輪降溫，先放慢',
    };
    for (final width in [320.0, 375.0, 390.0]) {
      // 外距 32、內距 24、圖示 18
      final room = width - 32 - 24 - 18;
      for (final text in reasons) {
        expect((painter(text, 1)..layout()).width, lessThan(room),
            reason: '$width：$text');
        expect(
            (painter(text, 1.4, lines: 2)..layout(maxWidth: room))
                .didExceedMaxLines,
            isFalse,
            reason: '$width，1.4 倍：$text');
      }
      for (final stage in ['還不太熟', '慢慢變熟', '快混熟了']) {
        expect(headerRow(stage), lessThan(width - 32 - 24),
            reason: '$width，1.4 倍：$stage');
      }
    }
  });

  // 伺服器給的字比較長（6、7 個字），要用真的繁中字型量（數字比中文字窄）。CI 有裝字型。
  testWidgets('字放到最大，伺服器給的階段字在 320 寬也不會被切', (tester) async {
    final fonts = await tester.runAsync(loadOnboardingRealFonts) ?? false;
    if (!fonts) {
      markTestSkipped('這台機器沒有繁中字型');
      return;
    }
    for (final width in [320.0, 375.0, 390.0]) {
      for (final stage in ['可以聊個人', '可以輕推曖昧', _repairingStageLabel]) {
        expect(
          headerRow(stage, fontFamily: 'AppTC'),
          lessThan(width - 32 - 24),
          reason: '$width，1.4 倍：$stage',
        );
      }
    }
  });
}
