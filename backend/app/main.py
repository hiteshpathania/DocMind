from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api import auth, chat, documents, sync
from app.config import get_settings
from app.database import Base, engine
from app.schemas import HealthResponse
from app.services.redis_client import redis_ping

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    settings.upload_path.mkdir(parents=True, exist_ok=True)
    yield


app = FastAPI(
    title="DocMind API",
    description="AI-powered document storage, search & Q/A backend for DocMind hackathon project",
    version="1.0.0",
    lifespan=lifespan,
)

allow_all = "*" in settings.cors_origin_list
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if allow_all else settings.cors_origin_list,
    allow_credentials=not allow_all,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(documents.router)
app.include_router(chat.router)
app.include_router(sync.router)


@app.get("/", tags=["Health"])
def root():
    return {
        "name": "DocMind API",
        "version": "1.0.0",
        "docs": "/docs",
        "health": "/health",
    }


@app.get("/health", response_model=HealthResponse, tags=["Health"])
def health_check():
    db_ok = False
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        pass

    return HealthResponse(
        status="ok" if db_ok else "degraded",
        version="1.0.0",
        database="connected" if db_ok else "disconnected",
        redis="connected" if redis_ping() else "disconnected",
    )
