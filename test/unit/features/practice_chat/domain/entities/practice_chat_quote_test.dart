import 'package:flutter_test/flutter_test.dart';
import 'package:vibesync/core/config/environment.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_chat_quote.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_circle_feed.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_moment_image.dart';

CirclePost _post({
  String key = 'g:practice_girl_007:2026-12-07:1',
  CircleAuthorKind kind = CircleAuthorKind.her,
  String authorId = 'practice_girl_007',
  String body = '下班路上看到超大的月亮',
  String? imageUrl = 'https://example.test/moon.jpg',
  String? imageId = 'moment_coffee_cup',
}) =>
    CirclePost(
      key: key,
      author: CircleAuthor(kind: kind, id: authorId, displayName: '小雨'),
      postedAt: DateTime.utc(2026, 12, 7, 11, 30),
      body: body,
      imageUrl: imageUrl,
      imageId: imageId,
    );

void main() {
  group('herProfileIdOfPostKey', () {
    test('her post keys give the profile id', () {
      expect(
        herProfileIdOfPostKey('g:practice_girl_007:2026-12-07:0'),
        'practice_girl_007',
      );
      expect(
        herProfileIdOfPostKey('g:practice_girl_007:2026-12-07:1'),
        'practice_girl_007',
      );
    });

    test('passerby, city, malformed and impossible dates give null', () {
      for (final key in [
        'c:pb_001:2026-12-07:0',
        'c:city_taipei:2026-12-07:0',
        'g:practice_girl_007:2026-12-07:2',
        'g:practice_girl_007:2026-02-30:0',
        'g:practice_girl_007:2026-13-01:0',
        'g:Practice:2026-12-07:0',
        'g:practice_girl_007:2026-12-07:0 ',
        'g:${'a' * 70}:2026-12-07:0',
        '',
      ]) {
        expect(herProfileIdOfPostKey(key), isNull, reason: key);
      }
    });
  });

  group('PracticeChatQuote.fromCirclePost', () {
    test('keeps her post with its body, time and image', () {
      final quote = PracticeChatQuote.fromCirclePost(_post(), owner: 'user-1')!;
      expect(quote.postKey, 'g:practice_girl_007:2026-12-07:1');
      expect(quote.profileId, 'practice_girl_007');
      expect(quote.body, '下班路上看到超大的月亮');
      expect(quote.postedAt, DateTime.utc(2026, 12, 7, 11, 30));
      expect(quote.imageUrl, 'https://example.test/moon.jpg');
      expect(quote.imageId, 'moment_coffee_cup');
      // 按 ✈︎ 時畫面上那份動態是哪個帳號讀的：聊天頁接手前比對（#243）。
      expect(quote.owner, 'user-1');
    });

    test('the account that read the feed takes part in equality (#243)', () {
      final mine = PracticeChatQuote.fromCirclePost(_post(), owner: 'user-1')!;
      expect(
        mine,
        PracticeChatQuote.fromCirclePost(_post(), owner: 'user-1'),
      );
      expect(
        mine.hashCode,
        PracticeChatQuote.fromCirclePost(_post(), owner: 'user-1')!.hashCode,
      );
      expect(
        mine == PracticeChatQuote.fromCirclePost(_post(), owner: 'user-2'),
        isFalse,
      );
    });

    test('drops passersby, city accounts and mismatched authors', () {
      expect(
        PracticeChatQuote.fromCirclePost(
            _post(
              key: 'c:pb_001:2026-12-07:0',
              kind: CircleAuthorKind.passerby,
              authorId: 'pb_001',
            ),
            owner: 'user-1'),
        isNull,
      );
      expect(
        PracticeChatQuote.fromCirclePost(
            _post(
              key: 'c:city_taipei:2026-12-07:0',
              kind: CircleAuthorKind.city,
              authorId: 'city_taipei',
            ),
            owner: 'user-1'),
        isNull,
      );
      // 鍵裡的她不是作者。
      expect(
        PracticeChatQuote.fromCirclePost(_post(authorId: 'practice_girl_008'),
            owner: 'user-1'),
        isNull,
      );
      // 作者標成路人、鍵卻是她的。
      expect(
        PracticeChatQuote.fromCirclePost(
          _post(kind: CircleAuthorKind.passerby),
          owner: 'user-1',
        ),
        isNull,
      );
      expect(
          PracticeChatQuote.fromCirclePost(_post(body: '  '), owner: 'user-1'),
          isNull);
    });
  });

  group('PracticeChatQuote.imageSource', () {
    final validUrl = '${AppConfig.supabaseUrl}/storage/v1/object/public/'
        'practice-moment-images/2026-12-07/practice_girl_007_1.jpeg';

    PracticeChatQuote quoteOf({String? imageUrl, String? imageId}) =>
        PracticeChatQuote.fromCirclePost(
          _post(imageUrl: imageUrl, imageId: imageId),
          owner: 'user-1',
        )!;

    test('same order as her feed post: valid URL, then catalog id, then none',
        () {
      final remote =
          quoteOf(imageUrl: validUrl, imageId: 'moment_coffee_cup').imageSource;
      expect(remote, isA<MomentRemoteImage>());
      expect((remote! as MomentRemoteImage).url, validUrl);
      // 別的 host 的 URL 不信，退回 id。
      expect(
        quoteOf(
          imageUrl: 'https://example.test/moon.jpg',
          imageId: 'moment_coffee_cup',
        ).imageSource,
        isA<MomentSceneImage>(),
      );
      expect(
        quoteOf(imageId: 'moment_self_portrait').imageSource,
        isA<MomentSelfPortraitImage>(),
      );
      // 不認得的 id、都沒有：純文字。
      expect(quoteOf(imageId: 'viral_01').imageSource, isNull);
      expect(quoteOf().imageSource, isNull);
    });

    test('the image id takes part in equality', () {
      expect(
        quoteOf(imageId: 'moment_coffee_cup'),
        quoteOf(imageId: 'moment_coffee_cup'),
      );
      expect(
        quoteOf(imageId: 'moment_coffee_cup') ==
            quoteOf(imageId: 'moment_bookshelf'),
        isFalse,
      );
    });
  });

  group('quoteRelativeLabel', () {
    test('same day follows the feed wording, later days say N 天前', () {
      final now = DateTime(2026, 12, 8, 21, 0);
      expect(quoteRelativeLabel(DateTime(2026, 12, 8, 20, 59, 30), now), '剛剛');
      expect(quoteRelativeLabel(DateTime(2026, 12, 8, 20, 15), now), '45 分鐘前');
      expect(quoteRelativeLabel(DateTime(2026, 12, 8, 9, 0), now), '12 小時前');
      expect(quoteRelativeLabel(DateTime(2026, 12, 7, 23, 0), now), '1 天前');
      expect(quoteRelativeLabel(DateTime(2026, 12, 5, 8, 0), now), '3 天前');
      expect(quoteRelativeLabel(DateTime(2026, 11, 24, 8, 0), now), '14 天前');
      // 時鐘偏差的未來時間不寫負數。
      expect(quoteRelativeLabel(DateTime(2026, 12, 9, 8, 0), now), '剛剛');
    });
  });
}
