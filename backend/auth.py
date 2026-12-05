import base64
import hashlib
import hmac
import json
import time
from typing import Any, Dict, List

from fastapi import Depends, HTTPException, Request, Response, status

from backend.config import ROLE_PERMISSIONS, SECRET_KEY, SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS
from backend.database import dict_from_row, get_connection


def _sign(payload_b64: str) -> str:
    sig = hmac.new(SECRET_KEY.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")


def create_session_token(user_id: int, username: str) -> str:
    payload = {
        "uid": user_id,
        "u": username,
        "exp": int(time.time()) + SESSION_MAX_AGE_SECONDS,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = _sign(payload_b64)
    return f"{payload_b64}.{sig}"


def verify_session_token(token: str) -> Dict[str, Any] | None:
    if not token or "." not in token:
        return None
    parts = token.split(".", 1)
    if len(parts) != 2:
        return None
    payload_b64, sig = parts
    expected_sig = _sign(payload_b64)
    if not hmac.compare_digest(sig, expected_sig):
        return None
    try:
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def set_session_cookie(response: Response, user_id: int, username: str) -> None:
    token = create_session_token(user_id, username)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")


def format_user(row_dict: Dict[str, Any]) -> Dict[str, Any]:
    try:
        perms = json.loads(row_dict.get("permissions_json") or "[]")
    except Exception:
        perms = ROLE_PERMISSIONS.get(row_dict.get("role", "viewer"), [])
    return {
        "id": row_dict["id"],
        "username": row_dict["username"],
        "display_name": row_dict["display_name"],
        "role": row_dict["role"],
        "line_code": row_dict.get("line_code") or "",
        "title": row_dict.get("title") or "",
        "permissions": perms,
        "is_active": bool(row_dict.get("is_active", 1)),
        "created_at": row_dict.get("created_at") or "",
    }


def get_current_user(request: Request) -> Dict[str, Any]:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            token = auth_header[7:].strip()
    payload = verify_session_token(token or "")
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未登录或会话已过期，请重新登录",
        )
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (payload["uid"],)).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在")
        user_dict = dict_from_row(row)
        if not user_dict or not user_dict.get("is_active"):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="账号已被禁用")
        return format_user(user_dict)
    finally:
        conn.close()


def has_permission(user: Dict[str, Any], perm: str) -> bool:
    if user.get("role") == "admin":
        return True
    return perm in (user.get("permissions") or [])


def require_permission(perm: str):
    def _dep(user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
        if not has_permission(user, perm):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"权限不足：需要 {perm} 权限",
            )
        return user
    return _dep


def can_edit_task(user: Dict[str, Any], task: Dict[str, Any]) -> bool:
    if has_permission(user, "task.edit_all"):
        return True
    if has_permission(user, "task.edit_line"):
        if user.get("line_code") and task.get("line_code") == user.get("line_code"):
            return True
    if has_permission(user, "task.edit_own"):
        if task.get("owner_name") == user.get("display_name") or task.get("creator_name") == user.get("display_name"):
            return True
    return False
