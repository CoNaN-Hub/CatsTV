"""Offline image inference. Inputs and output files live in a per-request directory."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

MAX_PIXELS = 24 * 1024 * 1024
MAX_SIDE = 8192
LAMA_SHA256 = "351e481e287f345b7fbfd026068cfb9ec0c7f24b440e6501458ebe54a833d1a1"


class EditError(ValueError):
    pass


def upscale(source, runtime):
    size = (2 * source.width, 2 * source.height)
    size_ok(*size)
    binary = Path(sys.argv[5]) if len(sys.argv)>5 and sys.argv[5] else runtime / "realesrgan" / "realesrgan-ncnn-vulkan"
    ncnn = binary.parent
    source.convert("RGB").save("input.png")
    try:
        subprocess.run([str(binary), "-i", "input.png", "-o", "restored.png",
                        "-m", str(ncnn / "models"), "-n", "realesrgan-x4plus",
                        "-s", "4", "-f", "png", "-t", "128", "-j", "1:1:1"], timeout=150, check=True)
        with Image.open("restored.png") as image:
            if image.size != (source.width * 4, source.height * 4):
                raise EditError("超分模型未返回正确的尺寸。")
            result = image.resize(size, Image.Resampling.LANCZOS)
    except (subprocess.SubprocessError, OSError) as error:
        raise EditError("本机超分运行失败，请检查显卡支持或使用本地插值放大。") from error
    if source.getchannel("A").getextrema()[0] < 255:
        result.putalpha(source.getchannel("A").resize(size, Image.Resampling.LANCZOS))
    return result


def size_ok(width, height):
    if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and width * height <= MAX_PIXELS):
        raise EditError("图片尺寸超限，请使用 24 MP、单边 8192 像素以内的图片。")


def session(weights):
    try:
        import onnxruntime as ort
    except (ImportError, OSError) as error:
        raise EditError("本机 ONNX 组件加载失败，请检查本机图片处理环境。") from error
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(weights, sess_options=options, providers=["CPUExecutionProvider"])


def subject_mask(source, model_dir):
    if len(sys.argv)>3 and sys.argv[3]:
        model = session(sys.argv[3])
        rgb = source.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS)
        data = np.asarray(rgb, dtype=np.float32) / 255
        data = (data - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
        inp = model.get_inputs()[0]
        dtype = np.float16 if inp.type == "tensor(float16)" else np.float32
        alpha = model.run(None, {inp.name: data.transpose(2,0,1)[None].astype(dtype)})[-1][0,0].astype(np.float32)
        # BiRefNet exports logits. ISNet below already returns probabilities.
        alpha = 1 / (1 + np.exp(-np.clip(alpha, -40, 40)))
        return refine_mask(source, alpha)
    info = json.loads((model_dir / "resources.json").read_bytes())["/models/isnet_fp16"]
    chunks = []
    for item in info["chunks"]:
        name = item["name"]
        if len(name) != 64 or not all(c in "0123456789abcdef" for c in name):
            raise EditError("ISNet 权重清单损坏。")
        data = (model_dir / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != name:
            raise EditError("ISNet 权重校验失败。")
        chunks.append(data)
    rgb = source.convert("RGB").resize((1024, 1024), Image.Resampling.BILINEAR)
    tensor = (np.asarray(rgb, dtype=np.float32) - 128) / 256
    model = session(b"".join(chunks))
    alpha = model.run(["output"], {"input": tensor.transpose(2, 0, 1)[None]})[0][0, 0]
    return refine_mask(source, alpha)


def refine_mask(source, alpha):
    if alpha.ndim != 2 or not np.all(np.isfinite(alpha)):
        raise EditError("未得到有效的主体轮廓，请更换图片。")
    alpha = cv2.resize(alpha, source.size, interpolation=cv2.INTER_CUBIC)
    mask = np.rint(np.clip(alpha, 0, 1) * np.asarray(source.getchannel("A"))).astype("uint8")
    if not np.any(mask > 128) or not np.any(mask < 32):
        raise EditError("没有检测到可分离的主体，请换一张主体更清晰的图片。")
    return mask


def regions(mask, max_parts=6):
    count, labels, stats, _ = cv2.connectedComponentsWithStats((mask > 90).astype("uint8"))
    # Keep fine disconnected pieces with their nearest subject, including antialiased edges.
    parts = sorted(range(1, count), key=lambda i: -stats[i, 4])
    parts = [i for i in parts[:max_parts] if stats[i, 4] >= stats[parts[0], 4] * 0.035]
    if len(parts) == 1:
        return [mask]
    seeds = np.isin(labels, parts)
    _, nearest = cv2.distanceTransformWithLabels((~seeds).astype("uint8"), cv2.DIST_L2, 5)
    return [np.where(nearest == nearest[labels == i][0], mask, 0).astype("uint8") for i in parts]


def center(mask):
    dist = cv2.distanceTransform((mask > 90).astype("uint8"), cv2.DIST_L2, 5)
    x, y = cv2.minMaxLoc(dist)[3]
    return [round(x / mask.shape[1], 5), round(y / mask.shape[0], 5)]


def inpaint(canvas, hole, runtime):
    """LaMa predicts only missing pixels. The original pixels are copied losslessly."""
    weights = (Path(sys.argv[4]) if len(sys.argv)>4 and sys.argv[4] else runtime / "lama.onnx").read_bytes()
    if hashlib.sha256(weights).hexdigest() != LAMA_SHA256:
        raise EditError("LaMa 权重校验失败。")
    model = session(weights)
    rgb = cv2.resize(np.asarray(canvas.convert("RGB")), (512, 512), interpolation=cv2.INTER_AREA)
    binary = cv2.resize(hole, (512, 512), interpolation=cv2.INTER_NEAREST) > 0
    tensor = rgb.transpose(2, 0, 1)[None].astype("float32") / 255
    output = model.run(None, {"l_image_": tensor, "l_mask_": binary[None, None].astype("float32")})[0]
    fill = np.rint(output[0].transpose(1, 2, 0).clip(0, 255)).astype("uint8")
    # Remove the slight change of tone introduced by the 512px model at the boundary.
    enlarged = cv2.resize(fill, canvas.size, interpolation=cv2.INTER_CUBIC)
    original = np.asarray(canvas.convert("RGB"))
    ring = cv2.dilate(hole, np.ones((5, 5), "uint8")) > hole
    if ring.any():
        delta = np.median(original[ring].astype("float32") - enlarged[ring], axis=0)
        enlarged = np.clip(enlarged + delta.astype("float32"), 0, 255).astype("uint8")
    return Image.composite(Image.fromarray(enlarged), canvas.convert("RGB"), Image.fromarray(hole))


def background(source, mask, runtime):
    pad = max(3, round(max(source.size) * 0.023))
    hole = cv2.dilate((mask > 12).astype("uint8") * 255,
                      cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * pad + 1,) * 2))
    return inpaint(source, hole, runtime)


def layer(source, mask):
    output = source.copy()
    output.putalpha(Image.fromarray(mask))
    # Do not retain invisible RGB from the rest of the photograph.
    return Image.composite(output, Image.new("RGBA", output.size), Image.fromarray((mask > 0).astype("uint8") * 255))


def run(runtime, model_dir):
    global cv2, np, Image, ImageOps
    spec = json.loads(Path("options.json").read_text())
    action = spec["action"]
    try:
        if action != "resize":
            import cv2
        import numpy as np
        from PIL import Image, ImageOps
    except (ImportError, OSError) as error:
        raise EditError("本机图片处理组件加载失败，请检查运行环境。") from error
    with Image.open("source") as image:
        if image.format not in ("PNG", "JPEG", "WEBP", "GIF", "AVIF", "BMP"):
            raise EditError("请选择 PNG、JPEG、WebP、GIF、AVIF 或 BMP 图片。")
        size_ok(*image.size)
        source = ImageOps.exif_transpose(image).convert("RGBA")
    if action == "resize":
        outputs = [upscale(source, runtime)]
    elif action in ("cutout", "layers", "suggest"):
        managed = len(sys.argv) > 3 and sys.argv[3]
        matte_file = Path("alpha")
        if managed and matte_file.is_file() and matte_file.stat().st_size == source.width * source.height:
            alpha = np.fromfile(matte_file, dtype=np.uint8).reshape(source.height, source.width)
        else:
            alpha = subject_mask(source, model_dir)
            if managed:
                alpha.tofile(matte_file)
        if action == "suggest":
            return {"points": [center(part) for part in regions(alpha)], "count": 0}
        if action == "layers":
            max_parts = min(5, max(1, int(spec.get("limit", 6)) - 1))
            outputs = [background(source, alpha, runtime)] + [layer(source, part) for part in regions(alpha, max_parts)]
        else:
            outputs = [layer(source, alpha)]
    else:
        raise EditError("未知图片工具。")
    for i, output in enumerate(outputs):
        output.save(f"{i}.png", compress_level=3)
    return {"count": len(outputs)}


if __name__ == "__main__":
    try:
        result = run(Path(sys.argv[1]), Path(sys.argv[2]))
        Path("result.json").write_text(json.dumps(result))
    except EditError as error:
        Path("error.json").write_text(json.dumps(str(error)))
        sys.exit(1)
