import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/features/practice_chat/presentation/widgets/practice_debrief_card.dart';

void main() {
  testWidgets('PracticeDebriefCard renders optional Game breakdown',
      (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: PracticeDebriefCard(
              summary: 'solid',
              strengths: ['hook'],
              watchouts: ['too fast'],
              suggestedLine: 'next line',
              vibe: 'neutral',
              gameBreakdownPhaseReached: 'value stage',
              gameBreakdownMissedVariable: 'investment',
              gameBreakdownFailureState: 'too many questions',
              gameBreakdownNextFirstLine: 'lead with a callback',
              gameBreakdownInviteDirection: 'soft invite',
            ),
          ),
        ),
      ),
    );

    expect(find.text('Game 拆盤'), findsOneWidget);
    expect(find.textContaining('value stage'), findsOneWidget);
    expect(find.textContaining('investment'), findsOneWidget);
    expect(find.textContaining('too many questions'), findsOneWidget);
    expect(find.textContaining('lead with a callback'), findsOneWidget);
    expect(find.textContaining('soft invite'), findsOneWidget);
  });

  testWidgets('PracticeDebriefCard never renders a partial Game breakdown',
      (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: PracticeDebriefCard(
            summary: 'solid',
            strengths: ['hook'],
            watchouts: ['too fast'],
            suggestedLine: 'next line',
            vibe: 'neutral',
            gameBreakdownPhaseReached: 'value stage',
          ),
        ),
      ),
    );

    expect(find.text('Game 拆盤'), findsNothing);
    expect(find.textContaining('value stage'), findsNothing);
  });

  testWidgets('窄螢幕大字級：標題列不溢出，她的感覺完整顯示', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 844);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(
            textScaler: const TextScaler.linear(1.3),
          ),
          child: child!,
        ),
        home: const Scaffold(
          body: SingleChildScrollView(
            child: Padding(
              padding: EdgeInsets.all(16),
              child: PracticeDebriefCard(
                summary: '整體不錯',
                strengths: ['開場好'],
                watchouts: [],
                suggestedLine: '約她',
                vibe: '有點期待但還在觀察',
              ),
            ),
          ),
        ),
      ),
    );
    expect(tester.takeException(), isNull);
    expect(find.text('她的感覺：有點期待但還在觀察'), findsOneWidget);
    expect(find.text('教練拆解'), findsOneWidget);
  });

  testWidgets('一般寬度：她的感覺維持靠右', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(600, 844);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: PracticeDebriefCard(
              summary: '整體不錯',
              strengths: ['開場好'],
              watchouts: [],
              suggestedLine: '約她',
              vibe: '暖',
            ),
          ),
        ),
      ),
    );
    final pillRight = tester.getTopRight(find.text('她的感覺：暖')).dx;
    final titleRight = tester.getTopRight(find.text('教練拆解')).dx;
    expect(pillRight - titleRight, greaterThan(100));
    expect(pillRight, greaterThan(500));
  });
}
