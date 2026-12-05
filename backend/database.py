import hashlib
import json
import os
import secrets
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, List

from backend.config import DB_DIR, DB_PATH, DEFAULT_NAS_DRAWING_ROOT, PROJECTS_DIR, ROLE_PERMISSIONS


def hash_password(password: str, salt: str | None = None) -> str:
    if salt is None:
        salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, hex_digest = stored_hash.split("$", 1)
    except ValueError:
        return False
    expected = hash_password(password, salt)
    return secrets.compare_digest(expected, stored_hash)


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def today_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def current_iso_week() -> str:
    iso = datetime.now().isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def week_date_range(iso_week: str | None = None) -> tuple[str, str]:
    if iso_week:
        parts = iso_week.split("-W")
        year = int(parts[0])
        week = int(parts[1])
        monday = datetime.fromisocalendar(year, week, 1)
    else:
        iso = datetime.now().isocalendar()
        monday = datetime.fromisocalendar(iso.year, iso.week, 1)
    sunday = monday + timedelta(days=6)
    return monday.strftime("%Y-%m-%d"), sunday.strftime("%Y-%m-%d")


def get_connection() -> sqlite3.Connection:
    DB_DIR.mkdir(parents=True, exist_ok=True)
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def dict_from_row(row: sqlite3.Row | None) -> Dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)


def init_db() -> None:
    conn = get_connection()
    try:
        cur = conn.cursor()

        # 1. Users & RBAC
        cur.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'member',
                line_code TEXT DEFAULT '',
                title TEXT DEFAULT '',
                permissions_json TEXT DEFAULT '[]',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )
        """)

        # 2. System Settings
        cur.execute("""
            CREATE TABLE IF NOT EXISTS system_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # 3. Process Dictionary (工序字典)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS process_dictionary (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                line_code TEXT NOT NULL,
                stage_code TEXT NOT NULL,
                default_owner TEXT NOT NULL,
                prereq_codes TEXT DEFAULT '',
                deliverable TEXT DEFAULT '',
                required_fields TEXT DEFAULT '',
                is_gate INTEGER NOT NULL DEFAULT 0,
                is_exception INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 100,
                frequency INTEGER NOT NULL DEFAULT 0,
                notes TEXT DEFAULT ''
            )
        """)

        # 4. Projects (项目主数据 & NAS文件夹绑定)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_code TEXT UNIQUE NOT NULL,
                prefix TEXT NOT NULL DEFAULT 'NO',
                name TEXT NOT NULL,
                client_short TEXT DEFAULT '',
                template_type TEXT NOT NULL DEFAULT 'B',
                manager_name TEXT DEFAULT '王滕',
                creator_name TEXT DEFAULT '阮盛楠',
                contract_no TEXT DEFAULT '',
                contract_delivery_date TEXT DEFAULT '',
                dept_finish_date TEXT DEFAULT '',
                drawing_server_path TEXT DEFAULT '',
                folder_name TEXT UNIQUE NOT NULL,
                status TEXT NOT NULL DEFAULT '进行中',
                priority TEXT NOT NULL DEFAULT '普通',
                description TEXT DEFAULT '',
                last_log_week TEXT DEFAULT '',
                last_log_updated_at TEXT DEFAULT '',
                is_archived INTEGER NOT NULL DEFAULT 0,
                archived_at TEXT DEFAULT '',
                archived_by TEXT DEFAULT '',
                custom_values_json TEXT DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # 5. Tasks (根任务与工序子任务 — 对应 Data 表 24 有效字段 + 扩展字段)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                parent_id INTEGER DEFAULT NULL,
                is_root INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL,
                process_code TEXT DEFAULT '',
                process_name TEXT DEFAULT '',
                line_code TEXT DEFAULT '',
                stage_code TEXT DEFAULT '',
                owner_name TEXT NOT NULL,
                creator_name TEXT NOT NULL,
                priority TEXT NOT NULL DEFAULT '普通',
                status TEXT NOT NULL DEFAULT '未开始',
                contract_delivery_date TEXT DEFAULT '',
                dept_finish_date TEXT DEFAULT '',
                expected_start_date TEXT DEFAULT '',
                due_date TEXT DEFAULT '',
                completed_at TEXT DEFAULT '',
                delivery_qty TEXT DEFAULT '',
                contract_no TEXT DEFAULT '',
                drawing_no TEXT DEFAULT '',
                drawing_server_path TEXT DEFAULT '',
                description TEXT DEFAULT '',
                progress_log TEXT DEFAULT '',
                remarks TEXT DEFAULT '',
                followers_json TEXT DEFAULT '[]',
                prereq_codes TEXT DEFAULT '',
                is_exception INTEGER NOT NULL DEFAULT 0,
                is_archived INTEGER NOT NULL DEFAULT 0,
                archived_at TEXT DEFAULT '',
                archived_by TEXT DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                custom_values_json TEXT DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (parent_id) REFERENCES tasks(id) ON DELETE CASCADE
            )
        """)

        # 6. Custom Fields (数据表扩展字段)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS custom_fields (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entity_type TEXT NOT NULL DEFAULT 'task',
                field_key TEXT UNIQUE NOT NULL,
                label TEXT NOT NULL,
                field_type TEXT NOT NULL DEFAULT 'text',
                options_json TEXT DEFAULT '[]',
                show_in_table INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 100,
                created_at TEXT NOT NULL
            )
        """)

        # 7. Weekly Markdown Log History (每周更新历史记录)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS weekly_log_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                iso_week TEXT NOT NULL,
                editor_name TEXT NOT NULL,
                summary TEXT DEFAULT '',
                content_snapshot TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
        """)

        # 8. Audit / Activity Log
        cur.execute("""
            CREATE TABLE IF NOT EXISTS activity_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER DEFAULT NULL,
                task_id INTEGER DEFAULT NULL,
                actor_name TEXT NOT NULL,
                action TEXT NOT NULL,
                detail TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
        """)

        # Indexes
        cur.execute("CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(is_archived)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_projects_archived ON projects(is_archived)")

        _seed_defaults(cur)
        conn.commit()
    finally:
        conn.close()


def _seed_defaults(cur: sqlite3.Cursor) -> None:
    ts = now_iso()

    # Seed System Settings
    default_settings = {
        "nas_drawing_root": DEFAULT_NAS_DRAWING_ROOT,
        "gate_1_drawing_mode": "warn",      # strict | warn | off (按 §10 渐进落地，可一键切 strict)
        "gate_2_review_mode": "warn",
        "gate_3_delivery_mode": "warn",
        "gate_4_status_mode": "strict",
        "fixed_followers_json": json.dumps(
            ["阮盛楠", "王滕", "朱鑫", "张和志", "李书宇", "袁丛", "袁丽", "赵明", "车轶", "孙佳雯"],
            ensure_ascii=False,
        ),
        "exception_extra_followers_json": json.dumps(["于晓令"], ensure_ascii=False),
        "site_title": "NASProject · 工序与项目管理平台",
    }
    for k, v in default_settings.items():
        cur.execute(
            "INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)",
            (k, v, ts),
        )

    # Seed Users (if empty)
    cur.execute("SELECT COUNT(*) FROM users")
    if cur.fetchone()[0] == 0:
        default_pw = hash_password("123456")
        seed_users = [
            ("admin", "系统管理员", "admin", "", "管理员"),
            ("wangteng", "王滕", "coordinator", "R", "项目统筹 / 评审召集"),
            ("ruanshengnan", "阮盛楠", "coordinator", "X", "综合建单 / 异常处理"),
            ("zhuxin", "朱鑫", "line_lead", "M", "机械线主责"),
            ("zhanghezhi", "张和志", "line_lead", "O", "光学线主责"),
            ("lishuyu", "李书宇", "line_lead", "A", "装配线主责"),
            ("yuancong", "袁丛", "line_lead", "D", "图纸线-出图"),
            ("yuanli", "袁丽", "line_lead", "D", "图纸线-下发与播报"),
            ("zhaoming", "赵明", "line_lead", "Q", "检验发货线主责"),
            ("cheyi", "车轶", "line_lead", "P", "采购外协线主责"),
            ("yuxiaoling", "于晓令", "member", "", "项目督办 / 异常关注"),
            ("sunjiawen", "孙佳雯", "member", "", "项目成员"),
            ("viewer", "访客账号", "viewer", "", "只读查看"),
        ]
        for uname, dname, role, line_code, title in seed_users:
            perms = json.dumps(ROLE_PERMISSIONS.get(role, []), ensure_ascii=False)
            cur.execute(
                """
                INSERT INTO users (username, display_name, password_hash, role, line_code, title, permissions_json, is_active, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                """,
                (uname, dname, default_pw, role, line_code, title, perms, ts),
            )

    # Seed Process Dictionary (工序固化规范 v1.0)
    cur.execute("SELECT COUNT(*) FROM process_dictionary")
    if cur.fetchone()[0] == 0:
        processes = [
            # S1 报价
            ("M01", "机械报价", "M", "S1", "朱鑫", "", "机械报价单", "交付数量,预期开始时间", 0, 0, 10, 55, ""),
            ("O01", "光学报价", "O", "S1", "张和志", "", "光学报价单", "交付数量,预期开始时间", 0, 0, 11, 35, ""),
            ("A01", "装配报价", "A", "S1", "李书宇", "", "装配报价单", "交付数量,预期开始时间", 0, 0, 12, 18, "与A02并列，按需选择"),
            ("A02", "装调报价", "A", "S1", "李书宇", "", "装调报价单", "交付数量,预期开始时间", 0, 0, 13, 8, "与A01并列，按需选择"),
            # 评审线 (S1->S2)
            ("R01", "工艺评审", "R", "S2", "王滕", "M01,O01,A01", "评审纪要", "描述(评审结论)", 1, 0, 19, 2, "三线报价齐备后必做质量卡点"),
            # S2 估价核价
            ("M02", "机械估价", "M", "S2", "朱鑫", "M01", "机械成本估算", "交付数量", 0, 0, 20, 6, ""),
            ("O02", "光学估价", "O", "S2", "张和志", "O01", "光学成本估算", "交付数量", 0, 0, 21, 6, ""),
            ("A03", "装配估价", "A", "S2", "李书宇", "A01", "装配成本估算", "交付数量", 0, 0, 22, 6, ""),
            ("M03", "机械核价", "M", "S2", "朱鑫", "M02,R01", "核定机械价", "合同编号", 0, 0, 23, 3, ""),
            ("O03", "光学核价", "O", "S2", "张和志", "O02,R01", "核定光学价", "合同编号", 0, 0, 24, 3, ""),
            ("A04", "装配核价", "A", "S2", "李书宇", "A03,R01", "核定装配价", "合同编号", 0, 0, 25, 3, ""),
            # S3 设计出图
            ("M04", "机械设计", "M", "S3", "朱鑫", "", "设计方案/三维模型", "预期开始时间", 0, 0, 30, 4, ""),
            ("D01", "加工图纸出图", "D", "S3", "袁丛", "M04", "询价版图纸", "图纸编号", 0, 0, 31, 9, ""),
            ("D02", "图纸下发", "D", "S3", "袁丽", "D01", "投产版图纸", "图纸服务器路径,图纸编号", 1, 0, 32, 6, "强制卡点：必须填写图纸服务器路径"),
            ("M05", "机械加工用图纸修改", "M", "S3", "朱鑫", "D02", "修订版图纸", "图纸编号", 0, 0, 33, 5, ""),
            # S4 加工装调
            ("M06", "机械加工", "M", "S4", "朱鑫", "D02", "机械加工件", "交付数量,截止时间", 1, 0, 40, 93, "卡点：前置D02完成且含图纸路径"),
            ("O04", "光学采购", "O", "S4", "张和志", "O01", "采购订单/周期", "预期开始时间", 0, 0, 41, 4, ""),
            ("O05", "光学加工", "O", "S4", "张和志", "D02,O04", "光学加工件", "交付数量,截止时间", 1, 0, 42, 57, "卡点：前置D02完成且含图纸路径"),
            ("A05", "装配调试", "A", "S4", "李书宇", "D02,M06,O05", "整机/组件", "交付数量,截止时间", 1, 0, 43, 71, "卡点：M06与O05汇合后装调"),
            # 采购外协线
            ("P01", "外协加工", "P", "S4", "车轶", "", "外协合同/交期", "备注(外协原因与风险)", 0, 0, 44, 24, "本线产能不足或工艺超能力时触发"),
            # S5 检验发货
            ("Q01", "检验", "Q", "S5", "赵明", "A05", "检验记录", "交付数量", 0, 0, 50, 43, ""),
            ("Q02", "发货", "Q", "S5", "赵明", "Q01", "发货单", "交付数量,合同编号", 0, 0, 51, 40, ""),
            # X 异常处理线
            ("X01", "暂停", "X", "S4", "阮盛楠", "", "暂停说明", "备注(暂停原因、日期、恢复条件)", 0, 1, 90, 18, "客户通知暂停，挂根任务下不改主工序状态"),
            ("X02", "返修", "X", "S4", "阮盛楠", "Q01", "返修记录", "备注(返修原因、返修数量)", 0, 1, 91, 13, "Q01检验不合格触发，默认可改原工序负责人"),
            ("X03", "加急", "X", "S4", "阮盛楠", "", "加急通知", "优先级(紧急/非常紧急),备注(加急原因)", 0, 1, 92, 4, "客户要求加急"),
            ("X04", "对账争议", "X", "S5", "王滕", "", "对账沟通记录", "备注(争议内容与沟通记录)", 0, 1, 93, 1, "对账单异议处理"),
        ]
        cur.executemany(
            """
            INSERT INTO process_dictionary
            (code, name, line_code, stage_code, default_owner, prereq_codes, deliverable, required_fields, is_gate, is_exception, sort_order, frequency, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            processes,
        )
