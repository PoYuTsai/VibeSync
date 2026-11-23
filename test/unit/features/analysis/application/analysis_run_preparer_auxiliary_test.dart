// 潤飾／微調的請求脈絡（prepareAuxiliary）：送出前裁到伺服器一次收得下的範圍（120 則、
// 20000 字，照 analysis_input_compiler.ts 的算法），長對話按「再調一下」才不會固定被擋回
// （2026-11-23 Codex 主審 P2：只分析最後 2000 字出的卡，微調卻送整段 125 則）。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/analysis/application/analysis_run_preparer.dart';
import 'package:vibesync/features/analysis/data/services/conversation_memory_adapter.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';

Message _msg(int i, int chars, {bool fromMe = false, String? quote}) => Message(
      id: 'm$i',
      content: '好' * chars,
      isFromMe: fromMe,
      timestamp: DateTime(2026, 11, 23, 12),
      quotedReplyPreview: quote,
    );

List<String> _ids(List<Message> messages) => [for (final m in messages) m.id];

int _chars(List<Message> messages) => messages.fold(
      0,
      (sum, m) =>
          sum +
          m.content.trim().length +
          (m.quotedReplyPreview?.trim().length ?? 0),
    );

void main() {
  test('放得下就照原樣（同一份 list）', () {
    final messages = [for (var i = 1; i <= 10; i++) _msg(i, 100)];
    expect(identical(AnalysisRunPreparer.auxiliaryTail(messages), messages),
        isTrue);
  });

  test('則數超過 120：留最後 120 則', () {
    final messages = [
      for (var i = 1; i <= 125; i++) _msg(i, 20, fromMe: i.isOdd)
    ];
    final tail = AnalysisRunPreparer.auxiliaryTail(messages);
    expect(tail.length, AnalysisRunPreparer.maxRequestMessages);
    expect(tail.first.id, 'm6');
    expect(tail.last.id, 'm125');
  });

  test('字數超過 20000（含引用預覽）：留放得下的最長尾段', () {
    final messages = [
      for (var i = 1; i <= 30; i++) _msg(i, 900, quote: i == 30 ? '引用' : null),
    ];
    final tail = AnalysisRunPreparer.auxiliaryTail(messages);
    expect(
        _chars(tail), lessThanOrEqualTo(AnalysisRunPreparer.maxRequestChars));
    // 再往前加一則就超過。
    final start = messages.length - tail.length;
    expect(_chars(messages.sublist(start - 1)),
        greaterThan(AnalysisRunPreparer.maxRequestChars));
    expect(tail.last.id, 'm30');
  });

  test('最後一則自己就放不下：照原樣（不截斷單則，交給伺服器回原本的錯誤）', () {
    final messages = [_msg(1, 10), _msg(2, 20001)];
    expect(identical(AnalysisRunPreparer.auxiliaryTail(messages), messages),
        isTrue);
  });

  test('prepareAuxiliary：125 則的長對話送出時在伺服器上限內、最後一則在', () async {
    final conversation = Conversation(
      id: 'c-1',
      name: '小雲',
      messages: [for (var i = 1; i <= 125; i++) _msg(i, 24, fromMe: i.isEven)],
      createdAt: DateTime(2026, 11, 23),
      updatedAt: DateTime(2026, 11, 23),
    );
    final preparer = AnalysisRunPreparer(
      memory: ConversationMemoryAdapter(),
      resolvePartnerSummary: (_) => null,
      resolveEffectiveStyleContext: (_) => null,
    );
    final context = await preparer.prepareAuxiliary(conversation: conversation);
    expect(context.requestMessages.length,
        lessThanOrEqualTo(AnalysisRunPreparer.maxRequestMessages));
    expect(_chars(context.requestMessages),
        lessThanOrEqualTo(AnalysisRunPreparer.maxRequestChars));
    expect(_ids(context.requestMessages).last, 'm125');
  });

  // 2026-11-23 Codex 主審第 2 輪 P2：伺服器單則上限 2000 字、引用預覽 300 字。
  test('舊訊息有一則超過 2000 字：停在它後面', () {
    final messages = [_msg(1, 2001), _msg(2, 10), _msg(3, 10)];
    expect(_ids(AnalysisRunPreparer.auxiliaryTail(messages)), ['m2', 'm3']);
  });

  test('引用預覽超過 300 字的那一則：停在它後面', () {
    final messages = [_msg(1, 10, quote: '引' * 301), _msg(2, 10)];
    expect(_ids(AnalysisRunPreparer.auxiliaryTail(messages)), ['m2']);
  });
}
