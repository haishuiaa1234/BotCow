import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { AT_ALL } from "../utils/imMessages";
import { imStore, useImSnapshot } from "./imStore";

const AT_TEXT = 106;
const LIMIT = 200;

/** Whether a message @-mentions `selfID` (or everyone) and came from someone else. */
export function mentionsMe(msg: MessageItem, selfID: string): boolean {
  if (msg.contentType !== AT_TEXT || !selfID || msg.sendID === selfID) {
    return false;
  }
  const at = msg.atTextElem;
  return Boolean(
    at &&
      (at.isAtSelf ||
        at.atUserList?.includes(selfID) ||
        at.atUserList?.includes(AT_ALL)),
  );
}

function readKey(selfID: string) {
  return `octop.messageCenter.read.${selfID}`;
}

function loadRead(selfID: string): Set<string> {
  try {
    const raw = localStorage.getItem(readKey(selfID));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveRead(selfID: string, ids: Set<string>) {
  try {
    // Keep the most recent ids; older mentions fall out of the list anyway.
    localStorage.setItem(
      readKey(selfID),
      JSON.stringify(Array.from(ids).slice(-LIMIT * 2)),
    );
  } catch {
    /* storage unavailable: read marks last for this page view */
  }
}

export interface Mentions {
  ready: boolean;
  items: MessageItem[];
  unread: number;
  isUnread: (msg: MessageItem) => boolean;
  markRead: (ids: string[]) => void;
}

/**
 * Messages in which colleagues @-mentioned the signed-in user, newest first.
 * Read from the OpenIM SDK's local store and refreshed as conversations change.
 */
function useMentionState(): Mentions {
  const im = useImSnapshot();
  const { selfID, phase, conversations } = im;
  const [items, setItems] = useState<MessageItem[] | null>(null);
  const [owner, setOwner] = useState(selfID);
  const [read, setRead] = useState<Set<string>>(() => loadRead(selfID));
  if (owner !== selfID) {
    setOwner(selfID);
    setItems(null);
    setRead(loadRead(selfID));
  }
  useEffect(() => {
    if (phase !== "ready" || !selfID) return;
    let alive = true;
    const timer = setTimeout(() => {
      imStore
        .sdk()
        .searchLocalMessages({
          conversationID: "",
          keywordList: [],
          messageTypeList: [AT_TEXT],
          searchTimePosition: 0,
          searchTimePeriod: 0,
          pageIndex: 1,
          count: LIMIT,
        })
        .then(({ data }) => {
          if (!alive) return;
          const found = (data.searchResultItems ?? [])
            .flatMap((item) => item.messageList)
            .filter((msg) => mentionsMe(msg, selfID))
            .sort((a, b) => b.sendTime - a.sendTime);
          setItems(found.slice(0, LIMIT));
        })
        .catch(() => alive && setItems((prev) => prev ?? []));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [phase, selfID, conversations]);
  // New mentions show up before the conversation list catches up.
  useEffect(() => {
    if (phase !== "ready" || !selfID) return;
    return imStore.onMessages((msgs) => {
      const fresh = msgs.filter((msg) => mentionsMe(msg, selfID));
      if (!fresh.length) return;
      setItems((prev) => {
        const seen = new Set((prev ?? []).map((m) => m.clientMsgID));
        return [
          ...fresh.filter((m) => !seen.has(m.clientMsgID)),
          ...(prev ?? []),
        ]
          .sort((a, b) => b.sendTime - a.sendTime)
          .slice(0, LIMIT);
      });
    });
  }, [phase, selfID]);
  const isUnread = useCallback(
    (msg: MessageItem) => !msg.isRead && !read.has(msg.clientMsgID),
    [read],
  );
  const markRead = useCallback(
    (ids: string[]) =>
      setRead((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        saveRead(selfID, next);
        return next;
      }),
    [selfID],
  );
  const list = useMemo(() => items ?? [], [items]);
  return useMemo(
    () => ({
      ready: phase === "ready" && items !== null,
      items: list,
      unread: phase === "ready" ? list.filter(isUnread).length : 0,
      isUnread,
      markRead,
    }),
    [phase, items, list, isUnread, markRead],
  );
}

const ImMentionsContext = createContext<Mentions>({
  ready: false,
  items: [],
  unread: 0,
  isUnread: () => false,
  markRead: () => undefined,
});

export function ImMentionsProvider({ children }: { children: ReactNode }) {
  const mentions = useMentionState();
  return (
    <ImMentionsContext.Provider value={mentions}>
      {children}
    </ImMentionsContext.Provider>
  );
}

export function useMentions(): Mentions {
  return useContext(ImMentionsContext);
}
