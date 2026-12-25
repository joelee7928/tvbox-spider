# -*- coding: utf-8 -*-
"""管理台运行时设置与登录鉴权。

settings.json 持久化内容：
  password_hash    管理台登录密码（PBKDF2-HMAC-SHA256 加盐哈希，不落明文）
  password_set_at  最近改密时间戳
  secret           会话签名密钥（随机生成）
  public_base_url  公网访问地址（如 https://tv.example.com），留空则使用默认地址

首次启动时若未配置密码：优先使用环境变量 ADMIN_PASSWORD，否则随机生成一个初始密码，
仅在启动日志中打印一次（配置文件只保存哈希）。
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import tempfile
import threading
import time

COOKIE_NAME = "tvbox_admin"
SESSION_TTL = 7 * 86400
PBKDF2_ROUNDS = 120000
MIN_PASSWORD_LEN = 6
_PW_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _b64e(raw):
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _hash_password(password, salt=None, rounds=PBKDF2_ROUNDS):
    salt = salt if salt is not None else os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", str(password).encode("utf-8"), salt, rounds)
    return "pbkdf2_sha256$%d$%s$%s" % (rounds, salt.hex(), digest.hex())


def _check_password(password, stored):
    try:
        algo, rounds, salt_hex, want = str(stored or "").split("$")
        if algo != "pbkdf2_sha256":
            return False
        got = hashlib.pbkdf2_hmac("sha256", str(password).encode("utf-8"),
                                  bytes.fromhex(salt_hex), int(rounds)).hex()
        return hmac.compare_digest(got, want)
    except Exception:
        return False


class Settings(object):
    def __init__(self, path, env_password="", env_public_base=""):
        self.path = path
        self.lock = threading.RLock()
        self.data = {"password_hash": "", "password_set_at": 0, "secret": "", "public_base_url": ""}
        self.initial_password = ""
        self.load()
        dirty = False
        if not self.data.get("secret"):
            self.data["secret"] = secrets.token_hex(32)
            dirty = True
        env_pw = (env_password or "").strip()
        if env_pw and not self.data.get("password_hash"):
            self.data["password_hash"] = _hash_password(env_pw)
            self.data["password_set_at"] = int(time.time())
            dirty = True
        if not self.data.get("password_hash"):
            # 首次启动：生成随机初始密码，仅在日志中输出一次
            self.initial_password = "".join(secrets.choice(_PW_ALPHABET) for _ in range(12))
            self.data["password_hash"] = _hash_password(self.initial_password)
            self.data["password_set_at"] = int(time.time())
            dirty = True
        env_base = (env_public_base or "").strip().rstrip("/")
        if env_base and not self.data.get("public_base_url"):
            self.data["public_base_url"] = env_base
            dirty = True
        if dirty:
            self.save()

    # ---------- 持久化 ----------
    def load(self):
        try:
            if os.path.isfile(self.path):
                d = json.load(open(self.path, encoding="utf-8"))
                if isinstance(d, dict):
                    for k in self.data:
                        if k in d and d[k] is not None:
                            self.data[k] = d[k]
        except Exception:
            pass
        self.data["password_hash"] = str(self.data.get("password_hash") or "")
        self.data["secret"] = str(self.data.get("secret") or "")
        self.data["public_base_url"] = str(self.data.get("public_base_url") or "").rstrip("/")

    def save(self):
        with self.lock:
            d = os.path.dirname(self.path) or "."
            try:
                os.makedirs(d, exist_ok=True)
                fd, tmp = tempfile.mkstemp(prefix=".settings.", suffix=".tmp", dir=d)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(self.data, f, ensure_ascii=False, indent=2)
                os.replace(tmp, self.path)
            except Exception:
                pass

    # ---------- 公网访问地址 ----------
    def get_public_base(self):
        with self.lock:
            return str(self.data.get("public_base_url") or "").rstrip("/")

    def set_public_base(self, url):
        url = str(url or "").strip().rstrip("/")
        if url and not url.startswith(("http://", "https://")):
            raise ValueError("公网地址需以 http:// 或 https:// 开头")
        if url and (" " in url or "\n" in url):
            raise ValueError("公网地址格式不正确")
        with self.lock:
            self.data["public_base_url"] = url
            self.save()
        return url

    # ---------- 密码 ----------
    @property
    def has_password(self):
        with self.lock:
            return bool(self.data.get("password_hash"))

    def verify_password(self, password):
        with self.lock:
            return _check_password(password, self.data.get("password_hash"))

    def set_password(self, new_password, old_password=None, require_old=True):
        new_password = str(new_password or "")
        if len(new_password) < MIN_PASSWORD_LEN:
            raise ValueError("密码长度至少 %d 位" % MIN_PASSWORD_LEN)
        with self.lock:
            if require_old and self.has_password:
                if not _check_password(old_password or "", self.data.get("password_hash")):
                    raise ValueError("原密码不正确")
            self.data["password_hash"] = _hash_password(new_password)
            self.data["password_set_at"] = int(time.time())
            self.initial_password = ""
            self.save()
        return True

    def password_version(self):
        with self.lock:
            return hashlib.sha256(self.data["password_hash"].encode("utf-8")).hexdigest()[:12] if self.data.get("password_hash") else ""

    # ---------- 会话令牌 ----------
    def make_token(self, ttl=SESSION_TTL):
        with self.lock:
            payload = {"u": "admin", "exp": int(time.time()) + int(ttl), "v": self.password_version()}
            body = _b64e(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
            sig = _b64e(hmac.new(self.data["secret"].encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
        return body + "." + sig

    def verify_token(self, token):
        try:
            body, sig = str(token or "").split(".", 1)
            with self.lock:
                want = _b64e(hmac.new(self.data["secret"].encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
                if not hmac.compare_digest(sig, want):
                    return False
            payload = json.loads(_b64d(body).decode("utf-8"))
            if payload.get("u") != "admin" or int(payload.get("exp") or 0) < int(time.time()):
                return False
            return payload.get("v") == self.password_version()
        except Exception:
            return False

    @staticmethod
    def parse_cookies(header):
        out = {}
        for part in str(header or "").split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                out[k.strip()] = v.strip()
        return out

    def cookie_from_token(self, token, max_age=SESSION_TTL, secure=False):
        c = "%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d" % (COOKIE_NAME, token, int(max_age))
        if secure:
            c += "; Secure"
        return c

    def clear_cookie(self):
        return "%s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" % COOKIE_NAME

    def info(self):
        with self.lock:
            return {"public_base_url": self.data.get("public_base_url") or "",
                    "has_password": bool(self.data.get("password_hash")),
                    "password_set_at": int(self.data.get("password_set_at") or 0)}
