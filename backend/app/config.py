import os
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def _read_root_groq_key() -> str:
    env_val = os.getenv("GROQ_API_KEY") or os.getenv("EXPO_PUBLIC_GROQ_API_KEY") or ""
    if env_val.strip():
        return env_val.strip()
    root_env = Path(__file__).resolve().parents[2] / ".env"
    if root_env.exists():
        for line in root_env.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() in ("GROQ_API_KEY", "EXPO_PUBLIC_GROQ_API_KEY") and v.strip():
                return v.strip().strip('"').strip("'")
    return ""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "sqlite:///./docmind.db"
    redis_url: str = "redis://localhost:6379/0"

    secret_key: str = "change-this-to-a-random-secret-key-in-production"
    access_token_expire_minutes: int = 1440
    algorithm: str = "HS256"

    openai_api_key: str = ""
    groq_api_key: str = ""
    groq_model: str = "llama-3.1-8b-instant"
    groq_vision_model: str = "meta-llama/llama-4-scout-17b-16e-instruct"
    huggingface_api_key: str = ""

    api_host: str = "0.0.0.0"
    api_port: int = 8000
    upload_dir: str = "./uploads"
    max_upload_size_mb: int = 50

    cors_origins: str = "http://localhost:8081,http://localhost:19006"
    hackathon_mode: bool = False

    # Comma-separated absolute directories the server is permitted to scan recursively.
    # Leave empty to restrict scanning only to upload_dir.
    allowed_scan_roots: str = ""
    max_scan_depth: int = 8
    max_scan_files: int = 1000

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def upload_path(self) -> Path:
        path = Path(self.upload_dir)
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def allowed_scan_root_paths(self) -> list[Path]:
        roots = [self.upload_path.resolve()]
        for raw in self.allowed_scan_roots.split(","):
            entry = raw.strip()
            if entry:
                roots.append(Path(entry).expanduser().resolve())
        return roots

    @property
    def effective_groq_api_key(self) -> str:
        return self.groq_api_key.strip() or _read_root_groq_key()

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_size_mb * 1024 * 1024


@lru_cache
def get_settings() -> Settings:
    return Settings()
