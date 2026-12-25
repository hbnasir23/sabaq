import client from 'prom-client';

// Prometheus metrics, scraped from GET /metrics. One registry per app instance
// so tests can create many apps without "metric already registered" errors.
export function createMetrics() {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry });

  const httpDuration = new client.Histogram({
    name: 'sabaq_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.3, 1, 3, 10],
    registers: [registry],
  });
  const inbound = new client.Counter({
    name: 'sabaq_inbound_messages_total',
    help: 'WhatsApp messages received, by type and outcome',
    labelNames: ['type', 'outcome'], // outcome: processed | duplicate | ignored | error
    registers: [registry],
  });
  const outbound = new client.Counter({
    name: 'sabaq_outbound_messages_total',
    help: 'Messages sent to learners',
    labelNames: ['status'], // sent | simulated | failed
    registers: [registry],
  });
  const grading = new client.Counter({
    name: 'sabaq_grading_total',
    help: 'Answers graded, by method and result',
    labelNames: ['graded_by', 'correct'],
    registers: [registry],
  });
  const llm = new client.Histogram({
    name: 'sabaq_llm_call_duration_seconds',
    help: 'LLM call latency, by task and outcome',
    labelNames: ['task', 'outcome'], // outcome: ok | error | timeout
    buckets: [0.25, 0.5, 1, 2, 4, 8, 15],
    registers: [registry],
  });

  const help = new client.Counter({
    name: 'sabaq_help_requests_total',
    help: 'Questions learners asked mid-exercise, by kind (english | other | unknown)',
    labelNames: ['kind'],
    registers: [registry],
  });

  return { registry, httpDuration, inbound, outbound, grading, llm, help };
}
