import json
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from backend.auth import get_current_user, require_permission
from backend.database import current_iso_week, get_connection, now_iso, today_iso

router = APIRouter(prefix="/api", tags=["admin"])


class ProcessDictItem(BaseModel):
    code: str
    name: str
    line_code: str
    stage_code: str
    default_owner: str
    prereq_codes: str = ""
    deliverable: str = ""
    required_fields: str = ""
    is_gate: bool = False
    is_exception: bool = False
    sort_order: int = 100
    notes: str = ""


class CustomFieldCreate(BaseModel):
    entity_type: str = "task"
    field_key: str = ""
    label: str
    field_type: str = "text"  # text | number | date | select | checkbox | url
    options: List[str] = []
    show_in_table: bool = True
    sort_order: int = 100


class CustomFieldUpdate(BaseModel):
    label: Optional[str] = None
    field_type: Optional[str] = None
    options: Optional[List[str]] = None
    show_in_table: Optional[bool] = None
    sort_order: Optional[int] = None


class SettingsUpdateRequest(BaseModel):
    settings: Dict[str, str]


@router.get("/dashboard")
def get_dashboard(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        curr_week = current_iso_week()
        today = today_iso()

        active_projects = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM projects WHERE is_archived = 0 ORDER BY updated_at DESC"
            ).fetchall()
        ]
        archived_project_count = conn.execute(
            "SELECT COUNT(*) FROM projects WHERE is_archived = 1"
        ).fetchone()[0]

        active_tasks = [
            dict(r)
            for r in conn.execute(
                """
                SELECT t.*, p.project_code, p.name AS project_name
                FROM tasks t JOIN projects p ON p.id = t.project_id
                WHERE t.is_archived = 0 AND p.is_archived = 0 AND t.is_root = 0
                """
            ).fetchall()
        ]

        status_counts: Dict[str, int] = {}
        line_counts: Dict[str, Dict[str, int]] = {}
        overdue_tasks = []
        my_tasks = []

        for t in active_tasks:
            st = t["status"]
            status_counts[st] = status_counts.get(st, 0) + 1

            lc = t["line_code"] or "OTHER"
            if lc not in line_counts:
                line_counts[lc] = {"total": 0, "done": 0, "active": 0}
            line_counts[lc]["total"] += 1
            if st in ("已完成", "已发货"):
                line_counts[lc]["done"] += 1
            else:
                line_counts[lc]["active"] += 1

            if t["due_date"] and t["due_date"] < today and st not in ("已完成", "已发货", "停止"):
                overdue_tasks.append({
                    "id": t["id"],
                    "project_id": t["project_id"],
                    "project_code": t["project_code"],
                    "title": t["title"],
                    "owner_name": t["owner_name"],
                    "due_date": t["due_date"],
                    "status": t["status"],
                    "priority": t["priority"],
                })

            if t["owner_name"] == user["display_name"] and st not in ("已完成", "已发货", "停止"):
                my_tasks.append({
                    "id": t["id"],
                    "project_id": t["project_id"],
                    "project_code": t["project_code"],
                    "title": t["title"],
                    "process_code": t["process_code"],
                    "due_date": t["due_date"],
                    "status": t["status"],
                    "priority": t["priority"],
                })

        overdue_tasks.sort(key=lambda x: x["due_date"])
        my_tasks.sort(key=lambda x: x["due_date"] or "9999-99-99")

        weekly_pending = []
        weekly_updated = 0
        for p in active_projects:
            if p["last_log_week"] == curr_week:
                weekly_updated += 1
            else:
                weekly_pending.append({
                    "id": p["id"],
                    "project_code": p["project_code"],
                    "name": p["name"],
                    "manager_name": p["manager_name"],
                    "last_log_week": p["last_log_week"] or "从未更新",
                    "last_log_updated_at": p["last_log_updated_at"] or "",
                })

        activities = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM activity_logs ORDER BY id DESC LIMIT 20"
            ).fetchall()
        ]

        return {
            "current_week": curr_week,
            "summary": {
                "active_projects": len(active_projects),
                "archived_projects": archived_project_count,
                "active_tasks": len(active_tasks),
                "done_tasks": sum(1 for t in active_tasks if t["status"] in ("已完成", "已发货")),
                "overdue_tasks": len(overdue_tasks),
                "weekly_updated_projects": weekly_updated,
                "weekly_pending_projects": len(weekly_pending),
            },
            "status_counts": status_counts,
            "line_counts": line_counts,
            "overdue_tasks": overdue_tasks[:15],
            "my_tasks": my_tasks[:15],
            "weekly_pending": weekly_pending,
            "activities": activities,
        }
    finally:
        conn.close()


# ---- Process Dictionary Management ----

@router.get("/dictionary")
def list_dictionary(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM process_dictionary ORDER BY sort_order ASC, code ASC"
            ).fetchall()
        ]
        return {"items": rows}
    finally:
        conn.close()


@router.post("/dictionary")
def upsert_dictionary_item(
    body: ProcessDictItem,
    user: Dict[str, Any] = Depends(require_permission("dict.manage")),
):
    code = body.code.strip().upper()
    if not code or not body.name.strip():
        raise HTTPException(status_code=400, detail="工序编码和工序名不能为空")
    conn = get_connection()
    try:
        conn.execute(
            """
            INSERT INTO process_dictionary
            (code, name, line_code, stage_code, default_owner, prereq_codes, deliverable, required_fields, is_gate, is_exception, sort_order, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(code) DO UPDATE SET
                name = excluded.name,
                line_code = excluded.line_code,
                stage_code = excluded.stage_code,
                default_owner = excluded.default_owner,
                prereq_codes = excluded.prereq_codes,
                deliverable = excluded.deliverable,
                required_fields = excluded.required_fields,
                is_gate = excluded.is_gate,
                is_exception = excluded.is_exception,
                sort_order = excluded.sort_order,
                notes = excluded.notes
            """,
            (
                code,
                body.name.strip(),
                body.line_code.strip().upper(),
                body.stage_code.strip().upper(),
                body.default_owner.strip(),
                body.prereq_codes.strip().upper(),
                body.deliverable.strip(),
                body.required_fields.strip(),
                int(body.is_gate),
                int(body.is_exception),
                body.sort_order,
                body.notes.strip(),
            ),
        )
        conn.commit()
        row = dict(conn.execute("SELECT * FROM process_dictionary WHERE code = ?", (code,)).fetchone())
        return {"item": row}
    finally:
        conn.close()


@router.delete("/dictionary/{code}")
def delete_dictionary_item(
    code: str,
    user: Dict[str, Any] = Depends(require_permission("dict.manage")),
):
    conn = get_connection()
    try:
        conn.execute("DELETE FROM process_dictionary WHERE code = ?", (code.strip().upper(),))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ---- Extensible Custom Fields ----

@router.get("/custom-fields")
def list_custom_fields(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        items = []
        for r in conn.execute("SELECT * FROM custom_fields ORDER BY sort_order ASC, id ASC").fetchall():
            d = dict(r)
            try:
                d["options"] = json.loads(d.get("options_json") or "[]")
            except Exception:
                d["options"] = []
            items.append(d)
        return {"fields": items}
    finally:
        conn.close()


@router.post("/custom-fields")
def create_custom_field(
    body: CustomFieldCreate,
    user: Dict[str, Any] = Depends(require_permission("fields.manage")),
):
    label = body.label.strip()
    if not label:
        raise HTTPException(status_code=400, detail="字段名称不能为空")
    fkey = body.field_key.strip()
    if not fkey:
        fkey = "cf_" + re.sub(r"[^a-zA-Z0-9_]+", "_", label).strip("_").lower()
        if fkey == "cf_" or len(fkey) <= 3:
            fkey = f"cf_{int(now_iso().replace('-', '').replace(':', '').replace(' ', ''))}"
    if body.field_type not in ("text", "number", "date", "select", "checkbox", "url"):
        raise HTTPException(status_code=400, detail="不支持的字段类型")

    conn = get_connection()
    try:
        exists = conn.execute("SELECT id FROM custom_fields WHERE field_key = ?", (fkey,)).fetchone()
        if exists:
            fkey = f"{fkey}_{now_iso()[-2:]}"
        cur = conn.execute(
            """
            INSERT INTO custom_fields (entity_type, field_key, label, field_type, options_json, show_in_table, sort_order, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.entity_type if body.entity_type in ("task", "project") else "task",
                fkey,
                label,
                body.field_type,
                json.dumps([o.strip() for o in body.options if o.strip()], ensure_ascii=False),
                int(body.show_in_table),
                body.sort_order,
                now_iso(),
            ),
        )
        conn.commit()
        row = dict(conn.execute("SELECT * FROM custom_fields WHERE id = ?", (cur.lastrowid,)).fetchone())
        row["options"] = json.loads(row.get("options_json") or "[]")
        return {"field": row}
    finally:
        conn.close()


@router.patch("/custom-fields/{field_id}")
def update_custom_field(
    field_id: int,
    body: CustomFieldUpdate,
    user: Dict[str, Any] = Depends(require_permission("fields.manage")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM custom_fields WHERE id = ?", (field_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="扩展字段不存在")
        ex = dict(row)
        conn.execute(
            """
            UPDATE custom_fields
            SET label = ?, field_type = ?, options_json = ?, show_in_table = ?, sort_order = ?
            WHERE id = ?
            """,
            (
                body.label.strip() if body.label is not None else ex["label"],
                body.field_type if body.field_type is not None else ex["field_type"],
                json.dumps(body.options, ensure_ascii=False) if body.options is not None else ex["options_json"],
                int(body.show_in_table) if body.show_in_table is not None else ex["show_in_table"],
                body.sort_order if body.sort_order is not None else ex["sort_order"],
                field_id,
            ),
        )
        conn.commit()
        updated = dict(conn.execute("SELECT * FROM custom_fields WHERE id = ?", (field_id,)).fetchone())
        updated["options"] = json.loads(updated.get("options_json") or "[]")
        return {"field": updated}
    finally:
        conn.close()


@router.delete("/custom-fields/{field_id}")
def delete_custom_field(
    field_id: int,
    user: Dict[str, Any] = Depends(require_permission("fields.manage")),
):
    conn = get_connection()
    try:
        conn.execute("DELETE FROM custom_fields WHERE id = ?", (field_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ---- System Settings (Gate Modes, Followers, NAS Paths) ----

@router.get("/settings")
def get_settings(user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        rows = conn.execute("SELECT key, value FROM system_settings").fetchall()
        return {"settings": {r["key"]: r["value"] for r in rows}}
    finally:
        conn.close()


@router.patch("/settings")
def update_settings(
    body: SettingsUpdateRequest,
    user: Dict[str, Any] = Depends(require_permission("settings.manage")),
):
    conn = get_connection()
    try:
        ts = now_iso()
        for k, v in body.settings.items():
            conn.execute(
                """
                INSERT INTO system_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (k, str(v), ts),
            )
        conn.commit()
        rows = conn.execute("SELECT key, value FROM system_settings").fetchall()
        return {"settings": {r["key"]: r["value"] for r in rows}}
    finally:
        conn.close()
