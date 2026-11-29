"""Workspace usage and performance analytics (viewer access)."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.queries import workspace_analytics
from app.api.deps import WorkspaceContext, get_ws_context
from app.db.session import get_db

router = APIRouter(prefix="/organizations/{organization_id}/workspaces/{workspace_id}/analytics", tags=["analytics"])


@router.get("")
async def analytics(
    days: int = Query(default=30, ge=1, le=365),
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
):
    return await workspace_analytics(db, ctx.workspace.id, days)
