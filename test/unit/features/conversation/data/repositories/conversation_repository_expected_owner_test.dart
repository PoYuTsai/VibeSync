// ConversationRepository.createConversation 的 expectedOwnerUserId（主審第 1 輪
// P1-1）：給了就在寫入當下核對登入的還是那個帳號，不是就什麼都不寫；不給維持原本
// 的行為。
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:vibesync/core/constants/app_constants.dart';
import 'package:vibesync/core/services/storage_service.dart';
import 'package:vibesync/features/conversation/data/repositories/conversation_repository.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation.dart';
import 'package:vibesync/features/conversation/domain/entities/conversation_summary.dart';
import 'package:vibesync/features/conversation/domain/entities/message.dart';
import 'package:vibesync/features/conversation/domain/entities/session_context.dart';

const _testHivePath = './.dart_tool/test_hive_conversation_expected_owner';

void main() {
  setUpAll(() {
    Hive.init(_testHivePath);
    if (!Hive.isAdapterRegistered(0)) {
      Hive.registerAdapter(ConversationAdapter());
    }
    if (!Hive.isAdapterRegistered(1)) Hive.registerAdapter(MessageAdapter());
    if (!Hive.isAdapterRegistered(2)) {
      Hive.registerAdapter(ConversationSummaryAdapter());
    }
    if (!Hive.isAdapterRegistered(3)) {
      Hive.registerAdapter(MeetingContextAdapter());
    }
    if (!Hive.isAdapterRegistered(4)) {
      Hive.registerAdapter(AcquaintanceDurationAdapter());
    }
    if (!Hive.isAdapterRegistered(5)) Hive.registerAdapter(UserGoalAdapter());
    if (!Hive.isAdapterRegistered(6)) {
      Hive.registerAdapter(SessionContextAdapter());
    }
    if (!Hive.isAdapterRegistered(7)) Hive.registerAdapter(UserStyleAdapter());
  });

  String? signedIn;
  late ConversationRepository repo;

  setUp(() async {
    await Hive.openBox<Conversation>(AppConstants.conversationsBox);
    signedIn = 'u-a';
    repo = ConversationRepository(currentUserIdOverride: () => signedIn);
  });

  tearDown(() async {
    await Hive.deleteBoxFromDisk(AppConstants.conversationsBox);
  });

  tearDownAll(() async {
    await Hive.close();
    final dir = Directory(_testHivePath);
    if (await dir.exists()) await dir.delete(recursive: true);
  });

  test('登入的就是預期的帳號：照常建立，主人是他', () async {
    final c = await repo.createConversation(
      name: '新對話',
      messages: const [],
      partnerId: 'p1',
      expectedOwnerUserId: 'u-a',
    );

    expect(c.ownerUserId, 'u-a');
    expect(c.partnerId, 'p1');
    expect(StorageService.conversationsBox.get(c.id), isNotNull);
  });

  test('已經換人：丟 ConversationOwnerChangedException，什麼都不寫', () async {
    signedIn = 'u-b';

    await expectLater(
      repo.createConversation(
        name: '新對話',
        messages: const [],
        partnerId: 'p1',
        expectedOwnerUserId: 'u-a',
      ),
      throwsA(isA<ConversationOwnerChangedException>()),
    );
    expect(StorageService.conversationsBox.isEmpty, isTrue);
  });

  test('已經登出：照原本丟 StateError，什麼都不寫', () async {
    signedIn = null;

    await expectLater(
      repo.createConversation(
        name: '新對話',
        messages: const [],
        expectedOwnerUserId: 'u-a',
      ),
      throwsStateError,
    );
    expect(StorageService.conversationsBox.isEmpty, isTrue);
  });

  test('沒給預期帳號：維持原本行為，建給現在登入的人', () async {
    signedIn = 'u-b';

    final c = await repo.createConversation(name: '新對話', messages: const []);

    expect(c.ownerUserId, 'u-b');
  });
}
