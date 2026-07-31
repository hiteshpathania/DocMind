from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = "postgresql://docmind:docmind_secret@localhost:5432/docmind"
    redis_url: str = "redis://localhost:6379/0"

    secret_key: str = "change-this-to-a-random-secret-key-in-production"
    access_token_expire_minutes: int = 1440
    algorithm: str = "HS256"

    openai_api_key: str = ""
    huggingface_api_key: str = ""

    api_host: str = "0.0.0.0"
    api_port: int = 8000
    upload_dir: str = "./uploads"
    max_upload_size_mb: int = 50

    cors_origins: str = "http://localhost:8081,http://localhost:19006"
    hackathon_mode: bool = True

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def upload_path(self) -> Path:
        path = Path(self.upload_dir)
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_size_mb * 1024 * 1024


@lru_cache
def get_settings() -> Settings:
    return Settings()
