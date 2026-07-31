import uuid

from sqlalchemy.orm import Session

from app.models import Document, DocumentChunk
from app.services.embedding import cosine_similarity, get_embedding, keyword_score
from app.utils.helpers import chunk_text, document_to_item


def index_document(db: Session, document: Document) -> None:
    text = document.content_text or document.summary or document.name
    document.embedding = get_embedding(text[:8000])

    db.query(DocumentChunk).filter(DocumentChunk.document_id == document.id).delete()

    chunks = chunk_text(text)
    if not chunks:
        chunks = [document.summary or document.name]

    for i, chunk_content in enumerate(chunks):
        chunk = DocumentChunk(
            document_id=document.id,
            chunk_index=i,
            content=chunk_content,
            embedding=get_embedding(chunk_content),
        )
        db.add(chunk)

    document.indexed = True
    db.commit()
    db.refresh(document)


def search_documents(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    limit: int = 10,
) -> list[tuple[Document, float, str]]:
    """Returns (document, score, matched_snippet) tuples ranked by relevance."""
    documents = (
        db.query(Document)
        .filter(Document.user_id == user_id)
        .all()
    )

    if not documents:
        return []

    query_embedding = get_embedding(query)
    results: list[tuple[Document, float, str]] = []

    for doc in documents:
        semantic_score = 0.0
        best_snippet = doc.summary or doc.name

        if doc.embedding:
            semantic_score = cosine_similarity(query_embedding, doc.embedding)

        chunks = db.query(DocumentChunk).filter(DocumentChunk.document_id == doc.id).all()
        for chunk in chunks:
            if chunk.embedding:
                cs = cosine_similarity(query_embedding, chunk.embedding)
                if cs > semantic_score:
                    semantic_score = cs
                    best_snippet = chunk.content[:300]

        kw_score = keyword_score(query, doc.content_text or "", doc.name, doc.tags or [])
        combined = semantic_score * 0.6 + min(kw_score / 10.0, 1.0) * 0.4

        if combined > 0.05 or kw_score > 0:
            results.append((doc, combined, best_snippet))

    results.sort(key=lambda x: x[1], reverse=True)
    return results[:limit]


def search_documents_as_items(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    limit: int = 10,
) -> list[dict]:
    results = search_documents(db, user_id, query, limit)
    return [document_to_item(doc) for doc, _, _ in results]
