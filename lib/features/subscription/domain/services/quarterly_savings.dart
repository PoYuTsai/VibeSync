import 'package:purchases_flutter/purchases_flutter.dart';

/// 以真實 store 價計算季繳相對於「月繳 ×3」的折扣徽章文字。
///
/// 任一價格缺失、幣別不一致、或沒有實際折扣時回傳 null（不顯示徽章），
/// 避免向用戶展示與 App Store 實價不符的優惠宣稱。
/// 百分比取 floor：寧可少報也絕不高報折扣。
String? quarterlySavingsLabel({
  required StoreProduct? monthly,
  required StoreProduct? quarterly,
}) {
  if (monthly == null || quarterly == null) return null;
  if (monthly.currencyCode != quarterly.currencyCode) return null;

  final monthlyPrice = monthly.price;
  final quarterlyPrice = quarterly.price;
  if (monthlyPrice <= 0 || quarterlyPrice <= 0) return null;

  final baseline = monthlyPrice * 3;
  if (quarterlyPrice >= baseline) return null;

  final percent = ((1 - quarterlyPrice / baseline) * 100).floor();
  if (percent < 1) return null;
  return '省 $percent%';
}

/// 付費頁顯示的扣款金額：App Store 給的字串，只拿掉整數金額後面的「.00」
///（NT$1,290.00 → NT$1,290），其他字原樣保留。
///
/// 這是使用者要付的錢，判斷比下面的月均價嚴格（PR #282 主審第 1 輪），三件事都成立才拿：
/// [StoreProduct.price] 本身就是整數、數字寫法合法（[_wholeStorePrice]）、兩邊完全相等
/// （不留誤差）。其他一律照原字串顯示，不自己改數字。
String storePriceLabel(StoreProduct product) {
  final text = product.priceString;
  final price = product.price;
  if (!price.isFinite || price != price.truncateToDouble()) return text;
  final match = _wholeStorePrice.firstMatch(text);
  if (match == null) return text;
  final integer = match.namedGroup('integer')!;
  // 千分位跟小數點是同一個符號（1.000.00）：看不出哪個是小數點。
  if (integer.contains(match.namedGroup('point')!)) return text;
  final amount = int.tryParse(integer.replaceAll(_nonDigit, ''));
  if (amount == null || amount != price) return text;
  return '${match.namedGroup('head')}$integer${match.namedGroup('tail')}';
}

/// 整個字串只有一個數字，寫法是「整數部分＋一個小數點＋1～3 個 0」。整數部分可以是沒有
/// 千分位、每 3 位一組而且符號前後一致（1,290、1.290、1'290、1 290），或印度的寫法
/// （1,29,900）；分組不合法（1.00.00）就不符合。
final _wholeStorePrice = RegExp(
  r"^(?<head>\D*)"
  r"(?<integer>"
  r"[1-9]\d{0,2}(?<group>[.,' \u00a0\u202f])\d{3}(?:\k<group>\d{3})*"
  r"|[1-9]\d?(?:,\d{2})+,\d{3}"
  r"|[1-9]\d*"
  r")"
  r"(?<point>[.,])0{1,3}"
  r"(?<tail>\D*)$",
);

/// 季繳的月均價小字（Onboarding 第 9 步）：扣款金額 ÷ 3，無條件進位到價格的最小位數
/// （寧可多算一點，也不把每月成本說少）。幣別符號、千分位、小數點照 StoreKit 的
/// priceString，只把數字換掉，整數金額跟扣款金額一樣不寫「.00」；整除時寫「平均每月」，
/// 進位過的寫「平均每月約」。
///
/// 這只是補充說明，扣款金額才是主角。解不出 priceString 的數字、解出來跟
/// [StoreProduct.price] 對不上、或算出來沒有比扣款金額小，就回傳 null 不顯示——
/// 寧可不寫，也不寫錯。
String? quarterlyMonthlyAverageLabel(StoreProduct? quarterly) {
  if (quarterly == null) return null;
  final parsed = _StorePriceFormat.tryParse(
    quarterly.priceString,
    quarterly.price,
  );
  if (parsed == null) return null;

  final chargeMinor = parsed.minorUnits;
  final averageMinor = (chargeMinor + 2) ~/ 3; // 無條件進位
  if (averageMinor <= 0 || averageMinor >= chargeMinor) return null;

  final average = parsed.format(averageMinor);
  return chargeMinor % 3 == 0 ? '平均每月 $average' : '平均每月約 $average';
}

/// priceString 裡的數字：一個數字開頭、一個數字結尾，中間可夾千分位或小數點
///（逗號、句點、撇號、一般／不換行空白）。
final _priceNumber = RegExp('\\d(?:[\\d.,\'   ]*\\d)?');
final _nonDigit = RegExp(r'\D');

/// 拆開 StoreKit 的價格字串：數字前後的幣別字樣原樣保留，換一個金額也照同一種寫法。
class _StorePriceFormat {
  const _StorePriceFormat({
    required this.prefix,
    required this.suffix,
    required this.decimals,
    required this.decimalSeparator,
    required this.groupSeparator,
    required this.minorUnits,
  });

  final String prefix;
  final String suffix;
  final int decimals;
  final String decimalSeparator;
  final String? groupSeparator;

  /// 金額換成最小單位（TWD 是元；兩位小數的幣別是分）。
  final int minorUnits;

  /// 兩種讀法（最後一個符號是小數點／全部都是千分位）都試，只收跟 [price]
  /// 對得上的那一種；都對不上（或數字長到裝不下）就是看不懂，回傳 null。
  static _StorePriceFormat? tryParse(String priceString, double price) {
    if (!price.isFinite || price <= 0) return null;
    final match = _priceNumber.firstMatch(priceString);
    if (match == null) return null;
    final number = match.group(0)!;
    final prefix = priceString.substring(0, match.start);
    final suffix = priceString.substring(match.end);

    // 兩種讀法用的是同一串數字，只差小數點在哪裡。
    final minorUnits = int.tryParse(number.replaceAll(_nonDigit, ''));
    if (minorUnits == null) return null;

    final candidates = <_StorePriceFormat>[
      _StorePriceFormat(
        prefix: prefix,
        suffix: suffix,
        decimals: 0,
        decimalSeparator: '',
        groupSeparator: _firstSeparator(number),
        minorUnits: minorUnits,
      ),
    ];
    final lastSeparator = number.lastIndexOf(_nonDigit);
    if (lastSeparator > 0) {
      final integerPart = number.substring(0, lastSeparator);
      final fraction = number.substring(lastSeparator + 1);
      if (fraction.length <= 3) {
        candidates.add(_StorePriceFormat(
          prefix: prefix,
          suffix: suffix,
          decimals: fraction.length,
          decimalSeparator: number[lastSeparator],
          groupSeparator: _firstSeparator(integerPart),
          minorUnits: minorUnits,
        ));
      }
    }

    for (final candidate in candidates) {
      final value = candidate.minorUnits / _unit(candidate.decimals);
      if ((value - price).abs() < 0.005) return candidate;
    }
    return null;
  }

  /// 用同一種寫法寫出另一個金額（最小單位）；小數全是 0 就不寫小數。
  String format(int minorUnits) {
    final unit = _unit(decimals);
    var integer = (minorUnits ~/ unit).toString();
    final separator = groupSeparator;
    if (separator != null) {
      final buffer = StringBuffer();
      for (var i = 0; i < integer.length; i++) {
        if (i > 0 && (integer.length - i) % 3 == 0) buffer.write(separator);
        buffer.write(integer[i]);
      }
      integer = buffer.toString();
    }
    if (minorUnits % unit == 0) return '$prefix$integer$suffix';
    final fraction = (minorUnits % unit).toString().padLeft(decimals, '0');
    return '$prefix$integer$decimalSeparator$fraction$suffix';
  }

  static String? _firstSeparator(String digits) {
    final index = digits.indexOf(_nonDigit);
    return index < 0 ? null : digits[index];
  }

  static int _unit(int decimals) {
    var unit = 1;
    for (var i = 0; i < decimals; i++) {
      unit *= 10;
    }
    return unit;
  }
}
