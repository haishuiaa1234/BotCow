import { useState } from "react";
import { Popover } from "antd";
import { ChevronDown } from "lucide-react";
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
      {groups.map((group) => {
        const hasActive = group.items.some((item) => item.active);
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
                {group.items.length === 0 ? (
                  <div className={styles.empty}>暂无</div>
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
                      {item.badge && (
                        <span className={styles.badge}>{item.badge}</span>
                      )}
                    </button>
                  ))
                )}
              </div>
            }
          >
            <button
              type="button"
              className={`${styles.trigger} ${
                hasActive ? styles.triggerActive : ""
              }`}
            >
              <span>@{group.title}</span>
              <ChevronDown size={12} />
            </button>
          </Popover>
        );
      })}
    </div>
  );
}
