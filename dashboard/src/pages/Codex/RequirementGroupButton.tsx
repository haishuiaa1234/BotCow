import { useState } from "react";
import { Button, Tooltip } from "antd";
import { MessagesSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import CreateImGroupModal from "../../components/CreateImGroupModal";

interface Props {
  nodeId: string;
  threadId: string;
  /** Ticket number and title, shown in the dialog. */
  label: string;
}

/** Start a workspace group chat about the thread's requirement. */
export default function RequirementGroupButton({
  nodeId,
  threadId,
  label,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip title={t("codexHub.requirement.startGroupHint")}>
        <Button
          size="small"
          type="text"
          icon={<MessagesSquare size={14} />}
          onClick={() => setOpen(true)}
        >
          {t("codexHub.requirement.startGroup")}
        </Button>
      </Tooltip>
      <CreateImGroupModal
        open={open}
        onClose={() => setOpen(false)}
        requirement={{ nodeId, threadId, label }}
        onCreated={(g) => {
          setOpen(false);
          navigate(`/chat?im=${encodeURIComponent(`group:${g.group_id}`)}`);
        }}
      />
    </>
  );
}
