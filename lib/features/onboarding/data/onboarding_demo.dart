// lib/features/onboarding/data/onboarding_demo.dart
//
// onboarding 改版（Bruce 2026-11-02 實作報告 A5、D3）：第 4 頁「她回我了」路徑的
// 示範判讀卡內容。取自舊版 9 頁 onboarding 的 DemoConversation（a70f5be；
// 2026-10-17 已照對話分析 v3 改成燈號＋局面判讀）。預錄、零 AI 費用，畫面一定標
// 「示範」。
// 這是靜態櫥窗，不跟著分析畫面改版；只有對話分析的燈號或「局面判讀」用詞改了才要
// 同步（燈號晶片與標題直接用分析畫面的元件與字，會自己跟著變）。
import '../../analysis/domain/entities/guide_v3_result.dart';

class OnboardingDemo {
  const OnboardingDemo._();

  static const lines = <({bool isMe, String text})>[
    (isMe: false, text: '欸你週末都在幹嘛'),
    (isMe: true, text: '看情況欸 有時候爬山有時候耍廢'),
    (isMe: false, text: '哇塞你也爬山！我最近去了抹茶山超美'),
  ];

  /// 讀屏念的對話：左右排列看不到，每句前面講是誰說的（主審 r1 P3）。
  static String get transcriptLabel => [
        for (final line in lines) '${line.isMe ? '你' : '她'}：${line.text}',
      ].join('\n');

  static const light = GuideV3Light.green;

  static const judgment = '她不只回答，還主動分享剛去的抹茶山，是往前的訊號。'
      '接住她的分享，也可以順勢約她。';
}
