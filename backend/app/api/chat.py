from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.database import get_db
from app.models import User
from app.schemas import ChatMessageResponse, ChatRequest
from app.services.ai import generate_chat_response

router = APIRouter(prefix="/api/chat", tags=["Chat & Q&A"])


@router.post("", response_model=ChatMessageResponse)
def chat(
    payload: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    response = generate_chat_response(
        db=db,
        user_id=current_user.id,
        query=payload.query,
        session_id=payload.session_id,
        folder=payload.folder,
    )
    return ChatMessageResponse(
        id=response["id"],
        role=response["role"],
        content=response["content"],
        timestamp=response["timestamp"],
        documents=response.get("documents"),
    )
