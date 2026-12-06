import { useCallback } from "react";
import { imApi } from "../../api/modules/im";
import { message } from "../../utils/antdMessage";

export function useCodexWecomNotify() {
  return useCallback(
    ({
      humanImIds,
      groupId,
      groupTitle,
      messageText,
      botImUserIds,
      nodeId,
    }: {
      humanImIds: string[];
      groupId: string;
      groupTitle: string;
      messageText: string;
      botImUserIds: string[];
      nodeId: string;
    }) => {
      if (
        humanImIds.length === 0 ||
        typeof imApi.notifyWecomMentions !== "function"
      ) {
        return;
      }
      void imApi
        .notifyWecomMentions({
          mentioned_im_user_ids: humanImIds,
          target_kind: "group",
          target_id: groupId,
          target_label: groupTitle,
          message_text: messageText,
          bot_im_user_ids: botImUserIds,
          node_id: nodeId,
        })
        .then((res) => {
          if (res.notified.length > 0) {
            message.success(`已通过企业微信提醒 ${res.notified.length} 位成员`);
          } else if (res.skipped.length > 0) {
            const reasons = new Set(res.skipped.map((s) => s.reason));
            if (reasons.has("no_wecom_channel")) {
              message.warning("未检测到已连接的企业微信通道，无法推送 @ 提醒");
            } else if (reasons.has("no_wecom_identity")) {
              message.warning("被 @ 成员尚未绑定企业微信账号，无法推送提醒");
            } else if (reasons.has("push_failed")) {
              const detail = res.skipped.find((s) => s.detail)?.detail;
              message.warning(
                detail
                  ? `企业微信推送失败：${detail}`
                  : "企业微信推送失败，请检查机器人可见范围或通道状态",
              );
            }
          }
        })
        .catch(() => {});
    },
    [],
  );
}
