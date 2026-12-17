/**
 * The request id of an error: every error built from an answer reports the
 * answer's `X-Request-Id` header.
 *
 * The id is on EVERY answer of both APIs, as a header. The error body repeats it
 * (`error.request_id` from the vector API, `detail.request_id` from the agent
 * API), but only when the body has that shape; the header does not depend on the
 * body. So the header is the one source, and nothing here reads the body for it.
 *
 * THE BODIES BELOW FOLLOW THE SERVERS' CODE, written by hand from it and not
 * captured from a running server: vectordb's envelope (`error` with `code`,
 * `message`, `details`, `request_id`, `documentation_url`) from
 * `backend/middleware/errorHandler.js` and `withRequestId` in
 * `backend/utils/requestContext.js`, and the control plane's
 * `{ detail: { code, message, request_id } }` from
 * `api/middleware/request_id.py` and `shared/api_errors.py`. The header and the
 * body carry the SAME id in each fixture, and every test asserts the error's id
 * equals both, so a fixture whose two ids drifted apart would fail on its own.
 * That a server always sends the two equal is that server's own guarantee (its
 * request-id middleware and its tests); this SDK reads only the header and does
 * not check it.
 *
 * Covered: the HTTP client (every status), the vector client and the memory
 * client over the real HTTP stack (nock), and the agent helper (spawn, reads,
 * cancel, messages, peers, the payload fallback) with only `fetch` stubbed.
 */

import nock from 'nock';
import { AetherfyVectorsClient } from '../../src/client';
import { HttpClient } from '../../src/http/client';
import { MemoryClient } from '../../src/memory';
import { DistanceMetric } from '../../src/models';
import {
  createErrorFromResponse,
  AuthenticationError,
  CollectionNotFoundError,
  SchemaNotFoundError,
} from '../../src/exceptions';
import * as agent from '../../src/agent';
import { waiting } from '../../src/agent/http';
import { peerCache } from '../../src/agent/peers';
import {
  AgentError,
  AgentTransportError,
  MailboxFull,
  MessageError,
  MessageRateLimited,
  MessageTooLarge,
  NotARun,
  PayloadTooLarge,
  PayloadUnavailable,
  PeerHasNoUrl,
  PeerLookupError,
  PeerNotFound,
  RecipientEnded,
  RunAccessDenied,
  RunCancelError,
  RunLineFull,
  RunNotFound,
  RunReadError,
  SpawnError,
  WaitTimeoutInvalid,
} from '../../src/agent/errors';

const RID = 'req_3f9c1a7e5b2d4c60';
const CP_RID = '0b6f1d52-8f3a-4c0e-9a57-2d41e6c8b7a3';

/** vectordb's error envelope, as errorHandler.js and requestId.js answer it. */
function vectordbError(code: string, message = 'refused') {
  return {
    error: {
      code,
      message,
      details: {},
      request_id: RID,
      documentation_url: `https://docs.aetherfy.com/errors/${code.toLowerCase()}`,
    },
  };
}

/** The control plane's error envelope: `detail` holds the code, message and request id. */
function controlPlaneError(code: string, message = 'refused') {
  return { detail: { code, message, request_id: CP_RID } };
}

function bodyId(body: Record<string, { request_id: string }>): string {
  return (body.error ?? body.detail).request_id;
}

// --------------------------------------------------------------------------- the HTTP client

describe('the HTTP client', () => {
  afterEach(() => nock.cleanAll());

  it.each([
    [400, 'VALIDATION_ERROR'],
    [401, 'INVALID_API_KEY'],
    [403, 'PERMISSION_DENIED'],
    [404, 'COLLECTION_NOT_FOUND'],
    [409, 'COLLECTION_IN_USE'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [422, 'INVALID_FILTER'],
    [429, 'RATE_LIMIT_EXCEEDED'],
    [500, 'INTERNAL_ERROR'],
    [502, 'BAD_GATEWAY'],
    [503, 'SERVICE_UNAVAILABLE'],
    [504, 'GATEWAY_TIMEOUT'],
  ])('a %s carries the headers id', async (status, code) => {
    const body = vectordbError(code);
    nock('https://api.example.com')
      .get('/x')
      .reply(status, body, { 'X-Request-Id': RID });

    const error = await new HttpClient({ enableConnectionPooling: false })
      .get('https://api.example.com/x')
      .catch(e => e);

    expect(error.status).toBe(status);
    expect(error.requestId).toBe(RID);
    expect(error.requestId).toBe(bodyId(body));
  });

  it.each([
    ['a string error', { error: 'Internal server error' }],
    ['a flat message', { message: 'Internal server error' }],
    ['no body', ''],
    ['a page, not json', '<html>Bad Gateway</html>'],
  ])('the id does not depend on the body: %s', async (_name, body) => {
    nock('https://api.example.com')
      .get('/x')
      .reply(502, body, { 'X-Request-Id': RID });

    const error = await new HttpClient({ enableConnectionPooling: false })
      .get('https://api.example.com/x')
      .catch(e => e);

    expect(error.requestId).toBe(RID);
  });

  it('the header is the source when the body names another id', async () => {
    // That the two are always equal is the servers' own guarantee (their
    // request-id middleware and its tests), not something this SDK checks.
    const body = vectordbError('COLLECTION_NOT_FOUND');
    body.error.request_id = 'req_somebody_elses';
    nock('https://api.example.com')
      .get('/x')
      .reply(404, body, { 'X-Request-Id': RID });

    const error = await new HttpClient({ enableConnectionPooling: false })
      .get('https://api.example.com/x')
      .catch(e => e);

    expect(error.requestId).toBe(RID);
  });

  it('an answer without the header has no id, whatever the body says', async () => {
    // THE CONTROL OF THE OLD READ. Before, the id was read from a top-level
    // `requestId` in the body, which no server ever sent. A body carrying that
    // key, or the nested `request_id`, and no header gives undefined: a parser
    // reading either body key turns this red.
    nock('https://api.example.com')
      .get('/x')
      .reply(500, {
        ...vectordbError('INTERNAL_ERROR'),
        requestId: 'req_top_level',
      });

    const error = await new HttpClient({ enableConnectionPooling: false })
      .get('https://api.example.com/x')
      .catch(e => e);

    expect(error.requestId).toBeUndefined();
  });
});

// --------------------------------------------------------------------------- every class the factory builds

describe('createErrorFromResponse', () => {
  // The id is stamped on whatever subclass the factory picks, so a class whose
  // constructor takes no request id still reports it. One row per branch.
  it.each([
    [400, 'INVALID_FILTER'],
    [400, 'INVALID_REQUEST_FIELD'],
    [400, 'VALIDATION_ERROR'],
    [401, 'INVALID_API_KEY'],
    [403, 'PLAN_LIMIT_EXCEEDED'],
    [403, 'AGENT_KEY_WORKSPACE_FORBIDDEN'],
    [403, 'AGENT_ACCESS_LEVEL_INSUFFICIENT'],
    [403, 'COLLECTION_PROTECTED'],
    [403, 'AUTH_AGENT_KEY_OUT_OF_SCOPE'],
    [403, 'PERMISSION_DENIED'],
    [404, 'COLLECTION_NOT_FOUND'],
    [404, 'POINT_NOT_FOUND'],
    [404, 'WORKSPACE_NOT_FOUND'],
    [404, 'SCHEMA_NOT_DEFINED'],
    [404, 'NOT_FOUND'],
    [409, 'COLLECTION_IN_USE'],
    [409, 'COLLECTION_EXISTS_IN_OTHER_REGION'],
    [409, 'CONFLICT'],
    [422, 'VALIDATION_ERROR'],
    [429, 'STORAGE_LIMIT_EXCEEDED'],
    [429, 'RATE_LIMIT_EXCEEDED'],
    [502, 'BAD_GATEWAY'],
    [503, 'SERVICE_UNAVAILABLE'],
    [504, 'GATEWAY_TIMEOUT'],
    [500, 'INTERNAL_ERROR'],
  ])('a %s %s carries the id it was given', (status, code) => {
    const error = createErrorFromResponse(
      vectordbError(code),
      status,
      'status text',
      RID
    );

    expect(error.requestId).toBe(RID);
  });
});

// --------------------------------------------------------------------------- the vector client and the memory client

const BASE = 'https://vectors.aetherfy.com';
const WS_PATH = '/api/v1/workspaces/home';

function client(): AetherfyVectorsClient {
  return new AetherfyVectorsClient({
    apiKey: 'afy_test_1234567890123456',
    workspace: 'home',
    enableConnectionPooling: false,
  });
}

describe('the vector client', () => {
  afterEach(() => nock.cleanAll());

  it('throws with the headers id on a 404', async () => {
    const body = vectordbError('COLLECTION_NOT_FOUND', "'docs' not found");
    nock(BASE)
      .post(`${WS_PATH}/collections`)
      .reply(404, body, { 'X-Request-Id': RID });

    const error = await client()
      .createCollection('docs', { size: 3, distance: DistanceMetric.COSINE })
      .catch(e => e);

    expect(error).toBeInstanceOf(CollectionNotFoundError);
    expect(error.requestId).toBe(RID);
    expect(error.requestId).toBe(bodyId(body));
  });

  it('throws with the headers id on a 401', async () => {
    const body = vectordbError('INVALID_API_KEY', 'Invalid API key');
    nock(BASE)
      .post(`${WS_PATH}/collections`)
      .reply(401, body, { 'X-Request-Id': RID });

    const error = await client()
      .createCollection('docs', { size: 3, distance: DistanceMetric.COSINE })
      .catch(e => e);

    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.requestId).toBe(RID);
  });

  it('an error the client replaces with a more specific one keeps the id', async () => {
    // deleteSchema turns the server's 404 into a SchemaNotFoundError
    // (src/client.ts, `carrying`): the replacement reports the same id.
    const body = vectordbError('COLLECTION_NOT_FOUND', "'docs' not found");
    nock(BASE)
      .delete(`${WS_PATH}/collections/docs/schema`)
      .reply(404, body, { 'X-Request-Id': RID });

    const error = await client()
      .deleteSchema('docs')
      .catch(e => e);

    expect(error).toBeInstanceOf(SchemaNotFoundError);
    expect(error.requestId).toBe(RID);
    expect(error.requestId).toBe(bodyId(body));
  });

  it('a request that got no answer has no id', async () => {
    const http = new HttpClient({ enableConnectionPooling: false });
    (
      http as unknown as {
        axiosInstance: { request: () => Promise<unknown> };
      }
    ).axiosInstance.request = () =>
      Promise.reject(
        Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
      );

    const error = await http.get('https://api.example.com/x').catch(e => e);

    expect(error.message).toContain('Network error');
    expect(error.requestId).toBeUndefined();
  });

  it('the region discovery failure carries the headers id', async () => {
    const body = vectordbError('INVALID_API_KEY', 'Invalid API key');
    nock(BASE).get('/api/v1/regions').reply(401, body, { 'X-Request-Id': RID });

    const error = await AetherfyVectorsClient.create({
      apiKey: 'afy_test_1234567890123456',
      workspace: 'home',
      apiRegion: 'eu-central-1',
      enableConnectionPooling: false,
    }).catch(e => e);

    expect(error.requestId).toBe(RID);
    expect(error.requestId).toBe(bodyId(body));
  });
});

describe('the memory client', () => {
  afterEach(() => nock.cleanAll());

  it('throws what the vector client threw, with its id', async () => {
    const body = vectordbError('INVALID_API_KEY', 'Invalid API key');
    nock(BASE)
      .get(`${WS_PATH}/collections/kb`)
      .reply(401, body, { 'X-Request-Id': RID });

    const error = await new MemoryClient({ client: client() })
      .createNamespace('kb')
      .catch(e => e);

    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.requestId).toBe(RID);
    expect(error.requestId).toBe(bodyId(body));
  });
});

// --------------------------------------------------------------------------- the agent helper

const API_URL = 'https://agents.aetherfy.com/api/v1';
const RUN = '44444444-4444-4444-4444-444444444444';
const realFetch = global.fetch;

const ENV: Record<string, string> = {
  AETHERFY_API_URL: API_URL,
  AETHERFY_API_KEY: 'afy_test_key',
  AETHERFY_AGENT_ID: 'parent-agent-id',
  AETHERFY_SPAWN_URL: `${API_URL}/agents/{id}/spawn`,
  AETHERFY_PEERS_URL: `${API_URL}/agents/{id}/peers`,
  AETHERFY_DEPLOYMENT_ID: RUN,
  AETHERFY_SPAWN_ID: RUN,
};

/** The control plane answers with `status`, `body` and its id in the header; only `fetch` is stubbed. */
function refuse(status: number, body: unknown, requestId: string | null) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (requestId !== null) headers['X-Request-Id'] = requestId;
  global.fetch = jest.fn(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers }))
  ) as unknown as typeof fetch;
}

async function drain(iterator: AsyncIterableIterator<unknown>) {
  for await (const item of iterator) void item;
}

/** What a failed call throws, as far as these tests read it. */
interface Failure {
  requestId?: string;
  constructor: unknown;
}

type Case = [string, () => Promise<unknown>, number, string, unknown];

const CASES: Case[] = [
  [
    'spawn: payload too large',
    () => agent.spawn('worker', {}),
    413,
    'RUN_PAYLOAD_TOO_LARGE',
    PayloadTooLarge,
  ],
  [
    'spawn: run line full',
    () => agent.spawn('worker', {}),
    429,
    'AGENT_RUN_LINE_FULL',
    RunLineFull,
  ],
  [
    'spawn: any other refusal',
    () => agent.spawn('worker', {}),
    409,
    'AGENT_WORKER_PAUSED',
    SpawnError,
  ],
  [
    'read: not found',
    () => agent.result(RUN),
    404,
    'DEPLOYMENT_NOT_FOUND',
    RunNotFound,
  ],
  [
    'read: access denied',
    () => agent.result(RUN),
    403,
    'DEPLOYMENT_ACCESS_DENIED',
    RunAccessDenied,
  ],
  [
    'wait: timeout invalid',
    () => agent.wait(RUN),
    422,
    'DEPLOYMENT_WAIT_TIMEOUT_INVALID',
    WaitTimeoutInvalid,
  ],
  [
    'read: any other refusal',
    () => agent.result(RUN),
    403,
    'AUTH_AGENT_KEY_OUT_OF_SCOPE',
    RunReadError,
  ],
  [
    'cancel: not a run',
    () => agent.cancel(RUN),
    409,
    'DEPLOYMENT_NOT_A_RUN',
    NotARun,
  ],
  [
    'cancel: out of scope',
    () => agent.cancel(RUN),
    403,
    'AUTH_AGENT_KEY_OUT_OF_SCOPE',
    RunAccessDenied,
  ],
  [
    'cancel: any other',
    () => agent.cancel(RUN),
    500,
    'INTERNAL_ERROR',
    RunCancelError,
  ],
  [
    'send: too large',
    () => agent.send(RUN, { x: 1 }),
    413,
    'RUN_MESSAGE_TOO_LARGE',
    MessageTooLarge,
  ],
  [
    'send: rate limited',
    () => agent.send(RUN, { x: 1 }),
    429,
    'RUN_MESSAGE_RATE_LIMITED',
    MessageRateLimited,
  ],
  [
    'send: mailbox full',
    () => agent.send(RUN, { x: 1 }),
    429,
    'RUN_MAILBOX_FULL',
    MailboxFull,
  ],
  [
    'send: recipient ended',
    () => agent.send(RUN, { x: 1 }),
    409,
    'RUN_MESSAGE_RECIPIENT_ENDED',
    RecipientEnded,
  ],
  [
    'send: any other',
    () => agent.send(RUN, { x: 1 }),
    500,
    'INTERNAL_ERROR',
    MessageError,
  ],
  [
    'receive: rate limited',
    () => agent.receive({ timeoutSeconds: 0 }),
    429,
    'RUN_MESSAGE_RATE_LIMITED',
    MessageRateLimited,
  ],
  [
    'messages: not found',
    () => drain(agent.messages()),
    404,
    'DEPLOYMENT_NOT_FOUND',
    RunNotFound,
  ],
  [
    'peers: not found',
    () => agent.agentUrl('analyst'),
    404,
    'AGENT_NOT_FOUND',
    PeerNotFound,
  ],
  [
    'peers: no url',
    () => agent.agentUrl('analyst'),
    409,
    'PEER_HAS_NO_URL',
    PeerHasNoUrl,
  ],
  [
    'peers: any other',
    () => agent.agentUrls(),
    500,
    'INTERNAL_ERROR',
    PeerLookupError,
  ],
  [
    'payload fallback: refused',
    () => agent.payload(),
    404,
    'DEPLOYMENT_NOT_FOUND',
    PayloadUnavailable,
  ],
];

describe('the agent helper', () => {
  beforeEach(() => {
    Object.assign(process.env, ENV);
    delete process.env.AETHERFY_SPAWN_PAYLOAD_PATH;
    peerCache.reset(() => 0);
  });

  afterEach(() => {
    global.fetch = realFetch;
    for (const name of Object.keys(ENV)) delete process.env[name];
    peerCache.reset();
  });

  it.each(CASES)(
    '%s: the error carries the headers id',
    async (_name, call, status, code, expected) => {
      const body = controlPlaneError(code);
      refuse(status, body, CP_RID);

      const error = (await call().catch(e => e)) as Failure;

      expect(error.constructor).toBe(expected);
      expect(error.requestId).toBe(CP_RID);
      expect(error.requestId).toBe(bodyId(body));
    }
  );

  it.each(CASES)(
    '%s: an answer without the header has no id',
    async (_name, call, status, code) => {
      // THE CONTROL OF THE OLD READ for the agent helper: the body still holds
      // `detail.request_id`, the header is absent, and the id is undefined.
      // Reading the body for it would turn this red.
      refuse(status, controlPlaneError(code), null);

      const error = (await call().catch(e => e)) as Failure;

      expect(error).toBeInstanceOf(AgentError);
      expect(error.requestId).toBeUndefined();
    }
  );

  it('the id of a 503 that was waited out is the last answers', async () => {
    const ids = ['req_first', 'req_second'];
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(controlPlaneError('RESOURCE_BUSY')), {
          status: 503,
          headers: {
            'X-Request-Id': ids.shift() as string,
            'Retry-After': '1',
          },
        })
      )
    ) as unknown as typeof fetch;
    const sleep = jest.spyOn(waiting, 'sleep').mockResolvedValue(undefined);

    const error = await agent.spawn('worker', {}).catch(e => e);
    sleep.mockRestore();

    expect(error).toBeInstanceOf(SpawnError);
    expect(error.requestId).toBe('req_second');
  });

  it('a request that got no answer has no id', async () => {
    global.fetch = jest.fn(() =>
      Promise.reject(
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
        })
      )
    ) as unknown as typeof fetch;

    const error = await agent.result(RUN).catch(e => e);

    expect(error).toBeInstanceOf(AgentTransportError);
    expect(error.requestId).toBeUndefined();
  });
});
