/**
 * One User-Agent for every outbound connector call.
 *
 * GitHub rejects requests without one, and a stable value makes the connector's
 * traffic identifiable in an operator's proxy logs. It contains no machine name,
 * user name or token.
 */
export const USER_AGENT = 'Omni/1.0 (self-hosted desktop; connector)';
