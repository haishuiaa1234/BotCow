"""Read-only requirement assignments across a person's login identities."""

from typing import Any, Literal

from pydantic import BaseModel, Field

from octop.infra.codex_hub.requirement_sync import RequirementDelivery


class RequirementWorkspace(BaseModel):
    node_id: str
    thread_id: str
    node_name: str


class AssignedRequirement(BaseModel):
    requirementNo: str
    title: str
    description: str
    responsibleName: str
    hospitalProjectId: str | None = None
    status: str
    progress: int
    workspace: RequirementWorkspace | None = None
    handoff: dict[str, Any] | None = None


class AssignedRequirementFile(BaseModel):
    fileId: str
    fileName: str
    role: str
    size: int


class AssignedRequirementDetail(AssignedRequirement):
    acceptanceCriteria: str
    files: list[AssignedRequirementFile]
    revision: int = 1
    handlingMode: Literal["agent", "manual"] = "agent"
    canSubmitManualAcceptance: bool = False
    delivery: RequirementDelivery | None = None


class AssignedRequirements(BaseModel):
    items: list[AssignedRequirement]
    total: int = Field(ge=0)
    page: int = Field(ge=1)
    pageSize: int = Field(ge=1)
    platform_url: str | None = None
