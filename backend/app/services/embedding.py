import hashlib
import math
import re
from collections import Counter

import httpx

from app.config import get_settings

settings = get_settings()

EMBEDDING_DIM = 384

_QUERY_STOP_WORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "in", "on", "at", "to", "for", "of", "with", "by", "from", "up", "about",
    "into", "through", "after", "over", "between", "out", "against", "during",
    "without", "before", "under", "around", "among", "my", "your", "his", "her",
    "its", "our", "their", "i", "me", "you", "he", "she", "it", "we", "they",
    "this", "that", "these", "those", "which", "what", "who", "whom", "whose",
    "where", "when", "why", "how", "do", "does", "did", "have", "has", "had",
    "can", "could", "would", "should", "will", "shall", "may", "might", "must",
    "show", "find", "tell", "give", "get", "file", "files", "document", "documents",
    "folder", "folders", "directory", "name", "inside", "topic", "any", "please",
}


def _tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]{2,}", (text or "").lower())


def _content_tokens(text: str) -> list[str]:
    raw = _tokenize(text)
    filtered = [t for t in raw if t not in _QUERY_STOP_WORDS]
    return filtered or raw


def _hash_embedding(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Deterministic local embedding using unigrams + bigrams (no API key needed)."""
    tokens = _tokenize(text)
    if not tokens:
        return [0.0] * dim

    features: list[tuple[str, float]] = [(t, 1.0) for t in tokens]
    for i in range(len(tokens) - 1):
        features.append((f"{tokens[i]}_{tokens[i + 1]}", 1.3))

    vec = [0.0] * dim
    for feat, weight in features:
        h = int(hashlib.md5(feat.encode()).hexdigest(), 16)
        idx = h % dim
        sign = 1.0 if (h >> 8) % 2 == 0 else -1.0
        vec[idx] += sign * weight

    magnitude = math.sqrt(sum(v * v for v in vec))
    if magnitude > 0:
        vec = [v / magnitude for v in vec]
    return vec


def _openai_embedding(text: str) -> list[float] | None:
    if not settings.openai_api_key:
        return None
    try:
        from openai import OpenAI

        client = OpenAI(api_key=settings.openai_api_key)
        response = client.embeddings.create(
            model="text-embedding-3-small",
            input=text[:8000],
        )
        return response.data[0].embedding
    except Exception:
        return None


def _huggingface_embedding(text: str) -> list[float] | None:
    if not settings.huggingface_api_key:
        return None
    try:
        response = httpx.post(
            "https://api-inference.huggingface.co/pipeline/feature-extraction/sentence-transformers/all-MiniLM-L6-v2",
            headers={"Authorization": f"Bearer {settings.huggingface_api_key}"},
            json={"inputs": text[:8000]},
            timeout=30.0,
        )
        if response.status_code == 200:
            data = response.json()
            if isinstance(data, list) and data:
                if isinstance(data[0], list):
                    return data[0]
                return data
    except Exception:
        pass
    return None


def get_embedding(text: str) -> list[float]:
    if not text.strip():
        return [0.0] * EMBEDDING_DIM

    embedding = _openai_embedding(text) or _huggingface_embedding(text)
    if embedding:
        return embedding
    return _hash_embedding(text)


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    mag_a = math.sqrt(sum(x * x for x in a))
    mag_b = math.sqrt(sum(x * x for x in b))
    if mag_a == 0 or mag_b == 0:
        return 0.0
    return dot / (mag_a * mag_b)


def keyword_score(
    query: str,
    text: str,
    name: str,
    tags: list[str],
    chunk_keywords: list[str] | None = None,
) -> float:
    q_clean = re.sub(r"\s+", " ", (query or "").lower()).strip()
    if not q_clean:
        return 0.0

    score = 0.0
    name_lower = (name or "").lower()
    text_lower = (text or "").lower()
    combined = f"{name_lower} {text_lower} {' '.join(tags or [])} {' '.join(chunk_keywords or [])}"

    if q_clean in name_lower:
        score += 4.0
    if len(q_clean) >= 3 and q_clean in text_lower:
        score += 3.5

    q_tokens = _content_tokens(q_clean)
    if not q_tokens:
        return score

    doc_tokens = Counter(_tokenize(combined))
    text_tokens = Counter(_tokenize(text_lower))
    kw_set = {k.lower() for k in (chunk_keywords or [])} | {t.lower() for t in (tags or [])}

    matched = 0
    for token in q_tokens:
        if token in text_tokens:
            matched += 1
            score += min(text_tokens[token], 5) * 0.9
        elif token in doc_tokens:
            matched += 1
            score += 0.7

        # Exact or substring hit in stored RAG keywords
        if any(token == kw or (len(token) >= 3 and token in kw) for kw in kw_set):
            score += 1.6

    # Multi-word query coverage bonus
    coverage = matched / len(q_tokens)
    score += coverage * 3.0

    return score
