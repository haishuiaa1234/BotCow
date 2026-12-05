import { useState, type ReactNode } from "react";
import { Popover } from "antd";
import { Bot, Check, ChevronDown, TerminalSquare, Users } from "lucide-react";
import styles from "./QuickMentionBar.module.less";

export interface QuickMentionItem {
  key: string;
  label: string;
  active?: boolean;
  badge?: string;
  onSelect: () => void;
}

export interface QuickMentionGroup {
  key: string;
  title: string;
  items: QuickMentionItem[];
}

function groupIcon(key: string): ReactNode {
  if (key === "codex") return <TerminalSquare size={12} />;
  if (key === "people") return <Users size={12} />;
  if (key === "agent") return <Bot size={12} />;
  return null;
}

export default function QuickMentionBar({
  groups,
  inline = false,
}: {
  groups: QuickMentionGroup[];
  inline?: boolean;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);

  return (
    <div className={`${styles.bar} ${inline ? styles.barInline : ""}`}>
      <span className={styles.barLabel}>快捷</span>
      {groups.map((group) => {
        const activeCount = group.items.filter((item) => item.active).length;
        return (
          <Popover
            key={group.key}
            trigger={["hover", "click"]}
            placement="bottomLeft"
            open={openKey === group.key}
            onOpenChange={(visible) =>
              setOpenKey(
                visible ? group.key : openKey === group.key ? null : openKey,
              )
            }
            content={
              <div className={styles.menu}>
                <div className={styles.menuHeader}>
                  最近常用 {group.title}（最多 5 项）
                </div>
                {group.items.length === 0 ? (
                  <div className={styles.empty}>暂无可选项</div>
                ) : (
                  group.items.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`${styles.item} ${
                        item.active ? styles.itemActive : ""
                      }`}
                      onClick={() => {
                        item.onSelect();
                        setOpenKey(null);
                      }}
                    >
                      <span className={styles.itemName}>@{item.label}</span>
                      <span className={styles.itemMeta}>
                        {item.badge && (
                          <span className={styles.badge}>{item.badge}</span>
                        )}
                        {item.active && <Check size={13} />}
                      </span>
                    </button>
                  ))
                )}
              </div>
            }
          >
            <button
              type="button"
              className={`${styles.trigger} ${
                activeCount > 0 ? styles.triggerActive : ""
              }`}
            >
              <span className={styles.triggerIcon}>{groupIcon(group.key)}</span>
              <span>@{group.title}</span>
              <ChevronDown size={12} />
            </button>
          </Popover>
        );
      })}
    </div>
  );
}
