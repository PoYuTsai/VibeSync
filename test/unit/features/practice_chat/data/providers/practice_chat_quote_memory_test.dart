import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_quote_memory.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';

void main() {
  final quote = PracticeChatQuote(
    postKey: 'g:practice_girl_010:2026-12-07:0',
    profileId: 'practice_girl_010',
    body: '今天的夕陽好美',
    postedAt: DateTime.utc(2026, 12, 7, 10),
  );

  test('記下回過的那則與引用卡；卡的內容之後不能被改', () {
    final memory = PracticeChatQuoteMemory();
    final cards = {0: quote};

    memory.record('s-1', sentRef: quote.postKey, cards: cards);
    cards[2] = quote;

    final entry = memory.entryFor('s-1')!;
    expect(entry.sentRef, quote.postKey);
    expect(entry.cards, {0: quote});
    expect(() => entry.cards[3] = quote, throwsUnsupportedError);
    expect(memory.entryFor('s-2'), isNull);
  });

  test('最多記 20 場：最久沒記的先丟，再記一次的那場算最新', () {
    final memory = PracticeChatQuoteMemory();
    for (var i = 0; i < PracticeChatQuoteMemory.maxSessions; i++) {
      memory.record('s-$i', sentRef: null, cards: {0: quote});
    }
    // 再記一次 s-0：它變成最新的，下一個被丟的是 s-1。
    memory.record('s-0', sentRef: quote.postKey, cards: {0: quote});
    memory.record('s-new', sentRef: null, cards: {0: quote});

    expect(memory.entryFor('s-0')?.sentRef, quote.postKey);
    expect(memory.entryFor('s-1'), isNull);
    expect(memory.entryFor('s-2'), isNotNull);
    expect(memory.entryFor('s-new'), isNotNull);
  });
}
