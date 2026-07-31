# DocMind — Frontend

Mobile frontend for your personal document assistant (Option B: phone syncs to home server).

## Screens

| Tab | Purpose |
|-----|---------|
| **Ask** | Chat interface — find documents by name or description |
| **Files** | Browse all indexed documents with search & filters |
| **Sync** | Server connection status and folder sync settings |

Currently uses **mock data** so you can design and test the UI before connecting the backend.

## Run locally

```bash
cd C:\Users\Anshika\docmind-app
npm install
npx expo start
```

Then:
- Press `w` for web preview (fastest for UI dev)
- Scan QR with **Expo Go** app on your phone for native preview
- Press `a` for Android emulator

## Project structure

```
app/
  (tabs)/
    index.tsx      → Chat / Ask screen
    documents.tsx  → Document library
    sync.tsx       → Sync & server status
components/        → Reusable UI components
constants/
  mockData.ts      → Sample documents & mock search (replace with API later)
  theme.ts         → Colors, spacing, typography
types/             → TypeScript interfaces
```

## Next steps (backend integration)

When the server is ready, replace `generateMockResponse()` in `constants/mockData.ts` with API calls to:

- `POST /api/chat` — send user query, get answer + matched documents
- `GET /api/documents` — list indexed files
- `GET /api/sync/status` — server & sync health
