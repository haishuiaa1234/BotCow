import { useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import type { CodexPendingRequest } from "../../api/modules/codexHub";
import { str } from "./ThreadItemView";
import styles from "./index.module.less";

const { Text } = Typography;

/** JSON-RPC answer for a Codex server request (`result` or `error`). */
export type RequestAnswer =
  | { result: unknown }
  | { error: { code: number; message: string } };

const APPROVAL_DECISIONS = ["accept", "acceptForSession", "decline"] as const;
const OTHER = "__other__";

const DECLINED: RequestAnswer = {
  error: { code: -32000, message: "declined from workspace web" },
};

interface Question {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: { label: string; description: string }[] | null;
}

function asQuestions(params: Record<string, unknown> | null): Question[] {
  const raw = Array.isArray(params?.questions) ? params.questions : [];
  return raw.map((q) => {
    const r = (q ?? {}) as Record<string, unknown>;
    return {
      id: str(r.id),
      header: str(r.header),
      question: str(r.question),
      isOther: r.isOther === true,
      isSecret: r.isSecret === true,
      options: Array.isArray(r.options)
        ? r.options.map((o) => {
            const opt = (o ?? {}) as Record<string, unknown>;
            return { label: str(opt.label), description: str(opt.description) };
          })
        : null,
    };
  });
}

/** `item/tool/requestUserInput`: Codex asks the user one or more questions. */
function UserInputForm({
  params,
  canOperate,
  onAnswer,
}: {
  params: Record<string, unknown> | null;
  canOperate: boolean;
  onAnswer: (answer: RequestAnswer) => void;
}) {
  const { t } = useTranslation();
  const questions = asQuestions(params);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const value = (q: Question) =>
    picked[q.id] === OTHER || !q.options?.length
      ? (other[q.id] ?? "").trim()
      : picked[q.id] ?? "";
  const ready = questions.every((q) => !!value(q));

  const submit = () =>
    onAnswer({
      result: {
        answers: Object.fromEntries(
          questions.map((q) => [q.id, { answers: [value(q)] }]),
        ),
      },
    });

  return (
    <div className={styles.requestForm}>
      {questions.map((q) => (
        <div key={q.id} className={styles.requestQuestion}>
          {q.header && <Text strong>{q.header}</Text>}
          <div>{q.question}</div>
          {q.options?.length ? (
            <Radio.Group
              disabled={!canOperate}
              value={picked[q.id]}
              onChange={(e) =>
                setPicked((p) => ({ ...p, [q.id]: e.target.value as string }))
              }
            >
              <Space direction="vertical" size={2}>
                {q.options.map((o) => (
                  <Radio key={o.label} value={o.label}>
                    {o.label}
                    {o.description && (
                      <Text type="secondary"> — {o.description}</Text>
                    )}
                  </Radio>
                ))}
                {q.isOther && (
                  <Radio value={OTHER}>{t("codexHub.request.other")}</Radio>
                )}
              </Space>
            </Radio.Group>
          ) : null}
          {(!q.options?.length || picked[q.id] === OTHER) &&
            (q.isSecret ? (
              <Input.Password
                size="small"
                disabled={!canOperate}
                value={other[q.id] ?? ""}
                onChange={(e) =>
                  setOther((p) => ({ ...p, [q.id]: e.target.value }))
                }
              />
            ) : (
              <Input
                size="small"
                disabled={!canOperate}
                value={other[q.id] ?? ""}
                placeholder={t("codexHub.request.answerPlaceholder")}
                onChange={(e) =>
                  setOther((p) => ({ ...p, [q.id]: e.target.value }))
                }
                onPressEnter={() => ready && submit()}
              />
            ))}
        </div>
      ))}
      {canOperate && (
        <Space>
          <Button
            size="small"
            type="primary"
            disabled={!ready}
            onClick={submit}
          >
            {t("codexHub.request.submit")}
          </Button>
          <Button size="small" onClick={() => onAnswer(DECLINED)}>
            {t("codexHub.request.skip")}
          </Button>
        </Space>
      )}
    </div>
  );
}

type FieldSchema = Record<string, unknown>;

function enumOptions(schema: FieldSchema): { value: string; label: string }[] {
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.map((o) => {
      const opt = (o ?? {}) as Record<string, unknown>;
      return { value: str(opt.const), label: str(opt.title) || str(opt.const) };
    });
  }
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((v, i) => ({
      value: str(v),
      label: str(names[i]) || str(v),
    }));
  }
  const items = (schema.items ?? {}) as FieldSchema;
  if (schema.type === "array") return enumOptions(items);
  return [];
}

function initialContent(
  properties: Record<string, FieldSchema>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties)
      .filter(([, s]) => s.default !== undefined)
      .map(([k, s]) => [k, s.default]),
  );
}

/** `mcpServer/elicitation/request`: an MCP server asks for input / consent. */
function ElicitationForm({
  params,
  canOperate,
  onAnswer,
}: {
  params: Record<string, unknown> | null;
  canOperate: boolean;
  onAnswer: (answer: RequestAnswer) => void;
}) {
  const { t } = useTranslation();
  const mode = str(params?.mode);
  const schema = (params?.requestedSchema ?? {}) as FieldSchema;
  const properties = (
    schema.properties && typeof schema.properties === "object"
      ? schema.properties
      : {}
  ) as Record<string, FieldSchema>;
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.map(str) : [],
  );
  const [content, setContent] = useState<Record<string, unknown>>(() =>
    initialContent(properties),
  );
  const set = (key: string, value: unknown) =>
    setContent((c) => ({ ...c, [key]: value }));
  const isForm =
    mode === "form" || mode === "openai/form" || mode === "openaiForm";
  const ready = [...required].every(
    (k) => content[k] !== undefined && content[k] !== "",
  );
  const respond = (action: "accept" | "decline") =>
    onAnswer({
      result: {
        action,
        content: action === "accept" && isForm ? content : null,
        _meta: null,
      },
    });

  return (
    <div className={styles.requestForm}>
      <Text type="secondary">
        {t("codexHub.request.fromServer", { server: str(params?.serverName) })}
      </Text>
      <div>{str(params?.message) || str(params?.description)}</div>
      {mode === "url" && typeof params?.url === "string" && (
        <a href={params.url} target="_blank" rel="noreferrer">
          {params.url}
        </a>
      )}
      {isForm &&
        Object.entries(properties).map(([key, field]) => {
          const label = `${str(field.title) || key}${
            required.has(key) ? " *" : ""
          }`;
          const options = enumOptions(field);
          let control;
          if (options.length > 0) {
            control = (
              <Select
                size="small"
                disabled={!canOperate}
                mode={field.type === "array" ? "multiple" : undefined}
                value={content[key] as string | string[] | undefined}
                onChange={(v) => set(key, v)}
                options={options}
              />
            );
          } else if (field.type === "boolean") {
            control = (
              <Checkbox
                disabled={!canOperate}
                checked={content[key] === true}
                onChange={(e) => set(key, e.target.checked)}
              />
            );
          } else if (field.type === "number" || field.type === "integer") {
            control = (
              <InputNumber
                size="small"
                disabled={!canOperate}
                value={content[key] as number | undefined}
                onChange={(v) => set(key, v ?? undefined)}
              />
            );
          } else {
            control = (
              <Input
                size="small"
                disabled={!canOperate}
                value={(content[key] as string | undefined) ?? ""}
                onChange={(e) => set(key, e.target.value)}
              />
            );
          }
          return (
            <div key={key} className={styles.requestQuestion}>
              <Text strong>{label}</Text>
              {typeof field.description === "string" && (
                <Text type="secondary">{field.description}</Text>
              )}
              {control}
            </div>
          );
        })}
      {canOperate && (
        <Space>
          {(isForm || mode === "url") && (
            <Button
              size="small"
              type="primary"
              disabled={isForm && !ready}
              onClick={() => respond("accept")}
            >
              {isForm
                ? t("codexHub.request.submit")
                : t("codexHub.request.accept")}
            </Button>
          )}
          <Button size="small" danger onClick={() => respond("decline")}>
            {t("codexHub.request.decline")}
          </Button>
        </Space>
      )}
    </div>
  );
}

/** One pending Codex request: approval, question, or MCP elicitation. */
export default function RequestCard({
  req,
  canOperate,
  onAnswer,
}: {
  req: CodexPendingRequest;
  canOperate: boolean;
  onAnswer: (answer: RequestAnswer) => void;
}) {
  const { t } = useTranslation();
  const isApproval =
    req.method.endsWith("/requestApproval") &&
    req.method !== "item/permissions/requestApproval";
  const isQuestion = req.method === "item/tool/requestUserInput";
  const isElicitation = req.method === "mcpServer/elicitation/request";

  let body;
  if (isQuestion) {
    body = (
      <UserInputForm
        params={req.params}
        canOperate={canOperate}
        onAnswer={onAnswer}
      />
    );
  } else if (isElicitation) {
    body = (
      <ElicitationForm
        params={req.params}
        canOperate={canOperate}
        onAnswer={onAnswer}
      />
    );
  } else {
    body = (
      <div>
        <pre className={styles.output}>
          {str(req.params?.command) ||
            str(req.params?.reason) ||
            JSON.stringify(req.params, null, 2)}
        </pre>
        {canOperate && (
          <Space wrap>
            {isApproval ? (
              APPROVAL_DECISIONS.map((d) => (
                <Button
                  key={d}
                  size="small"
                  type={d === "accept" ? "primary" : "default"}
                  danger={d === "decline"}
                  onClick={() => onAnswer({ result: { decision: d } })}
                >
                  {t(`codexHub.request.${d}`)}
                </Button>
              ))
            ) : (
              <Button size="small" danger onClick={() => onAnswer(DECLINED)}>
                {t("codexHub.request.decline")}
              </Button>
            )}
          </Space>
        )}
      </div>
    );
  }

  return (
    <Alert
      type={isQuestion ? "info" : "warning"}
      className={styles.approval}
      message={
        isQuestion
          ? t("codexHub.request.question")
          : t("codexHub.request.title", { method: req.method })
      }
      description={
        <>
          {body}
          {!canOperate && (
            <Text type="secondary">{t("codexHub.request.viewOnly")}</Text>
          )}
        </>
      }
    />
  );
}
