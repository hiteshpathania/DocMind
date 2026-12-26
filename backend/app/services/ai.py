import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import ChatMessage, ChatSession, Document
from app.services.search import search_documents
from app.utils.helpers import document_to_item, format_file_size

settings = get_settings()


def _format_location(doc: Document) -> str:
    rel_path = getattr(doc, "relative_path", "") or ""
    return f"{doc.folder}/{rel_path}" if rel_path else doc.folder


def _build_fallback_answer(query: str, matches: list[tuple[Document, float, str]]) -> str:
    if not matches:
        return (
            "I couldn't find matching data inside your indexed folders. Try another keyword, "
            "folder name, or register & scan a permissioned folder via `/api/sync/folders`."
        )

    if len(matches) == 1:
        doc, _, snippet = matches[0]
        return (
            f"Found it! Here's what I know about **{doc.name}**:\n\n"
            f"{snippet or doc.summary}\n\n"
            f"Location: {_format_location(doc)}\n"
            f"Modified: {(doc.updated_at or doc.created_at).strftime('%Y-%m-%d')}\n"
            f"Size: {format_file_size(doc.file_size)}"
        )

    lines = [
        f"[{i}] **{doc.name}** ({_format_location(doc)}) — {snippet[:180]}"
        for i, (doc, _, snippet) in enumerate(matches[:3], 1)
    ]
    return f"I found {len(matches)} matching document(s):\n\n" + "\n\n".join(lines)


def _build_citations(matches: list[tuple[Document, float, str]]) -> str:
    lines = []
    for i, (doc, _, snippet) in enumerate(matches[:3], 1):
        lines.append(f"[{i}] **{doc.name}** ({_format_location(doc)}) — {snippet[:150]}...")
    return "\n".join(lines)


def _openai_answer(
    query: str,
    context: str,
    citations: str,
    history: list[dict[str, str]],
) -> str | None:
    if not settings.openai_api_key:
        return None
    try:
        from openai import OpenAI

        client = OpenAI(api_key=settings.openai_api_key)
        messages: list[dict[str, str]] = [
            {
                "role": "system",
                "content": (
                    "You are DocMind, a personal document assistant over permissioned folders. "
                    "Answer the user's question using ONLY the provided document context. "
                    "Always mention exact document names and folder/subfolder paths and cite sources using [1], [2]. "
                    "If a file is marked metadata_only, say so clearly instead of guessing."
                ),
            },
            *history,
            {
                "role": "user",
                "content": (
                    f"Question: {query}\n\n"
                    f"Document Context:\n{context}\n\n"
                    f"Sources:\n{citations}\n\n"
                    "Answer concisely with source citations."
                ),
            },
        ]
        response = client.chat.completions.create(
            model="gpt-4o-mini",
            messages=messages,
            max_tokens=600,
            temperature=0.2,
        )
        return response.choices[0].message.content
    except Exception:
        return None


def generate_chat_response(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    session_id: uuid.UUID | None = None,
    folder: str | None = None,
) -> dict:
    history: list[dict[str, str]] = []
    if session_id:
        session = (
            db.query(ChatSession)
            .filter(ChatSession.id == session_id, ChatSession.user_id == user_id)
            .first()
        )
        if session:
            prior = (
                db.query(ChatMessage)
                .filter(ChatMessage.session_id == session.id)
                .order_by(ChatMessage.created_at.desc())
                .limit(6)
                .all()
            )
            for m in reversed(prior):
                history.append({"role": m.role, "content": m.content})
    else:
        session = ChatSession(user_id=user_id, title=query[:50])
        db.add(session)
        db.flush()

    matches = search_documents(db, user_id, query, limit=5, folder=folder)

    context_parts = []
    for i, (doc, _, snippet) in enumerate(matches[:3], 1):
        ext_status = getattr(doc, "extraction_status", "extracted") or "extracted"
        context_parts.append(
            f"[{i}] {doc.name} ({doc.file_type})\n"
            f"Location: {_format_location(doc)}\n"
            f"Extraction Status: {ext_status}\n"
            f"Summary: {doc.summary}\n"
            f"Content: {snippet}\n"
            f"Tags: {', '.join(doc.tags or [])}"
        )
    context = "\n\n".join(context_parts)
    citations = _build_citations(matches)

    ai_reply = _openai_answer(query, context, citations, history) if matches else None
    content = ai_reply or _build_fallback_answer(query, matches)

    # Append Sources only if the AI response didn't already include a Sources section
    if ai_reply and matches and "**Sources:**" not in ai_reply:
        content += f"\n\n**Sources:**\n{citations}"

    doc_items = [document_to_item(doc) for doc, _, _ in matches[:3]] if matches else None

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
