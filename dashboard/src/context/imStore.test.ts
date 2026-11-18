import { beforeEach, describe, expect, it, vi } from "vitest";

// Normally injected by the Vite openim assets plugin.
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__OPENIM_ASSET_DIR__ = "openim/";
});

const fake = vi.hoisted(() => ({
  on: vi.fn(),
  login: vi.fn().mockResolvedValue({}),
  logout: vi.fn().mockResolvedValue({}),
  getAllConversationList: vi.fn(),
  getTotalUnreadMsgCount: vi.fn(),
  markConversationMessageAsRead: vi.fn().mockResolvedValue({}),
  setConversation: vi.fn().mockResolvedValue({}),
}));

vi.mock("@openim/wasm-client-sdk", () => ({
  getSDK: () => fake,
  CbEvents: { OnGroupMemberAdded: "OnGroupMemberAdded" },
}));

vi.mock("../api/modules/im", () => ({
  imApi: {
    session: vi.fn().mockResolvedValue({
      user_id: "octop_1",
      token: "t",
      platform_id: 5,
      api_addr: "/api",
      ws_addr: "/ws",
    }),
  },
}));

import { imStore } from "./imStore";

const conv = (id: string, groupAtType: number, unreadCount: number) => ({
  conversationID: id,
  conversationType: 3,
  groupAtType,
  unreadCount,
  latestMsgSendTime: 1,
  isPinned: false,
});

describe("imStore", () => {
  beforeEach(async () => {
    (window as unknown as { Go: unknown }).Go = function Go() {};
    fake.getAllConversationList.mockResolvedValue({
      data: [conv("sg_a", 1, 2), conv("sg_b", 0, 3)],
    });
    fake.getTotalUnreadMsgCount.mockResolvedValue({ data: 5 });
    await imStore.start(1);
  });

  it("forwards member additions from the SDK to active subscribers", () => {
    const callback = fake.on.mock.calls.find(
      ([event]) => event === "OnGroupMemberAdded",
    )?.[1];
    const onGroup = vi.fn();
    const unsubscribe = imStore.onGroupMembersChanged(onGroup);

    callback({ data: { groupID: "g1" } });
    expect(onGroup).toHaveBeenCalledWith("g1");

    unsubscribe();
    callback({ data: { groupID: "g2" } });
    expect(onGroup).toHaveBeenCalledTimes(1);
  });

  it("clears the @ flag and unread count of the opened conversation", () => {
    imStore.markRead("sg_a");

    expect(fake.markConversationMessageAsRead).toHaveBeenCalledWith("sg_a");
    expect(fake.setConversation).toHaveBeenCalledWith({
      conversationID: "sg_a",
      groupAtType: 0,
    });
    const snap = imStore.get();
    const a = snap.conversations.find((c) => c.conversationID === "sg_a");
    expect(a?.groupAtType).toBe(0);
    expect(a?.unreadCount).toBe(0);
    expect(snap.unread).toBe(3);
  });

  it("leaves the @ flag alone when nobody mentioned you", () => {
    fake.setConversation.mockClear();
    imStore.markRead("sg_b");
    expect(fake.setConversation).not.toHaveBeenCalled();
  });
});
