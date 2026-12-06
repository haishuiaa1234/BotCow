import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { GroupMemberItem } from "@openim/wasm-client-sdk/lib/types/entity";
import type { TFunction } from "i18next";
import { imApi } from "../../api/modules/im";
import { botKind } from "../../utils/imMessages";

export interface QuickMentionGroup {
  key: string;
  title: string;
  items: GroupMemberItem[];
}

export function useQuickMentions({
  conversationId,
  isGroup,
  members,
  selfID,
  mentionValueFor,
  picked,
  setDraft,
  t,
}: {
  conversationId: string;
  isGroup: boolean;
  members: GroupMemberItem[];
  selfID: string;
  mentionValueFor: (m: GroupMemberItem) => string;
  picked: MutableRefObject<Map<string, string>>;
  setDraft: Dispatch<SetStateAction<string>>;
  t: TFunction;
}) {
  const [wecomBoundIds, setWecomBoundIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [recentMentions, setRecentMentions] = useState<string[]>([]);
  const recentStorageKey = `octop:im_recent_mentions:${conversationId}`;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(recentStorageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setRecentMentions(
        Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === "string")
          : [],
      );
    } catch {
      setRecentMentions([]);
    }
  }, [recentStorageKey]);

  const rememberMention = useCallback(
    (userID: string) => {
      setRecentMentions((prev) => {
        const next = [userID, ...prev.filter((id) => id !== userID)].slice(
          0,
          20,
        );
        try {
          localStorage.setItem(recentStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    [recentStorageKey],
  );

  useEffect(() => {
    if (!isGroup || typeof imApi.contacts !== "function") return;
    let alive = true;
    void imApi
      .contacts()
      .then((list) => {
        if (!alive) return;
        setWecomBoundIds(
          new Set(list.filter((c) => c.wecom_bound).map((c) => c.im_user_id)),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isGroup]);

  const quickGroups = useMemo<QuickMentionGroup[]>(() => {
    if (!isGroup) return [];
    const recentRank = new Map(recentMentions.map((id, idx) => [id, idx]));
    const others = members.filter((m) => m.userID !== selfID);
    const sortBucket = (list: GroupMemberItem[], preferWecom: boolean) =>
      [...list].sort((a, b) => {
        const ra = recentRank.get(a.userID);
        const rb = recentRank.get(b.userID);
        if (ra !== undefined || rb !== undefined) {
          return (ra ?? 9999) - (rb ?? 9999);
        }
        if (preferWecom) {
          const wa = wecomBoundIds.has(a.userID) ? 0 : 1;
          const wb = wecomBoundIds.has(b.userID) ? 0 : 1;
          if (wa !== wb) return wa - wb;
        }
        return (a.nickname || a.userID).localeCompare(b.nickname || b.userID);
      });
    const people = sortBucket(
      others.filter((m) => !botKind(m.userID)),
      true,
    ).slice(0, 5);
    const agents = sortBucket(
      others.filter((m) => botKind(m.userID) === "agent"),
      false,
    ).slice(0, 5);
    const codex = sortBucket(
      others.filter((m) => botKind(m.userID) === "codex"),
      false,
    ).slice(0, 5);
    return [
      { key: "codex", title: t("chat.navScopeCodex", "Bot"), items: codex },
      { key: "people", title: t("messages.people", "同事"), items: people },
      { key: "agent", title: t("chat.navScopeExperts", "专家"), items: agents },
    ];
  }, [isGroup, members, recentMentions, selfID, t, wecomBoundIds]);

  const insertQuickMention = useCallback(
    (m: GroupMemberItem) => {
      const value = mentionValueFor(m);
      picked.current.set(value, m.userID);
      rememberMention(m.userID);
      setDraft((prev) => {
        const sep = !prev || /\s$/.test(prev) ? "" : " ";
        return `${prev}${sep}@${value} `;
      });
    },
    [mentionValueFor, picked, rememberMention, setDraft],
  );

  return {
    wecomBoundIds,
    rememberMention,
    quickGroups,
    insertQuickMention,
  };
}
