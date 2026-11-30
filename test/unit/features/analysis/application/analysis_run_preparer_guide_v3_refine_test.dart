// 任務卡「再調一下」只送最後一段（#128 規格 3.6）：從最新一則往前取，碰到任何一個上限就停——計費字數 4,000（引用
// 預覽也算進去）、120 則、20,000 字（含引用預覽）；單則超過 2,000 字、或引用預覽超過 300 字就停在它後面；最新一則
// 本身就超過上限時不送出。一般微調和潤飾不裁。
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/core/services/message_calculator.dart';
import 'package:vibesync/features/analysis/application/analysis_run_preparer.dart';
import 'package:vibesync/features/analysis/data/services/conversation_memory_adapter.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';

/// 一則 [chars] 字的訊息（trim 後就是這個長度），可以帶 [preview] 字的引用預覽。
Message _msg(String id, int chars, {int preview = 0, bool fromMe = false}) =>
    Message(
      id: id,
      content: '  ${'好' * chars}  ',
      isFromMe: fromMe,
      timestamp: DateTime(2026, 11, 30, 12),
      quotedReplyPreview: preview > 0 ? ' ${'引' * preview} ' : null,
    );

List<String> _ids(List<Message>? messages) =>
    messages!.map((message) => message.id).toList();

void main() {
  const tail = AnalysisRunPreparer.guideV3CardRefineTail;

  test('門檻跟伺服器同一組數字', () {
    expect(MessageCalculator.maxBillableChars, 4000);
    expect(AnalysisRunPreparer.maxRequestMessages, 120);
    expect(AnalysisRunPreparer.maxRequestChars, 20000);
    expect(AnalysisRunPreparer.maxMessageChars, 2000);
    expect(AnalysisRunPreparer.maxQuotedReplyPreviewChars, 300);
  });

  test('放得下就照原樣送', () {
    final messages = [_msg('1', 100), _msg('2', 200, fromMe: true)];
    expect(identical(tail(messages), messages), isTrue);
  });

  test('計費字數 4,000 的邊界：剛好 4,000 字照送，多 1 字就停在它後面', () {
    final exact = [_msg('a', 1000), _msg('b', 1500), _msg('c', 1500)];
    expect(_ids(tail(exact)), ['a', 'b', 'c']);
    final over = [_msg('a', 1001), _msg('b', 1500), _msg('c', 1500)];
    expect(_ids(tail(over)), ['b', 'c']);
  });

  test('引用預覽也算進 4,000 字（比伺服器的計費字數更嚴）', () {
    final messages = [
      _msg('a', 1000),
      _msg('b', 1500, preview: 1),
      _msg('c', 1500),
    ];
    expect(_ids(tail(messages)), ['b', 'c']);
  });

  test('則數：最多 120 則', () {
    final messages = List.generate(130, (i) => _msg('$i', 1));
    final kept = tail(messages)!;
    expect(kept, hasLength(120));
    expect(kept.first.id, '10');
    expect(kept.last.id, '129');
  });

  test('單則超過 2,000 字、引用預覽超過 300 字：停在它後面（更早的也不送）', () {
    final longMessage = [_msg('old', 10), _msg('long', 2001), _msg('new', 10)];
    expect(_ids(tail(longMessage)), ['new']);
    final longPreview = [
      _msg('old', 10),
      _msg('quoted', 10, preview: 301),
      _msg('new', 10),
    ];
    expect(_ids(tail(longPreview)), ['new']);
    // 剛好在上限內照送。
    final edge = [_msg('a', 2000), _msg('b', 10, preview: 300)];
    expect(_ids(tail(edge)), ['a', 'b']);
  });

  test('最新一則本身就超過上限：不送出（回 null）', () {
    expect(tail([_msg('old', 10), _msg('new', 2001)]), isNull);
    expect(tail([_msg('old', 10), _msg('new', 10, preview: 301)]), isNull);
    expect(
        tail([_msg('new', 1900, preview: 300), _msg('x', 1900, preview: 300)]),
        isNotNull);
  });

  test('任務卡的脈絡用裁好的那一段；潤飾／一般微調照原樣', () async {
    final preparer = AnalysisRunPreparer(
      memory: ConversationMemoryAdapter(),
      resolvePartnerSummary: (_) => '對象卡摘要',
      resolveEffectiveStyleContext: (_) => null,
    );
    final conversation = Conversation(
      id: 'conv-1',
      name: '小雲',
      messages: [_msg('a', 1500), _msg('b', 1500), _msg('c', 1500)],
      createdAt: DateTime(2026, 11, 30),
      updatedAt: DateTime(2026, 11, 30),
    );
    final general = await preparer.prepareAuxiliary(conversation: conversation);
    expect(_ids(general.requestMessages), ['a', 'b', 'c']);
    final card =
        await preparer.prepareGuideV3CardRefine(conversation: conversation);
    expect(_ids(card!.requestMessages), ['b', 'c']);
    expect(card.partnerSummary, '對象卡摘要');
    expect(card.knownContactName, '小雲');

    final tooLong = Conversation(
      id: 'conv-2',
      name: '小雲',
      messages: [_msg('a', 10), _msg('b', 2001)],
      createdAt: DateTime(2026, 11, 30),
      updatedAt: DateTime(2026, 11, 30),
    );
    expect(
      await preparer.prepareGuideV3CardRefine(conversation: tooLong),
      isNull,
    );
  });
}
