# Task4.2 — Camunda 8 (Zeebe) payment-process prototype

## Что поднимается
- Zeebe (broker)
- Elasticsearch
- Operate (http://localhost:8081)
- Tasklist (http://localhost:8082)
- deploy-process (деплой `process.bpmn` + `manual-review.form`)
- payment-service (workers + REST API) (http://localhost:3000)

Логин/пароль для UI (если спросит): `demo/demo`.

## Запуск
```bash
cd Task4.2
docker compose up --build
