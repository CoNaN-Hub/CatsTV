"""Run the installed depth CLI with the desktop Mac media runtime."""

from pathlib import Path
import subprocess
import tempfile

import cv2
import numpy as np

from depth_capture import cli


def encode_preview(frames, output_path, *, fps, width, height, min_output_fps=30.0, crf=18):
    values = np.asarray(frames)
    if values.ndim != 3 or values.dtype != np.uint8 or not values.size:
        raise ValueError("预览帧必须是非空的 uint8 [frames, height, width] 数组")
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_fps = max(fps, min_output_fps or 0)
    # The bundled build omits rawvideo, pipe and x264. Keep lossless frames at
    # inference resolution inside the task directory so cancellation cleans up.
    with tempfile.TemporaryDirectory(dir=output_path.parent) as directory:
        for index, frame in enumerate(values):
            name = Path(directory) / f"{index:06d}.png"
            if not cv2.imwrite(str(name), frame, [cv2.IMWRITE_PNG_COMPRESSION, 1]):
                raise RuntimeError("无法写入深度预览帧")
        preview = Path(directory) / "preview.mp4"
        # Keep the input time base when upsampling older workers' <30 fps
        # results. H.264 4:2:0 requires even output dimensions.
        size = f"{width + width % 2}:{height + height % 2}"
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
            "-f", "image2", "-framerate", f"{fps:.6f}", "-i", str(Path(directory) / "%06d.png"),
            "-vf", f"fps={output_fps:.6f},scale={size}:flags=bicubic,setsar=1",
            "-an", "-c:v", "h264_videotoolbox", "-allow_sw", "1", "-b:v", "6M",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(preview),
        ], check=True)
        preview.replace(output_path)


cli.encode_depth_preview = encode_preview
raise SystemExit(cli.main())
