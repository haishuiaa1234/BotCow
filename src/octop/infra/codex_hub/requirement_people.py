"""Read-only requirement assignments across a person's login identities."""

from pydantic import BaseModel, Field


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


class AssignedRequirementFile(BaseModel):
    fileId: str
    fileName: str
    role: str
    size: int


class AssignedRequirementDetail(AssignedRequirement):
    acceptanceCriteria: str
    files: list[AssignedRequirementFile]


class AssignedRequirements(BaseModel):
    items: list[AssignedRequirement]
    total: int = Field(ge=0)
    page: int = Field(ge=1)
    pageSize: int = Field(ge=1)
    platform_url: str | None = None
