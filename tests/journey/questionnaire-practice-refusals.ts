// SPDX-License-Identifier: AGPL-3.0-only
//
// What stops the practice run before it starts anything (`questionnaire-practice-run.ts`): any
// setting, in the shell or in the checkout's `.local` files, that names a machine other than this
// one, real mail, a provider's key or a deployment. The run makes its own database, sign-in
// service and mail and reads none of these, so one that is set means it was started in the wrong
// place. A refusal names the setting and never its value.

/** Settings that may only name this machine. */
const ADDRESSES = [
  'DATABASE_URL',
  'DATABASE_ADMIN_URL',
  'DATABASE_LISTEN_URL',
  'DATABASE_SIGN_IN_URL',
  'DATABASE_LOOKUP_URL',
  'DATABASE_MAIL_URL',
  'MAIL_DATABASE_LOOKUP_URL',
  'GOTRUE_URL',
  'SUPABASE_URL',
  'SUPABASE_KEY_SET_URL',
  'SUPABASE_REALTIME_URL',
  'MAIL_PROVIDER_ORIGIN',
  'MAIL_APP_ORIGIN',
  'API_ORIGIN',
  'LANGFUSE_HOST',
  'OPS_ERROR_SINK_URL',
] as const;

/** Settings only a real provider or a deployment has: set at all, the run refuses. */
const NEVER_SET = [
  'RESEND_API_KEY',
  'MAIL_CREDENTIALS_FILE',
  'MAIL_DOMAIN_ID',
  'OPS_EGRESS_MAIL_HOST',
  'MAIL_PAYLOAD_KEY',
  'MAIL_TRIGGER_SECRET',
  'MAIL_WEBHOOK_SECRET',
  'MAIL_OWNER_TEST_TO',
  'AUTH_ADMIN_SECRET',
  'SUPABASE_SERVICE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_PUBLISHABLE_KEY',
  'PASSWORD_SET_CREDENTIALS_FILE',
  'OPS_ERROR_SINK_DSN',
  'OPS_ENVIRONMENT',
  'SERVED_HOST',
  'MODEL_BROKER_ROUTES',
  'MEDIA_STORE',
  'TRACE_EXPORT',
  // Node would send this run's own requests, its made-up key among them, through a proxy.
  'NODE_USE_ENV_PROXY',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_TOKEN',
] as const;

/** Node's flag for the same as `NODE_USE_ENV_PROXY`; Node reads `_` in a flag as `-`. */
const PROXY_FLAG = /--use[-_]env[-_]proxy/u;

const HERE: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Whether an address is on this machine; one that cannot be read, or names several hosts, is not. */
function onThisMachine(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  // Postgres takes its host from the query too, over the one in the address.
  return HERE.has(url.hostname) && !/[?&]host(?:addr)?=/iu.test(url.search);
}

/** Docker on this machine: a socket file here. An address may be a tunnel to another machine. */
export const dockerIsHere = (host: string): boolean => host.startsWith('unix:///');

/** Every setting that stops the run, each by name. */
export function wrongPlace(
  settings: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const value = (name: string): string => settings[name] ?? '';
  const mail = value('MAIL_DELIVERY');
  const docker = value('DOCKER_HOST');
  return [
    ...ADDRESSES.filter((name) => value(name) !== '' && !onThisMachine(value(name))).map(
      (name) => `${name} names an address that is not on this machine`,
    ),
    ...NEVER_SET.filter((name) => value(name) !== '').map(
      (name) => `${name} is set, and only a real service or deployment has it`,
    ),
    ...(PROXY_FLAG.test(value('NODE_OPTIONS'))
      ? ['NODE_OPTIONS sends the requests of this run through a proxy']
      : []),
    ...(['', 'off', 'mock'].includes(mail) ? [] : ['MAIL_DELIVERY is set to send real mail']),
    ...(docker === '' || dockerIsHere(docker)
      ? []
      : ['DOCKER_HOST names a Docker that is not on this machine']),
  ];
}

/** Where the page goes, or why it may not: a value left out, or a folder that is there already. */
export function evidenceFolder(
  args: readonly string[],
  otherwise: string,
  exists: (path: string) => boolean,
): { readonly folder: string } | { readonly refusal: string } {
  const at = args.indexOf('--evidence');
  if (at === -1) return { folder: otherwise };
  const named = args[at + 1] ?? '';
  if (named === '' || named.startsWith('--')) return { refusal: '--evidence names no folder' };
  return exists(named)
    ? { refusal: 'the --evidence folder is there already; name a new one' }
    : { folder: named };
}
