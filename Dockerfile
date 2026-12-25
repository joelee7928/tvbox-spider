# 可替换为任意 python:3.11-slim 镜像源（例如国内镜像 docker.m.daocloud.io/library/python:3.11-slim）
ARG PYTHON_IMAGE=python:3.11-slim
FROM ${PYTHON_IMAGE}

ENV TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HOME=/data

RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt /app/
RUN pip install -r /app/requirements.txt
COPY app /app
# 镜像内不带任何站源脚本（app/plugins 仅保留空目录），站源由用户自行导入 / 挂载
RUN mkdir -p /app/plugins /data/plugins_user

VOLUME ["/data"]
EXPOSE 8901
HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8901/health', timeout=3)" || exit 1
CMD ["python", "-u", "main.py"]
