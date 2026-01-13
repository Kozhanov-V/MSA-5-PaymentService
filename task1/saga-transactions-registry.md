# Task1 — Реестр транзакций Saga (OrchestrPay)

Нотация:
- **компенсируемая** — создаёт бизнес-эффект, который *обязательно* умеем откатывать (компенсацией).
- **необратимая** — создаёт бизнес-эффект, который нельзя (или нельзя гарантированно) откатить автоматически.
- **повторяемая** — шаг без “денежного” необратимого эффекта; допускает безопасные повторы (идемпотентность/дедуп).

1. Корреляция/идемпотентность для всех шагов: `paymentId`, `sagaId`, `correlationId`, `idempotencyKey`.
2. Для внешних вызовов предполагается retry/backoff; при исчерпании — инцидент/DLQ и переход в компенсацию (если деньги списаны).

| Транзакция | Описание | Тип | Компенсация |
|---|---|---|---|
| START_PAYMENT_SAGA | Старт оркестрации: создание/восстановление контекста Saga по `paymentId` (Camunda instance + технические метаданные). | повторяемая |  |
| UPSERT_PAYMENT | Создать запись платежа в PostgreSQL (если уже есть — вернуть существующую), зафиксировать `sagaId/correlationId`, начальный статус `PENDING`. | повторяемая |  |
| ACQUIRE_PAYMENT_LOCK | Взять распределённый lock по `paymentId` (Redis) для защиты от параллельных запусков/дубликатов. | повторяемая | RELEASE_PAYMENT_LOCK |
| RELEASE_PAYMENT_LOCK | Освободить lock (в конце процесса или при аварийном выходе). | повторяемая |  |
| REQUEST_DEBIT_CUSTOMER | Инициировать списание средств у банка/шлюза (debit/charge) по `paymentId` + `idempotencyKey`. Сохраняем `debitTxId`. | **компенсируемая** | REQUEST_REFUND_CUSTOMER |
| RECORD_DEBIT_RESULT | Зафиксировать результат списания в PostgreSQL (сумма/валюта/`debitTxId`/время). | повторяемая |  |
| REQUEST_FRAUD_CHECK | Отправить платёж на antifraud (внутренние правила + внешние провайдеры). Ответ: `ALLOW/DENY/MANUAL_REVIEW`. | повторяемая |  |
| RECORD_FRAUD_DECISION | Зафиксировать первичное решение antifraud в PostgreSQL/Redis (кэширование результата). | повторяемая |  |
| CREATE_MANUAL_REVIEW_CASE | Если `MANUAL_REVIEW`: создать кейс для оператора (security/support queue), связать с `paymentId`, поставить статус `ON_HOLD`. | компенсируемая | CLOSE_MANUAL_REVIEW_CASE |
| START_MANUAL_REVIEW_CUTOFF_TIMER | Запустить таймер ожидания решения оператора на 20 минут (cut-off). | повторяемая | CANCEL_MANUAL_REVIEW_CUTOFF_TIMER |
| AWAIT_MANUAL_REVIEW_DECISION | Ожидание события от оператора: `ALLOW` или `DENY`. (BPMN message/correlation по `paymentId`). | повторяемая |  |
| APPLY_CUTOFF_DEFAULT_ALLOW | Если таймер истёк и решения нет — применить правило cut-off: считать `ALLOW` по умолчанию. | повторяемая |  |
| CANCEL_MANUAL_REVIEW_CUTOFF_TIMER | Отменить таймер при получении решения оператора (или при уходе в компенсацию). | повторяемая |  |
| CLOSE_MANUAL_REVIEW_CASE | Закрыть ручной кейс при финализации (успех/отклонение/компенсация), чтобы не оставалось “висящих” задач. | повторяемая |  |
| REQUEST_COMPLIANCE_CHECK | Запрос во внешние compliance/AML/лимиты (вне скоупа реализации): результат `PASS/FAIL`. | повторяемая |  |
| RECORD_COMPLIANCE_RESULT | Зафиксировать результат compliance/AML (для аудита/безопасности). | повторяемая |  |
| CREDIT_MERCHANT | Перевести деньги контрагенту/мерчанту (payout/transfer). Если этот шаг выполнен — платёж финансово завершён. | **необратимая** |  |
| RECORD_MERCHANT_CREDIT | Зафиксировать результат перевода мерчанту (txId/время/статус) в PostgreSQL. | повторяемая |  |
| SET_PAYMENT_COMPLETED | Обновить статус платежа: `COMPLETED` (после `CREDIT_MERCHANT`). | повторяемая |  |
| SET_PAYMENT_REJECTED | Обновить статус платежа: `REJECTED` (при `DENY` или `FAIL` проверок до выплаты мерчанту). | повторяемая |  |
| SET_PAYMENT_REFUNDING | Обновить статус платежа: `REFUNDING` (компенсация запущена после списания). | повторяемая |  |
| REQUEST_REFUND_CUSTOMER | Компенсация: инициировать возврат клиенту (refund/reversal) по `paymentId` + `idempotencyKey`, сохранить `refundTxId`. | **необратимая** |  |
| RECORD_REFUND_RESULT | Зафиксировать результат возврата (txId/время/статус) в PostgreSQL. | повторяемая |  |
| SET_PAYMENT_REFUNDED | Обновить статус платежа: `REFUNDED` (возврат выполнен). | повторяемая |  |
| NOTIFY_CUSTOMER_STATUS | Отправить уведомление клиенту о статусе (PENDING/ON_HOLD/COMPLETED/REJECTED/REFUNDED). | повторяемая |  |
| NOTIFY_SECURITY_ALERT | При `DENY` или подозрительных кейсах: уведомить безопасность (event/case link, причины/правила). | повторяемая |  |
| PUBLISH_PAYMENT_STATUS_EVENT | Публикация доменного события (outbox) для Support/финансов/аналитики: `PaymentStatusChanged`. | повторяемая |  |
| ARCHIVE_SAGA_TECH_STATE | Финализировать/заархивировать тех. состояние Saga (Camunda incident resolved + отметка в PostgreSQL). | повторяемая |  |

1. Если **REQUEST_DEBIT_CUSTOMER** успешен, но далее случился `DENY/FAIL/TIMEOUT` (fraud/compliance/интеграции) **до** выплаты мерчанту — обязателен **REQUEST_REFUND_CUSTOMER**.
2. Если процесс упал после списания (например, авария оркестратора), при восстановлении Saga по `paymentId` проверяем: списание было? если да и нет `CREDIT_MERCHANT` — запускаем компенсацию.
