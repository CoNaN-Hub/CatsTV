"""Normalize a local model input and restore the requested PNG output dimensions."""
import json
import math
import sys

from PIL import Image, ImageOps

MAX_SOURCE_PIXELS = 16 * 1024 * 1024
MAX_MODEL_PIXELS = 4 * 1024 * 1024
MAX_TARGET_PIXELS = 32 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 64 * 1024 * 1024


def prepare(source, destination):
    with Image.open(source, formats=["PNG", "JPEG", "WEBP"]) as image:
        if image.width * image.height > MAX_SOURCE_PIXELS:
            raise ValueError("原图不能超过 16MP。")
        processed = ImageOps.exif_transpose(image)
        with processed.convert("RGBA" if "A" in processed.getbands() or "transparency" in processed.info else "RGB") as normalized:
            scale = min(1, math.sqrt(MAX_MODEL_PIXELS / (normalized.width * normalized.height)))
            target = (max(1, math.floor(normalized.width * scale)), max(1, math.floor(normalized.height * scale)))
            if target != normalized.size:
                normalized.thumbnail(target, Image.Resampling.LANCZOS)
            normalized.save(destination)


def finish(source, destination, width, height):
    if width * height > MAX_TARGET_PIXELS:
        raise ValueError("输出不能超过 32MP。")
    with Image.open(source, formats=["PNG"]) as image:
        if image.size == (width, height):
            image.save(destination)
        else:
            with image.resize((width, height), Image.Resampling.LANCZOS) as result:
                result.save(destination)


def reference(source, destination, long_edge):
    with Image.open(source, formats=["PNG"]) as image:
        scale = long_edge / max(image.size)
        size = tuple(max(64, round(side * scale / 16) * 16) for side in image.size)
        with image.convert("RGBA").resize(size, Image.Resampling.LANCZOS) as rgba:
            with Image.new("RGB", size, "white") as flattened:
                flattened.paste(rgba, mask=rgba.getchannel("A"))
                flattened.save(destination)
    print(json.dumps(size))


def compose(source, destination, original, width, height, original_mix):
    if width * height > MAX_TARGET_PIXELS:
        raise ValueError("输出不能超过 32MP。")
    with Image.open(source, formats=["PNG"]) as generated, Image.open(original, formats=["PNG"]) as base:
        size = (width, height)
        with generated.convert("RGB").resize(size, Image.Resampling.LANCZOS) as painted:
            with base.convert("RGB").resize(size, Image.Resampling.LANCZOS) as guide:
                with Image.blend(painted, guide, original_mix) as result:
                    if "A" in base.getbands():
                        with base.getchannel("A").resize(size, Image.Resampling.LANCZOS) as alpha:
                            result.putalpha(alpha)
                    result.save(destination)


if __name__ == "__main__":
    try:
        command, original, output, *args = sys.argv[1:]
        if command == "prepare":
            prepare(original, output)
        elif command == "finish":
            finish(original, output, *(int(value) for value in args))
        elif command == "reference":
            reference(original, output, int(args[0]))
        elif command == "compose":
            guide, width, height, mix = args
            compose(original, output, guide, int(width), int(height), float(mix))
    except Exception as error:
        message = str(error) if isinstance(error, ValueError) else "不能读取或编码这张图片。"
        print(json.dumps({"error": message}), file=sys.stderr)
        sys.exit(2)
