"""Conversations and streaming answers (workspace-scoped; any role may ask).

Conversations belong to the user who created them; other members, including
admins, cannot read them.
"""

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import WorkspaceContext, get_ws_context, limit_ai
from app.core.config import settings
from app.db.session import get_db
from app.models import Conversation, Message
from app.rag.service import message_out, run_answer
from app.rag.types import RetrievalMode, RetrievalSettings

router = APIRouter(
    prefix="/organizations/{organization_id}/workspaces/{workspace_id}/conversations", tags=["chat"]
)


class ConversationCreate(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    mode: RetrievalMode = RetrievalMode.HYBRID


class ConversationUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class AskRequest(BaseModel):
    content: str = Field(min_length=1, max_length=4000)
    mode: RetrievalMode = RetrievalMode.HYBRID
    settings: RetrievalSettings | None = None


class RegenerateRequest(BaseModel):
    mode: RetrievalMode | None = None
    settings: RetrievalSettings | None = None


class FeedbackRequest(BaseModel):
    rating: Literal[-1, 0, 1]
    comment: str | None = Field(default=None, max_length=2000)


def _conv_out(c: Conversation) -> dict:
    return {
        "id": str(c.id),
        "title": c.title,
        "mode": c.mode,
        "created_at": c.created_at.isoformat(),
        "updated_at": c.updated_at.isoformat(),
    }


async def _own_conversation(db: AsyncSession, ctx: WorkspaceContext, conversation_id: uuid.UUID) -> Conversation:
    conv = await db.scalar(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.workspace_id == ctx.workspace.id,
            Conversation.user_id == ctx.user.id,
        )
    )
    if conv is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    return conv


async def _history(db: AsyncSession, conv_id: uuid.UUID, before=None) -> list[tuple[str, str]]:
    """Recent completed (question, answer) pairs, oldest first."""
    query = select(Message).where(Message.conversation_id == conv_id)
    if before is not None:
        query = query.where(Message.created_at < before)
    rows = (await db.scalars(query.order_by(Message.created_at.desc()).limit(settings.rag_history_turns * 2 + 2))).all()
    rows = list(reversed(rows))
    pairs = []
    for user, assistant in zip(rows, rows[1:], strict=False):
        if user.role == "user" and assistant.role == "assistant" and assistant.status == "complete":
            pairs.append((user.content, assistant.content))
    return pairs[-settings.rag_history_turns :]


def _stream(generator) -> StreamingResponse:
    return StreamingResponse(
        generator,
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("")
async def list_conversations(ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(
        select(Conversation)
        .where(Conversation.workspace_id == ctx.workspace.id, Conversation.user_id == ctx.user.id)
        .order_by(Conversation.updated_at.desc())
        .limit(200)
    )
    return [_conv_out(c) for c in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_conversation(
    payload: ConversationCreate, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)
):
    conv = Conversation(
        organization_id=ctx.workspace.organization_id,
        workspace_id=ctx.workspace.id,
        user_id=ctx.user.id,
        title=payload.title or "New conversation",
        mode=payload.mode.value,
    )
    db.add(conv)
    await db.commit()
    await db.refresh(conv)
    return _conv_out(conv)


@router.patch("/{conversation_id}")
async def rename_conversation(
    conversation_id: uuid.UUID,
    payload: ConversationUpdate,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
):
    conv = await _own_conversation(db, ctx, conversation_id)
    conv.title = payload.title.strip()
    await db.commit()
    await db.refresh(conv)
    return _conv_out(conv)


@router.delete("/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)
) -> Response:
    conv = await _own_conversation(db, ctx, conversation_id)
    await db.delete(conv)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{conversation_id}/messages")
async def list_messages(
    conversation_id: uuid.UUID, ctx: WorkspaceContext = Depends(get_ws_context), db: AsyncSession = Depends(get_db)
):
    conv = await _own_conversation(db, ctx, conversation_id)
    rows = await db.scalars(select(Message).where(Message.conversation_id == conv.id).order_by(Message.created_at))
    return [message_out(m) for m in rows]


@router.post("/{conversation_id}/messages", dependencies=[Depends(limit_ai)])
async def ask(
    conversation_id: uuid.UUID,
    payload: AskRequest,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    conv = await _own_conversation(db, ctx, conversation_id)
    history = await _history(db, conv.id)
    config = payload.settings or RetrievalSettings()
    question = payload.content.strip()
    db.add(
        Message(
            conversation_id=conv.id,
            organization_id=conv.organization_id,
            workspace_id=conv.workspace_id,
            role="user",
            content=question,
            mode=payload.mode.value,
        )
    )
    await db.flush()
    answer = Message(
        conversation_id=conv.id,
        organization_id=conv.organization_id,
        workspace_id=conv.workspace_id,
        role="assistant",
        content="",
        mode=payload.mode.value,
        status="streaming",
        settings=config.model_dump(),
    )
    db.add(answer)
    if conv.title == "New conversation":
        conv.title = question[:80] + ("…" if len(question) > 80 else "")
    conv.mode = payload.mode.value
    await db.commit()
    return _stream(
        run_answer(
            org_id=conv.organization_id,
            ws_id=conv.workspace_id,
            message_id=answer.id,
            question=question,
            mode=payload.mode,
            config=config,
            history=history,
        )
    )


async def _own_message(db: AsyncSession, ctx: WorkspaceContext, message_id: uuid.UUID) -> tuple[Message, Conversation]:
    row = (
        await db.execute(
            select(Message, Conversation)
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                Message.id == message_id,
                Conversation.workspace_id == ctx.workspace.id,
                Conversation.user_id == ctx.user.id,
            )
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Message not found")
    return row[0], row[1]


@router.post("/{conversation_id}/messages/{message_id}/regenerate", dependencies=[Depends(limit_ai)])
async def regenerate(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: RegenerateRequest,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    message, conv = await _own_message(db, ctx, message_id)
    if message.role != "assistant" or conv.id != conversation_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only assistant answers can be regenerated.")
    if message.status == "streaming":
        raise HTTPException(status.HTTP_409_CONFLICT, "This answer is still being generated.")
    question_msg = await db.scalar(
        select(Message)
        .where(Message.conversation_id == conv.id, Message.role == "user", Message.created_at < message.created_at)
        .order_by(Message.created_at.desc())
        .limit(1)
    )
    if question_msg is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No question found for this answer.")
    history = await _history(db, conv.id, before=question_msg.created_at)
    mode = payload.mode or RetrievalMode(message.mode or "hybrid")
    config = payload.settings or RetrievalSettings(**(message.settings or {}))
    message.status, message.content, message.error = "streaming", "", None
    message.feedback, message.feedback_comment = None, None
    message.mode, message.settings = mode.value, config.model_dump()
    await db.commit()
    return _stream(
        run_answer(
            org_id=conv.organization_id,
            ws_id=conv.workspace_id,
            message_id=message.id,
            question=question_msg.content,
            mode=mode,
            config=config,
            history=history,
        )
    )


@router.post("/{conversation_id}/messages/{message_id}/feedback")
async def feedback(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: FeedbackRequest,
    ctx: WorkspaceContext = Depends(get_ws_context),
    db: AsyncSession = Depends(get_db),
):
    message, conv = await _own_message(db, ctx, message_id)
    if message.role != "assistant" or conv.id != conversation_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Feedback applies to answers only.")
    message.feedback = payload.rating or None
    message.feedback_comment = payload.comment
    await db.commit()
    return {"feedback": message.feedback}
