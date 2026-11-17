import { useMemo, useState } from "react";
import { Button, Checkbox, Empty, Input, Tag, Typography } from "antd";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ImContact } from "../../api/modules/im";
import styles from "./index.module.less";

const { Text } = Typography;

export function contactLabel(c: ImContact): string {
  return c.display_name === c.username
    ? c.username
    : `${c.display_name} (${c.username})`;
}

interface Props {
  /** Everyone who can be picked (the caller already left out themselves). */
  contacts: ImContact[];
  value: number[];
  onChange: (userIds: number[]) => void;
}

/**
 * Everyone listed with a checkbox, a search box that narrows the list, and the
 * picked people as removable tags. "Select all" applies to the current matches,
 * so a search can add or drop several people at once.
 */
export default function MemberPicker({ contacts, value, onChange }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const picked = useMemo(() => new Set(value), [value]);
  const byId = useMemo(
    () => new Map(contacts.map((c) => [c.user_id, c])),
    [contacts],
  );

  const q = query.trim().toLowerCase();
  const shown = q
    ? contacts.filter(
        (c) =>
          c.username.toLowerCase().includes(q) ||
          c.display_name.toLowerCase().includes(q),
      )
    : contacts;
  const shownPicked = shown.filter((c) => picked.has(c.user_id)).length;
  const allShownPicked = shown.length > 0 && shownPicked === shown.length;

  const toggle = (id: number, on: boolean) =>
    onChange(on ? [...value, id] : value.filter((v) => v !== id));
  const toggleShown = (on: boolean) => {
    const ids = new Set(shown.map((c) => c.user_id));
    onChange(
      on
        ? [
            ...value,
            ...shown.map((c) => c.user_id).filter((id) => !picked.has(id)),
          ]
        : value.filter((id) => !ids.has(id)),
    );
  };

  return (
    <div className={styles.memberPicker}>
      <div className={styles.memberPickerHead}>
        <Text type="secondary">
          {t("messages.selectedCount", { count: value.length })}
        </Text>
        {value.length > 0 && (
          <Button type="link" size="small" onClick={() => onChange([])}>
            {t("messages.clearSelected")}
          </Button>
        )}
      </div>
      {value.length > 0 && (
        <div className={styles.memberPickerTags}>
          {value.map((id) => {
            const c = byId.get(id);
            return (
              <Tag
                key={id}
                closable
                onClose={(e) => {
                  e.preventDefault();
                  toggle(id, false);
                }}
              >
                {c ? contactLabel(c) : id}
              </Tag>
            );
          })}
        </div>
      )}
      <Input
        allowClear
        prefix={<Search size={14} />}
        placeholder={t("messages.searchMembers")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className={styles.memberPickerList}>
        {shown.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("messages.noMatchingColleagues")}
          />
        ) : (
          <>
            <Checkbox
              className={styles.memberPickerAll}
              checked={allShownPicked}
              indeterminate={shownPicked > 0 && !allShownPicked}
              onChange={(e) => toggleShown(e.target.checked)}
            >
              {q
                ? t("messages.selectAllMatches", { count: shown.length })
                : t("messages.selectEveryone", { count: shown.length })}
            </Checkbox>
            {shown.map((c) => (
              <Checkbox
                key={c.user_id}
                className={styles.memberPickerRow}
                checked={picked.has(c.user_id)}
                onChange={(e) => toggle(c.user_id, e.target.checked)}
              >
                {contactLabel(c)}
              </Checkbox>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
