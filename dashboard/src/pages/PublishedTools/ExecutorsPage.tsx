import { useEffect, useState } from "react";
import { Alert, Table } from "antd";
import { useTranslation } from "react-i18next";
import {
  listRegisteredMachines,
  type RegisteredMachine,
} from "../../api/modules/publishedTools";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";

export default function ExecutorsPage() {
  const { t } = useTranslation();
  const [machines, setMachines] = useState<RegisteredMachine[]>();
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    listRegisteredMachines()
      .then((rows) => {
        if (active) {
          setMachines(rows);
          setError("");
        }
      })
      .catch((cause) => {
        if (active) setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [t]);

  return (
    <PageShell title={t("nav.toolExecutors")}>
      {error ? (
        <Alert type="error" showIcon message={error} />
      ) : (
        <Table<RegisteredMachine>
          rowKey={(machine) => `${machine.kind}:${machine.target_id}`}
          dataSource={machines}
          loading={!machines}
          locale={{ emptyText: t("toolCenter.noMachines") }}
          columns={[
            { title: t("toolCenter.machineName"), dataIndex: "name" },
            {
              title: t("toolCenter.machineOwner"),
              render: (_, machine) =>
                machine.owner_display_name
                  ? machine.owner_display_name +
                    " (" +
                    machine.owner_username +
                    ")"
                  : machine.owner_username,
            },
            {
              title: t("toolCenter.connectionType"),
              render: (_, machine) => t(`toolCenter.kind.${machine.kind}`),
            },
          ]}
        />
      )}
    </PageShell>
  );
}
