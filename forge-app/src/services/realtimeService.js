import { publishGlobal, signRealtimeToken } from '@forge/realtime';

export const PULSEGATE_GLOBAL_CHANNEL = 'pulsegate-live';

function buildClaims(cloudId) {
  return {
    cloudId: String(cloudId || 'default-site'),
    channelScope: 'pulsegate-control-plane',
  };
}

/**
 * Signs a subscribe-only Realtime token for UI Kit frontend panels.
 * Never grants 'publish' to browser clients.
 */
export async function issueFrontendSubscribeToken(cloudId) {
  const claims = buildClaims(cloudId);
  try {
    const result = await signRealtimeToken(PULSEGATE_GLOBAL_CHANNEL, claims, ['subscribe']);
    return {
      channel: PULSEGATE_GLOBAL_CHANNEL,
      token: result?.token || null,
      expiresAt: result?.expiresAt || null,
      errors: result?.errors || null,
    };
  } catch (err) {
    return {
      channel: PULSEGATE_GLOBAL_CHANNEL,
      token: null,
      expiresAt: null,
      errors: [err?.message || String(err)],
    };
  }
}

/**
 * Publishes an event on the global channel using a publish-only token scoped to cloudId.
 */
export async function publishControlPlaneEvent(cloudId, eventType, data) {
  const claims = buildClaims(cloudId);
  try {
    const tokenRes = await signRealtimeToken(PULSEGATE_GLOBAL_CHANNEL, claims, ['publish']);
    const payload = {
      eventType,
      cloudId: claims.cloudId,
      publishedAt: new Date().toISOString(),
      data,
    };
    const options = tokenRes?.token ? { token: tokenRes.token } : undefined;
    const pubRes = await publishGlobal(PULSEGATE_GLOBAL_CHANNEL, payload, options);
    return {
      published: !pubRes?.errors?.length,
      eventId: pubRes?.eventId || null,
      errors: pubRes?.errors || null,
    };
  } catch (err) {
    return {
      published: false,
      eventId: null,
      errors: [err?.message || String(err)],
    };
  }
}
