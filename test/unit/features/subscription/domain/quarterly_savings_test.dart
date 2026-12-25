import 'package:flutter_test/flutter_test.dart';
import 'package:purchases_flutter/purchases_flutter.dart';
import 'package:vibesync/features/subscription/domain/services/quarterly_savings.dart';

void main() {
  StoreProduct product({
    required double price,
    String currencyCode = 'TWD',
  }) {
    return StoreProduct(
      'product_id',
      'description',
      'title',
      price,
      'NT\$$price',
      currencyCode,
    );
  }

  group('quarterlySavingsLabel', () {
    test('computes savings vs three months of monthly price', () {
      final label = quarterlySavingsLabel(
        monthly: product(price: 590),
        quarterly: product(price: 1290),
      );
      // 1 - 1290 / (590 * 3) = 27.11% → floor 27
      expect(label, '省 27%');
    });

    test('floors instead of rounding so savings are never overstated', () {
      final label = quarterlySavingsLabel(
        monthly: product(price: 100),
        quarterly: product(price: 205),
      );
      // 1 - 205 / 300 = 31.67% → floor 31, not 32
      expect(label, '省 31%');
    });

    test('returns null when monthly product is missing', () {
      expect(
        quarterlySavingsLabel(monthly: null, quarterly: product(price: 1290)),
        isNull,
      );
    });

    test('returns null when quarterly product is missing', () {
      expect(
        quarterlySavingsLabel(monthly: product(price: 590), quarterly: null),
        isNull,
      );
    });

    test('returns null when currencies differ', () {
      expect(
        quarterlySavingsLabel(
          monthly: product(price: 590, currencyCode: 'TWD'),
          quarterly: product(price: 39, currencyCode: 'USD'),
        ),
        isNull,
      );
    });

    test('returns null when quarterly price offers no savings', () {
      expect(
        quarterlySavingsLabel(
          monthly: product(price: 590),
          quarterly: product(price: 1770),
        ),
        isNull,
      );
    });

    test('returns null when savings floor below 1%', () {
      expect(
        quarterlySavingsLabel(
          monthly: product(price: 590),
          quarterly: product(price: 1765),
        ),
        isNull,
      );
    });

    test('returns null when monthly price is zero or negative', () {
      expect(
        quarterlySavingsLabel(
          monthly: product(price: 0),
          quarterly: product(price: 1290),
        ),
        isNull,
      );
    });

    test('returns null when quarterly price is zero or negative', () {
      expect(
        quarterlySavingsLabel(
          monthly: product(price: 590),
          quarterly: product(price: 0),
        ),
        isNull,
      );
    });
  });

  group('storePriceLabel', () {
    String label(double price, String priceString) => storePriceLabel(
          StoreProduct(
            'starter_monthly',
            'description',
            'Starter',
            price,
            priceString,
            'TWD',
          ),
        );

    test('整數金額拿掉「.00」，幣別符號與千分位照原字串', () {
      expect(label(590, r'NT$590.00'), r'NT$590');
      expect(label(1290, r'NT$1,290.00'), r'NT$1,290');
      expect(label(1590, '1.590,00 €'), '1.590 €');
      expect(label(129900, '₹1,29,900.00'), '₹1,29,900');
    });

    test('本來就沒有小數、或真的有零頭：照原樣', () {
      expect(label(1290, r'NT$1,290'), r'NT$1,290');
      expect(label(19.99, r'$19.99'), r'$19.99');
      expect(label(19.5, r'$19.50'), r'$19.50');
      // 千分位不是小數點：1.000 是一千，不能變成 1。
      expect(label(1000, '1.000 €'), '1.000 €');
    });

    test('看不懂或跟 price 對不上：照 App Store 的字串，不自己改', () {
      expect(label(1290, '價格'), '價格');
      expect(label(590, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(0, r'NT$0.00'), r'NT$0.00');
    });

    // PR #282 主審第 1 輪 P1：沿用月均價的 0.005 容許值，會把真的有零頭的價格當整數。
    test('price 本身不是整數：字串寫得像整數也照原樣', () {
      for (final price in [1.001, 1.004, 1.005, 1.006]) {
        expect(label(price, 'KWD 1.000'), 'KWD 1.000', reason: '$price');
      }
      expect(label(1290.004, r'NT$1,290.00'), r'NT$1,290.00');
      // 三位小數的幣別，price 剛好是整數才拿掉。
      expect(label(1, 'KWD 1.000'), 'KWD 1');
      expect(label(1290, 'KWD 1,290.000'), 'KWD 1,290');
    });

    // PR #282 主審第 1 輪 P1：分隔符不合法時不能改寫，不然會變成另一個金額。
    test('分隔符或分組不合法：照原樣', () {
      expect(label(100, r'$1.00.00'), r'$1.00.00');
      expect(label(100, '1,00,00 €'), '1,00,00 €');
      expect(label(1, "CHF 1'000"), "CHF 1'000");
      expect(label(1290, r'$12,90.00'), r'$12,90.00');
      expect(label(1000, r'$1.000.00'), r'$1.000.00');
      expect(label(1000, '1.000.000'), '1.000.000');
      expect(label(1290000, r"$1,290'000.00"), r"$1,290'000.00");
      expect(label(590, r'NT$590.00 / 3 個月'), r'NT$590.00 / 3 個月');
    });

    test('各種合法的千分位寫法', () {
      expect(label(1290, "CHF 1'290.00"), "CHF 1'290");
      expect(label(1290, '1 290,00 kr'), '1 290 kr');
      expect(label(1290, '1\u00a0290,00\u00a0kr'), '1\u00a0290\u00a0kr');
      expect(label(1290, '1\u202f290,00 €'), '1\u202f290 €');
      expect(label(1290000, r'NT$1,290,000.00'), r'NT$1,290,000');
      expect(label(1290, r'NT$1290.00'), r'NT$1290');
    });

    test('超長數字不丟例外，照原樣', () {
      final huge = 'NT\$${'9' * 40}.00';
      expect(label(1290, huge), huge);
      expect(label(1e40, huge), huge);
    });
  });

  // Onboarding 第 9 步：購買版季繳卡的灰色月均價小字。
  group('quarterlyMonthlyAverageLabel', () {
    StoreProduct quarterly(double price, String priceString) => StoreProduct(
          'starter_quarterly',
          'description',
          'Starter',
          price,
          priceString,
          'TWD',
          subscriptionPeriod: 'P3M',
        );

    test('整除：平均每月，幣別符號照 StoreKit 的字串', () {
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, r'NT$1,590')),
        r'平均每月 NT$530',
      );
    });

    test('除不盡：無條件進位，千分位照原本的寫法，加「約」', () {
      // 3490 ÷ 3 = 1163.33…
      expect(
        quarterlyMonthlyAverageLabel(quarterly(3490, r'NT$3,490')),
        r'平均每月約 NT$1,164',
      );
      // 2000 ÷ 3 = 666.67… → 667，不是四捨五入也不是捨去成 666。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(2000, '¥2,000')),
        '平均每月約 ¥667',
      );
    });

    test('有小數的幣別：進位到最小單位，小數點與幣別位置照原字串', () {
      // 19.99 ÷ 3 = 6.6633… → 6.67
      expect(
        quarterlyMonthlyAverageLabel(quarterly(19.99, r'$19.99')),
        r'平均每月約 $6.67',
      );
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, '1.590,00 €')),
        '平均每月 530 €',
      );
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, r'NT$1,590.00')),
        r'平均每月 NT$530',
      );
      // 29.99 ÷ 3 = 9.9966… 進位成剛好 10：不寫小數，但仍寫「約」。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(29.99, r'$29.99')),
        r'平均每月約 $10',
      );
      // 除不盡才留小數。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(20, r'$20.00')),
        r'平均每月約 $6.67',
      );
    });

    test('永遠比扣款金額小、而且乘回 3 不會少於扣款金額（不少報每月成本）', () {
      for (var price = 3; price <= 6000; price += 7) {
        final label = quarterlyMonthlyAverageLabel(
          quarterly(price.toDouble(), 'NT\$$price'),
        );
        final average = int.parse(label!.replaceAll(RegExp(r'\D'), ''));
        expect(average, lessThan(price), reason: '$price');
        expect(average * 3, greaterThanOrEqualTo(price), reason: '$price');
        expect(average * 3 - price, lessThan(3), reason: '$price');
      }
    });

    test('看不懂或對不上就不顯示', () {
      expect(quarterlyMonthlyAverageLabel(null), isNull);
      // 字串跟 price 對不上（解析錯就不寫）。
      expect(quarterlyMonthlyAverageLabel(quarterly(1590, r'NT$590')), isNull);
      expect(quarterlyMonthlyAverageLabel(quarterly(1590, '價格')), isNull);
      expect(quarterlyMonthlyAverageLabel(quarterly(0, r'NT$0')), isNull);
      // 超長數字不丟例外。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, 'NT\$${'9' * 40}.00')),
        isNull,
      );
      // 小到除不出比扣款金額小的數字。
      expect(quarterlyMonthlyAverageLabel(quarterly(1, r'NT$1')), isNull);
    });
  });
}
