import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel

from backend.auth import (
    clear_session_cookie,
    format_user,
    get_current_user,
    require_permission,
    set_session_cookie,
)
from backend.config import (
    ROLE_PERMISSIONS,
    VALID_LINES,
    VALID_PRIORITIES,
    VALID_PROJECT_PREFIXES,
    VALID_STAGES,
    VALID_STATUSES,
)
from backend.database import (
    current_iso_week,
    dict_from_row,
    get_connection,
    hash_password,
    now_iso,
    verify_password,
    week_date_range,
)
from backend.workflow import get_settings_map, get_template_definitions

router = APIRouter(prefix="/api", tags=["auth"])


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    old_password: str
    new_password: str


class UserCreateRequest(BaseModel):
    username: str
    display_name: str
    password: str = "123456"
    role: str = "member"
    line_code: str = ""
    title: str = ""
    permissions: Optional[List[str]] = None


class UserUpdateRequest(BaseModel):
    display_name: Optional[str] = None
    password: Optional[str] = None
    role: Optional[str] = None
    line_code: Optional[str] = None
    title: Optional[str] = None
    permissions: Optional[List[str]] = None
    is_active: Optional[bool] = None


@router.post("/auth/login")
def login(body: LoginRequest, response: Response):
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?",
            (body.username.strip(),),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        user_row = dict_from_row(row)
        if not user_row["is_active"]:
            raise HTTPException(status_code=403, detail="账号已被禁用，请联系管理员")
        if not verify_password(body.password, user_row["password_hash"]):
            raise HTTPException(status_code=401, detail="用户名或密码错误")

        set_session_cookie(response, user_row["id"], user_row["username"])
        return {"user": format_user(user_row)}
    finally:
        conn.close()


@router.post("/auth/logout")
def logout(response: Response):
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/auth/me")
def me(user: Dict[str, Any] = Depends(get_current_user)):
    return {"user": user}


@router.post("/auth/change-password")
def change_password(
    body: ChangePasswordRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    if len(body.new_password) < 4:
        raise HTTPException(status_code=400, detail="新密码长度不能少于 4 位")
    conn = get_connection()
    try:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not row or not verify_password(body.old_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="原密码不正确")
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (hash_password(body.new_password), user["id"]),
        )
        conn.commit()
        return {"ok": True, "message": "密码修改成功"}
    finally:
        conn.close()


@router.get("/meta")
def get_meta(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        dict_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM process_dictionary ORDER BY sort_order ASC, code ASC"
            ).fetchall()
        ]
        cf_rows = []
        for r in conn.execute("SELECT * FROM custom_fields ORDER BY sort_order ASC, id ASC").fetchall():
            d = dict(r)
            try:
                d["options"] = json.loads(d.get("options_json") or "[]")
            except Exception:
                d["options"] = []
            cf_rows.append(d)

        users_rows = [
            format_user(dict(r))
            for r in conn.execute("SELECT * FROM users WHERE is_active = 1 ORDER BY id ASC").fetchall()
        ]
        settings = get_settings_map(conn)
        wk = current_iso_week()
        wk_start, wk_end = week_date_range(wk)
        return {
            "user": user,
            "statuses": VALID_STATUSES,
            "priorities": VALID_PRIORITIES,
            "stages": VALID_STAGES,
            "lines": VALID_LINES,
            "prefixes": VALID_PROJECT_PREFIXES,
            "role_permissions": ROLE_PERMISSIONS,
            "templates": get_template_definitions(),
            "process_dictionary": dict_rows,
            "custom_fields": cf_rows,
            "users": users_rows,
            "settings": settings,
            "current_week": wk,
            "current_week_range": f"{wk_start} ~ {wk_end}",
        }
    finally:
        conn.close()


@router.get("/users")
def list_users(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        rows = conn.execute("SELECT * FROM users ORDER BY id ASC").fetchall()
        return {"users": [format_user(dict(r)) for r in rows]}
    finally:
        conn.close()


@router.post("/users")
def create_user(
    body: UserCreateRequest,
    admin: Dict[str, Any] = Depends(require_permission("users.manage")),
):
    uname = body.username.strip()
    dname = body.display_name.strip()
    if not uname or not dname:
        raise HTTPException(status_code=400, detail="用户名和姓名不能为空")
    if body.role not in ROLE_PERMISSIONS:
        raise HTTPException(status_code=400, detail="无效的角色类型")
    perms = body.permissions if body.permissions is not None else ROLE_PERMISSIONS[body.role]

    conn = get_connection()
    try:
        exists = conn.execute("SELECT id FROM users WHERE username = ?", (uname,)).fetchone()
        if exists:
            raise HTTPException(status_code=400, detail="该登录用户名已存在")
        cur = conn.execute(
            """
            INSERT INTO users (username, display_name, password_hash, role, line_code, title, permissions_json, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (
                uname,
                dname,
                hash_password(body.password or "123456"),
                body.role,
                body.line_code.strip().upper(),
                body.title.strip(),
                json.dumps(perms, ensure_ascii=False),
                now_iso(),
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"user": format_user(dict(row))}
    finally:
        conn.close()


@router.patch("/users/{user_id}")
def update_user(
    user_id: int,
    body: UserUpdateRequest,
    admin: Dict[str, Any] = Depends(require_permission("users.manage")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="用户不存在")
        existing = dict(row)

        new_role = body.role if body.role is not None else existing["role"]
        if new_role not in ROLE_PERMISSIONS:
            raise HTTPException(status_code=400, detail="无效的角色类型")

        if body.permissions is not None:
            perms_json = json.dumps(body.permissions, ensure_ascii=False)
        elif body.role is not None and body.role != existing["role"]:
            perms_json = json.dumps(ROLE_PERMISSIONS[new_role], ensure_ascii=False)
        else:
            perms_json = existing["permissions_json"]

        pw_hash = hash_password(body.password) if body.password else existing["password_hash"]
        is_active = int(body.is_active) if body.is_active is not None else existing["is_active"]
        if existing["username"] == "admin" and not is_active:
            raise HTTPException(status_code=400, detail="不能禁用默认 admin 管理员账号")

        conn.execute(
            """
            UPDATE users
            SET display_name = ?, password_hash = ?, role = ?, line_code = ?, title = ?, permissions_json = ?, is_active = ?
            WHERE id = ?
            """,
            (
                body.display_name.strip() if body.display_name is not None else existing["display_name"],
                pw_hash,
                new_role,
                body.line_code.strip().upper() if body.line_code is not None else existing["line_code"],
                body.title.strip() if body.title is not None else existing["title"],
                perms_json,
                is_active,
                user_id,
            ),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return {"user": format_user(dict(updated))}
    finally:
        conn.close()


@router.delete("/users/{user_id}")
def delete_user(
    user_id: int,
    admin: Dict[str, Any] = Depends(require_permission("users.manage")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT username FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="用户不存在")
        if row["username"] == "admin":
            raise HTTPException(status_code=400, detail="不能删除默认 admin 管理员账号")
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
