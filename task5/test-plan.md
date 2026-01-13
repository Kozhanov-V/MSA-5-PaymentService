# Task5 — План интеграционных и E2E тестов OrchestrPay


| Название | Тип | Компоненты | Предусловия |
|---|---|---|---|
| Happy path: debit → fraud allow → credit → completed | e2e | Zeebe/Camunda, Payment Service, FraudCheck stub, Compliance stub, Notification stub | Деплой BPMN; workers подняты; fraudScenario=ALLOW, transferScenario=SUCCEEDED |
| Fraud deny on-flight: после debit → refund → refunded | e2e | Zeebe/Camunda, Payment Service, FraudCheck stub, Refund handler, Notification+Security stubs | Деплой BPMN; fraudScenario=DENY; debit успешен |
| Manual review approve: MANUAL_REVIEW → user task → ALLOW → completed | e2e | Zeebe/Camunda, Tasklist, Payment Service, FraudCheck stub, Notification stub | Деплой BPMN+form; fraudScenario=MANUAL_REVIEW; оператор завершает задачу manualDecision=ALLOW |
| Manual review deny: MANUAL_REVIEW → user task → DENY → refund | e2e | Zeebe/Camunda, Tasklist, Payment Service, Refund handler, Security notify | Деплой BPMN+form; fraudScenario=MANUAL_REVIEW; оператор завершает задачу manualDecision=DENY |
| Cut-off default allow: MANUAL_REVIEW без ответа до дедлайна → allow → completed | e2e | Zeebe/Camunda, Payment Service, Timer boundary, Transfer handler | fraudScenario=MANUAL_REVIEW; cutoffDuration укорочен для теста (например PT30S); user task не завершается |
| Validation fail: невалидная сумма → failed (без дебета) | e2e | Zeebe/Camunda, Payment Service (validate) | amount <= 0 или отсутствует; ожидаем статус FAILED; refund НЕ вызывается |
| Reserve/debit fail: debit отказан → failed (без зависания) | e2e | Zeebe/Camunda, Payment Service (reserve-funds) | reserveScenario=FAILED; ожидание: статус FAILED/REJECTED, без refund |
| Transfer fail after debit: credit не прошёл → refund обязателен | e2e | Zeebe/Camunda, Payment Service, Transfer handler, Refund handler | debit успешен, transferScenario=FAILED; ожидание: refund выполнен, статус REFUNDED |
| Compliance fail after debit: compliance/AML отклонил → refund | e2e | Zeebe/Camunda, Payment Service, Compliance stub, Refund handler | debit успешен; compliance возвращает FAIL; ожидаем REFUNDED |
| Idempotency: повторный /start с тем же paymentId не создаёт второй инстанс | integration | Payment API, DB (Payment table), Zeebe client | Включён idempotency (dedup по paymentId/idempotencyKey); второй запрос возвращает тот же processInstanceKey либо 409/200 с ссылкой на существующий |
| Idempotency: повторное выполнение job handler (retries) не создаёт дубль side-effects | integration | Zeebe worker, DB/Outbox, External stub (bank/fraud) | Инструментально форсим повтор выполнения одного task (fail first, succeed second); side-effect (например запись “debit requested”) один раз |
| Exactly-once via outbox: статус/событие published один раз при повторе | integration | Payment Service, Outbox (Postgres), Publisher stub | В БД включён outbox; симулируем падение после записи outbox до publish; после рестарта publish происходит ровно один раз |
| Timeout fraud provider: fraud-check таймаут → retry → success allow | integration | Payment Service, FraudCheck stub, Zeebe retries | Fraud stub сначала задерживает ответ > timeout, затем отвечает; ожидаем retry/backoff, затем продолжение |
| Timeout transfer provider: credit таймаут → reconcile/повтор → success | integration | Payment Service, Transfer stub, Zeebe retries | Transfer stub возвращает timeout/unknown; затем “reconcile” даёт SUCCEEDED; процесс завершает COMPLETED |
| Refund retry policy: refund временно недоступен → retries → refunded | integration | Payment Service, Refund stub | Refund stub 2 раза падает (5xx), на 3-й succeed; ожидаем RETRIES и финальный REFUNDED |
| Incident raised when worker отсутствует: процесс должен быть в incident и виден в Operate | e2e | Zeebe/Camunda, Operate | Остановить payment-service; запустить процесс; ожидаем incident на первом service task |
| Recovery after worker restart: после incident + рестарта worker процесс продолжает | e2e | Zeebe/Camunda, Operate, Payment Service | Создать incident (worker down), затем поднять worker; ожидаем продолжение и завершение |
| Correlation/trace propagation: paymentId/correlationId видны в логах всех handlers | integration | Payment Service logging, (stub) Notification publisher | Запуск с заданными ids; проверка логов/событий, что ids присутствуют на каждом шаге |
| Status transitions contract: статусы идут по допустимому state machine | integration | Payment Service, DB, Event publisher | Проверяем, что нет недопустимых переходов (например COMPLETED → REFUNDING) |
| Double-spend safety: нельзя провести credit если debit не подтвержден | integration | Payment Service, DB, Transfer stub | Форсим состояние “debit failed/unknown”; убедиться, что transfer не вызывается |
| No money stuck invariant: если debit был SUCCEEDED и дальше ошибка → обязательно refund | e2e | Zeebe/Camunda, Payment Service, Refund handler | Набор сценариев ошибок после debit (fraud deny, compliance fail, transfer fail) — во всех ожидаем REFUNDED |
| Manual review SLA: user task существует и доступна оператору | e2e | Tasklist, Zeebe | При MANUAL_REVIEW задача появляется в Tasklist с form и assignee/candidate |
| Cut-off audit: срабатывание таймера фиксируется событием/логом | integration | Payment Service (apply-cutoff-allow), Logs/Events | Для cutoffDuration=PT5S проверить лог/событие “cutoff applied” и путь allow |
| Concurrency: 100 параллельных платежей (90% < 5s при allow) | e2e | Zeebe/Camunda, Payment Service, Infra | Нагрузочный прогон (например k6) в тестовом окружении; метрика latency и error-rate |
| Duplicate message delivery: повтор внешнего callback не ломает платеж | integration | Payment Service, Callback endpoint (если есть), DB | Один и тот же callback отправлен 2 раза; ожидаем идемпотентную обработку |
| Security notification on deny/refund: отправка alert в Security | e2e | Payment Service, Security notify stub | Fraud DENY/manual DENY → проверить вызов notify-security и наличие paymentId |
| Customer notification on final status: COMPLETED/REFUNDED/FAILED | e2e | Payment Service, Notification stub | Для трёх финальных статусов проверить, что notify-customer вызван с правильным статусом |
| Data persistence: состояние платежа сохранено и восстанавливается после перезапуска | integration | Payment DB, Payment Service | Запустить процесс, остановить сервис, поднять, убедиться что состояние/идемпотентность сохранились |
| DLQ/poison message: постоянный сбой в handler переводит процесс в incident | integration | Zeebe, Payment Service | Handler всегда падает; после retries создаётся incident; фиксируется в Operate |
