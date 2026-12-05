import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("DATA_DIR", str(BASE_DIR / "nas_data"))).resolve()
DB_DIR = DATA_DIR / "db"
DB_PATH = DB_DIR / "nasproject.db"
PROJECTS_DIR = DATA_DIR / "projects"
FRONTEND_DIR = BASE_DIR / "frontend"

SECRET_KEY = os.environ.get("SECRET_KEY", "nasproject-dev-secret-change-in-prod-2026")
SESSION_COOKIE_NAME = "nasproject_session"
SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 14  # 14 days

DEFAULT_NAS_DRAWING_ROOT = os.environ.get(
    "DEFAULT_NAS_DRAWING_ROOT",
    r"\\192.168.6.69\综合部询价、投产版图纸",
)

# Controlled task statuses (工序固化规范 v1.0 §6)
VALID_STATUSES = [
    "未开始",
    "设计中",
    "进行中",
    "外协中",
    "待发货",
    "已发货",
    "返修中",
    "暂停",
    "停止",
    "已完成",
]

VALID_PRIORITIES = ["低", "普通", "高", "紧急", "非常紧急"]

VALID_PROJECT_PREFIXES = ["NO", "JZ", "LH", "GKHC", "ZY"]

VALID_STAGES = [
    {"code": "S1", "name": "报价", "desc": "客户询价/合同到位，三线报价齐备"},
    {"code": "S2", "name": "估价核价", "desc": "估价与核价通过，可投产"},
    {"code": "S3", "name": "设计出图", "desc": "设计方案与投产版图纸下发"},
    {"code": "S4", "name": "加工装调", "desc": "投产版图纸下发（强制卡点）后加工装调"},
    {"code": "S5", "name": "检验发货", "desc": "检验通过并发货"},
    {"code": "S6", "name": "归档", "desc": "项目完成或终止归档"},
]

VALID_LINES = [
    {"code": "M", "name": "机械线", "lead": "朱鑫", "backup": "袁丛"},
    {"code": "O", "name": "光学线", "lead": "张和志", "backup": "车轶"},
    {"code": "A", "name": "装配线", "lead": "李书宇", "backup": ""},
    {"code": "D", "name": "图纸线", "lead": "袁丛/袁丽", "backup": ""},
    {"code": "Q", "name": "检验发货线", "lead": "赵明", "backup": ""},
    {"code": "P", "name": "采购外协线", "lead": "车轶", "backup": ""},
    {"code": "R", "name": "评审线", "lead": "王滕", "backup": ""},
    {"code": "X", "name": "异常处理", "lead": "阮盛楠", "backup": ""},
]

# RBAC default permission sets
ROLE_PERMISSIONS = {
    "admin": [
        "project.view",
        "project.create",
        "project.edit",
        "project.archive",
        "project.delete",
        "task.view",
        "task.create",
        "task.edit_all",
        "task.edit_own",
        "task.archive",
        "task.delete",
        "log.edit",
        "file.upload",
        "file.delete",
        "dict.manage",
        "fields.manage",
        "users.manage",
        "settings.manage",
        "gate.override",
    ],
    "coordinator": [
        "project.view",
        "project.create",
        "project.edit",
        "project.archive",
        "project.delete",
        "task.view",
        "task.create",
        "task.edit_all",
        "task.edit_own",
        "task.archive",
        "task.delete",
        "log.edit",
        "file.upload",
        "file.delete",
        "dict.manage",
        "fields.manage",
        "gate.override",
    ],
    "line_lead": [
        "project.view",
        "project.edit",
        "task.view",
        "task.create",
        "task.edit_line",
        "task.edit_own",
        "log.edit",
        "file.upload",
    ],
    "member": [
        "project.view",
        "task.view",
        "task.edit_own",
        "log.edit",
        "file.upload",
    ],
    "viewer": [
        "project.view",
        "task.view",
    ],
}

ALLOWED_IMAGE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"
}

MAX_UPLOAD_SIZE_MB = 200
