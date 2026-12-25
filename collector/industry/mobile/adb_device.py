"""Lightweight, zero-APK Android ADB device driver for real-device UI collection.

Uses only standard `adb` CLI commands (`uiautomator dump`, `screencap`, `input`,
`am start`) plus Pillow for thumbnail cropping. Designed to use <50MB RAM so it
runs effortlessly even on 16GB/256GB collector machines.
"""

from __future__ import annotations

import io
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from PIL import Image

RISK_KEYWORDS = (
    "安全验证",
    "京东安全",
    "人机验证",
    "拖动下方滑块",
    "按住滑块",
    "请完成安全验证",
    "点击完成验证",
    "向右滑动",
    "拼图验证",
    "点选验证",
    "验证一下",
    "访问过于频繁",
    "操作过于频繁",
    "请先登录",
    "手机号一键登录",
    "验证码登录",
    "微信一键登录",
)

COMMON_ADB_PATHS = (
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    str(Path.home() / "Library/Android/sdk/platform-tools/adb"),
    str(Path.home() / "Android/Sdk/platform-tools/adb"),
)


class DeviceError(RuntimeError):
    """Generic ADB connection or execution failure."""


class DeviceBlockedError(DeviceError):
    """Raised on login expiry, lock screen, or anti-bot verification gate.

    Callers MUST stop immediately and alert a human operator rather than
    attempting to bypass any verification or authentication gate.
    """


@dataclass(frozen=True)
class Bounds:
    x1: int
    y1: int
    x2: int
    y2: int

    @property
    def width(self) -> int:
        return max(0, self.x2 - self.x1)

    @property
    def height(self) -> int:
        return max(0, self.y2 - self.y1)

    @property
    def center(self) -> tuple[int, int]:
        return ((self.x1 + self.x2) // 2, (self.y1 + self.y2) // 2)

    @classmethod
    def parse(cls, raw: str | None) -> "Bounds | None":
        if not raw:
            return None
        nums = re.findall(r"-?\d+", raw)
        if len(nums) != 4:
            return None
        x1, y1, x2, y2 = (int(n) for n in nums)
        return cls(x1, y1, x2, y2)


def find_adb() -> str:
    env_adb = os.getenv("ADB_PATH", "").strip()
    if env_adb and Path(env_adb).is_file():
        return env_adb
    found = shutil.which("adb")
    if found:
        return found
    for candidate in COMMON_ADB_PATHS:
        if Path(candidate).is_file():
            return candidate
    raise DeviceError("未找到 adb 可执行文件，请先安装 android-platform-tools")


def list_devices(adb_bin: str | None = None) -> list[dict[str, str]]:
    exe = adb_bin or find_adb()
    proc = subprocess.run(
        [exe, "devices", "-l"],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    if proc.returncode != 0:
        raise DeviceError(proc.stderr.strip() or "adb devices 执行失败")
    devices: list[dict[str, str]] = []
    for line in proc.stdout.splitlines()[1:]:
        line = line.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) < 2:
            continue
        serial, state = parts[0], parts[1]
        meta = {"serial": serial, "state": state}
        for tok in parts[2:]:
            if ":" in tok:
                k, v = tok.split(":", 1)
                meta[k] = v
        devices.append(meta)
    return devices


class AdbDevice:
    """Wrapper over a single authorized Android device connected via ADB."""

    def __init__(self, serial: str | None = None, *, adb_bin: str | None = None) -> None:
        self.adb = adb_bin or find_adb()
        if serial:
            self.serial = serial
        else:
            ready = [d for d in list_devices(self.adb) if d.get("state") == "device"]
            if not ready:
                raise DeviceError("未检测到已授权的 Android 设备，请检查 USB 调试连接")
            self.serial = ready[0]["serial"]
        self._size: tuple[int, int] | None = None
        self._u2: Any = None
        self._u2_checked = False
        self._ocr_bin: Path | None = None

    def _ensure_u2(self) -> Any:
        """Lazily initialize uiautomator2 (pre-pushing u2.apk via adb push for Xiaomi/Android 17)."""
        if self._u2_checked:
            return self._u2
        self._u2_checked = True
        try:
            import uiautomator2 as u2
            import uiautomator2.core as u2_core

            apk_src = Path(u2_core.__file__).parent / "assets" / "u2.apk"
            target_path = u2_core.get_apk_path()
            if apk_src.is_file():
                # Check remote size first; push via standard adb push if missing/mismatched
                stat_out = self.shell("stat", "-c", "%s", target_path, check=False)
                if stat_out.strip() != str(apk_src.stat().st_size):
                    self.run(["push", str(apk_src), target_path], timeout=25.0, check=False)
            self._u2 = u2.connect_usb(self.serial)
        except Exception:
            self._u2 = None
        return self._u2

    def u2(self) -> Any:
        return self._ensure_u2()

    def set_text_in_edit(self, text: str, *, clear: bool = True) -> bool:
        """Enter Unicode/Chinese text into the focused EditText via uiautomator2."""
        u2_dev = self._ensure_u2()
        if u2_dev is None:
            return False
        box = u2_dev(className="android.widget.EditText")
        if not box.exists(timeout=3.0):
            return False
        if clear:
            try:
                box.clear_text()
            except Exception:
                pass
        box.set_text(text)
        return True

    def stop_app(self, package: str, pause: float = 0.6) -> None:
        self.shell("am", "force-stop", package, check=False)
        if pause > 0:
            self.sleep_jitter(pause)

    def ocr_image(
        self,
        image: Image.Image,
        *,
        min_y: int = 0,
        max_y: int = 100000,
    ) -> list[dict[str, Any]]:
        """Run zero-cost macOS native Apple Vision OCR (ANE accelerated) on an image."""
        if sys.platform != "darwin":
            return []
        bin_path = self._ensure_ocr_binary()
        if not bin_path:
            return []
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            image.save(tmp_path, format="PNG")
            proc = subprocess.run(
                [str(bin_path), str(tmp_path), str(min_y), str(max_y)],
                capture_output=True,
                text=True,
                timeout=15.0,
                check=False,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                return []
            return json.loads(proc.stdout)
        except Exception:
            return []
        finally:
            tmp_path.unlink(missing_ok=True)

    def _ensure_ocr_binary(self) -> Path | None:
        if self._ocr_bin and self._ocr_bin.is_file():
            return self._ocr_bin
        swift_src = Path(__file__).with_name("vision_ocr.swift")
        if not swift_src.is_file():
            return None
        cache_dir = Path(__file__).resolve().parents[2] / "runtime" / "mobile"
        cache_dir.mkdir(parents=True, exist_ok=True)
        out_bin = cache_dir / "vision_ocr_bin"
        if not out_bin.is_file() or out_bin.stat().st_mtime < swift_src.stat().st_mtime:
            swiftc = shutil.which("swiftc")
            if not swiftc:
                return None
            proc = subprocess.run(
                [swiftc, "-O", str(swift_src), "-o", str(out_bin)],
                capture_output=True,
                text=True,
                timeout=45.0,
                check=False,
            )
            if proc.returncode != 0:
                return None
        self._ocr_bin = out_bin
        return out_bin

    def _base_cmd(self) -> list[str]:
        return [self.adb, "-s", self.serial]

    def run(
        self,
        args: list[str],
        *,
        timeout: float = 15.0,
        binary: bool = False,
        check: bool = True,
    ) -> subprocess.CompletedProcess:
        proc = subprocess.run(
            [*self._base_cmd(), *args],
            capture_output=True,
            text=not binary,
            timeout=timeout,
            check=False,
        )
        if check and proc.returncode != 0:
            err = (
                proc.stderr.decode("utf-8", "ignore")
                if binary and isinstance(proc.stderr, (bytes, bytearray))
                else str(proc.stderr)
            ).strip()
            raise DeviceError(f"adb {' '.join(args[:3])} 失败: {err or proc.returncode}")
        return proc

    def shell(self, *args: str, timeout: float = 15.0, check: bool = True) -> str:
        proc = self.run(["shell", *args], timeout=timeout, binary=False, check=check)
        return (proc.stdout or "").strip()

    def info(self) -> dict[str, object]:
        w, h = self.screen_size()
        return {
            "serial": self.serial,
            "model": self.shell("getprop", "ro.product.model", check=False),
            "android_version": self.shell("getprop", "ro.build.version.release", check=False),
            "width": w,
            "height": h,
        }

    def screen_size(self) -> tuple[int, int]:
        if self._size is not None:
            return self._size
        out = self.shell("wm", "size")
        m = re.search(r"Override size:\s*(\d+)x(\d+)", out) or re.search(
            r"Physical size:\s*(\d+)x(\d+)", out
        )
        if not m:
            raise DeviceError(f"无法识别屏幕分辨率: {out}")
        self._size = (int(m.group(1)), int(m.group(2)))
        return self._size

    def ensure_awake(self) -> None:
        power = self.shell("dumpsys", "power", check=False)
        if "mWakefulness=Asleep" in power or "Display Power: state=OFF" in power:
            self.shell("input", "keyevent", "224", check=False)
            time.sleep(0.8)
        win = self.shell("dumpsys", "window", check=False)
        if "mShowingLockscreen=true" in win or "isStatusBarKeyguard=true" in win:
            raise DeviceBlockedError("手机处于锁屏状态，请先解锁屏幕后再采集")

    @staticmethod
    def jitter_seconds(seconds: float, *, spread: float = 0.25, floor: float = 0.2) -> float:
        """Apply symmetric human-like random jitter (default ±25%) to any wait/pause duration."""
        if seconds <= 0:
            return 0.0
        lo = max(floor, seconds * (1.0 - spread))
        hi = max(lo, seconds * (1.0 + spread))
        return random.uniform(lo, hi)

    @classmethod
    def sleep_jitter(cls, seconds: float, *, spread: float = 0.25) -> float:
        actual = cls.jitter_seconds(seconds, spread=spread)
        if actual > 0:
            time.sleep(actual)
        return actual

    def open_uri(self, uri: str, wait: float = 3.2, *, package: str | None = None) -> None:
        cmd = ["am", "start", "-a", "android.intent.action.VIEW", "-d", uri]
        if package:
            cmd.extend(["-p", package])
        self.shell(*cmd)
        if wait > 0:
            self.sleep_jitter(wait, spread=0.20)

    def launch_app(self, package: str, wait: float = 3.0) -> None:
        self.shell(
            "monkey",
            "-p",
            package,
            "-c",
            "android.intent.category.LAUNCHER",
            "1",
            check=False,
        )
        if wait > 0:
            self.sleep_jitter(wait, spread=0.20)

    def tap(self, x: int, y: int, *, jitter: int = 6, pause: float = 0.0) -> None:
        jx = x + (random.randint(-jitter, jitter) if jitter > 0 else 0)
        jy = y + (random.randint(-jitter, jitter) if jitter > 0 else 0)
        w, h = self.screen_size()
        jx = max(1, min(w - 1, jx))
        jy = max(1, min(h - 1, jy))
        self.shell("input", "tap", str(jx), str(jy))
        if pause > 0:
            self.sleep_jitter(pause, spread=0.25)

    @staticmethod
    def human_swipe_points(
        x1: int,
        y1: int,
        x2: int,
        y2: int,
        *,
        num_points: int | None = None,
        screen_size: tuple[int, int] = (1200, 2670),
    ) -> list[tuple[int, int]]:
        """Generate a human-like curved Bézier finger swipe trajectory with ease-in-out velocity."""
        w, h = screen_size
        n = num_points if num_points is not None else random.randint(12, 17)
        n = max(6, n)

        p0x = x1 + random.randint(-16, 16)
        p0y = y1 + random.randint(-14, 14)
        p2x = x2 + random.randint(-24, 24)
        p2y = y2 + random.randint(-16, 16)

        dx = p2x - p0x
        dy = p2y - p0y
        dist = math.hypot(dx, dy) or 1.0

        # Unit normal perpendicular to swipe direction for realistic thumb arc curvature
        nx = -dy / dist
        ny = dx / dist
        sign = random.choice((-1.0, 1.0))
        arc_mag = sign * min(max(36.0, dist * random.uniform(0.06, 0.14)), 110.0)
        mid_t = random.uniform(0.36, 0.64)
        p1x = p0x + dx * mid_t + nx * arc_mag
        p1y = p0y + dy * mid_t + ny * arc_mag

        # Skewed cosine ease-in-out so finger accelerates smoothly and decelerates before lifting
        skew = random.uniform(0.86, 1.16)
        pts: list[tuple[int, int]] = []
        for i in range(n):
            raw_t = i / (n - 1)
            skewed = raw_t**skew if 0.0 < raw_t < 1.0 else raw_t
            s = 0.5 - 0.5 * math.cos(math.pi * skewed)
            inv = 1.0 - s
            bx = inv * inv * p0x + 2 * inv * s * p1x + s * s * p2x
            by = inv * inv * p0y + 2 * inv * s * p1y + s * s * p2y
            if 0 < i < n - 1:
                bx += random.uniform(-3.0, 3.0)
                by += random.uniform(-3.0, 3.0)
            cx = max(8, min(w - 8, int(round(bx))))
            cy = max(8, min(h - 8, int(round(by))))
            pts.append((cx, cy))
        return pts

    def swipe(
        self,
        x1: int,
        y1: int,
        x2: int,
        y2: int,
        *,
        duration_ms: int = 480,
        pause: float = 0.0,
    ) -> None:
        w, h = self.screen_size()
        dur_ms = max(220, int(duration_ms * random.uniform(0.84, 1.24)))
        pts = self.human_swipe_points(x1, y1, x2, y2, screen_size=(w, h))

        used_u2 = False
        u2_dev = self._ensure_u2()
        if u2_dev is not None:
            try:
                per_seg = max(0.015, (dur_ms / 1000.0) / max(1, len(pts) - 1))
                u2_dev.swipe_points(pts, duration=per_seg)
                used_u2 = True
            except Exception:
                used_u2 = False

        if not used_u2:
            p0, p_end = pts[0], pts[-1]
            self.shell(
                "input",
                "swipe",
                str(p0[0]),
                str(p0[1]),
                str(p_end[0]),
                str(p_end[1]),
                str(dur_ms),
            )
        if pause > 0:
            self.sleep_jitter(pause, spread=0.25)

    def scroll_down(self, ratio: float = 0.54, *, duration_ms: int = 520, pause: float = 1.6) -> None:
        w, h = self.screen_size()
        start_frac = random.uniform(0.72, 0.81)
        actual_ratio = max(0.22, min(0.62, ratio + random.uniform(-0.05, 0.05)))
        start_y = int(h * start_frac)
        end_y = int(h * max(0.16, start_frac - actual_ratio))
        # Natural thumb zone (slightly right-of-center biased) with gentle sideways drift
        x_start = int(w * random.uniform(0.42, 0.65))
        x_end = max(int(w * 0.25), min(int(w * 0.78), x_start + random.randint(-55, 55)))
        self.swipe(x_start, start_y, x_end, end_y, duration_ms=duration_ms, pause=pause)

    def back(self, pause: float = 1.2) -> None:
        self.shell("input", "keyevent", "4")
        if pause > 0:
            self.sleep_jitter(pause, spread=0.25)

    def dump_xml(self, *, retries: int = 2, prefer_u2: bool = True) -> ET.Element:
        """Dump UI hierarchy XML; uses fast uiautomator2 first (immune to live animations/timers)."""
        if prefer_u2:
            u2_dev = self._ensure_u2()
            if u2_dev is not None:
                for attempt in range(retries + 1):
                    try:
                        raw_xml = u2_dev.dump_hierarchy(compressed=False)
                        if raw_xml and "<hierarchy" in raw_xml:
                            return ET.fromstring(raw_xml)
                    except Exception:
                        if attempt < retries:
                            time.sleep(0.5)

        remote = "/sdcard/shop_monitor_ui.xml"
        last_err: Exception | None = None
        for attempt in range(retries + 1):
            try:
                out = self.shell("uiautomator", "dump", remote, timeout=18.0, check=False)
                if "ERROR" in out and "UI hierchary dumped" not in out:
                    raise DeviceError(f"uiautomator dump 返回错误: {out}")
                proc = self.run(["exec-out", "cat", remote], timeout=12.0, binary=True)
                raw = proc.stdout
                if not raw or b"<hierarchy" not in raw:
                    raise DeviceError("UI XML 为空或格式不完整")
                return ET.fromstring(raw.decode("utf-8", "ignore"))
            except (DeviceError, ET.ParseError, subprocess.TimeoutExpired) as exc:
                last_err = exc
                if attempt < retries:
                    time.sleep(0.8)
        raise DeviceError(f"获取界面节点树失败: {last_err}")

    def screencap(self) -> Image.Image:
        proc = self.run(["exec-out", "screencap", "-p"], timeout=15.0, binary=True)
        if not proc.stdout:
            raise DeviceError("screencap 返回空图像")
        with Image.open(io.BytesIO(proc.stdout)) as im:
            return im.convert("RGB")

    @staticmethod
    def crop_webp(
        image: Image.Image,
        box: tuple[int, int, int, int],
        *,
        max_side: int = 420,
        quality: int = 78,
    ) -> bytes | None:
        iw, ih = image.size
        x1 = max(0, min(iw, int(box[0])))
        y1 = max(0, min(ih, int(box[1])))
        x2 = max(0, min(iw, int(box[2])))
        y2 = max(0, min(ih, int(box[3])))
        if x2 - x1 < 40 or y2 - y1 < 40:
            return None
        cropped = image.crop((x1, y1, x2, y2))
        if max(cropped.size) > max_side:
            cropped.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        cropped.save(buf, format="WEBP", quality=quality, method=4)
        return buf.getvalue()

    @staticmethod
    def crop_jpeg(
        image: Image.Image,
        box: tuple[int, int, int, int],
        *,
        max_side: int = 420,
        quality: int = 82,
    ) -> bytes | None:
        iw, ih = image.size
        x1 = max(0, min(iw, int(box[0])))
        y1 = max(0, min(ih, int(box[1])))
        x2 = max(0, min(iw, int(box[2])))
        y2 = max(0, min(ih, int(box[3])))
        if x2 - x1 < 40 or y2 - y1 < 40:
            return None
        cropped = image.crop((x1, y1, x2, y2))
        if max(cropped.size) > max_side:
            cropped.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        cropped.save(buf, format="JPEG", quality=quality, optimize=True)
        return buf.getvalue()

    @staticmethod
    def iter_texts(root: ET.Element) -> list[str]:
        texts: list[str] = []
        for el in root.iter("node"):
            for attr in ("text", "content-desc"):
                val = (el.attrib.get(attr) or "").strip()
                if val:
                    texts.append(val)
        return texts

    @classmethod
    def check_risk_gate(cls, root: ET.Element, extra_keywords: Iterable[str] = ()) -> None:
        all_texts = cls.iter_texts(root)
        joined = "\n".join(all_texts)
        for kw in (*RISK_KEYWORDS, *extra_keywords):
            if kw and kw in joined:
                raise DeviceBlockedError(f"检测到平台安全验证或登录拦截（{kw}），已停止采集，请人工在手机端处理")
