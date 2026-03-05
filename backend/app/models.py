from pydantic import BaseModel
from typing import Optional
from datetime import datetime


class UserOut(BaseModel):
    id: str
    email: str
    name: str
    picture: Optional[str] = None


class ThreadOut(BaseModel):
    id: str
    title: str
    created_at: datetime
    updated_at: datetime


class CreateThreadRequest(BaseModel):
    title: Optional[str] = "New Conversation"


class ChatRequest(BaseModel):
    message: str


class MessageOut(BaseModel):
    id: str
    role: str  # "human" | "ai" | "tool"
    content: str
    created_at: Optional[datetime] = None


class MemoryItem(BaseModel):
    id: str
    fact: str
    created_at: str


class LoginRequest(BaseModel):
    username: str  # "alice" | "bob" | "jeff"


class FolderOut(BaseModel):
    id: str
    user_id: str
    name: str
    color: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None


class CreateFolderRequest(BaseModel):
    name: str
    color: Optional[str] = None


class RenameFolderRequest(BaseModel):
    name: str


class AddThreadToFolderRequest(BaseModel):
    thread_id: str
