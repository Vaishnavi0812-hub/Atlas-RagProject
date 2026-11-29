"""Domain intelligence views (workspace-scoped, viewer access)."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import WorkspaceContext, get_ws_context
from app.db.session import get_db
from app.insights import queries

router = APIRouter(prefix="/organizations/{organization_id}/workspaces/{workspace_id}/insights", tags=["insights"])


@router.get("/vendors")
async def vendors(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    return await queries.vendor_dependencies(db, ctx.workspace.id)


@router.get("/contracts")
async def contracts(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    return {"expiring_soon_days": queries.EXPIRING_SOON_DAYS, "contracts": await queries.contracts(db, ctx.workspace.id)}


@router.get("/compliance")
async def compliance(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    return await queries.compliance(db, ctx.workspace.id)


@router.get("/financials")
async def financials(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    return await queries.financials(db, ctx.workspace.id)
