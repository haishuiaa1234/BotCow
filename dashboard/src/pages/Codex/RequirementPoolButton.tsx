import { Badge, Button, Empty, List, Popover, Tooltip, Typography } from "antd";
import { ListChecks, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { fileName } from "./chatUtils";
import { useRequirementPool } from "./requirementPool";

const { Text } = Typography;

interface Props {
  nodeId: string;
  threadId: string;
  /** Opens a pooled file in the preview drawer. */
  onOpen?: (path: string) => void;
}

/**
 * "Candidate pool" on a Codex conversation: the files added from the preview
 * drawer, offered as requirement attachments. Lists them and lets the user
 * remove the ones not needed.
 */
export default function RequirementPoolButton({
  nodeId,
  threadId,
  onOpen,
}: Props) {
  const { t } = useTranslation();
  const { paths, remove } = useRequirementPool(nodeId, threadId);

  const content = (
    <div style={{ width: 360, maxHeight: 360, overflowY: "auto" }}>
      {paths.length ? (
        <List
          size="small"
          dataSource={paths}
          renderItem={(path) => (
            <List.Item
              actions={[
                <Tooltip key="remove" title={t("codexHub.pool.remove")}>
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<X size={14} />}
                    aria-label={t("codexHub.pool.remove")}
                    onClick={() => remove(path)}
                  />
                </Tooltip>,
              ]}
            >
              <div style={{ minWidth: 0 }}>
                <Typography.Link
                  ellipsis
                  style={{ display: "block" }}
                  onClick={() => onOpen?.(path)}
                >
                  {fileName(path)}
                </Typography.Link>
                <Text
                  type="secondary"
                  ellipsis={{ tooltip: path }}
                  style={{ fontSize: 12, display: "block" }}
                >
                  {path}
                </Text>
              </div>
            </List.Item>
          )}
        />
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("codexHub.pool.empty")}
        />
      )}
    </div>
  );

  return (
    <Popover
      trigger="click"
      placement="topRight"
      title={t("codexHub.pool.title", { count: paths.length })}
      content={content}
    >
      <Button size="small" type="text" icon={<ListChecks size={14} />}>
        {t("codexHub.pool.button")}
        {paths.length > 0 && (
          <Badge
            count={paths.length}
            size="small"
            color="var(--ant-color-primary)"
            style={{ marginInlineStart: 4 }}
          />
        )}
      </Button>
    </Popover>
  );
}
