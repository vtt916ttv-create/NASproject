import io
import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel

from backend.auth import can_edit_task, get_current_user, has_permission, require_permission
from backend.config import VALID_PRIORITIES, VALID_STATUSES
from backend.database import get_connection, now_iso, today_iso
from backend.workflow import build_followers, check_gates

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


class TaskCreateRequest(BaseModel):
    project_id: int
    parent_id: Optional[int] = None
    process_code: str = ""
    object_desc: str = ""
    title: str = ""
    owner_name: str = ""
    priority: str = "普通"
    status: str = "未开始"
    contract_delivery_date: str = ""
    dept_finish_date: str = ""
    expected_start_date: str = ""
    due_date: str = ""
    delivery_qty: str = ""
    contract_no: str = ""
    drawing_no: str = ""
    drawing_server_path: str = ""
    description: str = ""
    remarks: str = ""
    custom_values: Optional[Dict[str, Any]] = None
    override_gates: bool = False


class TaskUpdateRequest(BaseModel):
    title: Optional[str] = None
    process_code: Optional[str] = None
    owner_name: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    contract_delivery_date: Optional[str] = None
    dept_finish_date: Optional[str] = None
    expected_start_date: Optional[str] = None
    due_date: Optional[str] = None
    completed_at: Optional[str] = None
    delivery_qty: Optional[str] = None
    contract_no: Optional[str] = None
    drawing_no: Optional[str] = None
    drawing_server_path: Optional[str] = None
    description: Optional[str] = None
    progress_note: Optional[str] = None
    progress_log: Optional[str] = None
    remarks: Optional[str] = None
    followers: Optional[List[str]] = None
    custom_values: Optional[Dict[str, Any]] = None
    override_gates: bool = False


class ArchiveTaskRequest(BaseModel):
    reason: str = ""


def _format_task(row: Dict[str, Any]) -> Dict[str, Any]:
    try:
        followers = json.loads(row.get("followers_json") or "[]")
    except Exception:
        followers = []
    try:
        custom_vals = json.loads(row.get("custom_values_json") or "{}")
    except Exception:
        custom_vals = {}
    out = {k: v for k, v in row.items() if k not in ("followers_json", "custom_values_json")}
    out["is_root"] = bool(row.get("is_root", 0))
    out["is_exception"] = bool(row.get("is_exception", 0))
    out["is_archived"] = bool(row.get("is_archived", 0))
    out["followers"] = followers
    out["custom_values"] = custom_vals
    return out


@router.get("")
def list_tasks(
    project_id: Optional[int] = Query(None),
    archived: int = Query(0, description="0=活跃, 1=已归档, -1=全部"),
    line_code: str = Query(""),
    stage_code: str = Query(""),
    status: str = Query(""),
    owner_name: str = Query(""),
    priority: str = Query(""),
    q: str = Query(""),
    include_root: int = Query(1),
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        sql = """
            SELECT t.*, p.project_code, p.name AS project_name, p.client_short, p.template_type, p.is_archived AS project_archived
            FROM tasks t
            JOIN projects p ON p.id = t.project_id
            WHERE 1=1
        """
        params: List[Any] = []
        if project_id is not None:
            sql += " AND t.project_id = ?"
            params.append(project_id)
        if archived == 0:
            sql += " AND t.is_archived = 0 AND p.is_archived = 0"
        elif archived == 1:
            sql += " AND (t.is_archived = 1 OR p.is_archived = 1)"
        if not include_root:
            sql += " AND t.is_root = 0"
        if line_code.strip():
            sql += " AND t.line_code = ?"
            params.append(line_code.strip().upper())
        if stage_code.strip():
            sql += " AND t.stage_code = ?"
            params.append(stage_code.strip().upper())
        if status.strip():
            sql += " AND t.status = ?"
            params.append(status.strip())
        if owner_name.strip():
            sql += " AND t.owner_name = ?"
            params.append(owner_name.strip())
        if priority.strip():
            sql += " AND t.priority = ?"
            params.append(priority.strip())
        if q.strip():
            like = f"%{q.strip()}%"
            sql += """ AND (
                t.title LIKE ? OR t.process_code LIKE ? OR t.process_name LIKE ?
                OR t.owner_name LIKE ? OR t.contract_no LIKE ? OR t.drawing_no LIKE ?
                OR p.project_code LIKE ? OR p.name LIKE ? OR t.remarks LIKE ?
            )"""
            params.extend([like] * 9)

        sql += " ORDER BY p.id DESC, t.is_root DESC, t.sort_order ASC, t.id ASC"
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        return {"tasks": [_format_task(r) for r in rows]}
    finally:
        conn.close()


@router.post("")
def create_task(
    body: TaskCreateRequest,
    user: Dict[str, Any] = Depends(require_permission("task.create")),
):
    if body.status not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail=f"无效状态：{body.status}")
    if body.priority not in VALID_PRIORITIES:
        raise HTTPException(status_code=400, detail=f"无效优先级：{body.priority}")

    conn = get_connection()
    try:
        proj = conn.execute("SELECT * FROM projects WHERE id = ?", (body.project_id,)).fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="所属项目不存在")
        proj_dict = dict(proj)

        parent_id = body.parent_id
        if parent_id is None:
            root = conn.execute(
                "SELECT id FROM tasks WHERE project_id = ? AND is_root = 1 LIMIT 1",
                (body.project_id,),
            ).fetchone()
            if root:
                parent_id = root["id"]

        pcode = body.process_code.strip().upper()
        pinfo = None
        if pcode:
            prow = conn.execute("SELECT * FROM process_dictionary WHERE code = ?", (pcode,)).fetchone()
            if prow:
                pinfo = dict(prow)

        process_name = pinfo["name"] if pinfo else ""
        line_code = pinfo["line_code"] if pinfo else ""
        stage_code = pinfo["stage_code"] if pinfo else "S4"
        is_exception = bool(pinfo["is_exception"]) if pinfo else False
        prereq_codes = pinfo["prereq_codes"] if pinfo else ""
        owner_name = body.owner_name.strip() or (pinfo["default_owner"] if pinfo else user["display_name"])

        # Standardized naming (§3.2 / §3.3)
        title = body.title.strip()
        obj_desc = body.object_desc.strip() or proj_dict["name"]
        if not title:
            if is_exception and process_name:
                title = f"【{process_name}】{obj_desc}"
            elif process_name:
                title = f"{obj_desc}{process_name}"
            else:
                raise HTTPException(status_code=400, detail="请填写任务标题或从工序字典选择标准工序")

        allow_override = body.override_gates and has_permission(user, "gate.override")
        gate_result = check_gates(
            conn,
            project_id=body.project_id,
            action="create_task",
            task_data={
                "process_code": pcode,
                "stage_code": stage_code,
                "status": body.status,
                "is_root": False,
                "is_exception": is_exception,
                "drawing_server_path": body.drawing_server_path,
                "description": body.description,
                "remarks": body.remarks,
            },
            override=allow_override,
        )
        if gate_result["blocked"]:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": "触发工序规范卡点限制",
                    "errors": gate_result["errors"],
                    "warnings": gate_result["warnings"],
                    "can_override": has_permission(user, "gate.override"),
                },
            )

        followers = build_followers(
            conn,
            is_root=False,
            process_code=pcode,
            creator_name=user["display_name"],
            owner_name=owner_name,
            project_id=body.project_id,
            is_exception=is_exception,
        )

        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM tasks WHERE project_id = ?",
            (body.project_id,),
        ).fetchone()[0]

        ts = now_iso()
        init_log = f"[{ts} {user['display_name']}] 创建任务（状态：{body.status}）"
        if gate_result["warnings"] and allow_override:
            init_log += " [管理员特批跳过卡点]"

        cur = conn.execute(
            """
            INSERT INTO tasks (
                project_id, parent_id, is_root, title, process_code, process_name,
                line_code, stage_code, owner_name, creator_name, priority, status,
                contract_delivery_date, dept_finish_date, expected_start_date, due_date,
                delivery_qty, contract_no, drawing_no, drawing_server_path,
                description, progress_log, remarks, followers_json, prereq_codes,
                is_exception, sort_order, custom_values_json, created_at, updated_at
            )
            VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                body.project_id,
                parent_id,
                title,
                pcode,
                process_name,
                line_code,
                stage_code,
                owner_name,
                user["display_name"],
                body.priority,
                body.status,
                body.contract_delivery_date.strip() or proj_dict["contract_delivery_date"],
                body.dept_finish_date.strip() or proj_dict["dept_finish_date"],
                body.expected_start_date.strip() or today_iso(),
                body.due_date.strip(),
                body.delivery_qty.strip(),
                body.contract_no.strip() or proj_dict["contract_no"],
                body.drawing_no.strip(),
                body.drawing_server_path.strip() or (proj_dict["drawing_server_path"] if pcode in ("D02", "M06", "O05", "A05") else ""),
                body.description.strip(),
                init_log,
                body.remarks.strip(),
                json.dumps(followers, ensure_ascii=False),
                prereq_codes,
                int(is_exception),
                max_order + 10,
                json.dumps(body.custom_values or {}, ensure_ascii=False),
                ts,
                ts,
            ),
        )
        task_id = cur.lastrowid

        # If exception X01(暂停) or X02(返修), add activity note on project
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, task_id, actor_name, action, detail, created_at)
            VALUES (?, ?, ?, 'create_task', ?, ?)
            """,
            (body.project_id, task_id, user["display_name"], f"新建工序任务：{title}（负责人：{owner_name}）", ts),
        )
        conn.commit()

        row = dict(
            conn.execute(
                """
                SELECT t.*, p.project_code, p.name AS project_name, p.client_short, p.template_type, p.is_archived AS project_archived
                FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?
                """,
                (task_id,),
            ).fetchone()
        )
        return {"task": _format_task(row), "warnings": gate_result["warnings"]}
    finally:
        conn.close()


@router.patch("/{task_id}")
def update_task(
    task_id: int,
    body: TaskUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在")
        existing = dict(row)

        if not can_edit_task(user, existing):
            raise HTTPException(status_code=403, detail="权限不足：您只能编辑自己负责或本线别的任务")

        new_status = body.status if body.status is not None else existing["status"]
        if new_status not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail=f"无效任务状态：{new_status}")
        new_priority = body.priority if body.priority is not None else existing["priority"]
        if new_priority not in VALID_PRIORITIES:
            raise HTTPException(status_code=400, detail=f"无效优先级：{new_priority}")

        allow_override = body.override_gates and has_permission(user, "gate.override")
        gate_data = {
            "process_code": body.process_code if body.process_code is not None else existing["process_code"],
            "stage_code": existing["stage_code"],
            "status": new_status,
            "is_root": existing["is_root"],
            "is_exception": existing["is_exception"],
            "drawing_server_path": body.drawing_server_path if body.drawing_server_path is not None else existing["drawing_server_path"],
            "description": body.description if body.description is not None else existing["description"],
            "remarks": body.remarks if body.remarks is not None else existing["remarks"],
        }
        gate_result = check_gates(
            conn,
            project_id=existing["project_id"],
            action="update_task",
            task_data=gate_data,
            existing_task=existing,
            override=allow_override,
        )
        if gate_result["blocked"]:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": "触发工序规范卡点限制",
                    "errors": gate_result["errors"],
                    "warnings": gate_result["warnings"],
                    "can_override": has_permission(user, "gate.override"),
                },
            )

        ts = now_iso()
        # Append status transition to progress_log (§6)
        progress_log = body.progress_log if body.progress_log is not None else (existing["progress_log"] or "")
        status_changed = new_status != existing["status"]
        note = (body.progress_note or "").strip()
        if status_changed or note:
            line = f"[{ts} {user['display_name']}] "
            if status_changed:
                line += f"{existing['status']} → {new_status}"
                if note:
                    line += f"：{note}"
            else:
                line += note
            progress_log = f"{line}\n{progress_log}".strip() if progress_log else line

        # Auto-set completed_at
        completed_at = body.completed_at if body.completed_at is not None else existing["completed_at"]
        if status_changed and new_status in ("已完成", "已发货") and not completed_at:
            completed_at = today_iso()

        followers_json = (
            json.dumps(body.followers, ensure_ascii=False)
            if body.followers is not None
            else existing["followers_json"]
        )
        custom_json = (
            json.dumps(body.custom_values, ensure_ascii=False)
            if body.custom_values is not None
            else existing["custom_values_json"]
        )

        new_drawing_path = (
            body.drawing_server_path.strip()
            if body.drawing_server_path is not None
            else existing["drawing_server_path"]
        )

        conn.execute(
            """
            UPDATE tasks
            SET title = ?, owner_name = ?, priority = ?, status = ?,
                contract_delivery_date = ?, dept_finish_date = ?,
                expected_start_date = ?, due_date = ?, completed_at = ?,
                delivery_qty = ?, contract_no = ?, drawing_no = ?,
                drawing_server_path = ?, description = ?, progress_log = ?,
                remarks = ?, followers_json = ?, custom_values_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                body.title.strip() if body.title is not None else existing["title"],
                body.owner_name.strip() if body.owner_name is not None else existing["owner_name"],
                new_priority,
                new_status,
                body.contract_delivery_date.strip() if body.contract_delivery_date is not None else existing["contract_delivery_date"],
                body.dept_finish_date.strip() if body.dept_finish_date is not None else existing["dept_finish_date"],
                body.expected_start_date.strip() if body.expected_start_date is not None else existing["expected_start_date"],
                body.due_date.strip() if body.due_date is not None else existing["due_date"],
                completed_at,
                body.delivery_qty.strip() if body.delivery_qty is not None else existing["delivery_qty"],
                body.contract_no.strip() if body.contract_no is not None else existing["contract_no"],
                body.drawing_no.strip() if body.drawing_no is not None else existing["drawing_no"],
                new_drawing_path,
                body.description.strip() if body.description is not None else existing["description"],
                progress_log,
                body.remarks.strip() if body.remarks is not None else existing["remarks"],
                followers_json,
                custom_json,
                ts,
                task_id,
            ),
        )

        # If D02 updates drawing_server_path, propagate to project & S4 tasks without one
        if existing["process_code"] == "D02" and new_drawing_path:
            conn.execute(
                "UPDATE projects SET drawing_server_path = ?, updated_at = ? WHERE id = ?",
                (new_drawing_path, ts, existing["project_id"]),
            )
            conn.execute(
                """
                UPDATE tasks SET drawing_server_path = ?
                WHERE project_id = ? AND process_code IN ('M06', 'O05', 'A05') AND (drawing_server_path = '' OR drawing_server_path IS NULL)
                """,
                (new_drawing_path, existing["project_id"]),
            )

        if status_changed:
            conn.execute(
                """
                INSERT INTO activity_logs (project_id, task_id, actor_name, action, detail, created_at)
                VALUES (?, ?, ?, 'update_task_status', ?, ?)
                """,
                (
                    existing["project_id"],
                    task_id,
                    user["display_name"],
                    f"任务「{existing['title']}」状态：{existing['status']} → {new_status}{('（' + note + '）') if note else ''}",
                    ts,
                ),
            )

        conn.commit()
        updated = dict(
            conn.execute(
                """
                SELECT t.*, p.project_code, p.name AS project_name, p.client_short, p.template_type, p.is_archived AS project_archived
                FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?
                """,
                (task_id,),
            ).fetchone()
        )
        return {"task": _format_task(updated), "warnings": gate_result["warnings"]}
    finally:
        conn.close()


@router.post("/{task_id}/archive")
def archive_task(
    task_id: int,
    body: ArchiveTaskRequest,
    user: Dict[str, Any] = Depends(require_permission("task.archive")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在")
        task = dict(row)
        ts = now_iso()
        conn.execute(
            """
            UPDATE tasks SET is_archived = 1, archived_at = ?, archived_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (ts, user["display_name"], ts, task_id),
        )
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, task_id, actor_name, action, detail, created_at)
            VALUES (?, ?, ?, 'archive_task', ?, ?)
            """,
            (
                task["project_id"],
                task_id,
                user["display_name"],
                f"归档任务「{task['title']}」（不再在主面板显示，关联数据与 NAS 文件保留）",
                ts,
            ),
        )
        conn.commit()
        return {"ok": True, "message": f"任务【{task['title']}】已归档，不再在主面板显示，数据与本地文件均已保留。"}
    finally:
        conn.close()


@router.post("/{task_id}/restore")
def restore_task(
    task_id: int,
    user: Dict[str, Any] = Depends(require_permission("task.archive")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在")
        ts = now_iso()
        conn.execute(
            "UPDATE tasks SET is_archived = 0, archived_at = '', archived_by = '', updated_at = ? WHERE id = ?",
            (ts, task_id),
        )
        conn.commit()
        return {"ok": True, "message": "任务已从归档箱恢复"}
    finally:
        conn.close()


@router.delete("/{task_id}")
def delete_task(
    task_id: int,
    user: Dict[str, Any] = Depends(require_permission("task.delete")),
):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="任务不存在")
        task = dict(row)
        if task["is_root"]:
            raise HTTPException(status_code=400, detail="根任务与项目绑定，如需删除整个项目请在项目设置中删除")
        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        conn.execute(
            """
            INSERT INTO activity_logs (project_id, task_id, actor_name, action, detail, created_at)
            VALUES (?, NULL, ?, 'delete_task', ?, ?)
            """,
            (task["project_id"], user["display_name"], f"删除任务「{task['title']}」", now_iso()),
        )
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


# ---- Excel (.xlsx) Export & Import (WPS 多维表格迁移互通) ----

@router.get("/export-xlsx")
def export_tasks_xlsx(
    project_id: Optional[int] = Query(None),
    archived: int = Query(0),
    user: Dict[str, Any] = Depends(get_current_user),
):
    conn = get_connection()
    try:
        cf_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM custom_fields WHERE entity_type = 'task' ORDER BY sort_order ASC, id ASC"
            ).fetchall()
        ]
        sql = """
            SELECT t.*, p.project_code, p.name AS project_name
            FROM tasks t JOIN projects p ON p.id = t.project_id
            WHERE 1=1
        """
        params: List[Any] = []
        if project_id is not None:
            sql += " AND t.project_id = ?"
            params.append(project_id)
        if archived == 0:
            sql += " AND t.is_archived = 0 AND p.is_archived = 0"
        elif archived == 1:
            sql += " AND (t.is_archived = 1 OR p.is_archived = 1)"
        sql += " ORDER BY p.id DESC, t.is_root DESC, t.sort_order ASC, t.id ASC"
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

        wb = Workbook()
        ws = wb.active
        ws.title = "项目任务管理表"

        base_headers = [
            "所属项目号", "所属项目名", "层级", "标题", "工序编码", "工序名", "线别", "阶段",
            "负责人", "创建者", "优先级", "任务状态", "合同签订的交付时间", "部门报的完成时间",
            "预期开始时间", "截止时间", "完成时间", "交付数量", "合同编号", "图纸编号",
            "图纸服务器路径", "描述", "进展详情", "备注", "关注人",
        ]
        headers = base_headers + [cf["label"] for cf in cf_rows]
        ws.append(headers)

        header_fill = PatternFill(start_color="1E40AF", end_color="1E40AF", fill_type="solid")
        header_font = Font(color="FFFFFF", bold=True)
        for col_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center")

        for r in rows:
            try:
                followers_str = "、".join(json.loads(r.get("followers_json") or "[]"))
            except Exception:
                followers_str = ""
            try:
                cvals = json.loads(r.get("custom_values_json") or "{}")
            except Exception:
                cvals = {}
            line = [
                r["project_code"],
                r["project_name"],
                "根任务" if r["is_root"] else "子任务",
                r["title"],
                r["process_code"],
                r["process_name"],
                r["line_code"],
                r["stage_code"],
                r["owner_name"],
                r["creator_name"],
                r["priority"],
                r["status"],
                r["contract_delivery_date"],
                r["dept_finish_date"],
                r["expected_start_date"],
                r["due_date"],
                r["completed_at"],
                r["delivery_qty"],
                r["contract_no"],
                r["drawing_no"],
                r["drawing_server_path"],
                r["description"],
                r["progress_log"],
                r["remarks"],
                followers_str,
            ]
            for cf in cf_rows:
                val = cvals.get(cf["field_key"], "")
                if isinstance(val, bool):
                    val = "是" if val else "否"
                line.append(val)
            ws.append(line)

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        filename = f"NASProject_tasks_{today_iso()}.xlsx"
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    finally:
        conn.close()


@router.post("/import-xlsx")
async def import_tasks_xlsx(
    project_id: int = Form(...),
    file: UploadFile = File(...),
    user: Dict[str, Any] = Depends(require_permission("task.create")),
):
    content = await file.read()
    try:
        wb = load_workbook(io.BytesIO(content), data_only=True)
        ws = wb.active
    except Exception:
        raise HTTPException(status_code=400, detail="无法解析 Excel 文件，请上传有效的 .xlsx 文件")

    rows_iter = list(ws.iter_rows(values_only=True))
    if len(rows_iter) < 2:
        raise HTTPException(status_code=400, detail="表格中无有效数据行")

    headers = [str(h or "").strip() for h in rows_iter[0]]
    col_idx = {h: i for i, h in enumerate(headers) if h}

    def get_val(row_tuple, *candidates) -> str:
        for c in candidates:
            if c in col_idx:
                v = row_tuple[col_idx[c]]
                if v is not None:
                    s = str(v).strip()
                    if s.endswith(" 00:00:00"):
                        s = s[:10]
                    return s
        return ""

    conn = get_connection()
    try:
        proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="目标项目不存在")
        root = conn.execute(
            "SELECT id FROM tasks WHERE project_id = ? AND is_root = 1 LIMIT 1",
            (project_id,),
        ).fetchone()
        root_id = root["id"] if root else None

        dict_by_code = {}
        dict_by_name = {}
        for r in conn.execute("SELECT * FROM process_dictionary").fetchall():
            d = dict(r)
            dict_by_code[d["code"]] = d
            dict_by_name[d["name"]] = d

        imported = 0
        ts = now_iso()
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM tasks WHERE project_id = ?",
            (project_id,),
        ).fetchone()[0]

        for r_tuple in rows_iter[1:]:
            title = get_val(r_tuple, "标题", "任务名称", "任务标题")
            if not title:
                continue
            level = get_val(r_tuple, "层级")
            if level == "根任务":
                continue

            pcode = get_val(r_tuple, "工序编码").upper()
            pname = get_val(r_tuple, "工序名")
            pinfo = dict_by_code.get(pcode) or dict_by_name.get(pname)
            if not pinfo:
                for dn, dinfo in dict_by_name.items():
                    if title.endswith(dn):
                        pinfo = dinfo
                        break

            final_pcode = pinfo["code"] if pinfo else pcode
            final_pname = pinfo["name"] if pinfo else pname
            line_code = (pinfo["line_code"] if pinfo else get_val(r_tuple, "线别")).upper()
            stage_code = (pinfo["stage_code"] if pinfo else get_val(r_tuple, "阶段")).upper() or "S4"
            owner = get_val(r_tuple, "负责人") or (pinfo["default_owner"] if pinfo else user["display_name"])
            status = get_val(r_tuple, "任务状态", "状态") or "未开始"
            if status not in VALID_STATUSES:
                status = "未开始"
            priority = get_val(r_tuple, "优先级") or "普通"
            if priority not in VALID_PRIORITIES:
                priority = "普通"

            max_order += 10
            followers = build_followers(
                conn,
                is_root=False,
                process_code=final_pcode,
                creator_name=user["display_name"],
                owner_name=owner,
                project_id=project_id,
                is_exception=bool(pinfo["is_exception"]) if pinfo else False,
            )
            conn.execute(
                """
                INSERT INTO tasks (
                    project_id, parent_id, is_root, title, process_code, process_name,
                    line_code, stage_code, owner_name, creator_name, priority, status,
                    contract_delivery_date, dept_finish_date, expected_start_date, due_date,
                    completed_at, delivery_qty, contract_no, drawing_no, drawing_server_path,
                    description, progress_log, remarks, followers_json, prereq_codes,
                    is_exception, sort_order, created_at, updated_at
                )
                VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    root_id,
                    title,
                    final_pcode,
                    final_pname,
                    line_code,
                    stage_code,
                    owner,
                    user["display_name"],
                    priority,
                    status,
                    get_val(r_tuple, "合同签订的交付时间"),
                    get_val(r_tuple, "部门报的完成时间"),
                    get_val(r_tuple, "预期开始时间"),
                    get_val(r_tuple, "截止时间"),
                    get_val(r_tuple, "完成时间"),
                    get_val(r_tuple, "交付数量"),
                    get_val(r_tuple, "合同编号"),
                    get_val(r_tuple, "图纸编号"),
                    get_val(r_tuple, "图纸服务器路径"),
                    get_val(r_tuple, "描述"),
                    get_val(r_tuple, "进展详情"),
                    get_val(r_tuple, "备注"),
                    json.dumps(followers, ensure_ascii=False),
                    pinfo["prereq_codes"] if pinfo else "",
                    int(pinfo["is_exception"]) if pinfo else 0,
                    max_order,
                    ts,
                    ts,
                ),
            )
            imported += 1

        conn.commit()
        return {"ok": True, "imported": imported, "message": f"成功导入 {imported} 条任务记录"}
    finally:
        conn.close()
