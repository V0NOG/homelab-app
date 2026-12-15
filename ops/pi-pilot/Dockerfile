ARG PILOT_BASE=pimedia-mac:pwa-nofade-web815
FROM ${PILOT_BASE}
USER root
RUN python -m pip install --no-cache-dir pytest==8.3.5 pytest-asyncio==0.25.3
ENV PYTHONPATH=/workspace/backend PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /workspace
USER 1000:1000
ENTRYPOINT ["python"]
CMD ["-m", "pytest", "-p", "no:cacheprovider", "-o", "asyncio_default_fixture_loop_scope=function", "backend/tests"]
