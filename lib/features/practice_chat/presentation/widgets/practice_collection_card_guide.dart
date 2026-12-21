// 圖鑑 14（規格 v2.1 §5）：onboarding 帶進圖鑑（guide=1）之後的第一筆成功抽卡，收卡後指著
// 那張新卡，告訴使用者點卡進入練習。
//
// 這裡只記錄圖鑑頁本來就有的事件（抽牌開始、抽牌結束、揭曉、收卡、資料換一份），不碰動畫、
// 伺服器或抽卡邏輯。事件可能不照順序到（減少動態效果時揭曉與收卡會和抽牌結束擠在同一刻），
// 所以每件各自記下，用 [CollectionCardGuideTracker.readyTarget] 同一個判斷重算。卡片真的點得到
// （版面完成、抽卡層退場、捲動到位）由圖鑑頁量過之後才呼叫 [CollectionCardGuideTracker.show]。

/// 14 走到哪一步。
enum CollectionCardGuidePhase {
  /// 還在等這次引導的第一筆成功抽卡。
  waiting,

  /// 抽到了：等揭曉、收卡、解鎖對上同一位，而且那張卡真的點得到。
  pending,

  /// 正在指著那張卡（直到使用者點卡或關閉）。
  showing,

  /// 結束了，不再出現：點了卡、關閉、離頁、資料換了一份、抽到抽前就有的角色、或又開始新一抽。
  done,
}

/// 這次引導「第一筆成功抽卡」的狀態。只活在這一次進圖鑑的頁面裡，不寫進手機。
class CollectionCardGuideTracker {
  /// [enabled]：這次是不是從 onboarding（guide=1）進來的。不是就一開始就結束。
  CollectionCardGuideTracker({required bool enabled})
      : _phase = enabled
            ? CollectionCardGuidePhase.waiting
            : CollectionCardGuidePhase.done;

  CollectionCardGuidePhase _phase;

  /// 最新那一抽（只有它的結果算數；開始新的一抽就換掉）。
  _DrawCandidate? _candidate;

  CollectionCardGuidePhase get phase => _phase;
  bool get isPending => _phase == CollectionCardGuidePhase.pending;
  bool get isShowing => _phase == CollectionCardGuidePhase.showing;

  /// 這次抽到的那一位（抽到了、還在等或正在指著時才有）。
  String? get targetId =>
      isPending || isShowing ? _candidate?.succeededId : null;

  /// 真的開始抽牌（抽牌狀態從「不在抽」變成「抽牌中」）。
  ///
  /// [unlockedBefore]：抽之前已收藏的角色；圖鑑還沒讀到就是 null（不知道不等於沒有）。已經抽到過
  /// 一次（還在等或正在指著）又開始新的一抽，就不再指著上一張，整個結束。
  void drawStarted({required int generation, Set<String>? unlockedBefore}) {
    switch (_phase) {
      case CollectionCardGuidePhase.waiting:
        _candidate = _DrawCandidate(
          generation: generation,
          unlockedBefore:
              unlockedBefore == null ? null : Set.unmodifiable(unlockedBefore),
        );
      case CollectionCardGuidePhase.pending:
      case CollectionCardGuidePhase.showing:
        finish();
      case CollectionCardGuidePhase.done:
        break;
    }
  }

  /// 抽牌結束。[succeededProfileId] 是成功揭曉的那一位；沒成功（取消、斷線、402、409 待確認、
  /// 429、伺服器拒絕）就是 null：這一抽作廢，之後真的重試成功再照新的一抽判斷。
  void drawEnded({String? succeededProfileId}) {
    final candidate = _candidate;
    if (_phase != CollectionCardGuidePhase.waiting || candidate == null) return;
    if (succeededProfileId == null) {
      _candidate = null;
      return;
    }
    // 確定抽之前就收藏了：這筆是重複角色，不算第一次認識，不出新手提示。
    if (candidate.unlockedBefore?.contains(succeededProfileId) ?? false) {
      finish();
      return;
    }
    candidate.succeededId = succeededProfileId;
    _phase = CollectionCardGuidePhase.pending;
  }

  /// 儀式揭曉的是誰（減少動態效果時可能比 [drawEnded] 早到）。
  void revealed(String profileId) {
    if (_phase == CollectionCardGuidePhase.waiting ||
        _phase == CollectionCardGuidePhase.pending) {
      _candidate?.revealedId = profileId;
    }
  }

  /// 收卡的光球落在誰身上（光球到了不代表抽卡層已經退場，這裡只記下來）。
  void archived(String profileId) {
    if (_phase == CollectionCardGuidePhase.waiting ||
        _phase == CollectionCardGuidePhase.pending) {
      _candidate?.archivedId = profileId;
    }
  }

  /// 練習資料換了一份（換帳號、登出、重新整理、重新放行）。還沒抽到：丟掉抽到一半的那一抽；
  /// 已經抽到（還在等或正在指著）：上一份資料的那張卡不能再指，整個結束。
  void dataChanged() {
    switch (_phase) {
      case CollectionCardGuidePhase.waiting:
        _candidate = null;
      case CollectionCardGuidePhase.pending:
      case CollectionCardGuidePhase.showing:
        finish();
      case CollectionCardGuidePhase.done:
        break;
    }
  }

  /// 可以指著哪一位：成功的那一位＝揭曉的那一位＝收卡的那一位，都有值；還是抽牌時那一份資料
  /// （[generation]）；而且解鎖集合（[unlocked]）已經有她。少一樣就回 null，等下一次再看。
  /// 卡片點不點得到由圖鑑頁另外量。
  String? readyTarget(
      {required int generation, required Set<String> unlocked}) {
    if (!isPending) return null;
    final candidate = _candidate;
    final id = candidate?.succeededId;
    if (candidate == null || id == null) return null;
    if (candidate.revealedId != id || candidate.archivedId != id) return null;
    if (candidate.generation != generation) return null;
    if (!unlocked.contains(id)) return null;
    return id;
  }

  /// 開始指著那張卡。
  void show() {
    if (isPending) _phase = CollectionCardGuidePhase.showing;
  }

  /// 結束：之後不再出現（點了卡、關閉、離頁）。
  void finish() {
    _phase = CollectionCardGuidePhase.done;
    _candidate = null;
  }
}

class _DrawCandidate {
  _DrawCandidate({required this.generation, required this.unlockedBefore});

  final int generation;
  final Set<String>? unlockedBefore;
  String? succeededId;
  String? revealedId;
  String? archivedId;
}
