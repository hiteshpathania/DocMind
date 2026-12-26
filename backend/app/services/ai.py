import re
import uuid
from datetime import datetime, timezone

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import ChatMessage, ChatSession, Document
from app.services.search import search_documents_rag
from app.utils.helpers import derive_directory_path, document_to_item, format_file_size

settings = get_settings()


def _format_directory(doc: Document) -> str:
    return getattr(doc, "directory_path", "") or derive_directory_path(
        doc.folder,
        getattr(doc, "relative_path", "") or "",
        getattr(doc, "source", "upload") or "upload",
    )


def _format_location(doc: Document) -> str:
    directory = _format_directory(doc)
    return f"{directory}/{doc.name}" if directory else doc.name


def _is_listing_query(query: str) -> bool:
    q = re.sub(r"[^a-z0-9\s]", " ", (query or "").lower()).strip()
    asking_list = any(w in q for w in ("which", "what", "list", "show all", "all files", "all documents", "how many"))
    mentions_files = any(w in q for w in ("document", "documents", "file", "files", "indexed", "uploaded", "folder", "database"))
    return asking_list and mentions_files


def _build_fallback_answer(
    query: str,
    matches: list[tuple[Document, float, str, list[str]]],
) -> str:
    if not matches:
        return (
            "I couldn't find matching data inside your indexed database. Try another topic or keyword, "
            "or upload / scan more files."
        )

    if len(matches) == 1:
        doc, _, snippet, keywords = matches[0]
        directory = _format_directory(doc)
        kw_line = f"\nKeywords: {', '.join(keywords[:8])}" if keywords else ""
        return (
            f"Found in **{doc.name}**\n"
            f"Directory: `{directory}`\n"
            f"File Name: `{doc.name}`{kw_line}\n\n"
            f"Matched content:\n{snippet or doc.summary}\n\n"
            f"Modified: {(doc.updated_at or doc.created_at).strftime('%Y-%m-%d')} • "
            f"Size: {format_file_size(doc.file_size)}"
        )

    lines = []
    for i, (doc, _, snippet, keywords) in enumerate(matches[:3], 1):
        directory = _format_directory(doc)
        kw_str = f" | Keywords: {', '.join(keywords[:5])}" if keywords else ""
        lines.append(
            f"[{i}] **{doc.name}**\n"
            f"Directory: `{directory}` | File: `{doc.name}`{kw_str}\n"
            f"{(snippet or doc.summary)[:260]}"
        )
    return f"I found {len(matches)} matching document(s):\n\n" + "\n\n".join(lines)


def _build_citations(matches: list[tuple[Document, float, str, list[str]]]) -> str:
    lines = []
    for i, (doc, _, snippet, keywords) in enumerate(matches[:3], 1):
        directory = _format_directory(doc)
        kw_part = f" [Keywords: {', '.join(keywords[:5])}]" if keywords else ""
        lines.append(
            f"[{i}] Directory: `{directory}` • File: **{doc.name}**{kw_part} — {(snippet or doc.summary)[:140]}..."
        )
    return "\n".join(lines)


def _llm_answer(
    query: str,
    context: str,
    citations: str,
    history: list[dict[str, str]],
) -> str | None:
    system_prompt = (
        "You are DocMind, a RAG document assistant backed by a database of extracted file contents and keywords. "
        "Answer the user's question accurately using ONLY the provided document chunks and metadata. "
        "For EVERY file you reference, you MUST explicitly state its **Directory** and **File Name** "
        "(for example: Directory: `Folder/Subfolder`, File Name: `file.pdf`). "
        "Cite sources with [1], [2]. If a file is marked metadata_only, say so clearly instead of guessing."
    )
    user_prompt = (
        f"Question: {query}\n\n"
        f"Retrieved RAG Context:\n{context}\n\n"
        f"Sources:\n{citations}\n\n"
        "Answer clearly, including the exact Directory and File Name where the information was found."
    )
    messages: list[dict[str, str]] = [
        {"role": "system", "content": system_prompt},
        *history,
        {"role": "user", "content": user_prompt},
    ]

    groq_key = settings.effective_groq_api_key
    if groq_key:
        try:
            resp = httpx.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {groq_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": settings.groq_model,
                    "messages": messages,
                    "temperature": 0,
                    "max_tokens": 800,
                },
                timeout=30.0,
            )
            if resp.status_code == 200:
                reply = (resp.json().get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
                if reply:
                    return reply
        except Exception:
            pass

    if settings.openai_api_key:
        try:
            from openai import OpenAI

            client = OpenAI(api_key=settings.openai_api_key)
            response = client.chat.completions.create(
                model="gpt-4o-mini",
                messages=messages,
                max_tokens=700,
                temperature=0.1,
            )
            return response.choices[0].message.content
        except Exception:
            pass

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

    matches = search_documents_rag(db, user_id, query, limit=5, folder=folder)

    if not matches and _is_listing_query(query):
        q_docs = db.query(Document).filter(Document.user_id == user_id)
        if folder:
            q_docs = q_docs.filter(Document.folder == folder)
        all_docs = q_docs.order_by(Document.updated_at.desc()).limit(10).all()
        matches = [
            (d, 0.5, d.summary or d.name, list(d.tags or [])[:8])
            for d in all_docs
        ]

    context_parts = []
    for i, (doc, _, snippet, keywords) in enumerate(matches[:4], 1):
        ext_status = getattr(doc, "extraction_status", "extracted") or "extracted"
        directory = _format_directory(doc)
        context_parts.append(
            f"[{i}] File Name: {doc.name} ({doc.file_type})\n"
            f"Directory: {directory}\n"
            f"Full Location: {_format_location(doc)}\n"
            f"Extraction Status: {ext_status}\n"
            f"Keywords: {', '.join(keywords or doc.tags or [])}\n"
            f"Summary: {doc.summary}\n"
            f"Matched Chunk Content:\n{snippet}"
        )
    context = "\n\n---\n\n".join(context_parts)
    citations = _build_citations(matches)

    ai_reply = _llm_answer(query, context, citations, history) if matches else None
    content = ai_reply or _build_fallback_answer(query, matches)

    if ai_reply and matches and "**Sources:**" not in ai_reply:
        content += f"\n\n**Sources:**\n{citations}"

    doc_items = (
        [
            document_to_item(doc, matched_snippet=snippet, matched_keywords=keywords)
            for doc, _, snippet, keywords in matches[:3]
        ]
        if matches
        else None
    )

    if session:
        user_msg = ChatMessage(session_id=session.id, role="user", content=query)
        db.add(user_msg)

        assistant_msg = ChatMessage(
            session_id=session.id,
            role="assistant",
            content=content,
            source_document_ids=[str(doc.id) for doc, _, _, _ in matches[:3]],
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
