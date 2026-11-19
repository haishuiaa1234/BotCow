import { useEffect, useState } from "react";
import { Checkbox, Empty, Input, Tabs, Tag } from "antd";
import { Bot, Search, TerminalSquare, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type ImBotCandidates,
  type ImContact,
} from "../../api/modules/im";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import MemberPicker from "./MemberPicker";
import styles from "./index.module.less";

/** Who to bring into a group: colleagues, your experts, Codex machines. */
export interface Participants {
  userIds: number[];
  agentIds: string[];
  nodeIds: string[];
}

export const NO_PARTICIPANTS: Participants = {
  userIds: [],
  agentIds: [],
  nodeIds: [],
};

export function participantCount(p: Participants): number {
  return p.userIds.length + p.agentIds.length + p.nodeIds.length;
}

/** Loads colleagues and bot candidates while ``open``. */
export function useParticipantOptions(open: boolean, collaboration = false) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [contacts, setContacts] = useState<ImContact[]>([]);
  const [bots, setBots] = useState<ImBotCandidates>({ agents: [], codex: [] });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const fail = (err: unknown) =>
      message.error(apiErrorMessage(err, t("messages.loadFailed"), t));
    imApi
      .contacts()
      .then((list) => alive && setContacts(list))
      .catch(fail);
    imApi
      .bots(collaboration)
      .then((b) => alive && setBots(b))
      .catch(fail);
    return () => {
      alive = false;
    };
  }, [open, collaboration, t]);

  return {
    contacts: contacts.filter((c) => c.user_id !== me?.id),
    bots,
  };
}

interface Props {
  contacts: ImContact[];
  bots: ImBotCandidates;
  value: Participants;
  onChange: (value: Participants) => void;
}

/** Tabs for colleagues, Agents and Codex machines, each with its own picks. */
export default function ParticipantPicker({
  contacts,
  bots,
  value,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const label = (icon: React.ReactNode, text: string, n: number) => (
    <span className={styles.pickerTab}>
      {icon}
      {text}
      {n > 0 && <Tag className={styles.pickerTabCount}>{n}</Tag>}
    </span>
  );

  return (
    <Tabs
      size="small"
      items={[
        {
          key: "people",
          label: label(
            <Users size={14} />,
            t("messages.pickColleagues"),
            value.userIds.length,
          ),
          children: (
            <MemberPicker
              contacts={contacts}
              value={value.userIds}
              onChange={(userIds) => onChange({ ...value, userIds })}
            />
          ),
        },
        {
          key: "agents",
          label: label(
            <Bot size={14} />,
            t("messages.pickAgents"),
            value.agentIds.length,
          ),
          children: (
            <BotList
              items={bots.agents.map((a) => ({ id: a.agent_id, name: a.name }))}
              value={value.agentIds}
              onChange={(agentIds) => onChange({ ...value, agentIds })}
              hint={t("messages.pickAgentsHint")}
              empty={t("messages.noAgents")}
            />
          ),
        },
        {
          key: "codex",
          label: label(
            <TerminalSquare size={14} />,
            t("messages.pickCodex"),
            value.nodeIds.length,
          ),
          children: (
            <BotList
              items={bots.codex.map((n) => ({
                id: n.node_id,
                name: n.name,
                note: n.online ? undefined : t("messages.offline"),
              }))}
              value={value.nodeIds}
              onChange={(nodeIds) => onChange({ ...value, nodeIds })}
              hint={t("messages.pickCodexHint")}
              empty={t("messages.noCodex")}
            />
          ),
        },
      ]}
    />
  );
}

function BotList({
  items,
  value,
  onChange,
  hint,
  empty,
}: {
  items: { id: string; name: string; note?: string }[];
  value: string[];
  onChange: (ids: string[]) => void;
  hint: string;
  empty: string;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q
    ? items.filter((i) => i.name.toLowerCase().includes(q))
    : items;
  const picked = new Set(value);

  return (
    <div className={styles.memberPicker}>
      <div className={styles.pickerHint}>{hint}</div>
      {items.length > 6 && (
        <Input
          allowClear
          prefix={<Search size={14} />}
          placeholder={t("messages.searchByName")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className={styles.memberPickerList}>
        {shown.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />
        ) : (
          shown.map((i) => (
            <Checkbox
              key={i.id}
              className={styles.memberPickerRow}
              checked={picked.has(i.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value, i.id]
                    : value.filter((v) => v !== i.id),
                )
              }
            >
              {i.name}
              {i.note && <Tag className={styles.pickerNote}>{i.note}</Tag>}
            </Checkbox>
          ))
        )}
      </div>
    </div>
  );
}
