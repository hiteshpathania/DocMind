import hashlib
import math
import re
from collections import Counter

import httpx

from app.config import get_settings

settings = get_settings()

EMBEDDING_DIM = 384


def _tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]{2,}", text.lower())


def _hash_embedding(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Deterministic local embedding fallback (no API key needed)."""
    tokens = _tokenize(text)
    if not tokens:
        return [0.0] * dim

    vec = [0.0] * dim
    for token in tokens:
        h = int(hashlib.md5(token.encode()).hexdigest(), 16)
        idx = h % dim
        sign = 1.0 if (h >> 8) % 2 == 0 else -1.0
        vec[idx] += sign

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
    if not a or not b:
        return 0.0
    min_len = min(len(a), len(b))
    dot = sum(a[i] * b[i] for i in range(min_len))
    mag_a = math.sqrt(sum(x * x for x in a[:min_len]))
    mag_b = math.sqrt(sum(x * x for x in b[:min_len]))
    if mag_a == 0 or mag_b == 0:
        return 0.0
    return dot / (mag_a * mag_b)


def keyword_score(query: str, text: str, name: str, tags: list[str]) -> float:
    q = query.lower()
    score = 0.0
    combined = f"{name} {text} {' '.join(tags)}".lower()

    if q in name.lower():
        score += 3.0
    if q in combined:
        score += 1.5

    q_tokens = set(_tokenize(q))
    doc_tokens = Counter(_tokenize(combined))
    overlap = sum(doc_tokens[t] for t in q_tokens if t in doc_tokens)
    score += overlap * 0.5

    for tag in tags:
        if tag.lower() in q or q in tag.lower():
            score += 2.0

    return score
