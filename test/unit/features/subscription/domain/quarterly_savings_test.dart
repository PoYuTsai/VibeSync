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
    String label(double price, String priceString, {String currency = 'TWD'}) =>
        storePriceLabel(
          StoreProduct(
            'starter_monthly',
            'description',
            'Starter',
            price,
            priceString,
            currency,
          ),
        );

    test('台幣整數金額拿掉「.00」', () {
      expect(label(590, r'NT$590.00'), r'NT$590');
      expect(label(1290, r'NT$1,290.00'), r'NT$1,290');
      expect(label(2490, r'NT$2,490.00'), r'NT$2,490');
      expect(label(1290000, r'NT$1,290,000.00'), r'NT$1,290,000');
      expect(label(1290, r'NT$1290.00'), r'NT$1290');
    });

    // Eric 的 iPhone（2026-12-26）：同樣是台幣，App Store 給的是只有錢字號的寫法。
    test('台幣只寫錢字號的整數金額也拿掉「.00」', () {
      expect(label(590, r'$590.00'), r'$590');
      expect(label(1290, r'$1,290.00'), r'$1,290');
      expect(label(2490, r'$2,490.00'), r'$2,490');
      expect(label(1290, r'$1290.00'), r'$1290');
      // 對不上、有零頭、不是台幣：原樣。
      expect(label(590, r'$1,290.00'), r'$1,290.00');
      expect(label(1290.5, r'$1,290.50'), r'$1,290.50');
      expect(label(1290, r'$1,290.00', currency: 'USD'), r'$1,290.00');
      expect(label(1290, r'$1,290.00', currency: 'HKD'), r'$1,290.00');
    });

    test('本來就沒有小數、真的有零頭、或跟 price 對不上：照原樣', () {
      expect(label(1290, r'NT$1,290'), r'NT$1,290');
      expect(label(1290.5, r'NT$1,290.50'), r'NT$1,290.50');
      expect(label(590, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(1290.004, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(1290.0000001, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(0, r'NT$0.00'), r'NT$0.00');
      expect(label(-1290, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(double.nan, r'NT$1,290.00'), r'NT$1,290.00');
      expect(label(double.infinity, r'NT$1,290.00'), r'NT$1,290.00');
    });

    test('不是台幣：寫法一樣也照原樣', () {
      expect(label(1290, r'NT$1,290.00', currency: 'USD'), r'NT$1,290.00');
      expect(label(20, r'$20.00', currency: 'USD'), r'$20.00');
      expect(label(19.99, r'$19.99', currency: 'USD'), r'$19.99');
      expect(label(1590, '1.590,00 €', currency: 'EUR'), '1.590,00 €');
      expect(label(1, 'KWD 1.000', currency: 'KWD'), 'KWD 1.000');
      expect(label(1290, "CHF 1'290.00", currency: 'CHF'), "CHF 1'290.00");
      expect(label(1290, r'HK$1,290.00', currency: 'HKD'), r'HK$1,290.00');
      expect(label(1290, r'NT$1,290.00', currency: 'twd'), r'NT$1,290.00');
      expect(label(1290, r'NT$1,290.00', currency: ''), r'NT$1,290.00');
    });

    // PR #282 兩輪與拆出來這張兩輪的主審反例：通用解析會把這些改成另一個金額。
    // 現在只收一種寫法，前後多任何字、分組不對、別種數字、正負號都照原樣。
    test('台幣但不是那一種寫法：照原樣', () {
      for (final text in [
        'NT\$590.0０', // 最後一位是全形 0
        'NT\$590.00０',
        'NT\$\uff11290.00',
        'NT\$590.00٠', // 阿拉伯數字
        r'NT$1.00.00',
        r'NT$12,90.00',
        r'NT$1,29,000.00',
        r'NT$1.290,00',
        r"NT$1'290.00",
        r'NT$1 290.00',
        r'NT$.1.00',
        r'NT$-1.00',
        'NT\$\u22121.00',
        r'NT$+1.00',
        r'-NT$1.00',
        r'NT$ 1,290.00',
        'NT\$\u00a01,290.00',
        r'NT$1,290.00 ',
        r' NT$1,290.00',
        'NT\$1,290.00\n',
        r'NT$1,290.0',
        r'NT$1,290.000',
        r'NT$0001.00',
        r'NT$1.00萬',
        r'NT$1.00 萬',
        r'NT$1.00 萬元',
        r'NT$1.00 千元',
        r'NT$1.00k',
        r'NT$1.00 M',
        'NT\$100.00¢', // ¢
        '¢100.00',
        r'NT$590.00 / 3 個月',
        r'$$1,290.00',
        r'$NT1,290.00',
        r'$ 1,290.00',
        r'$-1,290.00',
        r'$1,290.00$',
        r'US$1,290.00',
        r'HK$1,290.00',
        '\uff041,290.00', // 全形錢字號
        '\ufe691,290.00', // 小型錢字號
        r'1,290.00',
        r'NT1,290.00',
        r'nt$1,290.00',
        r'NT$$1,290.00',
        r'TWD 1,290.00',
        r'1,290.00 元',
        '價格',
        '',
      ]) {
        for (final price in [1.0, 100.0, 290.0, 590.0, 1290.0, 129000.0]) {
          expect(label(price, text), text, reason: '$text / $price');
        }
      }
    });

    test('掃一批金額：顯示的字串跟獨立算出來的完整預期一模一樣', () {
      String grouped(int amount) {
        final plain = '$amount';
        final buffer = StringBuffer();
        for (var i = 0; i < plain.length; i++) {
          if (i > 0 && (plain.length - i) % 3 == 0) buffer.write(',');
          buffer.write(plain[i]);
        }
        return buffer.toString();
      }

      for (var amount = 1;
          amount <= 1300000;
          amount += amount < 2000 ? 1 : 997) {
        final price = amount.toDouble();
        final comma = grouped(amount);
        expect(label(price, 'NT\$$amount.00'), 'NT\$$amount');
        expect(label(price, 'NT\$$comma.00'), 'NT\$$comma');
        expect(label(price, '\$$amount.00'), '\$$amount');
        expect(label(price, '\$$comma.00'), '\$$comma');
        expect(label(price + 1, '\$$comma.00'), '\$$comma.00');
        expect(label(price, '\$$comma.00', currency: 'USD'), '\$$comma.00');
        // price 對不上（差 1）、不是台幣：原樣。
        expect(label(price + 1, 'NT\$$comma.00'), 'NT\$$comma.00');
        expect(label(price, 'NT\$$comma.00', currency: 'USD'), 'NT\$$comma.00');
      }
    });

    test('超長數字不丟例外，照原樣', () {
      final huge = 'NT\$${'9' * 40}.00';
      expect(label(1290, huge), huge);
      expect(label(1e40, huge), huge);
      expect(label(1e15, r'NT$1,000,000,000,000,000.00'),
          r'NT$1,000,000,000,000,000.00');
    });
  });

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
      // 這個寫法不是台幣那一種：月均價照原本的小數位數寫。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, '1.590,00 €')),
        '平均每月 530,00 €',
      );
      // 台幣整數金額能被 3 整除：跟扣款金額一樣不寫「.00」。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1590, r'NT$1,590.00')),
        r'平均每月 NT$530',
      );
      expect(
        quarterlyMonthlyAverageLabel(quarterly(1290, r'$1,290.00')),
        r'平均每月 $430',
      );
      // 台幣但除不盡：照原字串算，保留小數（跟 main 相同）。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(3490, r'NT$3,490.00')),
        r'平均每月約 NT$1,163.34',
      );
      // 29.99 ÷ 3 = 9.9966… 進位成剛好 10：扣款金額有零頭，月均價照原本的小數位數寫，仍寫「約」。
      expect(
        quarterlyMonthlyAverageLabel(quarterly(29.99, r'$29.99')),
        r'平均每月約 $10.00',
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
