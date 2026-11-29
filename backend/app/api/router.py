from fastapi import APIRouter

from app.api.routes import auth, chat, documents, graph, health, invitations, organizations, workspaces

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(organizations.router)
api_router.include_router(workspaces.router)
api_router.include_router(documents.router)
api_router.include_router(graph.router)
api_router.include_router(chat.router)
api_router.include_router(invitations.router)
