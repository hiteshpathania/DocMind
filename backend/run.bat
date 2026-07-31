@echo off
echo Starting DocMind Backend...
cd /d "%~dp0"

if not exist venv (
    echo Creating virtual environment...
    python -m venv venv
    venv\Scripts\pip install -r requirements.txt
)

if not exist .env (
    copy .env.example .env
    echo Created .env from .env.example - edit it before production use.
)

echo.
echo API will be available at http://localhost:8000
echo API docs at http://localhost:8000/docs
echo.
venv\Scripts\uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
