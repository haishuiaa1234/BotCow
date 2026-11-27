import { describe, expect, it } from "vitest";
import {
  splitCollaborationRecipients,
  type CollaborationRecipient,
} from "./ChatComposer";

const person: CollaborationRecipient = {
  kind: "person",
  id: 7,
  imId: "u7",
  name: "Alice",
};
const agent: CollaborationRecipient = {
  kind: "agent",
  id: "agent-1",
  imId: "octop_agent_agent-1",
  name: "Reviewer",
};
const machine: CollaborationRecipient = {
  kind: "machine",
  id: "node-1",
  imId: "octop_codex_node-1",
  name: "Codex",
  online: true,
};

describe("splitCollaborationRecipients", () => {
  it("keeps people for collaboration rooms and Bots for inline cards", () => {
    expect(splitCollaborationRecipients([person, agent, machine])).toEqual({
      people: [person],
      bots: [agent, machine],
    });
  });
});
