import { Alert, Table } from "antd";
import { useTranslation } from "react-i18next";
import type { ToolOutput } from "../../api/modules/publishedTools";

export default function ToolResultView({ result }: { result: ToolOutput }) {
  const { t } = useTranslation();
  if (
    Array.isArray(result.issues) &&
    result.issues.every(
      (issue) =>
        issue &&
        typeof issue.row === "number" &&
        typeof issue.column === "string" &&
        typeof issue.message === "string",
    )
  ) {
    const issues = result.issues as {
      row: number;
      column: string;
      message: string;
    }[];
    if (!issues.length)
      return <Alert type="success" showIcon message={t("toolCenter.passed")} />;
    return (
      <Table
        size="small"
        rowKey="index"
        dataSource={issues.map((issue, index) => ({ ...issue, index }))}
        columns={[
          { title: t("toolCenter.row"), dataIndex: "row" },
          { title: t("toolCenter.column"), dataIndex: "column" },
          { title: t("toolCenter.issue"), dataIndex: "message" },
        ]}
      />
    );
  }
  return (
    <pre
      style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}
    >
      {JSON.stringify(result, null, 2)}
    </pre>
  );
}
