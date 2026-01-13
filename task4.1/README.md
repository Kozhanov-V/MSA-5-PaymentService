# Task4.1 — BPMN диаграмма платежного процесса OrchestrPay

Файл процесса: `process.bpmn` (Camunda 8 / Zeebe BPMN).

## Что отражено в диаграмме
- Happy path: UPSERT -> DEBIT -> Fraud(ALLOW) -> Compliance(PASS) -> CREDIT -> COMPLETED + параллельные уведомления.
- Компенсации: после успешного DEBIT любой DENY/FAIL ведёт в REFUNDING -> REFUND -> REFUNDED + уведомления (включая Security).
- Antifraud:
    - ALLOW: продолжаем процесс
    - DENY: автоматический refund
    - MANUAL_REVIEW: статус ON_HOLD + user task в Tasklist + таймер cut-off
- Cut-off:
    - boundary timer на user task: по истечении (по умолчанию 20 минут) применяется `APPLY_CUTOFF_DEFAULT_ALLOW`

## Переменные (ожидаемые)
- `debitStatus`: `SUCCEEDED | DECLINED | UNKNOWN`
- `fraudDecision`: `ALLOW | DENY | MANUAL_REVIEW`
- `manualDecision`: `ALLOW | DENY` (заполняется оператором в Tasklist или шагом cut-off)
- `complianceDecision`: `PASS | FAIL`
- `creditStatus`: `SUCCEEDED | FAILED | UNKNOWN`
- `refundStatus`: `SUCCEEDED | FAILED | UNKNOWN`
- `cutoffDuration`: опционально, ISO-8601 duration (например `PT30S`), иначе `PT20M`
