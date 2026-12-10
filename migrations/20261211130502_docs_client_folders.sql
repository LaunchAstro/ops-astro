-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A Docs folder for each client (#2930, spec #2924): a folder may name one client of its
-- business, and each client has at most one such folder.
--
-- `docs.create_folder` with a `clientId` makes the client's folder the first time it is asked
-- for and answers the same folder every time after (`packages/core-records/src/docs/
-- client-folders.ts`). The link is set once, at the insert: the application role holds no update
-- on `client_id`, so a folder never changes client and a client never changes folder.
--
-- **The client is of the folder's own business.** The key is the tenant pair, as every other
-- Docs key is, so a client of another business cannot be named.
--
-- **One folder per client.** A unique index over the pair, for linked folders only, is the rule:
-- two first opens at once leave one folder, the second insert doing nothing and reading the
-- first's. A client's folder takes its name from the client, so it sits outside the one-name-per-
-- parent rule, which now covers the folders a person names: the index is rebuilt over those alone,
-- under the same name, so a rename or move that takes a name is still refused by it.
--
-- Docs stay the business's own: who reads and writes a client's folder is the business-wide
-- `docs:read` and `docs:write` asked of every Docs folder, unchanged.

alter table public.docs_folders add column client_id uuid;

alter table public.docs_folders
  add constraint docs_folders_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id);

create unique index docs_folders_one_per_client
  on public.docs_folders (business_id, client_id)
  where client_id is not null;

drop index public.docs_folders_one_name;

create unique index docs_folders_one_name
  on public.docs_folders (business_id, coalesce(parent_id, business_id), lower(name))
  where client_id is null;
