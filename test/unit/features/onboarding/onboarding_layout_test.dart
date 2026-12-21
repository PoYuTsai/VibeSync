// test/unit/features/onboarding/onboarding_layout_test.dart
//
// onboarding 改版（Bruce 2026-11-02 實作報告 S1–S3）的排版小工具：
//   - OnboardingStage.heroHeight：大圖高度夾在下限與上限之間，太矮或字級放大就不放。
//   - parseOnboardingScenario：題庫情境拆成對話板的泡泡，拆不出來就回退整段字。
//   - breakAtCommaWhenEnlarged：字級放大才在逗號後換行，不斷在詞的中間。
//   - breakAtCommaWhenOverflowing：一行排不下才在逗號後換行（放大卡的副標）；
//     breakAfterWhenOverflowing 是可以指定斷點的一般版（v2.1 主卡副標沒有逗號）。
import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_intent_page.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_stage.dart';
import 'package:vibesync/features/onboarding/presentation/widgets/onboarding_visuals.dart';

void main() {
  group('OnboardingStage.heroHeight', () {
    double hero(double viewport, {double textScale = 1}) =>
        OnboardingStage.heroHeight(
          viewportHeight: viewport,
          contentReserve: 390,
          max: 260,
          textScale: textScale,
        );

    test('空間夠：夾在上限', () => expect(hero(707), 260));
    test('中間：可用高度扣掉保留高度', () => expect(hero(591), 201));
    test('低於下限 120：不放大圖', () {
      expect(hero(390 + 119), 0);
      expect(hero(390 + 120), 120);
    });
    test('字級大於 1.15 倍：不放大圖', () {
      expect(hero(707, textScale: 1.15), 260);
      expect(hero(707, textScale: 1.3), 0);
    });
  });

  group('parseOnboardingScenario', () {
    test('兩行：括號裡的情境變成小字，你是我、她是她', () {
      final parsed = parseOnboardingScenario(
        '你（Tinder 配對後）：我看你自介寫喜歡潛水，最近一次去哪\n'
        '她：綠島！！上個月剛去 超推',
      )!;
      expect(parsed.situation, 'Tinder 配對後');
      expect(parsed.lines, [
        (isMe: true, text: '我看你自介寫喜歡潛水，最近一次去哪'),
        (isMe: false, text: '綠島！！上個月剛去 超推'),
      ]);
    });

    test('沒有括號情境：小字是 null', () {
      final parsed = parseOnboardingScenario('你：週末都在幹嘛\n她：就逛街吧哈哈')!;
      expect(parsed.situation, isNull);
      expect(parsed.lines, hasLength(2));
    });

    test('6 句來回照順序拆，她那句的括號照原樣留著', () {
      final parsed = parseOnboardingScenario(
        '你：那家店我上次去排超久\n她：喔\n你：不過真的好吃欸\n她：哈哈\n'
        '你：你想去的話我可以帶路\n她：（已讀，沒有回）',
      )!;
      expect([for (final line in parsed.lines) line.isMe],
          [true, false, true, false, true, false]);
      expect(parsed.lines.last.text, '（已讀，沒有回）');
    });

    test('她的話裡有「——」或全形冒號也不影響', () {
      final parsed = parseOnboardingScenario(
        '你：感覺你話不多欸\n她：我慢熟啦哈哈，不過我剛剛看你限動——你那隻貓：自己養的？',
      )!;
      expect(parsed.lines.last.text, '我慢熟啦哈哈，不過我剛剛看你限動——你那隻貓：自己養的？');
    });

    test('有一行拆不出來：回 null，整段照舊顯示', () {
      expect(parseOnboardingScenario('朋友介紹認識，第一次私訊'), isNull);
      expect(parseOnboardingScenario('你：嗨\n（她隔天才回）\n她：抱歉剛看到'), isNull);
      expect(parseOnboardingScenario('你：'), isNull);
      expect(parseOnboardingScenario(''), isNull);
    });
  });

  group('breakAtCommaWhenEnlarged', () {
    test('沒放大：原樣', () {
      expect(
        breakAtCommaWhenEnlarged('丟對話截圖，看她亮什麼燈再出手', textScale: 1.15),
        '丟對話截圖，看她亮什麼燈再出手',
      );
    });

    test('放大：在第一個逗號後換行', () {
      expect(
        breakAtCommaWhenEnlarged('丟對話截圖，看她亮什麼燈再出手', textScale: 1.3),
        '丟對話截圖，\n看她亮什麼燈再出手',
      );
    });

    test('自我介紹在逗號後換行（v2.1：「我是 Sydney，你的 AI 戀愛教練。」）', () {
      expect(
        breakAtCommaWhenEnlarged(
          OnboardingIntentPage.introLine,
          textScale: 1.3,
        ),
        '我是 Sydney，\n你的 AI 戀愛教練。',
      );
    });

    test('第 2 個逗號不夠：原樣', () {
      expect(
        breakAtCommaWhenEnlarged(
          OnboardingIntentPage.introLine,
          textScale: 1.3,
          atComma: 2,
        ),
        OnboardingIntentPage.introLine,
      );
    });

    test('逗號不夠：原樣', () {
      expect(
        breakAtCommaWhenEnlarged('沒有逗號的句子', textScale: 1.3),
        '沒有逗號的句子',
      );
    });
  });

  group('breakAtCommaWhenOverflowing', () {
    const text = '百位風格各異的女孩，抽一位陪你練';
    const style = TextStyle(fontSize: 12);

    test('排得下：原樣', () {
      expect(
        breakAtCommaWhenOverflowing(text, style: style, maxWidth: 1000),
        text,
      );
    });

    test('排不下：在逗號後換行，不讓最後一個字單獨掉下去', () {
      expect(
        breakAtCommaWhenOverflowing(text, style: style, maxWidth: 130),
        '百位風格各異的女孩，\n抽一位陪你練',
      );
    });

    test('逗號前那段自己就排不進一行：不硬換行（免得多一行）', () {
      expect(
        breakAtCommaWhenOverflowing(text, style: style, maxWidth: 60),
        text,
      );
    });

    test('量的是傳進來的樣式：字距大到排不下就換行', () {
      const spaced = TextStyle(fontSize: 12, letterSpacing: 4);
      final plainWidth = (TextPainter(
        text: const TextSpan(text: text, style: style),
        textDirection: TextDirection.ltr,
      )..layout())
          .width;
      // 一般樣式剛好排得下的寬度，加了字距就排不下。
      expect(
        breakAtCommaWhenOverflowing(text,
            style: style, maxWidth: plainWidth + 1),
        text,
      );
      expect(
        breakAtCommaWhenOverflowing(
          text,
          style: spaced,
          maxWidth: plainWidth + 1,
        ),
        '百位風格各異的女孩，\n抽一位陪你練',
      );
    });

    test('一般版：沒有逗號的副標在指定的字後面換行（v2.1 主卡副標）', () {
      const subtitle = '從百位 AI 夥伴中抽一位';
      expect(
        breakAfterWhenOverflowing(
          subtitle,
          '夥伴中',
          style: style,
          maxWidth: 1000,
        ),
        subtitle,
      );
      expect(
        breakAfterWhenOverflowing(
          subtitle,
          '夥伴中',
          style: style,
          maxWidth: 130,
        ),
        '從百位 AI 夥伴中\n抽一位',
      );
      expect(
        breakAfterWhenOverflowing(subtitle, '找不到', style: style, maxWidth: 60),
        subtitle,
      );
    });

    test('沒有逗號或寬度無限：原樣', () {
      expect(
        breakAtCommaWhenOverflowing('沒有逗號的句子', style: style, maxWidth: 10),
        '沒有逗號的句子',
      );
      expect(
        breakAtCommaWhenOverflowing(
          text,
          style: style,
          maxWidth: double.infinity,
        ),
        text,
      );
    });
  });
}
