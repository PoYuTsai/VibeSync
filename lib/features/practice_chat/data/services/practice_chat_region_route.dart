import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

/// practice-chat 指定執行的區域：正式資料庫所在的雪梨（「她們的動態」載入優化 S3，規格 4.3）。
///
/// 不指定時，Supabase 在離使用者最近的區域跑 Edge 函式（台灣的使用者是東京），每一次讀寫資料庫都要
/// 跨區：Eric 2026-12-17 量到計時 log 的 `region` 全是 ap-northeast-1，資料庫在 ap-southeast-2。
/// 指定雪梨後，函式跟資料庫在同一區。資料庫搬到別區時，這裡要一起改。
const String kPracticeChatFunctionRegion = 'ap-southeast-2';

/// 只有這兩種請求指定區域：「她們的動態」首頁的正式開啟與自動補查（#231 主審第 1 輪後縮小，Bruce
/// 2026-12-17）。兩種都不扣次；遇到不是 practice-chat 錯誤代碼的錯誤，只當成這一次讀取失敗（正式開啟
/// 顯示重試，自動補查停掉這一次的補查），不會記下別的狀態。
///
/// 其他請求一律不指定，也不經過路由，跟指定之前完全一樣。聊天、提示、拆解卡、翻牌會照狀態碼清掉防重複扣次
/// 的編號，或顯示額度用完；指定的那一區自己出錯時回的狀態碼，會被當成 practice-chat 的拒絕（主審第 1 輪
/// P1）。要把別的請求加進來，另開一張 PR，先確認那一種請求怎麼處理平台自己的錯誤與逾時。
const Set<String> kPracticeChatRegionPinnedModes = {
  'practice_circle_feed',
  'practice_circle_feed_read',
};

/// 指定區域的請求送出後過了這麼久還沒回，這次開 App 接下來的請求就不再指定（#231 主審第 1 輪 P1）。
///
/// 比首頁畫面等的 16 秒（`kPracticeCircleFeedRequestTimeout`）短：畫面放棄的時候，路由一定已經退回，
/// 使用者按重試就走預設區域。首頁的讀取平常幾秒內就回（#227 量到在東京執行時，伺服器時間的中位數約
/// 2～3 秒），正常的時候碰不到。
const Duration kPracticeChatRegionSlowFallback = Duration(seconds: 8);

/// 送首頁那兩種讀取時要指定的區域，以及什麼時候退回預設區域（S3 的安全網）。
///
/// - 指定區域後，那一區出問題時 Supabase 不會自動改到別區（官方文件 Regional Invocations）。所以那一區
///   沒有答覆，或送出後過了 [kPracticeChatRegionSlowFallback] 還沒回，這次開 App 接下來的請求都不再
///   指定，交給 Supabase 照預設挑（台灣是東京，也就是指定之前的樣子）。重開 App 才會再指定。
/// - 沒有答覆：連不上（送不出去、連線中斷），或回應不是 practice-chat 自己發的錯誤（見
///   [isPracticeChatAnswer]）。
/// - 路由本身不重送，也不取消：失敗的那一次照原樣丟回給呼叫端；回得慢的那一次照樣等它回來，畫面自己的
///   逾時照舊。要不要再送一次由呼叫端決定：正式開啟會排背景生成，自動重送可能多排一次，所以只有使用者按重試
///   或下拉重整才再送；太慢或失敗時自動多送的那一次是純讀取，不經過路由（`circleReadWithBackup`）。備援先讀到、
///   正式開啟還卡在路上時，往下翻的那一頁也不經過路由：不然會在退回之前送到同一區，跟著卡住。那一頁自己的備援就反過來
///   照平常經過路由。
/// - 網頁版不指定（[region] 是 null）：指定時 client 會帶 `x-region` 標頭，practice-chat 的跨網域設定
///   （`corsHeaders`）沒有放行它，瀏覽器會擋下請求。
class PracticeChatRegionRoute {
  PracticeChatRegionRoute({
    required String? region,
    Duration slowFallback = kPracticeChatRegionSlowFallback,
  })  : _region = region,
        _slowFallback = slowFallback;

  String? _region;
  final Duration _slowFallback;

  /// 現在送出的請求要指定的區域；null＝不指定。
  String? get region => _region;

  /// 用現在的區域呼叫 [send] 一次，不重送。
  ///
  /// [send] 在這裡同步呼叫，前面沒有 await：呼叫端送出前的同步檢查（`PracticeRequestGuard`）仍然緊接著
  /// 送出，中間不會換人。指定區域時，計時也在送出前同步排好，回來了（不論成功失敗）就取消。
  Future<T> run<T>(Future<T> Function(String? region) send) async {
    final region = _region;
    if (region == null) return send(null);
    final slow = Timer(_slowFallback, () => _fallBack(region));
    try {
      return await send(region);
    } on FunctionException catch (e) {
      if (!isPracticeChatAnswer(e)) _fallBack(region);
      rethrow;
    } on Exception {
      _fallBack(region);
      rethrow;
    } finally {
      slow.cancel();
    }
  }

  void _fallBack(String region) {
    // 同時有好幾個請求在路上時，只在還指定著這一區時改；已經退回就不再動。
    if (_region == region) _region = null;
  }
}

/// 這個錯誤是 practice-chat 自己回的（函式在那一區跑起來了），還是那一區沒有答覆。
///
/// - practice-chat 自己回的錯誤，不論狀態碼一律是 `{error: <代碼>}`，代碼不是空的：例如生活圈讀取失敗的
///   500（`practice_circle_failed`）、新版讀取不支援的 400（`invalid_mode`、`invalid_read_version`）。
/// - 401 也算有答覆：權杖過期或無效，平台在送進函式之前就擋下，跟區域無關。
/// - 其他沒有這個代碼（或代碼是空字串）的錯誤，都算那一區沒有答覆：例如函式起不來、平台逾時、那一區找不到
///   這支函式，或平台不接受指定的區域。退回之後就跟指定之前一樣，所以寧可多退回，也不要該退回時沒退回。
bool isPracticeChatAnswer(FunctionException e) {
  if (e.status == 401) return true;
  final details = e.details;
  if (details is! Map) return false;
  final error = details['error'];
  return error is String && error.trim().isNotEmpty;
}

/// App 這一次執行共用的一份。網頁版不指定。
final PracticeChatRegionRoute practiceChatRegionRoute = PracticeChatRegionRoute(
  region: kIsWeb ? null : kPracticeChatFunctionRegion,
);

/// 正式 App 送 practice-chat 的共同做法，用 Supabase functions client 送出。
///
/// [kPracticeChatRegionPinnedModes] 裡的請求照 [route]（預設 [practiceChatRegionRoute]）指定區域；其他
/// 請求不指定、也不經過路由，跟指定之前一樣。functions_client 2.5.0 指定區域時，會同時帶 `x-region`
/// 標頭與 `forceFunctionRegion` 參數；不指定時兩個都不帶。
///
/// [pinRegion] 是 false：這一次不論哪一種請求都不指定、不經過路由。給第一頁與翻頁的備援讀取
/// （`circleReadWithBackup`），以及正式開啟還卡在路上時的翻頁用：那一區太慢或失敗時才會送，不能又送到同一區。
Future<FunctionResponse> invokePracticeChatFunction(
  FunctionsClient functions,
  String functionName, {
  required Map<String, dynamic> body,
  Map<String, String>? headers,
  PracticeChatRegionRoute? route,
  bool pinRegion = true,
}) {
  Future<FunctionResponse> send(String? region) => functions.invoke(
        functionName,
        body: body,
        headers: headers,
        region: region,
      );
  if (!pinRegion || !kPracticeChatRegionPinnedModes.contains(body['mode'])) {
    return send(null);
  }
  return (route ?? practiceChatRegionRoute).run(send);
}
