from pathlib import Path
import shutil


def replace_exact(source, old, new):
    if source.count(old) != 1:
        raise RuntimeError(f"Atelier media download workspace does not match the pinned version: {old}")
    return source.replace(old, new)


def patch_media_download(assets):
    here = Path(__file__).resolve().parent
    shutil.copyfile(here / "media-download-browser.js", assets / "mediaDownload-lDuAO73a.js")
    component = assets / "MediaDownloadWorkspace-BE80A5Ul.js"
    source = component.read_text()
    source = replace_exact(source, 'await le();const i=de.getDirectoryPathTauri()?.trim();if(!i)throw new Error("请先在设置中选择本地缓存目录");', 'const i="";')
    source = replace_exact(source, 'await ce([n],{force:!0}),', '')
    source = replace_exact(source, 'ee=()=>{a?.absolutePath&&ne("open_folder_in_explorer",{path:a.absolutePath}).catch(t=>b(L(t)))}',
        'ee=()=>{if(!a?.file||!S)return;const link=document.createElement("a");link.href=S;link.download=a.file.name;link.click()}')
    source = replace_exact(source, 'o("打开所在位置")', 'o("下载文件")')
    source = replace_exact(source, 'type:"submit",className:"md-button md-primary"',
        'type:"button",className:"md-button md-primary",onClick:()=>void J()')
    source = replace_exact(source, 'o("已保存到本地缓存，可以发送到画布。")', 'o("文件已就绪，可以下载或发送到画布。")') if 'o("已保存到本地缓存，可以发送到画布。")' in source else replace_exact(source, 'y("已保存到本地缓存，可以发送到画布。")', 'y("文件已就绪，可以下载或发送到画布。")')
    component.write_text(source)
