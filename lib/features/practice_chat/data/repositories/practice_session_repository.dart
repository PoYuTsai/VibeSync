import 'package:hive_ce/hive_ce.dart';
import 'package:uuid/uuid.dart';

import '../../domain/entities/practice_session.dart';

/// 最近練習場次的本地保存。以「visible thread（同一位對象）」為單位保留最近 5 段
/// 對話（local-only、加密）。同一位續玩多輪會共用一個 visiblePracticeThreadId，
/// 顯示與修剪都視為「一段對話」，不是多筆 session。
///
/// 另外留著的那一份（[saveKeeping]）只給「最近練習」看：[recentSessions] 不含它，接回、續聊與 [maxThreads] 都不算它。
class PracticeSessionRepository {
  PracticeSessionRepository(this._box);

  final Box<PracticeSession> _box;

  /// 最多保留幾「段對話」（visible thread），非 session 數。
  static const int maxThreads = 5;

  /// 另外留著的那一份的編號開頭：`kept:<依時間遞增的 uuid>:<原本那段對話的識別>`。
  static const String _keptPrefix = 'kept:';

  static bool _isKept(PracticeSession s) => s.id.startsWith(_keptPrefix);

  /// 寫入/更新一場，並把舊段修剪到只剩最近 [maxThreads] 段對話。
  Future<void> save(PracticeSession session) async {
    await _box.put(session.id, session);
    await _trim();
  }

  /// 存 [session]，並把它要蓋掉、同一個編號的 [finished] 另外留一份。兩筆一次寫入，留著的那份在前面。
  Future<void> saveKeeping(
    PracticeSession finished,
    PracticeSession session,
  ) async {
    final id = '$_keptPrefix${const Uuid().v7()}:${threadKeyOf(finished)}';
    await _box.putAll({
      id: finished.copyWith(id: id, visiblePracticeThreadId: id),
      session.id: session,
    });
    await _trim();
  }

  /// 最近對話，每段（visible thread）只取最新一輪，依該段最新時間新到舊，
  /// 最多 [maxThreads] 段。同一位續玩多輪只會出現一筆（最新一輪含完整逐字稿）。
  List<PracticeSession> recentSessions() {
    return _newestPerThread(_box.values).take(maxThreads).toList();
  }

  /// 「最近練習」列出來的：[recentSessions]，加上另外留著的，依時間新到舊。同一個編號的時間相同，蓋上去的排前面，
  /// 留著的依留下的先後，後留的在前。
  List<PracticeSession> historySessions() {
    return [...recentSessions(), ..._box.values.where(_isKept)]..sort((a, b) {
        final byTime = b.createdAt.compareTo(a.createdAt);
        if (byTime != 0 || !(_isKept(a) || _isKept(b))) return byTime;
        if (_isKept(a) != _isKept(b)) return _isKept(a) ? 1 : -1;
        return b.id.compareTo(a.id);
      });
  }

  /// 把多個 session 收斂成「每段對話最新一輪」，依時間新到舊。
  List<PracticeSession> _newestPerThread(Iterable<PracticeSession> sessions) {
    final sorted = sessions.where((s) => !_isKept(s)).toList()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final seen = <String>{};
    final result = <PracticeSession>[];
    for (final s in sorted) {
      if (seen.add(threadKeyOf(s))) result.add(s);
    }
    return result;
  }

  PracticeSession? getById(String id) => _box.get(id);

  Future<void> delete(String id) => _box.delete(id);

  /// 同一位的跨輪識別。舊場無 [visiblePracticeThreadId] → 以 [id] 自成一段。
  static String threadKeyOf(PracticeSession s) =>
      s.visiblePracticeThreadId ?? s.id;

  /// 刪掉某段對話（visible thread）的所有輪次。只刪最新一場會讓舊輪又浮出來，
  /// 故一律連同同 threadKey 的全部 local session 一起刪。
  Future<void> deleteVisibleThread(String threadKey) async {
    final ids = _box.values
        .where((s) => threadKeyOf(s) == threadKey)
        .map((s) => s.id)
        .toList();
    await _box.deleteAll(ids);
  }

  /// 以「段對話」為單位修剪：保留最近 [maxThreads] 段；被淘汰的段，連同其
  /// 所有輪次一起刪。同一位續玩 3 輪只佔 1 段名額，不會擠掉其他段。
  ///
  /// 另外留著的不佔名額，留到原本那段會被淘汰的時候：有 [maxThreads] 段別的對話比它新。
  Future<void> _trim() async {
    final newest = _newestPerThread(_box.values);
    if (newest.length < maxThreads) return;
    final recent = newest.take(maxThreads);
    final keepThreads = recent.map(threadKeyOf).toSet();
    final stale = _box.values
        .where((s) => _isKept(s)
            ? recent.every((t) =>
                t.createdAt.isAfter(s.createdAt) &&
                !s.id.endsWith(':${threadKeyOf(t)}'))
            : !keepThreads.contains(threadKeyOf(s)))
        .map((s) => s.id)
        .toList();
    if (stale.isEmpty) return;
    await _box.deleteAll(stale);
  }
}

/// 只給一個聊天控制器用的檢視（#174；#176 主審第 1 輪 P1-1）：[isStale] 回 true 之後（換帳號、清理中、清不掉、
/// 清過本機資料，見 `PracticeLocalDataFence`），讀回空的，寫入、刪除一律略過。這個控制器還在路上的工作晚回來，
/// 不會把剛清掉的場次寫回去；換帳號或清理還沒成功時也讀不到手機上的場次。
class FencedPracticeSessionRepository extends PracticeSessionRepository {
  FencedPracticeSessionRepository(this._inner, this._isStale)
      : super(_inner._box);

  final PracticeSessionRepository _inner;
  final bool Function() _isStale;

  @override
  Future<void> save(PracticeSession session) async {
    if (_isStale()) return;
    await _inner.save(session);
  }

  @override
  Future<void> saveKeeping(
    PracticeSession finished,
    PracticeSession session,
  ) async {
    if (_isStale()) return;
    await _inner.saveKeeping(finished, session);
  }

  @override
  List<PracticeSession> recentSessions() =>
      _isStale() ? const [] : _inner.recentSessions();

  @override
  List<PracticeSession> historySessions() =>
      _isStale() ? const [] : _inner.historySessions();

  @override
  PracticeSession? getById(String id) => _isStale() ? null : _inner.getById(id);

  @override
  Future<void> delete(String id) async {
    if (_isStale()) return;
    await _inner.delete(id);
  }

  @override
  Future<void> deleteVisibleThread(String threadKey) async {
    if (_isStale()) return;
    await _inner.deleteVisibleThread(threadKey);
  }
}
