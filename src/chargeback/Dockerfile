# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
FROM node:22-alpine AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY backend/ ./backend/
RUN pip install --no-cache-dir "./backend[mysql,postgres]"
COPY --from=ui /ui/dist ./frontend/dist
ENV CHARGEBACK_STATIC_DIR=/app/frontend/dist
EXPOSE 8000
CMD ["getafix-chargeback", "--host", "0.0.0.0", "--port", "8000"]
