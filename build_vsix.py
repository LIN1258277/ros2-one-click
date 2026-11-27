#!/usr/bin/env python3
"""把本扩展打包成 .vsix（不依赖 node / npm / vsce）。

.vsix 本质是一个 zip，结构：
    extension.vsixmanifest      # 扩展身份、引擎版本、资产清单
    [Content_Types].xml         # OPC 内容类型声明
    extension/                  # 扩展本体

用法： python3 build_vsix.py
输出： dist/<publisher>.<name>-<version>.vsix
"""

import json
import os
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

SRC = Path(__file__).resolve().parent
DIST = SRC / "dist"

# 不打进包里的目录 / 文件
IGNORE_DIRS = {".vscode", "node_modules", "dist", "__pycache__", ".git", "test"}
IGNORE_FILES = {"COLCON_IGNORE", "install.sh", ".vscodeignore", "build_vsix.py", "PUBLISHING.md"}

# 需要声明的 content-type
CONTENT_TYPES = {
    ".json": "application/json",
    ".js": "application/javascript",
    ".svg": "image/svg+xml",
    ".md": "text/markdown",
    ".png": "image/png",
    ".xml": "text/xml",
}


def collect_files():
    """收集要打包的文件，返回相对 SRC 的路径列表。"""
    result = []
    for root, dirs, names in os.walk(SRC):
        dirs[:] = [
            d for d in dirs if d not in IGNORE_DIRS and not d.startswith(".")
        ]
        for name in names:
            if name in IGNORE_FILES or name.endswith(".vsix"):
                continue
            full = Path(root) / name
            result.append(full.relative_to(SRC).as_posix())
    return sorted(result)


def build_manifest(pkg):
    publisher = pkg["publisher"]
    name = pkg["name"]
    version = pkg["version"]
    display = escape(pkg.get("displayName", name))
    desc = escape(pkg.get("description", ""))
    engine = pkg.get("engines", {}).get("vscode", "*")
    tags = ",".join(pkg.get("keywords", []))
    categories = ",".join(pkg.get("categories", ["Other"]))

    return f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{escape(name)}" Version="{escape(version)}" Publisher="{escape(publisher)}" />
    <DisplayName>{display}</DisplayName>
    <Description xml:space="preserve">{desc}</Description>
    <Tags>{escape(tags)}</Tags>
    <Categories>{escape(categories)}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{escape(engine)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
"""


def build_content_types(files):
    exts = sorted({Path(f).suffix for f in files if Path(f).suffix})
    # OPC 规范里 Extension 属性不带前导点
    lines = []
    for ext in exts:
        content_type = CONTENT_TYPES.get(ext, "application/octet-stream")
        lines.append(f'  <Default Extension="{ext[1:]}" ContentType="{content_type}"/>')
    defaults = "\n".join(lines)
    return f"""<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
{defaults}
  <Default Extension="" ContentType="application/octet-stream"/>
  <Override PartName="/extension.vsixmanifest" ContentType="text/xml"/>
</Types>
"""


def verify(vsix_path, pkg, files):
    """按 VS Code 安装时的解析方式做一次自检，返回问题列表。"""
    import xml.etree.ElementTree as ET

    V = "{http://schemas.microsoft.com/developer/vsx-schema/2011}"
    CT_NS = "{http://schemas.openxmlformats.org/package/2006/content-types}"
    problems = []

    with zipfile.ZipFile(vsix_path) as zf:
        names = zf.namelist()

        for name in names:
            if name.startswith("/") or ".." in Path(name).parts:
                problems.append(f"非法路径: {name}")

        for required in ("[Content_Types].xml", "extension.vsixmanifest"):
            if required not in names:
                problems.append(f"缺少 {required}")

        manifest = None
        try:
            manifest = ET.fromstring(zf.read("extension.vsixmanifest"))
        except Exception as exc:
            problems.append(f"extension.vsixmanifest 解析失败: {exc}")

        content_types = None
        try:
            content_types = ET.fromstring(zf.read("[Content_Types].xml"))
        except Exception as exc:
            problems.append(f"[Content_Types].xml 解析失败: {exc}")

        if manifest is not None:
            identity = manifest.find(f".//{V}Identity")
            if identity is None:
                problems.append("manifest 缺少 Identity 节点")
            else:
                for attr, expected in (
                    ("Id", pkg["name"]),
                    ("Publisher", pkg["publisher"]),
                    ("Version", pkg["version"]),
                ):
                    actual = identity.get(attr)
                    if actual != expected:
                        problems.append(f"Identity.{attr} = {actual!r}，应为 {expected!r}")

            for asset in manifest.findall(f".//{V}Asset"):
                path = asset.get("Path")
                if path and path not in names:
                    problems.append(f"Asset 指向的文件不存在: {path}")

        if content_types is not None:
            declared = {
                node.get("Extension")
                for node in content_types.findall(f"{CT_NS}Default")
            }
            for rel in files:
                ext = Path(rel).suffix.lstrip(".")
                if ext and ext not in declared:
                    problems.append(f"content-type 未声明扩展名: .{ext}")

    return problems


def main():
    pkg = json.loads((SRC / "package.json").read_text(encoding="utf-8"))
    files = collect_files()

    if "package.json" not in files:
        print("错误：package.json 不在打包列表里", file=sys.stderr)
        return 1

    DIST.mkdir(exist_ok=True)
    out = DIST / f"{pkg['publisher']}.{pkg['name']}-{pkg['version']}.vsix"
    if out.exists():
        out.unlink()

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", build_content_types(files))
        zf.writestr("extension.vsixmanifest", build_manifest(pkg))
        for rel in files:
            zf.write(SRC / rel, f"extension/{rel}")

    problems = verify(out, pkg, files)
    if problems:
        print("自检失败：", file=sys.stderr)
        for item in problems:
            print(f"  - {item}", file=sys.stderr)
        return 1

    size_kb = out.stat().st_size / 1024
    print(f"已生成: {out}")
    print(f"大小: {size_kb:.1f} KB")
    print("包含文件:")
    for rel in files:
        print(f"  extension/{rel}")
    print("自检通过：manifest 身份、资产路径、content-types 均有效")
    return 0


if __name__ == "__main__":
    sys.exit(main())
