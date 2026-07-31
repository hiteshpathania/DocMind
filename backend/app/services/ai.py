import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import ChatMessage, ChatSession, Document
from app.services.search import search_documents
from app.utils.helpers import document_to_item, format_file_size

settings = get_settings()


def _build_fallback_answer(query: str, matches: list[tuple[Document, float, str]]) -> str:
    if not matches:
        return (
            "I couldn't find a document matching that description. Try describing the content "
            '(e.g. "electricity bill from March") or the file type (e.g. "PDF about college admission").'
        )

    if len(matches) == 1:
        doc, _, snippet = matches[0]
        return (
            f"Found it! Here's what I know about **{doc.name}**:\n\n"
            f"{doc.summary or snippet}\n\n"
            f"📁 Location: {doc.folder}\n"
            f"📅 Modified: {(doc.updated_at or doc.created_at).strftime('%Y-%m-%d')}\n"
            f"📦 Size: {format_file_size(doc.file_size)}"
        )

    return f"I found {len(matches)} documents that might match. Here are the top results:"


def _build_citations(matches: list[tuple[Document, float, str]]) -> str:
    lines = []
    for i, (doc, score, snippet) in enumerate(matches[:3], 1):
        lines.append(f"[{i}] **{doc.name}** — {snippet[:150]}...")
    return "\n".join(lines)


def _openai_answer(query: str, context: str, citations: str) -> str | None:
    if not settings.openai_api_key:
        return None
    try:
        from openai import OpenAI

        client = OpenAI(api_key=settings.openai_api_key)
        response = client.chat.completions.create(
            model="gpt-4o-mini",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are DocMind, a personal document assistant. Answer the user's question "
                        "using ONLY the provided document context. Always cite sources using [1], [2] etc. "
                        "If the context doesn't contain the answer, say so clearly. "
                        "Use **bold** for document names. Be concise and helpful."
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"Question: {query}\n\n"
                        f"Document Context:\n{context}\n\n"
                        f"Sources:\n{citations}\n\n"
                        "Answer with source citations."
                    ),
                },
            ],
            max_tokens=600,
            temperature=0.3,
        )
        return response.choices[0].message.content
    except Exception:
        return None


def generate_chat_response(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    session_id: uuid.UUID | None = None,
) -> dict:
    matches = search_documents(db, user_id, query, limit=5)

    context_parts = []
    for i, (doc, score, snippet) in enumerate(matches[:3], 1):
        context_parts.append(
            f"[{i}] {doc.name} ({doc.file_type})\n"
            f"Summary: {doc.summary}\n"
            f"Content: {snippet}\n"
            f"Tags: {', '.join(doc.tags or [])}"
        )
    context = "\n\n".join(context_parts)
    citations = _build_citations(matches)

    content = _openai_answer(query, context, citations) or _build_fallback_answer(query, matches)

    if matches and settings.openai_api_key and len(matches) > 0:
        content += f"\n\n**Sources:**\n{citations}"

    doc_items = [document_to_item(doc) for doc, _, _ in matches[:3]] if matches else None

    if session_id:
        session = db.query(ChatSession).filter(
            ChatSession.id == session_id, ChatSession.user_id == user_id
        ).first()
    else:
        session = ChatSession(user_id=user_id, title=query[:50])
        db.add(session)
        db.flush()

    if session:
        user_msg = ChatMessage(session_id=session.id, role="user", content=query)
        db.add(user_msg)

        assistant_msg = ChatMessage(
            session_id=session.id,
            role="assistant",
            content=content,
            source_document_ids=[str(doc.id) for doc, _, _ in matches[:3]],
        )
        db.add(assistant_msg)
        db.commit()

    return {
        "id": str(uuid.uuid4()),
        "role": "assistant",
        "content": content,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "documents": doc_items,
        "session_id": str(session.id) if session else None,
    }
