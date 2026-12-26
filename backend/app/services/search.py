import uuid

from sqlalchemy.orm import Session

from app.models import Document, DocumentChunk, SyncFolder
from app.services.embedding import cosine_similarity, get_embedding, keyword_score
from app.utils.helpers import (
    chunk_text,
    derive_directory_path,
    document_to_item,
    extract_chunk_keywords,
    extract_tags_from_text,
)


def index_document(db: Session, document: Document) -> None:
    rel_path = getattr(document, "relative_path", "") or ""
    sync_folder_path = ""
    if getattr(document, "sync_folder_id", None):
        sf = db.query(SyncFolder).filter(SyncFolder.id == document.sync_folder_id).first()
        if sf:
            sync_folder_path = sf.path

    directory = getattr(document, "directory_path", "") or derive_directory_path(
        document.folder,
        rel_path,
        getattr(document, "source", "upload") or "upload",
        sync_folder_path,
    )
    document.directory_path = directory

    body = document.content_text or document.summary or document.name
    merged_tags = extract_tags_from_text(body, document.name, directory, max_tags=20)
    if merged_tags:
        document.tags = merged_tags

    tags_text = " ".join(document.tags or [])
    metadata_header = (
        f"{document.name} | Directory: {directory} | Path: {rel_path} | Keywords: {tags_text}"
    )
    full_for_embedding = f"{metadata_header}\n{body}"
    document.embedding = get_embedding(full_for_embedding[:8000])

    db.query(DocumentChunk).filter(DocumentChunk.document_id == document.id).delete()

    chunks = chunk_text(body, chunk_size=800, overlap=120)
    if not chunks:
        chunks = [document.summary or document.name]

    for i, chunk_content in enumerate(chunks):
        chunk_kw = extract_chunk_keywords(chunk_content, document.name, directory, max_keywords=15)
        chunk_for_embed = f"{document.name} | {directory} | {' '.join(chunk_kw)}\n{chunk_content}"
        chunk = DocumentChunk(
            document_id=document.id,
            chunk_index=i,
            content=chunk_content,
            keywords=chunk_kw,
            embedding=get_embedding(chunk_for_embed),
        )
        db.add(chunk)

    document.indexed = True
    db.commit()
    db.refresh(document)


def search_documents_rag(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    limit: int = 10,
    folder: str | None = None,
) -> list[tuple[Document, float, str, list[str]]]:
    """
    Hybrid RAG retrieval over Document and DocumentChunk rows.
    Returns (document, score, best_chunk_snippet, matched_keywords) tuples ranked by relevance.
    """
    doc_query = db.query(Document).filter(Document.user_id == user_id)
    if folder:
        doc_query = doc_query.filter(Document.folder == folder)
    documents = doc_query.all()

    if not documents:
        return []

    doc_ids = [doc.id for doc in documents]
    all_chunks = (
        db.query(DocumentChunk)
        .filter(DocumentChunk.document_id.in_(doc_ids))
        .order_by(DocumentChunk.chunk_index.asc())
        .all()
    )
    chunks_by_doc: dict[uuid.UUID, list[DocumentChunk]] = {}
    for ch in all_chunks:
        chunks_by_doc.setdefault(ch.document_id, []).append(ch)

    query_embedding = get_embedding(query)
    results: list[tuple[Document, float, str, list[str]]] = []

    for doc in documents:
        directory = getattr(doc, "directory_path", "") or doc.folder
        rel_path = getattr(doc, "relative_path", "") or ""
        searchable_name = f"{doc.name} {doc.folder} {directory} {rel_path}"

        doc_semantic = cosine_similarity(query_embedding, doc.embedding) if doc.embedding else 0.0
        best_chunk_score = 0.0
        best_snippet = doc.summary or doc.name
        best_keywords: list[str] = list(doc.tags or [])[:8]

        doc_chunks = chunks_by_doc.get(doc.id, [])
        for chunk in doc_chunks:
            chunk_kw = getattr(chunk, "keywords", None) or []
            ch_sem = cosine_similarity(query_embedding, chunk.embedding) if chunk.embedding else 0.0
            ch_kw_score = keyword_score(
                query,
                chunk.content or "",
                searchable_name,
                doc.tags or [],
                chunk_keywords=chunk_kw,
            )
            ch_combined = ch_sem * 0.45 + min(ch_kw_score / 8.0, 1.0) * 0.55
            if ch_combined > best_chunk_score:
                best_chunk_score = ch_combined
                best_snippet = (chunk.content or "")[:600]
                best_keywords = chunk_kw or list(doc.tags or [])[:8]

        doc_kw_score = keyword_score(
            query,
            doc.content_text or doc.summary or "",
            searchable_name,
            doc.tags or [],
        )
        doc_combined = doc_semantic * 0.4 + min(doc_kw_score / 8.0, 1.0) * 0.6
        combined = max(best_chunk_score, doc_combined)

        if combined > 0.08 or doc_kw_score >= 0.7:
            results.append((doc, combined, best_snippet, best_keywords))

    results.sort(key=lambda x: x[1], reverse=True)
    return results[:limit]


def search_documents(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    limit: int = 10,
    folder: str | None = None,
) -> list[tuple[Document, float, str]]:
    """Returns (document, score, matched_snippet) tuples ranked by relevance."""
    rag_hits = search_documents_rag(db, user_id, query, limit=limit, folder=folder)
    return [(doc, score, snippet) for doc, score, snippet, _ in rag_hits]


def search_documents_as_items(
    db: Session,
    user_id: uuid.UUID,
    query: str,
    limit: int = 10,
    folder: str | None = None,
) -> list[dict]:
    results = search_documents_rag(db, user_id, query, limit, folder=folder)
    return [
        document_to_item(doc, matched_snippet=snippet, matched_keywords=keywords)
        for doc, _, snippet, keywords in results
    ]
