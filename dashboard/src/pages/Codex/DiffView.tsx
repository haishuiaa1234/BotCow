import { Collapse, Typography } from "antd";
import { splitDiff, type DiffFile } from "./chatUtils";
import styles from "./index.module.less";

const { Text } = Typography;

function lineClass(line: string): string | undefined {
  if (line.startsWith("@@")) return styles.diffHunk;
  if (line.startsWith("+")) return styles.diffAdd;
  if (line.startsWith("-")) return styles.diffDel;
  return undefined;
}

export function DiffLines({ lines }: { lines: string[] }) {
  return (
    <pre className={styles.diff}>
      {lines.map((line, idx) => (
        <div key={idx} className={lineClass(line)}>
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

export function DiffStat({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  return (
    <span className={styles.diffStat}>
      <span className={styles.diffStatAdd}>+{added}</span>
      <span className={styles.diffStatDel}>-{removed}</span>
    </span>
  );
}

/** Colored unified diff, one collapsible section per file. */
export default function DiffView({
  diff,
  onOpenFile,
  defaultOpen = false,
}: {
  diff: string;
  onOpenFile?: (path: string) => void;
  defaultOpen?: boolean;
}) {
  const files: DiffFile[] = splitDiff(diff);
  if (files.length === 0) return null;
  return (
    <Collapse
      size="small"
      defaultActiveKey={defaultOpen ? files.map((_, i) => String(i)) : []}
      items={files.map((file, idx) => ({
        key: String(idx),
        label: (
          <span className={styles.diffFileHead}>
            {onOpenFile && file.path ? (
              <Typography.Link
                className={styles.diffPath}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenFile(file.path);
                }}
              >
                {file.path}
              </Typography.Link>
            ) : (
              <Text className={styles.diffPath}>{file.path}</Text>
            )}
            <DiffStat added={file.added} removed={file.removed} />
          </span>
        ),
        children: <DiffLines lines={file.lines} />,
      }))}
    />
  );
}
