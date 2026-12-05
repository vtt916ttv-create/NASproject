import json
import sqlite3
from datetime import datetime
from typing import Any, Dict, List

from backend.config import DEFAULT_NAS_DRAWING_ROOT


def get_settings_map(conn: sqlite3.Connection) -> Dict[str, str]:
    rows = conn.execute("SELECT key, value FROM system_settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def build_default_drawing_path(
    nas_root: str,
    project_code: str,
    prefix: str,
    project_name: str,
) -> str:
    root = (nas_root or DEFAULT_NAS_DRAWING_ROOT).rstrip("\\/")
    year = datetime.now().strftime("%Y")
    pfx = (prefix or "NO").upper()
    return f"{root}\\{year}\\{pfx}项目图纸\\{project_code} {project_name}\\"


def build_root_title(
    project_code: str,
    project_name: str,
    client_short: str = "",
    template_type: str = "B",
) -> str:
    suffix = client_short.strip()
    if not suffix:
        if template_type == "A":
            suffix = "询价"
        elif template_type == "C":
            suffix = "记账"
    if suffix:
        return f"{project_code} {project_name}（{suffix}）"
    return f"{project_code} {project_name}"


def get_template_definitions() -> List[Dict[str, Any]]:
    return [
        {
            "id": "A",
            "name": "模板 A：询价项目",
            "desc": "高频询价流程：三线报价 → 工艺评审(R01) → 三线估价，不进入S3设计投产阶段",
            "default_prefix": "NO",
            "processes": ["M01", "O01", "A01", "R01", "M02", "O02", "A03"],
        },
        {
            "id": "B",
            "name": "模板 B：项目产品（全流程）",
            "desc": "完整产品交付流程：报价 → 评审/核价 → 设计出图与图纸下发(D02★) → 加工装调 → 检验发货",
            "default_prefix": "NO",
            "processes": [
                "M01", "O01", "A01", "R01",
                "M04", "D01", "D02",
                "M06", "O04", "O05", "A05",
                "Q01", "Q02",
            ],
        },
        {
            "id": "C",
            "name": "模板 C：记账项目",
            "desc": "内部记账项目，无合同编号，按实际发生工序建单（默认机加+装调+发货，可自由勾选）",
            "default_prefix": "JZ",
            "processes": ["M06", "A05", "Q02"],
        },
        {
            "id": "D",
            "name": "模板 D：零活 / 其他",
            "desc": "单工序或少量零活子任务，快速建单",
            "default_prefix": "LH",
            "processes": ["M06"],
        },
    ]


def build_followers(
    conn: sqlite3.Connection,
    is_root: bool,
    process_code: str,
    creator_name: str,
    owner_name: str,
    project_id: int,
    is_exception: bool = False,
) -> List[str]:
    settings = get_settings_map(conn)
    try:
        fixed_group = json.loads(settings.get("fixed_followers_json", "[]"))
    except Exception:
        fixed_group = ["阮盛楠", "王滕", "朱鑫", "张和志", "李书宇", "袁丛", "袁丽", "赵明", "车轶", "孙佳雯"]
    try:
        exc_extra = json.loads(settings.get("exception_extra_followers_json", '["于晓令"]'))
    except Exception:
        exc_extra = ["于晓令"]

    result: List[str] = []

    def add_unique(names: List[str]) -> None:
        for n in names:
            n = (n or "").strip()
            if n and n not in result:
                result.append(n)

    if is_exception or (process_code and process_code.startswith("X")):
        add_unique(fixed_group)
        add_unique(exc_extra)
        add_unique([creator_name, owner_name])
        return result

    if is_root:
        add_unique(fixed_group)
        add_unique([creator_name, owner_name])
        return result

    # Regular child task: Creator + Owner
    add_unique([creator_name, owner_name])

    # Cross-line child task (e.g., A05 装配调试 or any task with prereq_codes in another line): add prerequisite owners
    if process_code:
        p_row = conn.execute(
            "SELECT line_code, prereq_codes FROM process_dictionary WHERE code = ?",
            (process_code,),
        ).fetchone()
        if p_row and p_row["prereq_codes"]:
            prereqs = [c.strip() for c in p_row["prereq_codes"].split(",") if c.strip()]
            for pc in prereqs:
                t_row = conn.execute(
                    "SELECT owner_name, line_code FROM tasks WHERE project_id = ? AND process_code = ? AND is_archived = 0 ORDER BY id DESC LIMIT 1",
                    (project_id, pc),
                ).fetchone()
                if t_row:
                    if t_row["line_code"] != p_row["line_code"] or process_code == "A05":
                        add_unique([t_row["owner_name"]])
                else:
                    d_row = conn.execute(
                        "SELECT default_owner, line_code FROM process_dictionary WHERE code = ?",
                        (pc,),
                    ).fetchone()
                    if d_row and (d_row["line_code"] != p_row["line_code"] or process_code == "A05"):
                        add_unique([d_row["default_owner"]])

    return result


def check_gates(
    conn: sqlite3.Connection,
    project_id: int,
    action: str,  # "create_task" | "update_task"
    task_data: Dict[str, Any],
    existing_task: Dict[str, Any] | None = None,
    override: bool = False,
) -> Dict[str, Any]:
    """
    检查《工序固化规范 v1.0》§8 的 4 条卡点规则：
    1. 投产图纸卡点 (gate_1_drawing_mode): M06/O05/A05 创建或进入进行中时，前置 D02 必须已完成且含图纸服务器路径
    2. 评审卡点 (gate_2_review_mode): 创建 S2 核价(M03/O03/A04) 时，前置 R01 工艺评审必须已完成
    3. 交付时间卡点 (gate_3_delivery_mode): 创建 S4 加工装调子任务时，根任务须填合同签订的交付时间（或记账项目填部门报的完成时间）
    4. 状态一致性卡点 (gate_4_status_mode): 任务状态置为 暂停/停止/返修中 时，备注必须填写原因
    """
    settings = get_settings_map(conn)
    errors: List[str] = []
    warnings: List[str] = []

    def emit(mode_key: str, msg: str) -> None:
        mode = settings.get(mode_key, "warn")
        if mode == "off":
            return
        if mode == "strict" and not override:
            errors.append(msg)
        else:
            warnings.append(msg)

    process_code = (task_data.get("process_code") or (existing_task or {}).get("process_code") or "").strip().upper()
    stage_code = (task_data.get("stage_code") or (existing_task or {}).get("stage_code") or "").strip().upper()
    new_status = (task_data.get("status") or (existing_task or {}).get("status") or "未开始").strip()
    is_root = bool(task_data.get("is_root") if "is_root" in task_data else (existing_task or {}).get("is_root", 0))
    is_exception = bool(task_data.get("is_exception") if "is_exception" in task_data else (existing_task or {}).get("is_exception", 0))

    proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()

    # Gate 1: 投产图纸卡点 (M06 / O05 / A05)
    if not is_root and process_code in ("M06", "O05", "A05"):
        should_check_g1 = (action == "create_task") or (
            action == "update_task" and new_status in ("进行中", "外协中", "待发货", "已发货", "已完成")
        )
        if should_check_g1:
            d02 = conn.execute(
                "SELECT status, drawing_server_path, description FROM tasks WHERE project_id = ? AND process_code = 'D02' AND is_archived = 0 ORDER BY id DESC LIMIT 1",
                (project_id,),
            ).fetchone()
            drawing_path = (
                task_data.get("drawing_server_path")
                or (existing_task or {}).get("drawing_server_path")
                or (d02["drawing_server_path"] if d02 else "")
                or (proj["drawing_server_path"] if proj else "")
                or ""
            ).strip()
            desc_text = (task_data.get("description") or (existing_task or {}).get("description") or "").strip()
            has_path = bool(drawing_path) or ("\\\\" in desc_text) or ("192.168." in desc_text)

            if d02 and d02["status"] != "已完成":
                emit("gate_1_drawing_mode", f"【卡点1·投产图纸】前置工序 D02(图纸下发) 尚未完成（当前：{d02['status']}），{process_code} 不应流转进入加工装调。")
            if not has_path:
                emit("gate_1_drawing_mode", f"【卡点1·投产图纸】{process_code} 缺少「图纸服务器路径」，请先完成 D02 图纸下发并填写 NAS 图纸路径。")

    # Gate 2: 评审卡点 (M03 / O03 / A04 核价)
    if not is_root and action == "create_task" and process_code in ("M03", "O03", "A04"):
        r01 = conn.execute(
            "SELECT status FROM tasks WHERE project_id = ? AND process_code = 'R01' AND is_archived = 0 ORDER BY id DESC LIMIT 1",
            (project_id,),
        ).fetchone()
        if not r01:
            emit("gate_2_review_mode", f"【卡点2·工艺评审】尚未建立 R01(工艺评审) 工序，规范要求评审通过后再进入核价({process_code})。")
        elif r01["status"] != "已完成":
            emit("gate_2_review_mode", f"【卡点2·工艺评审】前置 R01(工艺评审) 尚未完成（当前：{r01['status']}），不得进入核价({process_code})。")

    # Gate 3: 交付时间卡点 (S4 加工装调子任务)
    if not is_root and not is_exception and action == "create_task" and stage_code == "S4":
        root_task = conn.execute(
            "SELECT contract_delivery_date, dept_finish_date FROM tasks WHERE project_id = ? AND is_root = 1 LIMIT 1",
            (project_id,),
        ).fetchone()
        template_type = proj["template_type"] if proj else "B"
        contract_dt = (
            (root_task["contract_delivery_date"] if root_task else "")
            or (proj["contract_delivery_date"] if proj else "")
            or ""
        ).strip()
        dept_dt = (
            (root_task["dept_finish_date"] if root_task else "")
            or (proj["dept_finish_date"] if proj else "")
            or ""
        ).strip()

        if template_type == "C":
            if not (contract_dt or dept_dt):
                emit("gate_3_delivery_mode", "【卡点3·交付时间】记账项目尚未填写「部门报的完成时间」，规范要求填写后再创建 S4 加工工序。")
        else:
            if not contract_dt:
                emit("gate_3_delivery_mode", "【卡点3·交付时间】项目尚未填写权威「合同签订的交付时间」，规范要求填写后再创建 S4 加工工序。")

    # Gate 4: 状态一致性卡点 (暂停 / 停止 / 返修中 必须填备注)
    if new_status in ("暂停", "停止", "返修中"):
        remarks = (
            task_data.get("remarks")
            if "remarks" in task_data
            else (existing_task or {}).get("remarks", "")
        )
        if not (remarks or "").strip():
            emit("gate_4_status_mode", f"【卡点4·状态一致性】状态变更为「{new_status}」时，必须在「备注」中同步填写原因与日期。")

    # D02 completion check: must have drawing server path
    if process_code == "D02" and new_status == "已完成":
        d_path = (
            task_data.get("drawing_server_path")
            if "drawing_server_path" in task_data
            else (existing_task or {}).get("drawing_server_path", "")
        )
        desc = (
            task_data.get("description")
            if "description" in task_data
            else (existing_task or {}).get("description", "")
        )
        if not (d_path or "").strip() and "\\\\" not in (desc or ""):
            emit("gate_1_drawing_mode", "【D02图纸下发】标记完成前必须填写「图纸服务器路径」。")

    return {
        "blocked": len(errors) > 0,
        "errors": errors,
        "warnings": warnings,
    }
