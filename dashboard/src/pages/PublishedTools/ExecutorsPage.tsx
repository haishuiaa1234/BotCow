import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  List,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  toolExecutorsApi,
  type ExecutorTarget,
  type ToolExecutor,
} from "../../api/modules/publishedTools";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";

function targetKey(target: Pick<ExecutorTarget, "kind" | "target_id">) {
  return `${target.kind}:${target.target_id}`;
}

export default function ExecutorsPage() {
  const { t } = useTranslation();
  const [targets, setTargets] = useState<ExecutorTarget[]>([]);
  const [executors, setExecutors] = useState<ToolExecutor[]>();
  const [selected, setSelected] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([toolExecutorsApi.targets(), toolExecutorsApi.list()])
      .then(([available, attached]) => {
        if (active) {
          setTargets(available);
          setExecutors(attached);
        }
      })
      .catch((cause) => {
        if (active) setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [t]);

  async function update(action: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await action();
      setExecutors(await toolExecutorsApi.list());
      setSelected(undefined);
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setPending(false);
    }
  }

  const attached = new Set(executors?.map(targetKey));
  const available = targets.filter(
    (target) => !attached.has(targetKey(target)),
  );
  const target = available.find((item) => targetKey(item) === selected);

  return (
    <PageShell
      title={t("nav.toolExecutors")}
      subtitle={t("toolCenter.executorsHelp")}
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        {error && <Alert type="error" showIcon message={error} />}
        {!executors && !error && <Spin />}
        {executors && (
          <>
            <Space wrap>
              <Select
                aria-label={t("toolCenter.target")}
                placeholder={t("toolCenter.target")}
                showSearch
                optionFilterProp="label"
                value={selected}
                style={{ minWidth: 240 }}
                disabled={pending}
                options={available.map((item) => ({
                  value: targetKey(item),
                  label: `${t(`toolCenter.kind.${item.kind}`)} · ${item.name}`,
                }))}
                onChange={setSelected}
              />
              <Button
                type="primary"
                loading={pending}
                disabled={!target}
                onClick={() =>
                  target && void update(() => toolExecutorsApi.attach(target))
                }
              >
                {t("toolCenter.attach")}
              </Button>
            </Space>
            <List
              dataSource={executors}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t("toolCenter.noExecutors")}
                  />
                ),
              }}
              renderItem={(item) => (
                <List.Item
                  key={item.executor_id}
                  actions={[
                    <Popconfirm
                      key="detach"
                      title={t("toolCenter.detachConfirm")}
                      onConfirm={() =>
                        update(() => toolExecutorsApi.detach(item.executor_id))
                      }
                    >
                      <Button type="link" danger disabled={pending}>
                        {t("toolCenter.detach")}
                      </Button>
                    </Popconfirm>,
                  ]}
                >
                  <Space wrap>
                    <Tag>{t(`toolCenter.kind.${item.kind}`)}</Tag>
                    {item.name ?? t("toolCenter.targetUnavailable")}
                  </Space>
                </List.Item>
              )}
            />
          </>
        )}
      </Space>
    </PageShell>
  );
}
