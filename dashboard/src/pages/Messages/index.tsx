import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Empty,
  Input,
  Modal,
  Result,
  Select,
  Spin,
  Tooltip,
  Typography,
} from "antd";
import { MessageSquarePlus, Search, UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import { imApi, type ImContact } from "../../api/modules/im";
import CreateImGroupModal from "../../components/CreateImGroupModal";
import { imStore, useImEnabled, useImSnapshot } from "../../context/imStore";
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
import ChatPane from "./ChatPane";
import styles from "./index.module.less";

const { Text } = Typography;

/** Workspace messaging: direct chats and requirement group chats (OpenIM). */
export default function MessagesPage() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const enabled = useImEnabled();
  const im = useImSnapshot();
  const timeZone = useServerTimezone();
  const [params, setParams] = useSearchParams();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [groupOpen, setGroupOpen] = useState(false);
  const [directOpen, setDirectOpen] = useState(false);

  useEffect(() => {
    if (enabled && me) void imStore.start(me.id);
  }, [enabled, me]);

  const openConversation = useCallback(
    async (sourceID: string, sessionType: number) => {
      try {
        const { data } = await imStore
          .sdk()
          .getOneConversation({ sourceID, sessionType });
        imStore.upsertConversation(data);
        setActiveId(data.conversationID);
      } catch {
        message.error(t("messages.loadFailed"));
      }
    },
    [t],
  );

  // `?group=<id>` / `?user=<im user id>` opens that conversation once ready.
  const wantGroup = params.get("group");
  const wantUser = params.get("user");
  useEffect(() => {
    if (im.phase !== "ready" || (!wantGroup && !wantUser)) return;
    void openConversation(
      wantGroup ?? (wantUser as string),
      wantGroup ? SESSION_GROUP : SESSION_SINGLE,
    );
    setParams({}, { replace: true });
  }, [im.phase, wantGroup, wantUser, setParams, openConversation]);

  const conversations = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q
      ? im.conversations.filter((c) => c.showName.toLowerCase().includes(q))
      : im.conversations;
  }, [im.conversations, filter]);
  const active =
    im.conversations.find((c) => c.conversationID === activeId) ?? null;

  if (!enabled) {
    return (
      <Result
        status="info"
        title={t("messages.disabledTitle")}
        subTitle={t("messages.disabledHint")}
      />
    );
  }
  if (im.phase === "error") {
    return (
      <Result
        status="warning"
        title={t("messages.connectFailed")}
        subTitle={
          im.error === "kicked"
            ? t("messages.kicked")
            : im.error === "expired"
            ? t("messages.expired")
            : im.error
        }
        extra={
          <Button type="primary" onClick={() => me && imStore.start(me.id)}>
            {t("messages.reconnect")}
          </Button>
        }
      />
    );
  }
  if (im.phase !== "ready") {
    return (
      <div className={styles.loading}>
        <Spin tip={t("messages.connecting")}>
          <div style={{ width: 200, height: 80 }} />
        </Spin>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <aside className={`${styles.sidebar} ${active ? styles.hideNarrow : ""}`}>
        <div className={styles.sidebarHead}>
          <Input
            allowClear
            size="small"
            prefix={<Search size={14} />}
            placeholder={t("messages.search")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Tooltip title={t("messages.newDirect")}>
            <Button
              size="small"
              icon={<MessageSquarePlus size={15} />}
              onClick={() => setDirectOpen(true)}
              aria-label={t("messages.newDirect")}
            />
          </Tooltip>
          <Tooltip title={t("messages.newGroup")}>
            <Button
              size="small"
              type="primary"
              icon={<UsersRound size={15} />}
              onClick={() => setGroupOpen(true)}
              aria-label={t("messages.newGroup")}
            />
          </Tooltip>
        </div>
        <div className={styles.convList}>
          {conversations.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("messages.noConversations")}
            />
          ) : (
            conversations.map((c) => (
              <ConversationRow
                key={c.conversationID}
                conv={c}
                active={c.conversationID === activeId}
                time={formatMessageTime(c.latestMsgSendTime, timeZone)}
                onClick={() => setActiveId(c.conversationID)}
              />
            ))
          )}
        </div>
      </aside>
      <section className={`${styles.main} ${active ? "" : styles.hideNarrow}`}>
        {active ? (
          <>
            <Button
              type="link"
              size="small"
              className={styles.back}
              onClick={() => setActiveId(null)}
            >
              {t("messages.back")}
            </Button>
            <ChatPane conversation={active} selfID={im.selfID} />
          </>
        ) : (
          <Empty
            className={styles.centered}
            description={t("messages.pickConversation")}
          />
        )}
      </section>

      <CreateImGroupModal
        open={groupOpen}
        onClose={() => setGroupOpen(false)}
        onCreated={(g) => {
          setGroupOpen(false);
          void openConversation(g.group_id, SESSION_GROUP);
        }}
      />
      <DirectChatModal
        open={directOpen}
        selfId={me?.id}
        onClose={() => setDirectOpen(false)}
        onPick={(imUserId) => {
          setDirectOpen(false);
          void openConversation(imUserId, SESSION_SINGLE);
        }}
      />
    </div>
  );
}

function ConversationRow({
  conv,
  active,
  time,
  onClick,
}: {
  conv: ConversationItem;
  active: boolean;
  time: string;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const latest = latestMessage(conv);
  const kind = latest ? messageKind(latest) : null;
  const preview = !latest
    ? ""
    : kind === "image"
    ? t("messages.imagePreview")
    : kind === "file"
    ? `${t("messages.filePreview")} ${latest.fileElem?.fileName ?? ""}`
    : displayText(latest, t("messages.everyone")) || t("messages.groupNotice");
  const isGroup = conv.conversationType === SESSION_GROUP;
  return (
    <div
      className={`${styles.convItem} ${active ? styles.convActive : ""}`}
      onClick={onClick}
      role="button"
    >
      <div className={styles.avatar}>
        {isGroup ? <UsersRound size={16} /> : conv.showName.slice(0, 1)}
      </div>
      <div className={styles.convText}>
        <div className={styles.convTop}>
          <Text strong ellipsis>
            {conv.showName}
          </Text>
          <Text type="secondary" className={styles.convTime}>
            {time}
          </Text>
        </div>
        <div className={styles.convTop}>
          <Text type="secondary" ellipsis>
            {conv.groupAtType > 0 && (
              <span className={styles.atBadge}>{t("messages.atYou")}</span>
            )}
            {preview}
          </Text>
          <Badge count={conv.unreadCount} size="small" />
        </div>
      </div>
    </div>
  );
}

function DirectChatModal({
  open,
  selfId,
  onClose,
  onPick,
}: {
  open: boolean;
  selfId: number | undefined;
  onClose: () => void;
  onPick: (imUserId: string) => void;
}) {
  const { t } = useTranslation();
  const [contacts, setContacts] = useState<ImContact[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicked(null);
    imApi
      .contacts()
      .then(setContacts)
      .catch((err) =>
        message.error(apiErrorMessage(err, t("messages.loadFailed"), t)),
      );
  }, [open, t]);

  const start = async () => {
    if (picked === null) return;
    setBusy(true);
    try {
      // The other person may never have opened messaging yet.
      const { im_user_ids } = await imApi.ensureUsers([picked]);
      onPick(im_user_ids[0]);
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.loadFailed"), t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t("messages.newDirect")}
      okText={t("messages.startChat")}
      okButtonProps={{ disabled: picked === null }}
      confirmLoading={busy}
      onOk={() => void start()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Select
        showSearch
        style={{ width: "100%" }}
        optionFilterProp="label"
        placeholder={t("messages.pickPerson")}
        value={picked ?? undefined}
        onChange={setPicked}
        options={contacts
          .filter((c) => c.user_id !== selfId)
          .map((c) => ({
            value: c.user_id,
            label:
              c.display_name === c.username
                ? c.username
                : `${c.display_name} (${c.username})`,
          }))}
      />
    </Modal>
  );
}
