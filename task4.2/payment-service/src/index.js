'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const pino = require('pino');
const pretty = require('pino-pretty');

const { ZBClient } = require('zeebe-node');

const LOG = pino(pretty({ colorize: true, translateTime: 'SYS:standard' }));
const ZEEBE_ADDRESS = process.env.ZEEBE_ADDRESS || 'localhost:26500';
const PROCESS_ID = process.env.PROCESS_ID || 'payment-process';
const PORT = Number(process.env.PORT || 3000);

const zbc = new ZBClient(ZEEBE_ADDRESS, { useTLS: false });

function logJobStart(job, extra = {}) {
  LOG.info(
    {
      jobKey: job.key,
      type: job.type,
      processInstanceKey: job.processInstanceKey,
      elementId: job.elementId,
      variables: job.variables,
      headers: job.customHeaders,
      ...extra
    },
    'Working in job'
  );
}

function registerWorker(taskType, handler) {
  zbc.createWorker({
    taskType,
    taskHandler: async (job) => {
      logJobStart(job);
      const resultVars = await handler(job);
      await job.complete(resultVars || {});
      LOG.info({ jobKey: job.key, type: job.type }, 'completed job successfully');
    },
    maxJobsToActivate: 5,
    timeout: 60_000,
    pollInterval: 1_000
  });
  LOG.info({ taskType }, 'started worker for jobs');
}

registerWorker('validate-payment', async (job) => {
  const { amount } = job.variables;
  const ok = typeof amount === 'number' && isFinite(amount) && amount > 0;
  return { validationStatus: ok ? 'OK' : 'FAILED' };
});

registerWorker('reserve-funds', async (job) => {
  const { reserveScenario } = job.variables;
  const status = reserveScenario === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
  return { reserveStatus: status };
});

registerWorker('fraud-check', async (job) => {
  const { fraudScenario } = job.variables;
  let fraudDecision = 'ALLOW';
  if (fraudScenario === 'DENY') fraudDecision = 'DENY';
  if (fraudScenario === 'MANUAL_REVIEW') fraudDecision = 'MANUAL_REVIEW';
  return { fraudDecision };
});

registerWorker('apply-cutoff-allow', async (_job) => {
  return { manualDecision: 'ALLOW', fraudDecision: 'ALLOW' };
});

registerWorker('compliance-check', async (job) => {
  const { complianceScenario } = job.variables;
  const complianceDecision = complianceScenario === 'FAIL' ? 'FAIL' : 'PASS';
  return { complianceDecision };
});

registerWorker('transfer-funds', async (job) => {
  const { transferScenario } = job.variables;
  const status = transferScenario === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
  return { transferStatus: status };
});

registerWorker('refund-customer', async (_job) => {
  return { refundStatus: 'SUCCEEDED' };
});

registerWorker('mark-status', async (job) => {
  const status = job.customHeaders?.status || 'UNKNOWN';
  return { paymentStatus: status };
});

registerWorker('notify-customer', async (job) => {
  const status = job.customHeaders?.status || job.variables?.paymentStatus || 'UNKNOWN';
  LOG.info({ status }, 'Notify customer (stub)');
  return {};
});

registerWorker('publish-status', async (job) => {
  const status = job.customHeaders?.status || job.variables?.paymentStatus || 'UNKNOWN';
  LOG.info({ status }, 'Publish status event (stub)');
  return {};
});

registerWorker('notify-security', async (job) => {
  LOG.warn({ fraudDecision: job.variables?.fraudDecision, manualDecision: job.variables?.manualDecision }, 'Notify security (stub)');
  return {};
});

const app = express();
app.use(express.json());

app.get('/health', (_req, res) => res.json({ ok: true, zeebe: ZEEBE_ADDRESS, processId: PROCESS_ID }));

app.post('/start', async (req, res) => {
  try {
    const paymentId = req.body.paymentId || `pay_${uuidv4()}`;
    const correlationId = req.body.correlationId || `corr_${uuidv4()}`;
    const amount = typeof req.body.amount === 'number' ? req.body.amount : 100;

    const variables = {
      paymentId,
      correlationId,
      amount,
      fraudScenario: req.body.fraudScenario || 'ALLOW',
      reserveScenario: req.body.reserveScenario || 'SUCCEEDED',
      transferScenario: req.body.transferScenario || 'SUCCEEDED',
      cutoffDuration: req.body.cutoffDuration,
      complianceScenario: req.body.complianceScenario
    };

    const pi = await zbc.createProcessInstance({
      bpmnProcessId: PROCESS_ID,
      variables
    });

    LOG.info({ paymentId, processInstanceKey: pi.processInstanceKey, variables }, 'Process instance started');

    res.status(202).json({
      processId: PROCESS_ID,
      processInstanceKey: pi.processInstanceKey,
      paymentId,
      correlationId,
      variables
    });
  } catch (e) {
    LOG.error({ err: e }, 'Failed to start process instance');
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.listen(PORT, () => {
  LOG.info({ PORT, ZEEBE_ADDRESS, PROCESS_ID }, 'payment-service started');
});
