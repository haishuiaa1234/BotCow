import { describe, expect, it } from "vitest";
import type { ConversationItem, MessageItem } from "@openim/wasm-client-sdk";
import {
  AT_ALL,
  appendMessages,
  belongsTo,
  botKind,
  contextLines,
  displayText,
  encodeMentions,
  latestMessage,
  mentionSegments,
  mergeConversations,
} from "./imMessages";

const msg = (patch: Partial<MessageItem>) =>
  ({ clientMsgID: "c1", contentType: 101, ...patch }) as MessageItem;
const conv = (patch: Partial<ConversationItem>) =>
  ({
    conversationID: "x",
    conversationType: 3,
    groupID: "",
    userID: "",
    isPinned: false,
    latestMsgSendTime: 0,
    draftTextTime: 0,
    ...patch,
  }) as ConversationItem;

describe("imMessages", () => {
  it("matches full collaboration mentions without matching email or longer names", () => {
    const picks = new Map([
      ["Build", "machine1"],
      ["Build (machine2)", "machine2"],
    ]);
    const text = "qa@Build.example @Build-other @Build (machine2), @Build";
    const result = encodeMentions(text, picks, true);
    expect(result.text).toBe(
      "qa@Build.example @Build-other @machine2, @machine1",
    );
    expect(result.atUserIDList).toEqual(["machine2", "machine1"]);
  });

  it("encodes picked names as OpenIM user ids", () => {
    const picked = new Map([
      ["张三", "octop_2"],
      ["所有人", AT_ALL],
      ["李四", "octop_3"],
    ]);
    const out = encodeMentions("@张三 @所有人 看下这个需求，@张三", picked);
    expect(out.text).toBe("@octop_2 @AtAllTag 看下这个需求，@octop_2");
    expect(out.atUserIDList).toEqual(["octop_2", AT_ALL]);
    expect(out.atUsersInfo).toEqual([
      { atUserID: "octop_2", groupNickname: "张三" },
      { atUserID: AT_ALL, groupNickname: "所有人" },
    ]);
  });

  it("renders mentions back as names", () => {
    const segs = mentionSegments(
      "@octop_2 @AtAllTag 请看",
      [
        { atUserID: "octop_2", groupNickname: "张三" },
        { atUserID: AT_ALL, groupNickname: "AtAllTag" },
      ],
      "所有人",
    );
    expect(segs).toEqual([
      { text: "@张三", mention: true },
      { text: " ", mention: false },
      { text: "@所有人", mention: true },
      { text: " 请看", mention: false },
    ]);
    // Longer ids win over prefixes (octop_12 vs octop_1).
    expect(
      mentionSegments(
        "@octop_12 hi",
        [
          { atUserID: "octop_1", groupNickname: "A" },
          { atUserID: "octop_12", groupNickname: "B" },
        ],
        "all",
      )[0],
    ).toEqual({ text: "@B", mention: true });
  });

  it("previews the latest message of a conversation", () => {
    const latest = msg({
      contentType: 106,
      atTextElem: {
        text: "@octop_2 好的",
        atUserList: ["octop_2"],
        atUsersInfo: [{ atUserID: "octop_2", groupNickname: "张三" }],
      },
    });
    const c = conv({ latestMsg: JSON.stringify(latest) });
    expect(displayText(latestMessage(c)!, "所有人")).toBe("@张三 好的");
    expect(latestMessage(conv({ latestMsg: "not json" }))).toBeNull();
  });

  it("routes messages to their conversation", () => {
    const group = conv({ conversationType: 3, groupID: "g1" });
    const single = conv({ conversationType: 1, userID: "octop_2" });
    expect(belongsTo(msg({ sessionType: 3, groupID: "g1" }), group)).toBe(true);
    expect(belongsTo(msg({ sessionType: 3, groupID: "g2" }), group)).toBe(
      false,
    );
    expect(belongsTo(msg({ sessionType: 1, sendID: "octop_2" }), single)).toBe(
      true,
    );
    expect(belongsTo(msg({ sessionType: 1, recvID: "octop_2" }), single)).toBe(
      true,
    );
    expect(belongsTo(msg({ sessionType: 1, sendID: "octop_9" }), single)).toBe(
      false,
    );
  });

  it("keeps pinned and recent conversations first", () => {
    const merged = mergeConversations(
      [
        conv({ conversationID: "a", latestMsgSendTime: 1 }),
        conv({ conversationID: "b", latestMsgSendTime: 5 }),
      ],
      [
        conv({ conversationID: "a", latestMsgSendTime: 9 }),
        conv({ conversationID: "c", isPinned: true }),
      ],
    );
    expect(merged.map((c) => c.conversationID)).toEqual(["c", "a", "b"]);
  });

  it("replaces a sent message in place instead of duplicating it", () => {
    const sending = msg({ clientMsgID: "m1", status: 1 });
    const sent = msg({ clientMsgID: "m1", status: 2 });
    const list = appendMessages([msg({ clientMsgID: "m0" }), sending], [sent]);
    expect(list.map((m) => [m.clientMsgID, m.status])).toEqual([
      ["m0", undefined],
      ["m1", 2],
    ]);
  });
});

describe("group bots", () => {
  it("tells experts and Codex machines from people", () => {
    expect(botKind("octop_agent_a1")).toBe("agent");
    expect(botKind("octop_codex_n1")).toBe("codex");
    expect(botKind("octop_12")).toBeNull();
  });

  it("hands the latest readable messages to a bot as context", () => {
    const lines = contextLines(
      [
        msg({
          contentType: 101,
          senderNickname: "Ann",
          textElem: { content: "a" },
        }),
        msg({ contentType: 102, senderNickname: "Ann" }),
        msg({
          contentType: 101,
          sendID: "octop_2",
          textElem: { content: "b" },
        }),
        msg({
          contentType: 106,
          senderNickname: "Cy",
          atTextElem: {
            text: " @octop_agent_review c ",
            atUsersInfo: [
              { atUserID: "octop_agent_review", groupNickname: "Review team" },
            ],
          } as MessageItem["atTextElem"],
        }),
      ],
      2,
      "Everyone",
    );
    expect(lines).toEqual(["octop_2: b", "Cy: @Review team c"]);
  });
});
