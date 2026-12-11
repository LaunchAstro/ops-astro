// SPDX-License-Identifier: AGPL-3.0-only

export interface CloudMailSettings {
  readonly databaseUrl: string;
  readonly lookupUrl: string;
  readonly businessKeys: readonly string[];
  readonly apiKey: string;
  readonly payloadKey: string;
  readonly triggerSecret: string;
  readonly webhookSecret: string;
  readonly domainId: string;
  readonly from: string;
  readonly replyTo: string;
  readonly appOrigin: string;
  readonly ownerTestTo: string;
}

function databaseAddress(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is invalid.`);
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.searchParams.get('sslmode') !== 'require'
  ) {
    throw new Error(`${name} must require database TLS.`);
  }
  return value;
}

export function addressOnDomain(name: string, value: string, domain: string): string {
  const [local, host, extra] = value.split('@');
  if (!/^[a-z0-9._+-]+$/u.test(local ?? '') || host !== domain || extra !== undefined)
    throw new Error(`${name} must use the approved Agency domain.`);
  return value;
}

/** Agency identity is an installation constraint, never a value supplied by a trigger caller. */
export function cloudMailSettings(
  env: Readonly<Record<string, string | undefined>>,
): CloudMailSettings {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set.`);
    return value;
  };
  const address = (name: string, domain: string): string =>
    addressOnDomain(name, required(name), domain);
  const appOrigin = required('MAIL_APP_ORIGIN');
  if (appOrigin !== 'https://ops.agencyastro.com')
    throw new Error('MAIL_APP_ORIGIN is not approved.');
  const triggerSecret = required('MAIL_TRIGGER_SECRET');
  if (!/^[A-Za-z0-9_-]{43}$/u.test(triggerSecret))
    throw new Error('MAIL_TRIGGER_SECRET is invalid.');
  const domainId = required('MAIL_DOMAIN_ID');
  if (!/^[a-f0-9-]{36}$/u.test(domainId)) throw new Error('MAIL_DOMAIN_ID is invalid.');
  const businessKeys = required('MAIL_BUSINESS_KEYS').split(',');
  if (
    businessKeys.length > 8 ||
    new Set(businessKeys).size !== businessKeys.length ||
    !businessKeys.every((key) => /^[a-z0-9][a-z0-9_-]{0,63}$/u.test(key))
  ) {
    throw new Error('MAIL_BUSINESS_KEYS is invalid.');
  }
  return {
    databaseUrl: databaseAddress('DATABASE_MAIL_URL', required('DATABASE_MAIL_URL')),
    lookupUrl: databaseAddress('MAIL_DATABASE_LOOKUP_URL', required('MAIL_DATABASE_LOOKUP_URL')),
    businessKeys,
    apiKey: required('RESEND_API_KEY'),
    payloadKey: required('MAIL_PAYLOAD_KEY'),
    triggerSecret,
    webhookSecret: required('MAIL_WEBHOOK_SECRET'),
    domainId,
    from: address('MAIL_FROM', 'send.agencyastro.com'),
    replyTo: address('MAIL_REPLY_TO', 'agencyastro.com'),
    appOrigin,
    ownerTestTo: address('MAIL_OWNER_TEST_TO', 'agencyastro.com'),
  };
}
