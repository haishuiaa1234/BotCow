import type {
  AtUserInfo,
  ConversationItem,
  MessageItem,
} from "@openim/wasm-client-sdk";

/** OpenIM's user id for "@everyone". */
export const AT_ALL = "AtAllTag";

/** Experts and Codex machines join groups as OpenIM users with these ids. */
export type BotKind = "agent" | "codex";

export function botKind(userID: string): BotKind | null {
  if (userID.startsWith("octop_agent_")) return "agent";
  if (userID.startsWith("octop_codex_")) return "codex";
  return null;
}

export const SESSION_SINGLE = 1;
export const SESSION_GROUP = 3;

const TEXT = 101;
const PICTURE = 102;
const FILE = 105;
const AT_TEXT = 106;
const QUOTE = 114;
/** Group / friend / system notifications start here. */
const NOTIFICATION_MIN = 1000;

export type MessageKind = "text" | "image" | "file" | "notice" | "unsupported";

/** Plain text of a message (mentions still encoded as `@<userID>`). */
export function messageText(msg: MessageItem): string {
  switch (msg.contentType) {
    case TEXT:
      return msg.textElem?.content ?? "";
    case AT_TEXT:
      return msg.atTextElem?.text ?? "";
    case QUOTE:
      return msg.quoteElem?.text ?? "";
    default:
      return "";
  }
}

export function messageKind(msg: MessageItem): MessageKind {
  if ([TEXT, AT_TEXT, QUOTE].includes(msg.contentType)) return "text";
  if (msg.contentType === PICTURE) return "image";
  if (msg.contentType === FILE) return "file";
  if (msg.contentType >= NOTIFICATION_MIN) return "notice";
  return "unsupported";
}

export interface Segment {
  text: string;
  mention: boolean;
}

/** Split `@<userID>` tokens into display names, flagged for highlighting. */
export function mentionSegments(
  text: string,
  atUsersInfo: AtUserInfo[] | undefined,
  everyoneLabel: string,
): Segment[] {
  const names = new Map<string, string>();
  for (const u of atUsersInfo ?? []) names.set(u.atUserID, u.groupNickname);
  if (!names.size) return text ? [{ text, mention: false }] : [];
  const ids = [...names.keys()]
    .sort((a, b) => b.length - a.length)
    .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`@(${ids.join("|")})`, "g");
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), mention: false });
    const id = m[1];
    const name = id === AT_ALL ? everyoneLabel : names.get(id) || id;
    out.push({ text: `@${name}`, mention: true });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false });
  return out;
}

/** Human-readable file size. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Display text of a message, mentions rendered as names. */
export function displayText(msg: MessageItem, everyoneLabel: string): string {
  return mentionSegments(
    messageText(msg),
    msg.atTextElem?.atUsersInfo,
    everyoneLabel,
  )
    .map((s) => s.text)
    .join("");
}

export interface EncodedMentions {
  text: string;
  atUserIDList: string[];
  atUsersInfo: AtUserInfo[];
}

/**
 * Turn `@Name` picked in the composer into OpenIM's `@<userID>` form.
 * Only names still present in the text count; `picked` maps name → user id.
 */
export function encodeMentions(
  text: string,
  picked: ReadonlyMap<string, string>,
  exact = false,
): EncodedMentions {
  const atUsersInfo: AtUserInfo[] = [];
  let out = text;
  const names = [...picked.keys()].sort((a, b) => b.length - a.length);
  if (exact && names.length > 0) {
    const alternation = names
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const tokens = new RegExp(
      `(^|\\s)@(${alternation})(?=$|\\s|[,!?;:，。！？；：])`,
      "g",
    );
    out = text.replace(tokens, (_token, prefix: string, name: string) => {
      const id = picked.get(name) as string;
      if (!atUsersInfo.some((u) => u.atUserID === id)) {
        atUsersInfo.push({ atUserID: id, groupNickname: name });
      }
      return `${prefix}@${id}`;
    });
    return {
      text: out,
      atUserIDList: atUsersInfo.map((u) => u.atUserID),
      atUsersInfo,
    };
  }
  for (const name of names) {
    const token = `@${name}`;
    if (!out.includes(token)) continue;
    const id = picked.get(name) as string;
    out = out.split(token).join(`@${id}`);
    if (!atUsersInfo.some((u) => u.atUserID === id)) {
      atUsersInfo.push({ atUserID: id, groupNickname: name });
    }
  }
  // Longest names were replaced first; report mentions in reading order.
  const firstAt = (u: AtUserInfo) => text.indexOf(`@${u.groupNickname}`);
  atUsersInfo.sort((a, b) => firstAt(a) - firstAt(b));
  return {
    text: out,
    atUserIDList: atUsersInfo.map((u) => u.atUserID),
    atUsersInfo,
  };
}

/** The conversation's latest message, which OpenIM stores as JSON. */
export function latestMessage(conv: ConversationItem): MessageItem | null {
  if (!conv.latestMsg) return null;
  try {
    return JSON.parse(conv.latestMsg) as MessageItem;
  } catch {
    return null;
  }
}

/** Whether a received message belongs to `conv`. */
export function belongsTo(msg: MessageItem, conv: ConversationItem): boolean {
  if (conv.conversationType === SESSION_GROUP) {
    return msg.sessionType === SESSION_GROUP && msg.groupID === conv.groupID;
  }
  return (
    msg.sessionType === SESSION_SINGLE &&
    (msg.sendID === conv.userID || msg.recvID === conv.userID)
  );
}

/** Pinned first, then most recent activity. */
export function sortConversations(
  list: ConversationItem[],
): ConversationItem[] {
  const activity = (c: ConversationItem) =>
    Math.max(c.latestMsgSendTime || 0, c.draftTextTime || 0);
  return [...list].sort(
    (a, b) =>
      Number(b.isPinned) - Number(a.isPinned) || activity(b) - activity(a),
  );
}

/** Replace changed conversations by id and append new ones. */
export function mergeConversations(
  list: ConversationItem[],
  changed: ConversationItem[],
): ConversationItem[] {
  const byId = new Map(list.map((c) => [c.conversationID, c]));
  for (const c of changed) byId.set(c.conversationID, c);
  return sortConversations([...byId.values()]);
}

/** Append messages not already shown (matched by client message id). */
export function appendMessages(
  list: MessageItem[],
  incoming: MessageItem[],
): MessageItem[] {
  const index = new Map(list.map((m, i) => [m.clientMsgID, i]));
  const out = [...list];
  for (const m of incoming) {
    const at = index.get(m.clientMsgID);
    if (at === undefined) {
      index.set(m.clientMsgID, out.length);
      out.push(m);
    } else {
      out[at] = m;
    }
  }
  return out;
}

/** The last ``count`` readable messages as "name: text", oldest first. */
export function contextLines(
  messages: MessageItem[],
  count: number,
  everyoneLabel: string,
): string[] {
  return messages
    .map((m) => {
      const body = displayText(m, everyoneLabel).trim();
      return body ? `${m.senderNickname || m.sendID}: ${body}` : "";
    })
    .filter(Boolean)
    .slice(-count);
}
