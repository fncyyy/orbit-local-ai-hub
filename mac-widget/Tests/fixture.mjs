import http from 'node:http';
import { writeFileSync } from 'node:fs';
const runtime = { model: { alias: 'Fixture model' }, throughput: { tokensPerSecond: 45.4 }, context: { usedTokens: 17979, totalTokens: 72192, percent: 24.9, measured: true }, healthy: true, sessionId: '42:' };
let stopped = false;
let attempts = 0;
const actions = [];
const requests = [];
const server = http.createServer((request, response) => {
  const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  if (request.method === 'POST' && request.url === '/reset') {
    stopped = false; attempts = 0; actions.length = 0; requests.length = 0;
    return json(200, { reset: true });
  }
  requests.push(`${request.method} ${request.url}`);
  if (request.method === 'GET' && request.url === '/api/dashboard') return json(200, { runtime: stopped ? null : runtime, services: [{ id: 'llama-cpp', managed: false, state: 'stopped' }, { id: 'fixture-inference', managed: true, state: stopped ? 'stopped' : 'running', pid: 42 }] });
  if (request.method === 'GET' && request.url === '/api/services/fixture-inference/logs') return json(200, { logs: [{ at: '2026-10-06T18:00:00Z', message: 'host llama[42]: prompt eval time = 100 ms / 300 tokens (0.33 ms per token, 3000.00 tokens per second)' }] });
  if (request.method === 'POST' && request.url === '/api/services/fixture-inference/restart') {
    actions.push('restart');
    if (++attempts === 1) return json(409, { error: 'Wait for active inference work to finish' });
    return json(202, { detail: 'Launch started' });
  }
  if (request.method === 'POST' && request.url === '/api/services/fixture-inference/stop') { actions.push('stop'); stopped = true; return json(200, { state: 'stopped' }); }
  if (request.url === '/actions') return json(200, actions);
  if (request.url === '/requests') return json(200, requests);
  return json(404, { error: 'Fixture unavailable' });
});
server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}`;
  if (process.argv[2]) writeFileSync(process.argv[2], url);
  process.stdout.write(`Widget test fixture: ${url}\n`);
});
