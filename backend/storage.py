import os
import re
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

from backend.config import ALLOWED_IMAGE_EXTENSIONS, PROJECTS_DIR
from backend.database import current_iso_week, now_iso, week_date_range


def sanitize_filename(name: str, max_len: int = 80) -> str:
    # Remove path separators, whitespace, parentheses/brackets (so Markdown links never break), and illegal NAS chars
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t\s()\[\]]+', "_", (name or "").strip())
    cleaned = re.sub(r"\.{2,}", "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned)
    cleaned = cleaned.strip(" ._")
    if not cleaned:
        cleaned = "untitled"
    return cleaned[:max_len]


def _ensure_within_projects_dir(target: Path) -> Path:
    base = PROJECTS_DIR.resolve()
    resolved = target.resolve()
    if resolved == base or base not in resolved.parents:
        raise ValueError("非法路径访问：目标不在 NAS 项目目录内")
    return resolved


def get_project_dir(folder_name: str) -> Path:
    if not folder_name or "/" in folder_name or "\\" in folder_name or ".." in folder_name:
        raise ValueError("非法的项目文件夹名称")
    return _ensure_within_projects_dir(PROJECTS_DIR / folder_name)


def build_weekly_section_template(iso_week: str | None = None) -> str:
    wk = iso_week or current_iso_week()
    start_d, end_d = week_date_range(wk)
    return (
        f"\n## {wk}（{start_d} ~ {end_d}）\n\n"
        f"- **本周进展**：\n"
        f"  - \n"
        f"- **现场照片与过程记录**：\n"
        f"  <!-- 点击上方「上传图片」可自动插入图片，图片在记录中直接显示 -->\n"
        f"- **文档与图纸超链接**：\n"
        f"  <!-- 点击上方「上传文档」或「插入NAS路径」添加附件链接 -->\n"
        f"- **风险 / 异常 / 下周计划**：\n"
        f"  - \n"
    )


def create_project_folder(
    project_code: str,
    project_name: str,
    client_short: str = "",
    template_type: str = "B",
    manager_name: str = "王滕",
    drawing_server_path: str = "",
) -> str:
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    safe_code = sanitize_filename(project_code, max_len=30)
    safe_name = sanitize_filename(project_name, max_len=50)
    base_folder = f"{safe_code}_{safe_name}"
    folder_name = base_folder
    counter = 1
    while (PROJECTS_DIR / folder_name).exists():
        folder_name = f"{base_folder}_{counter}"
        counter += 1

    proj_dir = get_project_dir(folder_name)
    (proj_dir / "images").mkdir(parents=True, exist_ok=True)
    (proj_dir / "files").mkdir(parents=True, exist_ok=True)

    wk = current_iso_week()
    created_at = now_iso()
    md_path = proj_dir / "项目记录.md"

    initial_md = (
        f"# {project_code} {project_name}\n\n"
        f"> **客户/简称**：{client_short or '—'} | "
        f"**模板类型**：模板 {template_type} | "
        f"**项目统筹**：{manager_name} | "
        f"**建档时间**：{created_at}\n"
        f"> **NAS 本地目录**：`projects/{folder_name}/`\n"
    )
    if drawing_server_path:
        initial_md += f"> **图纸服务器路径**：`{drawing_server_path}`\n"

    initial_md += "\n---\n"
    initial_md += build_weekly_section_template(wk)

    md_path.write_text(initial_md, encoding="utf-8")
    return folder_name


def delete_project_folder(folder_name: str) -> bool:
    proj_dir = get_project_dir(folder_name)
    if proj_dir.exists() and proj_dir.is_dir():
        shutil.rmtree(proj_dir)
        return True
    return False


def ensure_project_structure(folder_name: str, project_code: str = "", project_name: str = "") -> Path:
    proj_dir = get_project_dir(folder_name)
    (proj_dir / "images").mkdir(parents=True, exist_ok=True)
    (proj_dir / "files").mkdir(parents=True, exist_ok=True)
    md_path = proj_dir / "项目记录.md"
    if not md_path.exists():
        md_path.write_text(
            f"# {project_code} {project_name}\n\n---\n{build_weekly_section_template()}",
            encoding="utf-8",
        )
    return proj_dir


def read_project_markdown(folder_name: str, project_code: str = "", project_name: str = "") -> str:
    proj_dir = ensure_project_structure(folder_name, project_code, project_name)
    md_path = proj_dir / "项目记录.md"
    return md_path.read_text(encoding="utf-8")


def write_project_markdown(folder_name: str, content: str) -> None:
    proj_dir = ensure_project_structure(folder_name)
    md_path = proj_dir / "项目记录.md"
    tmp_path = proj_dir / ".项目记录.md.tmp"
    tmp_path.write_text(content, encoding="utf-8")
    os.replace(tmp_path, md_path)


def save_project_asset(
    folder_name: str,
    category: str,
    original_filename: str,
    content_bytes: bytes,
) -> Dict[str, Any]:
    if category not in ("images", "files"):
        raise ValueError("category 必须为 images 或 files")

    proj_dir = ensure_project_structure(folder_name)
    orig = Path(original_filename or "file")
    ext = orig.suffix.lower()
    stem = sanitize_filename(orig.stem, max_len=60)

    if category == "images" and ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise ValueError(f"不支持的图片格式：{ext or '无后缀'}（支持 png/jpg/jpeg/gif/webp/bmp/svg）")

    wk = current_iso_week().replace("-", "")
    ts = datetime.now().strftime("%H%M%S")
    final_name = f"{wk}_{ts}_{stem}{ext}"
    target_dir = proj_dir / category
    target_path = _ensure_within_projects_dir(target_dir / final_name)

    counter = 1
    while target_path.exists():
        final_name = f"{wk}_{ts}_{counter}_{stem}{ext}"
        target_path = _ensure_within_projects_dir(target_dir / final_name)
        counter += 1

    target_path.write_bytes(content_bytes)

    rel_md_path = f"./{category}/{final_name}"
    display_label = f"{stem}{ext}"
    if category == "images":
        markdown_snippet = f"![{display_label}]({rel_md_path})"
    else:
        markdown_snippet = f"[📄 {display_label}]({rel_md_path})"

    return {
        "category": category,
        "filename": final_name,
        "display_name": display_label,
        "size": len(content_bytes),
        "rel_md_path": rel_md_path,
        "markdown_snippet": markdown_snippet,
        "nas_relative_path": f"projects/{folder_name}/{category}/{final_name}",
        "modified_at": now_iso(),
    }


def list_project_assets(folder_name: str, project_id: int) -> Dict[str, Any]:
    proj_dir = ensure_project_structure(folder_name)
    result: Dict[str, List[Dict[str, Any]]] = {"images": [], "files": []}

    for cat in ("images", "files"):
        cat_dir = proj_dir / cat
        if not cat_dir.exists():
            continue
        entries = []
        for item in cat_dir.iterdir():
            if not item.is_file() or item.name.startswith("."):
                continue
            stat = item.stat()
            entries.append({
                "category": cat,
                "filename": item.name,
                "size": stat.st_size,
                "modified_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                "rel_md_path": f"./{cat}/{item.name}",
                "url": f"/api/projects/{project_id}/assets/{cat}/{item.name}",
                "nas_relative_path": f"projects/{folder_name}/{cat}/{item.name}",
            })
        entries.sort(key=lambda x: x["modified_at"], reverse=True)
        result[cat] = entries

    md_path = proj_dir / "项目记录.md"
    md_stat = md_path.stat() if md_path.exists() else None
    return {
        "folder_name": folder_name,
        "nas_folder_path": f"projects/{folder_name}/",
        "markdown_file": {
            "filename": "项目记录.md",
            "size": md_stat.st_size if md_stat else 0,
            "modified_at": datetime.fromtimestamp(md_stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S") if md_stat else "",
        },
        "images": result["images"],
        "files": result["files"],
    }


def resolve_asset_path(folder_name: str, category: str, filename: str) -> Path:
    if category not in ("images", "files"):
        raise ValueError("非法分类")
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        raise ValueError("非法文件名")
    proj_dir = get_project_dir(folder_name)
    target = _ensure_within_projects_dir(proj_dir / category / filename)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError("文件不存在")
    return target


def delete_project_asset(folder_name: str, category: str, filename: str) -> bool:
    target = resolve_asset_path(folder_name, category, filename)
    target.unlink()
    return True
