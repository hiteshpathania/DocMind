import json
from pathlib import Path

import redis

from app.config import get_settings

settings = get_settings()

_redis_client: redis.Redis | None = None


def get_redis() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        _redis_client = redis.from_url(settings.redis_url, decode_responses=True)
    return _redis_client


def redis_ping() -> bool:
    try:
        return get_redis().ping()
    except Exception:
        return False


def cache_get(key: str) -> dict | list | None:
    try:
        data = get_redis().get(key)
        return json.loads(data) if data else None
    except Exception:
        return None


def cache_set(key: str, value: dict | list, ttl_seconds: int = 300) -> None:
    try:
        get_redis().setex(key, ttl_seconds, json.dumps(value))
    except Exception:
        pass


def cache_delete_pattern(pattern: str) -> None:
    try:
        r = get_redis()
        for key in r.scan_iter(match=pattern):
            r.delete(key)
    except Exception:
        pass
