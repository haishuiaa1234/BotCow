import { Alert, Button, Space, Table, Typography } from "antd";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import { message } from "@/utils/antdMessage";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";

type ResultFile = { name: string; content_base64: string };

function isResultFile(value: unknown): value is ResultFile {
  return (
    !!value &&
    typeof value === "object" &&
    "name" in value &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    "content_base64" in value &&
    typeof value.content_base64 === "string"
  );
}

export default function ToolResultView({ result }: { result: unknown }) {
  const { t } = useTranslation();
  const fields =
    result && typeof result === "object" && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : null;
  const issuesField = fields?.issues;
  if (
    fields &&
    Object.keys(fields).length === 1 &&
    Array.isArray(issuesField) &&
    issuesField.every(
      (issue) =>
        issue &&
        typeof issue.row === "number" &&
        typeof issue.column === "string" &&
        typeof issue.message === "string",
    )
  ) {
    const issues = issuesField as {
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
  if (result === null)
    return (
      <Typography.Text type="secondary">
        {t("toolCenter.noOutput")}
      </Typography.Text>
    );
  if (
    fields &&
    Array.isArray(fields.files) &&
    fields.files.length > 0 &&
    fields.files.every(isResultFile)
  ) {
    const { files, ...metadata } = fields;

    async function download(file: ResultFile) {
      try {
        const bytes = Uint8Array.from(atob(file.content_base64), (character) =>
          character.charCodeAt(0),
        );
        const filename = file.name.split(/[\\/]/).pop() || "download";
        await saveBlobAsFile(
          new Blob([bytes], { type: "application/octet-stream" }),
          filename,
        );
      } catch {
        message.error(t("toolCenter.downloadFailed"));
      }
    }

    return (
      <Space direction="vertical">
        {files.map((file, index) => (
          <Button
            key={index}
            icon={<Download size={14} />}
            onClick={() => void download(file)}
          >
            {file.name}
          </Button>
        ))}
        {Object.keys(metadata).length > 0 && <ResultText value={metadata} />}
      </Space>
    );
  }
  return <ResultText value={result} />;
}

function ResultText({ value }: { value: unknown }) {
  return (
    <pre
      style={{
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        maxHeight: 480,
        overflow: "auto",
        margin: 0,
      }}
    >
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}
