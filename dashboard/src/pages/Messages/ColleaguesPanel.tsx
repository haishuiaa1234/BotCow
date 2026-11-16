import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, Empty, Segmented, Spin, Typography } from "antd";
import { UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import { imApi, type ImContact } from "../../api/modules/im";
import CreateImGroupModal from "../../components/CreateImGroupModal";
import { imStore, useImSnapshot } from "../../context/imStore";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import { formatMessageTime } from "../../utils/formatMessageTime";
import {
  SESSION_GROUP,
  SESSION_SINGLE,
  displayText,
  latestMessage,
  messageKind,
} from "../../utils/imMessages";
import { message } from "@/utils/antdMessage";
import { imView, useImView } from "./dockStore";
import styles from "./index.module.less";

const { Text } = Typography;

type Tab = "people" | "groups";

/** Search text shared with the chat nav search box. */
function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * The 同事 tab of the 对话 page: everyone on the platform (click to chat
 * one-to-one) and the group chats you are in. The picked chat shows in the
 * page's main area.
 */
export default function ColleaguesPanel({ query = "" }: { query?: string }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const im = useImSnapshot();
  const active = useImView();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() =>
    params.get("im")?.startsWith("group:") ? "groups" : "people",
  );
  const [contacts, setContacts] = useState<ImContact[] | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);

  useEffect(() => {
    if (me) void imStore.start(me.id);
  }, [me]);

  useEffect(() => {
    imApi
      .contacts()
      .then(setContacts)
      .catch((err) => {
        setContacts([]);
        message.error(apiErrorMessage(err, t("messages.loadFailed"), t));
      });
  }, [t]);

  // Leaving the tab gives the main area back to the expert conversation.
  useEffect(() => () => imView.show(null), []);

  const open = useCallback(
    async (sourceID: string, sessionType: number) => {
      try {
        const { data } = await imStore
          .sdk()
          .getOneConversation({ sourceID, sessionType });
        imStore.upsertConversation(data);
        imView.show(data);
      } catch {
        message.error(t("messages.loadFailed"));
      }
    },
    [t],
  );

  const openPerson = async (c: ImContact) => {
    try {
      // They may never have opened messaging: register them first.
      await imApi.ensureUsers([c.user_id]);
      await open(c.im_user_id, SESSION_SINGLE);
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.loadFailed"), t));
    }
  };

  // `/chat?im=group:<id>` or `?im=user:<im user id>` opens that chat.
  const want = params.get("im");
  useEffect(() => {
    if (im.phase !== "ready" || !want) return;
    const [kind, id] = want.split(":");
    if (id) void open(id, kind === "group" ? SESSION_GROUP : SESSION_SINGLE);
    const next = new URLSearchParams(params);
    next.delete("im");
    setParams(next, { replace: true });
  }, [im.phase, want, open, params, setParams]);

  // One-to-one conversations by the other person's OpenIM id.
  const direct = useMemo(() => {
    const map = new Map<string, ConversationItem>();
    for (const c of im.conversations) {
      if (c.conversationType === SESSION_SINGLE) map.set(c.userID, c);
    }
    return map;
  }, [im.conversations]);
  const groups = im.conversations.filter(
    (c) => c.conversationType === SESSION_GROUP && matches(c.showName, query),
  );
  const groupUnread = groups.reduce((n, c) => n + c.unreadCount, 0);
  const people = (contacts ?? [])
    .filter((c) => c.user_id !== me?.id)
    .filter((c) => matches(c.display_name, query) || matches(c.username, query))
    .sort(
      (a, b) =>
        (direct.get(b.im_user_id)?.latestMsgSendTime ?? 0) -
        (direct.get(a.im_user_id)?.latestMsgSendTime ?? 0),
    );

  if (im.phase === "error") {
    return (
      <Alert
        type="warning"
        showIcon
        className={styles.colleaguesAlert}
        message={t("messages.connectFailed")}
        action={
          <Button size="small" onClick={() => me && imStore.start(me.id)}>
            {t("messages.reconnect")}
          </Button>
        }
      />
    );
  }

  return (
    <div className={styles.colleagues}>
      <div className={styles.colleaguesHead}>
        <Segmented<Tab>
          size="small"
          value={tab}
          onChange={setTab}
          options={[
            { value: "people", label: t("messages.people") },
            {
              value: "groups",
              label: (
                <span>
                  {t("messages.groups")}
                  {groupUnread > 0 && (
                    <Badge
                      count={groupUnread}
                      size="small"
                      style={{ marginInlineStart: 4 }}
                    />
                  )}
                </span>
              ),
            },
          ]}
        />
        <Button
          size="small"
          type="primary"
          icon={<UsersRound size={14} />}
          onClick={() => setGroupOpen(true)}
        >
          {t("messages.startGroup")}
        </Button>
      </div>
      {im.phase !== "ready" || contacts === null ? (
        <Spin className={styles.centered} tip={t("messages.connecting")}>
          <div style={{ height: 60 }} />
        </Spin>
      ) : tab === "people" ? (
        people.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("messages.noColleagues")}
          />
        ) : (
          people.map((c) => {
            const conv = direct.get(c.im_user_id);
            return (
              <Row
                key={c.user_id}
                avatar={c.display_name.slice(0, 1)}
                name={c.display_name}
                sub={conv ? preview(conv, t) : c.username}
                unread={conv?.unreadCount ?? 0}
                active={
                  active?.conversationType === SESSION_SINGLE &&
                  active.userID === c.im_user_id
                }
                onClick={() => void openPerson(c)}
              />
            );
          })
        )
      ) : groups.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("messages.noGroups")}
        />
      ) : (
        groups.map((c) => (
          <GroupRow
            key={c.conversationID}
            conv={c}
            active={active?.conversationID === c.conversationID}
            onClick={() => imView.show(c)}
          />
        ))
      )}
      <CreateImGroupModal
        open={groupOpen}
        onClose={() => setGroupOpen(false)}
        onCreated={(g) => {
          setGroupOpen(false);
          setTab("groups");
          void open(g.group_id, SESSION_GROUP);
        }}
      />
    </div>
  );
}

function preview(conv: ConversationItem, t: (k: string) => string): string {
  const latest = latestMessage(conv);
  if (!latest) return "";
  const kind = messageKind(latest);
  if (kind === "image") return t("messages.imagePreview");
  if (kind === "file") {
    return `${t("messages.filePreview")} ${latest.fileElem?.fileName ?? ""}`;
  }
  return (
    displayText(latest, t("messages.everyone")) || t("messages.groupNotice")
  );
}

function GroupRow({
  conv,
  active,
  onClick,
}: {
  conv: ConversationItem;
  active: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  return (
    <Row
      avatar={<UsersRound size={15} />}
      name={conv.showName}
      time={formatMessageTime(conv.latestMsgSendTime, timeZone)}
      sub={
        <>
          {conv.groupAtType > 0 && (
            <span className={styles.atBadge}>{t("messages.atYou")}</span>
          )}
          {preview(conv, t)}
        </>
      }
      unread={conv.unreadCount}
      active={active}
      onClick={onClick}
    />
  );
}

function Row({
  avatar,
  name,
  sub,
  time,
  unread,
  active,
  onClick,
}: {
  avatar: React.ReactNode;
  name: string;
  sub: React.ReactNode;
  time?: string;
  unread: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <div
      className={`${styles.convItem} ${active ? styles.convActive : ""}`}
      onClick={onClick}
      role="button"
    >
      <div className={styles.avatar}>{avatar}</div>
      <div className={styles.convText}>
        <div className={styles.convTop}>
          <Text strong ellipsis>
            {name}
          </Text>
          {time && (
            <Text type="secondary" className={styles.convTime}>
              {time}
            </Text>
          )}
        </div>
        <div className={styles.convTop}>
          <Text type="secondary" ellipsis>
            {sub}
          </Text>
          <Badge count={unread} size="small" />
        </div>
      </div>
    </div>
  );
}
