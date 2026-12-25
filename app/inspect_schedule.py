# -*- coding: utf-8 -*-
"""点播源 / 直播源统一巡检计划。

默认每天北京时间（UTC+8）凌晨 03:00 执行；每个目标可独立设置：
- auto_check: 是否开启定时巡检
- schedule_mode: daily（每天固定时间）/ interval（每隔固定时长）
- check_time: HH:MM（北京时间，daily 模式生效）
- interval_seconds: 300 ~ 604800（interval 模式生效）

计划持久化到 data/inspect_config.json，保存后通过 wake_event 即时唤醒调度线程。
"""
import datetime
import json
import os
import re
import tempfile
import threading

BJ_TZ = datetime.timezone(datetime.timedelta(hours=8))
TARGETS = ("vod", "live")
KEYS = ("auto_check", "schedule_mode", "check_time", "interval_seconds")
DEFAULT_SCHEDULE = {"auto_check": True, "schedule_mode": "daily", "check_time": "03:00", "interval_seconds": 3600}


def sanitize_schedule(patch, base=None, strict=True):
    """校验并合并巡检计划字段；strict=False 时忽略磁盘上的非法值。"""
    out = dict(base or DEFAULT_SCHEDULE)
    if "auto_check" in patch:
        v = patch.get("auto_check")
        out["auto_check"] = False if (isinstance(v, str) and v.strip().lower() in ("0", "false", "no", "off")) else bool(v)
    if "schedule_mode" in patch:
        m = str(patch.get("schedule_mode") or "daily").strip().lower()
        if m not in ("daily", "interval"):
            if strict:
                raise ValueError("巡检频率模式仅支持 daily（每天固定时间）或 interval（每隔固定时长）")
        else:
            out["schedule_mode"] = m
    if "check_time" in patch:
        t = str(patch.get("check_time") or "").strip()
        if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", t):
            if strict:
                raise ValueError("每日执行时间格式应为 HH:MM（北京时间 24 小时制，如 03:00）")
        else:
            out["check_time"] = t
    if "interval_seconds" in patch:
        try:
            sec = int(float(patch.get("interval_seconds")))
        except (TypeError, ValueError):
            sec = 0
        if sec < 300 or sec > 604800:
            if strict:
                raise ValueError("固定巡检间隔需在 5 分钟 ~ 7 天之间")
        else:
            out["interval_seconds"] = sec
    return out


def next_run(schedule, now=None):
    """计算下一次巡检时间（北京时间 aware datetime）。"""
    now = now or datetime.datetime.now(BJ_TZ)
    if now.tzinfo is None:
        now = now.replace(tzinfo=BJ_TZ)
    if schedule.get("schedule_mode") == "interval":
        return now + datetime.timedelta(seconds=int(schedule.get("interval_seconds") or 3600))
    try:
        hh, mm = [int(x) for x in str(schedule.get("check_time") or "03:00").split(":")]
    except (ValueError, AttributeError):
        hh, mm = 3, 0
    target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if target <= now:
        target += datetime.timedelta(days=1)
    return target


class InspectSchedule(object):
    def __init__(self, path, log=None, defaults=None, legacy_live_cfg=None):
        self.path = path
        self.log = log or (lambda *a, **k: None)
        self.lock = threading.RLock()
        self.wake_event = threading.Event()
        self.data = {t: dict(DEFAULT_SCHEDULE) for t in TARGETS}
        for t, d in (defaults or {}).items():
            if t in self.data:
                self.data[t] = sanitize_schedule(d, self.data[t], strict=False)
        self.load(legacy_live_cfg=legacy_live_cfg)

    def load(self, legacy_live_cfg=None):
        try:
            if os.path.isfile(self.path):
                raw = json.load(open(self.path, encoding="utf-8"))
                if isinstance(raw, dict):
                    with self.lock:
                        for t in TARGETS:
                            if isinstance(raw.get(t), dict):
                                self.data[t] = sanitize_schedule(raw[t], self.data[t], strict=False)
                    return
        except Exception as e:
            self.log("读取巡检计划失败: %s" % e)
        # 首次启用：若旧 live_config.json 已有调度字段，平滑迁移到统一的巡检计划
        if legacy_live_cfg and os.path.isfile(legacy_live_cfg):
            try:
                old = json.load(open(legacy_live_cfg, encoding="utf-8"))
                if isinstance(old, dict):
                    patch = {k: old[k] for k in KEYS if k in old}
                    if patch:
                        with self.lock:
                            self.data["live"] = sanitize_schedule(patch, self.data["live"], strict=False)
                            self.save()
            except Exception as e:
                self.log("迁移直播巡检计划失败: %s" % e)

    def save(self):
        d = os.path.dirname(self.path) or "."
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".inspect_config.", suffix=".tmp", dir=d)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(self.data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.path)

    def get(self, target):
        with self.lock:
            return dict(self.data.get(target) or DEFAULT_SCHEDULE)

    def get_all(self):
        with self.lock:
            return {t: dict(self.data[t]) for t in TARGETS}

    def set(self, target, patch):
        if target not in TARGETS:
            raise ValueError("巡检目标仅支持 vod（点播源）或 live（直播源）")
        with self.lock:
            self.data[target] = sanitize_schedule(patch, self.data[target], strict=True)
            self.save()
            out = dict(self.data[target])
        self.wake()
        return out

    def wake(self):
        self.wake_event.set()

    def wait_or_wake(self, timeout):
        if self.wake_event.wait(timeout=timeout):
            self.wake_event.clear()
            return True
        return False

    def public_json(self):
        out = {}
        for t in TARGETS:
            c = self.get(t)
            nxt = next_run(c) if c["auto_check"] else None
            out[t] = dict(c, timezone="Asia/Shanghai",
                          next_run=nxt.strftime("%Y-%m-%d %H:%M") if nxt else "")
        return out
