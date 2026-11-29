"""SQLAlchemy models. Import every model module here so Alembic sees them."""

from app.db.base import Base
from app.models.activity import ActivityEvent
from app.models.chat import Conversation, Message
from app.models.document import Document, DocumentChunk, ProcessingJob
from app.models.evaluation import ComparisonRun, EvalDataset, EvalQuestion, EvalResult, EvalRun
from app.models.graph import AIUsageEvent, EntityMention, RelationshipEvidence
from app.models.organization import Invitation, Organization, OrganizationMember
from app.models.user import User
from app.models.workspace import Workspace, WorkspaceMember

__all__ = [
    "AIUsageEvent",
    "ActivityEvent",
    "Base",
    "Conversation",
    "Document",
    "DocumentChunk",
    "EntityMention",
    "EvalRun",
    "EvalResult",
    "EvalQuestion",
    "EvalDataset",
    "ComparisonRun",
    "Invitation",
    "Message",
    "Organization",
    "OrganizationMember",
    "ProcessingJob",
    "RelationshipEvidence",
    "User",
    "Workspace",
    "WorkspaceMember",
]
