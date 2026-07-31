# DocMind Backend API

FastAPI backend for the DocMind hackathon project — AI-powered document storage, semantic search, and Q&A with source citations.

## Tech Stack

| Component | Technology |
|-----------|------------|
| API Framework | FastAPI |
| Database | PostgreSQL |
| Cache | Redis |
| Auth | JWT (Bearer token) |
| AI / Embeddings | OpenAI (optional) / Hugging Face (optional) / local fallback |
| Container | Docker + Docker Compose |

## Quick Start (Docker — Recommended)

```bash
cd backend
cp .env.example .env
# Edit .env and add OPENAI_API_KEY if you have one

docker compose up --build
```

API runs at **http://localhost:8000**  
Interactive docs at **http://localhost:8000/docs**

## Quick Start (Local without Docker)

**Prerequisites:** Python 3.11+, PostgreSQL, Redis running locally.

```bash
cd backend
python -m venv venv

# Windows
venv\Scripts\activate

pip install -r requirements.txt
cp .env.example .env
# Edit .env with your local DATABASE_URL and REDIS_URL

uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

---

## API Endpoints

All protected endpoints require header:
```
Authorization: Bearer <access_token>
```

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/register` | Create new user account |
| `POST` | `/api/auth/login` | Login, returns JWT token |
| `GET` | `/api/auth/me` | Get current user profile |

**Register request:**
```json
{
  "email": "user@example.com",
  "password": "password123",
  "full_name": "Your Name"
}
```

**Login request:**
```json
{
  "email": "user@example.com",
  "password": "password123"
}
```

**Login response:**
```json
{
  "access_token": "eyJhbG...",
  "token_type": "bearer"
}
```

---

### Documents

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/documents/upload` | Upload PDF/image/docx/txt (multipart form) |
| `GET` | `/api/documents` | List all user documents |
| `GET` | `/api/documents/search?q=...` | Semantic search across documents |
| `GET` | `/api/documents/{id}` | Get single document metadata |
| `DELETE` | `/api/documents/{id}` | Delete document |

**Upload (multipart/form-data):**
- `file` — the document file
- `folder` — optional folder name (default: "Uploads")

**Document response shape (matches frontend `DocumentItem`):**
```json
{
  "id": "uuid-string",
  "name": "College_Admission_Letter.pdf",
  "type": "pdf",
  "folder": "Documents",
  "size": "512 KB",
  "modifiedAt": "2024-08-20",
  "summary": "Admission confirmation to B.Tech...",
  "tags": ["college", "admission", "education"],
  "synced": true
}
```

---

### Chat & Q&A

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/chat` | Ask a question, get AI answer with source docs |

**Request:**
```json
{
  "query": "Find my college admission letter",
  "session_id": null
}
```

**Response (matches frontend `ChatMessage`):**
```json
{
  "id": "msg-uuid",
  "role": "assistant",
  "content": "Found it! Here's what I know about **College_Admission_Letter.pdf**: ...",
  "timestamp": "2025-07-16T12:00:00.000Z",
  "documents": [
    { "id": "...", "name": "College_Admission_Letter.pdf", "type": "pdf", ... }
  ]
}
```

---

### Sync Status

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/sync/status` | Server health + indexed doc count + folders |
| `POST` | `/api/sync/trigger` | Trigger manual sync |

**Response (matches frontend `ServerStatus` + `SyncFolder[]`):**
```json
{
  "connected": true,
  "url": "http://192.168.1.42:8000",
  "indexedDocuments": 12,
  "lastIndexed": "2 min ago",
  "folders": [
    {
      "id": "uuid",
      "name": "Downloads",
      "path": "/storage/emulated/0/Download",
      "fileCount": 47,
      "lastSynced": "2 min ago",
      "status": "synced"
    }
  ]
}
```

---

### Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | API + DB + Redis status |
| `GET` | `/` | API info |

---

## Frontend Integration Guide

Replace mock data in the frontend with these API calls:

### 1. Create API service (`services/api.ts`)

```typescript
const API_URL = process.env.EXPO_PUBLIC_API_URL || "http://192.168.1.42:8000";

let authToken: string | null = null;

export function setAuthToken(token: string) {
  authToken = token;
}

async function apiFetch(path: string, options: RequestInit = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  if (authToken) headers["Authorization"] = `Bearer ${authToken}`;

  const res = await fetch(`${API_URL}${path}`, { ...options, headers });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// Auth
export const register = (email: string, password: string, fullName?: string) =>
  apiFetch("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password, full_name: fullName }) });

export const login = async (email: string, password: string) => {
  const data = await apiFetch("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  setAuthToken(data.access_token);
  return data;
};

// Documents
export const getDocuments = () => apiFetch("/api/documents");
export const searchDocuments = (q: string) => apiFetch(`/api/documents/search?q=${encodeURIComponent(q)}`);

// Chat
export const sendChatMessage = (query: string) =>
  apiFetch("/api/chat", { method: "POST", body: JSON.stringify({ query }) });

// Sync
export const getSyncStatus = () => apiFetch("/api/sync/status");
```

### 2. Replace `generateMockResponse()` in `constants/mockData.ts`

```typescript
import { sendChatMessage } from "@/services/api";

export async function generateApiResponse(userQuery: string): Promise<ChatMessage> {
  return sendChatMessage(userQuery);
}
```

### 3. Update login screen

```typescript
import { login } from "@/services/api";

const handleLogin = async () => {
  await login(email, password);
  router.replace("/(tabs)");
};
```

### 4. Set API URL in `.env`

```
EXPO_PUBLIC_API_URL=http://YOUR_PC_IP:8000
```

> Use your PC's local IP (not `localhost`) when testing on a physical phone via Expo Go.

---

## AI Configuration

| Priority | Provider | Env Variable | What it enables |
|----------|----------|--------------|-----------------|
| 1 | OpenAI | `OPENAI_API_KEY` | GPT-4o-mini answers + text-embedding-3-small |
| 2 | Hugging Face | `HUGGINGFACE_API_KEY` | sentence-transformers embeddings |
| 3 | Local fallback | *(none needed)* | Hash-based embeddings + keyword search |

The backend works **without any API keys** using local semantic search. Add `OPENAI_API_KEY` for smarter AI answers with source citations.

---

## Project Structure

```
backend/
├── app/
│   ├── main.py              # FastAPI app entry point
│   ├── config.py            # Settings from .env
│   ├── database.py          # SQLAlchemy setup
│   ├── api/
│   │   ├── auth.py          # Register / Login / Me
│   │   ├── documents.py     # Upload / List / Search / Delete
│   │   ├── chat.py          # AI Q&A endpoint
│   │   └── sync.py          # Sync status endpoint
│   ├── models/              # PostgreSQL models
│   ├── schemas/             # Pydantic request/response schemas
│   ├── services/
│   │   ├── auth.py          # JWT + password hashing
│   │   ├── document_processor.py  # PDF/DOCX/TXT extraction
│   │   ├── embedding.py     # Vector embeddings
│   │   ├── search.py        # Semantic + keyword search
│   │   ├── ai.py            # Chat response generation
│   │   └── redis_client.py  # Redis caching
│   └── utils/helpers.py     # Formatting utilities
├── uploads/                 # Uploaded files storage
├── docker-compose.yml
├── Dockerfile
├── requirements.txt
└── .env.example
```

---

## Testing with curl

```bash
# Register
curl -X POST http://localhost:8000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@docmind.com","password":"test123","full_name":"Test User"}'

# Login
TOKEN=$(curl -s -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@docmind.com","password":"test123"}' | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

# Upload a PDF
curl -X POST http://localhost:8000/api/documents/upload \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@document.pdf" \
  -F "folder=Documents"

# List documents
curl http://localhost:8000/api/documents \
  -H "Authorization: Bearer $TOKEN"

# Ask a question
curl -X POST http://localhost:8000/api/chat \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"Find my college admission letter"}'

# Sync status
curl http://localhost:8000/api/sync/status \
  -H "Authorization: Bearer $TOKEN"
```
