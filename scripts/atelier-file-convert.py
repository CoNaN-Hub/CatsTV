"""Fixed local image, PDF and spreadsheet conversion operations for Atelier."""
import csv
import io
import stat
import json
import re
import shutil
import sys
import tarfile
import zipfile
from contextlib import closing
from pathlib import Path, PurePosixPath

MAX_BYTES = 120 * 1024 * 1024
MAX_PAGES = 160
MAX_PIXELS = 32_000_000
MAX_ARCHIVE_FILES = 150


def input_image(file, width=0, background=None):
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    with Image.open(file) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("原图超过 3200 万像素。")
        image = ImageOps.exif_transpose(source).convert("RGBA")
    if width:
        size = (width, max(1, round(image.height * width / image.width)))
        if size[0] * size[1] > MAX_PIXELS:
            raise ValueError("输出超过 3200 万像素。")
        image = image.resize(size, Image.Resampling.LANCZOS)
    if background:
        canvas = Image.new("RGB", image.size, background)
        canvas.paste(image, mask=image.getchannel("A"))
        return canvas
    return image


def image_files(inputs, output, settings):
    extension = settings["target"]
    width = settings["width"]
    quality = settings["quality"]
    if settings["operation"] == "merge-pdf" or extension == "pdf":
        document = output / "result.pdf"
        first, *rest = [input_image(file, width, "white") for file in inputs]
        try:
            first.save(document, save_all=True, append_images=rest, resolution=settings["dpi"])
        finally:
            for image in [first, *rest]:
                image.close()
        return [document]
    file = output / ("result." + extension)
    with input_image(inputs[0], width, "white" if extension in {"jpg", "bmp"} else None) as image:
        if extension == "ico":
            from PIL import Image
            dimension = min(256, max(image.size))
            icon = Image.new("RGBA", (dimension, dimension))
            image.thumbnail(icon.size)
            icon.alpha_composite(image, ((dimension - image.width) // 2, (dimension - image.height) // 2))
            icon.save(file, sizes=[icon.size])
            icon.close()
        else:
            image.save(file, quality=quality)
    return [file]


def selected_pages(text, count):
    if not text.strip():
        pages = list(range(count))
    else:
        pages = []
        for field in text.split(","):
            match = re.fullmatch(r"\s*(\d{1,5})(?:\s*-\s*(\d{1,5}))?\s*", field)
            if not match:
                raise ValueError("请输入有效页码，例如 1-3,5。")
            first, last = int(match[1]), int(match[2] or match[1])
            if first < 1 or last < first or last > count or last - first >= MAX_PAGES:
                raise ValueError("页码超出文档范围。")
            pages.extend(range(first - 1, last))
        pages = list(dict.fromkeys(pages))
    if not pages or len(pages) > MAX_PAGES:
        raise ValueError("每次最多处理 160 页 PDF。")
    return pages


def render_pdf(input_file, output, pages, extension, dpi):
    import pypdfium2 as pdfium
    output_files = []
    with pdfium.PdfDocument(input_file) as document:
        for page_index in pages:
            filename = output / f"page-{page_index + 1:03d}.{extension}"
            with closing(document[page_index]) as page:
                width, height = page.get_size()
                scale = dpi / 72
                if width * height * scale * scale > MAX_PIXELS:
                    raise ValueError("单页渲染超过 3200 万像素，请降低 DPI。")
                with closing(page.render(scale=scale)) as bitmap:
                    image = bitmap.to_pil()
                    if extension == "jpg":
                        with image.convert("RGB") as rgb:
                            rgb.save(filename, quality=84)
                    else:
                        image.save(filename)
                if filename.stat().st_size + sum(file.stat().st_size for file in output_files) > MAX_BYTES:
                    raise ValueError("PDF 输出超过 120 MiB，请减少处理页数或降低 DPI。")
            output_files.append(filename)
    return output_files


def save_pdf_pages(reader, output, indices):
    from pypdf import PdfWriter
    writer = PdfWriter()
    for index in indices:
        writer.add_page(reader.pages[index])
    if hasattr(writer, "compress_identical_objects"):
        writer.compress_identical_objects(remove_identicals=True, remove_orphans=True)
    writer.write(output)


def pdf_files(inputs, output, settings):
    from pypdf import PdfReader, PdfWriter
    operation, extension = settings["operation"], settings["target"]
    input_file = inputs[0]
    if operation == "merge-pdf":
        writer = PdfWriter()
        for item in inputs:
            reader = PdfReader(item)
            if reader.is_encrypted:
                raise ValueError("请先解除 PDF 文件密码。")
            if len(writer.pages) + len(reader.pages) > MAX_PAGES:
                raise ValueError("合并范围最多 160 页 PDF。")
            writer.append(reader)
        target = output / "result.pdf"
        writer.write(target)
        return [target]
    reader = PdfReader(input_file)
    if reader.is_encrypted:
        raise ValueError("请先解除 PDF 文件密码。")
    pages = selected_pages(settings["pages"], len(reader.pages))
    if operation == "split-pdf":
        results = []
        for index in pages:
            target = output / f"page-{index + 1:03d}.pdf"
            save_pdf_pages(reader, target, [index])
            results.append(target)
        return results
    if operation == "compress-pdf":
        writer = PdfWriter()
        compression = settings.get("compression", "Ebook")
        dpi = {"Screen": 72, "Ebook": 150, "Print": 300}.get(compression, 150)
        quality = {"Screen": 58, "Ebook": 76, "Print": 90}.get(compression, 76)
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = MAX_PIXELS
        for index in pages:
            page = writer.add_page(reader.pages[index])
            maximum = (int(float(page.mediabox.width) * dpi / 72), int(float(page.mediabox.height) * dpi / 72))
            for embedded in page.images:
                try:
                    source = embedded.image
                    if source is None or source.mode not in {"RGB", "L"}:
                        continue
                    if source.width > maximum[0] or source.height > maximum[1]:
                        image = source.copy()
                        try:
                            image.thumbnail(maximum, Image.Resampling.LANCZOS)
                            embedded.replace(image, quality=quality)
                        finally:
                            image.close()
                except (ValueError, OSError, AttributeError):
                    continue
            page.compress_content_streams(level=9)
        if hasattr(writer, "compress_identical_objects"):
            writer.compress_identical_objects(remove_identicals=True, remove_orphans=True)
        target = output / "result.pdf"
        writer.write(target)
        return [target]
    if operation == "extract-pdf" or extension == "pdf":
        target = output / "result.pdf"
        save_pdf_pages(reader, target, pages)
        return [target]
    if extension in {"png", "jpg"}:
        return render_pdf(input_file, output, pages, extension, settings["dpi"])
    fragments = [reader.pages[index].extract_text() or "" for index in pages]
    if not any(fragment.strip() for fragment in fragments):
        raise ValueError("选定页面没有可提取文本。扫描件需要先进行 OCR。")
    if extension == "txt":
        target = output / "result.txt"
        target.write_text("\n\n".join(fragments), encoding="utf-8")
        return [target]
    if extension == "docx":
        from docx import Document
        target = output / "result.docx"
        document = Document()
        for index, fragment in enumerate(fragments):
            if index:
                document.add_page_break()
            for paragraph in fragment.splitlines():
                if paragraph.strip():
                    document.add_paragraph(paragraph.strip())
        document.save(target)
        return [target]
    raise ValueError("当前 PDF 输出格式不可用。")


def spreadsheet_file(input_file, output, extension):
    from openpyxl import Workbook, load_workbook
    source_extension = input_file.suffix[1:]
    delimiter = "\t" if source_extension == "tsv" else ","
    target = output / f"result.{extension}"
    if source_extension in {"csv", "tsv"}:
        with input_file.open(encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.reader(handle, delimiter=delimiter))
    else:
        with input_file.open("rb") as handle:
            workbook = load_workbook(handle, read_only=True, data_only=True)
            try:
                rows = list(workbook.active.iter_rows(values_only=True))
            finally:
                workbook.close()
    if len(rows) > 200_000:
        raise ValueError("表格超过 20 万行。")
    if extension == "xlsx":
        workbook = Workbook(write_only=True)
        worksheet = workbook.create_sheet("Sheet1")
        for row in rows:
            worksheet.append(row)
        workbook.save(target)
    else:
        with target.open("w", encoding="utf-8-sig", newline="") as handle:
            csv.writer(handle, delimiter="\t" if extension == "tsv" else ",").writerows(rows)
    return [target]


def normal_archive_name(value):
    path = PurePosixPath(value.replace("\\", "/"))
    if path.is_absolute() or ".." in path.parts or any(":" in part or "\x00" in part for part in path.parts):
        raise ValueError("压缩包包含不可用的成员路径。")
    return path


def read_binary_archive(file):
    import ctypes as c
    import ctypes.util

    archive_lib = ctypes.util.find_library("archive")
    if not archive_lib:
        raise ValueError("当前本机未安装 7Z/RAR 解压组件。")
    lib = c.CDLL(archive_lib)
    pointer = c.c_void_p

    def symbol(name, args, result):
        entry = getattr(lib, name)
        entry.argtypes = args
        entry.restype = result
        return entry

    create = symbol("archive_read_new", [], pointer)
    open_file = symbol("archive_read_open_filename", [pointer, c.c_char_p, c.c_size_t], c.c_int)
    fill_header = symbol("archive_read_next_header", [pointer, c.POINTER(pointer)], c.c_int)
    entry_name = symbol("archive_entry_pathname_utf8", [pointer], c.c_char_p)
    entry_type = symbol("archive_entry_filetype", [pointer], c.c_uint)
    entry_size = symbol("archive_entry_size", [pointer], c.c_int64)
    entry_hardlink = symbol("archive_entry_hardlink", [pointer], c.c_char_p)
    read = symbol("archive_read_data", [pointer, pointer, c.c_size_t], c.c_ssize_t)
    release = symbol("archive_read_free", [pointer], c.c_int)

    archive = create()
    if not archive:
        raise ValueError("无法分配压缩包读取资源。")
    try:
        symbol("archive_read_support_filter_all", [pointer], c.c_int)(archive)
        for format in ("7zip", "rar", "rar5"):
            symbol(f"archive_read_support_format_{format}", [pointer], c.c_int)(archive)
        if open_file(archive, str(file).encode(), 64 * 1024) < 0:
            raise ValueError("无法识别 7Z/RAR 文件。")
        header = pointer()
        count = 0
        total = 0
        buffer = c.create_string_buffer(64 * 1024)
        while True:
            status = fill_header(archive, c.byref(header))
            if status == 1:
                break
            if status < 0:
                raise ValueError("无法读取 7Z/RAR 文件目录。")
            if entry_type(header) == stat.S_IFDIR:
                continue
            if entry_type(header) != stat.S_IFREG or entry_hardlink(header):
                raise ValueError("压缩包包含非普通文件。")
            raw_name = entry_name(header)
            if not raw_name:
                raise ValueError("压缩包包含无法读取的文件名。")
            name = normal_archive_name(raw_name.decode("utf-8"))
            size = entry_size(header)
            count += 1
            if size < 0 or count > MAX_ARCHIVE_FILES or total + size > MAX_BYTES:
                raise ValueError("压缩包解压后超过文件数量或大小上限。")
            content = io.BytesIO()
            while True:
                length = read(archive, buffer, len(buffer))
                if length < 0:
                    raise ValueError("无法解压该成员，文件可能加密或损坏。")
                if length == 0:
                    break
                total += length
                if total > MAX_BYTES:
                    raise ValueError("压缩包解压后超过大小上限。")
                content.write(buffer.raw[:length])
            content.seek(0)
            yield name, content
    finally:
        release(archive)


def archive_members(file):
    if file.suffix in {".7z", ".rar"}:
        yield from read_binary_archive(file)
    elif file.suffix == ".zip":
        with zipfile.ZipFile(file) as archive:
            entries = [entry for entry in archive.infolist() if not entry.is_dir()]
            if len(entries) > MAX_ARCHIVE_FILES or sum(entry.file_size for entry in entries) > MAX_BYTES:
                raise ValueError("压缩包解压后超过文件数量或大小上限。")
            for entry in entries:
                if (entry.external_attr >> 16) & 0o170000 == 0o120000:
                    raise ValueError("压缩包包含符号链接。")
                yield normal_archive_name(entry.filename), archive.open(entry)
    else:
        with tarfile.open(file, "r:*") as archive:
            total = 0
            count = 0
            for entry in archive:
                if entry.isdir():
                    continue
                if not entry.isfile():
                    raise ValueError("压缩包包含非普通文件。")
                total += entry.size
                count += 1
                if count > MAX_ARCHIVE_FILES or total > MAX_BYTES:
                    raise ValueError("压缩包解压后超过文件数量或大小上限。")
                yield normal_archive_name(entry.name), archive.extractfile(entry)


def archive_files(input_file, output, target):
    if target == "7z-stage":
        for name, content in archive_members(input_file):
            file = output.joinpath(*name.parts)
            file.parent.mkdir(parents=True, exist_ok=True)
            with content, file.open("xb") as destination:
                shutil.copyfileobj(content, destination)
        return [output]
    if target == "zip":
        result = output / "result.zip"
        with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, content in archive_members(input_file):
                with content, archive.open(name.as_posix(), "w") as destination:
                    shutil.copyfileobj(content, destination)
        return [result]
    results = []
    for index, (name, content) in enumerate(archive_members(input_file), 1):
        file = output / f"{index:03d}-{name.name}"
        with content, file.open("xb") as destination:
            shutil.copyfileobj(content, destination)
        results.append(file)
    return results


def main():
    settings = json.loads(sys.argv[1])
    paths = [Path(file) for file in sys.argv[3:]]
    output = Path(sys.argv[2])
    kind = settings["kind"]
    if kind == "image":
        files = image_files(paths, output, settings)
    elif kind == "pdf":
        files = pdf_files(paths, output, settings)
    elif kind == "table":
        files = spreadsheet_file(paths[0], output, settings["target"])
    elif kind == "archive":
        files = archive_files(paths[0], output, settings["target"])
    else:
        raise ValueError("这种文件需要额外的转换组件。")
    if not files:
        raise ValueError("转换后没有生成文件。")
    print(json.dumps([file.name for file in files]))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        if isinstance(error, ModuleNotFoundError):
            message = f"当前本地 Python 环境缺少 {error.name}。"
        elif isinstance(error, (ValueError, zipfile.BadZipFile, tarfile.TarError)):
            message = str(error)
        else:
            message = "无法读取该文件或格式，文件可能已损坏。"
        print(json.dumps({"error": message}), file=sys.stderr)
        sys.exit(2)
