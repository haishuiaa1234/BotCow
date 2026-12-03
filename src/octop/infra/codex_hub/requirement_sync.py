"""Typed projection of ReqFlow delivery and acceptance data."""

from typing import Any, Literal

from pydantic import BaseModel, Field


class RequirementFile(BaseModel):
    fileId: str
    fileName: str
    role: str = ""
    size: int = 0
    image: bool = False


def requirement_files(data: dict[str, Any]) -> list[RequirementFile]:
    files = []
    for category in ("files", "images"):
        for item in data.get(category, []):
            file_id = item.get("fileId") or item.get("id")
            name = item.get("fileName") or item.get("name")
            if file_id is not None and isinstance(name, str):
                files.append(
                    RequirementFile(
                        fileId=str(file_id),
                        fileName=name,
                        role=item.get("role", ""),
                        size=item.get("size", 0),
                        image=category == "images",
                    )
                )
    return files


class AcceptancePackage(BaseModel):
    fileId: str
    fileName: str
    size: int
    sha256: str
    requirementNo: str
    downloadUrl: str | None = None


class AcceptanceMaterial(BaseModel):
    url: str | None = None
    packageUrl: str | None = None
    note: str = ""
    submittedBy: str = ""
    package: AcceptancePackage | None = None


class AcceptanceDecision(BaseModel):
    decision: str
    note: str = ""
    actor: str = ""
    at: str = ""


class RequirementDelivery(BaseModel):
    deliveryId: str
    run: int
    workBranch: str
    headCommit: str
    acceptance: AcceptanceMaterial | None = None
    decisions: dict[str, AcceptanceDecision] = Field(default_factory=dict)
    mergeCommit: str | None = None
    invalidated: bool = False
    rejected: bool = False


class RequirementSnapshot(BaseModel):
    platform_status: str
    status: str
    progress: int
    owner: str | None = None
    developer: str | None = None
    delivery: RequirementDelivery | None = None
    result: str | None = None
    handling_mode: Literal["agent", "manual"] = "agent"
    files: list[RequirementFile] = Field(default_factory=list)


def platform_snapshot(data: dict[str, Any], number: str) -> RequirementSnapshot | None:
    """Keep only the contract fields needed by the submitter's workspace."""
    statuses = {
        "Scoring": ("submitted", 0),
        "ScoreRejected": ("rejected", 0),
        "Published": ("submitted", 10),
        "Claimed": ("developing", 40),
        "Delivered": ("developing", 85),
        "ReadyForAcceptance": ("testing", 90),
        "AcceptancePassed": ("testing", 95),
        "Completed": ("done", 100),
        "Withdrawn": ("withdrawn", 0),
    }
    state = data.get("status")
    if not isinstance(state, str) or state not in statuses:
        return None
    status, progress = statuses[state]
    raw_claim = data.get("claim")
    claim: dict[str, Any] = raw_claim if isinstance(raw_claim, dict) else {}
    if state == "Claimed" and claim.get("taskStatus") in {"PendingVerify", "Verifying"}:
        status = "testing"
    delivery = (
        RequirementDelivery.model_validate(data["delivery"]) if data.get("delivery") else None
    )
    decision = (
        delivery.decisions.get(number)
        if delivery is not None and not delivery.invalidated
        else None
    )
    return RequirementSnapshot(
        platform_status=state,
        status=status,
        progress=progress,
        owner=data.get("responsibleName") if isinstance(data.get("responsibleName"), str) else None,
        developer=claim.get("claimedBy") if isinstance(claim.get("claimedBy"), str) else None,
        delivery=delivery,
        result=(decision.note or decision.decision) if decision else None,
        handling_mode="manual" if data.get("handlingMode") == "manual" else "agent",
        files=requirement_files(data),
    )
