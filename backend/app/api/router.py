from fastapi import APIRouter

from app.api.routes import (
    analytics,
    auth,
    chat,
    documents,
    evaluation,
    graph,
    health,
    insights,
    invitations,
    lab,
    organizations,
    workspaces,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(organizations.router)
api_router.include_router(workspaces.router)
api_router.include_router(documents.router)
api_router.include_router(graph.router)
api_router.include_router(chat.router)
api_router.include_router(lab.router)
api_router.include_router(evaluation.router)
api_router.include_router(insights.router)
api_router.include_router(analytics.router)
api_router.include_router(invitations.router)
