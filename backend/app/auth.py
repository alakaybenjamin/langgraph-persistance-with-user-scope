import os
import jwt
import time
from typing import Optional
from fastapi import HTTPException, Depends, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

JWT_SECRET = os.getenv("JWT_SECRET", "change-me-in-production")
JWT_ALGORITHM = "HS256"
JWT_EXPIRY_HOURS = 24 * 7  # 7 days

# ---------------------------------------------------------------------------
# Dummy users — deterministic IDs so thread/memory data persists across logins
# ---------------------------------------------------------------------------
DUMMY_USERS: dict[str, dict] = {
    "alice": {
        "id": "user-alice-0001",
        "name": "Alice",
        "email": "alice@example.com",
        "picture": "https://api.dicebear.com/9.x/avataaars/svg?seed=Alice",
    },
    "bob": {
        "id": "user-bob-0002",
        "name": "Bob",
        "email": "bob@example.com",
        "picture": "https://api.dicebear.com/9.x/avataaars/svg?seed=Bob",
    },
    "jeff": {
        "id": "user-jeff-0003",
        "name": "Jeff",
        "email": "jeff@example.com",
        "picture": "https://api.dicebear.com/9.x/avataaars/svg?seed=Jeff",
    },
}

bearer_scheme = HTTPBearer(auto_error=False)


def get_dummy_user(username: str) -> dict:
    key = username.strip().lower()
    if key not in DUMMY_USERS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown user '{username}'. Choose alice, bob, or jeff.",
        )
    return DUMMY_USERS[key]


def create_app_token(user_id: str, email: str, name: str) -> str:
    payload = {
        "sub": user_id,
        "email": email,
        "name": name,
        "iat": int(time.time()),
        "exp": int(time.time()) + JWT_EXPIRY_HOURS * 3600,
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_app_token(token: str) -> dict:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session token.")


class CurrentUser:
    def __init__(self, id: str, email: str, name: str):
        self.id = id
        self.email = email
        self.name = name


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> CurrentUser:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated.")
    payload = decode_app_token(credentials.credentials)
    return CurrentUser(id=payload["sub"], email=payload["email"], name=payload["name"])
