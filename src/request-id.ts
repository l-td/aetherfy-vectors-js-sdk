/**
 * The request id of an answer.
 *
 * Every answer of the vector API and of the agent API carries its request id in
 * the `X-Request-Id` response header, whatever the body looks like (an error
 * envelope, a flat message, a page from a proxy, no body at all). An error
 * body repeats the same id (`error.request_id` from the vector API,
 * `detail.request_id` from the agent API), but only when it has that shape, so
 * the header is the one source and the body is never read for it. A request
 * that got no answer has no id.
 */

/** The response header every Aetherfy answer carries its request id in. */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * The id a header value holds: the value when it is a non-empty string,
 * otherwise undefined. The caller reads the header by its lower-case name
 * (`headers.get(REQUEST_ID_HEADER)` on a fetch response, `headers[REQUEST_ID_HEADER]`
 * on axios's lower-cased record) and hands the value here.
 */
export function requestIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
