import json
import mimetypes
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from backend.auth import get_current_user, has_permission, require_permission
from backend.config import MAX_UPLOAD_SIZE_MB
from backend.database import current_iso_week, dict_from_row, get_connection, now_iso, today_iso
from backend.storage import (
    build_weekly_section_template,
    create_project_folder,
    delete_project_asset,
    delete_project_folder,
    list_project_assets,
    read_project_markdown,
    resolve_asset_path,
    save_project_asset,
    write_project_markdown,
)
from backend.workflow import (
    build_default_drawing_path,
    build_followers,
    build_root_title,
    get_settings_map,
    get_template_definitions,
)

router = APIRouter(prefix="/api/projects", tags=["projects"])


class ProjectCreateRequest(BaseModel):
    project_code: str
    prefix: str = "NO"
    name: str
    client_short: str = ""
    template_type: str = "B"
    manager_name: str = "王滕"
    contract_no: str = ""
    contract_delivery_date: str = ""
    dept_finish_date: str = ""
    drawing_server_path: str = ""
    priority: str = "普通"
    description: str = ""
    delivery_qty: str = ""
    selected_processes: Optional[List[str]] = None
    custom_values: Optional[Dict[str, Any]] = None


class ProjectUpdateRequest(BaseModel):
    name: Optional[str] = None
    client_short: Optional[str] = None
    manager_name: Optional[str] = None
    contract_no: Optional[str] = None
    contract_delivery_date: Optional[str] = None
    dept_finish_date: Optional[str] = None
    drawing_server_path: Optional[str] = None
    status: Optional[str] = None
    priority: Optional[str] = None
    description: Optional[str] = None
    custom_values: Optional[Dict[str, Any]] = None


class MarkdownSaveRequest(BaseModel):
    content: str
    summary: str = ""


class ArchiveProjectRequest(BaseModel):
    final_status: str = "已完成"
    reason: str = ""


def _format_project(row: Dict[str, Any], stats: Dict[str, Any], curr_week: str) -> Dict[str, Any]:
    try:
        custom_vals = json.loads(row.get("custom_values_json") or "{}")
    except Exception:
        custom_vals = {}
    return {
        **{k: v for k, v in row.items() if k != "custom_values_json"},
        "is_archived": bool(row.get("is_archived", 0)),
        "custom_values": custom_vals,
        "nas_folder_path": f"projects/{row['folder_name']}/",
        "is_updated_this_week": row.get("last_log_week") == curr_week,
        "stats": stats,
    }


def _compute_project_stats(conn, project_ids: List[int]) -> Dict[int, Dict[str, Any]]:
    result: Dict[int, Dict[str, Any]] = {
        pid: {"total": 0, "done": 0, "overdue": 0, "exception": 0}
        for pid in project_ids
    }
    if not project_ids:
        return result
    placeholders = ",".join("?" for _ in project_ids)
    today = today_iso()
    rows = conn.execute(
        f"""
        SELECT project_id, is_root, status, due_date, is_exception, is_archived
        FROM tasks
        WHERE project_id IN ({placeholders}) AND is_root = 0
        """,
        project_ids,
    ).fetchall()
    for r in rows:
        pid = r["project_id"]
        st = result[pid]
        st["total"] += 1
        if r["status"] in ("已完成", "已发货"):
            st["done"] += 1
        if r["is_exception"]:
            st["exception"] += 1
        if (
            r["due_date"]
            and r["due_date"] < today
            and r["status"] not in ("已完成", "已发货", "停止")
            and not r["is_archived"]
        ):
            st["overdue"] += 1
    return result


@router.get("")
def list_projects(
    archived: int = Query(0, description="0=活跃项目, 1=已归档项目, -1=全部"),
    q: str = Query("", description="关键词搜索"),
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        sql = "SELECT * FROM projects WHERE 1=1"
        params: List[Any] = []
        if archived in (0, 1):
            sql += " AND is_archived = ?"
            params.append(archived)
        if q.strip():
            like = f"%{q.strip()}%"
            sql += " AND (project_code LIKE ? OR name LIKE ? OR client_short LIKE ? OR contract_no LIKE ? OR manager_name LIKE ?)"
            params.extend([like, like, like, like, like])
        sql += " ORDER BY is_archived ASC, updated_at DESC, id DESC"
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        stats_map = _compute_project_stats(conn, [r["id"] for r in rows])
        curr_week = current_iso_week()
        return {
            "projects": [_format_project(r, stats_map[r["id"]], curr_week) for r in rows],
            "current_week": curr_week,
        }
    finally:
        conn.close()


@router.post("")
def create_project(
    body: ProjectCreateRequest,
    user: Dict[str, Any] = Depends(require_permission("project.create")),
):
    project_code = body.project_code.strip().upper()
    project_name = body.name.strip()
    if not project_code or not project_name:
        raise HTTPException(status_code=400, detail="项目号和项目名称不能为空")

    conn = get_connection()
    folder_name: Optional[str] = None
    try:
        exists = conn.execute("SELECT id FROM projects WHERE project_code = ?", (project_code,)).fetchone()
        if exists:
            raise HTTPException(status_code=400, detail=f"项目号 {project_code} 已存在，请更换项目号")

        settings = get_settings_map(conn)
        drawing_path = body.drawing_server_path.strip()
        if not drawing_path:
            drawing_path = build_default_drawing_path(
                settings.get("nas_drawing_root", ""),
                project_code,
                body.prefix,
                project_name,
            )

        # 1. Create physical folder & initial 项目记录.md on NAS
        folder_name = create_project_folder(
            project_code=project_code,
            project_name=project_name,
            client_short=body.client_short.strip(),
            template_type=body.template_type,
            manager_name=body.manager_name.strip() or "王滕",
            drawing_server_path=drawing_path,
        )

        ts = now_iso()
        curr_week = current_iso_week()
        cur = conn.execute(
            """
            INSERT INTO projects (
                project_code, prefix, name, client_short, template_type,
                manager_name, creator_name, contract_no, contract_delivery_date,
                dept_finish_date, drawing_server_path, folder_name, status,
                priority, description, last_log_week, last_log_updated_at,
                is_archived, custom_values_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '进行中', ?, ?, ?, ?, 0, ?, ?, ?)
            """,
            (
                project_code,
                body.prefix.strip().upper() or "NO",
                project_name,
                body.client_short.strip(),
                body.template_type.strip().upper() or "B",
                body.manager_name.strip() or "王滕",
                user["display_name"],
                body.contract_no.strip(),
                body.contract_delivery_date.strip(),
                body.dept_finish_date.strip(),
                drawing_path,
                folder_name,
                body.priority or "普通",
                body.description.strip(),
                curr_week,
                ts,
                json.dumps(body.custom_values or {}, ensure_ascii=False),
                ts,
                ts,
            ),
        )
        project_id = cur.lastrowid

        # 2. Create Root Task (根任务)
        root_title = build_root_title(project_code, project_name, body.client_short, body.template_type)
        root_followers = build_followers(
            conn,
            is_root=True,
            process_code="",
            creator_name=user["display_name"],
            owner_name=body.manager_name.strip() or "王滕",
            project_id=project_id,
        )
        root_due = body.contract_delivery_date.strip() or body.dept_finish_date.strip()
        root_cur = conn.execute(
            """
            INSERT INTO tasks (
                project_id, parent_id, is_root, title, process_code, process_name,
                line_code, stage_code, owner_name, creator_name, priority, status,
                contract_delivery_date, dept_finish_date, expected_start_date, due_date,
                delivery_qty, contract_no, drawing_server_path, description,
                progress_log, followers_json, sort_order, created_at, updated_at
            )
            VALUES (?, NULL, 1, ?, '', '根任务', 'R', 'S1', ?, ?, ?, '进行中', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                project_id,
                root_title,
                body.manager_name.strip() or "王滕",
                user["display_name"],
                body.priority or "普通",
                body.contract_delivery_date.strip(),
                body.dept_finish_date.strip(),
                today_iso(),
                root_due,
                body.delivery_qty.strip(),
                body.contract_no.strip(),
                drawing_path,
                body.description.strip(),
                f"[{ts} {user['display_name']}] 按模板 {body.template_type} 创建项目与根任务，已自动建立 NAS 文件夹 projects/{folder_name}/",
                json.dumps(root_followers, ensure_ascii=False),
                ts,
                ts,
            ),
        )
        root_task_id = root_cur.lastrowid

        # 3. Create template child tasks (工序子任务)
        if body.selected_processes is not None:
            proc_codes = [c.strip().upper() for c in body.selected_processes if c.strip()]
        else:
            tmpl_map = {t["id"]: t["processes"] for t in get_template_definitions()}
            proc_codes = tmpl_map.get(body.template_type.upper(), [])

        dict_map = {
            r["code"]: dict(r)
            for r in conn.execute("SELECT * FROM process_dictionary").fetchall()
        }

        base_start = datetime.now()
        created_children = 0
        for idx, pcode in enumerate(proc_codes, start=1):
            pinfo = dict_map.get(pcode)
            if not pinfo:
                continue
            child_title = f"{project_name}{pinfo['name']}"
            child_followers = build_followers(
                conn,
                is_root=False,
                process_code=pcode,
                creator_name=user["display_name"],
                owner_name=pinfo["default_owner"],
                project_id=project_id,
                is_exception=bool(pinfo["is_exception"]),
            )
            # Schedule sensible staggered default dates so Gantt & Calendar work immediately
            est_start = (base_start + timedelta(days=(idx - 1) * 2)).strftime("%Y-%m-%d")
            est_due = (base_start + timedelta(days=idx * 2 + 2)).strftime("%Y-%m-%d")
            if root_due and est_due > root_due:
                est_due = root_due

            conn.execute(
                """
                INSERT INTO tasks (
                    project_id, parent_id, is_root, title, process_code, process_name,
                    line_code, stage_code, owner_name, creator_name, priority, status,
                    contract_delivery_date, dept_finish_date, expected_start_date, due_date,
                    delivery_qty, contract_no, drawing_server_path, description,
                    progress_log, followers_json, prereq_codes, is_exception, sort_order,
                    created_at, updated_at
                )
                VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, '未开始', ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    root_task_id,
                    child_title,
                    pcode,
                    pinfo["name"],
                    pinfo["line_code"],
                    pinfo["stage_code"],
                    pinfo["default_owner"],
                    user["display_name"],
                    body.priority or "普通",
                    body.contract_delivery_date.strip(),
                    body.dept_finish_date.strip(),
                    est_start,
                    est_due,
                    body.delivery_qty.strip(),
                    body.contract_no.strip(),
                    drawing_path if pcode == "D02" else "",
                    f"交付物：{pinfo['deliverable']}" if pinfo["deliverable"] else "",
                    json.dumps(child_followers, ensure_ascii=False),
                    pinfo["prereq_codes"] or "",
                    int(pinfo["is_exception"]),
                    idx * 10,
                    ts,
                    ts,
                ),
            )
            created_children += 1

        # Record initial Markdown log snapshot & activity
        initial_md = read_project_markdown(folder_name, project_code, project_name)
        conn.execute(
            """
            INSERT INTO weekly_log_history (project_id, iso_week, editor_name, summary, content_snapshot, created_at)
            VALUES (?, ?, ?, '初始化项目记录文档', ?, ?)
            """,
            (project_id, curr_week, user["display_name"], initial_md, ts),
        )
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, task_id, actor_name, action, detail, created_at)
            VALUES (?, ?, ?, 'create_project', ?, ?)
            """,
            (
                project_id,
                root_task_id,
                user["display_name"],
                f"创建项目 {project_code} {project_name}（模板 {body.template_type}，生成 {created_children} 条工序任务，已创建 NAS 目录 projects/{folder_name}/）",
                ts,
            ),
        )
        conn.commit()

        proj_row = dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        stats = _compute_project_stats(conn, [project_id])[project_id]
        return {"project": _format_project(proj_row, stats, curr_week)}
    except Exception:
        conn.rollback()
        if folder_name:
            try:
                delete_project_folder(folder_name)
            except Exception:
                pass
        raise
    finally:
        conn.close()


@router.get("/{project_id}")
def get_project(project_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        stats = _compute_project_stats(conn, [project_id])[project_id]
        return {"project": _format_project(dict(row), stats, current_iso_week())}
    finally:
        conn.close()


@router.patch("/{project_id}")
def update_project(
    project_id: int,
    body: ProjectUpdateRequest,
    user: Dict[str, Any] = Depends(require_permission("project.edit")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        existing = dict(row)

        ts = now_iso()
        custom_json = (
            json.dumps(body.custom_values, ensure_ascii=False)
            if body.custom_values is not None
            else existing["custom_values_json"]
        )
        new_name = body.name.strip() if body.name is not None else existing["name"]
        new_client = body.client_short.strip() if body.client_short is not None else existing["client_short"]
        new_manager = body.manager_name.strip() if body.manager_name is not None else existing["manager_name"]
        new_contract_no = body.contract_no.strip() if body.contract_no is not None else existing["contract_no"]
        new_contract_dt = (
            body.contract_delivery_date.strip()
            if body.contract_delivery_date is not None
            else existing["contract_delivery_date"]
        )
        new_dept_dt = (
            body.dept_finish_date.strip()
            if body.dept_finish_date is not None
            else existing["dept_finish_date"]
        )
        new_drawing_path = (
            body.drawing_server_path.strip()
            if body.drawing_server_path is not None
            else existing["drawing_server_path"]
        )
        new_status = body.status if body.status is not None else existing["status"]
        new_priority = body.priority if body.priority is not None else existing["priority"]
        new_desc = body.description.strip() if body.description is not None else existing["description"]

        conn.execute(
            """
            UPDATE projects
            SET name = ?, client_short = ?, manager_name = ?, contract_no = ?,
                contract_delivery_date = ?, dept_finish_date = ?, drawing_server_path = ?,
                status = ?, priority = ?, description = ?, custom_values_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                new_name,
                new_client,
                new_manager,
                new_contract_no,
                new_contract_dt,
                new_dept_dt,
                new_drawing_path,
                new_status,
                new_priority,
                new_desc,
                custom_json,
                ts,
                project_id,
            ),
        )
        # Keep root task metadata in sync
        root_title = build_root_title(existing["project_code"], new_name, new_client, existing["template_type"])
        conn.execute(
            """
            UPDATE tasks
            SET title = ?, owner_name = ?, contract_no = ?, contract_delivery_date = ?,
                dept_finish_date = ?, drawing_server_path = ?, priority = ?, updated_at = ?
            WHERE project_id = ? AND is_root = 1
            """,
            (
                root_title,
                new_manager,
                new_contract_no,
                new_contract_dt,
                new_dept_dt,
                new_drawing_path,
                new_priority,
                ts,
                project_id,
            ),
        )
        conn.commit()
        updated = dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        stats = _compute_project_stats(conn, [project_id])[project_id]
        return {"project": _format_project(updated, stats, current_iso_week())}
    finally:
        conn.close()


@router.post("/{project_id}/archive")
def archive_project(
    project_id: int,
    body: ArchiveProjectRequest,
    user: Dict[str, Any] = Depends(require_permission("project.archive")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        final_status = body.final_status if body.final_status in ("已完成", "停止") else "已完成"
        ts = now_iso()
        conn.execute(
            """
            UPDATE projects
            SET is_archived = 1, status = ?, archived_at = ?, archived_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (final_status, ts, user["display_name"], ts, project_id),
        )
        conn.execute(
            """
            UPDATE tasks
            SET is_archived = 1, archived_at = ?, archived_by = ?, updated_at = ?
            WHERE project_id = ? AND is_archived = 0
            """,
            (ts, user["display_name"], ts, project_id),
        )
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (?, ?, 'archive_project', ?, ?)
            """,
            (
                project_id,
                user["display_name"],
                f"已归档项目 {proj['project_code']} {proj['name']}（状态：{final_status}；所有文件保留于 NAS projects/{proj['folder_name']}/）{(' 备注：' + body.reason) if body.reason else ''}",
                ts,
            ),
        )
        conn.commit()
        return {
            "ok": True,
            "message": f"项目【{proj['project_code']} {proj['name']}】已成功归档，不再在主面板显示；NAS 本地目录 projects/{proj['folder_name']}/ 及全部文件已完整保留。",
        }
    finally:
        conn.close()


@router.post("/{project_id}/restore")
def restore_project(
    project_id: int,
    user: Dict[str, Any] = Depends(require_permission("project.archive")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        ts = now_iso()
        conn.execute(
            """
            UPDATE projects
            SET is_archived = 0, status = '进行中', archived_at = '', archived_by = '', updated_at = ?
            WHERE id = ?
            """,
            (ts, project_id),
        )
        conn.execute(
            """
            UPDATE tasks
            SET is_archived = 0, archived_at = '', archived_by = '', updated_at = ?
            WHERE project_id = ?
            """,
            (ts, project_id),
        )
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (?, ?, 'restore_project', ?, ?)
            """,
            (project_id, user["display_name"], f"从归档箱恢复项目 {proj['project_code']} {proj['name']}", ts),
        )
        conn.commit()
        return {"ok": True, "message": "项目及任务已恢复至活跃面板"}
    finally:
        conn.close()


@router.delete("/{project_id}")
def delete_project(
    project_id: int,
    confirm_code: str = Query(..., description="必须输入项目号确认永久删除"),
    user: Dict[str, Any] = Depends(require_permission("project.delete")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        if confirm_code.strip().upper() != proj["project_code"].strip().upper():
            raise HTTPException(status_code=400, detail="确认项目号不匹配，拒绝删除")

        folder_name = proj["folder_name"]
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (NULL, ?, 'delete_project', ?, ?)
            """,
            (
                user["display_name"],
                f"永久删除项目 {proj['project_code']} {proj['name']} 并同步删除 NAS 文件夹 projects/{folder_name}/",
                now_iso(),
            ),
        )
        conn.commit()

        # Delete physical NAS folder
        folder_deleted = delete_project_folder(folder_name)
        return {
            "ok": True,
            "folder_deleted": folder_deleted,
            "message": f"项目【{proj['project_code']} {proj['name']}】及对应的 NAS 文件夹 projects/{folder_name}/ 已同步删除。",
        }
    finally:
        conn.close()


# ---- Weekly Markdown Project Log & NAS Files ----

@router.get("/{project_id}/markdown")
def get_project_markdown(project_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        content = read_project_markdown(proj["folder_name"], proj["project_code"], proj["name"])
        history = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, iso_week, editor_name, summary, created_at
                FROM weekly_log_history
                WHERE project_id = ?
                ORDER BY id DESC
                LIMIT 30
                """,
                (project_id,),
            ).fetchall()
        ]
        curr_week = current_iso_week()
        return {
            "project_id": project_id,
            "project_code": proj["project_code"],
            "project_name": proj["name"],
            "folder_name": proj["folder_name"],
            "nas_folder_path": f"projects/{proj['folder_name']}/",
            "drawing_server_path": proj["drawing_server_path"],
            "content": content,
            "current_week": curr_week,
            "last_log_week": proj["last_log_week"],
            "last_log_updated_at": proj["last_log_updated_at"],
            "is_updated_this_week": proj["last_log_week"] == curr_week,
            "history": history,
        }
    finally:
        conn.close()


@router.get("/{project_id}/markdown/history/{history_id}")
def get_markdown_snapshot(
    project_id: int,
    history_id: int,
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM weekly_log_history WHERE id = ? AND project_id = ?",
            (history_id, project_id),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="历史记录不存在")
        return {"snapshot": dict(row)}
    finally:
        conn.close()


@router.put("/{project_id}/markdown")
def save_project_markdown(
    project_id: int,
    body: MarkdownSaveRequest,
    user: Dict[str, Any] = Depends(require_permission("log.edit")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        write_project_markdown(proj["folder_name"], body.content)

        ts = now_iso()
        curr_week = current_iso_week()
        conn.execute(
            """
            UPDATE projects
            SET last_log_week = ?, last_log_updated_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (curr_week, ts, ts, project_id),
        )
        conn.execute(
            """
            INSERT INTO weekly_log_history (project_id, iso_week, editor_name, summary, content_snapshot, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                project_id,
                curr_week,
                user["display_name"],
                body.summary.strip() or f"{curr_week} 周记录更新",
                body.content,
                ts,
            ),
        )
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (?, ?, 'update_markdown', ?, ?)
            """,
            (
                project_id,
                user["display_name"],
                f"更新项目 {proj['project_code']} 周记录（{curr_week}）",
                ts,
            ),
        )
        conn.commit()
        return {
            "ok": True,
            "current_week": curr_week,
            "last_log_week": curr_week,
            "last_log_updated_at": ts,
            "message": f"已保存至 NAS 本地文件 projects/{proj['folder_name']}/项目记录.md",
        }
    finally:
        conn.close()


@router.post("/{project_id}/markdown/week-template")
def get_week_template(project_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    wk = current_iso_week()
    return {"iso_week": wk, "template": build_weekly_section_template(wk)}


@router.get("/{project_id}/markdown/download")
def download_project_markdown(project_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        content = read_project_markdown(proj["folder_name"], proj["project_code"], proj["name"])
        return PlainTextResponse(
            content=content,
            media_type="text/markdown; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{proj["project_code"]}_record.md"'
            },
        )
    finally:
        conn.close()


@router.get("/{project_id}/assets")
def get_project_assets(project_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)
        return list_project_assets(proj["folder_name"], project_id)
    finally:
        conn.close()


@router.post("/{project_id}/assets/upload")
async def upload_project_asset(
    project_id: int,
    category: str = Form(...),
    file: UploadFile = File(...),
    user: Dict[str, Any] = Depends(require_permission("file.upload")),
):
    if category not in ("images", "files"):
        raise HTTPException(status_code=400, detail="上传分类必须为 images 或 files")

    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        proj = dict(row)

        content_bytes = await file.read()
        if len(content_bytes) > MAX_UPLOAD_SIZE_MB * 1024 * 1024:
            raise HTTPException(status_code=400, detail=f"单文件大小不能超过 {MAX_UPLOAD_SIZE_MB} MB")

        try:
            saved = save_project_asset(
                proj["folder_name"],
                category,
                file.filename or "upload.bin",
                content_bytes,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))

        saved["url"] = f"/api/projects/{project_id}/assets/{category}/{saved['filename']}"
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (?, ?, 'upload_asset', ?, ?)
            """,
            (
                project_id,
                user["display_name"],
                f"上传{'图片' if category == 'images' else '文档'} {saved['filename']} 至 NAS 目录 projects/{proj['folder_name']}/{category}/",
                now_iso(),
            ),
        )
        conn.commit()
        return {"asset": saved}
    finally:
        conn.close()


@router.get("/{project_id}/assets/{category}/{filename}")
def serve_project_asset(
    project_id: int,
    category: str,
    filename: str,
    download: int = Query(0),
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT folder_name FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        folder_name = row["folder_name"]
    finally:
        conn.close()

    try:
        target = resolve_asset_path(folder_name, category, filename)
    except (ValueError, FileNotFoundError):
        raise HTTPException(status_code=404, detail="文件不存在")

    mime, _ = mimetypes.guess_type(str(target))
    if category == "images" and not download:
        return FileResponse(path=str(target), media_type=mime or "application/octet-stream")
    return FileResponse(
        path=str(target),
        media_type=mime or "application/octet-stream",
        filename=target.name,
    )


@router.delete("/{project_id}/assets/{category}/{filename}")
def remove_project_asset(
    project_id: int,
    category: str,
    filename: str,
    user: Dict[str, Any] = Depends(require_permission("file.delete")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT folder_name FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="项目不存在")
        folder_name = row["folder_name"]
        try:
            delete_project_asset(folder_name, category, filename)
        except (ValueError, FileNotFoundError):
            raise HTTPException(status_code=404, detail="文件不存在")
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, actor_name, action, detail, created_at)
            VALUES (?, ?, 'delete_asset', ?, ?)
            """,
            (project_id, user["display_name"], f"删除 NAS 附件 {category}/{filename}", now_iso()),
        )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
