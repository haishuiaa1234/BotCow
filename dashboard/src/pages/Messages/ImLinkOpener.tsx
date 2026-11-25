import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { imStore, useImSnapshot } from "../../context/imStore";
import { SESSION_GROUP, SESSION_SINGLE } from "../../utils/imMessages";
import { message } from "@/utils/antdMessage";
import { imView } from "./dockStore";

/**
 * `/chat?im=group:<id>` or `?im=user:<im user id>` shows that colleague chat
 * in the 对话 page's main area.
 */
export default function ImLinkOpener() {
  const { t } = useTranslation();
  const im = useImSnapshot();
  const [params, setParams] = useSearchParams();
  const want = params.get("im");
  const focusMessageId = params.get("im_msg") || undefined;
  useEffect(() => {
    if (im.phase !== "ready" || !want) return;
    const [kind, id] = want.split(":");
    if (id) {
      imStore
        .sdk()
        .getOneConversation({
          sourceID: id,
          sessionType: kind === "group" ? SESSION_GROUP : SESSION_SINGLE,
        })
        .then(({ data }) => {
          imStore.upsertConversation(data);
          imView.show(data, focusMessageId);
        })
        .catch(() => message.error(t("messages.loadFailed")));
    }
    const next = new URLSearchParams(params);
    next.delete("im");
    next.delete("im_msg");
    setParams(next, { replace: true });
  }, [focusMessageId, im.phase, want, params, setParams, t]);
  return null;
}
