# 关系工作台 —— 生产镜像
#
# 设计取舍：
# 1. slim 基础镜像（约 50MB）+ 只装两个可选依赖（numpy / requests）。
#    核心功能是纯标准库的，这个镜像能跑起来靠的不是 Python 包，是代码本身。
# 2. 非 root 运行。容器里 root 权限没有任何好处，只有更大的爆炸半径。
# 3. /data 是唯一需要持久化的目录（数据库、台账、日志、向量索引）。
from python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MRW_HOST=0.0.0.0 \
    MRW_PORT=8770 \
    MRW_DATA_DIR=/data

WORKDIR /app

# 先装依赖再拷代码，让依赖层能命中缓存
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY server/ /app/server/
COPY plugin/ /app/plugin/
COPY web/dist/ /app/web/dist/
COPY config.example.json /app/config.example.json

RUN useradd --create-home --uid 10001 mrw \
    && mkdir -p /data \
    && chown -R mrw:mrw /app /data
USER mrw

VOLUME ["/data"]
EXPOSE 8770

# 健康检查走 /api/health：它同时反映知识库加载状态和模型可用性
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request,sys; \
sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8770/api/health', timeout=4).status==200 else 1)"

CMD ["python", "-X", "utf8", "server/app.py", "--host", "0.0.0.0", "--port", "8770"]
