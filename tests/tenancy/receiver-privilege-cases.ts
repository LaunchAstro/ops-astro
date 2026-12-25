// SPDX-License-Identifier: AGPL-3.0-only
export const unexpectedPrivileges = [
  [
    'another Realtime table SELECT',
    'create table realtime.receiver_probe (payload text); grant select on realtime.receiver_probe to ops_astro_live_receiver',
  ],
  [
    'PUBLIC Realtime table SELECT',
    'create table realtime.receiver_probe (payload text); grant select on realtime.receiver_probe to public',
  ],
  [
    'Realtime table maintenance',
    'create table realtime.receiver_probe (payload text); grant maintain on realtime.receiver_probe to ops_astro_live_receiver',
  ],
  [
    'message column INSERT',
    'grant insert (payload) on realtime.messages to ops_astro_live_receiver',
  ],
  ['PUBLIC message column INSERT', 'grant insert (payload) on realtime.messages to public'],
  [
    'another routine EXECUTE',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from public; grant execute on function realtime.receiver_probe() to ops_astro_live_receiver',
  ],
  [
    'PUBLIC routine EXECUTE',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from ops_astro_live_receiver',
  ],
  [
    'routine ownership after its own EXECUTE is revoked',
    'create function realtime.receiver_probe() returns int language sql as $f$ select 1 $f$; revoke all on function realtime.receiver_probe() from public; alter function realtime.receiver_probe() owner to ops_astro_live_receiver; revoke all on function realtime.receiver_probe() from ops_astro_live_receiver',
  ],
  ['unneeded schema USAGE', 'grant usage on schema ops to ops_astro_live_receiver'],
  [
    'a public routine without Realtime installed',
    'drop schema realtime cascade; create function public.receiver_probe() returns int language sql as $f$ select 1 $f$',
  ],
] as const;
