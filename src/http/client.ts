import {
  RequestConfig,
  HttpResponse,
  HttpClientOptions,
  ErrorResponse,
} from './types';
import axios, { AxiosInstance, AxiosError as AxiosErrorType } from 'axios';
import http from 'http';
import https from 'https';
import type net from 'net';

/**
 * How long a pooled connection may sit unused before the SDK closes it.
 *
 * The service's edge closes a client connection that has been idle for 400 s,
 * and that is not configurable. This is far below it, so the SDK is always the
 * side that closes an idle socket, and never the one that finds it already
 * closed when it reuses it: a request sent on a socket the edge has closed
 * fails as a connection reset, which the retry rules do not repeat for the
 * operations that cannot safely be repeated (the ONCE class of
 * retry-policy.ts).
 *
 * Held below half of the edge's figure by tests/unit/http-idle.test.ts. A
 * customer's own proxy or NAT may close an idle connection sooner than either;
 * a shorter value here narrows that window and costs a new connection after a
 * pause.
 */
export const IDLE_SOCKET_MS = 60_000;

// Marks on the sockets the SDK's agents create (HttpClient.watchingAgent).
const WATCHED = Symbol('aetherfy.watchedSocket');
const CONNECTED = Symbol('aetherfy.connectedSocket');

import { SDK_VERSION } from '../version';
import { REQUEST_ID_HEADER, requestIdOf } from '../request-id';
import { parseRetryAfter } from '../retry-policy';
import { assertAllowedOptionKeys, optionKeys } from '../utils/options';

// Derived from the types by optionKeys(): see src/utils/options.ts.
const HTTP_CLIENT_OPTION_KEYS = optionKeys<HttpClientOptions>({
  timeout: true,
  defaultHeaders: true,
  enableConnectionPooling: true,
});
const REQUEST_CONFIG_KEYS = optionKeys<RequestConfig>({
  url: true,
  method: true,
  headers: true,
  body: true,
  timeout: true,
});

// Type guard for axios errors
function isAxiosError(error: unknown): error is AxiosErrorType {
  return axios.isAxiosError(error);
}

/**
 * Body-aware timeout scaling. The default 30 s base is fine for small
 * requests, but a single upsert chunk can be 24 MB (MAX_REQUEST_BYTES in
 * utils/chunking.ts) and that doesn't fit in 30 s on slow residential /
 * WAN uplinks. Without scaling, the SDK aborts mid-
 * upload, retries 3 times, each timing out — the chunk lands in
 * PartialUpsertError.failed even though the origin would have accepted
 * it given enough time. Linear scaling above a small floor: cheap
 * requests stay snappy, large uploads get the runway they need.
 *
 * Tuned for ~25 Mbps as the floor — at that bandwidth, 1 MB takes
 * ~320 ms, so +1 s/MB gives ~3× margin for TLS, server processing, and
 * response wait. Faster links don't notice; slower links no longer abort.
 */
const TIMEOUT_THRESHOLD_BYTES = 5 * 1024 * 1024;
const TIMEOUT_PER_MB_OVER_THRESHOLD_MS = 1000;

/**
 * HTTP client with persistent connection pooling using axios.
 *
 * Connection pooling prevents TCP/TLS handshake overhead on every request,
 * significantly improving performance for server-to-server communication.
 */
export class HttpClient {
  private timeout: number;
  private defaultHeaders: Record<string, string>;
  private enableConnectionPooling: boolean;
  private axiosInstance: AxiosInstance;
  private httpAgent?: unknown;
  private httpsAgent?: unknown;

  constructor(options: HttpClientOptions = {}) {
    assertAllowedOptionKeys(
      options,
      HTTP_CLIENT_OPTION_KEYS,
      'HttpClient constructor'
    );
    this.timeout = options.timeout || 30000;
    this.defaultHeaders = {
      'Content-Type': 'application/json',
      'User-Agent': `Aetherfy-Vectors-JS/${SDK_VERSION}`,
      ...options.defaultHeaders,
    };
    this.enableConnectionPooling = options.enableConnectionPooling ?? true;

    this.axiosInstance = this.createAxiosInstance();
  }

  /**
   * Create axios instance with persistent HTTP connection pooling
   */
  /**
   * An agent of `Base` whose sockets record whether they ever connected.
   * axios reports a connect that never completed with its own timeout code
   * (ECONNABORTED), the same as a timeout waiting for the answer; only the
   * socket knows the request never left (retry-policy.ts).
   */
  private static watchingAgent<A extends typeof http.Agent>(
    Base: A,
    options: http.AgentOptions
  ): InstanceType<A> {
    const agent = new Base(options) as InstanceType<A> & {
      createConnection: (...args: unknown[]) => net.Socket;
    };
    const create = agent.createConnection.bind(agent);
    agent.createConnection = (...args: unknown[]) => {
      const socket = create(...args) as net.Socket & Record<symbol, boolean>;
      socket[WATCHED] = true;
      socket.once('connect', () => {
        socket[CONNECTED] = true;
      });
      return socket;
    };
    return agent;
  }

  private createAxiosInstance(): AxiosInstance {
    const config: Record<string, unknown> = {
      timeout: this.timeout,
      headers: this.defaultHeaders,
      validateStatus: () => true, // Handle all status codes ourselves
    };

    // Add connection pooling for Node.js environment when enabled.
    //
    // `http`/`https` are imported STATICALLY at module scope, not pulled in
    // with `require()` here. A bare `require` survives into the ES-module
    // bundle unchanged, and `require` is not defined in ESM scope — so
    // `new AetherfyVectorsClient({apiKey})` threw a ReferenceError on
    // construction for every `import`-based consumer. It never showed up in
    // the test suite because the tests construct with
    // `enableConnectionPooling: false`, which skips this branch, and the
    // CJS bundle (which the tests load) defines `require` anyway.
    //
    // The static imports are also free in practice: axios already drags
    // both builtins into the bundle, the browser build stubs them via
    // rollup-plugin-polyfill-node, and neither is TOUCHED outside this
    // Node-only branch.
    // Node always gets the SDK's own agents, so a failed request's socket can
    // tell whether it ever connected (watchingAgent); keep-alive only with
    // connection pooling.
    if (typeof process !== 'undefined' && process.versions?.node) {
      const options: http.AgentOptions = this.enableConnectionPooling
        ? {
            keepAlive: true,
            maxSockets: 50,
            maxFreeSockets: 10,
            timeout: IDLE_SOCKET_MS,
            keepAliveMsecs: 1000,
          }
        : { keepAlive: false };
      this.httpAgent = HttpClient.watchingAgent(http.Agent, options);
      this.httpsAgent = HttpClient.watchingAgent(https.Agent, options);
      config.httpAgent = this.httpAgent;
      config.httpsAgent = this.httpsAgent;
    }

    return axios.create(config);
  }

  /**
   * Destroy HTTP agents and close all connections
   * Call this when you're done with the client to prevent hanging processes
   * This method is idempotent and can be safely called multiple times
   */
  destroy(): void {
    if (
      this.httpAgent &&
      typeof this.httpAgent === 'object' &&
      'destroy' in this.httpAgent
    ) {
      (this.httpAgent as { destroy: () => void }).destroy();
      this.httpAgent = undefined;
    }
    if (
      this.httpsAgent &&
      typeof this.httpsAgent === 'object' &&
      'destroy' in this.httpsAgent
    ) {
      (this.httpsAgent as { destroy: () => void }).destroy();
      this.httpsAgent = undefined;
    }
  }

  /**
   * Make an HTTP request with timeout handling and response parsing
   */
  async request<T>(config: RequestConfig): Promise<HttpResponse<T>> {
    assertAllowedOptionKeys(config, REQUEST_CONFIG_KEYS, 'HttpClient.request');
    const { url, method, headers = {}, body, timeout = this.timeout } = config;

    const requestHeaders = {
      ...this.defaultHeaders,
      ...headers,
    };

    try {
      const response = await this.axiosInstance.request({
        url,
        method,
        headers: requestHeaders,
        data: body,
        timeout,
      });

      const data = response.data as T;

      if (response.status >= 400) {
        throw this.createError(
          data as unknown as ErrorResponse,
          response.status,
          response.statusText,
          response.headers as Record<string, unknown> | undefined
        );
      }

      return {
        data,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers as Record<string, string>,
      };
    } catch (error: unknown) {
      // Check if this is our own HTTP error (created by createError)
      // These errors have both 'status' and 'responseData' properties
      if (
        error &&
        typeof error === 'object' &&
        'status' in error &&
        'responseData' in error
      ) {
        throw error;
      }

      // Transport failures carry a Node error code — ECONNRESET, ETIMEDOUT,
      // ENOTFOUND — and do NOT always arrive wrapped as an AxiosError: a socket
      // torn down before a response exists never reaches axios's error path.
      // So `code` is examined first. Reversing this order sends a real network
      // failure down the unknown-error branch, which reports it without the one
      // field that says what actually went wrong.
      if (error && typeof error === 'object' && 'code' in error) {
        const errorObj = error as {
          code: string;
          message?: string;
          request?: { socket?: Record<symbol, boolean> };
        };
        // A socket of ours that never connected: the request never left.
        const socket = errorObj.request?.socket;
        const neverConnected =
          socket?.[WATCHED] === true && socket[CONNECTED] !== true;
        const message = errorObj.message || `Network error: ${errorObj.code}`;
        const networkError = new Error(
          message.includes('Network error')
            ? message
            : `Network error: ${message}`
        );
        // requestSent: false tells a connection never made from one that
        // may have carried the request: see retry-policy.ts.
        Object.assign(networkError, {
          code: errorObj.code,
          ...(neverConnected ? { requestSent: false } : {}),
        });
        throw networkError;
      }

      if (!isAxiosError(error)) {
        // Not an AxiosError and not one of ours, so no response was ever
        // received. Whatever it is belongs in the network class rather than
        // the API class, which is what the caller branches on.
        if (error instanceof Error) {
          const message = error.message.includes('Network error')
            ? error.message
            : `Network error: ${error.message}`;
          throw new Error(message);
        }
        throw new Error('Network error: Unknown network error');
      }

      // Axios-specific errors - format as network errors
      const message = error.message || 'Unknown network error';
      throw new Error(
        message.includes('Network error')
          ? message
          : `Network error: ${message}`
      );
    }
  }

  /**
   * GET request helper
   */
  async get<T>(
    url: string,
    headers?: Record<string, string>
  ): Promise<HttpResponse<T>> {
    return this.request<T>({ url, method: 'GET', headers });
  }

  /**
   * POST request helper. Body-aware timeout: large bodies (search-with-
   * payload, scroll-with-filter, point retrieve) get extra time so a slow
   * uplink doesn't abort the request mid-upload.
   */
  async post<T>(
    url: string,
    body?: unknown,
    headers?: Record<string, string>
  ): Promise<HttpResponse<T>> {
    const { data, bodyBytes } = this.prepareBody(body);
    const timeout = this.computeBodyAwareTimeout(bodyBytes);
    return this.request<T>({
      url,
      method: 'POST',
      body: data,
      headers,
      timeout,
    });
  }

  /**
   * PUT request helper. Body-aware timeout — see post(). The upsert path
   * is the primary motivator: a 24 MB chunk at ~6 Mbps WAN upload needs
   * ~30 s just for the bytes; the default 30 s leaves no margin for
   * processing or response.
   */
  async put<T>(
    url: string,
    body?: unknown,
    headers?: Record<string, string>
  ): Promise<HttpResponse<T>> {
    const { data, bodyBytes } = this.prepareBody(body);
    const timeout = this.computeBodyAwareTimeout(bodyBytes);
    return this.request<T>({
      url,
      method: 'PUT',
      body: data,
      headers,
      timeout,
    });
  }

  /**
   * DELETE request helper. Accepts an optional body — the API ships
   * endpoints (e.g. /points/payload) where DELETE carries the keys to
   * remove plus the points to remove them from. Browsers and Node both
   * support DELETE-with-body; axios passes it through `data`.
   */
  async delete<T>(
    url: string,
    body?: unknown,
    headers?: Record<string, string>
  ): Promise<HttpResponse<T>> {
    return this.request<T>({ url, method: 'DELETE', body, headers });
  }

  /**
   * Pre-serialize the body so we can size the timeout against the wire
   * bytes and avoid axios serializing again. JSON.stringify is O(N) but
   * unavoidable — axios would call it internally anyway. Strings and
   * binary buffers pass through unchanged.
   *
   * Returns { data: <what to pass to axios>, bodyBytes: <wire size> }.
   * On unserializable input (circular ref, etc.) falls back to handing
   * axios the original value with bodyBytes=0; the request still fires,
   * just with the base timeout.
   */
  private prepareBody(body: unknown): { data: unknown; bodyBytes: number } {
    if (body === undefined || body === null) {
      return { data: body, bodyBytes: 0 };
    }
    if (typeof body === 'string') {
      return { data: body, bodyBytes: Buffer.byteLength(body, 'utf8') };
    }
    if (body instanceof Uint8Array) {
      return { data: body, bodyBytes: body.byteLength };
    }
    try {
      const serialized = JSON.stringify(body);
      return {
        data: serialized,
        bodyBytes: Buffer.byteLength(serialized, 'utf8'),
      };
    } catch {
      return { data: body, bodyBytes: 0 };
    }
  }

  /**
   * Compute the timeout for a request given its body size. Bodies up to
   * TIMEOUT_THRESHOLD_BYTES use the base timeout unchanged; beyond that,
   * add TIMEOUT_PER_MB_OVER_THRESHOLD_MS for each megabyte over. See
   * the TIMEOUT_* constants near the top of this file for the rationale.
   */
  private computeBodyAwareTimeout(bodyBytes: number): number {
    if (bodyBytes <= TIMEOUT_THRESHOLD_BYTES) return this.timeout;
    const mbOver = Math.ceil(
      (bodyBytes - TIMEOUT_THRESHOLD_BYTES) / (1024 * 1024)
    );
    return this.timeout + mbOver * TIMEOUT_PER_MB_OVER_THRESHOLD_MS;
  }

  /**
   * Create appropriate error from response data
   */
  private createError(
    responseData: ErrorResponse,
    status: number,
    statusText: string,
    headers?: Record<string, unknown>
  ): Error {
    const errorField = responseData?.error;
    const nestedMessage =
      errorField && typeof errorField === 'object'
        ? errorField.message
        : errorField;
    const message =
      responseData?.message || nestedMessage || statusText || 'Unknown error';
    const error = new Error(message);
    // The seconds a Retry-After header asked to wait (a 429's or a 5xx's); no
    // body field names a time to come back, so none is read.
    const retryAfter =
      status === 429 || status >= 500
        ? parseRetryAfter(headers?.['retry-after'])
        : undefined;
    Object.assign(error, {
      status,
      statusText,
      responseData,
      requestId: requestIdOf(headers?.[REQUEST_ID_HEADER]),
      ...(retryAfter !== undefined ? { retryAfter } : {}),
    });
    return error;
  }
}
