import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Space, Tag, Typography } from "antd";
import { RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  utf8ToBase64,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { useTheme } from "../../context/ThemeContext";
import TerminalView, {
  type TerminalViewHandle,
} from "../Control/Terminal/components/TerminalView";
import { getTerminalTheme } from "../Control/Terminal/terminalThemes";
import styles from "./index.module.less";

const { Text } = Typography;

export type ProcessListener = (
  method: string,
  params: Record<string, unknown>,
) => void;

/** Owner's login shell on their own machine (PTY via app-server process/spawn). */
export default function WorkspaceTerminal({
  session,
  root,
  subscribe,
}: {
  session: CodexNodeSession;
  root: string;
  subscribe: (handle: string, listener: ProcessListener) => () => void;
}) {
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const theme = useMemo(() => getTerminalTheme(null, isDark), [isDark]);
  const termRef = useRef<TerminalViewHandle | null>(null);
  const handleRef = useRef<string | null>(null);
  const sizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const [state, setState] = useState<"starting" | "running" | "exited">(
    "starting",
  );
  const [generation, setGeneration] = useState(0);

  const resize = useCallback(
    (cols: number, rows: number) => {
      sizeRef.current = { cols, rows };
      const handle = handleRef.current;
      if (handle) {
        void session
          .call("process/resizePty", {
            processHandle: handle,
            size: { cols, rows },
          })
          .catch(() => undefined);
      }
    },
    [session],
  );

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    const decoder = new TextDecoder();
    setState("starting");
    termRef.current?.reset();
    void session
      .call<{ processHandle: string }>("process/spawn", { cwd: root })
      .then((res) => {
        const handle = res.processHandle;
        if (disposed) {
          void session.call("process/kill", { processHandle: handle });
          return;
        }
        handleRef.current = handle;
        setState("running");
        unsubscribe = subscribe(handle, (method, params) => {
          if (method === "process/outputDelta") {
            const data = params.deltaBase64;
            if (typeof data === "string") {
              termRef.current?.write(
                decoder.decode(base64ToBytes(data), { stream: true }),
              );
            }
          } else if (method === "process/exited") {
            handleRef.current = null;
            setState("exited");
            termRef.current?.write(
              `\r\n[${t("codexHub.terminal.exited")}]\r\n`,
            );
          }
        });
        if (sizeRef.current) {
          resize(sizeRef.current.cols, sizeRef.current.rows);
        }
        termRef.current?.focus();
      })
      .catch((err: unknown) => {
        if (disposed) return;
        setState("exited");
        termRef.current?.write(
          `\r\n${err instanceof Error ? err.message : String(err)}\r\n`,
        );
      });
    return () => {
      disposed = true;
      unsubscribe?.();
      const handle = handleRef.current;
      handleRef.current = null;
      if (handle) {
        void session
          .call("process/kill", { processHandle: handle })
          .catch(() => undefined);
      }
    };
  }, [session, root, subscribe, resize, t, generation]);

  const onData = useCallback(
    (data: string) => {
      const handle = handleRef.current;
      if (!handle) return;
      void session
        .call("process/writeStdin", {
          processHandle: handle,
          deltaBase64: utf8ToBase64(data),
        })
        .catch(() => undefined);
    },
    [session],
  );

  return (
    <div className={styles.terminalPanel}>
      <div className={styles.columnHead}>
        <Space size={8}>
          <Text type="secondary" ellipsis title={root}>
            {root}
          </Text>
          {state === "starting" && <Tag>{t("codexHub.terminal.starting")}</Tag>}
          {state === "exited" && (
            <Tag color="default">{t("codexHub.terminal.exited")}</Tag>
          )}
        </Space>
        <Button
          size="small"
          icon={<RotateCcw size={14} />}
          onClick={() => setGeneration((g) => g + 1)}
        >
          {t("codexHub.terminal.restart")}
        </Button>
      </div>
      <div className={styles.terminalBody}>
        <TerminalView
          onData={onData}
          onResize={resize}
          terminalRef={termRef}
          themeDefinition={theme}
        />
      </div>
    </div>
  );
}
