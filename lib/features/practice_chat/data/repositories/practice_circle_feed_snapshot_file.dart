// 首頁快照那一盒的檔案有幾個位元組（#234 主審第 1 輪 P1-2）：刪帳號要整盒清之前，看盒子是不是真的空的。
// 手機上看檔案；網頁版沒有檔案（Hive 存在瀏覽器裡），一律回 null，照記憶體判斷。
export 'practice_circle_feed_snapshot_file_stub.dart'
    if (dart.library.io) 'practice_circle_feed_snapshot_file_io.dart';
