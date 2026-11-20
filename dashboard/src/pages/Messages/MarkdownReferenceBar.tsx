import { useEffect, useRef, useState } from "react";
import { Button, Modal, Select, Tag } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type MarkdownReference } from "../../api/modules/im";
import { message } from "@/utils/antdMessage";

export function useMarkdownProject(
  reference: MarkdownReference | null | undefined,
  machine?: string,
) {
  const { t } = useTranslation();
  const key =
    machine && reference
      ? JSON.stringify([reference.group, reference.doc.id, machine])
      : "";
  const [loaded, setLoaded] = useState<{
    key: string;
    roots: string[];
    cwd?: string;
  } | null>(null);
  const remembered = useRef(new Map<string, string>());
  useEffect(() => {
    let live = true;
    setLoaded(null);
    if (key && machine)
      imApi
        .directories(machine)
        .then((roots) => {
          if (!live) return;
          const previous = remembered.current.get(key);
          setLoaded({
            key,
            roots,
            cwd:
              previous && roots.includes(previous)
                ? previous
                : roots.length === 1
                ? roots[0]
                : undefined,
          });
        })
        .catch(() => {
          if (live) message.error(t("markdown.directoriesFailed"));
        });
    return () => {
      live = false;
    };
  }, [key, machine, t]);
  const current = loaded?.key === key ? loaded : null;
  function choose(cwd: string) {
    if (!current || !current.roots.includes(cwd)) return;
    remembered.current.set(key, cwd);
    setLoaded({ ...current, cwd });
  }
  return {
    machine,
    roots: current?.roots ?? null,
    cwd: current?.cwd,
    ready: !machine || (!!current && (!current.roots.length || !!current.cwd)),
    choose,
  };
}

export function MarkdownReferenceBar({
  reference,
  project,
  onClear,
}: {
  reference: MarkdownReference;
  project: ReturnType<typeof useMarkdownProject>;
  onClear?: () => void;
}) {
  const { t } = useTranslation();
  const [showReference, setShowReference] = useState(false);
  return (
    <>
      {" "}
      <Tag closable onClose={() => onClear?.()}>
        <Button size="small" type="link" onClick={() => setShowReference(true)}>
          {reference.doc.title} · v{reference.doc.version} ·{" "}
          {t(
            reference.range.start === 0 &&
              reference.range.end === Array.from(reference.doc.text).length
              ? "markdown.whole"
              : "markdown.selection",
          )}
        </Button>
      </Tag>
      {project.machine && (
        <Select
          aria-label={t("markdown.project")}
          placeholder={t("markdown.project")}
          value={project.cwd}
          loading={project.roots === null}
          disabled={!project.roots?.length}
          style={{ minWidth: 180 }}
          options={(project.roots || []).map((path) => ({
            value: path,
            label: path,
          }))}
          onChange={project.choose}
        />
      )}
      <Modal
        open={showReference}
        title={reference.doc.title}
        footer={null}
        onCancel={() => setShowReference(false)}
      >
        <pre style={{ whiteSpace: "pre-wrap" }}>
          {Array.from(reference.doc.text)
            .slice(reference.range.start, reference.range.end)
            .join("")}
        </pre>
      </Modal>
    </>
  );
}
